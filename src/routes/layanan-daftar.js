'use strict';

/**
 * Halaman "Daftar Layanan" — tampilan utama operasional layanan pelanggan.
 * Struktur mengikuti aplikasi billing referensi:
 *   tab atas (Layanan / Pelanggan / Kapasitas ODP / Analytics)
 *   toolbar aksi massal + filter + sub-tab + tabel layanan.
 * Semua aksi benar-benar mengubah data / menghubungi router.
 */

const express = require('express');
const { db, getSetting, setSetting, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const billing = require('../lib/billing');
const util = require('../lib/util');
const mikrotik = require('../integrations/mikrotik');

const r = express.Router();

const BASE_COLS = ['No', 'No. Layanan', 'Customer', 'Status', 'Coverage', 'Paket', 'Mikrotik', 'Harga', 'Kode Unik', 'Koordinat', 'Register Layanan'];

const STATUS_LIST = ['aktif', 'isolir', 'nonaktif', 'pending', 'berhenti'];

/* ------------------------------------------------------------- helpers */

/** "0 tahun 0 bulan 1 hari" — umur layanan sejak tanggal aktif. */
function durasiSejak(tanggal) {
  const start = new Date(String(tanggal || '').length === 10 ? tanggal + 'T00:00:00' : tanggal);
  if (Number.isNaN(start.getTime())) return '-';
  const now = new Date();
  let tahun = now.getFullYear() - start.getFullYear();
  let bulan = now.getMonth() - start.getMonth();
  let hari = now.getDate() - start.getDate();
  if (hari < 0) {
    bulan -= 1;
    hari += new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  }
  if (bulan < 0) { tahun -= 1; bulan += 12; }
  if (tahun < 0) return '-';
  return `${tahun} tahun ${bulan} bulan ${hari} hari`;
}

function kodeUnikBaru(idLama) {
  const dipakai = new Set(db.prepare('SELECT kode_unik FROM layanan WHERE id <> ?').all(idLama || 0).map(x => x.kode_unik));
  for (let i = 0; i < 80; i++) {
    const c = 100 + Math.floor(Math.random() * 900);
    if (!dipakai.has(c)) return c;
  }
  return 100 + Math.floor(Math.random() * 900);
}

function hitungTab() {
  const one = (sql, ...p) => { const row = db.prepare(sql).get(...p); return row ? row.c : 0; };
  const doubleUser = db.prepare(`SELECT COUNT(*) AS c FROM layanan
    WHERE pppoe_user <> '' AND pppoe_user IN (
      SELECT pppoe_user FROM layanan WHERE pppoe_user <> '' GROUP BY pppoe_user HAVING COUNT(*) > 1)`).get().c;
  const doubleIp = db.prepare(`SELECT COUNT(*) AS c FROM layanan
    WHERE ip_statis <> '' AND ip_statis IN (
      SELECT ip_statis FROM layanan WHERE ip_statis <> '' GROUP BY ip_statis HAVING COUNT(*) > 1)`).get().c;
  return {
    layanan: one('SELECT COUNT(*) AS c FROM layanan'),
    isolir: one("SELECT COUNT(*) AS c FROM layanan WHERE status = 'isolir'"),
    unsync: one("SELECT COUNT(*) AS c FROM layanan WHERE sinkron_status <> 'ok'"),
    double: doubleUser + doubleIp,
    ip: one("SELECT COUNT(*) AS c FROM layanan WHERE ip_statis <> ''"),
    profil: one("SELECT COUNT(*) AS c FROM layanan WHERE mikrotik_id IS NOT NULL AND pppoe_user <> ''")
  };
}

function filterSql(query, sub) {
  let where = ' WHERE 1=1';
  const params = [];
  if (sub === 'isolir') where += " AND l.status = 'isolir'";
  if (sub === 'unsync') where += " AND l.sinkron_status <> 'ok'";
  if (sub === 'double') {
    where += ` AND ((l.pppoe_user <> '' AND l.pppoe_user IN (SELECT pppoe_user FROM layanan WHERE pppoe_user <> '' GROUP BY pppoe_user HAVING COUNT(*) > 1))
      OR (l.ip_statis <> '' AND l.ip_statis IN (SELECT ip_statis FROM layanan WHERE ip_statis <> '' GROUP BY ip_statis HAVING COUNT(*) > 1)))`;
  }
  if (sub === 'ip') where += " AND l.ip_statis <> ''";
  if (sub === 'profil') where += " AND l.mikrotik_id IS NOT NULL AND l.pppoe_user <> ''";
  /* Filter “Layanan Lunas” dari dashboard: `?lunas=YYYY-MM` (default: lunas) dan
     `&tagihan=belum` untuk kebalikannya. `status` sengaja diabaikan agar kartu
     dashboard selalu menampilkan data yang sama dengan angkanya. */
  const lunas = /^\d{4}-\d{2}$/.test(String(query.lunas || '')) ? String(query.lunas) : '';
  if (lunas) {
    if (String(query.tagihan || '') === 'belum') {
      where += ` AND EXISTS (SELECT 1 FROM tagihan t WHERE t.layanan_id = l.id
        AND t.periode = ? AND t.status IN ('belum','sebagian'))`;
    } else {
      where += ` AND EXISTS (SELECT 1 FROM tagihan t WHERE t.layanan_id = l.id
        AND t.periode = ? AND t.status = 'lunas')`;
    }
    params.push(lunas);
  }
  const areaFilter = query.f_area || query.area;
  if (areaFilter) { where += ' AND l.area_id = ?'; params.push(areaFilter); }
  if (query.status && !lunas) { where += ' AND l.status = ?'; params.push(query.status); }
  if (query.media) { where += ' AND p.media_koneksi_id = ?'; params.push(query.media); }
  /* Filter per kolom (baris filter di header tabel): No. Layanan, Customer,
     ODC, ODP, Serial ONT, Paket, Kode Unik. ODC memakai subquery agar query
     COUNT (yang tidak JOIN odc) tetap valid. */
  const fKode = String(query.f_kode || '').trim();
  if (fKode) { where += ' AND l.kode LIKE ?'; params.push(`%${fKode}%`); }
  const fNama = String(query.f_nama || '').trim();
  if (fNama) { where += ' AND p.nama LIKE ?'; params.push(`%${fNama}%`); }
  const fOdc = String(query.f_odc || '').trim();
  if (fOdc === 'tanpa') {
    where += ' AND COALESCE(l.odc_id, (SELECT odc_id FROM odp WHERE odp.id = l.odp_id)) IS NULL';
  } else if (fOdc) {
    /* CAST wajib: COALESCE(...) tidak punya affinity kolom, jadi perbandingan
       dengan parameter string ('1') tidak pernah cocok. */
    where += ' AND COALESCE(l.odc_id, (SELECT odc_id FROM odp WHERE odp.id = l.odp_id)) = CAST(? AS INTEGER)';
    params.push(fOdc);
  }
  const fOdp = String(query.f_odp || '').trim();
  if (fOdp === 'tanpa') where += ' AND l.odp_id IS NULL';
  else if (fOdp) { where += ' AND l.odp_id = CAST(? AS INTEGER)'; params.push(fOdp); }
  const fSer = String(query.f_serial || '').trim();
  if (fSer) { where += ' AND l.serial_number LIKE ?'; params.push(`%${fSer}%`); }
  const fPaket = String(query.f_paket || '').trim();
  if (fPaket) { where += ' AND l.paket_id = ?'; params.push(fPaket); }
  const fUnik = String(query.f_unik || '').trim();
  if (fUnik) { where += ' AND CAST(l.kode_unik AS TEXT) LIKE ?'; params.push(`%${fUnik}%`); }
  if (query.router === 'tanpa') where += ' AND l.mikrotik_id IS NULL';
  else if (query.router) { where += ' AND l.mikrotik_id = ?'; params.push(query.router); }
  const kata = String(query.kata || query.q || '').trim();
  if (kata) {
    const like = `%${kata}%`;
    const dasar = String(query.berdasarkan || 'nama');
    const map = {
      nama: ['p.nama LIKE ?', [like]],
      kode: ['l.kode LIKE ?', [like]],
      pppoe: ['l.pppoe_user LIKE ?', [like]],
      telepon: ['p.telepon LIKE ?', [like]],
      koordinat: ['l.koordinat LIKE ?', [like]],
      kode_unik: ['CAST(l.kode_unik AS TEXT) LIKE ?', [like]],
      router: ['m.nama LIKE ?', [like]]
    };
    const [cond, val] = map[dasar] || map.nama;
    where += ' AND ' + cond;
    params.push(...val);
  }
  return { where, params };
}

const SELECT_ROWS = `SELECT l.*, p.nama AS pelanggan, p.kode AS kode_pelanggan, p.telepon, p.media_koneksi_id,
    pk.nama AS paket_nama, pk.kecepatan_down, a.nama AS area_nama, a.kode_area, o.kode AS odp_kode,
    c.kode AS odc_kode, c.nama AS odc_nama,
    m.nama AS router_nama, m.host AS router_host, m.mode AS router_mode, m.port AS router_port, m.api_port AS router_rest_port,
    md.nama AS media_nama,
    (SELECT pakai_gb FROM pemakaian pm WHERE pm.layanan_id = l.id ORDER BY periode DESC LIMIT 1) AS pakai_gb
  FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
  LEFT JOIN paket pk ON pk.id = l.paket_id LEFT JOIN area a ON a.id = l.area_id
  LEFT JOIN odp o ON o.id = l.odp_id
  LEFT JOIN odc c ON c.id = COALESCE(l.odc_id, o.odc_id)
  LEFT JOIN mikrotik m ON m.id = l.mikrotik_id
  LEFT JOIN media_koneksi md ON md.id = p.media_koneksi_id`;

function routerLabel(row) {
  if (!row.router_nama) return '';
  const port = mikrotik.transportOf({ mode: row.router_mode, port: row.router_port, api_port: row.router_rest_port }) === 'rest'
    ? row.router_rest_port : row.router_port;
  return `${row.router_nama} (${row.router_host}:${port})`;
}

/* --------------------------------------------------------- tab & filter */

function opsiFilter() {
  return {
    area: db.prepare('SELECT id, nama FROM area WHERE aktif = 1 ORDER BY nama').all(),
    media: db.prepare('SELECT id, nama FROM media_koneksi ORDER BY nama').all(),
    router: db.prepare('SELECT id, nama, host FROM mikrotik ORDER BY nama').all(),
    paket: db.prepare('SELECT id, nama, harga FROM paket WHERE aktif = 1 ORDER BY urutan').all()
  };
}

function tabUtama(aktif) {
  const base = '/admin/layanan';
  const items = [
    { key: 'layanan', label: 'Daftar Layanan', href: base },
    { key: 'pelanggan', label: 'Pelanggan', href: `${base}?tab=pelanggan` },
    { key: 'kapasitas', label: 'Kapasitas ODP', href: `${base}?tab=kapasitas` },
    { key: 'analytics', label: 'Analytics', href: `${base}?tab=analytics` }
  ];
  return items;
}

function subTab(aktif, q, counts) {
  const items = [
    { key: 'layanan', label: 'Daftar Layanan', href: '/admin/layanan', count: counts.layanan },
    { key: 'isolir', label: 'List Isolir', href: '/admin/layanan?sub=isolir', count: counts.isolir },
    { key: 'unsync', label: 'Unsync', href: '/admin/layanan?sub=unsync', count: counts.unsync },
    { key: 'double', label: 'Double Sinkronisasi', href: '/admin/layanan?sub=double', count: counts.double },
    { key: 'ip', label: 'Audit IP Statis', href: '/admin/layanan?sub=ip', count: counts.ip },
    { key: 'profil', label: 'Cek Sinkron Profile', href: '/admin/layanan?sub=profil' },
    { key: 'statistik', label: 'Statistik', href: '/admin/layanan?sub=statistik' },
    { key: 'pemakaian', label: 'Pemakaian', href: '/admin/pemakaian' },
    { key: 'pengaturan', label: 'Pengaturan Layanan', href: '/admin/layanan?sub=pengaturan' }
  ];
  return `<div class="tabs">${items.map(it => `<a class="tab${it.key === aktif ? ' active' : ''}" href="${it.href}">${ui.esc(it.label)}${it.count != null ? `<span class="tab-count">${ui.num(it.count)}</span>` : ''}</a>`).join('')}</div>`;
}

/* -------------------------------------------------------- menu toolbar */

function menuExport(res, query) {
  const qs = new URLSearchParams({
    export: '1', sub: query.sub || '', area: query.area || '', status: query.status || '',
    media: query.media || '', router: query.router || '', kata: query.kata || '', berdasarkan: query.berdasarkan || ''
  });
  for (const k of ['f_area', 'f_kode', 'f_nama', 'f_odc', 'f_odp', 'f_serial', 'f_paket', 'f_unik']) {
    if (query[k]) qs.set(k, query[k]);
  }
  return `<details class="menu">
    <summary class="btn btn-ghost btn-sm">${ui.icon('download', 15)} Export <span class="caret">▾</span></summary>
    <div class="menu-body">
      <a href="${res.locals.base}/admin/layanan?${qs}&kolom=semua">Semua kolom (CSV)</a>
      <a href="${res.locals.base}/admin/layanan?${qs}&kolom=tampil">Hanya kolom tampil</a>
      <a href="${res.locals.base}/admin/layanan?${qs}&format=excel">Excel (.xls)</a>
    </div>
  </details>`;
}

function menuKolom() {
  const kolom = [
    ['status', 'Status'], ['coverage', 'Coverage/Area'], ['odc', 'ODC'], ['odp', 'ODP'], ['serial', 'Serial ONT'],
    ['paket', 'Paket'], ['router', 'Mikrotik'],
    ['harga', 'Harga'], ['kode_unik', 'Kode Unik'], ['koordinat', 'Koordinat'], ['register', 'Register Layanan']
  ];
  return `<details class="menu">
    <summary class="btn btn-ghost btn-sm">${ui.icon('blocks', 15)} Kolom <span class="caret">▾</span></summary>
    <div class="menu-body menu-kolom">
      ${kolom.map(([key, label]) => `<label class="chk"><input type="checkbox" data-col-input="${key}" data-col-table="layanan" checked><span>${label}</span></label>`).join('')}
    </div>
  </details>`;
}

/* ----------------------------------------------------------------- page */

r.get('/layanan', auth.guard('layanan'), async (req, res) => {
  const tab = ['layanan', 'pelanggan', 'kapasitas', 'analytics'].includes(req.query.tab) ? req.query.tab : 'layanan';
  const sub = ['layanan', 'isolir', 'unsync', 'double', 'ip', 'profil', 'statistik', 'pengaturan'].includes(req.query.sub) ? req.query.sub : 'layanan';
  const counts = hitungTab();
  const o = opsiFilter();
  const base = res.locals.base;

  const tabBar = `<div class="page-tabs">${tabUtama(tab).map(t => `<a class="page-tab${t.key === tab ? ' active' : ''}" href="${base + t.href}">${ui.esc(t.label)}</a>`).join('')}</div>`;

  /* ---------------------------------------------------- tab pelanggan */
  if (tab === 'pelanggan') {
    const rows = db.prepare(`SELECT p.*, a.nama AS area_nama, s.nama AS status_nama,
        (SELECT COUNT(*) FROM layanan l WHERE l.pelanggan_id = p.id) AS jumlah_layanan,
        (SELECT GROUP_CONCAT(l.kode, ', ') FROM layanan l WHERE l.pelanggan_id = p.id) AS kode_layanan
      FROM pelanggan p LEFT JOIN area a ON a.id = p.area_id LEFT JOIN status_pelanggan s ON s.id = p.status_id
      ORDER BY p.nama LIMIT 300`).all();
    const body = `${tabBar}
    ${ui.toolbar(`<div class="row" style="gap:8px"><span class="small muted">${ui.num(rows.length)} pelanggan</span><span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/pelanggan?export=1">${ui.icon('download', 15)} Export</a>
      <a class="btn btn-primary btn-sm" href="${base}/admin/pelanggan/baru">${ui.icon('plus', 15)} Pelanggan</a></div>`)}
    <section class="card"><div class="card-body flush">
      ${ui.tabel([{ label: 'Kode' }, { label: 'Nama' }, { label: 'Kontak' }, { label: 'Area' }, { label: 'Layanan' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
        rows.map(p => ({ cells: [
          { html: `<span class="mono">${ui.esc(p.kode)}</span>` },
          { html: `<a href="${base}/admin/pelanggan/${p.id}">${ui.esc(p.nama)}</a>` },
          { html: `${ui.esc(p.telepon || '-')}<span class="sub">${ui.esc(p.email || '')}</span>` },
          { html: ui.esc(p.area_nama || '-') },
          { html: `${ui.num(p.jumlah_layanan)}<span class="sub mono">${ui.esc(String(p.kode_layanan || '').slice(0, 40))}</span>` },
          { html: p.status_nama ? ui.badge(p.status_nama, 'green') : '-' },
          { html: `<a class="btn btn-xs btn-ghost" href="${base}/admin/pelanggan/${p.id}">Buka</a>`, cls: 'act-cell' }
        ] })), { empty: 'Belum ada pelanggan.' })}
    </div></section>`;
    return res.send(ui.layoutAdmin(res, { title: 'Daftar Layanan', subtitle: 'Pelanggan', body }));
  }

  /* ---------------------------------------------------- tab kapasitas */
  if (tab === 'kapasitas') {
    const odp = db.prepare(`SELECT o.*, a.nama AS area_nama, c.kode AS odc_kode,
        (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = o.id AND l.status = 'aktif') AS dipakai
      FROM odp o LEFT JOIN area a ON a.id = o.area_id LEFT JOIN odc c ON c.id = o.odc_id ORDER BY o.kode`).all();
    const totalKap = odp.reduce((s, x) => s + (x.kapasitas || x.port_total || 0), 0);
    const totalPakai = odp.reduce((s, x) => s + x.dipakai, 0);
    const body = `${tabBar}
    <div class="grid-4" style="margin-bottom:20px">
      ${ui.statCard('Total ODP', ui.num(odp.length), { icon: 'box', color: '#0ea5e9' })}
      ${ui.statCard('Kapasitas port', ui.num(totalKap), { icon: 'layers', color: '#8b5cf6' })}
      ${ui.statCard('Terpakai', ui.num(totalPakai), { icon: 'wifi', color: '#f59e0b', foot: totalKap ? Math.round(totalPakai / totalKap * 100) + '% utilisasi' : '' })}
      ${ui.statCard('Sisa port', ui.num(Math.max(0, totalKap - totalPakai)), { icon: 'check', color: '#22c55e' })}
    </div>
    <section class="card"><header class="card-head"><div><h2>Kapasitas ODP</h2><p>Okupansi per titik distribusi</p></div>
      <a class="btn btn-sm btn-ghost" href="${base}/admin/odp">Kelola ODP</a></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Kode' }, { label: 'ODC' }, { label: 'Area' }, { label: 'Kapasitas', cls: 'num' }, { label: 'Terpakai', cls: 'num' }, { label: 'Utilisasi' }, { label: '', cls: 'act-cell' }],
        odp.map(x => {
          const kap = x.kapasitas || x.port_total || 1;
          const pct = Math.min(100, Math.round((x.dipakai / kap) * 100));
          return { cells: [
            { html: `<strong class="mono">${ui.esc(x.kode)}</strong>` }, { html: ui.esc(x.odc_kode || '-') }, { html: ui.esc(x.area_nama || '-') },
            { html: ui.num(x.kapasitas), cls: 'num' }, { html: ui.num(x.dipakai), cls: 'num' },
            { html: `<div class="progress ${pct > 85 ? 'warn' : ''}" style="min-width:90px"><i style="width:${pct}%"></i></div><span class="small muted">${pct}%</span>` },
            { html: `<a class="btn btn-xs btn-ghost" href="${base}/admin/odp/${x.id}">Detail</a>`, cls: 'act-cell' }
          ] };
        }), { empty: 'Belum ada ODP.' })}
    </div></section>`;
    return res.send(ui.layoutAdmin(res, { title: 'Daftar Layanan', subtitle: 'Kapasitas ODP', body }));
  }

  /* ---------------------------------------------------- tab analytics */
  if (tab === 'analytics') {
    const perStatus = db.prepare('SELECT status, COUNT(*) AS n FROM layanan GROUP BY status').all();
    const perPaket = db.prepare(`SELECT pk.nama, COUNT(l.id) AS n, COALESCE(SUM(l.tarif),0) AS nilai FROM paket pk
      LEFT JOIN layanan l ON l.paket_id = pk.id AND l.status = 'aktif' GROUP BY pk.id ORDER BY n DESC`).all();
    const perRouter = db.prepare(`SELECT COALESCE(m.nama,'Tanpa router') AS nama, COUNT(l.id) AS n
      FROM layanan l LEFT JOIN mikrotik m ON m.id = l.mikrotik_id GROUP BY l.mikrotik_id ORDER BY n DESC`).all();
    const perArea = db.prepare(`SELECT COALESCE(a.nama,'Tanpa area') AS nama, COUNT(l.id) AS n FROM layanan l
      LEFT JOIN area a ON a.id = l.area_id GROUP BY l.area_id ORDER BY n DESC LIMIT 10`).all();
    const totalAktif = perStatus.reduce((s, x) => s + (x.status === 'aktif' ? x.n : 0), 0);
    const total = perStatus.reduce((s, x) => s + x.n, 0) || 1;
    const arpu = db.prepare("SELECT COALESCE(AVG(tarif),0) AS v FROM layanan WHERE status='aktif'").get().v;
    const body = `${tabBar}
    <div class="grid-4" style="margin-bottom:20px">
      ${ui.statCard('Layanan aktif', ui.num(totalAktif), { icon: 'wifi', color: '#0ea5e9', foot: Math.round(totalAktif / total * 100) + '% dari total' })}
      ${ui.statCard('ARPU', ui.rp(arpu), { icon: 'wallet', color: '#14b8a6' })}
      ${ui.statCard('MRR (tarif aktif)', ui.rp(db.prepare("SELECT COALESCE(SUM(tarif),0) AS v FROM layanan WHERE status='aktif'").get().v), { icon: 'chart', color: '#8b5cf6' })}
      ${ui.statCard('Belum sinkron router', ui.num(counts.unsync), { icon: 'refresh', color: '#f59e0b', foot: `<a href="${base}/admin/layanan?sub=unsync">lihat daftar →</a>` })}
    </div>
    <div class="grid-3">
      <section class="card"><header class="card-head"><div><h2>Per Status</h2></div></header><div class="card-body">
        ${perStatus.map(s => `<div class="kv"><span class="k">${ui.statusLayanan(s.status)}</span><span class="v">${ui.num(s.n)}</span></div>`).join('') || ui.emptyState('Belum ada data.')}
      </div></section>
      <section class="card"><header class="card-head"><div><h2>Per Paket</h2></div></header><div class="card-body">
        ${perPaket.map(p => `<div class="kv"><span class="k">${ui.esc(p.nama)}</span><span class="v">${ui.num(p.n)} · ${ui.rp(p.nilai)}</span></div>`).join('') || ui.emptyState('Belum ada data.')}
      </div></section>
      <section class="card"><header class="card-head"><div><h2>Per Router</h2></div></header><div class="card-body">
        ${perRouter.map(p => `<div class="kv"><span class="k">${ui.esc(p.nama)}</span><span class="v">${ui.num(p.n)}</span></div>`).join('') || ui.emptyState('Belum ada data.')}
      </div></section>
    </div>
    <section class="card"><header class="card-head"><div><h2>Top Area</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Area' }, { label: 'Layanan', cls: 'num' }], perArea.map(a => ({ cells: [ui.esc(a.nama), { html: ui.num(a.n), cls: 'num' }] })), { empty: 'Belum ada data.' })}
    </div></section>`;
    return res.send(ui.layoutAdmin(res, { title: 'Daftar Layanan', subtitle: 'Analytics layanan', body }));
  }

  /* --------------------------------------------- sub: cek profil router */
  if (sub === 'profil') {
    const cek = req.query.cek === '1';
    const daftar = db.prepare(`${SELECT_ROWS} WHERE l.mikrotik_id IS NOT NULL AND l.pppoe_user <> '' ORDER BY m.nama, l.kode LIMIT 200`).all();
    const hasil = [];
    if (cek) {
      const byRouter = new Map();
      for (const row of daftar) {
        if (!byRouter.has(row.mikrotik_id)) byRouter.set(row.mikrotik_id, []);
        byRouter.get(row.mikrotik_id).push(row);
      }
      for (const [, rows] of byRouter) {
        const dev = db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(rows[0].mikrotik_id);
        if (!dev) continue;
        let secrets = null; let err = '';
        try { secrets = await mikrotik.pppSecrets(dev); } catch (e) { err = e.message; }
        for (const row of rows) {
          if (err) { hasil.push({ ...row, hasil: 'error', pesan: err }); continue; }
          const found = secrets.find(s => s.name === row.pppoe_user);
          if (!found) hasil.push({ ...row, hasil: 'hilang', pesan: 'Secret tidak ada di router' });
          else if (String(found.profile || '') !== String(row.profile_router || 'default')) {
            hasil.push({ ...row, hasil: 'beda', pesan: `Router: ${found.profile || '-'} · Aplikasi: ${row.profile_router || 'default'}` });
          } else if (found.disabled && row.status === 'aktif') hasil.push({ ...row, hasil: 'nonaktif', pesan: 'Secret dinonaktifkan di router' });
          else hasil.push({ ...row, hasil: 'ok', pesan: 'Profil sama' });
        }
      }
      const ringkas = hasil.reduce((acc, x) => { acc[x.hasil] = (acc[x.hasil] || 0) + 1; return acc; }, {});
      db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, detail, ip, created_at) VALUES (?,?,?,?,?,?,?)`)
        .run(req.user.id, req.user.nama, 'cek sinkron profil', 'layanan', JSON.stringify(ringkas), req.ip || '', nowISO());
    }
    const warna = { ok: 'green', beda: 'amber', hilang: 'red', nonaktif: 'slate', error: 'red' };
    const body = `
    ${ui.alertInfo(`Pemeriksaan membandingkan PPPoE profile di router dengan pengaturan aplikasi. ${daftar.length} layanan terhubung router siap diperiksa.`)}
    ${ui.toolbar(`<div class="row" style="gap:8px">
      <a class="btn btn-primary btn-sm" href="${base}/admin/layanan?sub=profil&cek=1">${ui.icon('refresh', 15)} Mulai cek profil</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/layanan">← Daftar layanan</a>
      <span class="spacer"></span><span class="small muted">maks. 200 layanan terhubung per pemeriksaan</span></div>`)}
    ${cek ? `<div class="grid-4" style="margin-bottom:18px">
      ${ui.statCard('Sama', ui.num(hasil.filter(x => x.hasil === 'ok').length), { icon: 'check', color: '#22c55e' })}
      ${ui.statCard('Beda profil', ui.num(hasil.filter(x => x.hasil === 'beda').length), { icon: 'warning', color: '#f59e0b' })}
      ${ui.statCard('Hilang di router', ui.num(hasil.filter(x => x.hasil === 'hilang').length), { icon: 'x', color: '#ef4444' })}
      ${ui.statCard('Nonaktif di router', ui.num(hasil.filter(x => x.hasil === 'nonaktif').length), { icon: 'power', color: '#64748b' })}
    </div>` : ''}
    <section class="card"><header class="card-head"><div><h2>Hasil Cek Sinkron Profile</h2><p>${cek ? hasil.length + ' layanan diperiksa' : 'belum dijalankan'}</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'No. Layanan' }, { label: 'Customer' }, { label: 'PPPoE' }, { label: 'Profil aplikasi' }, { label: 'Hasil' }, { label: 'Keterangan' }],
        (cek ? hasil : []).map(x => ({ cells: [
          { html: `<a class="mono" href="${base}/admin/layanan/${x.id}">${ui.esc(x.kode)}</a>` },
          { html: ui.esc(x.pelanggan) }, { html: `<span class="mono">${ui.esc(x.pppoe_user)}</span>` },
          { html: ui.esc(x.profile_router || 'default') },
          { html: ui.badge(x.hasil, warna[x.hasil] || 'slate', true) },
          { html: `<span class="small">${ui.esc(x.pesan || '')}</span>` }
        ] })), { empty: cek ? 'Tidak ada layanan untuk diperiksa.' : 'Klik “Mulai cek profil” untuk membandingkan dengan router.' })}
    </div></section>`;
    return res.send(ui.layoutAdmin(res, { title: 'Daftar Layanan', subtitle: 'Cek sinkron profile', body }));
  }

  /* ------------------------------------------- sub: statistik layanan */
  if (sub === 'statistik') {
    const perStatus = db.prepare('SELECT status, COUNT(*) AS n, COALESCE(SUM(tarif),0) AS nilai FROM layanan GROUP BY status').all();
    const perPaket = db.prepare(`SELECT pk.nama, pk.kecepatan_down, COUNT(l.id) AS n, COALESCE(SUM(l.tarif),0) AS nilai
      FROM paket pk LEFT JOIN layanan l ON l.paket_id = pk.id AND l.status = 'aktif' GROUP BY pk.id ORDER BY n DESC`).all();
    const perArea = db.prepare(`SELECT COALESCE(a.nama,'Tanpa area') AS nama, COUNT(l.id) AS n FROM layanan l
      LEFT JOIN area a ON a.id = l.area_id WHERE l.status = 'aktif' GROUP BY l.area_id ORDER BY n DESC`).all();
    const sinkron = db.prepare('SELECT sinkron_status, COUNT(*) AS n FROM layanan GROUP BY sinkron_status').all();
    const totalNilai = perStatus.reduce((s, x) => s + x.nilai, 0);
    const body = `
    ${ui.toolbar(`<div class="row" style="gap:8px"><a class="btn btn-ghost btn-sm" href="${base}/admin/layanan">← Daftar layanan</a>
      <span class="spacer"></span><a class="btn btn-ghost btn-sm" href="${base}/admin/layanan?export=1">${ui.icon('download', 15)} Export semua</a></div>`)}
    <div class="grid-4" style="margin-bottom:20px">
      ${ui.statCard('Total layanan', ui.num(counts.layanan), { icon: 'wifi', color: '#0ea5e9' })}
      ${ui.statCard('Nilai tarif', ui.rp(totalNilai), { icon: 'wallet', color: '#14b8a6' })}
      ${ui.statCard('Isolir', ui.num(counts.isolir), { icon: 'warning', color: '#f59e0b' })}
      ${ui.statCard('Tanpa router', ui.num(db.prepare('SELECT COUNT(*) AS c FROM layanan WHERE mikrotik_id IS NULL').get().c), { icon: 'router', color: '#8b5cf6' })}
    </div>
    <div class="grid-2">
      <section class="card"><header class="card-head"><div><h2>Per Status</h2></div></header><div class="card-body flush">
        ${ui.tabel([{ label: 'Status' }, { label: 'Jumlah', cls: 'num' }, { label: 'Nilai tarif', cls: 'num' }],
          perStatus.map(s => ({ cells: [ui.statusLayanan(s.status), { html: ui.num(s.n), cls: 'num' }, { html: ui.rp(s.nilai), cls: 'num' }] })), { empty: 'Belum ada data.' })}
      </div></section>
      <section class="card"><header class="card-head"><div><h2>Status Sinkronisasi</h2></div></header><div class="card-body flush">
        ${ui.tabel([{ label: 'Status' }, { label: 'Jumlah', cls: 'num' }],
          sinkron.map(s => ({ cells: [ui.badge(s.sinkron_status, s.sinkron_status === 'ok' ? 'green' : s.sinkron_status === 'gagal' ? 'red' : 'slate'), { html: ui.num(s.n), cls: 'num' }] })), { empty: 'Belum ada data.' })}
      </div></section>
    </div>
    <div class="grid-2">
      <section class="card"><header class="card-head"><div><h2>Per Paket (aktif)</h2></div></header><div class="card-body flush">
        ${ui.tabel([{ label: 'Paket' }, { label: 'Jumlah', cls: 'num' }, { label: 'Nilai', cls: 'num' }],
          perPaket.map(p => ({ cells: [`${ui.esc(p.nama)} <span class="small muted">${p.kecepatan_down || 0} Mbps</span>`, { html: ui.num(p.n), cls: 'num' }, { html: ui.rp(p.nilai), cls: 'num' }] })), { empty: 'Belum ada data.' })}
      </div></section>
      <section class="card"><header class="card-head"><div><h2>Per Area (aktif)</h2></div></header><div class="card-body flush">
        ${ui.tabel([{ label: 'Area' }, { label: 'Jumlah', cls: 'num' }], perArea.map(a => ({ cells: [ui.esc(a.nama), { html: ui.num(a.n), cls: 'num' }] })), { empty: 'Belum ada data.' })}
      </div></section>
    </div>`;
    return res.send(ui.layoutAdmin(res, { title: 'Daftar Layanan', subtitle: 'Statistik layanan', body }));
  }

  /* -------------------------------------- sub: pengaturan layanan */
  if (sub === 'pengaturan') {
    const body = `
    ${ui.toolbar(`<div class="row" style="gap:8px"><a class="btn btn-ghost btn-sm" href="${base}/admin/layanan">← Daftar layanan</a></div>`)}
    <div class="grid-3">
      <section class="card span-2"><header class="card-head"><div><h2>Pengaturan Layanan</h2><p>Default saat membuat & menyinkronkan layanan</p></div></header>
        <div class="card-body"><form method="post" action="${base}/admin/layanan/pengaturan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid cols-3">
            ${ui.fld('PPP profile default', ui.input('profile_default', getSetting('layanan.profile_default', 'default')))} 
            ${ui.fld('Jumlah baris default', ui.select('tampil_default', [['15', '15'], ['25', '25'], ['50', '50'], ['100', '100']], getSetting('layanan.tampil_default', '15')))}
            ${ui.fld('Sinkron otomatis saat layanan dibuat', ui.select('auto_sync', [['1', 'Ya, kirim ke router'], ['0', 'Tidak']], getSetting('layanan.auto_sync', '0')))}
            ${ui.fld('Pola kode layanan', ui.input('kode_prefix', getSetting('layanan.kode_prefix', 'LYN')))} 
            ${ui.fld('Jatuh tempo default (tgl)', ui.input('jatuh_tempo', getSetting('billing.jatuh_tempo_hari', '10'), { type: 'number', min: 1, max: 28 }))}
            ${ui.fld('Zona waktu tampilan', ui.input('timezone', getSetting('situs.timezone', 'Asia/Jakarta'), { placeholder: 'Asia/Jakarta' }))}
          </div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan pengaturan</button></div>
        </form></div></section>
      <section class="card"><header class="card-head"><div><h2>Alat Bantu</h2></div></header><div class="card-body">
        <div class="stack">
          <a class="btn btn-ghost btn-block" href="${base}/admin/layanan?sub=double">${ui.icon('copy', 15)} Cek double sinkronisasi</a>
          <a class="btn btn-ghost btn-block" href="${base}/admin/layanan?sub=unsync">${ui.icon('refresh', 15)} Lihat layanan unsync</a>
          <a class="btn btn-ghost btn-block" href="${base}/admin/layanan?sub=ip">${ui.icon('globe', 15)} Audit IP statis</a>
          <form method="post" action="${base}/admin/layanan/kode-unik-semua">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="btn btn-ghost btn-block" data-confirm="Buat ulang semua kode unik layanan?">${ui.icon('refresh', 15)} Regenerasi semua kode unik</button>
          </form>
        </div>
      </div></section>
    </div>`;
    return res.send(ui.layoutAdmin(res, { title: 'Daftar Layanan', subtitle: 'Pengaturan layanan', body }));
  }

  /* --------------------------------------------------- tabel layanan */
  const tampil = util.toInt(req.query.tampil) || util.toInt(getSetting('layanan.tampil_default', '15'), 15);
  const size = Math.min(200, Math.max(5, tampil));
  const { page } = util.pageInfo({ page: req.query.page }, size);
  const offset = (page - 1) * size;
  const { where, params } = filterSql(req.query, sub);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    LEFT JOIN mikrotik m ON m.id = l.mikrotik_id${where}`).get(...params).c;
  const rows = db.prepare(`${SELECT_ROWS}${where} ORDER BY l.id DESC LIMIT ? OFFSET ?`).all(...params, size, offset);

  if (req.query.export === '1') {
    const semua = req.query.kolom === 'semua';
    const headers = ['No', 'No. Layanan', 'Customer', 'Status', 'Coverage', 'ODC', 'ODP', 'Port ODP', 'Serial ONT',
      'Paket', 'Router', 'PPPoE user', 'Profile', 'Harga', 'Kode Unik', 'Koordinat', 'Register Layanan', 'Sinkron'];
    if (semua) headers.push('IP Statis', 'Area kode', 'ODP', 'Telepon', 'Media');
    const data = rows.map((l, i) => {
      const base6 = [offset + i + 1, l.kode, l.pelanggan, l.status, l.area_nama || '', l.odc_kode || '', l.odp_kode || '',
        l.port_odp || '', l.serial_number || '', l.paket_nama || '',
        routerLabel(l), l.pppoe_user || '', l.profile_router || 'default', l.tarif, l.kode_unik,
        l.koordinat || '', l.tanggal_aktif, l.sinkron_status];
      if (semua) base6.push(l.ip_statis || '', l.kode_area || '', l.odp_kode || '', l.telepon || '', l.media_nama || '');
      return base6;
    });
    if (req.query.format === 'excel') {
      const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
      const html = `<html><head><meta charset="utf-8"></head><body><table border="1"><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr>
        ${data.map(row => `<tr>${row.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
      res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="daftar-layanan.xls"');
      return res.send('\uFEFF' + html);
    }
    return util.csv(res, 'daftar-layanan.csv', headers, data);
  }

  const pages = Math.max(1, Math.ceil(total / size));
  const qs = (patch = {}) => {
    const p = new URLSearchParams();
    const src = { ...req.query, ...patch };
    for (const k of ['sub', 'area', 'status', 'media', 'router', 'berdasarkan', 'kata', 'tampil', 'page', 'lunas', 'tagihan',
      'f_area', 'f_kode', 'f_nama', 'f_odc', 'f_odp', 'f_serial', 'f_paket', 'f_unik']) {
      if (src[k] != null && src[k] !== '') p.set(k, src[k]);
    }
    return `${base}/admin/layanan?${p.toString()}`;
  };
  const kata = String(req.query.kata || req.query.q || '');
  const berdasarkan = req.query.berdasarkan || 'nama';

  /* Form GET filter ini juga menjadi pemilik input pada baris filter kolom di
     header tabel (atribut form="filter-layanan"). Satu form = semua filter
     tersimpan bersama saat salah satu diubah. */
  const filterBar = `<form class="filter-bar" method="get" action="${base}/admin/layanan" id="filter-layanan">
    <input type="hidden" name="sub" value="${ui.esc(sub)}">
    <label class="fb"><span>Tampil</span>
      <select class="input" name="tampil" data-autosubmit>${[15, 25, 50, 100].map(n => `<option value="${n}"${size === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="fb"><span>Area</span>
      <select class="input" name="area"><option value="">Semua Area</option>${o.area.map(a => `<option value="${a.id}"${String(req.query.f_area || req.query.area) === String(a.id) ? ' selected' : ''}>${ui.esc(a.nama)}</option>`).join('')}</select></label>
    <label class="fb"><span>Status</span>
      <select class="input" name="status"><option value="">Semua Status</option>${STATUS_LIST.map(s => `<option value="${s}"${req.query.status === s ? ' selected' : ''}>${s}</option>`).join('')}</select></label>
    <label class="fb"><span>Media</span>
      <select class="input" name="media"><option value="">Semua Media Koneksi</option>${o.media.map(m => `<option value="${m.id}"${String(req.query.media) === String(m.id) ? ' selected' : ''}>${ui.esc(m.nama)}</option>`).join('')}</select></label>
    <label class="fb"><span>Router</span>
      <select class="input" name="router"><option value="">Semua Mikrotik</option>
        ${o.router.map(m => `<option value="${m.id}"${String(req.query.router) === String(m.id) ? ' selected' : ''}>${ui.esc(m.nama)}</option>`).join('')}
        <option value="tanpa"${req.query.router === 'tanpa' ? ' selected' : ''}>Tanpa router</option></select></label>
    <label class="fb"><span>Cari Berdasarkan</span>
      <select class="input" name="berdasarkan">${[['nama', 'Nama pelanggan'], ['kode', 'No. Layanan'], ['pppoe', 'User PPPoE'], ['telepon', 'Telepon'], ['koordinat', 'Koordinat'], ['kode_unik', 'Kode unik'], ['router', 'Nama router']]
        .map(([v, l]) => `<option value="${v}"${berdasarkan === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="fb"><span>Kata Kunci</span>
      <input class="input" name="kata" value="${ui.esc(kata)}" placeholder="Cari no layanan, pelanggan, PPPoE"></label>
    <div class="fb fb-aksi"><span>Aksi</span><button class="btn btn-primary btn-sm" type="submit">${ui.icon('search', 15)} Cari</button></div>
  </form>`;

  const toolbar = `<div class="svc-toolbar">
    <a class="btn btn-teal btn-sm" href="${base}/admin/layanan/baru">${ui.icon('plus', 15)} Tambah</a>
    <a class="btn btn-ghost btn-sm" href="${base}/admin/billing/scan">${ui.icon('qr', 15)} Scan Kartu</a>
    ${menuExport(res, req.query)}
    ${menuKolom()}
    <a class="btn btn-ghost btn-sm" href="${base}/admin/layanan?sub=unsync">${ui.icon('warning', 15)} Laporkan Sinkronisasi Tertinggal</a>
    <a class="btn btn-ghost btn-sm" href="${base}/admin/billing/massal">${ui.icon('layers', 15)} Update Massal</a>
    <button class="btn btn-ghost btn-sm" type="submit" form="form-layanan" name="action" value="update-profile">${ui.icon('refresh', 15)} Update User Profile</button>
    <button class="btn btn-danger btn-sm" type="submit" form="form-layanan" name="action" value="hapus"
      data-confirm="Hapus layanan yang dipilih? Tindakan tidak bisa dibatalkan.">${ui.icon('trash', 15)} Hapus Terpilih</button>
    <button class="btn btn-ghost btn-sm" type="submit" form="form-layanan" name="action" value="cetak-kartu">${ui.icon('printer', 15)} Cetak Kartu Terpilih</button>
  </div>`;

  const daftarOdc = db.prepare('SELECT id, kode, nama FROM odc ORDER BY kode').all();
  const daftarOdp = db.prepare('SELECT id, kode, nama, odc_id FROM odp ORDER BY kode').all();
  const optOdc = daftarOdc.map(c => `<option value="${c.id}"${String(req.query.f_odc) === String(c.id) ? ' selected' : ''}>${ui.esc(c.kode)}</option>`).join('');
  const optOdp = daftarOdp.map(o2 => `<option value="${o2.id}" data-odc="${o2.odc_id || ''}"${String(req.query.f_odp) === String(o2.id) ? ' selected' : ''}>${ui.esc(o2.kode)}</option>`).join('');
  const optArea = o.area.map(a => `<option value="${a.id}"${String(req.query.f_area) === String(a.id) ? ' selected' : ''}>${ui.esc(a.nama)}</option>`).join('');
  const optPaket = o.paket.map(pk => `<option value="${pk.id}"${String(req.query.f_paket) === String(pk.id) ? ' selected' : ''}>${ui.esc(pk.nama)}</option>`).join('');
  /* Input baris filter kolom memakai atribut form="filter-layanan" agar ikut
     form GET filter (bukan form POST tabel — form tidak boleh bersarang). */
  const fInp = (nama, placeholder, lebar) => `<input class="col-inp" form="filter-layanan" name="${nama}"
    value="${ui.esc(req.query[nama] || '')}" placeholder="${ui.esc(placeholder || '')}" autocomplete="off"
    data-autosubmit${lebar ? ` style="min-width:${lebar}px"` : ''}>`;
  const fSel = (nama, semuaLabel, opsi) => `<select class="col-inp" form="filter-layanan" name="${nama}" data-autosubmit>
    <option value="">${ui.esc(semuaLabel)}</option>${opsi}</select>`;

  const kodeUnikCss = 'background:#fef3c7;color:#92400e;border:1px solid #fcd34d;font-weight:700;border-radius:5px;padding:2px 7px;font-size:11.5px';
  // Data untuk modal “Kirim pesan WhatsApp” pada kolom Aksi (permintaan #4).
  const namaTpl = db.prepare('SELECT kode, nama FROM wa_template WHERE aktif = 1 ORDER BY nama').all();
  const tujuanWa = (() => {
    try {
      const rows = db.prepare('SELECT kode, nama FROM wa_tujuan WHERE aktif = 1 ORDER BY urutan, kode').all();
      if (rows.length) return rows;
    } catch (e) { /* tabel belum ada */ }
    return [{ kode: 'semua', nama: 'Semua' }];
  })();

  /* Kolom Aksi memakai tombol `form="form-layanan"` + `data-id` (single_id diisi
     skrip di bawah). JANGAN menaruh <form> POST di dalam tabel: tag <form>
     bersarang dibuang browser sehingga input _csrf berbaris menumpuk di form
     induk (nilai _csrf menjadi array) dan tombol menjalankan aksi yang salah. */
  const tabel = `<form method="post" action="${base}/admin/layanan/bulk" id="form-layanan">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <div class="table-wrap"><table class="table svc-table" data-col-table="layanan">
      <thead>
      <tr>
        <th style="width:34px"><input type="checkbox" data-check-all="layanan" aria-label="Pilih semua"></th>
        <th>No</th><th>No. Layanan</th><th>Customer</th>
        <th data-col="status">Status</th><th data-col="coverage">Coverage</th>
        <th data-col="odc">ODC</th><th data-col="odp">ODP</th><th data-col="serial">Serial ONT</th>
        <th data-col="paket">Paket</th>
        <th data-col="router">Mikrotik</th><th data-col="harga" class="num">Harga</th>
        <th data-col="kode_unik">Kode Unik</th><th data-col="koordinat">Koordinat</th>
        <th data-col="register">Register Layanan</th><th class="act-cell">Aksi</th>
      </tr>
      <tr class="th-filter">
        <th><a class="thf-reset" href="${base}/admin/layanan?sub=${ui.esc(sub)}" title="Bersihkan semua filter kolom"
          aria-label="Bersihkan filter kolom">${ui.icon('x', 12)}</a></th>
        <th></th>
        <th>${fInp('f_kode', 'no. layanan')}</th>
        <th>${fInp('f_nama', 'nama pelanggan')}</th>
        <th></th>
        <th>${fSel('f_area', 'semua area', optArea)}</th>
        <th>${fSel('f_odc', 'semua ODC', `${optOdc}<option value="tanpa"${String(req.query.f_odc) === 'tanpa' ? ' selected' : ''}>tanpa ODC</option>`)}</th>
        <th>${fSel('f_odp', 'semua ODP', `${optOdp}<option value="tanpa"${String(req.query.f_odp) === 'tanpa' ? ' selected' : ''}>tanpa ODP</option>`)}</th>
        <th>${fInp('f_serial', 'serial ONT')}</th>
        <th>${fSel('f_paket', 'semua paket', optPaket)}</th>
        <th></th>
        <th></th>
        <th>${fInp('f_unik', 'kode unik')}</th>
        <th></th>
        <th></th>
        <th class="act-cell"></th>
      </tr>
      </thead>
      <tbody>
      ${rows.length ? rows.map((l, i) => {
        const titik = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(l.koordinat || '');
        const peta = titik ? `https://www.google.com/maps/dir/?api=1&destination=${titik[1]},${titik[2]}` : '';
        return `<tr>
          <td><input type="checkbox" name="ids" value="${l.id}" data-check-row="layanan" aria-label="Pilih ${ui.esc(l.kode)}"></td>
          <td>${offset + i + 1}</td>
          <td><a class="mono" href="${base}/admin/layanan/${l.id}">${ui.esc(l.kode)}</a>
            ${l.sinkron_status !== 'ok' ? '<span class="sub muted">belum sinkron</span>' : ''}</td>
          <td><a href="${base}/admin/pelanggan/${l.pelanggan_id}" style="color:var(--teal);font-weight:600">${ui.esc(l.pelanggan)}</a>
            ${l.telepon ? `<span class="sub">${ui.esc(l.telepon)}</span>` : ''}</td>
          <td data-col="status">${ui.statusLayanan(l.status)}</td>
          <td data-col="coverage">${ui.esc(l.area_nama || '-')}</td>
          <td data-col="odc">${l.odc_kode
            ? `<a class="mono small" href="${base}/admin/odp?tab=odc&q_odc=${encodeURIComponent(l.odc_kode)}">${ui.esc(l.odc_kode)}</a>`
            : '<span class="muted small">-</span>'}</td>
          <td data-col="odp">${l.odp_kode
            ? `<a class="mono small" href="${base}/admin/odp?tab=odp&q_odp=${encodeURIComponent(l.odp_kode)}">${ui.esc(l.odp_kode)}</a>${l.port_odp ? `<span class="sub">port ${ui.esc(l.port_odp)}</span>` : ''}`
            : '<span class="muted small">-</span>'}</td>
          <td data-col="serial">${l.serial_number
            ? `<span class="mono small">${ui.esc(l.serial_number)}</span>${l.olt_port ? `<span class="sub">ONU ${ui.esc(l.olt_port)}</span>` : ''}`
            : '<span class="muted small">-</span>'}</td>
          <td data-col="paket">${ui.esc(l.paket_nama || '-')}${l.kecepatan_down ? `<span class="sub">${l.kecepatan_down} Mbps</span>` : ''}</td>
          <td data-col="router">${l.router_nama
            ? `<span class="sub">Router:</span><strong class="mono" style="font-size:11.5px">${ui.esc(routerLabel(l))}</strong>
               <span class="sub">User/Profile:</span><span class="mono" style="font-size:11.5px">${ui.esc(l.pppoe_user || '-')} / ${ui.esc(l.profile_router || 'default')}</span>`
            : '<span class="muted small">belum terhubung</span>'}</td>
          <td data-col="harga" class="num">${(() => {
            const h = billing.hitungTagihan(l, { periode: ui.periodeSekarang() });
            const rinci = [`${h.promo ? 'harga promo' : 'harga'} ${ui.rp(h.jumlah)}`, h.kode_unik ? `kode unik ${ui.rp(h.kode_unik)}` : '',
              h.pajak ? `pajak ${ui.rp(h.pajak)}` : ''].filter(Boolean).join('<br>');
            return `${ui.rp(h.total)}<span class="sub">${rinci}${h.promo ? `<br><span class="badge" style="--b-bg:#ede9fe;--b-ink:#5b21b6">${ui.esc(h.promo_nama)}</span>` : ''}</span>`;
          })()}</td>
          <td data-col="kode_unik"><span style="${kodeUnikCss}">${ui.esc(l.kode_unik || '-')}</span></td>
          <td data-col="koordinat">${titik
            ? `<span class="mono small">${ui.esc(`${titik[1]}, ${titik[2]}`)}</span>${peta ? `<a class="badge rute-badge" href="${peta}" target="_blank" rel="noopener" style="--b-bg:#dcfce7;--b-ink:#15803d;margin-top:3px;display:inline-flex">${ui.icon('map', 12)} Rute</a>` : ''}`
            : '<span class="muted small">belum ada</span>'}</td>
          <td data-col="register">${ui.tgl(l.tanggal_aktif)}<span class="sub">${ui.esc(durasiSejak(l.tanggal_aktif))}</span></td>
          <td class="act-cell"><div class="acts">
            <a class="act" href="${base}/admin/layanan/${l.id}" title="Detail layanan">${ui.icon('eye', 15)}</a>
            <button class="act" type="submit" form="form-layanan" name="action" value="sinkron-satu" formnovalidate
              title="Sinkron ke router" data-id="${l.id}" data-form-profile="${ui.esc(l.profile_router || 'default')}">${ui.icon('refresh', 15)}</button>
            <button class="act" type="submit" form="form-layanan" name="action" formnovalidate
              value="${l.status === 'aktif' ? 'isolir' : 'aktifkan'}" data-id="${l.id}"
              title="${l.status === 'aktif' ? 'Isolir layanan' : 'Aktifkan layanan'}">${ui.icon('power', 15)}</button>
            ${res.locals.can('layanan.kirim-wa') ? `<button class="act" type="button" title="Kirim pesan WhatsApp (template & tujuan)"
              data-wa-layanan="${l.id}" data-wa-kode="${ui.esc(l.kode)}" data-wa-nama="${ui.esc(l.pelanggan)}"
              data-wa-telepon="${ui.esc(l.telepon || '')}">${ui.icon('chat', 15)}</button>` : ''}
            <button class="act danger" type="submit" form="form-layanan" name="action" value="hapus"
              data-id="${l.id}" formnovalidate title="Hapus layanan"
              data-confirm="Hapus layanan ${ui.esc(l.kode)}?">${ui.icon('trash', 15)}</button>
          </div></td>
        </tr>`;
      }).join('') : `<tr><td colspan="16">${ui.emptyState('Tidak ada layanan pada filter ini.')}</td></tr>`}
      </tbody>
    </table></div>
    <input type="hidden" name="profile" id="bulk-profile" value="default">
    <input type="hidden" name="single_id" id="bulk-single-id" value="">
    <div class="svc-foot">
      <span class="small muted">${rows.length ? `${offset + 1}–${offset + rows.length}` : 0} dari ${ui.num(total)} layanan</span>
      <span class="spacer"></span>
      ${ui.pager(res, '/admin/layanan', page, pages, {
        sub, area: req.query.area, status: req.query.status, media: req.query.media, router: req.query.router,
        berdasarkan, kata, tampil: size, lunas: req.query.lunas, tagihan: req.query.tagihan,
        f_area: req.query.f_area, f_kode: req.query.f_kode, f_nama: req.query.f_nama, f_odc: req.query.f_odc,
        f_odp: req.query.f_odp, f_serial: req.query.f_serial, f_paket: req.query.f_paket, f_unik: req.query.f_unik
      })}
    </div>
  </form>`;

  /* Penanda filter “Layanan Lunas” (dari kartu dashboard) supaya jelas kenapa
     daftar berisi sebagian layanan saja. */
  const lunasAktif = /^\d{4}-\d{2}$/.test(String(req.query.lunas || '')) ? String(req.query.lunas) : '';
  const bannerLunas = lunasAktif
    ? `<div class="alert info" style="margin-bottom:14px">${ui.icon('check', 17)}
        <span>Menampilkan <strong>${String(req.query.tagihan || '') === 'belum' ? 'layanan yang belum lunas' : 'layanan lunas'}</strong>
        pada periode <strong>${ui.periodeLabel(lunasAktif)}</strong> — ${ui.num(total)} layanan.
        <a href="${base}/admin/layanan">Tampilkan semua layanan</a></span></div>`
    : '';

  const body = `${tabBar}
  ${subTab(sub, req.query, counts)}
  ${toolbar}
  ${filterBar}
  ${bannerLunas}
  ${ui.flashHtml(res.locals.flash)}
  <section class="card"><div class="card-body flush">${tabel}</div></section>
  ${modalWa(namaTpl, tujuanWa)}
  <script>
  window.WA_LAYANAN = ${JSON.stringify({
    base: base,
    templates: namaTpl.map(t => ({ kode: t.kode, nama: t.nama })),
    tujuan: tujuanWa.map(t => ({ kode: t.kode, nama: t.nama }))
  })};
  </script>
  <script>
  (function () {
    /* Pilihan ODP menyempit mengikuti ODC yang dipilih pada baris filter kolom,
       supaya mencari perangkat tidak perlu menebak. */
    var fOdc = document.querySelector('[name="f_odc"]');
    var fOdp = document.querySelector('[name="f_odp"]');
    if (fOdc && fOdp) {
      var semua = Array.prototype.slice.call(fOdp.querySelectorAll('option[data-odc]'));
      function saring() {
        var pilih = fOdc.value;
        var nilai = fOdp.value;
        semua.forEach(function (op) {
          var cocok = !pilih || pilih === 'tanpa' || String(op.getAttribute('data-odc') || '') === String(pilih);
          op.hidden = !cocok;
          op.disabled = !cocok && op.value !== nilai;
        });
      }
      fOdc.addEventListener('change', saring);
      saring();
    }
    var bulk = document.getElementById('form-layanan');
    if (bulk) {
      bulk.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-id]');
        if (!btn) return;
        document.getElementById('bulk-single-id').value = btn.getAttribute('data-id');
        document.getElementById('bulk-profile').value = btn.getAttribute('data-form-profile') || 'default';
      });
    }
  })();
  </script>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Daftar Layanan', subtitle: `${ui.num(total)} layanan · tab ${sub}`, body,
    // JS untuk modal “Kirim pesan WhatsApp” pada kolom Aksi.
    script: `<script src="${base}/assets/js/layanan-wa.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/**
 * Modal “Kirim pesan WhatsApp” untuk satu layanan — dipakai kolom Aksi.
 * Template & Tujuan diambil dari pengaturan Template Pesan (bukan hardcode),
 * sehingga admin bisa memilih template dan grup tujuan sesuai kebutuhan.
 */
function modalWa(namaTpl, tujuanWa) {
  return `<dialog class="modal" id="modal-wa-layanan" aria-labelledby="judul-wa-layanan">
    <form method="post" action="" id="form-wa-layanan">
      <input type="hidden" name="_csrf" value="">
      <header class="modal-head">
        <h2 id="judul-wa-layanan">Kirim Pesan WhatsApp</h2>
        <button class="icon-btn" type="button" data-close-modal aria-label="Tutup">${ui.icon('x', 16)}</button>
      </header>
      <div class="modal-body">
        <p class="small muted" id="wa-layanan-info">—</p>
        <div class="stack">
          ${ui.fld('Template pesan', `<select class="input" name="template" id="f-wa-template" required>
            ${namaTpl.map(t => `<option value="${ui.esc(t.kode)}">${ui.esc(t.nama)} (${ui.esc(t.kode)})</option>`).join('')}
          </select>`, 'Isi pesan memakai template ini (variabel otomatis diisi data layanan).')}
          ${ui.fld('Tujuan (grup)', `<select class="input" name="tujuan" id="f-wa-tujuan">
            ${tujuanWa.map(t => `<option value="${ui.esc(t.kode)}">${ui.esc(t.nama)}</option>`).join('')}
            <option value="tidak">— tidak kirim ke grup —</option>
          </select>`, 'Grup tujuan mengikuti pengaturan <strong>Pengaturan Tujuan</strong> di Template Pesan.')}
          ${ui.fldRaw('Kirim juga ke nomor', `<div class="stack" style="gap:6px">
            <label class="chk"><input type="checkbox" name="ke_pelanggan" value="1" id="f-wa-pelanggan"><span id="wa-layanan-nomor">Kirim ke nomor pelanggan</span></label>
            <input class="input" name="nomor" placeholder="Nomor tambahan (opsional)" autocomplete="off">
          </div>`, '')}
        </div>
      </div>
      <footer class="modal-foot">
        <button class="btn btn-ghost" type="button" data-close-modal>Batal</button>
        <button class="btn btn-primary">${ui.icon('send', 16)} Kirim pesan</button>
      </footer>
    </form>
  </dialog>`;
}

/* ------------------------------------------- kirim pesan WhatsApp layanan */

/**
 * Kirim pesan WhatsApp untuk satu layanan dari kolom **Aksi**.
 * Template & tujuan dipilih admin (data dari tabel `wa_template` & `wa_tujuan`),
 * sehingga isi pesan mengikuti pengaturan template dan grup yang dituju.
 *
 * Body: { template, tujuan, nomor? , ke_pelanggan? }
 *  - `template` : kode template (wajib, harus ada & aktif)
 *  - `tujuan`   : kode tujuan grup (wajib bila grup ada; boleh 'tidak' untuk hanya nomor)
 *  - `nomor`    : nomor tambahan (opsional)
 *  - `ke_pelanggan` : '1' → kirim juga ke nomor pelanggan layanan
 */
r.post('/layanan/:id(\\d+)/wa', auth.guard('layanan'), async (req, res) => {
  const l = db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id WHERE l.id = ?`).get(req.params.id);
  if (!l) return auth.go(res, '/admin/layanan', '', 'Layanan tidak ditemukan.');
  const notif = require('../lib/notif');
  const b = req.body || {};
  const kodeTpl = String(b.template || '').trim();
  const tpl = kodeTpl ? db.prepare('SELECT * FROM wa_template WHERE kode = ?').get(kodeTpl) : null;
  if (!kodeTpl || !tpl) return auth.go(res, '/admin/layanan', '', 'Template pesan WhatsApp wajib dipilih.');
  if (!Number(tpl.aktif)) return auth.go(res, '/admin/layanan', '', `Template "${tpl.nama}" berstatus nonaktif.`);

  const tujuan = String(b.tujuan || '').trim();
  const kePelanggan = String(b.ke_pelanggan) === '1';
  const nomorManual = String(b.nomor || '').trim();
  const ctx = notif.konteksPelanggan(l.pelanggan_id, l.id);
  const ref = `layanan-wa-${l.id}-${Date.now()}`;
  const hasil = [];
  let terkirim = 0;

  if (tujuan && tujuan !== 'tidak') {
    const out = await notif.keGrup(kodeTpl, ctx, { ref, tujuan, kejadian: `manual_${tujuan}` });
    hasil.push({ ke: `grup ${tujuan}`, ok: !!out.terkirim, message: out.message });
    terkirim += out.terkirim || 0;
  }
  const nomor = [kePelanggan ? (ctx.pelanggan && ctx.pelanggan.telepon) : '', nomorManual].filter(Boolean);
  for (const n of nomor) {
    const out = await notif.keNomor(n, kodeTpl, ctx, { ref: `${ref}-${n}`, tujuanAkun: 'pengumuman', kejadian: 'manual_layanan' });
    hasil.push({ ke: n, ok: !!out.ok, message: out.message });
    if (out.ok) terkirim++;
  }
  if (!hasil.length) {
    return auth.go(res, '/admin/layanan', '', 'Pilih tujuan grup atau centang “kirim ke nomor pelanggan”.');
  }
  const ringkas = hasil.map(h => `${h.ke}: ${h.ok ? 'terkirim' : 'gagal'}${h.ok ? '' : ' (' + h.message + ')'}`).join(' · ');
  auth.audit(req, 'kirim WA layanan', 'layanan', l.id, `${l.kode} · template ${kodeTpl} · ${ringkas}`.slice(0, 300));
  auth.go(res, `/admin/layanan?kata=${encodeURIComponent(l.kode)}&berdasarkan=kode`,
    terkirim ? `${l.kode}: ${terkirim} pesan terkirim. ${ringkas}` : '',
    terkirim ? '' : `Gagal mengirim. ${ringkas}`);
});

/* ---------------------------------------------------------- aksi massal */

r.post('/layanan/bulk', auth.guard('layanan'), async (req, res) => {
  const action = String(req.body.action || '');
  let ids = [];
  if (Array.isArray(req.body.ids)) ids = req.body.ids.map(x => util.toInt(x)).filter(Boolean);
  else if (req.body.ids) ids = [util.toInt(req.body.ids)].filter(Boolean);
  if (req.body.single_id) ids = [util.toInt(req.body.single_id)].filter(Boolean);
  const profile = String(req.body.profile || getSetting('layanan.profile_default', 'default'));

  if (!ids.length) return auth.go(res, '/admin/layanan', '', 'Pilih minimal satu layanan terlebih dahulu.');

  if (action === 'hapus') {
    let ok = 0; const gagal = [];
    for (const id of ids) {
      const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(id);
      if (!l) continue;
      const n = db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE layanan_id = ?').get(id).c;
      if (n) { gagal.push(`${l.kode} (${n} tagihan)`); continue; }
      db.prepare('DELETE FROM pemakaian WHERE layanan_id = ?').run(id);
      db.prepare('DELETE FROM layanan WHERE id = ?').run(id);
      ok++;
    }
    auth.audit(req, 'hapus layanan massal', 'layanan', null, `${ok} dihapus, ${gagal.length} gagal`);
    return auth.go(res, '/admin/layanan', ok ? `${ok} layanan dihapus.` : '',
      gagal.length ? `Tidak bisa dihapus (punya tagihan): ${gagal.slice(0, 4).join(', ')}${gagal.length > 4 ? '…' : ''}` : '');
  }

  if (action === 'cetak-kartu') {
    return res.redirect(`${res.locals.base}/admin/layanan/kartu?ids=${ids.join(',')}`);
  }

  if (action === 'update-profile' || action === 'sinkron-satu') {
    let sukses = 0; const gagal = [];
    for (const id of ids) {
      const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(id);
      if (!l) continue;
      if (!l.pppoe_user) { gagal.push(`${l.kode} (tanpa PPPoE)`); continue; }
      const dev = l.mikrotik_id
        ? db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(l.mikrotik_id)
        : db.prepare('SELECT * FROM mikrotik WHERE aktif = 1 ORDER BY id LIMIT 1').get();
      if (!dev) { gagal.push(`${l.kode} (tanpa router)`); continue; }
      const pakaiProfil = profile !== 'default' ? profile : (l.profile_router || 'default');
      try {
        const out = await mikrotik.upsertSecret(dev, { name: l.pppoe_user, password: l.pppoe_pass, profile: pakaiProfil, disabled: l.status !== 'aktif' });
        db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ?, profile_router = ?, mikrotik_id = ? WHERE id = ?')
          .run(out.ok ? 'ok' : 'gagal', nowISO(), String(out.message || '').slice(0, 300), pakaiProfil, dev.id, l.id);
        if (out.ok) sukses++; else gagal.push(`${l.kode} (${out.message})`);
      } catch (err) {
        db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?')
          .run('gagal', nowISO(), String(err.message).slice(0, 300), l.id);
        gagal.push(`${l.kode} (${err.message})`);
      }
    }
    auth.audit(req, 'update user profile', 'layanan', null, `${sukses} sukses, ${gagal.length} gagal`);
    return auth.go(res, '/admin/layanan', sukses ? `${sukses} layanan disinkronkan ke router (profile ${profile}).` : '',
      gagal.length ? `Gagal: ${gagal.slice(0, 4).join('; ')}${gagal.length > 4 ? '…' : ''}` : '');
  }

  if (action === 'isolir' || action === 'aktifkan') {
    /* Isolir / aktifkan massal BENAR-BENAR dijalankan ke router:
       • isolir  → aksi sesuai `layanan.aksi_isolir` (EXPIRED / disable semua secret
         pelanggan / putus sesi) lewat `isolirSatu()`
       • aktifkan → profil PPPoE kembali ke profil paket + secret diaktifkan + sesi
         diputus, tanpa mensyaratkan tagihan lunas (admin menekan tombol ini sengaja)
       Dibatasi 40 layanan per klik agar tidak menahan satu permintaan terlalu lama. */
    const isolirLib = require('../lib/isolir');
    let ok = 0; const gagal = [];
    for (const id of ids.slice(0, 40)) {
      const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(id);
      if (!l) continue;
      if (action === 'isolir') {
        const pel = db.prepare('SELECT nama FROM pelanggan WHERE id = ?').get(l.pelanggan_id);
        const out = await isolirLib.isolirSatu({ ...l, pelanggan: (pel && pel.nama) || '' }, req.user.nama);
        if (out.ok) ok++; else gagal.push(`${l.kode} (${out.pesan})`);
      } else {
        const out = await isolirLib.aktifkanSatu(l, req.user.nama, 'Aktifkan massal dari Daftar Layanan');
        if (out.ok) ok++; else gagal.push(`${l.kode} (${out.message})`);
      }
    }
    const sisa = Math.max(0, ids.length - 40);
    auth.audit(req, `${action} massal`, 'layanan', null, `${ok} sukses, ${gagal.length} gagal`);
    return auth.go(res, '/admin/layanan',
      `${ok} layanan ${action === 'isolir' ? 'diisolir' : 'diaktifkan'} (diproses ke router).`
        + (gagal.length ? ` ${gagal.length} gagal.` : '')
        + (sisa ? ` ${sisa} layanan belum diproses (maks 40 per klik) — ulangi untuk sisanya.` : ''),
      gagal.length ? `Gagal: ${gagal.slice(0, 4).join('; ')}${gagal.length > 4 ? '…' : ''}` : '');
  }

  auth.go(res, '/admin/layanan', '', 'Aksi tidak dikenal.');
});

/* --------------------------------------------------------- kartu cetak */

r.get('/layanan/kartu', auth.guard('layanan'), async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(x => util.toInt(x)).filter(Boolean);
  const rows = ids.length
    ? db.prepare(`SELECT l.*, p.nama AS pelanggan, pk.nama AS paket_nama, a.nama AS area_nama, m.nama AS router_nama
        FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id LEFT JOIN paket pk ON pk.id = l.paket_id
        LEFT JOIN area a ON a.id = l.area_id LEFT JOIN mikrotik m ON m.id = l.mikrotik_id
        WHERE l.id IN (${ids.map(() => '?').join(',')})`).all(...ids)
    : [];
  const QRCode = require('qrcode');
  const kartu = [];
  for (const l of rows) {
    let qr = '';
    try { qr = await QRCode.toDataURL(`${res.locals.base}/admin/layanan/${l.id}`, { margin: 1, width: 220 }); } catch (e) { qr = ''; }
    kartu.push({ ...l, qr });
  }
  res.send(`<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Cetak Kartu Layanan</title><link rel="stylesheet" href="${res.locals.base}/assets/css/app.css?v=${res.locals.assetVersion}">
  <style>body{background:var(--bg);padding:20px}.kartu-grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));max-width:1000px;margin:0 auto}
  .kartu{border:1px solid var(--line);border-radius:12px;padding:14px;background:var(--surface);text-align:center}
  @media print{body{background:#fff}.no-print{display:none}.kartu{break-inside:avoid}}</style></head><body>
  <div class="no-print" style="max-width:1000px;margin:0 auto 14px;display:flex;gap:8px">
    <button class="btn btn-primary btn-sm" data-print>Cetak</button>
    <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/layanan">Kembali</a></div>
  <div class="kartu-grid">${kartu.map(l => `<div class="kartu">
      <strong style="font-size:13px">${ui.esc(res.locals.situsNama)}</strong>
      <div style="font-size:11px;color:var(--muted)">Kartu Layanan</div>
      ${l.qr ? `<img src="${l.qr}" alt="QR ${ui.esc(l.kode)}" style="width:120px;height:120px;margin:8px auto;display:block">` : ''}
      <div style="font-weight:700;font-size:13px">${ui.esc(l.pelanggan)}</div>
      <div class="mono" style="font-size:11.5px">${ui.esc(l.kode)}</div>
      <div style="font-size:11.5px;color:var(--muted)">${ui.esc(l.paket_nama || '')} · ${ui.esc(l.area_nama || '')}</div>
      <div style="font-size:11px;margin-top:4px">Kode unik <strong>${ui.esc(l.kode_unik || '-')}</strong></div>
    </div>`).join('') || '<p>Tidak ada layanan dipilih.</p>'}</div>
  <script src="${res.locals.base}/assets/js/app.js?v=${res.locals.assetVersion}"></script>
  </body></html>`);
});

/* --------------------------------------------------- kode unik & setting */

r.post('/layanan/:id(\\d+)/kode-unik', auth.guard('layanan'), (req, res) => {
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(req.params.id);
  if (!l) return auth.go(res, '/admin/layanan', '', 'Layanan tidak ditemukan.');
  const baru = kodeUnikBaru(l.id);
  db.prepare('UPDATE layanan SET kode_unik = ? WHERE id = ?').run(baru, l.id);
  auth.audit(req, 'regenerasi kode unik', 'layanan', l.id, `${l.kode_unik} → ${baru}`);
  auth.go(res, `/admin/layanan/${l.id}`, `Kode unik layanan ${l.kode} menjadi ${baru}.`);
});

r.post('/layanan/kode-unik-semua', auth.guard('layanan'), (req, res) => {
  const rows = db.prepare('SELECT id FROM layanan').all();
  const tx = db.transaction(() => {
    for (const row of rows) db.prepare('UPDATE layanan SET kode_unik = ? WHERE id = ?').run(kodeUnikBaru(row.id), row.id);
  });
  tx();
  auth.audit(req, 'regenerasi kode unik massal', 'layanan', null, `${rows.length} layanan`);
  auth.go(res, '/admin/layanan?sub=pengaturan', `${rows.length} kode unik dibuat ulang.`);
});

r.post('/layanan/pengaturan', auth.guard('layanan'), (req, res) => {
  const b = req.body;
  if (b.profile_default != null) setSetting('layanan.profile_default', b.profile_default);
  if (b.tampil_default != null) setSetting('layanan.tampil_default', String(util.toInt(b.tampil_default, 15)));
  if (b.auto_sync != null) setSetting('layanan.auto_sync', b.auto_sync === '1' ? '1' : '0');
  if (b.kode_prefix != null) setSetting('layanan.kode_prefix', String(b.kode_prefix).slice(0, 8).toUpperCase());
  if (b.jatuh_tempo != null) setSetting('billing.jatuh_tempo_hari', String(util.toInt(b.jatuh_tempo, 10)));
  if (b.timezone != null) setSetting('situs.timezone', String(b.timezone).slice(0, 40));
  auth.audit(req, 'ubah pengaturan layanan', 'settings', null, 'Pengaturan layanan');
  auth.go(res, '/admin/layanan?sub=pengaturan', 'Pengaturan layanan disimpan.');
});

module.exports = r;
module.exports.durasiSejak = durasiSejak;
module.exports.routerLabel = routerLabel;

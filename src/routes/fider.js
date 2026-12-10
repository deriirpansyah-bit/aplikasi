'use strict';

/**
 * Menu **Jaringan → Fider**.
 *
 * Fider = jalur kabel feeder dari OLT menuju ODC. Satu baris `fider` berisi
 * **nama fider**, **jumlah port**, OLT induk, dan **cakupan area** (yang juga
 * menentukan ODC mana yang boleh memakai fider tersebut).
 *
 * ODC terhubung ke fider lewat `odc.fider_id` + `odc.port_fider`; jumlah port
 * fider dipakai sebagai batas port yang bisa dipilih.
 */

const express = require('express');
const { db, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');

const r = express.Router();

/** Fider + jumlah ODC yang memakainya + OLT/area (untuk tabel & pilihan). */
function daftarFider() {
  return db.prepare(`SELECT f.*, o.nama AS olt_nama, o.tipe_olt, o.jumlah_pon, a.nama AS area_nama, a.kode_area,
      (SELECT COUNT(*) FROM odc c WHERE c.fider_id = f.id) AS jumlah_odc,
      (SELECT COUNT(DISTINCT c.port_fider) FROM odc c WHERE c.fider_id = f.id AND c.port_fider IS NOT NULL) AS port_terpakai
    FROM fider f
    LEFT JOIN olt o ON o.id = f.olt_id
    LEFT JOIN area a ON a.id = f.area_id
    ORDER BY f.nama`).all();
}

/** Port fider yang sudah dipakai ODC lain. */
function portTerpakai(fiderId, kecualiOdcId = 0) {
  return db.prepare(`SELECT port_fider, kode FROM odc
    WHERE fider_id = ? AND port_fider IS NOT NULL AND id <> ? ORDER BY port_fider`)
    .all(Number(fiderId) || 0, Number(kecualiOdcId) || 0);
}

function formFider(res, d = {}, error = '', dupHref = '') {
  const isEdit = !!d.id;
  const v = (k, x = '') => (d[k] == null ? x : d[k]);
  const oltList = db.prepare('SELECT id, nama, tipe_olt, jumlah_pon FROM olt ORDER BY nama').all();
  const areaList = db.prepare('SELECT id, kode_area, nama FROM area ORDER BY nama').all();
  const body = `${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${res.locals.base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <form method="post" action="${res.locals.base}/admin/fider${isEdit ? '/' + d.id : ''}">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card"><header class="card-head"><div><h2>${isEdit ? 'Edit Fider' : 'Fider Baru'}</h2>
      <p>Jalur kabel feeder OLT → ODC, terhubung ke cakupan area</p></div></header>
      <div class="card-body"><div class="form-grid cols-2">
        ${ui.fld('Nama fider', ui.input('nama', v('nama'), { required: true, placeholder: 'cth. FIDER CIKONENG 1' }))}
        ${ui.fld('Kode fider (opsional)', ui.input('kode', v('kode'), { placeholder: 'cth. FDR-01' }))}
        ${ui.fld('Jumlah port', ui.input('jumlah_port', v('jumlah_port', 8), { type: 'number', min: 0 }),
    'Banyak port pada fider ini. Menjadi batas pilihan <strong>Port Fider</strong> saat menambah/mengubah ODC.')}
        ${ui.fld('Cakupan area', ui.select('area_id', areaList.map(a => [a.id, `${a.kode_area} — ${a.nama}`]), v('area_id'), { placeholder: '— semua area —' }),
    'Fider terhubung ke cakupan area; ODC di area itu yang memakainya.')}
        ${ui.fld('OLT induk', ui.select('olt_id', oltList.map(o => [o.id, `${o.nama} (${String(o.tipe_olt || 'gpon').toUpperCase()} · ${o.jumlah_pon || 0} PON)`]), v('olt_id'), { placeholder: '— belum ditentukan —' }))}
        ${ui.fld('Arah jalur', ui.input('arah', v('arah'), { placeholder: 'cth. OLT Cikoneng → ODC Cikoneng 1' }))}
        <div class="full">${ui.lokasi({
    name: 'koordinat', value: v('koordinat'), label: 'Titik koordinat fider (lat,lng)',
    hint: 'Klik <strong>Lokasi saya</strong> untuk mengambil titik fider dari GPS perangkat, atau tempel tautan Google Maps.'
  })}</div>
        ${ui.fld('Status', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], String(v('aktif', 1))))}
        ${ui.fld('Keterangan', ui.input('keterangan', v('keterangan')), '', 'full')}
      </div>
      <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan fider</button>
        <a class="btn btn-ghost" href="${res.locals.base}/admin/fider">Batal</a></div></div></section>
  </form>`;
  return ui.layoutAdmin(res, { title: isEdit ? 'Edit Fider' : 'Fider Baru', subtitle: 'Jaringan → Fider', body });
}

/* ------------------------------------------------------------- daftar */

r.get('/fider', auth.guard('jaringan'), (req, res) => {
  const base = res.locals.base;
  const areaFilter = String(req.query.area || '');
  const q = String(req.query.q || '').trim();
  const semua = daftarFider().filter(f => {
    if (areaFilter && String(f.area_id || '') !== areaFilter) return false;
    if (q && !(`${f.nama} ${f.kode || ''} ${f.area_nama || ''}`.toLowerCase().includes(q.toLowerCase()))) return false;
    return true;
  });
  const odcPerFider = db.prepare(`SELECT c.fider_id, c.kode, c.port_fider FROM odc c
    WHERE c.fider_id IS NOT NULL ORDER BY c.port_fider`).all();
  const areaList = db.prepare('SELECT id, kode_area, nama FROM area ORDER BY nama').all();

  if (req.query.export === '1') {
    return util.csv(res, 'fider.csv',
      ['Kode', 'Nama fider', 'Jumlah port', 'Port terpakai', 'OLT induk', 'Tipe OLT', 'Jumlah PON', 'Cakupan area', 'Jumlah ODC', 'Arah jalur', 'Status', 'Keterangan'],
      semua.map(f => [f.kode || '', f.nama, f.jumlah_port, f.port_terpakai, f.olt_nama || '', String(f.tipe_olt || '').toUpperCase(),
        f.jumlah_pon || 0, f.area_nama || '', f.jumlah_odc, f.arah || '', Number(f.aktif) ? 'Aktif' : 'Nonaktif', f.keterangan || '']));
  }

  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama fider / kode / area…">
      <select class="input" name="area"><option value="">Semua cakupan area</option>
        ${areaList.map(a => `<option value="${a.id}"${areaFilter === String(a.id) ? ' selected' : ''}>${ui.esc(a.kode_area)} — ${ui.esc(a.nama)}</option>`).join('')}</select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${base}/admin/fider?export=1">${ui.icon('download', 15)} Export</a>
      <a class="btn btn-ghost" href="${base}/admin/odp">${ui.icon('box', 15)} ODC &amp; ODP</a>
      <a class="btn btn-primary" href="${base}/admin/fider/baru">${ui.icon('plus', 16)} Fider</a>
    </form>`)}

  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Total fider', ui.num(semua.length), { icon: 'layers', color: '#0ea5e9' })}
    ${ui.statCard('Total port fider', ui.num(semua.reduce((s, f) => s + Number(f.jumlah_port || 0), 0)), { icon: 'signal', color: '#8b5cf6', foot: 'kapasitas seluruh fider' })}
    ${ui.statCard('Port terpakai', ui.num(semua.reduce((s, f) => s + Number(f.port_terpakai || 0), 0)), { icon: 'plug', color: '#f59e0b', foot: 'dipakai ODC' })}
    ${ui.statCard('ODC terhubung', ui.num(semua.reduce((s, f) => s + Number(f.jumlah_odc || 0), 0)), { icon: 'box', color: '#22c55e' })}
  </div>

  <section class="card"><header class="card-head"><div><h2>${ui.icon('layers', 16)} Daftar Fider</h2>
    <p>Nama fider · jumlah port · cakupan area · OLT induk</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([
    { label: 'Fider' }, { label: 'Jumlah port', cls: 'num' }, { label: 'Port terpakai', cls: 'num' },
    { label: 'OLT induk' }, { label: 'Tipe / PON' }, { label: 'Cakupan area' },
    { label: 'ODC terhubung' }, { label: 'Arah jalur' }, { label: 'Status' }, { label: '', cls: 'act-cell' }
  ], semua.map(f => ({
    cells: [
      {
        html: `<a href="${base}/admin/fider/${f.id}"><strong>${ui.esc(f.nama)}</strong></a>`
          + `<span class="sub mono">${ui.esc(f.kode || '')}${f.koordinat ? ` · ${ui.esc(f.koordinat)}` : ''}</span>`
      },
      { html: ui.num(f.jumlah_port || 0), cls: 'num' },
      {
        html: `${ui.num(f.port_terpakai || 0)}${Number(f.jumlah_port)
          ? `<span class="sub">${Math.round((Number(f.port_terpakai || 0) / Number(f.jumlah_port)) * 100)}% terpakai</span>` : ''}`, cls: 'num'
      },
      { html: f.olt_nama ? `<a href="${base}/admin/olt/${f.olt_id}">${ui.esc(f.olt_nama)}</a>` : '<span class="muted small">—</span>' },
      { html: f.olt_nama ? `${ui.badge(String(f.tipe_olt || 'gpon').toUpperCase(), f.tipe_olt === 'epon' ? 'violet' : 'sky', true)}<span class="sub">${ui.num(f.jumlah_pon || 0)} PON</span>` : '-' },
      {
        html: f.area_nama
          ? `<a href="${base}/admin/area/${f.area_id}">${ui.esc(f.area_nama)}</a><span class="sub mono">${ui.esc(f.kode_area || '')}</span>`
          : '<span class="muted small">semua area</span>'
      },
      {
        html: (() => {
          const list = odcPerFider.filter(o => Number(o.fider_id) === Number(f.id));
          return list.length
            ? `${ui.num(list.length)} ODC<span class="sub">${list.map(o => `${ui.esc(o.kode)}:${o.port_fider == null ? '-' : ui.num(o.port_fider)}`).join(' · ')}</span>`
            : '<span class="muted small">belum ada</span>';
        })()
      },
      { html: ui.esc(f.arah || '-') },
      { html: Number(f.aktif) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate') },
      {
        html: `<div class="acts">
          ${require('../lib/port').tombolPort(res, 'fider', f.id, `Port fider ${f.nama}`)}
          <a class="act" href="${base}/admin/fider/${f.id}" title="Detail">${ui.icon('eye', 15)}</a>
          <a class="act" href="${base}/admin/fider/${f.id}/edit" title="Edit">${ui.icon('edit', 15)}</a>
          <form method="post" action="${base}/admin/fider/${f.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" type="submit" title="Hapus fider"
              data-confirm="Hapus fider ${ui.esc(f.nama)}? ODC yang memakainya akan dilepas dari fider ini.">${ui.icon('trash', 15)}</button>
          </form></div>`, cls: 'act-cell'
      }
    ]
  })), { empty: 'Belum ada fider. Tambahkan lewat tombol “Fider”.' })}
    </div>
  </section>
  <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)}
    <span>Fider menghubungkan <strong>OLT</strong> ke <strong>ODC</strong>. Saat menambah/mengubah ODC, pilih
      <strong>Fider</strong> lalu <strong>Port Fider</strong> (jumlahnya mengikuti “Jumlah port” fider di sini).</span></div>`;
  res.send(ui.layoutAdmin(res, { title: 'Fider', subtitle: 'Jalur feeder OLT → ODC & cakupan area', body }));
});

/* ------------------------------------------------------------- detail */

r.get('/fider/baru', auth.guard('jaringan'), (req, res) => res.send(formFider(res, {
  area_id: req.query.area, olt_id: req.query.olt
})));

r.get('/fider/:id(\\d+)', auth.guard('jaringan'), (req, res) => {
  const f = daftarFider().find(x => Number(x.id) === Number(req.params.id));
  if (!f) return auth.go(res, '/admin/fider', '', 'Fider tidak ditemukan.');
  const base = res.locals.base;
  const odc = db.prepare(`SELECT c.*, a.nama AS area_nama FROM odc c LEFT JOIN area a ON a.id = c.area_id
    WHERE c.fider_id = ? ORDER BY c.port_fider`).all(f.id);
  const body = `<div class="row between" style="margin-bottom:14px">
      <div><h2 style="font-size:19px">${ui.esc(f.nama)}</h2>
        <p class="muted small">${ui.esc(f.kode || '-')} · ${ui.num(f.jumlah_port)} port ·
          ${f.area_nama ? ui.esc(f.area_nama) : 'semua area'}${f.olt_nama ? ` · OLT ${ui.esc(f.olt_nama)}` : ''}</p></div>
      <div class="row" style="gap:6px">
        <a class="btn btn-ghost btn-sm" href="${base}/admin/fider">← Daftar fider</a>
        <a class="btn btn-primary btn-sm" href="${base}/admin/fider/${f.id}/edit">${ui.icon('edit', 14)} Edit</a></div>
    </div>
    <div class="grid-3" style="margin-bottom:16px">
      ${ui.statCard('Jumlah port', ui.num(f.jumlah_port), { icon: 'layers', color: '#0ea5e9' })}
      ${ui.statCard('Port terpakai', ui.num(f.port_terpakai), { icon: 'plug', color: '#f59e0b' })}
      ${ui.statCard('Sisa port', ui.num(Math.max(0, Number(f.jumlah_port) - Number(f.port_terpakai))), { icon: 'check', color: '#22c55e' })}
    </div>
    <div class="grid-2">
      <section class="card"><header class="card-head"><div><h2>ODC yang memakai fider ini</h2></div></header>
        <div class="card-body flush">
          ${ui.tabel([{ label: 'Port fider', cls: 'num' }, { label: 'Kode ODC' }, { label: 'Nama' }, { label: 'Area' }, { label: 'Port total', cls: 'num' }],
    odc.map(o => ({
      cells: [
        { html: o.port_fider == null ? '-' : ui.num(o.port_fider), cls: 'num' },
        { html: `<a class="mono" href="${base}/admin/odc/${o.id}">${ui.esc(o.kode)}</a>` },
        { html: ui.esc(o.nama) },
        { html: ui.esc(o.area_nama || '-') },
        { html: ui.num(o.port_total || 0), cls: 'num' }
      ]
    })), { empty: 'Belum ada ODC yang memakai fider ini.' })}
        </div></section>
      <section class="card"><header class="card-head"><div><h2>Data fider</h2></div></header><div class="card-body">
        <div class="kv"><span class="k">Nama fider</span><span class="v">${ui.esc(f.nama)}</span></div>
        <div class="kv"><span class="k">Kode</span><span class="v mono">${ui.esc(f.kode || '-')}</span></div>
        <div class="kv"><span class="k">Jumlah port</span><span class="v">${ui.num(f.jumlah_port)}</span></div>
        <div class="kv"><span class="k">Cakupan area</span><span class="v">${ui.esc(f.area_nama || 'semua area')}</span></div>
        <div class="kv"><span class="k">OLT induk</span><span class="v">${f.olt_nama ? `${ui.esc(f.olt_nama)} · ${ui.esc(String(f.tipe_olt || 'gpon').toUpperCase())} · ${ui.num(f.jumlah_pon || 0)} PON` : '-'}</span></div>
        <div class="kv"><span class="k">Arah jalur</span><span class="v">${ui.esc(f.arah || '-')}</span></div>
        <div class="kv"><span class="k">Koordinat</span><span class="v mono">${ui.esc(f.koordinat || '-')}</span></div>
        <div class="kv"><span class="k">Status</span><span class="v">${Number(f.aktif) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')}</span></div>
        ${f.keterangan ? `<p class="small" style="margin-top:10px">${ui.esc(f.keterangan)}</p>` : ''}
        <a class="btn btn-sm btn-ghost" style="margin-top:12px" href="${base}/admin/odp">${ui.icon('box', 14)} Kelola ODC &amp; ODP</a>
      </div></section>
    </div>
    ${require('../lib/port').kartuPort(res, 'fider', f.id)}`;
  res.send(ui.layoutAdmin(res, { title: 'Detail Fider', subtitle: f.nama, body }));
});

r.get('/fider/:id(\\d+)/edit', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM fider WHERE id = ?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/fider', '', 'Fider tidak ditemukan.');
  res.send(formFider(res, d));
});

/* --------------------------------------------------------------- simpan */

function kolomFider(b, lama = null) {
  const ambil = (k, fallback) => (b[k] == null ? (lama && lama[k] != null ? lama[k] : fallback) : b[k]);
  const areaId = util.toInt(b.area_id == null ? (lama && lama.area_id) : b.area_id) || null;
  return {
    kode: String(ambil('kode', '')).trim().slice(0, 40),
    nama: String(ambil('nama', '')).trim().slice(0, 120),
    olt_id: util.toInt(b.olt_id == null ? (lama && lama.olt_id) : b.olt_id) || null,
    area_id: areaId,
    jumlah_port: Math.max(0, util.toInt(ambil('jumlah_port', 0))),
    arah: String(ambil('arah', '')).slice(0, 300),
    koordinat: String(ambil('koordinat', '')),
    keterangan: String(ambil('keterangan', '')).slice(0, 300),
    aktif: String(ambil('aktif', 1)) === '0' ? 0 : 1
  };
}

r.post('/fider', auth.guard('jaringan'), (req, res) => {
  const b = req.body;
  const k = kolomFider(b);
  if (!k.nama) return res.send(formFider(res, b, 'Nama fider wajib diisi.'));
  // Nama & kode fider tidak boleh sama dengan fider lain.
  const dupF = require('../lib/duplikat').periksa('fider', { nama: k.nama, kode: k.kode });
  if (dupF) return res.send(formFider(res, b, dupF.pesan, dupF.href));
  const info = db.prepare(`INSERT INTO fider (kode, nama, olt_id, area_id, jumlah_port, arah, koordinat, keterangan, aktif, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(k.kode, k.nama, k.olt_id, k.area_id, k.jumlah_port, k.arah, k.koordinat,
    k.keterangan, k.aktif, nowISO());
  auth.audit(req, 'tambah fider', 'fider', info.lastInsertRowid, `${k.nama} · ${k.jumlah_port} port`);
  auth.go(res, '/admin/fider', `Fider ${k.nama} ditambahkan (${k.jumlah_port} port).`);
});

r.post('/fider/:id(\\d+)', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM fider WHERE id = ?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/fider', '', 'Fider tidak ditemukan.');
  const k = kolomFider(req.body, d);
  if (!k.nama) return res.send(formFider(res, { ...d, ...req.body, id: d.id }, 'Nama fider wajib diisi.'));
  const dupFEdit = require('../lib/duplikat').periksa('fider', { nama: k.nama, kode: k.kode }, { id: d.id });
  if (dupFEdit) return res.send(formFider(res, { ...d, ...req.body, id: d.id }, dupFEdit.pesan, dupFEdit.href));
  /* Jumlah port tidak boleh lebih kecil dari port yang sudah dipakai ODC —
     kalau tidak, ODC akan menunjuk port di luar kapasitas fider. */
  const maks = portTerpakai(d.id).reduce((m, x) => Math.max(m, Number(x.port_fider) || 0), 0);
  if (k.jumlah_port < maks) {
    return res.send(formFider(res, { ...d, ...req.body, id: d.id },
      `Jumlah port tidak boleh lebih kecil dari port yang sudah dipakai ODC (port ${maks}).`));
  }
  db.prepare(`UPDATE fider SET kode=?, nama=?, olt_id=?, area_id=?, jumlah_port=?, arah=?, koordinat=?, keterangan=?, aktif=?
    WHERE id=?`).run(k.kode, k.nama, k.olt_id, k.area_id, k.jumlah_port, k.arah, k.koordinat, k.keterangan, k.aktif, d.id);
  auth.audit(req, 'ubah fider', 'fider', d.id, `${k.nama} · ${k.jumlah_port} port`);
  auth.go(res, `/admin/fider/${d.id}`, `Fider ${k.nama} diperbarui.`);
});

r.post('/fider/:id(\\d+)/hapus', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM fider WHERE id = ?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/fider', '', 'Fider tidak ditemukan.');
  const n = db.prepare('SELECT COUNT(*) AS c FROM odc WHERE fider_id = ?').get(d.id).c;
  db.transaction(() => {
    db.prepare('UPDATE odc SET fider_id = NULL, port_fider = NULL WHERE fider_id = ?').run(d.id);
    db.prepare('DELETE FROM fider WHERE id = ?').run(d.id);
  })();
  auth.audit(req, 'hapus fider', 'fider', d.id, `${d.nama}${n ? ` · ${n} ODC dilepas` : ''}`);
  auth.go(res, '/admin/fider', `Fider ${d.nama} dihapus.${n ? ` ${n} ODC dilepas dari fider ini.` : ''}`);
});

/* ------------------------------------------- API: port fider per ODC */

/** Port fider yang masih kosong (dipakai form ODC untuk pilihan Port Fider). */
r.get('/api/fider-ports', auth.guard('jaringan'), (req, res) => {
  const fiderId = util.toInt(req.query.fider_id);
  const odcId = util.toInt(req.query.odc_id);
  const f = fiderId ? db.prepare('SELECT * FROM fider WHERE id = ?').get(fiderId) : null;
  if (!f) return res.json({ ok: false, message: 'Fider tidak ditemukan.' });
  const terpakai = portTerpakai(f.id, odcId);
  const dipakai = new Map(terpakai.map(x => [Number(x.port_fider), x.kode]));
  const ports = [];
  for (let i = 1; i <= Math.max(0, Number(f.jumlah_port) || 0); i++) {
    ports.push({ port: i, terpakai: dipakai.has(i), odc: dipakai.get(i) || '' });
  }
  return res.json({ ok: true, fider: { id: f.id, nama: f.nama, jumlah_port: f.jumlah_port }, ports });
});

/** Fider yang bisa dipakai sebuah area (cakupan area fider = area ODC atau semua). */
r.get('/api/fider', auth.guard('jaringan'), (req, res) => {
  const areaId = util.toInt(req.query.area_id);
  const rows = daftarFider().filter(f => Number(f.aktif) === 1
    && (!f.area_id || !areaId || Number(f.area_id) === Number(areaId)));
  return res.json({
    ok: true,
    fider: rows.map(f => ({
      id: f.id, nama: f.nama, kode: f.kode || '', jumlah_port: f.jumlah_port,
      area_id: f.area_id || null, area_nama: f.area_nama || '', olt_nama: f.olt_nama || '',
      port_terpakai: f.port_terpakai || 0
    }))
  });
});

module.exports = { r, daftarFider, formFider, kolomFider, portTerpakai };

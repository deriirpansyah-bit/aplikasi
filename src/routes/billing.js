'use strict';

const express = require('express');
const QRCode = require('qrcode');
const { db, getSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const billing = require('../lib/billing');
const qris = require('../lib/qris');
const wa = require('../integrations/wa');
const telegram = require('../integrations/telegram');
const pg = require('../integrations/payments');
const moota = require('../integrations/moota');
const mutasiLib = require('../lib/mutasi');
const isolir = require('../lib/isolir');

const r = express.Router();

function metodeList() {
  return db.prepare('SELECT id, nama FROM metode_pembayaran WHERE aktif=1 ORDER BY id').all();
}

function detailTagihan(id) {
  const t = db.prepare(`SELECT t.*, p.nama AS pelanggan, p.kode AS kode_pelanggan, p.telepon, p.email, p.alamat,
      l.kode AS kode_layanan, l.pppoe_user, l.auto_isolir, l.maks_hari_isolir, l.isolir_tanggal, l.isolir_mulai,
      l.tarif AS tarif_layanan, l.ppn AS ppn_layanan, pk.nama AS paket_nama, m.nama AS metode_nama,
      pr.nama AS promo_nama, pr.harga_promo AS promo_harga, pr.durasi_bulan AS promo_durasi
    FROM tagihan t JOIN pelanggan p ON p.id=t.pelanggan_id LEFT JOIN layanan l ON l.id=t.layanan_id
    LEFT JOIN paket pk ON pk.id=l.paket_id LEFT JOIN metode_pembayaran m ON m.id=t.metode_id
    LEFT JOIN promo pr ON pr.id = t.promo_id WHERE t.id=?`).get(id);
  if (!t) return t;
  /* Tanggal isolir mengikuti jadwal layanan: tanggal isolir tetap (bila diisi)
     atau jatuh tempo + maks_hari_isolir. Dasar perhitungannya ikut dikirim
     supaya keterangan di halaman sama dengan angka yang dipakai penjadwal. */
  t.dasar_isolir = isolir.dasarIsolir(t);
  t.tanggal_isolir = Number(t.auto_isolir) === 1 && t.jatuh_tempo
    ? isolir.tanggalIsolirLayanan(t, t.jatuh_tempo)
    : '';
  return t;
}

/* --------------------------------------------------------------- list */

r.get('/tagihan', auth.guard('billing'), (req, res) => {
  const { page, size, offset } = util.pageInfo(req.query, 25);
  const q = String(req.query.q || '').trim();
  const status = req.query.status || '';
  const periode = req.query.periode || '';
  const pelanggan = req.query.pelanggan || '';
  const layanan = req.query.layanan || '';
  const salesFilter = String(req.query.sales || '');

  /* Tab mengikuti aplikasi referensi; tiap tab punya izin sendiri
     (diatur di Pengguna → Pengaturan Role). */
  const TAB = [
    { key: 'daftar', label: 'Daftar Invoice', izin: 'billing.lihat' },
    { key: 'bulan-ini', label: 'Tagihan Bulan Ini', izin: 'billing.bulan-ini' },
    { key: 'tunggakan', label: 'Tunggakan', izin: 'billing.tunggakan' },
    { key: 'jatuh-tempo', label: 'Daftar Jatuh Tempo', izin: 'billing.jatuh-tempo' },
    { key: 'riwayat', label: 'Riwayat Invoice', izin: 'billing.riwayat' },
    { key: 'riwayat-pg', label: 'Riwayat PG', izin: 'billing.riwayat-pg' },
    // Tab Sinkronisasi menjalankan isolir → role dengan izin Isolir Otomatis juga boleh.
    { key: 'sinkronisasi', label: 'Sinkronisasi', izin: 'billing.sinkronisasi', izinAtau: ['billing.isolir'] }
  ];
  const tabTersedia = TAB.filter(t => res.locals.can(t.izin) || (t.izinAtau || []).some(k => res.locals.can(k)));
  const tabDiminta = String(req.query.tab || 'daftar');
  const tabAktif = tabTersedia.some(t => t.key === tabDiminta) ? tabDiminta : (tabTersedia[0] ? tabTersedia[0].key : 'daftar');
  const tabBar = `<div class="tabs">${tabTersedia.map(t => {
    const qs = new URLSearchParams();
    if (t.key !== 'daftar') qs.set('tab', t.key);
    for (const [k, v] of Object.entries({ q, status, periode, pelanggan, layanan, sales: salesFilter })) {
      if (v && t.key === 'daftar') qs.set(k, v);
    }
    const href = `${res.locals.base}/admin/tagihan${qs.toString() ? '?' + qs.toString() : ''}`;
    return `<a class="tab${t.key === tabAktif ? ' active' : ''}" href="${href}">${ui.esc(t.label)}</a>`;
  }).join('')}</div>`;

  /* Tab Sinkronisasi: eksekusi isolir untuk SEMUA layanan yang tanggal isolirnya
     sudah tiba tetapi tagihannya belum lunas — termasuk layanan lama (eksisting) —
     sekaligus membuka isolir yang tagihannya sudah lunas. */
  if (tabAktif === 'sinkronisasi') {
    const info = isolir.ringkasSinkron();
    const base = res.locals.base;
    const baris = (list, opsi = {}) => ui.tabel([
      { label: 'Layanan' }, { label: 'Pelanggan' }, { label: 'Status' },
      { label: 'Tanggal isolir' }, { label: 'Telat', cls: 'num' }, { label: 'Tunggakan', cls: 'num' },
      { label: 'Auto isolir' }, { label: 'Aksi' }
    ], list.map(x => ({
      cells: [
        { html: `<a class="mono" href="${base}/admin/layanan/${x.id}">${ui.esc(x.kode)}</a>${x.router_nama ? `<span class="sub">${ui.esc(x.router_nama)}</span>` : '<span class="sub">tanpa router</span>'}` },
        { html: `<a href="${base}/admin/pelanggan/${x.pelanggan_id}">${ui.esc(x.pelanggan)}</a>` },
        { html: ui.badge(x.status, x.status === 'isolir' ? 'amber' : 'green') },
        { html: x.tanggal_isolir ? `${ui.tgl(x.tanggal_isolir)}<span class="sub">${ui.esc(x.dasar_isolir || '')}</span>` : '-' },
        { html: x.lewat > 0 ? `${ui.num(x.lewat)} hari` : 'hari ini', cls: 'num' },
        { html: ui.rp(x.tunggakan), cls: 'num' },
        { html: Number(x.auto_isolir) ? ui.badge('Ya', 'green') : ui.badge('Tidak', 'slate') },
        { html: `<span class="mono small">${ui.esc(x.aksi_isolir || 'change-profile')}</span>` }
      ]
    })), { empty: opsi.empty || 'Tidak ada layanan pada bagian ini.' });

    const body = `
    ${tabBar}
    <div class="grid-4" style="margin-bottom:20px">
      ${ui.statCard('Siap diisolir', ui.num(info.jumlah.siap), { icon: 'power', color: '#ef4444', foot: 'tanggal isolir sudah tiba' })}
      ${ui.statCard('Belum waktunya', ui.num(info.jumlah.menunggu), { icon: 'clock', color: '#f59e0b', foot: 'tanggal isolir belum tiba' })}
      ${ui.statCard('Auto isolir nonaktif', ui.num(info.jumlah.nonaktifSiap), { icon: 'warning', color: '#8b5cf6', foot: 'perlu diisolir manual' })}
      ${ui.statCard('Sudah lunas, masih isolir', ui.num(info.jumlah.perluDibuka), { icon: 'check', color: '#22c55e', foot: 'bisa dibuka kembali' })}
    </div>
    <section class="card" style="margin-bottom:20px"><header class="card-head">
      <div><h2>Sinkronisasi Isolir</h2><p>Menjalankan ulang aturan isolir untuk <strong>semua layanan</strong> — termasuk layanan eksisting</p></div>
      <form method="post" action="${base}/admin/billing/sinkronisasi" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-primary" type="submit" data-confirm="Sinkronisasi sekarang? ${info.jumlah.siap} layanan akan diisolir dan ${info.jumlah.perluDibuka} isolir dibuka.">
          ${ui.icon('refresh', 16)} Sinkronisasi sekarang</button>
      </form></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/billing/sinkronisasi">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid cols-2">
            ${ui.fld('Ikutkan layanan dengan Auto Isolir = Tidak',
    ui.select('termasuk_nonaktif', [['0', 'Tidak (hanya Auto Isolir = Ya)'], ['1', 'Ya — isolir semua yang lewat tanggal isolir']], '0'),
    'Pilih <strong>Ya</strong> bila layanan lama belum pernah diberi Auto Isolir tetapi tetap harus diisolir.')}
            ${ui.fld('Buka isolir yang sudah lunas',
    ui.select('buka_lunas', [['1', 'Ya — buka & profil router dikembalikan'], ['0', 'Tidak']], '1'),
    'Layanan berstatus isolir yang seluruh tagihannya sudah lunas dibuka kembali (aksi router ikut dijalankan).')}
          </div>
          <div class="form-actions"><button class="btn btn-primary" type="submit">${ui.icon('refresh', 15)} Jalankan sinkronisasi</button>
            <a class="btn btn-ghost" href="${base}/admin/billing/isolir">${ui.icon('settings', 15)} Pengaturan isolir</a></div>
        </form>
        <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
          <span>Isolir dieksekusi <strong>tepat pada tanggal isolir</strong> (dan setiap tanggal itu bulan berikutnya) selama tagihan periode tersebut
            belum lunas. Penjadwal otomatis berjalan tiap ${ui.num(info.intervalMenit)} menit
            (${info.jadwalAktif ? 'aktif' : 'nonaktif'}); menu ini dipakai untuk menyelaraskan sekarang juga,
            termasuk layanan yang sudah ada sebelum Tanggal Isolir diisi.</span></div>
        ${info.terakhir ? `<p class="small muted" style="margin-top:8px">Sinkronisasi/isolir terakhir: ${ui.waktu(info.terakhir)} — ${ui.esc(info.terakhirHasil || '-')}</p>` : ''}
      </div>
    </section>
    <section class="card" style="margin-bottom:20px"><header class="card-head">
      <div><h2>Layanan siap diisolir</h2><p>Tanggal isolir sudah tiba &amp; tagihan belum lunas</p></div>
      ${ui.badge(`${info.jumlah.siap} layanan`, info.jumlah.siap ? 'red' : 'green')}</header>
      <div class="card-body flush">${baris(info.siap.slice(0, 200), { empty: 'Semua layanan sudah sesuai jadwal isolir.' })}</div>
    </section>
    <section class="card" style="margin-bottom:20px"><header class="card-head">
      <div><h2>Auto Isolir = Tidak (lewat tanggal isolir)</h2><p>Hanya diproses bila opsi di atas dipilih “Ya”</p></div>
      ${ui.badge(`${info.jumlah.nonaktifSiap} layanan`, 'slate')}</header>
      <div class="card-body flush">${baris(info.nonaktifSiap.slice(0, 200), { empty: 'Tidak ada layanan Auto Isolir = Tidak yang lewat tanggal isolir.' })}</div>
    </section>
    <section class="card"><header class="card-head">
      <div><h2>Sudah lunas tetapi masih isolir</h2><p>Arah sebaliknya: isolir perlu dibuka</p></div>
      ${ui.badge(`${info.jumlah.perluDibuka} layanan`, info.jumlah.perluDibuka ? 'amber' : 'green')}</header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Layanan' }, { label: 'Pelanggan' }, { label: 'Status' }, { label: 'Aksi router' }, { label: 'Secret' }],
      info.perluDibuka.map(x => ({ cells: [
        { html: `<a class="mono" href="${base}/admin/layanan/${x.id}">${ui.esc(x.kode)}</a>` },
        { html: `<a href="${base}/admin/pelanggan/${x.pelanggan_id}">${ui.esc(x.pelanggan)}</a>` },
        { html: ui.badge('isolir', 'amber') },
        { html: `<span class="mono small">${ui.esc(x.aksi_isolir || 'change-profile')}</span>` },
        { html: Number(x.secret_diisolir) ? ui.badge('PPPoE nonaktif', 'red') : ui.badge('profil isolir', 'slate') }
      ] })), { empty: 'Tidak ada layanan yang perlu dibuka.' })}
        ${info.jumlah.tanpaTagihan ? `<p class="small muted" style="padding:10px 14px 0">${ui.num(info.jumlah.tanpaTagihan)} layanan aktif belum punya tagihan sama sekali — tidak dinilai lunas/belum, jadi tidak diisolir. Generate tagihan lebih dulu.</p>` : ''}
      </div>
    </section>`;
    return res.send(ui.layoutAdmin(res, { title: 'Sinkronisasi Isolir', subtitle: 'Tagihan & Invoice · sinkronisasi jadwal isolir', body }));
  }

  /* Tab Riwayat PG: daftar pembayaran yang masuk lewat payment gateway. */
  if (tabAktif === 'riwayat-pg') {
    const pgRows = db.prepare(`SELECT b.id, b.tanggal, b.jumlah, b.provider, b.referensi, b.status, b.catatan,
        t.id AS tagihan_id, t.nomor, p.nama AS pelanggan, p.kode AS kode_pelanggan
      FROM pembayaran b LEFT JOIN tagihan t ON t.id=b.tagihan_id LEFT JOIN pelanggan p ON p.id=b.pelanggan_id
      WHERE COALESCE(b.provider,'') <> '' ORDER BY b.tanggal DESC, b.id DESC LIMIT 200`).all();
    const totalPg = pgRows.reduce((s, x) => s + Number(x.jumlah || 0), 0);
    const body = `
    ${tabBar}
    <div class="grid-3" style="margin-bottom:20px">
      ${ui.statCard('Pembayaran gateway', ui.num(pgRows.length), { icon: 'wallet', color: '#0ea5e9' })}
      ${ui.statCard('Nilai masuk', ui.rp(totalPg), { icon: 'check', color: '#22c55e' })}
      ${ui.statCard('Provider aktif', ui.num(new Set(pgRows.map(x => x.provider)).size), { icon: 'globe', color: '#8b5cf6' })}
    </div>
    <section class="card"><div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Invoice' }, { label: 'Pelanggan' }, { label: 'Provider' }, { label: 'Referensi' }, { label: 'Jumlah', cls: 'num' }, { label: 'Status' }],
        pgRows.map(x => ({ cells: [
          { html: ui.tgl(x.tanggal) },
          { html: x.tagihan_id ? `<a class="mono" href="${res.locals.base}/admin/tagihan/${x.tagihan_id}">${ui.esc(x.nomor || '#' + x.tagihan_id)}</a>` : '-' },
          { html: `${ui.esc(x.pelanggan || '-')}<span class="sub mono">${ui.esc(x.kode_pelanggan || '')}</span>` },
          { html: `<span class="mono small">${ui.esc(String(x.provider || '').toUpperCase())}</span>` },
          { html: `<span class="mono small">${ui.esc(x.referensi || '-')}</span>` },
          { html: ui.rp(x.jumlah), cls: 'num' },
          { html: ui.badge(x.status || '-', x.status === 'lunas' ? 'green' : 'slate') }
        ] })), { empty: 'Belum ada pembayaran lewat payment gateway.' })}
    </div></section>`;
    return res.send(ui.layoutAdmin(res, { title: 'Tagihan & Invoice', subtitle: 'Riwayat pembayaran payment gateway', body }));
  }

  let where = ' WHERE 1=1'; const params = [];
  if (tabAktif === 'bulan-ini') { where += ' AND t.periode = ?'; params.push(ui.periodeSekarang()); }
  else if (tabAktif === 'tunggakan') { where += " AND t.status IN ('belum','sebagian') AND t.jatuh_tempo < ?"; params.push(ui.today()); }
  else if (tabAktif === 'jatuh-tempo') {
    const batas = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    where += " AND t.status IN ('belum','sebagian') AND t.jatuh_tempo BETWEEN ? AND ?"; params.push(ui.today(), batas);
  } else if (tabAktif === 'riwayat') { where += " AND t.status IN ('lunas','batal')"; }
  if (q) { where += ' AND (t.nomor LIKE ? OR p.nama LIKE ? OR p.kode LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (status === 'telat') { where += " AND t.status IN ('belum','sebagian') AND t.jatuh_tempo < ?"; params.push(ui.today()); }
  else if (status) { where += ' AND t.status=?'; params.push(status); }
  if (periode) { where += ' AND t.periode=?'; params.push(periode); }
  if (pelanggan) { where += ' AND t.pelanggan_id=?'; params.push(pelanggan); }
  if (layanan) { where += ' AND t.layanan_id=?'; params.push(layanan); }
  // Filter pihak penjualan (s<id> sales / m<id> mitra / x tanpa sales) — dari tautan Laporan Fee.
  if (salesFilter.startsWith('s')) { where += ' AND p.sales_id = ?'; params.push(Number(salesFilter.slice(1)) || 0); }
  else if (salesFilter.startsWith('m')) { where += ' AND p.mitra_id = ?'; params.push(Number(salesFilter.slice(1)) || 0); }
  else if (salesFilter === 'x') { where += ' AND p.sales_id IS NULL AND p.mitra_id IS NULL'; }
  const total = db.prepare(`SELECT COUNT(*) AS c FROM tagihan t JOIN pelanggan p ON p.id=t.pelanggan_id${where}`).get(...params).c;
  const rows = db.prepare(`SELECT t.*, p.nama AS pelanggan, p.kode AS kode_pelanggan, l.kode AS kode_layanan,
      l.auto_isolir, l.maks_hari_isolir, l.isolir_tanggal, l.isolir_mulai, m.nama AS metode_nama
    FROM tagihan t JOIN pelanggan p ON p.id=t.pelanggan_id LEFT JOIN layanan l ON l.id=t.layanan_id
    LEFT JOIN metode_pembayaran m ON m.id=t.metode_id ${where} ORDER BY t.periode DESC, t.id DESC LIMIT ? OFFSET ?`).all(...params, size, offset);
  // Tanggal isolir per invoice mengikuti jadwal layanannya (tanggal tetap / maks hari).
  for (const t of rows) {
    t.tanggal_isolir = Number(t.auto_isolir) === 1 ? isolir.tanggalIsolirLayanan(t, t.jatuh_tempo) : '';
    t.dasar_isolir = isolir.dasarIsolir(t);
  }
  if (req.query.export === '1') {
    return util.csv(res, `tagihan-${periode || 'semua'}.csv`,
      ['Invoice', 'Pelanggan', 'Layanan', 'Periode', 'Jumlah', 'PPN', 'Admin', 'Denda', 'Kode unik', 'Total', 'Dibayar',
        'Sisa', 'Jatuh tempo', 'Tanggal isolir', 'Status', 'Metode'],
      rows.map(t => [t.nomor, t.pelanggan, t.kode_layanan, t.periode, t.jumlah, t.pajak, t.biaya_admin, t.denda,
        t.kode_unik || 0, t.total, t.dibayar, t.total - t.dibayar, t.jatuh_tempo, t.tanggal_isolir || '', t.status,
        t.metode_nama || '']));
  }
  const sum = db.prepare(`SELECT COALESCE(SUM(t.total),0) AS total, COALESCE(SUM(t.dibayar),0) AS dibayar,
      COALESCE(SUM(t.total-t.dibayar),0) AS sisa FROM tagihan t JOIN pelanggan p ON p.id=t.pelanggan_id${where}`).get(...params);
  const periodeOpts = db.prepare('SELECT DISTINCT periode FROM tagihan ORDER BY periode DESC LIMIT 24').all().map(x => x.periode);
  const tabQs = tabAktif === 'daftar' ? '' : `&tab=${encodeURIComponent(tabAktif)}`;
  const body = `
  ${tabBar}
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      ${tabAktif === 'daftar' ? '' : `<input type="hidden" name="tab" value="${ui.esc(tabAktif)}">`}
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari invoice / pelanggan…">
      <select class="input" name="periode"><option value="">Semua periode</option>${periodeOpts.map(p => `<option value="${p}"${periode === p ? ' selected' : ''}>${ui.periodeLabel(p)}</option>`).join('')}</select>
      <select class="input" name="status"><option value="">Semua status</option>
        ${[['belum', 'Belum bayar'], ['lunas', 'Lunas'], ['sebagian', 'Sebagian'], ['telat', 'Terlambat'], ['batal', 'Batal']].map(([v, l]) => `<option value="${v}"${status === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn btn-ghost" type="submit">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span>
      ${res.locals.can('billing.export') ? `<a class="btn btn-ghost" href="${res.locals.base}/admin/tagihan?export=1${tabQs}&periode=${encodeURIComponent(periode)}&status=${encodeURIComponent(status)}">${ui.icon('download', 15)} Export</a>` : ''}
      ${res.locals.can('billing.create') ? `<a class="btn btn-ghost" href="${res.locals.base}/admin/billing/generate">${ui.icon('flash', 15)} Generate</a>` : ''}
      ${res.locals.can('billing.tambah') ? `<a class="btn btn-primary" href="${res.locals.base}/admin/tagihan/baru">${ui.icon('plus', 16)} Invoice</a>` : ''}
    </form>`)}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Total tagihan', ui.num(total), { icon: 'receipt', color: '#0ea5e9' })}
    ${ui.statCard('Nilai tagihan', ui.rp(sum.total), { icon: 'wallet', color: '#8b5cf6' })}
    ${ui.statCard('Terbayar', ui.rp(sum.dibayar), { icon: 'check', color: '#22c55e', foot: sum.total ? Math.round(sum.dibayar / sum.total * 100) + '% tertagih' : '' })}
    ${ui.statCard('Sisa piutang', ui.rp(sum.sisa), { icon: 'warning', color: '#ef4444' })}
  </div>
  <section class="card"><div class="card-body flush">
    ${ui.tabel([{ label: 'Invoice' }, { label: 'Pelanggan' }, { label: 'Periode' },
      { label: 'Total', cls: 'num' }, { label: 'PPN', cls: 'num' }, { label: 'Dibayar', cls: 'num' },
      { label: 'Jatuh tempo' }, { label: 'Tanggal isolir' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
      rows.map(t => ({ cells: [
        { html: `<a class="mono" href="${res.locals.base}/admin/tagihan/${t.id}">${ui.esc(t.nomor)}</a><span class="sub">${ui.esc(t.kode_layanan || '')}</span>` },
        { html: `<a href="${res.locals.base}/admin/pelanggan/${t.pelanggan_id}">${ui.esc(t.pelanggan)}</a><span class="sub mono">${ui.esc(t.kode_pelanggan)}</span>` },
        { html: ui.periodeLabel(t.periode) },
        { html: `${ui.rp(t.total)}${Number(t.kode_unik) ? `<span class="sub">kode unik ${ui.rp(t.kode_unik)}</span>` : ''}`, cls: 'num' },
        { html: `${ui.rp(t.pajak)}${Number(t.pajak) ? '' : '<span class="sub">tanpa PPN</span>'}`, cls: 'num' },
        { html: ui.rp(t.dibayar), cls: 'num' },
        { html: `${ui.tgl(t.jatuh_tempo)}${t.status !== 'lunas' && t.status !== 'batal' && t.jatuh_tempo < ui.today() ? '<span class="sub" style="color:var(--danger)">terlambat</span>' : ''}` },
        { html: t.tanggal_isolir ? ui.tgl(t.tanggal_isolir) : '<span class="muted small">tanpa isolir</span>' },
        { html: ui.statusTagihan(t.status) },
        { html: ui.actions(res, `/admin/tagihan/${t.id}`, res.locals.can('billing.cetak') ? `/admin/tagihan/${t.id}/cetak` : null, null, null, res.locals.csrf,
          res.locals.can('billing.bayar') && t.status !== 'lunas' && t.status !== 'batal'
            ? ui.tombolLunas({ id: t.id, nomor: t.nomor, sisa: t.total - t.dibayar, pelanggan: t.pelanggan })
            : ''), cls: 'act-cell' }
      ] })), { empty: 'Belum ada tagihan pada filter ini.' })}
    <div class="table-wrap"><table class="table">
      <tfoot><tr class="table-foot"><td colspan="3">Total halaman ini (${rows.length} tagihan)</td>
        <td class="num">${ui.rp(rows.reduce((s, t) => s + t.total, 0))}</td>
        <td class="num">${ui.rp(rows.reduce((s, t) => s + (t.pajak || 0), 0))}</td>
        <td class="num">${ui.rp(rows.reduce((s, t) => s + t.dibayar, 0))}</td>
        <td colspan="4">Sisa ${ui.rp(rows.reduce((s, t) => s + (t.total - t.dibayar), 0))}</td></tr></tfoot>
    </table></div>
    ${ui.pager(res, '/admin/tagihan', page, Math.ceil(total / size), { q, status, periode, pelanggan, layanan, sales: salesFilter, tab: tabAktif === 'daftar' ? '' : tabAktif })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, {
    title: 'Tagihan & Invoice', subtitle: `${ui.num(total)} tagihan`,
    body: body + (res.locals.can('billing.bayar') ? ui.modalLunas(res) : ''),
    script: res.locals.can('billing.bayar')
      ? `<script src="${res.locals.base}/assets/js/lunas.js?v=${res.locals.assetVersion}"></script>` : ''
  }));
});

/* -------------------------------------------------------------- baru */

r.get('/tagihan/baru', auth.guard('billing'), (req, res) => {
  const list = db.prepare(`SELECT l.id, l.kode, l.tarif, p.nama AS pelanggan, pk.nama AS paket FROM layanan l
    JOIN pelanggan p ON p.id=l.pelanggan_id LEFT JOIN paket pk ON pk.id=l.paket_id
    WHERE l.status IN ('aktif','isolir') ORDER BY p.nama`).all();
  const body = `<form method="post" action="${res.locals.base}/admin/tagihan">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card"><header class="card-head"><div><h2>Buat Invoice Manual</h2><p>Untuk layanan yang belum memiliki tagihan pada periode tersebut</p></div></header>
      <div class="card-body"><div class="form-grid cols-3">
        ${ui.fld('Layanan', ui.select('layanan_id', list.map(l => [l.id, `${l.pelanggan} — ${l.paket || ''} (${ui.rp(l.tarif)})`]), req.query.layanan, { required: true, placeholder: 'Pilih layanan' }), '', 'full')}
        ${ui.fld('Periode', ui.input('periode', req.query.periode || ui.periodeSekarang(), { type: 'month', required: true }))}
        ${ui.fld('Jumlah dasar', ui.input('jumlah', '', { type: 'number', min: 0 }), 'Kosongkan = tarif layanan')}
        ${ui.fld('Biaya admin', ui.input('biaya_admin', getSetting('billing.biaya_admin', '0'), { type: 'number', min: 0 }))}
        ${ui.fld('Pajak (%)', ui.input('pajak_persen', getSetting('billing.pajak_persen', '0'), { type: 'number', step: '0.01', min: 0 }))}
      </div></div></section>
    <div class="form-actions"><button class="btn btn-primary">${ui.icon('plus', 16)} Buat invoice</button></div>
  </form>`;
  res.send(ui.layoutAdmin(res, { title: 'Invoice Baru', body }));
});

r.post('/tagihan', auth.guard('billing'), async (req, res) => {
  const l = db.prepare('SELECT * FROM layanan WHERE id=?').get(req.body.layanan_id);
  const periode = String(req.body.periode || '');
  if (!l || !/^\d{4}-\d{2}$/.test(periode)) return auth.go(res, '/admin/tagihan/baru', '', 'Layanan/periode tidak valid.');
  const layanan = { ...l };
  if (req.body.jumlah) layanan.tarif = util.toInt(req.body.jumlah);
  const res2 = billing.buatTagihan(layanan, periode, {
    pajak_persen: req.body.pajak_persen != null && req.body.pajak_persen !== '' ? req.body.pajak_persen : undefined,
    biaya_admin: req.body.biaya_admin !== '' ? req.body.biaya_admin : undefined
  });
  if (!res2.ok) {
    /* Tagihan untuk layanan+periode yang sama tidak boleh dobel — arahkan ke invoice
       yang sudah ada (bukti nyata, bukan hanya pesan). */
    const adaId = res2.id || (db.prepare('SELECT id FROM tagihan WHERE layanan_id=? AND periode=?').get(l.id, periode) || {}).id;
    return auth.go(res, `/admin/tagihan?periode=${periode}`, '',
      `Invoice untuk layanan ${l.kode} periode ${ui.periodeLabel(periode)} sudah ada (tidak boleh dobel).`,
      adaId ? `/admin/tagihan/${adaId}` : '');
  }
  auth.audit(req, 'buat invoice', 'tagihan', res2.id, `${res2.nomor} ${ui.rp(res2.total)}`);
  // Notifikasi WhatsApp "Buat Tagihan" (bila diaktifkan di Template Pesan).
  let pesanWa = '';
  try {
    const outWa = await require('../lib/notif').eventTagihanBaru(res2.id);
    if (outWa && outWa.message && !outWa.dilewati) pesanWa = ' WA: ' + outWa.message;
  } catch (err) { pesanWa = ' WA gagal: ' + err.message; }
  auth.go(res, `/admin/tagihan/${res2.id}`, `Invoice ${res2.nomor} dibuat (${ui.rp(res2.total)}).${pesanWa}`);
});

/* ------------------------------------------------------------ detail */

r.get('/tagihan/:id', auth.guard('billing'), (req, res) => {
  const t = detailTagihan(req.params.id);
  if (!t) return auth.go(res, '/admin/tagihan', '', 'Tagihan tidak ditemukan.');
  const pembayaran = db.prepare('SELECT pm.*, m.nama AS metode FROM pembayaran pm LEFT JOIN metode_pembayaran m ON m.id=pm.metode_id WHERE tagihan_id=? ORDER BY pm.id DESC').all(t.id);
  const sisa = t.total - t.dibayar;
  const sisaTagihanLain = db.prepare("SELECT COALESCE(SUM(total-dibayar),0) AS v FROM tagihan WHERE pelanggan_id=? AND id<>? AND status IN ('belum','sebagian')").get(t.pelanggan_id, t.id).v;
  const qrisAktif = getSetting('qris.aktif') === '1' && qris.looksValid(getSetting('qris.payload'));
  let qrImg = '';
  if (qrisAktif && sisa > 0) {
    try { qrImg = `<img src="${res.locals.base}/invoice/${encodeURIComponent(t.nomor)}/qris.png" alt="QRIS" style="width:150px;height:150px;border:1px solid var(--line);border-radius:8px;background:#fff;padding:4px">`; } catch (e) {}
  }
  const body = `
  <div class="row between" style="margin-bottom:16px">
    <div><h2 style="font-size:19px" class="mono">${ui.esc(t.nomor)}</h2><p class="muted small">${ui.esc(t.pelanggan)} · ${ui.periodeLabel(t.periode)}</p></div>
    <div class="row">
      ${ui.statusTagihan(t.status)}
      <a class="btn btn-ghost" href="${res.locals.base}/admin/tagihan/${t.id}/cetak" target="_blank">${ui.icon('printer', 15)} Cetak</a>
      ${t.telepon ? `<form method="post" action="${res.locals.base}/admin/tagihan/${t.id}/wa" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-teal" type="submit">${ui.icon('chat', 15)} Kirim WhatsApp</button></form>` : ''}
    </div>
  </div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Rincian Tagihan</h2></div></header><div class="card-body">
      <div class="grid-2">
        <div>
          <div class="kv"><span class="k">Pelanggan</span><span class="v"><a href="${res.locals.base}/admin/pelanggan/${t.pelanggan_id}">${ui.esc(t.pelanggan)}</a></span></div>
          <div class="kv"><span class="k">Kode pelanggan</span><span class="v mono">${ui.esc(t.kode_pelanggan)}</span></div>
          <div class="kv"><span class="k">Layanan</span><span class="v mono">${ui.esc(t.kode_layanan || '-')}</span></div>
          <div class="kv"><span class="k">Paket</span><span class="v">${ui.esc(t.paket_nama || '-')}</span></div>
        </div>
        <div>
          <div class="kv"><span class="k">Periode</span><span class="v">${ui.periodeLabel(t.periode)}</span></div>
          <div class="kv"><span class="k">Jatuh tempo</span><span class="v">${ui.tgl(t.jatuh_tempo)}</span></div>
          <div class="kv"><span class="k">Tanggal isolir</span><span class="v">${t.tanggal_isolir
            ? `${ui.tgl(t.tanggal_isolir)} <span class="sub">${ui.esc(t.dasar_isolir || '')} (sesuai layanan)</span>`
            : '<span class="muted">layanan tanpa auto-isolir</span>'}</span></div>
          <div class="kv"><span class="k">Dibuat</span><span class="v">${ui.waktu(t.created_at)}</span></div>
          <div class="kv"><span class="k">Metode</span><span class="v">${ui.esc(t.metode_nama || '-')} ${t.pg_provider ? `(${ui.esc(t.pg_provider)})` : ''}</span></div>
        </div>
      </div>
      <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
      <div class="kv"><span class="k">Jumlah dasar</span><span class="v">${ui.rp(t.jumlah)}</span></div>
      <div class="kv"><span class="k">PPN</span><span class="v">${ui.rp(t.pajak)}
        <span class="sub">${Number(t.pajak) ? `tarif layanan memakai pajak` : 'tidak kena pajak (PPN layanan = tidak)'}</span></span></div>
      <div class="kv"><span class="k">Biaya admin</span><span class="v">${ui.rp(t.biaya_admin)}</span></div>
      <div class="kv"><span class="k">Denda</span><span class="v">${ui.rp(t.denda)}</span></div>
      ${Number(t.kode_unik) ? `<div class="kv"><span class="k">Kode unik</span><span class="v">${ui.rp(t.kode_unik)}
        <span class="sub">ikut dijumlahkan ke total</span></span></div>` : ''}
      ${Number(t.promo_id) ? `<div class="kv"><span class="k">Promo</span><span class="v">
        ${ui.badge(t.promo_nama || 'Harga promo', 'violet', true)}
        <span class="sub">harga promo ${ui.rp(t.jumlah)}/bulan · normal ${ui.rp(t.tarif_layanan)}
          ${t.promo_durasi ? ` · ${ui.num(t.promo_durasi)} bulan` : ''}</span></span></div>` : ''}
      <div class="kv" style="font-size:15px"><span class="k bold">Total</span><span class="v bold">${ui.rp(t.total)}</span></div>
      ${Number(t.kode_unik) ? `<p class="small muted" style="margin:-4px 0 8px">Total = ${ui.rp(t.jumlah)}
        ${t.pajak ? `+ pajak ${ui.rp(t.pajak)} ` : ''}${t.biaya_admin ? `+ biaya admin ${ui.rp(t.biaya_admin)} ` : ''}
        + kode unik ${ui.rp(t.kode_unik)} = <strong>${ui.rp(t.total)}</strong>. Transfer <strong>tepat</strong>
        sampai 3 digit terakhir agar pembayaran otomatis cocok.</p>` : ''}
      <div class="kv"><span class="k">Sudah dibayar</span><span class="v">${ui.rp(t.dibayar)}</span></div>
      <div class="kv" style="font-size:15px"><span class="k bold">Sisa</span><span class="v bold" style="color:${sisa > 0 ? 'var(--danger)' : 'var(--ok)'}">${ui.rp(sisa)}</span></div>
      ${sisaTagihanLain > 0 ? `<p class="small muted" style="margin-top:12px">Pelanggan ini masih punya tagihan lain sebesar ${ui.rp(sisaTagihanLain)}.</p>` : ''}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Catat Pembayaran</h2></div></header><div class="card-body">
      ${sisa > 0 ? `<form method="post" action="${res.locals.base}/admin/tagihan/${t.id}/bayar">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Jumlah dibayar', ui.input('jumlah', sisa, { type: 'number', min: 1, required: true }))}
          ${ui.fld('Metode pembayaran', ui.select('metode_kode', [['cash', 'Cash / Tunai'], ['transfer', 'Transfer Bank'], ['pg', 'Payment Gateway'], ['va', 'Virtual Account']], 'cash'))}
          ${ui.fld('Tanggal', ui.input('tanggal', ui.today(), { type: 'date' }))}
          ${ui.fld('Referensi / no. transaksi', ui.input('referensi', '', { placeholder: 'opsional' }))}
          <div class="full"><span class="fld-label">Bukti pembayaran</span>
            <div class="lunas-bukti">
              <label class="btn btn-ghost btn-sm" data-unggah-bukti>
                ${ui.icon('upload', 15)} Pilih File
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden id="f-bayar-file">
              </label>
              <span class="small muted" data-bayar-bukti-nama>Tidak ada file yang dipilih</span>
            </div>
            <input type="hidden" name="bukti" id="f-bayar-bukti" value="">
            <div class="lunas-pratinjau" id="bayar-bukti-pratinjau"></div>
            <span class="fld-hint">Foto kwitansi / screenshot transfer (opsional, maks 15 MB) — tersimpan di riwayat pembayaran.</span>
          </div>
          ${ui.fld('Catatan / keterangan', ui.textarea('catatan', '', { rows: 2, placeholder: 'cth. transfer BCA a/n pelanggan' }), '', 'full')}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:14px">${ui.icon('check', 16)} Simpan pembayaran</button>
      </form>` : `<div class="alert info" style="margin:0">${ui.icon('check', 17)} Tagihan ini sudah lunas.</div>`}
      ${qrImg ? `<div class="qris-box" style="margin-top:16px"><h4 class="small muted" style="margin-bottom:6px">QRIS tagihan</h4>${qrImg}</div>` : ''}
      <hr style="border:0;border-top:1px solid var(--line);margin:16px 0">
      <div class="row">
        ${t.status !== 'batal' && t.dibayar === 0 ? `<form method="post" action="${res.locals.base}/admin/tagihan/${t.id}/batal" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-sm btn-ghost" data-confirm="Batalkan tagihan ini?">Batalkan</button></form>` : ''}
        ${t.dibayar === 0 ? `<form method="post" action="${res.locals.base}/admin/tagihan/${t.id}/hapus" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-sm btn-danger" data-confirm="Hapus tagihan ini permanen?">Hapus</button></form>` : ''}
      </div>
    </div></section>
  </div>
  <section class="card"><header class="card-head"><div><h2>Riwayat Pembayaran</h2></div></header><div class="card-body flush">
    ${ui.tabel([{ label: 'Tanggal' }, { label: 'Jumlah', cls: 'num' }, { label: 'Metode' }, { label: 'Referensi' },
      { label: 'Bukti' }, { label: 'Keterangan' }, { label: 'Petugas' }, { label: '', cls: 'act-cell' }],
      pembayaran.map(p => ({ cells: [
        { html: ui.tgl(p.tanggal) }, { html: ui.rp(p.jumlah), cls: 'num' }, { html: ui.esc(p.metode || p.provider || '-') },
        { html: `<span class="mono">${ui.esc(p.referensi || '-')}</span>` },
        { html: p.bukti
          ? `<a href="${ui.esc(p.bukti)}" target="_blank" rel="noopener" title="Lihat bukti pembayaran">
              <img class="bukti-mini" src="${ui.esc(p.bukti)}" alt="Bukti ${ui.esc(p.nomor || '')}"></a>`
          : '<span class="muted small">—</span>' },
        { html: p.catatan ? `<span class="small">${ui.esc(p.catatan)}</span>` : '<span class="muted small">—</span>' },
        { html: ui.esc(p.user_nama || '-') },
        { html: `<form method="post" action="${res.locals.base}/admin/pembayaran/${p.id}/hapus" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="act danger" data-confirm="Hapus pembayaran ${ui.rp(p.jumlah)}? Saldo kas ikut dikoreksi.">${ui.icon('trash', 15)}</button></form>`, cls: 'act-cell' }
      ] })), { empty: 'Belum ada pembayaran.' })}
  </div></section>`;
  const bolehBayar = res.locals.can('billing.bayar');
  const tombolLunasDetail = bolehBayar && sisa > 0
    ? `<span class="lunas-inline">${ui.tombolLunas({ id: t.id, nomor: t.nomor, sisa, pelanggan: t.pelanggan, label: 'Tandai Lunas', ico: false, cls: 'btn btn-sm btn-teal' })}</span>`
    : '';
  res.send(ui.layoutAdmin(res, {
    title: 'Detail Tagihan', subtitle: t.nomor,
    body: body + (bolehBayar ? ui.modalLunas(res) : '') + tombolLunasDetail,
    script: bolehBayar ? `<script src="${res.locals.base}/assets/js/lunas.js?v=${res.locals.assetVersion}"></script>` : ''
  }));
});

r.post('/tagihan/:id/bayar', auth.guard('billing'), async (req, res) => {
  const t = detailTagihan(req.params.id);
  if (!t) return auth.go(res, '/admin/tagihan', '', 'Tagihan tidak ditemukan.');
  /* Metode bisa datang sebagai kode (cash/transfer/pg/va, dari form baru) atau
     metode_id (form lama / API). Bukti pembayaran ikut tersimpan. */
  const mLunas = req.body.metode_kode ? metodeLunas(req.body.metode_kode) : { kode: '', id: null, label: '' };
  const out = billing.bayar(t.id, {
    jumlah: req.body.jumlah,
    metode_id: mLunas.id || req.body.metode_id,
    referensi: req.body.referensi,
    tanggal: req.body.tanggal,
    bukti: req.body.bukti,
    bukti_nama: req.body.bukti_nama,
    provider: mLunas.kode === 'pg' || mLunas.kode === 'va' ? mLunas.kode : '',
    catatan: req.body.catatan, user_nama: req.user.nama
  });
  if (!out.ok) return auth.go(res, `/admin/tagihan/${t.id}`, '', out.message);
  auth.audit(req, 'pembayaran', 'tagihan', t.id, `${t.nomor} ${ui.rp(out.dibayar)} → ${out.status}`);
  const notifOn = getSetting('notif.pembayaran', '1') === '1';
  if (notifOn) db.prepare(`INSERT INTO notifikasi (user_id, judul, isi, jenis, link, created_at) VALUES (NULL, ?, ?, 'pembayaran', ?, ?)`)
    .run('Pembayaran diterima', `${t.pelanggan} membayar ${ui.rp(out.dibayar)} untuk ${t.nomor}.`, `/admin/tagihan/${t.id}`, new Date().toISOString());
  const extra = await setelahPembayaran(out, t, { oleh: req.user.nama, metode: req.body.metode_id ? 'Manual' : '' });
  auth.go(res, `/admin/tagihan/${t.id}`, `Pembayaran ${ui.rp(out.dibayar)} dicatat. Status: ${out.status}${out.denda ? ` (denda ${ui.rp(out.denda)})` : ''}.${extra}`);
});

/**
 * Efek setelah pembayaran tercatat:
 *   • layanan isolir yang lunas → profil router dikembalikan ke profil langganan,
 *   • pesan otomatis "Pembayaran Diterima" (bila diaktifkan di WhatsApp Gateway).
 */
async function setelahPembayaran(out, t, opts = {}) {
  const isolir = require('../lib/isolir');
  let pesan = '';
  if (out.lunas_layanan) {
    try {
      const buka = await isolir.setelahBayar(out.layanan_id, opts.oleh);
      if (buka && buka.message && !buka.dilewati) pesan += ' ' + buka.message;
    } catch (err) {
      pesan += ' Buka isolir gagal: ' + err.message;
    }
  }
  // Tagihan lunas → profil PPPoE disesuaikan dengan profil paket layanan
  // (mis. EXPIRED → “10 M”). Dilewati bila masih ada tagihan belum lunas.
  if (out.lunas_layanan || (out.tagihan_id && String((t && t.status) || '') === 'lunas')) {
    try {
      const sinkron = await require('../lib/profil-lunas').setelahLunas(out.tagihan_id || (t && t.id), { actor: opts.oleh || 'pembayaran' });
      if (sinkron && sinkron.message && !sinkron.dilewati) pesan += ' Profil: ' + sinkron.message;
    } catch (err) {
      pesan += ' Sinkron profil gagal: ' + err.message;
    }
  }
  try {
    const wa = await require('../lib/notif').eventPembayaran(out.tagihan_id, {
      provider: opts.provider, metode: opts.metode, jumlah: out.dibayar,
      ref: String(Date.now())
    });
    if (wa && wa.message && !wa.dilewati) pesan += ' WA: ' + wa.message;
  } catch (err) {
    pesan += ' WA gagal: ' + err.message;
  }
  return pesan;
}

/**
 * Peta metode pembayaran pada modal “Tandai Lunas” → baris master `metode_pembayaran`.
 * Empat pilihan sesuai permintaan: cash, transfer, payment gateway, virtual account.
 */
const METODE_LUNAS = {
  cash: { kode: 'cash', label: 'Cash' },
  transfer: { kode: 'transfer', label: 'Transfer Bank' },
  pg: { kode: 'pg', label: 'Payment Gateway' },
  va: { kode: 'va', label: 'Virtual Account' }
};

function metodeLunas(kode) {
  const m = METODE_LUNAS[String(kode || '').toLowerCase()];
  if (!m) return { kode: '', id: null, label: '' };
  const row = db.prepare('SELECT id, nama FROM metode_pembayaran WHERE lower(kode) = ? LIMIT 1').get(m.kode);
  return { kode: m.kode, id: row ? row.id : null, label: row ? row.nama : m.label };
}

/**
 * Unggah **bukti pembayaran** (foto kwitansi / screenshot transfer) lewat media
 * proxy platform. Body: byte mentah, header `X-CSRF-Token`. Hanya untuk pengguna
 * yang boleh mencatat pembayaran (`billing.bayar`).
 */
r.post('/tagihan/unggah-bukti', auth.guard('billing'), express.raw({ type: 'application/octet-stream', limit: '16mb' }), async (req, res) => {
  if (!auth.can(req.user, 'billing.bayar')) {
    return res.status(403).json({ ok: false, message: 'Anda tidak memiliki izin mencatat pembayaran.' });
  }
  const nama = String(req.query.nama || 'bukti.png').slice(0, 120);
  const out = await require('../lib/media').unggahGambar(req.body, nama);
  auth.audit(req, 'unggah bukti pembayaran', 'pembayaran', null, `${nama} → ${out.ok ? 'ok' : out.message}`);
  return res.status(out.ok ? 200 : 400).json(out);
});

/**
 * **Tandai lunas / catat pembayaran** dari modal Pembayaran Cepat.
 * Menerima: jumlah (default sisa), metode_kode (cash|transfer|pg|va), tanggal,
 * referensi, bukti (URL hasil unggah), catatan. Dicatat lewat `billing.bayar()`
 * sehingga kas, riwayat pembayaran, isolir, profil router, dan WA ikut berjalan.
 */
r.post('/tagihan/:id/lunas', auth.guard('billing'), async (req, res) => {
  const t = detailTagihan(req.params.id);
  if (!t) return auth.go(res, '/admin/tagihan', '', 'Tagihan tidak ditemukan.');
  const b = req.body || {};
  const m = metodeLunas(b.metode_kode || 'cash');
  const sisa = Math.max(0, Number(t.total) - Number(t.dibayar));
  const jumlah = b.jumlah === undefined || b.jumlah === '' ? sisa : util.toInt(b.jumlah);
  const out = billing.bayar(t.id, {
    jumlah,
    metode_id: m.id,
    provider: m.kode === 'pg' || m.kode === 'va' ? m.kode : '',
    referensi: String(b.referensi || '').trim(),
    tanggal: b.tanggal || ui.today(),
    bukti: String(b.bukti || '').trim(),
    bukti_nama: String(b.bukti_nama || '').trim(),
    user_nama: req.user.nama,
    catatan: String(b.catatan || '').trim() || `Pembayaran ${m.label || 'manual'} dari menu tandai lunas`
  });
  if (!out.ok) return auth.go(res, '/admin/tagihan', '', out.message);
  const extra = await setelahPembayaran(out, t, { oleh: req.user.nama, metode: m.label, provider: m.kode === 'pg' || m.kode === 'va' ? m.kode : '' });
  const buktiTeks = String(b.bukti || '').trim() ? ' Bukti pembayaran tersimpan.' : '';
  const pesan = `${t.nomor} ${out.status === 'lunas' ? 'ditandai LUNAS' : 'dibayar sebagian'} (${m.label || 'manual'}, ${ui.rp(out.dibayar)}).${buktiTeks}${extra}`;
  auth.audit(req, 'tandai lunas', 'tagihan', t.id, `${t.nomor} · ${m.label} · ${ui.rp(out.dibayar)}`);
  auth.go(res, `/admin/tagihan/${t.id}`, pesan);
});

r.post('/pembayaran/:id/hapus', auth.guard('billing'), (req, res) => {
  const out = billing.hapusPembayaran(req.params.id);
  auth.audit(req, 'hapus pembayaran', 'pembayaran', req.params.id, out.message);
  auth.go(res, '/admin/tagihan', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/tagihan/:id/batal', auth.guard('billing'), (req, res) => {
  const out = billing.batalTagihan(req.params.id);
  auth.go(res, `/admin/tagihan/${req.params.id}`, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/tagihan/:id/hapus', auth.guard('billing'), (req, res) => {
  const out = billing.hapusTagihan(req.params.id);
  auth.go(res, '/admin/tagihan', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/tagihan/:id/wa', auth.guard('billing'), async (req, res) => {
  const t = detailTagihan(req.params.id);
  if (!t) return auth.go(res, '/admin/tagihan', '', 'Tagihan tidak ditemukan.');
  if (!wa.isConfigured()) return auth.go(res, `/admin/tagihan/${t.id}`, '', 'Gateway WhatsApp belum dikonfigurasi di Pengaturan → Integrasi.');
  const tpl = db.prepare("SELECT isi FROM wa_template WHERE kode='tagihan_baru'").get();
  const pesan = util.template(tpl ? tpl.isi : 'Halo {{nama}}, tagihan {{periode}} sebesar {{total}} jatuh tempo {{jatuh_tempo}}.', {
    nama: t.pelanggan, periode: ui.periodeLabel(t.periode), total: ui.rp(t.total - t.dibayar),
    jatuh_tempo: ui.tgl(t.jatuh_tempo), nomor: t.nomor, kode_layanan: t.kode_layanan,
    link: `${getSetting('situs.website') || ''}/invoice/${t.nomor}`
  });
  const out = await wa.send(t.telepon, pesan, {
    tujuan: 'tagihan', kejadian: 'tagihan_baru', areaId: wa.areaPelanggan(t.pelanggan_id, t.layanan_id)
  });
  auth.audit(req, 'kirim WA tagihan', 'tagihan', t.id, out.message);
  auth.go(res, `/admin/tagihan/${t.id}`, out.ok ? out.message : '', out.ok ? '' : out.message);
});

/* -------------------------------------------------------------- cetak */

r.get('/tagihan/:id/cetak', auth.guard('billing'), (req, res) => {
  const t = detailTagihan(req.params.id);
  if (!t) return auth.go(res, '/admin/tagihan', '', 'Tagihan tidak ditemukan.');
  const sisa = t.total - t.dibayar;
  const qrisAktif = getSetting('qris.aktif') === '1' && qris.looksValid(getSetting('qris.payload'));
  res.send(`<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Invoice ${ui.esc(t.nomor)}</title>
  <link rel="stylesheet" href="${res.locals.base}/assets/css/app.css?v=${res.locals.assetVersion}"></head>
  <body style="background:#fff;color:#0f172a;padding:24px">
  <div class="no-print" style="max-width:820px;margin:0 auto 14px;display:flex;gap:8px">
    <button class="btn btn-primary btn-sm" data-print>${ui.icon('printer', 15)} Cetak</button>
    <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/tagihan/${t.id}">Kembali</a>
  </div>
  <div class="invoice-sheet">
    <div class="inv-head">${ui.kopInvoice()}
      <div class="inv-title"><div class="big">INVOICE</div><div class="mono">${ui.esc(t.nomor)}</div>
        <div style="font-size:12px;margin-top:4px">${ui.statusTagihan(t.status)}</div></div></div>
    <div class="inv-meta">
      <div><h5>Ditagihkan kepada</h5><strong>${ui.esc(t.pelanggan)}</strong><br><span class="mono">${ui.esc(t.kode_pelanggan)}</span><br>
        ${ui.esc(t.alamat || '')}<br>${ui.esc(t.telepon || '')}</div>
      <div><h5>Detail</h5><div class="ic-row"><span>Layanan</span><span class="mono">${ui.esc(t.kode_layanan || '-')}</span></div>
        <div class="ic-row"><span>Paket</span><span>${ui.esc(t.paket_nama || '-')}</span></div>
        <div class="ic-row"><span>Periode</span><span>${ui.periodeLabel(t.periode)}</span></div>
        <div class="ic-row"><span>Jatuh tempo</span><span>${ui.tgl(t.jatuh_tempo)}</span></div>
        <div class="ic-row"><span>Tanggal isolir</span><span>${t.tanggal_isolir ? ui.tgl(t.tanggal_isolir) : '-'}</span></div></div>
    </div>
    <table><thead><tr><th>Deskripsi</th><th style="text-align:right">Jumlah</th></tr></thead><tbody>
      <tr><td>Langganan internet periode ${ui.periodeLabel(t.periode)}</td><td style="text-align:right">${ui.rp(t.jumlah)}</td></tr>
      <tr><td>PPN</td><td style="text-align:right">${ui.rp(t.pajak)}</td></tr>
      ${t.biaya_admin ? `<tr><td>Biaya admin</td><td style="text-align:right">${ui.rp(t.biaya_admin)}</td></tr>` : ''}
      ${t.denda ? `<tr><td>Denda</td><td style="text-align:right">${ui.rp(t.denda)}</td></tr>` : ''}
      ${Number(t.kode_unik) ? `<tr><td>Kode unik</td><td style="text-align:right">${ui.rp(t.kode_unik)}</td></tr>` : ''}
    </tbody></table>
    <div class="totals"><div><span>Total</span><strong>${ui.rp(t.total)}</strong></div>
      <div><span>Dibayar</span><span>${ui.rp(t.dibayar)}</span></div>
      <div class="grand"><span>Sisa</span><span>${ui.rp(sisa)}</span></div></div>
    ${qrisAktif && sisa > 0 ? `<div style="text-align:center;margin-top:18px"><h5 style="font-size:11px;letter-spacing:.06em;color:#64748b">BAYAR DENGAN QRIS</h5>
      <img src="${res.locals.base}/invoice/${encodeURIComponent(t.nomor)}/qris.png" style="width:190px;height:190px" alt="QRIS"></div>` : ''}
    <div class="inv-sign"><div><div class="line">Pelanggan</div></div><div><div class="line">Admin</div></div></div>
  </div>
  <script src="${res.locals.base}/assets/js/app.js?v=${res.locals.assetVersion}"></script>
  </body></html>`);
});

/* ------------------------------------------------------------- isolir */

r.get('/billing/isolir', auth.guard('billing'), (req, res) => {
  const info = isolir.ringkas();
  const base = res.locals.base;
  const body = `
  <div class="alert info">${ui.icon('info', 17)} Penjadwal isolir memeriksa tiap ${ui.num(info.intervalMenit)} menit.
    Status jadwal: <strong>${info.jadwalAktif ? 'Aktif' : 'Nonaktif'}</strong>${info.terakhir ? ` · terakhir ${ui.waktu(info.terakhir)}` : ''}${info.terakhirHasil ? ` (${ui.esc(info.terakhirHasil)})` : ''}.
    Hanya layanan dengan <em>Auto Isolir = Ya</em> yang diproses. Isolir dijalankan <strong>tepat pada tanggal isolir</strong>
    (dan setiap tanggal itu pada bulan berikutnya) selama tagihan belum lunas.
    <a href="${res.locals.base}/admin/tagihan?tab=sinkronisasi">Sinkronisasi sekarang →</a></div>
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Layanan auto-isolir', ui.num(info.total), { icon: 'router', color: '#0ea5e9' })}
    ${ui.statCard('Siap diisolir', ui.num(info.siap), { icon: 'warning', color: '#ef4444', foot: 'tanggal isolir sudah tiba' })}
    ${ui.statCard('Masih menunggu', ui.num(info.nunggu), { icon: 'clock', color: '#f59e0b' })}
    ${ui.statCard('Profil isolir', ui.esc(info.profil), { icon: 'power', color: '#8b5cf6', foot: info.bukaOtomatis ? 'buka isolir otomatis aktif' : 'buka isolir manual' })}
  </div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Simulasi Isolir</h2><p>Layanan yang akan diproses bila penjadwal berjalan sekarang</p></div>
      <form method="post" action="${base}/admin/billing/isolir/jalankan" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-primary btn-sm" data-confirm="Jalankan isolir untuk ${info.siap} layanan sekarang?">${ui.icon('power', 15)} Jalankan sekarang</button></form></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Layanan' }, { label: 'Pelanggan' }, { label: 'Jatuh tempo' }, { label: 'Tanggal isolir' }, { label: 'Telat', cls: 'num' }, { label: 'Tunggakan', cls: 'num' }, { label: 'Aksi' }, { label: 'Router' }],
    info.siapList.map(x => ({
      cells: [
        { html: `<a class="mono" href="${base}/admin/layanan/${x.id}">${ui.esc(x.kode)}</a>` },
        { html: ui.esc(x.pelanggan) },
        { html: ui.tgl(x.tempo_terdekat) },
        { html: ui.tgl(x.tanggal_isolir) + `<span class="sub">${ui.esc(x.dasar_isolir)} · profil ${ui.esc(info.profil)}</span>` },
        { html: x.lewat > 0 ? ui.num(x.lewat) + ' hari' : (x.lewat === 0 ? 'hari ini' : `${ui.num(-x.lewat)} hari lagi`), cls: 'num' },
        { html: ui.rp(x.tunggakan), cls: 'num' },
        { html: ui.badge(x.aksi_isolir, 'violet') },
        { html: ui.esc(x.router_nama || '-') }
      ]
    })), { empty: 'Tidak ada layanan yang siap diisolir.' })}
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Pengaturan Isolir</h2></div></header><div class="card-body">
      <form method="post" action="${base}/admin/billing/isolir/pengaturan">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Jadwal isolir otomatis', ui.select('jadwal_aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], getSetting('isolir.jadwal_aktif', '1')))}
          ${ui.fld('Interval pemeriksaan (menit)', ui.input('interval_menit', getSetting('isolir.interval_menit', '10'), { type: 'number', min: 1, max: 1440 }))}
          ${ui.fld('PPP profile isolir', ui.input('profile', getSetting('isolir.profile', 'EXPIRED')),
      'Dipakai aksi “Change Profile” (contoh: EXPIRED). Bila profil tidak ada di router, secret dinonaktifkan dan pesannya dicatat.')}
          ${ui.fld('Buka isolir otomatis saat lunas', ui.select('buka_otomatis', [['1', 'Ya'], ['0', 'Tidak']], getSetting('isolir.buka_otomatis', '1')),
        'Pembayaran lunas → profil router kembali ke profil langganan (paket) & status pelanggan Aktif.')}
        </div>
        <div class="form-actions"><button class="btn btn-primary btn-sm">Simpan</button></div>
      </form>
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Isolir Otomatis', subtitle: 'Simulasi & eksekusi isolir', body }));
});

r.post('/billing/isolir/jalankan', auth.guard('billing'), async (req, res) => {
  const hasil = await isolir.jalankan({ actor: req.user.nama });
  auth.audit(req, 'jalankan isolir', 'layanan', null, `${hasil.diisolir} layanan`);
  auth.go(res, '/admin/billing/isolir', hasil.diisolir ? `${hasil.diisolir} layanan diisolir.` : '', hasil.diisolir ? '' : 'Tidak ada layanan yang siap diisolir.');
});

r.post('/billing/isolir/pengaturan', auth.guard('billing'), (req, res) => {
  const b = req.body;
  db.prepare("INSERT INTO settings (key,value) VALUES ('isolir.jadwal_aktif',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(b.jadwal_aktif === '1' ? '1' : '0');
  db.prepare("INSERT INTO settings (key,value) VALUES ('isolir.interval_menit',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(util.toInt(b.interval_menit, 10)));
  db.prepare("INSERT INTO settings (key,value) VALUES ('isolir.profile',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(b.profile || 'EXPIRED'));
  db.prepare("INSERT INTO settings (key,value) VALUES ('isolir.buka_otomatis',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(b.buka_otomatis === '0' ? '0' : '1');
  auth.audit(req, 'ubah pengaturan isolir', 'settings', null, 'isolir');
  auth.go(res, '/admin/billing/isolir', 'Pengaturan isolir disimpan.');
});

/**
 * POST /admin/billing/sinkronisasi — eksekusi isolir untuk SEMUA layanan yang
 * tanggal isolirnya sudah tiba & belum lunas (termasuk eksisting), dan opsional
 * membuka isolir yang sudah lunas. Hasil nyata per layanan dilaporkan di flash.
 */
r.post('/billing/sinkronisasi', auth.guard('billing'), async (req, res) => {
  const termasukNonaktif = String(req.body.termasuk_nonaktif || '0') === '1';
  const bukaLunas = String(req.body.buka_lunas || '1') === '1';
  const hasil = await isolir.jalankan({
    actor: req.user.nama, batas: 100, termasukNonaktif, bukaLunas
  });
  auth.audit(req, 'sinkronisasi isolir', 'layanan', null,
    `${hasil.diisolir} diisolir, ${(hasil.dibuka || []).length} dibuka`
    + `${termasukNonaktif ? ' (termasuk Auto Isolir = Tidak)' : ''}`);
  const bagian = [
    `${hasil.diisolir} layanan diisolir`,
    bukaLunas ? `${(hasil.dibuka || []).length} isolir dibuka (sudah lunas)` : ''
  ].filter(Boolean).join(' · ');
  // Pesan router yang menyebut kegagalan (mis. profil EXPIRED tidak ada) tetap dilaporkan.
  const pesanGagal = (hasil.hasil || []).filter(h => /gagal|tidak ditemukan/i.test(String(h.pesan || ''))).length;
  const tidakAda = hasil.diisolir === 0 && !(hasil.dibuka || []).length;
  return auth.go(res, '/admin/tagihan?tab=sinkronisasi',
    tidakAda ? '' : `Sinkronisasi selesai — ${bagian}.`
      + (pesanGagal ? ` ${pesanGagal} layanan mencatat pesan router yang perlu dicek.` : ''),
    tidakAda ? 'Tidak ada layanan yang perlu diisolir/dibuka — semua sudah sesuai jadwal.' : '');
});

/* ----------------------------------------------------------- generate */

r.get('/billing/generate', auth.guard('billing'), (req, res) => {
  const o = { paket: db.prepare('SELECT id, nama FROM paket ORDER BY urutan').all(), area: db.prepare('SELECT id, nama FROM area ORDER BY nama').all() };
  const jd = require('../lib/jadwal').setelanGenerate();
  jd.aktif = jd.aktif === true;
  const preview = db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE status='aktif'").get().c;
  const sudah = db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE periode=?').get(ui.periodeSekarang()).c;
  const body = `
  ${ui.toolbar(`<div class="chips">
      <a class="chip" href="${res.locals.base}/admin/billing/generate">Generate Billing</a>
      <a class="chip" href="${res.locals.base}/admin/billing/kalender">Kalender Jatuh Tempo</a>
      <a class="chip" href="${res.locals.base}/admin/billing/rekonsiliasi">Rekonsiliasi</a>
      <a class="chip" href="${res.locals.base}/admin/billing/kartu">Kartu & Scan</a>
      <a class="chip" href="${res.locals.base}/admin/billing/massal">Update Massal</a>
    </div>`)}
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Generate Tagihan Massal</h2><p>Buat tagihan untuk semua layanan aktif pada periode terpilih</p></div></header>
      <div class="card-body">
        <form method="post" action="${res.locals.base}/admin/billing/generate">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid">
            ${ui.fld('Periode', ui.input('periode', ui.periodeSekarang(), { type: 'month', required: true }))}
            ${ui.fld('Tanggal jatuh tempo', ui.input('jatuh_tempo', getSetting('billing.jatuh_tempo_hari', '10'), { type: 'number', min: 1, max: 28 }), 'Disimpan sebagai pengaturan default')}
            ${ui.fld('Filter paket (opsional)', ui.select('paket_id', o.paket.map(p => [p.id, p.nama]), '', { placeholder: 'Semua paket' }))}
            ${ui.fld('Filter area (opsional)', ui.select('area_id', o.area.map(a => [a.id, a.nama]), '', { placeholder: 'Semua area' }))}
          </div>
          <div class="alert info" style="margin-top:16px">${ui.icon('info', 17)} ${ui.num(preview)} layanan aktif akan diproses. Tagihan yang sudah ada pada periode tersebut otomatis dilewati (tidak dobel).</div>
          <div class="form-actions"><button class="btn btn-primary" data-confirm="Generate tagihan massal sekarang?">${ui.icon('flash', 16)} Generate sekarang</button></div>
        </form>
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Status Periode Ini</h2></div></header><div class="card-body">
      <div class="kv"><span class="k">Periode</span><span class="v">${ui.periodeLabel(ui.periodeSekarang())}</span></div>
      <div class="kv"><span class="k">Tagihan sudah dibuat</span><span class="v">${ui.num(sudah)}</span></div>
      <div class="kv"><span class="k">Layanan aktif</span><span class="v">${ui.num(preview)}</span></div>
      <div class="kv"><span class="k">Belum tertagih</span><span class="v">${ui.num(Math.max(0, preview - sudah))}</span></div>
      <hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
      <p class="small muted">Setelah generate, Anda bisa mengirim notifikasi tagihan lewat WhatsApp atau Telegram dari halaman daftar tagihan.</p>
      <div class="row" style="margin-top:10px">
        <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/tagihan?periode=${ui.periodeSekarang()}">Lihat tagihan</a>
      </div>
    </div></section>
  </div>
  <section class="card"><header class="card-head"><div><h2>Penjadwalan Otomatis</h2><p>Generate tagihan tiap bulan tanpa klik manual</p></div>
      ${jd.aktif ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')}</header>
    <div class="card-body">
      <form method="post" action="${res.locals.base}/admin/billing/jadwal">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid cols-3">
          ${ui.fld('Aktifkan jadwal', ui.select('jadwal_aktif', [['1', 'Ya'], ['0', 'Tidak']], jd.aktif ? '1' : '0'))}
          ${ui.fld('Tanggal generate', ui.input('jadwal_tanggal', jd.tanggal, { type: 'number', min: 1, max: 28 }), 'Tiap bulan pada tanggal ini')}
          ${ui.fld('Status terakhir', ui.input('', jd.terakhir ? ui.waktu(jd.terakhir) : 'belum pernah', { readonly: true }))}
        </div>
        <div class="form-actions"><button class="btn btn-primary btn-sm">${ui.icon('calendar', 15)} Simpan jadwal</button></div>
      </form>
      <p class="small muted" style="margin-top:10px">Penjadwal memeriksa setiap 10 menit selama aplikasi berjalan. Tagihan yang sudah ada pada periode tersebut otomatis dilewati.
        ${jd.terakhirHasil ? `Hasil terakhir: ${ui.esc(jd.terakhirHasil)}` : ''}</p>
      <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
        <span>Setelan lengkap (periode prabayar/pascabayar, metode generate, isolir, kirim pesan) ada di
        <a href="${res.locals.base}/admin/billing/jadwal">Jadwal Billing →</a></span></div>
    </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Generate Billing', subtitle: 'Penagihan massal per periode', body }));
});

r.post('/billing/generate', auth.guard('billing'), async (req, res) => {
  const periode = String(req.body.periode || '');
  if (!/^\d{4}-\d{2}$/.test(periode)) return auth.go(res, '/admin/billing/generate', '', 'Periode tidak valid.');
  if (req.body.jatuh_tempo) {
    db.prepare("INSERT INTO settings (key,value) VALUES ('billing.jatuh_tempo_hari',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(util.toInt(req.body.jatuh_tempo)));
  }
  const out = billing.generateMassal(periode, { paket_id: req.body.paket_id || null, area_id: req.body.area_id || null,
    jatuh_tempo: req.body.jatuh_tempo ? util.toInt(req.body.jatuh_tempo) : null });
  auth.audit(req, 'generate billing', 'tagihan', null, `${periode}: ${out.dibuat} tagihan, ${out.dilewati} dilewati, total ${out.total}`);
  const notifyOn = getSetting('notif.tagihan_baru', '1') === '1';
  if (notifyOn && out.dibuat) {
    db.prepare(`INSERT INTO notifikasi (user_id, judul, isi, jenis, link, created_at) VALUES (NULL, ?, ?, 'tagihan', ?, ?)`)
      .run('Billing digenerate', `${out.dibuat} tagihan ${ui.periodeLabel(periode)} senilai ${ui.rp(out.total)} dibuat.`, `/admin/tagihan?periode=${periode}`, new Date().toISOString());
    if (getSetting('telegram.aktif') === '1') telegram.send(`<b>Generate billing</b>\nPeriode ${ui.periodeLabel(periode)}: ${out.dibuat} tagihan, total ${ui.rp(out.total)}.`).catch(() => {});
  }
  /* Notifikasi WhatsApp HANYA untuk invoice yang BARU dibuat pada putaran ini.
     Sebelumnya kode ini mengambil 50 invoice terakhir pada periode tersebut —
     invoice lama (yang mungkin sudah pernah dikirim lewat form pelanggan baru
     atau generate sebelumnya) ikut dikirim lagi. Itu sumber pesan WhatsApp dobel.
     `out.ids` berisi id tagihan yang benar-benar baru dibuat; eventTagihanBaru
     juga menolak invoice yang sudah pernah dinotifikasikan (ref tagihan-<id>). */
  let pesanWa = '';
  const idBaru = Array.isArray(out.ids) ? out.ids : [];
  if (idBaru.length && require('../lib/notif').aktif('tagihan_baru')) {
    let terkirim = 0;
    let dilewati = 0;
    for (const id of idBaru) {
      try {
        const r2 = await require('../lib/notif').eventTagihanBaru(id);
        if (r2 && r2.ok) terkirim++;
        else if (r2 && r2.dobel) dilewati++;
      } catch (err) { /* dicatat di log notifikasi */ }
    }
    pesanWa = ` Notifikasi WhatsApp tagihan: ${terkirim} terkirim`;
    pesanWa += dilewati ? `, ${dilewati} sudah pernah dikirim (dilewati).` : '.';
  }
  auth.go(res, `/admin/tagihan?periode=${periode}`, `${out.dibuat} tagihan dibuat (${ui.rp(out.total)}), ${out.dilewati} dilewati karena sudah ada.${pesanWa}`);
});

/** Simpan jadwal dari halaman Generate Billing → memakai setelan yang sama dengan Jadwal Billing. */
r.post('/billing/jadwal', auth.guard('billing'), (req, res) => {
  const jadwalLib = require('../lib/jadwal');
  const sebelum = jadwalLib.setelanGenerate();
  const aktif = req.body.jadwal_aktif != null ? req.body.jadwal_aktif : req.body.auto_generate;
  const tanggal = req.body.jadwal_tanggal != null ? req.body.jadwal_tanggal : req.body.auto_generate_day;
  const sesudah = jadwalLib.simpanSetelanGenerate({
    aktif: aktif === '1' ? '1' : '0',
    periode_prabayar: sebelum.periodePrabayar,
    periode_pascabayar: sebelum.periodePascabayar,
    metode: sebelum.metode,
    tanggal,
    lead_hari: sebelum.leadHari
  });
  auth.audit(req, 'ubah jadwal billing', 'settings', null, `aktif=${sesudah.aktif ? 1 : 0} tgl=${sesudah.tanggal}`);
  auth.go(res, '/admin/billing/generate',
    `Jadwal generate disimpan: ${sesudah.aktif ? 'aktif' : 'nonaktif'} setiap tanggal ${sesudah.tanggal}.`);
});

/* ----------------------------------------------------------- kalender */

r.get('/billing/kalender', auth.guard('billing'), (req, res) => {
  const bulan = /^\d{4}-\d{2}$/.test(String(req.query.bulan || '')) ? req.query.bulan : ui.periodeSekarang();
  const [y, m] = bulan.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const days = new Date(y, m, 0).getDate();
  const startDow = (first.getDay() + 6) % 7;
  const tagihan = db.prepare(`SELECT t.id, t.nomor, t.jatuh_tempo, t.total, t.status, p.nama AS pelanggan, l.kode AS kode_layanan
    FROM tagihan t JOIN pelanggan p ON p.id=t.pelanggan_id LEFT JOIN layanan l ON l.id=t.layanan_id
    WHERE t.periode=? ORDER BY t.jatuh_tempo`).all(bulan);
  const byDay = {};
  for (const t of tagihan) {
    const d = parseInt(String(t.jatuh_tempo).slice(8, 10), 10);
    (byDay[d] = byDay[d] || []).push(t);
  }
  const totalBulan = tagihan.reduce((s, t) => s + t.total, 0);
  const lunas = tagihan.filter(t => t.status === 'lunas').reduce((s, t) => s + t.total, 0);
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push('<div class="cal-cell out"></div>');
  for (let d = 1; d <= days; d++) {
    const list = byDay[d] || [];
    const isToday = ui.today() === `${bulan}-${String(d).padStart(2, '0')}`;
    cells.push(`<div class="cal-cell${isToday ? ' today' : ''}"><span class="cal-date">${d}</span>
      ${list.slice(0, 4).map(t => `<a class="cal-item ${t.status === 'lunas' ? 'done' : (t.status === 'belum' && t.jatuh_tempo < ui.today() ? 'late' : '')}" href="${res.locals.base}/admin/tagihan/${t.id}" title="${ui.esc(t.pelanggan)} · ${ui.rp(t.total)}">${ui.esc(t.pelanggan)}</a>`).join('')}
      ${list.length > 4 ? `<span class="small muted">+${list.length - 4} lagi</span>` : ''}</div>`);
  }
  const next = new Date(y, m, 1);
  const prev = new Date(y, m - 2, 1);
  const fmt = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
  const body = `
  ${ui.toolbar(`<div class="row" style="gap:8px">
      <a class="btn btn-ghost btn-sm" href="?bulan=${fmt(prev)}">‹ Sebelumnya</a>
      <strong style="min-width:160px;text-align:center">${ui.periodeLabel(bulan)}</strong>
      <a class="btn btn-ghost btn-sm" href="?bulan=${fmt(next)}">Berikutnya ›</a>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/billing/kalender?bulan=${bulan}&export=1">${ui.icon('download', 15)} Export</a>
      <a class="btn btn-primary btn-sm" href="${res.locals.base}/admin/billing/generate?periode=${bulan}">${ui.icon('flash', 15)} Generate ${ui.periodeLabel(bulan)}</a>
    </div>`)}
  <div class="grid-3" style="margin-bottom:20px">
    ${ui.statCard('Tagihan periode', ui.num(tagihan.length), { icon: 'receipt', color: '#0ea5e9' })}
    ${ui.statCard('Nilai tagihan', ui.rp(totalBulan), { icon: 'wallet', color: '#8b5cf6' })}
    ${ui.statCard('Sudah terbayar', ui.rp(lunas), { icon: 'check', color: '#22c55e', foot: totalBulan ? Math.round(lunas / totalBulan * 100) + '%' : '' })}
  </div>
  <section class="card"><header class="card-head"><div><h2>Kalender Jatuh Tempo</h2><p>${ui.periodeLabel(bulan)}</p></div>
    <div class="row small muted"><span class="row" style="gap:5px"><i style="width:9px;height:9px;border-radius:3px;background:var(--danger-soft);display:inline-block"></i> terlambat</span>
      <span class="row" style="gap:5px"><i style="width:9px;height:9px;border-radius:3px;background:var(--ok-soft);display:inline-block"></i> lunas</span></div></header>
    <div class="card-body"><div class="cal-grid">
      ${['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map(d => `<div class="cal-dow">${d}</div>`).join('')}
      ${cells.join('')}
    </div></div></section>`;
  if (req.query.export === '1') {
    return util.csv(res, `jadwal-tagihan-${bulan}.csv`, ['Invoice', 'Pelanggan', 'Layanan', 'Jatuh tempo', 'Total', 'Status'],
      tagihan.map(t => [t.nomor, t.pelanggan, t.kode_layanan, t.jatuh_tempo, t.total, t.status]));
  }
  res.send(ui.layoutAdmin(res, { title: 'Kalender Jatuh Tempo', subtitle: ui.periodeLabel(bulan), body }));
});

/* ------------------------------------------------------ rekonsiliasi */

r.get('/billing/rekonsiliasi', auth.guard('billing'), (req, res) => {
  const belum = db.prepare(`SELECT t.*, p.nama AS pelanggan FROM tagihan t JOIN pelanggan p ON p.id=t.pelanggan_id
    WHERE t.status IN ('belum','sebagian') AND t.total > t.dibayar ORDER BY t.jatuh_tempo LIMIT 100`).all();
  const mutasi = db.prepare('SELECT m.*, b.nama_bank FROM mutasi_bank m LEFT JOIN rekening_bank b ON b.id=m.bank_id ORDER BY m.tanggal DESC, m.id DESC LIMIT 100').all();
  const belumCocok = mutasi.filter(m => !m.terrekonsiliasi);
  const body = `
  <div class="alert info">${ui.icon('info', 17)} Cocokkan mutasi rekening dengan tagihan. Menekan “Cocokkan” akan mencatat pembayaran dan mengoreksi kas sekaligus.</div>
  ${ui.toolbar(`<div class="row" style="gap:8px;flex-wrap:wrap">
      <form method="post" action="${res.locals.base}/admin/billing/rekonsiliasi/auto" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-ghost">${ui.icon('refresh', 15)} Cocokkan otomatis</button></form>
      <form method="post" action="${res.locals.base}/admin/billing/rekonsiliasi/moota" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-teal" ${moota.isConfigured() ? '' : 'disabled title="Isi token Moota dulu"'}>${ui.icon('download', 15)} Tarik mutasi Moota</button></form>
      <span class="spacer"></span>
      <form method="post" action="${res.locals.base}/admin/keuangan/mutasi" class="row" style="gap:6px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input class="input" name="tanggal" type="date" value="${ui.today()}" required>
        <input class="input" name="jumlah" type="number" min="1" placeholder="Jumlah" required style="width:130px">
        <input class="input" name="keterangan" placeholder="Keterangan mutasi" required>
        <button class="btn btn-ghost">${ui.icon('plus', 15)} Mutasi manual</button>
      </form>
    </div>`)}
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Mutasi Belum Cocok</h2><p>${belumCocok.length} mutasi</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Jumlah', cls: 'num' }, { label: 'Keterangan' }, { label: '', cls: 'act-cell' }],
        belumCocok.map(m => ({ cells: [
          { html: ui.tgl(m.tanggal) }, { html: ui.rp(m.jumlah), cls: 'num' },
          { html: `${ui.esc(m.keterangan)}<span class="sub">${ui.esc(m.nama_bank || m.sumber)} · ${ui.esc(m.referensi || '')}</span>` },
          { html: `<form method="post" action="${res.locals.base}/admin/billing/rekonsiliasi/cocok" class="row" style="gap:4px;justify-content:flex-end">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="mutasi_id" value="${m.id}">
            <select class="input" name="tagihan_id" style="min-width:190px;min-height:30px;padding:3px 6px" required>
              <option value="">Pilih tagihan…</option>
              ${belum.map(t => `<option value="${t.id}">${ui.esc(t.nomor)} · ${ui.esc(t.pelanggan)} · ${ui.rp(t.total - t.dibayar)}</option>`).join('')}
            </select><button class="btn btn-xs btn-primary">Cocokkan</button></form>`, cls: 'act-cell' }
        ] })), { empty: 'Tidak ada mutasi yang menunggu pencocokan.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Tagihan Belum Lunas</h2><p>${belum.length} tagihan</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Invoice' }, { label: 'Pelanggan' }, { label: 'Sisa', cls: 'num' }],
        belum.map(t => ({ cells: [
          { html: `<a class="mono" href="${res.locals.base}/admin/tagihan/${t.id}">${ui.esc(t.nomor)}</a>` },
          { html: `${ui.esc(t.pelanggan)}<span class="sub">${ui.tgl(t.jatuh_tempo)}</span>` },
          { html: ui.rp(t.total - t.dibayar), cls: 'num' }
        ] })), { empty: 'Semua tagihan lunas. 🎉' })}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Rekonsiliasi', subtitle: 'Cocokkan mutasi bank dengan tagihan', body }));
});

r.post('/billing/rekonsiliasi/cocok', auth.guard('billing'), async (req, res) => {
  const m = db.prepare('SELECT * FROM mutasi_bank WHERE id=?').get(req.body.mutasi_id);
  const t = db.prepare('SELECT * FROM tagihan WHERE id=?').get(req.body.tagihan_id);
  if (!m || !t) return auth.go(res, '/admin/billing/rekonsiliasi', '', 'Data mutasi/tagihan tidak ditemukan.');
  const metode = db.prepare("SELECT id FROM metode_pembayaran WHERE kode='transfer'").get();
  const out = billing.bayar(t.id, {
    jumlah: Math.min(m.jumlah, t.total - t.dibayar), metode_id: metode ? metode.id : null, referensi: m.referensi || `MUT-${m.id}`,
    tanggal: m.tanggal, mutasi_id: m.id, user_nama: req.user.nama, catatan: 'Rekonsiliasi mutasi bank'
  });
  if (!out.ok) return auth.go(res, '/admin/billing/rekonsiliasi', '', out.message);
  auth.audit(req, 'rekonsiliasi', 'mutasi_bank', m.id, `${t.nomor} ← ${ui.rp(m.jumlah)}`);
  const extra = await setelahPembayaran(out, t, { oleh: req.user.nama, metode: 'Transfer' });
  auth.go(res, '/admin/billing/rekonsiliasi', `Mutasi ${ui.rp(m.jumlah)} dicocokkan dengan ${t.nomor}.${extra}`);
});

r.post('/billing/rekonsiliasi/auto', auth.guard('billing'), (req, res) => {
  const mutasi = db.prepare('SELECT * FROM mutasi_bank WHERE terrekonsiliasi=0 AND tipe=\'masuk\' ORDER BY tanggal').all();
  let cocok = 0;
  for (const m of mutasi) {
    const t = db.prepare(`SELECT * FROM tagihan WHERE status IN ('belum','sebagian') AND (total-dibayar) <= ? AND (total-dibayar) >= ?
      ORDER BY ABS((total-dibayar) - ?) LIMIT 1`).get(m.jumlah, m.jumlah * 0.98, m.jumlah);
    if (!t) continue;
    const metode = db.prepare("SELECT id FROM metode_pembayaran WHERE kode='transfer'").get();
    const out = billing.bayar(t.id, { jumlah: Math.min(m.jumlah, t.total - t.dibayar), metode_id: metode ? metode.id : null, referensi: m.referensi || `MUT-${m.id}`, tanggal: m.tanggal, mutasi_id: m.id, user_nama: req.user.nama, catatan: 'Rekonsiliasi otomatis' });
    if (out.ok) cocok++;
  }
  auth.audit(req, 'rekonsiliasi otomatis', 'mutasi_bank', null, `${cocok} dari ${mutasi.length} mutasi`);
  auth.go(res, '/admin/billing/rekonsiliasi', `${cocok} mutasi berhasil dicocokkan otomatis dari ${mutasi.length} mutasi masuk.`);
});

r.post('/billing/rekonsiliasi/moota', auth.guard('billing'), async (req, res) => {
  const akunMutasi = mutasiLib.akunAktif('moota');
  if (!akunMutasi) return auth.go(res, '/admin/billing/rekonsiliasi', '', 'Integrasi mutasi Moota belum dibuat. Buka Integrasi → Mutasi Bank.');
  if (!Number(akunMutasi.status)) return auth.go(res, '/admin/billing/rekonsiliasi', '', `Integrasi ${akunMutasi.nama} sedang Nonaktif.`);

  // 1) Daftar rekening (API v2) → disegarkan ke master rekening_bank.
  // Cache 5 menit dipakai bila ada: klik "Tarik mutasi" berulang tidak menghabiskan
  // kuota API Moota (limit 30/menit + Cloudflare 1015). Daftar rekening jarang berubah.
  const daftarBank = await moota.banks(akunMutasi);
  if (!daftarBank.ok) {
    return auth.go(res, '/admin/billing/rekonsiliasi', '', `Gagal mengambil rekening Moota — ${daftarBank.message}`);
  }
  const peta = mutasiLib.sinkronBank(daftarBank.bank, 'moota');

  // 2) Mutasi terbaru. Satu halaman (maks 250) per klik supaya tidak menabrak
  //    rate limit Moota (30 permintaan/menit); yang sudah pernah diimpor dilewati.
  const tarik = await moota.mutations(1, 100, akunMutasi);
  if (!tarik.ok) return auth.go(res, '/admin/billing/rekonsiliasi', '', `Gagal mengambil mutasi Moota — ${tarik.message}`);

  const out = await mutasiLib.proses({ akun: akunMutasi, baris: tarik.rows });
  auth.audit(req, 'tarik mutasi moota', 'mutasi_bank', null,
    `${out.dicatat} baru, ${out.dilewati} dilewati, ${out.tagihan.length} tagihan lunas`);

  const bagian = [`${out.dicatat} mutasi baru ditarik dari Moota`];
  if (out.dilewati) bagian.push(`${out.dilewati} sudah pernah tercatat`);
  if (out.tagihan.length) bagian.push(`${out.tagihan.length} tagihan otomatis lunas (${out.tagihan.map(t => t.nomor).join(', ')})`);
  if (out.ganda.length) bagian.push(`${out.ganda.length} nominal ganda perlu dicek manual`);
  if (tarik.meta && tarik.meta.total) bagian.push(`total mutasi di Moota ${tarik.meta.total}`);
  const waGagal = (out.wa || []).filter(w => !w.ok);
  const peringatan = waGagal.length ? ` WhatsApp gagal: ${waGagal.map(w => `${w.nomor} (${w.message})`).join('; ')}` : '';
  const pesan = `${bagian.join(' · ')}. Rekening Moota: ${daftarBank.bank.length} (${daftarBank.bank.map(b => b.label).join(', ') || '-'}).${peringatan}`;
  auth.go(res, '/admin/billing/rekonsiliasi', pesan);
});

/* --------------------------------------------------- kartu & scan */

r.get('/billing/kartu', auth.guard('billing'), async (req, res) => {
  const q = String(req.query.q || '').trim();
  const area = req.query.area || '';
  let where = " WHERE l.status='aktif'"; const params = [];
  if (q) { where += ' AND (p.nama LIKE ? OR l.kode LIKE ? OR p.kode LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (area) { where += ' AND l.area_id=?'; params.push(area); }
  const rows = db.prepare(`SELECT l.*, p.nama AS pelanggan, p.kode AS kode_pelanggan, pk.nama AS paket_nama, a.nama AS area_nama
    FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id LEFT JOIN paket pk ON pk.id=l.paket_id LEFT JOIN area a ON a.id=l.area_id
    ${where} ORDER BY p.nama LIMIT 60`).all(...params);
  const withQr = [];
  for (const l of rows) {
    let qr = '';
    try { qr = await QRCode.toDataURL(`${res.locals.base || ''}/admin/billing/kartu/${l.id}`, { margin: 1, width: 220 }); } catch (e) {}
    withQr.push({ ...l, qr });
  }
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari pelanggan atau kode layanan…">
      <select class="input" name="area"><option value="">Semua area</option>${db.prepare('SELECT id,nama FROM area ORDER BY nama').all().map(a => `<option value="${a.id}"${String(area) === String(a.id) ? ' selected' : ''}>${ui.esc(a.nama)}</option>`).join('')}</select>
      <button class="btn btn-ghost">${ui.icon('search', 15)} Cari</button>
      <span class="spacer"></span>
      <button class="btn btn-primary" type="button" data-print>${ui.icon('printer', 15)} Cetak kartu</button>
      <a class="btn btn-teal" href="${res.locals.base}/admin/billing/scan">${ui.icon('qr', 15)} Scan kartu</a>
    </form>`)}
  <div class="alert info no-print">${ui.icon('info', 17)} Kartu berisi kode QR menuju halaman detail layanan. Tempel di perangkat pelanggan atau bagikan saat penagihan.</div>
  <div class="grid-4">
    ${withQr.map(l => `<div class="card" style="margin-bottom:0"><div class="card-body" style="text-align:center">
      <div class="row between" style="margin-bottom:6px">${ui.logoMerek(res, { cls: 'sm' })}
        <span class="small muted">${ui.esc(l.area_nama || '')}</span></div>
      <strong style="display:block;font-size:13px">${ui.esc(l.pelanggan)}</strong>
      <span class="small muted mono">${ui.esc(l.kode)}</span>
      ${l.qr ? `<img src="${l.qr}" alt="QR ${ui.esc(l.kode)}" style="width:120px;height:120px;margin:8px auto;display:block">` : ''}
      <div class="small">${ui.esc(l.paket_nama || '')}</div>
      <div class="small muted">Jatuh tempo tgl ${l.jatuh_tempo}</div>
    </div></div>`).join('') || ui.emptyState('Belum ada layanan aktif.')}
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Kartu Layanan', subtitle: 'Cetak & scan kartu tagihan', body }));
});

r.get('/billing/kartu/:id', auth.guard('billing'), (req, res) => {
  const l = db.prepare('SELECT layanan_id FROM layanan WHERE id=?').get(req.params.id);
  if (!l) return auth.go(res, '/admin/billing/kartu', '', 'Kartu tidak dikenali.');
  const t = db.prepare('SELECT id FROM tagihan WHERE layanan_id=? ORDER BY periode DESC LIMIT 1').get(l.layanan_id);
  if (t) return res.redirect(`${res.locals.base}/admin/tagihan/${t.id}`);
  auth.go(res, `/admin/layanan/${l.layanan_id}`, 'Kartu dikenali.');
});

r.get('/billing/scan', auth.guard('billing'), (req, res) => {
  const kode = String(req.query.kode || '').trim();
  let hasil = '';
  if (kode) {
    const m = /\/kartu\/(\d+)/.exec(kode);
    if (m) {
      const l = db.prepare('SELECT id FROM layanan WHERE id=?').get(m[1]);
      if (l) return res.redirect(`${res.locals.base}/admin/layanan/${l.id}`);
    }
    const p = db.prepare('SELECT id FROM pelanggan WHERE kode=? OR telepon=?').get(kode, kode);
    if (p) return res.redirect(`${res.locals.base}/admin/pelanggan/${p.id}`);
    const t = db.prepare('SELECT id FROM tagihan WHERE nomor=?').get(kode);
    if (t) return res.redirect(`${res.locals.base}/admin/tagihan/${t.id}`);
    const l = db.prepare('SELECT id FROM layanan WHERE kode=? OR pppoe_user=?').get(kode, kode);
    if (l) return res.redirect(`${res.locals.base}/admin/layanan/${l.id}`);
    hasil = `<div class="flash err">${ui.icon('warning', 17)}<span>Kode “${ui.esc(kode)}” tidak dikenali.</span></div>`;
  }
  const body = `${hasil}
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Scan Kartu</h2><p>Gunakan kamera perangkat</p></div></header>
      <div class="card-body"><div class="scan-box">
        <video id="scan-video" playsinline muted></video>
        <p class="small muted" id="scan-status" style="margin-top:10px">Klik tombol di bawah untuk mengaktifkan kamera.</p>
        <div class="row" style="justify-content:center;margin-top:10px">
          <button class="btn btn-primary btn-sm" type="button" onclick="bnStartScan()">${ui.icon('qr', 15)} Mulai kamera</button>
          <button class="btn btn-ghost btn-sm" type="button" onclick="bnStopScan()">Hentikan</button>
        </div>
      </div></div></section>
    <section class="card"><header class="card-head"><div><h2>Input Kode Manual</h2><p>Kode kartu, kode layanan, atau nomor invoice</p></div></header>
      <div class="card-body"><form method="get" action="${res.locals.base}/admin/billing/scan" id="scan-form">
        <input type="hidden" name="kode" id="scan-kode">
        <div class="stack">
          ${ui.fld('Kode', ui.input('kode_manual', '', { placeholder: 'cth. LYN/2025/000001' }), 'Atau tempel hasil scan di kolom ini lalu Enter.')}
        </div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('search', 16)} Cari</button></div>
      </form>
      <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)} Deteksi barcode otomatis butuh browser Chrome/Edge terbaru. Bila tidak tersedia, ketik kode kartu secara manual.</div>
      </div></section>
  </div>
  <script>document.getElementById('scan-form').addEventListener('submit',function(){document.getElementById('scan-kode').value=document.getElementById('f-kode_manual').value;});</script>`;
  res.send(ui.layoutAdmin(res, { title: 'Scan Kartu', subtitle: 'Cari layanan lewat barcode', body }));
});

/* ------------------------------------------------------ update massal */

r.get('/billing/massal', auth.guard('billing'), (req, res) => {
  const o = { paket: db.prepare('SELECT id,nama FROM paket ORDER BY urutan').all(), area: db.prepare('SELECT id,nama FROM area ORDER BY nama').all() };
  const body = `
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Update Massal Layanan</h2><p>Ubah tarif / jatuh tempo / status sekaligus</p></div></header>
      <div class="card-body"><form method="post" action="${res.locals.base}/admin/billing/massal" data-confirm="Terapkan perubahan massal?">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid">
          ${ui.fld('Filter paket', ui.select('filter_paket', o.paket.map(p => [p.id, p.nama]), '', { placeholder: 'Semua paket' }))}
          ${ui.fld('Filter area', ui.select('filter_area', o.area.map(a => [a.id, a.nama]), '', { placeholder: 'Semua area' }))}
          ${ui.fld('Tarif baru', ui.input('tarif', '', { type: 'number', min: 0 }), 'Kosongkan = jangan ubah')}
          ${ui.fld('Jatuh tempo baru', ui.input('jatuh_tempo', '', { type: 'number', min: 1, max: 28 }), 'Kosongkan = jangan ubah')}
          ${ui.fld('Status baru', ui.select('status', [['', 'Jangan ubah'], ['aktif', 'Aktif'], ['isolir', 'Isolir'], ['nonaktif', 'Nonaktif']], ''))}
        </div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Terapkan</button></div>
      </form></div></section>
    <section class="card"><header class="card-head"><div><h2>Update Massal Tagihan</h2><p>Ubah jatuh tempo tagihan per periode</p></div></header>
      <div class="card-body"><form method="post" action="${res.locals.base}/admin/billing/massal-tagihan" data-confirm="Terapkan perubahan massal tagihan?">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Periode', ui.input('periode', ui.periodeSekarang(), { type: 'month', required: true }))}
          ${ui.fld('Jatuh tempo baru (tanggal)', ui.input('tanggal', '', { type: 'date', required: true }))}
          ${ui.fld('Hanya yang belum lunas', ui.select('hanya_belum', [['1', 'Ya'], ['0', 'Semua tagihan']], '1'))}
        </div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Terapkan</button></div>
      </form>
      <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)} Perubahan langsung tersimpan dan tercatat di log aktivitas.</div>
      </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Update Massal', subtitle: 'Perubahan massal layanan & tagihan', body }));
});

r.post('/billing/massal', auth.guard('billing'), (req, res) => {
  const b = req.body;
  let sql = 'UPDATE layanan SET id=id'; const params = [];
  let ubah = 0;
  if (b.tarif !== '') { sql += ', tarif=?'; params.push(util.toInt(b.tarif)); ubah++; }
  if (b.jatuh_tempo !== '') { sql += ', jatuh_tempo=?'; params.push(util.toInt(b.jatuh_tempo)); ubah++; }
  if (b.status) { sql += ', status=?'; params.push(b.status); ubah++; }
  sql += ' WHERE 1=1';
  if (b.filter_paket) { sql += ' AND paket_id=?'; params.push(b.filter_paket); }
  if (b.filter_area) { sql += ' AND area_id=?'; params.push(b.filter_area); }
  if (!ubah) return auth.go(res, '/admin/billing/massal', '', 'Tidak ada perubahan yang dipilih.');
  const info = db.prepare(sql).run(...params);
  auth.audit(req, 'update massal layanan', 'layanan', null, `${info.changes} layanan diubah`);
  auth.go(res, '/admin/billing/massal', `${info.changes} layanan diperbarui.`);
});

r.post('/billing/massal-tagihan', auth.guard('billing'), (req, res) => {
  const { periode, tanggal, hanya_belum } = req.body;
  if (!/^\d{4}-\d{2}$/.test(String(periode || '')) || !tanggal) return auth.go(res, '/admin/billing/massal', '', 'Periode/tanggal tidak valid.');
  const sql = `UPDATE tagihan SET jatuh_tempo=? WHERE periode=?${hanya_belum === '1' ? " AND status IN ('belum','sebagian')" : ''}`;
  const info = db.prepare(sql).run(tanggal, periode);
  auth.audit(req, 'update massal tagihan', 'tagihan', null, `${periode}: ${info.changes} tagihan`);
  auth.go(res, '/admin/tagihan?periode=' + periode, `${info.changes} tagihan periode ${ui.periodeLabel(periode)} diperbarui.`);
});

module.exports = r;

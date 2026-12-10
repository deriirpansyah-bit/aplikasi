'use strict';

const express = require('express');
const { db, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');

const r = express.Router();

/**
 * Kategori kas sekarang bersumber dari **Master Data → Kategori Kas & Transaksi**
 * (`kategori_keuangan`), sehingga admin bisa menambah/mengubah/menghapus kategori
 * tanpa mengubah kode. Bila tabel master kosong, dipakai daftar cadangan supaya
 * form tetap bisa dipakai.
 */
const KATEGORI_CADANGAN = {
  masuk: ['pendapatan', 'penjualan', 'fee', 'lain-lain'],
  keluar: ['operasional', 'gaji', 'inventaris', 'pemeliharaan', 'transport', 'lain-lain']
};

function kategoriMaster(jenis, opts = {}) {
  const aktifSaja = opts.aktifSaja !== false;
  try {
    const rows = db.prepare(`SELECT * FROM kategori_keuangan
      ${jenis ? 'WHERE jenis = ?' : 'WHERE 1=1'}${aktifSaja ? ' AND aktif = 1' : ''}
      ORDER BY urutan, nama`).all(...(jenis ? [jenis] : []));
    if (rows.length) return rows.map(r => r.nama);
  } catch (e) { /* tabel belum ada → cadangan */ }
  return jenis ? (KATEGORI_CADANGAN[jenis] || []) : [...KATEGORI_CADANGAN.masuk, ...KATEGORI_CADANGAN.keluar];
}

/** Kategori yang dipakai form “Catat transaksi” (urut: masuk lalu keluar). */
function kategoriForm() {
  return [...kategoriMaster('masuk'), ...kategoriMaster('keluar')];
}

function stats(bulan) {
  const key = bulan || ui.periodeSekarang();
  const masuk = db.prepare("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE jenis='masuk' AND substr(tanggal,1,7)=?").get(key).v;
  const keluar = db.prepare("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE jenis='keluar' AND substr(tanggal,1,7)=?").get(key).v;
  return { masuk, keluar, laba: masuk - keluar, bulan: key };
}

/**
 * Kartu **Kategori Kas** di halaman Kas & Transaksi.
 *
 * Daftar kategori (dari master `kategori_keuangan`) beserta aksi **Edit/Hapus**
 * (menuju halaman Master Data) dan form cepat **Tambah kategori** — jadi admin
 * bisa mengelola kategori langsung dari menu tempat transaksi dicatat.
 */
function kartuKategoriKas(res) {
  const base = res.locals.base;
  const rows = db.prepare('SELECT * FROM kategori_keuangan ORDER BY jenis, urutan, nama').all();
  const dipakai = new Map(db.prepare('SELECT kategori, COUNT(*) AS n FROM keuangan GROUP BY kategori').all()
    .map(r => [r.kategori, r.n]));
  return `<section class="card" id="kartu-kategori-kas" style="margin-top:16px">
    <header class="card-head"><div><h2>${ui.icon('tag', 16)} Kategori Kas</h2>
      <p>Kategori yang bisa dipilih pada “Catat transaksi” — bisa ditambah, diubah, &amp; dihapus</p></div>
      <a class="btn btn-xs btn-ghost" href="${base}/admin/master?tabel=kategori_keuangan">${ui.icon('cog', 13)} Buka di Master Data</a></header>
    <div class="card-body">
      ${ui.tabel([{ label: 'Kategori' }, { label: 'Jenis' }, { label: 'Dipakai', cls: 'num' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
    rows.map(k => ({
      cells: [
        { html: `<strong>${ui.esc(k.nama)}</strong><span class="sub mono">${ui.esc(k.kode)}</span>` },
        { html: ui.badge(k.jenis === 'keluar' ? 'Pengeluaran (−)' : 'Pemasukan (+)', k.jenis === 'keluar' ? 'red' : 'green') },
        { html: ui.num(dipakai.get(k.nama) || 0), cls: 'num' },
        { html: Number(k.aktif) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate') },
        {
          html: `<div class="acts">
            <a class="act" href="${base}/admin/master?tabel=kategori_keuangan&edit=${k.id}" title="Edit kategori">${ui.icon('edit', 15)}</a>
            <form method="post" action="${base}/admin/master/kategori_keuangan/${k.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" type="submit" title="Hapus kategori"
                data-confirm="Hapus kategori ${ui.esc(k.nama)}? Kategori yang masih dipakai transaksi akan ditolak.">${ui.icon('trash', 15)}</button>
            </form></div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada kategori kas.' })}
      <form method="post" action="${base}/admin/master/kategori_keuangan" class="row" style="gap:8px;flex-wrap:wrap;margin-top:12px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input class="input" name="kode" placeholder="kode (cth. sewa)" required style="flex:1 1 130px">
        <input class="input" name="nama" placeholder="nama kategori" required style="flex:1 1 160px">
        <select class="input" name="jenis" style="flex:0 1 160px">
          <option value="masuk">Pemasukan (+)</option>
          <option value="keluar" selected>Pengeluaran (−)</option>
        </select>
        <input class="input" type="number" name="urutan" placeholder="urutan" style="flex:0 1 90px">
        <input type="hidden" name="aktif" value="1">
        <button class="btn btn-primary btn-sm">${ui.icon('plus', 14)} Tambah kategori</button>
      </form>
    </div></section>`;
}

r.get('/keuangan', auth.guard('keuangan'), (req, res) => {
  const { page, size, offset } = util.pageInfo(req.query, 30);
  const jenis = req.query.jenis || '';
  const bulan = req.query.bulan || ui.periodeSekarang();
  const q = String(req.query.q || '').trim();
  let where = ' WHERE substr(k.tanggal,1,7)=?'; const params = [bulan];
  if (jenis) { where += ' AND k.jenis=?'; params.push(jenis); }
  if (q) { where += ' AND (k.keterangan LIKE ? OR k.kategori LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
  const total = db.prepare(`SELECT COUNT(*) AS c FROM keuangan k${where}`).get(...params).c;
  const rows = db.prepare(`SELECT k.* FROM keuangan k ${where} ORDER BY k.tanggal DESC, k.id DESC LIMIT ? OFFSET ?`).all(...params, size, offset);
  const s = stats(bulan);
  if (req.query.export === '1') {
    return util.csv(res, `kas-${bulan}.csv`, ['Tanggal', 'Jenis', 'Kategori', 'Sumber', 'Keterangan', 'Nominal', 'Petugas'],
      rows.map(k => [k.tanggal, k.jenis, k.kategori, k.sumber, k.keterangan, k.nominal, k.user_nama]));
  }
  const metode = db.prepare('SELECT id, nama FROM metode_pembayaran WHERE aktif=1').all();
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari keterangan…">
      <input class="input" type="month" name="bulan" value="${ui.esc(bulan)}">
      <select class="input" name="jenis"><option value="">Semua jenis</option><option value="masuk"${jenis === 'masuk' ? ' selected' : ''}>Pemasukan</option><option value="keluar"${jenis === 'keluar' ? ' selected' : ''}>Pengeluaran</option></select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/keuangan?export=1&bulan=${bulan}">${ui.icon('download', 15)} Export</a>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/keuangan/mutasi">Mutasi bank</a>
      <a class="btn btn-primary" href="${res.locals.base}/admin/keuangan/laporan?bulan=${bulan}">${ui.icon('file', 15)} Laporan</a>
    </form>`)}
  <div class="dash-bar" style="margin-bottom:16px">
    <span class="small muted">Dashboard keuangan — sinkronkan untuk menarik mutasi bank terbaru dari integrasi yang mendukung API tarik.</span>
    <div>${ui.tombolSinkron(res, 'keuangan', { kembali: '/admin/keuangan', kecil: true })}</div>
  </div>
  <div class="grid-3" style="margin-bottom:20px">
    ${ui.statCard('Pemasukan ' + ui.periodeLabel(bulan), ui.rp(s.masuk), { icon: 'arrowDown', color: '#22c55e' })}
    ${ui.statCard('Pengeluaran', ui.rp(s.keluar), { icon: 'arrowUp', color: '#ef4444' })}
    ${ui.statCard('Laba bersih', ui.rp(s.laba), { icon: 'wallet', color: s.laba >= 0 ? '#14b8a6' : '#f59e0b' })}
  </div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Buku Kas</h2><p>${ui.periodeLabel(bulan)} · ${ui.num(total)} transaksi</p></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Tanggal' }, { label: 'Keterangan' }, { label: 'Kategori' }, { label: 'Sumber' }, { label: 'Nominal', cls: 'num' }, { label: '', cls: 'act-cell' }],
          rows.map(k => ({ cells: [
            { html: ui.tgl(k.tanggal) },
            { html: ui.esc(k.keterangan) },
            { html: ui.badge(k.kategori, 'slate') },
            { html: ui.esc(k.sumber) },
            { html: `<span style="color:${k.jenis === 'masuk' ? 'var(--ok)' : 'var(--danger)'}">${k.jenis === 'masuk' ? '+' : '−'} ${ui.rp(k.nominal)}</span>`, cls: 'num' },
            { html: k.sumber === 'tagihan' || k.sumber === 'spp' ? '<span class="muted small">otomatis</span>' :
              `<form method="post" action="${res.locals.base}/admin/keuangan/${k.id}/hapus" class="inline">
                <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="act danger" data-confirm="Hapus transaksi ini?">${ui.icon('trash', 15)}</button></form>`, cls: 'act-cell' }
          ] })), { empty: 'Belum ada transaksi pada periode ini.' })}
        ${ui.pager(res, '/admin/keuangan', page, Math.ceil(total / size), { bulan, jenis, q })}
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Catat Transaksi</h2></div></header>
      <div class="card-body"><form method="post" action="${res.locals.base}/admin/keuangan">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Jenis', ui.select('jenis', [['masuk', 'Pemasukan'], ['keluar', 'Pengeluaran']], 'masuk', { required: true }))}
          ${ui.fld('Tanggal', ui.input('tanggal', ui.today(), { type: 'date', required: true }))}
          ${ui.fldRaw('Kategori',
    `<select class="input" name="kategori" id="f-kategori">
      ${kategoriMaster('masuk').map(k => `<option value="${ui.esc(k)}">${ui.esc(k)} · pemasukan</option>`).join('')}
      ${kategoriMaster('keluar').map(k => `<option value="${ui.esc(k)}" selected>${ui.esc(k)} · pengeluaran</option>`).join('')}
    </select>`,
    `Daftar kategori diatur di <a href="${res.locals.base}/admin/master?tabel=kategori_keuangan">Master Data → Kategori Kas &amp; Transaksi</a>.`, 'full')}
          ${ui.fld('Keterangan', ui.input('keterangan', '', { required: true }))}
          ${ui.fld('Nominal (Rp)', ui.input('nominal', '', { type: 'number', min: 1, required: true }))}
          ${ui.fld('Metode bayar', ui.select('metode_id', metode.map(m => [m.id, m.nama]), '', { placeholder: '—' }))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:14px">${ui.icon('plus', 16)} Simpan</button>
      </form></div></section>
  </div>
  ${kartuKategoriKas(res)}`;
  res.send(ui.layoutAdmin(res, {
    title: 'Kas & Transaksi', subtitle: 'Pemasukan dan pengeluaran', body,
    script: `<script src="${res.locals.base}/assets/js/sinkron.js?v=${res.locals.assetVersion}"></script>`
  }));
});

r.post('/keuangan', auth.guard('keuangan'), (req, res) => {
  const b = req.body;
  if (!String(b.keterangan || '').trim() || !util.toInt(b.nominal)) return auth.go(res, '/admin/keuangan', '', 'Keterangan dan nominal wajib diisi.');
  const jenis = b.jenis === 'keluar' ? 'keluar' : 'masuk';
  /* Kategori harus salah satu yang ada di master (atau cadangan) untuk jenis itu. */
  const daftarKategori = kategoriMaster(jenis);
  const kategori = daftarKategori.includes(String(b.kategori || '').trim())
    ? String(b.kategori).trim()
    : (daftarKategori[0] || 'lain-lain');
  db.prepare(`INSERT INTO keuangan (tanggal, jenis, kategori, sumber, keterangan, nominal, user_nama, created_at)
    VALUES (?,?,?, 'manual', ?,?,?,?)`).run(b.tanggal || ui.today(), jenis, kategori, b.keterangan, util.toInt(b.nominal), req.user.nama, nowISO());
  auth.audit(req, 'catat kas', 'keuangan', null, `${jenis} ${ui.rp(b.nominal)} — ${b.keterangan}`);
  auth.go(res, `/admin/keuangan?bulan=${String(b.tanggal || ui.today()).slice(0, 7)}`, 'Transaksi disimpan.');
});

r.post('/keuangan/:id/hapus', auth.guard('keuangan'), (req, res) => {
  const k = db.prepare('SELECT * FROM keuangan WHERE id=?').get(req.params.id);
  if (!k) return auth.go(res, '/admin/keuangan', '', 'Transaksi tidak ditemukan.');
  if (k.sumber !== 'manual') return auth.go(res, '/admin/keuangan', '', 'Transaksi otomatis dari tagihan tidak bisa dihapus di sini. Hapus dari halaman tagihan.');
  db.prepare('DELETE FROM keuangan WHERE id=?').run(k.id);
  auth.audit(req, 'hapus kas', 'keuangan', k.id, `${k.keterangan} ${ui.rp(k.nominal)}`);
  auth.go(res, '/admin/keuangan', 'Transaksi dihapus.');
});

/* ---------------------------------------------------------- mutasi bank */

r.get('/keuangan/mutasi', auth.guard('keuangan'), (req, res) => {
  const sumber = String(req.query.sumber || '').trim();
  const daftarSumber = db.prepare('SELECT sumber, COUNT(*) AS c FROM mutasi_bank GROUP BY sumber ORDER BY sumber').all();
  const where = sumber ? ' WHERE m.sumber = ?' : '';
  const rows = db.prepare(`SELECT m.*, b.nama_bank, t.nomor AS nomor_tagihan FROM mutasi_bank m
    LEFT JOIN rekening_bank b ON b.id=m.bank_id LEFT JOIN tagihan t ON t.id=m.tagihan_id${where}
    ORDER BY m.tanggal DESC, m.id DESC LIMIT 200`).all(...(sumber ? [sumber] : []));
  const banks = db.prepare('SELECT id, nama_bank, nomor FROM rekening_bank ORDER BY nama_bank').all();
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap" action="${res.locals.base}/admin/keuangan/mutasi">
      <select class="input" name="sumber" data-autosubmit style="min-width:170px">
        <option value="">Semua sumber</option>
        ${daftarSumber.map(s => `<option value="${ui.esc(s.sumber)}"${sumber === s.sumber ? ' selected' : ''}>${ui.esc(s.sumber)} (${s.c})</option>`).join('')}
      </select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="small muted">${rows.length} mutasi terbaru</span><span class="spacer"></span>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/integrasi/mutasi">${ui.icon('settings', 15)} Pengaturan Integrasi</a>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/billing/rekonsiliasi">${ui.icon('refresh', 15)} Rekonsiliasi</a>
    </form>`)}
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Mutasi Rekening</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Bank' }, { label: 'Keterangan' }, { label: 'Tipe' }, { label: 'Jumlah', cls: 'num' }, { label: 'Status' }],
        rows.map(m => ({ cells: [
          { html: ui.tgl(m.tanggal) }, { html: ui.esc(m.nama_bank || '-') },
          { html: `${ui.esc(m.keterangan)}<span class="sub">${ui.esc(m.referensi || '')} · ${ui.esc(m.sumber)}</span>` },
          { html: m.tipe === 'masuk' ? ui.badge('masuk', 'green') : ui.badge('keluar', 'red') },
          { html: ui.rp(m.jumlah), cls: 'num' },
          { html: m.terrekonsiliasi ? `${ui.badge('cocok', 'green')} ${m.nomor_tagihan ? `<a class="small mono" href="${res.locals.base}/admin/tagihan?q=${encodeURIComponent(m.nomor_tagihan)}">${ui.esc(m.nomor_tagihan)}</a>` : ''}` : ui.badge('belum', 'amber') }
        ] })), { empty: 'Belum ada mutasi. Tambahkan manual atau tarik dari Moota.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Tambah Mutasi Manual</h2></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/keuangan/mutasi">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Bank', ui.select('bank_id', banks.map(b => [b.id, `${b.nama_bank} ${b.nomor ? '· ' + b.nomor : ''}`]), '', { placeholder: 'Pilih bank' }))}
          ${ui.fld('Tanggal', ui.input('tanggal', ui.today(), { type: 'date', required: true }))}
          ${ui.fld('Tipe', ui.select('tipe', [['masuk', 'Masuk'], ['keluar', 'Keluar']], 'masuk'))}
          ${ui.fld('Jumlah', ui.input('jumlah', '', { type: 'number', min: 1, required: true }))}
          ${ui.fld('Keterangan', ui.input('keterangan', '', { required: true }))}
          ${ui.fld('Referensi', ui.input('referensi', ''))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:14px">Simpan mutasi</button>
      </form></div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Mutasi Bank', subtitle: 'Rekening & pencocokan', body }));
});

r.post('/keuangan/mutasi', auth.guard('keuangan'), (req, res) => {
  const b = req.body;
  if (!util.toInt(b.jumlah)) return auth.go(res, '/admin/keuangan/mutasi', '', 'Jumlah mutasi wajib diisi.');
  db.prepare(`INSERT INTO mutasi_bank (bank_id, tanggal, tipe, jumlah, keterangan, referensi, sumber, created_at)
    VALUES (?,?,?,?,?,?, 'manual', ?)`).run(b.bank_id || null, b.tanggal || ui.today(), b.tipe === 'keluar' ? 'keluar' : 'masuk',
    util.toInt(b.jumlah), b.keterangan || '', b.referensi || '', nowISO());
  auth.go(res, '/admin/keuangan/mutasi', 'Mutasi ditambahkan.');
});

/* ------------------------------------------------------------- laporan */

r.get('/keuangan/laporan', auth.guard('laporan'), (req, res) => {
  const bulan = /^\d{4}-\d{2}$/.test(String(req.query.bulan || '')) ? req.query.bulan : ui.periodeSekarang();
  const s = stats(bulan);
  const perKategori = db.prepare(`SELECT jenis, kategori, COALESCE(SUM(nominal),0) AS v FROM keuangan
    WHERE substr(tanggal,1,7)=? GROUP BY jenis, kategori ORDER BY jenis, v DESC`).all(bulan);
  const harian = db.prepare(`SELECT tanggal, SUM(CASE WHEN jenis='masuk' THEN nominal ELSE 0 END) AS masuk,
      SUM(CASE WHEN jenis='keluar' THEN nominal ELSE 0 END) AS keluar FROM keuangan
    WHERE substr(tanggal,1,7)=? GROUP BY tanggal ORDER BY tanggal`).all(bulan);
  const tahun = [];
  const y = bulan.slice(0, 4);
  for (let m = 1; m <= 12; m++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    const masuk = db.prepare("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE jenis='masuk' AND substr(tanggal,1,7)=?").get(key).v;
    const keluar = db.prepare("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE jenis='keluar' AND substr(tanggal,1,7)=?").get(key).v;
    tahun.push({ key, label: ui.BULAN_SINGKAT[m - 1], masuk, keluar, laba: masuk - keluar });
  }
  const maxY = Math.max(1, ...tahun.map(t => Math.max(t.masuk, t.keluar)));
  if (req.query.export === '1') {
    return util.csv(res, `laporan-keuangan-${bulan}.csv`, ['Kategori', 'Jenis', 'Jumlah'],
      perKategori.map(k => [k.kategori, k.jenis, k.v]));
  }
  const masukKat = perKategori.filter(k => k.jenis === 'masuk');
  const keluarKat = perKategori.filter(k => k.jenis === 'keluar');
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <input class="input" type="month" name="bulan" value="${ui.esc(bulan)}">
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Tampilkan</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="?bulan=${bulan}&export=1">${ui.icon('download', 15)} Export</a>
      <button class="btn btn-primary" type="button" data-print>${ui.icon('printer', 15)} Cetak</button>
    </form>`)}
  <section class="card"><header class="card-head"><div><h2>Laporan Keuangan ${ui.periodeLabel(bulan)}</h2>
      <p>${ui.esc(res.locals.situsNama)} · dicetak ${ui.tglPanjang(ui.today())}</p></div></header>
    <div class="card-body">
      <div class="grid-3" style="margin-bottom:18px">
        ${ui.statCard('Total pemasukan', ui.rp(s.masuk), { icon: 'arrowDown', color: '#22c55e' })}
        ${ui.statCard('Total pengeluaran', ui.rp(s.keluar), { icon: 'arrowUp', color: '#ef4444' })}
        ${ui.statCard('Laba bersih', ui.rp(s.laba), { icon: 'wallet', color: '#14b8a6' })}
      </div>
      <div class="grid-2">
        <div><h4 class="small muted" style="text-transform:uppercase;margin-bottom:8px">Pemasukan per kategori</h4>
          ${ui.tabel([{ label: 'Kategori' }, { label: 'Jumlah', cls: 'num' }], masukKat.map(k => ({ cells: [ui.esc(k.kategori), { html: ui.rp(k.v), cls: 'num' }] })), { empty: 'Tidak ada pemasukan.' })}
        </div>
        <div><h4 class="small muted" style="text-transform:uppercase;margin-bottom:8px">Pengeluaran per kategori</h4>
          ${ui.tabel([{ label: 'Kategori' }, { label: 'Jumlah', cls: 'num' }], keluarKat.map(k => ({ cells: [ui.esc(k.kategori), { html: ui.rp(k.v), cls: 'num' }] })), { empty: 'Tidak ada pengeluaran.' })}
        </div>
      </div>
      <h4 class="small muted" style="text-transform:uppercase;margin:20px 0 8px">Rekap harian</h4>
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Masuk', cls: 'num' }, { label: 'Keluar', cls: 'num' }, { label: 'Selisih', cls: 'num' }],
        harian.map(h => ({ cells: [{ html: ui.tgl(h.tanggal) }, { html: ui.rp(h.masuk), cls: 'num' }, { html: ui.rp(h.keluar), cls: 'num' },
          { html: ui.rp(h.masuk - h.keluar), cls: 'num' }] })), { empty: 'Belum ada transaksi.' })}
      <h4 class="small muted" style="text-transform:uppercase;margin:20px 0 8px">Tahun ${y}</h4>
      <div class="bars">${tahun.map(t => `<div class="bar" title="${t.label}: masuk ${ui.rp(t.masuk)} keluar ${ui.rp(t.keluar)}">
        <i style="height:${Math.max(2, Math.round(t.masuk / maxY * 100))}%"></i>
        <i style="height:${Math.max(2, Math.round(t.keluar / maxY * 100))}%;background:linear-gradient(180deg,#fb7185,#fda4af)"></i>
        <span>${t.label}</span></div>`).join('')}</div>
      <div style="margin-top:24px" class="inv-sign"><div><div class="line">Dibuat oleh</div></div><div><div class="line">Disetujui</div></div></div>
    </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Laporan Keuangan', subtitle: ui.periodeLabel(bulan), body }));
});

module.exports = r;

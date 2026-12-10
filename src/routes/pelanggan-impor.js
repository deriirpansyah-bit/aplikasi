'use strict';

/**
 * **Impor / ekspor Excel pelanggan baru**.
 *
 *   GET  /admin/pelanggan/impor           → halaman unggah + penjelasan
 *   GET  /admin/pelanggan/impor/template  → unduh template .xlsx (semua kolom form Pelanggan Baru)
 *   GET  /admin/pelanggan/impor/contoh    → unduh contoh berisi 3 baris terisi
 *   POST /admin/pelanggan/impor           → unggah & simpan massal (lewat buatPelangganBaru)
 *
 * Semua rute butuh izin modul `pelanggan` (sama seperti menu Pelanggan Baru).
 * Rute statis ini didaftarkan SEBELUM routes.pelanggan supaya `/pelanggan/impor`
 * tidak tertangkap pola `/pelanggan/:id`.
 */

const express = require('express');
const multer = require('multer');
const auth = require('../auth');
const ui = require('../ui');
const impor = require('../lib/pelanggan-impor');

const r = express.Router();

/* Unggahan disimpan di memori (maks 10 MB) lalu langsung diproses; tidak ada
   file yang ditinggal di disk. */
const unggah = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 }
});

function kirimXlsx(res, buffer, namaFile) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${namaFile}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(Buffer.from(buffer));
}

/* ------------------------------------------------------------- halaman */

r.get('/pelanggan/impor', auth.guard('pelanggan'), (req, res) => {
  const base = res.locals.base;
  const o = require('../lib/form-pelanggan').opsiMaster();
  const daftarKolom = impor.kolom();
  const kolomWajib = daftarKolom.filter(k => k.wajib);
  const pilihan = daftarKolom.filter(k => k.jenis === 'pilihan');

  const kartuMaster = [
    ['Area layanan', o.area.length], ['Paket', o.paket.length], ['Router / Mikrotik', o.mikrotik.length],
    ['ODP', o.odp.length], ['OLT', o.olt.length], ['Sales', o.sales.length], ['Mitra', o.mitra.length]
  ].map(([nama, jml]) => `<div class="imp-master"><span>${ui.esc(nama)}</span><strong>${ui.num(jml)}</strong></div>`).join('');

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  <div class="row between" style="margin-bottom:14px;flex-wrap:wrap;gap:10px">
    <div>
      <h2 style="font-size:19px;margin:0">${ui.icon('download', 17)} Impor Pelanggan Baru (Excel)</h2>
      <p class="muted small" style="margin:4px 0 0">Unduh template berisi semua kolom form Pelanggan Baru, isi di Excel,
        lalu unggah kembali untuk membuat pelanggan secara massal.</p>
    </div>
    <div class="row" style="gap:6px">
      <a class="btn btn-sm btn-ghost" href="${base}/admin/pelanggan">${ui.icon('users', 14)} Daftar Pelanggan</a>
      <a class="btn btn-sm btn-primary" href="${base}/admin/pelanggan/baru">${ui.icon('plus', 14)} Pelanggan Baru (form)</a>
    </div>
  </div>

  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>1. Unduh Template</h2>
      <p>Kolom template = kolom form Pelanggan Baru</p></div></header>
      <div class="card-body">
        <p class="small" style="margin:0 0 12px">Template berisi 3 sheet:
          <strong>Pelanggan</strong> (data yang diisi), <strong>Referensi</strong> (nilai yang boleh dipakai
          untuk kolom pilihan), dan <strong>Petunjuk</strong>.</p>
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <a class="btn btn-primary" href="${base}/admin/pelanggan/impor/template">${ui.icon('download', 15)} Download Template Excel</a>
          <a class="btn btn-ghost" href="${base}/admin/pelanggan/impor/contoh">${ui.icon('download', 15)} Contoh terisi (3 baris)</a>
        </div>
        <div class="imp-master-grid" style="margin-top:14px">${kartuMaster}</div>
        <p class="small muted" style="margin:12px 0 0">Kolom wajib: <strong>${kolomWajib.map(k => ui.esc(k.label)).join(', ') || 'Nama'}</strong>.
          ${ui.num(daftarKolom.length)} kolom total, ${ui.num(pilihan.length)} di antaranya kolom pilihan
          (boleh diisi <strong>nama</strong> atau <strong>id</strong>).</p>
      </div>
    </section>

    <section class="card"><header class="card-head"><div><h2>2. Unggah Data</h2>
      <p>Setiap baris disimpan lewat jalur yang sama dengan form web</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/pelanggan/impor" enctype="multipart/form-data">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <label class="fld"><span class="fld-label">File Excel (.xlsx)</span>
            <input class="input" type="file" name="file" accept=".xlsx" required>
            <span class="fld-hint">Maksimal 10 MB &amp; ${ui.num(impor.MAX_BARIS)} baris per unggahan.</span>
          </label>
          <div class="form-actions" style="margin-bottom:0">
            <button class="btn btn-teal">${ui.icon('upload', 15)} Unggah &amp; Proses</button>
            <span class="small muted">Baris yang gagal tidak menghentikan baris lain.</span>
          </div>
        </form>
        <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)}
          <span>Yang ikut berjalan per baris: nomor layanan otomatis dari kode area,
            <strong>kode unik per paket</strong>, validasi port ODP, sinkron serial ONT ke stok aset,
            tiket pasang baru otomatis, promo, tagihan pertama (bila diminta), dan aksi ke Mikrotik.</span></div>
      </div>
    </section>
  </div>

  <section class="card"><header class="card-head"><div><h2>Petunjuk Pengisian</h2>
    <p>Aturan yang dipakai saat impor</p></div></header>
    <div class="card-body">
      <ol class="imp-langkah">
        <li>Jangan mengubah <strong>baris ke-2</strong> (nama field) dan urutan kolom pada sheet “Pelanggan”.</li>
        <li>Satu baris = satu pelanggan baru; satu layanan dibuat bila kolom <strong>Paket</strong> diisi.</li>
        <li>Kolom pilihan boleh diisi <strong>nama</strong> (mis. “Home 10 Mbps”) atau <strong>id</strong> angka.</li>
        <li>Tanggal: <span class="mono">YYYY-MM-DD</span> (mis. <span class="mono">2026-03-15</span>).</li>
        <li>Kolom Aktif / PPN / Auto Isolir / Kode unik aktif: <strong>1 = ya</strong>, <strong>0 = tidak</strong>.</li>
        <li><strong>No. Layanan</strong> kosong = dibuat otomatis; <strong>Nomor kode unik 0</strong> = melanjutkan nomor paket itu.</li>
        <li><strong>Aksi Mikrotik</strong> kosong = tidak ada perubahan ke router (aman untuk impor data lama).</li>
        <li>Hapus baris contoh sebelum mengunggah. Hasil per baris ditampilkan setelah proses.</li>
      </ol>
    </div>
  </section>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Impor Pelanggan (Excel)',
    subtitle: 'Tambah pelanggan baru secara massal dari file Excel',
    body
  }));
});

/* ------------------------------------------------------------ unduhan */

r.get('/pelanggan/impor/template', auth.guard('pelanggan'), async (req, res, next) => {
  try {
    const buf = await impor.template({ contoh: true });
    kirimXlsx(res, buf, 'template-impor-pelanggan.xlsx');
  } catch (err) { next(err); }
});

r.get('/pelanggan/impor/contoh', auth.guard('pelanggan'), async (req, res, next) => {
  try {
    const buf = await impor.template({ contoh: true });
    kirimXlsx(res, buf, 'contoh-impor-pelanggan.xlsx');
  } catch (err) { next(err); }
});

/* -------------------------------------------------------------- unggah */

/**
 * Unggahan **multipart**: isi body (termasuk `_csrf`) baru tersedia SETELAH
 * multer mem-parse request. Karena itu urutannya wajib:
 *   auth.guard → multer → auth.verifyCsrf → handler
 * Kalau `verifyCsrf` dijalankan lebih dulu (seperti middleware global di
 * `server.js`), `req.body._csrf` masih kosong → 403 “CSRF token tidak valid”
 * padahal form sudah benar. Router ini TIDAK dipasangi verifyCsrf global.
 */
r.post('/pelanggan/impor', auth.guard('pelanggan'), (req, res, next) => {
  unggah.single('file')(req, res, (err) => {
    if (err) return next(err);
    return auth.verifyCsrf(req, res, next);
  });
}, (req, res) => {
  (async () => {
    const base = res.locals.base;
    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return auth.go(res, '/admin/pelanggan/impor', '', 'Pilih file Excel (.xlsx) terlebih dahulu.');
    }
    let out;
    try {
      out = await impor.impor(req.file.buffer, { aktor: req.user ? req.user.nama : 'Impor Excel' });
    } catch (e) {
      return auth.go(res, '/admin/pelanggan/impor', '', 'Impor gagal: ' + e.message);
    }

    auth.audit(req, 'impor pelanggan excel', 'pelanggan', null,
      `${out.ringkas.sukses} berhasil, ${out.ringkas.gagal} gagal dari ${out.ringkas.total} baris`);
    require('../lib/util').logIntegrasi('sistem', 'impor pelanggan excel', out.ok ? 'ok' : 'gagal',
      `${out.ringkas.sukses}/${out.ringkas.total} baris`, req.file.originalname || '', 0);

    const baris = out.hasil.map(h => {
      const tautan = h.ok && h.pelangganId
        ? `<a class="btn btn-xs btn-ghost" href="${base}/admin/pelanggan/${h.pelangganId}">${ui.icon('eye', 13)} Buka</a>`
        : '';
      return {
        cells: [
          { html: `<span class="mono">${ui.num(h.baris)}</span>` },
          { html: ui.esc(h.nama || '-') },
          {
            html: h.dilewati ? ui.badge('dilewati', 'slate')
              : (h.ok ? ui.badge('berhasil', 'green') : ui.badge('gagal', 'red'))
          },
          { html: h.ok ? `<span class="mono">${ui.esc(h.kode || '')}</span>` : '<span class="muted">—</span>' },
          { html: `<span class="small">${ui.esc(String(h.pesan || '').slice(0, 300))}</span>` },
          { html: tautan, cls: 'act-cell' }
        ]
      };
    });

    const body = `
    ${ui.flashHtml({
      ok: out.ok ? out.pesan : '',
      err: out.ok ? '' : (out.pesan || 'Tidak ada baris yang berhasil diimpor.')
    })}
    <div class="row between" style="margin-bottom:14px;flex-wrap:wrap;gap:10px">
      <div>
        <h2 style="font-size:19px;margin:0">Hasil Impor Excel</h2>
        <p class="muted small" style="margin:4px 0 0">${ui.esc(req.file.originalname || 'file.xlsx')}</p>
      </div>
      <div class="row" style="gap:6px">
        <a class="btn btn-sm btn-ghost" href="${base}/admin/pelanggan/impor">${ui.icon('upload', 14)} Impor lagi</a>
        <a class="btn btn-sm btn-primary" href="${base}/admin/pelanggan">${ui.icon('users', 14)} Daftar Pelanggan</a>
      </div>
    </div>
    <div class="grid-4" style="margin-bottom:16px">
      ${ui.statCard('Baris dibaca', ui.num(out.ringkas.total), { icon: 'file', color: '#0ea5e9' })}
      ${ui.statCard('Berhasil', ui.num(out.ringkas.sukses), { icon: 'check', color: '#22c55e' })}
      ${ui.statCard('Gagal', ui.num(out.ringkas.gagal), { icon: 'warning', color: '#e11d48' })}
      ${ui.statCard('Dilewati', ui.num(out.ringkas.dilewati || 0), { icon: 'info', color: '#94a3b8' })}
    </div>
    <section class="card"><header class="card-head"><div><h2>Rincian per Baris</h2>
      <p>Baris yang gagal beserta alasannya — perbaiki di Excel lalu unggah ulang baris itu saja</p></div></header>
      <div class="card-body flush">
        ${out.hasil.length
          ? ui.tabel([{ label: 'Baris', cls: 'num' }, { label: 'Nama' }, { label: 'Status' },
            { label: 'No. layanan' }, { label: 'Keterangan' }, { label: '', cls: 'act-cell' }], baris, {})
          : '<p class="muted small" style="padding:16px">Tidak ada baris data yang terbaca.</p>'}
      </div>
    </section>`;

    res.send(ui.layoutAdmin(res, {
      title: 'Hasil Impor Pelanggan',
      subtitle: out.pesan,
      body
    }));
  })().catch((e) => res.status(500).send(ui.page403(res, 'Impor gagal: ' + e.message)));
});

/** Galat unggahan (mis. file > 10 MB) dijawab dengan pesan yang jelas. */
r.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return auth.go(res, '/admin/pelanggan/impor', '', 'Ukuran file melebihi 10 MB. Pecah menjadi beberapa file.');
  }
  if (err && /Multipart|Unexpected field|Boundary/i.test(String(err.message || ''))) {
    return auth.go(res, '/admin/pelanggan/impor', '', 'Gagal membaca unggahan: ' + err.message);
  }
  return next(err);
});

module.exports = r;

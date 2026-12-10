'use strict';

/**
 * **Impor / ekspor Excel ODC & ODP**.
 *
 *   GET  /admin/odp/impor                     → halaman unggah + penjelasan
 *   GET  /admin/odp/impor/template?jenis=odc  → unduh template ODC saja
 *   GET  /admin/odp/impor/template?jenis=odp  → unduh template ODP saja
 *   GET  /admin/odp/impor/template            → unduh template gabungan (sheet ODC + ODP)
 *   POST /admin/odp/impor                     → unggah & simpan massal
 *
 * Router ini didaftarkan SEBELUM `routes.area` sehingga `/admin/odp/impor`
 * tidak tertangkap rute lain. Izin: modul `jaringan` (sama dengan menu ODC & ODP).
 */

const express = require('express');
const multer = require('multer');
const { db } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const impor = require('../lib/odc-odp-impor');

const r = express.Router();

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

r.get('/odp/impor', auth.guard('jaringan'), (req, res) => {
  const base = res.locals.base;
  const jumlah = {
    odc: db.prepare('SELECT COUNT(*) n FROM odc').get().n,
    odp: db.prepare('SELECT COUNT(*) n FROM odp').get().n,
    area: db.prepare('SELECT COUNT(*) n FROM area').get().n,
    fider: db.prepare('SELECT COUNT(*) n FROM fider').get().n
  };
  const kolomOdc = impor.kolom('odc');
  const kolomOdp = impor.kolom('odp');
  const daftarKolom = (cols) => `<div class="imp-cols">${cols.map(k =>
    `<span class="imp-col${k.wajib ? ' wajib' : ''}"><span class="mono">${ui.esc(k.field)}</span>
      <span class="muted small">${ui.esc(k.label)}${k.wajib ? ' *' : ''}</span></span>`).join('')}</div>`;

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  <div class="row between" style="margin-bottom:14px;flex-wrap:wrap;gap:10px">
    <div>
      <h2 style="font-size:19px;margin:0">${ui.icon('download', 17)} Impor ODC &amp; ODP (Excel)</h2>
      <p class="muted small" style="margin:4px 0 0">Unduh template ODC dan/atau ODP, isi di Excel, lalu unggah kembali
        untuk menambah perangkat secara massal.</p>
    </div>
    <div class="row" style="gap:6px">
      <a class="btn btn-sm btn-ghost" href="${base}/admin/odp">${ui.icon('box', 14)} ODC &amp; ODP</a>
      <a class="btn btn-sm btn-ghost" href="${base}/admin/odp/sinkron">${ui.icon('refresh', 14)} Sinkronisasi</a>
    </div>
  </div>

  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>1. Unduh Template</h2>
      <p>Template terpisah untuk ODC dan ODP</p></div></header>
      <div class="card-body">
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <a class="btn btn-primary" href="${base}/admin/odp/impor/template?jenis=odc">${ui.icon('download', 15)} Template ODC</a>
          <a class="btn btn-teal" href="${base}/admin/odp/impor/template?jenis=odp">${ui.icon('download', 15)} Template ODP</a>
          <a class="btn btn-ghost" href="${base}/admin/odp/impor/template">${ui.icon('download', 15)} Gabungan (2 sheet)</a>
        </div>
        <div class="imp-master-grid" style="margin-top:14px">
          <div class="imp-master"><span>ODC sekarang</span><strong>${ui.num(jumlah.odc)}</strong></div>
          <div class="imp-master"><span>ODP sekarang</span><strong>${ui.num(jumlah.odp)}</strong></div>
          <div class="imp-master"><span>Area</span><strong>${ui.num(jumlah.area)}</strong></div>
          <div class="imp-master"><span>Fider</span><strong>${ui.num(jumlah.fider)}</strong></div>
        </div>
        <div style="margin-top:14px">
          <div class="small" style="font-weight:650;margin-bottom:6px">Kolom template ODC (${ui.num(kolomOdc.length)})</div>
          ${daftarKolom(kolomOdc)}
          <div class="small" style="font-weight:650;margin:12px 0 6px">Kolom template ODP (${ui.num(kolomOdp.length)})</div>
          ${daftarKolom(kolomOdp)}
        </div>
      </div>
    </section>

    <section class="card"><header class="card-head"><div><h2>2. Unggah Data</h2>
      <p>Sheet “ODC” dan/atau “ODP” dibaca otomatis</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/odp/impor" enctype="multipart/form-data">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <label class="fld"><span class="fld-label">File Excel (.xlsx)</span>
            <input class="input" type="file" name="file" accept=".xlsx" required>
            <span class="fld-hint">Maksimal 10 MB &amp; ${ui.num(impor.MAX_BARIS)} baris per sheet.</span>
          </label>
          <div class="form-actions" style="margin-bottom:0">
            <button class="btn btn-teal">${ui.icon('upload', 15)} Unggah &amp; Proses</button>
            <span class="small muted">Baris yang gagal tidak menghentikan baris lain.</span>
          </div>
        </form>
        <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)}
          <span>Setiap baris disimpan lewat jalur yang sama dengan form ODC/ODP, jadi aturan tetap berlaku:
            <strong>kode &amp; nama tidak boleh ganda</strong>, port fider harus dalam kapasitas fider,
            port ODC induk harus dalam kapasitas &amp; tidak bentrok.</span></div>
        <div class="alert" style="margin-top:10px">${ui.icon('warning', 17)}
          <span>Urutan aman: <strong>impor ODC lebih dulu</strong>, lalu ODP — karena ODP memakai ODC induk.</span></div>
      </div>
    </section>
  </div>

  <section class="card"><header class="card-head"><div><h2>Petunjuk Pengisian</h2>
    <p>Aturan yang dipakai saat impor</p></div></header>
    <div class="card-body">
      <ol class="imp-langkah">
        <li>Jangan mengubah <strong>baris ke-2</strong> (nama field) dan urutan kolom pada sheet ODC/ODP.</li>
        <li>Satu baris = satu ODC atau satu ODP. Sheet boleh diisi salah satu atau keduanya.</li>
        <li>Kolom pilihan (Area, Fider, ODC induk) boleh diisi <strong>nama/kode</strong> atau <strong>id</strong>.</li>
        <li><strong>Port total ODC</strong> &amp; <strong>Kapasitas ODP</strong> kosong = otomatis <strong>8</strong>.</li>
        <li><strong>Port fider</strong> wajib bila Fider diisi; <strong>Port ODC induk</strong> wajib bila ODC induk diisi.</li>
        <li>Hapus baris contoh sebelum mengunggah. Hasil per baris ditampilkan setelah proses.</li>
      </ol>
    </div>
  </section>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Impor ODC & ODP (Excel)',
    subtitle: 'Tambah ODC & ODP massal dari file Excel',
    body
  }));
});

/* ------------------------------------------------------------ unduhan */

r.get('/odp/impor/template', auth.guard('jaringan'), async (req, res, next) => {
  try {
    const jenis = ['odc', 'odp'].includes(String(req.query.jenis || '')) ? String(req.query.jenis) : 'keduanya';
    const buf = await impor.template({ jenis, contoh: true });
    const nama = jenis === 'keduanya'
      ? 'template-impor-odc-odp.xlsx'
      : `template-impor-${jenis}.xlsx`;
    kirimXlsx(res, buf, nama);
  } catch (err) { next(err); }
});

/* -------------------------------------------------------------- unggah */

/**
 * Unggahan **multipart**: body (termasuk `_csrf`) baru ada SETELAH multer
 * mem-parse request → urutan wajib `guard → multer → verifyCsrf → handler`.
 * Tanpa ini muncul 403 “CSRF token tidak valid” padahal form sudah benar.
 */
r.post('/odp/impor', auth.guard('jaringan'), (req, res, next) => {
  unggah.single('file')(req, res, (err) => {
    if (err) return next(err);
    return auth.verifyCsrf(req, res, next);
  });
}, (req, res) => {
  (async () => {
    const base = res.locals.base;
    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return auth.go(res, '/admin/odp/impor', '', 'Pilih file Excel (.xlsx) terlebih dahulu.');
    }
    let out;
    try {
      out = await impor.impor(req.file.buffer, { aktor: req.user ? req.user.nama : 'Impor Excel' });
    } catch (e) {
      return auth.go(res, '/admin/odp/impor', '', 'Impor gagal: ' + e.message);
    }

    auth.audit(req, 'impor ODC & ODP excel', 'jaringan', null,
      `${out.ringkas.odc} ODC, ${out.ringkas.odp} ODP, ${out.ringkas.gagal} gagal dari ${out.ringkas.total} baris`);
    require('../lib/util').logIntegrasi('sistem', 'impor ODC & ODP excel', out.ok ? 'ok' : 'gagal',
      `${out.ringkas.odc} ODC / ${out.ringkas.odp} ODP dari ${out.ringkas.total} baris`,
      req.file.originalname || '', 0);

    const baris = out.hasil.map(h => ({
      cells: [
        { html: ui.badge(h.jenis.toUpperCase(), h.jenis === 'odc' ? 'sky' : 'green') },
        { html: `<span class="mono">${ui.num(h.baris)}</span>` },
        { html: `<span class="mono">${ui.esc(h.kode || '-')}</span><span class="sub">${ui.esc(h.nama || '')}</span>` },
        {
          html: h.dilewati ? ui.badge('dilewati', 'slate')
            : (h.ok ? ui.badge('berhasil', 'green') : ui.badge('gagal', 'red'))
        },
        { html: `<span class="small">${ui.esc(String(h.pesan || '').slice(0, 300))}</span>` }
      ]
    }));

    const body = `
    ${ui.flashHtml({ ok: out.ok ? out.pesan : '', err: out.ok ? '' : (out.pesan || 'Tidak ada baris yang berhasil diimpor.') })}
    <div class="row between" style="margin-bottom:14px;flex-wrap:wrap;gap:10px">
      <div><h2 style="font-size:19px;margin:0">Hasil Impor ODC &amp; ODP</h2>
        <p class="muted small" style="margin:4px 0 0">${ui.esc(req.file.originalname || 'file.xlsx')}</p></div>
      <div class="row" style="gap:6px">
        <a class="btn btn-sm btn-ghost" href="${base}/admin/odp/impor">${ui.icon('upload', 14)} Impor lagi</a>
        <a class="btn btn-sm btn-primary" href="${base}/admin/odp">${ui.icon('box', 14)} ODC &amp; ODP</a>
      </div>
    </div>
    <div class="grid-4" style="margin-bottom:16px">
      ${ui.statCard('ODC dibuat', ui.num(out.ringkas.odc), { icon: 'box', color: '#0ea5e9' })}
      ${ui.statCard('ODP dibuat', ui.num(out.ringkas.odp), { icon: 'plug', color: '#14b8a6' })}
      ${ui.statCard('Gagal', ui.num(out.ringkas.gagal), { icon: 'warning', color: '#e11d48' })}
      ${ui.statCard('Baris dibaca', ui.num(out.ringkas.total), { icon: 'file', color: '#94a3b8' })}
    </div>
    <section class="card"><header class="card-head"><div><h2>Rincian per Baris</h2>
      <p>Baris gagal beserta alasannya — perbaiki di Excel lalu unggah ulang baris itu saja</p></div></header>
      <div class="card-body flush">
        ${out.hasil.length
          ? ui.tabel([{ label: 'Jenis' }, { label: 'Baris', cls: 'num' }, { label: 'Kode / Nama' },
            { label: 'Status' }, { label: 'Keterangan' }], baris, {})
          : '<p class="muted small" style="padding:16px;margin:0">Tidak ada baris data yang terbaca.</p>'}
      </div>
    </section>`;

    res.send(ui.layoutAdmin(res, {
      title: 'Hasil Impor ODC & ODP',
      subtitle: out.pesan,
      body
    }));
  })().catch((e) => res.status(500).send(ui.page403(res, 'Impor gagal: ' + e.message)));
});

/** Galat unggahan (mis. file > 10 MB) dijawab dengan pesan yang jelas. */
r.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return auth.go(res, '/admin/odp/impor', '', 'Ukuran file melebihi 10 MB. Pecah menjadi beberapa file.');
  }
  if (err && /Multipart|Unexpected field|Boundary/i.test(String(err.message || ''))) {
    return auth.go(res, '/admin/odp/impor', '', 'Gagal membaca unggahan: ' + err.message);
  }
  return next(err);
});

module.exports = r;

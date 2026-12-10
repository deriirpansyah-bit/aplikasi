'use strict';

/**
 * **Setting Website → Manajemen Konten (CMS ringan)** — `/admin/situs/cms`.
 *
 * Satu halaman untuk mengubah **teks & gambar** halaman publik (cek tagihan,
 * daftar pasang baru, lapor gangguan, status gangguan, cakupan area, portal
 * pelanggan, invoice) **tanpa coding**. Katalog & aturan penyimpanan ada di
 * `lib/cms.js`; nilai disimpan sebagai setting `cms.*` (atau kunci lama yang
 * memang sudah dipakai halaman itu, mis. `lapor.judul`).
 *
 * Tombol “Reset ke bawaan” mengosongkan kunci halaman itu sehingga tampilan
 * kembali ke teks/gambar bawaan di kode.
 */

const express = require('express');
const auth = require('../auth');
const ui = require('../ui');
const cms = require('../lib/cms');

const r = express.Router();

/** Isian gambar: input URL + tombol unggah (memakai /admin/unggah-gambar). */
function fieldGambar(nama, nilai, label, hint, id) {
  return ui.fldRaw(label, `<div class="desain-img">
      <input class="input" name="${nama}" id="${id}" value="${ui.esc(nilai)}" placeholder="https://… atau unggah berkas">
      <label class="desain-upload" data-upload-target="${id}">${ui.icon('upload', 14)} Unggah
        <input type="file" accept="image/*" hidden></label>
    </div>
    ${nilai ? `<span class="cms-preview"><img src="${ui.esc(nilai)}" alt="Pratinjau" loading="lazy"></span>` : ''}
    <span class="small" data-upload-status="${id}"></span>`, hint, 'full');
}

function bidangHtml(h, f) {
  const nama = `${h.kode}__${f.id}`;
  const id = `f-cms-${h.kode}-${f.id}`;
  const nilai = cms.nilai(f);
  const span = f.span === 'full' ? 'full' : '';
  const hint = f.hint ? ui.esc(f.hint) : `Kosong = <em>${ui.esc(f.bawaan || 'tidak ditampilkan')}</em>`;

  if (f.tipe === 'gambar') {
    return fieldGambar(nama, nilai, ui.esc(f.label), hint, id);
  }
  if (f.tipe === 'panjang') {
    return ui.fldRaw(ui.esc(f.label),
      `<textarea class="input" name="${nama}" id="${id}" rows="3" placeholder="${ui.esc(f.bawaan || '')}">${ui.esc(nilai)}</textarea>`,
      hint, span);
  }
  if (f.tipe === 'pilihan') {
    return ui.fldRaw(ui.esc(f.label),
      `<select class="input" name="${nama}" id="${id}">${(f.opsi || []).map(([v, t]) =>
        `<option value="${ui.esc(v)}"${String(nilai || f.bawaan) === String(v) ? ' selected' : ''}>${ui.esc(t)}</option>`).join('')}</select>`,
      hint, span);
  }
  return ui.fldRaw(ui.esc(f.label),
    `<input class="input" type="text" name="${nama}" id="${id}" value="${ui.esc(nilai)}" placeholder="${ui.esc(f.bawaan || '')}">`,
    hint, span);
}

function kartuHalaman(res, h, ringkas) {
  const base = res.locals.base;
  const rk = ringkas[h.kode] || { total: h.bidang.length, diubah: 0 };
  const badge = rk.diubah
    ? ui.badge(`${rk.diubah} diubah`, 'amber')
    : ui.badge('bawaan', 'slate');
  return `<section class="card" id="halaman-${ui.esc(h.kode)}">
    <header class="card-head">
      <div><h2>${ui.icon(h.ikon || 'file', 16)} ${ui.esc(h.nama)}</h2>
        <p>${ui.esc(h.ket)} · alamat <span class="mono">${ui.esc(h.path)}</span></p></div>
      <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
        ${badge}
        <a class="btn btn-sm btn-ghost" href="${base}${ui.esc(h.path)}" target="_blank" rel="noopener">${ui.icon('eye', 14)} Buka halaman</a>
      </div>
    </header>
    <form method="post" action="${base}/admin/situs/cms/simpan">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}">
      <input type="hidden" name="kode" value="${ui.esc(h.kode)}">
      <div class="card-body">
        <div class="form-grid">${h.bidang.map(f => bidangHtml(h, f)).join('')}</div>
        <div class="form-actions" style="margin-top:14px">
          <button class="btn btn-primary btn-sm" type="submit">${ui.icon('save', 14)} Simpan ${ui.esc(h.nama)}</button>
          <button class="btn btn-ghost btn-sm" type="submit" formaction="${base}/admin/situs/cms/reset" formnovalidate
            data-confirm="Kembalikan halaman “${ui.esc(h.nama)}” ke teks & gambar bawaan?">${ui.icon('refresh', 14)} Reset ke bawaan</button>
        </div>
      </div>
    </form>
  </section>`;
}

r.get('/situs/cms', auth.guard('pengaturan'), (req, res) => {
  const base = res.locals.base;
  const ringkas = cms.ringkas();
  const totalUbah = Object.values(ringkas).reduce((s, x) => s + x.diubah, 0);

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  ${ui.toolbar(`<div class="row" style="gap:8px;flex-wrap:wrap">
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs">${ui.icon('cog', 14)} Setting Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/tampilan">${ui.icon('flash', 14)} Tampilan Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/konten">${ui.icon('database', 14)} Konten Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/halaman">${ui.icon('file', 14)} Halaman Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/desain">${ui.icon('globe', 14)} Desain Website</a>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="${base}/" target="_blank" rel="noopener">${ui.icon('eye', 14)} Lihat website</a>
    </div>`)}

  <div class="alert info" style="margin-bottom:14px">${ui.icon('info', 17)}
    <span><strong>CMS ringan</strong> — ubah tulisan &amp; gambar halaman publik di sini tanpa menyentuh kode.
      Isian yang dikosongkan otomatis memakai <strong>teks bawaan</strong>, dan tombol
      <strong>Reset ke bawaan</strong> mengembalikan satu halaman sekaligus.
      Perubahan langsung tampil di website setelah disimpan
      (${totalUbah ? `<strong>${ui.num(totalUbah)} isian</strong> sudah diubah` : 'semua halaman masih memakai teks bawaan'}).</span></div>

  <div class="stack">${cms.HALAMAN.map(h => kartuHalaman(res, h, ringkas)).join('')}</div>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Manajemen Konten (CMS)',
    body,
    script: `<script src="${base}/assets/js/upload-gambar.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/** Kembali ke halaman CMS + flash + langsung menggulir ke kartu halamannya. */
function kembali(res, kode, ok, err) {
  const base = res.locals.base || '';
  const qs = [];
  if (ok) qs.push(`ok=${encodeURIComponent(ok)}`);
  if (err) qs.push(`err=${encodeURIComponent(err)}`);
  const q = qs.length ? `?${qs.join('&')}` : '';
  return res.redirect(`${base}/admin/situs/cms${q}#halaman-${encodeURIComponent(kode || '')}`);
}

r.post('/situs/cms/simpan', auth.guard('pengaturan'), (req, res) => {
  const kode = String(req.body.kode || '');
  const out = cms.simpan(kode, req.body);
  auth.audit(req, out.ok ? 'simpan CMS halaman publik' : 'gagal simpan CMS halaman publik',
    'settings', null, `${kode}: ${out.message}`);
  return kembali(res, kode, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/situs/cms/reset', auth.guard('pengaturan'), (req, res) => {
  const kode = String(req.body.kode || '');
  const out = cms.reset(kode);
  auth.audit(req, 'reset CMS halaman publik', 'settings', null, `${kode}: ${out.message}`);
  return kembali(res, kode, out.ok ? out.message : '', out.ok ? '' : out.message);
});

module.exports = { r };

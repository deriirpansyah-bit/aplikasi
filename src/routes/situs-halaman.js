'use strict';

/**
 * **Setting Website → Halaman Website** (`/admin/situs/halaman`).
 *
 * Admin membuat & menyusun halaman publik sendiri (page builder):
 * menu **RITEL · BISNIS · CORPORATE · PAKET · PROMO** dan halaman bebas
 * (“Buat halaman”). Setiap halaman punya gambar utama, keterangan, tombol,
 * blok isi (teks/gambar/kartu/daftar/form), dan bisa ditautkan ke navigasi
 * website (`di_menu`).
 *
 * Data: tabel `situs_halaman`/`situs_blok`/`situs_pesan` — lihat
 * `lib/situs-halaman.js` (data) dan `lib/situs-halaman-render.js` (tampilan).
 */

const express = require('express');
const { getSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const halaman = require('../lib/situs-halaman');

const r = express.Router();

const jenisLabel = (j) => halaman.labelJenis(j);
const tipeLabel = (t) => (halaman.TIPE_BLOK.find(([k]) => k === String(t)) || [null, String(t)])[1];

function fieldGambar(nama, nilai, label, hint) {
  const id = `f-${nama}`;
  return ui.fldRaw(label, `<div class="desain-img">
      <input class="input" name="${nama}" id="${id}" value="${ui.esc(nilai)}" placeholder="https://… atau unggah berkas">
      <label class="desain-upload" data-upload-target="${id}">${ui.icon('upload', 14)} Unggah
        <input type="file" accept="image/*" hidden></label>
    </div>
    <span class="small" data-upload-status="${id}"></span>`, hint, 'full');
}

/* ------------------------------------------------------------- daftar halaman */

r.get('/situs/halaman', auth.guard('pengaturan'), (req, res) => {
  const base = res.locals.base;
  const jenis = halaman.JENIS.some(([k]) => k === String(req.query.jenis)) ? String(req.query.jenis) : '';
  const q = String(req.query.q || '').trim();
  const daftar = halaman.daftar({ jenis: jenis || undefined, q });
  const semua = halaman.daftar();
  const pesanBaru = halaman.jumlahPesanBaru();
  const petaJenis = halaman.JENIS.map(([k, l]) => ({
    kode: k, label: l, jumlah: semua.filter(h => h.jenis === k).length
  }));

  const baris = daftar.map(h => ({
    cells: [
      {
        html: `<strong>${ui.esc(h.judul)}</strong>
          <span class="sub mono">/halaman/${ui.esc(h.slug)}</span>
          ${h.kicker ? `<span class="sub">${ui.esc(h.kicker)}</span>` : ''}`
      },
      { html: ui.badge(jenisLabel(h.jenis), h.jenis === 'promo' ? 'amber' : h.jenis === 'paket' ? 'violet' : 'sky')
        + (h.menu_label ? `<span class="sub mono">menu: ${ui.esc(h.menu_label)}</span>` : '') },
      { html: h.gambar ? `<a href="${ui.esc(h.gambar)}" target="_blank" rel="noopener" class="small mono">gambar</a>` : '<span class="muted">—</span>' },
      { html: `${halaman.blok(h.id).length} blok` },
      { html: Number(h.di_menu) ? ui.badge('di menu', 'green') : ui.badge('tidak di menu', 'slate') },
      {
        html: Number(h.aktif)
          ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate')
      },
      { html: `<span class="mono small">${ui.num(h.urutan)}</span>` },
      {
        html: `<div class="acts">
          <a class="act" href="${base}/admin/situs/halaman/${h.id}" title="Susun isi halaman">${ui.icon('edit', 15)}</a>
          <a class="act" href="${base}/halaman/${encodeURIComponent(h.slug)}" target="_blank" rel="noopener" title="Lihat di website">${ui.icon('eye', 15)}</a>
          <form method="post" action="${base}/admin/situs/halaman/${h.id}/geser" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act" name="arah" value="naik" title="Naikkan">${ui.icon('arrowUp', 14)}</button>
            <button class="act" name="arah" value="turun" title="Turunkan">${ui.icon('arrowDown', 14)}</button>
          </form>
          <form method="post" action="${base}/admin/situs/halaman/${h.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" data-confirm="Hapus halaman “${ui.esc(h.judul)}” beserta isinya?"
              title="Hapus">${ui.icon('trash', 15)}</button>
          </form>
        </div>`, cls: 'act-cell'
      }
    ]
  }));

  const tabJenis = [`<a class="tab${!jenis ? ' active' : ''}" href="${base}/admin/situs/halaman">Semua (${semua.length})</a>`]
    .concat(petaJenis.map(j => `<a class="tab${jenis === j.kode ? ' active' : ''}"
      href="${base}/admin/situs/halaman?jenis=${j.kode}">${ui.esc(j.label)}${j.jumlah ? ` <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${j.jumlah}</span>` : ''}</a>`))
    .join('');

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  ${ui.toolbar(`<div class="row" style="gap:8px;flex-wrap:wrap">
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs">${ui.icon('cog', 14)} Setting Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/tampilan">${ui.icon('flash', 14)} Tampilan Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/konten">${ui.icon('database', 14)} Konten Website</a>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/halaman/pesan">${ui.icon('mail', 14)} Pesan masuk${pesanBaru ? ` (${pesanBaru} baru)` : ''}</a>
      <a class="btn btn-ghost btn-sm" href="${base}/" target="_blank" rel="noopener">${ui.icon('eye', 14)} Lihat website</a>
    </div>`)}
  <div class="tabs">${tabJenis}</div>

  <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
    <span>Halaman yang <strong>ditautkan ke menu</strong> otomatis muncul di navigasi website
      (klik <strong>RITEL</strong> di website → halaman RITEL yang Anda buat). Alamat halaman:
      <span class="mono">/halaman/&lt;slug&gt;</span>. Halaman berjenis <strong>Paket</strong> otomatis
      menampilkan daftar paket aktif, dan halaman <strong>Promo</strong> tampil di seksi “Promo” beranda.</span></div>

  <div class="grid-2" style="align-items:start;margin-top:14px">
    <section class="card"><header class="card-head">
      <div><h2>${ui.icon('file', 16)} ${jenis ? jenisLabel(jenis) : 'Semua Halaman'}</h2>
        <p>${daftar.length} halaman · klik ikon pensil untuk menyusun isi</p></div>
      <a class="btn btn-sm btn-ghost" href="${base}/admin/situs/halaman">Muat ulang</a></header>
      <div class="card-body" style="padding-bottom:0">
        <form method="get" action="${base}/admin/situs/halaman" class="row" style="gap:8px;margin-bottom:10px">
          ${jenis ? `<input type="hidden" name="jenis" value="${ui.esc(jenis)}">` : ''}
          <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari judul / slug…">
        </form>
      </div>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Halaman' }, { label: 'Jenis' }, { label: 'Gambar' }, { label: 'Isi' },
    { label: 'Menu' }, { label: 'Status' }, { label: 'Urut', cls: 'num' }, { label: '', cls: 'act-cell' }], baris,
    { empty: 'Belum ada halaman. Buat halaman pertama di form sebelah.' })}
      </div></section>

    <section class="card"><header class="card-head">
      <div><h2>${ui.icon('plus', 16)} Buat Halaman Baru</h2>
        <p>Ritel · Bisnis · Corporate · Paket · Promo · Halaman bebas</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/situs/halaman/simpan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="stack">
            ${ui.fld('Judul halaman', ui.input('judul', '', { required: true, placeholder: 'cth. Internet Ritel untuk Rumah' }))}
            ${ui.fld('Label menu website', ui.input('menu_label', '', { placeholder: 'cth. RITEL' }),
    'Teks singkat yang muncul di navigasi website. Kosongkan untuk memakai judul.')}
            ${ui.fldRaw('Jenis halaman', `<select class="input" name="jenis">
                ${halaman.JENIS.map(([k, l]) => `<option value="${k}">${ui.esc(l)}</option>`).join('')}
              </select>`, 'Menentukan kelompok menu. Halaman <strong>Paket</strong> otomatis menampilkan daftar paket, <strong>Promo</strong> tampil di beranda.')}
            ${ui.fld('Slug (alamat URL)', ui.input('slug', '', { placeholder: 'otomatis dari judul' }),
    'Kosongkan untuk dibuat otomatis. Contoh: <span class="mono">ritel</span> → <span class="mono">/halaman/ritel</span>.')}
            ${ui.fld('Label kecil di atas judul', ui.input('kicker', '', { placeholder: 'cth. Paket Ritel' }))}
            ${ui.fldRaw('Keterangan singkat (ringkasan)', ui.textarea('ringkasan', '', { rows: 3, placeholder: 'Tampil di bawah judul & di kartu menu' }))}
            ${fieldGambar('gambar', '', 'Gambar utama halaman', 'Tampil sebagai latar judul halaman. Boleh URL atau unggah.')}
            ${ui.fld('Teks tombol utama', ui.input('cta_teks', '', { placeholder: 'cth. Daftar Sekarang' }))}
            ${ui.fld('Tautan tombol utama', ui.input('cta_link', '', { placeholder: 'cth. /daftar' }))}
            <div class="grid-2" style="gap:10px">
              ${ui.fldRaw('Tampilkan di menu website',
    `<label class="chk"><input type="checkbox" name="di_menu" value="1" checked><span>Ya — muncul di navigasi</span></label>`)}
              ${ui.fldRaw('Status',
    `<label class="chk"><input type="checkbox" name="aktif" value="1" checked><span>Aktif</span></label>`)}
            </div>
            ${ui.fldRaw('Form pesan/minat', `<label class="chk"><input type="checkbox" name="form_aktif" value="1">
                <span>Tampilkan form di halaman ini</span></label>`,
    'Form berisi nama, WhatsApp, email, dan pesan — masuk ke <strong>Pesan Masuk</strong>.')}
            ${ui.fld('Judul form', ui.input('form_judul', '', { placeholder: 'cth. Minta penawaran bisnis' }))}
            ${ui.fldRaw('Keterangan form', ui.textarea('form_teks', '', { rows: 2 }))}
            ${ui.fld('Urutan tampil', ui.input('urutan', '', { type: 'number', min: 0 }), 'Kosongkan untuk otomatis (paling bawah).')}
          </div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('plus', 16)} Buat halaman</button></div>
        </form>
      </div></section>
  </div>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Halaman Website',
    subtitle: 'Buat halaman Ritel, Bisnis, Corporate, Paket, Promo & halaman bebas',
    body,
    script: `<script src="${base}/assets/js/upload-gambar.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/* ---------------------------------------------------- edit/susun satu halaman */

r.get('/situs/halaman/:id(\\d+)', auth.guard('pengaturan'), (req, res) => {
  const base = res.locals.base;
  const h = halaman.satu(req.params.id);
  if (!h) return auth.go(res, '/admin/situs/halaman', '', 'Halaman tidak ditemukan.');
  const blok = halaman.blok(h.id);
  const pesan = halaman.daftarPesan({ halamanId: h.id });

  const formHalaman = `
  <form method="post" action="${base}/admin/situs/halaman/${h.id}/simpan" id="form-halaman">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <div class="stack">
      ${ui.fld('Judul halaman', ui.input('judul', h.judul, { required: true }))}
      ${ui.fld('Label menu website', ui.input('menu_label', h.menu_label || '', { placeholder: 'cth. RITEL' }),
    'Tampil di navigasi website (klik RITEL → halaman ini). Kosongkan untuk memakai judul.')}
      ${ui.fldRaw('Jenis halaman', `<select class="input" name="jenis">
          ${halaman.JENIS.map(([k, l]) => `<option value="${k}"${h.jenis === k ? ' selected' : ''}>${ui.esc(l)}</option>`).join('')}
        </select>`)}
      ${ui.fld('Slug (alamat URL)', ui.input('slug', h.slug), 'Alamat: <span class="mono">/halaman/' + ui.esc(h.slug) + '</span>')}
      ${ui.fld('Label kecil di atas judul', ui.input('kicker', h.kicker))}
      ${ui.fldRaw('Keterangan singkat (ringkasan)', ui.textarea('ringkasan', h.ringkasan, { rows: 3 }))}
      ${fieldGambar('gambar', h.gambar, 'Gambar utama halaman', 'Latar judul halaman.')}
      ${ui.fldRaw('Isi tambahan (HTML sederhana)', ui.textarea('isi', h.isi, { rows: 5, placeholder: '<p>Teks pembuka…</p>' }),
    'Opsional — blok di bawah tetap dipakai untuk menyusun isi bergambar/kartu/form.', 'full')}
      <div class="grid-2" style="gap:10px">
        ${ui.fld('Teks tombol utama', ui.input('cta_teks', h.cta_teks))}
        ${ui.fld('Tautan tombol utama', ui.input('cta_link', h.cta_link))}
      </div>
      <div class="grid-2" style="gap:10px">
        ${ui.fldRaw('Tampilkan di menu website',
    `<label class="chk"><input type="checkbox" name="di_menu" value="1"${Number(h.di_menu) ? ' checked' : ''}><span>Ya</span></label>`)}
        ${ui.fldRaw('Status',
    `<label class="chk"><input type="checkbox" name="aktif" value="1"${Number(h.aktif) ? ' checked' : ''}><span>Aktif</span></label>`)}
      </div>
      ${ui.fldRaw('Form pesan/minat', `<label class="chk"><input type="checkbox" name="form_aktif" value="1"${Number(h.form_aktif) ? ' checked' : ''}>
          <span>Tampilkan form di halaman ini</span></label>`)}
      ${ui.fld('Judul form', ui.input('form_judul', h.form_judul))}
      ${ui.fldRaw('Keterangan form', ui.textarea('form_teks', h.form_teks, { rows: 2 }))}
      ${ui.fld('Urutan tampil', ui.input('urutan', h.urutan, { type: 'number', min: 0 }))}
    </div>
    <div class="form-actions">
      <button class="btn btn-primary">${ui.icon('check', 16)} Simpan halaman</button>
      <a class="btn btn-ghost" href="${base}/admin/situs/halaman">Batal</a>
      <a class="btn btn-ghost" href="${base}/halaman/${encodeURIComponent(h.slug)}" target="_blank" rel="noopener">${ui.icon('eye', 15)} Lihat</a>
    </div>
  </form>`;

  const barisBlok = blok.map(b => ({
    cells: [
      { html: `<strong>${ui.esc(b.judul || '(tanpa judul)')}</strong>
        ${b.isi ? `<span class="sub">${ui.esc(String(b.isi).replace(/<[^>]+>/g, ' ').slice(0, 90))}</span>` : ''}` },
      { html: ui.badge(tipeLabel(b.tipe), b.tipe === 'form' ? 'amber' : b.tipe === 'kartu' ? 'violet' : 'sky') },
      { html: b.gambar ? `<a href="${ui.esc(b.gambar)}" target="_blank" rel="noopener" class="small mono">gambar</a>` : '<span class="muted">—</span>' },
      { html: b.link ? `<span class="mono small">${ui.esc(b.link)}</span>` : '<span class="muted">—</span>' },
      { html: Number(b.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') },
      {
        html: `<div class="acts">
          <form method="post" action="${base}/admin/situs/halaman/blok/${b.id}/geser" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act" name="arah" value="naik" title="Naikkan">${ui.icon('arrowUp', 14)}</button>
            <button class="act" name="arah" value="turun" title="Turunkan">${ui.icon('arrowDown', 14)}</button>
          </form>
          <a class="act" href="${base}/admin/situs/halaman/${h.id}?edit_blok=${b.id}#blok" title="Edit blok">${ui.icon('edit', 15)}</a>
          <form method="post" action="${base}/admin/situs/halaman/blok/${b.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" data-confirm="Hapus blok ini?" title="Hapus">${ui.icon('trash', 15)}</button>
          </form>
        </div>`, cls: 'act-cell'
      }
    ]
  }));

  const editBlok = req.query.edit_blok ? halaman.blokSatu(req.query.edit_blok) : null;
  const b = editBlok && Number(editBlok.halaman_id) === Number(h.id) ? editBlok : null;
  const formBlok = `
  <form method="post" action="${base}/admin/situs/halaman/${h.id}/blok" id="form-blok">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    ${b ? `<input type="hidden" name="id" value="${b.id}">` : ''}
    <div class="stack">
      ${ui.fldRaw('Tipe blok', `<select class="input" name="tipe">
          ${halaman.TIPE_BLOK.map(([k, l]) => `<option value="${k}"${b && b.tipe === k ? ' selected' : ''}>${ui.esc(l)}</option>`).join('')}
        </select>`, 'Blok <strong>kartu</strong> berurutan otomatis digabung menjadi baris kartu.')}
      ${ui.fld('Judul blok', ui.input('judul', b ? b.judul : '', { placeholder: 'cth. Pasang Cepat' }))}
      ${ui.fldRaw('Isi / keterangan', ui.textarea('isi', b ? b.isi : '', { rows: 4 }),
    'Untuk tipe <strong>daftar</strong>: satu butir per baris. Untuk <strong>teks</strong> boleh HTML sederhana.', 'full')}
      ${fieldGambar('gambar_blok', b ? b.gambar : '', 'Gambar blok (opsional)', 'Foto produk, ilustrasi, atau ikon.')}
      <div class="grid-2" style="gap:10px">
        ${ui.fld('Tautan tombol', ui.input('link', b ? b.link : '', { placeholder: 'cth. /daftar' }))}
        ${ui.fld('Teks tombol', ui.input('cta', b ? b.cta : '', { placeholder: 'cth. Daftar' }))}
      </div>
      <div class="grid-2" style="gap:10px">
        ${ui.fld('Urutan', ui.input('urutan', b ? b.urutan : '', { type: 'number', min: 0 }))}
        ${ui.fldRaw('Status', `<label class="chk"><input type="checkbox" name="aktif" value="1"${!b || Number(b.aktif) ? ' checked' : ''}><span>Aktif</span></label>`)}
      </div>
    </div>
    <div class="form-actions">
      <button class="btn btn-primary">${ui.icon(b ? 'check' : 'plus', 16)} ${b ? 'Simpan blok' : 'Tambah blok'}</button>
      ${b ? `<a class="btn btn-ghost" href="${base}/admin/situs/halaman/${h.id}#blok">Batal edit</a>` : ''}
    </div>
  </form>`;

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/halaman">← Semua halaman</a>
    <div class="row" style="gap:8px">
      <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${ui.esc(jenisLabel(h.jenis))}</span>
      ${Number(h.di_menu) ? ui.badge('di menu website', 'green') : ui.badge('tidak di menu', 'slate')}
      ${Number(h.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'red')}
    </div>
  </div>

  <div class="grid-2" style="align-items:start">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('file', 16)} Pengaturan Halaman</h2>
      <p class="mono">/halaman/${ui.esc(h.slug)}</p></div></header>
      <div class="card-body">${formHalaman}</div></section>

    <div>
      <section class="card" id="blok"><header class="card-head"><div><h2>${ui.icon('layers', 16)} Isi Halaman (${blok.length} blok)</h2>
        <p>Foto, keterangan, kartu, daftar, dan form</p></div></header>
        <div class="card-body flush">
          ${ui.tabel([{ label: 'Blok' }, { label: 'Tipe' }, { label: 'Gambar' }, { label: 'Tautan' },
    { label: 'Status' }, { label: '', cls: 'act-cell' }], barisBlok,
    { empty: 'Belum ada blok. Tambah blok pertama di bawah.' })}
        </div></section>
      <section class="card" style="margin-top:16px"><header class="card-head"><div>
        <h2>${ui.icon('edit', 16)} ${b ? 'Edit' : 'Tambah'} Blok</h2>
        <p>${b ? ui.esc(b.judul || tipeLabel(b.tipe)) : 'Susun isi halaman dari atas ke bawah'}</p></div></header>
        <div class="card-body">${formBlok}</div></section>
    </div>
  </div>

  <section class="card" style="margin-top:16px"><header class="card-head"><div>
    <h2>${ui.icon('mail', 16)} Pesan Masuk halaman ini (${pesan.length})</h2>
    <p>Dari form yang dipasang di halaman ini</p></div>
    <a class="btn btn-sm btn-ghost" href="${base}/admin/situs/halaman/pesan">Semua pesan</a></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Nama' }, { label: 'Kontak' }, { label: 'Pesan' }, { label: 'Status' }],
    pesan.slice(0, 20).map(p => ({
      cells: [
        { html: ui.waktu(p.created_at) },
        { html: `<strong>${ui.esc(p.nama)}</strong>` },
        { html: `${ui.esc(p.telepon || '-')}<span class="sub">${ui.esc(p.email || '')}</span>` },
        { html: `<span class="small">${ui.esc(p.pesan)}</span>` },
        { html: ui.badge(p.status, p.status === 'baru' ? 'amber' : 'green') }
      ]
    })), { empty: 'Belum ada pesan dari halaman ini.' })}
    </div></section>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Susun Halaman',
    subtitle: `${h.judul} · /halaman/${h.slug}`,
    body,
    script: `<script src="${base}/assets/js/upload-gambar.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/* ------------------------------------------------------------------- pesan */

r.get('/situs/halaman/pesan', auth.guard('pengaturan'), (req, res) => {
  const base = res.locals.base;
  const status = ['baru', 'dibaca'].includes(String(req.query.status)) ? String(req.query.status) : '';
  const daftar = halaman.daftarPesan({ status: status || undefined, q: String(req.query.q || '') });
  const body = `
  ${ui.flashHtml(res.locals.flash)}
  ${ui.toolbar(`<a class="btn btn-ghost btn-sm" href="${base}/admin/situs/halaman">← Halaman Website</a>`)}
  ${ui.tabs([
    { key: '', label: 'Semua', href: '/admin/situs/halaman/pesan' },
    { key: 'baru', label: 'Baru', href: '/admin/situs/halaman/pesan?status=baru' },
    { key: 'dibaca', label: 'Dibaca', href: '/admin/situs/halaman/pesan?status=dibaca' }
  ], status)}
  <section class="card" style="margin-top:14px"><header class="card-head"><div>
    <h2>${ui.icon('mail', 16)} Pesan Masuk (${daftar.length})</h2>
    <p>Dikirim pengunjung lewat form di halaman website</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Halaman' }, { label: 'Nama' }, { label: 'Kontak' }, { label: 'Pesan' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
    daftar.map(p => ({
      cells: [
        { html: ui.waktu(p.created_at) },
        { html: p.halaman_judul ? ui.esc(p.halaman_judul) : `<span class="mono small">${ui.esc(p.slug || '-')}</span>` },
        { html: `<strong>${ui.esc(p.nama)}</strong>` },
        { html: `${ui.esc(p.telepon || '-')}<span class="sub">${ui.esc(p.email || '')}</span>` },
        { html: `<span class="small">${ui.esc(p.pesan)}</span>` },
        { html: ui.badge(p.status, p.status === 'baru' ? 'amber' : 'green') },
        {
          html: `<div class="acts">
            <form method="post" action="${base}/admin/situs/halaman/pesan/${p.id}/status" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act" name="status" value="${p.status === 'baru' ? 'dibaca' : 'baru'}"
                title="${p.status === 'baru' ? 'Tandai dibaca' : 'Tandai baru'}">${ui.icon(p.status === 'baru' ? 'check' : 'refresh', 15)}</button>
            </form>
            <form method="post" action="${base}/admin/situs/halaman/pesan/${p.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" data-confirm="Hapus pesan dari ${ui.esc(p.nama)}?" title="Hapus">${ui.icon('trash', 15)}</button>
            </form>
          </div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada pesan masuk.' })}
    </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Pesan Masuk', subtitle: 'Form halaman website', body }));
});

r.post('/situs/halaman/pesan/:id(\\d+)/status', auth.guard('pengaturan'), (req, res) => {
  const status = String(req.body.status) === 'dibaca' ? 'dibaca' : 'baru';
  require('../db').db.prepare('UPDATE situs_pesan SET status = ? WHERE id = ?').run(status, Number(req.params.id));
  auth.audit(req, 'ubah status pesan halaman', 'situs_pesan', Number(req.params.id), status);
  auth.go(res, '/admin/situs/halaman/pesan', 'Status pesan diperbarui.');
});

r.post('/situs/halaman/pesan/:id(\\d+)/hapus', auth.guard('pengaturan'), (req, res) => {
  require('../db').db.prepare('DELETE FROM situs_pesan WHERE id = ?').run(Number(req.params.id));
  auth.audit(req, 'hapus pesan halaman', 'situs_pesan', Number(req.params.id), '');
  auth.go(res, '/admin/situs/halaman/pesan', 'Pesan dihapus.');
});

/* ------------------------------------------------------------------- aksi */

r.post('/situs/halaman/simpan', auth.guard('pengaturan'), (req, res) => {
  const out = halaman.simpan(req.body);
  auth.audit(req, out.ok ? 'simpan halaman website' : 'gagal simpan halaman website', 'situs_halaman',
    out.id || null, String(req.body.judul || '').slice(0, 80));
  if (!out.ok) return auth.go(res, '/admin/situs/halaman', '', out.message);
  return auth.go(res, `/admin/situs/halaman/${out.id}`, out.message);
});

r.post('/situs/halaman/:id(\\d+)/simpan', auth.guard('pengaturan'), (req, res) => {
  const out = halaman.simpan({ ...req.body, id: req.params.id });
  auth.audit(req, out.ok ? 'simpan halaman website' : 'gagal simpan halaman website', 'situs_halaman',
    Number(req.params.id), String(req.body.judul || '').slice(0, 80));
  auth.go(res, `/admin/situs/halaman/${req.params.id}`, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/situs/halaman/:id(\\d+)/hapus', auth.guard('pengaturan'), (req, res) => {
  const out = halaman.hapus(req.params.id);
  auth.audit(req, 'hapus halaman website', 'situs_halaman', Number(req.params.id), out.message);
  auth.go(res, '/admin/situs/halaman', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/situs/halaman/:id(\\d+)/geser', auth.guard('pengaturan'), (req, res) => {
  const out = halaman.geser(req.params.id, req.body.arah);
  auth.go(res, '/admin/situs/halaman', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/situs/halaman/:id(\\d+)/blok', auth.guard('pengaturan'), (req, res) => {
  const body = { ...req.body, halaman_id: req.params.id };
  /* Nama field gambar blok di form: `gambar_blok` → kolom `gambar`. */
  if (body.gambar_blok != null && body.gambar == null) body.gambar = body.gambar_blok;
  const out = halaman.simpanBlok(body);
  auth.audit(req, out.ok ? 'simpan blok halaman' : 'gagal simpan blok halaman', 'situs_blok',
    out.id || Number(req.params.id), String(req.body.judul || '').slice(0, 80));
  auth.go(res, `/admin/situs/halaman/${req.params.id}#blok`, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/situs/halaman/blok/:id(\\d+)/hapus', auth.guard('pengaturan'), (req, res) => {
  const row = halaman.blokSatu(req.params.id);
  const out = halaman.hapusBlok(req.params.id);
  auth.audit(req, 'hapus blok halaman', 'situs_blok', Number(req.params.id), row ? row.judul : '');
  const kembali = row ? `/admin/situs/halaman/${row.halaman_id}#blok` : '/admin/situs/halaman';
  auth.go(res, kembali, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/situs/halaman/blok/:id(\\d+)/geser', auth.guard('pengaturan'), (req, res) => {
  const row = halaman.blokSatu(req.params.id);
  const out = halaman.geserBlok(req.params.id, req.body.arah);
  const kembali = row ? `/admin/situs/halaman/${row.halaman_id}#blok` : '/admin/situs/halaman';
  auth.go(res, kembali, out.ok ? out.message : '', out.ok ? '' : out.message);
});

/** Isi ulang halaman bawaan (Ritel/Bisnis/Corporate/Paket/Promo) — bila kosong. */
r.post('/situs/halaman/seed', auth.guard('pengaturan'), (req, res) => {
  const out = halaman.seedBawaan();
  auth.audit(req, 'isi halaman bawaan website', 'situs_halaman', null, `${out.dibuat} halaman`);
  auth.go(res, '/admin/situs/halaman', out.dibuat
    ? `${out.dibuat} halaman bawaan dibuat (Ritel, Bisnis, Corporate, Paket, Promo).`
    : 'Halaman sudah ada — data bawaan tidak ditambahkan.');
});

module.exports = { r, jenisLabel, tipeLabel };

'use strict';

/**
 * **Setting Website → Konten Website** (`/admin/situs/konten`).
 *
 * Semua yang tampil di halaman depan (menu, sub-menu, tab bar kategori, channel
 * TV, kota, tab & sub-tab paket, kolom + tautan footer, butir syarat & ketentuan,
 * kartu keunggulan, halaman statis) bisa **ditambah / diedit / dihapus / diurutkan**
 * di sini. Data disimpan di tabel `situs_konten` (lihat `lib/situs-konten.js`).
 */

const express = require('express');
const { db } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const konten = require('../lib/situs-konten');

const r = express.Router();

const GRUP = [
  ['beranda', 'Halaman Depan', ['banner', 'ikon', 'langkah']],
  ['header', 'Header & Menu', ['topbar', 'menu', 'submenu']],
  ['paket', 'Paket & Channel', ['tab', 'subtab', 'channel']],
  ['isi', 'Seksi Halaman', ['kota', 'legal', 'unggulan']],
  ['footer', 'Footer', ['footer_kolom', 'footer_link']],
  ['halaman', 'Halaman Statis', ['halaman']]
];

function jenisLabel(j) { return (konten.JENIS[j] || {}).label || j; }

/** Pilihan induk untuk jenis yang berhirarki (submenu/subtab/footer_link). */
function opsiInduk(jenis) {
  const indukJenis = (konten.JENIS[jenis] || {}).induk;
  if (!indukJenis) return [];
  return db.prepare('SELECT id, judul FROM situs_konten WHERE jenis = ? ORDER BY urutan, id').all(indukJenis);
}

function badgeAktif(v) {
  return Number(v) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate');
}

/** Ringkasan kecil: jumlah item per jenis. */
function ringkas() {
  const out = {};
  try {
    for (const row of db.prepare('SELECT jenis, COUNT(*) c FROM situs_konten GROUP BY jenis').all()) out[row.jenis] = row.c;
  } catch (e) { /* tabel belum ada */ }
  return out;
}

function formKonten(res, jenis, edit) {
  const j = konten.JENIS[jenis] || {};
  const v = (k, d = '') => (edit && edit[k] != null ? edit[k] : d);
  const induk = opsiInduk(jenis);
  const kolom = j.kolom || ['judul'];
  const bagian = [];

  bagian.push(ui.fld('Judul / nama', ui.input('judul', v('judul'), { required: true }), 'Teks yang tampil di website.'));
  if (kolom.includes('sub')) {
    bagian.push(ui.fld('Keterangan singkat', ui.input('sub', v('sub'),
      { placeholder: jenis === 'halaman' ? 'slug-halaman (huruf kecil, tanda hubung)' : 'opsional' }),
    jenis === 'halaman' ? 'Dipakai sebagai alamat: <span class="mono">/halaman/&lt;slug&gt;</span>.' : 'Tampil sebagai keterangan kecil.'));
  }
  if (kolom.includes('link')) {
    bagian.push(ui.fld('Tautan', ui.input('link', v('link'), { placeholder: '/daftar atau https://…' }),
      'Path internal (mis. <span class="mono">/daftar</span>) atau URL lengkap.'));
  }
  if (kolom.includes('ikon')) {
    const sekarang = String(v('ikon') || '');
    bagian.push(ui.fldRaw('Ikon', `<div class="row" style="gap:10px;align-items:center;flex-wrap:wrap">
        <select class="input" name="ikon" style="flex:1;min-width:200px">
          <option value="">— tanpa ikon —</option>
          ${konten.IKON_PILIHAN.map(([k, label]) => `<option value="${k}"${sekarang === k ? ' selected' : ''}>${ui.esc(label)}</option>`).join('')}
        </select>
        <span class="small muted">Pratinjau:</span>
        <span style="display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:50%;background:var(--accent-soft,#eef2ff);color:var(--accent,#4f46e5)">${ui.icon(sekarang || 'wifi', 22)}</span>
      </div>`, 'Ikon tampil di baris layanan cepat / langkah berlangganan. Bila kolom Gambar diisi, gambar yang dipakai.'));
  }
  if (kolom.includes('cta')) {
    bagian.push(ui.fld('Teks tombol', ui.input('cta', v('cta'), { placeholder: 'cth. Registrasi Sekarang' }),
      'Kosongkan untuk memakai “Selengkapnya”. Tautan tombol memakai kolom Tautan.'));
  }
  if (kolom.includes('gambar')) {
    const idGambar = 'f-konten-gambar';
    bagian.push(ui.fldRaw('URL gambar / logo', `<div class="desain-img">
          <input class="input" name="gambar" id="${idGambar}" value="${ui.esc(v('gambar'))}"
            placeholder="https://… atau unggah berkas">
          <label class="desain-upload" data-upload-target="${idGambar}">${ui.icon('upload', 14)} Unggah
            <input type="file" accept="image/*" hidden></label>
        </div>
        <span class="small" data-upload-status="${idGambar}"></span>`,
    'Boleh memakai URL gambar apa pun atau unggah berkas. Kosongkan untuk menampilkan ikon/nama saja.', 'full'));
  }
  if (kolom.includes('nilai')) {
    bagian.push(ui.fld('Filter paket (JSON)', ui.input('nilai', v('nilai'), { placeholder: '{"min":300,"max":500} atau {"q":"gamer"}' }),
      'Sub-tab menyaring kartu paket berdasarkan kecepatan (Mbps) atau kata kunci nama paket. Kosong = semua paket.'));
  }
  if (induk.length || (j.induk && !induk.length)) {
    bagian.push(ui.fldRaw('Induk', `<select class="input" name="induk" required>
      <option value="">— pilih ${ui.esc(jenisLabel(j.induk))} —</option>
      ${induk.map(x => `<option value="${x.id}"${String(v('induk')) === String(x.id) ? ' selected' : ''}>${ui.esc(x.judul)}</option>`).join('')}
    </select>`, `Item ini akan muncul di dalam ${ui.esc(jenisLabel(j.induk))} yang dipilih.`));
  }
  if (kolom.includes('isi')) {
    bagian.push(ui.fldRaw('Isi halaman', `<textarea class="input" name="isi" rows="10"
      placeholder="<p>Isi halaman…</p>">${ui.esc(v('isi'))}</textarea>`,
    'Boleh HTML sederhana (p, ul/li, strong, a).'));
  }
  bagian.push(`<div class="grid-2" style="gap:10px">
    ${ui.fld('Urutan', ui.input('urutan', v('urutan', konten.urutanBerikut(jenis, v('induk', 0))), { type: 'number', min: 0 }))}
    ${ui.fldRaw('Status', `<label class="chk"><input type="checkbox" name="aktif" value="1"${!edit || Number(edit.aktif) ? ' checked' : ''}><span>Tampilkan di website</span></label>`)}
  </div>`);
  return bagian.join('');
}

/* ------------------------------------------------------------------ halaman */

r.get('/situs/konten', auth.guard('pengaturan'), (req, res) => {
  const grup = String(req.query.grup || GRUP[0][0]);
  const semuaJenis = GRUP.reduce((a, g) => a.concat(g[2]), []);
  const jenis = semuaJenis.includes(String(req.query.jenis)) ? String(req.query.jenis) : null;
  const edit = req.query.edit ? konten.satu(req.query.edit) : null;
  const jenisAktif = jenis || (edit ? edit.jenis : GRUP.find(g => g[0] === grup)[2][0]);
  const grupAktif = (GRUP.find(g => g[2].includes(jenisAktif)) || GRUP[0])[0];
  const jml = ringkas();
  const base = res.locals.base;
  const q = String(req.query.q || '').trim();

  let daftar = konten.ambil(jenisAktif);
  if (q) daftar = daftar.filter(x => `${x.judul} ${x.sub} ${x.link}`.toLowerCase().includes(q.toLowerCase()));
  const indukMap = new Map(konten.semua().map(x => [x.id, x]));

  const baris = daftar.map((x) => {
    const indukNama = x.induk && indukMap.get(x.induk) ? indukMap.get(x.induk).judul : '';
    return {
      cells: [
        { html: `<strong>${ui.esc(x.judul)}</strong>${x.sub ? `<span class="sub mono">${ui.esc(x.sub)}</span>` : ''}` },
        { html: x.link ? `<a class="mono small" href="${ui.esc(x.link)}" target="_blank" rel="noopener">${ui.esc(x.link)}</a>` : '<span class="muted">—</span>' },
        { html: indukNama ? `<span class="small">${ui.esc(indukNama)}</span>` : '<span class="muted">—</span>' },
        { html: x.gambar ? `<a href="${ui.esc(x.gambar)}" target="_blank" rel="noopener" class="small mono">gambar</a>` : '<span class="muted">—</span>' },
        { html: badgeAktif(x.aktif) },
        { html: `<span class="mono small">${ui.num(x.urutan)}</span>` },
        {
          html: `<div class="acts">
            <form method="post" action="${base}/admin/situs/konten/${x.id}/geser" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act" name="arah" value="naik" title="Naikkan">${ui.icon('arrowUp', 14)}</button>
              <button class="act" name="arah" value="turun" title="Turunkan">${ui.icon('arrowDown', 14)}</button>
            </form>
            <a class="act" href="${base}/admin/situs/konten?jenis=${ui.esc(x.jenis)}&edit=${x.id}" title="Edit">${ui.icon('edit', 15)}</a>
            <form method="post" action="${base}/admin/situs/konten/${x.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" title="Hapus" data-confirm="Hapus “${ui.esc(x.judul)}”? Item turunannya ikut terhapus.">${ui.icon('trash', 15)}</button>
            </form>
          </div>`, cls: 'act-cell'
        }
      ]
    };
  });

  const tabGrup = GRUP.map(g => `<a class="tab${g[0] === grupAktif ? ' active' : ''}"
      href="${base}/admin/situs/konten?grup=${g[0]}">${ui.esc(g[1])}</a>`).join('');
  const grupDef = GRUP.find(g => g[0] === grupAktif) || GRUP[0];
  const tabJenis = grupDef[2].map(j => `<a class="tab${j === jenisAktif ? ' active' : ''}"
      href="${base}/admin/situs/konten?jenis=${j}">${ui.esc(jenisLabel(j))}${jml[j] ? ` <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${jml[j]}</span>` : ''}</a>`).join('');

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  ${ui.toolbar(`<div class="row" style="gap:8px;flex-wrap:wrap">
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs">${ui.icon('cog', 14)} Setting Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/tampilan">${ui.icon('flash', 14)} Tampilan Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/" target="_blank" rel="noopener">${ui.icon('eye', 14)} Lihat website</a>
      <span class="spacer"></span>
      <span class="small muted">Semua item di halaman depan diatur di sini</span>
    </div>`)}
  <div class="tabs">${tabGrup}</div>
  <div class="tabs" style="margin-top:-6px">${tabJenis}</div>

  <div class="grid-2" style="align-items:start;margin-top:14px">
    <section class="card"><header class="card-head">
      <div><h2>${ui.icon('database', 16)} ${ui.esc(jenisLabel(jenisAktif))}</h2>
        <p>${daftar.length} item · urutkan dengan tombol ▲▼</p></div>
      <a class="btn btn-sm btn-ghost" href="${base}/admin/situs/konten?jenis=${jenisAktif}">Muat ulang</a></header>
      <div class="card-body" style="padding-bottom:0">
        <form method="get" action="${base}/admin/situs/konten" class="row" style="gap:8px;margin-bottom:10px">
          <input type="hidden" name="jenis" value="${ui.esc(jenisAktif)}">
          <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari konten…">
        </form>
      </div>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Judul' }, { label: 'Tautan' }, { label: 'Induk' }, { label: 'Gambar' },
    { label: 'Status' }, { label: 'Urut', cls: 'num' }, { label: '', cls: 'act-cell' }], baris,
    { empty: `Belum ada item untuk ${jenisLabel(jenisAktif)}. Tambahkan di form sebelah.` })}
      </div></section>

    <section class="card"><header class="card-head">
      <div><h2>${edit ? 'Edit' : 'Tambah'} ${ui.esc(jenisLabel(jenisAktif))}</h2>
        <p>${edit ? ui.esc(edit.judul) : 'Item baru untuk halaman depan'}</p></div>
      ${edit ? `<a class="btn btn-xs btn-ghost" href="${base}/admin/situs/konten?jenis=${jenisAktif}">Batal</a>` : ''}</header>
      <div class="card-body">
        <form method="post" action="${base}/admin/situs/konten/simpan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <input type="hidden" name="jenis" value="${ui.esc(jenisAktif)}">
          ${edit ? `<input type="hidden" name="id" value="${edit.id}">` : ''}
          <div class="stack">${formKonten(res, jenisAktif, edit)}</div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} ${edit ? 'Simpan perubahan' : 'Tambah item'}</button></div>
        </form>
        <p class="small muted" style="margin:10px 0 0">
          Perubahan langsung tampil di <a href="${base}/" target="_blank" rel="noopener">halaman depan</a> setelah disimpan
          (muat ulang halaman website bila masih terbuka).</p>
      </div></section>
  </div>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Konten Website',
    subtitle: 'Banner, ikon layanan, langkah berlangganan, menu, channel, kota, tab paket, footer & halaman — bisa diedit, ditambah, dihapus',
    body,
    script: `<script src="${res.locals.base}/assets/js/upload-gambar.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/* ------------------------------------------------------------------- aksi */

r.post('/situs/konten/simpan', auth.guard('pengaturan'), (req, res) => {
  const out = konten.simpan(req.body || {});
  const jenis = String((req.body && req.body.jenis) || '');
  auth.audit(req, out.ok ? 'simpan konten website' : 'gagal simpan konten website', 'situs_konten',
    out.id || null, `${jenis} · ${String((req.body && req.body.judul) || '').slice(0, 80)}`);
  auth.go(res, `/admin/situs/konten?jenis=${encodeURIComponent(jenis)}`, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/situs/konten/:id(\\d+)/hapus', auth.guard('pengaturan'), (req, res) => {
  const row = konten.satu(req.params.id);
  const out = konten.hapus(req.params.id);
  auth.audit(req, 'hapus konten website', 'situs_konten', Number(req.params.id), row ? row.judul : '');
  auth.go(res, `/admin/situs/konten?jenis=${encodeURIComponent(row ? row.jenis : 'menu')}`,
    out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/situs/konten/:id(\\d+)/geser', auth.guard('pengaturan'), (req, res) => {
  const row = konten.satu(req.params.id);
  const out = konten.geser(req.params.id, req.body.arah);
  auth.go(res, `/admin/situs/konten?jenis=${encodeURIComponent(row ? row.jenis : 'menu')}`,
    out.ok ? out.message : '', out.ok ? '' : out.message);
});

/** Isi ulang data bawaan untuk jenis yang masih kosong (tombol bantu). */
r.post('/situs/konten/seed', auth.guard('pengaturan'), (req, res) => {
  const out = konten.seedBawaan();
  auth.audit(req, 'isi data bawaan konten website', 'situs_konten', null, `${out.dibuat} item`);
  auth.go(res, '/admin/situs/konten', out.dibuat
    ? `${out.dibuat} item bawaan ditambahkan.`
    : 'Semua jenis sudah punya data — tidak ada yang ditambahkan.');
});

module.exports = { r, GRUP };

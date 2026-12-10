'use strict';

/**
 * Setting → Desain Website.
 *
 * Semua tulisan & gambar pada halaman publik (hero, kartu sorotan, judul
 * seksi, label navigasi, footer) disimpan sebagai setting `situs.*` sehingga
 * bisa diubah admin tanpa menyentuh kode. Gambar bisa berupa URL atau hasil
 * unggah (diteruskan ke media proxy platform, bukan disimpan di disk VPS).
 */

const express = require('express');
const { getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const media = require('../lib/media');

const r = express.Router();

/** Field teks yang boleh diubah, berurutan sesuai tampilan form. */
const TEKS_HERO = [
  ['hero_kicker', 'Teks kecil di atas judul', 'cth. Internet Rumah Tanpa Batas'],
  ['hero_judul', 'Judul besar', 'cth. INTERNET TANPA BATAS'],
  ['hero_sapaan', 'Sapaan kanan bawah', 'cth. Halo, Selamat Datang!'],
  ['hero_nomor', 'Nomor indeks (kiri & kanan bawah)', 'cth. 01'],
  ['hero_cta_teks', 'Tombol utama — teks', 'Kosongkan untuk menyembunyikan tombol'],
  ['hero_cta_link', 'Tombol utama — tautan', 'cth. /daftar'],
  ['hero_cta2_teks', 'Tombol kedua — teks', 'Kosongkan untuk menyembunyikan'],
  ['hero_cta2_link', 'Tombol kedua — tautan', 'cth. /cek']
];

const TEKS_SEKSI = [
  ['seksi_paket_judul', 'Judul seksi paket'],
  ['seksi_paket_sub', 'Deskripsi seksi paket'],
  ['seksi_area_judul', 'Judul seksi cakupan area'],
  ['seksi_bantuan_judul', 'Judul panel bantuan'],
  ['seksi_bantuan_teks', 'Deskripsi panel bantuan'],
  ['nav_beranda', 'Menu: Beranda'],
  ['nav_cek', 'Menu: Cek Tagihan'],
  ['nav_daftar', 'Menu: Daftar Layanan'],
  ['nav_status', 'Menu: Status Gangguan'],
  ['nav_lapor', 'Menu: Lapor Gangguan'],
  ['nav_cakupan', 'Menu: Cakupan Area'],
  ['nav_login', 'Tombol kanan atas'],
  ['footer_teks', 'Catatan footer']
];

const KARTU = [1, 2, 3, 4];
const SLIDE = [1, 2, 3, 4, 5, 6];

/** Semua kunci setting yang dikelola halaman ini. */
const KUNCI = [
  'situs.hero_aktif', 'situs.hero_latar', 'situs.hero_warna', 'situs.hero_sub',
  'situs.slide_aktif', 'situs.slide_interval', 'situs.slide_judul', 'situs.slide_sub',
  ...TEKS_HERO.map(([k]) => `situs.${k}`),
  ...TEKS_SEKSI.map(([k]) => `situs.${k}`),
  ...KARTU.flatMap(i => [`situs.kartu_${i}_judul`, `situs.kartu_${i}_sub`, `situs.kartu_${i}_gambar`, `situs.kartu_${i}_link`]),
  ...SLIDE.flatMap(i => [`situs.slide_${i}_gambar`, `situs.slide_${i}_judul`, `situs.slide_${i}_teks`, `situs.slide_${i}_link`]),
  'situs.cakupan_aktif', 'situs.cakupan_judul', 'situs.cakupan_sub', 'situs.cakupan_radius',
  'situs.cakupan_cari_radius', 'situs.cakupan_pusat', 'situs.cakupan_zoom', 'situs.cakupan_label',
  'situs.cakupan_deteksi', 'situs.cakupan_layer_area', 'situs.cakupan_layer_fider',
  'situs.cakupan_layer_odc', 'situs.cakupan_layer_odp'
];

/** Satu baris kartu sorotan: judul, sub, gambar (URL + unggah), tautan. */
function barisKartu(i) {
  const g = (s) => getSetting(`situs.kartu_${i}_${s}`, '');
  return `<div class="desain-kartu" data-kartu-slot="${i}">
    <div class="desain-kartu-head">
      <strong>Kartu ${i}</strong>
      <span class="small muted">Muncul di hero kanan. Kosongkan semua untuk menyembunyikan.</span>
    </div>
    <div class="form-grid cols-2">
      ${ui.fld('Judul', ui.input(`kartu_${i}_judul`, g('judul'), { placeholder: 'cth. Internet Rumah' }))}
      ${ui.fld('Keterangan', ui.input(`kartu_${i}_sub`, g('sub'), { placeholder: 'cth. Fiber optik simetris' }))}
      ${ui.fldRaw('Tautan', ui.input(`kartu_${i}_link`, g('link'), { placeholder: '/daftar' }), 'Boleh path internal (/daftar) atau URL lengkap.')}
      ${ui.fldRaw('Gambar', `<div class="desain-img">
          <input class="input" name="kartu_${i}_gambar" id="f-kartu_${i}_gambar" value="${ui.esc(g('gambar'))}"
            placeholder="https://… atau unggah berkas">
          <label class="desain-upload" data-upload-target="f-kartu_${i}_gambar">${ui.icon('upload', 14)} Unggah
            <input type="file" accept="image/*" hidden>
          </label>
        </div>
        <span class="small" data-upload-status="f-kartu_${i}_gambar"></span>`,
    'Gambar potret (rasio 3:4) tampil paling pas.')}
    </div>
  </div>`;
}

/** Satu baris slide show: gambar (URL + unggah), judul, keterangan, tautan. */
function barisSlide(i) {
  const g = (s) => getSetting(`situs.slide_${i}_${s}`, '');
  return `<div class="desain-kartu" data-slide-slot="${i}">
    <div class="desain-kartu-head">
      <strong>Slide ${i}</strong>
      <span class="small muted">Kosongkan gambar &amp; judul untuk menyembunyikan slide ini.</span>
      ${g('gambar') ? `<a class="small mono" href="${ui.esc(g('gambar'))}" target="_blank" rel="noopener">lihat gambar</a>` : ''}
    </div>
    <div class="form-grid cols-2">
      ${ui.fld('Judul slide', ui.input(`slide_${i}_judul`, g('judul'), { placeholder: 'cth. Pemasangan Fiber Cikoneng' }))}
      ${ui.fld('Tautan (opsional)', ui.input(`slide_${i}_link`, g('link'), { placeholder: '/daftar' }))}
      ${ui.fldRaw('Gambar slide', `<div class="desain-img">
          <input class="input" name="slide_${i}_gambar" id="f-slide_${i}_gambar" value="${ui.esc(g('gambar'))}"
            placeholder="https://… atau unggah berkas">
          <label class="desain-upload" data-upload-target="f-slide_${i}_gambar">${ui.icon('upload', 14)} Unggah
            <input type="file" accept="image/*" hidden></label>
        </div>
        <span class="small" data-upload-status="f-slide_${i}_gambar"></span>`,
    'Disarankan lanskap lebar (16:9) agar tampil penuh.', 'full')}
    </div>
    <label class="fld full" style="margin-top:8px"><span class="fld-label">Keterangan</span>
      <textarea class="input" name="slide_${i}_teks" rows="2" placeholder="Teks pendek di bawah judul slide">${ui.esc(g('teks'))}</textarea></label>
  </div>`;
}

/**
 * Kartu pengaturan **Peta Cakupan Area** (halaman publik `/cakupan`).
 * Semua nilai benar-benar dipakai `lib/cakupan.js` saat merender peta.
 */
function kartuCakupan(base, v) {
  const aktif = (k, d = '1') => String(v(k, d)) === '1';
  const layer = [
    ['cakupan_layer_area', 'Area & radius cakupan', 'Lingkaran radius + penanda pusat area'],
    ['cakupan_layer_fider', 'Fider', 'Jalur kabel feeder dari OLT menuju ODC'],
    ['cakupan_layer_odc', 'ODC', 'Titik distribusi kabel'],
    ['cakupan_layer_odp', 'ODP', 'Titik distribusi terdekat ke pelanggan']
  ];
  return `<section class="card" style="margin-top:16px">
      <header class="card-head"><div><h2>${ui.icon('map', 16)} Peta Cakupan Area (website publik)</h2>
        <p>Tampilkan area, fider, ODC, dan ODP di halaman <span class="mono">/cakupan</span> — pengunjung bisa mendeteksi lokasinya sendiri untuk melihat jaringan terdekat.</p></div>
        <label class="chk"><input type="checkbox" name="cakupan_aktif" value="1"${aktif('cakupan_aktif') ? ' checked' : ''}><span>Tampilkan di website</span></label></header>
      <div class="card-body">
        <div class="form-grid cols-2">
          ${ui.fld('Judul halaman', ui.input('cakupan_judul', v('cakupan_judul', 'Peta Cakupan Area')))}
          ${ui.fld('Label menu publik', ui.input('nav_cakupan', v('nav_cakupan', 'Cakupan Area')), 'Ikut ditampilkan di navigasi & footer website.')}
          ${ui.fldRaw('Deskripsi', ui.textarea('cakupan_sub', v('cakupan_sub'), { rows: 3 }), 'Tampil di bawah judul halaman cakupan.', 'full')}
        </div>
        <div class="form-grid cols-3" style="margin-top:12px">
          ${ui.fld('Radius cakupan area (meter)', ui.input('cakupan_radius', v('cakupan_radius', '800'), { type: 'number', min: 50, max: 50000 }),
    'Lingkaran biru di sekitar titik pusat tiap area.')}
          ${ui.fld('Radius layanan untuk “jaringan terdekat” (meter)', ui.input('cakupan_cari_radius', v('cakupan_cari_radius', '3000'), { type: 'number', min: 100, max: 100000 }),
    'Lokasi di luar radius ini diberi catatan “di luar radius layanan”.')}
          ${ui.fld('Zoom awal peta', ui.input('cakupan_zoom', v('cakupan_zoom', '12'), { type: 'number', min: 3, max: 19 }),
    'Dipakai bila titik pusat diisi manual.')}
          ${ui.fldRaw('Titik pusat peta (opsional)', ui.input('cakupan_pusat', v('cakupan_pusat'), { placeholder: 'cth. -7.2175,107.9023' }),
    'Kosongkan agar peta otomatis memusat ke semua titik jaringan. Format <span class="mono">lat,lng</span>.', 'span-2')}
          ${ui.fldRaw('Tombol “Deteksi lokasi saya”', `<label class="chk"><input type="checkbox" name="cakupan_deteksi" value="1"${aktif('cakupan_deteksi') ? ' checked' : ''}><span>Aktifkan</span></label>`,
    'Meminta izin GPS browser pengunjung; dimatikan bila tidak diinginkan.')}
        </div>
        <div class="sub-box" style="margin-top:12px">
          <h4>${ui.icon('layers', 14)} Layer peta &amp; label</h4>
          <div class="toggle-grid">
            ${layer.map(([k, label, hint]) => `<label class="chk"><input type="checkbox" name="${k}" value="1"${aktif(k) ? ' checked' : ''}><span>${ui.esc(label)} <span class="small muted">— ${ui.esc(hint)}</span></span></label>`).join('')}
            <label class="chk"><input type="checkbox" name="cakupan_label" value="1"${aktif('cakupan_label') ? ' checked' : ''}><span>Label kode perangkat <span class="small muted">— tampilkan kode area/ODP di peta</span></span></label>
          </div>
        </div>
        <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
          <span>Titik diambil dari <strong>koordinat</strong> yang diisi di menu Area, Jaringan → Fider, dan ODC &amp; ODP
          (setiap form punya tombol “Lokasi saya”). Titik tanpa koordinat tidak tampil di peta, jadi isi koordinat agar cakupan terbaca.
          <a href="${base}/cakupan" target="_blank" rel="noopener">Buka halaman cakupan →</a></span></div>
      </div>
    </section>`;
}

function halamanDesain(res, opts = {}) {
  const base = res.locals.base;
  const v = (k, d = '') => getSetting(`situs.${k}`, d);
  const latar = String(v('hero_latar'));
  const pratinjau = latar || `${base}/assets/hero-default.svg`;
  const heroAktif = String(v('hero_aktif', '1')) === '1';

  const body = `
  ${opts.error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.error)}</span></div>` : ''}
  ${String(getSetting('situs.market_aktif', '1')) === '1' ? `<div class="alert info" style="margin-bottom:14px">${ui.icon('info', 17)}
    <span><strong>Tampilan website baru sedang aktif.</strong> Halaman depan memakai tampilan penyedia internet
    (banner slide show, ikon layanan cepat, seksi paket, “Cara Berlangganan”). Isi halaman itu diatur di
    <a href="${base}/admin/situs/konten">Konten Website</a>,
    <a href="${base}/admin/situs/tampilan">Tampilan Website</a>, dan
    <a href="${base}/admin/situs/halaman">Halaman Website</a> (Ritel/Bisnis/Corporate/Paket/Promo + halaman bebas).
    Pengaturan hero &amp; kartu di bawah ini dipakai oleh <strong>halaman cadangan</strong> — aktif hanya bila tampilan baru
    dimatikan dari Tampilan Website.</span></div>` : ''}
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/situs">← Kembali ke Setting Website</a>
    <div class="row" style="gap:8px">
      <a class="btn btn-ghost btn-sm" href="${base}/" target="_blank" rel="noopener">${ui.icon('eye', 15)} Lihat website</a>
      <form method="post" action="${base}/admin/situs/desain/reset" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-ghost btn-sm" data-confirm="Kembalikan seluruh desain ke bawaan?">${ui.icon('refresh', 15)} Reset desain</button>
      </form>
    </div>
  </div>

  <div class="desain-preview">
    <div class="desain-preview-img" style="background-image:url('${ui.esc(pratinjau)}')">
      <span class="desain-preview-shade"></span>
      <div class="desain-preview-copy">
        <span class="site-kicker" id="pv-kicker">${ui.esc(v('hero_kicker'))}</span>
        <h2 id="pv-judul">${ui.esc(v('hero_judul'))}</h2>
        <p id="pv-sub">${ui.esc(v('hero_sub'))}</p>
        <div class="row" style="gap:8px">
          <span class="site-btn site-btn-sm" id="pv-cta">${ui.esc(v('hero_cta_teks') || 'Tombol utama')}</span>
          <span class="site-btn-ghost site-btn-sm" id="pv-cta2">${ui.esc(v('hero_cta2_teks') || 'Tombol kedua')}</span>
        </div>
      </div>
      <span class="desain-preview-tag">Pratinjau langsung</span>
    </div>
    <p class="small muted" style="margin-top:8px">Pratinjau berubah saat Anda mengetik. Simpan untuk menerapkannya ke website publik.</p>
  </div>

  <form method="post" action="${base}/admin/situs/desain" id="form-desain">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">

    <section class="card">
      <header class="card-head"><div><h2>${ui.icon('globe', 16)} Hero / Halaman Depan</h2>
        <p>Teks besar, tombol, dan gambar latar halaman utama.</p></div>
        <label class="chk"><input type="checkbox" name="hero_aktif" value="1"${heroAktif ? ' checked' : ''}><span>Tampilkan hero</span></label></header>
      <div class="card-body">
        <div class="form-grid cols-2">
          ${ui.fldRaw('Gambar latar',
    `<div class="desain-img">
              <input class="input" name="hero_latar" id="f-hero_latar" value="${ui.esc(v('hero_latar'))}"
                placeholder="Kosongkan untuk memakai latar bawaan">
              <label class="desain-upload" data-upload-target="f-hero_latar">${ui.icon('upload', 14)} Unggah
                <input type="file" accept="image/*" hidden>
              </label>
            </div>
            <span class="small" data-upload-status="f-hero_latar"></span>`,
    'Disarankan lanskap lebar (min. 1600×900). Kosong = latar pegunungan bawaan.', 'full')}
          ${ui.fld('Warna aksen hero', `<input class="input" type="color" name="hero_warna" value="${ui.esc(v('hero_warna', '#0f766e'))}" style="height:38px;padding:3px">`,
    'Dipakai sebagai warna cahaya di atas gambar latar.')}
          ${ui.fld('Deskripsi singkat', ui.textarea('hero_sub', v('hero_sub'), { rows: 3 }), '', 'full')}
        </div>
        <div class="form-grid cols-2" style="margin-top:12px">
          ${TEKS_HERO.map(([k, label, hint]) => ui.fld(label, ui.input(k, v(k), { placeholder: hint || '' }))).join('')}
        </div>
      </div>
    </section>

    <section class="card" style="margin-top:16px">
      <header class="card-head"><div><h2>${ui.icon('blocks', 16)} Kartu Sorotan (hero kanan)</h2>
        <p>Empat kartu geser di samping judul besar.</p></div></header>
      <div class="card-body">
        ${KARTU.map(barisKartu).join('')}
        <div class="alert info">${ui.icon('info', 17)}
          <span>Kartu tanpa gambar memakai panel gradasi bawaan, jadi tampilan tetap rapi walau belum ada foto.</span></div>
      </div>
    </section>

    <section class="card" style="margin-top:16px">
      <header class="card-head"><div><h2>${ui.icon('eye', 16)} Slide Show Gambar</h2>
        <p>Deretan gambar berganti otomatis di beranda — di bawah hero, di atas daftar paket.</p></div>
        <label class="chk"><input type="checkbox" name="slide_aktif" value="1"${String(v('slide_aktif', '1')) === '1' ? ' checked' : ''}><span>Tampilkan</span></label></header>
      <div class="card-body">
        <div class="form-grid cols-3">
          ${ui.fld('Judul seksi', ui.input('slide_judul', v('slide_judul')))}
          ${ui.fld('Deskripsi seksi', ui.input('slide_sub', v('slide_sub')))}
          ${ui.fld('Jeda antar slide (detik)', ui.input('slide_interval', v('slide_interval', '5'), { type: 'number', min: 2, max: 30 }),
    '2–30 detik. Slide juga bisa digeser manual dengan tombol/&nbsp;swipe.')}
        </div>
        <div style="margin-top:12px">
          ${SLIDE.map(barisSlide).join('')}
        </div>
        <div class="alert info">${ui.icon('info', 17)}
          <span>Slide tanpa gambar &amp; judul tidak ditampilkan. Bila semua kosong, seksi slide show tidak muncul di website.</span></div>
      </div>
    </section>

    <section class="card" style="margin-top:16px">
      <header class="card-head"><div><h2>${ui.icon('file', 16)} Judul Seksi, Menu & Footer</h2>
        <p>Tulisan pada seksi paket, area, bantuan, navigasi, dan footer.</p></div></header>
      <div class="card-body">
        <div class="form-grid cols-2">
          ${TEKS_SEKSI.map(([k, label]) => ui.fld(label, ui.input(k, v(k))))}
        </div>
      </div>
    </section>

    ${kartuCakupan(base, v)}

    <div class="form-actions" style="margin-top:16px">
      <button class="btn btn-primary">${ui.icon('check', 16)} Simpan desain</button>
      <a class="btn btn-ghost" href="${base}/admin/situs">Batal</a>
    </div>
  </form>`;

  return ui.layoutAdmin(res, {
    title: 'Desain Website',
    subtitle: 'Atur gambar & tulisan halaman publik',
    body,
    script: `<script src="${base}/assets/js/desain.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/upload-gambar.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* --------------------------------------------------------------- routes */

r.get('/situs/desain', auth.guard('pengaturan'), (req, res) => {
  res.send(halamanDesain(res, { error: req.query.err || '' }));
});

r.post('/situs/desain', auth.guard('pengaturan'), (req, res) => {
  const b = req.body;
  const teks = (k, maks) => String(b[k] == null ? '' : b[k]).slice(0, maks);
  setSetting('situs.hero_aktif', b.hero_aktif === '1' ? '1' : '0');
  setSetting('situs.hero_latar', teks('hero_latar', 500).trim());
  setSetting('situs.hero_warna', /^#[0-9a-f]{6}$/i.test(String(b.hero_warna || '')) ? String(b.hero_warna) : '#0f766e');
  for (const [k] of TEKS_HERO) {
    const nilai = k === 'hero_cta_link' || k === 'hero_cta2_link' ? teks(k, 300) : teks(k, 400);
    setSetting(`situs.${k}`, nilai);
  }
  setSetting('situs.hero_sub', teks('hero_sub', 800));
  for (const [k] of TEKS_SEKSI) setSetting(`situs.${k}`, teks(k, k === 'footer_teks' || k === 'seksi_paket_sub' || k === 'seksi_bantuan_teks' ? 800 : 200));
  for (const i of KARTU) {
    setSetting(`situs.kartu_${i}_judul`, teks(`kartu_${i}_judul`, 120));
    setSetting(`situs.kartu_${i}_sub`, teks(`kartu_${i}_sub`, 160));
    setSetting(`situs.kartu_${i}_gambar`, teks(`kartu_${i}_gambar`, 500).trim());
    setSetting(`situs.kartu_${i}_link`, teks(`kartu_${i}_link`, 300).trim());
  }
  // Slide show beranda
  setSetting('situs.slide_aktif', b.slide_aktif === '1' ? '1' : '0');
  setSetting('situs.slide_interval', String(Math.min(30, Math.max(2, parseInt(b.slide_interval, 10) || 5))));
  setSetting('situs.slide_judul', teks('slide_judul', 160));
  setSetting('situs.slide_sub', teks('slide_sub', 400));
  for (const i of SLIDE) {
    setSetting(`situs.slide_${i}_gambar`, teks(`slide_${i}_gambar`, 500).trim());
    setSetting(`situs.slide_${i}_judul`, teks(`slide_${i}_judul`, 120));
    setSetting(`situs.slide_${i}_teks`, teks(`slide_${i}_teks`, 300));
    setSetting(`situs.slide_${i}_link`, teks(`slide_${i}_link`, 300).trim());
  }
  /* Peta cakupan area (halaman publik /cakupan) — nilai benar-benar dipakai
     lib/cakupan.js. Checkbox tidak dikirim browser = 0. */
  setSetting('situs.cakupan_aktif', b.cakupan_aktif === '1' ? '1' : '0');
  setSetting('situs.cakupan_judul', teks('cakupan_judul', 160));
  setSetting('situs.cakupan_sub', teks('cakupan_sub', 800));
  setSetting('situs.nav_cakupan', teks('nav_cakupan', 60));
  setSetting('situs.cakupan_radius', String(Math.min(50000, Math.max(50, parseInt(b.cakupan_radius, 10) || 800))));
  setSetting('situs.cakupan_cari_radius', String(Math.min(100000, Math.max(100, parseInt(b.cakupan_cari_radius, 10) || 3000))));
  setSetting('situs.cakupan_zoom', String(Math.min(19, Math.max(3, parseInt(b.cakupan_zoom, 10) || 12))));
  const jarak = require('../lib/jarak');
  const pusat = jarak.titik(teks('cakupan_pusat', 60));
  setSetting('situs.cakupan_pusat', pusat ? `${pusat[0]},${pusat[1]}` : '');
  for (const k of ['cakupan_label', 'cakupan_deteksi', 'cakupan_layer_area', 'cakupan_layer_fider', 'cakupan_layer_odc', 'cakupan_layer_odp']) {
    setSetting(`situs.${k}`, b[k] === '1' ? '1' : '0');
  }
  auth.audit(req, 'ubah desain website', 'settings', null, 'situs.hero/kartu/seksi/cakupan');
  auth.go(res, '/admin/situs/desain', 'Desain website disimpan.');
});

/** Reset seluruh desain ke nilai bawaan. */
r.post('/situs/desain/reset', auth.guard('pengaturan'), (req, res) => {
  const bawaan = require('../db').DEFAULT_SETTINGS || {};
  let n = 0;
  for (const k of KUNCI) {
    if (Object.prototype.hasOwnProperty.call(bawaan, k)) { setSetting(k, bawaan[k]); n++; }
  }
  auth.audit(req, 'reset desain website', 'settings', null, `${n} pengaturan`);
  auth.go(res, '/admin/situs/desain', 'Desain website dikembalikan ke bawaan.');
});

/** Unggah gambar desain (diteruskan ke media proxy; token hanya di server). */
r.post('/situs/desain/upload', auth.guard('pengaturan'), express.raw({ type: 'application/octet-stream', limit: '16mb' }), async (req, res) => {
  const nama = String(req.query.nama || 'gambar.png').slice(0, 120);
  const out = await media.unggahGambar(req.body, nama);
  auth.audit(req, 'unggah gambar desain', 'settings', null, `${nama} → ${out.ok ? 'ok' : out.message}`);
  res.status(out.ok ? 200 : 400).json(out);
});

/**
 * Endpoint unggah gambar umum (dipakai juga oleh Pengaturan → Logo Billing).
 * Body: byte mentah gambar, header X-CSRF-Token dari form.
 */
r.post('/unggah-gambar', auth.guard('pengaturan'), express.raw({ type: 'application/octet-stream', limit: '16mb' }), async (req, res) => {
  const nama = String(req.query.nama || 'gambar.png').slice(0, 120);
  const out = await media.unggahGambar(req.body, nama);
  auth.audit(req, 'unggah gambar', 'settings', null, `${nama} → ${out.ok ? 'ok' : out.message}`);
  res.status(out.ok ? 200 : 400).json(out);
});

module.exports = { r, halamanDesain, KUNCI };

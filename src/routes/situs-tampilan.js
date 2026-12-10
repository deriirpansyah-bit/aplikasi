'use strict';

/**
 * **Setting Website → Tampilan Website** (`/admin/situs/tampilan`).
 *
 * Semua TEKS & GAMBAR pada tampilan marketplace diatur di sini: bar atas,
 * tombol CTA, banner hero, judul seksi paket, catatan PPN, seksi hiburan,
 * footer, dan tombol WhatsApp mengambang. Daftar menu/channel/kota/tab/footer
 * dikelola di **Konten Website** (`/admin/situs/konten`).
 */

const express = require('express');
const { getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const konten = require('../lib/situs-konten');

const r = express.Router();

/** Daftar field: [kunci setting, label, tipe, hint, span, placeholder] */
const FIELD = [
  ['aktif', 'Tampilkan halaman gaya marketplace', 'bool', 'Nonaktifkan untuk kembali ke halaman lama (hero).'],
  ['deskripsi', 'Deskripsi meta (SEO)', 'text', 'Dipakai tag <meta name="description">.', 'full'],

  ['app_teks', 'Teks “Download Aplikasi” (bar atas)', 'text', ''],
  ['app_link', 'Tautan unduh aplikasi', 'text', 'mis. /portal/app'],
  ['bantuan_teks', 'Teks “Bantuan”', 'text', ''],
  ['bantuan_link', 'Tautan bantuan', 'text', 'mis. /lapor'],
  ['teman_teks', 'Teks “Roketin Teman”', 'text', ''],
  ['teman_link', 'Tautan Roketin Teman', 'text', 'mis. /daftar'],
  ['pesanan_teks', 'Teks “Cek Pesanan”', 'text', ''],
  ['pesanan_link', 'Tautan Cek Pesanan', 'text', 'mis. /status'],

  ['lokasi_teks', 'Teks kotak lokasi (header)', 'text', ''],
  ['lokasi_link', 'Tautan kotak lokasi', 'text', 'mis. /cakupan'],
  ['cta_teks', 'Teks tombol utama (header)', 'text', ''],
  ['cta_link', 'Tautan tombol utama', 'text', 'mis. /daftar'],
  ['id_teks', 'Teks pil “ID” (kanan atas)', 'text', 'Pil kecil di bar atas berisi tautan Portal/Cek Tagihan/Login.'],

  ['banner_aktif', 'Tampilkan banner besar (slide show) di halaman depan', 'bool', ''],
  ['banner_interval', 'Jeda antar banner (detik)', 'text', '2–30 detik. Diisi angka; kosong = 6 detik.'],
  ['banner_tinggi', 'Tinggi banner (piksel)', 'text', '220–720 piksel. Kosong = 420.'],

  ['ikon_aktif', 'Tampilkan baris ikon layanan cepat', 'bool', 'Ikon di bawah banner (Internet, Gamer, Promo, …).'],

  ['langkah_aktif', 'Tampilkan seksi “Cara Berlangganan”', 'bool', ''],
  ['langkah_judul', 'Judul seksi “Cara Berlangganan”', 'text', ''],
  ['langkah_sub', 'Deskripsi seksi “Cara Berlangganan”', 'text', ''],

  ['channel_judul', 'Judul pita channel TV', 'text', ''],
  ['channel_link_teks', 'Teks tombol “Lihat Selengkapnya”', 'text', ''],
  ['channel_link', 'Tautan tombol channel', 'text', 'mis. /halaman/channel-tv'],

  ['kota_judul', 'Judul pita “Temukan di Kota Kamu”', 'text', 'Kosongkan untuk memakai “Temukan <nama situs> di Kota Kamu”.'],
  ['kota_sub', 'Keterangan pita kota', 'textarea', ''],
  ['kota_label', 'Label pemilih kota', 'text', ''],

  ['hero_aktif', 'Tampilkan banner hero', 'bool', ''],
  ['hero_gambar', 'Gambar banner hero', 'gambar', 'Kosongkan untuk memakai judul teks besar (tanpa gambar).'],
  ['hero_judul', 'Judul hero', 'text', ''],
  ['hero_sub', 'Subjudul hero', 'text', ''],
  ['hero_cta_teks', 'Teks tombol hero', 'text', ''],
  ['hero_cta_link', 'Tautan tombol hero', 'text', ''],

  ['paket_judul', 'Judul seksi paket', 'text', ''],
  ['paket_sub', 'Subjudul seksi paket', 'text', ''],
  ['ppn_catatan', 'Catatan harga di kartu paket', 'text', 'mis. “Harga belum termasuk PPN”'],

  ['legal_judul', 'Judul accordion syarat & ketentuan', 'text', 'Butirnya dikelola di Konten Website → Butir Syarat.'],

  ['hiburan_aktif', 'Tampilkan seksi hiburan', 'bool', ''],
  ['hiburan_kicker', 'Label kecil seksi hiburan', 'text', ''],
  ['hiburan_judul', 'Judul seksi hiburan', 'text', ''],
  ['hiburan_sub', 'Subjudul seksi hiburan', 'text', ''],
  ['hiburan_harga_label', 'Label harga hiburan', 'text', ''],
  ['hiburan_harga', 'Nilai harga hiburan', 'text', ''],
  ['hiburan_cta_teks', 'Teks tombol hiburan', 'text', ''],
  ['hiburan_cta_link', 'Tautan tombol hiburan', 'text', ''],
  ['hiburan_gambar', 'Gambar seksi hiburan', 'gambar', ''],

  ['footer_deskripsi', 'Deskripsi perusahaan di footer', 'textarea', ''],
  ['app_label', 'Judul “DOWNLOAD APLIKASI” di footer', 'text', ''],
  ['appstore', 'Tautan App Store', 'text', ''],
  ['playstore', 'Tautan Google Play', 'text', ''],

  ['wa_aktif', 'Tampilkan tombol WhatsApp mengambang', 'bool', ''],
  ['wa_nomor', 'Nomor WhatsApp tombol mengambang', 'text', 'Kosongkan untuk memakai nomor telepon pada Setting Website.'],
  ['wa_teks', 'Teks tombol WhatsApp', 'text', ''],
  ['wa_label', 'Teks kecil di lencana WhatsApp', 'text', 'mis. “Klik di Sini”.'],
  ['wa_pesan', 'Pesan otomatis WhatsApp', 'text', ''],
  ['pwa', 'Aktifkan instalasi aplikasi (PWA)', 'bool', '']
];

function nilai(kunci) { return getSetting(`situs.market_${kunci}`, ''); }

function renderField(res, f) {
  const [kunci, label, tipe, hint = '', span = '', ph = ''] = f;
  const name = `market_${kunci}`;
  const val = nilai(kunci);
  if (tipe === 'bool') {
    const aktif = val === '' ? true : val === '1';
    return `<div class="fld ${span}">${ui.checkbox(name, aktif, label)}
      ${hint ? `<span class="fld-hint">${hint}</span>` : ''}</div>`;
  }
  if (tipe === 'textarea') {
    return ui.fld(label, `<textarea class="input" name="${name}" rows="3"
      placeholder="${ui.esc(ph)}">${ui.esc(val)}</textarea>`, hint, span);
  }
  if (tipe === 'gambar') {
    const id = `f-${name}`;
    return ui.fldRaw(label, `<div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <input class="input" name="${name}" id="${id}" value="${ui.esc(val)}" placeholder="https://… atau kosong"
        style="flex:1;min-width:220px">
      <label class="btn btn-ghost btn-sm" data-upload-target="${id}" style="cursor:pointer">
        ${ui.icon('upload', 14)} Unggah<input type="file" accept="image/*" hidden></label>
      ${val ? `<a class="btn btn-ghost btn-sm" href="${ui.esc(val)}" target="_blank" rel="noopener">${ui.icon('eye', 14)} Lihat</a>` : ''}
    </div>`, hint, span || 'full');
  }
  return ui.fld(label, ui.input(name, val, { placeholder: ph }), hint, span);
}

r.get('/situs/tampilan', auth.guard('pengaturan'), (req, res) => {
  const base = res.locals.base;
  const isi = FIELD.map(f => renderField(res, f)).join('');
  const ringkas = {
    menu: konten.ambil('menu').length,
    submenu: konten.ambil('submenu').length,
    topbar: konten.ambil('topbar').length,
    channel: konten.ambil('channel').length,
    kota: konten.ambil('kota').length,
    tab: konten.ambil('tab').length,
    subtab: konten.ambil('subtab').length,
    footer_link: konten.ambil('footer_link').length,
    legal: konten.ambil('legal').length,
    halaman: konten.ambil('halaman').length
  };

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  ${ui.toolbar(`<div class="row" style="gap:8px;flex-wrap:wrap">
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs/konten">${ui.icon('database', 14)} Konten Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/situs">${ui.icon('cog', 14)} Setting Website</a>
      <a class="btn btn-ghost btn-sm" href="${base}/" target="_blank" rel="noopener">${ui.icon('eye', 14)} Lihat website</a>
      <span class="spacer"></span>
      <form method="post" action="${base}/admin/situs/tampilan/reset" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-ghost btn-sm" data-confirm="Kembalikan SEMUA teks tampilan ke bawaan?">${ui.icon('refresh', 14)} Reset teks bawaan</button>
      </form>
    </div>`)}

  <div class="grid-3" style="margin-bottom:16px">
    ${ui.statCard('Menu utama', ui.num(ringkas.menu), { icon: 'menu', color: '#6366f1', foot: `${ringkas.submenu} sub-menu · ${ringkas.topbar} tab atas` })}
    ${ui.statCard('Channel TV', ui.num(ringkas.channel), { icon: 'book', color: '#0ea5e9', foot: `${ringkas.kota} kota tercover` })}
    ${ui.statCard('Tab paket', ui.num(ringkas.tab), { icon: 'layers', color: '#22c55e', foot: `${ringkas.subtab} sub-tab filter` })}
    ${ui.statCard('Tautan footer', ui.num(ringkas.footer_link), { icon: 'link', color: '#f59e0b', foot: 'dalam 4 kolom' })}
    ${ui.statCard('Butir syarat', ui.num(ringkas.legal), { icon: 'file', color: '#8b5cf6', foot: 'accordion di halaman depan' })}
    ${ui.statCard('Halaman statis', ui.num(ringkas.halaman), { icon: 'globe', color: '#14b8a6', foot: 'dibuat sendiri oleh admin' })}
  </div>

  <form method="post" action="${base}/admin/situs/tampilan" id="form-tampilan">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card" style="margin-bottom:16px"><header class="card-head">
      <div><h2>${ui.icon('flash', 16)} Tampilan Website</h2>
        <p>Semua teks & gambar halaman depan bisa diubah di sini</p></div></header>
      <div class="card-body">
        <div class="form-grid cols-2">${isi}</div>
      </div>
      <div class="card-body" style="border-top:1px solid var(--line)">
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan tampilan website</button></div>
        <p class="small muted" style="margin:8px 0 0">Untuk menambah/menghapus menu, channel, kota, tab paket, kolom footer,
          butir syarat, dan halaman baru → <a href="${base}/admin/situs/konten">Konten Website</a>.</p>
      </div></section>
  </form>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Tampilan Website',
    subtitle: 'Teks, banner & tombol halaman depan marketplace',
    body,
    script: `<script src="${base}/assets/js/upload-gambar.js?v=${res.locals.assetVersion}"></script>`
  }));
});

r.post('/situs/tampilan', auth.guard('pengaturan'), (req, res) => {
  const b = req.body || {};
  let diubah = 0;
  for (const [kunci, , tipe] of FIELD) {
    const k = `situs.market_${kunci}`;
    const name = `market_${kunci}`;
    let v;
    if (tipe === 'bool') v = b[name] === '1' || b[name] === 'on' ? '1' : '0';
    else v = String(b[name] == null ? '' : b[name]).slice(0, 4000);
    if (String(getSetting(k, '')) !== v) {
      setSetting(k, v);
      diubah++;
    }
  }
  auth.audit(req, 'ubah tampilan website', 'settings', null, `${diubah} pengaturan`);
  auth.go(res, '/admin/situs/tampilan', `Tampilan website disimpan (${diubah} perubahan).`);
});

/** Reset hanya teks tampilan market ke bawaan (DEFAULT_SETTINGS). */
r.post('/situs/tampilan/reset', auth.guard('pengaturan'), (req, res) => {
  const { DEFAULT_SETTINGS } = require('../db');
  let n = 0;
  for (const [kunci, , tipe] of FIELD) {
    const k = `situs.market_${kunci}`;
    if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) {
      setSetting(k, DEFAULT_SETTINGS[k]);
      n++;
    } else if (tipe === 'bool') {
      setSetting(k, '1');
      n++;
    } else {
      setSetting(k, '');
      n++;
    }
  }
  auth.audit(req, 'reset tampilan website', 'settings', null, `${n} pengaturan`);
  auth.go(res, '/admin/situs/tampilan', 'Teks tampilan dikembalikan ke bawaan.');
});

module.exports = { r, FIELD };

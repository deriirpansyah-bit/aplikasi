'use strict';

/**
 * **CMS ringan halaman publik** (`/admin/situs/cms`).
 *
 * Tujuan: admin bisa mengubah **teks & gambar** halaman publik (cek tagihan,
 * daftar pasang baru, lapor gangguan, status gangguan, cakupan area, portal
 * pelanggan, invoice) **tanpa menyentuh kode**. Satu sumber data: tabel
 * `settings` dengan kunci `cms.<halaman>.<bidang>`.
 *
 * Aturan penting:
 * - `kunci` sebuah bidang boleh menunjuk setting yang **sudah ada** (mis.
 *   `lapor.judul`, `portal.judul`) agar tidak ada dua sumber untuk teks yang
 *   sama — halaman Pengaturan dan CMS menulis kunci yang sama.
 * - `warisan` (opsional) = kunci setting lama yang dibaca bila kunci CMS masih
 *   kosong. Dipakai untuk teks yang dulu diambil dari setting lain sehingga
 *   nilai yang sudah diubah admin tidak hilang.
 * - Nilai kosong = **pakai `bawaan`** (default teks di kode). Jadi "Reset ke
 *   bawaan" cukup mengosongkan kuncinya.
 * - Berkas ini **tidak boleh** me-require `../db` di level modul (db.js
 *   me-require berkas ini untuk mengumpulkan `DEFAULT_SETTINGS` → circular).
 *   Akses database selalu lazy di dalam fungsi.
 */

let _m = null;
function mod() {
  if (!_m) _m = require('../db');
  return _m;
}
function bacaSetting(kunci, cadangan = '') {
  try { return String(mod().getSetting(kunci, cadangan) || ''); } catch (e) { return cadangan; }
}
function tulisSetting(kunci, nilai) {
  mod().setSetting(kunci, nilai == null ? '' : String(nilai));
}

const TIPE = [
  ['teks', 'Teks satu baris'],
  ['panjang', 'Teks beberapa baris'],
  ['gambar', 'Gambar'],
  ['pilihan', 'Pilihan']
];

/**
 * Katalog halaman publik yang bisa diedit.
 * `path` = alamat publik (untuk tombol “Buka halaman”).
 */
const HALAMAN = [
  {
    kode: 'cek',
    nama: 'Cek Tagihan',
    path: '/cek',
    ikon: 'search',
    ket: 'Halaman yang dibuka pelanggan untuk melihat tagihan & status layanannya.',
    bidang: [
      { id: 'judul', kunci: 'cms.cek.judul', label: 'Judul halaman', tipe: 'teks', bawaan: 'Cek Tagihan & Status Layanan', span: 'full' },
      {
        id: 'deskripsi', kunci: 'cms.cek.deskripsi', warisan: 'situs.portal_pesan', label: 'Keterangan di bawah judul',
        tipe: 'panjang', bawaan: 'Masukkan kode layanan atau nomor pelanggan untuk melihat tagihan.'
      },
      { id: 'gambar', kunci: 'cms.cek.gambar', label: 'Gambar header (opsional)', tipe: 'gambar', bawaan: '', hint: 'Tampil di atas kotak pencarian. Boleh URL atau unggah berkas.' },
      { id: 'placeholder', kunci: 'cms.cek.placeholder', label: 'Teks contoh di kotak pencarian', tipe: 'teks', bawaan: 'cth. BC-2025-000001 atau kode layanan' },
      { id: 'tombol', kunci: 'cms.cek.tombol', label: 'Label tombol cari', tipe: 'teks', bawaan: 'Cek' },
      { id: 'kosong_judul', kunci: 'cms.cek.kosong_judul', label: 'Judul saat kode tidak ditemukan', tipe: 'teks', bawaan: 'Tidak ditemukan' },
      {
        id: 'kosong_pesan', kunci: 'cms.cek.kosong_pesan', label: 'Pesan saat kode tidak ditemukan',
        tipe: 'panjang', bawaan: 'Hubungi layanan pelanggan bila kode Anda berbeda.'
      }
    ]
  },
  {
    kode: 'daftar',
    nama: 'Daftar Pasang Baru',
    path: '/daftar',
    ikon: 'userPlus',
    ket: 'Formulir pendaftaran pemasangan baru dari website.',
    bidang: [
      { id: 'judul', kunci: 'cms.daftar.judul', label: 'Judul halaman', tipe: 'teks', bawaan: 'Daftar Pemasangan Baru', span: 'full' },
      {
        id: 'deskripsi', kunci: 'cms.daftar.deskripsi', label: 'Keterangan di bawah judul', tipe: 'panjang',
        bawaan: 'Isi data di bawah, bagikan titik lokasi pemasangan, lalu kirim. Tim kami akan menghubungi Anda untuk verifikasi dan penjadwalan pemasangan.'
      },
      { id: 'gambar', kunci: 'cms.daftar.gambar', label: 'Gambar header (opsional)', tipe: 'gambar', bawaan: '', hint: 'Boleh URL atau unggah berkas.' },
      { id: 'tombol', kunci: 'cms.daftar.tombol', label: 'Label tombol kirim', tipe: 'teks', bawaan: 'Kirim pendaftaran' }
    ]
  },
  {
    kode: 'lapor',
    nama: 'Lapor Gangguan',
    path: '/lapor',
    ikon: 'tools',
    ket: 'Formulir laporan gangguan dari pelanggan.',
    bidang: [
      { id: 'judul', kunci: 'lapor.judul', label: 'Judul halaman', tipe: 'teks', bawaan: 'Lapor Gangguan', span: 'full' },
      { id: 'pesan', kunci: 'lapor.pesan', label: 'Keterangan di bawah judul', tipe: 'panjang', bawaan: 'Sampaikan gangguan layanan Anda.' },
      { id: 'aktif', kunci: 'lapor.aktif', label: 'Formulir laporan', tipe: 'pilihan', opsi: [['1', 'Aktif — pelanggan bisa mengirim laporan'], ['0', 'Nonaktif — tampilkan pesan agar menghubungi layanan pelanggan']], bawaan: '1' },
      { id: 'tombol', kunci: 'cms.lapor.tombol', label: 'Label tombol kirim', tipe: 'teks', bawaan: 'Kirim laporan gangguan' },
      { id: 'gambar', kunci: 'cms.lapor.gambar', label: 'Gambar header (opsional)', tipe: 'gambar', bawaan: '', hint: 'Boleh URL atau unggah berkas.' }
    ]
  },
  {
    kode: 'status',
    nama: 'Status Gangguan',
    path: '/status',
    ikon: 'signal',
    ket: 'Daftar gangguan yang sedang ditangani + pencarian status per nomor layanan.',
    bidang: [
      { id: 'judul', kunci: 'cms.status.judul', label: 'Judul halaman', tipe: 'teks', bawaan: 'Status Gangguan Jaringan', span: 'full' },
      { id: 'sub', kunci: 'cms.status.sub', label: 'Keterangan di bawah judul', tipe: 'teks', bawaan: 'Gangguan yang sedang ditangani tim teknis' },
      { id: 'placeholder', kunci: 'cms.status.placeholder', label: 'Teks contoh kotak pencarian', tipe: 'teks', bawaan: 'Masukkan no. layanan / kode pelanggan / no. HP' },
      { id: 'tombol', kunci: 'cms.status.tombol', label: 'Label tombol', tipe: 'teks', bawaan: 'Lihat detail tiket' }
    ]
  },
  {
    kode: 'cakupan',
    nama: 'Cakupan Area',
    path: '/cakupan',
    ikon: 'map',
    ket: 'Peta cakupan jaringan + pencarian jaringan terdekat.',
    bidang: [
      { id: 'judul', kunci: 'situs.cakupan_judul', label: 'Judul halaman', tipe: 'teks', bawaan: 'Peta Cakupan Area', span: 'full' },
      {
        id: 'sub', kunci: 'situs.cakupan_sub', label: 'Keterangan di bawah judul', tipe: 'panjang',
        bawaan: 'Lihat titik area, fider, ODC, dan ODP kami di peta. Gunakan “Deteksi lokasi saya” untuk mengetahui jaringan terdekat dari lokasi Anda.'
      },
      { id: 'judul_terdekat', kunci: 'cms.cakupan.judul_terdekat', label: 'Judul panel “jaringan terdekat”', tipe: 'teks', bawaan: 'Jaringan Terdekat' },
      { id: 'judul_layer', kunci: 'cms.cakupan.judul_layer', label: 'Judul panel “layer peta”', tipe: 'teks', bawaan: 'Layer Peta' },
      { id: 'gambar', kunci: 'cms.cakupan.gambar', label: 'Gambar header (opsional)', tipe: 'gambar', bawaan: '', hint: 'Boleh URL atau unggah berkas.' }
    ]
  },
  {
    kode: 'portal',
    nama: 'Portal Pelanggan (login)',
    path: '/portal',
    ikon: 'lock',
    ket: 'Halaman masuk portal pelanggan.',
    bidang: [
      { id: 'judul', kunci: 'portal.judul', label: 'Judul', tipe: 'teks', bawaan: 'Portal Pelanggan', span: 'full' },
      { id: 'pesan', kunci: 'portal.pesan', label: 'Keterangan di bawah judul', tipe: 'panjang', bawaan: 'Masuk dengan akun portal Anda.' },
      { id: 'gambar', kunci: 'cms.portal.gambar', label: 'Gambar di atas form (opsional)', tipe: 'gambar', bawaan: '', hint: 'Bila kosong, dipakai logo billing.' },
      { id: 'tombol', kunci: 'cms.portal.tombol', label: 'Label tombol masuk', tipe: 'teks', bawaan: 'Masuk portal' }
    ]
  },
  {
    kode: 'invoice',
    nama: 'Invoice Publik',
    path: '/cek',
    ikon: 'wallet',
    ket: 'Halaman invoice & pembayaran online yang dibuka pelanggan dari tautan tagihan.',
    bidang: [
      { id: 'judul', kunci: 'cms.invoice.judul', label: 'Judul dokumen invoice', tipe: 'teks', bawaan: 'INVOICE' },
      {
        id: 'catatan', kunci: 'cms.invoice.catatan', label: 'Catatan di bawah invoice',
        tipe: 'panjang', bawaan: '', hint: 'Mis. “Bukti transfer dikirim ke WhatsApp layanan pelanggan.” Kosong = tidak ditampilkan.'
      }
    ]
  }
];

const SEMUA_BIDANG = HALAMAN.flatMap(h => h.bidang.map(f => ({ ...f, halaman: h.kode })));

function cariHalaman(kode) {
  return HALAMAN.find(h => h.kode === String(kode || '')) || null;
}
function cariBidang(kode, id) {
  const h = cariHalaman(kode);
  if (!h) return null;
  return h.bidang.find(f => f.id === String(id || '')) || null;
}

/** Nilai mentah tersimpan (untuk isian form). Kosong = belum pernah diubah. */
function nilai(f) {
  if (!f) return '';
  return bacaSetting(f.kunci, '');
}

/**
 * Nilai efektif untuk **dirender** ke halaman publik:
 * setting CMS → setting warisan (bila ada) → `bawaan`.
 */
function efektif(f, cadangan) {
  if (!f) return cadangan == null ? '' : String(cadangan);
  const v = bacaSetting(f.kunci, '');
  if (v) return v;
  if (f.warisan) {
    const w = bacaSetting(f.warisan, '');
    if (w) return w;
  }
  if (f.bawaan) return f.bawaan;
  return cadangan == null ? '' : String(cadangan);
}

/** `cms.teks('cek', 'judul')` — dipakai halaman publik. */
function teks(kode, id, cadangan) {
  return efektif(cariBidang(kode, id), cadangan);
}

/**
 * URL gambar untuk `<img src>`/latar: nilai apa adanya bila sudah absolut
 * (http/https/media), path lokal diberi prefix base, kosong = '' (tidak dirender).
 */
function gambar(kode, id, base = '') {
  const v = String(teks(kode, id, '') || '').trim();
  if (!v) return '';
  if (/^(https?:)?\/\//i.test(v) || /^data:image\//i.test(v)) return v;
  if (v.startsWith('/')) return `${base || ''}${v}`;
  return `${base || ''}/${v}`;
}

/** Apakah sebuah bidang sudah diubah dari bawaan (untuk badge di admin). */
function diubah(f) {
  const v = bacaSetting(f.kunci, '');
  return !!v && String(v) !== String(f.bawaan == null ? '' : f.bawaan);
}

/** Ringkasan per halaman: { total, diubah, bidang: [id...] }. */
function ringkas() {
  const out = {};
  for (const h of HALAMAN) {
    const ubah = h.bidang.filter(diubah);
    out[h.kode] = { total: h.bidang.length, diubah: ubah.length, bidang: ubah.map(f => f.id) };
  }
  return out;
}

/**
 * Simpan bidang satu halaman dari body form.
 * Hanya bidang yang dikenal & dikirim yang ditulis (semantik “tidak dikirim =
 * biarkan”), kecuali `pilihan`/apa pun yang memang selalu dikirim form.
 */
function simpan(kode, body) {
  const h = cariHalaman(kode);
  if (!h) return { ok: false, message: 'Halaman tidak dikenal.' };
  let n = 0;
  for (const f of h.bidang) {
    const nama = `${h.kode}__${f.id}`;
    if (!Object.prototype.hasOwnProperty.call(body || {}, nama)) continue;
    const v = String(body[nama] == null ? '' : body[nama]).trim();
    /* Gambar: kosongkan bila bukan URL/data yang wajar (cegah teks sampah). */
    if (f.tipe === 'gambar' && v && !/^(https?:)?\/\//i.test(v) && !/^data:image\//i.test(v) && !v.startsWith('/')) {
      continue;
    }
    tulisSetting(f.kunci, v);
    n++;
  }
  return { ok: true, message: `${n} isian halaman “${h.nama}” disimpan.`, ditulis: n };
}

/** Kosongkan semua bidang satu halaman (= kembali ke teks/gambar bawaan). */
function reset(kode) {
  const h = cariHalaman(kode);
  if (!h) return { ok: false, message: 'Halaman tidak dikenal.' };
  for (const f of h.bidang) tulisSetting(f.kunci, '');
  return { ok: true, message: `Halaman “${h.nama}” dikembalikan ke tampilan bawaan.` };
}

/** Default semua kunci CMS (dipakai db.js agar kunci ikut ter-seed di DB lama). */
function defaultSettings() {
  const out = {};
  for (const f of SEMUA_BIDANG) out[f.kunci] = f.bawaan == null ? '' : String(f.bawaan);
  return out;
}

module.exports = {
  HALAMAN, TIPE, SEMUA_BIDANG,
  cariHalaman, cariBidang, nilai, efektif, teks, gambar,
  diubah, ringkas, simpan, reset, defaultSettings
};

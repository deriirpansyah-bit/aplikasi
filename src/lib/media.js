'use strict';

/**
 * Unggah gambar lewat media proxy platform.
 *
 * Token media (`APP_MEDIA_TOKEN`) hanya dibaca di server dan tidak pernah
 * dikirim ke browser. Dipakai halaman Setting → Desain Website (hero, kartu,
 * slide show) dan Pengaturan → Logo Billing.
 */

const { request, errorMessage } = require('./http');

const EKSTENSI = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'];
const MAKS_BYTE = 15 * 1024 * 1024;

/** Alamat media proxy platform. Bisa diarahkan lewat env khusus pengujian. */
function mediaBase() {
  return String(process.env.APP_MEDIA_BASE || 'http://127.0.0.1:4310').replace(/\/+$/, '');
}

/**
 * @param {Buffer} buffer isi berkas
 * @param {string} namaAsli nama berkas asli (dipakai untuk ekstensi & nama di CDN)
 * @returns {Promise<{ok:boolean, url?:string, message?:string}>}
 */
async function unggahGambar(buffer, namaAsli) {
  const token = String(process.env.APP_MEDIA_TOKEN || '').trim();
  if (!token) {
    return {
      ok: false,
      message: 'Unggah gambar hanya aktif pada aplikasi yang sudah dipublikasikan (token media belum tersedia di server ini). '
        + 'Sementara, tempel URL gambar (https://…) pada kolom di samping.'
    };
  }
  const ekstensi = (String(namaAsli).match(/\.([a-z0-9]+)$/i) || [])[1] || '';
  if (!EKSTENSI.includes(String(ekstensi).toLowerCase())) {
    return { ok: false, message: `Format .${ekstensi || '?'} tidak didukung. Gunakan jpg, png, webp, gif, atau svg.` };
  }
  if (!buffer || !buffer.length) return { ok: false, message: 'Berkas kosong.' };
  if (buffer.length > MAKS_BYTE) return { ok: false, message: 'Ukuran gambar melebihi 15 MB.' };
  const nama = encodeURIComponent(String(namaAsli).slice(0, 120) || `gambar.${ekstensi}`);
  const res = await request(`${mediaBase()}/api/app-media/upload?filename=${nama}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-App-Media-Token': token },
    body: buffer,
    timeout: 60000
  });
  const data = res.data || {};
  if (!res.ok || !data.url) {
    return { ok: false, message: errorMessage(res, 'Gagal mengunggah gambar ke media penyimpanan') };
  }
  return { ok: true, url: data.url };
}

module.exports = { unggahGambar, EKSTENSI, MAKS_BYTE, mediaBase };

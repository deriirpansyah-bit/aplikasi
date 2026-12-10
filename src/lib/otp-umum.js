'use strict';

/**
 * Helper bersama untuk kode OTP (dipakai portal pelanggan & panel admin).
 *
 * Semua fungsi murni: tidak menyentuh DB, tidak mengirim apa pun. Yang menyentuh
 * DB/pengiriman adalah `lib/portal-otp.js` (pelanggan) dan `lib/admin-otp.js` (panel).
 *
 * Aturan keamanan yang dijaga di sini:
 *  - kode hanya disimpan sebagai hash sha256(kode|token) — kode asli tidak pernah di DB;
 *  - tujuan kirim selalu disensor sebelum ditampilkan di halaman;
 *  - perbandingan nomor telepon menormalkan 0/62/+62/spasi.
 */

const crypto = require('crypto');

const KANAL = {
  keduanya: 'WhatsApp + Email',
  whatsapp: 'WhatsApp saja',
  email: 'Email saja'
};

function keAngka(v, fallback) {
  const n = parseInt(String(v == null ? '' : v), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Normalisasi nomor telepon Indonesia: 0… / 62… / +62… → 62…. */
function nomorBersih(v) {
  let n = String(v == null ? '' : v).replace(/[^\d]/g, '');
  if (!n) return '';
  if (n.startsWith('0')) n = '62' + n.slice(1);
  if (n.startsWith('620')) n = '62' + n.slice(3);
  return n;
}

function nomorSama(a, b) {
  const na = nomorBersih(a);
  const nb = nomorBersih(b);
  return !!na && na === nb;
}

/** Sensor tujuan supaya halaman tetap ramah tapi tidak membocorkan data penuh. */
function sensor(nilai, jenis) {
  const v = String(nilai || '');
  if (!v) return '';
  if (jenis === 'email') {
    const [user, domain] = v.split('@');
    if (!domain) return v.slice(0, 2) + '***';
    return `${user.slice(0, 2)}${'*'.repeat(Math.max(1, user.length - 2))}@${domain}`;
  }
  const digit = v.replace(/[^\d]/g, '');
  if (digit.length <= 6) return v;
  return `${digit.slice(0, 4)}${'*'.repeat(Math.max(2, digit.length - 7))}${digit.slice(-3)}`;
}

function hashKode(kode, token) {
  return crypto.createHash('sha256').update(`${String(kode)}|${String(token)}`).digest('hex');
}

/** Kode 6 digit (crypto.randomInt, bukan Math.random). */
function kodeAcak() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function tokenAcak() {
  return crypto.randomBytes(20).toString('hex');
}

/** Validasi kata sandi baru: minimal 6 karakter & konfirmasi sama. */
function cekSandiBaru(sandi, sandiUlang) {
  if (String(sandi || '').length < 6) return { ok: false, message: 'Kata sandi baru minimal 6 karakter.' };
  if (String(sandi) !== String(sandiUlang)) return { ok: false, message: 'Konfirmasi kata sandi tidak sama.' };
  return { ok: true };
}

/** Kanal mana yang dipakai untuk mengirim (berdasarkan ketersediaan tujuan). */
function kanalDipakai(kanal, t) {
  const mauWa = (kanal === 'keduanya' || kanal === 'whatsapp') && !!t.wa;
  const mauEmail = (kanal === 'keduanya' || kanal === 'email') && !!t.email;
  return { mauWa, mauEmail };
}

/** Pesan penolakan yang jujur saat tidak ada tujuan yang tersedia. */
function pesanTanpaTujuan(kanal, judul) {
  if (kanal === 'email') return `${judul} ini belum punya alamat email dan pengiriman OTP disetel hanya lewat email.`;
  if (kanal === 'whatsapp') return `${judul} ini belum punya nomor WhatsApp dan pengiriman OTP disetel hanya lewat WhatsApp.`;
  return `${judul} ini belum punya nomor WhatsApp maupun email.`;
}

module.exports = {
  KANAL, keAngka, nomorBersih, nomorSama, sensor, hashKode, kodeAcak, tokenAcak,
  cekSandiBaru, kanalDipakai, pesanTanpaTujuan
};

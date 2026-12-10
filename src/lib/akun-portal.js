'use strict';

/**
 * Akun user portal pelanggan.
 *
 * Satu pelanggan boleh punya lebih dari satu akun (mis. pasangan/keluarga),
 * tetapi satu username unik untuk seluruh aplikasi. Akun dipakai untuk masuk
 * ke portal pelanggan (`/portal`) dan melihat tagihan/layanan/perangkat.
 *
 * Aturan penting saat pelanggan dihapus (lihat lib/hapus-pelanggan.js):
 *   akun TIDAK dihapus — hanya dinonaktifkan (`aktif = 0`) dan dilepas dari
 *   pelanggan (`pelanggan_id = NULL`) supaya jejak siapa pernah punya akun
 *   tetap ada dan username tidak bisa dipakai ulang tanpa sepengetahuan admin.
 */

const crypto = require('crypto');
const { db, nowISO, hashPassword, verifyPassword } = require('../db');

const SESI_MS = 1000 * 60 * 60 * 8;

function norm(v) { return String(v == null ? '' : v).trim(); }

function acak(huruf = 12) {
  return crypto.randomBytes(24).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, huruf);
}

/** Username saran dari kode pelanggan / telepon, dijamin belum dipakai. */
function saranUsername(pelanggan) {
  const dasar = norm(pelanggan && (pelanggan.kode || pelanggan.telepon))
    .toLowerCase().replace(/[^a-z0-9]/g, '') || 'pelanggan';
  let calon = dasar.slice(0, 20);
  let i = 1;
  while (db.prepare('SELECT id FROM pelanggan_akun WHERE LOWER(username) = LOWER(?)').get(calon)) {
    calon = `${dasar.slice(0, 18)}${i++}`;
  }
  return calon;
}

function akunPelanggan(pelangganId) {
  return db.prepare('SELECT * FROM pelanggan_akun WHERE pelanggan_id = ? ORDER BY aktif DESC, id').all(pelangganId);
}

function akunAktif(pelangganId) {
  return db.prepare('SELECT * FROM pelanggan_akun WHERE pelanggan_id = ? AND aktif = 1 ORDER BY id').all(pelangganId);
}

const JUDUL_LABEL = {
  hub: 'Suami/Istri', anak: 'Anak', keluarga: 'Keluarga', kantor: 'Kantor', lain: 'Lainnya'
};

function buat({ pelangganId, username, password, nama, telepon, email, catatan, judul }) {
  const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId);
  if (!pelanggan) return { ok: false, message: 'Pelanggan tidak ditemukan.' };
  let user = norm(username) || saranUsername(pelanggan);
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(user)) {
    return { ok: false, message: 'Username 3–32 karakter: huruf, angka, titik, garis bawah, atau tanda hubung.' };
  }
  if (db.prepare('SELECT id FROM pelanggan_akun WHERE LOWER(username) = LOWER(?)').get(user)) {
    return { ok: false, message: `Username "${user}" sudah dipakai akun lain.` };
  }
  const sandi = norm(password) || acak(8);
  if (sandi.length < 6) return { ok: false, message: 'Kata sandi minimal 6 karakter.' };
  const out = db.prepare(`INSERT INTO pelanggan_akun
    (pelanggan_id, username, password, nama, telepon, email, aktif, catatan, created_at)
    VALUES (?,?,?,?,?,?,1,?,?)`).run(
    pelangganId, user, hashPassword(sandi), norm(nama) || pelanggan.nama,
    norm(telepon) || pelanggan.telepon || '', norm(email) || pelanggan.email || '',
    [JUDUL_LABEL[judul] ? `Akun ${JUDUL_LABEL[judul]}` : '', norm(catatan)].filter(Boolean).join(' · '),
    nowISO());
  return { ok: true, id: out.lastInsertRowid, username: user, password: sandi, message: `Akun portal ${user} dibuat.` };
}

function resetPassword(akunId, passwordBaru) {
  const akun = db.prepare('SELECT * FROM pelanggan_akun WHERE id = ?').get(akunId);
  if (!akun) return { ok: false, message: 'Akun tidak ditemukan.' };
  const sandi = norm(passwordBaru) || acak(8);
  if (sandi.length < 6) return { ok: false, message: 'Kata sandi minimal 6 karakter.' };
  db.prepare('UPDATE pelanggan_akun SET password = ?, updated_at = ? WHERE id = ?')
    .run(hashPassword(sandi), nowISO(), akunId);
  db.prepare('DELETE FROM portal_sesi WHERE akun_id = ?').run(akunId);
  kabariResetPassword(akun.pelanggan_id, akun.username);
  return { ok: true, username: akun.username, password: sandi, message: `Kata sandi ${akun.username} diperbarui.` };
}

function setAktif(akunId, aktif) {
  const akun = db.prepare('SELECT * FROM pelanggan_akun WHERE id = ?').get(akunId);
  if (!akun) return { ok: false, message: 'Akun tidak ditemukan.' };
  db.prepare('UPDATE pelanggan_akun SET aktif = ?, updated_at = ? WHERE id = ?')
    .run(aktif ? 1 : 0, nowISO(), akunId);
  if (!aktif) db.prepare('DELETE FROM portal_sesi WHERE akun_id = ?').run(akunId);
  return { ok: true, message: `Akun ${akun.username} ${aktif ? 'diaktifkan' : 'dinonaktifkan'}.` };
}

/**
 * Lepas akun dari pelanggan (pelanggan_id NULL) tanpa menghapus baris.
 * Dipakai saat pelanggan dihapus dan juga oleh admin dari panel akun portal.
 */
function lepas(akunId, alasan) {
  const akun = db.prepare('SELECT * FROM pelanggan_akun WHERE id = ?').get(akunId);
  if (!akun) return { ok: false, message: 'Akun tidak ditemukan.' };
  db.prepare('UPDATE pelanggan_akun SET pelanggan_id = NULL, aktif = 0, updated_at = ?, catatan = ? WHERE id = ?')
    .run(nowISO(), [norm(akun.catatan), norm(alasan)].filter(Boolean).join(' · '), akunId);
  db.prepare('DELETE FROM portal_sesi WHERE akun_id = ?').run(akunId);
  return { ok: true, message: `Akun ${akun.username} dilepas dari pelanggan dan dinonaktifkan.` };
}

/* ------------------------------------------- akun pengguna (role pelanggan)
 *
 * Sejak form Pelanggan Baru punya field “Akun Login Pelanggan”, akun pelanggan
 * disimpan sebagai baris tabel `users` dengan role `pelanggan` + `pelanggan_id`
 * (tertaut ke pelanggan). Baris pengguna inilah yang tampil di menu Pengguna,
 * jadi admin bisa mengedit/reset sandi di satu tempat.
 *
 * Login portal menerima DUA jenis akun:
 *   • `pelanggan_akun` (dibuat manual dari panel “Akun User Portal”), dan
 *   • `users` role `pelanggan` (dibuat otomatis dari form Pelanggan Baru).
 * Sesi portal membedakan keduanya lewat kolom `portal_sesi.jenis`.
 */

const ROLE_PELANGGAN = 'pelanggan';

/** Akun pengguna aplikasi (role `pelanggan`) milik satu pelanggan. */
function akunPengguna(pelangganId) {
  return db.prepare("SELECT * FROM users WHERE pelanggan_id = ? AND role = ? ORDER BY id")
    .all(pelangganId, ROLE_PELANGGAN);
}

/** Username akun pelanggan yang dijamin belum dipakai (users maupun pelanggan_akun). */
function saranUsernamePengguna(pelanggan) {
  const dasar = norm(pelanggan && (pelanggan.kode || pelanggan.telepon))
    .toLowerCase().replace(/[^a-z0-9]/g, '') || 'pelanggan';
  let calon = dasar.slice(0, 20);
  let i = 1;
  const dipakai = (u) => !!db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(u)
    || !!db.prepare('SELECT id FROM pelanggan_akun WHERE LOWER(username) = LOWER(?)').get(u);
  while (dipakai(calon)) calon = `${dasar.slice(0, 18)}${i++}`;
  return calon;
}

/**
 * Buat akun pengguna aplikasi (role `pelanggan`) untuk satu pelanggan.
 * Password WAJIB diisi manual oleh admin (tidak dibuat otomatis) karena akun
 * ini dipakai pelanggan untuk masuk ke Portal Pelanggan.
 */
function buatAkunPengguna(data = {}) {
  const pelangganId = Number(data.pelangganId || 0);
  const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId);
  if (!pelanggan) return { ok: false, message: 'Pelanggan tidak ditemukan.' };
  const user = norm(data.username) || saranUsernamePengguna(pelanggan);
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(user)) {
    return { ok: false, message: 'Username akun pelanggan 3–32 karakter: huruf, angka, titik, garis bawah, atau tanda hubung.' };
  }
  if (db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(user)) {
    return { ok: false, message: `Username "${user}" sudah dipakai akun pengguna lain. Gunakan username lain.` };
  }
  if (db.prepare('SELECT id FROM pelanggan_akun WHERE LOWER(username) = LOWER(?)').get(user)) {
    return { ok: false, message: `Username "${user}" sudah dipakai akun portal lain. Gunakan username lain.` };
  }
  const sandi = norm(data.password);
  if (sandi.length < 6) return { ok: false, message: 'Kata sandi akun pelanggan minimal 6 karakter.' };
  const info = db.prepare(`INSERT INTO users (nama, username, pass_hash, role, email, telepon, jabatan, aktif,
      punya_akun, pelanggan_id, created_at)
    VALUES (?,?,?,?,?,?,?,1,1,?,?)`).run(
    norm(data.nama) || pelanggan.nama, user, hashPassword(sandi), ROLE_PELANGGAN,
    norm(data.email) || pelanggan.email || '', norm(data.telepon) || pelanggan.telepon || '',
    'Pelanggan', pelangganId, nowISO());
  return {
    ok: true, id: info.lastInsertRowid, username: user,
    message: `Akun pengguna ${user} (role Pelanggan) dibuat — pelanggan bisa masuk di Portal Pelanggan.`
  };
}

/**
 * Kabari pelanggan lewat WhatsApp bahwa kata sandinya baru direset
 * (permintaan #14). Dipanggil semua jalur reset (panel admin, karyawan/pengguna,
 * portal). Kegagalan kirim TIDAK membatalkan reset.
 */
function kabariResetPassword(pelangganId, username) {
  if (!pelangganId) return;
  try {
    const notif = require('./notif');
    Promise.resolve(notif.eventResetPassword({
      pelangganId, username, ref: `reset-password-${pelangganId}-${Date.now()}`
    })).catch(() => {});
  } catch (e) { /* notifikasi opsional */ }
}

/** Reset kata sandi akun pelanggan (role `pelanggan`). */
function resetPasswordPengguna(userId, passwordBaru) {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = ?").get(Number(userId) || 0, ROLE_PELANGGAN);
  if (!u) return { ok: false, message: 'Akun pelanggan tidak ditemukan.' };
  const sandi = norm(passwordBaru);
  if (sandi.length < 6) return { ok: false, message: 'Kata sandi minimal 6 karakter.' };
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(hashPassword(sandi), u.id);
  db.prepare("DELETE FROM portal_sesi WHERE jenis = 'user' AND akun_id = ?").run(u.id);
  kabariResetPassword(u.pelanggan_id, u.username);
  return { ok: true, username: u.username, message: `Kata sandi akun pelanggan ${u.username} diperbarui.` };
}

/** Aktifkan / nonaktifkan akun pelanggan (sesi portal ikut dihapus). */
function setAktifPengguna(userId, aktif) {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = ?").get(Number(userId) || 0, ROLE_PELANGGAN);
  if (!u) return { ok: false, message: 'Akun pelanggan tidak ditemukan.' };
  db.prepare('UPDATE users SET aktif = ? WHERE id = ?').run(aktif ? 1 : 0, u.id);
  if (!aktif) db.prepare("DELETE FROM portal_sesi WHERE jenis = 'user' AND akun_id = ?").run(u.id);
  return { ok: true, message: `Akun pelanggan ${u.username} ${aktif ? 'diaktifkan' : 'dinonaktifkan'}.` };
}

/** Nonaktifkan + lepas SEMUA akun pengguna milik pelanggan (dipakai saat hapus pelanggan). */
function lepasSemuaPengguna(pelangganId) {
  const daftar = akunPengguna(pelangganId);
  for (const u of daftar) {
    db.prepare('UPDATE users SET aktif = 0, pelanggan_id = NULL WHERE id = ?').run(u.id);
    db.prepare("DELETE FROM portal_sesi WHERE jenis = 'user' AND akun_id = ?").run(u.id);
  }
  return daftar;
}

/** Nonaktifkan + lepas SEMUA akun milik pelanggan (dipakai saat hapus pelanggan). */
function lepasSemua(pelangganId, alasan) {
  const daftar = db.prepare('SELECT * FROM pelanggan_akun WHERE pelanggan_id = ?').all(pelangganId);
  for (const akun of daftar) lepas(akun.id, alasan);
  return daftar;
}

/* --------------------------------------------------------------- login */

/**
 * Verifikasi login portal. Menerima:
 *   1. akun `pelanggan_akun` (cara lama, dibuat dari panel Akun User Portal), dan
 *   2. akun `users` dengan role `pelanggan` yang tertaut ke pelanggan
 *      (dibuat otomatis dari form Pelanggan Baru).
 */
function cekLogin(username, password) {
  const akun = db.prepare('SELECT * FROM pelanggan_akun WHERE LOWER(username) = LOWER(?)').get(norm(username));
  if (akun) {
    if (!akun.aktif) return { ok: false, message: 'Akun portal ini nonaktif. Hubungi layanan pelanggan.' };
    if (!verifyPassword(norm(password), akun.password)) return { ok: false, message: 'Username atau kata sandi salah.' };
    if (!akun.pelanggan_id) return { ok: false, message: 'Akun ini sudah tidak terhubung ke pelanggan.' };
    const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(akun.pelanggan_id);
    if (!pelanggan) return { ok: false, message: 'Data pelanggan tidak ditemukan.' };
    return { ok: true, jenis: 'akun', akun, pelanggan };
  }

  /* Akun pengguna aplikasi role `pelanggan` (dibuat dari form Pelanggan Baru). */
  const user = db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND role = ?')
    .get(norm(username), ROLE_PELANGGAN);
  if (!user) return { ok: false, message: 'Username atau kata sandi salah.' };
  if (!Number(user.aktif) || Number(user.punya_akun) === 0) {
    return { ok: false, message: 'Akun ini nonaktif. Hubungi layanan pelanggan.' };
  }
  if (!verifyPassword(norm(password), user.pass_hash)) return { ok: false, message: 'Username atau kata sandi salah.' };
  if (!user.pelanggan_id) return { ok: false, message: 'Akun ini sudah tidak terhubung ke pelanggan.' };
  const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(user.pelanggan_id);
  if (!pelanggan) return { ok: false, message: 'Data pelanggan tidak ditemukan.' };
  return { ok: true, jenis: 'user', user, akun: { id: user.id, username: user.username, nama: user.nama }, pelanggan };
}

/**
 * Buat sesi portal.
 * @param {number} akunId id `pelanggan_akun`
 * @param {object} req request express
 * @param {'akun'|'user'} jenis jenis akun (lihat cekLogin)
 */
function buatSesi(akunId, req, jenis = 'akun') {
  const id = crypto.randomBytes(24).toString('hex');
  const expires = Date.now() + SESI_MS;
  const tipe = jenis === 'user' ? 'user' : 'akun';
  db.prepare('INSERT INTO portal_sesi (id, akun_id, expires, ip, jenis, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, akunId, expires, (req && req.ip) || '', tipe, nowISO());
  if (tipe === 'akun') db.prepare('UPDATE pelanggan_akun SET terakhir_login = ? WHERE id = ?').run(nowISO(), akunId);
  return { id, expires, jenis: tipe };
}

function sesiDariReq(req) {
  const cookie = String((req.headers && req.headers.cookie) || '');
  const m = /(?:^|;\s*)bc_portal=([^;]+)/.exec(cookie);
  if (!m) return null;
  const sid = decodeURIComponent(m[1]);
  const row = db.prepare('SELECT * FROM portal_sesi WHERE id = ?').get(sid);
  if (!row) return null;
  if (row.expires < Date.now()) {
    db.prepare('DELETE FROM portal_sesi WHERE id = ?').run(sid);
    return null;
  }
  const hapus = () => { db.prepare('DELETE FROM portal_sesi WHERE id = ?').run(sid); return null; };

  if (String(row.jenis || 'akun') === 'user') {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(row.akun_id);
    if (!u || !Number(u.aktif) || Number(u.punya_akun) === 0 || !u.pelanggan_id) return hapus();
    const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(u.pelanggan_id);
    if (!pelanggan) return hapus();
    return { sesi: row, akun: { id: u.id, username: u.username, nama: u.nama }, pelanggan };
  }

  const akun = db.prepare('SELECT * FROM pelanggan_akun WHERE id = ?').get(row.akun_id);
  if (!akun || !Number(akun.aktif) || !akun.pelanggan_id) return hapus();
  const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(akun.pelanggan_id);
  if (!pelanggan) return hapus();
  return { sesi: row, akun: { id: akun.id, username: akun.username, nama: akun.nama }, pelanggan };
}

function hapusSesi(req, res) {
  const cookie = String((req.headers && req.headers.cookie) || '');
  const m = /(?:^|;\s*)bc_portal=([^;]+)/.exec(cookie);
  if (m) db.prepare('DELETE FROM portal_sesi WHERE id = ?').run(decodeURIComponent(m[1]));
  if (res) res.clearCookie('bc_portal', { path: '/' });
}

function bersihkanSesi() {
  try { db.prepare('DELETE FROM portal_sesi WHERE expires < ?').run(Date.now()); } catch (e) { /* diabaikan */ }
}

module.exports = {
  SESI_MS, akunPelanggan, akunAktif, saranUsername, buat, resetPassword, setAktif, lepas, lepasSemua,
  cekLogin, buatSesi, sesiDariReq, hapusSesi, bersihkanSesi, JUDUL_LABEL, acak,
  /* akun pengguna aplikasi (role `pelanggan`) yang dibuat dari form Pelanggan Baru */
  ROLE_PELANGGAN, akunPengguna, saranUsernamePengguna, buatAkunPengguna, resetPasswordPengguna, kabariResetPassword,
  setAktifPengguna, lepasSemuaPengguna
};

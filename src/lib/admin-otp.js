'use strict';

/**
 * Lupa password **panel admin** memakai kode OTP (WhatsApp dan/atau email).
 *
 * Alur:
 *   1. `/lupa` → isi username / email / no. HP akun panel.
 *   2. Kode 6 digit dikirim ke kontak akun itu (`users.telepon` / `users.email`).
 *      Bila akun belum punya kontak, dipakai kontak cadangan admin
 *      (`admin.otp_kontak_wa` / `admin.otp_kontak_email`) dan — bila
 *      `admin.otp_pakai_kontak_situs = 1` — kontak website (`situs.telepon/email`).
 *      Halaman selalu menyebut tujuan mana yang dipakai (tersensor).
 *   3. `/reset?t=…` → masukkan kode + kata sandi baru. Setelah benar: `pass_hash`
 *      diperbarui, SEMUA sesi akun dihapus, dan kejadian dicatat di log aktivitas
 *      + log integrasi.
 *
 * Pengamanan: kode = hash sha256(kode|token) (tidak pernah disimpan asli),
 * kedaluwarsa `admin.otp_menit` menit, maksimal `admin.otp_percobaan` salah,
 * sekali pakai, jeda kirim ulang `admin.otp_jeda_detik`, plus batas permintaan
 * per IP per 10 menit (memori proses).
 */

const { db, getSetting, nowISO, hashPassword, logAktivitas } = require('../db');
const util = require('./util');
const otp = require('./otp-umum');

const MAKS_PER_IP = 10;              // bawaan: permintaan OTP per IP …
const JENDELA_IP_MS = 10 * 60 * 1000; // … per 10 menit (dapat diubah di Setting Website)

/** Map sederhana (memori proses) untuk membatasi permintaan per IP. */
const jejakIp = new Map();

function setelan() {
  const kanal = otp.KANAL[getSetting('admin.otp_kanal', 'keduanya')] ? getSetting('admin.otp_kanal', 'keduanya') : 'keduanya';
  return {
    aktif: String(getSetting('admin.lupa_aktif', '1')) === '1',
    kanal,
    menit: otp.keAngka(getSetting('admin.otp_menit', '10'), 10),
    percobaan: otp.keAngka(getSetting('admin.otp_percobaan', '5'), 5),
    jedaDetik: otp.keAngka(getSetting('admin.otp_jeda_detik', '60'), 60),
    kontakWa: String(getSetting('admin.otp_kontak_wa', '') || '').trim(),
    kontakEmail: String(getSetting('admin.otp_kontak_email', '') || '').trim(),
    pakaiKontakSitus: String(getSetting('admin.otp_pakai_kontak_situs', '1')) === '1',
    maksPerIp: otp.keAngka(getSetting('admin.otp_maks_per_ip', String(MAKS_PER_IP)), MAKS_PER_IP)
  };
}

/* ------------------------------------------------------------------ cek IP */

function cekIp(ip, maks) {
  const key = String(ip || 'x');
  const batas = Number(maks) > 0 ? Number(maks) : MAKS_PER_IP;
  const now = Date.now();
  const list = (jejakIp.get(key) || []).filter(t => now - t < JENDELA_IP_MS);
  if (list.length >= batas) {
    jejakIp.set(key, list);
    const sisaMenit = Math.ceil((JENDELA_IP_MS - (now - list[0])) / 60000);
    return { ok: false, message: `Terlalu banyak permintaan kode dari alamat ini. Coba lagi dalam ${sisaMenit} menit.` };
  }
  list.push(now);
  jejakIp.set(key, list);
  return { ok: true };
}

/* -------------------------------------------------------------- identitas */

/**
 * Cari akun panel dari username / email / no. HP.
 * Hanya akun aktif yang benar-benar bisa login (punya_akun <> 0).
 */
function cariAkun(identitas) {
  const q = String(identitas == null ? '' : identitas).trim();
  if (!q) return { ok: false, message: 'Isi username, email, atau no. HP akun panel Anda.' };

  /* Akun pelanggan (role `pelanggan`) TIDAK boleh memakai lupa-password panel:
     akun itu hanya untuk Portal Pelanggan. */
  let user = db.prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND role <> 'pelanggan'").get(q)
    || db.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?) AND role <> 'pelanggan'").get(q)
    || db.prepare("SELECT * FROM users WHERE telepon = ? AND role <> 'pelanggan'").get(q)
    || null;
  if (!user) {
    user = db.prepare("SELECT * FROM users WHERE role <> 'pelanggan'").all().find(u => otp.nomorSama(u.telepon, q)) || null;
  }
  if (!user) return { ok: false, message: 'Akun panel tidak ditemukan. Periksa username/email/no. HP Anda.' };
  if (!Number(user.aktif)) return { ok: false, message: `Akun ${user.username} nonaktif. Minta admin lain mengaktifkan kembali.` };
  if (Number(user.punya_akun) === 0) {
    return { ok: false, message: `Akun ${user.username} tidak punya akses login panel. Minta admin lain mengaturnya di Data Karyawan.` };
  }
  return { ok: true, user };
}

/** Tentukan tujuan OTP: kontak akun → kontak cadangan → kontak website. */
function tujuan(user, s) {
  const situsWa = String(getSetting('situs.telepon', '') || '').trim();
  const situsEmail = String(getSetting('situs.email', '') || '').trim();
  const waAkun = String(user.telepon || '').trim();
  const emailAkun = String(user.email || '').trim();

  let wa = waAkun;
  let waSumber = waAkun ? 'akun' : '';
  if (!wa && s.kontakWa) { wa = s.kontakWa; waSumber = 'cadangan'; }
  if (!wa && s.pakaiKontakSitus && situsWa) { wa = situsWa; waSumber = 'website'; }

  let email = emailAkun;
  let emailSumber = emailAkun ? 'akun' : '';
  if (!email && s.kontakEmail) { email = s.kontakEmail; emailSumber = 'cadangan'; }
  if (!email && s.pakaiKontakSitus && situsEmail) { email = situsEmail; emailSumber = 'website'; }

  return { wa, waSumber, email, emailSumber };
}

const SUMBER_LABEL = { akun: 'kontak akun', cadangan: 'kontak cadangan admin', website: 'kontak website' };

/* ------------------------------------------------------------------- kirim */

function pesanOtp(kode, menit) {
  const nama = getSetting('situs.nama', 'BillingNet');
  return `Kode OTP admin ${nama}: ${kode}\n\nKode berlaku ${menit} menit dan hanya untuk mengatur ulang kata sandi panel admin. `
    + 'Jangan bagikan kode ini kepada siapa pun, termasuk petugas kami.';
}

function htmlEmail(kode, menit, user) {
  const nama = require('../ui').esc(getSetting('situs.nama', 'BillingNet'));
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;color:#1f2937">
    <p>Halo <strong>${require('../ui').esc(user.nama || user.username)}</strong>,</p>
    <p>Kode OTP untuk mengatur ulang kata sandi panel admin <strong>${nama}</strong>:</p>
    <p style="font-size:30px;font-weight:800;letter-spacing:8px;margin:14px 0;color:#0f172a">${kode}</p>
    <p>Kode berlaku <strong>${menit} menit</strong> dan hanya bisa dipakai satu kali.</p>
    <p style="color:#6b7280;font-size:12.5px">Bila Anda tidak meminta reset kata sandi, abaikan email ini —
      kata sandi tidak berubah tanpa kode di atas.</p>
  </div>`;
}

/**
 * Buat & kirim kode OTP untuk akun panel.
 * @returns {Promise<{ok:boolean,message:string,token?:string,tujuan?:string,gagal?:string[]}>}
 */
async function kirimOtp(user, opts = {}) {
  const s = setelan();
  if (!s.aktif) return { ok: false, message: 'Fitur lupa password admin sedang dinonaktifkan administrator.' };

  const ip = cekIp(opts.ip, s.maksPerIp);
  if (!ip.ok) return { ok: false, message: ip.message };

  const t = tujuan(user, s);
  const { mauWa, mauEmail } = otp.kanalDipakai(s.kanal, t);
  if (!mauWa && !mauEmail) {
    return { ok: false, message: otp.pesanTanpaTujuan(s.kanal, `Akun ${user.username}`) };
  }

  // Jeda kirim ulang per akun.
  const terakhir = db.prepare('SELECT * FROM otp_admin WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(user.id);
  if (terakhir && !Number(terakhir.terpakai)) {
    const umurDetik = Math.floor((Date.now() - new Date(terakhir.created_at).getTime()) / 1000);
    if (umurDetik >= 0 && umurDetik < s.jedaDetik) {
      return {
        ok: false,
        token: terakhir.token,
        tunggu: s.jedaDetik - umurDetik,
        message: `Kode sudah dikirim ${umurDetik} detik lalu. Tunggu ${s.jedaDetik - umurDetik} detik lagi.`
      };
    }
  }

  const kode = otp.kodeAcak();
  const token = otp.tokenAcak();
  const expires = Date.now() + s.menit * 60 * 1000;
  const kanalDipakai = [mauWa ? 'whatsapp' : '', mauEmail ? 'email' : ''].filter(Boolean).join('+');
  const sumber = [mauWa ? SUMBER_LABEL[t.waSumber] || '' : '', mauEmail ? SUMBER_LABEL[t.emailSumber] || '' : '']
    .filter(Boolean).join(' / ');
  const ringkasTujuan = [
    mauWa ? `WhatsApp ${otp.sensor(t.wa, 'wa')}` : '',
    mauEmail ? `email ${otp.sensor(t.email, 'email')}` : ''
  ].filter(Boolean).join(' & ');

  const info = db.prepare(`INSERT INTO otp_admin
    (user_id, token, kode_hash, kanal, tujuan, wa_nomor, email, percobaan, terpakai, expires, ip, created_at)
    VALUES (?,?,?,?,?,?,?,0,0,?,?,?)`).run(
    user.id, token, otp.hashKode(kode, token), kanalDipakai, ringkasanTujuan(ringkasTujuan, sumber),
    mauWa ? t.wa : '', mauEmail ? t.email : '', expires, String(opts.ip || ''), nowISO());

  const gagal = [];
  const terkirim = [];
  if (mauWa) {
    let out;
    try {
      out = await require('../integrations/wa').send(t.wa, pesanOtp(kode, s.menit), { tujuan: 'pengumuman', kejadian: 'otp_admin' });
    } catch (err) { out = { ok: false, message: err.message }; }
    if (out && out.ok) terkirim.push('WhatsApp'); else gagal.push('WhatsApp: ' + ((out && out.message) || 'gagal mengirim'));
  }
  if (mauEmail) {
    let out;
    try {
      out = await require('../integrations/email').send(t.email,
        `Kode OTP reset kata sandi admin (${getSetting('situs.nama', 'BillingNet')})`, htmlEmail(kode, s.menit, user));
    } catch (err) { out = { ok: false, message: err.message }; }
    if (out && out.ok) terkirim.push('email'); else gagal.push('email: ' + ((out && out.message) || 'gagal mengirim'));
  }

  if (!terkirim.length) {
    db.prepare('UPDATE otp_admin SET terpakai = 1 WHERE id = ?').run(info.lastInsertRowid);
    util.logIntegrasi('admin', 'kirim OTP lupa password', 'gagal',
      `${user.username}: ${gagal.join(' | ')}`.slice(0, 400), user.username, 0);
    return { ok: false, message: `Kode OTP gagal dikirim — ${gagal.join(' | ')}`, gagal };
  }

  util.logIntegrasi('admin', 'kirim OTP lupa password', 'ok',
    `${user.username} → ${ringkasTujuan}${gagal.length ? ` (gagal: ${gagal.join(' | ')})` : ''}`.slice(0, 400),
    user.username, 0);

  return {
    ok: true, token, kanal: kanalDipakai, tujuan: ringkasTujuan, terkirim, gagal,
    message: `Kode OTP dikirim ke ${ringkasTujuan}${sumber ? ` (${sumber})` : ''}. Berlaku ${s.menit} menit.`
      + (gagal.length ? ` Sebagian kanal gagal: ${gagal.join(' | ')}` : '')
  };
}

function ringkasanTujuan(ringkas, sumber) {
  return sumber ? `${ringkas} · ${sumber}` : ringkas;
}

/* -------------------------------------------------------------- verifikasi */

function otpDariToken(token) {
  const t = String(token || '').trim();
  if (!t) return null;
  return db.prepare('SELECT * FROM otp_admin WHERE token = ?').get(t) || null;
}

function statusToken(token) {
  const row = otpDariToken(token);
  if (!row) return { ok: false, message: 'Kode OTP tidak ditemukan. Silakan minta kode baru.' };
  if (Number(row.terpakai)) return { ok: false, message: 'Kode OTP ini sudah dipakai. Silakan minta kode baru.' };
  if (Number(row.expires) < Date.now()) return { ok: false, message: 'Kode OTP sudah kedaluwarsa. Silakan minta kode baru.' };
  const sisaDetik = Math.max(1, Math.floor((Number(row.expires) - Date.now()) / 1000));
  const s = setelan();
  return { ok: true, row, sisaDetik, sisaPercobaan: Math.max(0, s.percobaan - Number(row.percobaan)) };
}

/**
 * Verifikasi kode lalu ganti kata sandi akun panel.
 * @returns {{ok:boolean, message:string, username?:string}}
 */
function resetDenganOtp(token, kode, sandi, sandiUlang, req) {
  const s = setelan();
  if (!s.aktif) return { ok: false, message: 'Fitur lupa password admin sedang dinonaktifkan administrator.' };
  const st = statusToken(token);
  if (!st.ok) return { ok: false, message: st.message };
  const row = st.row;
  const kodeBersih = String(kode == null ? '' : kode).replace(/[^\d]/g, '');
  if (!kodeBersih) return { ok: false, message: 'Masukkan kode OTP yang dikirim ke WhatsApp/email Anda.' };
  const sandiCek = otp.cekSandiBaru(sandi, sandiUlang);
  if (!sandiCek.ok) return sandiCek;

  if (otp.hashKode(kodeBersih, row.token) !== row.kode_hash) {
    const percobaan = Number(row.percobaan) + 1;
    const habis = percobaan >= s.percobaan;
    db.prepare('UPDATE otp_admin SET percobaan = ?, terpakai = ? WHERE id = ?').run(percobaan, habis ? 1 : 0, row.id);
    util.logIntegrasi('admin', 'verifikasi OTP admin gagal', 'gagal',
      `${row.user_id}: kode salah (percobaan ${percobaan}/${s.percobaan})`, String(row.user_id), 0);
    return {
      ok: false,
      message: habis
        ? `Kode OTP salah ${s.percobaan} kali. Kode ini tidak bisa dipakai lagi — silakan minta kode baru.`
        : `Kode OTP salah. Sisa percobaan ${s.percobaan - percobaan}.`
    };
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  if (!user) return { ok: false, message: 'Akun panel tidak ditemukan.' };
  if (!Number(user.aktif)) return { ok: false, message: `Akun ${user.username} nonaktif. Minta admin lain mengaktifkan kembali.` };
  if (Number(user.punya_akun) === 0) return { ok: false, message: `Akun ${user.username} tidak punya akses login panel.` };

  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(hashPassword(String(sandi)), user.id);
  // Semua sesi lama akun ini tidak berlaku lagi (termasuk sesi di perangkat lain).
  const sesi = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  db.prepare('UPDATE otp_admin SET terpakai = 1 WHERE id = ?').run(row.id);
  db.prepare('UPDATE otp_admin SET terpakai = 1 WHERE user_id = ? AND terpakai = 0').run(user.id);

  logAktivitas({ id: user.id, nama: user.nama }, 'reset password sendiri', 'users', user.id,
    `Kata sandi diatur ulang lewat OTP (${row.kanal})`, (req && req.ip) || '');
  util.logIntegrasi('admin', 'reset password panel', 'ok',
    `akun ${user.username} · sesi dihapus: ${sesi.changes}`, user.username, 0);
  return { ok: true, username: user.username, message: `Kata sandi ${user.username} berhasil diperbarui. Silakan masuk kembali.` };
}

/** Hapus OTP kedaluwarsa (lebih dari 1 hari). */
function bersihkan() {
  try { db.prepare('DELETE FROM otp_admin WHERE expires < ?').run(Date.now() - 24 * 3600 * 1000); } catch (e) { /* diabaikan */ }
}

module.exports = {
  KANAL: otp.KANAL,
  setelan, cariAkun, tujuan, kirimOtp, otpDariToken, statusToken, resetDenganOtp, bersihkan,
  SUMBER_LABEL, MAKS_PER_IP
};

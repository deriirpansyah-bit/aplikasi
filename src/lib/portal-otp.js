'use strict';

/**
 * Lupa password & reset password portal pelanggan memakai kode OTP.
 *
 * Alur:
 *   1. Pelanggan membuka /portal/lupa lalu mengisi username / no. HP / email.
 *   2. Bila akun ditemukan (aktif & masih terhubung pelanggan), kode 6 digit
 *      dibuat dan dikirim lewat WhatsApp dan/atau email sesuai setting
 *      `portal.otp_kanal`. Kanal yang gagal dilaporkan apa adanya.
 *   3. Kode disimpan sebagai hash (sha256 kode|token) — kode asli tidak pernah
 *      masuk DB. Token acak dipakai pada URL /portal/reset?t=… supaya halaman
 *      reset tahu akun mana yang dimaksud tanpa membocorkan username.
 *   4. Kode berlaku `portal.otp_menit` menit, maksimal `portal.otp_percobaan`
 *      kali salah, dan hanya bisa dipakai sekali.
 *
 * Tidak ada jalur "reset tanpa verifikasi": kata sandi hanya berubah setelah
 * kode OTP benar-benar diverifikasi.
 */

const { db, getSetting, nowISO } = require('../db');
const util = require('./util');
const akunPortal = require('./akun-portal');
const otp = require('./otp-umum');

const KANAL = otp.KANAL;
const keAngka = otp.keAngka;

function setelan() {
  const kanal = KANAL[getSetting('portal.otp_kanal', 'keduanya')] ? getSetting('portal.otp_kanal', 'keduanya') : 'keduanya';
  return {
    aktif: String(getSetting('portal.lupa_aktif', '1')) === '1',
    kanal,
    menit: keAngka(getSetting('portal.otp_menit', '10'), 10),
    percobaan: keAngka(getSetting('portal.otp_percobaan', '5'), 5),
    jedaDetik: keAngka(getSetting('portal.otp_jeda_detik', '60'), 60)
  };
}

/* -------------------------------------------------------------- identitas */

const nomorSama = otp.nomorSama;

/**
 * Cari akun portal dari identitas yang diketik pelanggan.
 *
 * Mencakup dua jenis akun: `pelanggan_akun` (dibuat manual dari panel Akun User
 * Portal) dan `users` role `pelanggan` (dibuat otomatis dari form Pelanggan Baru).
 * `jenis` dikembalikan supaya pemanggil tahu tabel mana yang dimaksud.
 *
 * @returns {{ok:boolean, akun?:object, pelanggan?:object, jenis?:'akun'|'user', message?:string}}
 */
function cariAkun(identitas) {
  const q = String(identitas == null ? '' : identitas).trim();
  if (!q) return { ok: false, message: 'Isi username, no. HP, atau email akun portal Anda.' };

  const akun = db.prepare('SELECT * FROM pelanggan_akun WHERE LOWER(username) = LOWER(?)').get(q)
    || db.prepare('SELECT * FROM pelanggan_akun WHERE LOWER(email) = LOWER(?)').get(q)
    || db.prepare('SELECT * FROM pelanggan_akun WHERE telepon = ?').get(q)
    || db.prepare('SELECT * FROM pelanggan_akun').all().find(a => nomorSama(a.telepon, q))
    || null;

  let data = akun;
  let jenis = 'akun';
  if (!data) {
    /* Akun pengguna aplikasi role `pelanggan` (dibuat dari form Pelanggan Baru). */
    const user = db.prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND role = 'pelanggan'").get(q)
      || db.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?) AND role = 'pelanggan'").get(q)
      || db.prepare("SELECT * FROM users WHERE telepon = ? AND role = 'pelanggan'").get(q)
      || db.prepare("SELECT * FROM users WHERE role = 'pelanggan'").all().find(u => nomorSama(u.telepon, q))
      || null;
    if (user) { data = user; jenis = 'user'; }
  }
  if (!data) {
    // Boleh juga memakai no. HP / email pelanggan: akun aktif pertama pelanggan itu.
    const pel = db.prepare('SELECT * FROM pelanggan WHERE LOWER(email) = LOWER(?)').get(q)
      || db.prepare('SELECT * FROM pelanggan WHERE telepon = ?').get(q)
      || db.prepare('SELECT * FROM pelanggan').all().find(p => nomorSama(p.telepon, q))
      || null;
    if (pel) {
      data = db.prepare('SELECT * FROM pelanggan_akun WHERE pelanggan_id = ? AND aktif = 1 ORDER BY id LIMIT 1').get(pel.id) || null;
      jenis = 'akun';
      if (!data) {
        data = db.prepare("SELECT * FROM users WHERE pelanggan_id = ? AND role = 'pelanggan' AND aktif = 1 ORDER BY id LIMIT 1").get(pel.id) || null;
        jenis = 'user';
      }
    }
  }
  if (!data) return { ok: false, message: 'Data akun tidak ditemukan. Periksa username/no. HP/email, atau hubungi layanan pelanggan.' };
  if (!Number(data.aktif)) return { ok: false, message: 'Akun portal ini nonaktif. Hubungi layanan pelanggan.' };
  if (!data.pelanggan_id) return { ok: false, message: 'Akun ini sudah tidak terhubung ke pelanggan. Hubungi layanan pelanggan.' };
  const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(data.pelanggan_id);
  if (!pelanggan) return { ok: false, message: 'Data pelanggan akun ini tidak ditemukan. Hubungi layanan pelanggan.' };
  return { ok: true, akun: data, pelanggan, jenis };
}

/** Nomor WhatsApp & email tujuan OTP (akun dulu, lalu data pelanggan). */
function tujuan(akun, pelanggan) {
  const wa = String((akun && akun.telepon) || (pelanggan && pelanggan.telepon) || '').trim();
  const email = String((akun && akun.email) || (pelanggan && pelanggan.email) || '').trim();
  return { wa, email };
}

const sensor = otp.sensor;

/* ------------------------------------------------------------------- kirim */

function pesanOtp(kode, menit) {
  const nama = getSetting('situs.nama', 'BillingNet');
  return `Kode OTP ${nama}: ${kode}\n\nKode berlaku ${menit} menit dan hanya untuk reset kata sandi portal pelanggan. `
    + 'Jangan bagikan kode ini kepada siapa pun, termasuk petugas kami.';
}

function htmlEmail(kode, menit) {
  const nama = require('../ui').esc(getSetting('situs.nama', 'BillingNet'));
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;color:#1f2937">
    <p>Kode OTP reset kata sandi portal pelanggan <strong>${nama}</strong>:</p>
    <p style="font-size:30px;font-weight:800;letter-spacing:8px;margin:14px 0;color:#0f172a">${kode}</p>
    <p>Kode berlaku <strong>${menit} menit</strong> dan hanya bisa dipakai satu kali.</p>
    <p style="color:#6b7280;font-size:12.5px">Bila Anda tidak meminta reset kata sandi, abaikan email ini —
      kata sandi tidak berubah tanpa kode di atas.</p>
  </div>`;
}

/**
 * Buat & kirim kode OTP untuk satu akun.
 * @returns {Promise<{ok:boolean, message:string, token?:string, kanal?:string, tujuan?:string, gagal?:string[]}>}
 */
async function kirimOtp(akun, opts = {}) {
  const s = setelan();
  const jenis = opts.jenis === 'user' ? 'user' : 'akun';
  if (!s.aktif) return { ok: false, message: 'Fitur lupa password sedang dinonaktifkan administrator.' };
  const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(akun.pelanggan_id);
  const t = tujuan(akun, pelanggan);

  const mauWa = (s.kanal === 'keduanya' || s.kanal === 'whatsapp') && !!t.wa;
  const mauEmail = (s.kanal === 'keduanya' || s.kanal === 'email') && !!t.email;
  if (!mauWa && !mauEmail) {
    return {
      ok: false,
      message: s.kanal === 'email'
        ? 'Akun ini belum punya alamat email dan pengiriman OTP disetel hanya lewat email. Hubungi layanan pelanggan.'
        : (s.kanal === 'whatsapp'
          ? 'Akun ini belum punya nomor WhatsApp dan pengiriman OTP disetel hanya lewat WhatsApp. Hubungi layanan pelanggan.'
          : 'Akun ini belum punya nomor WhatsApp maupun email. Hubungi layanan pelanggan untuk reset kata sandi.')
    };
  }

  // Batasi permintaan berulang (jeda) supaya tidak dipakai membanjiri nomor/email.
  const terakhir = db.prepare('SELECT * FROM portal_otp WHERE akun_id = ? AND jenis = ? ORDER BY id DESC LIMIT 1').get(akun.id, jenis);
  if (terakhir && !terakhir.terpakai) {
    const umurDetik = Math.floor((Date.now() - new Date(terakhir.created_at).getTime()) / 1000);
    if (umurDetik >= 0 && umurDetik < s.jedaDetik) {
      return {
        ok: false,
        message: `Kode sudah dikirim ${umurDetik} detik lalu. Tunggu ${s.jedaDetik - umurDetik} detik lagi sebelum meminta kode baru.`,
        token: terakhir.token,
        tunggu: s.jedaDetik - umurDetik
      };
    }
  }

  const kode = otp.kodeAcak();
  const token = otp.tokenAcak();
  const expires = Date.now() + s.menit * 60 * 1000;
  const kanalDipakai = [mauWa ? 'whatsapp' : '', mauEmail ? 'email' : ''].filter(Boolean).join('+');
  const ringkasTujuan = [mauWa ? `WhatsApp ${sensor(t.wa, 'wa')}` : '', mauEmail ? `email ${sensor(t.email, 'email')}` : ''].filter(Boolean).join(' & ');

  const info = db.prepare(`INSERT INTO portal_otp
    (akun_id, jenis, token, kode_hash, kanal, tujuan, wa_nomor, email, percobaan, terpakai, expires, ip, created_at)
    VALUES (?,?,?,?,?,?,?,?,0,0,?,?,?)`).run(
    akun.id, jenis, token, otp.hashKode(kode, token), kanalDipakai, ringkasTujuan,
    mauWa ? t.wa : '', mauEmail ? t.email : '', expires, String(opts.ip || ''), nowISO());

  const gagal = [];
  const terkirim = [];
  if (mauWa) {
    let out;
    try {
      /* Template `otp_pelanggan` (bisa diubah & dipratinjau admin) —
         permintaan #13. OTP adalah pesan transaksional, jadi dikirim segera
         (paksa) tanpa menunggu jadwal kirim. Bila template belum dibuat,
         dipakai teks OTP bawaan supaya login pelanggan tidak pernah macet. */
      const notif = require('./notif');
      out = await notif.kirimOtpPelanggan(t.wa, {
        kode, menit: s.menit, pelangganId: akun.pelanggan_id, akun,
        ref: `otp-portal-${akun.id}-${token}`
      });
      if (!out || !out.ok) {
        const lewatTemplate = out && out.template && !/belum dibuat/i.test(String(out.message || ''));
        if (!lewatTemplate) {
          out = await require('../integrations/wa').send(t.wa, pesanOtp(kode, s.menit), { tujuan: 'pengumuman', kejadian: 'otp_portal' });
        }
      }
    } catch (err) {
      out = { ok: false, message: err.message };
    }
    if (out && out.ok) terkirim.push('WhatsApp');
    else gagal.push('WhatsApp: ' + ((out && out.message) || 'gagal mengirim'));
  }
  if (mauEmail) {
    let out;
    try {
      out = await require('../integrations/email').send(t.email, `Kode OTP reset kata sandi (${getSetting('situs.nama', 'BillingNet')})`,
        htmlEmail(kode, s.menit));
    } catch (err) {
      out = { ok: false, message: err.message };
    }
    if (out && out.ok) terkirim.push('email');
    else gagal.push('email: ' + ((out && out.message) || 'gagal mengirim'));
  }

  if (!terkirim.length) {
    // Tidak ada kanal yang berhasil: tandai baris terpakai supaya tokennya tidak bisa dipakai.
    db.prepare('UPDATE portal_otp SET terpakai = 1 WHERE id = ?').run(info.lastInsertRowid);
    util.logIntegrasi('portal', 'kirim OTP lupa password', 'gagal',
      `${akun.username}: ${gagal.join(' | ')}`.slice(0, 400), akun.username, 0);
    return { ok: false, message: `Kode OTP gagal dikirim — ${gagal.join(' | ')}`, gagal };
  }

  util.logIntegrasi('portal', 'kirim OTP lupa password', 'ok',
    `${akun.username} → ${terkirim.join(' + ')}${gagal.length ? ` (gagal: ${gagal.join(' | ')})` : ''}`.slice(0, 400),
    akun.username, 0);

  return {
    ok: true,
    token,
    kanal: kanalDipakai,
    tujuan: ringkasTujuan,
    terkirim,
    gagal,
    message: `Kode OTP dikirim ke ${ringkasTujuan}. Berlaku ${s.menit} menit.`
      + (gagal.length ? ` Sebagian kanal gagal: ${gagal.join(' | ')}` : '')
  };
}

/* -------------------------------------------------------------- verifikasi */

function otpDariToken(token) {
  const t = String(token || '').trim();
  if (!t) return null;
  return db.prepare('SELECT * FROM portal_otp WHERE token = ?').get(t) || null;
}

/** Keterangan status kode untuk ditampilkan di halaman reset. */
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
 * Verifikasi kode lalu ganti kata sandi.
 * @returns {{ok:boolean, message:string, username?:string}}
 */
async function resetDenganOtp(token, kode, sandi, sandiUlang) {
  const s = setelan();
  const st = statusToken(token);
  if (!st.ok) return { ok: false, message: st.message };
  const row = st.row;
  const kodeBersih = String(kode == null ? '' : kode).replace(/[^\d]/g, '');
  if (!kodeBersih) return { ok: false, message: 'Masukkan kode OTP yang dikirim ke WhatsApp/email Anda.' };
  if (String(sandi || '').length < 6) return { ok: false, message: 'Kata sandi baru minimal 6 karakter.' };
  if (String(sandi) !== String(sandiUlang)) return { ok: false, message: 'Konfirmasi kata sandi tidak sama.' };

  if (otp.hashKode(kodeBersih, row.token) !== row.kode_hash) {
    const percobaan = Number(row.percobaan) + 1;
    const habis = percobaan >= s.percobaan;
    db.prepare('UPDATE portal_otp SET percobaan = ?, terpakai = ? WHERE id = ?').run(percobaan, habis ? 1 : 0, row.id);
    util.logIntegrasi('portal', 'verifikasi OTP gagal', 'gagal',
      `${row.akun_id}: kode salah (percobaan ${percobaan}/${s.percobaan})`, String(row.akun_id), 0);
    return {
      ok: false,
      message: habis
        ? `Kode OTP salah ${s.percobaan} kali. Kode ini tidak bisa dipakai lagi — silakan minta kode baru.`
        : `Kode OTP salah. Sisa percobaan ${s.percobaan - percobaan}.`
    };
  }

  const jenis = String(row.jenis || 'akun') === 'user' ? 'user' : 'akun';
  const akun = jenis === 'user'
    ? db.prepare("SELECT * FROM users WHERE id = ? AND role = 'pelanggan'").get(row.akun_id)
    : db.prepare('SELECT * FROM pelanggan_akun WHERE id = ?').get(row.akun_id);
  if (!akun) return { ok: false, message: 'Akun portal tidak ditemukan.' };
  if (!Number(akun.aktif)) return { ok: false, message: 'Akun portal ini nonaktif. Hubungi layanan pelanggan.' };

  const out = jenis === 'user'
    ? akunPortal.resetPasswordPengguna(akun.id, sandi)
    : akunPortal.resetPassword(akun.id, sandi);
  if (!out.ok) return { ok: false, message: out.message };
  db.prepare('UPDATE portal_otp SET terpakai = 1 WHERE id = ?').run(row.id);
  // Semua kode lama untuk akun ini tidak berlaku lagi.
  db.prepare('UPDATE portal_otp SET terpakai = 1 WHERE akun_id = ? AND jenis = ? AND terpakai = 0').run(akun.id, jenis);
  util.logIntegrasi('portal', 'reset password portal', 'ok', `akun ${akun.username}`, akun.username, 0);
  /* Notifikasi WhatsApp “kata sandi diperbarui” (permintaan #14) dikirim oleh
     `akunPortal.resetPassword*()` (`kabariResetPassword`) — satu jalur untuk
     semua cara reset (panel, pengguna, portal), jadi tidak ada pesan ganda. */
  return {
    ok: true, username: akun.username,
    message: `Kata sandi ${akun.username} berhasil diperbarui. Silakan masuk kembali.`
  };
}

/** Hapus OTP kedaluwarsa (dipanggil saat membuka halaman lupa/reset). */
function bersihkan() {
  try { db.prepare('DELETE FROM portal_otp WHERE expires < ?').run(Date.now() - 24 * 3600 * 1000); } catch (e) { /* diabaikan */ }
}


module.exports = {
  KANAL, setelan, cariAkun, kirimOtp, otpDariToken, statusToken, resetDenganOtp, bersihkan
};

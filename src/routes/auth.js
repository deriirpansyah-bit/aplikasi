'use strict';

const { db, verifyPassword, logAktivitas, getSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const adminOtp = require('../lib/admin-otp');

const attempts = new Map();

/** Kerangka halaman publik panel (login/lupa/reset) — satu gaya dengan halaman masuk. */
function halaman(req, res, opts = {}) {
  const base = res.locals.base;
  return `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${ui.esc(opts.title || 'Masuk')} · ${ui.esc(res.locals.situsNama)}</title>
${ui.themeInit()}
<link rel="icon" href="${base}/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${base}/assets/css/app.css?v=${res.locals.assetVersion}">
</head><body>
<div class="login-theme">${ui.themeToggle('sm')}</div>
<div class="login-wrap">
  <div class="login-card">
    <div class="login-brand">
      ${ui.logoMerek(res, { cls: 'lg' })}
      <div><strong>${ui.esc(res.locals.situsNama)}</strong><small>${ui.esc(res.locals.tagline)}</small></div>
    </div>
    ${opts.isi || ''}
    ${opts.kaki || ''}
  </div>
</div>
<script src="${base}/assets/js/app.js?v=${res.locals.assetVersion}"></script>
</body></html>`;
}

function flashBox(opts) {
  return `${opts.err ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.err)}</span></div>` : ''}
    ${opts.ok ? `<div class="flash ok">${ui.icon('check', 17)}<span>${ui.esc(opts.ok)}</span></div>` : ''}`;
}

function tautanBantu(res) {
  const base = res.locals.base;
  return `<div class="portal-links">
    <a href="${base}/lupa">${ui.icon('key', 14)} Lupa password admin?</a>
    <a href="${base}/login">${ui.icon('logout', 14)} Kembali ke halaman masuk</a>
  </div>`;
}

function form(req, res) {
  if (req.user) return res.redirect(res.locals.base + '/admin');
  const err = req.query.err || '';
  const ok = req.query.ok || '';
  const isi = `
    <h2 style="font-size:17px;margin-bottom:4px">Masuk ke panel admin</h2>
    <p class="muted small" style="margin-bottom:18px">Kelola pelanggan, tagihan, jaringan, dan keuangan ISP Anda.</p>
    ${flashBox({ err, ok })}
    <form method="post" action="${res.locals.base}/login" class="stack">
      <label class="fld"><span class="fld-label">Username</span>
        <input class="input" name="username" autocomplete="username" required autofocus value="${ui.esc(req.query.u || '')}"></label>
      <label class="fld"><span class="fld-label">Password</span>
        <input class="input" type="password" name="password" autocomplete="current-password" required></label>
      <button class="btn btn-primary btn-block" type="submit">${ui.icon('logout', 16)} Masuk</button>
    </form>
    ${lupaAktif() ? tautanBantu(res) : ''}`;
  const kaki = `<div class="login-foot">${ui.esc(res.locals.situsNama)} · panel operasional ISP<br>
      <a href="${res.locals.base}/cek">Portal pelanggan →</a></div>`;
  res.send(halaman(req, res, { title: 'Masuk', isi, kaki }));
}

function lupaAktif() {
  return String(getSetting('admin.lupa_aktif', '1')) === '1';
}

/* --------------------------------------------------- lupa password (OTP) */

function halamanLupa(req, res, opts = {}) {
  const base = res.locals.base;
  const s = adminOtp.setelan();
  const isi = `
    <h2 style="font-size:17px;margin-bottom:4px">Lupa Password Admin</h2>
    <p class="muted small" style="margin-bottom:16px">Masukkan username, email, atau no. HP akun panel.
      Kami kirim kode OTP 6 digit ke WhatsApp/email yang terdaftar.</p>
    ${flashBox(opts)}
    ${!s.aktif ? `<div class="flash err">${ui.icon('warning', 17)}<span>Fitur lupa password admin sedang
        dinonaktifkan. Minta admin lain mengatur ulang kata sandi Anda di menu Pengguna.</span></div>` : `
      <form method="post" action="${base}/lupa" class="stack">
        <label class="fld"><span class="fld-label">Username / Email / No. HP</span>
          <input class="input" name="identitas" autocomplete="username" required autofocus
            value="${ui.esc(opts.identitas || '')}" placeholder="admin · nama@email.com · 0812xxxxxxx"></label>
        <button class="btn btn-primary btn-block" type="submit">${ui.icon('send', 16)} Kirim kode OTP</button>
      </form>
      <p class="small muted" style="margin-top:12px">Kode dikirim ke <strong>${ui.esc(adminOtp.KANAL[s.kanal] || s.kanal)}</strong>
        yang terdaftar pada akun (atau kontak cadangan admin/website bila akun belum punya kontak).
        Berlaku ${ui.num(s.menit)} menit. Kata sandi tidak berubah sebelum kode dimasukkan.</p>`}`;
  res.send(halaman(req, res, {
    title: 'Lupa Password Admin', isi,
    kaki: `${tautanBantu(res)}<div class="login-foot">${ui.esc(res.locals.situsNama)} · panel operasional ISP</div>`
  }));
}

function lupaForm(req, res) {
  adminOtp.bersihkan();
  if (!lupaAktif()) {
    return res.redirect(`${res.locals.base}/login?err=${encodeURIComponent('Fitur lupa password admin sedang dinonaktifkan. Hubungi admin lain.')}`);
  }
  halamanLupa(req, res, { ok: req.query.ok || '', err: req.query.err || '', identitas: req.query.u || '' });
}

async function lupaSubmit(req, res) {
  if (!lupaAktif()) {
    return res.redirect(`${res.locals.base}/login?err=${encodeURIComponent('Fitur lupa password admin sedang dinonaktifkan. Hubungi admin lain.')}`);
  }
  const identitas = String(req.body.identitas || '').trim();
  const cari = adminOtp.cariAkun(identitas);
  if (!cari.ok) {
    logLupa('gagal', `${identitas || '(kosong)'}: ${cari.message}`);
    return halamanLupa(req, res, { err: cari.message, identitas });
  }
  const out = await adminOtp.kirimOtp(cari.user, { ip: req.ip });
  if (!out.ok) {
    if (out.token) {
      return res.redirect(`${res.locals.base}/reset?t=${encodeURIComponent(out.token)}&err=${encodeURIComponent(out.message)}`);
    }
    logLupa('gagal', `${cari.user.username}: ${out.message}`);
    return halamanLupa(req, res, { err: out.message, identitas });
  }
  logLupa('ok', `${cari.user.username} → ${out.tujuan}`);
  res.redirect(`${res.locals.base}/reset?t=${encodeURIComponent(out.token)}&ok=${encodeURIComponent(out.message)}`);
}

/* --------------------------------------------------------- reset password */

function halamanReset(req, res, opts = {}) {
  const base = res.locals.base;
  const s = adminOtp.setelan();
  const st = opts.token ? adminOtp.statusToken(opts.token) : { ok: false, message: '' };

  const formMintaKode = `
    <form method="post" action="${base}/lupa" class="stack">
      <label class="fld"><span class="fld-label">Username / Email / No. HP</span>
        <input class="input" name="identitas" required autofocus placeholder="admin · nama@email.com · 0812xxxxxxx"></label>
      <button class="btn btn-primary btn-block" type="submit">${ui.icon('send', 16)} Minta kode OTP</button>
    </form>`;

  let isi;
  if (!opts.token) {
    isi = `
      <h2 style="font-size:17px;margin-bottom:4px">Reset Password Admin</h2>
      <p class="muted small" style="margin-bottom:16px">Halaman ini membutuhkan kode OTP.
        Minta kode lebih dulu lewat “Lupa password admin”.</p>
      ${flashBox(opts)}${formMintaKode}`;
  } else if (!st.ok) {
    isi = `
      <h2 style="font-size:17px;margin-bottom:4px">Reset Password Admin</h2>
      <p class="muted small" style="margin-bottom:16px">Kode OTP tidak bisa dipakai.</p>
      ${flashBox({ err: opts.err || st.message })}${formMintaKode}`;
  } else {
    isi = `
      <h2 style="font-size:17px;margin-bottom:4px">Reset Password Admin</h2>
      <p class="muted small" style="margin-bottom:14px">Masukkan kode OTP lalu tentukan kata sandi baru Anda.</p>
      ${flashBox(opts)}
      <div class="otp-info">
        <div class="otp-info-row">${ui.icon('chat', 15)} <span>Kode dikirim ke <strong>${ui.esc(st.row.tujuan || '-')}</strong></span></div>
        <div class="otp-info-row">${ui.icon('clock', 15)} <span>Berlaku <strong data-otp-countdown="${st.sisaDetik}">${Math.floor(st.sisaDetik / 60)} menit ${st.sisaDetik % 60} detik</strong> lagi</span></div>
        <div class="otp-info-row">${ui.icon('shield', 15)} <span>Sisa percobaan <strong>${ui.num(st.sisaPercobaan)}</strong> kali · maksimal ${ui.num(s.percobaan)}</span></div>
      </div>
      <form method="post" action="${base}/reset" class="stack">
        <input type="hidden" name="t" value="${ui.esc(opts.token)}">
        <label class="fld"><span class="fld-label">Kode OTP (6 digit)</span>
          <input class="input otp-input" name="kode" inputmode="numeric" pattern="[0-9]{6}" maxlength="6"
            autocomplete="one-time-code" required autofocus value="${ui.esc(opts.kode || '')}" placeholder="••••••"></label>
        <label class="fld"><span class="fld-label">Kata sandi baru</span>
          <input class="input" type="password" name="sandi" autocomplete="new-password" minlength="6" required></label>
        <label class="fld"><span class="fld-label">Ulangi kata sandi baru</span>
          <input class="input" type="password" name="sandi_ulang" autocomplete="new-password" minlength="6" required></label>
        <button class="btn btn-primary btn-block" type="submit">${ui.icon('check', 16)} Simpan kata sandi baru</button>
      </form>
      <form method="post" action="${base}/reset/kirim-ulang" class="inline" style="margin-top:10px">
        <input type="hidden" name="t" value="${ui.esc(opts.token)}">
        <button class="btn btn-ghost btn-sm btn-block" type="submit">${ui.icon('refresh', 14)} Kirim ulang kode OTP</button>
      </form>`;
  }
  res.send(halaman(req, res, {
    title: 'Reset Password Admin', isi,
    kaki: `${tautanBantu(res)}<div class="login-foot">${ui.esc(res.locals.situsNama)} · panel operasional ISP</div>`
  }));
}

function resetForm(req, res) {
  adminOtp.bersihkan();
  if (!lupaAktif()) {
    return res.redirect(`${res.locals.base}/login?err=${encodeURIComponent('Fitur lupa password admin sedang dinonaktifkan. Hubungi admin lain.')}`);
  }
  halamanReset(req, res, { token: String(req.query.t || '').trim(), ok: req.query.ok || '', err: req.query.err || '' });
}

function resetSubmit(req, res) {
  const token = String(req.body.t || '').trim();
  const out = adminOtp.resetDenganOtp(token, req.body.kode, req.body.sandi, req.body.sandi_ulang, req);
  if (!out.ok) {
    return halamanReset(req, res, { token, err: out.message, kode: String(req.body.kode || '') });
  }
  res.redirect(`${res.locals.base}/login?ok=${encodeURIComponent(out.message)}`);
}

async function resetKirimUlang(req, res) {
  const token = String(req.body.t || '').trim();
  const row = adminOtp.otpDariToken(token);
  if (!row) {
    return halamanReset(req, res, { token, err: 'Sesi reset tidak dikenal. Silakan minta kode baru lewat Lupa password admin.' });
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  if (!user || !Number(user.aktif) || Number(user.punya_akun) === 0) {
    return halamanReset(req, res, { token, err: 'Akun panel tidak aktif. Hubungi admin lain.' });
  }
  const out = await adminOtp.kirimOtp(user, { ip: req.ip });
  const dipakai = out.token || token;
  const q = out.ok ? `ok=${encodeURIComponent(out.message)}` : `err=${encodeURIComponent(out.message)}`;
  res.redirect(`${res.locals.base}/reset?t=${encodeURIComponent(dipakai)}&${q}`);
}

function logLupa(status, pesan) {
  try {
    require('../lib/util').logIntegrasi('admin', 'permintaan OTP lupa password', status,
      String(pesan || '').slice(0, 300), '', 0);
  } catch (e) { /* log tidak boleh menggagalkan permintaan */ }
}

/* ---------------------------------------------------------------- masuk */

function submit(req, res) {
  const key = req.ip || 'x';
  const now = Date.now();
  const entry = attempts.get(key) || { count: 0, at: now };
  if (now - entry.at > 10 * 60 * 1000) { entry.count = 0; entry.at = now; }
  if (entry.count >= 8) {
    return res.redirect(res.locals.base + '/login?err=' + encodeURIComponent('Terlalu banyak percobaan. Coba lagi dalam 10 menit.'));
  }
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !user.aktif || Number(user.punya_akun) === 0 || !verifyPassword(password, user.pass_hash)) {
    entry.count += 1;
    attempts.set(key, entry);
    return res.redirect(res.locals.base + '/login?err=' + encodeURIComponent('Username atau password salah.') + '&u=' + encodeURIComponent(username));
  }
  attempts.delete(key);

  /* Akun pelanggan (role `pelanggan`) tidak memakai panel admin: kredensialnya
     langsung dipakai untuk membuat sesi Portal Pelanggan (`/portal`). */
  if (auth.portalOnly(user.role)) {
    const akunPortal = require('../lib/akun-portal');
    const sesi = akunPortal.buatSesi(user.id, req, 'user');
    const secure = process.env.NODE_ENV === 'production' && String(req.headers['x-forwarded-proto'] || '').includes('https');
    res.cookie('bc_portal', sesi.id, { httpOnly: true, sameSite: 'lax', maxAge: akunPortal.SESI_MS, path: '/', secure });
    logAktivitas({ id: user.id, nama: user.nama }, 'login', 'users', user.id, 'Masuk portal pelanggan (akun pelanggan)', req.ip);
    return res.redirect(res.locals.base + '/portal');
  }

  auth.createSession(res, user.id, req);
  logAktivitas({ id: user.id, nama: user.nama }, 'login', 'users', user.id, 'Masuk panel admin', req.ip);
  const next = String(req.query.next || req.body.next || '');
  const target = next && next.startsWith('/') && !next.startsWith('//') ? next : '/admin';
  res.redirect(res.locals.base + target);
}

function logout(req, res) {
  if (req.user) logAktivitas(req.user, 'logout', 'users', req.user.id, 'Keluar dari panel', req.ip);
  auth.destroySession(req, res);
  res.redirect(res.locals.base + '/login?ok=' + encodeURIComponent('Anda sudah keluar.'));
}

module.exports = {
  form, submit, logout,
  lupaForm, lupaSubmit, resetForm, resetSubmit, resetKirimUlang, lupaAktif
};

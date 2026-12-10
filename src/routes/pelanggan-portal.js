'use strict';

/**
 * Portal pelanggan — login memakai akun dari tabel `pelanggan_akun`
 * (dikelola admin di halaman Detail Pelanggan → Akun User Portal).
 *
 * Halaman:
 *   GET  /portal          → form login, atau dashboard bila sudah masuk
 *   POST /portal/masuk    → verifikasi akun (aktif + masih terhubung pelanggan)
 *   POST /portal/keluar   → hapus sesi portal
 *
 * Akun yang dinonaktifkan atau dilepas (pelanggan dihapus) tidak bisa masuk:
 * `akunPortal.cekLogin()` menolaknya dan sesi lama ikut dibersihkan.
 */

const express = require('express');
const { db, getSetting } = require('../db');
const ui = require('../ui');
const akunPortal = require('../lib/akun-portal');
const portalOtp = require('../lib/portal-otp');
const modem = require('../lib/modem');
const riwayatIsolir = require('../lib/isolir-riwayat');
const cms = require('../lib/cms');

const r = express.Router();
const COOKIE = 'bc_portal';

function publik(res, title, body) {
  let widget = null;
  try { widget = require('../integrations/wa').widgetAktif(); } catch (e) { widget = null; }
  return ui.layoutPublic(res, {
    title, body, widget, page: 'portal',
    script: `<script src="${res.locals.base}/assets/js/app.js?v=${res.locals.assetVersion || '1'}"></script>`
  });
}

function aktifPortal() {
  return String(getSetting('portal.aktif', '1')) === '1';
}

function lupaAktif() {
  return String(getSetting('portal.lupa_aktif', '1')) === '1';
}

function halamanLogin(res, opts = {}) {
  const base = res.locals.base;
  const body = `
  <div class="card portal-card">
    <div class="card-body">
      ${(() => { const g = cms.gambar('portal', 'gambar', base); return g ? `<div class="cms-hero"><img src="${ui.esc(g)}" alt="Portal pelanggan" loading="lazy"></div>` : ''; })()}
      <div class="portal-head">
        ${ui.logoMerek(res)}
        <div><h2>${ui.esc(cms.teks('portal', 'judul'))}</h2>
          <p class="small muted">${ui.esc(cms.teks('portal', 'pesan'))}</p></div>
      </div>
      ${opts.error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.error)}</span></div>` : ''}
      ${opts.ok ? `<div class="flash ok">${ui.icon('check', 17)}<span>${ui.esc(opts.ok)}</span></div>` : ''}
      ${aktifPortal() ? `<form method="post" action="${base}/portal/masuk" class="stack">
        <label class="fld"><span class="fld-label">Username</span>
          <input class="input" name="username" autocomplete="username" required autofocus value="${ui.esc(opts.username || '')}"></label>
        <label class="fld"><span class="fld-label">Kata sandi</span>
          <input class="input" type="password" name="password" autocomplete="current-password" required></label>
        <button class="btn btn-primary btn-block" type="submit">${ui.icon('logout', 16)} ${ui.esc(cms.teks('portal', 'tombol'))}</button>
      </form>
      ${lupaAktif() ? `<div class="portal-links">
        <a href="${base}/portal/lupa">${ui.icon('key', 14)} Lupa username / password?</a>
        <a href="${base}/portal/reset">${ui.icon('refresh', 14)} Reset password pakai kode OTP</a>
      </div>` : ''}
      <div class="portal-links">
        <button type="button" class="btn btn-sm btn-ghost" data-pwa-install>${ui.icon('download', 14)} Install aplikasi di HP</button>
        <a href="${base}/portal/app">${ui.icon('phone', 14)} Aplikasi Android &amp; iPhone</a>
      </div>
      <p class="small muted" style="margin-top:14px">Belum punya akun portal? Hubungi layanan pelanggan —
        akun dibuat oleh admin dari data pelanggan Anda. Alternatif tanpa akun:
        <a href="${base}/cek">cek tagihan dengan kode layanan</a>.</p>`
    : `<div class="alert info">${ui.icon('info', 17)}<span>Portal pelanggan sedang dinonaktifkan administrator.
        Anda tetap bisa <a href="${base}/cek">cek tagihan</a> dengan kode layanan.</span></div>`}
    </div>
  </div>`;
  return publik(res, 'Portal Pelanggan', body);
}

function dashboard(res, sesi, flash = {}) {
  const base = res.locals.base;
  const p = sesi.pelanggan;
  const layanan = db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE l.pelanggan_id = ? ORDER BY l.id`).all(p.id);
  const tagihan = db.prepare(`SELECT t.*, l.kode AS kode_layanan FROM tagihan t LEFT JOIN layanan l ON l.id = t.layanan_id
    WHERE t.pelanggan_id = ? ORDER BY t.periode DESC LIMIT 24`).all(p.id);
  const sisa = tagihan.filter(t => t.status !== 'lunas' && t.status !== 'batal').reduce((s, t) => s + (t.total - t.dibayar), 0);
  const perangkat = modem.terpasang(p.id);
  const isolir = riwayatIsolir.daftar(p.id, 50);
  const jumlahIsolir = riwayatIsolir.jumlah(p.id);

  const body = `
  ${flash.ok ? `<div class="flash ok">${ui.icon('check', 17)}<span>${ui.esc(flash.ok)}</span></div>` : ''}
  <div class="portal-top card"><div class="card-body row between" style="flex-wrap:wrap;gap:12px">
    <div>
      <h2 style="margin:0;font-size:19px">Halo, ${ui.esc(p.nama)}</h2>
      <p class="small muted" style="margin:2px 0 0">Akun <span class="mono">${ui.esc(sesi.akun.username)}</span> ·
        ID pelanggan <span class="mono">${ui.esc(p.kode)}</span></p>
    </div>
    <div class="row" style="gap:8px">
      <a class="btn btn-sm btn-ghost" href="${base}/cek?kode=${encodeURIComponent(p.kode)}">${ui.icon('search', 14)} Cek tagihan lain</a>
      <a class="btn btn-sm btn-ghost" href="${base}/portal/app">${ui.icon('phone', 14)} Aplikasi HP</a>
      <form method="post" action="${base}/portal/keluar" class="inline">
        <button class="btn btn-sm btn-danger" type="submit">${ui.icon('logout', 14)} Keluar</button></form>
    </div>
  </div></div>

  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Layanan', ui.num(layanan.length), { icon: 'wifi', color: '#0ea5e9' })}
    ${ui.statCard('Sisa tagihan', ui.rp(sisa), { icon: 'receipt', color: sisa ? '#ef4444' : '#22c55e' })}
    ${ui.statCard('Perangkat terpasang', ui.num(perangkat.length), { icon: 'box', color: '#8b5cf6' })}
    ${ui.statCard('Jumlah isolir', ui.num(jumlahIsolir), { icon: 'power', color: '#f59e0b' })}
  </div>

  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Layanan &amp; Perangkat</h2></div></header>
      <div class="card-body">
        ${layanan.map(l => `<div class="kv"><span class="k">${ui.esc(l.kode)}</span>
          <span class="v">${ui.esc(l.paket_nama || 'Layanan')} · ${ui.rp(l.tarif)} ${ui.statusLayanan(l.status)}
            <span class="sub mono">${ui.esc(l.serial_number || 'modem belum tercatat')}</span></span></div>`).join('') || '<p class="muted small">Belum ada layanan.</p>'}
        ${perangkat.length ? `<h4 class="small muted" style="text-transform:uppercase;margin:14px 0 6px">Modem terpasang</h4>
          ${perangkat.map(x => `<div class="kv"><span class="k mono">${ui.esc(x.serial)}</span>
            <span class="v">${ui.esc(x.item_nama || '-')}${x.tanggal_pakai ? `<span class="sub">dipasang ${ui.tgl(x.tanggal_pakai)}</span>` : ''}</span></div>`).join('')}` : ''}
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Riwayat Tagihan</h2></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Invoice' }, { label: 'Periode' }, { label: 'Total', cls: 'num' }, { label: 'Status' }],
    tagihan.map(t => ({ cells: [
      { html: `<a class="mono" href="${base}/invoice/${encodeURIComponent(t.nomor)}">${ui.esc(t.nomor)}</a>` },
      { html: ui.periodeLabel(t.periode) }, { html: ui.rp(t.total), cls: 'num' }, { html: ui.statusTagihan(t.status) }
    ] })), { empty: 'Belum ada tagihan.' })}
      </div></section>
  </div>

  <section class="card"><header class="card-head"><div><h2>Riwayat Isolir</h2><p>${ui.num(jumlahIsolir)} kali isolir tercatat</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Layanan' }, { label: 'Kejadian' }, { label: 'Alasan' }],
    isolir.map(x => ({ cells: [
      { html: ui.tgl(x.tanggal) },
      { html: `<span class="mono small">${ui.esc(x.layanan_kode || '-')}</span>` },
      { html: x.jenis === 'isolir' ? ui.badge('Isolir', 'amber') : ui.badge('Buka isolir', 'green') },
      { html: `<span class="small">${ui.esc(x.alasan || '-')}</span>` }
    ] })), { empty: 'Tidak ada riwayat isolir. Terima kasih sudah membayar tepat waktu.' })}
    </div></section>`;
  return publik(res, 'Portal Pelanggan', body);
}

/* ------------------------------------------------- lupa & reset password */

function kartuPortal(res, opts) {
  const base = res.locals.base;
  return `<div class="card portal-card">
    <div class="card-body">
      <div class="portal-head">
        ${ui.logoMerek(res)}
        <div><h2>${ui.esc(opts.judul)}</h2>
          <p class="small muted">${ui.esc(opts.sub || '')}</p></div>
      </div>
      ${opts.error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.error)}</span></div>` : ''}
      ${opts.ok ? `<div class="flash ok">${ui.icon('check', 17)}<span>${ui.esc(opts.ok)}</span></div>` : ''}
      ${opts.isi || ''}
      <div class="portal-links">
        <a href="${base}/portal">${ui.icon('arrowRight', 14)} Kembali ke halaman masuk</a>
        ${opts.tautan || ''}
      </div>
    </div>
  </div>`;
}

function halamanLupa(res, opts = {}) {
  const base = res.locals.base;
  const s = portalOtp.setelan();
  const isi = `${!s.aktif ? `<div class="alert info">${ui.icon('info', 17)}
      <span>Fitur lupa password sedang dinonaktifkan administrator. Silakan hubungi layanan pelanggan.</span></div>` : `
      <form method="post" action="${base}/portal/lupa" class="stack">
        <label class="fld"><span class="fld-label">Username / No. HP / Email</span>
          <input class="input" name="identitas" autocomplete="username" required value="${ui.esc(opts.identitas || '')}"
            placeholder="ckn00001 · 0812xxxxxxx · nama@email.com"></label>
        <button class="btn btn-primary btn-block" type="submit">${ui.icon('send', 16)} Kirim kode OTP</button>
      </form>
      <p class="small muted" style="margin-top:12px">Kode OTP 6 digit dikirim ke
        <strong>${ui.esc(portalOtp.KANAL[s.kanal] || s.kanal)}</strong> yang terdaftar pada akun/pelanggan Anda
        (berlaku ${ui.num(s.menit)} menit). Tidak ada perubahan kata sandi sebelum kode dimasukkan.</p>`}`;
  return publik(res, 'Lupa Password', kartuPortal(res, {
    judul: 'Lupa Password Portal',
    sub: 'Minta kode OTP untuk mengatur ulang kata sandi akun portal Anda.',
    error: opts.error, ok: opts.ok, isi,
    tautan: lupaAktif() ? `<a href="${base}/portal/reset">${ui.icon('refresh', 14)} Sudah punya kode OTP?</a>` : ''
  }));
}

function halamanReset(res, opts = {}) {
  const base = res.locals.base;
  const st = opts.token ? portalOtp.statusToken(opts.token) : { ok: false, message: '' };
  const s = portalOtp.setelan();
  if (!opts.token) {
    const isiTanpaToken = `
      <div class="alert info">${ui.icon('info', 17)}<span>Halaman reset password membutuhkan kode OTP.
        Minta kode lebih dulu lewat <strong>Lupa password</strong>.</span></div>
      <form method="post" action="${base}/portal/lupa" class="stack" style="margin-top:12px">
        <label class="fld"><span class="fld-label">Username / No. HP / Email</span>
          <input class="input" name="identitas" required autofocus placeholder="ckn00001 · 0812xxxxxxx · nama@email.com"></label>
        <button class="btn btn-primary btn-block" type="submit">${ui.icon('send', 16)} Kirim kode OTP</button>
      </form>`;
    return publik(res, 'Reset Password', kartuPortal(res, {
      judul: 'Reset Password Portal',
      sub: 'Masukkan kode OTP yang dikirim ke WhatsApp/email Anda.',
      error: opts.error, ok: opts.ok, isi: isiTanpaToken,
      tautan: lupaAktif() ? `<a href="${base}/portal/lupa">${ui.icon('key', 14)} Lupa password</a>` : ''
    }));
  }
  if (!st.ok) {
    return publik(res, 'Reset Password', kartuPortal(res, {
      judul: 'Reset Password Portal',
      sub: 'Kode OTP tidak bisa dipakai.',
      error: opts.error || st.message,
      isi: `<form method="post" action="${base}/portal/lupa" class="stack">
        <label class="fld"><span class="fld-label">Username / No. HP / Email</span>
          <input class="input" name="identitas" required placeholder="ckn00001 · 0812xxxxxxx · nama@email.com"></label>
        <button class="btn btn-primary btn-block" type="submit">${ui.icon('send', 16)} Minta kode OTP baru</button>
      </form>`
    }));
  }
  const isi = `
    <div class="otp-info">
      <div class="otp-info-row">${ui.icon('chat', 15)} <span>Kode dikirim ke <strong>${ui.esc(st.row.tujuan || '-')}</strong></span></div>
      <div class="otp-info-row">${ui.icon('clock', 15)} <span>Berlaku <strong data-otp-countdown="${st.sisaDetik}">${Math.floor(st.sisaDetik / 60)} menit ${st.sisaDetik % 60} detik</strong> lagi</span></div>
      <div class="otp-info-row">${ui.icon('shield', 15)} <span>Sisa percobaan <strong>${ui.num(st.sisaPercobaan)}</strong> kali · maksimal ${ui.num(s.percobaan)}</span></div>
    </div>
    <form method="post" action="${base}/portal/reset" class="stack">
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
    <form method="post" action="${base}/portal/reset/kirim-ulang" class="inline" style="margin-top:10px">
      <input type="hidden" name="t" value="${ui.esc(opts.token)}">
      <button class="btn btn-ghost btn-sm btn-block" type="submit">${ui.icon('refresh', 14)} Kirim ulang kode OTP</button>
    </form>`;
  return publik(res, 'Reset Password', kartuPortal(res, {
    judul: 'Reset Password Portal',
    sub: 'Masukkan kode OTP lalu tentukan kata sandi baru Anda.',
    error: opts.error, ok: opts.ok, isi
  }));
}

/* ------------------------------------------------------------------ rute */

r.get('/portal', (req, res) => {
  akunPortal.bersihkanSesi();
  const sesi = akunPortal.sesiDariReq(req);
  if (sesi) return res.send(dashboard(res, sesi, { ok: req.query.ok || '' }));
  res.send(halamanLogin(res, { ok: req.query.ok || '', error: req.query.err || '', username: req.query.u || '' }));
});

/**
 * Halaman **Aplikasi HP** — cara memasang portal sebagai aplikasi:
 *   • Android: unduh APK (WebView shell) atau install PWA dari Chrome,
 *   • iPhone/iPad: Safari → Bagikan → Tambah ke Layar Utama.
 */
r.get('/portal/app', (req, res) => {
  const base = res.locals.base;
  const apkAda = require('fs').existsSync(require('path').join(__dirname, '..', '..', 'public', 'apk', 'billingnet-portal.apk'));
  const body = `
  <div class="card"><div class="card-body">
    <h2 style="margin-top:0">Aplikasi Portal Pelanggan</h2>
    <p class="small muted">Pasang portal sebagai aplikasi di HP. Pelanggan bisa cek tagihan, membayar, dan lapor gangguan
      langsung dari layar utama HP — login memakai akun pelanggan yang diberikan admin.</p>

    <div class="grid-2" style="margin-top:16px">
      <div class="mini-box">
        <h4>${ui.icon('phone', 15)} Android</h4>
        <ul class="small" style="line-height:1.7;padding-left:18px">
          <li><strong>Unduh APK</strong> di bawah, lalu buka file-nya dan izinkan “Instal dari sumber ini”.</li>
          <li>Atau buka <span class="mono">${ui.esc(base)}/portal</span> di Chrome → menu ⋮ → <strong>Instal aplikasi</strong>.</li>
        </ul>
        <p>${apkAda
      ? `<a class="btn btn-primary btn-sm" href="${base}/apk/billingnet-portal.apk" download>${ui.icon('download', 15)} Unduh APK (Android)</a>`
      : '<span class="small muted">Berkas APK belum tersedia di server.</span>'}</p>
        <button type="button" class="btn btn-ghost btn-sm" data-pwa-install>${ui.icon('plus', 14)} Install langsung dari browser</button>
      </div>
      <div class="mini-box">
        <h4>${ui.icon('phone', 15)} iPhone / iPad</h4>
        <ol class="small" style="line-height:1.7;padding-left:18px">
          <li>Buka <span class="mono">${ui.esc(base)}/portal</span> di <strong>Safari</strong>.</li>
          <li>Ketuk tombol <strong>Bagikan</strong> (kotak dengan panah ke atas).</li>
          <li>Pilih <strong>Tambah ke Layar Utama</strong>, lalu <strong>Tambah</strong>.</li>
          <li>Ikon aplikasi muncul di layar utama seperti aplikasi biasa.</li>
        </ol>
        <p class="small muted">Apple tidak mengizinkan pemasangan aplikasi di luar App Store, jadi iPhone memakai
          mode PWA (tampilan penuh tanpa address bar).</p>
      </div>
    </div>

    <div class="alert info" style="margin-top:16px">${ui.icon('info', 17)}
      <span>Semua data (tagihan, pembayaran, gangguan) berasal langsung dari server BillingNet, jadi aplikasi
        tidak menampilkan data lama. Butuh koneksi internet.</span></div>

    <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:14px">
      <a class="btn btn-primary btn-sm" href="${base}/portal">${ui.icon('login', 15)} Masuk Portal Pelanggan</a>
      <a class="btn btn-ghost btn-sm" href="${base}/lapor">${ui.icon('warning', 15)} Lapor Gangguan</a>
      <a class="btn btn-ghost btn-sm" href="${base}/cek">${ui.icon('receipt', 15)} Cek Tagihan</a>
    </div>
  </div></div>`;
  res.send(publik(res, 'Aplikasi HP', body));
});

r.get('/portal/lupa', (req, res) => {
  portalOtp.bersihkan();
  if (!lupaAktif()) {
    return res.send(halamanLogin(res, { error: 'Fitur lupa password sedang dinonaktifkan. Hubungi layanan pelanggan.' }));
  }
  res.send(halamanLupa(res, { ok: req.query.ok || '', error: req.query.err || '', identitas: req.query.u || '' }));
});

r.post('/portal/lupa', async (req, res) => {
  if (!lupaAktif()) {
    return res.send(halamanLogin(res, { error: 'Fitur lupa password sedang dinonaktifkan. Hubungi layanan pelanggan.' }));
  }
  const identitas = String(req.body.identitas || '').trim();
  const cari = portalOtp.cariAkun(identitas);
  if (!cari.ok) return res.send(halamanLupa(res, { error: cari.message, identitas }));
  const out = await portalOtp.kirimOtp(cari.akun, { ip: req.ip, jenis: cari.jenis });
  if (!out.ok) {
    // Kode mungkin sudah terkirim sebelumnya (jeda kirim ulang) → arahkan ke halaman resetnya.
    if (out.token) {
      return res.redirect(`${res.locals.base}/portal/reset?t=${encodeURIComponent(out.token)}&err=${encodeURIComponent(out.message)}`);
    }
    return res.send(halamanLupa(res, { error: out.message, identitas }));
  }
  res.redirect(`${res.locals.base}/portal/reset?t=${encodeURIComponent(out.token)}&ok=${encodeURIComponent(out.message)}`);
});

r.get('/portal/reset', (req, res) => {
  portalOtp.bersihkan();
  const t = String(req.query.t || '').trim();
  if (!t && !lupaAktif()) {
    return res.send(halamanLogin(res, { error: 'Reset password membutuhkan kode OTP. Hubungi layanan pelanggan.' }));
  }
  res.send(halamanReset(res, { token: t, ok: req.query.ok || '', error: req.query.err || '' }));
});

r.post('/portal/reset', async (req, res) => {
  const token = String(req.body.t || '').trim();
  /* `resetDenganOtp` async karena setelah berhasil mengirim WhatsApp
     “kata sandi diperbarui” (permintaan #14). */
  const out = await portalOtp.resetDenganOtp(token, req.body.kode, req.body.sandi, req.body.sandi_ulang);
  if (!out.ok) {
    return res.send(halamanReset(res, { token, error: out.message, kode: String(req.body.kode || '') }));
  }
  akunPortal.hapusSesi(req, res);
  res.redirect(`${res.locals.base}/portal?ok=${encodeURIComponent(out.message)}`);
});

r.post('/portal/reset/kirim-ulang', async (req, res) => {
  const token = String(req.body.t || '').trim();
  const row = portalOtp.otpDariToken(token);
  if (!row) return res.send(halamanReset(res, { token, error: 'Sesi reset tidak dikenal. Silakan minta kode baru lewat Lupa password.' }));
  const jenis = String(row.jenis || 'akun') === 'user' ? 'user' : 'akun';
  const akun = jenis === 'user'
    ? db.prepare("SELECT * FROM users WHERE id = ? AND role = 'pelanggan'").get(row.akun_id)
    : db.prepare('SELECT * FROM pelanggan_akun WHERE id = ?').get(row.akun_id);
  if (!akun || !Number(akun.aktif) || !akun.pelanggan_id) {
    return res.send(halamanReset(res, { token, error: 'Akun portal tidak aktif. Hubungi layanan pelanggan.' }));
  }
  const out = await portalOtp.kirimOtp(akun, { ip: req.ip, jenis });
  const dipakai = out.token || token;   // jeda kirim ulang → tetap memakai kode yang sudah terkirim
  const q = out.ok ? `ok=${encodeURIComponent(out.message)}` : `err=${encodeURIComponent(out.message)}`;
  res.redirect(`${res.locals.base}/portal/reset?t=${encodeURIComponent(dipakai)}&${q}`);
});

r.post('/portal/masuk', (req, res) => {
  const out = akunPortal.cekLogin(req.body.username, req.body.password);
  if (!out.ok) {
    return res.send(halamanLogin(res, { error: out.message, username: req.body.username }));
  }
  const sesi = akunPortal.buatSesi(out.akun.id, req, out.jenis || 'akun');
  const secure = process.env.NODE_ENV === 'production' && String(req.headers['x-forwarded-proto'] || '').includes('https');
  res.cookie(COOKIE, sesi.id, { httpOnly: true, sameSite: 'lax', maxAge: akunPortal.SESI_MS, path: '/', secure });
  res.redirect(`${res.locals.base}/portal`);
});

function keluar(req, res) {
  akunPortal.hapusSesi(req, res);
  res.redirect(`${res.locals.base}/portal?ok=${encodeURIComponent('Anda sudah keluar dari portal.')}`);
}
r.post('/portal/keluar', keluar);
r.get('/portal/keluar', keluar);

module.exports = { r, dashboard, halamanLogin };

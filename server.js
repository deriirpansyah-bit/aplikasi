'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');

const { db, getSetting } = require('./src/db');
const auth = require('./src/auth');
const ui = require('./src/ui');

const app = express();
const PUBLIC_DIR = path.join(__dirname, 'public');

app.disable('x-powered-by');
app.set('trust proxy', true);

/* Simpan body mentah untuk verifikasi signature webhook.
 *
 * PENTING: JANGAN membaca stream untuk request **multipart/form-data**.
 * Menambahkan listener `req.on('data')` membuat stream masuk mode flowing
 * sehingga seluruh body habis dikonsumsi di sini; multer (unggahan Excel) lalu
 * menerima stream yang sudah berakhir dan gagal dengan
 * “Unexpected end of form” → 500 di halaman impor. Webhook memakai JSON /
 * x-www-form-urlencoded, jadi tetap ditangkap seperti sebelumnya.
 */
app.use((req, res, next) => {
  /* Hanya jalur WEBHOOK yang membutuhkan body mentah (verifikasi signature).
     Membaca stream di jalur lain merusak handler yang memakai `express.raw()`
     (mis. unggah gambar `application/octet-stream`) → “stream is not readable”,
     dan membuat multer (impor Excel) menerima stream kosong. */
  /* Callback Winpay SNAP bisa datang di akar domain (`/v1.0/transfer-va/payment`,
     `/v1.0/debit/notify`, `/v1.0/qr/qr-mpm-notify`) — raw body-nya juga harus
     ditangkap untuk verifikasi X-SIGNATURE. */
  if (!/^\/(webhook|mutation\/webhook|v1\.0\/)/.test(String(req.path || ''))) return next();
  let raw = '';
  req.on('data', (chunk) => { if (raw.length < 2e6) raw += chunk.toString('utf8'); });
  req.on('end', () => { req.rawBody = raw; });
  next();
});
app.use(express.urlencoded({ extended: false, limit: '3mb' }));
app.use(express.json({ limit: '3mb' }));

const assetVersion = (() => {
  let newest = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(css|js)$/.test(entry.name)) {
        try { newest = Math.max(newest, fs.statSync(full).mtimeMs); } catch (e) { /* diabaikan */ }
      }
    }
  };
  try { walk(PUBLIC_DIR); } catch (e) { /* diabaikan */ }
  return Math.floor(newest || Date.now()).toString(36);
})();

const notifStmt = db.prepare('SELECT COUNT(*) AS c FROM notifikasi WHERE (user_id = ? OR user_id IS NULL) AND dibaca = 0');

/* Hub WebSocket dashboard real-time (lihat `src/lib/rt.js`). Di-require di sini
   supaya hook `res.on('finish')` di bawah terpasang SEBELUM router: middleware
   yang didaftarkan setelah router tidak akan pernah dijalankan untuk request
   yang sudah dijawab router. */
const rt = require('./src/lib/rt');

/* Setiap perubahan data (POST/PUT/PATCH/DELETE) yang sukses memicu kiriman
   angka terbaru ke dashboard yang sedang terbuka. `dorong()` digabung 300 ms →
   beberapa perubahan beruntun hanya menghasilkan satu hitung + satu kiriman,
   dan tidak pernah menahan response (dijalankan pada event `finish`). */
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    res.on('finish', () => { if (res.statusCode < 400) rt.dorong(); });
  }
  next();
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(auth.attach);
app.use((req, res, next) => {
  /* Origin publik (dipakai variabel {link}/{payment_url}/{urlticket} pada pesan
     WhatsApp bila Setting → Website belum diisi). */
  try {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (host) require('./src/lib/notif').setOrigin(`${proto}://${host}${res.locals.base || ''}`);
  } catch (e) { /* origin opsional */ }
  res.locals.assetVersion = assetVersion;
  res.locals.situsNama = getSetting('situs.nama', 'BillingNet');
  res.locals.logoTeks = getSetting('situs.logo_teks', 'BN');
  res.locals.tagline = getSetting('situs.tagline', '');
  res.locals.situsAlamat = getSetting('situs.alamat', '');
  res.locals.situsTelepon = getSetting('situs.telepon', '');
  res.locals.appVersi = getSetting('app.versi', '1.0.0');
  res.locals.timezone = getSetting('situs.timezone', 'Asia/Jakarta');
  try { res.locals.notifCount = req.user ? notifStmt.get(req.user.id).c : 0; } catch (e) { res.locals.notifCount = 0; }
  next();
});

/* Favicon dinamis: memakai LOGO BILLING (Pengaturan → Logo Billing).
   - logo berupa URL/data URI  → dialihkan (302) ke gambar tersebut
   - logo kosong / nonaktif    → SVG inisial dari Setting Website
   Didaftarkan SEBELUM static agar tidak tertimpa public/favicon.svg. */
app.get(['/favicon.ico', '/assets/favicon.svg'], (req, res) => {
  try {
    const { getSetting } = require('./src/db');
    const logo = String(getSetting('billing.logo', '') || '').trim();
    const aktif = String(getSetting('billing.logo_aktif', '1')) === '1';
    if (logo && aktif && /^(https?:\/\/|data:image\/|\/)/i.test(logo)) {
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.redirect(302, logo);
    }
    const teks = String(getSetting('situs.logo_teks', 'BN') || 'BN').slice(0, 3).toUpperCase();
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#0ea5e9"/><stop offset="1" stop-color="#14b8a6"/>
      </linearGradient></defs>
      <rect width="64" height="64" rx="14" fill="url(#g)"/>
      <text x="32" y="41" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="26"
        font-weight="800" text-anchor="middle" fill="#ffffff">${teks.replace(/[<>&"]/g, '')}</text>
    </svg>`);
  } catch (e) {
    res.status(204).end();
  }
});

app.use('/assets', express.static(PUBLIC_DIR, {
  maxAge: 0,
  setHeaders(res) { res.setHeader('Cache-Control', 'no-cache'); }
}));

/* Berkas PWA & APK berada di akar folder `public` — dilayani di path yang sama
   (relatif terhadap base aplikasi) supaya manifest, service worker, ikon, dan
   berkas APK bisa diakses tanpa awalan /assets. */
const AKAR_PUBLIK = ['icons', 'apk'];
for (const nama of AKAR_PUBLIK) {
  app.use(`/${nama}`, express.static(path.join(PUBLIC_DIR, nama), {
    maxAge: 0,
    setHeaders(res) { res.setHeader('Cache-Control', 'no-cache'); }
  }));
}
/* Manifest & service worker harus di akar (scope SW), bukan di /assets. */
app.get('/manifest.webmanifest', (req, res) => {
  res.type('application/manifest+json');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'manifest.webmanifest'));
});
app.get('/sw.js', (req, res) => {
  res.type('application/javascript');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(PUBLIC_DIR, 'sw.js'));
});

/* Izin granular per aksi (halaman Pengaturan Role) — dicek sebelum router admin. */
app.use(require('./src/lib/izin-rute').jaga);

/**
 * Express 4 tidak menangkap promise yang reject di handler async — dulu ini
 * mematikan seluruh proses (client melihat 502). Bungkus semua handler async
 * agar error diteruskan ke middleware error 500.
 */
function wrapAsyncRouter(router) {
  if (!router || !Array.isArray(router.stack)) return router;
  const bungkus = (layer) => {
    const fn = layer.handle;
    if (typeof fn !== 'function' || fn.length >= 4) return;
    if (fn.constructor && fn.constructor.name === 'AsyncFunction') {
      layer.handle = function (req, res, next) {
        Promise.resolve(fn(req, res, next)).catch(next);
      };
    }
  };
  for (const layer of router.stack) {
    if (layer.route && Array.isArray(layer.route.stack)) layer.route.stack.forEach(bungkus);
    else bungkus(layer);
  }
  return router;
}

/* ------------------------------------------------------------ rute */

const routes = {
  publik: require('./src/routes/publik'),
  auth: require('./src/routes/auth'),
  dashboard: require('./src/routes/dashboard'),
  apiRouter: require('./src/routes/api-router'),
  pelanggan: require('./src/routes/pelanggan'),
  layanan: require('./src/routes/layanan'),
  layananDaftar: require('./src/routes/layanan-daftar'),
  billing: require('./src/routes/billing'),
  keuangan: require('./src/routes/keuangan'),
  tiket: require('./src/routes/tiket'),
  jaringan: require('./src/routes/jaringan'),
  area: require('./src/routes/area'),
  peta: require('./src/routes/peta'),
  penjualan: require('./src/routes/penjualan'),
  inventaris: require('./src/routes/inventaris'),
  sdm: require('./src/routes/sdm'),
  master: require('./src/routes/master'),
  integrasi: require('./src/routes/integrasi'),
  pengaturan: require('./src/routes/pengaturan'),
  webhook: require('./src/routes/webhook'),
  chat: require('./src/routes/chat-ai')
};

/* API publik v1 untuk vendor (autentikasi kunci API sendiri, bukan sesi admin).
   Dipasang paling awal di akar supaya /api/v1/* tidak tertangkap rute publik. */
const apiPublik = require('./src/routes/api-publik');
app.use('/api/v1', apiPublik);
/* Dokumentasi publik tanpa kunci: /api/docs & /api/endpoints */
app.use('/api', apiPublik.dokumentasi);
app.use('/', routes.publik);
app.use('/', require('./src/routes/pelanggan-portal').r);
app.use('/', routes.webhook);
app.get('/login', routes.auth.form);
app.post('/login', routes.auth.submit);
app.post('/logout', routes.auth.logout);
/* Lupa / reset password panel admin (OTP). Handler async dibungkus supaya
   reject dari provider WA/email tidak mematikan proses (Express 4). */
app.get('/lupa', routes.auth.lupaForm);
app.post('/lupa', (req, res, next) => Promise.resolve(routes.auth.lupaSubmit(req, res)).catch(next));
app.get('/reset', routes.auth.resetForm);
app.post('/reset', routes.auth.resetSubmit);
app.post('/reset/kirim-ulang', (req, res, next) => Promise.resolve(routes.auth.resetKirimUlang(req, res)).catch(next));

Object.keys(routes).forEach(k => wrapAsyncRouter(routes[k]));

/* ---------------------------------------------------------------------------
   ROUTER IMPOR EXCEL (multipart) — WAJIB dipasang PALING AWAL di antara rute
   /admin, SEBELUM middleware `auth.verifyCsrf` mana pun.
   Alasannya: pada unggahan multipart, `req.body` (termasuk `_csrf`) baru terisi
   SETELAH multer mem-parse request. `verifyCsrf` global di bawah langsung
   menolak (403 “CSRF token tidak valid”) sebelum body terbaca. Kedua router ini
   memverifikasi CSRF sendiri SESUDAH multer (lihat komentar di masing-masing).
   Path-nya juga statis (/pelanggan/impor, /odp/impor) sehingga tidak boleh
   tertangkap pola /:id pada router pelanggan/area.
--------------------------------------------------------------------------- */
const pelangganImpor = require('./src/routes/pelanggan-impor');
const odcOdpImpor = require('./src/routes/odc-odp-impor');
app.use('/admin', pelangganImpor);
app.use('/admin', odcOdpImpor);

app.use('/admin', auth.verifyCsrf, routes.apiRouter);
app.use('/admin', auth.guard('dashboard'), auth.verifyCsrf, routes.dashboard);
// Tombol “Sinkronkan” di semua dashboard (satu rute untuk semua lingkup).
// `guard` dipasang lebih dulu supaya pengunjung tanpa sesi dialihkan ke login,
// bukan ditolak CSRF; izin per lingkup tetap dicek di dalam route.
app.use('/admin', auth.guard('dashboard'), auth.verifyCsrf, require('./src/routes/sinkron').r);
// Berhenti Langganan didaftarkan SEBELUM routes.pelanggan agar path statisnya
// (/admin/berhenti-langganan) tidak tertangkap pola pelanggan mana pun.
app.use('/admin', auth.verifyCsrf, require('./src/routes/berhenti-langganan').r);
app.use('/admin', auth.verifyCsrf, routes.pelanggan);
app.use('/admin', auth.verifyCsrf, routes.layananDaftar);
app.use('/admin', auth.verifyCsrf, routes.layanan);
app.use('/admin', auth.verifyCsrf, routes.billing);
app.use('/admin', auth.verifyCsrf, require('./src/routes/jadwal'));
app.use('/admin', auth.verifyCsrf, require('./src/routes/isolir-data'));
app.use('/admin', auth.verifyCsrf, require('./src/routes/operator').r);
app.use('/admin', auth.verifyCsrf, routes.keuangan);
// Wallet & topup saldo pelanggan (menu Keuangan → Topup Wallet).
app.use('/admin', auth.verifyCsrf, require('./src/routes/wallet').r);
// Promo harga (Billing & Tagihan): program promo per paket + penerapan ke layanan.
app.use('/admin', auth.verifyCsrf, require('./src/routes/promo').r);
app.use('/admin', auth.verifyCsrf, require('./src/routes/tiket-pasang-baru').r);
app.use('/admin', auth.verifyCsrf, routes.tiket);
app.use('/admin', auth.verifyCsrf, routes.jaringan);
// Menu Port & Pindah Port (ODP / ODC / Fider / OLT) — satu handler untuk semua.
app.use('/admin', auth.verifyCsrf, require('./src/routes/port').r);
// Jaringan → Fider (jalur feeder OLT → ODC, terhubung ke cakupan area).
app.use('/admin', auth.verifyCsrf, require('./src/routes/fider').r);
// Monitoring server (router tidak terhubung → WA grup monitoring).
app.use('/admin', auth.verifyCsrf, require('./src/routes/monitoring-server').r);
/* Dashboard monitoring pelanggan & topologi (pelanggan/ODP/ODC/FIDER/OLT/ROUTER). */
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(require('./src/routes/monitoring-topologi').r));
/* Kirim WhatsApp dari dashboard mana pun (modal + pratinjau + kirim). */
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(require('./src/routes/kirim-wa').r));
/* Dashboard Isolir Pelanggan khusus (data isolir + aksi buka/WA/hapus). */
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(require('./src/routes/isolir-pelanggan').r));
app.use('/admin', auth.verifyCsrf, routes.area);
app.use('/admin', auth.verifyCsrf, routes.peta);
app.use('/admin', auth.verifyCsrf, routes.penjualan);
app.use('/admin', auth.verifyCsrf, routes.inventaris);
app.use('/admin', auth.verifyCsrf, require('./src/routes/sdm-role').r);
/* Absensi & Jadwal Kerja Karyawan didaftarkan SEBELUM routes.sdm agar path
   statis (/absensi/jadwal, /absensi/izin, /absensi/laporan, …) menang atas
   handler /absensi lama di sdm.js. */
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(require('./src/routes/absensi')));
app.use('/admin', auth.verifyCsrf, routes.sdm);
app.use('/admin', auth.verifyCsrf, routes.master);
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(require('./src/routes/api-docs-admin')));
/* Chat AI WhatsApp (inbox, FAQ, analitik, pengaturan) — wajib didaftarkan
   SEBELUM router lain agar `/admin/chat/faq` tidak tertangkap pola lain. */
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(routes.chat.r));
app.use('/admin', auth.verifyCsrf, routes.integrasi);
app.use('/admin', auth.verifyCsrf, routes.pengaturan);
app.use('/admin', auth.verifyCsrf, require('./src/routes/situs-desain').r);
/* Website publik gaya marketplace: teks tampilan + konten (CRUD). */
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(require('./src/routes/situs-tampilan').r));
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(require('./src/routes/situs-konten').r));
/* CMS ringan halaman publik (/admin/situs/cms) — teks & gambar halaman publik. */
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(require('./src/routes/situs-cms').r));
/* Halaman website buatan admin (Ritel/Bisnis/Corporate/Paket/Promo + halaman
   bebas) — didaftarkan SEBELUM pola lain agar `/situs/halaman` tidak tertangkap. */
app.use('/admin', auth.verifyCsrf, wrapAsyncRouter(require('./src/routes/situs-halaman').r));

app.get('/', (req, res) => res.redirect(res.locals.base + '/admin'));

app.use((req, res) => {
  if (req.path.startsWith('/admin')) {
    return res.status(404).send(ui.layoutAdmin(res, {
      title: 'Halaman tidak ditemukan',
      subtitle: req.path,
      body: `<div class="card empty-card"><div class="empty-ico">${ui.icon('search', 32)}</div>
        <h3>404 — Halaman tidak ada</h3><p>Alamat <span class="mono">${ui.esc(req.path)}</span> tidak dikenal.</p>
        <a class="btn btn-primary" href="${res.locals.base}/admin">Kembali ke dashboard</a></div>`
    }));
  }
  res.status(404).send(ui.layoutPublic(res, {
    title: 'Tidak ditemukan',
    body: `<div class="card empty-card"><h3>Halaman tidak ditemukan</h3><p>Periksa kembali alamat yang Anda buka.</p><a class="btn btn-primary" href="${res.locals.base}/">Beranda</a></div>`
  }));
});

app.use((err, req, res, next) => {
  console.error('[error]', err && err.stack ? err.stack : err);
  try {
    db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, detail, ip, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(req.user ? req.user.id : null, req.user ? req.user.nama : '-', 'error', req.path,
      String(err && err.message ? err.message : err), req.ip || '', new Date().toISOString());
  } catch (e) { /* diabaikan */ }
  if (res.headersSent) return;
  const message = String(err && err.message ? err.message : 'Terjadi kesalahan').slice(0, 300);
  if (req.path.startsWith('/admin')) {
    return res.status(500).send(ui.layoutAdmin(res, {
      title: 'Terjadi kesalahan', subtitle: 'Permintaan tidak dapat diselesaikan',
      body: `<div class="card empty-card"><div class="empty-ico">${ui.icon('warning', 32)}</div>
        <h3>Kesalahan server</h3><p class="mono">${ui.esc(message)}</p>
        <a class="btn btn-primary" href="${res.locals.base}/admin">Kembali ke dashboard</a></div>`
    }));
  }
  res.status(500).send(ui.layoutPublic(res, { title: 'Kesalahan', body: `<div class="card empty-card"><h3>Kesalahan server</h3><p class="mono">${ui.esc(message)}</p></div>` }));
});

/* ------------------------------------------------- penjadwal billing */

const billingCore = require('./src/lib/billing');
const isolirCore = require('./src/lib/isolir');
const jadwalCore = require('./src/lib/jadwal');
const pesanJadwal = require('./src/lib/pesan-jadwal');
const { getSetting: readSetting, setSetting: writeSetting } = require('./src/db');

/** Generate tagihan sesuai jadwal (metode satu tanggal / jatuh tempo). */
async function cekJadwalBilling() {
  try {
    const out = await jadwalCore.tickGenerate();
    if (out && out.dibuat) console.log(`[jadwal] ${out.pesan}`);
    else if (out && out.dilewatiJadwal) console.log(`[jadwal] ${out.pesan}`);
  } catch (err) {
    console.error('[jadwal generate]', err.message);
  }
}

/** Pengingat H-N, info jatuh tempo, dan ucapan ulang tahun. */
async function jadwalPengingat() {
  try {
    const out = await jadwalCore.kirimPengingat();
    if (out.pesan.length) console.log('[pengingat]', out.pesan.join(' '));
  } catch (err) {
    console.error('[pengingat]', err.message);
  }
}

/** Kirim antrian pesan untuk semua kanal sesuai jadwal masing-masing. */
async function jadwalPesan() {
  try {
    for (const kanal of pesanJadwal.KANAL_NAMA) {
      const out = await pesanJadwal.proses(kanal);
      if (out.terkirim || out.gagal) console.log(`[pesan ${kanal}] ${out.terkirim} terkirim, ${out.gagal} gagal`);
    }
    pesanJadwal.bersihkan();
  } catch (err) {
    console.error('[pesan]', err.message);
  }
}

/* ------------------------------------------------ penjadwal isolir */

let menjalankanIsolir = false;
async function jadwalIsolir() {
  if (menjalankanIsolir) return;
  try {
    if (readSetting('isolir.jadwal_aktif', '1') !== '1') return;
    menjalankanIsolir = true;
    const out = await isolirCore.jalankan({ actor: 'penjadwal', batas: 40 });
    if (out.diisolir) console.log(`[isolir] ${out.diisolir} layanan diisolir otomatis`);
  } catch (err) {
    console.error('[isolir]', err.message);
  } finally {
    menjalankanIsolir = false;
  }
}

/* Monitoring server: periksa router berkala; router offline → WA grup monitoring. */
let menjalankanMonitoring = false;
async function jadwalMonitoring() {
  if (menjalankanMonitoring) return;
  menjalankanMonitoring = true;
  try {
    const monitoring = require('./src/lib/monitoring');
    const s = monitoring.setelan();
    if (!s.aktif) return;
    // Hormati interval: jangan memeriksa lebih sering dari setelan.
    const terakhir = require('./src/db').getSetting('monitoring.terakhir_at', '');
    if (terakhir) {
      const lewatMenit = (Date.now() - new Date(terakhir).getTime()) / 60000;
      if (lewatMenit < s.intervalMenit) return;
    }
    const out = await monitoring.periksa({});
    if (out && out.ok) console.log(`[monitoring] ${out.message}`);
  } catch (err) {
    console.error('[monitoring]', err.message);
  } finally {
    menjalankanMonitoring = false;
  }
}

/* Backup otomatis (aplikasi & router) — interval diatur di Pengaturan → Backup. */
let menjalankanBackup = false;
async function jadwalBackup() {
  if (menjalankanBackup) return;
  menjalankanBackup = true;
  try {
    const backup = require('./src/lib/backup');
    const outApp = await backup.autoJalan();
    if (outApp && outApp.ok && !outApp.dilewati) console.log(`[backup] ${outApp.message}`);
    const backupRouter = require('./src/lib/backup-router');
    const outR = await backupRouter.autoJalan();
    if (outR && !outR.dilewati) console.log(`[backup-router] ${outR.message}`);
  } catch (err) {
    console.error('[backup]', err.message);
  } finally {
    menjalankanBackup = false;
  }
}

/* Pengingat bulanan “Tanya Isolir 2 Bulan” untuk layanan menunggak > 2 bulan. */
let menjalankanTanyaIsolir = false;
async function jadwalTanyaIsolir() {
  if (menjalankanTanyaIsolir) return;
  menjalankanTanyaIsolir = true;
  try {
    const tanya = require('./src/lib/tanya-isolir');
    if (!tanya.aktif()) return;
    const out = await tanya.jalankan({ batas: 40 });
    if (out.terkirim) console.log(`[tanya-isolir] ${out.message}`);
  } catch (err) {
    console.error('[tanya-isolir]', err.message);
  } finally {
    menjalankanTanyaIsolir = false;
  }
}

/* Tiket gangguan otomatis: layanan AKTIF yang tidak terhubung ke router dibuatkan
   tiket gangguan + WA ke Grup Gangguan (template “Tiket Gangguan Baru (Grup)”). */
let menjalankanTiketOtomatis = false;
async function jadwalTiketOtomatis() {
  if (menjalankanTiketOtomatis) return;
  menjalankanTiketOtomatis = true;
  try {
    const to = require('./src/lib/tiket-otomatis');
    if (!to.setelan().aktif) return;
    const out = await to.autoJalan();
    if (out && !out.dilewati && out.tiketBaru) console.log(`[tiket-otomatis] ${out.pesan}`);
  } catch (err) {
    console.error('[tiket-otomatis]', err.message);
  } finally {
    menjalankanTiketOtomatis = false;
  }
}

/* ---------------------------------------------- jadwal kerja → WA absensi
 * Mengirim jadwal shift HARI BERIKUTNYA ke grup WhatsApp absensi pada jam kirim
 * yang diatur (Pengaturan → Absensi, default 20:00 zona aplikasi). Idempoten:
 * satu tanggal hanya dikirim sekali per hari. Juga menandai ALPHA untuk hari
 * yang sudah lewat tanpa absensi/izin.
 */
let menjalankanJadwalAbsensi = false;
async function jadwalAbsensi() {
  if (menjalankanJadwalAbsensi) return;
  menjalankanJadwalAbsensi = true;
  try {
    const absensi = require('./src/lib/absensi');
    const s = absensi.setelan();
    if (!s.aktif) return;
    const out = await absensi.tickJadwal();
    if (out && !out.dilewati) console.log(`[absensi] jadwal ${out.tanggal} dikirim: ${out.message}`);
    /* Tandai alpha sekali sehari (aman diulang — INSERT ... DO NOTHING). */
    const kunci = 'absensi.alpha_terakhir';
    const { getSetting, setSetting } = require('./src/db');
    const waktu = require('./src/lib/waktu');
    if (getSetting(kunci, '') !== waktu.hariIni()) {
      const a = absensi.tandaiAlpha({ batasHari: 7 });
      setSetting(kunci, waktu.hariIni());
      if (a.jumlah) console.log(`[absensi] ${a.jumlah} absensi alpha ditandai otomatis.`);
    }
  } catch (err) {
    console.error('[absensi]', err.message);
  } finally {
    menjalankanJadwalAbsensi = false;
  }
}

/* ------------------------------------------ monitoring topologi jaringan
 * Periksa koneksi seluruh layanan aktif (kecuali isolir) + router, lalu tandai
 * PELANGGAN/ODP/ODC/FIDER/OLT/ROUTER yang bermasalah & kirim WhatsApp ke grup
 * monitoring. Interval mengikuti setelan `mon_topo.interval_menit`.
 */
let menjalankanMonTopo = false;
async function jadwalMonTopo() {
  if (menjalankanMonTopo) return;
  menjalankanMonTopo = true;
  try {
    const out = require('./src/lib/monitoring-topologi').tick();
    if (out && out.ok) console.log(`[mon-topo] ${out.message}`);
  } catch (err) {
    console.error('[mon-topo]', err.message);
  } finally {
    menjalankanMonTopo = false;
  }
}

/* Jaring pengaman: jangan biarkan satu promise gagal mematikan seluruh aplikasi. */
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err && err.stack ? err.stack : err);
  try {
    db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, detail, ip, created_at)
      VALUES (NULL, 'sistem', 'error', 'promise', ?, '', ?)`)
      .run(String((err && err.message) || err).slice(0, 900), new Date().toISOString());
  } catch (e) { /* diabaikan */ }
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err && err.stack ? err.stack : err);
});

const PORT = process.env.PORT || 3000;
/* `http.createServer(app)` (bukan `app.listen`) supaya hub WebSocket dashboard
   real-time bisa menangani event `upgrade` pada server yang sama — Caddy
   meneruskan upgrade apa adanya ke port aplikasi. */
const server = http.createServer(app);

/* Hub real-time: angka dashboard dikirim ke browser tanpa refresh. Penyedia
   angka didaftarkan modul dashboard (satu sumber dengan render HTML). */
rt.attach(server);
try {
  const dashStat = require('./src/lib/dash-stat');
  rt.sediakan(() => dashStat.snapshot());
} catch (e) {
  console.error('[rt] gagal menyiapkan statistik dashboard:', e.message);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`BillingNet berjalan di port ${PORT}`);
  setTimeout(cekJadwalBilling, 8000);
  setInterval(cekJadwalBilling, 10 * 60 * 1000).unref();
  setTimeout(jadwalIsolir, 20000);
  setInterval(jadwalIsolir, 10 * 60 * 1000).unref();
  setTimeout(jadwalPengingat, 25000);
  setInterval(jadwalPengingat, 10 * 60 * 1000).unref();
  setTimeout(jadwalPesan, 30000);
  setInterval(jadwalPesan, 60 * 1000).unref();
  // Monitoring server dicek tiap menit; interval sebenarnya mengikuti setelan
  // (monitoring.interval_menit) sehingga tidak membanjiri router/WhatsApp.
  setTimeout(jadwalMonitoring, 45000);
  setInterval(jadwalMonitoring, 60 * 1000).unref();
  // Backup otomatis: dicek tiap 10 menit, eksekusi mengikuti interval setelan.
  setTimeout(jadwalBackup, 120000);
  setInterval(jadwalBackup, 10 * 60 * 1000).unref();
  // Tanya isolir 2 bulan: idempoten per bulan per layanan (ref pesan bulanan).
  setTimeout(jadwalTanyaIsolir, 90000);
  setInterval(jadwalTanyaIsolir, 10 * 60 * 1000).unref();
  // Tiket gangguan otomatis: dicek tiap 5 menit, eksekusi mengikuti interval setelan.
  setTimeout(jadwalTiketOtomatis, 100000);
  setInterval(jadwalTiketOtomatis, 5 * 60 * 1000).unref();
  // Jadwal kerja H-1 → grup WhatsApp absensi (dicek tiap menit, kirim sekali/hari).
  setTimeout(jadwalAbsensi, 60000);
  setInterval(jadwalAbsensi, 60 * 1000).unref();
  // Monitoring pelanggan & topologi: dicek tiap menit, eksekusi mengikuti interval setelan.
  setTimeout(jadwalMonTopo, 75000);
  setInterval(jadwalMonTopo, 60 * 1000).unref();
});

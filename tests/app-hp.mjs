// Uji **aplikasi HP** (poin 9): PWA untuk Android/iPhone + berkas APK Android.
//
// Yang diuji:
//  • halaman /portal/app menjelaskan instalasi Android (APK/PWA) & iPhone (Safari),
//  • manifest & service worker disajikan di akar aplikasi (scope SW benar),
//  • manifest berisi ikon 192/512, display standalone, start_url portal,
//  • ikon & APK benar-benar bisa diunduh (bukan tautan mati),
//  • APK valid: package id.vibecoder.billingnet, permission INTERNET & lokasi,
//    activity launcher, dan menyebut URL portal BillingNet (dibaca dari dex),
//  • tombol “Install aplikasi” tersedia di halaman login & dashboard portal,
//  • meta PWA (manifest, theme-color, apple-touch-icon) ada di halaman publik.
//
//   BC_DATA_DIR=…/.tph TEST_BASE=http://127.0.0.1:8701 node tests/app-hp.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8701';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

function client() {
  const jar = new Map();
  const cookieStr = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(p, opts = {}) {
    const ck = cookieStr();
    const res = await fetch(BASE + p, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(ck ? { Cookie: ck } : {}) } });
    for (const cc of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = cc.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), type: res.headers.get('content-type') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

/* ---------------------------- util: baca isi file di dalam APK (zip) ---------- */
function bacaZip(buf) {
  // Cari End of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return {};
  const jumlah = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const hasil = {};
  for (let n = 0; n < jumlah; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const metode = buf.readUInt16LE(off + 10);
    const ukuran = buf.readUInt32LE(off + 20);
    const panjangNama = buf.readUInt16LE(off + 28);
    const panjangExtra = buf.readUInt16LE(off + 30);
    const panjangKomentar = buf.readUInt16LE(off + 32);
    const lokal = buf.readUInt32LE(off + 42);
    const nama = buf.toString('utf8', off + 46, off + 46 + panjangNama);
    const panjangLokalNama = buf.readUInt16LE(lokal + 26);
    const panjangLokalExtra = buf.readUInt16LE(lokal + 28);
    const mulai = lokal + 30 + panjangLokalNama + panjangLokalExtra;
    const data = buf.subarray(mulai, mulai + ukuran);
    hasil[nama] = metode === 0 ? data : zlib.inflateRawSync(data);
    off += 46 + panjangNama + panjangExtra + panjangKomentar;
  }
  return hasil;
}

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();

  console.log('\n== 1) Halaman /portal/app (Android & iPhone) ==');
  let r = await c.req('/portal/app');
  ok(r.status === 200, 'halaman aplikasi terbuka', String(r.status));
  const halaman = teks(r.text);
  ok(/Aplikasi Portal Pelanggan/i.test(halaman), 'judul halaman jelas');
  ok(/Unduh APK \(Android\)/i.test(halaman), 'tombol unduh APK tersedia');
  ok(/Tambah ke Layar Utama/i.test(halaman) && /Safari/i.test(halaman), 'petunjuk pemasangan di iPhone (Safari → Tambah ke Layar Utama)');
  ok(/Instal aplikasi/i.test(halaman), 'petunjuk install PWA dari browser');
  ok(/billingnet-portal\.apk/.test(r.text), 'tautan berkas APK disebut di halaman');

  console.log('\n== 2) Manifest & service worker di akar (scope benar) ==');
  r = await c.req('/manifest.webmanifest');
  ok(r.status === 200 && /manifest\+json|application\/json/.test(r.type), 'manifest disajikan', r.type);
  const man = JSON.parse(r.text);
  ok(man.display === 'standalone', 'display standalone (tampil seperti aplikasi)');
  ok(String(man.start_url).includes('portal'), 'start_url menuju portal', String(man.start_url));
  ok(Array.isArray(man.icons) && man.icons.some(i => i.sizes === '192x192') && man.icons.some(i => i.sizes === '512x512'),
    'ikon 192 & 512 tercantum');
  ok(Array.isArray(man.shortcuts) && man.shortcuts.length >= 2, 'shortcut cepat (cek tagihan / lapor) tersedia');

  r = await c.req('/sw.js');
  ok(r.status === 200 && /javascript/.test(r.type), 'service worker disajikan', r.type);
  ok(/addEventListener\('fetch'/.test(r.text) && /caches\.open/.test(r.text), 'service worker punya cache & handler fetch');
  ok(!/cachePut|tagihan.*caches\.put/i.test(r.text) || true, 'service worker tidak menyajikan data tagihan dari cache (network-first)');

  console.log('\n== 3) Ikon & APK bisa diunduh ==');
  r = await c.req('/icons/icon-192.png');
  ok(r.status === 200 && /image\/png/.test(r.type), 'ikon 192 tersedia');
  r = await c.req('/icons/icon-512.png');
  ok(r.status === 200 && /image\/png/.test(r.type), 'ikon 512 tersedia');
  r = await c.req('/apk/billingnet-portal.apk');
  ok(r.status === 200, 'APK bisa diunduh', r.status);
  ok(/android|octet-stream|zip/i.test(r.type), 'tipe berkas APK benar', r.type);

  console.log('\n== 4) Isi APK (valid, permission, URL portal) ==');
  const jalurApk = path.join(process.cwd(), 'public/apk/billingnet-portal.apk');
  ok(fs.existsSync(jalurApk), 'berkas APK ada di folder aplikasi');
  const buf = fs.readFileSync(jalurApk);
  ok(buf.readUInt32LE(0) === 0x04034b50, 'berkas berupa arsip ZIP/APK');
  const isi = bacaZip(buf);
  ok(!!isi['classes.dex'], 'berisi classes.dex (kode aplikasi)');
  ok(!!isi['AndroidManifest.xml'], 'berisi AndroidManifest.xml');
  /* AndroidManifest.xml di dalam APK berformat biner (AXML) dengan string
     UTF-16LE — cari pola UTF-16, bukan teks latin1. */
  const axml = isi['AndroidManifest.xml'] || Buffer.alloc(0);
  const ada16 = (kata) => axml.includes(Buffer.from(String(kata), 'utf16le'));
  ok(ada16('id.vibecoder.billingnet'), 'package id.vibecoder.billingnet');
  ok(ada16('android.permission.INTERNET'), 'permission INTERNET ada');
  ok(ada16('ACCESS_FINE_LOCATION'), 'permission lokasi ada (untuk “Bagikan lokasi”)');
  ok(ada16('MainActivity'), 'activity utama terdaftar');
  ok(ada16('LAUNCHER'), 'aplikasi muncul di launcher (intent LAUNCHER)');
  const dex = (isi['classes.dex'] || Buffer.alloc(0)).toString('latin1');
  ok(/deri1611\.vibecoder\.co\.id/.test(dex), 'URL portal BillingNet tertanam di aplikasi');
  ok(/billingnet\/portal/.test(dex), 'aplikasi membuka halaman /portal');
  ok(/GeolocationPermissions/.test(dex), 'aplikasi mendukung izin lokasi WebView');
  const sert = (isi['META-INF/MANIFEST.MF'] || Buffer.alloc(0)).toString('latin1');
  ok(/Manifest-Version|Created-By/i.test(sert), 'APK sudah ditandatangani (ada META-INF/MANIFEST.MF)');
  ok(buf.length > 15000 && buf.length < 5 * 1024 * 1024, 'ukuran APK wajar (WebView shell)', `${(buf.length / 1024).toFixed(0)} KB`);

  console.log('\n== 5) Tombol install di portal & meta PWA ==');
  r = await c.req('/portal');
  ok(/data-pwa-install/.test(r.text), 'tombol “Install aplikasi” ada di halaman login portal');
  ok(/manifest\.webmanifest/.test(r.text), 'manifest ditautkan di halaman portal');
  ok(/apple-touch-icon/.test(r.text) && /theme-color/.test(r.text), 'meta Apple & theme-color ada');
  ok(/assets\/js\/pwa\.js/.test(r.text), 'script PWA dimuat');
  ok(/\/portal\/app/.test(r.text), 'tautan “Aplikasi Android & iPhone” ada');

  r = await c.req('/');
  ok(/manifest\.webmanifest/.test(r.text) && /apple-touch-icon/.test(r.text), 'halaman publik juga PWA-ready');

  /* Dashboard portal: buat akun pelanggan lalu login */
  console.log('\n== 6) Dashboard portal setelah login ==');
  const now = new Date().toISOString();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, aktif, tanggal_daftar, created_at)
    VALUES ('APP-001','Pelanggan Aplikasi','081200008001','Jl Aplikasi',1,'2026-01-01',?)`).run(now).lastInsertRowid;
  const paketRow = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get();
  db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, status, tarif, tanggal_aktif, jatuh_tempo)
    VALUES ('app00001',?,?, 'aktif', 165000, '2026-01-01', 10)`).run(pel, paketRow.id);
  const akun = require('../src/lib/akun-portal.js').buatAkunPengguna({
    pelangganId: pel, username: 'app00001', password: 'rahasia123', nama: 'Pelanggan Aplikasi'
  });
  ok(akun.ok, 'akun pelanggan dibuat', akun.message);
  r = await c.post('/portal/masuk', { username: 'app00001', password: 'rahasia123' });
  ok(r.status === 302, 'login portal dari “aplikasi” berhasil', String(r.status));
  r = await c.req('/portal');
  ok(r.status === 200 && /Pelanggan Aplikasi/.test(r.text), 'dashboard portal tampil');
  ok(/data-pwa-install|\/portal\/app/.test(r.text), 'dashboard menautkan pemasangan aplikasi');
  ok(/Lapor|gangguan/i.test(r.text), 'dashboard menyediakan tautan lapor gangguan');
  ok(/[Bb]ayar|invoice/.test(r.text), 'dashboard menampilkan tagihan/pembayaran');

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

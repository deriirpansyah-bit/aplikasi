/**
 * Uji end-to-end integrasi BillingNet ⇄ WaGateway.
 *
 * Menjalankan server WaGateway sungguhan (folder ../wagateway) lalu memakai modul
 * integrasi BillingNet apa adanya — persis jalur yang dipakai tombol
 * “Test Koneksi” dan “Test Pesan” di halaman Integrasi → WhatsApp.
 *
 * Jalankan (satu panggilan Bash, karena /tmp tidak persisten antar perintah):
 *   cd billingnet && BC_DATA_DIR=/tmp/bnx node tests/wa-wagateway.mjs
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(process.cwd(), '..');
const WG_DIR = path.join(ROOT, 'wagateway');
const WG_DATA = process.env.WG_DATA_DIR_TEST || '/tmp/wg-int/srv';
const PORT = Number(process.env.WG_PORT_TEST || 8399);
const BASE_WG = `http://127.0.0.1:${PORT}`;

let lulus = 0, gagal = 0;
const gagalDaftar = [];
function cek(nama, syarat, tambahan = '') {
  if (syarat) { lulus++; console.log('  ✓', nama); }
  else { gagal++; gagalDaftar.push(nama); console.log('  ✗', nama, tambahan ? '→ ' + tambahan : ''); }
}
const tunggu = (ms) => new Promise(r => setTimeout(r, ms));

async function tungguHidup(url, batasMs = 60000) {
  const mulai = Date.now();
  while (Date.now() - mulai < batasMs) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (r.status < 500) return true;
    } catch (e) { /* belum siap */ }
    await tunggu(700);
  }
  return false;
}

// ------------------------------------------------------------------ siapkan data uji
fs.rmSync(WG_DATA, { recursive: true, force: true });
fs.mkdirSync(WG_DATA, { recursive: true });

const APP = path.resolve(process.cwd());
const { db, nowISO } = require(path.join(APP, 'src/db'));
const wa = require(path.join(APP, 'src/integrations/wa'));

console.log('\n[1] Menjalankan server WaGateway');
const srv = spawn(process.execPath, ['server.js'], {
  cwd: WG_DIR,
  env: { ...process.env, WG_DATA_DIR: WG_DATA, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logSrv = '';
srv.stdout.on('data', d => { logSrv += d.toString(); });
srv.stderr.on('data', d => { logSrv += d.toString(); });

const hidup = await tungguHidup(BASE_WG + '/login');
cek('server WaGateway hidup di ' + BASE_WG, hidup, logSrv.slice(-300));
if (!hidup) { srv.kill(); process.exit(1); }

// token device pertama (dibuat seed) + mode simulasi supaya pengiriman bisa diuji tanpa QR
const D = require(path.join(WG_DIR, 'node_modules', 'better-sqlite3'));
const wg = new D(path.join(WG_DATA, 'wagateway.sqlite'));
const perangkat = wg.prepare('SELECT id, nama, token FROM devices ORDER BY id LIMIT 1').get();
wg.prepare("UPDATE settings SET value = 'simulasi' WHERE key = 'wa.mode'").run();
wg.prepare('UPDATE devices SET webhook_aktif = 0').run();
cek('deploy WaGateway punya device dengan token', !!perangkat && String(perangkat.token).startsWith('wgt_'), JSON.stringify(perangkat));

// akun WhatsApp BillingNet untuk SETIAP vendor yang didukung
db.prepare('DELETE FROM wa_akun').run();
const ins = db.prepare(`INSERT INTO wa_akun (nama,nomor,vendor,tujuan,status,token,domain_api,sender,keterangan,webhook_key,koneksi_status,created_at)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
const VENDOR_UJI = ['wagateway', 'weagate', 'starsender', 'generik'];
for (const v of VENDOR_UJI) {
  ins.run('Akun ' + v, '6281234567890', v, 'semua', 1, perangkat.token, BASE_WG, '6281234567890', '', 'k-' + v, 'belum', nowISO());
}

// ------------------------------------------------------------------ [2] kirim pesan tiap vendor
console.log('\n[2] Test Pesan (kirim) untuk setiap vendor');
for (const akun of wa.akunSemua()) {
  const out = await wa.kirimViaAkun(akun, '081234567890', 'Tes koneksi BillingNet via ' + akun.vendor);
  const pesan = String(out.message || '');
  cek('kirim vendor ' + akun.vendor + ' → sukses', out.ok === true, pesan.slice(0, 180));
  cek('vendor ' + akun.vendor + ' → pesan bukan galat CSRF/bad request',
    !/csrf|bad request|tidak valid\. muat ulang/i.test(pesan), pesan.slice(0, 120));
  cek('vendor ' + akun.vendor + ' → pesan menyebut terkirim', /terkirim/i.test(pesan), pesan.slice(0, 120));
}

// ------------------------------------------------------------------ [3] test koneksi tiap vendor
console.log('\n[3] Test Koneksi untuk setiap vendor');
for (const akun of wa.akunSemua()) {
  const out = await wa.testAkun(akun);
  cek('test koneksi vendor ' + akun.vendor + ' → online', out.ok === true, String(out.message).slice(0, 180));
  const baris = db.prepare('SELECT koneksi_status, koneksi_pesan FROM wa_akun WHERE id = ?').get(akun.id);
  cek('koneksi_status vendor ' + akun.vendor + ' tersimpan = online', baris && baris.koneksi_status === 'online', JSON.stringify(baris));
}

// ------------------------------------------------------------------ [4] log integrasi & jejak di WaGateway
console.log('\n[4] Log integrasi BillingNet & log API WaGateway');
const log = db.prepare("SELECT aksi, status, pesan FROM log_integrasi WHERE layanan = 'whatsapp' ORDER BY id DESC LIMIT 60").all();
const logKirim = log.filter(l => /^kirim /.test(String(l.aksi)));
const logTes = log.filter(l => /^test koneksi /.test(String(l.aksi)));
for (const v of VENDOR_UJI) {
  cek('log_integrasi mencatat "kirim" untuk vendor ' + v,
    logKirim.some(l => String(l.aksi).includes('via Akun ' + v) || String(l.aksi).includes('via akun ' + v)),
    logKirim.map(l => l.aksi).join(' | ').slice(0, 200));
}
cek('log_integrasi mencatat test koneksi (minimal 3 vendor)', logTes.length >= 3, String(logTes.length));
cek('tidak ada catatan gagal CSRF/bad request di log',
  !log.some(l => /csrf|bad request/i.test(String(l.pesan))),
  log.filter(l => /csrf|bad request/i.test(String(l.pesan))).map(l => l.pesan).join(' | ').slice(0, 200));

const apiLog = wg.prepare('SELECT metode, path, status FROM api_log ORDER BY id DESC LIMIT 60').all();
const pathDipakai = [...new Set(apiLog.map(r => r.metode + ' ' + r.path))];
cek('WaGateway menerima POST /api/send-message (kontrak wagateway & weagate)',
  pathDipakai.includes('POST /api/send-message'), pathDipakai.join(', '));
cek('WaGateway menerima POST /api/send (kontrak StarSender)', pathDipakai.includes('POST /api/send'));
cek('WaGateway menerima POST /send (kontrak generik)', pathDipakai.includes('POST /send'));
cek('WaGateway menerima POST /api/device-status (tes koneksi)', pathDipakai.includes('POST /api/device-status'));

const pesanMasuk = wg.prepare("SELECT COUNT(*) AS n FROM pesan WHERE arah = 'keluar' AND status = 'terkirim'").get().n;
cek('WaGateway benar-benar mencatat pesan keluar terkirim (mode simulasi)', pesanMasuk >= VENDOR_UJI.length,
  pesanMasuk + ' pesan');

// ------------------------------------------------------------------ [5] perangkat belum terhubung → pesan jujur (bukan bad request)
console.log('\n[5] Mode nyata tanpa QR → galat jujur');
wg.prepare("UPDATE settings SET value = 'nyata' WHERE key = 'wa.mode'").run();
for (const akun of wa.akunSemua()) {
  const out = await wa.kirimViaAkun(akun, '081234567890', 'Tes saat perangkat belum terhubung');
  const pesan = String(out.message || '');
  cek('vendor ' + akun.vendor + ' saat belum terhubung → ditolak dengan alasan jelas',
    out.ok === false && /terhubung|terputus|QR|pindai/i.test(pesan), pesan.slice(0, 160));
  cek('vendor ' + akun.vendor + ' → bukan CSRF/bad request',
    !/csrf|bad request/i.test(pesan), pesan.slice(0, 120));
}
wg.prepare("UPDATE settings SET value = 'simulasi' WHERE key = 'wa.mode'").run();

// ------------------------------------------------------------------ [6] kejadian nyata aplikasi: notifikasi tagihan
console.log('\n[6] Jalur nyata aplikasi (event tagihan) memakai akun WaGateway');
db.prepare("UPDATE wa_akun SET status = 0").run();
db.prepare("UPDATE wa_akun SET status = 1 WHERE vendor = 'wagateway'").run();
const hasilKirimApp = await wa.send('6281234567890', 'Tagihan uji integrasi WaGateway.', { tujuan: 'tagihan' });
cek('wa.send() (jalur notifikasi tagihan aplikasi) berhasil lewat akun WaGateway',
  hasilKirimApp.ok === true, String(hasilKirimApp.message).slice(0, 160));
const akunTerpakai = (hasilKirimApp.akun && hasilKirimApp.akun.vendor) || '';
cek('wa.send() memakai akun yang aktif (wagateway)', akunTerpakai === 'wagateway', akunTerpakai);

// ------------------------------------------------------------------ [7] kontrak & tampilan
console.log('\n[7] Kontrak vendor & tampilan pengaturan');
cek('VENDOR memuat wagateway', wa.VENDOR && wa.VENDOR.wagateway === 'WaGateway (self-hosted)', JSON.stringify(wa.VENDOR && Object.keys(wa.VENDOR)));
const hintHtml = fs.readFileSync(path.join(APP, 'src/routes/wa-gateway.js'), 'utf8');
cek('hint token WaGateway ada di form akun', /wagateway:\s*'Token device dari panel WaGateway/.test(hintHtml));
cek('datalist domain memuat domain WaGateway', /deri1611\.vibecoder\.co\.id\/wagateway/.test(hintHtml));
const hintJs = fs.readFileSync(path.join(APP, 'public/js/whatsapp.js'), 'utf8');
cek('hint klien untuk wagateway ada', /wagateway:\s*\{/.test(hintJs));
cek('klien tidak menimpa domain yang diketik untuk wagateway', /vendor\.value === 'wagateway'/.test(hintJs));

// ------------------------------------------------------------------ [8] mode simulasi dimatikan lagi
console.log('\n[8] Bersih-bersih');
const sisa = db.prepare("SELECT COUNT(*) AS n FROM log_integrasi WHERE layanan = 'whatsapp'").get().n;
cek('log integrasi tetap tersimpan untuk audit', sisa > 0, String(sisa));

srv.kill();
await tunggu(400);
if (srv.exitCode && srv.exitCode !== 0) console.log('catatan: server keluar dengan kode', srv.exitCode);

console.log('\n===============================================');
console.log(`LULUS: ${lulus} · GAGAL: ${gagal}`);
if (gagal) { console.log('Gagal:'); gagalDaftar.forEach(g => console.log(' - ' + g)); }
console.log('===============================================');
process.exit(gagal ? 1 : 0);

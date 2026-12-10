/**
 * Uji UI integrasi: BillingNet (browser) → WaGateway (server sungguhan).
 *
 * Membuktikan apa yang dilaporkan pemilik aplikasi: “error bad-request saat coba kirim
 * pesan lewat Tes” kini TIDAK terjadi lagi, dan pesan benar-benar diterima WaGateway.
 *
 * NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *   BC_DATA_DIR=/tmp/biu TEST_BASE=http://127.0.0.1:PORT WG_PORT_TEST=8398 SHOT_DIR=/tmp/shots node tests/wa-wagateway-ui.cjs
 */
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE;
const APP = path.resolve(__dirname, '..');
const ROOT = path.resolve(APP, '..');
const WG_DIR = path.join(ROOT, 'wagateway');
const WG_DATA = process.env.WG_DATA_DIR_TEST || '/tmp/wg-int-ui/srv';
const WG_PORT = Number(process.env.WG_PORT_TEST || 8398);
const WG = `http://127.0.0.1:${WG_PORT}`;
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
fs.mkdirSync(SHOT, { recursive: true });

let lulus = 0, gagal = 0;
const gagalDaftar = [];
const cek = (nama, syarat, tambahan = '') => {
  if (syarat) { lulus++; console.log('  ✓', nama); }
  else { gagal++; gagalDaftar.push(nama); console.log('  ✗', nama, tambahan ? '→ ' + tambahan : ''); }
};
const tunggu = ms => new Promise(r => setTimeout(r, ms));

async function hidup(url, batas = 60000) {
  const mulai = Date.now();
  while (Date.now() - mulai < batas) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(3000) }); if (r.status < 500) return true; } catch (e) { }
    await tunggu(600);
  }
  return false;
}

(async () => {
  fs.rmSync(WG_DATA, { recursive: true, force: true });
  fs.mkdirSync(WG_DATA, { recursive: true });
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: WG_DIR, env: { ...process.env, WG_DATA_DIR: WG_DATA, PORT: String(WG_PORT) }, stdio: 'ignore',
  });
  const siap = await hidup(WG + '/login');
  cek('server WaGateway siap untuk uji UI', siap);
  if (!siap) { srv.kill(); process.exit(1); }

  const D = require(path.join(WG_DIR, 'node_modules', 'better-sqlite3'));
  const wg = new D(path.join(WG_DATA, 'wagateway.sqlite'));
  const dev = wg.prepare('SELECT * FROM devices ORDER BY id LIMIT 1').get();
  wg.prepare("UPDATE settings SET value = 'simulasi' WHERE key = 'wa.mode'").run();

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const galatKonsol = [];
  page.on('pageerror', e => galatKonsol.push(String(e.message)));

  console.log('\n[1] Login BillingNet & buka Integrasi → WhatsApp');
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
  await page.fill('#username', 'admin').catch(async () => { await page.fill('input[name="username"]', 'admin'); });
  await page.fill('#password', 'admin123').catch(async () => { await page.fill('input[name="password"]', 'admin123'); });
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('button[type="submit"]')]);
  cek('masuk panel BillingNet', !page.url().includes('/login'), page.url());

  await page.goto(BASE + '/admin/integrasi/whatsapp', { waitUntil: 'domcontentloaded' });
  cek('halaman WhatsApp Gateway terbuka', await page.locator('text=Manajemen Akun').first().isVisible().catch(() => false)
    || await page.locator('table').first().isVisible());

  console.log('\n[2] Tambah akun vendor WaGateway lewat modal');
  await page.click('#btn-akun-baru');
  await page.waitForTimeout(400);
  await page.fill('#form-akun [name="nama"]', 'WaGateway Produksi');
  await page.fill('#form-akun [name="nomor"]', '628110002222');
  await page.selectOption('#form-akun [name="vendor"]', 'wagateway');
  await page.waitForTimeout(250);
  const opsiVendor = await page.evaluate(() => [...document.querySelectorAll('#form-akun [name="vendor"] option')].map(o => o.value));
  cek('pilihan vendor memuat "wagateway"', opsiVendor.includes('wagateway'), opsiVendor.join(','));
  const hintApi = await page.locator('#hint-api').innerText();
  cek('petunjuk kontrak WaGateway tampil di modal', /WaGateway/i.test(hintApi) && /send-message/i.test(hintApi), hintApi.slice(0, 120));
  const domainSetelahPilih = await page.inputValue('#form-akun [name="domain_api"]');
  cek('domain tidak dipaksa ke domain vendor lain', domainSetelahPilih === '' || /wagateway|http/.test(domainSetelahPilih), domainSetelahPilih);

  await page.fill('#form-akun [name="token"]', dev.token);
  await page.fill('#form-akun [name="domain_api"]', WG);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.click('#form-akun button[type="submit"]'),
  ]);
  cek('akun tersimpan (flash sukses)', /ditambahkan|diperbarui/i.test(await page.locator('.flash').first().innerText().catch(() => '')) ||
    (await page.locator('table').first().innerText()).includes('WaGateway Produksi'));
  const teksTabel = await page.locator('table').first().innerText();
  cek('tabel akun menampilkan vendor WaGateway', /WaGateway/i.test(teksTabel), teksTabel.slice(0, 120));

  // id akun dari tombol test pesan
  const idAkun = await page.evaluate(() => {
    const b = document.querySelector('[data-test-akun]');
    return b ? b.getAttribute('data-test-akun') : '';
  });
  cek('tombol Test Pesan tersedia untuk akun', !!idAkun, idAkun);

  console.log('\n[3] Test Koneksi (tombol) → WaGateway');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.click(`form[action$="/whatsapp/${idAkun}/test"] button`),
  ]);
  const flashKoneksi = await page.locator('.flash').first().innerText().catch(() => '');
  cek('Test Koneksi berhasil (bukan bad-request/CSRF)', /terhubung/i.test(flashKoneksi) && !/csrf|bad request/i.test(flashKoneksi), flashKoneksi.slice(0, 160));
  cek('pesan koneksi menyebut WaGateway', /WaGateway/i.test(flashKoneksi), flashKoneksi.slice(0, 160));

  console.log('\n[4] Test Pesan (kirim) → WaGateway');
  await page.click(`[data-test-akun="${idAkun}"]`);
  await page.waitForTimeout(400);
  await page.fill('#form-test [name="nomor"]', '081234567890');
  await page.fill('#form-test [name="pesan"]', 'Tes koneksi BillingNet — pesan dari browser.');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.click('#form-test button[type="submit"]'),
  ]);
  const flashKirim = await page.locator('.flash').first().innerText().catch(() => '');
  cek('Test Pesan sukses', /terkirim/i.test(flashKirim), flashKirim.slice(0, 200));
  cek('Test Pesan TIDAK menampilkan bad-request/CSRF', !/bad request|csrf/i.test(flashKirim), flashKirim.slice(0, 200));
  await page.screenshot({ path: path.join(SHOT, 'bn-wa-wagateway.png'), fullPage: true });

  console.log('\n[5] Bukti pesan benar-benar diterima WaGateway');
  await tunggu(500);
  const pesan = wg.prepare("SELECT nomor, isi, status, sumber FROM pesan ORDER BY id DESC LIMIT 3").all();
  cek('WaGateway mencatat pesan keluar dari BillingNet',
    pesan.some(p => /pesan dari browser/i.test(String(p.isi)) && p.status === 'terkirim'), JSON.stringify(pesan).slice(0, 240));
  cek('nomor tujuan dinormalkan ke 62…', pesan.some(p => p.nomor === '6281234567890'), JSON.stringify(pesan.map(p => p.nomor)));
  const log = wg.prepare('SELECT metode, path, status FROM api_log ORDER BY id DESC LIMIT 10').all();
  cek('WaGateway menerima POST /api/device-status & /api/send-message',
    log.some(l => l.path === '/api/device-status') && log.some(l => l.path === '/api/send-message'), JSON.stringify(log));
  cek('tidak ada 403 CSRF pada log API WaGateway', !log.some(l => l.status === 403), JSON.stringify(log));

  console.log('\n[6] Mode nyata (belum QR) → pesan jujur, bukan bad-request');
  wg.prepare("UPDATE settings SET value = 'nyata' WHERE key = 'wa.mode'").run();
  await page.goto(BASE + '/admin/integrasi/whatsapp', { waitUntil: 'domcontentloaded' });
  await page.click(`[data-test-akun="${idAkun}"]`);
  await page.waitForTimeout(400);
  await page.fill('#form-test [name="nomor"]', '081234567890');
  await page.fill('#form-test [name="pesan"]', 'Tes saat perangkat belum terhubung.');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.click('#form-test button[type="submit"]'),
  ]);
  const flashGagal = await page.locator('.flash').first().innerText().catch(() => '');
  cek('ditolak dengan alasan jelas (terhubung/QR)', /terhubung|terputus|QR|pindai/i.test(flashGagal), flashGagal.slice(0, 200));
  cek('bukan bad-request/CSRF', !/bad request|csrf/i.test(flashGagal), flashGagal.slice(0, 160));

  console.log('\n[7] Tampilan mobile');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + '/admin/integrasi/whatsapp', { waitUntil: 'domcontentloaded' });
  const lebih = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  cek('halaman WhatsApp Gateway tanpa overflow di mobile', lebih <= 1, 'selisih ' + lebih + 'px');
  await page.click('#btn-akun-baru');
  await page.waitForTimeout(400);
  await page.selectOption('#form-akun [name="vendor"]', 'wagateway');
  await page.waitForTimeout(200);
  const overflowModal = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  cek('modal akun tanpa overflow saat vendor wagateway', overflowModal <= 1, 'selisih ' + overflowModal + 'px');
  await page.screenshot({ path: path.join(SHOT, 'bn-wa-wagateway-mobile.png'), fullPage: false });
  cek('tidak ada error JS di halaman', galatKonsol.length === 0, galatKonsol.slice(0, 2).join(' | '));

  await browser.close();
  srv.kill();
  console.log('\n===============================================');
  console.log(`LULUS: ${lulus} · GAGAL: ${gagal}`);
  if (gagal) { console.log('Gagal:'); gagalDaftar.forEach(g => console.log(' - ' + g)); }
  console.log('Screenshot:', SHOT);
  console.log('===============================================');
  process.exit(gagal ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });

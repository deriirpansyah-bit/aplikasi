// Uji tampilan & interaksi integrasi **Winpay SNAP** di browser:
//  • vendor Winpay (SNAP) ada di modal Tambah Gateway;
//  • kartu “Kredensial Winpay SNAP” menampilkan Client ID (X-PARTNER-ID),
//    URL Callback, dan **RSA Public Key merchant** (turunan private key) —
//    nilai yang diminta modal “Setting API SNAP (BI)” di dashboard Winpay;
//  • label field berubah sesuai vendor (Client ID / RSA Private Key);
//  • tombol Salin benar-benar menyalin ke clipboard;
//  • tes koneksi dari halaman: sukses dengan kredensial benar (server Winpay
//    tiruan memverifikasi signature), gagal jujur bila private key salah;
//  • desktop & mobile tanpa overflow, tanpa error konsol.
const { chromium } = require('playwright');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8233';
const DATA_DIR = process.env.BC_DATA_DIR;
const WINPAY_PORT = Number(process.env.FAKE_WINPAY_PORT || 29911);
const SHOT_DIR = process.env.SHOT_DIR || '';
const PARTNER_ID = '7d65af2e-6641-4021-bd49-f18691940429';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

const keys = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});
const state = { panggilan: [], publikKey: keys.publicKey };

function sha256hex(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex').toLowerCase(); }

function mulaiWinpay() {
  const http = require('http');
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const path = String(req.url || '').split('?')[0];
      const h = req.headers;
      const sts = ['POST', path, sha256hex(raw || ''), String(h['x-timestamp'] || '')].join(':');
      let valid = false;
      try {
        valid = crypto.createVerify('RSA-SHA256').update(sts).verify(state.publikKey, Buffer.from(String(h['x-signature'] || ''), 'base64'));
      } catch (e) { valid = false; }
      state.panggilan.push({ path, valid });
      res.writeHead(valid ? 200 : 401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(valid
        ? { responseCode: path.endsWith('generate') ? '2004700' : '2005100', responseMessage: 'Success', latestTransactionStatus: '07' }
        : { responseCode: '4014700', responseMessage: 'Invalid signature' }));
    });
  });
  return new Promise((r) => server.listen(WINPAY_PORT, '127.0.0.1', () => r({ close: () => new Promise((x) => server.close(x)) })));
}

(async () => {
  const win = await mulaiWinpay();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const konsol = [];
  page.on('console', (m) => { if (m.type() === 'error') konsol.push(m.text()); });
  page.on('pageerror', (e) => konsol.push('pageerror: ' + e.message));
  const ctx = page.context();
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await page.click('button[type="submit"]');
  await page.waitForLoadState('networkidle');

  console.log('\n== 1) Modal Tambah Gateway: vendor Winpay & label field ==');
  await page.goto(BASE + '/admin/integrasi/payment');
  await page.waitForLoadState('networkidle');
  ok(await page.locator('#kartu-winpay').count() === 1, 'kartu Kredensial Winpay SNAP ada');
  await page.locator('#btn-gateway-baru').click();
  await page.waitForSelector('#modal-gateway[open]', { timeout: 5000 });
  const opsiVendor = await page.locator('#f-vendor option').allInnerTexts();
  ok(opsiVendor.some((t) => /Winpay/.test(t)), 'vendor Winpay (SNAP) ada di pilihan', opsiVendor.join('|'));
  await page.selectOption('#f-vendor', 'winpay');
  await page.waitForTimeout(200);
  const labelApi = await page.locator('[data-pg-api-label]').innerText();
  ok(/Client ID \(X-PARTNER-ID\)/.test(labelApi), 'label API Key berubah → Client ID (X-PARTNER-ID)', labelApi);
  const labelPriv = await page.locator('[data-pg-priv-label]').innerText();
  ok(/RSA Private Key/.test(labelPriv), 'label private key → RSA Private Key merchant', labelPriv);
  ok(await page.locator('#f-public_key').isVisible(), 'field Public Key Winpay tampil untuk Winpay');
  ok(await page.locator('#f-public_merchant').isVisible(), 'textarea RSA Public Key merchant tampil');
  ok(await page.locator('#f-public_merchant').getAttribute('readonly') !== null, 'public key merchant hanya-baca');
  const hintPub = await page.locator('#f-public_merchant').innerText();
  ok(/private key belum diisi|public key muncul/i.test(hintPub + (await page.locator('#f-public_merchant').getAttribute('placeholder') || '')),
    'placeholder menjelaskan public key muncul setelah private key disimpan');
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/winpay-modal.png' });

  console.log('\n== 2) Simpan gateway Winpay lewat form ==');
  await page.fill('#f-api_key', PARTNER_ID);
  await page.fill('#f-private_key', keys.privateKey);
  await page.fill('#f-biaya_admin', '0');
  await page.selectOption('#f-mode', 'sandbox');
  await page.locator('#modal-gateway button.btn-primary').click();
  await page.waitForLoadState('networkidle');
  const flash = await page.locator('.flash').first().innerText().catch(() => '');
  ok(/disimpan/.test(flash || ''), 'gateway Winpay tersimpan', (flash || '').slice(0, 120));
  const gw = db.prepare("SELECT * FROM payment_gateway WHERE vendor='winpay' ORDER BY id DESC LIMIT 1").get();
  ok(!!gw && gw.api_key === PARTNER_ID, 'Client ID tersimpan di DB');
  ok(!!gw && /BEGIN RSA PRIVATE KEY/.test(gw.private_key || ''), 'RSA private key tersimpan');

  console.log('\n== 3) Kartu Kredensial Winpay SNAP (nilai untuk dashboard Winpay) ==');
  await page.goto(BASE + '/admin/integrasi/payment');
  await page.waitForLoadState('networkidle');
  const kartu = page.locator('#kartu-winpay');
  const isiKartu = await kartu.innerText();
  /* Client ID ada di dalam <input readonly> → baca value-nya, bukan innerText. */
  const cidVal = await page.locator('input[id$="-cid"]').first().inputValue();
  ok(cidVal === PARTNER_ID, 'Client ID (X-PARTNER-ID) tampil & bisa disalin', cidVal);
  ok(/URL Callback/.test(isiKartu), 'URL Callback tampil');
  ok(/\/webhook\/payment\/winpay/.test(isiKartu), 'URL callback = /webhook/payment/winpay');
  ok(/RSA Public Key merchant/.test(isiKartu), 'bagian RSA Public Key merchant tampil');
  const pubVal = (await page.locator('textarea[id$="-pub"]').inputValue()).trim();
  ok(/BEGIN PUBLIC KEY/.test(pubVal), 'public key merchant terisi (turunan private key)', pubVal.slice(0, 30));
  ok(pubVal.replace(/\s+/g, '') === keys.publicKey.replace(/\s+/g, ''), 'public key = pasangan private key yang diisi');
  ok(/belum diisi/.test(isiKartu), 'status Public Key Winpay: belum diisi (jujur)');
  ok(await page.locator('button[data-salin-target$="-pub"]').count() >= 1, 'tombol Salin public key ada');
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/winpay-kartu.png', fullPage: true });

  console.log('\n== 4) Salin public key ke clipboard ==');
  await page.locator('button[data-salin-target$="-pub"]').first().click();
  await page.waitForTimeout(400);
  const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  ok(/BEGIN PUBLIC KEY/.test(clip), 'clipboard berisi public key', String(clip).slice(0, 30));
  ok(String(clip).replace(/\s+/g, '') === keys.publicKey.replace(/\s+/g, ''), 'isi clipboard sama dengan public key merchant');

  console.log('\n== 5) Tes koneksi dari halaman ==');
  const sebelum = state.panggilan.length;
  await page.locator('#kartu-winpay form button.btn-teal').first().click();
  await page.waitForLoadState('networkidle');
  const flashTes = await page.locator('.flash').first().innerText().catch(() => '');
  ok(/DITERIMA|Terhubung/i.test(flashTes || ''), 'tes koneksi sukses (signature diverifikasi Winpay)', (flashTes || '').slice(0, 150));
  ok(state.panggilan.length > sebelum, 'server Winpay menerima permintaan tes');
  ok(state.panggilan[state.panggilan.length - 1].valid === true, 'signature tes VALID menurut server');

  console.log('\n== 6) Private key salah → tes gagal jujur ==');
  const salah = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' }
  }).privateKey;
  db.prepare('UPDATE payment_gateway SET private_key = ? WHERE id = ?').run(salah, gw.id);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.locator('#kartu-winpay form button.btn-teal').first().click();
  await page.waitForLoadState('networkidle');
  const flashGagal = await page.locator('.flash.err, .flash').first().innerText().catch(() => '');
  ok(/Signature DITOLAK|Invalid signature/i.test(flashGagal || ''), 'pesan gagal menyebut signature ditolak', (flashGagal || '').slice(0, 150));
  ok(/RSA Public Key/.test(flashGagal || ''), 'pesan menyarankan memeriksa RSA Public Key di dashboard Winpay');
  db.prepare('UPDATE payment_gateway SET private_key = ? WHERE id = ?').run(keys.privateKey, gw.id);

  console.log('\n== 7) Mobile ==');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + '/admin/integrasi/payment');
  await page.waitForLoadState('networkidle');
  ok(await page.locator('#kartu-winpay').isVisible(), 'kartu Winpay terlihat di mobile');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok(!overflow, 'tidak overflow di 390px', await page.evaluate(() => String(document.documentElement.scrollWidth)));
  await page.locator('#btn-gateway-baru').click();
  await page.selectOption('#f-vendor', 'winpay');
  await page.waitForTimeout(200);
  const kotak = await page.locator('#modal-gateway').boundingBox();
  ok(kotak && kotak.width <= 390, 'modal muat di layar 390px', JSON.stringify(kotak && kotak.width));
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/winpay-mobile.png' });

  const konsolSah = konsol.filter((t) => !/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|contoh\.id/i.test(String(t)));
  ok(konsolSah.length === 0, 'tidak ada error konsol', konsolSah.slice(0, 2).join(' | '));
  await browser.close();
  await win.close();

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Uji tampilan (Playwright) halaman lupa/reset password admin:
// tautan di halaman masuk, form /lupa, form /reset (kode OTP + kata sandi baru),
// hitung mundur, sensor tujuan, dan tanpa overflow di mobile.
//
//   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     BC_DATA_DIR=… TEST_BASE=http://127.0.0.1:6478 SHOT_DIR=/tmp/shots node tests/admin-otp-ui.cjs
const { chromium } = require('playwright');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const req2 = createRequire(__filename);

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6478';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const DATA_DIR = process.env.BC_DATA_DIR || '';
let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Siapkan satu baris OTP valid di DB uji supaya form reset lengkap bisa diperiksa. */
function siapkanTokenUji() {
  const file = DATA_DIR ? DATA_DIR + '/billingnet.sqlite' : '';
  if (!file || !fs.existsSync(file)) return null;
  const Database = req2('better-sqlite3');
  const db = new Database(file);
  const user = db.prepare("SELECT * FROM users WHERE username='admin'").get();
  if (!user) { db.close(); return null; }
  const token = 'token-ui-admin-1234567890';
  db.prepare('DELETE FROM otp_admin WHERE token = ?').run(token);
  db.prepare(`INSERT INTO otp_admin (user_id, token, kode_hash, kanal, tujuan, wa_nomor, email,
      percobaan, terpakai, expires, ip, created_at) VALUES (?,?,?,?,?,?,?,0,0,?,?,?)`).run(
    user.id, token, 'hash-uji', 'whatsapp+email',
    'WhatsApp 0851*****066 · kontak website & email of**@uji.test · kontak website',
    '085100443066', 'office@uji.test', Date.now() + 9 * 60 * 1000, '127.0.0.1', new Date().toISOString());
  db.close();
  return token;
}

async function desktop(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));

  let r = await page.goto(BASE + '/login');
  ok(r.status() === 200, 'halaman masuk admin 200');
  ok(await page.locator('.portal-links a').count() === 2, 'dua tautan bantu (lupa + kembali) di halaman masuk', String(await page.locator('.portal-links a').count()));
  const teks = await page.locator('.portal-links a').allInnerTexts();
  ok(teks.some(t => /Lupa password admin/i.test(t)), 'tautan “Lupa password admin?” ada');
  await page.screenshot({ path: `${SHOT}/admin-login.png` });

  r = await page.goto(BASE + '/lupa');
  ok(r.status() === 200, 'halaman /lupa 200');
  ok(await page.locator('input[name="identitas"]').isVisible(), 'input identitas terlihat');
  const tulisKeterangan = await page.locator('.login-card').innerText();
  ok(/Kode dikirim ke/i.test(tulisKeterangan), 'keterangan kanal pengiriman tampil');
  ok(/Berlaku/i.test(tulisKeterangan), 'masa berlaku disebut');
  ok(await overflow(page) <= 1, 'halaman /lupa tanpa overflow horizontal');
  await page.screenshot({ path: `${SHOT}/admin-lupa.png` });

  // identitas tidak dikenal → pesan jujur
  await page.fill('input[name="identitas"]', 'tidak-terdaftar-xyz');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
  ok(/tidak ditemukan/i.test(await page.locator('.flash.err').innerText().catch(() => '')), 'identitas salah → pesan jujur');
  await page.screenshot({ path: `${SHOT}/admin-lupa-error.png` });

  r = await page.goto(BASE + '/reset?t=token-palsu-uji');
  ok(r.status() === 200, 'halaman /reset token palsu 200');
  ok(/tidak ditemukan|minta kode baru/i.test(await page.locator('.flash.err').innerText().catch(() => '')), 'token palsu dijelaskan');

  const token = siapkanTokenUji();
  if (!token) {
    console.log('  ·  lewati cek form reset lengkap (BC_DATA_DIR tidak diberikan)');
  } else {
    r = await page.goto(BASE + '/reset?t=' + encodeURIComponent(token));
    ok(r.status() === 200, 'halaman /reset token valid 200');
    ok(await page.locator('input[name="kode"]').isVisible() && await page.locator('input[name="sandi"]').isVisible()
      && await page.locator('input[name="sandi_ulang"]').isVisible(), 'input kode + 2 kata sandi terlihat');
    ok(await page.locator('.otp-info-row').count() === 3, 'tiga baris info OTP', String(await page.locator('.otp-info-row').count()));
    const info = await page.locator('.otp-info').innerText();
    ok(/kontak website/.test(info), 'sumber tujuan (kontak website) disebut di info');
    const awal = await page.locator('[data-otp-countdown]').innerText();
    await page.waitForTimeout(1300);
    ok(awal !== (await page.locator('[data-otp-countdown]').innerText()), 'hitung mundur berjalan');
    await page.fill('input[name="kode"]', '12ab34');
    ok(await page.inputValue('input[name="kode"]') === '1234', 'input OTP membuang non-angka', await page.inputValue('input[name="kode"]'));
    const tombol = await page.locator('form[action$="/reset"] button[type="submit"]').boundingBox();
    ok(tombol.width > 200, 'tombol simpan kata sandi lebar penuh', `${Math.round(tombol.width)}px`);
    ok(await overflow(page) <= 1, 'form reset tanpa overflow horizontal');
    await page.screenshot({ path: `${SHOT}/admin-reset.png`, fullPage: true });
  }
  ok(errs.length === 0, 'tidak ada error konsol di halaman lupa/reset', errs.join(' | ').slice(0, 160));
  await ctx.close();
}

async function mobile(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(BASE + '/login');
  ok(await overflow(page) <= 1, 'halaman masuk tanpa overflow di mobile', `${await overflow(page)}px`);
  ok(await page.locator('.portal-links a').count() === 2, 'tautan bantu tampil di mobile');
  const kartu = await page.locator('.login-card').boundingBox();
  ok(kartu.width <= 391, 'kartu login pas di lebar mobile', `${Math.round(kartu.width)}px`);
  await page.screenshot({ path: `${SHOT}/admin-login-mobile.png` });

  await page.goto(BASE + '/lupa');
  ok(await overflow(page) <= 1, 'halaman /lupa tanpa overflow di mobile');
  const tombol = await page.locator('button[type="submit"]').last().boundingBox();
  ok(tombol.y + tombol.height <= 845, 'tombol Kirim kode OTP terlihat penuh', `bottom=${Math.round(tombol.y + tombol.height)}`);
  await page.screenshot({ path: `${SHOT}/admin-lupa-mobile.png` });
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    console.log('\n== Desktop ==');
    await desktop(browser);
    console.log('\n== Mobile ==');
    await mobile(browser);
  } finally {
    await browser.close();
  }
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
})();

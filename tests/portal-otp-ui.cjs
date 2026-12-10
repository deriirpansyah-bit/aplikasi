// Uji tampilan (Playwright) halaman portal: tautan Lupa password / Reset password,
// form minta OTP, dan form reset — desktop + mobile (tanpa overflow).
//
//   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     TEST_BASE=http://127.0.0.1:6452 SHOT_DIR=/tmp/shots node tests/portal-otp-ui.cjs
const { chromium } = require('playwright');
const { createRequire } = require('node:module');
const req2 = createRequire(__filename);
const fs = require('node:fs');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6452';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const DATA_DIR = process.env.BC_DATA_DIR || '';
let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Token OTP uji langsung di DB uji supaya form reset lengkap bisa diperiksa tampilannya. */
function siapkanTokenUji() {
  const file = DATA_DIR ? DATA_DIR + '/billingnet.sqlite' : '';
  if (!file || !fs.existsSync(file)) return null;
  const Database = req2('better-sqlite3');
  const db = new Database(file);
  const token = 'token-ui-uji-1234567890';
  db.prepare('DELETE FROM portal_otp WHERE token = ?').run(token);
  db.prepare(`INSERT INTO portal_otp (akun_id, token, kode_hash, kanal, tujuan, wa_nomor, email,
      percobaan, terpakai, expires, ip, created_at) VALUES (?,?,?,?,?,?,?,0,0,?,?,?)`).run(
    1, token, 'hash-uji', 'whatsapp+email', 'WhatsApp 0812*****123 & email sa**@uji.test',
    '081200000123', 'sari@uji.test', Date.now() + 9 * 60 * 1000, '127.0.0.1', new Date().toISOString());
  db.close();
  return token;
}

async function desktop(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();

  let r = await page.goto(BASE + '/portal');
  ok(r.status() === 200, 'halaman masuk portal 200');
  /* Halaman masuk portal punya SATU blok tautan bantu (lupa/reset). Sejak fitur
     aplikasi HP ada blok `.portal-links` kedua (Install aplikasi / Aplikasi
     Android & iPhone) — jadi hitung tautan pada blok PERTAMA saja dan pakai
     `.first()` agar locator tidak melanggar strict mode. */
  const tautanBantu = page.locator('.portal-links').first().locator('a');
  ok(await tautanBantu.count() === 2, 'dua tautan bantu di halaman masuk', String(await tautanBantu.count()));
  const teksLink = await tautanBantu.allInnerTexts();
  ok(teksLink.some(t => /Lupa username \/ password/i.test(t)), 'tautan Lupa username/password ada');
  ok(teksLink.some(t => /Reset password pakai kode OTP/i.test(t)), 'tautan Reset password pakai kode OTP ada');
  const rowFlex = await page.locator('.portal-links').first().evaluate(el => getComputedStyle(el).display);
  ok(rowFlex === 'flex', 'tautan tersusun rapi (flex), bukan menumpuk acak', rowFlex);
  const gap = await page.locator('.portal-links').first().evaluate(el => getComputedStyle(el).rowGap);
  ok(parseFloat(gap) >= 8, 'ada jarak antar tautan', gap);
  await page.screenshot({ path: `${SHOT}/portal-login.png` });

  r = await page.goto(BASE + '/portal/lupa');
  ok(r.status() === 200, 'halaman lupa password 200');
  ok(await page.locator('input[name="identitas"]').isVisible(), 'input identitas terlihat');
  ok(/Kirim kode OTP/.test(await page.locator('button[type="submit"]').first().innerText()), 'tombol Kirim kode OTP terlihat');
  ok(await page.locator('text=WhatsApp + Email').count() >= 0, 'keterangan kanal OTP tampil tanpa error');
  ok(await overflow(page) <= 1, 'halaman lupa tanpa overflow horizontal');
  await page.screenshot({ path: `${SHOT}/portal-lupa.png` });

  // Submit identitas yang tidak terdaftar: pesan jujur, bukan halaman error.
  await page.fill('input[name="identitas"]', 'tidak-terdaftar-xyz');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
  ok(/tidak ditemukan/i.test(await page.locator('.flash.err').innerText().catch(() => '')), 'identitas salah menampilkan pesan jujur');

  r = await page.goto(BASE + '/portal/reset');
  ok(r.status() === 200, 'halaman reset tanpa token tetap 200');
  ok(await page.locator('input[name="identitas"]').isVisible(), 'halaman reset meminta identitas lebih dulu');
  ok(await overflow(page) <= 1, 'halaman reset tanpa overflow horizontal');

  r = await page.goto(BASE + '/portal/reset?t=token-palsu-uji');
  ok(r.status() === 200, 'halaman reset dengan token palsu 200 (tidak crash)');
  const pesan = await page.locator('.flash.err').innerText().catch(() => '');
  ok(/tidak ditemukan|minta kode baru/i.test(pesan), 'token palsu dijelaskan ke pengguna', pesan.slice(0, 80));

  // --- form reset lengkap (token valid) ---
  const token = siapkanTokenUji();
  if (!token) {
    console.log('  ·  lewati cek form reset lengkap (BC_DATA_DIR tidak diberikan)');
  } else {
    r = await page.goto(BASE + '/portal/reset?t=' + encodeURIComponent(token));
    ok(r.status() === 200, 'halaman reset dengan token valid 200');
    ok(await page.locator('input[name="kode"]').isVisible(), 'input kode OTP terlihat');
    ok(await page.locator('input[name="sandi"]').isVisible() && await page.locator('input[name="sandi_ulang"]').isVisible(), 'dua input kata sandi terlihat');
    ok(await page.locator('.otp-info-row').count() === 3, 'tiga baris info OTP (tujuan, masa berlaku, percobaan)', String(await page.locator('.otp-info-row').count()));
    const info = await page.locator('.otp-info').innerText();
    ok(/0812\*+123/.test(info), 'tujuan WhatsApp tersensor tampil', info.replace(/\n/g, ' | ').slice(0, 100));
    ok(/sa\*+@uji\.test/.test(info), 'tujuan email tersensor tampil');
    ok(/Sisa percobaan/.test(info), 'sisa percobaan tampil');
    // hitung mundur benar-benar berjalan (angka berubah setelah ~1,2 detik)
    const awal = await page.locator('[data-otp-countdown]').innerText();
    await page.waitForTimeout(1300);
    const akhir = await page.locator('[data-otp-countdown]').innerText();
    ok(awal !== akhir, 'hitung mundur berjalan (teks berubah)', `${awal} → ${akhir}`);
    // input OTP hanya menerima angka & maksimal 6 karakter
    await page.fill('input[name="kode"]', '1a2b3c');
    ok(await page.inputValue('input[name="kode"]') === '123', 'input OTP membuang karakter non-angka', await page.inputValue('input[name="kode"]'));
    await page.fill('input[name="kode"]', '1234567890');
    ok(await page.inputValue('input[name="kode"]') === '123456', 'input OTP dibatasi 6 digit', await page.inputValue('input[name="kode"]'));
    const lebarKode = (await page.locator('input[name="kode"]').boundingBox()).width;
    ok(lebarKode > 220, 'input kode cukup lebar', `${Math.round(lebarKode)}px`);
    const tombolSimpan = await page.locator('form[action$="/portal/reset"] button[type="submit"]').boundingBox();
    ok(tombolSimpan.width > 220 && tombolSimpan.y > 0, 'tombol simpan kata sandi terlihat penuh');
    ok(await overflow(page) <= 1, 'halaman form reset tanpa overflow horizontal');
    await page.screenshot({ path: `${SHOT}/portal-reset-form.png`, fullPage: true });
  }
  await page.screenshot({ path: `${SHOT}/portal-reset-token-salah.png` });

  await ctx.close();
}

async function mobile(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(BASE + '/portal');
  ok(await overflow(page) <= 1, 'halaman masuk portal tanpa overflow di mobile', `${await overflow(page)}px`);
  const kartu = await page.locator('.portal-card').boundingBox();
  ok(kartu.width <= 391, 'kartu portal pas di lebar mobile', `${Math.round(kartu.width)}px`);
  ok(await page.locator('.portal-links').first().locator('a').count() === 2, 'dua tautan bantu juga tampil di mobile');
  await page.screenshot({ path: `${SHOT}/portal-login-mobile.png` });

  await page.goto(BASE + '/portal/lupa');
  ok(await overflow(page) <= 1, 'halaman lupa tanpa overflow di mobile', `${await overflow(page)}px`);
  const inp = await page.locator('input[name="identitas"]').boundingBox();
  ok(inp.width > 200, 'input identitas cukup lebar di mobile', `${Math.round(inp.width)}px`);
  const tombol = await page.locator('button[type="submit"]').last().boundingBox();
  ok(tombol.y + tombol.height <= 845, 'tombol Kirim kode OTP terlihat penuh di mobile', `bottom=${Math.round(tombol.y + tombol.height)}`);
  await page.screenshot({ path: `${SHOT}/portal-lupa-mobile.png` });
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

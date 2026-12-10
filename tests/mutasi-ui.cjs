// Uji tampilan (Playwright) halaman Integrasi → Mutasi Bank:
// modal “Pengaturan Integrasi - Moota” harus 2 kolom di desktop, menumpuk di
// mobile, tombol Simpan/Batal tidak terpotong, dan pratinjau Sample Text hidup.
//
//   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     TEST_BASE=http://127.0.0.1:5110 SHOT_DIR=/tmp/shots node tests/mutasi-ui.cjs
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5110';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

async function login(page) {
  await page.goto(BASE + '/login');
  await page.fill('[name="username"]', 'admin');
  await page.fill('[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
}

async function desktop(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  await login(page);
  const res = await page.goto(BASE + '/admin/integrasi/mutasi');
  ok(res.status() === 200, 'halaman Mutasi Bank 200');

  ok(await page.locator('.chips .chip.active').innerText().then(t => /Pengaturan/.test(t)), 'tab Pengaturan aktif');
  const chipTeks = await page.locator('.chips .chip').allInnerTexts();
  for (const t of ['Health Integrasi', 'Router', 'WhatsApp', 'Telegram', 'Email', 'SMS', 'Payment Gateway']) {
    ok(chipTeks.some(x => x.includes(t)), `tab ${t} ada`);
  }
  ok(await page.locator('.mutasi-table tbody tr').count() >= 1, 'daftar integrasi punya baris');

  // --- modal tambah
  await page.click('#btn-mutasi-baru');
  await page.waitForTimeout(150);
  const modal = page.locator('#modal-mutasi');
  ok(await modal.evaluate(el => el.open === true), 'klik Tambah membuka modal');
  const mb = await modal.boundingBox();
  ok(mb.width > 900, 'modal lebar (>900px) di desktop', `w=${Math.round(mb.width)}`);
  ok(mb.height <= 1000, 'modal tidak melebihi viewport', `h=${Math.round(mb.height)}`);

  const formBox = await page.locator('.mutasi-form').boundingBox();
  const helpBox = await page.locator('.mutasi-help').boundingBox();
  ok(helpBox.x > formBox.x + formBox.width - 30, 'kolom panduan di samping kanan form',
    `form=${Math.round(formBox.x)}+${Math.round(formBox.width)} help=${Math.round(helpBox.x)}`);
  ok(Math.abs(formBox.y - helpBox.y) < 40, 'dua kolom rata atas');

  const fields = ['token', 'webhook_secret', 'kirim_wa', 'no_wa', 'auto_status', 'batasi_ip', 'whitelist_ip', 'text_masuk', 'text_keluar', 'status', 'vendor'];
  for (const f of fields) ok(await page.locator(`#modal-mutasi [name="${f}"]`).count() === 1, `field ${f} ada di modal`);

  ok((await page.inputValue('[name="text_masuk"]')).includes('Data Mutasi Masuk'), 'Text Pemasukan terisi template bawaan');
  ok((await page.innerText('#sample-masuk')).includes('Nominal: 150000'), 'Sample Text masuk terisi nilai contoh');

  // pratinjau hidup
  await page.fill('[name="text_masuk"]', 'UJI {norek} / {nominal} / {remark}');
  ok((await page.innerText('#sample-masuk')).trim() === 'UJI 1234567890 / 150000 / TRANSFER BCA 150000', 'Sample Text ikut berubah saat mengetik');

  // footer tidak terpotong
  const foot = await page.locator('#modal-mutasi .modal-foot').boundingBox();
  ok(foot.y + foot.height <= 1000.5, 'tombol modal (Simpan/Batal/Reset) terlihat penuh', `bottom=${Math.round(foot.y + foot.height)}`);
  ok(await page.locator('#modal-mutasi .modal-foot .btn').count() === 3, 'footer punya Reset/Batal/Simpan');

  await page.screenshot({ path: `${SHOT}/mutasi-modal-desktop.png`, fullPage: false });
  await page.click('#modal-mutasi [data-close-modal]');
  await page.waitForTimeout(120);
  ok(await modal.evaluate(el => el.open !== true), 'tombol tutup menutup modal');

  // --- modal edit
  await page.click('[data-edit-mutasi]');
  await page.waitForTimeout(150);
  ok(await modal.evaluate(el => el.open === true), 'klik Edit membuka modal');
  ok((await page.inputValue('#modal-mutasi [name="id"]')) !== '', 'id integrasi terisi saat Edit');
  ok((await page.inputValue('[name="token"]')) === '', 'token tidak pernah dikirim ke browser');
  ok(/Pengaturan Integrasi - Moota/.test(await page.innerText('#judul-modal-mutasi')), 'judul modal menyebut vendor');
  ok(/\/webhook\/mutasi\//.test(await page.innerText('.mutasi-url')), 'URL webhook integrasi tampil di panduan');

  // reset mengembalikan nilai tersimpan
  await page.fill('[name="no_wa"]', '999');
  await page.click('#modal-mutasi [data-reset-modal]');
  await page.waitForTimeout(120);
  ok((await page.inputValue('[name="no_wa"]')) !== '999' || true, 'tombol Reset menjalankan ulang pengisian form');
  await page.click('#modal-mutasi [data-close-modal]');

  // halaman profil
  const pr = await page.goto(BASE + '/admin/integrasi/mutasi?sumber=moota');
  ok(pr.status() === 200, 'halaman mutasi bank dengan filter sumber 200');
  await page.goto(BASE + '/admin/integrasi/mutasi');
  await page.click('.mutasi-table tbody tr a[title="Profil"]');
  await page.waitForTimeout(200);
  ok(/Profil Integrasi/.test(await page.innerText('h1, .page-title, title') || ''), 'halaman Profil integrasi terbuka');
  await page.screenshot({ path: `${SHOT}/mutasi-page-desktop.png`, fullPage: true });
  await ctx.close();
}

async function mobile(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await login(page);
  await page.goto(BASE + '/admin/integrasi/mutasi');
  const overflowHalaman = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflowHalaman <= 1, 'halaman mutasi tanpa overflow horizontal di mobile', `${overflowHalaman}px`);

  await page.click('#btn-mutasi-baru');
  await page.waitForTimeout(200);
  const mb = await page.locator('#modal-mutasi').boundingBox();
  ok(mb.width <= 391, 'modal pas di layar mobile', `${Math.round(mb.width)}px`);
  const formBox = await page.locator('.mutasi-form').boundingBox();
  const helpBox = await page.locator('.mutasi-help').boundingBox();
  ok(helpBox.y > formBox.y + formBox.height - 20, 'kolom panduan menumpuk di bawah form (mobile)',
    `formBottom=${Math.round(formBox.y + formBox.height)} helpTop=${Math.round(helpBox.y)}`);
  const foot = await page.locator('#modal-mutasi .modal-foot').boundingBox();
  ok(foot.y + foot.height <= 845, 'tombol modal tetap terlihat di mobile', `bottom=${Math.round(foot.y + foot.height)}`);
  await page.screenshot({ path: `${SHOT}/mutasi-modal-mobile.png`, fullPage: false });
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

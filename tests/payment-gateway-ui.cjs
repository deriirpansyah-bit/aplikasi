// Uji tampilan (Playwright) halaman Payment Gateway:
// tabel daftar gateway, modal “Edit Payment Gateway” (mode, API key + tombol mata,
// biaya admin, expired, status, callback URL, keterangan, tipe penggunaan),
// modal Info Callback, dan tanpa overflow di mobile.
//
//   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     BC_DATA_DIR=… TEST_BASE=http://127.0.0.1:6533 SHOT_DIR=/tmp/shots node tests/payment-gateway-ui.cjs
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6533';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function login(page) {
  await page.goto(BASE + '/login');
  await page.fill('[name="username"]', 'admin');
  await page.fill('[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
}

async function desktop(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  await login(page);
  const res = await page.goto(BASE + '/admin/integrasi/payment');
  ok(res.status() === 200, 'halaman Payment Gateway 200');

  const chip = await page.locator('.chips .chip').allInnerTexts();
  for (const t of ['Pengaturan', 'Health Integrasi', 'Router', 'WhatsApp', 'Payment Gateway', 'Mutasi', 'QRIS']) {
    ok(chip.some(x => x.includes(t)), `tab ${t} ada`);
  }
  ok(await page.locator('.chips .chip.active').innerText().then(t => /Payment Gateway/.test(t)), 'tab Payment Gateway aktif');
  ok(await page.locator('.pg-status').count() === 1, 'bar status Aktif/Nonaktif ada');
  ok(/Payment Gateway/.test(await page.locator('.pg-status').innerText()), 'label status menyebut Payment Gateway');
  ok(await page.locator('.pg-referral').count() === 1, 'kartu Daftar Payment Gateway (referral) ada');
  ok(await page.locator('[data-salin-referral]').count() === 1, 'tombol Salin Referral ada');
  ok(await page.locator('[data-referral-xendit]').innerText().then(t => /\d+/.test(t)), 'kode referral Xendit tampil');

  // Judul kolom dirender UPPERCASE oleh CSS, jadi dibandingkan tanpa peduli huruf besar/kecil.
  const th = (await page.locator('.pg-table thead th').allInnerTexts()).map(x => x.trim().toLowerCase());
  for (const t of ['No', 'Vendor', 'Bank', 'Merchant Code', 'Callback URL', 'Biaya Admin', 'Expired', 'Status', 'Aksi']) {
    ok(th.includes(t.toLowerCase()), `kolom ${t} ada`);
  }
  ok(await page.locator('.pg-table tbody tr').count() >= 1, 'tabel punya baris gateway');

  // ---- modal tambah
  await page.click('#btn-gateway-baru');
  await page.waitForTimeout(150);
  const modal = page.locator('#modal-gateway');
  ok(await modal.evaluate(el => el.open === true), 'klik Tambah Gateway membuka modal');
  ok(/Tambah Payment Gateway - Xendit/.test(await page.innerText('#judul-modal-gateway')), 'judul modal menyebut vendor', await page.innerText('#judul-modal-gateway'));
  ok(/Xendit hanya memerlukan API Key/.test(await page.innerText('[data-pg-info]')), 'kotak info vendor tampil');

  // Masa berlaku gateway kini dalam HARI (field expired_hari).
  for (const f of ['vendor', 'mode', 'api_key', 'biaya_admin', 'expired_hari', 'status', 'callback_url', 'keterangan']) {
    ok(await page.locator(`#modal-gateway [name="${f}"]`).count() === 1, `field ${f} ada`);
  }
  ok(await page.locator('#modal-gateway [name="tipe"]').count() === 3, 'tiga pilihan tipe penggunaan', String(await page.locator('#modal-gateway [name="tipe"]').count()));
  const tipeLabel = await page.locator('#modal-gateway .pg-tipe').innerText();
  ok(/Bayar Tagihan \/ Invoice/.test(tipeLabel) && /Topup Wallet/.test(tipeLabel) && /Voucher Hotspot/.test(tipeLabel), 'label tipe sesuai gambar');
  ok(/belum tersedia/.test(tipeLabel), 'tipe yang belum ada modulnya ditandai jujur');
  // Modul Topup Wallet sudah ada → boleh dicentang; Voucher Hotspot belum.
  ok(!(await page.locator('#modal-gateway [name="tipe"][value="topup"]').isDisabled()),
    'Topup Wallet bisa dicentang (modulnya sudah ada)');
  ok(await page.locator('#modal-gateway [name="tipe"][value="voucher"]').isDisabled(),
    'Voucher Hotspot tidak bisa dicentang (belum tersedia)');

  // API key: password + tombol mata
  ok(await page.locator('#modal-gateway [name="api_key"]').getAttribute('type') === 'password', 'API key bertipe password');
  await page.fill('#modal-gateway [name="api_key"]', 'rahasia-uji');
  await page.click('[data-toggle-secret="f-api_key"]');
  ok(await page.locator('#modal-gateway [name="api_key"]').getAttribute('type') === 'text', 'tombol mata menampilkan API key');
  await page.click('[data-toggle-secret="f-api_key"]');
  ok(await page.locator('#modal-gateway [name="api_key"]').getAttribute('type') === 'password', 'tombol mata menyembunyikan lagi');

  // payment key vendor lain menampilkan field tambahan
  await page.selectOption('#modal-gateway [name="vendor"]', 'tripay');
  await page.waitForTimeout(120);
  ok(await page.locator('#modal-gateway [name="merchant_code"]').isVisible(), 'Tripay menampilkan Merchant Code');
  ok(await page.locator('#modal-gateway [name="private_key"]').isVisible(), 'Tripay menampilkan Private Key');
  ok(/Tripay memerlukan Merchant Code/.test(await page.innerText('[data-pg-info]')), 'kotak info ikut berubah per vendor');

  const mb = await modal.boundingBox();
  ok(mb.width > 900, 'modal lebar di desktop', `w=${Math.round(mb.width)}`);
  const foot = await page.locator('#modal-gateway .modal-foot').boundingBox();
  ok(foot.y + foot.height <= 1000.5, 'tombol Batal/Simpan terlihat penuh', `bottom=${Math.round(foot.y + foot.height)}`);
  await page.screenshot({ path: `${SHOT}/pg-modal.png` });
  await page.click('#modal-gateway [data-close-modal]');
  await page.waitForTimeout(100);
  ok(await modal.evaluate(el => el.open !== true), 'tombol Batal menutup modal');

  // ---- modal edit
  await page.click('[data-edit-gateway]');
  await page.waitForTimeout(150);
  ok(await modal.evaluate(el => el.open === true), 'klik Edit membuka modal');
  ok(/Edit Payment Gateway -/.test(await page.innerText('#judul-modal-gateway')), 'judul menjadi Edit');
  ok((await page.inputValue('#modal-gateway [name="id"]')) !== '', 'id gateway terisi');
  ok(await page.inputValue('#modal-gateway [name="api_key"]') === '', 'API key tidak pernah dikirim ke browser');
  ok(await page.locator('#modal-gateway [name="vendor"]').isDisabled(), 'vendor tidak bisa diubah saat edit');
  await page.screenshot({ path: `${SHOT}/pg-modal-edit.png` });
  await page.click('#modal-gateway [data-close-modal]');

  // ---- modal info callback
  await page.click('#btn-info-callback');
  await page.waitForTimeout(150);
  const cb = page.locator('#modal-callback');
  ok(await cb.evaluate(el => el.open === true), 'Info Callback membuka modal');
  const isiCb = await cb.innerText();
  ok(/webhook\/payment\/xendit/.test(isiCb), 'URL callback Xendit tampil');
  ok(/x-callback-token/.test(isiCb), 'cara verifikasi Xendit tampil');
  ok(/IP keluar/.test(isiCb), 'keterangan IP server jujur');
  await page.screenshot({ path: `${SHOT}/pg-modal-callback.png` });
  await page.click('#modal-callback [data-close-modal]');

  ok(errs.length === 0, 'tidak ada error konsol', errs.join(' | ').slice(0, 200));
  await ctx.close();
}

async function mobile(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await login(page);
  await page.goto(BASE + '/admin/integrasi/payment');
  ok(await overflow(page) <= 1, 'halaman payment tanpa overflow horizontal di mobile', `${await overflow(page)}px`);
  await page.click('#btn-gateway-baru');
  await page.waitForTimeout(200);
  const mb = await page.locator('#modal-gateway').boundingBox();
  ok(mb.width <= 391, 'modal pas di lebar mobile', `${Math.round(mb.width)}px`);
  ok(await overflow(page) <= 1, 'modal tanpa overflow horizontal');
  const foot = await page.locator('#modal-gateway .modal-foot').boundingBox();
  ok(foot.y + foot.height <= 845, 'tombol modal terlihat di mobile', `bottom=${Math.round(foot.y + foot.height)}`);
  const kolom = await page.locator('#modal-gateway .pg-form').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  ok(kolom === 1, 'form menjadi satu kolom di mobile', String(kolom));
  await page.screenshot({ path: `${SHOT}/pg-modal-mobile.png` });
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

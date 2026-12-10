// Uji tampilan (Playwright) panduan URL webhook Moota di halaman Profil integrasi:
// tiga varian URL yang benar, tombol salin, dan tombol “Uji URL webhook” yang
// benar-benar memanggil endpoint publik (seperti “Check URL” di dashboard Moota).
//
//   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     TEST_BASE=http://127.0.0.1:6580 SHOT_DIR=/tmp/shots node tests/moota-webhook-ui.cjs
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6580';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
let pass = 0; let fail = 0; const errs = [];
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log('  ✓', l); }
  else { fail++; errs.push(l + (e ? ' — ' + e : '')); console.log('  ✗', l, e); }
};
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function masuk(page) {
  await page.goto(BASE + '/login');
  await page.fill('[name="username"]', 'admin');
  await page.fill('[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
}

(async () => {
  const browser = await chromium.launch();

  /* ------------------------------------------------------------- desktop */
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const cons = [];
  page.on('console', (m) => { if (m.type() === 'error') cons.push(m.text()); });
  page.on('pageerror', (e) => cons.push('pageerror: ' + e.message));
  await masuk(page);

  // Isi Token Secret lewat modal Edit (alur nyata pengguna).
  await page.goto(BASE + '/admin/integrasi/mutasi');
  await page.click('[data-edit-mutasi]');
  await page.waitForTimeout(200);
  await page.fill('#modal-mutasi [name="webhook_secret"]', 'SEC-UI-UJI');
  await Promise.all([page.waitForNavigation(), page.click('#modal-mutasi .modal-foot .btn-primary')]);
  ok(/disimpan/i.test(decodeURIComponent(page.url())), 'Token Secret disimpan lewat modal Edit');

  await page.goto(BASE + '/admin/integrasi/mutasi');
  await page.click('.mutasi-table tbody tr a[title="Profil"]');
  await page.waitForTimeout(300);

  const body = await page.locator('body').innerText();
  ok(/URL UNTUK DASHBOARD MOOTA/i.test(body), 'bagian “URL untuk dashboard Moota” ada');
  const peringatanSecret = await page.locator('.alert.info:has-text("Token Secret Webhook")').count();
  ok(peringatanSecret === 0, 'tidak ada peringatan “Token Secret belum diisi”', String(peringatanSecret));

  const url = await page.locator('.wh-url-isi code').allInnerTexts();
  ok(url.length >= 3, 'menampilkan ≥3 varian URL', String(url.length));
  ok(url.some((x) => /\/webhook\/mutasi\/[a-f0-9]{10,}\?token=SEC-UI-UJI/.test(x)),
    'URL utama + ?token= lengkap tampil', url[0]);
  ok(url.some((x) => /\/webhook\/mutasi\/[a-f0-9]{10,}$/.test(x)), 'URL tanpa token tampil');
  ok(url.some((x) => /\/webhook\?token=SEC-UI-UJI/.test(x)), 'URL singkat /webhook?token= tampil');
  ok(await page.locator('[data-salin-wh]').count() >= 3, 'tombol salin ada di tiap URL');
  ok(/Check URL/i.test(body), 'menyebut “Check URL” milik Moota');
  ok(/tidak dapat dijangkau|404/i.test(body), 'menjelaskan penyebab 404 di dashboard Moota');
  await page.screenshot({ path: `${SHOT}/wh-url.png`, fullPage: true });

  // Klik “Uji URL webhook”: server memanggil URL publik dan melaporkan hasilnya.
  await Promise.all([page.waitForNavigation(), page.click('button:has-text("Uji URL webhook")')]);
  await page.waitForTimeout(200);
  const hasil = await page.locator('.wh-uji').innerText().catch(() => '');
  ok(/URL webhook merespons/.test(hasil), 'uji URL melaporkan endpoint merespons', hasil.slice(0, 90));
  ok(/HTTP 200/.test(hasil), 'uji URL menyebut HTTP 200');
  ok(/Endpoint webhook aktif/.test(hasil), 'balasan JSON endpoint ditampilkan');
  await page.screenshot({ path: `${SHOT}/wh-uji.png`, fullPage: true });

  // Tombol salin: setelah diklik, label berubah menjadi “Tersalin!” (umpan balik nyata).
  const tombolSalin = page.locator('[data-salin-wh]').first();
  await tombolSalin.click();
  await page.waitForTimeout(200);
  const label = (await tombolSalin.innerText()).trim();
  ok(/Tersalin|Gagal/.test(label), 'tombol Salin memberi umpan balik', label);
  const atribut = await tombolSalin.getAttribute('data-salin-wh');
  ok(/\/webhook\/mutasi\//.test(atribut || ''), 'URL yang disalin adalah URL webhook', String(atribut).slice(0, 70));

  ok(cons.length === 0, 'tidak ada error konsol', cons.slice(0, 2).join(' | '));
  await ctx.close();

  /* -------------------------------------------------------------- mobile */
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await masuk(mp);
  await mp.goto(BASE + '/admin/integrasi/mutasi');
  await mp.click('.mutasi-table tbody tr a[title="Profil"]');
  await mp.waitForTimeout(250);
  ok(await overflow(mp) <= 1, 'halaman Profil tanpa overflow di mobile', `${await overflow(mp)}px`);
  const kodeMob = await mp.locator('.wh-url-isi code').first().boundingBox();
  ok(kodeMob.width > 150, 'URL tetap terbaca di mobile', `${Math.round(kodeMob.width)}px`);
  await mp.screenshot({ path: `${SHOT}/wh-url-mobile.png`, fullPage: true });
  await m.close();

  await browser.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errs.forEach((e) => console.log(' -', e)); process.exit(1); }
})();

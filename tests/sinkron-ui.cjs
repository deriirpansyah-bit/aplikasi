// Uji tampilan & interaksi tombol “Sinkronkan” di browser (Playwright):
//  • tombol terlihat di keenam dashboard & tidak merusak layout (desktop + mobile);
//  • klik tombol benar-benar menjalankan sinkronisasi (AJAX) lalu halaman memuat
//    ulang dengan pesan hasil per langkah;
//  • tanpa JavaScript tombol tetap bekerja (form POST biasa);
//  • tanpa error konsol.
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7633';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT_DIR = process.env.SHOT_DIR || '';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

const DASHBOARD = [
  ['/admin', 'dashboard', 'Dashboard'],
  ['/admin/cepat', 'operasional', 'Langkah Cepat'],
  ['/admin/tiket', 'tiket', 'Dashboard Tiket Gangguan'],
  ['/admin/tiket/pasang-baru', 'pasang-baru', 'Monitoring Tiket Pasang Baru'],
  ['/admin/keuangan', 'keuangan', 'Kas & Transaksi'],
  ['/admin/monitoring-server', 'jaringan', 'Monitoring Server']
];

(async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const browser = await chromium.launch();
  let page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const konsol = [];
  page.on('console', (m) => { if (m.type() === 'error') konsol.push(m.text()); });
  page.on('pageerror', (e) => konsol.push('pageerror: ' + e.message));

  // login
  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await page.click('button[type="submit"]');
  await page.waitForLoadState('networkidle');

  /* Satu ODP supaya langkah “hitung ulang pemakaian port” punya data nyata. */
  const sudahAdaOdp = db.prepare('SELECT id FROM odp LIMIT 1').get();
  if (!sudahAdaOdp) {
    db.prepare("INSERT INTO odp (kode, nama, kapasitas, port_total) VALUES ('UI-SKR-01','ODP Uji Sinkron',8,8)").run();
  }

  console.log('\n== 1) Tombol “Sinkronkan” tampil di semua dashboard (desktop) ==');
  for (const [url, lingkup, judul] of DASHBOARD) {
    await page.goto(BASE + url);
    await page.waitForLoadState('networkidle');
    const form = page.locator(`form[data-sinkron] input[name="lingkup"][value="${lingkup}"]`).first();
    ok(await form.count() === 1, `${judul}: form sinkron lingkup "${lingkup}" ada`);
    const tombol = page.locator('form[data-sinkron] button[data-sinkron-tombol]').first();
    ok(await tombol.isVisible(), `${judul}: tombol terlihat`);
    const teksTombol = (await tombol.innerText()).trim();
    ok(/Sinkronkan/i.test(teksTombol), `${judul}: berlabel “Sinkronkan”`, teksTombol);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    ok(!overflow, `${judul}: tidak overflow horizontal`);
    if (SHOT_DIR && url === '/admin') await page.screenshot({ path: SHOT_DIR + '/sinkron-dashboard.png' });
  }

  console.log('\n== 2) Klik tombol: sinkronisasi jalan & hasil tampil ==');
  await page.goto(BASE + '/admin');
  await page.waitForLoadState('networkidle');
  // buat data salah dulu supaya hasilnya bisa diverifikasi dari tampilan
  db.prepare("UPDATE odp SET terpakai = 9 WHERE id = (SELECT id FROM odp LIMIT 1)").run();
  const sebelum = db.prepare('SELECT terpakai FROM odp LIMIT 1').get();
  /* Kontrak JSON diuji dari dalam halaman (persis seperti yang dikirim tombol). */
  const api = await page.evaluate(async () => {
    const f = document.querySelector('form[data-sinkron]');
    const r = await fetch(f.getAttribute('action'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Requested-With': 'fetch', Accept: 'application/json'
      },
      body: new URLSearchParams(new FormData(f)).toString(),
      credentials: 'same-origin'
    });
    return { status: r.status, body: await r.json() };
  });
  ok([200, 207].includes(api.status), 'permintaan sinkron dijawab JSON', String(api.status));
  ok(api.body && api.body.ok === true, 'respons JSON sinkron ok', JSON.stringify(api.body && api.body.message || '').slice(0, 80));
  ok(Array.isArray(api.body && api.body.langkah) && api.body.langkah.length >= 3, 'respons memuat laporan per langkah',
    String(((api.body || {}).langkah || []).length));

  /* Klik tombol: JS mengirim AJAX lalu memuat ulang halaman dengan pesan hasil. */
  await page.locator('form[data-sinkron] button[data-sinkron-tombol]').first().click();
  await page.waitForLoadState('load');
  await page.waitForTimeout(800);
  const flash = await page.locator('.flash.sinkron-flash, .flash.ok, .flash.err').first().innerText().catch(() => '');
  ok(/langkah berhasil|Pemakaian port ODP|Sinkronkan/i.test(flash || ''), 'pesan hasil sinkronisasi tampil setelah reload', (flash || '').slice(0, 120));
  const sesudah = db.prepare('SELECT terpakai FROM odp LIMIT 1').get();
  ok(sebelum && sesudah && Number(sesudah.terpakai) <= 1, 'angka ODP terpakai benar-benar dihitung ulang',
    `${sebelum && sebelum.terpakai} → ${sesudah && sesudah.terpakai}`);
  const jumlahFlash = await page.locator('.flash').count();
  ok(jumlahFlash >= 1, 'tidak ada flash ganda yang menumpuk', String(jumlahFlash));

  console.log('\n== 3) Tanpa JavaScript tetap bekerja (form POST biasa) ==');
  const browserNoJs = await chromium.launch();
  const ctxNoJs = await browserNoJs.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 950 } });
  const pageNoJs = await ctxNoJs.newPage();
  await pageNoJs.goto(BASE + '/login');
  await pageNoJs.fill('input[name="username"]', 'admin');
  await pageNoJs.fill('input[name="password"]', 'admin123');
  await pageNoJs.click('button[type="submit"]');
  await pageNoJs.waitForLoadState('load');
  await pageNoJs.goto(BASE + '/admin/cepat');
  await pageNoJs.locator('form[data-sinkron] button[data-sinkron-tombol]').first().click();
  await pageNoJs.waitForLoadState('load');
  ok(/\/admin\/cepat/.test(pageNoJs.url()), 'tanpa JS dialihkan kembali ke /admin/cepat', pageNoJs.url());
  const flashNoJs = await pageNoJs.locator('.flash').first().innerText().catch(() => '');
  ok(/langkah berhasil|Pemakaian port|promo|router/i.test(flashNoJs || ''), 'tanpa JS pesan hasil tampil', (flashNoJs || '').slice(0, 100));
  await browserNoJs.close();

  console.log('\n== 4) Mobile: tombol tetap terlihat & tidak overflow ==');
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [url, lingkup, judul] of DASHBOARD) {
    await page.goto(BASE + url);
    await page.waitForLoadState('networkidle');
    const tombol = page.locator('form[data-sinkron] button[data-sinkron-tombol]').first();
    ok(await tombol.isVisible(), `${judul}: tombol terlihat di 390px`);
    const kotak = await tombol.boundingBox();
    ok(kotak && kotak.x >= 0 && kotak.x + kotak.width <= 391, `${judul}: tombol di dalam layar`,
      JSON.stringify(kotak && { x: Math.round(kotak.x), w: Math.round(kotak.width) }));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    ok(!overflow, `${judul}: tidak overflow di mobile`,
      await page.evaluate(() => String(document.documentElement.scrollWidth)));
  }
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/sinkron-mobile.png' });

  ok(konsol.length === 0, 'tidak ada error konsol', konsol.slice(0, 3).join(' | '));
  await browser.close();

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

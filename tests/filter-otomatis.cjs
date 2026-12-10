// Uji PENCARIAN & FILTER OTOMATIS (tanpa klik tombol):
//   • mengetik di kotak cari langsung memuat hasil (jeda 600 ms, tanpa klik Filter);
//   • memilih dropdown / mengubah tanggal & bulan langsung memuat hasil;
//   • ada penanda “otomatis” dan tombol Filter hanya cadangan (tetap berfungsi);
//   • fokus kolom cari & posisi gulir dipertahankan setelah hasil dimuat;
//   • klik tombol manual tetap menghasilkan SATU permintaan (tidak dobel);
//   • URL filter tidak membawa _csrf (form POST tidak lagi bersarang di form GET);
//   • halaman publik tetap memakai tombol (tidak auto-submit).
//
//   BC_DATA_DIR=…/.tafu TEST_BASE=http://127.0.0.1:7090 SHOT_DIR=/tmp/shots \
//     node tests/filter-otomatis.cjs
const { chromium } = require('playwright');
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7090';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const tanya = (url) => decodeURIComponent(String(url || '')).replace(BASE, '');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

  /* ---------------------------------------------- 1) pencarian otomatis */
  console.log('\n== 1) Mengetik di kotak cari langsung memuat hasil ==');
  await page.goto(BASE + '/admin/pelanggan', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  ok(await page.locator('form.autofilter').count() >= 1, 'form filter ditandai otomatis (.autofilter)');
  ok(await page.locator('.toolbar .af-chip').count() === 1, 'penanda “otomatis” tampil di kotak cari');
  const chip = await page.locator('.toolbar .af-chip').first().innerText();
  ok(/otomatis/i.test(chip), 'teks penanda = otomatis', chip);

  await page.click('.toolbar input[name=q]');
  await page.type('.toolbar input[name=q]', 'Budi', { delay: 40 });
  const auto = await page.waitForURL(/q=Budi/, { timeout: 8000 }).then(() => true).catch(() => false);
  ok(auto, 'mengetik TANPA klik memuat hasil (URL memuat q=Budi)', tanya(page.url()));
  ok(/_csrf/.test(page.url()) === false, 'URL hasil filter bersih (tanpa _csrf)', tanya(page.url()));
  ok(await page.locator('.toolbar input[name=q]').inputValue() === 'Budi', 'kata kunci tetap terisi setelah reload');
  ok(await page.evaluate(() => (document.activeElement || {}).name) === 'q',
    'fokus kembali ke kotak pencarian setelah hasil dimuat');
  const baris = await page.locator('.table tbody tr').count();
  ok(baris >= 1, 'tabel menampilkan hasil pencarian (' + baris + ' baris)');
  await page.screenshot({ path: SHOT + '/filter-otomatis.png' });

  /* ------------------------------------------------ 2) filter dropdown */
  console.log('\n== 2) Memilih dropdown langsung memuat hasil ==');
  await page.goto(BASE + '/admin/keuangan', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  await Promise.all([
    page.waitForNavigation(),
    page.locator('.toolbar select[name="jenis"]').selectOption('masuk')
  ]);
  ok(/jenis=masuk/.test(page.url()), 'pilih jenis → URL terisi jenis=masuk', tanya(page.url()));
  ok(await page.locator('.toolbar select[name="jenis"]').inputValue() === 'masuk', 'pilihan tetap terpilih setelah reload');
  ok(/_csrf/.test(page.url()) === false, 'dropdown tidak membawa _csrf', tanya(page.url()));

  /* --------------------------------------------------- 3) tanggal/bulan */
  console.log('\n== 3) Mengubah bulan/tanggal langsung memuat hasil ==');
  await page.goto(BASE + '/admin/penggajian', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  await Promise.all([
    page.waitForNavigation(),
    page.locator('.toolbar input[name="periode"]').fill('2026-10')
  ]);
  ok(/periode=2026-10/.test(page.url()), 'bulan penggajian otomatis diterapkan', tanya(page.url()));
  ok(/_csrf/.test(page.url()) === false, 'tidak ada token CSRF di URL penggajian', tanya(page.url()));
  ok(await page.locator('button[form="form-generate-gaji"]').count() === 1,
    'tombol “Generate slip” tetap terhubung ke form POST-nya sendiri');

  /* --------------------------------- 4) tombol manual = satu permintaan */
  console.log('\n== 4) Tombol Filter cadangan tetap bekerja (satu permintaan) ==');
  let hitung = 0;
  page.on('request', (r) => { if (/\/admin\/pelanggan\?/.test(r.url())) hitung++; });
  await page.goto(BASE + '/admin/pelanggan', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(200);
  const tombol = page.locator('.toolbar form.autofilter button[type=submit]').first();
  ok(await tombol.count() === 1, 'tombol Filter masih ada sebagai cadangan');
  const opacity = await tombol.evaluate((el) => getComputedStyle(el).opacity);
  ok(Number(opacity) < 1, 'tombol ditandai sebagai cadangan (opacity ' + opacity + ')');
  const judul = await tombol.getAttribute('title');
  ok(/otomatis/i.test(String(judul)), 'keterangan tombol menjelaskan filter otomatis', String(judul));
  await page.fill('.toolbar input[name=q]', 'Budi');
  await Promise.all([page.waitForNavigation(), tombol.click()]);
  await page.waitForTimeout(900);
  ok(/q=Budi/.test(page.url()), 'klik manual memuat hasil', tanya(page.url()));
  ok(hitung === 1, 'klik manual hanya menghasilkan SATU permintaan (tidak dobel)', String(hitung));

  /* --------------------------------------- 5) halaman lain ikut otomatis */
  console.log('\n== 5) Halaman filter lain juga otomatis ==');
  const lain = [
    ['/admin/inventaris', 'kabel'],
    ['/admin/tiket', 'gangguan'],
    ['/admin/isolir', 'ckn'],
    ['/admin/fider', 'fdr'],
    ['/admin/operator', 'budi'],
    ['/admin/koneksi', 'lyn'],
    ['/admin/pemakaian', 'a']
  ];
  for (const [url, kata] of lain) {
    await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(200);
    const kotak = page.locator('.toolbar input[name=q]');
    if (await kotak.count() === 0) { ok(false, `halaman ${url} punya kotak cari`); continue; }
    await kotak.click();
    await page.type('.toolbar input[name=q]', kata, { delay: 25 });
    const jadi = await page.waitForURL(new RegExp('q=' + kata), { timeout: 8000 }).then(() => true).catch(() => false);
    ok(jadi, `${url} otomatis memuat hasil saat mengetik`, tanya(page.url()));
    ok(/_csrf/.test(page.url()) === false, `${url} tanpa _csrf di URL`, tanya(page.url()));
  }

  /* -------------------------------------- 6) pencarian global (topbar) */
  console.log('\n== 6) Pencarian global topbar ==');
  await page.goto(BASE + '/admin', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  ok(await page.locator('.global-search .af-chip').count() === 0,
    'kotak cari topbar tidak diberi penanda (tetap pakai Enter)');
  await page.fill('.global-search input[name=q]', 'budi');
  await page.waitForTimeout(900);
  ok(page.url().endsWith('/admin'), 'mengetik di topbar tidak memindahkan halaman', tanya(page.url()));
  await Promise.all([page.waitForNavigation(), page.press('.global-search input[name=q]', 'Enter')]);
  ok(/\/admin\/cari\?q=budi/.test(page.url()), 'Enter di topbar membuka halaman pencarian', tanya(page.url()));

  /* ------------------------------------------ 7) halaman publik tetap manual */
  console.log('\n== 7) Halaman publik tetap memakai tombol ==');
  await page.goto(BASE + '/status', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  ok(await page.locator('form.autofilter').count() === 0, 'form publik tidak ikut autofilter');
  await page.fill('input[name="kode"]', 'lyn001');
  await page.waitForTimeout(900);
  ok(page.url().endsWith('/status'), 'halaman publik tidak auto-submit saat mengetik');

  /* ----------------------------------------------------- 8) mobile */
  console.log('\n== 8) Tampilan mobile ==');
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(BASE + '/admin/pelanggan', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(overflow <= 1, 'tidak ada overflow horizontal di mobile (' + overflow + 'px)');
  ok(await page.locator('.toolbar .af-chip').first().isHidden(), 'penanda “otomatis” disembunyikan di mobile');
  await page.screenshot({ path: SHOT + '/filter-otomatis-mobile.png' });

  ok(errs.length === 0, 'tidak ada error JavaScript', JSON.stringify(errs.slice(0, 3)));

  await browser.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); process.exit(1); }
})().catch((e) => { console.error('FATAL', e); process.exit(1); });

// Uji form Tambah/Ubah ODC & ODP:
//   1) “Port total” ODC terisi OTOMATIS 8 (begitu juga Kapasitas ODP = 8);
//   2) mengetik “Kode ODC” otomatis menyalin ke “Nama” (CAP → CAP, CAP-01 → CAP-01);
//   3) mengetik “Kode ODP” otomatis menyalin ke nama ODP (CAP-01 → CAP-01);
//   4) nama yang sudah diubah MANUAL tidak ditimpa lagi oleh kode;
//   5) server: port_total kosong pada ODC baru → 8 (bukan 0).
//
//   BC_DATA_DIR=…/.tocu TEST_BASE=http://127.0.0.1:7130 SHOT_DIR=/tmp/shots \
//     node tests/odc-odp-otomatis.cjs
const { chromium } = require('playwright');
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7130';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const { createRequire } = require('node:module');
const rq = createRequire(__filename);
const Database = rq('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

(async () => {
  const db = new Database(process.env.BC_DATA_DIR + '/billingnet.sqlite');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

  /* ------------------------------------------------- 1) nilai bawaan */
  console.log('\n== 1) Port total & kapasitas terisi otomatis 8 ==');
  await page.goto(BASE + '/admin/odp', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(350);
  ok(await page.locator('#f-odc-port_total').inputValue() === '8',
    'Port total ODC terisi otomatis 8', await page.locator('#f-odc-port_total').inputValue());
  ok(await page.locator('#f-odp-kapasitas').inputValue() === '8',
    'Kapasitas ODP terisi otomatis 8', await page.locator('#f-odp-kapasitas').inputValue());
  // dikosongkan → kembali 8
  await page.fill('#f-odc-port_total', '');
  await page.locator('#f-odc-port_total').blur();
  ok(await page.locator('#f-odc-port_total').inputValue() === '8',
    'Port total dikosongkan → otomatis kembali 8', await page.locator('#f-odc-port_total').inputValue());
  // masih bisa diubah manual
  await page.fill('#f-odc-port_total', '24');
  ok(await page.locator('#f-odc-port_total').inputValue() === '24', 'Port total tetap bisa diubah manual');
  await page.fill('#f-odc-port_total', '8');

  /* ------------------------------------------- 2) kode ODC → nama ODC */
  console.log('\n== 2) Kode ODC otomatis menyalin ke Nama ODC ==');
  await page.click('#f-odc-kode');
  await page.type('#f-odc-kode', 'CAP', { delay: 40 });
  ok(await page.locator('#f-odc-nama').inputValue() === 'CAP',
    'kode “CAP” → nama “CAP”', await page.locator('#f-odc-nama').inputValue());
  await page.type('#f-odc-kode', '-01', { delay: 40 });
  ok(await page.locator('#f-odc-nama').inputValue() === 'CAP-01',
    'kode “CAP-01” → nama “CAP-01”', await page.locator('#f-odc-nama').inputValue());
  // hapus sebagian → nama ikut
  await page.fill('#f-odc-kode', 'CBN');
  await page.waitForTimeout(120);
  ok(await page.locator('#f-odc-nama').inputValue() === 'CBN',
    'kode diganti → nama mengikuti', await page.locator('#f-odc-nama').inputValue());

  /* ------------------------------------ 3) nama diubah manual → dijaga */
  console.log('\n== 3) Nama yang diubah manual tidak ditimpa ==');
  await page.fill('#f-odc-nama', 'ODC Cikoneng Pusat');
  await page.click('#f-odc-kode');
  await page.type('#f-odc-kode', '-X', { delay: 40 });
  ok(await page.locator('#f-odc-nama').inputValue() === 'ODC Cikoneng Pusat',
    'nama manual tidak ditimpa saat kode ditambah', await page.locator('#f-odc-nama').inputValue());
  // nama dikosongkan → salin otomatis aktif lagi
  await page.fill('#f-odc-nama', '');
  await page.click('#f-odc-kode');
  await page.type('#f-odc-kode', 'Z', { delay: 40 });
  ok(await page.locator('#f-odc-nama').inputValue() === 'CBN-XZ',
    'nama dikosongkan → salin otomatis aktif kembali', await page.locator('#f-odc-nama').inputValue());

  /* ------------------------------------------------- 4) kode ODP → nama */
  console.log('\n== 4) Kode ODP otomatis menyalin ke Nama ODP ==');
  await page.click('#f-odp-kode');
  await page.type('#f-odp-kode', 'CAP-01', { delay: 40 });
  ok(await page.locator('#f-odp-nama').inputValue() === 'CAP-01',
    'kode ODP “CAP-01” → nama “CAP-01”', await page.locator('#f-odp-nama').inputValue());
  await page.fill('#f-odp-nama', 'ODP Pasar');
  await page.click('#f-odp-kode');
  await page.type('#f-odp-kode', '-2', { delay: 40 });
  ok(await page.locator('#f-odp-nama').inputValue() === 'ODP Pasar',
    'nama ODP manual tidak ditimpa', await page.locator('#f-odp-nama').inputValue());
  await page.fill('#f-odp-nama', '');

  /* ------------------------------------------------------ 5) simpan */
  console.log('\n== 5) Simpan ODC & ODP memakai nilai otomatis ==');
  await page.fill('#f-odc-kode', 'CAP');
  await page.waitForTimeout(120);
  ok(await page.locator('#f-odc-nama').inputValue() === 'CAP', 'nama ODC siap = CAP');
  await Promise.all([page.waitForNavigation(), page.locator('button', { hasText: 'Simpan ODC' }).click()]);
  const odc = db.prepare("SELECT * FROM odc WHERE kode = 'CAP'").get();
  ok(!!odc, 'ODC tersimpan dengan kode CAP', JSON.stringify(odc && odc.kode));
  ok(odc && odc.nama === 'CAP', 'nama ODC = CAP (hasil salin otomatis)', odc && odc.nama);
  ok(odc && Number(odc.port_total) === 8, 'port total ODC tersimpan 8', odc && String(odc.port_total));

  await page.goto(BASE + '/admin/odp', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  await page.fill('#f-odp-kode', 'CAP-01');
  await page.waitForTimeout(150);
  ok(await page.locator('#f-odp-nama').inputValue() === 'CAP-01', 'nama ODP siap = CAP-01');
  await Promise.all([page.waitForNavigation(), page.locator('button', { hasText: 'Simpan ODP' }).click()]);
  const odp = db.prepare("SELECT * FROM odp WHERE kode = 'CAP-01'").get();
  ok(!!odp, 'ODP tersimpan dengan kode CAP-01', JSON.stringify(odp && odp.kode));
  ok(odp && odp.nama === 'CAP-01', 'nama ODP = CAP-01', odp && odp.nama);
  ok(odp && Number(odp.kapasitas) === 8, 'kapasitas ODP tersimpan 8', odp && String(odp.kapasitas));

  const html = await page.content();
  ok(/<strong class="mono">CAP<\/strong>/.test(html), 'tabel ODC menampilkan kode CAP');
  ok(/CAP-01/.test(html), 'tabel ODP menampilkan kode CAP-01');
  await page.screenshot({ path: SHOT + '/odc-odp-otomatis.png' });

  /* ------------------------------------------- 6) halaman Edit ODC/ODP */
  console.log('\n== 6) Halaman Edit ODC & Edit ODP ==');
  await page.goto(BASE + '/admin/odc/' + odc.id, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  ok(await page.locator('#f-odc-port_total').inputValue() === '8', 'edit ODC menampilkan port total 8');
  ok(await page.locator('#f-odc-nama').inputValue() === 'CAP', 'edit ODC menampilkan nama CAP');

  // Simpan nama yang berbeda dari kode, lalu pastikan nama itu tidak ditimpa.
  await page.fill('#f-odc-nama', 'ODC Cikoneng Pusat');
  await Promise.all([page.waitForNavigation(), page.locator('button', { hasText: 'Simpan' }).first().click()]);
  await page.goto(BASE + '/admin/odc/' + odc.id, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  ok(await page.locator('#f-odc-nama').inputValue() === 'ODC Cikoneng Pusat',
    'edit ODC menyimpan nama khusus', await page.locator('#f-odc-nama').inputValue());
  await page.fill('#f-odc-kode', 'CAP2');
  await page.waitForTimeout(120);
  ok(await page.locator('#f-odc-nama').inputValue() === 'ODC Cikoneng Pusat',
    'edit ODC: nama yang sudah ada TIDAK ditimpa saat kode diubah', await page.locator('#f-odc-nama').inputValue());
  await page.fill('#f-odc-nama', '');
  await page.click('#f-odc-kode');
  await page.type('#f-odc-kode', 'X', { delay: 40 });
  ok(await page.locator('#f-odc-nama').inputValue() === 'CAP2X',
    'edit ODC: setelah nama dikosongkan, salin otomatis bekerja', await page.locator('#f-odc-nama').inputValue());

  await page.goto(BASE + '/admin/odp/' + odp.id, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  ok(await page.locator('#f-odp-kapasitas').inputValue() === '8', 'edit ODP menampilkan kapasitas 8');
  await page.fill('#f-odp-nama', '');
  await page.click('#f-odp-kode');
  await page.type('#f-odp-kode', '-B', { delay: 40 });
  ok(await page.locator('#f-odp-nama').inputValue() === 'CAP-01-B',
    'edit ODP: salin otomatis dari kode bekerja', await page.locator('#f-odp-nama').inputValue());

  /* --------------------------------- 7) server: port_total kosong → 8 */
  console.log('\n== 7) Server: port_total kosong pada ODC baru → 8 ==');
  const csrf = (/name="_csrf" value="([^"]+)"/.exec(await page.content()) || [])[1] || '';
  const kirim = await page.request.post(BASE + '/admin/odc', {
    form: { _csrf: csrf, kode: 'TANPA-PORT', nama: 'Tanpa Port', port_total: '' }, maxRedirects: 0
  });
  ok(kirim.status() === 302, 'POST ODC tanpa port_total diterima', String(kirim.status()));
  const tanpa = db.prepare("SELECT * FROM odc WHERE kode = 'TANPA-PORT'").get();
  ok(tanpa && Number(tanpa.port_total) === 8, 'port_total disimpan 8 (bukan 0)', tanpa && String(tanpa.port_total));

  /* --------------------------------------------------- 8) mobile */
  console.log('\n== 8) Mobile ==');
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(BASE + '/admin/odp', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(overflow <= 1, 'tidak ada overflow horizontal di mobile (' + overflow + 'px)');
  ok(await page.locator('#f-odc-port_total').inputValue() === '8', 'mobile: port total tetap 8');

  ok(errs.length === 0, 'tidak ada error JavaScript', JSON.stringify(errs.slice(0, 3)));
  db.close();
  await browser.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); process.exit(1); }
})().catch((e) => { console.error('FATAL', e); process.exit(1); });

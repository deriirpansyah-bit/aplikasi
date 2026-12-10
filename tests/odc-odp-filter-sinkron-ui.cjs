// Uji tampilan & interaksi (Playwright):
//  • kotak pencarian ODC & ODP TERPISAH benar-benar bekerja sendiri-sendiri
//    (mengetik di kotak ODC tidak menyaring tabel ODP, dan sebaliknya),
//    pencarian otomatis (tanpa klik) tetap berlaku di kedua kotak;
//  • tombol/tab “Sinkronisasi” membuka halaman Sinkronisasi ODC & ODP;
//  • klik “Sinkronkan sekarang” benar-benar merapikan data (angka cache) lalu
//    menampilkan pesan hasil;
//  • desktop & mobile tanpa overflow, tanpa error konsol.
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7733';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT_DIR = process.env.SHOT_DIR || '';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

(async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const konsol = [];
  page.on('console', (m) => { if (m.type() === 'error') konsol.push(m.text()); });
  page.on('pageerror', (e) => konsol.push('pageerror: ' + e.message));

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await page.click('button[type="submit"]');
  await page.waitForLoadState('networkidle');

  const teks = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const jmlOdc = async () => Number((/Optical Distribution Cabinet · (\d+) ODC/.exec(teks(await page.locator('.content').innerText())) || [])[1]);
  const jmlOdp = async () => Number((/Optical Distribution Point & kapasitas · (\d+) ODP/.exec(teks(await page.locator('.content').innerText())) || [])[1]);

  /* ------------------------------------------------------------- setup data */
  let r = await page.goto(BASE + '/admin/odp');
  let tok = await page.locator('input[name="_csrf"]').first().getAttribute('value');
  const post = async (path, data) => page.evaluate(async ([p, d]) => {
    const body = new URLSearchParams(d).toString();
    const res = await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, credentials: 'same-origin', redirect: 'manual' });
    return res.status;
  }, [BASE + path, { _csrf: tok, ...data }]);
  await post('/admin/odc', { kode: 'UI-ODC-A', nama: 'ODC UI A', port_total: '8' });
  await post('/admin/odc', { kode: 'UI-ODC-B', nama: 'ODC UI B', port_total: '8' });
  const odcA = db.prepare("SELECT * FROM odc WHERE kode='UI-ODC-A'").get();
  const odcB = db.prepare("SELECT * FROM odc WHERE kode='UI-ODC-B'").get();
  await post('/admin/odp', { kode: 'UI-ODP-A1', nama: 'ODP UI A1', odc_id: String(odcA.id), odc_port: '1', kapasitas: '8' });
  await post('/admin/odp', { kode: 'UI-ODP-B1', nama: 'ODP UI B1', odc_id: String(odcB.id), odc_port: '1', kapasitas: '8' });
  const odpA1 = db.prepare("SELECT * FROM odp WHERE kode='UI-ODP-A1'").get();
  ok(!!odcA && !!odcB && !!odpA1, 'data uji ODC/ODP siap');

  /* ------------------------------------- 1) dua kotak pencarian terpisah */
  console.log('\n== 1) Pencarian ODC & ODP terpisah ==');
  await page.goto(BASE + '/admin/odp');
  await page.waitForLoadState('networkidle');
  const cariOdc = page.locator('input[name="q_odc"]');
  const cariOdp = page.locator('input[name="q_odp"]');
  ok(await cariOdc.count() === 1, 'kotak pencarian ODC ada (1 buah)');
  ok(await cariOdp.count() === 1, 'kotak pencarian ODP ada (1 buah)');
  const sebelumOdc = await jmlOdc();
  const sebelumOdp = await jmlOdp();
  ok(sebelumOdc >= 2 && sebelumOdp >= 2, 'kedua tabel berisi data awal', `${sebelumOdc}/${sebelumOdp}`);

  // mengetik di kotak ODC → hanya ODC yang tersaring (pencarian otomatis)
  await cariOdc.fill('UI-ODC-A');
  await page.waitForTimeout(1200);
  ok(/q_odc=UI-ODC-A/.test(page.url()), 'pencarian ODC otomatis berjalan tanpa klik', page.url());
  ok(await jmlOdc() === 1, 'tabel ODC tersaring jadi 1 baris', String(await jmlOdc()));
  ok(await jmlOdp() === sebelumOdp, 'tabel ODP tetap utuh saat mencari ODC', `${await jmlOdp()} vs ${sebelumOdp}`);

  // mengetik di kotak ODP → hanya ODP yang tersaring, kata kunci ODC tetap
  await cariOdp.fill('UI-ODP-B1');
  await page.waitForTimeout(1200);
  ok(/q_odp=UI-ODP-B1/.test(page.url()) && /q_odc=UI-ODC-A/.test(page.url()),
    'kedua kata kunci tersimpan di URL', page.url());
  ok(await jmlOdp() === 1, 'tabel ODP tersaring jadi 1 baris', String(await jmlOdp()));
  ok(await jmlOdc() === 1, 'tabel ODC masih memakai kata kuncinya sendiri', String(await jmlOdc()));

  // reset ODC saja
  /* form di kartu ODC = satu-satunya yang punya kotak cari q_odc (toolbar hanya
     membawa input hidden), jadi reset-nya hanya menghapus kata kunci ODC. */
  const resetOdc = page.locator('form:has(input.search-inp[name="q_odc"]) a.btn');
  ok(await resetOdc.count() >= 1, 'tombol reset khusus ODC ada');
  await resetOdc.first().click();
  await page.waitForLoadState('networkidle');
  ok(await jmlOdc() >= 2, 'reset ODC mengembalikan seluruh ODC', String(await jmlOdc()));
  ok(await jmlOdp() === 1 && /q_odp=UI-ODP-B1/.test(page.url()), 'reset ODC tidak menghapus kata kunci ODP', page.url());

  /* ------------------------------------------------ 2) menu Sinkronisasi */
  console.log('\n== 2) Menu & halaman Sinkronisasi ==');
  await page.goto(BASE + '/admin/odp');
  await page.waitForLoadState('networkidle');
  const tautanSinkron = page.locator('.nav-link', { hasText: 'Sinkronisasi ODC & ODP' });
  ok(await tautanSinkron.count() === 1, 'menu sidebar “Sinkronisasi ODC & ODP” ada');
  ok(await tautanSinkron.first().evaluate(el => el.classList.contains('active')) === false,
    'menu ODC & ODP yang aktif saat berada di /admin/odp');
  await page.locator('.toolbar a', { hasText: 'Sinkronisasi' }).first().click();
  await page.waitForLoadState('networkidle');
  ok(/\/admin\/odp\/sinkron$/.test(page.url()), 'tombol Sinkronisasi membuka halaman sinkronisasi', page.url());
  ok(/Sinkronisasi ODC & ODP/.test(await page.locator('.topbar h1').innerText()), 'judul halaman benar');
  ok(await page.locator('.nav-link.active', { hasText: 'Sinkronisasi ODC & ODP' }).count() === 1,
    'menu Sinkronisasi aktif (dan hanya itu)');
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/odc-sinkron.png' });

  /* ------------------------------- 3) klik Sinkronkan benar-benar bekerja */
  console.log('\n== 3) Klik “Sinkronkan sekarang” ==');
  db.prepare('UPDATE odp SET terpakai = 77 WHERE id = ?').run(odpA1.id);
  ok(Number(db.prepare('SELECT terpakai FROM odp WHERE id=?').get(odpA1.id).terpakai) === 77, 'cache terpakai sengaja dirusak (77)');
  await page.goto(BASE + '/admin/odp/sinkron');
  await page.waitForLoadState('networkidle');
  const infoSebelum = await page.locator('.content').innerText();
  ok(/Bisa dirapikan otomatis/.test(infoSebelum), 'kartu ringkasan temuan tampil');
  page.once('dialog', (d) => d.accept());
  await page.locator('button', { hasText: 'Sinkronkan sekarang' }).first().click();
  await page.waitForLoadState('networkidle');
  const flash = await page.locator('.flash').first().innerText().catch(() => '');
  ok(/Sinkronisasi ODC & ODP selesai/.test(flash || ''), 'pesan hasil sinkronisasi tampil', (flash || '').slice(0, 140));
  ok(/baris dirapikan/.test(flash || ''), 'pesan menyebut jumlah baris yang dirapikan', (flash || '').slice(0, 140));
  ok(Number(db.prepare('SELECT terpakai FROM odp WHERE id=?').get(odpA1.id).terpakai) === 0,
    'cache terpakai benar-benar dihitung ulang (77 → 0)',
    String(db.prepare('SELECT terpakai FROM odp WHERE id=?').get(odpA1.id).terpakai));
  ok(/Sinkronisasi terakhir/.test(await page.locator('.content').innerText()), 'waktu sinkronisasi terakhir tampil');

  /* ------------------------------------------------------------- mobile */
  console.log('\n== 4) Mobile: filter & halaman sinkronisasi ==');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + '/admin/odp');
  await page.waitForLoadState('networkidle');
  ok(await page.locator('input[name="q_odc"]').isVisible() && await page.locator('input[name="q_odp"]').isVisible(),
    'kedua kotak pencarian terlihat di mobile');
  let overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok(!overflow, 'halaman ODC & ODP tidak overflow di mobile',
    await page.evaluate(() => String(document.documentElement.scrollWidth)));
  await page.goto(BASE + '/admin/odp/sinkron');
  await page.waitForLoadState('networkidle');
  overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok(!overflow, 'halaman Sinkronisasi tidak overflow di mobile',
    await page.evaluate(() => String(document.documentElement.scrollWidth)));
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/odc-sinkron-mobile.png' });

  ok(konsol.length === 0, 'tidak ada error konsol', konsol.slice(0, 3).join(' | '));
  await browser.close();

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

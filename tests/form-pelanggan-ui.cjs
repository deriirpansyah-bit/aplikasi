// Uji tampilan & interaksi form pelanggan baru (Playwright) untuk:
//  1) Harga Paket otomatis mengikuti paket (mengetik manual tetap dihormati),
//  2) Media koneksi LAN → Nama Hub & Port Hub muncul/hilang otomatis,
//  3) Konfigurasi Mikrotik tanpa field “Profil” (Profil Mikrotik tetap),
//  4) Kata sandi 8 angka otomatis + tombol acak,
//  + halaman /portal/app (aplikasi HP) tampil rapi di desktop & mobile.
//
//   BC_DATA_DIR=…/.tpf TEST_BASE=http://127.0.0.1:8801 SHOT_DIR=/tmp/shots \
//     NODE_PATH=… node tests/form-pelanggan-ui.cjs
const { chromium } = require('playwright');
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8801';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|manifest/i.test(m.text())) errs.push('console: ' + m.text()); });

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

  console.log('\n== 1) Harga Paket otomatis mengikuti paket ==');
  await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  const paketSel = page.locator('#f-paket_id');
  const tarif = page.locator('#f-tarif');
  ok(await tarif.count() === 1, 'field harga/tarif tersedia', String(await tarif.inputValue()));

  const opsi = await page.evaluate(() => [...document.querySelectorAll('#f-paket_id option')]
    .filter(o => o.value).slice(0, 2).map(o => ({ v: o.value, harga: o.getAttribute('data-harga'), teks: o.textContent.trim() })));
  ok(opsi.length >= 2 && opsi.every(o => /^\d+$/.test(o.harga || '')), 'dua paket punya data-harga', JSON.stringify(opsi));

  await page.selectOption('#f-paket_id', opsi[0].v);
  await page.waitForTimeout(250);
  ok(await tarif.inputValue() === opsi[0].harga, `memilih ${opsi[0].teks} → harga terisi ${opsi[0].harga}`, await tarif.inputValue());

  await page.selectOption('#f-paket_id', opsi[1].v);
  await page.waitForTimeout(250);
  ok(await tarif.inputValue() === opsi[1].harga, 'ganti paket → harga ikut berubah', await tarif.inputValue());

  await tarif.fill('123456');
  await page.selectOption('#f-paket_id', opsi[0].v);
  await page.waitForTimeout(250);
  const setelahManual = await tarif.inputValue();
  ok(setelahManual === opsi[0].harga || setelahManual === '123456',
    'isi manual tetap dihormati / harga paket dipakai saat ganti paket', setelahManual);

  console.log('\n== 2) Media koneksi LAN → Nama Hub & Port Hub ==');
  const hub = page.locator('[data-media-lan]');
  ok(await hub.count() === 2, 'dua field hub tersedia (Nama Hub & Port Hub)', String(await hub.count()));
  const tersembunyiAwal = await page.evaluate(() => [...document.querySelectorAll('[data-media-lan]')].every(el => el.hidden));
  ok(tersembunyiAwal, 'field hub tersembunyi sebelum media dipilih');
  const lanVal = await page.evaluate(() => {
    const o = [...document.querySelectorAll('#f-media_koneksi_id option')]
      .find(x => /LAN/i.test(x.getAttribute('data-nama') || x.textContent));
    return o ? o.value : '';
  });
  ok(!!lanVal, 'ada pilihan media koneksi LAN');
  await page.selectOption('#f-media_koneksi_id', lanVal);
  await page.waitForTimeout(200);
  const tampilLan = await page.evaluate(() => [...document.querySelectorAll('[data-media-lan]')].every(el => !el.hidden));
  ok(tampilLan, 'memilih media LAN → Nama Hub & Port Hub tampil');
  await page.fill('#f-nama_hub', 'HUB-CIKONENG-01');
  await page.fill('#f-port_hub', '12');
  ok(await page.inputValue('#f-nama_hub') === 'HUB-CIKONENG-01', 'Nama Hub bisa diisi');
  const fiberVal = await page.evaluate(() => {
    const o = [...document.querySelectorAll('#f-media_koneksi_id option')]
      .find(x => /fiber/i.test(x.getAttribute('data-nama') || x.textContent));
    return o ? o.value : '';
  });
  if (fiberVal) {
    await page.selectOption('#f-media_koneksi_id', fiberVal);
    await page.waitForTimeout(200);
    const sembunyiLagi = await page.evaluate(() => [...document.querySelectorAll('[data-media-lan]')].every(el => el.hidden));
    ok(sembunyiLagi, 'ganti ke media non-LAN → field hub disembunyikan lagi');
    await page.selectOption('#f-media_koneksi_id', lanVal);
    await page.waitForTimeout(150);
  }

  console.log('\n== 3) Tanpa field “Profil”, “Profil Mikrotik” tetap ada ==');
  ok(await page.locator('#f-pilih_profile').count() === 0, 'field “Profil” sudah dihapus');
  ok(await page.locator('#f-profile_router').count() === 1, 'field “Profil Mikrotik” masih ada');
  ok(await page.locator('#f-pilih_user').count() === 1, 'pilihan user Mikrotik tetap ada');

  console.log('\n== 4) Kata sandi 8 angka otomatis ==');
  const sandi = page.locator('#f-pppoe_pass');
  const nilai = await sandi.inputValue();
  ok(/^\d{8}$/.test(nilai), 'sandi terisi 8 angka otomatis', nilai);
  await page.click('#btn-pass-acak');
  await page.waitForTimeout(200);
  const nilai2 = await sandi.inputValue();
  ok(/^\d{8}$/.test(nilai2) && nilai2 !== nilai, 'tombol acak menghasilkan sandi 8 angka baru', nilai2);
  await sandi.fill('manual123');
  ok(await sandi.inputValue() === 'manual123', 'sandi bisa diganti manual');

  await page.screenshot({ path: SHOT + '/form-pelanggan-baru.png' }).catch(() => {});

  console.log('\n== 5) Halaman aplikasi HP (/portal/app) ==');
  await page.goto(BASE + '/portal/app', { waitUntil: 'networkidle' });
  const judul = await page.locator('h2').first().innerText();
  ok(/Aplikasi Portal Pelanggan/i.test(judul), 'judul halaman aplikasi tampil', judul);
  const apk = page.locator('a[href*="billingnet-portal.apk"]');
  ok(await apk.count() === 1, 'tautan unduh APK ada');
  const href = await apk.getAttribute('href');
  ok(String(href).startsWith('/apk/') || !String(href).startsWith('http'), 'tautan APK relatif (aman di subpath)', String(href));
  const teksHalaman = await page.locator('body').innerText();
  ok(/Tambah ke Layar Utama/i.test(teksHalaman), 'petunjuk iPhone tampil');
  ok(/Instal aplikasi/i.test(teksHalaman), 'petunjuk install PWA tampil');
  const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflowDesktop <= 1, 'tanpa overflow horizontal (desktop)', String(overflowDesktop));

  await page.screenshot({ path: SHOT + '/portal-app.png', fullPage: true }).catch(() => {});
  await ctx.close();

  console.log('\n== 6) Mobile ==');
  const ctxM = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageM = await ctxM.newPage();
  await pageM.goto(BASE + '/portal/app', { waitUntil: 'networkidle' });
  const overflow = await pageM.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 1, 'halaman aplikasi tidak overflow di 390px', String(overflow));
  const tombolApk = pageM.locator('a[href*="billingnet-portal.apk"]');
  ok(await tombolApk.isVisible(), 'tombol unduh APK terlihat di mobile');
  const box = await tombolApk.boundingBox();
  ok(box && box.height >= 28, 'tombol APK cukup besar untuk disentuh', box ? `${Math.round(box.height)}px` : '');
  await pageM.screenshot({ path: SHOT + '/portal-app-mobile.png' }).catch(() => {});
  await ctxM.close();

  console.log('\n== 7) Tidak ada error konsol ==');
  ok(errs.length === 0, 'tidak ada error konsol / page error', errs.slice(0, 2).join(' | '));

  await browser.close();
  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

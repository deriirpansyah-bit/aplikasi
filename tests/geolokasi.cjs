// Uji fitur **“Lokasi saya” (share lokasi / GPS perangkat)** pada SEMUA form yang
// punya field “Titik Koordinat”:
//   • Pelanggan Baru & Edit Pelanggan, Layanan, Area, ODC, ODP, Fider, dan master
//     Perangkat Peta masing-masing punya tombol data-geo-ambil;
//   • klik tombol → koordinat terisi “lat,lng” (7 desimal) dari geolocation;
//   • tempel tautan Google Maps → otomatis dirapikan jadi “lat,lng”;
//   • nilai tersimpan ke database saat form disimpan;
//   • halaman dengan dua form (ODC & ODP) punya tombol terpisah yang tidak saling
//     menimpa; peta pelanggan ikut memakai titik hasil GPS.
//
//   BC_DATA_DIR=…/.tgeo TEST_BASE=http://127.0.0.1:7160 SHOT_DIR=/tmp/shots \
//     node tests/geolokasi.cjs
const { chromium } = require('playwright');
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7160';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const { createRequire } = require('node:module');
const rq = createRequire(__filename);
const Database = rq('better-sqlite3');

const GPS = { latitude: -6.9175123, longitude: 107.6191876 };
const GPS_TEKS = '-6.9175123,107.6191876';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

(async () => {
  const db = new Database(process.env.BC_DATA_DIR + '/billingnet.sqlite');

  /* Pelanggan uji untuk halaman Edit Pelanggan */
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  let r = await c.req('/admin/pelanggan/baru');
  const paketId = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get().id;
  await c.post('/admin/pelanggan', {
    _csrf: c.csrf(r.text), nama: 'Pelanggan Geo Uji', telepon: '081200006001', alamat: 'Jl. Geo Uji',
    paket_id: String(paketId), tarif: '200000', jatuh_tempo: '10', aktif: '1',
    tanggal_daftar: new Date().toISOString().slice(0, 10), kode_unik_aktif: '0', kirim_tagihan: '0'
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama = 'Pelanggan Geo Uji'").get();

  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    geolocation: GPS, permissions: ['geolocation']
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

  /* ---------------------------------------------- 1) tombol ada di semua form */
  console.log('\n== 1) Tombol “Lokasi saya” ada di semua form berkoordinat ==');
  const halaman = [
    ['/admin/pelanggan/baru', ['f-koordinat'], 'Pelanggan Baru'],
    ['/admin/pelanggan/' + pel.id + '/edit', ['f-koordinat'], 'Edit Pelanggan'],
    ['/admin/layanan/baru', ['f-koordinat'], 'Layanan Baru'],
    ['/admin/area/baru', ['f-koordinat'], 'Area Baru'],
    ['/admin/odp', ['f-odc-koordinat', 'f-odp-koordinat'], 'ODC & ODP'],
    ['/admin/fider/baru', ['f-koordinat'], 'Fider Baru'],
    ['/admin/master?tabel=perangkat', ['f-koordinat'], 'Master Perangkat Peta']
  ];
  for (const [url, ids, label] of halaman) {
    await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(280);
    for (const id of ids) {
      ok(await page.locator(`[data-geo-ambil="${id}"]`).count() === 1,
        `${label}: tombol “Lokasi saya” untuk #${id}`);
      ok(await page.locator('#' + id).count() === 1, `${label}: input #${id} ada`);
    }
    ok(await page.locator('.geo-status').count() >= ids.length, `${label}: status lokasi ditampilkan`);
  }

  /* ------------------------------------------- 2) klik → koordinat terisi GPS */
  console.log('\n== 2) Klik tombol mengisi koordinat dari GPS ==');
  async function isiGps(url, id, label) {
    await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(280);
    await page.locator(`[data-geo-ambil="${id}"]`).click();
    await page.waitForTimeout(1300);
    const nilai = await page.locator('#' + id).inputValue();
    ok(nilai === GPS_TEKS, `${label}: koordinat terisi ${GPS_TEKS}`, nilai);
    const status = await page.locator('#' + id).evaluate((el) => {
      const blok = el.closest('.fld');
      const st = blok && blok.querySelector('[data-geo-status]');
      return st ? st.innerText.replace(/\s+/g, ' ') : '';
    });
    ok(/akurasi/i.test(status), `${label}: status menyebut akurasi`, status.slice(0, 70));
    return nilai;
  }
  await isiGps('/admin/pelanggan/baru', 'f-koordinat', 'Pelanggan Baru');
  await isiGps('/admin/pelanggan/' + pel.id + '/edit', 'f-koordinat', 'Edit Pelanggan');
  await isiGps('/admin/layanan/baru', 'f-koordinat', 'Layanan Baru');
  await isiGps('/admin/area/baru', 'f-koordinat', 'Area Baru');
  await isiGps('/admin/fider/baru', 'f-koordinat', 'Fider Baru');
  await isiGps('/admin/master?tabel=perangkat', 'f-koordinat', 'Master Perangkat');

  /* ---------------------------------- 3) ODC & ODP pada satu halaman terpisah */
  console.log('\n== 3) ODC & ODP punya tombol sendiri (tidak saling menimpa) ==');
  await page.goto(BASE + '/admin/odp', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  await page.locator('[data-geo-ambil="f-odc-koordinat"]').click();
  await page.waitForTimeout(1300);
  ok(await page.locator('#f-odc-koordinat').inputValue() === GPS_TEKS, 'ODC terisi dari GPS');
  ok(await page.locator('#f-odp-koordinat').inputValue() === '', 'ODP tetap kosong saat tombol ODC diklik');
  await page.locator('[data-geo-ambil="f-odp-koordinat"]').click();
  await page.waitForTimeout(1300);
  ok(await page.locator('#f-odp-koordinat').inputValue() === GPS_TEKS, 'ODP terisi dari GPS');
  ok(await page.locator('#f-odc-koordinat').inputValue() === GPS_TEKS, 'nilai ODC tidak berubah');

  /* --------------------------------------- 4) tempel tautan Google Maps */
  console.log('\n== 4) Tempel tautan Google Maps → dirapikan jadi lat,lng ==');
  await page.fill('#f-odc-koordinat', 'https://www.google.com/maps/@-6.9300,107.6300,17z');
  await page.locator('#f-odc-koordinat').blur();
  await page.waitForTimeout(300);
  const urai1 = await page.locator('#f-odc-koordinat').inputValue();
  const [uLat, uLng] = urai1.split(',').map(Number);
  ok(Math.abs(uLat + 6.93) < 1e-9 && Math.abs(uLng - 107.63) < 1e-9,
    'tautan @lat,lng diurai', urai1);
  await page.fill('#f-odc-koordinat', 'https://maps.google.com/?q=-6.94,107.64');
  await page.locator('#f-odc-koordinat').blur();
  await page.waitForTimeout(300);
  ok(await page.locator('#f-odc-koordinat').inputValue() === '-6.94,107.64',
    'tautan ?q=lat,lng diurai', await page.locator('#f-odc-koordinat').inputValue());

  /* ---------------------------------------------- 5) nilai ikut tersimpan */
  console.log('\n== 5) Koordinat hasil GPS tersimpan ke database ==');
  await page.goto(BASE + '/admin/area/baru', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(280);
  await page.fill('#f-kode_area', 'GEOA');
  await page.fill('#f-nama', 'Area GPS Uji');
  await page.locator('[data-geo-ambil="f-koordinat"]').click();
  await page.waitForTimeout(1300);
  await Promise.all([page.waitForNavigation(), page.locator('button', { hasText: 'Simpan' }).first().click()]);
  const area = db.prepare("SELECT * FROM area WHERE kode_area = 'GEOA'").get();
  ok(!!area && area.koordinat === GPS_TEKS, 'koordinat area tersimpan dari GPS', area && area.koordinat);

  await page.goto(BASE + '/admin/odp', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(280);
  await page.locator('[data-geo-ambil="f-odc-koordinat"]').click();
  await page.waitForTimeout(1300);
  await page.fill('#f-odc-kode', 'ODC-GPS');
  await page.waitForTimeout(150);
  await Promise.all([page.waitForNavigation(), page.locator('button', { hasText: 'Simpan ODC' }).click()]);
  const odc = db.prepare("SELECT * FROM odc WHERE kode = 'ODC-GPS'").get();
  ok(!!odc && odc.koordinat === GPS_TEKS, 'koordinat ODC tersimpan dari GPS', odc && odc.koordinat);

  /* ------------------------------------------ 6) peta pelanggan ikut titik GPS */
  console.log('\n== 6) Peta pelanggan memakai titik hasil GPS ==');
  await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  await page.locator('[data-geo-ambil="f-koordinat"]').click();
  await page.waitForTimeout(1300);
  ok(await page.locator('#f-latitude').inputValue() === GPS.latitude.toFixed(7),
    'input latitude terisi', await page.locator('#f-latitude').inputValue());
  ok(await page.locator('#f-longitude').inputValue() === GPS.longitude.toFixed(7),
    'input longitude terisi', await page.locator('#f-longitude').inputValue());
  await page.locator('#btn-peta').click();
  await page.waitForTimeout(900);
  ok(await page.locator('#peta-picker').isVisible(), 'peta titik terbuka');
  ok(await page.locator('#peta-picker .leaflet-marker-icon').count() >= 1, 'marker tampil di peta');
  await page.screenshot({ path: SHOT + '/geolokasi-pelanggan.png' });

  /* -------------------------------------------- 7) izin ditolak → pesan jujur */
  console.log('\n== 7) Izin lokasi ditolak → pesan jelas ==');
  /* Batas platform: 1 tab aktif per browser instance → uji ini memakai instance
     baru (tanpa izin geolocation) supaya jalur “izin ditolak” benar-benar diuji. */
  const browserTolak = await chromium.launch();
  const ctxTolak = await browserTolak.newContext({ viewport: { width: 1200, height: 900 } });
  const pTolak = await ctxTolak.newPage();
  await pTolak.goto(BASE + '/login');
  await pTolak.fill('input[name="username"]', 'admin');
  await pTolak.fill('input[name="password"]', 'admin123');
  await Promise.all([pTolak.waitForNavigation(), pTolak.click('button[type="submit"]')]);
  await pTolak.goto(BASE + '/admin/area/baru', { waitUntil: 'domcontentloaded' });
  await pTolak.waitForTimeout(300);
  await pTolak.locator('[data-geo-ambil="f-koordinat"]').click();
  await pTolak.waitForTimeout(2500);
  const statusTolak = await pTolak.locator('[data-geo-status]').first().innerText();
  ok(/izin lokasi|tidak dapat diambil|tidak mendukung/i.test(statusTolak),
    'pesan menjelaskan izin lokasi ditolak', statusTolak.replace(/\s+/g, ' ').slice(0, 90));
  ok(await pTolak.locator('#f-koordinat').inputValue() === '', 'koordinat tidak diisi nilai palsu');
  ok(await pTolak.locator('[data-geo-ambil="f-koordinat"]').isEnabled(), 'tombol aktif lagi setelah gagal');
  await browserTolak.close();

  /* ---------------------------------------------------- 8) mobile */
  console.log('\n== 8) Tampilan mobile ==');
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(overflow <= 1, 'tidak ada overflow horizontal di mobile (' + overflow + 'px)');
  ok(await page.locator('[data-geo-ambil="f-koordinat"]').isVisible(), 'tombol tetap terlihat di mobile');
  await page.screenshot({ path: SHOT + '/geolokasi-mobile.png' });

  ok(errs.length === 0, 'tidak ada error JavaScript', JSON.stringify(errs.slice(0, 3)));

  db.close();
  await browser.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); process.exit(1); }
})().catch((e) => { console.error('FATAL', e); process.exit(1); });

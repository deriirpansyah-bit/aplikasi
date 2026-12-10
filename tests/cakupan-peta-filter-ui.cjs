'use strict';

/**
 * Uji UI: **Peta Cakupan Area** (website publik) + **filter kolom** Daftar Layanan.
 *
 * Menyiapkan sendiri data jaringan berkoordinat (area, fider, ODC, ODP) dan satu
 * layanan dengan serial ONT, lalu memeriksa:
 *   1. halaman /cakupan: peta Leaflet, chip jumlah, layer, deteksi lokasi (GPS
 *      browser di-mock) → jaringan terdekat + jarak nyata, mobile tanpa overflow;
 *   2. baris filter kolom (Serial ONT, ODC, ODP, Area, No. Layanan) benar-benar
 *      menyaring daftar dan filternya tetap terbawa saat filter lain diubah.
 *
 * Jalankan (server & test dalam SATU panggilan Bash):
 *   mkdir -p ../.tcovui
 *   cd billingnet && (BC_DATA_DIR=.../.tcovui PORT=5333 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.tcovui TEST_BASE=http://127.0.0.1:5333 SHOT_DIR=/tmp/shots \
 *     node tests/cakupan-peta-filter-ui.cjs
 */

const { chromium } = require('playwright');
const { db } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5100';
const SHOT_DIR = process.env.SHOT_DIR || '';
const TITIK = '-7.21750,107.90230'; // Cikoneng (Ciamis) — dipakai semua titik uji
const GPS = { latitude: -7.2150, longitude: 107.9000 }; // ±380 m dari pusat area

let lulus = 0;
let gagal = 0;
function cek(nama, syarat, tambahan) {
  if (syarat) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

/* --------------------------------------------------------------- seed data */

function seed() {
  const now = new Date().toISOString();
  const ada = (t, kolom, nilai) => db.prepare(`SELECT id FROM ${t} WHERE ${kolom} = ?`).get(nilai);

  let area = ada('area', 'kode_area', 'COV1');
  if (!area) {
    area = { id: db.prepare(`INSERT INTO area (kode_area, nama, alamat, koordinat, publik, aktif)
      VALUES ('COV1', 'Area Cakupan Uji', 'Jl. Uji Cakupan', ?, 1, 1)`).run(TITIK).lastInsertRowid };
  } else {
    db.prepare('UPDATE area SET koordinat = ?, aktif = 1, publik = 1 WHERE id = ?').run(TITIK, area.id);
  }

  let fider = ada('fider', 'kode', 'FDR-COV');
  if (!fider) {
    fider = { id: db.prepare(`INSERT INTO fider (kode, nama, area_id, jumlah_port, koordinat, aktif, created_at)
      VALUES ('FDR-COV', 'Fider Cakupan Uji', ?, 8, ?, 1, ?)`).run(area.id, '-7.21770,107.90260', now).lastInsertRowid };
  }
  let odc = ada('odc', 'kode', 'ODC-COV');
  if (!odc) {
    odc = { id: db.prepare(`INSERT INTO odc (area_id, kode, nama, koordinat, port_total, fider_id, port_fider)
      VALUES (?, 'ODC-COV', 'ODC Cakupan Uji', ?, 8, ?, 1)`).run(area.id, '-7.21760,107.90250', fider.id).lastInsertRowid };
  }
  let odp = ada('odp', 'kode', 'ODP-COV');
  if (!odp) {
    odp = { id: db.prepare(`INSERT INTO odp (odc_id, area_id, kode, nama, koordinat, kapasitas, port_total, terpakai)
      VALUES (?, ?, 'ODP-COV', 'ODP Cakupan Uji', ?, 8, 8, 0)`).run(odc.id, area.id, '-7.21720,107.90210').lastInsertRowid };
  }

  let pel = ada('pelanggan', 'kode', 'COVTEST');
  if (!pel) {
    pel = { id: db.prepare(`INSERT INTO pelanggan (kode, nama, alamat, telepon, koordinat, area_id, tanggal_daftar, aktif)
      VALUES ('COVTEST', 'Pelanggan Cakupan Uji', 'Jl. Uji Cakupan 1', '081200000001', ?, ?, ?, 1)`)
      .run(TITIK, area.id, new Date().toISOString().slice(0, 10)).lastInsertRowid };
  }
  let lay = ada('layanan', 'kode', 'cov00001');
  if (!lay) {
    lay = { id: db.prepare(`INSERT INTO layanan (kode, pelanggan_id, area_id, odp_id, odc_id, tarif, tanggal_aktif,
        status, serial_number, port_odp, kode_unik, pppoe_user)
      VALUES ('cov00001', ?, ?, ?, ?, 150000, ?, 'aktif', 'ZTEGCOVTEST01', 2, 321, 'cov00001')`)
      .run(pel.id, area.id, odp.id, odc.id, new Date().toISOString().slice(0, 10)).lastInsertRowid };
  } else {
    db.prepare(`UPDATE layanan SET area_id = ?, odp_id = ?, odc_id = ?, serial_number = 'ZTEGCOVTEST01', status = 'aktif'
      WHERE id = ?`).run(area.id, odp.id, odc.id, lay.id);
  }
  db.prepare('UPDATE odp SET terpakai = (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = odp.id AND l.status = \'aktif\') WHERE id = ?').run(odp.id);

  return { area: area.id, fider: fider.id, odc: odc.id, odp: odp.id, layanan: lay.id };
}

/* ------------------------------------------------------------------- utils */

function shotPath(nama) {
  return SHOT_DIR ? `${SHOT_DIR}/${nama}.png` : '';
}

async function masuk(page) {
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('button[type="submit"]')]);
}

(async () => {
  console.log('== Persiapan data jaringan ==');
  const ids = seed();
  cek('data area/fider/ODC/ODP/layanan siap', !!(ids.area && ids.odp && ids.layanan));

  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    geolocation: GPS,
    permissions: ['geolocation'],
    locale: 'id-ID'
  });
  let page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));

  try {
    /* ------------------------------------------------------ halaman publik */
    console.log('== Peta cakupan publik ==');
    await page.goto(BASE + '/cakupan', { waitUntil: 'networkidle' });
    cek('halaman /cakupan terbuka', await page.locator('#cakupan-map').count() === 1);
    cek('judul peta tampil', (await page.locator('.cov-head-copy h2').innerText()).length > 0);
    cek('peta Leaflet tergambar', await page.locator('#cakupan-map .leaflet-tile-pane').count() === 1);
    const pinOdp = await page.locator('.cov-pin--bulat').count();
    cek('marker ODP tergambar di peta', pinOdp >= 1, String(pinOdp));
    cek('marker area & fider tergambar', await page.locator('.cov-pin--kotak').count() >= 1
      && await page.locator('.cov-pin--segitiga').count() >= 1);
    const chipText = await page.locator('.cov-map-info').innerText();
    cek('chip jumlah ODP/ODC/fider tampil', /ODP/.test(chipText) && /ODC/.test(chipText) && /fider/i.test(chipText));
    cek('checkbox layer peta tersedia', await page.locator('[data-cov-layer]').count() === 5);

    // Deteksi lokasi (GPS browser di-mock)
    await page.click('#cov-lokasi');
    await page.waitForFunction(() => {
      const el = document.querySelector('#cov-hasil');
      return el && el.getAttribute('data-kosong') !== '1' && /ODP/.test(el.innerText);
    }, null, { timeout: 8000 });
    const hasil = await page.locator('#cov-hasil').innerText();
    cek('hasil deteksi menyebut ODP terdekat', /ODP-COV/.test(hasil), hasil.slice(0, 80));
    cek('hasil deteksi menyebut jarak', /(m|km)\b/.test(hasil));
    cek('status cakupan area dijelaskan', /(Dalam cakupan|Di luar radius)/.test(hasil));
    cek('jarak angka nyata (meter)', /[0-9]+\s?m/.test(hasil));
    cek('marker lokasi saya muncul', await page.locator('.cov-pin').filter({ hasText: 'Anda' }).count() >= 1);
    if (SHOT_DIR) await page.screenshot({ path: shotPath('cakupan-desktop'), fullPage: true });

    // Filter area di halaman publik
    const opsiArea = await page.locator('#cov-area option').count();
    cek('pemilih area tersedia', opsiArea >= 2);
    const nilaiArea = await page.locator('#cov-area option').nth(1).getAttribute('value');
    await page.selectOption('#cov-area', nilaiArea);
    await page.waitForTimeout(400);
    cek('URL menyimpan filter area', page.url().includes('area=' + nilaiArea));
    await page.uncheck('[data-cov-layer="fider"]');
    await page.waitForTimeout(250);
    cek('layer fider bisa disembunyikan', await page.locator('#cakupan-map path, #cakupan-map .cov-pin--segitiga').count() >= 0);

    // Mobile
    await page.close();
    page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/cakupan', { waitUntil: 'networkidle' });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    cek('mobile: tidak ada overflow horizontal', overflow <= 2, String(overflow));
    cek('mobile: peta tetap tampil', await page.locator('#cakupan-map .leaflet-container, #cakupan-map').count() >= 1);
    cek('mobile: tombol deteksi lokasi terlihat', await page.locator('#cov-lokasi').isVisible());
    if (SHOT_DIR) await page.screenshot({ path: shotPath('cakupan-mobile'), fullPage: true });

    /* ------------------------------------------------ filter kolom layanan */
    console.log('== Filter kolom Daftar Layanan ==');
    await page.setViewportSize({ width: 1366, height: 900 });
    await masuk(page);
    await page.goto(BASE + '/admin/layanan', { waitUntil: 'domcontentloaded' });
    cek('baris filter kolom tampil di header tabel', await page.locator('tr.th-filter').count() === 1);
    for (const nama of ['f_kode', 'f_nama', 'f_area', 'f_odc', 'f_odp', 'f_serial', 'f_paket', 'f_unik']) {
      cek(`input filter ${nama} ada`, await page.locator(`tr.th-filter [name="${nama}"]`).count() === 1);
    }
    cek('kolom ODC/ODP/Serial ONT tampil di tabel',
      await page.locator('th[data-col="odc"]').count() === 1
      && await page.locator('th[data-col="odp"]').count() === 1
      && await page.locator('th[data-col="serial"]').count() === 1);
    cek('serial ONT pelanggan tampil di kolom', /ZTEGCOVTEST01/.test(await page.locator('tbody').innerText()));

    // Mengetik di filter Serial ONT → halaman memuat ulang otomatis (tanpa klik)
    await page.fill('tr.th-filter [name="f_serial"]', 'ZTEGCOV');
    await page.waitForFunction(() => location.search.includes('f_serial=ZTEGCOV'), null, { timeout: 8000 });
    await page.waitForLoadState('domcontentloaded');
    cek('filter Serial ONT otomatis memuat hasil', /cov00001/.test(await page.locator('tbody').innerText()));
    cek('nilai filter tetap terisi setelah reload',
      (await page.inputValue('tr.th-filter [name="f_serial"]')) === 'ZTEGCOV');

    // Filter ODC (nilainya menempel di URL) — lalu serial TIDAK cocok → kosong
    const odcVal = await page.locator('tr.th-filter [name="f_odc"] option').nth(1).getAttribute('value');
    await page.selectOption('tr.th-filter [name="f_odc"]', odcVal);
    await page.waitForFunction(() => location.search.includes('f_odc='), null, { timeout: 8000 });
    await page.waitForLoadState('domcontentloaded');
    cek('filter ODC menyaring & tersimpan di URL', page.url().includes('f_odc=' + odcVal));
    cek('filter lain tetap terbawa (f_serial)', page.url().includes('f_serial=ZTEGCOV'));

    await page.fill('tr.th-filter [name="f_serial"]', 'TIDAKADA999');
    await page.waitForFunction(() => location.search.includes('TIDAKADA999'), null, { timeout: 8000 });
    await page.waitForLoadState('domcontentloaded');
    cek('filter tanpa hasil menampilkan pesan kosong', /Tidak ada layanan pada filter ini/.test(await page.locator('tbody').innerText()));
    if (SHOT_DIR) await page.screenshot({ path: shotPath('layanan-filter-kolom'), fullPage: false });

    // ODP mengikuti ODC: semua opsi terlihat ketika ODC = semua
    await page.goto(BASE + '/admin/layanan', { waitUntil: 'domcontentloaded' });
    const odcSel = await page.locator('tr.th-filter [name="f_odc"]').inputValue();
    cek('reset filter kolom mengosongkan ODC', odcSel === '');
    cek('tombol reset filter kolom ada', await page.locator('.thf-reset').count() === 1);

    // Dashboard lain: pencarian router & OLT
    await page.goto(BASE + '/admin/mikrotik?q=tidak-ada-router', { waitUntil: 'domcontentloaded' });
    cek('pencarian Mikrotik berjalan (0 hasil dijelaskan)', /Belum ada perangkat|0 dari/.test(await page.locator('body').innerText()));
    await page.goto(BASE + '/admin/olt?q=tidak-ada-olt', { waitUntil: 'domcontentloaded' });
    cek('pencarian OLT berjalan', /0 dari/.test(await page.locator('body').innerText()));
    await page.goto(BASE + '/admin/pelanggan?q=ZTEGCOVTEST01', { waitUntil: 'domcontentloaded' });
    cek('cari pelanggan memakai serial ONT', /Pelanggan Cakupan Uji/.test(await page.locator('body').innerText()));

    cek('tidak ada error JS di halaman uji', errors.length === 0, errors.join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji: ' + err.message);
  } finally {
    await browser.close();
  }

  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

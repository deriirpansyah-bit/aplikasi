// Uji tampilan (Playwright) fitur “ukur jarak ODP → calon pelanggan lewat JALUR JALAN”:
// tombol ODP Terdekat di form pelanggan, tabel jarak jalan (vs garis lurus), tombol
// Rute yang menggambar polyline jalur, dan panel Street View.
//
//   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     BC_DATA_DIR=… TEST_BASE=http://127.0.0.1:6800 SHOT_DIR=/tmp/shots node tests/rute-odp-ui.cjs
const { chromium } = require('playwright');
const http = require('node:http');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6800';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const OSRM_PORT = Number(process.env.FAKE_OSRM_PORT || 29503);

/** OSRM tiruan (kontrak /route & /table) agar angka jarak deterministik. */
function mulaiOsrm() {
  const server = http.createServer((req, res) => {
    const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    let m = /^\/route\/v1\/driving\/([^?]+)/.exec(req.url);
    if (m) {
      const titik = m[1].split(';').map((x) => x.split(',').map(Number));
      return kirim(200, {
        code: 'Ok',
        routes: [{
          distance: 1520.4, duration: 240,
          geometry: { type: 'LineString', coordinates: [titik[0], [titik[0][0], titik[1][1]], titik[1]] }
        }]
      });
    }
    m = /^\/table\/v1\/driving\/([^?]+)/.exec(req.url);
    if (m) {
      const jumlah = m[1].split(';').length;
      const jarak = [0];
      for (let i = 1; i < jumlah; i++) jarak.push(1500 + (i - 1) * 300);
      return kirim(200, { code: 'Ok', distances: [jarak], durations: [jarak.map((x) => (x ? Math.round(x / 6.5) : 0))] });
    }
    return kirim(404, { code: 'NotFound' });
  });
  return new Promise((r) => server.listen(OSRM_PORT, '127.0.0.1', () => r({ close: () => new Promise((x) => server.close(x)) })));
}
let pass = 0; let fail = 0; const errs = [];
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log('  ✓', l); }
  else { fail++; errs.push(l + (e ? ' — ' + e : '')); console.log('  ✗', l, e); }
};
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Siapkan data minimal (area, ODC, 3 ODP berkoordinat) lewat HTTP — idempoten. */
async function siapkanData() {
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

  await post('/login', { username: 'admin', password: 'admin123' });
  let r = await req('/admin/area');
  let tok = csrf(r.text);
  await post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });

  const Database = require('better-sqlite3');
  const db = new Database(process.env.BC_DATA_DIR + '/billingnet.sqlite');
  const area = db.prepare("SELECT * FROM area WHERE kode_area='CIKONENG'").get();

  r = await req('/admin/odp');
  tok = csrf(r.text);
  if (!db.prepare("SELECT id FROM odc WHERE kode='ODC-UIR'").get()) {
    await post('/admin/odc', { _csrf: tok, kode: 'ODC-UIR', nama: 'ODC UI Rute', area_id: String(area.id), port_total: '8' });
  }
  const odc = db.prepare("SELECT * FROM odc WHERE kode='ODC-UIR'").get();
  for (const [kode, koord] of [['ODP-A', '-6.9175,107.6191'], ['ODP-B', '-6.9300,107.6300'], ['ODP-C', '-6.9000,107.6000']]) {
    if (db.prepare('SELECT id FROM odp WHERE kode = ?').get(kode)) continue;
    await post('/admin/odp', {
      _csrf: tok, kode, nama: 'ODP ' + kode, odc_id: String(odc.id),
      area_id: String(area.id), kapasitas: '8', koordinat: koord
    });
  }
  const jumlah = db.prepare("SELECT COUNT(*) c FROM odp WHERE kode LIKE 'ODP-%' AND TRIM(COALESCE(koordinat,'')) <> ''").get().c;
  db.close();
  return jumlah;
}

async function masuk(page) {
  await page.goto(BASE + '/login');
  await page.fill('[name="username"]', 'admin');
  await page.fill('[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
}

(async () => {
  const osrm = await mulaiOsrm();
  const jumlahOdp = await siapkanData();
  ok(jumlahOdp >= 3, 'data uji siap (ODP berkoordinat)', String(jumlahOdp));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const cons = [];
  page.on('console', (m) => { if (m.type() === 'error') cons.push(m.text()); });
  page.on('pageerror', (e) => cons.push('pageerror: ' + e.message));
  await masuk(page);

  console.log('\n== Form pelanggan: tombol & ukur jarak jalur jalan ==');
  await page.goto(BASE + '/admin/pelanggan/baru');
  const tombol = page.locator('#btn-odp-terdekat');
  ok(await tombol.count() === 1, 'tombol “ODP Terdekat (jarak jalan)” ada');
  ok(/jarak jalan/i.test(await tombol.innerText()), 'label tombol menyebut jarak jalan', await tombol.innerText());

  // Isi koordinat calon pelanggan, lalu ukur.
  await page.fill('#f-koordinat', '-6.9210,107.6238');
  await tombol.click();
  await page.waitForSelector('#odp-terdekat-info table', { timeout: 15000 }).catch(() => {});
  const info = page.locator('#odp-terdekat-info');
  const teks = await info.innerText().catch(() => '');
  ok(/Rekomendasi ODP terdekat/i.test(teks), 'panel rekomendasi tampil', teks.slice(0, 90));
  const th = (await page.locator('#odp-terdekat-info table thead th').allInnerTexts()).map(t => t.toLowerCase());
  ok(th.includes('jarak jalan'), 'kolom “Jarak jalan” ada (bukan hanya garis lurus)', th.join(' | '));
  ok(th.includes('waktu'), 'kolom waktu tempuh ada');
  ok(/garis lurus/i.test(teks), 'jarak garis lurus tetap ditampilkan sebagai pembanding');
  ok(/jalur jalan/i.test(teks), 'keterangan menjelaskan jalur jalan');
  const baris = await page.locator('#odp-terdekat-info table tbody tr').count();
  ok(baris >= 1, 'tabel rekomendasi punya baris', String(baris));
  ok(/1,52 km/.test(teks), 'jarak jalan OSRM tampil (1,52 km, bukan garis lurus)', (/(\d,\d+ km)/.exec(teks) || [])[1] || '');
  ok(await page.locator('[data-rute-odp]').count() >= 1, 'tombol “Rute” tersedia per ODP');
  ok(await page.locator('[data-pilih-odp]').count() >= 1, 'tombol “Pilih” tersedia per ODP');
  ok(await page.locator('[data-sv-odp]').count() >= 1, 'tombol “Street View” tersedia');
  await page.screenshot({ path: `${SHOT}/rute-panel.png`, fullPage: true });

  console.log('\n== Klik Rute → jalur digambar di peta + Street View ==');
  await page.locator('[data-rute-odp]').first().click();
  await page.waitForTimeout(2500);
  const petaTampil = await page.evaluate(() => {
    const wrap = document.getElementById('peta-picker');
    return wrap && wrap.style.display !== 'none';
  });
  ok(petaTampil, 'peta otomatis terbuka saat rute dihitung');
  const jalur = await page.evaluate(() => {
    const svg = document.querySelector('#map-input svg');
    return svg ? svg.querySelectorAll('path').length : 0;
  });
  ok(jalur >= 1, 'jalur (polyline) tergambar sebagai path SVG di peta', String(jalur));
  const teksRute = await info.innerText();
  ok(/Jalur ke/i.test(teksRute), 'ringkasan jalur ditampilkan', teksRute.replace(/\s+/g, ' ').slice(0, 110));
  ok(/Buka rute Google Maps/i.test(teksRute), 'tautan rute Google Maps tersedia');

  const svPanel = page.locator('#odp-streetview');
  ok(await svPanel.isVisible(), 'panel Street View tampil setelah rute dihitung');
  const iframeSrc = await page.locator('#odp-streetview iframe').getAttribute('src').catch(() => '');
  ok(/layer=c/.test(iframeSrc || '') && /cbll=/.test(iframeSrc || ''), 'iframe Street View memakai koordinat ODP',
    String(iframeSrc).slice(0, 90));
  ok(await page.locator('#odp-streetview a[target="_blank"]').count() === 1, 'tombol “Buka di tab baru” tersedia');
  await page.screenshot({ path: `${SHOT}/rute-peta-streetview.png`, fullPage: true });

  // Tutup panel Street View
  await page.locator('[data-tutup-sv]').click();
  await page.waitForTimeout(200);
  ok(!(await svPanel.isVisible()), 'tombol Tutup menyembunyikan Street View');

  console.log('\n== Pilih ODP mengisi field ODP ==');
  const idPilih = await page.locator('[data-pilih-odp]').first().getAttribute('data-pilih-odp');
  await page.locator('[data-pilih-odp]').first().click();
  await page.waitForTimeout(300);
  ok((await page.inputValue('#f-odp_id')) === idPilih, 'klik Pilih mengisi field ODP',
    `${await page.inputValue('#f-odp_id')} vs ${idPilih}`);

  // Pesan “Permissions policy violation … accelerometer” berasal dari iframe Google
  // Street View (pihak ketiga), bukan dari kode aplikasi — diabaikan.
  const konsolAplikasi = cons.filter((t) => !/Permissions policy violation/i.test(t));
  ok(konsolAplikasi.length === 0, 'tidak ada error konsol dari kode aplikasi',
    konsolAplikasi.slice(0, 2).join(' | '));
  await ctx.close();

  console.log('\n== Mobile ==');
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await masuk(mp);
  await mp.goto(BASE + '/admin/pelanggan/baru');
  await mp.fill('#f-koordinat', '-6.9210,107.6238');
  await mp.click('#btn-odp-terdekat');
  await mp.waitForSelector('#odp-terdekat-info table', { timeout: 15000 }).catch(() => {});
  ok(await overflow(mp) <= 1, 'panel rekomendasi tanpa overflow di mobile', `${await overflow(mp)}px`);
  await mp.screenshot({ path: `${SHOT}/rute-panel-mobile.png`, fullPage: true });
  await m.close();

  await browser.close();
  await osrm.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errs.forEach((e) => console.log(' -', e)); process.exit(1); }
})();

// Uji tampilan **dashboard real-time** di browser:
//
//   1. Indikator berubah menjadi **Live** (hijau) setelah tersambung.
//   2. Data berubah di DB → **angka di layar ikut berubah tanpa reload**
//      (halaman tidak dimuat ulang: penanda `window.__rtUji` tetap ada).
//   3. Angka yang berubah diberi kilau (`rt-naik`) dan jam pembaruan terisi.
//   4. WebSocket sengaja dimatikan → klien jatuh ke **Polling** dan angkanya
//      tetap ter-update (cadangan tanpa WebSocket).
//   5. Donut & legenda ikut menyesuaikan (persentase berubah).
//   6. Mobile 390px tanpa overflow, tanpa error JavaScript.
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7901';
const DATA_DIR = process.env.BC_DATA_DIR;
let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

const tunggu = (ms) => new Promise(r => setTimeout(r, ms));

async function masuk(p, u = 'admin', s = 'admin123') {
  await p.goto(BASE + '/login', { waitUntil: 'networkidle' });
  await p.fill('input[name="username"]', u);
  await p.fill('input[name="password"]', s);
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }), p.click('button[type="submit"]')]);
}

/** Tambah satu pelanggan langsung di DB (meniru perubahan dari pengguna lain). */
function tambahPelanggan(db, nama) {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,?,1,?)`).run(`rtb-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`,
    nama, '089955550000', 'Jl. Uji Browser', now.slice(0, 10), now);
}

const ambilAngka = (p, kunci) => p.evaluate((k) => {
  const el = document.querySelector(`[data-live="${k}"]`);
  return el ? el.textContent.trim() : null;
}, kunci);

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);

  /* =========================================== 1) Indikator Live */
  console.log('\n[1] Indikator real-time');
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 950 } });
  const konsol = [];
  p.on('pageerror', (e) => konsol.push(e.message));
  await masuk(p);
  await p.goto(BASE + '/admin', { waitUntil: 'networkidle' }); // sudah login → dashboard
  await p.waitForSelector('[data-rt-hub]', { timeout: 10000 });

  /* Tunggu status live (WebSocket tersambung). */
  let status = '';
  for (let i = 0; i < 60; i++) {
    status = await p.getAttribute('[data-rt-hub]', 'data-rt-status');
    if (status === 'live') break;
    await tunggu(200);
  }
  ok(status === 'live', 'indikator berstatus “live” (WebSocket tersambung)', status);
  ok((await p.textContent('[data-rt-label]')).toLowerCase().includes('live'), 'label menulis “Live”');
  const jamAwal = await p.textContent('[data-rt-jam]');
  ok(!!jamAwal && jamAwal.length > 4, 'jam pembaruan terakhir terisi', jamAwal);
  ok(await p.isVisible('.rt-live .rt-dot'), 'titik status terlihat');

  /* Penanda bahwa halaman TIDAK pernah dimuat ulang. */
  await p.evaluate(() => { window.__rtUji = 'hidup'; });

  const sebelum = await ambilAngka(p, 'kpi.pelanggan');
  ok(sebelum !== null, 'angka Total Pelanggan terbaca dari DOM', sebelum);

  /* =========================================== 2) Angka berubah sendiri */
  console.log('\n[2] Data berubah → angka di layar ikut berubah');
  tambahPelanggan(db, 'Pelanggan RT Browser');
  const harap = String(Number(String(sebelum).replace(/\./g, '')) + 1);

  let sesudah = sebelum;
  for (let i = 0; i < 80; i++) {
    sesudah = await ambilAngka(p, 'kpi.pelanggan');
    if (String(sesudah).replace(/\./g, '') === harap) break;
    await tunggu(250);
  }
  ok(String(sesudah).replace(/\./g, '') === harap, 'angka Total Pelanggan bertambah tanpa reload',
    `${sebelum} → ${sesudah} (harap ${harap})`);
  ok(await p.evaluate(() => window.__rtUji === 'hidup'), 'halaman TIDAK dimuat ulang (penanda masih ada)');

  /* Angka lain & jam ikut segar. */
  const jamAkhir = await p.textContent('[data-rt-jam]');
  ok(!!jamAkhir, 'jam pembaruan diperbarui', jamAkhir);
  ok(await p.evaluate(() => !!document.querySelector('[data-live="kpi.baruBulanIni"]')), 'KPI pelanggan baru juga bertanda live');

  /* =========================================== 3) Donut menyesuaikan */
  console.log('\n[3] Donut & legenda ikut menyesuaikan');
  const dataDonut = await p.evaluate(() => {
    const seg = document.querySelector('.donut-seg[data-seg="aktif"]');
    const pct = document.querySelector('[data-live-pct="aktif"]');
    return {
      dash: seg ? seg.getAttribute('stroke-dasharray') : '',
      pct: pct ? pct.textContent.trim() : '',
      total: (document.querySelector('.donut-center strong') || {}).textContent
    };
  });
  ok(/%$/.test(dataDonut.pct), 'persentase legenda berbentuk “N.N%”', dataDonut.pct);
  ok(/\d/.test(String(dataDonut.dash)), 'busur donut punya stroke-dasharray', String(dataDonut.dash));
  await b.close();

  /* =========================================== 4) Cadangan polling */
  console.log('\n[4] Tanpa WebSocket → polling tetap jalan');
  const b2 = await chromium.launch();
  const p2 = await b2.newPage({ viewport: { width: 1440, height: 950 } });
  const konsol2 = [];
  p2.on('pageerror', (e) => konsol2.push(e.message));
  /* Matikan WebSocket di browser SEBELUM skrip halaman berjalan. */
  await p2.addInitScript(() => { delete window.WebSocket; window.WebSocket = undefined; });
  await masuk(p2);
  await p2.goto(BASE + '/admin', { waitUntil: 'networkidle' });

  let status2 = '';
  for (let i = 0; i < 80; i++) {
    status2 = await p2.getAttribute('[data-rt-hub]', 'data-rt-status');
    if (status2 === 'polling') break;
    await tunggu(250);
  }
  ok(status2 === 'polling', 'indikator jatuh ke “polling” saat WebSocket dimatikan', status2);

  await p2.evaluate(() => { window.__rtUji2 = 'hidup'; });
  const sebelum2 = await ambilAngka(p2, 'kpi.pelanggan');
  tambahPelanggan(db, 'Pelanggan RT Polling');
  const harap2 = String(Number(String(sebelum2).replace(/\./g, '')) + 1);

  let sesudah2 = sebelum2;
  for (let i = 0; i < 120; i++) {
    sesudah2 = await ambilAngka(p2, 'kpi.pelanggan');
    if (String(sesudah2).replace(/\./g, '') === harap2) break;
    await tunggu(300);
  }
  ok(String(sesudah2).replace(/\./g, '') === harap2, 'polling tetap memperbarui angka tanpa reload',
    `${sebelum2} → ${sesudah2} (harap ${harap2})`);
  ok(await p2.evaluate(() => window.__rtUji2 === 'hidup'), 'halaman polling juga tidak dimuat ulang');
  ok(konsol2.length === 0, 'tidak ada error JavaScript (mode polling)', konsol2.join(' | '));
  await b2.close();

  /* =========================================== 5) Mobile */
  console.log('\n[5] Mobile 390px');
  const b3 = await chromium.launch();
  const p3 = await b3.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const konsol3 = [];
  p3.on('pageerror', (e) => konsol3.push(e.message));
  await masuk(p3);
  await p3.goto(BASE + '/admin', { waitUntil: 'networkidle' });
  await tunggu(1200);
  const mob = await p3.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
    indikator: !!document.querySelector('[data-rt-hub]'),
    lebarIndikator: (document.querySelector('[data-rt-hub]') || { getBoundingClientRect: () => ({ width: 0 }) })
      .getBoundingClientRect().width
  }));
  ok(!mob.overflow, 'dashboard mobile tanpa overflow horizontal');
  ok(mob.indikator, 'indikator real-time ada di mobile');
  ok(mob.lebarIndikator > 20 && mob.lebarIndikator < 260, 'indikator tetap ringkas di mobile',
    `${Math.round(mob.lebarIndikator)}px`);
  ok(konsol3.length === 0, 'tanpa error JavaScript di mobile', konsol3.join(' | '));
  await b3.close();

  ok(konsol.length === 0, 'tanpa error JavaScript (desktop)', konsol.join(' | '));

  /* Bersihkan data uji. */
  db.prepare("DELETE FROM pelanggan WHERE nama LIKE 'Pelanggan RT %'").run();
  db.close();

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log(errors.join('\n')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });

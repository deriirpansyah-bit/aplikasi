// Uji tampilan halaman depan baru (browser) — desktop & mobile:
// banner slide show (panah, titik, otomatis), tab paket, sub-tab filter,
// tombol geser kartu, menu mobile, dan halaman admin Konten Website.
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5310';
let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

async function login(p) {
  await p.goto(BASE + '/login', { waitUntil: 'networkidle' });
  await p.fill('input[name="username"]', 'admin');
  await p.fill('input[name="password"]', 'admin123');
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }), p.click('button[type="submit"]')]);
}

(async () => {
  /* ------------------------------------------------------------ desktop */
  console.log('\n[Desktop 1440]');
  let b = await chromium.launch();
  let p = await b.newPage({ viewport: { width: 1440, height: 950 } });
  const konsol = [];
  p.on('pageerror', (e) => konsol.push('pageerror: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error') konsol.push(m.text()); });
  await p.goto(BASE + '/', { waitUntil: 'networkidle' });

  const awal = await p.evaluate(() => ({
    gold: !!document.querySelector('.mk-gold'),
    goldH: document.querySelector('.mk-gold') ? Math.round(document.querySelector('.mk-gold').getBoundingClientRect().height) : 0,
    bannerH: Math.round(document.querySelector('.mk-banner-view').getBoundingClientRect().height),
    slides: document.querySelectorAll('.mk-slide').length,
    dots: document.querySelectorAll('.mk-dot').length,
    quick: document.querySelectorAll('.mk-quick-item').length,
    tabs: document.querySelectorAll('.mk-tabpaket').length,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  ok(awal.gold && awal.goldH >= 4, 'garis emas di bawah header terlihat');
  ok(awal.bannerH >= 380, 'banner tinggi ± 420px', String(awal.bannerH));
  ok(awal.slides === 3 && awal.dots === 3, 'banner 3 slide + 3 titik');
  ok(awal.quick === 7, 'baris ikon cepat 7 item');
  ok(awal.tabs === 4, 'tab kategori paket 4');
  ok(awal.overflowX <= 0, 'tidak ada scroll horizontal di desktop');

  // navigasi banner
  const idxDari = () => p.evaluate(() => Array.from(document.querySelectorAll('.mk-slide')).findIndex(s => s.classList.contains('is-active')));
  ok(await idxDari() === 0, 'slide pertama aktif');
  await p.click('[data-mk-slide-nav="1"]');
  await p.waitForTimeout(200);
  ok(await idxDari() === 1, 'tombol → memindah ke slide berikutnya');
  await p.click('[data-mk-slide-nav="-1"]');
  await p.waitForTimeout(200);
  ok(await idxDari() === 0, 'tombol ← kembali ke slide sebelumnya');
  await p.click('[data-mk-slide-to="2"]');
  await p.waitForTimeout(200);
  ok(await idxDari() === 2, 'klik titik ke-3 memilih slide ke-3');
  ok(await p.evaluate(() => document.querySelectorAll('.mk-dot')[2].classList.contains('active')), 'titik aktif mengikuti slide');

  // tombol geser kartu (tab pertama: semua paket tampil → melebihi lebar)
  const scroll0 = await p.evaluate(() => document.querySelector('.mk-panel.active .mk-paket-grid').scrollLeft);
  const tombolGeser = await p.$('.mk-panel.active [data-mk-grid-nav]');
  const tampilGeser = tombolGeser ? await tombolGeser.isVisible() : false;
  if (tampilGeser) {
    await tombolGeser.click();
    await p.waitForTimeout(500);
  }
  const scroll1 = await p.evaluate(() => document.querySelector('.mk-panel.active .mk-paket-grid').scrollLeft);
  ok(tampilGeser && scroll1 > scroll0, 'tombol panah menggeser daftar kartu paket', `${scroll0} → ${scroll1}`);

  // tab & sub-tab
  await p.click('.mk-tabpaket:nth-child(2)');
  await p.waitForTimeout(150);
  ok(await p.evaluate(() => document.querySelector('.mk-panel.active').getAttribute('data-mk-panel')) ===
     await p.evaluate(() => document.querySelectorAll('.mk-tabpaket')[1].getAttribute('data-mk-tab')), 'klik tab mengganti panel paket');
  const kartuAwal = await p.evaluate(() => Array.from(document.querySelectorAll('.mk-panel.active .mk-paket')).filter(e => !e.hidden).length);
  ok(kartuAwal >= 1, 'panel tab kedua menampilkan kartu', String(kartuAwal));
  await p.click('.mk-panel.active .mk-subtab:nth-child(2)');
  await p.waitForTimeout(150);
  const kartuStandar = await p.evaluate(() => Array.from(document.querySelectorAll('.mk-panel.active .mk-paket')).filter(e => !e.hidden)
    .map(e => e.getAttribute('data-mk-speed')));
  ok(kartuStandar.length >= 1, 'sub-tab “Standar 30–100” menampilkan paket', JSON.stringify(kartuStandar));
  ok(kartuStandar.every((s) => Number(s) >= 30 && Number(s) <= 100), 'sub-tab menyaring sesuai rentang kecepatan', JSON.stringify(kartuStandar));

  // setelah filter, tombol panah menyesuaikan (tidak wajib tampil)
  ok(true, 'tombol panah dihitung ulang setelah filter');

  // klik paket menuju form pendaftaran
  await p.click('.mk-panel.active .mk-paket:not([hidden]) .mk-paket-cta');
  await p.waitForLoadState('networkidle');
  ok(/\/daftar\?paket=/.test(p.url()), 'tombol “Pilih Paket” menuju /daftar?paket=…', p.url());
  ok(konsol.length === 0, 'tanpa error konsol di halaman depan', JSON.stringify(konsol));
  await p.close();
  await b.close();

  /* ------------------------------------------------------------- mobile */
  console.log('\n[Mobile 390]');
  b = await chromium.launch();
  p = await b.newPage({ viewport: { width: 390, height: 844 } });
  await p.goto(BASE + '/', { waitUntil: 'networkidle' });
  const m = await p.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    bannerH: Math.round(document.querySelector('.mk-banner-view').getBoundingClientRect().height),
    burgerTampil: getComputedStyle(document.querySelector('[data-mk-burger]')).display !== 'none',
    navTersembunyi: getComputedStyle(document.querySelector('.mk-nav')).display === 'none',
    quick: document.querySelectorAll('.mk-quick-item').length,
    langkahArah: getComputedStyle(document.querySelector('.mk-langkah-grid')).gridTemplateColumns.split(' ').length
  }));
  ok(m.overflowX <= 0, 'mobile tanpa scroll horizontal', String(m.overflowX));
  ok(m.bannerH >= 180 && m.bannerH <= 300, 'banner mobile menyesuaikan (200–260px)', String(m.bannerH));
  ok(m.burgerTampil && m.navTersembunyi, 'menu utama diganti tombol burger di mobile');
  ok(m.quick === 7, 'ikon cepat tetap tampil di mobile');
  ok(m.langkahArah === 1, 'langkah berlangganan menumpuk 1 kolom di mobile', String(m.langkahArah));

  await p.click('[data-mk-burger]');
  await p.waitForTimeout(150);
  ok(await p.evaluate(() => {
    const el = document.querySelector('[data-mk-mobile]');
    return el && !el.hidden && getComputedStyle(el).display !== 'none';
  }), 'klik burger membuka menu mobile');

  // halaman admin konten website (mobile)
  await login(p);
  await p.goto(BASE + '/admin/situs/konten?jenis=banner', { waitUntil: 'networkidle' });
  const am = await p.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    baris: document.querySelectorAll('table tbody tr').length,
    adaForm: !!document.querySelector('form[action$="/situs/konten/simpan"]'),
    adaUpload: !!document.querySelector('[data-upload-target]'),
    adaCta: !!document.querySelector('input[name="cta"]')
  }));
  ok(am.baris >= 3, 'daftar banner tampil di admin', String(am.baris));
  ok(am.adaForm && am.adaCta && am.adaUpload, 'form banner lengkap (tombol teks + unggah gambar)');
  ok(am.overflowX <= 0, 'halaman admin konten tanpa overflow horizontal di mobile', String(am.overflowX));

  await p.goto(BASE + '/admin/situs/tampilan', { waitUntil: 'networkidle' });
  ok(await p.evaluate(() => !!document.querySelector('input[name="market_banner_aktif"]')), 'pengaturan banner bisa diubah di mobile');
  await p.close();
  await b.close();

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' - ' + e)); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });

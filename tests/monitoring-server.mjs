// Uji **Monitoring Server** (Jaringan → Monitoring Server).
//
// Bug yang diperbaiki: tombol **Periksa sekarang** & form **Pengaturan
// Monitoring** memakai URL lama `/admin/monitoring/periksa` dan
// `/admin/monitoring`, padahal route-nya `/admin/monitoring-server...` →
// halaman dijawab **404 “Halaman tidak ditemukan”**. Uji ini memastikan:
//   • setiap form/link di halaman mengarah ke URL yang benar-benar ada,
//   • periksa, simpan pengaturan, dan tombol Sinkronkan tidak pernah 404,
//   • URL lama (bookmark/tautan luar) tetap dijawab (alias), bukan 404,
//   • pengaturan benar-benar tersimpan & dipakai penjadwal,
//   • di browser: klik ketiga tombol tidak menampilkan halaman 404.
//
//   BC_DATA_DIR=…/.mon TEST_BASE=http://127.0.0.1:5751 TZ=Asia/Jakarta \
//     SHOT_DIR=/tmp/shots NODE_PATH=… node tests/monitoring-server.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5751';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(p, opts = {}) {
    const res = await fetch(BASE + p, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d, extra = {}) => req(p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(extra.headers || {}) },
    body: new URLSearchParams(d).toString()
  });
  return { req, post, csrf };
}

const setSet = (db, k, v) => db.prepare(`INSERT INTO settings (key,value) VALUES (?,?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, String(v));
const getSet = (db, k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;

(async () => {
  process.env.BC_DATA_DIR = DATA_DIR;
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));

  /* ===================================== 1) halaman & semua URL di dalamnya */
  console.log('\n== 1) Halaman Monitoring Server ==');
  r = await c.req('/admin/monitoring-server');
  const hal = r.text;
  tok = c.csrf(hal);
  ok(r.status === 200, 'halaman terbuka (bukan 404)', String(r.status));
  ok(/Status Router/.test(hal) && /Pengaturan Monitoring/.test(hal), 'kartu status & pengaturan tampil');

  const forms = [...new Set([...hal.matchAll(/<form[^>]*action="([^"]+)"/g)].map(m => m[1]))]
    .filter(a => !/\/logout$/.test(a));
  console.log('   form actions:', JSON.stringify(forms));
  ok(forms.includes('/admin/monitoring-server/periksa'), 'form “Periksa sekarang” → /admin/monitoring-server/periksa');
  ok(forms.includes('/admin/monitoring-server'), 'form “Pengaturan Monitoring” → /admin/monitoring-server');
  ok(!forms.some(a => /\/admin\/monitoring(\/|$)/.test(a) && !/monitoring-server/.test(a)),
    'tidak ada lagi form yang menunjuk URL lama /admin/monitoring…', JSON.stringify(forms));

  const links = [...new Set([...hal.matchAll(/href="(\/admin[^"]*)"/g)].map(m => m[1]))];
  let link404 = [];
  for (const l of links) {
    const x = await c.req(l);
    if (x.status === 404) link404.push(l);
  }
  ok(link404.length === 0, 'semua tautan di halaman mengarah ke halaman yang ada', link404.join(', '));

  /* ============================================ 2) periksa & simpan (kanonik) */
  console.log('\n== 2) Periksa sekarang & simpan pengaturan (URL kanonik) ==');
  r = await c.post('/admin/monitoring-server/periksa', { _csrf: tok });
  ok(r.status === 302 && /ok=/.test(r.loc) && !/err=/.test(r.loc),
    'Periksa sekarang berjalan (bukan 404)', `${r.status} ${r.loc.slice(0, 90)}`);
  ok(/router diperiksa/i.test(decodeURIComponent(r.loc)), 'pesan hasil pemeriksaan nyata', decodeURIComponent(r.loc).slice(0, 110));

  r = await c.post('/admin/monitoring-server', {
    _csrf: tok, aktif: '1', interval_menit: '7', ulang_menit: '45', otomatis: '1'
  });
  ok(r.status === 302 && /disimpan/.test(decodeURIComponent(r.loc)), 'pengaturan monitoring tersimpan',
    decodeURIComponent(r.loc).slice(0, 90));
  ok(getSet(db, 'monitoring.interval_menit') === '7', 'interval pemeriksaan tersimpan (7 menit)', getSet(db, 'monitoring.interval_menit'));
  ok(getSet(db, 'monitoring.status_ulang_menit') === '45', 'jeda kirim ulang tersimpan (45 menit)');
  ok(getSet(db, 'monitoring.aktif') === '1', 'sakelar monitoring aktif');
  ok(getSet(db, 'wa.otomatis.monitoring_server_grup') === '1', 'sakelar WA monitoring tersimpan');

  /* nilai di luar batas dibatasi, bukan error */
  r = await c.post('/admin/monitoring-server', { _csrf: tok, aktif: '1', interval_menit: '0', ulang_menit: '1' });
  ok(r.status === 302 && getSet(db, 'monitoring.interval_menit') === '1' && getSet(db, 'monitoring.status_ulang_menit') === '5',
    'nilai di luar batas dibatasi (interval ≥1, ulang ≥5)',
    `${getSet(db, 'monitoring.interval_menit')}/${getSet(db, 'monitoring.status_ulang_menit')}`);
  ok(/Belum pernah|Pemeriksaan terakhir/.test((await c.req('/admin/monitoring-server')).text),
    'waktu pemeriksaan terakhir ditampilkan');

  /* =================================== 3) tombol Sinkronkan (scope jaringan) */
  console.log('\n== 3) Tombol Sinkronkan di halaman Monitoring ==');
  r = await c.req('/admin/sinkronkan/jaringan');
  const js = JSON.parse(r.text);
  ok(r.status === 200 && js.ok !== false, 'GET /admin/sinkronkan/jaringan menjawab JSON', r.text.slice(0, 100));
  ok(Array.isArray(js.langkah) && js.langkah.length >= 2, 'lingkup jaringan menjalankan langkah nyata',
    JSON.stringify(js.langkah));
  /* GET mengembalikan daftar KUNCI langkah (['router','port']); POST mengembalikan
     hasil per langkah ({nama,status,pesan}). Keduanya harus memuat "router". */
  const kunciLangkah = (js.langkah || []).map(x => (typeof x === 'string' ? x : (x.nama || '')));
  ok(kunciLangkah.some(x => /router/i.test(x)), 'langkah pemeriksaan router ikut dijalankan', JSON.stringify(kunciLangkah));

  r = await c.post('/admin/sinkronkan', { _csrf: tok, lingkup: 'jaringan', kembali: '/admin/monitoring-server' },
    { headers: { 'X-Requested-With': 'fetch', Accept: 'application/json' } });
  /* 200 = semua langkah sukses, 207 = ada langkah gagal (mis. router uji tidak
     terjangkau) — keduanya BUKAN 404 dan tetap membawa JSON hasil nyata. */
  ok([200, 207].includes(r.status), 'POST /admin/sinkronkan (AJAX) tidak 404', String(r.status));
  let jj = {};
  try { jj = JSON.parse(r.text); } catch (e) { jj = {}; }
  ok(typeof jj.ok === 'boolean' && Array.isArray(jj.langkah) && jj.langkah.every(x => x && x.nama),
    'respons sinkronisasi JSON berisi hasil per langkah', r.text.slice(0, 140));
  ok(getSet(db, 'sinkron.terakhir.jaringan'), 'waktu sinkronisasi terakhir tersimpan');

  r = await c.post('/admin/sinkronkan', { _csrf: tok, lingkup: 'jaringan', kembali: '/admin/monitoring-server' });
  ok(r.status === 302 && /admin\/monitoring-server/.test(r.loc), 'sinkron tanpa JS tetap bekerja (redirect)', r.loc.slice(0, 90));

  /* ================================================= 4) alias URL lama */
  console.log('\n== 4) URL lama tetap dijawab (bukan 404) ==');
  r = await c.post('/admin/monitoring/periksa', { _csrf: tok });
  ok(r.status === 302 && /monitoring-server/.test(r.loc), 'POST /admin/monitoring/periksa (lama) → redirect sukses', String(r.status));
  r = await c.post('/admin/monitoring', { _csrf: tok, aktif: '0', interval_menit: '11', ulang_menit: '30', otomatis: '0' });
  ok(r.status === 302 && /disimpan/.test(decodeURIComponent(r.loc)), 'POST /admin/monitoring (lama) → tersimpan', String(r.status));
  ok(getSet(db, 'monitoring.interval_menit') === '11', 'alias lama benar-benar menyimpan pengaturan');
  ok(getSet(db, 'monitoring.aktif') === '0' && getSet(db, 'wa.otomatis.monitoring_server_grup') === '0',
    'sakelar ikut tersimpan lewat alias lama');
  r = await c.req('/admin/monitoring');
  ok(r.status === 302 && /\/admin\/monitoring-server$/.test(r.loc), 'GET /admin/monitoring → dialihkan ke halaman kanonik',
    `${r.status} ${r.loc}`);
  ok(!/404|tidak ditemukan/i.test(r.text), 'tidak ada halaman 404 untuk URL lama');
  /* Alias tombol Sinkronkan versi lama. */
  for (const u of ['/admin/monitoring/sinkron', '/admin/monitoring-server/sinkron']) {
    const y = await c.post(u, { _csrf: tok });
    ok(y.status === 302 && /admin\/monitoring-server/.test(y.loc), `POST ${u} (alias sinkron) → redirect sukses`, String(y.status));
  }
  const y2 = await c.post('/admin/monitoring-server/sinkron', { _csrf: tok },
    { headers: { 'X-Requested-With': 'fetch', Accept: 'application/json' } });
  ok([200, 207].includes(y2.status) && JSON.parse(y2.text).lingkup === 'jaringan',
    'alias sinkron menjawab JSON untuk AJAX', y2.text.slice(0, 90));

  /* kembalikan ke nilai normal supaya tidak mengganggu uji lain */
  await c.post('/admin/monitoring-server', { _csrf: tok, aktif: '1', interval_menit: '10', ulang_menit: '60', otomatis: '1' });

  /* ============================== 5) periksa dengan router yang mati (nyata) */
  console.log('\n== 5) Pemeriksaan nyata: router tak terjangkau ==');
  db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, mode, username, password, aktif, status)
    VALUES ('ROUTER-MATI-MON', '127.0.0.1', 1, 443, 'api', 'admin', 'x', 1, 'online')`).run();
  r = await c.post('/admin/monitoring-server/periksa', { _csrf: tok });
  ok(r.status === 302, 'periksa dengan router mati tidak error', String(r.status));
  const st = db.prepare("SELECT status, terakhir_pesan FROM mikrotik WHERE nama='ROUTER-MATI-MON'").get();
  ok(st && st.status === 'offline', 'status router disimpan apa adanya (offline)', st && st.status);
  r = await c.req('/admin/monitoring-server');
  ok(/ROUTER-MATI-MON/.test(r.text), 'router tampil di tabel status');
  ok(/Tidak terhubung/.test(r.text), 'badge “Tidak terhubung” tampil');
  ok(getSet(db, 'monitoring.terakhir_at'), 'waktu pemeriksaan terakhir tercatat');

  /* ============================================= 6) browser: klik tombol */
  console.log('\n== 6) Browser: klik Periksa / Sinkronkan / Simpan ==');
  if (!chromium) {
    console.log('  (playwright tidak tersedia — uji browser dilewati)');
  } else {
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 1000 } });
    const page = await ctx.newPage();
    const errs = [];
    const four04 = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('response', (res) => { if (res.status() === 404) four04.push(res.url()); });

    await page.goto(BASE + '/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
    await page.goto(BASE + '/admin/monitoring-server', { waitUntil: 'networkidle' });
    ok(!/404|tidak ditemukan/i.test(await page.title() + await page.locator('.content').innerText()),
      'halaman Monitoring terbuka tanpa 404');

    /* 1) Periksa sekarang */
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle' }),
      page.click('form[action$="/monitoring-server/periksa"] button')
    ]);
    const isi1 = await page.locator('.content').innerText();
    ok(!/404/i.test(isi1) && !/Halaman tidak ada/i.test(isi1), 'klik “Periksa sekarang” tidak menampilkan 404',
      isi1.slice(0, 90).replace(/\n/g, ' '));
    ok(/router diperiksa|pemeriksaan/i.test(isi1), 'hasil pemeriksaan tampil di halaman', isi1.slice(0, 90).replace(/\n/g, ' '));

    /* 2) Simpan pengaturan */
    await page.fill('input[name="interval_menit"]', '9');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle' }),
      page.click('form[action$="/monitoring-server"] button.btn-primary')
    ]);
    const isi2 = await page.locator('.content').innerText();
    ok(!/404/i.test(isi2) && /disimpan/i.test(isi2), 'klik “Simpan pengaturan” tidak 404 & tersimpan',
      isi2.slice(0, 90).replace(/\n/g, ' '));
    ok(getSet(db, 'monitoring.interval_menit') === '9', 'nilai dari browser tersimpan (9 menit)', getSet(db, 'monitoring.interval_menit'));

    /* 3) Sinkronkan (AJAX → reload) */
    await page.click('.sinkron-form button');
    await page.waitForTimeout(2500);
    const isi3 = await page.locator('.content').innerText();
    ok(!/404/i.test(isi3) && !/Halaman tidak ada/i.test(isi3), 'klik “Sinkronkan” tidak menampilkan 404',
      isi3.slice(0, 90).replace(/\n/g, ' '));
    ok(/Monitoring Server|langkah/i.test(isi3), 'hasil sinkronisasi tampil setelah reload', isi3.slice(0, 90).replace(/\n/g, ' '));

    ok(four04.filter(u => /\/admin\/(monitoring|sinkronkan)/.test(u)).length === 0,
      'tidak ada respons 404 untuk aksi monitoring/sinkron', four04.join(', '));
    ok(errs.length === 0, 'tidak ada error JavaScript', errs.slice(0, 3).join(' | '));
    await page.screenshot({ path: `${SHOT}/monitoring-server-desktop.png`, fullPage: true }).catch(() => {});
    await browser.close();

    const b2 = await chromium.launch();
    const p2 = await b2.newPage({ viewport: { width: 390, height: 844 } });
    await p2.goto(BASE + '/login');
    await p2.fill('input[name="username"]', 'admin');
    await p2.fill('input[name="password"]', 'admin123');
    await Promise.all([p2.waitForNavigation(), p2.click('button[type="submit"]')]);
    await p2.goto(BASE + '/admin/monitoring-server', { waitUntil: 'networkidle' });
    const overflow = await p2.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!overflow, 'mobile 390px tanpa overflow horizontal', String(await p2.evaluate(() => document.documentElement.scrollWidth)));
    await Promise.all([
      p2.waitForNavigation({ waitUntil: 'networkidle' }),
      p2.click('form[action$="/monitoring-server/periksa"] button')
    ]);
    ok(!/Halaman tidak ada|404/i.test(await p2.locator('.content').innerText()),
      'klik “Periksa sekarang” juga bekerja di mobile');
    await p2.screenshot({ path: `${SHOT}/monitoring-server-mobile.png`, fullPage: true }).catch(() => {});
    await b2.close();
  }

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

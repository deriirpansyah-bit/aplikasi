// Uji **Tanggal Isolir** (tanggal tetap setiap bulan, 1–31) terhadap bulan yang
// tanggalnya tidak ada — permintaan pemilik aplikasi:
//   “pasang baru tanggal isolir 31, tetapi di bulan Februari sampai tgl 28,
//    otomatis berubah menjadi tgl 28; bulan Maret kembali ke tgl 31.”
//
// Yang diuji:
//  1. aturan `isolir.tanggalIsolirLayanan()` / `jadwalBulanan()` untuk SELURUH
//     bulan dalam setahun (31 → 28 Feb, 30 → 28 Feb, 31 → 31 Maret, kabisat 29);
//  2. nilai yang disimpan TIDAK berubah (tetap 31) setelah pelanggan disimpan;
//  3. pratinjau “Jadwal 12 bulan ke depan” di form Pelanggan Baru ikut berubah
//     saat tanggal isolir diketik (chip Februari ditandai “hari terakhir”);
//  4. tanggal isolir yang ditampilkan di invoice & detail pelanggan memakai
//     tanggal hasil penyesuaian (mis. invoice periode Februari → 28 Feb);
//  5. keterangan “tanggal 31 setiap bulan” tetap jujur di detail pelanggan.
//
//   BC_DATA_DIR=…/.tjp TEST_BASE=http://127.0.0.1:9012 SHOT_DIR=/tmp/shots \
//     NODE_PATH=… node tests/isolir-bulan-pendek.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9012';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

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
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

(async () => {
  const iso = require('../src/lib/isolir');
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);

  console.log('\n== 1) Aturan per bulan (satu fungsi dengan penjadwal) ==');
  const l31 = { isolir_tanggal: 31, maks_hari_isolir: 0, jatuh_tempo: 10, auto_isolir: 1 };
  const l30 = { ...l31, isolir_tanggal: 30 };

  const jan31 = iso.tanggalIsolirLayanan(l31, '2027-01-10');
  const feb31 = iso.tanggalIsolirLayanan(l31, '2027-02-10');
  const mar31 = iso.tanggalIsolirLayanan(l31, '2027-03-10');
  const apr31 = iso.tanggalIsolirLayanan(l31, '2027-04-10');
  ok(jan31 === '2027-01-31', 'Januari → tanggal 31 (apa adanya)', jan31);
  ok(feb31 === '2027-02-28', 'Februari (bukan kabisat) → tanggal 28', feb31);
  ok(mar31 === '2027-03-31', 'Maret → KEMBALI ke tanggal 31', mar31);
  ok(apr31 === '2027-04-30', 'April (30 hari) → tanggal 30', apr31);

  const feb30 = iso.tanggalIsolirLayanan(l30, '2027-02-10');
  ok(feb30 === '2027-02-28', 'tanggal isolir 30 → Februari 28', feb30);
  ok(iso.tanggalIsolirLayanan(l30, '2027-03-10') === '2027-03-30', 'tanggal isolir 30 → Maret 30');

  const kabisat = iso.tanggalIsolirLayanan(l31, '2028-02-10');
  ok(kabisat === '2028-02-29', 'Februari tahun kabisat 2028 → tanggal 29 (tanggal yang tersedia)', kabisat);
  ok(iso.tanggalIsolirLayanan(l31, '2028-03-10') === '2028-03-31', 'kabisat: Maret tetap 31');

  console.log('\n== 2) Jadwal 12 bulan berturut-turut ==');
  const jadwal = iso.jadwalBulanan(l31, { mulai: '2026-12', bulan: 12 });
  ok(jadwal.length === 12, '12 baris jadwal dihasilkan', String(jadwal.length));
  const cari = (p) => jadwal.find((x) => x.periode === p);
  ok(cari('2026-12').hari === 31, 'Des 2026 → 31');
  ok(cari('2027-01').hari === 31, 'Jan 2027 → 31');
  ok(cari('2027-02').hari === 28 && cari('2027-02').disesuaikan === true,
    'Feb 2027 → 28 dan ditandai “disesuaikan”', JSON.stringify(cari('2027-02')));
  ok(cari('2027-03').hari === 31 && cari('2027-03').disesuaikan === false, 'Mar 2027 → 31 (tidak disesuaikan)');
  ok(cari('2027-04').hari === 30, 'Apr 2027 → 30');
  ok(cari('2027-05').hari === 31, 'Mei 2027 → 31');
  ok(jadwal.filter((x) => x.disesuaikan).length === 5,
    'hanya bulan pendek yang disesuaikan (Feb/Apr/Jun/Sep/Nov)', String(jadwal.filter((x) => x.disesuaikan).length));
  ok(/tidak ada di bulan ini/.test(cari('2027-02').keterangan), 'keterangan menjelaskan penyesuaian',
    cari('2027-02').keterangan);

  console.log('\n== 3) Pasang baru: nilai tersimpan tetap 31 ==');
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  ok(!!tok, 'token CSRF form pelanggan baru terbaca');

  const paket = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get();
  const namaUnik = 'Pelanggan Isolir 31';
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: namaUnik, telepon: '081200008801', alamat: 'Jl Bulan Pendek 1',
    paket_id: String(paket.id), tarif: '165000', jatuh_tempo: '10', tanggal_aktif: '2026-01-01',
    auto_isolir: '1', isolir_tanggal: '31', maks_hari_isolir: '0', aksi_isolir: 'change-profile', status: 'aktif'
  });
  ok(r.status === 302, 'pelanggan baru dengan Tanggal Isolir 31 tersimpan', String(r.status));
  const pel = db.prepare('SELECT * FROM pelanggan WHERE nama = ? ORDER BY id DESC LIMIT 1').get(namaUnik);
  ok(!!pel, 'pelanggan tersimpan di database');
  const lay = pel ? db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pel.id) : null;
  ok(lay && Number(lay.isolir_tanggal) === 31,
    'kolom isolir_tanggal TETAP 31 (tidak diubah menjadi 28)', lay && String(lay.isolir_tanggal));

  console.log('\n== 4) Tampilan: keterangan, pratinjau & invoice memakai tanggal hasil penyesuaian ==');
  r = await c.req(`/admin/pelanggan/${pel.id}`);
  ok(/tanggal 31 setiap bulan/.test(r.text), 'detail pelanggan: “tanggal 31 setiap bulan”');
  ok(/semua|Isolir|isolir/i.test(r.text), 'detail pelanggan memuat bagian isolir');

  /* Pratinjau jadwal ada di form Edit Pelanggan (kartu Isolir per layanan). */
  r = await c.req(`/admin/pelanggan/${pel.id}/edit`);
  let html = r.text;
  ok(r.status === 200, 'form edit pelanggan terbuka', String(r.status));
  ok(/Jadwal 6 bulan ke depan/.test(html), 'edit pelanggan menampilkan pratinjau jadwal bulanan');
  ok(/hari terakhir/.test(html), 'bulan pendek ditandai “hari terakhir” di pratinjau edit pelanggan');
  ok(/31 → 28/.test(html), 'petunjuk “31 → 28” tampil di form edit pelanggan');

  r = await c.req(`/admin/layanan/${lay.id}/edit`);
  html = r.text;
  ok(r.status === 200, 'form edit layanan terbuka', String(r.status));
  ok(/tanggal 31 setiap bulan/.test(html), 'edit layanan menyebut tanggal 31');
  ok(/Jadwal 6 bulan ke depan/.test(html), 'edit layanan punya pratinjau jadwal');

  /* Invoice periode Februari 2027 dengan jatuh tempo 10 Feb → isolir 28 Feb. */
  const ins = db.prepare(`INSERT INTO tagihan (nomor, layanan_id, pelanggan_id, periode, jumlah, pajak, biaya_admin,
      total, dibayar, status, jatuh_tempo, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(`INV/TEST/${Date.now()}`, lay.id, pel.id, '2027-02', 165000, 0, 0, 165000, 0, 'belum', '2027-02-10', new Date().toISOString());
  const tagihanId = ins.lastInsertRowid;
  r = await c.req(`/admin/tagihan/${tagihanId}`);
  html = r.text;
  const tglFeb = (html.match(/Tanggal isolir<\/span><span class="v">([^<]*)/) || [])[1] || '';
  ok(/28 Februari 2027|28 Feb 2027/.test(tglFeb), 'invoice Februari → tanggal isolir 28 Februari 2027', tglFeb.trim());
  ok(!/31 Februari/.test(html), 'tidak pernah menampilkan “31 Februari”');

  r = await c.req(`/admin/tagihan/${tagihanId}/cetak`);
  ok(r.status === 200, 'invoice cetak terbuka', String(r.status));
  ok(/28 Feb(?:ruari)? 2027/.test(teks(r.text)), 'invoice cetak memakai 28 Februari 2027',
    teks(r.text).slice(0, 200));

  /* Invoice periode Maret 2027 → kembali 31 Maret. */
  const ins2 = db.prepare(`INSERT INTO tagihan (nomor, layanan_id, pelanggan_id, periode, jumlah, pajak, biaya_admin,
      total, dibayar, status, jatuh_tempo, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(`INV/TESTM/${Date.now()}`, lay.id, pel.id, '2027-03', 165000, 0, 0, 165000, 0, 'belum', '2027-03-10', new Date().toISOString());
  r = await c.req(`/admin/tagihan/${ins2.lastInsertRowid}`);
  const tglMar = (r.text.match(/Tanggal isolir<\/span><span class="v">([^<]*)/) || [])[1] || '';
  ok(/31 Mar(?:et)? 2027/.test(tglMar), 'invoice Maret → KEMBALI 31 Maret 2027', tglMar.trim());

  /* Invoice publik (pelanggan) memakai aturan yang sama. */
  const nomor = db.prepare('SELECT nomor FROM tagihan WHERE id = ?').get(tagihanId).nomor;
  r = await c.req(`/invoice/${encodeURIComponent(nomor)}`);
  ok(r.status === 200, 'invoice publik terbuka', String(r.status));
  ok(/28 Feb(?:ruari)? 2027/.test(teks(r.text)), 'invoice publik juga 28 Februari 2027',
    teks(r.text).slice(0, 200));

  console.log('\n== 5) Form Pelanggan Baru: pratinjau ikut berubah saat tanggal diketik ==');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
  await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });

  ok(await page.locator('#sim-jadwal').count() === 1, 'kartu pratinjau jadwal isolir tampil di form');
  const chipsAwal = await page.locator('.jadwal-chip').count();
  ok(chipsAwal === 12, '12 chip bulan dirender', String(chipsAwal));

  await page.fill('#f-isolir_tanggal', '31');
  await page.waitForTimeout(250);
  const data = await page.evaluate(() => [...document.querySelectorAll('.jadwal-chip')].map((el) => ({
    bulan: (el.querySelector('.jc-bulan') || {}).textContent || '',
    tgl: (el.querySelector('.jc-tgl') || {}).textContent || '',
    disesuaikan: el.classList.contains('disesuaikan'),
    tanda: (el.querySelector('.jc-tanda') || {}).textContent || '',
    title: el.getAttribute('title') || ''
  })));
  ok(data.length === 12, 'chip tetap 12 setelah tanggal diisi');
  const chipFeb = data.find((x) => /^Feb/.test(x.bulan));
  const chipMar = data.find((x) => /^Mar/.test(x.bulan));
  const chipJan = data.find((x) => /^Jan/.test(x.bulan));
  ok(chipJan && chipJan.tgl === '31', 'Januari → 31', JSON.stringify(chipJan));
  ok(chipFeb && chipFeb.tgl === '28', 'Februari → 28', JSON.stringify(chipFeb));
  ok(chipFeb && chipFeb.disesuaikan === true, 'chip Februari ditandai disesuaikan');
  ok(chipFeb && /hari terakhir/.test(chipFeb.tanda), 'chip Februari berlabel “hari terakhir”');
  ok(chipFeb && /tidak ada di bulan ini/.test(chipFeb.title), 'tooltip Februari menjelaskan alasannya', chipFeb && chipFeb.title);
  ok(chipMar && chipMar.tgl === '31' && chipMar.disesuaikan === false, 'Maret kembali 31 tanpa penanda', JSON.stringify(chipMar));
  await page.screenshot({ path: SHOT + '/isolir-bulan-pendek.png', fullPage: false }).catch(() => {});

  /* Nilai yang dikirim form tetap 31. */
  const dikirim = await page.evaluate(() => {
    const f = document.querySelector('form[action*="/admin/pelanggan"]');
    return new FormData(f).get('isolir_tanggal');
  });
  ok(String(dikirim) === '31', 'nilai yang dikirim form tetap 31 (bukan 28)', String(dikirim));

  await page.fill('#f-isolir_tanggal', '30');
  await page.waitForTimeout(200);
  const chipFeb30 = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.jadwal-chip')].find((x) => /^Feb/.test((x.querySelector('.jc-bulan') || {}).textContent || ''));
    return el ? { tgl: el.querySelector('.jc-tgl').textContent, dis: el.classList.contains('disesuaikan') } : null;
  });
  ok(chipFeb30 && chipFeb30.tgl === '28' && chipFeb30.dis === true, 'tanggal isolir 30 → Februari 28', JSON.stringify(chipFeb30));

  await page.fill('#f-isolir_tanggal', '0');
  await page.waitForTimeout(200);
  const modeMaks = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.jadwal-chip')].find((x) => /^Feb/.test((x.querySelector('.jc-bulan') || {}).textContent || ''));
    return el ? { tgl: el.querySelector('.jc-tgl').textContent, dis: el.classList.contains('disesuaikan') } : null;
  });
  ok(modeMaks && modeMaks.dis === false, 'tanggal isolir 0 → mode maks hari, tanpa penanda penyesuaian', JSON.stringify(modeMaks));

  console.log('\n== 6) Mobile (390px) ==');
  await ctx.close();
  const m = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await m.newPage();
  await mp.goto(BASE + '/login');
  await mp.fill('input[name="username"]', 'admin');
  await mp.fill('input[name="password"]', 'admin123');
  await Promise.all([mp.waitForNavigation(), mp.click('button[type="submit"]')]);
  await mp.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  await mp.fill('#f-isolir_tanggal', '31');
  await mp.waitForTimeout(250);
  const lebar = await mp.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  ok(lebar.doc <= lebar.win + 2, 'pratinjau jadwal tidak overflow di 390px', JSON.stringify(lebar));
  ok((await mp.locator('.jadwal-chip').count()) === 12, 'chip tetap tampil di mobile');
  await mp.screenshot({ path: SHOT + '/isolir-bulan-pendek-mobile.png', fullPage: false }).catch(() => {});
  await m.close();

  console.log('\n== 7) Tanpa error konsol ==');
  ok(errs.length === 0, 'tidak ada error konsol / page error', errs.slice(0, 3).join(' | '));

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) console.log('Gagal:\n - ' + errors.join('\n - '));
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

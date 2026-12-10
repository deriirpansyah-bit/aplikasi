// Uji TAMPILAN penomoran **kode unik per paket** (Playwright):
//   • form Pelanggan Baru: memilih paket → nomor kode unik otomatis menjadi nomor
//     berikutnya paket itu (paket 1: 318 → 319, paket 2: 307 → 308, paket baru: 1);
//   • petunjuk menampilkan “terakhir dipakai … → berikutnya …” + nama paket;
//   • nomor yang DIKETIK admin tidak pernah ditimpa saat paket diganti;
//   • isi 0 lalu ganti paket → kembali terisi otomatis;
//   • form Edit Layanan: tombol ⟳ mengisi nomor berikutnya paket layanan itu.
//
//   BC_DATA_DIR=…/.tkupui TEST_BASE=http://127.0.0.1:8521 SHOT_DIR=/tmp/shots \
//     NODE_PATH=… node tests/kode-unik-paket-ui.cjs
const { chromium } = require('playwright');
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8521';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const { createRequire } = require('node:module');
const rq = createRequire(__filename);
const Database = rq('better-sqlite3');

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
    return { status: res.status, text: await res.text() };
  }
  return { req };
}

(async () => {
  const db = new Database(process.env.BC_DATA_DIR + '/billingnet.sqlite');
  const paket = db.prepare('SELECT id, nama FROM paket ORDER BY id LIMIT 5').all();
  const P1 = paket[0]; const P2 = paket[1]; const P3 = paket[2];

  /* Data awal: nomor kode unik berbeda tiap paket (seperti data nyata pemilik app). */
  const now = new Date().toISOString();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, aktif, tanggal_daftar, created_at)
    VALUES ('KUI-001','Pelanggan KUI','081300000211','Jl KUI',1,'2026-01-01',?)`).run(now).lastInsertRowid;
  let i = 0;
  const ins = (paketId, kodeUnik) => db.prepare(`INSERT INTO layanan
    (kode, pelanggan_id, paket_id, status, tarif, tanggal_aktif, jatuh_tempo, kode_unik, kode_unik_aktif, kode_unik_manual)
    VALUES (?,?,?, 'aktif', 150000, '2026-01-01', 10, ?, 1, ?)`)
    .run('kui' + String(++i).padStart(5, '0'), pel, paketId, kodeUnik, kodeUnik);
  for (const k of [1, 2, 318]) ins(P1.id, k);
  for (const k of [1, 2, 307]) ins(P2.id, k);
  const layananEdit = db.prepare('SELECT * FROM layanan WHERE paket_id=? ORDER BY id LIMIT 1').get(P1.id);

  const c = client();
  await c.req('/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=admin&password=admin123' });

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

  /* ---------------------------------------- 1) Form pelanggan baru */
  console.log('\n== 1) Ganti paket → nomor kode unik mengikuti paket ==');
  await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  const input = page.locator('#f-kode_unik_manual');
  ok(await input.count() === 1, 'field Nomor Kode Unik ada');

  const pilihPaket = async (id) => {
    await page.selectOption('#f-paket_id', String(id));
    await page.waitForTimeout(450); // endpoint kode-unik (jitter 0)
  };

  await pilihPaket(P1.id);
  ok(await input.inputValue() === '319', `${P1.nama} → 319 (melanjutkan 318)`, await input.inputValue());
  let hint = await page.locator('#f-kode_unik_manual ~ .fld-hint, .fld-hint').first().innerText().catch(() => '');
  const hintKode = await page.evaluate(() => {
    const el = document.getElementById('f-kode_unik_manual');
    const box = el && el.closest('.fld');
    return box ? box.innerText.replace(/\s+/g, ' ') : '';
  });
  ok(/318/.test(hintKode) && /319/.test(hintKode), 'petunjuk memuat “terakhir dipakai 318 → berikutnya 319”', hintKode.slice(0, 160));
  ok(new RegExp(P1.nama.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(hintKode), 'petunjuk menyebut nama paket', hintKode.slice(0, 160));

  await pilihPaket(P2.id);
  ok(await input.inputValue() === '308', `${P2.nama} → 308 (urutan sendiri)`, await input.inputValue());
  await pilihPaket(P3.id);
  ok(await input.inputValue() === '1', `${P3.nama} (belum punya nomor) → 1`, await input.inputValue());
  await pilihPaket(P1.id);
  ok(await input.inputValue() === '319', 'kembali ke paket 1 → 319 lagi', await input.inputValue());

  console.log('\n== 2) Nomor ketikan admin tidak ditimpa ==');
  await input.fill('42');
  await pilihPaket(P2.id);
  ok(await input.inputValue() === '42', 'nomor manual 42 dipertahankan saat paket diganti', await input.inputValue());

  console.log('\n== 3) Isi 0 → kembali terisi otomatis ==');
  await input.fill('0');
  await pilihPaket(P1.id);
  ok(await input.inputValue() === '319', 'setelah diisi 0, ganti paket mengisi otomatis 319', await input.inputValue());

  await page.screenshot({ path: SHOT + '/kode-unik-pelanggan.png', fullPage: false }).catch(() => {});

  /* ------------------------------- 2) Form edit layanan: tombol ⟳ */
  console.log('\n== 4) Edit Layanan: tombol ⟳ memakai nomor paket layanan itu ==');
  await page.goto(BASE + `/admin/layanan/${layananEdit.id}/edit`, { waitUntil: 'networkidle' });
  const inputEdit = page.locator('#f-kode_unik_manual');
  ok(await inputEdit.count() === 1, 'field Nomor Kode Unik ada di form edit layanan');
  const tombol = page.locator('#btn-kode-unik-berikut');
  ok(await tombol.count() === 1, 'tombol ⟳ nomor berikutnya tersedia');
  await inputEdit.fill('0');
  await tombol.click();
  await page.waitForTimeout(500);
  const nilai = await inputEdit.inputValue();
  ok(nilai === '319' || nilai === '320', '⟳ mengisi nomor berikutnya paket ini (319/320, bukan nomor paket lain)', nilai);
  const hintEdit = await page.evaluate(() => {
    const el = document.getElementById('f-kode_unik_manual');
    const box = el && el.closest('.fld');
    return box ? box.innerText.replace(/\s+/g, ' ') : '';
  });
  ok(/nomor terpakai di paket ini/i.test(hintEdit), 'petunjuk menyebut “nomor terpakai di paket ini”', hintEdit.slice(0, 140));
  ok(/isi 0 = tetap dilanjutkan otomatis/i.test(hintEdit), 'petunjuk: isi 0 = tetap otomatis', hintEdit.slice(0, 140));

  /* ------------------------------------------------ 3) mobile */
  console.log('\n== 5) Mobile tanpa overflow ==');
  // Playwright di platform ini dibatasi 1 tab per browser instance → tutup dulu.
  await ctx.close();
  const ctxM = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageM = await ctxM.newPage();
  pageM.on('pageerror', (e) => errs.push('mobile: ' + e.message));
  await pageM.goto(BASE + '/login');
  await pageM.fill('input[name="username"]', 'admin');
  await pageM.fill('input[name="password"]', 'admin123');
  await Promise.all([pageM.waitForNavigation(), pageM.click('button[type="submit"]')]);
  await pageM.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  await pageM.selectOption('#f-paket_id', String(P1.id));
  await pageM.waitForTimeout(450);
  ok(await pageM.locator('#f-kode_unik_manual').inputValue() === '319', 'mobile: nomor mengikuti paket (319)');
  const overflow = await pageM.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 1, 'tidak ada overflow horizontal di 390px', String(overflow));
  await pageM.screenshot({ path: SHOT + '/kode-unik-mobile.png' }).catch(() => {});

  console.log('\n== 6) Tidak ada error konsol ==');
  ok(errs.length === 0, 'tidak ada error konsol / page error', errs.slice(0, 2).join(' | '));

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

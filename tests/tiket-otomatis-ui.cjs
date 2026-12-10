// Uji TAMPILAN halaman **Tiket Otomatis** (`/admin/tiket/otomatis`):
//   • kartu statistik, form pengaturan (aktif/interval/ambang/prioritas/SLA/WA grup),
//   • penjelasan bahwa layanan ISOLIR tidak dibuatkan tiket,
//   • tabel layanan aktif yang sedang offline + tombol “Periksa sekarang”,
//   • badge “Otomatis (sistem)” & filter sumber di daftar tiket gangguan,
//   • detail tiket otomatis menampilkan pembuat “Otomatis (sistem)”,
//   • desktop & mobile tanpa overflow / error konsol.
//
//   BC_DATA_DIR=…/.tto-ui TEST_BASE=http://127.0.0.1:8931 SHOT_DIR=/tmp/shots \
//     NODE_PATH=… node tests/tiket-otomatis-ui.cjs
const { chromium } = require('playwright');
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8931';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const { createRequire } = require('node:module');
const rq = createRequire(__filename);
const Database = rq('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

(async () => {
  const db = new Database(process.env.BC_DATA_DIR + '/billingnet.sqlite');
  const now = new Date().toISOString();
  const paket = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get();
  const router = db.prepare(`INSERT INTO mikrotik (nama, host, port, username, password, mode, aktif)
    VALUES ('UJI-UI','127.0.0.1',8728,'admin','','api',1)`).run().lastInsertRowid;
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, aktif, tanggal_daftar, created_at)
    VALUES ('UI-AUTO','Pelanggan Uji Otomatis UI','081200008888','Jl Uji',1,'2026-01-01',?)`).run(now).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, mikrotik_id, status, tarif, tanggal_aktif,
      jatuh_tempo, pppoe_user, koneksi_status, koneksi_at, koneksi_pesan, offline_sejak)
    VALUES ('ui90001',?,?,?, 'aktif', 165000, '2026-01-01', 10, 'ui90001', 'offline', ?, ?, ?)`)
    .run(pel, paket.id, router, now, 'User ui90001 aktif di router tetapi tidak ada sesi berjalan.',
      new Date(Date.now() - 3600000).toISOString()).lastInsertRowid;
  // tiket otomatis contoh
  const tiketId = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi,
      prioritas, status, sla_jam, created_by, password, created_at, updated_at)
    VALUES ('TKT/2026/0901',?,?, 'gangguan','otomatis','Layanan offline: Pelanggan Uji Otomatis UI (ui90001)',
      'Tiket dibuat OTOMATIS oleh sistem pada ' || ?, 'tinggi','baru',24,'Otomatis (sistem)','ABC123',?,?)`)
    .run(pel, lay, new Date().toLocaleString('id-ID'), now, now).lastInsertRowid;
  db.prepare('INSERT INTO tiket_komentar (tiket_id, user_nama, isi, created_at) VALUES (?,?,?,?)')
    .run(tiketId, 'Sistem (otomatis)', 'Tiket dibuat OTOMATIS oleh sistem — alasan: Tidak ada sesi berjalan (offline).', now);

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

  console.log('\n== 1) Halaman Tiket Otomatis ==');
  await page.goto(BASE + '/admin/tiket/otomatis', { waitUntil: 'networkidle' });
  const judul = await page.locator('h2').first().innerText();
  ok(/Tiket Gangguan Otomatis/i.test(judul), 'judul halaman tampil', judul);
  ok(await page.locator('form[action$="/tiket/otomatis/simpan"]').count() === 1, 'form pengaturan ada');
  for (const nama of ['aktif', 'interval_menit', 'ambang_menit', 'batas', 'prioritas', 'sla_jam', 'wa_grup', 'grup']) {
    ok(await page.locator(`[name="${nama}"]`).count() >= 1, `field ${nama} tersedia`);
  }
  const teksHalaman = await page.locator('body').innerText();
  ok(/Otomatis \(sistem\)/i.test(teksHalaman), 'menyebut pembuat tiket “Otomatis (sistem)”');
  ok(/isolir/i.test(teksHalaman), 'menjelaskan layanan isolir dikecualikan');
  ok(/Tiket Gangguan Baru \(Grup\)/i.test(teksHalaman) || /Template Pesan/i.test(teksHalaman),
    'menjelaskan template WhatsApp grup yang dipakai');
  ok(await page.locator('button:has-text("Periksa sekarang")').count() >= 1, 'tombol “Periksa sekarang” ada');
  ok(await page.locator('table').count() >= 1, 'tabel layanan offline ada');
  const barisOffline = await page.locator('table').first().innerText();
  ok(/ui90001|Pelanggan Uji Otomatis UI/i.test(barisOffline), 'layanan aktif yang offline tampil di tabel', barisOffline.slice(0, 120));

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 1, 'tanpa overflow horizontal (desktop)', String(overflow));
  await page.screenshot({ path: SHOT + '/tiket-otomatis.png', fullPage: true }).catch(() => {});

  console.log('\n== 2) Simpan pengaturan dari halaman ==');
  await page.selectOption('[name="aktif"]', '1');
  await page.fill('[name="interval_menit"]', '10');
  await page.fill('[name="ambang_menit"]', '5');
  await Promise.all([page.waitForNavigation(), page.click('button:has-text("Simpan pengaturan")')]);
  const flash = await page.locator('.flash').first().innerText().catch(() => '');
  ok(/disimpan/i.test(flash), 'pengaturan tersimpan', flash.slice(0, 80));
  const sAktif = db.prepare("SELECT value FROM settings WHERE key='tiket_otomatis.aktif'").get();
  ok(sAktif && sAktif.value === '1', 'setelan aktif tersimpan di DB');
  const sAmbang = db.prepare("SELECT value FROM settings WHERE key='tiket_otomatis.ambang_menit'").get();
  ok(sAmbang && sAmbang.value === '5', 'ambang 5 menit tersimpan', sAmbang && sAmbang.value);

  console.log('\n== 3) Daftar tiket: badge & filter otomatis ==');
  await page.goto(BASE + '/admin/tiket', { waitUntil: 'networkidle' });
  const daftar = await page.locator('body').innerText();
  ok(/otomatis/i.test(daftar), 'penanda otomatis tampil di daftar tiket');
  const opsi = await page.locator('select[name="sumber"] option').allInnerTexts();
  ok(opsi.some(t => /otomatis/i.test(t)), 'pilihan filter “Otomatis (sistem)” ada', opsi.join('|'));

  console.log('\n== 4) Detail tiket: pembuat otomatis ==');
  await page.goto(BASE + `/admin/tiket/${tiketId}`, { waitUntil: 'networkidle' });
  const detail = await page.locator('body').innerText();
  ok(/Otomatis \(sistem\)/i.test(detail), 'detail menampilkan pembuat “Otomatis (sistem)”');
  ok(/membuat tiket/i.test(detail), 'timeline menyebut pembuat tiket');
  ok(/OTOMATIS oleh sistem/i.test(detail), 'catatan alasan otomatis tampil');
  await page.screenshot({ path: SHOT + '/tiket-otomatis-detail.png' }).catch(() => {});
  await ctx.close();

  console.log('\n== 5) Mobile ==');
  const ctxM = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageM = await ctxM.newPage();
  pageM.on('pageerror', (e) => errs.push('mobile: ' + e.message));
  await pageM.goto(BASE + '/login');
  await pageM.fill('input[name="username"]', 'admin');
  await pageM.fill('input[name="password"]', 'admin123');
  await Promise.all([pageM.waitForNavigation(), pageM.click('button[type="submit"]')]);
  await pageM.goto(BASE + '/admin/tiket/otomatis', { waitUntil: 'networkidle' });
  const overflowM = await pageM.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflowM <= 1, 'halaman tiket otomatis tidak overflow di 390px', String(overflowM));
  const tombolM = pageM.locator('button:has-text("Periksa sekarang")');
  ok(await tombolM.isVisible(), 'tombol periksa terlihat di mobile');
  const box = await tombolM.boundingBox();
  ok(box && box.height >= 26, 'tombol cukup besar untuk disentuh', box ? `${Math.round(box.height)}px` : '');
  await pageM.screenshot({ path: SHOT + '/tiket-otomatis-mobile.png' }).catch(() => {});
  await ctxM.close();

  console.log('\n== 6) Tidak ada error konsol ==');
  ok(errs.length === 0, 'tidak ada error konsol / page error', errs.slice(0, 2).join(' | '));

  await browser.close();
  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

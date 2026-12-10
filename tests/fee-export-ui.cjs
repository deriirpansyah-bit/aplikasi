// Uji tampilan & interaksi EXPORT Laporan Fee (Playwright):
//  • tabel “Total Fee per Sales” punya ikon export di setiap baris sales;
//  • klik angka “Lunas” pada satu sales → hanya data lunas sales itu, dengan
//    tombol Export (status itu), Export semua status, dan export per status lain;
//  • mengeklik tombol export benar-benar mengunduh CSV berisi baris yang tampil;
//  • tombol “Export CSV” di toolbar mengikuti filter sales;
//  • halaman Penjualan punya Export Rekap & Export Detail Fee;
//  • desktop & mobile tanpa overflow, tanpa error konsol.
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8133';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT_DIR = process.env.SHOT_DIR || '';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const barisCsv = (t) => String(t).replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.split(';'));

(async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const konsol = [];
  page.on('console', (m) => { if (m.type() === 'error') konsol.push(m.text()); });
  page.on('pageerror', (e) => konsol.push('pageerror: ' + e.message));

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await page.click('button[type="submit"]');
  await page.waitForLoadState('networkidle');

  /* data uji */
  const now = new Date().toISOString();
  const periode = '2026-06';
  const salesA = db.prepare("INSERT INTO sales (kode, nama, fee_tipe, fee_nilai, aktif, created_at) VALUES ('UI-A','Sales Ani','persen',10,1,?)").run(now).lastInsertRowid;
  db.prepare("INSERT INTO sales (kode, nama, fee_tipe, fee_nilai, aktif, created_at) VALUES ('UI-B','Sales Bayu','nominal',20000,1,?)").run(now);
  const salesB = db.prepare("SELECT id FROM sales WHERE kode='UI-B'").get().id;
  const pel = (kode, nama, sid, telp) => db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, sales_id, aktif, tanggal_daftar, created_at)
    VALUES (?,?,?,?,1,'2026-06-01',?)`).run(kode, nama, telp, sid, now).lastInsertRowid;
  const lay = (kode, pelId, tarif) => db.prepare(`INSERT INTO layanan (kode, pelanggan_id, status, tarif, tanggal_aktif, jatuh_tempo)
    VALUES (?,?,'aktif',?,'2026-06-01',10)`).run(kode, pelId, tarif).lastInsertRowid;
  const tag = (pelId, layananId, total, status, paid) => db.prepare(`INSERT INTO tagihan
      (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, paid_at, created_at)
      VALUES (?,?,?,?,?,?,?,'2026-06-10',?,?)`).run(
    `INV/UI/${layananId}`, pelId, layananId, periode, total, status === 'lunas' ? total : 0, status,
    status === 'lunas' ? paid : null, now).lastInsertRowid;

  const p1 = pel('UI-A1', 'Ani Pelanggan Satu', salesA, '081300001001');
  const l1 = lay('uia00001', p1, 200000); tag(p1, l1, 200000, 'lunas', '2026-06-09T02:00:00.000Z');
  const p2 = pel('UI-A2', 'Ani Pelanggan Dua', salesA, '081300001002');
  const l2 = lay('uia00002', p2, 300000); tag(p2, l2, 300000, 'lunas', '2026-06-08T02:00:00.000Z');
  const p3 = pel('UI-A3', 'Ani Pelanggan Tiga', salesA, '081300001003');
  const l3 = lay('uia00003', p3, 150000); tag(p3, l3, 150000, 'lunas', '2026-06-15T02:00:00.000Z');
  const p4 = pel('UI-A4', 'Ani Pelanggan Empat', salesA, '081300001004');
  const l4 = lay('uia00004', p4, 250000); tag(p4, l4, 250000, 'belum', null);
  const p5 = pel('UI-B1', 'Bayu Pelanggan Satu', salesB, '081300001005');
  const l5 = lay('uib00001', p5, 500000); tag(p5, l5, 500000, 'lunas', '2026-06-09T02:00:00.000Z');

  // terapkan fee lewat halaman (form Terapkan Fee ke Invoice)
  await page.goto(BASE + '/admin/penjualan/fee?tab=laporan&bulan=6&tahun=2026');
  await page.waitForLoadState('networkidle');
  await page.locator('form[action$="/penjualan/fee/terapkan"] button.btn-teal').first().click();
  await page.waitForLoadState('networkidle');

  console.log('\n== 1) Tabel Total Fee per Sales: ikon export per baris ==');
  await page.goto(BASE + '/admin/penjualan/fee?tab=laporan&bulan=6&tahun=2026');
  await page.waitForLoadState('networkidle');
  const ikon = page.locator(`a[title="Export data Sales Ani (semua status) ke CSV"]`);
  ok(await ikon.count() === 1, 'ikon export ada pada baris Sales Ani');
  const hub = await ikon.getAttribute('href');
  ok(/sales=s\d+/.test(hub || '') && /status=semua/.test(hub || '') && /export=1/.test(hub || ''),
    'tautan ikon memuat sales + status + export', hub);
  const selExport = page.locator('a', { hasText: 'Export CSV' }).first();
  ok(await selExport.count() === 1, 'tombol “Export CSV” di toolbar ada');
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/fee-laporan.png', fullPage: true });

  console.log('\n== 2) Klik angka “Lunas 3” → hanya data lunas sales itu ==');
  const kunciA = `s${salesA}`;
  const barisA = page.locator('tr', { has: page.locator(`[data-sales="${kunciA}"]`) }).first();
  const angkaLunas = barisA.locator('a[data-n="lunas"]');
  ok((await angkaLunas.innerText()).trim() === '3', 'angka lunas sales Ani = 3', await angkaLunas.innerText());
  await angkaLunas.click();
  await page.waitForLoadState('networkidle');
  ok(new RegExp(`sales=${kunciA}`).test(page.url()) && /status=lunas/.test(page.url()),
    'URL drill-down membawa sales + status lunas', page.url());
  const isi = await page.locator('.content').innerText();
  ok(/Menampilkan\s+lunas/.test(isi.replace(/\s+/g, ' ')), 'keterangan menampilkan “lunas”');
  ok(/Ani Pelanggan Satu/.test(isi) && /Ani Pelanggan Dua/.test(isi) && /Ani Pelanggan Tiga/.test(isi),
    '3 pelanggan lunas tampil');
  ok(!/Ani Pelanggan Empat/.test(isi), 'pelanggan belum lunas tidak tampil');
  ok(!/Bayu Pelanggan Satu/.test(isi), 'pelanggan sales lain tidak tampil');
  ok(/Export lunas/.test(isi), 'tombol “Export lunas” tampil');
  ok(/Export semua status/.test(isi), 'tombol “Export semua status” tampil');
  ok(/Export telat bayar/.test(isi) && /Export belum lunas/.test(isi), 'tombol export status lain tampil');
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/fee-drilldown-lunas.png', fullPage: true });

  console.log('\n== 3) Tombol export benar-benar mengunduh CSV yang sama ==');
  const [unduh] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.locator('a', { hasText: 'Export lunas' }).first().click()
  ]);
  const nama = unduh.suggestedFilename();
  ok(/lunas/.test(nama) && /sales-ani/.test(nama), 'nama berkas memuat sales + status lunas', nama);
  const path = await unduh.path();
  const fs = require('fs');
  const csv = barisCsv(fs.readFileSync(path, 'utf8'));
  const data = csv.slice(1).filter(b => b[0] && b[0] !== 'TOTAL');
  ok(data.length === 3, 'CSV berisi tepat 3 baris lunas', String(data.length));
  ok(!csv.join(' ').includes('Ani Pelanggan Empat') && !csv.join(' ').includes('Bayu Pelanggan Satu'),
    'CSV tidak memuat baris di luar filter');

  console.log('\n== 4) Filter sales mempersempit tabel & export toolbar ==');
  await page.goto(BASE + '/admin/penjualan/fee?tab=laporan&bulan=6&tahun=2026');
  await page.waitForLoadState('networkidle');
  await page.selectOption('select[name="sales"]', kunciA);
  await page.locator('form[method="get"] button.btn-teal').first().click();
  await page.waitForLoadState('networkidle');
  ok(new RegExp(`sales=${kunciA}`).test(page.url()), 'filter sales tersimpan di URL', page.url());
  const linkExp = await page.locator('a', { hasText: 'Export CSV' }).first().getAttribute('href');
  ok(new RegExp(`sales=${kunciA}`).test(linkExp || ''), 'tautan export toolbar membawa sales', linkExp);
  /* dropdown “Semua Sales” memuat semua nama, jadi cek isi TABEL saja */
  const isiTabel = await page.locator('section.card', { hasText: 'Total Fee per Sales' }).locator('table').first().innerText();
  ok(/Sales Ani/.test(isiTabel) && !/Sales Bayu/.test(isiTabel), 'tabel hanya berisi sales terpilih',
    isiTabel.replace(/\s+/g, ' ').slice(0, 120));

  console.log('\n== 5) Halaman Penjualan: Export Rekap & Detail Fee ==');
  await page.goto(BASE + '/admin/penjualan?bulan=6&tahun=2026');
  await page.waitForLoadState('networkidle');
  ok(await page.locator('a', { hasText: 'Export Rekap' }).count() === 1, 'tombol Export Rekap ada');
  ok(await page.locator('a', { hasText: 'Export Detail Fee' }).count() === 1, 'tombol Export Detail Fee ada');
  const [unduh2] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.locator('a', { hasText: 'Export Detail Fee' }).first().click()
  ]);
  ok(/detail-fee/.test(unduh2.suggestedFilename()), 'berkas detail fee terunduh', unduh2.suggestedFilename());

  console.log('\n== 6) Mobile ==');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + `/admin/penjualan/fee?tab=pelanggan&bulan=6&tahun=2026&sales=${kunciA}&status=lunas`);
  await page.waitForLoadState('networkidle');
  ok(await page.locator('a', { hasText: 'Export lunas' }).first().isVisible(), 'tombol export terlihat di mobile');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok(!overflow, 'tidak overflow di 390px', await page.evaluate(() => String(document.documentElement.scrollWidth)));
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/fee-export-mobile.png' });

  const konsolSah = konsol.filter((t) => !/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|contoh\.id/i.test(String(t)));
  ok(konsolSah.length === 0, 'tidak ada error konsol', konsolSah.slice(0, 2).join(' | '));
  await browser.close();

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Uji tampilan & interaksi Master Data → Mutasi Stok (Transaksi):
//  • tab “Mutasi Stok (Transaksi)” ada & halamannya terbuka dari Master Data;
//  • tombol Tambah baris / hapus baris bekerja, total kuantitas terhitung;
//  • memilih tipe mengisi arah stok otomatis;
//  • submit form benar-benar membuat transaksi + mengubah stok (dicek ke DB);
//  • daftar menampilkan transaksi & tombol Edit/Hapus; halaman edit terisi;
//  • desktop & mobile tanpa overflow, tanpa error konsol.
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7933';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT_DIR = process.env.SHOT_DIR || '';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

(async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const konsol = [];
  page.on('console', (m) => { if (m.type() === 'error') konsol.push(m.text()); });
  page.on('pageerror', (e) => konsol.push('pageerror: ' + e.message));

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await page.click('button[type="submit"]');
  await page.waitForLoadState('networkidle');

  /* barang uji (langsung DB, halaman barang diuji suite lain) */
  const now = new Date().toISOString();
  const idA = db.prepare("INSERT INTO inventaris_item (kode,nama,stok,hpp,created_at) VALUES ('UI-TRX-A','Kabel UI',20,1000,?)").run(now).lastInsertRowid;
  const idB = db.prepare("INSERT INTO inventaris_item (kode,nama,stok,hpp,created_at) VALUES ('UI-TRX-B','Konektor UI',8,500,?)").run(now).lastInsertRowid;
  const stok = (id) => Number(db.prepare('SELECT stok FROM inventaris_item WHERE id=?').get(id).stok);

  console.log('\n== 1) Tab & halaman dari Master Data ==');
  await page.goto(BASE + '/admin/master');
  await page.waitForLoadState('networkidle');
  const tabTrx = page.locator('.tabs a', { hasText: 'Mutasi Stok (Transaksi)' });
  ok(await tabTrx.count() === 1, 'tab “Mutasi Stok (Transaksi)” ada di Master Data');
  await tabTrx.click();
  await page.waitForLoadState('networkidle');
  ok(/\/admin\/master\/mutasi-stok$/.test(page.url()), 'tab membuka halaman transaksi stok', page.url());
  ok(await page.locator('#form-trx').count() === 1, 'form transaksi (#form-trx) ada');
  ok(await page.locator('.nav-link.active', { hasText: 'Master Data' }).count() === 1, 'menu Master Data tetap aktif');
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/master-mutasi-stok.png', fullPage: true });

  console.log('\n== 2) Baris item dinamis & total kuantitas ==');
  const barisAwal = await page.locator('#tabel-trx tbody .trx-row').count();
  ok(barisAwal >= 3, 'form menyiapkan beberapa baris', String(barisAwal));
  await page.locator('[data-trx-tambah]').click();
  await page.waitForTimeout(150);
  ok(await page.locator('#tabel-trx tbody .trx-row').count() === barisAwal + 1,
    'tombol “Tambah baris” menambah baris', String(await page.locator('#tabel-trx tbody .trx-row').count()));
  const nomorBaru = await page.locator('#tabel-trx tbody .trx-row .kecil').first().innerText();
  ok(nomorBaru.trim() === '1', 'nomor baris dimulai dari 1', nomorBaru);

  // isi dua baris
  const baris = page.locator('#tabel-trx tbody .trx-row');
  await baris.nth(0).locator('[data-trx-item]').selectOption(String(idA));
  await baris.nth(0).locator('[data-trx-jumlah]').fill('5');
  await baris.nth(1).locator('[data-trx-item]').selectOption(String(idB));
  await baris.nth(1).locator('[data-trx-jumlah]').fill('2');
  await page.waitForTimeout(200);
  const total = (await page.locator('[data-trx-total]').innerText()).trim();
  ok(total === '7', 'total kuantitas terhitung otomatis (5 + 2 = 7)', total);

  // hapus satu baris kosong (baris terakhir)
  await baris.nth(3).locator('[data-trx-hapus]').click();
  await page.waitForTimeout(150);
  ok(await page.locator('#tabel-trx tbody .trx-row').count() === barisAwal,
    'tombol hapus baris mengurangi baris');

  console.log('\n== 3) Pilih tipe mengisi arah stok ==');
  const tipeMasuk = db.prepare("SELECT * FROM tipe_mutasi WHERE kode='pembelian'").get();
  await page.selectOption('#f-trx-tipe', String(tipeMasuk.id));
  await page.waitForTimeout(150);
  ok(await page.locator('[name="arah"]').inputValue() === 'masuk',
    'arah otomatis “masuk” mengikuti tipe Pembelian', await page.locator('[name="arah"]').inputValue());

  console.log('\n== 4) Simpan transaksi benar-benar mengubah stok ==');
  await page.fill('[name="keterangan"]', 'Pembelian UI');
  await page.fill('[name="ref"]', 'PO-UI-1');
  await page.fill('[name="tanggal"]', '2026-03-01');
  await page.locator('#form-trx .form-actions button.btn-primary').first().click();
  await page.waitForLoadState('networkidle');
  const flash = await page.locator('.flash').first().innerText().catch(() => '');
  ok(/disimpan/.test(flash || ''), 'pesan sukses simpan transaksi tampil', (flash || '').slice(0, 140));
  const trx = db.prepare('SELECT * FROM stok_transaksi ORDER BY id DESC LIMIT 1').get();
  ok(!!trx && /^TRX\//.test(trx.nomor), 'transaksi tersimpan dengan nomor otomatis', trx && trx.nomor);
  ok(stok(idA) === 25, 'stok Kabel UI 20 + 5 = 25', String(stok(idA)));
  ok(stok(idB) === 10, 'stok Konektor UI 8 + 2 = 10', String(stok(idB)));
  ok(db.prepare('SELECT COUNT(*) c FROM stok_mutasi WHERE transaksi_id=?').get(trx.id).c === 2,
    'dua baris mutasi stok tercatat');

  console.log('\n== 5) Daftar transaksi & halaman edit ==');
  const isi = await page.locator('.content').innerText();
  ok(new RegExp(trx.nomor.replace(/\//g, '\\/')).test(isi), 'nomor transaksi tampil di daftar');
  ok(/Pembelian UI/.test(isi), 'keterangan transaksi tampil');
  await page.locator(`a[href="/admin/master/mutasi-stok?edit=${trx.id}"], a[href$="edit=${trx.id}"]`).first().click();
  await page.waitForLoadState('networkidle');
  ok(/\/admin\/master\/mutasi-stok\?edit=/.test(page.url()), 'halaman edit transaksi dibuka', page.url());
  ok(new RegExp(`Edit ${trx.nomor}`).test(await page.locator('.content').innerText()), 'judul edit memuat nomor');
  ok(await page.locator('#form-trx [name="id"]').inputValue() === String(trx.id), 'form edit membawa id transaksi');
  ok(await page.locator('#tabel-trx tbody .trx-row').count() === 2, 'baris item lama termuat 2 baris');
  ok(/Jejak Mutasi Transaksi/.test(await page.locator('.content').innerText()), 'jejak mutasi transaksi tampil');

  console.log('\n== 6) Hapus transaksi dari daftar ==');
  await page.goto(BASE + '/admin/master/mutasi-stok');
  await page.waitForLoadState('networkidle');
  page.once('dialog', (d) => d.accept());
  await page.locator(`form[action$="/master/mutasi-stok/${trx.id}/hapus"] button[type="submit"]`).first().click();
  await page.waitForLoadState('networkidle');
  const flashHapus = await page.locator('.flash').first().innerText().catch(() => '');
  ok(/dihapus/.test(flashHapus || ''), 'pesan hapus transaksi tampil', (flashHapus || '').slice(0, 140));
  ok(stok(idA) === 20 && stok(idB) === 8, 'stok kedua barang kembali ke kondisi awal', `${stok(idA)}/${stok(idB)}`);
  ok(db.prepare('SELECT COUNT(*) c FROM stok_transaksi').get().c === 0, 'tidak ada transaksi tersisa');

  console.log('\n== 7) Mobile ==');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + '/admin/master/mutasi-stok');
  await page.waitForLoadState('networkidle');
  ok(await page.locator('#form-trx').isVisible(), 'form tetap tampil di mobile');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok(!overflow, 'tidak overflow di 390px', await page.evaluate(() => String(document.documentElement.scrollWidth)));
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/master-mutasi-stok-mobile.png', fullPage: true });

  const konsolSah = konsol.filter((t) => !/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|contoh\.id/i.test(String(t)));
  ok(konsolSah.length === 0, 'tidak ada error konsol', konsolSah.slice(0, 2).join(' | '));
  await browser.close();

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Uji perbaikan **“CSRF token tidak valid”** pada:
//   1. Daftar Layanan → tombol “Sinkron ke router” (dan Isolir/Aktifkan/Hapus per baris);
//   2. Impor ODC & ODP (Excel) → menu “Unggah Data” (multipart);
//   3. Impor Pelanggan Baru (Excel) → menu “Unggah Data” (multipart);
//   4. pemindaian semua halaman admin: setiap <form method="post"> harus membawa
//      `_csrf` (dan tidak ada form POST bersarang di dalam tabel).
//
// Semua lewat browser sungguhan (Playwright) supaya perilaku form & multipart
// sama seperti pengguna.
//
//   BC_DATA_DIR=…/.tcsrf TEST_BASE=http://127.0.0.1:9130 SHOT_DIR=/tmp/shots \
//     NODE_PATH=… node tests/csrf-form-uji.cjs
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9130';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const CSRF_MSG = /CSRF token tidak valid/i;

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);

  /* Data uji: pelanggan + layanan (agar tabel Daftar Layanan berisi baris). */
  const area = db.prepare('SELECT * FROM area ORDER BY id LIMIT 1').get()
    || (() => {
      const id = db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid;
      return { id, nama: 'Cikoneng', kode_area: 'CIKONENG' };
    })();
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const now = new Date().toISOString();
  const pelId = db.prepare(`INSERT INTO pelanggan (kode,nama,telepon,alamat,aktif,tanggal_daftar,created_at,area_id)
    VALUES ('CSRF-001','Pelanggan CSRF','081200040001','Jl CSRF 1',1,'2026-01-05',?,?)`).run(now, area.id).lastInsertRowid;
  const layId = db.prepare(`INSERT INTO layanan (kode,pelanggan_id,paket_id,status,tarif,tanggal_aktif,jatuh_tempo,
      pppoe_user,profile_router,area_id) VALUES ('ckn09001',?,?,'aktif',165000,'2026-01-05',10,'ckn09001','default',?)`)
    .run(pelId, paket.id, area.id).lastInsertRowid;
  ok(!!layId, 'data uji (pelanggan + layanan) siap');

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

  /* =============================================== 1) Sinkron ke router */
  console.log('\n== 1) Daftar Layanan — “Sinkron ke router” tidak lagi CSRF ==');
  await page.goto(BASE + '/admin/layanan?kata=ckn09001&berdasarkan=kode', { waitUntil: 'networkidle' });
  ok(await page.locator('#form-layanan').count() === 1, 'form pembungkus #form-layanan ada');
  const jumlahCsrf = await page.locator('#form-layanan input[name="_csrf"]').count();
  ok(jumlahCsrf === 1, 'hanya SATU input _csrf di form (tidak menumpuk dari form baris)', String(jumlahCsrf));

  const btnSinkron = page.locator('button[title="Sinkron ke router"]').first();
  ok(await btnSinkron.count() === 1, 'tombol “Sinkron ke router” ada di baris layanan');
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), btnSinkron.click()]);
  let hal = teks(await page.locator('body').innerText());
  ok(!CSRF_MSG.test(hal), 'tidak muncul “CSRF token tidak valid” saat Sinkron ke router', hal.slice(0, 160));
  ok(/Sinkron|sync|router/i.test(hal) || page.url().includes('/admin/layanan'), 'permintaan diproses (bukan 403)',
    page.url());
  const statusSinkron = await page.evaluate(() => document.body.innerHTML.includes('page-403') || document.title);
  ok(!/403/.test(String(statusSinkron)), 'halaman bukan 403', String(statusSinkron).slice(0, 80));
  await page.screenshot({ path: SHOT + '/csrf-sinkron-router.png', fullPage: false }).catch(() => {});

  /* Tombol per baris (Isolir) juga memakai form pembungkus + single_id. */
  console.log('\n== 2) Tombol baris (Isolir) memakai form pembungkus yang benar ==');
  await page.goto(BASE + '/admin/layanan?kata=ckn09001&berdasarkan=kode', { waitUntil: 'networkidle' });
  const btnPower = page.locator('button[title="Isolir layanan"]').first();
  ok(await btnPower.count() === 1, 'tombol Isolir baris tersedia');
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), btnPower.click()]);
  hal = teks(await page.locator('body').innerText());
  ok(!CSRF_MSG.test(hal), 'Isolir per baris tidak kena CSRF', hal.slice(0, 140));
  ok(/diisolir|Terisolir|isolir/i.test(hal), 'aksi isolir benar-benar dijalankan', hal.slice(0, 140));
  const setelah = db.prepare('SELECT status FROM layanan WHERE id=?').get(layId);
  ok(setelah.status === 'isolir', 'status layanan berubah menjadi isolir (aksi yang benar)', setelah.status);

  /* ==================================== 3) Unggah Impor Pelanggan (xlsx) */
  console.log('\n== 3) Impor Pelanggan Baru (Excel) — unggah tidak lagi CSRF ==');
  await page.goto(BASE + '/admin/pelanggan/impor', { waitUntil: 'networkidle' });
  ok(await page.locator('form[enctype="multipart/form-data"]').count() === 1, 'form unggah multipart ada');
  const tplRes = await page.request.get(BASE + '/admin/pelanggan/impor/template');
  const tplBuf = Buffer.from(await tplRes.body());
  ok(tplRes.status() === 200 && tplBuf.length > 3000, 'template Excel terunduh', String(tplBuf.length));

  /* Isi satu baris nyata. */
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(tplBuf);
  const ws = wb.getWorksheet('Pelanggan');
  const fields = [];
  ws.getRow(2).eachCell({ includeEmpty: false }, (cell, col) => { fields[col] = String(cell.value); });
  if (ws.rowCount >= 3) ws.spliceRows(3, ws.rowCount - 2);
  const dataBaris = {
    nama: 'Pelanggan Dari Excel CSRF', telepon: '081200040002', alamat: 'Jl Excel CSRF',
    area_id: area.nama, paket_id: paket.nama, jatuh_tempo: '10', aktif: '1', mt_action: ''
  };
  const nilai = [];
  for (let c = 1; c < fields.length; c++) nilai[c - 1] = dataBaris[fields[c]] == null ? '' : dataBaris[fields[c]];
  ws.addRow(nilai);
  const bufPel = await wb.xlsx.writeBuffer();

  await page.setInputFiles('form[enctype="multipart/form-data"] input[type="file"]',
    { name: 'impor-pelanggan.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: bufPel });
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('form[enctype="multipart/form-data"] button.btn-teal')]);
  hal = teks(await page.locator('body').innerText());
  ok(!CSRF_MSG.test(hal), 'ungGahan Excel pelanggan TIDAK kena “CSRF token tidak valid”', hal.slice(0, 160));
  ok(/Hasil Impor Pelanggan/i.test(hal), 'halaman hasil impor tampil', hal.slice(0, 100));
  ok(!!db.prepare("SELECT id FROM pelanggan WHERE nama='Pelanggan Dari Excel CSRF'").get(),
    'pelanggan dari Excel benar-benar tersimpan');
  await page.screenshot({ path: SHOT + '/csrf-impor-pelanggan.png', fullPage: false }).catch(() => {});

  /* ========================================= 4) Unggah Impor ODC & ODP */
  console.log('\n== 4) Impor ODC & ODP (Excel) — unggah tidak lagi CSRF ==');
  await page.goto(BASE + '/admin/odp/impor', { waitUntil: 'networkidle' });
  ok(await page.locator('form[enctype="multipart/form-data"]').count() === 1, 'form unggah ODC/ODP ada');
  const tOdc = await page.request.get(BASE + '/admin/odp/impor/template');
  const bufOdc = Buffer.from(await tOdc.body());
  ok(tOdc.status() === 200, 'template ODC/ODP terunduh', String(tOdc.status()));

  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(bufOdc);
  const wsO = wb2.getWorksheet('ODC');
  const fO = [];
  wsO.getRow(2).eachCell({ includeEmpty: false }, (cell, col) => { fO[col] = String(cell.value); });
  if (wsO.rowCount >= 3) wsO.spliceRows(3, wsO.rowCount - 2);
  const dOdc = { kode: 'ODC-CSRF-01', nama: 'ODC CSRF 01', area_id: area.nama, port_total: '8' };
  const vO = [];
  for (let c = 1; c < fO.length; c++) vO[c - 1] = dOdc[fO[c]] == null ? '' : dOdc[fO[c]];
  wsO.addRow(vO);
  const bufOdcIsi = await wb2.xlsx.writeBuffer();

  await page.setInputFiles('form[enctype="multipart/form-data"] input[type="file"]',
    { name: 'impor-odc.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: bufOdcIsi });
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('form[enctype="multipart/form-data"] button.btn-teal')]);
  hal = teks(await page.locator('body').innerText());
  ok(!CSRF_MSG.test(hal), 'unggahan Excel ODC/ODP TIDAK kena “CSRF token tidak valid”', hal.slice(0, 160));
  ok(/Hasil Impor ODC/i.test(hal), 'halaman hasil impor ODC/ODP tampil', hal.slice(0, 100));
  ok(!!db.prepare("SELECT id FROM odc WHERE kode='ODC-CSRF-01'").get(), 'ODC dari Excel tersimpan');
  await page.screenshot({ path: SHOT + '/csrf-impor-odc.png', fullPage: false }).catch(() => {});

  /* ================================== 5) Token ganda tetap diterima (regresi) */
  console.log('\n== 5) Token CSRF ganda / array tetap diterima server ==');
  const token = await page.evaluate(() => (document.querySelector('input[name="_csrf"]') || {}).value || '');
  ok(!!token, 'token CSRF halaman terbaca');
  const ganda = await page.request.post(BASE + '/admin/layanan/bulk', { form: { _csrf: token + ',' + token, action: 'sinkron-satu', ids: String(layId) } });
  ok(ganda.status() !== 403, 'token berkoma (duplikat) tidak ditolak 403', String(ganda.status()));

  console.log('\n== 6) Pindai semua halaman admin: form POST wajib punya _csrf ==');
  const halamanAdmin = [
    '/admin', '/admin/pelanggan', '/admin/pelanggan/baru', `/admin/pelanggan/${pelId}`,
    '/admin/layanan', `/admin/layanan/${layId}`, '/admin/tagihan', '/admin/billing',
    '/admin/keuangan', '/admin/tiket', '/admin/tiket/pasang-baru', '/admin/odp',
    '/admin/odp/impor', '/admin/pelanggan/impor', '/admin/penjualan', '/admin/penjualan/sales',
    '/admin/penjualan/fee', '/admin/inventaris', '/admin/inventaris/serial', '/admin/mikrotik',
    '/admin/olt', '/admin/fider', '/admin/area', '/admin/pengaturan', '/admin/situs',
    '/admin/integrasi', '/admin/integrasi/whatsapp/template', '/admin/integrasi/api',
    '/admin/master', '/admin/karyawan', '/admin/pengguna', '/admin/promo', '/admin/jadwal',
    '/admin/monitoring-server', '/admin/tiket/otomatis', '/admin/berhenti-langganan',
    '/admin/cepat', '/admin/isolir', '/admin/pengaturan/backup', '/admin/pendaftar'
  ];
  let totalForm = 0; const tanpaCsrf = []; const bersarang = [];
  for (const path of halamanAdmin) {
    const res = await page.request.get(BASE + path);
    if (res.status() !== 200) continue;
    const html = await res.text();
    /* Setiap <form method="post"> harus memuat _csrf sebelum </form>-nya. */
    const re = /<form\b[^>]*method="post"[^>]*>([\s\S]*?)<\/form>/gi;
    let m;
    while ((m = re.exec(html))) {
      totalForm += 1;
      const aksi = (/action="([^"]*)"/.exec(m[0]) || [])[1] || '';
      if (aksi.includes('logout')) continue;
      if (!/_csrf/.test(m[1])) tanpaCsrf.push(`${path} → ${aksi || '(action kosong)'}`);
    }
    /* Deteksi form POST bersarang dengan tumpukan tag (regex sederhana salah:
       dua form berurutan juga ikut cocok). */
    const tumpukan = [];
    const tagForm = /<(\/?)form\b([^>]*)>/gi;
    let t2;
    while ((t2 = tagForm.exec(html))) {
      if (!t2[1]) {
        tumpukan.push(/method\s*=\s*"?post/i.test(t2[2]));
        if (tumpukan.length > 1 && tumpukan[tumpukan.length - 1]) {
          bersarang.push(`${path} (form POST di dalam form)`);
        }
      } else {
        tumpukan.pop();
      }
    }
  }
  ok(totalForm > 60, 'banyak form POST diperiksa', String(totalForm));
  ok(tanpaCsrf.length === 0, 'semua form POST admin membawa _csrf', tanpaCsrf.slice(0, 5).join(' | '));
  ok(bersarang.length === 0, 'tidak ada form POST bersarang di halaman admin', bersarang.slice(0, 5).join(' | '));

  console.log('\n== 7) Tidak ada error konsol ==');
  ok(errs.length === 0, 'tidak ada page error / error konsol', errs.slice(0, 3).join(' | '));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Uji permintaan pemilik aplikasi:
//   **Template Pesan WhatsApp = hapus semua “template pesan”, “Otomatis Kirim”,
//   “Pengaturan Tujuan” — halaman tetap ada tapi kosong, lalu bisa dibuat
//   template / otomatis kirim / pengaturan tujuan BARU.**
//
// Yang diuji:
//   1. Tombol “Kosongkan semua data” menolak tanpa konfirmasi `HAPUS`.
//   2. Setelah dikosongkan: template, wa_otomatis, wa_tujuan = 0; ID grup WhatsApp
//      TETAP ada (hanya kolom tujuan dilepas); setelan lama wa.tpl/wa.tujuan/
//      wa.otomatis dibersihkan.
//   3. Halaman tetap terbuka & menampilkan keadaan kosong + form membuat data baru.
//   4. Membuat template baru, tujuan baru, dan aturan Otomatis Kirim baru dari
//      halaman itu benar-benar tersimpan & terpakai mesin notifikasi.
//   5. **Restart tidak mengembalikan data** (bootstrap/seed dilewati lewat
//      penanda `wa.data_kosong`) dan pesan otomatis tidak “hidup kembali”.
//   6. Tombol “Pulihkan data bawaan” mengisi kembali data bawaan tanpa menimpa
//      data buatan admin.
//
//   BC_DATA_DIR=…/.twk TEST_BASE=http://127.0.0.1:5611 SHOT_DIR=/tmp/shots \
//     NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     node tests/wa-kosongkan.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5611';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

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
    return { status: res.status, text: await res.text(), loc: decodeURIComponent(res.headers.get('location') || '') };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`, { readonly: false });
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));

  const jumlah = {
    tpl: () => db.prepare('SELECT COUNT(*) c FROM wa_template').get().c,
    ot: () => db.prepare('SELECT COUNT(*) c FROM wa_otomatis').get().c,
    tj: () => db.prepare('SELECT COUNT(*) c FROM wa_tujuan').get().c,
    grup: () => db.prepare('SELECT COUNT(*) c FROM wa_grup').get().c
  };
  const awal = { tpl: jumlah.tpl(), ot: jumlah.ot(), tj: jumlah.tj(), grup: jumlah.grup() };
  ok(awal.tpl > 10 && awal.ot > 10 && awal.tj >= 5, 'data awal terisi (template/otomatis/tujuan)',
    `${awal.tpl}/${awal.ot}/${awal.tj}`);
  const grupIds = db.prepare('SELECT id, id_grup FROM wa_grup ORDER BY id').all();
  const grupTerisi = grupIds.filter(g => String(g.id_grup || '').trim()).length;

  /* ============================================ 1. halaman & pengamanan */
  console.log('\n== 1) Halaman Template Pesan & pengamanan tombol kosongkan ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  ok(r.status === 200, 'halaman Template Pesan terbuka', String(r.status));
  ok(/id="data-wa"/.test(r.text), 'kartu “Data Template Pesan WhatsApp” ada');
  ok(/id="form-kosongkan-wa"/.test(r.text), 'form “Kosongkan semua data” ada');
  ok(/name="konfirmasi"/.test(r.text), 'kolom konfirmasi HAPUS ada');
  ok(/id="form-pulihkan-wa"/.test(r.text), 'tombol “Pulihkan data bawaan” ada');
  ok(new RegExp(`id="tpl-baru"`).test(r.text), 'form “Tambah template pesan baru” tersedia di halaman');
  ok(/id="otomatis-baru"/.test(r.text), 'form “Tambah aturan Otomatis Kirim baru” tersedia di halaman');
  ok(/id="form-tujuan"/.test(r.text), 'form Tambah/Edit Tujuan tersedia di halaman');

  // Konfirmasi salah → tidak ada yang dihapus.
  r = await c.post('/admin/integrasi/whatsapp/template/kosongkan', { _csrf: tok, konfirmasi: 'salah' });
  ok(r.status === 302, 'POST kosongkan tanpa “HAPUS” dijawab redirect', String(r.status));
  ok(/err=/.test(r.loc), 'ada pesan galat konfirmasi', r.loc);
  ok(jumlah.tpl() === awal.tpl && jumlah.ot() === awal.ot && jumlah.tj() === awal.tj,
    'tanpa konfirmasi HAPUS tidak ada data yang terhapus');

  /* ================================================= 2. kosongkan semua */
  console.log('\n== 2) Kosongkan semua data ==');
  r = await c.post('/admin/integrasi/whatsapp/template/kosongkan', { _csrf: tok, konfirmasi: 'HAPUS' });
  ok(r.status === 302 && /ok=/.test(r.loc), 'kosongkan dijawab redirect sukses', r.loc);
  ok(jumlah.tpl() === 0, 'SEMUA template pesan terhapus', String(jumlah.tpl()));
  ok(jumlah.ot() === 0, 'SEMUA aturan Otomatis Kirim terhapus', String(jumlah.ot()));
  ok(jumlah.tj() === 0, 'SEMUA tujuan grup terhapus', String(jumlah.tj()));
  ok(jumlah.grup() === awal.grup, 'ID grup WhatsApp TETAP ada (tidak ikut dihapus)', String(jumlah.grup()));
  ok(db.prepare("SELECT COUNT(*) c FROM wa_grup WHERE TRIM(COALESCE(tujuan,'')) <> ''").get().c === 0,
    'tujuan pada grup dikosongkan (tidak menunjuk kode yang hilang)');
  ok(db.prepare("SELECT COUNT(*) c FROM settings WHERE key LIKE 'wa.tpl.%' OR key LIKE 'wa.tujuan.%' OR key LIKE 'wa.otomatis.%'").get().c === 0,
    'setelan pemetaan wa.tpl/wa.tujuan/wa.otomatis dibersihkan');
  ok(db.prepare("SELECT value FROM settings WHERE key='wa.data_kosong'").get().value === '1',
    'penanda wa.data_kosong diisi (agar seed tidak mengembalikan data)');
  const log = db.prepare("SELECT * FROM log_aktivitas WHERE aksi LIKE '%kosongkan data template%' ORDER BY id DESC LIMIT 1").get();
  ok(!!log, 'aksi kosongkan tercatat di log aktivitas', log && log.detail);
  const logInt = db.prepare("SELECT COUNT(*) c FROM log_integrasi").get().c; // hanya memastikan tidak error
  ok(logInt >= 0, 'log integrasi tetap dapat dibaca');

  /* ==================================== 3. halaman kosong tapi berfungsi */
  console.log('\n== 3) Halaman tetap ada, tampil kosong, siap diisi ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  const hal = r.text;
  ok(r.status === 200, 'halaman Template Pesan tetap 200 setelah dikosongkan', String(r.status));
  ok(/data dikosongkan/.test(teks(hal)), 'status “data dikosongkan” tampil');
  ok(/Belum ada template pesan/.test(teks(hal)), 'keadaan kosong template dijelaskan');
  ok(/id="editor-kosong"/.test(hal), 'kartu editor menampilkan penjelasan (bukan form kosong)');
  ok(/Belum ada aturan Otomatis Kirim/.test(teks(hal)), 'keadaan kosong Otomatis Kirim dijelaskan');
  ok(/id="tabel-otomatis" hidden/.test(hal), 'tabel Otomatis Kirim disembunyikan saat kosong');
  ok(/Belum ada tujuan grup/.test(teks(hal)), 'keadaan kosong tujuan grup dijelaskan');
  ok(/id="tabel-tujuan" hidden/.test(hal), 'tabel tujuan disembunyikan saat kosong');
  ok(/belum ada tujuan/i.test(teks(hal)), 'pilihan tujuan aman saat tidak ada tujuan');

  r = await c.req('/admin/master/otomatis-kirim');
  ok(r.status === 200 && /Belum ada aturan Otomatis Kirim/.test(teks(r.text)),
    'Master Data → Otomatis Kirim juga kosong & tetap terbuka', String(r.status));

  // Mesin notifikasi: tidak ada aturan yang dianggap aktif.
  const notif = require('../src/lib/notif.js');
  ok(notif.aktif('tagihan_baru') === false, 'notif.aktif() tidak mengaktifkan kejadian tanpa aturan (tagihan_baru)');
  ok(notif.aktif('pendaftar_baru_grup') === false, 'notif.aktif() menolak setelan lama (pendaftar_baru_grup)');
  ok(notif.tplUntuk('tagihan_baru', 'tagihan_baru') === 'tagihan_baru', 'notif.tplUntuk() memakai cadangan kode, bukan setelan lama');
  const isi = notif.isiPesan('tagihan_baru', {}, '');
  ok(isi.ok === false && /belum ada/i.test(isi.message), 'pengiriman dijawab jujur “template belum ada”', isi.message);

  /* =========================================== 4. buat data baru (browser) */
  console.log('\n== 4) Membuat template baru lewat browser ==');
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
  await page.goto(BASE + '/admin/integrasi/whatsapp/template', { waitUntil: 'networkidle' });
  ok(await page.locator('#form-kosongkan-wa').isVisible(), 'form kosongkan terlihat di browser');
  ok(await page.locator('#tpl-kosong').isVisible(), 'penjelasan template kosong terlihat');
  ok(await page.locator('#tpl-baru').evaluate((el) => el.open), 'form tambah template terbuka otomatis saat kosong');
  ok(await page.locator('#otomatis-baru').evaluate((el) => el.open), 'form tambah aturan otomatis terbuka otomatis saat kosong');

  // Konfirmasi kosong → HTML5 required menahan submit.
  await page.reload({ waitUntil: 'networkidle' });
  await page.click('#btn-kosongkan-wa');
  await page.waitForTimeout(400);
  ok(page.url().includes('/template'), 'klik kosongkan tanpa mengetik HAPUS tidak mengirim apa pun (required)');

  // Isi form tambah template baru.
  await page.fill('#tpl-baru input[name="kode"]', 'uji_tagihan_baru');
  await page.fill('#tpl-baru input[name="nama"]', 'Uji Tagihan Baru');
  await page.fill('#tpl-baru textarea[name="isi"]', 'Halo {nama}, tagihan {periode} sebesar Rp {nominal}.');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), page.click('#tpl-baru button[type="submit"]')]);
  const tplBaru = db.prepare("SELECT * FROM wa_template WHERE kode='uji_tagihan_baru'").get();
  ok(!!tplBaru, 'template baru tersimpan dari browser', tplBaru && tplBaru.nama);
  ok(/Uji Tagihan Baru/.test(teks(await page.content())), 'template baru langsung tampil di daftar');
  ok(await page.locator('#f-isi').inputValue() === 'Halo {nama}, tagihan {periode} sebesar Rp {nominal}.',
    'editor template baru terbuka dengan isi tersimpan');
  await page.screenshot({ path: `${SHOT}/wa-kosongkan-template-baru.png`, fullPage: true }).catch(() => {});
  await browser.close();
  ok(errs.length === 0, 'tidak ada error konsol di halaman Template Pesan', errs.slice(0, 3).join(' | '));

  /* ============================== 5. tujuan baru + aturan otomatis baru */
  console.log('\n== 5) Tujuan baru & aturan Otomatis Kirim baru ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/tujuan', { _csrf: tok, kode: 'uji-gangguan', nama: 'Uji Gangguan', aktif: '1', keterangan: 'uji' });
  ok(r.status === 302 && /ok=/.test(r.loc), 'tujuan baru disimpan', r.loc);
  const tj = db.prepare("SELECT * FROM wa_tujuan WHERE kode='uji-gangguan'").get();
  ok(!!tj && Number(tj.bawaan) === 0, 'baris wa_tujuan baru ada (bukan bawaan)', tj && tj.nama);

  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  ok(new RegExp('name="kode" value="uji-gangguan"|uji-gangguan').test(r.text), 'tujuan baru muncul di halaman');
  r = await c.post('/admin/integrasi/whatsapp/template/otomatis/tambah', {
    _csrf: tok, kode: 'uji_otomatis', nama: 'Uji Otomatis', pemicu: 'tagihan_baru',
    sasaran: 'pelanggan', tujuan: 'uji-gangguan', template: 'uji_tagihan_baru', aktif: '1'
  });
  ok(r.status === 302 && /ok=/.test(r.loc), 'aturan Otomatis Kirim baru disimpan', r.loc);
  const ot = db.prepare("SELECT * FROM wa_otomatis WHERE kode='uji_otomatis'").get();
  ok(!!ot && Number(ot.aktif) === 1 && ot.template === 'uji_tagihan_baru', 'aturan baru aktif dengan template baru',
    ot && `${ot.aktif}/${ot.template}`);
  ok(notif.aktif('uji_otomatis') === true, 'notif.aktif() mengenali aturan baru');
  ok(notif.tplUntuk('uji_otomatis', '') === 'uji_tagihan_baru', 'notif.tplUntuk() memakai template aturan baru');
  ok(notif.tujuanUntuk('uji_otomatis', 'semua') === 'uji-gangguan', 'notif.tujuanUntuk() memakai tujuan baru');
  const isiBaru = notif.isiPesan('uji_tagihan_baru', {}, '');
  ok(isiBaru.ok === true && /Halo/.test(isiBaru.isi), 'template baru benar-benar bisa dirender jadi pesan', isiBaru.message || '');

  // Aturan ganda ditolak dengan pesan jelas.
  r = await c.post('/admin/integrasi/whatsapp/template/otomatis/tambah', {
    _csrf: tok, kode: 'uji_otomatis', nama: 'Uji Dobel', pemicu: 'tagihan_baru', sasaran: 'grup', template: 'uji_tagihan_baru'
  });
  ok(/err=/.test(r.loc), 'aturan dengan kode yang sama ditolak', r.loc);

  /* ============================ 6. “restart” tidak mengembalikan data lama */
  console.log('\n== 6) Restart (bootstrap ulang) tidak menghidupkan data lama ==');
  delete require.cache[require.resolve('../src/db.js')];
  const dbm = require('../src/db.js');
  dbm.bootstrap();
  ok(jumlah.tpl() === 1, 'setelah bootstrap ulang template tetap 1 (hanya buatan admin)', String(jumlah.tpl()));
  ok(jumlah.ot() === 1, 'aturan Otomatis Kirim tetap 1', String(jumlah.ot()));
  ok(jumlah.tj() === 1, 'tujuan grup tetap 1', String(jumlah.tj()));
  ok(db.prepare("SELECT COUNT(*) c FROM wa_template WHERE kode='tagihan_baru'").get().c === 0,
    'template bawaan TIDAK muncul kembali');
  ok(notif.aktif('pendaftar_baru_grup') === false,
    'setelan lama yang di-seed ulang DEFAULT_SETTINGS tidak mengaktifkan pengiriman');

  /* ========================================= 7. pulihkan data bawaan */
  console.log('\n== 7) Pulihkan data bawaan ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/template/pulihkan', { _csrf: tok });
  ok(r.status === 302 && /ok=/.test(r.loc), 'pulihkan dijawab redirect sukses', r.loc);
  const setelah = { tpl: jumlah.tpl(), ot: jumlah.ot(), tj: jumlah.tj() };
  ok(setelah.tpl > 10 && setelah.ot > 10 && setelah.tj >= 5, 'data bawaan kembali terisi',
    `${setelah.tpl}/${setelah.ot}/${setelah.tj}`);
  ok(db.prepare("SELECT COUNT(*) c FROM wa_template WHERE kode='tagihan_baru'").get().c === 1,
    'template bawaan “tagihan_baru” kembali');
  const ujiTpl = db.prepare("SELECT * FROM wa_template WHERE kode='uji_tagihan_baru'").get();
  ok(!!ujiTpl && /Halo/.test(ujiTpl.isi), 'template buatan admin TIDAK ditimpa saat pulihkan');
  ok(db.prepare("SELECT COUNT(*) c FROM wa_tujuan WHERE kode='uji-gangguan'").get().c === 1,
    'tujuan buatan admin tetap ada');
  ok(!db.prepare("SELECT 1 FROM settings WHERE key='wa.data_kosong'").get(), 'penanda wa.data_kosong dihapus');

  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(r.status === 200 && /data aktif/.test(teks(r.text)), 'kartu data kembali “data aktif”', String(r.status));

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

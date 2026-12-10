// Uji aturan **“Tanggal Isolir untuk pelanggan baru = bulan berikutnya”**:
//   pasang baru 16 November dengan Tanggal Isolir 16 → jadwal isolir **16 Desember**.
//   PENGECUALIAN: bila “Buat Tagihan Saat Simpan” dicentang, jadwal memakai aturan
//   lama (bulan berjalan) karena tagihan periode sekarang sudah dibuat.
//
// Yang diuji:
//   1. `isolir.tanggalIsolirLayanan()` menghormati `layanan.isolir_mulai`;
//   2. pelanggan baru dari form → `layanan.isolir_mulai` = bulan berikutnya &
//      tanggal isolir yang dihitung = 16 Desember (bukan 16 November);
//   3. pengecualian “Buat Tagihan Saat Simpan” → bulan berjalan;
//   4. kandidat isolir & penjadwal memakai tanggal yang sama (bulan berikutnya);
//   5. invoice admin/publik & `{isolir}` menampilkan tanggal yang sama;
//   6. UI: simulasi di form pelanggan baru menampilkan bulan berikutnya dan
//      pratinjau 12 bulan dimulai dari bulan itu; centang “Buat Tagihan Saat
//      Simpan” mengubahnya kembali ke bulan berjalan.
//
//   BC_DATA_DIR=…/.tib TZ=Asia/Jakarta TEST_BASE=http://127.0.0.1:9270 \
//     SHOT_DIR=/tmp/shots NODE_PATH=… node tests/isolir-bulan-berikut.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9270';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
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

/** 'YYYY-MM' + 1 bulan. */
function bulanBerikut(per) {
  let [th, bl] = String(per).split('-').map(Number);
  th += Math.floor(bl / 12);
  bl = (bl % 12) + 1;
  return `${th}-${String(bl).padStart(2, '0')}`;
}
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const NAMA_BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
  'September', 'Oktober', 'November', 'Desember'];

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const iso = require('../src/lib/isolir');
  const c = client();

  /* ---------------------------------------------------- 1) aturan murni */
  console.log('\n== 1) Aturan: isolir_mulai menahan tagihan bulan berjalan ==');
  const l = { isolir_tanggal: 16, maks_hari_isolir: 0, isolir_mulai: '2026-12', auto_isolir: 1 };
  ok(iso.tanggalIsolirLayanan({ isolir_tanggal: 16 }, '2026-11-16') === '2026-11-16',
    'tanpa isolir_mulai → tetap bulan berjalan (perilaku lama)', iso.tanggalIsolirLayanan({ isolir_tanggal: 16 }, '2026-11-16'));
  ok(iso.tanggalIsolirLayanan(l, '2026-11-16') === '2026-12-16',
    'dengan isolir_mulai 2026-12 → jatuh tempo 16 Nov diisolir 16 Desember',
    iso.tanggalIsolirLayanan(l, '2026-11-16'));
  ok(iso.tanggalIsolirLayanan(l, '2026-12-16') === '2026-12-16', 'invoice Desember → 16 Desember');
  ok(iso.tanggalIsolirLayanan(l, '2027-01-16') === '2027-01-16', 'bulan berikutnya kembali normal (16 Januari)',
    iso.tanggalIsolirLayanan(l, '2027-01-16'));
  ok(iso.tanggalIsolirLayanan({ ...l, isolir_tanggal: 31, isolir_mulai: '2027-02' }, '2027-01-31') === '2027-02-28',
    'bulan berikutnya tetap memakai aturan bulan pendek (31 → 28 Feb)',
    iso.tanggalIsolirLayanan({ ...l, isolir_tanggal: 31, isolir_mulai: '2027-02' }, '2027-01-31'));
  ok(iso.bulanBerikut('2026-11') === '2026-12' && iso.bulanBerikut('2026-12') === '2027-01',
    'bulanBerikut() melewati pergantian tahun');
  ok(/mulai Desember 2026/.test(iso.dasarIsolir(l)), 'keterangan dasar menyebut bulan mulai',
    iso.dasarIsolir(l));
  const jadwal = iso.jadwalBulanan(l, { mulai: '2026-11', bulan: 3 });
  ok(jadwal[0].tanggal === '2026-12-16', 'pratinjau jadwal mulai dari bulan isolir pertama', jadwal[0].tanggal);

  /* ------------------------------------------------- 2) form pelanggan baru */
  console.log('\n== 2) Pelanggan baru dari FORM → isolir bulan berikutnya ==');
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  ok(!!paket, 'paket tersedia untuk uji', paket && paket.nama);

  const perPasang = '2026-11';
  const tglPasang = '2026-11-16';
  const hasil = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Bulan Berikut', telepon: '081200060001', alamat: 'Jl Isolir Depan',
    paket_id: String(paket.id), tarif: '165000', jatuh_tempo: '16', tanggal_daftar: tglPasang,
    tanggal_aktif: tglPasang, aktif: '1', auto_isolir: '1', maks_hari_isolir: '0',
    isolir_tanggal: '16', aksi_isolir: 'change-profile', kode_unik_aktif: '0', kirim_tagihan: '0'
  });
  ok(hasil.status === 302, 'pelanggan baru tersimpan', String(hasil.status));
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Bulan Berikut'").get();
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel.id);
  ok(!!pel && !!lay, 'pelanggan & layanan terbentuk', `${pel && pel.id}/${lay && lay.id}`);
  ok(String(lay.isolir_mulai) === '2026-12', 'layanan.isolir_mulai = 2026-12 (bulan berikutnya)', String(lay.isolir_mulai));
  ok(Number(lay.isolir_tanggal) === 16, 'tanggal isolir tetap 16', String(lay.isolir_tanggal));
  ok(iso.tanggalIsolirLayanan(lay, tglPasang) === '2026-12-16',
    'jatuh tempo 16 Nov 2026 → isolir 16 Desember 2026', iso.tanggalIsolirLayanan(lay, tglPasang));

  /* Kandidat isolir memakai tanggal yang sama (satu sumber aturan). */
  db.prepare(`INSERT INTO tagihan (nomor, layanan_id, pelanggan_id, periode, jumlah, pajak, biaya_admin,
      kode_unik, total, dibayar, status, jatuh_tempo, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('INV/IZ/001', lay.id, pel.id, perPasang, 165000, 0, 0, 0, 165000, 0, 'belum', tglPasang, new Date().toISOString());
  const kand = iso.kandidat({ termasukNonaktif: true }).find(x => x.id === lay.id);
  ok(!!kand, 'layanan masuk kandidat isolir', JSON.stringify(kand && kand.tanggal_isolir));
  ok(kand && kand.tanggal_isolir === '2026-12-16', 'kandidat memakai 16 Desember (bukan 16 November)',
    kand && kand.tanggal_isolir);
  ok(kand && /mulai Desember 2026/.test(kand.dasar_isolir || ''), 'keterangan kandidat menyebut bulan mulai',
    kand && kand.dasar_isolir);

  /* Detail pelanggan & invoice menampilkan tanggal yang sama. */
  r = await c.req(`/admin/pelanggan/${pel.id}`);
  ok(/mulai Desember 2026/.test(teks(r.text)), 'detail pelanggan menyebut “mulai Desember 2026”');
  const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? ORDER BY id DESC LIMIT 1').get(lay.id);
  r = await c.req(`/admin/tagihan/${tag.id}`);
  ok(/16 Des(?:ember)? 2026/.test(teks(r.text)), 'detail invoice menampilkan tanggal isolir 16 Desember 2026',
    (/Tanggal isolir[^|]{0,40}/.exec(teks(r.text)) || [])[0] || '');
  r = await c.req(`/invoice/${encodeURIComponent(tag.nomor)}`);
  ok(/16 Des(?:ember)? 2026/.test(teks(r.text)), 'invoice publik juga 16 Desember 2026');

  /* Variabel WhatsApp {isolir} memakai fungsi yang sama. */
  const notif = require('../src/lib/notif');
  const v = notif.variabel({ pelanggan: pel, layanan: lay, tagihan: tag });
  ok(/16 Desember 2026/.test(v.isolir), 'variabel {isolir} = 16 Desember 2026', v.isolir);
  ok(v.isolir === v.isoldate, 'nama lama {isoldate} tetap sama nilainya');

  /* ------------------------------------------------------- 3) pengecualian */
  console.log('\n== 3) PENGECUALIAN: “Buat Tagihan Saat Simpan” dicentang ==');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);
  const hasil2 = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Tagihan Saat Simpan', telepon: '081200060002', alamat: 'Jl Tagihan',
    paket_id: String(paket.id), tarif: '165000', jatuh_tempo: '16', tanggal_daftar: tglPasang,
    tanggal_aktif: tglPasang, aktif: '1', auto_isolir: '1', maks_hari_isolir: '0',
    isolir_tanggal: '16', aksi_isolir: 'change-profile', kode_unik_aktif: '0',
    buat_tagihan_saat_simpan: '1'
  });
  ok(hasil2.status === 302, 'pelanggan dengan tagihan saat simpan tersimpan', String(hasil2.status));
  const pel2 = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Tagihan Saat Simpan'").get();
  const lay2 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel2.id);
  ok(String(lay2.isolir_mulai) === '', 'isolir_mulai KOSONG (aturan lama / bulan berjalan)', `“${lay2.isolir_mulai}”`);
  ok(iso.tanggalIsolirLayanan(lay2, tglPasang) === '2026-11-16',
    'jatuh tempo 16 Nov → isolir 16 November (bulan berjalan)', iso.tanggalIsolirLayanan(lay2, tglPasang));
  const tag2 = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? AND status IN (\'belum\',\'sebagian\')').get(lay2.id);
  ok(!!tag2, 'invoice periode berjalan ikut dibuat saat menyimpan');

  /* ------------------------------------------------ 4) isolir_tanggal = 0 */
  console.log('\n== 4) Tanggal Isolir 0 (mode Maks. Hari) tidak terpengaruh ==');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Maks Hari', telepon: '081200060003', alamat: 'Jl Maks',
    paket_id: String(paket.id), tarif: '165000', jatuh_tempo: '16', tanggal_daftar: tglPasang,
    aktif: '1', auto_isolir: '1', maks_hari_isolir: '5', isolir_tanggal: '0',
    aksi_isolir: 'change-profile', kode_unik_aktif: '0', kirim_tagihan: '0'
  });
  const pel3 = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Maks Hari'").get();
  const lay3 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel3.id);
  ok(String(lay3.isolir_mulai) === '', 'mode maks hari tidak memakai isolir_mulai');
  ok(iso.tanggalIsolirLayanan(lay3, tglPasang) === '2026-11-21',
    'jatuh tempo + 5 hari tetap 21 November', iso.tanggalIsolirLayanan(lay3, tglPasang));

  /* --------------------------------------------------------------- 5) UI */
  console.log('\n== 5) UI form Pelanggan Baru (simulasi & pratinjau) ==');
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

  await page.fill('#f-tanggal_daftar', '2026-11-16');
  await page.fill('#f-jatuh_tempo', '16');
  await page.fill('#f-isolir_tanggal', '16');
  await page.waitForTimeout(350);
  const teksSim = teks(await page.locator('#isolir-simulasi').innerText());
  ok(/16 Desember 2026/.test(teksSim), 'simulasi menampilkan isolir 16 Desember 2026', teksSim.slice(0, 140));
  ok(/mulai Desember 2026/.test(teksSim), 'dasar simulasi menyebut “mulai Desember 2026”', teksSim.slice(0, 160));
  /* Jatuh tempo tagihan pertama memang 16 November (itu tanggal invoice);
     yang tidak boleh November adalah **tanggal isolir**. */
  const nilaiIsolir = teks(await page.locator('#sim-isolir').innerText());
  ok(/16 Desember 2026/.test(nilaiIsolir), 'tanggal isolir simulasi = 16 Desember 2026', nilaiIsolir);
  ok(!/November/.test(nilaiIsolir), 'tanggal isolir simulasi bukan November', nilaiIsolir);

  const chip = await page.evaluate(() => {
    const el = document.querySelector('.jadwal-chip');
    if (!el) return null;
    return {
      bulan: (el.querySelector('.jc-bulan') || {}).textContent || '',
      tgl: (el.querySelector('.jc-tgl') || {}).textContent || '',
      jumlah: document.querySelectorAll('.jadwal-chip').length
    };
  });
  ok(chip && chip.bulan === 'Des 2026' && chip.tgl === '16',
    'pratinjau 12 bulan dimulai dari Desember 2026 (16)', JSON.stringify(chip));
  ok(chip && chip.jumlah === 12, 'tetap 12 chip bulan', String(chip && chip.jumlah));
  ok((await page.inputValue('#f-isolir_tanggal')) === '16', 'nilai yang dikirim tetap 16 (bukan diubah)');
  await page.screenshot({ path: SHOT + '/isolir-bulan-berikut.png', fullPage: false }).catch(() => {});

  /* Centang “Buat Tagihan Saat Simpan” → kembali ke bulan berjalan. */
  await page.check('input[name="buat_tagihan_saat_simpan"]');
  await page.waitForTimeout(350);
  const teksCek = teks(await page.locator('#isolir-simulasi').innerText());
  ok(/16 November 2026/.test(teksCek), 'centang “Buat Tagihan Saat Simpan” → isolir 16 November 2026',
    teksCek.slice(0, 140));
  const chip2 = await page.evaluate(() => {
    const el = document.querySelector('.jadwal-chip');
    return el ? (el.querySelector('.jc-bulan') || {}).textContent : '';
  });
  ok(/Nov 2026/.test(String(chip2)), 'pratinjau kembali dimulai November 2026', String(chip2));

  /* Lepas centang → kembali bulan berikutnya. */
  await page.uncheck('input[name="buat_tagihan_saat_simpan"]');
  await page.waitForTimeout(300);
  const teksLepas = teks(await page.locator('#isolir-simulasi').innerText());
  ok(/16 Desember 2026/.test(teksLepas), 'lepas centang → kembali 16 Desember 2026', teksLepas.slice(0, 140));

  /* Bulan pendek: tanggal isolir 31 & daftar 31 Jan → isolir 28 Februari. */
  await page.fill('#f-tanggal_daftar', '2027-01-31');
  await page.fill('#f-jatuh_tempo', '31');
  await page.fill('#f-isolir_tanggal', '31');
  await page.waitForTimeout(300);
  const teksPendek = teks(await page.locator('#isolir-simulasi').innerText());
  ok(/28 Februari 2027/.test(teksPendek), 'daftar 31 Jan & isolir 31 → 28 Februari 2027 (bulan pendek)',
    teksPendek.slice(0, 140));

  await ctx.close();
  const m = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await m.newPage();
  await mp.goto(BASE + '/login');
  await mp.fill('input[name="username"]', 'admin');
  await mp.fill('input[name="password"]', 'admin123');
  await Promise.all([mp.waitForNavigation(), mp.click('button[type="submit"]')]);
  await mp.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  await mp.fill('#f-tanggal_daftar', '2026-11-16');
  await mp.fill('#f-isolir_tanggal', '16');
  await mp.waitForTimeout(350);
  ok(/16 Desember 2026/.test(teks(await mp.locator('#isolir-simulasi').innerText())), 'simulasi benar di mobile');
  const lebar = await mp.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  ok(lebar.doc <= lebar.win + 2, 'tidak ada overflow horizontal di 390px', JSON.stringify(lebar));
  await mp.screenshot({ path: SHOT + '/isolir-bulan-berikut-mobile.png', fullPage: false }).catch(() => {});
  await m.close();

  console.log('\n== 6) Tanpa error konsol ==');
  ok(errs.length === 0, 'tidak ada page error / error konsol', errs.slice(0, 3).join(' | '));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

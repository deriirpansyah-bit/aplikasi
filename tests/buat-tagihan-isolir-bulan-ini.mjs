// Uji aturan **“Buat Tagihan Saat Simpan” = satu-satunya pemicu invoice pertama**
// (permintaan pemilik aplikasi):
//
//   DICENTANG/aktif  → invoice **bulan berjalan** dibuat saat menyimpan DAN jadwal
//                      isolir bulan berjalan aktif (pasang 16 Nov + Tanggal Isolir
//                      16 → invoice 16 Nov & isolir 16 Nov bila belum lunas).
//   TIDAK dicentang  → TIDAK ada invoice dan TIDAK ada isolir di bulan berjalan;
//                      invoice & isolir pertama jatuh di **bulan berikutnya**.
//
// Regresi penting yang ikut diuji: “Kirim Tagihan = Ya” **tidak lagi** membuat
// invoice sendiri (dulu ia ikut membuat invoice sehingga pelanggan yang tidak
// dicentang tetap ditagih & terisolir di bulan berjalan).
//
//   BC_DATA_DIR=…/.vbt TZ=Asia/Jakarta TEST_BASE=http://127.0.0.1:9301 \
//     SHOT_DIR=/tmp/shots NODE_PATH=… node tests/buat-tagihan-isolir-bulan-ini.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9301';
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
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };
const NAMA_BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
  'September', 'Oktober', 'November', 'Desember'];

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
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const iso = require('../src/lib/isolir');
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  ok(!!paket, 'paket uji tersedia', paket && paket.nama);

  /* Tanggal TIDAK boleh di-hardcode: uji ini dulu memakai “November 2026” sebagai
     bulan berjalan sehingga gagal setiap kali dijalankan di bulan lain.
     Sekarang: pasang pada HARI INI (zona aplikasi) dengan Tanggal Isolir = tanggal
     hari ini, jadi “bulan berjalan” selalu sama dengan bulan nyata. */
  const waktuLib = require('../src/lib/waktu');
  const hariIni = waktuLib.hariIni();               // YYYY-MM-DD zona aplikasi
  const [thn, bln, tglHari] = hariIni.split('-');
  const periode = `${thn}-${bln}`;
  const bulanDepan = iso.bulanBerikut(periode);
  const labelBulanDepanBelum = `${Number(tglHari)} ${NAMA_BULAN[Number(bulanDepan.slice(5, 7)) - 1]} ${bulanDepan.slice(0, 4)}`;
  const tglPasang = hariIni;
  const tanggalIsolirBulanIni = hariIni;           // isolir = tanggal hari ini
  const tglIsolir = String(Number(tglHari));
  const dasar = {
    paket_id: String(paket.id), tarif: '165000', jatuh_tempo: String(Number(tglHari)),
    tanggal_daftar: tglPasang, tanggal_aktif: tglPasang, aktif: '1',
    auto_isolir: '1', maks_hari_isolir: '0', isolir_tanggal: tglIsolir,
    aksi_isolir: 'change-profile', kode_unik_aktif: '0'
  };

  /* ============================================================ 1) DICENTANG */
  console.log('\n== 1) DICENTANG → invoice bulan berjalan + isolir bulan ini ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    ...dasar, _csrf: tok, nama: 'Pelanggan Dicentang', telepon: '081200070001', alamat: 'Jl Centang',
    buat_tagihan_saat_simpan: '1', kirim_tagihan: '0'
  });
  ok(r.status === 302, 'pelanggan tersimpan', String(r.status));
  const pesan1 = loc(r);
  ok(/Invoice/.test(pesan1), 'pesan flash menyebut invoice dibuat', pesan1.slice(0, 180));
  const pel1 = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Dicentang'").get();
  const lay1 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel1.id);
  const tag1 = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? AND periode=?').get(lay1.id, periode);
  ok(!!tag1, `invoice periode BERJALAN (${periode}) dibuat`, JSON.stringify(tag1 && { n: tag1.nomor, t: tag1.total }));
  ok(tag1 && Number(tag1.total) > 0, 'invoice punya total > 0', String(tag1 && tag1.total));
  ok(String(lay1.isolir_mulai) === '', 'isolir_mulai kosong = jadwal bulan berjalan aktif', `“${lay1.isolir_mulai}”`);
  ok(iso.tanggalIsolirLayanan(lay1, tglPasang) === tanggalIsolirBulanIni,
    `tanggal isolir = ${tanggalIsolirBulanIni} (bulan berjalan)`, iso.tanggalIsolirLayanan(lay1, tglPasang));
  const kand1 = iso.kandidat({ termasukNonaktif: true }).find(x => x.id === lay1.id);
  ok(!!kand1, 'layanan masuk kandidat isolir', JSON.stringify(kand1 && kand1.tanggal_isolir));
  ok(kand1 && kand1.tanggal_isolir === tanggalIsolirBulanIni,
    `kandidat isolir memakai ${tanggalIsolirBulanIni}`, kand1 && kand1.tanggal_isolir);
  ok(kand1 && kand1.siap === true, 'layanan SIAP diisolir pada tanggal isolir bulan berjalan',
    JSON.stringify(kand1 && { lewat: kand1.lewat, tiba: kand1.tiba, siap: kand1.siap }));
  ok(/jadwal isolir bulan berjalan aktif|Jadwal isolir bulan berjalan aktif/i.test(pesan1),
    'flash menyebut jadwal isolir bulan berjalan aktif', pesan1.slice(-160));

  /* ==================================================== 2) TIDAK DICENTANG */
  console.log('\n== 2) TIDAK dicentang → tanpa invoice & tanpa isolir bulan ini ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    ...dasar, _csrf: tok, nama: 'Pelanggan Tidak Dicentang', telepon: '081200070002', alamat: 'Jl Tidak',
    buat_tagihan_saat_simpan: '', kirim_tagihan: '0'
  });
  ok(r.status === 302, 'pelanggan tersimpan', String(r.status));
  const pel2 = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Tidak Dicentang'").get();
  const lay2 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel2.id);
  const jml2 = db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE layanan_id=?').get(lay2.id).c;
  ok(jml2 === 0, 'TIDAK ada invoice sama sekali untuk layanan ini', String(jml2));
  ok(String(lay2.isolir_mulai) === bulanDepan, `isolir_mulai = ${bulanDepan} (bulan berikutnya)`, `“${lay2.isolir_mulai}”`);
  const isolirPertama = iso.tanggalIsolirLayanan(lay2, tglPasang);
  ok(isolirPertama === `${bulanDepan}-${String(tglHari).padStart(2, '0')}`,
    `isolir pertama ${labelBulanDepanBelum}` , isolirPertama);
  const kand2 = iso.kandidat({ termasukNonaktif: true }).find(x => x.id === lay2.id);
  ok(!kand2, 'layanan TIDAK masuk kandidat isolir bulan berjalan (tanpa tagihan)', JSON.stringify(kand2));
  ok(/tanpa invoice sekarang|bulan berikutnya/i.test(loc(r)), 'flash menjelaskan invoice & isolir bulan berikutnya',
    loc(r).slice(-170));

  /* ================================== 3) “Kirim Tagihan” tidak lagi memicu invoice */
  console.log('\n== 3) “Kirim Tagihan = Ya” saja TIDAK membuat invoice (regresi) ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    ...dasar, _csrf: tok, nama: 'Pelanggan Kirim Saja', telepon: '081200070003', alamat: 'Jl Kirim',
    buat_tagihan_saat_simpan: '', kirim_tagihan: '1'
  });
  const pel3 = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Kirim Saja'").get();
  const lay3 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel3.id);
  ok(db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE layanan_id=?').get(lay3.id).c === 0,
    'kirim_tagihan=1 tanpa centang → TIDAK ada invoice');
  ok(String(lay3.isolir_mulai) === bulanDepan, 'isolir tetap bulan berikutnya', `“${lay3.isolir_mulai}”`);

  /* ============================= 4) dicentang + kirim_tagihan=1 → invoice + WA */
  console.log('\n== 4) DICENTANG + “Kirim Tagihan = Ya” → invoice dibuat & dikirim ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    ...dasar, _csrf: tok, nama: 'Pelanggan Centang Kirim', telepon: '081200070004', alamat: 'Jl CK',
    tarif: '175000', buat_tagihan_saat_simpan: '1', kirim_tagihan: '1'
  });
  const pel4 = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Centang Kirim'").get();
  const lay4 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel4.id);
  const tag4 = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? AND periode=?').get(lay4.id, periode);
  ok(!!tag4, 'invoice bulan berjalan dibuat (dicentang)');
  ok(String(lay4.isolir_mulai) === '', 'isolir bulan berjalan aktif (dicentang)');
  ok(/Tagihan dikirim ke pelanggan/.test(loc(r)), 'invoice juga dikirim ke pelanggan (kirim_tagihan=1)',
    loc(r).slice(0, 200));

  /* ==================================================== 5) isolir dieksekusi */
  console.log('\n== 5) Penjadwal: hanya layanan yang DITAGIH yang bisa terisolir ==');
  /* Jadikan tanggal isolir bulan berjalan sudah lewat supaya penjadwal mengeksekusi. */
  /* Buat jadwal isolir jelas sudah lewat: mulai bulan lalu & jatuh tempo kemarin. */
  const bulanLalu = (() => {
    const d = new Date(Number(thn), Number(bln) - 2, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  })();
  db.prepare('UPDATE layanan SET isolir_mulai = ? WHERE id = ?').run(bulanLalu, lay1.id);
  db.prepare('UPDATE tagihan SET jatuh_tempo = ? WHERE id = ?')
    .run(waktuLib.tambahHari(hariIni, -1), tag1.id);
  r = await c.req('/admin/billing/isolir');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/isolir/jalankan', { _csrf: tok });
  ok(db.prepare('SELECT status FROM layanan WHERE id=?').get(lay1.id).status === 'isolir',
    'layanan yang DITAGIH (dicentang) benar-benar diisolir penjadwal',
    db.prepare('SELECT status FROM layanan WHERE id=?').get(lay1.id).status);
  ok(db.prepare('SELECT status FROM layanan WHERE id=?').get(lay2.id).status === 'aktif',
    'layanan TANPA invoice (tidak dicentang) tetap aktif — tidak diisolir di bulan berjalan');

  /* ============================================================== 6) UI */
  console.log('\n== 6) UI form Pelanggan Baru: status & efek centang ==');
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

  ok(await page.locator('#sim-tagihan-status').count() === 1, 'penanda status tagihan tampil di panel isolir');
  const infoForm = teks(await page.locator('#info-buat-tagihan').innerText());
  ok(/Dicentang:/.test(infoForm) && /Tidak dicentang:/.test(infoForm),
    'keterangan checkbox menjelaskan kedua kemungkinan', infoForm.slice(0, 120));

  await page.fill('#f-tanggal_daftar', tglPasang);
  await page.fill('#f-jatuh_tempo', tglIsolir);
  await page.fill('#f-isolir_tanggal', tglIsolir);
  await page.waitForTimeout(300);

  const statusAwal = teks(await page.locator('#sim-tagihan-status').innerText());
  ok(/Buat Tagihan Saat Simpan = Tidak/.test(statusAwal), 'default (tidak dicentang) → status “Tidak”',
    statusAwal.slice(0, 140));
  ok(/tidak ada invoice/i.test(statusAwal), 'status menyebut tidak ada invoice di bulan berjalan');
  const labelBulanDepan = `${Number(tglHari)} ${NAMA_BULAN[Number(bulanDepan.slice(5, 7)) - 1]} ${bulanDepan.slice(0, 4)}`;
  const labelBulanIni = `${Number(tglHari)} ${NAMA_BULAN[Number(bln) - 1]} ${thn}`;
  ok(new RegExp(labelBulanDepan).test(statusAwal), `status menyebut isolir pertama ${labelBulanDepan}`,
    statusAwal.slice(0, 170));

  await page.check('input[name="buat_tagihan_saat_simpan"]');
  await page.waitForTimeout(300);
  const statusCentang = teks(await page.locator('#sim-tagihan-status').innerText());
  ok(/Buat Tagihan Saat Simpan = Ya/.test(statusCentang), 'dicentang → status “Ya”', statusCentang.slice(0, 140));
  ok(/Invoice\s+bulan berjalan/i.test(statusCentang), 'status menyebut invoice bulan berjalan dibuat',
    statusCentang.slice(0, 170));
  const simIsolir = teks(await page.locator('#isolir-simulasi').innerText());
  ok(new RegExp(labelBulanIni).test(simIsolir), `simulasi isolir → ${labelBulanIni} saat dicentang`,
    simIsolir.slice(0, 160));
  ok(/aktif/i.test(statusCentang), 'status menyebut jadwal isolir bulan ini AKTIF');
  await page.screenshot({ path: SHOT + '/buat-tagihan-dicentang.png', fullPage: false }).catch(() => {});

  await page.uncheck('input[name="buat_tagihan_saat_simpan"]');
  await page.waitForTimeout(300);
  const statusLepas = teks(await page.locator('#sim-tagihan-status').innerText());
  ok(/Buat Tagihan Saat Simpan = Tidak/.test(statusLepas), 'lepas centang → kembali “Tidak”');
  const simLepas = teks(await page.locator('#isolir-simulasi').innerText());
  ok(new RegExp(labelBulanDepan).test(simLepas), `simulasi isolir → ${labelBulanDepan} (bulan berikutnya)`,
    simLepas.slice(0, 160));

  /* Kirim Tagihan punya hint bahwa ia hanya berlaku bila dicentang. */
  const hintKirim = teks(await page.locator('#f-kirim_tagihan').locator('xpath=ancestor::label[1]').innerText());
  ok(/Hanya dipakai bila/i.test(hintKirim) && /Buat Tagihan Saat Simpan/i.test(hintKirim),
    'hint “Kirim Tagihan” menjelaskan hanya berlaku bila dicentang', hintKirim.slice(0, 160));

  await ctx.close();
  const m = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await m.newPage();
  await mp.goto(BASE + '/login');
  await mp.fill('input[name="username"]', 'admin');
  await mp.fill('input[name="password"]', 'admin123');
  await Promise.all([mp.waitForNavigation(), mp.click('button[type="submit"]')]);
  await mp.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  await mp.fill('#f-tanggal_daftar', tglPasang);
  await mp.fill('#f-isolir_tanggal', tglIsolir);
  await mp.check('input[name="buat_tagihan_saat_simpan"]');
  await mp.waitForTimeout(300);
  ok(/Buat Tagihan Saat Simpan = Ya/.test(teks(await mp.locator('#sim-tagihan-status').innerText())),
    'status tagihan benar di mobile');
  const lebar = await mp.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  ok(lebar.doc <= lebar.win + 2, 'tidak ada overflow horizontal di 390px', JSON.stringify(lebar));
  await mp.screenshot({ path: SHOT + '/buat-tagihan-mobile.png', fullPage: false }).catch(() => {});
  await m.close();

  console.log('\n== 7) Tanpa error konsol ==');
  ok(errs.length === 0, 'tidak ada page error / error konsol', errs.slice(0, 3).join(' | '));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

'use strict';

/**
 * Uji: **Nomor identitas otomatis berurutan** + **pencarian otomatis ODC & ODP**
 * (komponen `ui.cariSelect`, sama seperti “User Mikrotik yang disinkronkan”).
 *
 *  A) Nomor identitas
 *     - form Pelanggan Baru terisi otomatis (DB kosong → “1”),
 *     - setelah satu pelanggan disimpan, form berikutnya menampilkan “2”,
 *     - POST tanpa nomor identitas tetap diisi otomatis (server, bukan hanya UI),
 *     - nomor KTP panjang (16 digit) TIDAK menggeser urutan.
 *
 *  B) Pencarian ODC & ODP
 *     - form Pelanggan Baru: kotak cari ODC/ODP ada, <select> disembunyikan setelah aktif,
 *     - mengetik nama ODC langsung menyempitkan hasil, klik → nilai masuk FormData,
 *     - memilih ODC menyaring daftar ODP (filter area/ODC di pelanggan-form.js tetap jalan),
 *     - form Layanan (baru) juga memakai komponen yang sama.
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.tidco
 *   cd billingnet && (BC_DATA_DIR=.../.tidco PORT=5421 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.tidco TEST_BASE=http://127.0.0.1:5421 SHOT_DIR=/tmp/shots \
 *     node tests/nomor-identitas-cari-odc-odp.cjs
 */

const { chromium } = require('playwright');
const { db, nowISO } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5100';
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

/* ------------------------------------------------------------------ seed */

function seed() {
  const now = nowISO();
  const id = (t, r) => db.prepare(`INSERT INTO ${t} (${Object.keys(r).join(',')}) VALUES (${Object.keys(r).map(() => '?').join(',')})`)
    .run(...Object.values(r)).lastInsertRowid;

  const area = id('area', { kode_area: 'IDC', nama: 'Area Identitas Uji', koordinat: '-7.1,107.9', publik: 1, aktif: 1 });
  const odcA = id('odc', { area_id: area, kode: 'ODC-IDC-01', nama: 'ODC Melati Satu', port_total: 8 });
  const odcB = id('odc', { area_id: area, kode: 'ODC-IDC-02', nama: 'ODC Anggrek Dua', port_total: 8 });
  const odp = [];
  for (let i = 1; i <= 12; i++) {
    odp.push(id('odp', {
      odc_id: odcA, area_id: area, kode: `ODP-MLT-${String(i).padStart(2, '0')}`,
      nama: `ODP Melati ${i}`, kapasitas: 8, port_total: 8
    }));
  }
  // Satu ODP di ODC lain — harus hilang dari hasil saat ODC Melati dipilih.
  const odpLain = id('odp', {
    odc_id: odcB, area_id: area, kode: 'ODP-AGR-01', nama: 'ODP Anggrek 1', kapasitas: 8, port_total: 8
  });
  return { area, odcA, odcB, odp, odpLain };
}

/* ------------------------------------------------------------- HTTP helper */

function klien() {
  let cookie = '';
  let csrf = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
      redirect: 'manual',
      ...opts,
      headers: { cookie, ...(opts.headers || {}) }
    });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (set.length) {
      const baru = set.map(c => c.split(';')[0]).filter(c => c && !/^bc_sid=$/.test(c));
      cookie = Array.from(new Set([...cookie.split('; ').filter(Boolean), ...baru])).join('; ');
    }
    const text = await res.text();
    const m = /name="_csrf" value="([^"]+)"/.exec(text);
    if (m) csrf = m[1];
    return { status: res.status, text, headers: res.headers, location: res.headers.get('location') || '' };
  }
  return {
    req,
    get: (p) => req(p),
    post: (p, body) => req(p, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _csrf: csrf, ...body })
    }),
    csrf: () => csrf
  };
}

(async () => {
  console.log('== Persiapan data ODC/ODP ==');
  const ids = seed();
  ok(!!ids.odcA && ids.odp.length === 12, 'data uji ODC/ODP siap');

  const c = klien();
  await c.get('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const dash = await c.get('/admin');
  ok(dash.status === 200, 'login admin berhasil');

  /* ------------------------------------------------ A) Nomor identitas */
  console.log('\n== A) Nomor identitas otomatis berurutan ==');
  const kosong = db.prepare("SELECT COUNT(*) AS c FROM pelanggan WHERE TRIM(COALESCE(nomor_identitas,'')) <> ''").get().c;
  ok(kosong === 0, 'belum ada nomor identitas pada DB bersih', String(kosong));

  const form1 = await c.get('/admin/pelanggan/baru');
  const nilai1 = (/name="nomor_identitas"[^>]*value="([^"]*)"/.exec(form1.text) || [])[1];
  ok(nilai1 === '1', 'form pertama terisi otomatis “1”', nilai1);
  ok(/Terisi otomatis berurutan/.test(form1.text), 'petunjuk pengisian otomatis tampil');

  // Simpan pelanggan TANPA nomor identitas (server harus mengisi otomatis).
  const simpan1 = await c.post('/admin/pelanggan', {
    nama: 'Pelanggan Identitas Satu', telepon: '081200000101', alamat: 'Jl. Uji 1',
    area_id: ids.area, tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '150000', jatuh_tempo: '10', pppoe_user: 'idc001', pppoe_pass: 'rahasia1'
  });
  ok(simpan1.status === 302 && /\/admin\/pelanggan\/\d+/.test(simpan1.location), 'pelanggan pertama tersimpan', simpan1.location);
  const p1 = db.prepare("SELECT nomor_identitas FROM pelanggan WHERE nama = 'Pelanggan Identitas Satu'").get();
  ok(p1 && p1.nomor_identitas === '1', 'server mengisi nomor identitas “1” saat dikosongkan', p1 && p1.nomor_identitas);

  const form2 = await c.get('/admin/pelanggan/baru');
  const nilai2 = (/name="nomor_identitas"[^>]*value="([^"]*)"/.exec(form2.text) || [])[1];
  ok(nilai2 === '2', 'form berikutnya otomatis “2”', nilai2);

  const simpan2 = await c.post('/admin/pelanggan', {
    nama: 'Pelanggan Identitas Dua', telepon: '081200000102', alamat: 'Jl. Uji 2',
    area_id: ids.area, tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '150000', jatuh_tempo: '10', pppoe_user: 'idc002', pppoe_pass: 'rahasia2'
  });
  ok(simpan2.status === 302, 'pelanggan kedua tersimpan');
  const p2 = db.prepare("SELECT nomor_identitas FROM pelanggan WHERE nama = 'Pelanggan Identitas Dua'").get();
  ok(p2 && p2.nomor_identitas === '2', 'nomor identitas kedua “2”', p2 && p2.nomor_identitas);

  // Nomor KTP panjang tidak boleh menggeser urutan berikutnya.
  db.prepare("UPDATE pelanggan SET nomor_identitas = '3204123456789012' WHERE nama = 'Pelanggan Identitas Dua'").run();
  const form3 = await c.get('/admin/pelanggan/baru');
  const nilai3 = (/name="nomor_identitas"[^>]*value="([^"]*)"/.exec(form3.text) || [])[1];
  ok(nilai3 === '2', 'nomor KTP 16 digit tidak menggeser urutan (berikutnya tetap 2)', nilai3);

  // Nomor ketikan admin dihormati.
  const simpan3 = await c.post('/admin/pelanggan', {
    nama: 'Pelanggan Identitas Manual', nomor_identitas: 'KTP-999', telepon: '081200000103',
    alamat: 'Jl. Uji 3', area_id: ids.area, tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '150000', jatuh_tempo: '10', pppoe_user: 'idc003', pppoe_pass: 'rahasia3'
  });
  const p3 = db.prepare("SELECT nomor_identitas FROM pelanggan WHERE nama = 'Pelanggan Identitas Manual'").get();
  ok(simpan3.status === 302 && p3.nomor_identitas === 'KTP-999', 'nomor identitas manual disimpan apa adanya', p3 && p3.nomor_identitas);

  /* --------------------------------------------- B) Pencarian ODC & ODP */
  console.log('\n== B) Pencarian otomatis ODC & ODP (browser) ==');
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 950 }, locale: 'id-ID' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));

  try {
    await page.goto(BASE + '/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

    await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });

    const nomorUi = await page.inputValue('#f-nomor_identitas');
    ok(nomorUi === '2', 'form di browser terisi nomor identitas otomatis', nomorUi);

    const wrapOdc = page.locator('[data-cari-user]:has(#f-odc_id)');
    const wrapOdp = page.locator('[data-cari-user]:has(#f-odp_id)');
    ok(await wrapOdc.count() === 1, 'komponen pencarian ODC ada');
    ok(await wrapOdp.count() === 1, 'komponen pencarian ODP ada');
    ok(!(await page.locator('#f-odc_id').isVisible()), '<select> ODC disembunyikan setelah komponen aktif');
    ok(!(await page.locator('#f-odp_id').isVisible()), '<select> ODP disembunyikan setelah komponen aktif');

    const cariOdc = page.locator('#f-cari-odc_id');
    const infoOdc = wrapOdc.locator('.cari-user-info');
    ok(/\d+ ODC tersedia/.test(await infoOdc.innerText()), 'keterangan jumlah ODC tampil', await infoOdc.innerText());

    await cariOdc.click();
    await cariOdc.type('anggrek');
    await page.waitForTimeout(250);
    const hasilOdc = await wrapOdc.locator('.cari-user-baris').count();
    ok(hasilOdc === 1, 'mengetik “anggrek” menyisakan 1 ODC', String(hasilOdc));
    ok(/1 dari \d+ ODC cocok/.test(await infoOdc.innerText()), 'keterangan menyebut jumlah ODC cocok', await infoOdc.innerText());

    await cariOdc.fill('');
    await cariOdc.type('melati');
    await page.waitForTimeout(250);
    await wrapOdc.locator('.cari-user-baris', { hasText: 'ODC-IDC-01' }).first().click();
    const odcTerpilih = await page.inputValue('#f-odc_id');
    ok(odcTerpilih === String(ids.odcA), 'klik hasil memilih ODC Melati pada <select>', odcTerpilih);
    ok((await cariOdc.inputValue()).includes('ODC-IDC-01'), 'kotak cari menampilkan ODC terpilih', await cariOdc.inputValue());
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/cari-odc-odp.png`, fullPage: false });

    // ODP ikut tersaring oleh ODC terpilih (filterWilayah/filterOdp tetap jalan).
    await page.waitForTimeout(400);
    const cariOdp = page.locator('#f-cari-odp_id');
    const infoOdp = wrapOdp.locator('.cari-user-info');
    await cariOdp.click();
    await page.waitForTimeout(300);
    const jumlahOdp = await wrapOdp.locator('.cari-user-baris').count();
    ok(jumlahOdp > 0, 'daftar ODP tampil setelah ODC dipilih', String(jumlahOdp));
    const teksOdp = await wrapOdp.locator('.cari-user-hasil').innerText();
    ok(!/ODP-AGR-01/.test(teksOdp), 'ODP dari ODC lain tidak muncul (mengikuti ODC terpilih)');

    await cariOdp.fill('');
    await cariOdp.type('melati 7');
    await page.waitForTimeout(300);
    const saringOdp = await wrapOdp.locator('.cari-user-baris').count();
    ok(saringOdp >= 1 && saringOdp < jumlahOdp, 'mengetik “melati 7” menyempitkan daftar ODP',
      `${saringOdp} dari ${jumlahOdp}`);
    await wrapOdp.locator('.cari-user-baris').first().click();
    const odpTerpilih = await page.inputValue('#f-odp_id');
    ok(ids.odp.map(String).includes(odpTerpilih), 'ODP terpilih mengisi <select> (nilai form)', odpTerpilih);

    // Nilai benar-benar ikut terkirim bersama form.
    const fd = await page.evaluate(() => {
      const form = document.getElementById('form-pelanggan');
      const o = {};
      new FormData(form).forEach((v, k) => { if (['odc_id', 'odp_id', 'nomor_identitas'].includes(k)) o[k] = v; });
      return o;
    });
    ok(fd.odc_id === String(ids.odcA) && !!fd.odp_id, 'FormData berisi odc_id & odp_id hasil pencarian', JSON.stringify(fd));
    ok(fd.nomor_identitas === '2', 'FormData membawa nomor identitas otomatis', fd.nomor_identitas);

    // Hapus ODC → daftar ODP kembali menampilkan ODC lain.
    await wrapOdc.locator('[data-cari-bersih]').click();
    await page.waitForTimeout(400);
    ok(await page.inputValue('#f-odc_id') === '', 'tombol × melepas pilihan ODC');
    ok(await page.inputValue('#f-odp_id') === '', 'pilihan ODP ikut dilepas saat ODC dihapus');

    // Mobile: komponen pencarian tidak menimbulkan overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
    await page.locator('#f-cari-odc_id').click();
    await page.waitForTimeout(250);
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'hasil pencarian ODC tidak overflow di 390px', JSON.stringify(lebar));
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/cari-odc-mobile.png`, fullPage: false });

    // Form Layanan memakai komponen yang sama.
    await page.setViewportSize({ width: 1280, height: 950 });
    await page.goto(BASE + '/admin/layanan/baru', { waitUntil: 'networkidle' });
    ok(await page.locator('[data-cari-user]:has(#f-odc_id)').count() === 1, 'form Layanan punya pencarian ODC');
    ok(await page.locator('[data-cari-user]:has(#f-odp_id)').count() === 1, 'form Layanan punya pencarian ODP');
    const cariOdpLayanan = page.locator('#f-cari-odp_id');
    await cariOdpLayanan.click();
    await cariOdpLayanan.type('anggrek');
    await page.waitForTimeout(250);
    const barisLayanan = await page.locator('[data-cari-user]:has(#f-odp_id) .cari-user-baris').count();
    ok(barisLayanan === 1, 'pencarian ODP di form Layanan menyaring hasil', String(barisLayanan));

    ok(errors.length === 0, 'tidak ada error JavaScript', errors.slice(0, 3).join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji: ' + err.message);
  } finally {
    await browser.close();
  }

  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

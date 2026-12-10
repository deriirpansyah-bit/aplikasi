'use strict';

/**
 * Uji: **Edit Pelanggan → Data Pelanggan → “No. Layanan”** (sinkron dengan kode pelanggan).
 *
 * Permintaan pemilik aplikasi: *“edit pelanggan - data pelanggan: tambahkan ‘No Layanan’ (tampilkan No layanan
 * yang terhubung dengan data layanan) fungsinya untuk merubah no layanan dan Kode pelanggan agar tersinkron,
 * contoh data pelanggan ‘Upi sulastri’ No layanan dirubah tetap tidak sinkron dengan data pelanggan.”*
 *
 * Yang diperiksa:
 *  A) Form Edit Pelanggan punya isian **No. Layanan** per layanan (`no_layanan_<id>`) + kotak **Kode pelanggan (ID)**
 *     yang mengikuti No. layanan pertama, plus skrip pratinjau.
 *  B) Mengubah No. Layanan dari Edit Pelanggan **mengubah `layanan.kode` DAN `pelanggan.kode`** (tersinkron);
 *     flash menyebut keduanya.
 *  C) Kasus “Upi Sulastri”: pelanggan yang kode pelanggannya tidak sama dengan No. layanan **diperbaiki otomatis**
 *     saat menyimpan Edit Pelanggan maupun saat aplikasi start (sinkronisasi bootstrap).
 *  D) Validasi: nomor kosong, nomor dipakai layanan lain, nomor dipakai ID pelanggan lain → ditolak tanpa mengubah data.
 *  E) Pelanggan multi-layanan: mengubah nomor layanan KEDUA tidak menimpa kode pelanggan (tetap nomor layanan pertama).
 *  F) Browser: pratinjau “Kode pelanggan (ID)” berubah saat No. Layanan diketik; simpan lewat browser tersinkron.
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.tnol
 *   cd billingnet && (BC_DATA_DIR=.../.tnol PORT=5711 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.tnol TEST_BASE=http://127.0.0.1:5711 SHOT_DIR=/tmp/shots \
 *     node tests/pelanggan-no-layanan-sinkron.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5711';
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

function klien() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) }
    });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');

/* ------------------------------------------------------------------ seed */

const now = new Date().toISOString();
const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();

function pelangganBaru(kode, nama, telepon) {
  return db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,1,?)`).run(kode, nama, telepon, '2026-11-20', now).lastInsertRowid;
}
function layananBaru(kode, pelangganId, status) {
  return db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES (?,?,?,?,?,10,?)`).run(kode, pelangganId, paket.id, paket.harga, '2026-11-20', status || 'aktif').lastInsertRowid;
}
const kodePelanggan = (id) => (db.prepare('SELECT kode FROM pelanggan WHERE id = ?').get(id) || {}).kode;
const kodeLayanan = (id) => (db.prepare('SELECT kode FROM layanan WHERE id = ?').get(id) || {}).kode;

(async () => {
  console.log('== Persiapan data ==');
  /* Kasus nyata “Upi Sulastri”: kode pelanggan TIDAK sama dengan No. layanan. */
  const pUpi = pelangganBaru('PLG/2026/000009', 'Upi Sulastri', '081200070001');
  const layUpi = layananBaru('upi00007', pUpi);
  ok(kodePelanggan(pUpi) !== kodeLayanan(layUpi), 'data awal tidak sinkron (seperti kasus Upi Sulastri)',
    `${kodePelanggan(pUpi)} vs ${kodeLayanan(layUpi)}`);

  /* Pelanggan multi-layanan. */
  const pDua = pelangganBaru('dua00001', 'Pelanggan Dua Layanan', '081200070002');
  const layDua1 = layananBaru('dua00001', pDua);
  const layDua2 = layananBaru('dua00002', pDua);

  /* Pemilik nomor yang akan dipakai untuk uji bentrok. */
  const pLain = pelangganBaru('lain00001', 'Pelanggan Lain', '081200070003');
  const layLain = layananBaru('lain00001', pLain);

  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');

  /* ------------------------------------------ A) markup Edit Pelanggan */
  console.log('\n== A) Isian No. Layanan di Edit Pelanggan ==');
  const form = await c.req(`/admin/pelanggan/${pUpi}/edit`);
  ok(form.status === 200, 'form Edit Pelanggan terbuka');
  ok(form.text.includes(`name="no_layanan_${layUpi}"`), 'isian No. Layanan untuk layanan pelanggan ada');
  ok(/No\. Layanan/.test(form.text), 'label “No. Layanan” tampil');
  ok(/data-kode-pelanggan/.test(form.text), 'kotak “Kode pelanggan (ID)” ada');
  ok(/pelanggan-layanan\.js/.test(form.text), 'skrip pratinjau kode pelanggan dimuat');
  const nilaiForm = new RegExp(`name="no_layanan_${layUpi}"[^>]*value="([^"]*)"`).exec(form.text);
  ok(nilaiForm && nilaiForm[1] === 'upi00007', 'isian menampilkan No. layanan yang terhubung', nilaiForm && nilaiForm[1]);
  const kodeDiForm = (/id="f-kode_pelanggan"[^>]*value="([^"]*)"/.exec(form.text) || [])[1];
  ok(kodeDiForm === 'PLG/2026/000009', 'kotak kode pelanggan menampilkan kode saat ini', kodeDiForm);

  const formBaru = await c.req('/admin/pelanggan/baru');
  ok(!/name="no_layanan_/.test(formBaru.text), 'form Pelanggan Baru tidak memuat isian No. Layanan');

  /* ------------------- B) ubah No. Layanan → kode pelanggan ikut sinkron */
  console.log('\n== B) Ubah No. Layanan menyinkronkan kode pelanggan ==');
  const post = (extra = {}) => {
    const body = {
      _csrf: c.csrf(form.text), nama: 'Upi Sulastri', telepon: '081200070001',
      tanggal_daftar: '2026-11-20', aktif: '1', ...extra
    };
    return c.post(`/admin/pelanggan/${pUpi}`, body);
  };
  const ubah = await post({ [`no_layanan_${layUpi}`]: 'upi00099' });
  ok(ubah.status === 302, 'perubahan tersimpan', String(ubah.status));
  ok(kodeLayanan(layUpi) === 'upi00099', 'No. layanan berubah', kodeLayanan(layUpi));
  ok(kodePelanggan(pUpi) === 'upi00099', 'Kode pelanggan ikut berubah (tersinkron)', kodePelanggan(pUpi));
  ok(/No\. layanan upi00007 → upi00099/.test(loc(ubah)), 'pesan menyebut No. layanan berubah', loc(ubah).slice(0, 160));
  ok(/ID pelanggan/.test(loc(ubah)) && /upi00099/.test(loc(ubah)), 'pesan menyebut ID pelanggan ikut disinkronkan', loc(ubah).slice(0, 200));

  const detail = await c.req(`/admin/pelanggan/${pUpi}`);
  ok(/upi00099/.test(detail.text), 'halaman Data Pelanggan memakai kode baru');

  /* --------------------- C) data lama tidak sinkron ikut diperbaiki */
  console.log('\n== C) Data lama yang tidak sinkron diperbaiki otomatis ==');
  /* Buat pelanggan “lama” tidak sinkron lagi, lalu simpan Edit Pelanggan tanpa
     menyentuh No. Layanan — kode pelanggan tetap harus disamakan. */
  const pLama = pelangganBaru('lm00001', 'Pelanggan Lama', '081200070004');
  const layLama = layananBaru('lm00077', pLama); // kode pelanggan beda dengan no. layanan
  const formLama = await c.req(`/admin/pelanggan/${pLama}/edit`);
  const sinkron = await c.post(`/admin/pelanggan/${pLama}`, {
    _csrf: c.csrf(formLama.text), nama: 'Pelanggan Lama', telepon: '081200070004',
    tanggal_daftar: '2026-11-20', aktif: '1'
  });
  ok(sinkron.status === 302, 'simpan tanpa mengubah nomor tetap berhasil');
  ok(kodePelanggan(pLama) === 'lm00077', 'kode pelanggan disamakan dengan No. layanan', kodePelanggan(pLama));
  ok(/ID pelanggan lm00001 → lm00077/.test(loc(sinkron)), 'pesan menyebut penyamaan kode pelanggan', loc(sinkron).slice(0, 200));

  /* Uji fungsi bootstrap: sinkronSemua() memperbaiki semua baris tidak sinkron. */
  const pBoot = pelangganBaru('bt00001', 'Pelanggan Bootstrap', '081200070005');
  const layBoot = layananBaru('bt00088', pBoot);
  const lib = require('../src/lib/kode-pelanggan');
  const hasilSemua = lib.sinkronSemua();
  ok(kodePelanggan(pBoot) === 'bt00088', 'sinkronSemua() memperbaiki data tidak sinkron (dipakai saat start)',
    `${kodePelanggan(pBoot)} / ${kodeLayanan(layBoot)}`);
  ok(Array.isArray(hasilSemua.diubah) && Array.isArray(hasilSemua.dilewati), 'sinkronSemua() mengembalikan ringkasan');

  /* ---------------------------------------- D) validasi penolakan */
  console.log('\n== D) Validasi penolakan ==');
  const formUpi = await c.req(`/admin/pelanggan/${pUpi}/edit`);
  const tokUpi = c.csrf(formUpi.text);

  const kosong = await c.post(`/admin/pelanggan/${pUpi}`, {
    _csrf: tokUpi, nama: 'Upi Sulastri', telepon: '081200070001', tanggal_daftar: '2026-11-20', aktif: '1',
    [`no_layanan_${layUpi}`]: ''
  });
  ok(kosong.status === 200 && /tidak boleh dikosongkan/.test(kosong.text.replace(/<[^>]+>/g, ' ')),
    'No. Layanan kosong ditolak', (kosong.text.replace(/<[^>]+>/g, ' ').match(/No\. layanan[^.]{0,80}/) || [''])[0]);
  ok(kodeLayanan(layUpi) === 'upi00099', 'penolakan tidak mengubah No. layanan', kodeLayanan(layUpi));

  const pakaiLayananLain = await c.post(`/admin/pelanggan/${pUpi}`, {
    _csrf: tokUpi, nama: 'Upi Sulastri', telepon: '081200070001', tanggal_daftar: '2026-11-20', aktif: '1',
    [`no_layanan_${layUpi}`]: 'lain00001'
  });
  ok(pakaiLayananLain.status === 200 && /sudah dipakai/.test(pakaiLayananLain.text.replace(/<[^>]+>/g, ' ')),
    'nomor yang dipakai layanan/pelanggan lain ditolak');
  ok(kodeLayanan(layUpi) === 'upi00099' && kodePelanggan(pUpi) === 'upi00099',
    'penolakan tidak mengubah data apa pun', `${kodeLayanan(layUpi)} / ${kodePelanggan(pUpi)}`);

  /* ---------------------- E) pelanggan multi-layanan */
  console.log('\n== E) Pelanggan multi-layanan ==');
  const formDua = await c.req(`/admin/pelanggan/${pDua}/edit`);
  ok(formDua.text.includes(`name="no_layanan_${layDua1}"`) && formDua.text.includes(`name="no_layanan_${layDua2}"`),
    'kedua layanan punya isian No. Layanan masing-masing');
  const ubahKedua = await c.post(`/admin/pelanggan/${pDua}`, {
    _csrf: c.csrf(formDua.text), nama: 'Pelanggan Dua Layanan', telepon: '081200070002',
    tanggal_daftar: '2026-11-20', aktif: '1',
    [`no_layanan_${layDua1}`]: 'dua00001', [`no_layanan_${layDua2}`]: 'dua00009'
  });
  ok(ubahKedua.status === 302, 'perubahan dua nomor tersimpan');
  ok(kodeLayanan(layDua2) === 'dua00009', 'No. layanan kedua berubah', kodeLayanan(layDua2));
  ok(kodePelanggan(pDua) === 'dua00001', 'kode pelanggan tetap nomor layanan PERTAMA', kodePelanggan(pDua));
  ok(/ID pelanggan tetap/.test(loc(ubahKedua)), 'pesan menjelaskan kode pelanggan dipertahankan', loc(ubahKedua).slice(0, 200));

  /* Ubah nomor layanan PERTAMA → kode pelanggan ikut. */
  const formDua2 = await c.req(`/admin/pelanggan/${pDua}/edit`);
  await c.post(`/admin/pelanggan/${pDua}`, {
    _csrf: c.csrf(formDua2.text), nama: 'Pelanggan Dua Layanan', telepon: '081200070002',
    tanggal_daftar: '2026-11-20', aktif: '1',
    [`no_layanan_${layDua1}`]: 'dua00011', [`no_layanan_${layDua2}`]: 'dua00009'
  });
  ok(kodeLayanan(layDua1) === 'dua00011' && kodePelanggan(pDua) === 'dua00011',
    'mengubah layanan pertama ikut menyinkronkan kode pelanggan', `${kodeLayanan(layDua1)} / ${kodePelanggan(pDua)}`);

  /* ---------------------------------------- F) perilaku di browser */
  console.log('\n== F) Browser: pratinjau kode pelanggan ==');
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 950 }, locale: 'id-ID' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(BASE + '/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

    await page.goto(BASE + `/admin/pelanggan/${pLain}/edit`, { waitUntil: 'networkidle' });
    const inputNomor = page.locator(`#f-no_layanan_${layLain}`);
    const kodeBox = page.locator('[data-kode-pelanggan]');
    ok(await inputNomor.count() === 1, 'isian No. Layanan tampil di browser');
    ok(await kodeBox.inputValue() === 'lain00001', 'kotak kode pelanggan terisi kode sekarang', await kodeBox.inputValue());
    ok(await page.locator('[data-kode-pelanggan]').getAttribute('readonly') !== null, 'kotak kode pelanggan hanya-baca');

    await inputNomor.fill('lain00055');
    await page.waitForTimeout(250);
    ok(await kodeBox.inputValue() === 'lain00055', 'pratinjau kode pelanggan mengikuti nomor baru', await kodeBox.inputValue());
    const hint = await page.locator('[data-kode-pelanggan-hint]').innerText();
    ok(/lain00055/.test(hint) && /lain00001/.test(hint), 'keterangan menyebut kode lama → baru', hint.replace(/\s+/g, ' ').slice(0, 120));
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/pelanggan-no-layanan.png`, fullPage: false });

    // simpan lewat browser
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      page.click('.form-actions button.btn-primary, form button.btn-primary[type="submit"]')
    ]);
    ok(kodeLayanan(layLain) === 'lain00055', 'No. layanan hasil edit browser tersimpan', kodeLayanan(layLain));
    ok(kodePelanggan(pLain) === 'lain00055', 'kode pelanggan hasil edit browser tersinkron', kodePelanggan(pLain));

    // nomor kosong → pratinjau memberi peringatan (tanpa mengirim)
    await page.goto(BASE + `/admin/pelanggan/${pLain}/edit`, { waitUntil: 'networkidle' });
    await page.locator(`#f-no_layanan_${layLain}`).fill('');
    await page.waitForTimeout(200);
    ok(await kodeBox.inputValue() === 'lain00055', 'kotak kode pelanggan tidak ikut kosong', await kodeBox.inputValue());
    ok(/tidak boleh dikosongkan/.test(await page.locator('[data-kode-pelanggan-hint]').innerText()),
      'peringatan nomor kosong tampil');

    // mobile tanpa overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + `/admin/pelanggan/${pUpi}/edit`, { waitUntil: 'networkidle' });
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'form Edit Pelanggan tidak overflow di 390px', JSON.stringify(lebar));

    ok(errors.length === 0, 'tidak ada error JavaScript', errors.slice(0, 3).join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji browser: ' + err.message);
  } finally {
    await browser.close();
  }

  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

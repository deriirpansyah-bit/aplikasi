'use strict';

/**
 * Uji: **Edit Layanan** — sinkron dengan Data Pelanggan.
 *
 * Permintaan pemilik aplikasi:
 *  1. Mengubah **No. layanan** di Edit Layanan juga mengganti **ID pelanggan**
 *     (kode pelanggan = no. layanan) — semua data ikut menyesuaikan.
 *  2. Isian **“Nama lengkap / usaha”** ditambahkan di Edit Layanan supaya nama
 *     pelanggan ikut tersinkron saat layanan diedit.
 *  3. Pemilih **Pelanggan** di Edit Layanan punya pencarian otomatis
 *     (komponen `ui.cariSelect`, sama seperti “User Mikrotik yang disinkronkan”).
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.tedit
 *   cd billingnet && (BC_DATA_DIR=.../.tedit PORT=5611 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.tedit TEST_BASE=http://127.0.0.1:5611 SHOT_DIR=/tmp/shots \
 *     node tests/edit-layanan-sinkron-pelanggan.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5611';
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
const area = db.prepare('SELECT * FROM area LIMIT 1').get()
  || { id: db.prepare("INSERT INTO area (kode_area, nama, publik, aktif) VALUES ('EDT','Area Edit',1,1)").run().lastInsertRowid };

function pelangganBaru(kode, nama, telepon) {
  return db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, created_at, area_id)
    VALUES (?,?,?,?,1,?,?)`).run(kode, nama, telepon, '2026-11-20', now, area.id || null).lastInsertRowid;
}
function layananBaru(kode, pelangganId, status) {
  return db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES (?,?,?,?,?,10,?)`).run(kode, pelangganId, paket.id, paket.harga, '2026-11-20', status || 'aktif').lastInsertRowid;
}

/** Body form Edit Layanan berisi SEMUA isian wajib + nilai tambahan. */
function bodyEdit(extra = {}) {
  return {
    pelanggan_id: '', kode: '', paket_id: String(paket.id), tarif: String(paket.harga),
    tanggal_aktif: '2026-11-20', jatuh_tempo: '10', status: 'aktif', ...extra
  };
}

(async () => {
  console.log('== Persiapan data ==');
  const pSatu = pelangganBaru('ed00001', 'Pelanggan Satu', '081200090001');
  const laySatu = layananBaru('ed00001', pSatu);

  const pDua = pelangganBaru('ed00010', 'Pelanggan Dua', '081200090002');
  const layDua1 = layananBaru('ed00010', pDua);   // layanan pertama → kode pelanggan
  const layDua2 = layananBaru('ed00011', pDua);   // layanan kedua
  ok(!!laySatu && !!layDua2, 'data pelanggan & layanan siap');

  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');

  /* ------------------------------------------ 1) markup Edit Layanan */
  console.log('\n== 1) Markup Edit Layanan ==');
  const form = await c.req(`/admin/layanan/${laySatu}/edit`);
  ok(form.status === 200, 'form Edit Layanan terbuka');
  ok(/data-cari-label="pelanggan"/.test(form.text), 'pemilih Pelanggan memakai pencarian otomatis');
  ok(/id="f-cari-pelanggan_id"/.test(form.text), 'kotak pencarian pelanggan (#f-cari-pelanggan_id) ada');
  ok(/name="pelanggan_nama"/.test(form.text), 'isian “Nama lengkap / usaha” ada');
  ok(/Nama lengkap \/ usaha/.test(form.text), 'label “Nama lengkap / usaha” tampil');
  const nilaiNama = (/name="pelanggan_nama"[^>]*value="([^"]*)"/.exec(form.text) || [])[1];
  ok(nilaiNama === 'Pelanggan Satu', 'isian nama terisi nama pelanggan saat ini', nilaiNama);
  ok(/data-pelanggan-nama=/.test(form.text), 'opsi pelanggan membawa nama (untuk isi otomatis)');
  ok(/layanan-pelanggan\.js/.test(form.text), 'skrip sinkron nama pelanggan dimuat');
  ok(/assets\/js\/cari-user\.js/.test(form.text), 'skrip komponen pencarian dimuat');

  const formBaru = await c.req('/admin/layanan/baru');
  ok(!/name="pelanggan_nama"/.test(formBaru.text), 'form Layanan Baru tidak memuat isian nama pelanggan');

  /* ------------------- 2) No. layanan berubah → ID pelanggan ikut berganti */
  console.log('\n== 2) No. layanan → ID pelanggan ikut berganti ==');
  const tok1 = c.csrf((await c.req(`/admin/layanan/${laySatu}/edit`)).text);
  const ubah1 = await c.post(`/admin/layanan/${laySatu}`, bodyEdit({
    _csrf: tok1, pelanggan_id: String(pSatu), kode: 'ed00077', pelanggan_nama: 'Pelanggan Satu'
  }));
  const laySetelah = db.prepare('SELECT * FROM layanan WHERE id = ?').get(laySatu);
  const pelSetelah = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pSatu);
  ok(ubah1.status === 302, 'perubahan tersimpan', String(ubah1.status));
  ok(laySetelah.kode === 'ed00077', 'No. layanan berubah', laySetelah.kode);
  ok(pelSetelah.kode === 'ed00077', 'ID pelanggan (kode) ikut berubah', pelSetelah.kode);
  ok(/ID pelanggan ed00001 → ed00077/.test(loc(ubah1)), 'pesan menyebut ID pelanggan ikut diubah', loc(ubah1).slice(0, 170));

  // Data pelanggan menampilkan kode baru
  const detailPel = await c.req(`/admin/pelanggan/${pSatu}`);
  ok(/ed00077/.test(detailPel.text), 'halaman Data Pelanggan memakai ID baru');

  /* ---------------------------- 3) nama pelanggan ikut tersinkron */
  console.log('\n== 3) Nama lengkap / usaha tersinkron ke Data Pelanggan ==');
  const tok2 = c.csrf((await c.req(`/admin/layanan/${laySatu}/edit`)).text);
  const ubah2 = await c.post(`/admin/layanan/${laySatu}`, bodyEdit({
    _csrf: tok2, pelanggan_id: String(pSatu), kode: 'ed00077', pelanggan_nama: 'Usaha Satu Jaya'
  }));
  const pel2 = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pSatu);
  ok(ubah2.status === 302 && pel2.nama === 'Usaha Satu Jaya', 'nama pelanggan ikut diperbarui', pel2.nama);
  ok(/Nama pelanggan diperbarui/.test(loc(ubah2)), 'pesan menyebut nama pelanggan diperbarui', loc(ubah2).slice(0, 170));

  // nama kosong ditolak & tidak ada yang berubah
  const tok3 = c.csrf((await c.req(`/admin/layanan/${laySatu}/edit`)).text);
  const kosong = await c.post(`/admin/layanan/${laySatu}`, bodyEdit({
    _csrf: tok3, pelanggan_id: String(pSatu), kode: 'ed00078', pelanggan_nama: ''
  }));
  const pel3 = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pSatu);
  const lay3 = db.prepare('SELECT * FROM layanan WHERE id = ?').get(laySatu);
  ok(kosong.status === 200 && /tidak boleh dikosongkan/.test(kosong.text),
    'nama pelanggan kosong ditolak dengan pesan jelas');
  ok(pel3.nama === 'Usaha Satu Jaya' && lay3.kode === 'ed00077',
    'penolakan tidak mengubah data apa pun', `${pel3.nama} / ${lay3.kode}`);

  /* ------- 4) layanan kedua tidak menimpa kode pelanggan layanan pertama */
  console.log('\n== 4) Layanan kedua tidak menimpa ID pelanggan ==');
  const tok4 = c.csrf((await c.req(`/admin/layanan/${layDua2}/edit`)).text);
  const ubah4 = await c.post(`/admin/layanan/${layDua2}`, bodyEdit({
    _csrf: tok4, pelanggan_id: String(pDua), kode: 'ed00012', pelanggan_nama: 'Pelanggan Dua'
  }));
  const pDuaSetelah = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pDua);
  ok(ubah4.status === 302, 'layanan kedua tersimpan');
  ok(pDuaSetelah.kode === 'ed00010', 'ID pelanggan tetap memakai nomor layanan pertama', pDuaSetelah.kode);
  ok(/ID pelanggan tetap/.test(loc(ubah4)), 'pesan menjelaskan ID pelanggan dipertahankan', loc(ubah4).slice(0, 180));

  /* ------- 5) nomor baru yang bentrok dengan ID pelanggan lain ditolak */
  console.log('\n== 5) Bentrok dengan ID pelanggan lain ditolak ==');
  const tok5 = c.csrf((await c.req(`/admin/layanan/${layDua2}/edit`)).text);
  const bentrok = await c.post(`/admin/layanan/${layDua2}`, bodyEdit({
    _csrf: tok5, pelanggan_id: String(pDua), kode: 'ed00077', pelanggan_nama: 'Pelanggan Dua'
  }));
  const layBentrok = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layDua2);
  /* Pesan galat di form memuat ikon SVG, jadi dicocokkan pada teks halaman
     (bukan potongan HTML) — cukup pastikan pesan “sudah digunakan” muncul. */
  const teksBentrok = bentrok.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  ok(bentrok.status === 200 && /sudah digunakan/.test(teksBentrok),
    'nomor yang sama dengan ID pelanggan lain ditolak',
    (teksBentrok.match(/No\. layanan[^.]{0,90}/) || [''])[0]);
  ok(layBentrok.kode === 'ed00012', 'No. layanan tidak berubah saat ditolak', layBentrok.kode);

  /* ------------------------------- 6) perilaku di browser */
  console.log('\n== 6) Browser: cari pelanggan & isi otomatis nama ==');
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

    await page.goto(BASE + `/admin/layanan/${laySatu}/edit`, { waitUntil: 'networkidle' });
    const wrapPel = page.locator('[data-cari-user]:has(#f-pelanggan_id)');
    const cariPel = page.locator('#f-cari-pelanggan_id');
    ok(await cariPel.count() === 1, 'kotak pencarian pelanggan tampil');
    ok(!(await page.locator('#f-pelanggan_id').isVisible()), '<select> pelanggan disembunyikan setelah komponen aktif');

    await cariPel.click();
    await page.waitForTimeout(250);
    /* Field sudah terisi pelanggan sekarang: membuka daftar harus menampilkan
       SEMUA pelanggan (bukan hanya 1 baris hasil saringan teks pilihan). */
    const semua = await wrapPel.locator('.cari-user-baris').count();
    ok(semua >= 2, 'semua pelanggan tampil saat daftar dibuka', String(semua));
    /* Mengetik langsung MENGGANTI teks pilihan (disorot saat fokus). */
    await cariPel.type('Dua');
    await page.waitForTimeout(250);
    const cocok = await wrapPel.locator('.cari-user-baris').count();
    ok(cocok === 1, 'mengetik “Dua” menyisakan 1 pelanggan', String(cocok));
    ok(/Pelanggan Dua/.test(await wrapPel.locator('.cari-user-baris').first().innerText()),
      'hasil yang muncul adalah pelanggan yang dicari');

    // memilih pelanggan lain → isian nama ikut nama pelanggan baru
    await wrapPel.locator('.cari-user-baris').first().click();
    await page.waitForTimeout(300);
    ok(await page.inputValue('#f-pelanggan_id') === String(pDua), 'pelanggan terpilih masuk ke <select>',
      await page.inputValue('#f-pelanggan_id'));
    ok(await page.inputValue('#f-pelanggan_nama') === 'Pelanggan Dua',
      'isian “Nama lengkap / usaha” mengikuti pelanggan yang baru dipilih',
      await page.inputValue('#f-pelanggan_nama'));

    // mengubah No. layanan → keterangan ID pelanggan berganti
    const kodeAwal = await page.inputValue('#f-kode');   // ed00077 (layanan pertama)
    await page.fill('#f-kode', 'ed00055');
    await page.waitForTimeout(200);
    const hint = await page.locator('#f-kode').evaluate((el) => el.closest('.fld').querySelector('.fld-hint').innerText);
    ok(/ID pelanggan akan diubah/.test(hint) && hint.includes(kodeAwal) && hint.includes('ed00055'),
      'keterangan menjelaskan ID pelanggan akan ikut berganti', hint.replace(/\s+/g, ' ').slice(0, 140));
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/edit-layanan-pelanggan.png`, fullPage: false });

    // simpan lewat browser: layanan + pelanggan sama-sama berubah
    await page.fill('#f-pelanggan_nama', 'Pelanggan Dua Baru');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      page.click('button.btn-primary[type="submit"], .form-actions button.btn-primary')
    ]);
    /* Yang diedit di browser adalah laySatu (pelanggannya diganti ke Pelanggan Dua). */
    const layJs = db.prepare('SELECT * FROM layanan WHERE id = ?').get(laySatu);
    const pelJs = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pDua);
    ok(layJs.kode === 'ed00055', 'No. layanan hasil edit browser tersimpan', layJs.kode);
    ok(Number(layJs.pelanggan_id) === Number(pDua), 'layanan pindah ke pelanggan yang dipilih', String(layJs.pelanggan_id));
    ok(pelJs.nama === 'Pelanggan Dua Baru', 'nama pelanggan hasil edit browser tersimpan', pelJs.nama);

    // mobile tanpa overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + `/admin/layanan/${laySatu}/edit`, { waitUntil: 'networkidle' });
    await page.locator('#f-cari-pelanggan_id').click();
    await page.waitForTimeout(250);
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'hasil pencarian tidak overflow di 390px', JSON.stringify(lebar));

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

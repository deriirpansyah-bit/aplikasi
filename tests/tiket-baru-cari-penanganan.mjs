'use strict';

/**
 * Uji: form **Tiket Baru → Pelanggan / Layanan / Penanganan**.
 *
 * Permintaan pemilik aplikasi:
 *  1. “Pelanggan”, “Layanan”, dan “Penanganan” di form Tiket Baru punya
 *     **pencarian/filter** — mengetik langsung menampilkan data yang dicari
 *     (komponen `ui.cariSelect` yang sama dengan “User Mikrotik yang disinkronkan”).
 *  2. Menu **Penanganan tidak menampilkan semua user**, hanya **user karyawan** —
 *     akun ber-role `pelanggan` (akun login pelanggan baru) TIDAK boleh muncul,
 *     dan server juga menolak menugaskan tiket ke akun pelanggan.
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.ttkb
 *   cd billingnet && (BC_DATA_DIR=.../.ttkb PORT=5511 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.ttkb TEST_BASE=http://127.0.0.1:5511 SHOT_DIR=/tmp/shots \
 *     node tests/tiket-baru-cari-penanganan.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5511';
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
function layananBaru(kode, pelangganId) {
  return db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES (?,?,?,?,?,10,'aktif')`).run(kode, pelangganId, paket.id, paket.harga, '2026-11-20').lastInsertRowid;
}
function userBaru(username, nama, role, jabatan) {
  return db.prepare(`INSERT INTO users (username, nama, pass_hash, role, jabatan, aktif, punya_akun, created_at)
    VALUES (?,?,?,?,?,1,1,?)`).run(username, nama, 'x:y', role, jabatan || '', now).lastInsertRowid;
}

(async () => {
  console.log('== Persiapan data ==');
  const pA = pelangganBaru('TKA001', 'Andi Tiket', '081200010001');
  const pB = pelangganBaru('TKB002', 'Bunga Tiket', '081200010002');
  const layA1 = layananBaru('tka00001', pA);
  const layA2 = layananBaru('tka00002', pA);
  const layB1 = layananBaru('tkb00001', pB);
  // Akun pelanggan (role `pelanggan`) — TIDAK boleh muncul di Penanganan.
  const akunPelanggan = userBaru('andi_portal', 'Andi Tiket', 'pelanggan', '');
  // Karyawan (harus muncul).
  const tek1 = userBaru('teknisi_satu', 'Joko Teknisi', 'teknisi', 'Teknisi Lapangan');
  const tek2 = userBaru('kasir_satu', 'Rina Kasir', 'kasir', 'Kasir');
  ok(!!pA && !!layA1 && !!tek1, 'data pelanggan, layanan & karyawan siap');

  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');

  /* ------------------------------------------- 1) markup form Tiket Baru */
  console.log('\n== 1) Ketiga isian memakai pencarian otomatis ==');
  const form = await c.req('/admin/tiket/baru');
  const html = form.text;
  ok(form.status === 200, 'form Tiket Baru terbuka');
  ok((html.match(/data-cari-user/g) || []).length === 3, 'tiga komponen pencarian (pelanggan, layanan, penanganan)',
    String((html.match(/data-cari-user/g) || []).length));
  ok(/data-cari-label="pelanggan"/.test(html), 'komponen pencarian “Pelanggan”');
  ok(/data-cari-label="layanan"/.test(html), 'komponen pencarian “Layanan”');
  ok(/data-cari-label="teknisi"/.test(html), 'komponen pencarian “Penanganan/Teknisi”');
  ok(/assets\/js\/cari-user\.js/.test(html), 'skrip komponen pencarian dimuat');
  ok(/assets\/js\/tiket-baru\.js/.test(html), 'skrip penyaring layanan per pelanggan dimuat');
  ok(/data-pelanggan="/.test(html), 'opsi layanan membawa penanda pelanggan (untuk disaring)');

  /* --------------------------- 2) Penanganan hanya user karyawan */
  console.log('\n== 2) Penanganan hanya user karyawan ==');
  const blokTeknisi = (html.split('id="f-assigned_to"')[1] || '').split('</select>')[0];
  ok(/Joko Teknisi/.test(blokTeknisi), 'karyawan (teknisi) tampil di pilihan penanganan');
  ok(/Rina Kasir/.test(blokTeknisi), 'karyawan (kasir) tampil di pilihan penanganan');
  ok(!/andi_portal/.test(blokTeknisi) && !/data-nama="Andi Tiket"/.test(blokTeknisi),
    'akun ber-role pelanggan TIDAK muncul di pilihan penanganan', blokTeknisi.replace(/\s+/g, ' ').slice(0, 160));
  ok(/Jabatan/.test(blokTeknisi) || /Teknisi Lapangan/.test(blokTeknisi), 'jabatan karyawan ikut tampil sebagai keterangan');

  /* Pemilih teknisi lain diuji pada detail tiket di bagian 3 di bawah. */

  /* ------------------------- 3) Server menolak penugasan ke akun pelanggan */
  console.log('\n== 3) Server menolak penanganan ke akun pelanggan ==');
  const tok = c.csrf((await c.req('/admin/tiket/baru')).text);
  const tolak = await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Tiket uji penanganan pelanggan', kategori: 'gangguan',
    pelanggan_id: String(pA), layanan_id: String(layA1), prioritas: 'normal',
    assigned_to: String(akunPelanggan), sla_jam: '24'
  });
  const t1 = db.prepare("SELECT * FROM tiket WHERE judul = 'Tiket uji penanganan pelanggan'").get();
  ok(tolak.status === 302 && !!t1, 'tiket tetap dibuat');
  ok(t1 && t1.assigned_to == null, 'assigned_to tidak diisi akun pelanggan', t1 && String(t1.assigned_to));
  ok(t1 && t1.status === 'baru', 'status tiket tetap “baru” (belum ditugaskan)', t1 && t1.status);
  ok(/bukan karyawan/i.test(loc(tolak)), 'pesan menjelaskan penanganan diabaikan', loc(tolak).slice(0, 160));

  const tok2 = c.csrf((await c.req('/admin/tiket/baru')).text);
  const sukses = await c.post('/admin/tiket', {
    _csrf: tok2, judul: 'Tiket uji penanganan karyawan', kategori: 'gangguan',
    pelanggan_id: String(pB), layanan_id: String(layB1), prioritas: 'tinggi',
    assigned_to: String(tek1), sla_jam: '8'
  });
  const t2 = db.prepare("SELECT * FROM tiket WHERE judul = 'Tiket uji penanganan karyawan'").get();
  ok(sukses.status === 302 && t2 && Number(t2.assigned_to) === Number(tek1),
    'penanganan oleh karyawan tersimpan', t2 && String(t2.assigned_to));
  ok(t2 && t2.status === 'ditugaskan', 'status menjadi “ditugaskan”', t2 && t2.status);

  /* Pemilih teknisi di detail tiket (Ubah status & form Dispatch) memakai
     daftar karyawan yang sama. */
  const detail = await c.req(`/admin/tiket/${t2.id}`);
  ok(detail.status === 200, 'detail tiket terbuka', String(detail.status));
  const blokDetail = (detail.text.split('name="assigned_to"')[1] || '').split('</select>')[0];
  ok(/Joko Teknisi/.test(blokDetail), 'detail tiket menampilkan karyawan di pilihan teknisi');
  ok(!/andi_portal/.test(blokDetail), 'akun pelanggan tidak muncul di pilihan teknisi detail tiket',
    blokDetail.replace(/\s+/g, ' ').slice(0, 150));
  const blokDispatch = (detail.text.split('name="teknisi_id"')[1] || '').split('</select>')[0];
  ok(/Joko Teknisi/.test(blokDispatch), 'form dispatch (detail tiket) menampilkan karyawan');
  ok(!/andi_portal/.test(blokDispatch), 'form dispatch tidak menampilkan akun pelanggan');

  /* ----------------------------------------------- 4) perilaku di browser */
  console.log('\n== 4) Browser: ketik → hasil menyempit ==');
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

    await page.goto(BASE + '/admin/tiket/baru', { waitUntil: 'networkidle' });
    const wrap = (id) => page.locator(`[data-cari-user]:has(#${id})`);

    // Pelanggan: mengetik menyempitkan hasil
    const cariPel = page.locator('#f-cari-pelanggan_id');
    ok(await cariPel.count() === 1, 'kotak pencarian Pelanggan ada');
    await cariPel.click();
    await page.waitForTimeout(200);
    const semuaPel = await wrap('f-pelanggan_id').locator('.cari-user-baris').count();
    ok(semuaPel >= 2, 'semua pelanggan tampil sebelum mengetik', String(semuaPel));
    await cariPel.type('Bunga');
    await page.waitForTimeout(250);
    const pelBunga = await wrap('f-pelanggan_id').locator('.cari-user-baris').count();
    ok(pelBunga === 1, 'mengetik “Bunga” menyisakan 1 pelanggan', String(pelBunga));
    ok(/TKB002/.test(await wrap('f-pelanggan_id').locator('.cari-user-baris').first().innerText()),
      'hasil yang muncul adalah pelanggan yang dicari');
    await wrap('f-pelanggan_id').locator('.cari-user-baris').first().click();
    ok(await page.inputValue('#f-pelanggan_id') === String(pB), 'pelanggan terpilih masuk ke <select> (nilai form)',
      await page.inputValue('#f-pelanggan_id'));

    // Layanan mengikuti pelanggan
    await page.waitForTimeout(350);
    ok(/1 layanan milik pelanggan ini/.test(await page.locator('#layanan-info').innerText()),
      'keterangan jumlah layanan pelanggan tampil', await page.locator('#layanan-info').innerText());
    const cariLay = page.locator('#f-cari-layanan_id');
    await cariLay.click();
    await page.waitForTimeout(250);
    const barisLay = await wrap('f-layanan_id').locator('.cari-user-baris').allInnerTexts();
    ok(barisLay.length === 1, 'daftar layanan hanya milik pelanggan terpilih', String(barisLay.length));
    ok(/tkb00001/.test(barisLay.join(' ')), 'layanan pelanggan itu (tkb00001) yang tampil', barisLay.join(' | ').slice(0, 80));

    // Pencarian layanan menyempit saat mengetik
    await cariLay.type('tkb');
    await page.waitForTimeout(250);
    ok(await wrap('f-layanan_id').locator('.cari-user-baris').count() === 1, 'mengetik kode layanan menyaring hasil');

    // Ganti pelanggan → layanan lama dilepas & daftar mengikuti pelanggan baru
    await wrap('f-layanan_id').locator('.cari-user-baris').first().click();
    ok(await page.inputValue('#f-layanan_id') === String(layB1), 'layanan terpilih tersimpan di <select>',
      await page.inputValue('#f-layanan_id'));
    const cariPel2 = page.locator('#f-cari-pelanggan_id');
    await cariPel2.fill('');
    await cariPel2.click();
    await cariPel2.type('Andi');
    await page.waitForTimeout(250);
    await wrap('f-pelanggan_id').locator('.cari-user-baris').first().click();
    await page.waitForTimeout(350);
    ok(await page.inputValue('#f-layanan_id') === '', 'layanan lama dilepas saat pelanggan diganti');
    await page.locator('#f-cari-layanan_id').click();
    await page.waitForTimeout(250);
    const layA = await wrap('f-layanan_id').locator('.cari-user-baris').allInnerTexts();
    ok(layA.length === 2 && /tka0000/.test(layA.join(' ')), 'daftar layanan berganti ke layanan pelanggan baru',
      String(layA.length) + ' · ' + layA.join(' | ').slice(0, 60));

    // Penanganan: hanya karyawan, bisa dicari
    const cariTek = page.locator('#f-cari-assigned_to');
    await cariTek.click();
    await page.waitForTimeout(250);
    const semuaTek = await wrap('f-assigned_to').locator('.cari-user-baris').allInnerTexts();
    ok(semuaTek.length >= 2, 'pilihan penanganan berisi user karyawan', String(semuaTek.length));
    ok(!semuaTek.join(' ').includes('andi_portal'), 'akun pelanggan tidak muncul di daftar penanganan',
      semuaTek.map(x => x.replace(/\s+/g, ' ')).join(' | ').slice(0, 120));
    await cariTek.type('Joko');
    await page.waitForTimeout(250);
    const tekJoko = await wrap('f-assigned_to').locator('.cari-user-baris').count();
    ok(tekJoko === 1, 'mengetik nama teknisi menyaring daftar penanganan', String(tekJoko));
    await wrap('f-assigned_to').locator('.cari-user-baris').first().click();
    ok(await page.inputValue('#f-assigned_to') === String(tek1), 'teknisi terpilih masuk ke <select>',
      await page.inputValue('#f-assigned_to'));
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/tiket-baru-cari.png`, fullPage: false });

    // Nilai benar-benar ikut terkirim bersamaan
    const fd = await page.evaluate(() => {
      const f = document.querySelector('form[action$="/admin/tiket"]');
      const o = {};
      new FormData(f).forEach((v, k) => { if (['pelanggan_id', 'layanan_id', 'assigned_to'].includes(k)) o[k] = v; });
      return o;
    });
    ok(fd.pelanggan_id === String(pA) && fd.assigned_to === String(tek1),
      'FormData membawa pelanggan & penanganan hasil pencarian', JSON.stringify(fd));

    // Mobile tanpa overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/admin/tiket/baru', { waitUntil: 'networkidle' });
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

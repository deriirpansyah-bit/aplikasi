'use strict';

/**
 * Uji: **Promo “Paket Tahunan & Paket Bulanan — Bayar Langsung”**.
 *
 * Permintaan pemilik aplikasi: *“promo = tambahkan pengaturan promo ‘Paket Tahunan & Paket Bulanan Bayar Langsung’.
 * Studi kasus: jika pelanggan promo 1 tahun maka bayar harga promo tahunan — contoh harga diisi manual 950000, maka
 * pelanggan dalam 12 bulan status lunas; jika sudah melewati 12 bulan maka pelanggan kembali ke harga paket normal
 * mengikuti paket layanan. Atau jika promo 6 bulan maka bayar harga promo (isi manual 600000), maka dalam 6 bulan
 * status lunas; setelah 6 bulan kembali ke harga paket normal.”*
 *
 * Yang diperiksa:
 *  A) Program promo menyimpan **jenis** (diskon/tahunan/bulanan) + **total harga** manual; harga per bulan
 *     diturunkan dari total (dibulatkan ke bawah, sisa pembagian ditaruh di bulan pertama).
 *  B) Menerapkan **Paket Tahunan 950.000** → 12 invoice (bulan mulai..+11) dibuat & **LUNAS** semua,
 *     total kas = tepat 950.000, dan sisa pembulatan tidak hilang.
 *  C) **Paket Bulanan 6 bulan 600.000** → 6 invoice lunas, total kas 600.000.
 *  D) Setelah masa promo lewat → harga kembali ke **paket normal** (promo otomatis tidak berlaku lagi),
 *     dan generate massal berikutnya memakai harga normal.
 *  E) Generate massal untuk periode di dalam masa promo **tidak** membuat invoice kedua (idempoten).
 *  F) Validasi: total wajib diisi, total harus lebih murah dari normal×durasi, Paket Tahunan selalu 12 bulan,
 *     nama promo unik.
 *  G) Halaman Promo (browser): field jenis/total tampil, durasi terkunci 12 untuk tahunan, pratinjau harga
 *     (total, per bulan, hemat, kembali normal), tabel menampilkan badge jenis & jumlah invoice lunas.
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.tpromo
 *   cd billingnet && (BC_DATA_DIR=.../.tpromo PORT=5911 TZ=Asia/Jakarta node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.tpromo TEST_BASE=http://127.0.0.1:5911 SHOT_DIR=/tmp/shots \
 *     node tests/promo-bayar-langsung.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5911';
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

const promo = require('../src/lib/promo');
const billing = require('../src/lib/billing');
const waktu = require('../src/lib/waktu');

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
const HARI = waktu.hariIni();
const PERIODE = HARI.slice(0, 7);

function pelangganLayanan(kode, namaElemen) {
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,1,?)`).run(kode, namaElemen, '0812' + String(Math.floor(Math.random() * 90000000) + 10000000),
    HARI, now).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES (?,?,?,?,?,10,'aktif')`).run(kode, pel, paket.id, paket.harga, HARI).lastInsertRowid;
  return { pel, lay };
}
const kasTotal = () => db.prepare("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE sumber='tagihan'").get().v;
const kasUntuk = (layananId) => db.prepare(`SELECT COALESCE(SUM(k.nominal),0) AS v FROM keuangan k
  JOIN tagihan t ON t.id = k.ref_id WHERE k.ref_tipe = 'tagihan' AND t.layanan_id = ?`).get(layananId).v;
const tagihanLayanan = (layananId) => db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? ORDER BY periode').all(layananId);

(async () => {
  console.log('== Persiapan ==');
  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');
  ok(!!paket && Number(paket.harga) > 0, 'paket uji tersedia', paket.nama);

  /* ----------------------------------------- A) aturan pembagian total */
  console.log('\n== A) Aturan harga bayar langsung ==');
  ok(promo.bayarLangsung('tahunan') && promo.bayarLangsung('bulanan') && !promo.bayarLangsung('diskon'),
    'jenis tahunan/bulanan = bayar langsung, diskon bukan');
  ok(promo.labelJenis('tahunan') === 'Paket Tahunan' && promo.labelJenis('bulanan') === 'Paket Bulanan',
    'label jenis terbaca jelas');
  const bagi12 = promo.bagiTotal({ harga_total: 950000, durasi_bulan: 12 });
  ok(bagi12.perBulan === 79166 && bagi12.sisa === 8, '950.000 / 12 → 79.166 per bulan (sisa 8 di bulan pertama)',
    JSON.stringify(bagi12));
  ok(promo.nominalBulan({ harga_total: 950000, durasi_bulan: 12 }, 0) === 79174,
    'bulan pertama menampung sisa pembulatan (79.174)');
  const jumlah12 = Array.from({ length: 12 }, (_, i) => promo.nominalBulan({ harga_total: 950000, durasi_bulan: 12 }, i))
    .reduce((a, b) => a + b, 0);
  ok(jumlah12 === 950000, 'jumlah 12 invoice = tepat 950.000 (tidak ada rupiah hilang)', String(jumlah12));

  /* --------------------------------- B) Paket Tahunan 950.000 / 12 bulan */
  console.log('\n== B) Paket Tahunan: 12 bulan LUNAS ==');
  const tahunanId = db.prepare(`INSERT INTO promo (nama, paket_id, durasi_bulan, harga_promo, jenis, harga_total, aktif, created_at)
    VALUES ('Paket Tahunan 1 Tahun', ?, 12, ?, 'tahunan', 950000, 1, ?)`)
    .run(paket.id, Math.floor(950000 / 12), now).lastInsertRowid;
  const a = pelangganLayanan('prm00001', 'Pelanggan Tahunan');
  const outA = promo.terapkan({ promo_id: tahunanId, layanan_id: a.lay, mulai: HARI, user: 'uji' });
  ok(outA.ok, 'promo tahunan diterapkan', outA.message && outA.message.slice(0, 90));
  const tagA = tagihanLayanan(a.lay);
  ok(tagA.length === 12, '12 invoice dibuat (satu per bulan)', String(tagA.length));
  ok(tagA.every(t => t.status === 'lunas'), 'SEMUA invoice berstatus LUNAS',
    JSON.stringify(tagA.filter(t => t.status !== 'lunas').map(t => t.periode)));
  ok(tagA.every(t => Number(t.dibayar) >= Number(t.total)), 'setiap invoice terbayar penuh');
  ok(tagA[0].periode === PERIODE, 'invoice pertama = periode mulai', tagA[0].periode);
  ok(tagA[11].periode === require('../src/lib/util').periodAdd(PERIODE, 11),
    'invoice terakhir = bulan ke-12', tagA[11].periode);
  ok(kasUntuk(a.lay) === 950000, 'kas masuk = tepat Rp 950.000', String(kasUntuk(a.lay)));
  ok(Number(tagA.reduce((n, t) => n + Number(t.total), 0)) === 950000,
    'total seluruh invoice = 950.000', String(tagA.reduce((n, t) => n + Number(t.total), 0)));
  ok(/LUNAS/i.test(outA.message) && /950\.000/.test(outA.message),
    'pesan hasil menyebut lunas & nominal', outA.message.slice(0, 150));
  const rowA = db.prepare('SELECT * FROM promo_langganan WHERE layanan_id = ? AND status = ?').get(a.lay, 'aktif');
  ok(rowA && Number(rowA.jumlah_tagihan) === 12 && Number(rowA.total_dibayar) === 950000,
    'penerapan mencatat 12 invoice & total dibayar', rowA && `${rowA.jumlah_tagihan}/${rowA.total_dibayar}`);
  ok(rowA && rowA.jenis === 'tahunan', 'jenis penerapan tersimpan (tahunan)', rowA && rowA.jenis);

  /* --------------------------------- C) Paket Bulanan 600.000 / 6 bulan */
  console.log('\n== C) Paket Bulanan: 6 bulan LUNAS ==');
  const bulananId = db.prepare(`INSERT INTO promo (nama, paket_id, durasi_bulan, harga_promo, jenis, harga_total, aktif, created_at)
    VALUES ('Paket Bulanan 6 Bulan', ?, 6, ?, 'bulanan', 600000, 1, ?)`)
    .run(paket.id, Math.floor(600000 / 6), now).lastInsertRowid;
  const b = pelangganLayanan('prm00002', 'Pelanggan Bulanan');
  const outB = promo.terapkan({ promo_id: bulananId, layanan_id: b.lay, mulai: HARI, user: 'uji' });
  ok(outB.ok, 'promo bulanan diterapkan', outB.message && outB.message.slice(0, 90));
  const tagB = tagihanLayanan(b.lay);
  ok(tagB.length === 6, '6 invoice dibuat', String(tagB.length));
  ok(tagB.every(t => t.status === 'lunas'), 'keenam invoice LUNAS');
  ok(kasUntuk(b.lay) === 600000, 'kas masuk = tepat Rp 600.000', String(kasUntuk(b.lay)));
  ok(tagB.every(t => Number(t.total) === 100000), 'per bulan Rp 100.000 (600.000 / 6)',
    JSON.stringify(tagB.map(t => t.total)));

  /* ---------------------------- D) setelah masa promo kembali ke normal */
  console.log('\n== D) Setelah masa promo kembali ke harga paket normal ==');
  const layA = db.prepare('SELECT * FROM layanan WHERE id = ?').get(a.lay);
  ok(promo.untukLayanan(a.lay, require('../src/lib/util').periodAdd(PERIODE, 11)) !== null,
    'periode ke-12 masih di dalam masa promo');
  ok(promo.untukLayanan(a.lay, require('../src/lib/util').periodAdd(PERIODE, 12)) === null,
    'bulan ke-13 SUDAH di luar masa promo');
  const hDalam = billing.hitungTagihan(layA, { periode: PERIODE });
  const hLuar = billing.hitungTagihan(layA, { periode: require('../src/lib/util').periodAdd(PERIODE, 12) });
  ok(hDalam.promo && Number(hDalam.jumlah) > 0, 'harga dalam masa promo memakai promo',
    JSON.stringify({ jumlah: hDalam.jumlah, promo: hDalam.promo_nama }));
  ok(Number(hLuar.jumlah) === Number(paket.harga),
    'harga setelah masa promo = harga paket normal', `${hLuar.jumlah} vs ${paket.harga}`);
  /* Generate massal bulan ke-13 → harga normal. */
  const periodeAfter = require('../src/lib/util').periodAdd(PERIODE, 12);
  const gen = billing.generateMassal(periodeAfter, { layanan_id: a.lay });
  const tagAfter = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? AND periode = ?').get(a.lay, periodeAfter);
  ok(gen.dibuat >= 1 && tagAfter && Number(tagAfter.jumlah) === Number(paket.harga),
    'generate massal bulan ke-13 memakai harga paket normal',
    tagAfter && `jumlah ${tagAfter.jumlah}`);
  ok(tagAfter && tagAfter.status === 'belum', 'invoice setelah promo kembali normal (belum lunas)', tagAfter && tagAfter.status);

  /* ------------------------------ E) idempoten: tidak ada invoice ganda */
  console.log('\n== E) Generate ulang dalam masa promo tidak menggandakan invoice ==');
  const sebelum = tagihanLayanan(a.lay).length;
  const gen2 = billing.generateMassal(PERIODE, { layanan_id: a.lay });
  const sesudah = tagihanLayanan(a.lay).length;
  ok(sesudah === sebelum, 'jumlah invoice tidak bertambah', `${sebelum} → ${sesudah}`);
  ok(gen2.dilewati >= 1, 'generate melaporkan invoice dilewati (sudah ada)', String(gen2.dilewati));

  /* ------------------------------------------ F) validasi & normalisasi */
  console.log('\n== F) Validasi program promo (HTTP) ==');
  const tok = async () => c.csrf((await c.req('/admin/promo')).text);
  const dasarPromo = { nama: 'Promo Validasi', paket_id: String(paket.id), aktif: '1', jenis: 'tahunan' };

  const tanpaTotal = await c.post('/admin/promo', { ...dasarPromo, _csrf: await tok(), harga_total: '' });
  ok(tanpaTotal.status === 302 && /Total harga paket/i.test(loc(tanpaTotal)),
    'total kosong untuk bayar langsung ditolak', loc(tanpaTotal).slice(0, 130));

  const terlaluMahal = await c.post('/admin/promo', {
    ...dasarPromo, _csrf: await tok(), harga_total: String(Number(paket.harga) * 12)
  });
  ok(terlaluMahal.status === 302 && /tidak lebih murah/i.test(loc(terlaluMahal)),
    'total ≥ harga normal × durasi ditolak', loc(terlaluMahal).slice(0, 140));

  const tahunanSimpan = await c.post('/admin/promo', {
    ...dasarPromo, _csrf: await tok(), nama: 'Tahunan Diskon 1 Tahun', harga_total: '900000', durasi_bulan: '3'
  });
  const prTahunan = db.prepare("SELECT * FROM promo WHERE nama = 'Tahunan Diskon 1 Tahun'").get();
  ok(tahunanSimpan.status === 302 && prTahunan && Number(prTahunan.durasi_bulan) === 12,
    'Paket Tahunan dipaksa 12 bulan (walau form kirim 3)', prTahunan && String(prTahunan.durasi_bulan));
  ok(prTahunan && Number(prTahunan.harga_total) === 900000 && Number(prTahunan.harga_promo) === 75000,
    'harga per bulan diturunkan dari total (900.000 / 12 = 75.000)',
    prTahunan && `${prTahunan.harga_total}/${prTahunan.harga_promo}`);

  const bulananSimpan = await c.post('/admin/promo', {
    ...dasarPromo, _csrf: await tok(), nama: 'Bulanan 6 Bulan Uji', jenis: 'bulanan',
    durasi_bulan: '6', harga_total: '660000'
  });
  const prBulanan = db.prepare("SELECT * FROM promo WHERE nama = 'Bulanan 6 Bulan Uji'").get();
  ok(bulananSimpan.status === 302 && prBulanan && Number(prBulanan.harga_total) === 660000
    && Number(prBulanan.harga_promo) === 110000,
    'Paket Bulanan menyimpan total & harga per bulan', prBulanan && `${prBulanan.harga_total}/${prBulanan.harga_promo}`);

  const namaGanda = await c.post('/admin/promo', {
    ...dasarPromo, _csrf: await tok(), nama: 'Tahunan Diskon 1 Tahun', harga_total: '800000'
  });
  ok(namaGanda.status === 302 && /sudah digunakan/i.test(loc(namaGanda)), 'nama promo tetap unik');

  /* promo diskon (perilaku lama) tidak berubah */
  const diskonId = db.prepare(`INSERT INTO promo (nama, paket_id, durasi_bulan, harga_promo, jenis, harga_total, aktif, created_at)
    VALUES ('Promo Diskon Bulanan Lama', ?, 3, 100000, 'diskon', 0, 1, ?)`).run(paket.id, now).lastInsertRowid;
  const d = pelangganLayanan('prm00003', 'Pelanggan Diskon');
  const outD = promo.terapkan({ promo_id: diskonId, layanan_id: d.lay, mulai: HARI, user: 'uji' });
  ok(outD.ok && /100\.000\/bulan/.test(outD.message), 'promo diskon lama tetap berjalan seperti sebelumnya',
    outD.message.slice(0, 120));
  ok(tagihanLayanan(d.lay).length === 0, 'promo diskon TIDAK membuat invoice di muka');

  /* ---------------------------------------------- G) halaman promo (UI) */
  console.log('\n== G) Halaman Promo di browser ==');
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1366, height: 1000 }, locale: 'id-ID' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(BASE + '/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
    await page.goto(BASE + '/admin/promo', { waitUntil: 'networkidle' });

    ok(await page.locator('#f-jenis').count() === 1, 'form promo punya pilihan Jenis promo');
    ok(await page.locator('#f-harga_total').count() === 1, 'isian “Total harga paket” ada');
    ok(await page.locator('#f-jenis option[value="tahunan"]').count() === 1
      && await page.locator('#f-jenis option[value="bulanan"]').count() === 1,
      'pilihan Paket Tahunan & Paket Bulanan tersedia');

    /* Pilih Tahunan → durasi terkunci 12, field total tampil, preview benar. */
    await page.selectOption('#f-jenis', 'tahunan');
    await page.selectOption('#f-paket_id', String(paket.id));
    await page.waitForTimeout(200);
    ok(await page.locator('#f-durasi_bulan').inputValue() === '12', 'durasi otomatis 12 untuk Paket Tahunan',
      await page.locator('#f-durasi_bulan').inputValue());
    ok(await page.locator('#f-durasi_bulan').getAttribute('readonly') !== null, 'durasi terkunci (readonly)');
    ok(await page.locator('#f-harga_total').isVisible(), 'isian total harga tampil');
    ok(!(await page.locator('#f-harga_promo').isVisible()), 'isian harga promo per bulan disembunyikan');

    await page.fill('#f-harga_total', '950000');
    await page.waitForTimeout(250);
    const preview = await page.locator('#pratinjau-promo').innerText();
    ok(/79\.166/.test(preview), 'pratinjau menampilkan harga per bulan (79.166)', preview.replace(/\s+/g, ' ').slice(0, 160));
    ok(/950\.000/.test(preview), 'pratinjau menampilkan total 950.000');
    ok(/kembali .*150\.000/.test(preview.replace(/\s+/g, ' ')), 'pratinjau menyebut kembali ke harga normal',
      preview.replace(/\s+/g, ' ').slice(0, 200));

    /* Pilih Bulanan → durasi bisa diubah. */
    await page.selectOption('#f-jenis', 'bulanan');
    await page.waitForTimeout(200);
    ok(await page.locator('#f-durasi_bulan').getAttribute('readonly') === null,
      'durasi bisa diubah untuk Paket Bulanan');
    await page.fill('#f-durasi_bulan', '6');
    await page.fill('#f-harga_total', '600000');
    await page.waitForTimeout(250);
    const preview6 = await page.locator('#pratinjau-promo').innerText();
    ok(/100\.000/.test(preview6), 'pratinjau 6 bulan → 100.000/bulan', preview6.replace(/\s+/g, ' ').slice(0, 160));

    /* Kembali ke diskon → field harga promo per bulan tampil lagi. */
    await page.selectOption('#f-jenis', 'diskon');
    await page.waitForTimeout(200);
    ok(await page.locator('#f-harga_promo').isVisible(), 'jenis diskon → isian harga promo per bulan tampil');
    ok(!(await page.locator('#f-harga_total').isVisible()), 'jenis diskon → isian total disembunyikan');

    /* Tabel & penerapan menampilkan jenis + invoice lunas. */
    const teksTabel = await page.locator('#tabel-promo').innerText();
    ok(/Paket Tahunan/.test(teksTabel) && /Paket Bulanan/.test(teksTabel), 'tabel promo menampilkan badge jenis');
    const teksPenerapan = await page.locator('#tabel-penerapan').innerText();
    ok(/12 invoice lunas/.test(teksPenerapan), 'tabel penerapan menyebut 12 invoice lunas',
      teksPenerapan.replace(/\s+/g, ' ').slice(0, 200));
    ok(/950\.000/.test(teksPenerapan), 'tabel penerapan menyebut total dibayar 950.000');
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/promo-bayar-langsung.png`, fullPage: false });

    /* Mobile tanpa overflow */
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/admin/promo', { waitUntil: 'networkidle' });
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'halaman promo tidak overflow di 390px', JSON.stringify(lebar));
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

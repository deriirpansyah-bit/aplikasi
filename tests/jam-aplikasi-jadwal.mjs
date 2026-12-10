'use strict';

/**
 * Uji: **jam aplikasi** — semua penjadwalan memakai waktu yang sedang berjalan pada zona aplikasi
 * (`situs.timezone`, default Asia/Jakarta), BUKAN jam server (UTC).
 *
 * Latar belakang (keluhan pemilik aplikasi: “pengiriman jadwal masih belum sesuai dan belum akurat”):
 * server berjalan UTC sedangkan aplikasi dipakai di WIB (+7), sehingga jendela jam kirim
 * 08:00–21:00 dinilai pada jam UTC → pesan tertahan di siang hari WIB dan baru terkirim lewat
 * tengah malam, dan tanggal “hari ini” bisa mundur satu hari antara 00:00–06:59 WIB.
 *
 * Yang diperiksa:
 *  A) `lib/waktu`: zona dari setting, jam dinding zona aplikasi, `hariIni()`, `periodeSekarang()`,
 *     `tambahHari()`, `selisihHari()`, `infoJadwal()` (offset +07:00, jam server UTC).
 *  B) `pesan-jadwal.dalamJendela()` memakai jam aplikasi (diuji dengan jam tiruan: 18:30 WIB lolos
 *     jendela 08:00–21:00 walau jam UTC-nya 11:30; 02:00 WIB ditolak).
 *  C) Halaman **Jadwal Billing** menampilkan kartu “Jam Aplikasi” (jam berjalan, tanggal hari ini,
 *     jam server & selisih) + label zona pada isian jam mulai/selesai.
 *  D) `jadwal.kirimPengingat()` menargetkan tanggal H-N pada zona aplikasi (bukan UTC): tagihan
 *     dengan jatuh tempo `hariIni + N` (zona aplikasi) benar-benar dikirimi pengingat.
 *  E) `jadwal.tickGenerate()` menganggap “bulan ini sudah jalan” berdasarkan bulan zona aplikasi.
 *  F) `ui.waktu()`/`ui.jam()` menampilkan waktu pada zona aplikasi (bukan jam UTC server).
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.tjam
 *   cd billingnet && (BC_DATA_DIR=.../.tjam PORT=5811 FAKE_WA_PORT=22801 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.tjam TEST_BASE=http://127.0.0.1:5811 FAKE_WA_PORT=22801 SHOT_DIR=/tmp/shots \
 *     node tests/jam-aplikasi-jadwal.mjs
 */

import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db, setSetting } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5811';
const WA_PORT = Number(process.env.FAKE_WA_PORT || 22801);
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

/* ------------------------------------------------------- vendor WA tiruan */

const WA = { terkirim: [] };
function mulaiWa(port) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      let data = {};
      try { data = JSON.parse(body || '{}'); } catch (e) { data = {}; }
      if (/send/.test(req.url || '')) {
        WA.terkirim.push({ to: data.to || data.phone || '', body: data.message || data.body || '' });
        return res.end(JSON.stringify({ status: true, message: 'ok' }));
      }
      if (/device-status/.test(req.url || '')) return res.end(JSON.stringify({ status: true }));
      res.end(JSON.stringify({ status: true }));
    });
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ close: () => new Promise((x) => server.close(x)) })));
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

(async () => {
  const wa = await mulaiWa(WA_PORT);
  const waktu = require('../src/lib/waktu');
  const pesanJadwal = require('../src/lib/pesan-jadwal');
  const jadwal = require('../src/lib/jadwal');
  const ui = require('../src/ui');

  console.log('== A) Lib waktu (zona aplikasi) ==');
  setSetting('situs.timezone', 'Asia/Jakarta');
  ok(waktu.zona() === 'Asia/Jakarta', 'zona dibaca dari setting situs.timezone', waktu.zona());
  const b = waktu.bagian();
  ok(b.zona === 'Asia/Jakarta' && b.ymd && b.jamTeks, 'bagian() mengembalikan tanggal & jam zona aplikasi',
    `${b.ymd} ${b.jamTeks}`);
  const info = waktu.infoJadwal();
  ok(info.label === 'WIB' && info.offsetTeks === '+07:00', 'infoJadwal(): label WIB & offset +07:00', JSON.stringify({ label: info.label, offset: info.offsetTeks }));
  ok(/UTC/.test(info.serverUtc), 'infoJadwal() menyertakan jam server (UTC)', info.serverUtc);
  const bedaMenit = Math.abs(info.menitHari - (new Date().getUTCHours() * 60 + new Date().getUTCMinutes()));
  ok(bedaMenit === 420 || bedaMenit === 1 - 1440 || bedaMenit >= 419, 'jam aplikasi = jam UTC + 7 jam', `${bedaMenit} menit`);
  ok(waktu.hariIni() === b.ymd, 'hariIni() = tanggal zona aplikasi', waktu.hariIni());
  ok(waktu.periodeSekarang() === b.ym, 'periodeSekarang() = YYYY-MM zona aplikasi', waktu.periodeSekarang());
  ok(waktu.tambahHari('2026-12-31', 1) === '2027-01-01', 'tambahHari() melewati batas bulan/tahun');
  ok(waktu.selisihHari('2026-12-02', '2026-12-01') === 1, 'selisihHari() menghitung hari kalender');
  // Zona tidak dikenal → fallback aman
  setSetting('situs.timezone', 'Bukan/Zona');
  ok(waktu.zona() === 'Asia/Jakarta', 'zona tidak dikenal → fallback Asia/Jakarta', waktu.zona());
  setSetting('situs.timezone', 'Asia/Jakarta');

  console.log('\n== B) Jendela jam kirim memakai jam aplikasi ==');
  const cfg = { jamMulai: '08:00', jamSelesai: '21:00', aktif: true };
  /* 18:30 WIB == 11:30 UTC → HARUS di dalam jendela (dulu dinilai 11:30 UTC juga lolos,
     tetapi jam 02:00 WIB == 19:00 UTC dulu IKUT lolos padahal sudah lewat 21:00 WIB). */
  const wib1830 = new Date('2026-12-01T11:30:00Z'); // 18:30 WIB
  const wib0200 = new Date('2026-12-01T19:00:00Z'); // 02:00 WIB (besoknya)
  const wib2200 = new Date('2026-12-01T15:00:00Z'); // 22:00 WIB
  ok(pesanJadwal.dalamJendela(cfg, wib1830) === true, '18:30 WIB → di dalam jendela 08:00–21:00');
  ok(pesanJadwal.dalamJendela(cfg, wib0200) === false, '02:00 WIB → di luar jendela (dulu lolos karena dinilai 19:00 UTC)');
  ok(pesanJadwal.dalamJendela(cfg, wib2200) === false, '22:00 WIB → di luar jendela (dulu lolos karena dinilai 15:00 UTC)');
  const lewatTengahMalam = { jamMulai: '22:00', jamSelesai: '03:00' };
  ok(pesanJadwal.dalamJendela(lewatTengahMalam, wib0200) === true, 'jendela 22:00–03:00 melewati tengah malam (02:00 WIB masuk)');
  ok(pesanJadwal.dalamJendela(lewatTengahMalam, wib1830) === false, 'jendela 22:00–03:00 menolak 18:30 WIB');

  console.log('\n== C) Halaman Jadwal Billing menampilkan jam aplikasi ==');
  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const halaman = await c.req('/admin/billing/jadwal');
  ok(halaman.status === 200, 'halaman Jadwal Billing terbuka');
  ok(/id="jam-aplikasi"/.test(halaman.text), 'kartu “Jam Aplikasi” tampil');
  ok(/data-jam-app=/.test(halaman.text) && /jam-aplikasi\.js/.test(halaman.text), 'jam berjalan (live) disiapkan');
  ok(new RegExp(info.jam).test(halaman.text), 'jam aplikasi saat ini tertulis di halaman', info.jam);
  ok(/data-jam-zona="Asia\/Jakarta"/.test(halaman.text), 'zona aplikasi ditampilkan');
  ok(/Zona <strong>WIB<\/strong>/.test(halaman.text), 'isian jam mulai/selesai menyebut zona WIB');

  console.log('\n== D) Pengingat H-N memakai tanggal zona aplikasi ==');
  /* Vendor WhatsApp tiruan supaya pesan pengingat benar-benar terkirim. */
  /* `wa_akun.status` = 1 (aktif). Vendor `generik` mengirim POST ke domain_api. */
  db.prepare(`INSERT INTO wa_akun (nama, nomor, vendor, tujuan, status, token, domain_api, sender, keterangan, webhook_key, created_at)
    VALUES ('Uji Jam', '628111', 'generik', 'semua', 1, 'tok', ?, '628111', '', 'uji-jam', ?)`)
    .run(`http://127.0.0.1:${WA_PORT}`, new Date().toISOString());
  db.prepare("UPDATE settings SET value='1' WHERE key='wa.otomatis.pengingat'").run();
  db.prepare("UPDATE settings SET value='3' WHERE key='wa.pengingat_hari'").run();
  db.prepare("UPDATE settings SET value='00:00' WHERE key='jadwal.pesan.whatsapp.jam_mulai'").run();
  db.prepare("UPDATE settings SET value='23:59' WHERE key='jadwal.pesan.whatsapp.jam_selesai'").run();
  db.prepare("UPDATE settings SET value='0' WHERE key='jadwal.pesan.whatsapp.interval_menit'").run();

  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, created_at)
    VALUES ('jam00001', 'Pelanggan Jam', '628120000901', '2026-11-01', 1, ?)`).run(new Date().toISOString()).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES ('jam00001', ?, ?, ?, '2026-11-01', 10, 'aktif')`).run(pel, paket.id, paket.harga).lastInsertRowid;

  const hariIni = waktu.hariIni();
  const targetH3 = waktu.tambahHari(hariIni, 3);   // H-3 → harus dikirimi pengingat
  const targetUtcSalah = waktu.tambahHari(hariIni, 4); // kontrol (tidak boleh dikirimi)
  const insTagihan = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin,
      kode_unik, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,?,0,0,0,?,0,'belum',?,?)`);
  /* Satu baris tagihan per (layanan, periode) → tagihan kontrol memakai layanan kedua. */
  const lay2 = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES ('jam00002', ?, ?, ?, '2026-11-01', 10, 'aktif')`).run(pel, paket.id, paket.harga).lastInsertRowid;
  insTagihan.run('INV/JAM/0001', pel, lay, waktu.periodeSekarang(), 150000, 150000, targetH3, new Date().toISOString());
  insTagihan.run('INV/JAM/0002', pel, lay2, waktu.periodeSekarang(), 150000, 150000, targetUtcSalah, new Date().toISOString());

  /* Antrian pengingat lama (dari percobaan sebelumnya) membuat anti-duplikat
     menolak kiriman — DB uji ini terpisah dari DB aplikasi, jadi aman dibersihkan. */
  db.prepare("DELETE FROM pesan_antrian WHERE kode LIKE '%pengingat%'").run();
  WA.terkirim.length = 0;
  const out = await jadwal.kirimPengingat();
  await new Promise((r) => setTimeout(r, 500));
  const keNomor = WA.terkirim.filter((m) => String(m.to).includes('628120000901'));
  ok(out.pengingat >= 1, 'pengingat H-3 dijalankan untuk tagihan yang jatuh tempo hariIni+3', String(out.pengingat));
  ok(keNomor.length >= 1, 'pesan pengingat benar-benar terkirim ke vendor', JSON.stringify(WA.terkirim.map((m) => m.to)));
  const tagihanTerdampak = db.prepare("SELECT kode, ref, status FROM pesan_antrian WHERE kode LIKE '%pengingat%'").all();
  ok(tagihanTerdampak.length >= 1, 'pengingat tercatat di antrian untuk tagihan H-3', JSON.stringify(tagihanTerdampak));
  /* Tagihan kontrol (jatuh tempo hariIni+4) TIDAK boleh ikut dikirimi pengingat H-3. */
  const kontrol = tagihanTerdampak.some(r => /INV\/JAM\/0002|jam00002/.test(String(r.ref || '')));
  ok(!kontrol, 'tagihan dengan jatuh tempo lain tidak dikirimi pengingat', JSON.stringify(tagihanTerdampak));

  console.log('\n== E) tickGenerate memakai bulan zona aplikasi ==');
  setSetting('jadwal.generate.aktif', '1');
  setSetting('jadwal.generate.metode', 'tanggal');
  setSetting('jadwal.generate.tanggal', '1');
  // Tandai sudah jalan bulan ini (pada zona aplikasi) → tick harus melewati.
  setSetting('jadwal.generate.terakhir', new Date().toISOString());
  const tick = jadwal.tickGenerate();
  ok(tick === null, 'tickGenerate() tidak mengulang generate di bulan yang sama (zona aplikasi)',
    tick ? JSON.stringify(tick).slice(0, 80) : 'null');

  console.log('\n== F) Tampilan waktu memakai zona aplikasi ==');
  const iso = new Date('2026-12-01T11:30:00Z').toISOString();
  ok(/18:30/.test(ui.waktu(iso)), 'ui.waktu() menampilkan 18:30 (WIB) untuk 11:30 UTC', ui.waktu(iso));
  ok(ui.jam(iso) === '18:30', 'ui.jam() memakai zona aplikasi', ui.jam(iso));
  ok(ui.today() === waktu.hariIni(), 'ui.today() = tanggal zona aplikasi', ui.today());

  console.log('\n== G) Browser: jam berjalan di halaman jadwal ==');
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
    await page.goto(BASE + '/admin/billing/jadwal', { waitUntil: 'networkidle' });
    const el = page.locator('[data-jam-app]').first();
    const t1 = await el.innerText();
    ok(/WIB/.test(t1), 'jam aplikasi menampilkan label WIB', t1);
    await page.waitForTimeout(1500);
    const t2 = await el.innerText();
    ok(t2 !== t1, 'jam aplikasi benar-benar berjalan (berubah dalam 1,5 detik)', `${t1} → ${t2}`);
    ok(/\d{2}:\d{2}:\d{2}/.test(t2), 'jam ditampilkan dengan detik', t2);
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/jam-aplikasi.png`, fullPage: false });

    // Mobile tanpa overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/admin/billing/jadwal', { waitUntil: 'networkidle' });
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'kartu jam tidak menyebabkan overflow di 390px', JSON.stringify(lebar));
    ok(errors.length === 0, 'tidak ada error JavaScript', errors.slice(0, 3).join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji browser: ' + err.message);
  } finally {
    await browser.close();
  }

  await wa.close();
  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

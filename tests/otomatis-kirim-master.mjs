'use strict';

/**
 * Uji: **Master Data → Otomatis Kirim** (tambah/edit/hapus + benar-benar mengirim otomatis).
 *
 * Permintaan pemilik aplikasi: *“tambahkan pengaturan Hapus/Edit/Tambah ‘otomatis kirim’ di Master Data,
 * fungsi untuk mengatur pesan otomatis kirim ke pelanggan lengkap dengan pengaturannya, pastikan ‘otomatis kirim’
 * berfungsi mengirim otomatis sesuai pengaturan yang diatur.”*
 *
 * Yang diperiksa:
 *  A) Tabel `wa_otomatis` ter-seed dari daftar bawaan (semua kejadian lama tetap ada) + 1 contoh tambahan.
 *  B) Halaman Master Data → Otomatis Kirim: daftar aturan, form tambah, filter, tombol Kirim sekarang/Edit/Hapus.
 *  C) **Tambah** aturan tambahan (pemicu `tagihan_baru`, sasaran grup) → baris tersimpan & tampil.
 *  D) **BERFUNGSI**: saat invoice baru dibuat, aturan tambahan benar-benar mengirim pesan ke grup (vendor tiruan
 *     menerima isi template). Aturan yang **nonaktif** tidak mengirim.
 *  E) **Edit**: mengubah sasaran ke pelanggan → pesan berikutnya dikirim ke nomor pelanggan (bukan grup).
 *  F) Tombol **Kirim sekarang** mengirim pesan uji (vendor menerima) tanpa menunggu kejadian.
 *  G) **Hapus**: aturan tambahan bisa dihapus; aturan **bawaan** ditolak dengan penjelasan.
 *  H) Halaman Template Pesan membaca daftar dari tabel → aturan baru muncul & centangnya mengaktifkan
 *     pengiriman (`notif.aktif` membaca tabel, bukan hanya settings).
 *  I) Bawaan yang dinonaktifkan di Master Data benar-benar tidak dikirim.
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.totk
 *   cd billingnet && (BC_DATA_DIR=.../.totk PORT=6411 FAKE_WA_PORT=22921 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.totk TEST_BASE=http://127.0.0.1:6411 FAKE_WA_PORT=22921 SHOT_DIR=/tmp/shots \
 *     node tests/otomatis-kirim-master.mjs
 */

import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db, setSetting } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6411';
const WA_PORT = Number(process.env.FAKE_WA_PORT || 22921);
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

/* ------------------------------------------- vendor StarSender tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-OTK-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const auth = String(req.headers.authorization || '');
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (auth !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        if (!body.to) return kirim(406, { success: false, message: 'The to field is required.' });
        state.terkirim.push({ to: String(body.to), body: body.body || '', waktu: new Date().toISOString() });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device OTK' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [{ id: 1, name: 'Device OTK', status: 'connected' }] });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

/* ------------------------------------------------------------ client HTTP */
function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');

const now = new Date().toISOString();
const HARI = new Date().toISOString().slice(0, 10);
const GRUP = '120363025223544700@g.us';

function buatTagihan(nama, telepon) {
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const kode = 'otk' + String(Math.floor(Math.random() * 90000) + 10000);
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,1,?)`).run(kode, nama, telepon, HARI, now).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES (?,?,?,?,?,10,'aktif')`).run(kode, pel, paket.id, paket.harga, HARI).lastInsertRowid;
  return { pel, lay };
}

(async () => {
  const vendor = await mulaiVendor();
  const wo = require('../src/lib/wa-otomatis');

  console.log('== Persiapan ==');
  db.prepare(`INSERT INTO wa_akun (nama, nomor, vendor, tujuan, status, token, domain_api, sender, keterangan, webhook_key, created_at)
    VALUES ('OTK', '628111', 'starsender', 'semua', 1, ?, 'http://127.0.0.1:' || ?, '628111', '', 'otk', ?)`)
    .run(vendor.state.token, String(WA_PORT), now);
  db.prepare("UPDATE wa_grup SET id_grup = ?, nama = 'Grup Uji OTK', tujuan = 'tagihan', status = 1 WHERE id = (SELECT MIN(id) FROM wa_grup)").run(GRUP);
  setSetting('wa.grup_aktif', '1');
  setSetting('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSetting('jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSetting('jadwal.pesan.whatsapp.interval_menit', '0');

  const c = client();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');

  /* ------------------------------------------ A) seed tabel bawaan */
  console.log('\n== A) Tabel wa_otomatis ter-seed ==');
  const semua = wo.daftar();
  ok(semua.length >= 30, 'aturan bawaan ter-seed', String(semua.length));
  for (const kode of ['tagihan_baru', 'pelanggan_baru', 'pembayaran_diterima', 'pengumuman', 'isolir', 'pengingat']) {
    if (!wo.perKode(kode)) ok(false, `aturan bawaan ${kode} ada`);
  }
  ok(['tagihan_baru', 'pelanggan_baru', 'pembayaran_diterima', 'pengumuman', 'isolir', 'pengingat'].every(k => !!wo.perKode(k)),
    'semua kejadian lama tetap ada sebagai aturan bawaan');
  ok(wo.daftar({ bawaan: 0 }).length >= 1, 'ada contoh aturan tambahan', String(wo.daftar({ bawaan: 0 }).length));
  ok(wo.PEMICU.length >= 15, 'katalog pemicu tersedia', String(wo.PEMICU.length));
  ok(wo.labelPemicu('tagihan_baru').length > 5, 'label pemicu terbaca', wo.labelPemicu('tagihan_baru'));

  /* ------------------------------------ B) halaman Master Data */
  console.log('\n== B) Halaman Master Data → Otomatis Kirim ==');
  const hal = await c.req('/admin/master/otomatis-kirim');
  ok(hal.status === 200, 'halaman terbuka', String(hal.status));
  ok(/Otomatis Kirim/.test(hal.text), 'judul halaman tampil');
  ok(/Daftar Otomatis Kirim/.test(hal.text), 'daftar aturan tampil');
  ok(/name="pemicu"/.test(hal.text) && /name="sasaran"/.test(hal.text) && /name="template"/.test(hal.text),
    'form punya pemicu, sasaran & template');
  ok(/Kirim sekarang/i.test(hal.text), 'tombol “Kirim sekarang” tersedia');
  const halTab = await c.req('/admin/master?tabel=paket');
  ok(/Otomatis Kirim/.test(halTab.text), 'tab Otomatis Kirim muncul di halaman Master Data');

  /* ------------------------- C) TAMBAH aturan tambahan (grup) */
  console.log('\n== C) Tambah aturan tambahan ==');
  const token = c.csrf(hal.text);
  const tambah = await c.post('/admin/master/otomatis-kirim', {
    _csrf: token, kode: 'tagihan_ke_grup_uji', nama: 'Tagihan ke Grup (uji)',
    pemicu: 'tagihan_baru', sasaran: 'grup', tujuan: 'tagihan', template: 'tagihan_baru',
    urutan: '500', aktif: '1', keterangan: 'dibuat oleh uji'
  });
  const baru = wo.perKode('tagihan_ke_grup_uji');
  ok(tambah.status === 302 && !!baru, 'aturan tambahan tersimpan', String(tambah.status));
  ok(baru && Number(baru.bawaan) === 0 && Number(baru.aktif) === 1,
    'tersimpan sebagai TAMBAHAN & aktif', baru && `${baru.bawaan}/${baru.aktif}`);
  ok(baru && baru.pemicu === 'tagihan_baru' && baru.sasaran === 'grup' && baru.template === 'tagihan_baru',
    'pemicu/sasaran/template tersimpan', baru && `${baru.pemicu}/${baru.sasaran}/${baru.template}`);
  const hal2 = await c.req('/admin/master/otomatis-kirim');
  ok(/Tagihan ke Grup \(uji\)/.test(hal2.text), 'aturan baru tampil di daftar');

  /* ------------------ D) BENAR-BENAR terkirim saat invoice dibuat */
  console.log('\n== D) Aturan tambahan benar-benar mengirim saat pemicu terjadi ==');
  /* Pastikan aturan bawaan `tagihan_baru` dimatikan agar pesan yang masuk pasti dari aturan tambahan. */
  db.prepare("UPDATE wa_otomatis SET aktif = 0 WHERE kode = 'tagihan_baru'").run();
  setSetting('wa.otomatis.tagihan_baru', '0');
  vendor.state.terkirim.length = 0;
  const inv = buatTagihan('Pelanggan Uji Otomatis', '628120000901');
  const buatInv = await c.post('/admin/tagihan', {
    _csrf: c.csrf((await c.req('/admin/tagihan/baru')).text),
    layanan_id: String(inv.lay), periode: HARI.slice(0, 7), jumlah: '150000'
  });
  await new Promise(r => setTimeout(r, 900));
  const keGrup = vendor.state.terkirim.filter(m => m.to === GRUP);
  ok(buatInv.status === 302, 'invoice dibuat', String(buatInv.status));
  ok(keGrup.length >= 1, 'aturan TAMBAHAN mengirim pesan ke GRUP (vendor menerima)',
    JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(keGrup[0] && /Jatuh Tempo|Tagihan/i.test(keGrup[0].body), 'isi pesan memakai template tagihan',
    (keGrup[0] || {}).body?.slice(0, 90));

  /* Aturan nonaktif → tidak mengirim */
  wo.simpan({ id: baru.id, aktif: null, dariForm: true });
  vendor.state.terkirim.length = 0;
  const inv2 = buatTagihan('Pelanggan Uji Nonaktif', '628120000902');
  await c.post('/admin/tagihan', {
    _csrf: c.csrf((await c.req('/admin/tagihan/baru')).text),
    layanan_id: String(inv2.lay), periode: HARI.slice(0, 7), jumlah: '120000'
  });
  await new Promise(r => setTimeout(r, 900));
  ok(vendor.state.terkirim.filter(m => m.to === GRUP).length === 0,
    'aturan NONAKTIF tidak mengirim apa pun', JSON.stringify(vendor.state.terkirim.map(m => m.to)));

  /* ------------------------------- E) EDIT → sasaran pelanggan */
  console.log('\n== E) Edit aturan (sasaran → pelanggan) ==');
  const editPage = await c.req(`/admin/master/otomatis-kirim?edit=${baru.id}`);
  ok(editPage.status === 200 && /Edit Aturan/.test(editPage.text), 'form edit terbuka');
  const simpanEdit = await c.post('/admin/master/otomatis-kirim', {
    _csrf: c.csrf(editPage.text), id: String(baru.id), kode: 'tagihan_ke_grup_uji',
    nama: 'Tagihan ke Pelanggan (uji)', pemicu: 'tagihan_baru', sasaran: 'pelanggan',
    tujuan: 'tagihan', template: 'tagihan_baru', urutan: '500', aktif: '1'
  });
  const setelahEdit = wo.ambil(baru.id);
  ok(simpanEdit.status === 302 && setelahEdit.sasaran === 'pelanggan' && Number(setelahEdit.aktif) === 1,
    'perubahan sasaran tersimpan & aktif', setelahEdit && `${setelahEdit.sasaran}/${setelahEdit.aktif}`);
  vendor.state.terkirim.length = 0;
  const inv3 = buatTagihan('Pelanggan Uji Edit', '628120000903');
  await c.post('/admin/tagihan', {
    _csrf: c.csrf((await c.req('/admin/tagihan/baru')).text),
    layanan_id: String(inv3.lay), periode: HARI.slice(0, 7), jumlah: '130000'
  });
  await new Promise(r => setTimeout(r, 900));
  ok(vendor.state.terkirim.filter(m => m.to === '628120000903').length >= 1,
    'setelah diedit, pesan dikirim ke NOMOR PELANGGAN', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(vendor.state.terkirim.filter(m => m.to === GRUP).length === 0, 'tidak lagi mengirim ke grup');

  /* ------------------------------ F) tombol Kirim sekarang */
  console.log('\n== F) Tombol “Kirim sekarang” ==');
  vendor.state.terkirim.length = 0;
  const kirimSekarang = await c.post(`/admin/master/otomatis-kirim/${baru.id}/kirim`, { _csrf: token, nomor: '628129990000' });
  await new Promise(r => setTimeout(r, 700));
  ok(kirimSekarang.status === 302 && /terkirim/i.test(loc(kirimSekarang)),
    'tombol kirim sekarang melaporkan hasil', loc(kirimSekarang).slice(0, 140));
  ok(vendor.state.terkirim.length >= 1, 'pesan uji benar-benar diterima vendor',
    JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(vendor.state.terkirim.some(m => m.to === '628129990000'), 'dikirim ke nomor yang diisi di form uji');

  /* ------------------------------------------- G) HAPUS aturan */
  console.log('\n== G) Hapus aturan ==');
  const hapus = await c.post(`/admin/master/otomatis-kirim/${baru.id}/hapus`, { _csrf: token });
  ok(hapus.status === 302 && !wo.perKode('tagihan_ke_grup_uji'), 'aturan tambahan terhapus',
    loc(hapus).slice(0, 120));
  const bawaanRow = wo.perKode('tagihan_baru');
  const hapusBawaan = await c.post(`/admin/master/otomatis-kirim/${bawaanRow.id}/hapus`, { _csrf: token });
  ok(hapusBawaan.status === 302 && /BAWAAN|tidak bisa dihapus/i.test(loc(hapusBawaan)),
    'aturan BAWAAN tidak bisa dihapus (pesan jelas)', loc(hapusBawaan).slice(0, 140));
  ok(!!wo.perKode('tagihan_baru'), 'aturan bawaan tetap ada');

  /* ------------------- H) Halaman Template Pesan membaca tabel */
  console.log('\n== H) Template Pesan membaca tabel wa_otomatis ==');
  await c.post('/admin/master/otomatis-kirim', {
    _csrf: token, kode: 'uji_tampil_template', nama: 'Uji Tampil di Template Pesan',
    pemicu: 'manual', sasaran: 'grup', tujuan: 'pengumuman', template: 'pengumuman', urutan: '600', aktif: '1'
  });
  const halTpl = await c.req('/admin/integrasi/whatsapp/template');
  ok(/Uji Tampil di Template Pesan/.test(halTpl.text), 'aturan baru muncul di halaman Template Pesan');
  ok(/name="otomatis_uji_tampil_template"/.test(halTpl.text), 'checkbox otomatis untuk aturan baru ada');
  ok(/name="tpl_uji_tampil_template"/.test(halTpl.text), 'pilihan template untuk aturan baru ada');
  /* Menyimpan dari halaman Template Pesan ikut mengubah tabel. */
  const simpanTpl = await c.post('/admin/integrasi/whatsapp/template/otomatis', {
    _csrf: c.csrf(halTpl.text), pengingat_hari: '3', grup_aktif: '1',
    otomatis_uji_tampil_template: '1', tpl_uji_tampil_template: 'pengumuman', tujuan_uji_tampil_template: 'pengumuman',
    /* tagihan_baru dibiarkan tidak dicentang */
    tpl_tagihan_baru: 'tagihan_baru'
  });
  ok(simpanTpl.status === 302, 'simpan dari halaman Template Pesan diproses');
  ok(Number(wo.perKode('tagihan_baru').aktif) === 0, 'centang kosong di Template Pesan mematikan aturan di tabel');
  ok(Number(wo.perKode('uji_tampil_template').aktif) === 1, 'centang terisi mengaktifkan aturan di tabel');
  ok(wo.aktif('uji_tampil_template') === true, 'notif.aktif() membaca tabel', String(wo.aktif('uji_tampil_template')));
  ok(wo.aktif('tagihan_baru') === false, 'notif.aktif() ikut mematikan aturan', String(wo.aktif('tagihan_baru')));
  const notif = require('../src/lib/notif');
  ok(notif.aktif('uji_tampil_template') === true && notif.aktif('tagihan_baru') === false,
    'lib/notif memakai tabel sebagai sumber kebenaran (bukan setting lama)');
  ok(notif.tplUntuk('uji_tampil_template', 'x') === 'pengumuman', 'tplUntuk memakai template dari tabel',
    notif.tplUntuk('uji_tampil_template', 'x'));

  /* ------------------- I) bawaan nonaktif tidak dikirim */
  console.log('\n== I) Bawaan nonaktif benar-benar tidak dikirim ==');
  vendor.state.terkirim.length = 0;
  const inv4 = buatTagihan('Pelanggan Uji Bawaan Off', '628120000904');
  await c.post('/admin/tagihan', {
    _csrf: c.csrf((await c.req('/admin/tagihan/baru')).text),
    layanan_id: String(inv4.lay), periode: HARI.slice(0, 7), jumlah: '140000'
  });
  await new Promise(r => setTimeout(r, 800));
  ok(vendor.state.terkirim.filter(m => m.to === '628120000904').length === 0,
    'aturan bawaan tagihan_baru yang nonaktif tidak mengirim');

  /* ------------------------------------------ browser (desktop) */
  console.log('\n== Browser ==');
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
    await page.goto(BASE + '/admin/master/otomatis-kirim', { waitUntil: 'networkidle' });
    ok(await page.locator('#f-ot-kode').count() === 1, 'form tambah aturan tampil di browser');
    ok(await page.locator('#f-ot-pemicu option').count() >= 15, 'pilihan pemicu lengkap di browser',
      String(await page.locator('#f-ot-pemicu option').count()));
    ok(await page.locator('#f-ot-sasaran option').count() === 4, 'pilihan sasaran lengkap');
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/otomatis-kirim-master.png`, fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/admin/master/otomatis-kirim', { waitUntil: 'networkidle' });
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'halaman tidak overflow di 390px', JSON.stringify(lebar));
    ok(errors.length === 0, 'tidak ada error JavaScript', errors.slice(0, 3).join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji browser: ' + err.message);
  } finally {
    await browser.close();
  }

  await vendor.close();
  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

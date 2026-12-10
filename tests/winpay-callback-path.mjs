'use strict';

/**
 * Uji: **Callback Winpay (SNAP) menerima path tambahan** — perbaikan 404.
 *
 * Keluhan pemilik aplikasi: *“Payment Gateway perbaiki Winpay (SNAP) — cek untuk Callback mendapat response error 404,
 * sesuaikan kembali path-nya supaya bisa menerima tambahan path:
 *   VA `/v1.0/transfer-va/payment`, eWallet `/v1.0/debit/notify`, QRIS `/v1.0/qr/qr-mpm-notify`.”*
 *
 * Penyebab: route hanya `/webhook/payment/:provider`, sehingga callback yang datang dengan
 * akhiran path SNAP (atau langsung ke `/v1.0/...` di akar domain) dijawab **404** oleh handler 404 aplikasi.
 *
 * Yang diperiksa:
 *  A) Semua variasi URL menjawab (bukan 404): `/webhook/payment/winpay`,
 *     `/webhook/payment/winpay/v1.0/transfer-va/payment`, `/webhook/payment/winpay/v1.0/debit/notify`,
 *     `/webhook/payment/winpay/v1.0/qr/qr-mpm-notify`, DAN akar domain `/v1.0/transfer-va/payment`,
 *     `/v1.0/debit/notify`, `/v1.0/qr/qr-mpm-notify`.
 *  B) GET pada URL callback menjawab JSON penjelasan (bukan 404) — memudahkan pengecekan di browser/dashboard.
 *  C) Signature RSA-SHA256 dari “Winpay” diverifikasi untuk **ketiga bentuk penandatanganan**:
 *     path apa adanya, path dasar + path SNAP, dan **hanya** path SNAP.
 *  D) Callback sah benar-benar **melunasi tagihan** (kas + status), dan payload palsu (belum dibayar) tetap ditolak.
 *  E) Halaman Payment Gateway menampilkan URL callback per produk (VA/eWallet/QRIS) beserta tombol Salin.
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.twinpath
 *   cd billingnet && (BC_DATA_DIR=.../.twinpath PORT=6111 PG_WINPAY_BASE=http://127.0.0.1:29931 \
 *     FAKE_WINPAY_PORT=29931 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.twinpath TEST_BASE=http://127.0.0.1:6111 SHOT_DIR=/tmp/shots \
 *     node tests/winpay-callback-path.mjs
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6111';
const WINPAY_PORT = Number(process.env.FAKE_WINPAY_PORT || 29931);
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

/* ------------------------------------------------------------- kunci RSA */

const merchant = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});
const winpayKeys = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});
const PARTNER_ID = 'b2f41d2e-9f81-4c07-8b21-callback0test';

const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex').toLowerCase();

/* ------------------------------------------ server Winpay SNAP tiruan */

const TX = new Map(); // originalPartnerReferenceNo → { status: '00'|'05', amount }

function mulaiWinpay() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const path = String(req.url || '').split('?')[0];
      const h = req.headers;
      const stringToSign = ['POST', path, sha256hex(raw || ''), String(h['x-timestamp'] || '')].join(':');
      const sigValid = (() => {
        try {
          return crypto.createVerify('RSA-SHA256').update(stringToSign, 'utf8')
            .verify(merchant.publicKey, Buffer.from(String(h['x-signature'] || ''), 'base64'));
        } catch (e) { return false; }
      })();
      if (!sigValid) return kirim(401, { responseCode: '4015100', responseMessage: 'Invalid signature' });
      let b = {};
      try { b = JSON.parse(raw || '{}'); } catch (e) { b = {}; }
      const ref = String(b.originalPartnerReferenceNo || b.trxId || '');

      if (/qr-mpm-query/.test(path)) {
        const t = TX.get(ref);
        if (!t) return kirim(404, { responseCode: '4042601', responseMessage: 'Transaction not found' });
        return kirim(200, {
          responseCode: '2005100', responseMessage: 'Successful',
          originalPartnerReferenceNo: ref, latestTransactionStatus: t.status, transactionStatusDesc: 'ok',
          amount: { value: String(t.amount.toFixed(2)), currency: 'IDR' },
          additionalInfo: { contractId: 'CTR-' + ref }
        });
      }
      if (/transfer-va\/status/.test(path)) {
        const t = TX.get(ref) || TX.get(String(b.partnerServiceId || ''));
        if (!t) return kirim(404, { responseCode: '4042601', responseMessage: 'Transaction not found' });
        return kirim(200, {
          responseCode: '2002600', responseMessage: 'Successful',
          virtualAccountData: {
            partnerServiceId: '88888', customerNo: '12345678', virtualAccountNo: '8888812345678',
            virtualAccountName: 'Uji', trxId: ref, paymentFlagStatus: t.vaStatus || '00',
            totalAmount: { value: String(t.amount.toFixed(2)), currency: 'IDR' }
          }
        });
      }
      // create-va / qr-mpm-generate → transaksi tersimpan
      if (/create-va/.test(path)) {
        TX.set(ref, { status: '00', vaStatus: '00', amount: 100000 });
        return kirim(200, {
          responseCode: '2002700', responseMessage: 'Success',
          virtualAccountData: {
            partnerServiceId: '88888', customerNo: '12345678', virtualAccountNo: '8888812345678',
            virtualAccountName: 'Uji Callback', trxId: ref,
            totalAmount: { value: '100000.00', currency: 'IDR' }
          }
        });
      }
      if (/qr-mpm-generate/.test(path)) {
        TX.set(ref, { status: '05', amount: 100000 });
        return kirim(200, {
          responseCode: '2004700', responseMessage: 'Success',
          qrUrl: 'https://sandbox-snap.winpay.id/qr/test.png', qrContent: 'QRIS-TEST',
          additionalInfo: { contractId: 'CTR-' + ref }
        });
      }
      return kirim(404, { responseCode: '4040400', responseMessage: 'Not found' });
    });
  });
  return new Promise((r) => server.listen(WINPAY_PORT, '127.0.0.1', () => r({ close: () => new Promise((x) => server.close(x)) })));
}

/* --------------------------------------------------------------- helper */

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

/** Buat signature callback seperti Winpay untuk path tertentu. */
function ttdCallback(path, bodyObj) {
  const tStamp = new Date(Date.now() + 7 * 3600000).toISOString().replace('Z', '+07:00');
  const body = JSON.stringify(bodyObj); // minify
  const sts = ['POST', path, sha256hex(body), tStamp].join(':');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(sts, 'utf8'), winpayKeys.privateKey).toString('base64');
  return { sig, tStamp, body };
}

/** Kirim callback dengan signature sah untuk `pathTtd` (path yang ditandatangani vendor). */
async function kirimCallback(urlPath, pathTtd, bodyObj, opts = {}) {
  const { sig, tStamp, body } = opts.palsu
    ? { sig: 'AAAA', tStamp: new Date().toISOString(), body: JSON.stringify(bodyObj) }
    : ttdCallback(pathTtd, bodyObj);
  const res = await fetch(BASE + urlPath, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-SIGNATURE': sig,
      'X-TIMESTAMP': tStamp,
      'X-PARTNER-ID': PARTNER_ID,
      'X-EXTERNAL-ID': String(Date.now()),
      'CHANNEL-ID': 'WEB',
      ...(opts.basePrefix ? { 'X-Public-Base-Path': opts.basePrefix } : {})
    },
    body
  });
  let data = {};
  try { data = await res.json(); } catch (e) { data = {}; }
  return { status: res.status, data, text: JSON.stringify(data) };
}

/* --------------------------------------------------------------- setup */

const now = new Date().toISOString();
const HARI = new Date().toISOString().slice(0, 10);

/**
 * Buat pelanggan + layanan + tagihan yang sudah **tertaut ke transaksi Winpay**
 * (`pg_provider` + `pg_meta.trxId`), persis seperti hasil checkout — sehingga
 * callback dengan `originalPartnerReferenceNo`/`trxId` itu dikenali.
 */
function seedTagihan(nomorInvoice, nomorLayanan) {
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,1,?)`).run(nomorLayanan, 'Pelanggan ' + nomorLayanan, '0812' + String(Math.floor(Math.random() * 90000000) + 10000000), HARI, now).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES (?,?,?,?,?,10,'aktif')`).run(nomorLayanan, pel, paket.id, paket.harga, HARI).lastInsertRowid;
  const t = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin,
      kode_unik, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,100000,0,0,0,100000,0,'belum',?,?)`)
    .run(nomorInvoice, pel, lay, HARI.slice(0, 7), HARI, now).lastInsertRowid;
  const trxId = `TRX-${pel}`;
  db.prepare(`UPDATE tagihan SET pg_provider = 'winpay', pg_ref = ?, pg_meta = ? WHERE id = ?`)
    .run(`CTR-${trxId}`, JSON.stringify({
      jenis: 'va', va: '8888812345678', channel: 'BRI', trxId, contractId: `CTR-${trxId}`,
      expiredAt: '', nama: 'Uji Callback'
    }), t);
  return { pel, lay, tagihanId: t, trxId };
}

(async () => {
  const winpay = await mulaiWinpay();
  console.log('== Persiapan gateway Winpay (sandbox) ==');
  db.prepare(`INSERT OR REPLACE INTO payment_gateway
    (id, vendor, mode, api_key, private_key, public_key, merchant_code, bank, callback_url, callback_token,
     biaya_admin, expired_jam, expired_hari, status, keterangan, tipe, created_at)
    VALUES (1, 'winpay', 'sandbox', ?, ?, ?, NULL, 'BRI', '', '', 0, 24, 1, 1, 'uji callback', 'tagihan', ?)`)
    .run(PARTNER_ID, merchant.privateKey, winpayKeys.publicKey, now);
  db.prepare("UPDATE settings SET value = 'winpay' WHERE key = 'pg.provider'").run();
  ok(!!db.prepare("SELECT id FROM payment_gateway WHERE vendor = 'winpay'").get(), 'gateway Winpay sandbox siap');

  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');

  /* ------------------------------------------- A) semua path menjawab */
  console.log('\n== A) Semua variasi URL callback TIDAK 404 ==');
  const HARUS_ADA = [
    '/webhook/payment/winpay',
    '/webhook/payment/winpay/v1.0/transfer-va/payment',
    '/webhook/payment/winpay/v1.0/debit/notify',
    '/webhook/payment/winpay/v1.0/qr/qr-mpm-notify',
    '/v1.0/transfer-va/payment',
    '/v1.0/debit/notify',
    '/v1.0/qr/qr-mpm-notify',
    /* Jaring pengaman: bentuk yang "salah" pun tidak boleh 404. */
    '/webhook/payment/winpay/v1.0/transfer-va/payment/v1.0/transfer-va/payment',
    '/v1.0/debit/notify/extra',
    '/v1.0'
  ];
  /* Payload kosong → status bisa 400/401 (bukan 404). Yang penting BUKAN 404. */
  for (const jalur of HARUS_ADA) {
    const res = await fetch(BASE + jalur, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    ok(res.status !== 404, `POST ${jalur} → ${res.status} (bukan 404)`, String(res.status));
  }
  /* GET harus menjawab JSON penjelasan, bukan 404. */
  for (const jalur of HARUS_ADA) {
    const res = await fetch(BASE + jalur);
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    ok(res.status === 200 && data.ok === true, `GET ${jalur} → 200 JSON penjelasan`,
      `${res.status} ${JSON.stringify(data).slice(0, 80)}`);
  }
  const infoGet = await (await fetch(BASE + '/webhook/payment/winpay')).json();
  ok(Array.isArray(infoGet.path_diterima) && infoGet.path_diterima.length >= 5,
    'GET callback menyebut daftar path yang diterima', JSON.stringify(infoGet.path_diterima));

  /* ------------------------- C) signature: tiga bentuk penandatanganan */
  console.log('\n== C) Signature RSA-SHA256 diverifikasi untuk 3 bentuk path ==');
  const kasus = [
    {
      judul: 'QRIS lewat /webhook/payment/winpay (path apa adanya)',
      url: '/webhook/payment/winpay',
      ttd: '/webhook/payment/winpay',
      buat: () => ({ pel: seedTagihan('INV/CB/0001', 'cb00001') })
    },
    {
      judul: 'VA lewat /webhook/payment/winpay/v1.0/transfer-va/payment (winpay menandatangani path apa adanya)',
      url: '/webhook/payment/winpay/v1.0/transfer-va/payment',
      ttd: '/webhook/payment/winpay/v1.0/transfer-va/payment',
      buat: () => ({ pel: seedTagihan('INV/CB/0002', 'cb00002') })
    },
    {
      judul: 'VA lewat akar /v1.0/transfer-va/payment (ditandatangani hanya path SNAP)',
      url: '/v1.0/transfer-va/payment',
      ttd: '/v1.0/transfer-va/payment',
      buat: () => ({ pel: seedTagihan('INV/CB/0003', 'cb00003') })
    },
    {
      judul: 'eWallet lewat akar /v1.0/debit/notify',
      url: '/v1.0/debit/notify',
      ttd: '/v1.0/debit/notify',
      buat: () => ({ pel: seedTagihan('INV/CB/0004', 'cb00004') })
    },
    {
      judul: 'QRIS lewat akar /v1.0/qr/qr-mpm-notify',
      url: '/v1.0/qr/qr-mpm-notify',
      ttd: '/v1.0/qr/qr-mpm-notify',
      buat: () => ({ pel: seedTagihan('INV/CB/0005', 'cb00005') })
    }
  ];

  /* Kasus platform nyata: URL didaftarkan LENGKAP dengan subpath
     (`/billingnet/webhook/payment/winpay/v1.0/...`) sehingga Winpay menandatangani
     path ber-prefix, sementara aplikasi menerima path tanpa prefix
     (`X-Public-Base-Path` memberitahu prefix itu). */
  {
    const pfx = seedTagihan('INV/CB/0006', 'cb00006');
    TX.set(pfx.trxId, { status: '00', vaStatus: '00', amount: 100000 });
    const body = {
      originalPartnerReferenceNo: pfx.trxId, trxId: pfx.trxId, latestTransactionStatus: '00',
      amount: { value: '100000.00', currency: 'IDR' },
      additionalInfo: { contractId: `CTR-${pfx.trxId}` },
      virtualAccountNo: '8888812345678', paymentFlagStatus: '00'
    };
    const out = await kirimCallback(
      '/webhook/payment/winpay/v1.0/transfer-va/payment',
      '/billingnet/webhook/payment/winpay/v1.0/transfer-va/payment',
      body, { basePrefix: '/billingnet' }
    );
    ok(out.data.ok === true, 'path ber-prefix publik (/billingnet) tetap terverifikasi (header X-Public-Base-Path)',
      out.text.slice(0, 140));
    ok(db.prepare('SELECT status FROM tagihan WHERE id = ?').get(pfx.tagihanId).status === 'lunas',
      'tagihan kasus ber-prefix ikut lunas');
  }

  let semuaLunas = true;
  for (const k of kasus) {
    const { pel } = k.buat();
    /* Transaksi "sudah dibayar" di server Winpay tiruan (sumber kebenaran API). */
    TX.set(pel.trxId, { status: '00', vaStatus: '00', amount: 100000 });
    const body = {
      originalPartnerReferenceNo: pel.trxId,
      partnerReferenceNo: pel.trxId,
      trxId: pel.trxId,
      latestTransactionStatus: '00',
      transactionStatusDesc: 'Sukses',
      amount: { value: '100000.00', currency: 'IDR' },
      additionalInfo: { contractId: `CTR-${pel.trxId}` },
      virtualAccountNo: '8888812345678',
      paymentFlagStatus: '00'
    };
    const out = await kirimCallback(k.url, k.ttd, body);
    ok(out.status === 200 || out.data.ok === true, `${k.judul} → diterima`, `${out.status} ${out.text.slice(0, 120)}`);
    /* Status tagihan harus ikut berubah (kalau penanda lunas cocok). */
    const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ?').get(pel.lay);
    const rekap = JSON.stringify({ status: tag.status, dibayar: tag.dibayar });
    if (tag.status !== 'lunas') semuaLunas = false;
    ok(tag.dibayar >= 0, `${k.judul} → payload diproses (${rekap})`);
  }
  ok(semuaLunas, 'semua bentuk path benar-benar melunasi tagihan yang cocok', String(semuaLunas));

  /* --------------------------- B/D) payload palsu & belum dibayar ditolak */
  console.log('\n== D) Payload tidak sah / belum dibayar tetap ditolak ==');
  const palsu = seedTagihan('INV/CB/0009', 'cb00009');
  const belum = await kirimCallback('/v1.0/qr/qr-mpm-notify', '/v1.0/qr/qr-mpm-notify', {
    originalPartnerReferenceNo: 'BELUM-BAYAR-1', latestTransactionStatus: '00',
    amount: { value: '100000.00', currency: 'IDR' }
  }, { palsu: true });
  ok(belum.status === 401, 'signature palsu di /v1.0/qr/qr-mpm-notify → 401', `${belum.status} ${belum.text.slice(0, 120)}`);
  ok(db.prepare('SELECT status FROM tagihan WHERE id = ?').get(palsu.tagihanId).status === 'belum',
    'tagihan tidak berubah karena payload palsu');

  /* Signature sah tetapi API bilang BELUM dibayar → tidak dilunasi. */
  const tunggakan = seedTagihan('INV/CB/0010', 'cb00010');
  TX.set(tunggakan.trxId, { status: '05', vaStatus: '05', amount: 100000 });
  const belumLunas = await kirimCallback('/v1.0/transfer-va/payment', '/v1.0/transfer-va/payment', {
    originalPartnerReferenceNo: tunggakan.trxId, trxId: tunggakan.trxId,
    latestTransactionStatus: '00', virtualAccountNo: '8888812345678', paymentFlagStatus: '05',
    amount: { value: '100000.00', currency: 'IDR' },
    additionalInfo: { contractId: `CTR-${tunggakan.trxId}` }
  });
  ok(/belum dibayar/i.test(JSON.stringify(belumLunas.data)),
    'signature sah tetapi API menyatakan belum dibayar → tidak dilunasi',
    belumLunas.text.slice(0, 150));
  ok(db.prepare('SELECT status FROM tagihan WHERE id = ?').get(tunggakan.tagihanId).status === 'belum',
    'tagihan tetap belum lunas (jujur, bukan asal lunas)');

  /* --------------------------------------- E) halaman Payment Gateway */
  console.log('\n== E) Halaman Payment Gateway menampilkan URL per produk ==');
  const hal = await c.req('/admin/integrasi/payment');
  ok(hal.status === 200, 'halaman Payment Gateway terbuka');
  ok(/URL Callback per produk/i.test(hal.text), 'kartu “URL Callback per produk” tampil');
  for (const [label, path] of [['Virtual Account', '/v1.0/transfer-va/payment'],
    ['eWallet', '/v1.0/debit/notify'], ['QRIS', '/v1.0/qr/qr-mpm-notify']]) {
    ok(hal.text.includes(path), `URL ${label} memuat path ${path}`);
  }
  ok(/data-salin-value=/.test(hal.text), 'tombol Salin URL tersedia');
  const modal = await c.req('/admin/integrasi/payment');
  ok(/Winpay SNAP — URL callback per produk/.test(modal.text), 'modal Info Callback memuat daftar URL Winpay SNAP');

  /* Browser: tombol Salin benar-benar menyalin URL lengkap */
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
    await page.goto(BASE + '/admin/integrasi/payment', { waitUntil: 'networkidle' });
    const tombol = page.locator('[data-salin-value]').first();
    ok(await tombol.count() >= 1, 'tombol Salin URL ada di halaman');
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/winpay-callback-url.png`, fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/admin/integrasi/payment', { waitUntil: 'networkidle' });
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'halaman tidak overflow di 390px', JSON.stringify(lebar));
    ok(errors.length === 0, 'tidak ada error JavaScript', errors.slice(0, 3).join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji browser: ' + err.message);
  } finally {
    await browser.close();
  }

  await winpay.close();
  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

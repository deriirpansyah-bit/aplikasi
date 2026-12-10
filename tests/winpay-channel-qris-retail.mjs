'use strict';

/**
 * Uji: **Winpay SNAP — QRIS, Indomaret/Alfamart, dan Virtual Account semua bank**.
 *
 * Keluhan pemilik aplikasi (dengan screenshot):
 *   • “Tidak bisa menggunakan QRIS & transfer Virtual Account bank lain, hanya bisa BRI.”
 *   • Halaman Payment Gateway menampilkan `4042618 Inconsistent Request (additionalInfo.contractId)`
 *     dan `5005102 Internal Server Error`.
 *
 * Akar masalah yang diperbaiki:
 *   1. `additionalInfo.contractId` **WAJIB** pada `transfer-va/status` & `qr-mpm-query`, tetapi kode lama
 *      mengirim string kosong → Winpay menjawab `4042618` / `5005102`, sehingga status tidak bisa dibaca.
 *   2. Fallback channel hanya mencoba channel pilihan lalu **BRI**. Channel lain yang tidak aktif
 *      (`4002700`) membuat pelanggan mentok di BRI.
 *   3. **Modern Retail** (Indomaret/Alfamart/Fastpay) belum ada di daftar channel, padahal memakai endpoint
 *      yang sama (`transfer-va/create-va`) dengan `additionalInfo.channel = INDOMARET|ALFAMART|FASTPAY`.
 *
 * Yang diperiksa:
 *  A) Katalog channel memuat semua bank + 3 gerai, `urutanChannel()` mencoba pilihan → cadangan → diingat →
 *     bank lain → gerai.
 *  B) `vaStatus()` TIDAK mengirim `contractId` kosong (pesannya jelas, bukan error vendor) dan MENGIRIM
 *     `contractId` saat tersedia → status terbaca.
 *  C) `qrisQuery()` mengembalikan pesan jelas bila contractId kosong, dan berhasil bila ada.
 *  D) Checkout memilih **QRIS** → QR dibuat (bukan jatuh ke VA) saat QRIS aktif.
 *  E) Checkout memilih **BNI** → VA BNI dibuat saat channel itu aktif.
 *  F) Checkout memilih **BCA** → saat BCA belum aktif, aplikasi otomatis memakai channel lain yang aktif
 *     (bukan berhenti di BRI) dan pesannya menyebut channel yang tidak tersedia.
 *  G) Checkout memilih **INDOMARET / ALFAMART** → kode bayar gerai dibuat, invoice menampilkan “Kode Bayar”.
 *  H) Status VA/gerai & QRIS bisa dicek (contractId tersimpan), dan tes koneksi tidak lagi menyimpulkan
 *     “BELUM AKTIF” hanya karena probe memakai referensi acak.
 *  I) `ujiChannel()` melaporkan channel mana yang benar-benar aktif (buat + batalkan).
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.twinch
 *   cd billingnet && (BC_DATA_DIR=.../.twinch PORT=6211 PG_WINPAY_BASE=http://127.0.0.1:29971 \
 *     FAKE_WINPAY_PORT=29971 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.twinch TEST_BASE=http://127.0.0.1:6211 FAKE_WINPAY_PORT=29971 SHOT_DIR=/tmp/shots \
 *     node tests/winpay-channel-qris-retail.mjs
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db, setSetting } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6211';
const WINPAY_PORT = Number(process.env.FAKE_WINPAY_PORT || 29971);
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

/* --------------------------------------------------------- kunci RSA uji */
const merchant = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});
const PARTNER_ID = 'b2f41d2e-9f81-4c07-channel-test-0001';
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex').toLowerCase();

/**
 * Channel yang AKTIF di “akun” tiruan ini. Sengaja CAMPURAN supaya terbukti
 * aplikasi bisa memakai bank LAIN (bukan hanya BRI) dan gerai:
 *   aktif   : BRI, BNI, CIMB, PERMATA, BSI, INDOMARET, ALFAMART, FASTPAY
 *   tidak    : BCA, DANAMON, MAYBANK, … (dijawab 4002700 oleh Winpay)
 */
const AKTIF = new Set(['BRI', 'BNI', 'CIMB', 'PERMATA', 'BSI', 'INDOMARET', 'ALFAMART', 'FASTPAY']);

const STATE = {
  qris: new Map(),     // ref → { contractId, status, amount }
  va: new Map(),       // trxId → { contractId, channel, va, amount, flag, dibuat }
  panggilan: [],
  qrisAktif: true
};

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function mulaiWinpay() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const path = String(req.url || '').split('?')[0];
      STATE.panggilan.push({ path, raw, method: req.method });
      /* --- verifikasi signature seperti Winpay (RSA-SHA256) --- */
      const h = req.headers;
      const sts = [req.method, path, sha256hex(raw || ''), String(h['x-timestamp'] || '')].join(':');
      const sigValid = (() => {
        try {
          return crypto.createVerify('RSA-SHA256').update(sts, 'utf8')
            .verify(merchant.publicKey, Buffer.from(String(h['x-signature'] || ''), 'base64'));
        } catch (e) { return false; }
      })();
      if (!sigValid) {
        const kode = /qr-mpm/.test(path) ? '4015100' : '4012600';
        return json(res, 401, { responseCode: kode, responseMessage: 'Invalid signature' });
      }
      let b = {};
      try { b = JSON.parse(raw || '{}'); } catch (e) { b = {}; }
      const info = b.additionalInfo || {};

      /* ---------------- QRIS ---------------- */
      if (/qr-mpm-generate/.test(path)) {
        if (!STATE.qrisAktif) return json(res, 400, { responseCode: '4004700', responseMessage: 'Bad Request' });
        const ref = String(b.partnerReferenceNo || '');
        if (STATE.qris.has(ref)) return json(res, 409, { responseCode: '4094701', responseMessage: 'Duplicate partnerReferenceNo' });
        const contractId = 'qr' + crypto.randomBytes(8).toString('hex');
        STATE.qris.set(ref, { contractId, status: '01', amount: Number((b.amount || {}).value || 0) });
        return json(res, 200, {
          responseCode: '2004700', responseMessage: 'Success', partnerReferenceNo: ref,
          qrUrl: 'https://sandbox-payment.winpay.id/scqr/get_image_qr?payid=uji', qrContent: null,
          additionalInfo: { contractId, expiredAt: info.expiredAt || b.validityPeriod, isStatic: false }
        });
      }
      if (/qr-mpm-query/.test(path)) {
        const ref = String(b.originalPartnerReferenceNo || '');
        const cid = String((b.additionalInfo || {}).contractId || '');
        /* Perilaku nyata: contractId kosong → 5005102 Internal Server Error. */
        if (!cid) return json(res, 500, { responseCode: '5005102', responseMessage: 'Internal Server Error' });
        const t = STATE.qris.get(ref);
        if (!t || t.contractId !== cid) {
          return json(res, 404, { responseCode: '4045101', responseMessage: 'Transaction not found' });
        }
        return json(res, 200, {
          responseCode: '2005100', responseMessage: 'Success',
          originalPartnerReferenceNo: ref, latestTransactionStatus: t.status, transactionStatusDesc: 'ok',
          amount: { value: String(t.amount.toFixed(2)), currency: 'IDR' }
        });
      }
      if (/qr-mpm-cancel/.test(path)) {
        const ref = String(b.originalPartnerReferenceNo || '');
        const t = STATE.qris.get(ref);
        if (!t) return json(res, 404, { responseCode: '4047701', responseMessage: 'Transaction not found' });
        t.status = '05';
        return json(res, 200, { responseCode: '2007700', responseMessage: 'Success', cancelTime: new Date().toISOString() });
      }

      /* ---------------- VA & MODERN RETAIL (endpoint sama) ---------------- */
      if (/transfer-va\/create-va/.test(path)) {
        const channel = String((b.additionalInfo || {}).channel || '').toUpperCase();
        if (!AKTIF.has(channel)) {
          return json(res, 400, { responseCode: '4002700', responseMessage: 'Bad Request' });
        }
        const trx = String(b.trxId || '');
        if (STATE.va.has(trx)) return json(res, 409, { responseCode: '4092701', responseMessage: 'Duplicate trxId' });
        const contractId = 'ci' + crypto.randomBytes(8).toString('hex');
        const nomor = ' 22691' + String(Math.floor(Math.random() * 900000000) + 100000000);
        STATE.va.set(trx, {
          contractId, channel, va: nomor,
          amount: Number((b.totalAmount || {}).value || 0), flag: '01'
        });
        return json(res, 200, {
          responseCode: '2002700', responseMessage: 'Success',
          virtualAccountData: {
            partnerServiceId: ' 22691', customerNo: '123456789', virtualAccountNo: nomor,
            virtualAccountName: b.virtualAccountName || 'Pelanggan', trxId: trx,
            totalAmount: { value: (b.totalAmount || {}).value, currency: 'IDR' },
            virtualAccountTrxType: b.virtualAccountTrxType || 'c', expiredDate: b.expiredDate,
            additionalInfo: { channel, contractId }
          }
        });
      }
      if (/transfer-va\/status/.test(path)) {
        const trx = String(b.trxId || '');
        const cid = String((b.additionalInfo || {}).contractId || '');
        /* Perilaku nyata: contractId kosong → 4042618 Inconsistent Request. */
        if (!cid) {
          return json(res, 404, { responseCode: '4042618', responseMessage: 'Inconsistent Request (additionalInfo.contractId)' });
        }
        const t = STATE.va.get(trx);
        if (!t) return json(res, 404, { responseCode: '4042601', responseMessage: 'Transaction not found' });
        if (t.contractId !== cid) {
          return json(res, 404, { responseCode: '4042618', responseMessage: 'Inconsistent Request (additionalInfo.contractId)' });
        }
        return json(res, 200, {
          responseCode: '2002600', responseMessage: 'Successful',
          virtualAccountData: {
            virtualAccountNo: t.va, virtualAccountName: 'Pelanggan',
            paymentFlagStatus: t.flag, transactionDate: t.flag === '00' ? new Date().toISOString() : '',
            trxId: trx, totalAmount: { value: String(t.amount.toFixed(2)), currency: 'IDR' },
            additionalInfo: { contractId: cid, channel: t.channel, trxId: trx }
          }
        });
      }
      if (/transfer-va\/delete-va/.test(path)) {
        const trx = String(b.trxId || '');
        const t = STATE.va.get(trx);
        if (!t) return json(res, 404, { responseCode: '4043101', responseMessage: 'Transaction not found' });
        STATE.va.delete(trx);
        return json(res, 200, { responseCode: '2003100', responseMessage: 'Success', virtualAccountData: { trxId: trx } });
      }
      if (/transfer-va\/inquiry-va/.test(path)) {
        const cid = String((b.additionalInfo || {}).contractId || '');
        if (!cid) return json(res, 400, { responseCode: '4003002', responseMessage: 'Invalid mandatory field contractId' });
        const t = STATE.va.get(String(b.trxId || ''));
        if (!t) return json(res, 404, { responseCode: '4043001', responseMessage: 'Transaction not found' });
        return json(res, 200, { responseCode: '2003000', responseMessage: 'Success', virtualAccountData: { virtualAccountNo: t.va, trxId: b.trxId } });
      }
      return json(res, 404, { responseCode: '4040400', responseMessage: 'Not found' });
    });
  });
  return new Promise((r) => server.listen(WINPAY_PORT, '127.0.0.1', () => r({ close: () => new Promise((x) => server.close(x)) })));
}

/* --------------------------------------------------------------- util */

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

const now = new Date().toISOString();
const HARI = new Date().toISOString().slice(0, 10);

/** Pelanggan + layanan + tagihan baru; kembalikan nomor invoice. */
let seq = 0;
function buatTagihan() {
  seq++;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const kode = `wch${String(seq).padStart(5, '0')}`;
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,1,?)`).run(kode, 'Pelanggan Uji ' + seq, '0812' + String(10000000 + seq), HARI, now).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES (?,?,?,?,?,10,'aktif')`).run(kode, pel, paket.id, paket.harga, HARI).lastInsertRowid;
  const nomor = `INV/WCH/${String(seq).padStart(4, '0')}`;
  const id = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin,
      kode_unik, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,100000,0,0,0,100000,0,'belum',?,?)`).run(nomor, pel, lay, HARI.slice(0, 7), HARI, now).lastInsertRowid;
  return { nomor, id };
}

/** Checkout lewat halaman invoice publik (persis yang dilakukan pelanggan). */
async function bayar(c, nomor, channel) {
  const body = channel ? { channel } : {};
  const out = await c.post(`/invoice/${encodeURIComponent(nomor)}/bayar`, body);
  return out;
}
function metaInvoice(nomor) {
  const t = db.prepare('SELECT * FROM tagihan WHERE nomor = ?').get(nomor);
  try { return { t, meta: JSON.parse(t.pg_meta || '{}') }; } catch (e) { return { t, meta: {} }; }
}

(async () => {
  /* Proses TEST juga memanggil library langsung (tes/ujiChannel/vaStatus) →
     arahkan ke server tiruan yang sama, bukan ke server Winpay sungguhan. */
  process.env.PG_WINPAY_BASE = process.env.PG_WINPAY_BASE || `http://127.0.0.1:${WINPAY_PORT}`;
  const winpay = await mulaiWinpay();
  const winpayLib = require('../src/integrations/winpay');
  const pg = require('../src/integrations/payments');

  console.log('== Persiapan gateway Winpay (production, channel terbatas) ==');
  db.prepare(`INSERT OR REPLACE INTO payment_gateway
    (id, vendor, mode, api_key, private_key, public_key, merchant_code, bank, callback_url, callback_token,
     biaya_admin, expired_jam, expired_hari, status, keterangan, tipe, created_at)
    VALUES (1, 'winpay', 'production', ?, ?, '', NULL, '', '', '', 0, 24, 1, 1, 'uji channel', 'tagihan', ?)`)
    .run(PARTNER_ID, merchant.privateKey, now);
  setSetting('pg.provider', 'winpay');
  setSetting('pg.aktif', '1');
  setSetting('winpay.channel_terakhir', '');
  ok(!!db.prepare("SELECT id FROM payment_gateway WHERE vendor = 'winpay'").get(), 'gateway Winpay siap');

  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');

  /* --------------------------------------------- A) katalog channel */
  console.log('\n== A) Katalog channel: semua bank + gerai ==');
  const kode = winpayLib.VA_CHANNEL.map(c2 => c2.kode);
  for (const bank of ['BRI', 'BNI', 'MANDIRI', 'BCA', 'CIMB', 'PERMATA', 'BSI', 'MUAMALAT', 'SINARMAS', 'BNC', 'BTN', 'BJB', 'MAYBANK', 'DANAMON', 'JATIM', 'MANDIRIPC']) {
    if (!kode.includes(bank)) { ok(false, `channel bank ${bank} tersedia`); }
  }
  ok(['BRI', 'BNI', 'MANDIRI', 'BCA', 'CIMB', 'BTN', 'BJB'].every(k => kode.includes(k)),
    'semua bank utama tersedia di katalog', kode.slice(0, 8).join(','));
  ok(['INDOMARET', 'ALFAMART', 'FASTPAY'].every(k => kode.includes(k)), 'Indomaret, Alfamart & Fastpay tersedia');
  ok(winpayLib.vaChannelJenis('INDOMARET') === 'retail' && winpayLib.vaChannelJenis('BCA') === 'bank',
    'jenis channel dibedakan (retail vs bank)');
  const urut = winpayLib.urutanChannel({ diminta: 'BCA', cadangan: '', diingat: '' });
  ok(urut[0] === 'BCA', 'channel pilihan pelanggan dicoba lebih dulu', urut.slice(0, 4).join(','));
  ok(urut.includes('BRI') && urut.includes('INDOMARET'), 'channel lain tetap dicoba bila pilihan gagal');
  ok(urut.indexOf('INDOMARET') > urut.indexOf('BNI'), 'bank dicoba sebelum gerai', urut.slice(-4).join(','));

  /* ------------------ B) vaStatus: contractId wajib & pesan jelas */
  console.log('\n== B) contractId VA: tidak dikirim kosong, pesan jelas ==');
  const k = { apiKey: PARTNER_ID, privateKey: merchant.privateKey, mode: 'production' };
  const tanpaCid = await winpayLib.vaStatus(k, { va: '226911', trxId: 'UJIVA001', contractId: '' });
  ok(tanpaCid.ok === false && tanpaCid.contractKurang === true,
    'status VA tanpa contractId ditolak dengan jelas (bukan error vendor samar)',
    String(tanpaCid.message).slice(0, 120));
  ok(/contractId/i.test(String(tanpaCid.message)), 'pesan menyebut contractId', String(tanpaCid.message).slice(0, 100));

  /* Checkout BNI (channel AKTIF di akun tiruan) → contractId tersimpan → status terbaca. */
  const invBni = buatTagihan();
  const bayarBni = await bayar(c, invBni.nomor, 'BNI');
  const mBni = metaInvoice(invBni.nomor);
  ok(bayarBni.status === 302, 'checkout BNI diproses', String(bayarBni.status));
  ok(mBni.meta.jenis === 'va' && mBni.meta.channel === 'BNI' && !!mBni.meta.contractId,
    'VA BNI dibuat & contractId tersimpan', JSON.stringify({ c: mBni.meta.channel, cid: !!mBni.meta.contractId }));
  const statusBni = await winpayLib.vaStatus(k, {
    va: mBni.meta.va, trxId: mBni.meta.trxId, channel: 'BNI', contractId: mBni.meta.contractId
  });
  ok(statusBni.ok === true && statusBni.paid === false, 'status VA BNI terbaca (belum dibayar)',
    JSON.stringify({ ok: statusBni.ok, paid: statusBni.paid, code: statusBni.code }));

  /* ------------------------------- C) QRIS query: contractId wajib */
  console.log('\n== C) QRIS query tanpa contractId → pesan jelas ==');
  const qKosong = await winpayLib.qrisQuery(k, { referenceNo: 'UJIQRS001', contractId: '' });
  ok(qKosong.ok === false && qKosong.contractKurang === true,
    'query QRIS tanpa contractId dikembalikan dengan pesan jelas (dulu 5005102)',
    String(qKosong.message).slice(0, 110));

  /* ------------------------------------------- D) checkout QRIS */
  console.log('\n== D) Checkout QRIS benar-benar membuat QR ==');
  const invQ = buatTagihan();
  const bayarQ = await bayar(c, invQ.nomor, 'QRIS');
  const mQ = metaInvoice(invQ.nomor);
  ok(bayarQ.status === 302, 'checkout QRIS diproses');
  ok(mQ.meta.jenis === 'qris' && !!mQ.meta.contractId,
    'QRIS dibuat (bukan jatuh ke VA) & contractId tersimpan',
    JSON.stringify({ jenis: mQ.meta.jenis, cid: !!mQ.meta.contractId }));
  const cekQ = await pg.cekPembayaran(mQ.t);
  ok(cekQ.ok === true && cekQ.jenis === 'qris', 'status QRIS bisa dicek (contractId tersedia)',
    JSON.stringify({ ok: cekQ.ok, jenis: cekQ.jenis, paid: cekQ.paid }));

  /* --------------------------- E) bank lain (BCA) otomatis fallback */
  console.log('\n== E) Channel yang belum aktif → dipakai channel lain (bukan mentok) ==');
  const invBca = buatTagihan();
  const bayarBca = await bayar(c, invBca.nomor, 'BCA');
  const mBca = metaInvoice(invBca.nomor);
  ok(bayarBca.status === 302, 'checkout BCA diproses');
  ok(mBca.meta.jenis === 'va' && mBca.meta.channel && mBca.meta.channel !== 'BCA',
    'BCA belum aktif → otomatis dipakai channel lain yang aktif', String(mBca.meta.channel));
  ok(/tidak tersedia untuk akun ini/i.test(loc(bayarBca)), 'pesan menyebut channel yang tidak tersedia',
    loc(bayarBca).slice(0, 160));
  ok(['BRI', 'BNI', 'INDOMARET', 'ALFAMART', 'FASTPAY'].includes(String(mBca.meta.channel)),
    'channel pengganti adalah yang benar-benar aktif', String(mBca.meta.channel));

  /* --------------------------- F) Indomaret & Alfamart (retail) */
  console.log('\n== F) Indomaret & Alfamart: kode bayar gerai ==');
  const invInd = buatTagihan();
  const bayarInd = await bayar(c, invInd.nomor, 'INDOMARET');
  const mInd = metaInvoice(invInd.nomor);
  ok(bayarInd.status === 302 && mInd.meta.jenis === 'retail' && mInd.meta.channel === 'INDOMARET',
    'Indomaret membuat kode bayar (jenis retail)', JSON.stringify({ j: mInd.meta.jenis, c: mInd.meta.channel }));
  ok(!!mInd.meta.va && !!mInd.meta.contractId, 'kode bayar & contractId tersimpan',
    JSON.stringify({ kode: mInd.meta.va, cid: !!mInd.meta.contractId }));
  const halInd = await c.req(`/invoice/${encodeURIComponent(invInd.nomor)}`);
  ok(/Kode Bayar Indomaret/i.test(halInd.text), 'invoice menampilkan “Kode Bayar Indomaret”');
  ok(/bayar <strong>TUNAI|TUNAI tepat/i.test(halInd.text) || /TUNAI/.test(halInd.text),
    'invoice menjelaskan pembayaran tunai di gerai');
  ok(halInd.text.includes(mInd.meta.va.trim()), 'kode bayar tercetak di invoice');

  const invAlf = buatTagihan();
  const bayarAlf = await bayar(c, invAlf.nomor, 'ALFAMART');
  const mAlf = metaInvoice(invAlf.nomor);
  ok(bayarAlf.status === 302 && mAlf.meta.jenis === 'retail' && mAlf.meta.channel === 'ALFAMART',
    'Alfamart membuat kode bayar', String(mAlf.meta.channel));
  const cekAlf = await winpayLib.vaStatus(k, {
    va: mAlf.meta.va, trxId: mAlf.meta.trxId, channel: 'ALFAMART', contractId: mAlf.meta.contractId
  });
  ok(cekAlf.ok === true, 'status kode bayar Alfamart bisa dicek', String(cekAlf.code));

  /* ------------------------ G) tes koneksi tidak salah menyimpulkan */
  console.log('\n== G) Tes koneksi & uji channel ==');
  const tes = await winpayLib.vaStatus(k, { va: '0', trxId: 'TESPROBE1', contractId: '00000000-0000-0000-0000-000000000000' });
  ok(!/^401/.test(String(tes.code || '')), 'probe VA: signature diterima (bukan 401)', String(tes.code));
  const tesKoneksi = await winpayLib.tes(k);
  ok(tesKoneksi.ok === true, 'tes koneksi sukses', String(tesKoneksi.message).slice(0, 120));
  ok(!/Virtual Account: BELUM AKTIF/.test(tesKoneksi.message),
    'tes koneksi TIDAK lagi menyimpulkan “VA BELUM AKTIF” dari probe acak',
    String(tesKoneksi.message).slice(0, 160));
  ok(/QRIS: SIAP/.test(tesKoneksi.message) || tesKoneksi.qrisSiap === true,
    'tes koneksi melaporkan QRIS siap (kredensial terbukti)', String(tesKoneksi.message).slice(0, 140));

  const ujiCh = await winpayLib.ujiChannel(k);
  ok(ujiCh.ok === true, 'uji channel: ada channel aktif', String(ujiCh.message).slice(0, 140));
  ok(ujiCh.aktif.includes('BRI') && ujiCh.aktif.includes('INDOMARET') && ujiCh.aktif.includes('ALFAMART'),
    'uji channel melaporkan BRI, Indomaret & Alfamart aktif', ujiCh.aktif.join(','));
  ok(!ujiCh.aktif.includes('BCA') && !ujiCh.aktif.includes('DANAMON'),
    'uji channel melaporkan BCA/Danamon tidak aktif apa adanya', ujiCh.aktif.join(','));
  ok(ujiCh.hasil.every(h => h.aktif || /4002700|tidak aktif|belum diaktifkan/i.test(h.message)),
    'channel tidak aktif dijelaskan dengan alasan nyata');

  /* ---------------------------------- H) halaman & tombol terkait */
  console.log('\n== H) Halaman Payment Gateway ==');
  const halPg = await c.req('/admin/integrasi/payment');
  ok(halPg.status === 200, 'halaman Payment Gateway terbuka');
  ok(/Indomaret/.test(halPg.text) && /Alfamart/.test(halPg.text), 'pilihan channel memuat Indomaret & Alfamart');
  ok(/Uji semua channel/.test(halPg.text), 'tombol “Uji semua channel” tersedia');
  ok(/data-salin-target|data-salin-value/.test(halPg.text), 'tombol Salin tetap tersedia');

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1366, height: 1100 }, locale: 'id-ID' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const invUi = buatTagihan();
    await page.goto(`${BASE}/invoice/${encodeURIComponent(invUi.nomor)}`, { waitUntil: 'networkidle' });
    const opsi = await page.locator('#f-channel option').allInnerTexts();
    ok(opsi.some(t => /QRIS/i.test(t)), 'invoice: pilihan QRIS ada', opsi.slice(0, 3).join(' | '));
    ok(opsi.some(t => /BCA/i.test(t)) && opsi.some(t => /BNI/i.test(t)), 'invoice: pilihan bank BCA & BNI ada');
    ok(opsi.some(t => /Indomaret/i.test(t)) && opsi.some(t => /Alfamart/i.test(t)),
      'invoice: pilihan Indomaret & Alfamart ada');
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/winpay-channel-invoice.png`, fullPage: false });
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'invoice tidak overflow', JSON.stringify(lebar));
    ok(errors.length === 0, 'tidak ada error JavaScript', errors.slice(0, 3).join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji browser: ' + err.message);
  } finally {
    await browser.close();
  }

  /* -------------------- I) bayar QRIS lewat UI memilih metode QRIS */
  console.log('\n== I) Pelanggan memilih QRIS lewat halaman invoice ==');
  const invPilih = buatTagihan();
  await page2Pilih(invPilih.nomor);
  async function page2Pilih(nomor) {
    const b2 = await chromium.launch();
    const c2 = await b2.newContext({ viewport: { width: 1280, height: 900 } });
    const p2 = await c2.newPage();
    try {
      await p2.goto(`${BASE}/invoice/${encodeURIComponent(nomor)}`, { waitUntil: 'networkidle' });
      await p2.selectOption('#f-channel', 'QRIS');
      await Promise.all([p2.waitForNavigation({ waitUntil: 'domcontentloaded' }), p2.click('button[type="submit"]')]);
      ok(p2.url().includes('ok='), 'klik bayar dengan QRIS kembali ke invoice (bukan ke situs vendor)', p2.url().slice(0, 120));
      const teks = await p2.locator('body').innerText();
      ok(/QRIS/i.test(teks), 'invoice menampilkan blok QRIS setelah bayar',
        teks.replace(/\s+/g, ' ').slice(0, 160));
      ok(await p2.locator('img[alt^="QRIS"]').count() >= 1, 'gambar QR tampil di invoice');
      ok(/Cek status pembayaran/i.test(teks), 'tombol cek status tersedia di blok QRIS');
    } finally {
      await b2.close();
    }
    const m = metaInvoice(nomor);
    ok(m.meta.jenis === 'qris', 'pilihan QRIS menghasilkan transaksi QRIS (bukan VA)',
      JSON.stringify({ jenis: m.meta.jenis }));
  }

  await winpay.close();
  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

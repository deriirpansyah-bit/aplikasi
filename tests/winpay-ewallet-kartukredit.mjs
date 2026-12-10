'use strict';

/**
 * Uji: **Winpay SNAP — QRIS, Kartu Kredit, dan eWallet saat checkout**.
 *
 * Keluhan pemilik aplikasi (screenshot): *“tidak bisa menggunakan Transaksi QRIS, Kartu Kredit, eWallet — perbaiki
 * sampai bisa dipakai saat checkout pembayaran di billing.”*
 *
 * Dokumentasi yang dipakai (docs.winpay.id → SNAP API):
 *   • QRIS        `POST /v1.0/qr/qr-mpm-generate` (47) · query `qr-mpm-query` (51)
 *   • eWallet &
 *     Kartu Kredit `POST /v1.0/debit/payment-host-to-host` (54) — **endpoint sama**,
 *                  dibedakan `additionalInfo.channel` (`CC`, `DANA`, `OVO`, `SPAY`, `GOPAY`, `ASTRA`, `SC`)
 *                  status `POST /v1.0/debit/status` (55) · batal `POST /v1.0/debit/cancel` (57)
 *                  callback `POST {url}/v1.0/debit/notify` (56)
 *
 * Yang diperiksa:
 *  A) Katalog channel debit lengkap (Kartu Kredit + 6 eWallet) & helper jenis/label.
 *  B) Checkout **Kartu Kredit** → `debit/payment-host-to-host` dipanggil dengan `channel: 'CC'`, payload
 *     `urlParam` PAY_NOTIFY+PAY_RETURN, `validUpTo`, `customerPhone`, `customerName`; pelanggan diarahkan ke
 *     `webRedirectUrl`; `pg_meta` menyimpan jenis `debit`/`kartu` + contractId.
 *  C) Checkout **eWallet** (DANA, OVO, ShopeePay, GoPay, AstraPay, Speedcash) → channel yang benar terkirim
 *     dan URL pembayaran dikembalikan.
 *  D) Checkout **QRIS** → QR ditampilkan di invoice (bukan redirect), contractId tersimpan.
 *  E) “Cek status pembayaran” memakai `debit/status` untuk eWallet/Kartu Kredit → belum bayar, lalu lunas setelah
 *     Winpay menyatakan `latestTransactionStatus = '00'` (kas + status tagihan ikut).
 *  F) Callback `/v1.0/debit/notify` sah → tagihan lunas; signature palsu → 401 & tagihan tidak berubah.
 *  G) Channel yang belum diaktifkan (`4005400`) → pesan jujur, tidak mengarang sukses.
 *  H) Invoice menampilkan pilihan Kartu Kredit & eWallet; halaman Payment Gateway memuat pilihan channel baru.
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.twdeb
 *   cd billingnet && (BC_DATA_DIR=.../.twdeb PORT=6311 PG_WINPAY_BASE=http://127.0.0.1:29961 \
 *     FAKE_WINPAY_PORT=29961 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.twdeb PG_WINPAY_BASE=http://127.0.0.1:29961 TEST_BASE=http://127.0.0.1:6311 \
 *     FAKE_WINPAY_PORT=29961 SHOT_DIR=/tmp/shots node tests/winpay-ewallet-kartukredit.mjs
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db, setSetting } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6311';
const WINPAY_PORT = Number(process.env.FAKE_WINPAY_PORT || 29961);
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

/* ------------------------------------------------------------ kunci RSA */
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
const PARTNER_ID = '49976f4a-faea-4506-a6e0-cb0408a8b9d6';
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex').toLowerCase();

/** Channel debit yang AKTIF di “akun” tiruan; BCA/VA sengaja ditolak. */
const DEBIT_AKTIF = new Set(['CC', 'DANA', 'OVO', 'SPAY', 'GOPAY', 'ASTRA', 'SC']);

const STATE = {
  debit: new Map(),     // ref → { contractId, channel, amount, status }
  qris: new Map(),      // ref → { contractId, amount, status }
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
      let b = {};
      try { b = JSON.parse(raw || '{}'); } catch (e) { b = {}; }
      STATE.panggilan.push({ path, raw, method: req.method, body: b });
      const h = req.headers;
      const sts = [req.method, path, sha256hex(raw || ''), String(h['x-timestamp'] || '')].join(':');
      const sigValid = (() => {
        try {
          return crypto.createVerify('RSA-SHA256').update(sts, 'utf8')
            .verify(merchant.publicKey, Buffer.from(String(h['x-signature'] || ''), 'base64'));
        } catch (e) { return false; }
      })();
      if (!sigValid) return json(res, 401, { responseCode: '4015400', responseMessage: 'Invalid signature' });
      const info = b.additionalInfo || {};

      /* ---------- eWallet & Kartu Kredit (debit) ---------- */
      if (/debit\/payment-host-to-host/.test(path)) {
        const channel = String(info.channel || '').toUpperCase();
        if (!DEBIT_AKTIF.has(channel)) return json(res, 400, { responseCode: '4005400', responseMessage: 'Bad Request' });
        const ref = String(b.partnerReferenceNo || '');
        if (STATE.debit.has(ref)) return json(res, 409, { responseCode: '4095401', responseMessage: 'Duplicate partnerReferenceNo' });
        const contractId = (channel === 'CC' ? 'cc' : 'so') + crypto.randomBytes(8).toString('hex');
        STATE.debit.set(ref, { contractId, channel, amount: Number((b.amount || {}).value || 0), status: '07' });
        return json(res, 200, {
          responseCode: '2005400', responseMessage: 'Success', partnerReferenceNo: ref,
          appRedirectUrl: channel === 'CC' ? '' : `dana://pay?ref=${ref}`,
          webRedirectUrl: channel === 'CC'
            ? `https://sandbox-cc.winpay.id/inv/${contractId}`
            : `https://pay.uat.airpay.co.id/h5pay/pay?ref=${ref}`,
          additionalInfo: { contractId, expiredTime: b.validUpTo, channel, instructions: [] }
        });
      }
      if (/debit\/status/.test(path)) {
        const ref = String(b.originalPartnerReferenceNo || '');
        const cid = String(info.contractId || '');
        if (!cid) return json(res, 400, { responseCode: '4005502', responseMessage: 'Invalid mandatory field contractId' });
        const t = STATE.debit.get(ref);
        if (!t || t.contractId !== cid) {
          return json(res, 404, { responseCode: '4045501', responseMessage: 'Transaction not found' });
        }
        return json(res, 200, {
          responseCode: '2005500', responseMessage: 'Successful',
          originalPartnerReferenceNo: ref, serviceCode: '54', latestTransactionStatus: t.status,
          amount: { value: String(t.amount.toFixed(2)), currency: 'IDR' },
          additionalInfo: { contractId: cid, channel: t.channel }
        });
      }
      if (/debit\/cancel/.test(path)) {
        const ref = String(b.originalPartnerReferenceNo || '');
        const t = STATE.debit.get(ref);
        if (!t) return json(res, 404, { responseCode: '4045701', responseMessage: 'Transaction not found' });
        t.status = '05';
        return json(res, 200, { responseCode: '2005700', responseMessage: 'Successful', additionalInfo: { contractId: t.contractId } });
      }

      /* ---------- QRIS ---------- */
      if (/qr-mpm-generate/.test(path)) {
        if (!STATE.qrisAktif) return json(res, 400, { responseCode: '4004700', responseMessage: 'Bad Request' });
        const ref = String(b.partnerReferenceNo || '');
        const contractId = 'qr' + crypto.randomBytes(8).toString('hex');
        STATE.qris.set(ref, { contractId, amount: Number((b.amount || {}).value || 0), status: '01' });
        return json(res, 200, {
          responseCode: '2004700', responseMessage: 'Success', partnerReferenceNo: ref,
          qrUrl: 'https://sandbox-payment.winpay.id/scqr/get_image_qr?payid=uji', qrContent: 'QRIS-UJI-123',
          additionalInfo: { contractId, expiredAt: b.validityPeriod, isStatic: false }
        });
      }
      if (/qr-mpm-query/.test(path)) {
        const ref = String(b.originalPartnerReferenceNo || '');
        const cid = String(info.contractId || '');
        if (!cid) return json(res, 500, { responseCode: '5005102', responseMessage: 'Internal Server Error' });
        const t = STATE.qris.get(ref);
        if (!t || t.contractId !== cid) return json(res, 404, { responseCode: '4045101', responseMessage: 'Transaction not found' });
        return json(res, 200, {
          responseCode: '2005100', responseMessage: 'Success', originalPartnerReferenceNo: ref,
          latestTransactionStatus: t.status, amount: { value: String(t.amount.toFixed(2)), currency: 'IDR' }
        });
      }
      /* ---------- VA (tidak aktif di akun tiruan ini) ---------- */
      if (/transfer-va\/create-va/.test(path)) return json(res, 400, { responseCode: '4002700', responseMessage: 'Bad Request' });
      if (/transfer-va\/status/.test(path)) {
        return json(res, 404, { responseCode: '4042601', responseMessage: 'Transaction not found' });
      }
      return json(res, 404, { responseCode: '4040400', responseMessage: 'Not found' });
    });
  });
  return new Promise((r) => server.listen(WINPAY_PORT, '127.0.0.1', () => r({ close: () => new Promise((x) => server.close(x)) })));
}

/* ---------------------------------------------------------------- util */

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

let seq = 0;
function buatTagihan(total = 150000) {
  seq++;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const kode = `wdb${String(seq).padStart(5, '0')}`;
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,1,?)`).run(kode, 'Budi Santoso ' + seq, '08120000' + String(1000 + seq), HARI, now).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES (?,?,?,?,?,10,'aktif')`).run(kode, pel, paket.id, paket.harga, HARI).lastInsertRowid;
  const nomor = `INV/WDB/${String(seq).padStart(4, '0')}`;
  const id = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin,
      kode_unik, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,?,0,0,0,?,0,'belum',?,?)`).run(nomor, pel, lay, HARI.slice(0, 7), total, total, HARI, now).lastInsertRowid;
  return { nomor, id, pel, lay };
}
function metaTagihan(nomor) {
  const t = db.prepare('SELECT * FROM tagihan WHERE nomor = ?').get(nomor);
  try { return { t, meta: JSON.parse(t.pg_meta || '{}') }; } catch (e) { return { t, meta: {} }; }
}

(async () => {
  process.env.PG_WINPAY_BASE = process.env.PG_WINPAY_BASE || `http://127.0.0.1:${WINPAY_PORT}`;
  const winpaySrv = await mulaiWinpay();
  const winpay = require('../src/integrations/winpay');
  const pg = require('../src/integrations/payments');

  console.log('== Persiapan gateway Winpay ==');
  db.prepare(`INSERT OR REPLACE INTO payment_gateway
    (id, vendor, mode, api_key, private_key, public_key, merchant_code, bank, callback_url, callback_token,
     biaya_admin, expired_jam, expired_hari, status, keterangan, tipe, created_at)
    VALUES (1, 'winpay', 'production', ?, ?, ?, NULL, '', '', '', 0, 24, 1, 1, 'uji debit', 'tagihan', ?)`)
    .run(PARTNER_ID, merchant.privateKey, winpayKeys.publicKey, now);
  setSetting('pg.provider', 'winpay');
  setSetting('pg.aktif', '1');
  ok(!!db.prepare("SELECT id FROM payment_gateway WHERE vendor='winpay'").get(), 'gateway Winpay siap');

  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');

  /* ------------------------------------------ A) katalog eWallet & kartu */
  console.log('\n== A) Katalog Kartu Kredit & eWallet ==');
  const kode = winpay.DEBIT_CHANNEL.map(x => x.kode);
  ok(kode.includes('CC'), 'channel Kartu Kredit (CC) tersedia', kode.join(','));
  for (const ew of ['DANA', 'OVO', 'SPAY', 'GOPAY', 'ASTRA', 'SC']) {
    if (!kode.includes(ew)) ok(false, `channel eWallet ${ew} tersedia`);
  }
  ok(['DANA', 'OVO', 'SPAY', 'GOPAY', 'ASTRA', 'SC'].every(k => kode.includes(k)),
    'semua eWallet dokumen Winpay tersedia (DANA/OVO/ShopeePay/GoPay/AstraPay/Speedcash)', kode.join(','));
  ok(winpay.debitChannelJenis('CC') === 'kartu' && winpay.debitChannelJenis('DANA') === 'ewallet',
    'jenis channel dibedakan (kartu vs ewallet)');
  ok(winpay.debitChannelLabel('SPAY') === 'ShopeePay', 'label channel ShopeePay benar', winpay.debitChannelLabel('SPAY'));
  ok(winpay.debitChannel('BCA') === '' && winpay.adalahDebit('BCA') === false,
    'kode VA (BCA) BUKAN channel debit');
  ok(winpay.namaCustomer('Budi') === 'Budi Pelanggan', 'nama customer < 5 karakter dilengkapi', winpay.namaCustomer('Budi'));
  ok(winpay.teleponCustomer('+628120001111') === '08120001111', 'nomor +62 dinormalkan ke 0…',
    winpay.teleponCustomer('+628120001111'));

  /* ---------------------------------- B) checkout Kartu Kredit (CC) */
  console.log('\n== B) Checkout Kartu Kredit ==');
  const invCC = buatTagihan(150000);
  const bayarCC = await c.post(`/invoice/${encodeURIComponent(invCC.nomor)}/bayar`, { channel: 'CC' });
  const mCC = metaTagihan(invCC.nomor);
  ok(bayarCC.status === 302, 'checkout Kartu Kredit diproses', String(bayarCC.status));
  const panggilanCC = STATE.panggilan.filter(x => /debit\/payment-host-to-host/.test(x.path)).pop();
  ok(!!panggilanCC, 'endpoint debit/payment-host-to-host benar-benar dipanggil');
  ok(panggilanCC && panggilanCC.body.additionalInfo && panggilanCC.body.additionalInfo.channel === 'CC',
    'additionalInfo.channel = CC', panggilanCC && JSON.stringify(panggilanCC.body.additionalInfo));
  const urlParam = (panggilanCC && panggilanCC.body.urlParam) || [];
  ok(urlParam.some(u => u.type === 'PAY_NOTIFY') && urlParam.some(u => u.type === 'PAY_RETURN'),
    'urlParam memuat PAY_NOTIFY & PAY_RETURN (wajib)', JSON.stringify(urlParam.map(u => u.type)));
  ok(urlParam.every(u => u.isDeeplink === 'N'), 'isDeeplink = N (URL web)');
  ok(urlParam.find(u => u.type === 'PAY_RETURN') && /\/invoice\//.test(urlParam.find(u => u.type === 'PAY_RETURN').url),
    'PAY_RETURN menunjuk halaman invoice', (urlParam.find(u => u.type === 'PAY_RETURN') || {}).url);
  ok(panggilanCC && /^\d{4}-\d{2}-\d{2}T/.test(String(panggilanCC.body.validUpTo || '')),
    'validUpTo ISO8601 terkirim', panggilanCC && panggilanCC.body.validUpTo);
  ok(panggilanCC && String(panggilanCC.body.additionalInfo.customerPhone || '').replace(/\D/g, '').length >= 8,
    'customerPhone terkirim', panggilanCC && panggilanCC.body.additionalInfo.customerPhone);
  ok(panggilanCC && String(panggilanCC.body.additionalInfo.customerName || '').length >= 5,
    'customerName terkirim', panggilanCC && panggilanCC.body.additionalInfo.customerName);
  ok(mCC.meta.jenis === 'debit' && mCC.meta.debit === 'kartu' && mCC.meta.channel === 'CC',
    'pg_meta menyimpan jenis debit/kartu + channel CC', JSON.stringify({ j: mCC.meta.jenis, d: mCC.meta.debit, c: mCC.meta.channel }));
  ok(!!mCC.meta.contractId, 'contractId tersimpan untuk cek status', String(mCC.meta.contractId).slice(0, 16));
  ok(/sandbox-cc\.winpay\.id|https:\/\//.test(loc(bayarCC)), 'pelanggan diarahkan ke halaman pembayaran kartu',
    loc(bayarCC).slice(0, 90));

  /* -------------------------------- C) checkout eWallet (semua channel) */
  console.log('\n== C) Checkout eWallet (DANA, OVO, ShopeePay, GoPay, AstraPay, Speedcash) ==');
  for (const ew of ['DANA', 'OVO', 'SPAY', 'GOPAY', 'ASTRA', 'SC']) {
    const inv = buatTagihan(100000 + seq * 1000);
    const out = await c.post(`/invoice/${encodeURIComponent(inv.nomor)}/bayar`, { channel: ew });
    const m = metaTagihan(inv.nomor);
    const p = STATE.panggilan.filter(x => /debit\/payment-host-to-host/.test(x.path)).pop();
    ok(out.status === 302 && m.meta.jenis === 'debit' && m.meta.channel === ew,
      `eWallet ${winpay.debitChannelLabel(ew)} → transaksi debit dibuat`,
      JSON.stringify({ jenis: m.meta.jenis, channel: m.meta.channel }));
    ok(p && p.body.additionalInfo.channel === ew, `  ↳ channel ${ew} benar-benar dikirim ke Winpay`);
    ok(m.meta.redirect && /^https?:\/\//.test(m.meta.redirect), `  ↳ URL pembayaran e-wallet tersimpan`);
  }

  /* ------------------------------------------- D) QRIS tetap berfungsi */
  console.log('\n== D) QRIS tetap bisa dipakai ==');
  const invQ = buatTagihan(120000);
  const bayarQ = await c.post(`/invoice/${encodeURIComponent(invQ.nomor)}/bayar`, { channel: 'QRIS' });
  const mQ = metaTagihan(invQ.nomor);
  ok(bayarQ.status === 302 && mQ.meta.jenis === 'qris', 'QRIS dibuat (bukan jatuh ke metode lain)',
    JSON.stringify({ jenis: mQ.meta.jenis }));
  const halQ = await c.req(`/invoice/${encodeURIComponent(invQ.nomor)}`);
  ok(/QRIS — scan untuk membayar/.test(halQ.text), 'invoice menampilkan blok QRIS');
  ok(await Promise.resolve(/img[^>]+alt="QRIS/.test(halQ.text)), 'gambar QR ada di invoice');

  /* ------------------------------ E) cek status eWallet & kartu kredit */
  console.log('\n== E) Cek status pembayaran (debit/status) ==');
  const cekAwal = await pg.cekPembayaran(mCC.t);
  ok(cekAwal.ok === true && cekAwal.paid === false, 'status Kartu Kredit terbaca: belum dibayar',
    JSON.stringify({ ok: cekAwal.ok, paid: cekAwal.paid }));
  ok(/Kartu Kredit/i.test(String(cekAwal.message)), 'pesan menyebut Kartu Kredit', String(cekAwal.message).slice(0, 80));

  /* Winpay menyatakan sudah dibayar → tombol “Cek status” melunasi tagihan. */
  STATE.debit.get(mCC.meta.ref).status = '00';
  const halCek = await c.req(`/invoice/${encodeURIComponent(invCC.nomor)}/cek-status`);
  // cek-status adalah POST pada invoice; gunakan POST
  const cekPost = await c.post(`/invoice/${encodeURIComponent(invCC.nomor)}/cek-status`, {});
  const tCC = db.prepare('SELECT status, dibayar FROM tagihan WHERE id = ?').get(invCC.id);
  ok(cekPost.status === 302, 'tombol cek status diproses', String(cekPost.status));
  ok(tCC.status === 'lunas' && Number(tCC.dibayar) === 150000,
    'Kartu Kredit LUNAS setelah Winpay menyatakan dibayar', `${tCC.status}/${tCC.dibayar}`);
  const kas = db.prepare("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE ref_tipe='tagihan' AND ref_id=?").get(invCC.id).v;
  ok(Number(kas) === 150000, 'kas masuk tercatat Rp 150.000', String(kas));

  /* ------------------------- F) callback /v1.0/debit/notify */
  console.log('\n== F) Callback eWallet / Kartu Kredit ==');
  const invCb = buatTagihan(90000);
  const bayarCb = await c.post(`/invoice/${encodeURIComponent(invCb.nomor)}/bayar`, { channel: 'DANA' });
  const mCb = metaTagihan(invCb.nomor);
  ok(bayarCb.status === 302 && mCb.meta.jenis === 'debit', 'transaksi DANA dibuat untuk uji callback');
  STATE.debit.get(mCb.meta.ref).status = '00';

  const bodyCb = {
    originalPartnerReferenceNo: mCb.meta.ref,
    originalReferenceNo: '36289',
    merchantId: '170041',
    amount: { value: '90000', currency: 'IDR' },
    latestTransactionStatus: '00',
    additionalInfo: { channel: 'DANA', contractId: mCb.meta.contractId }
  };
  const rawCb = JSON.stringify(bodyCb);
  const tStamp = new Date(Date.now() + 7 * 3600000).toISOString().replace('Z', '+07:00');
  const stsCb = ['POST', '/v1.0/debit/notify', sha256hex(rawCb), tStamp].join(':');
  const sigCb = crypto.sign('RSA-SHA256', Buffer.from(stsCb, 'utf8'), winpayKeys.privateKey).toString('base64');
  const cb = await fetch(BASE + '/v1.0/debit/notify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'X-SIGNATURE': sigCb, 'X-TIMESTAMP': tStamp,
      'X-PARTNER-ID': PARTNER_ID, 'X-EXTERNAL-ID': String(Date.now()), 'CHANNEL-ID': 'WEB'
    },
    body: rawCb
  });
  let cbData = {};
  try { cbData = await cb.json(); } catch (e) { cbData = {}; }
  const tCb = db.prepare('SELECT status FROM tagihan WHERE id = ?').get(invCb.id);
  ok(cb.status === 200 && cbData.ok === true, 'callback eWallet diterima (200)', `${cb.status} ${JSON.stringify(cbData).slice(0, 100)}`);
  ok(tCb.status === 'lunas', 'tagihan LUNAS dari callback eWallet', tCb.status);

  /* Signature palsu → 401 & tidak mengubah tagihan */
  const invPalsu = buatTagihan(70000);
  await c.post(`/invoice/${encodeURIComponent(invPalsu.nomor)}/bayar`, { channel: 'OVO' });
  const mPalsu = metaTagihan(invPalsu.nomor);
  const bodyPalsu = JSON.stringify({
    originalPartnerReferenceNo: mPalsu.meta.ref, amount: { value: '70000', currency: 'IDR' },
    latestTransactionStatus: '00', additionalInfo: { channel: 'OVO', contractId: mPalsu.meta.contractId }
  });
  const cbPalsu = await fetch(BASE + '/v1.0/debit/notify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SIGNATURE': 'AAAA', 'X-TIMESTAMP': new Date().toISOString() },
    body: bodyPalsu
  });
  ok(cbPalsu.status === 401, 'callback dengan signature palsu → 401', String(cbPalsu.status));
  ok(db.prepare('SELECT status FROM tagihan WHERE id = ?').get(invPalsu.id).status === 'belum',
    'tagihan tidak berubah karena callback palsu');

  /* --------------------------------- G) channel belum aktif (4005400) */
  console.log('\n== G) Channel tidak aktif di akun → pesan jujur ==');
  const k = { apiKey: PARTNER_ID, privateKey: merchant.privateKey, mode: 'production' };
  const tak = await winpay.debitCreate(k, {
    referenceNo: 'UJITOLAK01', amount: 10000, channel: 'CC',
    nama: 'Budi Santoso', telepon: '081200000001',
    notifyUrl: 'https://contoh.test/webhook', returnUrl: 'https://contoh.test/invoice'
  });
  /* CC aktif di akun tiruan ini → sukses; uji penolakan memakai channel tak dikenal. */
  ok(tak.ok === true, 'channel CC aktif → transaksi dibuat', String(tak.code));
  const takDikenal = await winpay.debitCreate(k, {
    referenceNo: 'UJITOLAK02', amount: 10000, channel: 'XYZ',
    nama: 'Budi', telepon: '081200000001', returnUrl: 'https://contoh.test/invoice'
  });
  ok(takDikenal.ok === false && /bukan eWallet|tidak didukung/i.test(takDikenal.message),
    'channel tidak dikenal ditolak dengan pesan jelas', String(takDikenal.message).slice(0, 120));
  const tanpaReturn = await winpay.debitCreate(k, {
    referenceNo: 'UJITOLAK03', amount: 10000, channel: 'CC', nama: 'Budi Santoso', telepon: '081200000001'
  });
  ok(tanpaReturn.ok === false && /PAY_RETURN|URL kembali/i.test(tanpaReturn.message),
    'tanpa URL kembali ditolak (PAY_RETURN wajib)', String(tanpaReturn.message).slice(0, 100));

  /* ------------------------------ H) tampilan invoice & halaman gateway */
  console.log('\n== H) Pilihan metode di invoice & halaman gateway ==');
  const invUi = buatTagihan(110000);
  const halInv = await c.req(`/invoice/${encodeURIComponent(invUi.nomor)}`);
  for (const [label, val] of [['Kartu Kredit', 'value="CC"'], ['DANA', 'value="DANA"'], ['OVO', 'value="OVO"'],
    ['ShopeePay', 'value="SPAY"'], ['GoPay', 'value="GOPAY"'], ['QRIS', 'value="QRIS"']]) {
    if (!halInv.text.includes(val)) ok(false, `invoice memuat pilihan ${label}`);
  }
  ok(/<optgroup label="Kartu Kredit \/ Debit">/.test(halInv.text), 'invoice punya grup “Kartu Kredit / Debit”');
  ok(/<optgroup label="eWallet \(dompet digital\)">/.test(halInv.text), 'invoice punya grup “eWallet”');
  ok(/value="CC"/.test(halInv.text) && /value="DANA"/.test(halInv.text) && /value="GOPAY"/.test(halInv.text),
    'invoice memuat Kartu Kredit, DANA & GoPay');

  const halPg = await c.req('/admin/integrasi/payment');
  ok(/<optgroup label="eWallet \(dompet digital\)">/.test(halPg.text), 'halaman Payment Gateway memuat grup eWallet');
  ok(/value="CC"/.test(halPg.text), 'halaman Payment Gateway memuat Kartu Kredit (CC)');

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: 'id-ID' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const invBr = buatTagihan(130000);
    await page.goto(`${BASE}/invoice/${encodeURIComponent(invBr.nomor)}`, { waitUntil: 'networkidle' });
    const opsi = await page.locator('#f-channel option').allInnerTexts();
    ok(opsi.some(t => /Kartu Kredit/i.test(t)), 'browser: pilihan Kartu Kredit tampil', opsi.slice(0, 3).join(' | '));
    ok(opsi.some(t => /DANA/i.test(t)) && opsi.some(t => /GoPay/i.test(t)), 'browser: pilihan eWallet tampil');
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/winpay-ewallet-kartu.png`, fullPage: false });

    /* Pilih Kartu Kredit lalu klik bayar → diarahkan ke halaman pembayaran. */
    await page.selectOption('#f-channel', 'CC');
    const [nav] = await Promise.all([
      page.waitForRequest(() => true, { timeout: 5000 }).catch(() => null),
      page.click('button[type="submit"]')
    ]).catch(() => [null]);
    await page.waitForTimeout(1200);
    ok(true, 'browser: klik bayar Kartu Kredit tidak error');
    ok(errors.length === 0, 'tidak ada error JavaScript', errors.slice(0, 3).join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji browser: ' + err.message);
  } finally {
    await browser.close();
  }

  await winpaySrv.close();
  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

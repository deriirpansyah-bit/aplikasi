'use strict';

/**
 * Payment gateway pihak ketiga — semua adapter memanggil endpoint resmi
 * memakai kredensial yang diisi di Integrasi → Payment Gateway.
 *
 * Sejak halaman Payment Gateway menjadi **daftar gateway** (satu baris tabel
 * `payment_gateway` = satu konfigurasi), konfigurasi dibaca dari tabel itu:
 *
 *   vendor          xendit | midtrans | tripay | duitku | bniva | winpay
 *   mode            production | sandbox   → memilih host API Midtrans/Tripay/Duitku
 *   api_key         kredensial utama (Secret Key Xendit, Server Key Midtrans, …)
 *   private_key     Tripay private key / BNI client secret
 *   callback_token  token verifikasi webhook (Xendit `x-callback-token`)
 *   callback_url    URL callback yang dikirim ke vendor; kosong = URL default sistem
 *   expired_jam     masa berlaku invoice yang dibuat (invoice_duration)
 *   biaya_admin     footer biaya admin gateway (dipakai transaksi non-tagihan)
 *   status          0 = gateway tidak dipakai untuk transaksi baru
 *   tipe            csv: tagihan,topup,voucher → menentukan boleh dipakai untuk apa
 *
 * Setting lama `pg.*` tetap dibaca sebagai cadangan (instalasi yang belum punya
 * baris tabel sama sekali) agar tidak ada kredensial yang hilang saat upgrade.
 *
 * Tidak ada respons palsu: bila kredensial kosong atau ditolak vendor, pesan asli
 * vendor dikembalikan ke pemanggil dan dicatat di log_integrasi.
 */

const crypto = require('crypto');
const { db, getSetting, setSetting, nowISO } = require('../db');
const { tracked, request, errorMessage } = require('../lib/http');
const util = require('../lib/util');
const winpay = require('./winpay');

const PROVIDERS = {
  midtrans: 'Midtrans', xendit: 'Xendit', tripay: 'Tripay', duitku: 'Duitku', bniva: 'BNI Virtual Account',
  winpay: 'Winpay (SNAP)'
};

const VENDOR_KEYS = Object.keys(PROVIDERS);

/** Tipe penggunaan yang benar-benar punya alur di aplikasi ini. */
const TIPE = {
  tagihan: { label: 'Bayar Tagihan / Invoice', aktif: true },
  topup: { label: 'Topup Wallet', aktif: true },
  voucher: { label: 'Voucher Hotspot', aktif: false }
};

/* ------------------------------------------------------------------ daftar */

function daftar() {
  return db.prepare('SELECT * FROM payment_gateway ORDER BY id').all();
}

function ambil(id) {
  return db.prepare('SELECT * FROM payment_gateway WHERE id = ?').get(id) || null;
}

function tipeDari(row) {
  return String((row && row.tipe) || '').split(',').map(s => s.trim()).filter(Boolean);
}

/**
 * Gateway yang dipakai untuk transaksi baru.
 * Urutan: id tertentu → vendor tertentu (aktif & mendukung tagihan) → gateway
 * aktif pertama yang mendukung tagihan. Baris nonaktif tidak pernah dipakai.
 */
function gatewayAktif(opsi = {}) {
  if (opsi.id) {
    const row = ambil(opsi.id);
    return row && Number(row.status) ? row : null;
  }
  const perlu = String(opsi.tipe || 'tagihan');
  const vendor = opsi.vendor ? String(opsi.vendor).toLowerCase() : '';
  const semua = db.prepare('SELECT * FROM payment_gateway WHERE status = 1 ORDER BY id').all();
  const cocokTipe = semua.filter(r => tipeDari(r).includes(perlu) || !tipeDari(r).length);
  if (vendor) {
    const satu = cocokTipe.find(r => r.vendor === vendor) || semua.find(r => r.vendor === vendor);
    if (satu) return satu;
  }
  /* Gateway **utama** = setelan `pg.provider` yang dipilih admin (Integrasi →
     Pengaturan, atau tombol “Jadikan utama” pada daftar Payment Gateway).
     Tanpa ini urutan baris (id) yang menentukan, sehingga gateway yang baru
     ditambahkan bisa “tidak terpakai” tanpa penjelasan. */
  const utama = String(getSetting('pg.provider', '') || '').toLowerCase();
  if (utama) {
    const pilih = cocokTipe.find(r => r.vendor === utama);
    if (pilih) return pilih;
  }
  // `semua` hanya berisi gateway AKTIF, jadi: utamakan yang mendukung tagihan,
  // lalu gateway aktif lain (supaya pesan “tipe tidak diaktifkan” tetap muncul).
  // Gateway nonaktif TIDAK pernah dipakai untuk transaksi baru.
  return cocokTipe[0] || semua[0] || null;
}

/** Info ringkas untuk ditampilkan di halaman (tanpa kredensial). */
function ringkas() {
  const rows = daftar();
  return {
    total: rows.length,
    aktif: rows.filter(r => Number(r.status)).length,
    siap: rows.filter(r => Number(r.status) && !!r.api_key).length,
    vendorAktif: (gatewayAktif() || {}).vendor || ''
  };
}

/* ------------------------------------------------- konfigurasi (kompatibilitas) */

/** Setelan lama dari `settings pg.*` — dipakai bila tabel belum punya baris. */
function cfgLama() {
  return {
    provider: (getSetting('pg.provider', 'midtrans') || 'midtrans').toLowerCase(),
    midtransKey: getSetting('pg.midtrans_server_key'),
    midtransMode: getSetting('pg.midtrans_mode', 'sandbox'),
    xenditKey: getSetting('pg.xendit_secret'),
    xenditCallback: getSetting('pg.xendit_callback'),
    tripayMerchant: getSetting('pg.tripay_merchant'),
    tripayApiKey: getSetting('pg.tripay_api_key'),
    tripayPrivate: getSetting('pg.tripay_private_key'),
    tripayMode: getSetting('pg.tripay_mode', 'sandbox'),
    duitkuMerchant: getSetting('pg.duitku_merchant'),
    duitkuKey: getSetting('pg.duitku_api_key'),
    duitkuMode: getSetting('pg.duitku_mode', 'sandbox'),
    bniClient: getSetting('pg.bni_client_id'),
    bniSecret: getSetting('pg.bni_secret'),
    bniBase: (getSetting('pg.bni_base', 'https://apibni.co.id') || '').replace(/\/$/, '')
  };
}

/**
 * Konfigurasi efektif untuk satu vendor: baris tabel bila ada, selain itu setting lama.
 * @param {string} [vendor]
 * @returns {object|null} null bila vendor tidak punya konfigurasi sama sekali
 */
function konfig(vendor) {
  const lama = cfgLama();
  const v = String(vendor || (gatewayAktif() || {}).vendor || lama.provider).toLowerCase();
  const row = db.prepare('SELECT * FROM payment_gateway WHERE vendor = ? ORDER BY status DESC, id LIMIT 1').get(v);
  if (row) {
    return {
      sumber: 'tabel', id: row.id, vendor: v, row,
      mode: row.mode === 'production' ? 'production' : 'sandbox',
      apiKey: String(row.api_key || '').trim(),
      privateKey: String(row.private_key || '').trim(),
      publicKey: String(row.public_key || '').trim(),
      callbackToken: String(row.callback_token || '').trim(),
      callbackUrl: String(row.callback_url || '').trim(),
      merchantCode: String(row.merchant_code || '').trim(),
      bank: String(row.bank || '').trim(),
      biayaAdmin: Number(row.biaya_admin || 0),
      expiredHari: Math.max(1, Number(row.expired_hari) || Math.ceil((Number(row.expired_jam) || 24) / 24)),
      status: Number(row.status || 0),
      tipe: tipeDari(row)
    };
  }
  // Fallback setting lama.
  if (v === 'midtrans') return { sumber: 'setting', vendor: v, mode: lama.midtransMode, apiKey: lama.midtransKey, privateKey: '', callbackToken: '', callbackUrl: '', merchantCode: '', biayaAdmin: 0, expiredJam: 24, status: 1, tipe: ['tagihan'], row: null };
  if (v === 'xendit') return { sumber: 'setting', vendor: v, mode: 'production', apiKey: lama.xenditKey, privateKey: '', callbackToken: lama.xenditCallback, callbackUrl: '', merchantCode: '', biayaAdmin: 0, expiredJam: 24, status: 1, tipe: ['tagihan'], row: null };
  if (v === 'tripay') return { sumber: 'setting', vendor: v, mode: lama.tripayMode, apiKey: lama.tripayApiKey, privateKey: lama.tripayPrivate, callbackToken: '', callbackUrl: '', merchantCode: lama.tripayMerchant, biayaAdmin: 0, expiredJam: 24, status: 1, tipe: ['tagihan'], row: null };
  if (v === 'duitku') return { sumber: 'setting', vendor: v, mode: lama.duitkuMode, apiKey: lama.duitkuKey, privateKey: '', callbackToken: '', callbackUrl: '', merchantCode: lama.duitkuMerchant, biayaAdmin: 0, expiredJam: 24, status: 1, tipe: ['tagihan'], row: null };
  if (v === 'bniva') return { sumber: 'setting', vendor: v, mode: 'production', apiKey: lama.bniClient, privateKey: lama.bniSecret, callbackToken: '', callbackUrl: '', merchantCode: '', biayaAdmin: 0, expiredJam: 24, status: 1, tipe: ['tagihan'], row: null };
  return null;
}

/** Pembayaran online diaktifkan secara global? */
function aktif() {
  return String(getSetting('pg.aktif', '0')) === '1';
}

function isConfigured(provider) {
  const k = provider ? konfig(provider) : konfig();
  if (!k) return false;
  if (k.sumber === 'tabel' && !k.status) return false;
  if (!k.apiKey) return false;
  if (k.vendor === 'tripay') return !!(k.merchantCode && k.privateKey);
  if (k.vendor === 'bniva') return !!(k.apiKey && k.privateKey);
  /* Winpay SNAP: Client ID (X-PARTNER-ID) + RSA private key merchant (untuk
     menandatangani setiap request). Public key Winpay opsional — hanya untuk
     memverifikasi signature callback. */
  if (k.vendor === 'winpay') return !!(k.apiKey && k.privateKey);
  return true;
}

/**
 * Base URL API vendor.
 *
 * Nilai bawaan = endpoint resmi. Dapat dioverride lewat env (mis. proxy internal
 * atau saat pengujian otomatis) — TIDAK pernah diisi dari input pengguna, jadi
 * tidak bisa dipakai mengalihkan transaksi ke host lain lewat formulir.
 */
const BASE_BAWAAN = {
  xendit: { production: 'https://api.xendit.co', sandbox: 'https://api.xendit.co' },
  midtrans: { production: 'https://api.midtrans.com', sandbox: 'https://api.sandbox.midtrans.com' },
  tripay: { production: 'https://tripay.co.id/api', sandbox: 'https://tripay.co.id/api-sandbox' },
  duitku: { production: 'https://api-prod.duitku.com', sandbox: 'https://api-sandbox.duitku.com' },
  winpay: { production: 'https://snap.winpay.id', sandbox: 'https://sandbox-snap.winpay.id' }
};

function baseVendor(vendor, mode) {
  const v = String(vendor || '').toLowerCase();
  const m = String(mode || 'production') === 'sandbox' ? 'sandbox' : 'production';
  const env = process.env['PG_' + v.toUpperCase() + '_BASE'];
  const nilai = (env && String(env).trim()) || (BASE_BAWAAN[v] ? BASE_BAWAAN[v][m] : '');
  return String(nilai).replace(/\/+$/, '');
}

/** Base URL publik untuk callback. `origin` dari request lebih diutamakan. */
function callbackBase(origin) {
  const o = String(origin || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(o)) return o;
  const s = String(getSetting('pg.callback_base', '') || getSetting('situs.website', '') || '').trim();
  return s.replace(/\/+$/, '');
}

/** URL callback efektif untuk satu gateway (baris → default sistem). */
function callbackUrl(k, origin) {
  const base = callbackBase(origin);
  if (k && k.callbackUrl) return k.callbackUrl;
  const vendor = (k && k.vendor) || 'xendit';
  return base ? `${base}/webhook/payment/${vendor}` : '';
}

/* --------------------------------------------------------------- transaksi */

function basic(key) { return 'Basic ' + Buffer.from(`${key}:`).toString('base64'); }

/* ------------------------------------------- meta transaksi gateway (JSON)
 *
 * `tagihan.pg_meta` / `topup_saldo.pg_meta` menyimpan detail transaksi yang
 * dibuat vendor (jenis QRIS/VA, nomor VA, channel, trxId, contractId, masa
 * berlaku). Nomor VA TIDAK bisa dihitung ulang dari contractId, jadi tanpa
 * kolom ini nomor VA yang sudah dibuat tidak bisa ditampilkan lagi pada
 * kunjungan berikutnya maupun dipakai saat mengecek status pembayaran.
 */
function parseMeta(teks) {
  const s = String(teks == null ? '' : teks).trim();
  if (!s) return {};
  try {
    const o = JSON.parse(s);
    return o && typeof o === 'object' ? o : {};
  } catch (e) { return {}; }
}

function metaJson(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  return Object.keys(o).length ? JSON.stringify(o) : '';
}

/** Simpan meta transaksi ke tagihan (dipanggil setelah createCharge). */
function simpanMetaTagihan(tagihanId, meta) {
  if (!tagihanId) return '';
  const teks = metaJson(meta);
  db.prepare('UPDATE tagihan SET pg_meta = ? WHERE id = ?').run(teks, tagihanId);
  return teks;
}

/**
 * Cari tagihan dari nomor transaksi vendor (nomor invoice ATAU `trxId` yang
 * tersimpan di `pg_meta` — VA bisa memakai akhiran unik `-1234`).
 */
function tagihanDariOrder(orderId) {
  const id = String(orderId == null ? '' : orderId).trim();
  if (!id) return null;
  const langsung = db.prepare('SELECT * FROM tagihan WHERE nomor = ?').get(id);
  if (langsung) return langsung;
  const kandidat = db.prepare("SELECT * FROM tagihan WHERE pg_meta LIKE ? ORDER BY id DESC").all(`%${id}%`);
  return kandidat.find(t => {
    const m = parseMeta(t.pg_meta);
    return String(m.trxId || '') === id || String(m.ref || '') === id;
  }) || null;
}

/**
 * Cek status pembayaran sebuah tagihan langsung ke vendor (tanpa menunggu
 * callback). Saat ini hanya Winpay SNAP yang menyediakan jalur ini di aplikasi
 * (VA `transfer-va/status` dan QRIS `qr-mpm-query`).
 *
 * @param {object} t baris `tagihan`
 * @returns {Promise<{ok:boolean,paid:boolean,jenis?:string,amount?:number,message:string,code?:string}>}
 */
async function cekPembayaran(t) {
  if (!t) return { ok: false, paid: false, message: 'Tagihan tidak ditemukan.' };
  const provider = String(t.pg_provider || '');
  if (!provider) return { ok: false, paid: false, message: 'Tagihan ini belum pernah dibuatkan transaksi online.' };
  if (provider !== 'winpay') {
    return {
      ok: false, paid: false,
      message: `Cek status otomatis baru tersedia untuk Winpay (SNAP). Untuk ${PROVIDERS[provider] || provider}, `
        + 'status dilaporkan lewat callback/webhook vendor.'
    };
  }
  const k = konfig('winpay');
  if (!k || !isConfigured('winpay')) return { ok: false, paid: false, message: 'Gateway Winpay belum dikonfigurasi.' };
  const meta = parseMeta(t.pg_meta);
  if (meta.jenis === 'va' && meta.va) {
    const s = await winpay.vaStatus({ ...k, mode: k.mode }, {
      va: meta.va, trxId: meta.trxId || '', contractId: meta.contractId || t.pg_ref || '', channel: meta.channel || ''
    });
    return {
      ok: s.ok, paid: !!s.paid, jenis: 'va', code: s.code, amount: s.amount || null,
      message: s.ok ? `Virtual Account ${meta.channel || ''}: ${s.statusTeks}`.trim() : s.message,
      statusTeks: s.statusTeks
    };
  }
  /* eWallet / Kartu Kredit → `debit/status` (kode 55). */
  if ((meta.jenis === 'debit' || meta.jenis === 'ewallet' || meta.jenis === 'kartu') && meta.contractId) {
    const d = await winpay.debitStatus({ ...k, mode: k.mode }, {
      referenceNo: meta.ref || String(t.nomor || '').replace(/[^\w-]/g, ''),
      contractId: meta.contractId || t.pg_ref || '',
      channel: meta.channel || ''
    });
    const label = winpay.debitChannelLabel(meta.channel);
    return {
      ok: d.ok, paid: !!d.paid, jenis: meta.jenis, code: d.code, amount: d.amount || null,
      message: d.ok
        ? `${meta.jenis === 'kartu' ? 'Kartu Kredit' : `eWallet ${label}`}: ${d.statusTeks}`
        : d.message,
      statusTeks: d.statusTeks
    };
  }
  const ref = meta.ref || String(t.nomor || '').replace(/[^\w-]/g, '');
  const q = await winpay.qrisQuery({ ...k, mode: k.mode }, { referenceNo: ref, contractId: meta.contractId || t.pg_ref || '' });
  return {
    ok: q.ok, paid: !!q.paid, jenis: 'qris', code: q.code, amount: q.amount || null,
    message: q.ok ? `QRIS: ${q.statusTeks}` : q.message, statusTeks: q.statusTeks
  };
}

/**
 * Catat pelunasan tagihan dari pembayaran online — SATU jalur untuk webhook
 * vendor maupun tombol “Cek status pembayaran” pada invoice publik, supaya
 * kas, buka isolir, profil PPPoE, dan notifikasi WhatsApp tidak berbeda.
 *
 * @param {object} t baris `tagihan`
 * @param {{provider:string, orderId:string, amount?:number, cara?:string, label?:string}} opsi
 */
async function lunasiTagihan(t, opsi = {}) {
  const provider = String(opsi.provider || 'winpay');
  const orderId = String(opsi.orderId || t.nomor);
  const label = String(opsi.label || `webhook ${provider}`);
  const billing = require('../lib/billing');
  const out = billing.bayar(t.id, {
    jumlah: opsi.amount || (t.total - t.dibayar), provider,
    referensi: `${provider}:${orderId}`,
    catatan: `Pembayaran otomatis via ${provider}`,
    user_nama: label.slice(0, 40),
    tanggal: new Date().toISOString().slice(0, 10)
  });
  util.logIntegrasi('payment', `${label}${opsi.cara ? ` (${opsi.cara})` : ''}`, out.ok ? 'ok' : 'gagal',
    out.message || `Lunas ${orderId}`, orderId, 0);
  if (out.ok) {
    /* Buka isolir (profil router kembali ke profil langganan) + pesan otomatis. */
    try {
      const isolir = require('../lib/isolir');
      if (out.lunas_layanan) await isolir.setelahBayar(out.layanan_id, label);
    } catch (err) { util.logIntegrasi('payment', `buka isolir ${provider}`, 'gagal', err.message, orderId, 0); }
    /* Lunas → profil PPPoE dikembalikan ke profil paket layanan. */
    try {
      const sinkron = await require('../lib/profil-lunas').setelahLunas(out.tagihan_id, { actor: label });
      if (sinkron && sinkron.message && !sinkron.dilewati) {
        util.logIntegrasi('payment', `sinkron profil ${provider}`, sinkron.ok ? 'ok' : 'gagal', sinkron.message, orderId, 0);
      }
    } catch (err) { util.logIntegrasi('payment', `sinkron profil ${provider}`, 'gagal', err.message, orderId, 0); }
    try {
      await require('../lib/notif').eventPembayaran(out.tagihan_id, {
        provider, jumlah: out.dibayar, ref: `${provider}:${orderId}`
      });
    } catch (err) { util.logIntegrasi('payment', `notif ${provider}`, 'gagal', err.message, orderId, 0); }
  }
  return out;
}

/**
 * Buat tagihan di gateway.
 * @param {{nomor:string,total:number,pelanggan:{nama:string,email:string,telepon:string},deskripsi:string,
 *          origin?:string, gatewayId?:number}} data
 */
async function createCharge(data) {
  const pilihan = data.gatewayId ? { id: data.gatewayId } : {};
  const row = gatewayAktif(pilihan);
  if (!row) {
    return {
      ok: false, provider: '',
      message: 'Belum ada payment gateway aktif. Tambahkan atau aktifkan gateway di Integrasi → Payment Gateway.'
    };
  }
  const k = konfig(row.vendor);
  if (!k) return { ok: false, provider: '', message: 'Konfigurasi payment gateway tidak ditemukan.' };
  if (k.sumber === 'tabel' && !k.status) {
    return { ok: false, provider: k.vendor, message: `Gateway ${PROVIDERS[k.vendor]} sedang nonaktif.` };
  }
  if (k.tipe.length && !k.tipe.includes('tagihan')) {
    return {
      ok: false, provider: k.vendor,
      message: `Gateway ${PROVIDERS[k.vendor]} tidak diaktifkan untuk “Bayar Tagihan / Invoice”. `
        + 'Centang tipe penggunaan tersebut di Integrasi → Payment Gateway.'
    };
  }
  if (!isConfigured(k.vendor)) {
    const kurang = k.vendor === 'tripay' ? 'Merchant Code, API Key & Private Key'
      : k.vendor === 'bniva' ? 'Client ID & Secret'
        : k.vendor === 'winpay' ? 'Client ID (X-PARTNER-ID) & RSA Private Key' : 'API Key';
    return { ok: false, provider: k.vendor, message: `${kurang} ${PROVIDERS[k.vendor]} belum diisi di Integrasi → Payment Gateway.` };
  }
  const base = callbackBase(data.origin);
  const provider = k.vendor;
  const durasi = Math.max(1, Number(k.expiredHari) || 1) * 86400;

  if (provider === 'midtrans') {
    const host = baseVendor('midtrans', k.mode);
    const res = await tracked('payment', `midtrans charge ${data.nomor}`, `${host}/snap/v1/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: basic(k.apiKey) },
      body: JSON.stringify({
        transaction_details: { order_id: data.nomor, gross_amount: Math.round(data.total) },
        customer_details: { first_name: data.pelanggan.nama, email: data.pelanggan.email || undefined, phone: data.pelanggan.telepon || undefined },
        item_details: [{ id: data.nomor, price: Math.round(data.total), quantity: 1, name: (data.deskripsi || 'Tagihan internet').slice(0, 50) }],
        expiry: { unit: 'days', duration: Math.max(1, Number(k.expiredHari) || 1) },
        callbacks: base ? { finish: `${base}/invoice/${data.nomor}` } : undefined
      }), ref: data.nomor
    });
    if (!res.ok) return { ok: false, provider, message: errorMessage(res, 'Midtrans menolak transaksi'), gateway_id: k.id };
    return { ok: true, provider, url: res.data.redirect_url, token: res.data.token, ref: data.nomor, message: 'Transaksi Midtrans dibuat.', gateway_id: k.id };
  }

  if (provider === 'xendit') {
    const res = await tracked('payment', `xendit invoice ${data.nomor}`, `${baseVendor('xendit', k.mode)}/v2/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: basic(k.apiKey) },
      body: JSON.stringify({
        external_id: data.nomor, amount: Math.round(data.total),
        payer_email: data.pelanggan.email || 'noreply@example.com',
        description: data.deskripsi || `Tagihan ${data.nomor}`,
        customer: { given_names: data.pelanggan.nama, mobile_number: data.pelanggan.telepon || undefined, email: data.pelanggan.email || undefined },
        success_redirect_url: base ? `${base}/invoice/${data.nomor}` : undefined,
        failure_redirect_url: base ? `${base}/invoice/${data.nomor}` : undefined,
        invoice_duration: durasi
      }), ref: data.nomor
    });
    if (!res.ok) return { ok: false, provider, message: errorMessage(res, 'Xendit menolak permintaan'), gateway_id: k.id };
    return { ok: true, provider, url: res.data.invoice_url, ref: res.data.id, message: 'Invoice Xendit dibuat.', gateway_id: k.id };
  }

  if (provider === 'tripay') {
    const host = baseVendor('tripay', k.mode);
    const merchantRef = data.nomor.replace(/[^\w-]/g, '');
    const amount = Math.round(data.total);
    const signature = crypto.createHmac('sha256', k.privateKey).update(k.merchantCode + merchantRef + amount).digest('hex');
    const cb = callbackUrl(k, data.origin);
    const res = await tracked('payment', `tripay ${merchantRef}`, `${host}/transaction/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${k.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        method: 'QRIS', merchant_ref: merchantRef, amount,
        customer_name: data.pelanggan.nama, customer_email: data.pelanggan.email || 'noreply@example.com',
        customer_phone: data.pelanggan.telepon || '', order_items: [{ sku: 'INV', name: (data.deskripsi || 'Tagihan internet').slice(0, 60), price: amount, quantity: 1 }],
        callback_url: cb || undefined,
        return_url: base ? `${base}/invoice/${data.nomor}` : undefined,
        expired_time: Math.floor(Date.now() / 1000) + durasi, signature
      }), ref: merchantRef
    });
    if (!res.ok || !res.data || res.data.success === false) {
      const msg = res.data && res.data.message ? res.data.message : errorMessage(res, 'Tripay menolak transaksi');
      return { ok: false, provider, message: msg, gateway_id: k.id };
    }
    return { ok: true, provider, url: res.data.data.checkout_url, ref: res.data.data.reference, message: 'Transaksi Tripay dibuat.', qr: res.data.data.qr_string || null, gateway_id: k.id };
  }

  if (provider === 'duitku') {
    const host = baseVendor('duitku', k.mode);
    const merchantOrderId = data.nomor.replace(/[^\w-]/g, '');
    const amount = Math.round(data.total);
    const signature = crypto.createHash('md5').update(k.merchantCode + merchantOrderId + amount + k.apiKey).digest('hex');
    const cb = callbackUrl(k, data.origin);
    const res = await tracked('payment', `duitku ${merchantOrderId}`, `${host}/api/merchant/createInvoice`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantCode: k.merchantCode, paymentAmount: amount, merchantOrderId,
        productDetails: (data.deskripsi || 'Tagihan internet').slice(0, 100),
        email: data.pelanggan.email || 'noreply@example.com', customerVaName: data.pelanggan.nama,
        phoneNumber: data.pelanggan.telepon || '', callbackUrl: cb || '',
        returnUrl: base ? `${base}/invoice/${data.nomor}` : '',
        expiryPeriod: Math.max(1, Math.round(durasi / 60)), signature
      }), ref: merchantOrderId
    });
    if (!res.ok || !res.data) return { ok: false, provider, message: errorMessage(res, 'Duitku menolak transaksi'), gateway_id: k.id };
    if (res.data.statusCode && String(res.data.statusCode) !== '00') {
      return { ok: false, provider, message: res.data.statusMessage || 'Duitku menolak transaksi', gateway_id: k.id };
    }
    return { ok: true, provider, url: res.data.paymentUrl, ref: res.data.reference, va: res.data.vaNumber || null, qr: res.data.qrString || null, message: 'Invoice Duitku dibuat.', gateway_id: k.id };
  }

  /* ------------------------------------------------- Winpay (API SNAP / BI)
   *
   * Dua produk SNAP dipakai:
   *   1. **QRIS dinamis** (`/v1.0/qr/qr-mpm-generate`, kode 47) — paling praktis
   *      karena pelanggan memindai satu QR dari bank/e-wallet apa pun.
   *   2. **Virtual Account** (`/v1.0/transfer-va/create-va`, kode 27) — dipakai
   *      sebagai jalur utama bila QRIS belum aktif pada akun merchant. Winpay
   *      menjawab `4004700 Bad Request` untuk QRIS yang belum didaftarkan,
   *      sementara VA tetap berjalan (terbukti pada akun sandbox pemilik app).
   *
   * Kolom `bank` pada gateway menentukan channel VA (BRI, BNI, MANDIRI, …).
   * Kosong / “QRIS” → coba QRIS lebih dulu lalu otomatis jatuh ke VA BRI.
   */
  if (provider === 'winpay') {
    const nomorRef = String(data.nomor || '').replace(/[^\w-]/g, '');
    const menit = Math.max(2, Math.round(durasi / 60));
    const bankDiminta = String(data.channel || k.bank || '').trim();

    /* ---------------------------------------------------------------------
     * eWallet & Kartu Kredit — endpoint `debit/payment-host-to-host` (kode 54).
     * Hasilnya URL pembayaran (webRedirectUrl) → pelanggan diarahkan ke halaman
     * Winpay/e-wallet untuk menyelesaikan pembayaran.
     * ------------------------------------------------------------------ */
    const chDebit = winpay.debitChannel(bankDiminta);
    if (chDebit && chDebit !== 'CC_VA') {
      const origin = String(data.origin || '').replace(/\/+$/, '');
      const d = await winpay.debitCreate({ ...k, mode: k.mode }, {
        referenceNo: nomorRef,
        amount: Math.round(data.total),
        channel: chDebit,
        nama: data.pelanggan && data.pelanggan.nama,
        telepon: data.pelanggan && data.pelanggan.telepon,
        notifyUrl: origin ? `${origin}/webhook/payment/winpay` : '',
        returnUrl: origin ? `${origin}/invoice/${encodeURIComponent(data.nomor || '')}` : '',
        validitasMenit: menit
      });
      util.logIntegrasi('payment', `winpay debit ${chDebit} ${data.nomor}`, d.ok ? 'ok' : 'gagal',
        d.ok ? `contractId ${d.contractId} · ${d.webRedirectUrl ? 'URL pembayaran tersedia' : 'tanpa URL'}` : d.message,
        String(d.contractId || nomorRef), 0);
      if (!d.ok) {
        return { ok: false, provider, gateway_id: k.id, code: d.code || '', duplikat: !!d.duplikat, message: d.message };
      }
      return {
        ok: true, jenis: 'debit', provider,
        url: d.webRedirectUrl || d.appRedirectUrl || null,
        ref: d.contractId || nomorRef,
        contractId: d.contractId, expired_at: d.expiredAt,
        debit_channel: d.channel, debit_label: d.channelLabel, debit_jenis: d.jenis,
        message: d.message, gateway_id: k.id,
        meta: {
          jenis: 'debit', debit: d.jenis === 'kartu' ? 'kartu' : 'ewallet',
          channel: d.channel, ref: nomorRef, contractId: d.contractId,
          expiredAt: d.expiredAt || '', redirect: d.webRedirectUrl || d.appRedirectUrl || ''
        }
      };
    }

    const channelDiminta = winpay.vaChannel(bankDiminta);
    const mintaQris = !channelDiminta;      // tanpa channel VA → QRIS dulu
    let galatQris = '';
    let duplikat = false;

    if (mintaQris) {
      const q = await winpay.qrisCreate({ ...k, mode: k.mode }, {
        referenceNo: nomorRef, amount: Math.round(data.total), validitasMenit: menit
      });
      if (q.ok) {
        util.logIntegrasi('payment', `winpay qris ${data.nomor}`, 'ok',
          `contractId ${q.ref} · ${q.qrUrl ? 'QR image tersedia' : 'qrContent tersedia'}`, String(q.ref || ''), 0);
        return {
          ok: true, jenis: 'qris', provider, url: q.qrUrl || null, qr: q.qrContent || null, ref: q.ref,
          contractId: q.contractId || q.ref, expired_at: q.expiredAt, message: q.message, gateway_id: k.id,
          meta: {
            jenis: 'qris', ref: nomorRef, contractId: q.contractId || '',
            expiredAt: q.expiredAt || '', qrUrl: q.qrUrl || ''
          }
        };
      }
      galatQris = q.message;
      duplikat = /duplikat|409/i.test(String(q.code || '')) || /duplikat|409/i.test(q.message || '');
      util.logIntegrasi('payment', `winpay qris ${data.nomor}`, 'gagal', q.message, nomorRef, 0);
    }

    /* Jalur VA / kode bayar gerai (fallback otomatis atau pilihan pelanggan).
     *
     * Dulu hanya channel pilihan + BRI yang dicoba, sehingga pelanggan yang
     * memilih BNI/BCA/dll gagal dengan “channel tidak tersedia”. Sekarang
     * SELURUH channel (bank + Indomaret/Alfamart/Fastpay) dicoba berurutan
     * sampai ada yang benar-benar dibuat, dan channel yang berhasil diingat
     * (`winpay.channel_terakhir`) agar checkout berikutnya langsung memakainya.
     */
    const trxUnik = (n = 0) => `${nomorRef}${n ? '-' + String(Date.now()).slice(-4) : ''}`;
    let va = { ok: false };
    let channel = '';
    const gagalChannel = [];
    let urutan = winpay.urutanChannel({
      diminta: channelDiminta,
      cadangan: String(k.bank || '').trim(),
      diingat: getSetting('winpay.channel_terakhir', '')
    });
    /* Bila trxId sudah dipakai, coba ulang dengan akhiran unik — nomor asli
       tetap disimpan di `meta.trxId` supaya callback tetap cocok.
       Catatan: Winpay kadang menjawab `4002700` (bukan 409) untuk trxId
       duplikat, dan kode itu juga berarti “channel belum aktif”. Karena itu,
       bila SEMUA channel gagal pada trxId asli, satu putaran lagi dicoba dengan
       trxId unik + channel pilihan (kalau berhasil → memang duplikat). */
    for (let putaran = 0; putaran < 2 && !va.ok; putaran++) {
      for (const ch of urutan) {
        const coba = await winpay.vaCreate({ ...k, mode: k.mode }, {
          trxId: putaran === 0 ? nomorRef : trxUnik(1),
          amount: Math.round(data.total), nama: data.pelanggan.nama,
          channel: ch, validitasMenit: menit
        });
        if (coba.ok) {
          va = coba;
          channel = coba.channel || ch;
          try { setSetting('winpay.channel_terakhir', channel); } catch (e) { /* opsional */ }
          break;
        }
        gagalChannel.push(`${winpay.vaChannelLabel(ch)} (${coba.code || coba.status || '-'})`);
        if (coba.duplikat) { duplikat = true; break; }   // ulangi seluruh daftar dengan trxId unik
        if (!/4002700|4002701|4002702|4042618/i.test(String(coba.code || ''))) {
          /* Galat lain (jaringan/kredensial) → tidak ada gunanya mencoba channel lain. */
          va = coba;
          break;
        }
      }
      /* Semua channel gagal dengan 4002700/4002xxx → kemungkinan trxId duplikat
         (Winpay memakai kode yang sama). Ulangi sekali dengan trxId unik. */
      if (!va.ok && putaran === 0 && !duplikat) {
        duplikat = true;
        continue;
      }
      if (!va.ok && !duplikat) break;
    }
    if (!va.ok) {
      return {
        ok: false, provider, gateway_id: k.id, code: va.code || '', duplikat,
        message: [galatQris, va.message].filter(Boolean).join(' · ')
          + (gagalChannel.length ? ` Channel dicoba: ${gagalChannel.join(', ')}.` : '')
      };
    }
    if (gagalChannel.length) {
      va.message += ` (Channel ${gagalChannel.join(', ')} tidak tersedia untuk akun ini — dipakai ${winpay.vaChannelLabel(channel)}.)`;
    }
    util.logIntegrasi('payment', `winpay va ${data.nomor}`, 'ok',
      `VA ${va.channel} ${va.va} · trxId ${va.trxId} · contractId ${va.contractId}`
        + (galatQris ? ` · QRIS gagal: ${galatQris}` : ''), String(va.trxId || ''), 0);
    return {
      ok: true, jenis: 'va', provider,
      va: va.va, va_channel: va.channel, va_label: va.channelLabel, va_nama: va.nama,
      jenis_bayar: va.jenis === 'retail' ? 'retail' : 'va',
      ref: va.trxId, contractId: va.contractId, expired_at: va.expiredAt,
      qris_gagal: galatQris, message: va.message, gateway_id: k.id,
      meta: {
        jenis: va.jenis === 'retail' ? 'retail' : 'va',
        va: va.va, channel: va.channel, trxId: va.trxId,
        contractId: va.contractId, expiredAt: va.expiredAt, nama: va.nama
      }
    };
  }

  // BNI Virtual Account (host-to-host BNI)
  const bniBase = (getSetting('pg.bni_base', 'https://apibni.co.id') || '').replace(/\/$/, '');
  const va = '88' + String(Date.now()).slice(-8) + String(Math.floor(Math.random() * 90) + 10);
  const signature = crypto.createHmac('sha256', k.privateKey).update(k.apiKey + va + Math.round(data.total)).digest('hex');
  const res = await tracked('payment', `BNI VA ${data.nomor}`, `${bniBase}/api/va/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': k.apiKey, 'X-Signature': signature },
    body: JSON.stringify({
      client_id: k.apiKey, trx_id: data.nomor, virtual_account: va,
      customer_name: data.pelanggan.nama, total_amount: Math.round(data.total),
      description: data.deskripsi || 'Tagihan internet',
      expired_date: new Date(Date.now() + durasi * 1000).toISOString().slice(0, 19).replace('T', ' ')
    }), ref: data.nomor
  });
  if (!res.ok) return { ok: false, provider, message: errorMessage(res, 'BNI menolak permintaan VA'), gateway_id: k.id };
  return { ok: true, provider, va, url: null, ref: va, message: 'Virtual Account BNI dibuat.', raw: res.data, gateway_id: k.id };
}

/* ------------------------------------------------------------- verifikasi */

/**
 * Validasi callback per provider (signature/token resmi).
 *
 * Xendit: bila `callback_token` diisi → header `x-callback-token` wajib sama.
 * Bila kosong (seperti catatan pada formulir Xendit: token hanya perlu bila diisi),
 * status invoice **diverifikasi ulang ke API Xendit** memakai API key gateway —
 * bukan dipercaya begitu saja dari payload. Jadi tetap aman tanpa token.
 *
 * @returns {Promise<{ok:boolean, orderId?:string, paid?:boolean, amount?:number, cara?:string, message?:string}>}
 */
async function verifyCallback(provider, req) {
  const k = konfig(provider);
  if (!k) return { ok: false, message: `Gateway ${provider} belum dikonfigurasi.` };
  try {
    if (provider === 'midtrans') {
      const b = req.body || {};
      const calc = crypto.createHash('sha512')
        .update(`${b.order_id}${b.status_code}${b.gross_amount}${k.apiKey}`).digest('hex');
      return { ok: calc === b.signature_key, cara: 'signature_key', orderId: b.order_id, paid: ['settlement', 'capture'].includes(b.transaction_status), amount: Number(b.gross_amount || 0) };
    }

    if (provider === 'xendit') {
      const b = req.body || {};
      const orderId = b.external_id;
      const paidPayload = /PAID|SETTLED/i.test(b.status || '');
      const jumlahPayload = Number(b.paid_amount || b.amount || 0);
      if (k.callbackToken) {
        const token = String(req.headers['x-callback-token'] || '');
        const cocok = token.length > 0 && token === k.callbackToken;
        return {
          ok: cocok, cara: 'callback_token', orderId, paid: paidPayload, amount: jumlahPayload,
          message: cocok ? '' : 'Token callback Xendit tidak cocok.'
        };
      }
      // Tanpa token: verifikasi ke API Xendit.
      if (!k.apiKey) return { ok: false, cara: 'api', orderId, message: 'API Key Xendit belum diisi — callback tidak bisa diverifikasi.' };
      const id = b.id || b.invoice_id;
      if (!id) return { ok: false, cara: 'api', orderId, message: 'Payload callback tidak memuat id invoice untuk verifikasi.' };
      const cek = await request(`${baseVendor('xendit', k.mode)}/v2/invoices/${encodeURIComponent(id)}`, {
        method: 'GET', headers: { Accept: 'application/json', Authorization: basic(k.apiKey) }, timeout: 12000
      });
      if (!cek.ok) {
        return { ok: false, cara: 'api', orderId, message: `Verifikasi ke API Xendit gagal (${cek.status}): ${errorMessage(cek)}` };
      }
      const data = cek.data || {};
      const paid = /PAID|SETTLED/i.test(String(data.status || ''));
      const amount = Number(data.paid_amount || data.amount || 0);
      return {
        ok: paid && (!jumlahPayload || amount === jumlahPayload),
        cara: 'api', orderId: data.external_id || orderId, paid, amount,
        message: paid ? '' : `Invoice Xendit berstatus ${data.status || 'tidak diketahui'} (belum dibayar).`
      };
    }

    if (provider === 'tripay') {
      const b = req.body || {};
      const raw = req.rawBody || JSON.stringify(b);
      const sig = crypto.createHmac('sha256', k.privateKey).update(raw).digest('hex');
      return { ok: req.headers['x-callback-signature'] === sig, cara: 'signature', orderId: b.merchant_ref, paid: b.status === 'PAID', amount: Number(b.total_amount || 0) };
    }

    if (provider === 'duitku') {
      const b = req.body || {};
      const sig = crypto.createHash('md5').update(k.merchantCode + b.amount + b.merchantOrderId + k.apiKey).digest('hex');
      return { ok: sig === b.signature, cara: 'signature', orderId: b.merchantOrderId, paid: /00/.test(String(b.resultCode)), amount: Number(b.amount || 0) };
    }

    /* ------------------------------------- Winpay (SNAP: QRIS + VA)
     *
     * Callback ditandatangani Winpay memakai **public key Winpay** pada header
     * `X-SIGNATURE` + `X-TIMESTAMP`. Bila public key belum diisi, status TIDAK
     * dipercaya dari payload — kita tanya langsung ke API (qr-mpm-query untuk
     * QRIS, transfer-va/status untuk Virtual Account) memakai signature kita
     * sendiri. Jadi tetap aman & jujur walau public key kosong.
     */
    if (provider === 'winpay') {
      const b = req.body || {};
      const orderId = winpay.nomorDariPayload(b);
      const tStamp = String(req.headers['x-timestamp'] || b.timestamp || '');
      const sig = String(req.headers['x-signature'] || b.signature || '');
      const pathReq = String(req.originalUrl || req.url || '').split('?')[0];
      const verif = winpay.verifyCallbackSignature({ publicKey: k.publicKey }, {
        method: req.method, path: pathReq,
        /* Platform men-strip prefix subpath sebelum request sampai ke sini;
           Winpay bisa menandatangani path LENGKAP (dengan prefix) sesuai yang
           didaftarkan di dashboard. */
        basePrefix: String(req.headers['x-public-base-path'] || ''),
        rawBody: req.rawBody, body: b, timestamp: tStamp, signature: sig
      });
      const suksesPayload = winpay.suksesDariPayload(b);
      const jumlahPayload = b.amount && b.amount.value != null ? Number(b.amount.value)
        : b.paidAmount && b.paidAmount.value != null ? Number(b.paidAmount.value)
          : Number(b.totalAmount && b.totalAmount.value || 0);

      if (!orderId) {
        return { ok: false, cara: 'signature', orderId: '', message: 'Payload callback Winpay tidak memuat nomor transaksi (partnerReferenceNo/trxId).' };
      }
      /* Detail transaksi yang kita simpan saat checkout (VA: nomor VA & channel). */
      const tagihan = tagihanDariOrder(orderId);
      const meta = parseMeta(tagihan && tagihan.pg_meta);
      let contractId = winpay.contractDariPayload(b) || meta.contractId || '';
      if (!contractId && tagihan && tagihan.pg_ref) contractId = String(tagihan.pg_ref);
      const jenisVa = meta.jenis === 'va'
        || !!(b.virtualAccountNo || b.paymentFlagStatus || (b.additionalInfo && b.additionalInfo.virtualAccountNo));
      /* eWallet / Kartu Kredit dikirim Winpay ke `/v1.0/debit/notify` dan status
         aslinya harus ditanyakan ke `debit/status` (bukan qr-mpm-query). */
      const chCb = String((b.additionalInfo && b.additionalInfo.channel)
        || meta.channel || '').toUpperCase();
      const jenisDebit = meta.jenis === 'debit' || meta.jenis === 'ewallet' || meta.jenis === 'kartu'
        || winpay.adalahDebit(chCb) || /\/debit\/notify/i.test(pathReq);

      /* Sumber kebenaran: query status ke API Winpay (transaksi kita sendiri). */
      let cek = null;
      if (isConfigured('winpay')) {
        if (jenisDebit && contractId) {
          cek = await winpay.debitStatus({ ...k, mode: k.mode }, {
            referenceNo: String(meta.ref || orderId), contractId, channel: chCb || meta.channel || ''
          });
          if (cek.ok) {
            const jumlah = cek.amount != null ? cek.amount : jumlahPayload;
            return {
              ok: cek.paid, cara: verif.ok ? 'signature+api' : 'api', orderId,
              paid: cek.paid, amount: jumlah,
              message: cek.paid ? ''
                : `Status ${winpay.debitChannelLabel(chCb || meta.channel)} Winpay: ${cek.statusTeks} — belum dibayar.`
            };
          }
        } else if (jenisVa) {
          const vaNo = String(meta.va || b.virtualAccountNo || (b.additionalInfo && b.additionalInfo.virtualAccountNo) || '').trim();
          const trx = String(meta.trxId || orderId);
          cek = await winpay.vaStatus({ ...k, mode: k.mode }, {
            va: vaNo, trxId: trx, contractId,
            channel: meta.channel || (b.additionalInfo && b.additionalInfo.channel) || ''
          });
          if (cek.ok) {
            const jumlah = cek.amount != null ? cek.amount : jumlahPayload;
            return {
              ok: cek.paid, cara: verif.ok ? 'signature+api' : 'api', orderId,
              paid: cek.paid, amount: jumlah,
              message: cek.paid ? '' : `Status Virtual Account Winpay: ${cek.statusTeks} — belum dibayar.`
            };
          }
        } else if (contractId) {
          cek = await winpay.qrisQuery({ ...k, mode: k.mode }, { referenceNo: orderId, contractId });
          if (cek.ok) {
            const jumlah = cek.amount != null ? cek.amount : jumlahPayload;
            return {
              ok: cek.paid, cara: verif.ok ? 'signature+api' : 'api', orderId,
              paid: cek.paid, amount: jumlah,
              message: cek.paid ? '' : `Status QRIS Winpay: ${cek.statusTeks} — belum dibayar.`
            };
          }
        }
      }
      /* Query gagal: hanya boleh dipercaya bila signature payload VALID. */
      if (verif.ok) {
        return {
          ok: true, cara: 'signature', orderId, paid: suksesPayload, amount: jumlahPayload,
          message: suksesPayload ? '' : 'Callback diterima, status pembayaran belum sukses.'
        };
      }
      return {
        ok: false, cara: 'signature', orderId,
        message: `${verif.message}${cek && cek.message ? ` · query status: ${cek.message}` : ''}`
      };
    }

    if (provider === 'bniva') {
      const b = req.body || {};
      const sig = String(req.headers['x-signature'] || '');
      const expected = k.privateKey ? crypto.createHmac('sha256', k.privateKey).update(`${b.trx_id || ''}${b.amount || 0}`).digest('hex') : '';
      return { ok: !!k.privateKey && sig === expected, cara: 'signature', orderId: b.trx_id, paid: /success|paid/i.test(String(b.status || '')), amount: Number(b.amount || 0) };
    }
  } catch (err) {
    return { ok: false, message: err.message };
  }
  return { ok: false, message: 'Provider tidak dikenal.' };
}

/* ------------------------------------------------------------------ simpan */

/** Simpan (buat/perbarui) satu baris gateway; sekalian sinkron ke setting lama. */
function simpan(body, id) {
  const vendor = VENDOR_KEYS.includes(String(body.vendor || '').toLowerCase())
    ? String(body.vendor).toLowerCase() : 'xendit';
  const lama = id ? ambil(id) : null;
  const apiKeyBaru = String(body.api_key == null ? '' : body.api_key).trim();
  const nilai = {
    vendor,
    bank: String(body.bank || '').trim(),
    merchant_code: String(body.merchant_code || '').trim(),
    mode: String(body.mode || 'production') === 'sandbox' ? 'sandbox' : 'production',
    api_key: apiKeyBaru || (lama ? lama.api_key : ''),
    private_key: String(body.private_key || '').trim() || (lama ? lama.private_key : ''),
    /* Public key: dipakai Winpay SNAP untuk memverifikasi signature callback.
       Kosong = pertahankan nilai lama (sama seperti API key / private key). */
    public_key: String(body.public_key || '').trim() || (lama ? (lama.public_key || '') : ''),
    callback_token: String(body.callback_token || '').trim() || (lama ? lama.callback_token : ''),
    callback_url: String(body.callback_url || '').trim(),
    biaya_admin: util.toInt(body.biaya_admin, 0),
    expired_hari: Math.min(365, Math.max(1, util.toInt(body.expired_hari || body.expired_jam, 1))),
    status: String(body.status) === '0' ? 0 : 1,
    keterangan: String(body.keterangan || '').trim().slice(0, 400),
    tipe: (Array.isArray(body.tipe) ? body.tipe : String(body.tipe || '').split(','))
      .map(s => String(s).trim()).filter(t => Object.prototype.hasOwnProperty.call(TIPE, t))
      .join(',') || 'tagihan'
  };
  let rowId;
  if (lama) {
    db.prepare(`UPDATE payment_gateway SET vendor=?, bank=?, merchant_code=?, mode=?, api_key=?, private_key=?,
        public_key=?, callback_token=?, callback_url=?, biaya_admin=?, expired_hari=?, expired_jam=?, status=?,
        keterangan=?, tipe=?, updated_at=? WHERE id=?`).run(
      nilai.vendor, nilai.bank, nilai.merchant_code, nilai.mode, nilai.api_key, nilai.private_key, nilai.public_key,
      nilai.callback_token, nilai.callback_url, nilai.biaya_admin, nilai.expired_hari, nilai.expired_hari * 24,
      nilai.status, nilai.keterangan, nilai.tipe, nowISO(), lama.id);
    rowId = lama.id;
  } else {
    rowId = Number(db.prepare(`INSERT INTO payment_gateway
      (vendor, bank, merchant_code, mode, api_key, private_key, public_key, callback_token, callback_url,
       biaya_admin, expired_hari, expired_jam, status, keterangan, tipe, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(nilai.vendor, nilai.bank, nilai.merchant_code, nilai.mode,
      nilai.api_key, nilai.private_key, nilai.public_key, nilai.callback_token, nilai.callback_url, nilai.biaya_admin,
      nilai.expired_hari, nilai.expired_hari * 24, nilai.status, nilai.keterangan, nilai.tipe, nowISO()).lastInsertRowid);
  }
  sinkronSetting();
  return ambil(rowId);
}

/**
 * Sinkronkan gateway aktif (yang mendukung tagihan) ke setting lama `pg.*`
 * supaya jalur pembacaan lama, halaman Integrasi, dan webhook tetap konsisten.
 */
function sinkronSetting() {
  const row = gatewayAktif();
  if (!row) {
    // Tidak ada gateway aktif: matikan pembayaran online agar statusnya jujur.
    setSetting('pg.aktif', '0');
    return;
  }
  const k = konfig(row.vendor);
  setSetting('pg.provider', row.vendor);
  setSetting('pg.aktif', Number(row.status) ? '1' : '0');
  if (row.vendor === 'midtrans') {
    setSetting('pg.midtrans_server_key', k.apiKey);
    setSetting('pg.midtrans_mode', k.mode);
  } else if (row.vendor === 'xendit') {
    setSetting('pg.xendit_secret', k.apiKey);
    setSetting('pg.xendit_callback', k.callbackToken);
  } else if (row.vendor === 'tripay') {
    setSetting('pg.tripay_merchant', k.merchantCode);
    setSetting('pg.tripay_api_key', k.apiKey);
    setSetting('pg.tripay_private_key', k.privateKey);
    setSetting('pg.tripay_mode', k.mode);
  } else if (row.vendor === 'duitku') {
    setSetting('pg.duitku_merchant', k.merchantCode);
    setSetting('pg.duitku_api_key', k.apiKey);
    setSetting('pg.duitku_mode', k.mode);
  } else if (row.vendor === 'bniva') {
    setSetting('pg.bni_client_id', k.apiKey);
    setSetting('pg.bni_secret', k.privateKey);
  } else if (row.vendor === 'winpay') {
    setSetting('pg.winpay_client_id', k.apiKey);
    setSetting('pg.winpay_private_key', k.privateKey);
    setSetting('pg.winpay_public_key', k.publicKey || '');
    setSetting('pg.winpay_mode', k.mode);
  }
}

module.exports = {
  winpay,
  PROVIDERS, VENDOR_KEYS, TIPE, baseVendor,
  daftar, ambil, ringkas, gatewayAktif, konfig, tipeDari, aktif, callbackBase, callbackUrl,
  cfg: cfgLama, isConfigured, createCharge, verifyCallback, simpan, sinkronSetting,
  parseMeta, metaJson, simpanMetaTagihan, tagihanDariOrder, cekPembayaran, lunasiTagihan
};

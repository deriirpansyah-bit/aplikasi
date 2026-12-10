'use strict';

/**
 * **Winpay — API SNAP (Standar Nasional Open API Pembayaran / Bank Indonesia)**
 *
 * Sumber: dokumentasi resmi https://docs.winpay.id/payments/snap-api
 *   • Overview        → host API & header wajib
 *   • Signature Gen.  → rumus stringToSign + RSA-SHA256
 *   • QRIS            → `POST /v1.0/qr/qr-mpm-generate` (kode layanan 47)
 *                       `POST /v1.0/qr/qr-mpm-query`     (kode layanan 51)
 *   • Signature Callback Validation → verifikasi callback memakai **public key Winpay**
 *
 * Yang WAJIB dipahami tentang signature (dari dokumentasi):
 *
 *   stringToSign = HTTPMethod + ":" + EndpointUrl + ":"
 *                + Lowercase(HexEncode(SHA-256(minify(RequestBody)))) + ":" + TimeStamp
 *   signature    = base64( RSA-SHA256( private_key_merchant, stringToSign ) )
 *
 * `EndpointUrl` = **path** yang dipanggil, mis. `/v1.0/qr/qr-mpm-generate`
 * (tanpa host). `minify(RequestBody)` = JSON tanpa spasi — jadi body yang
 * ditandatangani harus **persis** sama dengan body yang dikirim.
 *
 * Header wajib setiap request (dari dokumentasi):
 *   X-TIMESTAMP   ISO8601 dengan offset zona waktu, mis. 2023-08-24T17:07:05+07:00
 *   X-SIGNATURE   hasil generate di atas
 *   X-PARTNER-ID  Client ID merchant (didapat dari dashboard Winpay)
 *   X-EXTERNAL-ID angka unik, tidak boleh sama di hari yang sama
 *   CHANNEL-ID    bebas (dipakai "WEB")
 *
 * Kunci:
 *   • Merchant membuat pasangan RSA sendiri. **Private key merchant** dipakai
 *     menandatangani request; **public key merchant** diserahkan ke Winpay
 *     (kolom “RSA Public Key” pada Setting API SNAP di dashboard mereka).
 *   • Callback dari Winpay diverifikasi memakai **public key milik Winpay**
 *     (kolom “Public Key” pada halaman Setting → Selengkapnya di dashboard).
 *
 * Tidak ada respons palsu: setiap kegagalan mengembalikan pesan asli dari
 * Winpay beserta `responseCode`-nya.
 */

const crypto = require('crypto');
const { request, errorMessage } = require('../lib/http');

/* ------------------------------------------------------------------ host */

const HOST = {
  production: 'https://snap.winpay.id',
  sandbox: 'https://sandbox-snap.winpay.id'
};

/** Base URL SNAP. Bisa dialihkan HANYA lewat env `PG_WINPAY_BASE` (bukan input user). */
function base(mode) {
  const env = String(process.env.PG_WINPAY_BASE || '').trim();
  if (env) return env.replace(/\/+$/, '');
  return (HOST[String(mode) === 'production' ? 'production' : 'sandbox']).replace(/\/+$/, '');
}

/**
 * Path callback (notify) SNAP yang dikirim Winpay ke URL merchant.
 * Dashboard Winpay menambahkan path ini sendiri bila URL diisi sebagai base URL.
 */
const NOTIFY_PATH = {
  va: '/v1.0/transfer-va/payment',
  ewallet: '/v1.0/debit/notify',
  qris: '/v1.0/qr/qr-mpm-notify'
};

const PATH = {
  qrisCreate: '/v1.0/qr/qr-mpm-generate',
  qrisQuery: '/v1.0/qr/qr-mpm-query',
  qrisCancel: '/v1.0/qr/qr-mpm-cancel',
  vaCreate: '/v1.0/transfer-va/create-va',
  vaInquiry: '/v1.0/transfer-va/inquiry-va',
  vaStatus: '/v1.0/transfer-va/status',
  vaDelete: '/v1.0/transfer-va/delete-va',
  /* eWallet & Kartu Kredit memakai endpoint SAMA (service code 54/55/57). */
  debitCreate: '/v1.0/debit/payment-host-to-host',
  debitStatus: '/v1.0/debit/status',
  debitCancel: '/v1.0/debit/cancel'
};

/* ------------------------------------------------------- channel VA (bank)
 *
 * Daftar channel `additionalInfo.channel` pada create-va (dokumentasi
 * “Virtual Account → Metode Pembayaran Yang Didukung”). Yang tersedia untuk
 * satu merchant ditentukan oleh akun Winpay-nya — channel yang belum
 * diaktifkan dijawab `4002700 Bad Request` oleh Winpay, bukan sukses palsu.
 */
const VA_CHANNEL = [
  { kode: 'BRI', nama: 'BRI', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'BNI', nama: 'BNI', jenis: 'bank', tipe: ['c'] },
  { kode: 'MANDIRI', nama: 'Mandiri', jenis: 'bank', tipe: ['c'] },
  { kode: 'MANDIRIPC', nama: 'Mandiri (Payment Code)', jenis: 'bank', tipe: ['c'] },
  { kode: 'PERMATA', nama: 'Permata', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'BSI', nama: 'BSI', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'MUAMALAT', nama: 'Muamalat', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'BCA', nama: 'BCA', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'CIMB', nama: 'CIMB Niaga', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'SINARMAS', nama: 'Sinarmas', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'BNC', nama: 'BNC (Neo Commerce)', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'MAYBANK', nama: 'Maybank', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'DANAMON', nama: 'Danamon', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  { kode: 'JATIM', nama: 'Bank Jatim', jenis: 'bank', tipe: ['c', 'r'] },
  { kode: 'BTN', nama: 'BTN', jenis: 'bank', tipe: ['c'] },
  { kode: 'BJB', nama: 'Bank BJB', jenis: 'bank', tipe: ['c', 'o', 'r'] },
  /* Modern Retail — memakai endpoint SAMA dengan VA (`transfer-va/create-va`)
     dan channel `INDOMARET` / `ALFAMART` / `FASTPAY`. Hasilnya berupa **kode
     bayar** yang dibayar tunai di gerai. */
  { kode: 'INDOMARET', nama: 'Indomaret', jenis: 'retail', tipe: ['c'] },
  { kode: 'ALFAMART', nama: 'Alfamart', jenis: 'retail', tipe: ['c'] },
  { kode: 'FASTPAY', nama: 'Fastpay', jenis: 'retail', tipe: ['c'] }
];

/**
 * Channel **eWallet & Kartu Kredit** (endpoint `debit/payment-host-to-host`,
 * service code 54). Sumber: docs.winpay.id → SNAP API → eWallet & Kartu Kredit.
 *
 *   Kartu Kredit : CC (halaman pembayaran kartu Winpay — 3DS)
 *   eWallet      : SC (Speedcash), OVO, DANA, SPAY (ShopeePay), ASTRA (AstraPay),
 *                  GOPAY (GoPay)
 *
 * Keduanya menghasilkan **URL pembayaran** (`webRedirectUrl`) sehingga pelanggan
 * diarahkan ke halaman Winpay untuk menyelesaikan pembayaran.
 */
const DEBIT_CHANNEL = [
  { kode: 'CC', nama: 'Kartu Kredit / Debit (3DS)', jenis: 'kartu' },
  { kode: 'DANA', nama: 'DANA', jenis: 'ewallet' },
  { kode: 'OVO', nama: 'OVO', jenis: 'ewallet' },
  { kode: 'SPAY', nama: 'ShopeePay', jenis: 'ewallet' },
  { kode: 'GOPAY', nama: 'GoPay', jenis: 'ewallet' },
  { kode: 'ASTRA', nama: 'AstraPay', jenis: 'ewallet' },
  { kode: 'SC', nama: 'Speedcash', jenis: 'ewallet' }
];

/** Kode channel debit yang dikenal ('' bila tidak dikenal). */
function debitChannel(kode) {
  const k = String(kode == null ? '' : kode).trim().toUpperCase();
  if (!k) return '';
  return DEBIT_CHANNEL.some(c => c.kode === k) ? k : '';
}

function debitChannelLabel(kode) {
  const k = String(kode || '').trim().toUpperCase();
  const c = DEBIT_CHANNEL.find(x => x.kode === k);
  return c ? c.nama : k;
}

function debitChannelJenis(kode) {
  const k = String(kode || '').trim().toUpperCase();
  const c = DEBIT_CHANNEL.find(x => x.kode === k);
  return c ? c.jenis : 'ewallet';
}

/** true bila kode channel termasuk eWallet/Kartu Kredit (bukan VA/gerai). */
function adalahDebit(kode) {
  return !!debitChannel(kode);
}

/** Kode channel VA/retail yang dikenal ('' bila tidak dikenal). */
function vaChannel(kode) {
  const k = String(kode == null ? '' : kode).trim().toUpperCase();
  if (!k) return '';
  return VA_CHANNEL.some(c => c.kode === k) ? k : '';
}

/** Label channel untuk tampilan (“BRI”, “CIMB Niaga”, “Indomaret”, …). */
function vaChannelLabel(kode) {
  const k = String(kode || '').trim().toUpperCase();
  const c = VA_CHANNEL.find(x => x.kode === k);
  if (c) return c.nama;
  return k;
}

/** Jenis channel: 'bank' (Virtual Account) atau 'retail' (kode bayar gerai). */
function vaChannelJenis(kode) {
  const k = String(kode || '').trim().toUpperCase();
  const c = VA_CHANNEL.find(x => x.kode === k);
  return c ? (c.jenis || 'bank') : 'bank';
}

/**
 * Daftar channel yang layak DICOBA, urut prioritas.
 *
 * Penyebab nyata “hanya BRI yang bisa”: satu akun merchant belum tentu
 * mengaktifkan semua channel (Winpay menjawab `4002700` untuk channel yang
 * belum aktif). Dulu aplikasi hanya mencoba channel pilihan lalu **BRI**;
 * sekarang seluruh daftar dicoba sampai ada yang berhasil, dan channel yang
 * terbukti berhasil diingat (`simpanChannelBerhasil`) supaya checkout
 * berikutnya langsung memakainya.
 *
 * @param {{diminta?:string, cadangan?:string, diingat?:string}} opsi
 */
function urutanChannel(opsi = {}) {
  const semua = VA_CHANNEL.map(c => c.kode);
  const urut = [];
  const tambah = (k) => {
    const kode = vaChannel(k);
    if (kode && !urut.includes(kode)) urut.push(kode);
  };
  tambah(opsi.diminta);
  tambah(opsi.cadangan);
  tambah(opsi.diingat);
  /* Sisa channel: bank dulu, retail belakangan (kode bayar gerai lebih jarang aktif). */
  semua.filter(k => vaChannelJenis(k) === 'bank').forEach(tambah);
  semua.filter(k => vaChannelJenis(k) === 'retail').forEach(tambah);
  return urut;
}

/** Nama pemilik VA: 5–24 karakter, hanya huruf/angka/_/-/spasi (aturan Winpay). */
function vaNama(teks) {
  let s = String(teks == null ? '' : teks).replace(/[^A-Za-z0-9 _-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > 24) s = s.slice(0, 24).trim();
  if (s.length < 5) s = (s ? s + ' ' : '') + 'Pelanggan';
  return s.slice(0, 24);
}

/** trxId / partnerReferenceNo: 5–50 karakter a-z A-Z 0-9 - _ */
function refAman(teks) {
  const s = String(teks == null ? '' : teks).replace(/[^\w-]/g, '');
  return s.slice(0, 50);
}

/* -------------------------------------------------------------- kunci RSA */

/**
 * Rapikan kunci RSA yang ditempel pengguna menjadi PEM yang bisa dipakai Node.
 * Menerima: PEM utuh (PKCS#1 `BEGIN RSA PRIVATE KEY` / PKCS#8 `BEGIN PRIVATE
 * KEY`), atau hanya badan base64 (seperti contoh di dokumentasi Winpay),
 * termasuk yang baris barunya berubah menjadi `\n` literal.
 *
 * @param {string} teks
 * @param {'private'|'public'} jenis
 * @returns {string} PEM (string kosong bila input kosong)
 */
function kePem(teks, jenis = 'private') {
  let s = String(teks == null ? '' : teks).trim();
  if (!s) return '';
  // Baris baru yang ter-escape saat ditempel (mis. dari JSON/env).
  if (s.includes('\\n')) s = s.replace(/\\r/g, '').replace(/\\n/g, '\n');
  if (/-----BEGIN [A-Z ]+-----/.test(s)) {
    // PEM utuh — pastikan ada newline di ujung.
    return s.replace(/\r/g, '').replace(/\n+$/, '') + '\n';
  }
  // Badan base64 saja → bungkus sesuai jenisnya.
  const badan = s.replace(/\s+/g, '');
  const judul = jenis === 'public' ? 'PUBLIC KEY' : 'RSA PRIVATE KEY';
  const baris = badan.match(/.{1,64}/g) || [];
  return `-----BEGIN ${jenis === 'public' ? judul : judul}-----\n${baris.join('\n')}\n-----END ${jenis === 'public' ? judul : judul}-----\n`;
}

/**
 * Turunkan **public key merchant** dari private key-nya (SPKI/PEM).
 *
 * Public key ini yang harus ditempel ke dashboard Winpay (Setting → API SNAP →
 * “RSA Public Key”) supaya Winpay bisa memverifikasi X-SIGNATURE request kita.
 *
 * @param {string} privateKey PEM/Base64 private key merchant
 * @returns {string} PEM public key, atau '' bila kunci tidak bisa dibaca
 */
function publicDariPrivate(privateKey) {
  const pem = kePem(privateKey, 'private');
  if (!pem) return '';
  try {
    const priv = crypto.createPrivateKey({ key: pem });
    return crypto.createPublicKey(priv).export({ type: 'spki', format: 'pem' });
  } catch (e) {
    return '';
  }
}

/** Apakah kunci private bisa dipakai menandatangani (RSA valid)? */
function privateValid(privateKey) {
  const pem = kePem(privateKey, 'private');
  if (!pem) return false;
  try {
    const priv = crypto.createPrivateKey({ key: pem });
    return priv.asymmetricKeyType === 'rsa' || priv.asymmetricKeyType === 'rsa-pss';
  } catch (e) {
    return false;
  }
}

/* ------------------------------------------------------------ timestamp */

/** ISO8601 dengan offset +07:00 (WIB) — format contoh pada dokumentasi Winpay. */
function timestamp(d = new Date()) {
  const WIB = 7 * 60 * 60 * 1000;
  const w = new Date(d.getTime() + WIB);
  const p = (n) => String(n).padStart(2, '0');
  return `${w.getUTCFullYear()}-${p(w.getUTCMonth() + 1)}-${p(w.getUTCDate())}`
    + `T${p(w.getUTCHours())}:${p(w.getUTCMinutes())}:${p(w.getUTCSeconds())}+07:00`;
}

/** Body JSON ternormalisasi (minify) — HARUS sama dengan yang dikirim. */
function minify(body) {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  return JSON.stringify(body);
}

/** SHA-256 hex huruf kecil dari body (bagian ketiga stringToSign). */
function hashBody(body) {
  return crypto.createHash('sha256').update(minify(body), 'utf8').digest('hex').toLowerCase();
}

/**
 * Hitung `stringToSign` & `signature` SNAP.
 * @returns {{stringToSign:string, signature:string}}
 */
function ttd(privateKey, method, path, body, tStamp) {
  const stringToSign = [
    String(method || 'POST').toUpperCase(),
    String(path || ''),
    hashBody(body),
    String(tStamp || '')
  ].join(':');
  const signature = crypto.createSign('RSA-SHA256')
    .update(stringToSign, 'utf8')
    .sign({ key: kePem(privateKey, 'private'), padding: crypto.constants.RSA_PKCS1_PADDING }, 'base64');
  return { stringToSign, signature };
}

/** X-EXTERNAL-ID: angka unik (tidak boleh sama di hari yang sama). */
function externalId() {
  return String(Date.now()) + String(crypto.randomInt(0, 9));
}

/**
 * Header SNAP lengkap untuk satu request.
 * @param {{apiKey:string, privateKey:string, channelId?:string, terminalId?:string}} k
 */
function header(k, method, path, body, opsi = {}) {
  const tStamp = opsi.timestamp || timestamp();
  const { signature } = ttd(k.privateKey, method, path, body, tStamp);
  const h = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-TIMESTAMP': tStamp,
    'X-SIGNATURE': signature,
    'X-PARTNER-ID': String(k.apiKey || ''),
    'X-EXTERNAL-ID': opsi.externalId || externalId(),
    'CHANNEL-ID': String(k.channelId || process.env.WINPAY_CHANNEL_ID || 'WEB')
  };
  return h;
}

/* ------------------------------------------------------------------ panggil */

/**
 * Panggil endpoint SNAP Winpay.
 * @returns {Promise<{ok:boolean, status:number, data:any, ms:number, code?:string, message?:string, error?:string}>}
 */
async function panggil(k, metode, path, body, label) {
  if (!k || !k.apiKey) return { ok: false, status: 0, message: 'Client ID (X-PARTNER-ID) Winpay belum diisi.' };
  if (!privateValid(k.privateKey)) {
    return { ok: false, status: 0, message: 'RSA Private Key merchant belum diisi / bukan kunci RSA yang valid.' };
  }
  const teks = minify(body);
  const host = base(k.mode);
  let h;
  try {
    h = header(k, metode, path, teks);
  } catch (err) {
    return { ok: false, status: 0, message: 'Gagal membuat signature: ' + err.message };
  }
  const out = await request(`${host}${path}`, {
    method: metode, headers: h, body: metode === 'GET' ? undefined : teks, timeout: Number(k.timeout) || 20000
  });
  const data = out.data && typeof out.data === 'object' ? out.data : {};
  const code = String(data.responseCode || '');
  const pesan = String(data.responseMessage || '');
  const sukses = out.ok && /^2/.test(code || '');
  return {
    ...out, data, code, message: pesan,
    ok: sukses,
    pesan: sukses ? pesan : (pesan || errorMessage(out, 'Winpay menolak permintaan')),
    /** true hanya bila responseCode menunjukkan signature/partner bermasalah */
    kredensialSalah: ['4014700', '4015100', '4017700', '4044716', '4045116', '4047716'].includes(code),
    signatureSalah: /^401/.test(code) && /^401[457]/.test(code)
  };
}

/* ------------------------------------------------------------------- QRIS */

/**
 * Buat QRIS dinamis (MPM) — `POST /v1.0/qr/qr-mpm-generate`.
 * @param {object} k konfigurasi gateway (apiKey, privateKey, mode, terminalId)
 * @param {{referenceNo:string, amount:number, validitasMenit?:number}} data
 */
async function qrisCreate(k, data = {}) {
  const ref = String(data.referenceNo || '').replace(/[^\w-]/g, '').slice(0, 50);
  if (!ref || ref.length < 5) {
    return { ok: false, message: 'partnerReferenceNo Winpay minimal 5 karakter (a-z A-Z 0-9 - _).' };
  }
  const nilai = Math.round(Number(data.amount) || 0);
  if (!(nilai > 0)) return { ok: false, message: 'Nominal QRIS harus lebih dari 0.' };
  const menit = Math.min(90 * 24 * 60, Math.max(2, Math.round(Number(data.validitasMenit) || 24 * 60)));
  const body = {
    partnerReferenceNo: ref,
    amount: { value: `${nilai}.00`, currency: 'IDR' },
    validityPeriod: timestamp(new Date(Date.now() + menit * 60 * 1000)),
    additionalInfo: { isStatic: false }
  };
  if (k.terminalId) body.terminalId = String(k.terminalId).slice(0, 16);
  const out = await panggil(k, 'POST', PATH.qrisCreate, body, `winpay qris ${ref}`);
  if (!out.ok) {
    return {
      ok: false, status: out.status, code: out.code,
      /* 4004700 = “kegagalan request umum” dari Winpay. Bila signature &
         Client ID sudah benar (dibuktikan API lain), artinya produk QRIS
         belum siap di akun merchant (NMID/QRIS belum didaftarkan). */
      belumAktif: out.code === '4004700',
      message: out.kredensialSalah
        ? `Winpay menolak kredensial (${out.code} ${out.pesan}) — periksa Client ID (X-PARTNER-ID) dan RSA Public Key yang ditempel di dashboard Winpay.`
        : out.code === '4004700'
          ? 'Winpay menolak pembuatan QRIS (4004700 Bad Request): produk QRIS belum aktif untuk Client ID ini. '
            + 'Daftarkan QRIS/NMID di dashboard Winpay → Setting → API SNAP (BI). '
            + 'Sementara ini pembayaran otomatis memakai Virtual Account (VA).'
          : `Winpay menolak pembuatan QRIS (${out.code || out.status}): ${out.pesan}`
    };
  }
  const d = out.data || {};
  const info = d.additionalInfo || {};
  return {
    ok: true,
    ref: info.contractId || ref,
    contractId: info.contractId || '',
    partnerReferenceNo: d.partnerReferenceNo || ref,
    qrContent: d.qrContent || '',
    qrUrl: d.qrUrl || '',
    expiredAt: info.expiredAt || body.validityPeriod,
    amount: nilai,
    code: out.code,
    message: 'QRIS Winpay dibuat — pelanggan memindai QR untuk membayar.'
  };
}

/** Cek status pembayaran QRIS — `POST /v1.0/qr/qr-mpm-query`. */
async function qrisQuery(k, data = {}) {
  const ref = String(data.referenceNo || '').replace(/[^\w-]/g, '').slice(0, 50);
  if (!ref) return { ok: false, message: 'Nomor referensi transaksi kosong.' };
  const contractId = String(data.contractId || '').trim();
  /* `additionalInfo.contractId` WAJIB pada qr-mpm-query. Dulu field ini dikirim
     kosong sehingga Winpay menjawab **5005102 Internal Server Error** (bukan
     “QRIS belum aktif”). Sekarang dikembalikan sebagai pesan yang jelas. */
  if (!contractId && data.wajibContractId !== false) {
    return {
      ok: false, code: 'CONTRACT_KOSONG', contractKurang: true,
      message: 'QRIS tidak bisa dicek: contractId dari pembuatan QRIS tidak tersimpan. '
        + 'Buat ulang pembayaran QRIS agar bisa dicek otomatis.'
    };
  }
  const body = {
    originalPartnerReferenceNo: ref,
    serviceCode: '47',
    additionalInfo: { contractId }
  };
  const out = await panggil(k, 'POST', PATH.qrisQuery, body, `winpay query ${ref}`);
  const d = out.data || {};
  const status = String(d.latestTransactionStatus || '');
  return {
    ok: out.ok, status: out.status, code: out.code,
    message: out.ok ? String(d.transactionStatusDesc || 'Status dibaca') : `Query Winpay gagal (${out.code || out.status}): ${out.pesan}`,
    paid: out.ok && status === '00',
    statusKode: status,
    statusTeks: statusTeks(status),
    amount: d.amount && d.amount.value != null ? Number(d.amount.value) : null,
    paidTime: d.paidTime || '',
    raw: d
  };
}

/** Nama status `latestTransactionStatus` per dokumentasi QRIS. */
function statusTeks(kode) {
  return {
    '00': 'Success (dibayar)', '01': 'Initiated', '02': 'Paying', '03': 'Pending',
    '04': 'Refunded', '05': 'Canceled', '06': 'Failed', '07': 'Not found'
  }[String(kode || '')] || (kode ? `kode ${kode}` : 'tidak diketahui');
}

/* ------------------------------------------------- Virtual Account (VA) */

/**
 * Terjemahkan kegagalan API SNAP menjadi pesan yang bisa ditindaklanjuti.
 * Kode mengikuti dokumentasi (4 digit terakhir = kode layanan, mis. 2700 = VA).
 */
function pesanGagal(produk, out) {
  const code = String((out && out.code) || '');
  const pesan = String((out && out.pesan) || (out && out.message) || '').trim();
  const ekor = code || String((out && out.status) || '');
  if (out && out.status === 0) {
    return `Tidak bisa menghubungi API Winpay (${pesan || 'tidak ada balasan'}). `
      + 'Periksa koneksi server ini dan IP whitelist di dashboard Winpay.';
  }
  if (/^401/.test(code)) {
    return `Signature ${produk} DITOLAK Winpay (${code} ${pesan}) — periksa RSA Private Key merchant dan pastikan `
      + 'RSA Public Key pasangannya sudah ditempel di dashboard Winpay → Setting → API SNAP (BI).';
  }
  if (/^404/.test(code) && /16$/.test(code)) {
    return `Client ID (X-PARTNER-ID) tidak dikenali Winpay (${code} ${pesan}). `
      + 'Salin ulang Client ID dari dashboard Winpay → Setting → API SNAP (BI).';
  }
  if (/^409/.test(code)) {
    return `Winpay menolak ${produk} karena duplikat (${code} ${pesan}) — nomor referensi/trxId sudah dipakai.`;
  }
  if (code === '4002700' || code === '4004700') {
    return `Winpay menolak ${produk} (${code} ${pesan || 'Bad Request'}) — channel/produk tersebut belum diaktifkan `
      + 'untuk akun merchant ini, atau data transaksinya tidak diterima.';
  }
  return `Winpay menolak ${produk} (${ekor}${pesan ? ` ${pesan}` : ''}).`;
}

/**
 * Buat **Virtual Account sekali pakai** (`virtualAccountTrxType = 'c'`) —
 * `POST /v1.0/transfer-va/create-va` (kode layanan 27).
 *
 * Ini jalur pembayaran utama saat produk QRIS belum aktif pada akun merchant
 * (Winpay menjawab `4004700` untuk QRIS), karena VA aktif di hampir semua
 * channel bank yang didukung.
 *
 * @param {object} k konfigurasi gateway (apiKey, privateKey, mode)
 * @param {{trxId:string, amount:number, nama:string, channel?:string, validitasMenit?:number}} data
 */
async function vaCreate(k, data = {}) {
  const trx = refAman(data.trxId);
  if (!trx || trx.length < 5) {
    return { ok: false, message: 'trxId Winpay minimal 5 karakter (a-z A-Z 0-9 - _).' };
  }
  const nilai = Math.round(Number(data.amount) || 0);
  if (!(nilai > 0)) return { ok: false, message: 'Nominal Virtual Account harus lebih dari 0.' };
  const channel = vaChannel(data.channel) || 'BRI';
  const jenisChannel = vaChannelJenis(channel);
  const menit = Math.min(90 * 24 * 60, Math.max(2, Math.round(Number(data.validitasMenit) || 24 * 60)));
  const body = {
    virtualAccountName: vaNama(data.nama),
    trxId: trx,
    totalAmount: { value: `${nilai}.00`, currency: 'IDR' },
    virtualAccountTrxType: 'c',
    expiredDate: timestamp(new Date(Date.now() + menit * 60 * 1000)),
    additionalInfo: { channel }
  };
  const out = await panggil(k, 'POST', PATH.vaCreate, body, `winpay va ${trx}`);
  if (!out.ok) {
    return {
      ok: false, status: out.status, code: out.code, channel, jenis: jenisChannel, trxId: trx,
      /* Duplikat HANYA untuk 409 (dokumentasi: `4092701 Duplicate trxId`).
         Dulu `4002700` juga dianggap duplikat sehingga channel yang belum aktif
         memicu pengulangan dengan trxId baru — dan kalau semua channel dicoba,
         loop berhenti di channel pertama. */
      duplikat: /^409/.test(String(out.code || '')),
      /* `4002700 Bad Request` = channel/produk belum diaktifkan untuk akun ini. */
      channelTidakAktif: out.code === '4002700',
      message: pesanGagal(`pembuatan ${jenisChannel === 'retail' ? 'kode bayar' : 'Virtual Account'} ${vaChannelLabel(channel)}`, out)
    };
  }
  const d = out.data.virtualAccountData || {};
  const info = d.additionalInfo || {};
  const ch = String(info.channel || channel);
  return {
    ok: true,
    /* Nomor VA dari Winpay bisa berawalan spasi (partnerServiceId rata kanan). */
    va: String(d.virtualAccountNo || '').trim(),
    channel: ch,
    channelLabel: vaChannelLabel(ch),
    nama: String(d.virtualAccountName || body.virtualAccountName),
    trxId: String(d.trxId || trx),
    contractId: String(info.contractId || ''),
    expiredAt: String(d.expiredDate || body.expiredDate),
    amount: nilai,
    code: out.code,
    jenis: jenisChannel,
    message: jenisChannel === 'retail'
      ? `Kode bayar ${vaChannelLabel(ch)} dibuat — bayar TUNAI di gerai ${vaChannelLabel(ch)} sebesar nominal tepat.`
      : `Virtual Account ${vaChannelLabel(ch)} dibuat — pelanggan mentransfer tepat sesuai nominal.`
  };
}

/**
 * Cek status pembayaran VA — `POST /v1.0/transfer-va/status` (kode layanan 26).
 * `paymentFlagStatus`: `00` dibayar · `01` belum dibayar · `02` sedang diperiksa.
 */
async function vaStatus(k, data = {}) {
  const trx = refAman(data.trxId);
  const va = String(data.va == null ? '' : data.va).trim();
  if (!trx) return { ok: false, message: 'trxId Virtual Account kosong.' };
  const channel = vaChannel(data.channel) || '';
  const contractId = String(data.contractId || '').trim();
  /* `additionalInfo.contractId` WAJIB menurut dokumentasi Winpay (status &
     inquiry). Dulu kita tetap mengirim `contractId: ''` sehingga Winpay
     menjawab **4042618 “Inconsistent Request (additionalInfo.contractId)”** —
     inilah error yang muncul di halaman Payment Gateway. Sekarang field itu
     hanya dikirim bila ada isinya; bila kosong, hasilnya dilaporkan jujur
     “contractId tidak tersimpan” (bukan error samar dari vendor). */
  const info = channel ? { channel, trxId: trx } : { trxId: trx };
  if (contractId) info.contractId = contractId;
  const body = { virtualAccountNo: va, trxId: trx, additionalInfo: info };
  const out = await panggil(k, 'POST', PATH.vaStatus, body, `winpay va status ${trx}`);
  const d = out.data.virtualAccountData || {};
  const flag = String(d.paymentFlagStatus || '');
  /* 4042601 / 5002602 = transaksi tidak ditemukan (belum dibuat / kedaluwarsa).
     Bukan kegagalan kredensial → dilaporkan sebagai “belum dibayar”. */
  const belumAda = ['4042601', '5002602', '4042602'].includes(String(out.code || ''));
  /* 4042618 / 4002602 = contractId tidak dikirim / tidak cocok. Bukan masalah
     kredensial; transaksi tidak bisa dicek tanpa contractId yang benar. */
  const contractKurang = ['4042618', '4002602'].includes(String(out.code || ''));
  if (!out.ok && contractKurang) {
    return {
      ok: false, status: out.status, code: out.code, contractKurang: true,
      message: contractId
        ? `contractId transaksi tidak cocok dengan yang tercatat di Winpay (${out.code}). `
          + 'Buat ulang pembayaran (VA baru) agar contractId tersimpan kembali.'
        : `Pen. Winpay membutuhkan contractId dari pembuatan VA (${out.code} Inconsistent Request). `
          + 'Transaksi ini dibuat sebelum contractId tersimpan — buat ulang pembayaran VA untuk bisa dicek otomatis, '
          + 'atau periksa manual di dashboard Winpay.'
    };
  }
  if (!out.ok && !belumAda) {
    return { ok: false, status: out.status, code: out.code, message: pesanGagal('pengecekan Virtual Account', out) };
  }
  return {
    ok: true,
    status: out.status,
    belumAda,
    code: out.code,
    paid: out.ok && flag === '00',
    statusKode: flag,
    statusTeks: { '00': 'Dibayar', '01': 'Belum dibayar', '02': 'Sedang diperiksa' }[flag] || 'Belum dibayar',
    amount: d.totalAmount && d.totalAmount.value != null ? Number(d.totalAmount.value) : null,
    paidTime: d.transactionDate || '',
    va: String(d.virtualAccountNo || va).trim(),
    trxId: String(d.trxId || trx),
    contractId: String((d.additionalInfo && d.additionalInfo.contractId) || data.contractId || ''),
    channel: String((d.additionalInfo && d.additionalInfo.channel) || channel),
    message: belumAda ? 'Transaksi Virtual Account belum tercatat di Winpay.' : ''
  };
}

/** Inquiry VA (apakah VA masih aktif) — `POST /v1.0/transfer-va/inquiry-va`. */
async function vaInquiry(k, data = {}) {
  const trx = refAman(data.trxId);
  if (!trx) return { ok: false, message: 'trxId Virtual Account kosong.' };
  const contractId = String(data.contractId || '').trim();
  if (!contractId) {
    return { ok: false, contractKurang: true, message: 'Inquiry VA Winpay membutuhkan contractId dari pembuatan VA.' };
  }
  const out = await panggil(k, 'POST', PATH.vaInquiry, {
    trxId: trx, additionalInfo: { contractId }
  }, `winpay va inquiry ${trx}`);
  const d = out.data.virtualAccountData || {};
  if (!out.ok) {
    return { ok: false, status: out.status, code: out.code, message: pesanGagal('inquiry Virtual Account', out) };
  }
  return {
    ok: true, code: out.code,
    va: String(d.virtualAccountNo || '').trim(),
    nama: String(d.virtualAccountName || ''),
    trxId: String(d.trxId || trx),
    amount: d.totalAmount && d.totalAmount.value != null ? Number(d.totalAmount.value) : null,
    expiredAt: String(d.expiredDate || ''),
    channel: String((d.additionalInfo && d.additionalInfo.channel) || ''),
    contractId: String((d.additionalInfo && d.additionalInfo.contractId) || data.contractId || ''),
    message: 'Virtual Account masih aktif.'
  };
}

/* --------------------------------------------- eWallet & Kartu Kredit (debit) */

/**
 * Nama customer untuk channel debit: 5–25 karakter, huruf/angka/-/spasi.
 * (Aturan Winpay; nama < 5 karakter dilengkapi “Pelanggan”.)
 */
function namaCustomer(teks) {
  let s = String(teks == null ? '' : teks).replace(/[^A-Za-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > 25) s = s.slice(0, 25).trim();
  if (s.length < 5) s = (s ? s + ' ' : '') + 'Pelanggan';
  return s.slice(0, 25);
}

/** Nomor telepon untuk channel debit (angka & + - saja, minimal 8 digit). */
function teleponCustomer(teks) {
  let s = String(teks == null ? '' : teks).replace(/[^0-9+]/g, '');
  if (s.startsWith('+62')) s = '0' + s.slice(3);
  else if (s.startsWith('62')) s = '0' + s.slice(2);
  if (s.replace(/\D/g, '').length < 8) s = '081200000000';
  return s.slice(0, 20);
}

/**
 * Buat pembayaran **eWallet / Kartu Kredit** —
 * `POST /v1.0/debit/payment-host-to-host` (service code 54).
 *
 * Berbeda dengan QRIS/VA, hasilnya berupa **URL pembayaran**
 * (`webRedirectUrl`, atau `appRedirectUrl` deeplink untuk e-wallet):
 * pelanggan diarahkan ke halaman Winpay/e-wallet untuk menyelesaikan bayar.
 *
 * @param {object} k konfigurasi gateway (apiKey, privateKey, mode)
 * @param {{referenceNo:string, amount:number, channel:string, nama?:string, telepon?:string,
 *          notifyUrl?:string, returnUrl?:string, validitasMenit?:number}} data
 */
async function debitCreate(k, data = {}) {
  const ref = refAman(data.referenceNo);
  if (!ref || ref.length < 5) {
    return { ok: false, code: 'REF_KURANG', message: 'partnerReferenceNo Winpay minimal 5 karakter (a-z A-Z 0-9 - _).' };
  }
  const channel = debitChannel(data.channel);
  if (!channel) {
    return {
      ok: false, code: 'CHANNEL_TIDAK_DIKENAL',
      message: `Channel “${data.channel || '-'}” bukan eWallet/Kartu Kredit yang didukung Winpay `
        + `(${DEBIT_CHANNEL.map(c => c.kode).join(', ')}).`
    };
  }
  const nilai = Math.round(Number(data.amount) || 0);
  if (!(nilai > 0)) return { ok: false, message: 'Nominal pembayaran harus lebih dari 0.' };
  const menit = Math.min(90 * 24 * 60, Math.max(2, Math.round(Number(data.validitasMenit) || 24 * 60)));
  const notifyUrl = String(data.notifyUrl || '').trim();
  const returnUrl = String(data.returnUrl || '').trim();
  if (!returnUrl) return { ok: false, message: 'URL kembali (PAY_RETURN) belum tersedia untuk channel ini.' };

  /* `urlParam` WAJIB berisi PAY_NOTIFY & PAY_RETURN (dokumentasi eWallet/Kartu
     Kredit). isDeeplink = 'N' karena kita memakai URL web (bukan deeplink app). */
  const urlParam = [];
  if (notifyUrl) urlParam.push({ url: notifyUrl, type: 'PAY_NOTIFY', isDeeplink: 'N' });
  urlParam.push({ url: returnUrl, type: 'PAY_RETURN', isDeeplink: 'N' });

  const body = {
    partnerReferenceNo: ref,
    amount: { value: `${nilai}.00`, currency: 'IDR' },
    urlParam,
    validUpTo: timestamp(new Date(Date.now() + menit * 60 * 1000)),
    additionalInfo: {
      channel,
      customerPhone: teleponCustomer(data.telepon),
      customerName: namaCustomer(data.nama)
    }
  };
  const out = await panggil(k, 'POST', PATH.debitCreate, body, `winpay debit ${channel} ${ref}`);
  if (!out.ok) {
    const jenis = debitChannelJenis(channel);
    return {
      ok: false, status: out.status, code: out.code, channel, jenis,
      belumAktif: out.code === '4005400',
      duplikat: /^409/.test(String(out.code || '')),
      kredensialSalah: out.kredensialSalah,
      message: out.kredensialSalah
        ? `Winpay menolak kredensial (${out.code} ${out.pesan}) — periksa Client ID & RSA Public Key di dashboard Winpay.`
        : out.code === '4005400'
          ? `Winpay menolak ${jenis === 'kartu' ? 'Kartu Kredit' : `eWallet ${debitChannelLabel(channel)}`} `
            + `(4005400 Bad Request): channel ini belum diaktifkan untuk Client ID Anda. `
            + 'Aktifkan di dashboard Winpay → Setting → API SNAP (BI), lalu coba lagi.'
          : `Winpay menolak ${jenis === 'kartu' ? 'Kartu Kredit' : `eWallet ${debitChannelLabel(channel)}`} `
            + `(${out.code || out.status}): ${out.pesan}`
    };
  }
  const d = out.data || {};
  const info = d.additionalInfo || {};
  return {
    ok: true,
    channel,
    channelLabel: debitChannelLabel(channel),
    jenis: debitChannelJenis(channel),
    contractId: String(info.contractId || ''),
    partnerReferenceNo: d.partnerReferenceNo || ref,
    /* `webRedirectUrl` = halaman pembayaran; `appRedirectUrl` = deeplink e-wallet. */
    webRedirectUrl: String(d.webRedirectUrl || '').trim(),
    appRedirectUrl: String(d.appRedirectUrl || '').trim(),
    expiredAt: info.expiredTime || body.validUpTo,
    instructions: Array.isArray(info.instructions) ? info.instructions : [],
    amount: nilai,
    code: out.code,
    message: `${debitChannelJenis(channel) === 'kartu' ? 'Pembayaran Kartu Kredit' : `eWallet ${debitChannelLabel(channel)}`} dibuat — `
      + 'pelanggan diarahkan ke halaman pembayaran.'
  };
}

/**
 * Cek status eWallet / Kartu Kredit — `POST /v1.0/debit/status` (service code 55).
 * `latestTransactionStatus`: `00` = pembayaran diterima, `07` = belum terbayar.
 */
async function debitStatus(k, data = {}) {
  const ref = refAman(data.referenceNo);
  const channel = debitChannel(data.channel);
  const contractId = String(data.contractId || '').trim();
  if (!ref) return { ok: false, message: 'Nomor referensi transaksi kosong.' };
  if (!contractId) {
    return {
      ok: false, contractKurang: true,
      message: 'Status eWallet/Kartu Kredit tidak bisa dicek: contractId dari pembuatan transaksi tidak tersimpan. '
        + 'Buat ulang pembayaran agar bisa dicek otomatis.'
    };
  }
  const body = {
    originalPartnerReferenceNo: ref,
    additionalInfo: { contractId, ...(channel ? { channel } : {}) }
  };
  const out = await panggil(k, 'POST', PATH.debitStatus, body, `winpay debit status ${ref}`);
  const d = out.data || {};
  const status = String(d.latestTransactionStatus || '');
  const belumAda = ['4045501', '5005502'].includes(String(out.code || ''));
  const contractSalah = ['4045516'].includes(String(out.code || ''));
  if (!out.ok && !belumAda && !contractSalah) {
    return { ok: false, status: out.status, code: out.code, message: pesanGagal('pengecekan eWallet/Kartu Kredit', out) };
  }
  return {
    ok: true, status: out.status, code: out.code, belumAda, contractKurang: contractSalah,
    paid: out.ok && status === '00',
    statusKode: status,
    statusTeks: status === '00' ? 'Pembayaran diterima' : (status === '07' ? 'Belum terbayar' : 'Belum terbayar'),
    amount: d.amount && d.amount.value != null ? Number(d.amount.value) : null,
    contractId: String((d.additionalInfo && d.additionalInfo.contractId) || contractId),
    channel,
    message: belumAda ? 'Transaksi eWallet/Kartu Kredit belum tercatat di Winpay.' : ''
  };
}

/** Batalkan eWallet / Kartu Kredit yang belum dibayar — `/v1.0/debit/cancel` (kode 57). */
async function debitCancel(k, data = {}) {
  const ref = refAman(data.referenceNo);
  const channel = debitChannel(data.channel);
  const contractId = String(data.contractId || '').trim();
  if (!ref || !contractId) return { ok: false, message: 'Pembatalan membutuhkan nomor referensi & contractId.' };
  const out = await panggil(k, 'POST', PATH.debitCancel, {
    originalPartnerReferenceNo: ref,
    reason: String(data.alasan || 'Dibatalkan dari aplikasi').slice(0, 100),
    additionalInfo: { contractId, ...(channel ? { channel } : {}) }
  }, `winpay debit cancel ${ref}`);
  return {
    ok: out.ok, code: out.code,
    message: out.ok ? 'Transaksi eWallet/Kartu Kredit dibatalkan.' : pesanGagal('pembatalan eWallet/Kartu Kredit', out)
  };
}

/* ------------------------------------------------------------------- tes */

/**
 * **Tes koneksi** ke API SNAP Winpay memakai kredensial tersimpan.
 *
 * Dua probe **read-only** (tidak membuat/menagih transaksi apa pun):
 *   1. `qr-mpm-query` dengan nomor referensi acak
 *   2. `transfer-va/status` dengan trxId acak
 * Dari responseCode keduanya bisa disimpulkan dengan jujur: signature &
 * Client ID diterima, lalu produk mana yang sudah aktif di akun merchant.
 *   • `401…` → signature ditolak (private key salah / Client ID tidak cocok)
 *   • `404…16` → Client ID (X-PARTNER-ID) tidak terdaftar
 *   • selain itu (200…, “not found”, 400…) → request diproses Winpay
 */
async function tes(k) {
  const mulai = Date.now();
  if (!k || !k.apiKey) return { ok: false, message: 'Client ID (X-PARTNER-ID) Winpay belum diisi.' };
  if (!privateValid(k.privateKey)) {
    return { ok: false, message: 'RSA Private Key merchant belum diisi / tidak valid (harus kunci RSA).' };
  }
  let pub = '';
  try { pub = publicDariPrivate(k.privateKey); } catch (e) { pub = ''; }
  const ref = 'TES' + String(Date.now()).slice(-9);
  const kosong = '00000000-0000-0000-0000-000000000000';
  /* Probe memakai contractId dummy (bukan kosong) supaya Winpay MEMPROSES
     request — 4042601/5002602/4042618 semuanya berarti “kredensial diterima,
     transaksi tidak ada”, bukan signature salah. */
  const qr = await qrisQuery(k, { referenceNo: ref, contractId: kosong });
  const va = await vaStatus(k, { va: '0', trxId: ref, contractId: kosong, channel: 'BRI' });
  const host = base(k.mode);
  const ms = Date.now() - mulai;

  /* Kedua probe gagal menghubungi host → masalah jaringan, bukan kredensial. */
  if (qr.status === 0 && va.status === 0) {
    return {
      ok: false,
      message: `Tidak bisa menghubungi ${host} (${qr.message || 'tidak ada balasan'}). `
        + 'Periksa koneksi internet server dan IP whitelist di dashboard Winpay.'
    };
  }
  /* Signature ditolak pada salah satu probe → kredensial belum benar. */
  const kode = [String(qr.code || ''), String(va.code || '')];
  if (kode.some(c => /^401/.test(c))) {
    const salah = kode.find(c => /^401/.test(c));
    return {
      ok: false, status: qr.status || va.status, code: salah, publicKey: pub,
      message: `Signature DITOLAK Winpay (${salah}). Periksa RSA Private Key merchant dan pastikan `
        + 'RSA Public Key pasangannya sudah ditempel di dashboard Winpay → Setting → API SNAP (BI) → “RSA Public Key”.'
    };
  }
  if (kode.every(c => /^404/.test(c) && /16$/.test(c))) {
    const salah = kode[0];
    return {
      ok: false, status: qr.status || va.status, code: salah, publicKey: pub,
      message: `Client ID (X-PARTNER-ID) tidak dikenali Winpay (${salah}). `
        + 'Salin ulang Client ID dari dashboard Winpay → Setting → API SNAP (BI).'
    };
  }

  /* Produk dianggap SIAP bila Winpay MEMPROSES request kita — dibuktikan
     dengan kode selain 401 (signature) & 404…16 (partner). Kode seperti
     `4042601 Transaction not found`, `5002602 reqbill not found`, atau
     `4042618 Inconsistent Request (contractId)` justru berarti kredensial
     DITERIMA (Winpay sudah memvalidasi signature sebelum membaca body).
     Dulu kode-kode itu membuat QRIS/VA tercap “BELUM AKTIF” padahal hanya
     probe yang memakai referensi acak. */
  const kredensialOk = (c) => !!c && !/^401/.test(String(c)) && !/^404.*16$/.test(String(c));
  const vaSiap = va.belumAda === true || /^2/.test(String(va.code || '')) || kredensialOk(va.code);
  const qrSiap = /^2/.test(String(qr.code || '')) || ['4045101', '4045100', '5005102', '4045102'].includes(String(qr.code || ''))
    || kredensialOk(qr.code);
  const ringkas = (produk, hasil, siap) => {
    const c = String(hasil.code || '-');
    const m = String(hasil.message || hasil.pesan || '').slice(0, 120);
    if (!hasil.status) return `${produk}: tidak bisa dihubungi`;
    return `${produk}: ${siap ? 'SIAP' : 'BELUM AKTIF'} (kode ${c}${m ? ` — ${m}` : ''})`;
  };
  const catatanQR = qrSiap ? ''
    : ' · QRIS belum bisa dipakai pada akun ini, jadi pembayaran otomatis memakai Virtual Account/gerai. '
      + 'Aktifkan QRIS/NMID di dashboard Winpay (Setting → API SNAP (BI)), lalu tekan “Uji produk QRIS” untuk bukti nyata.';
  return {
    ok: true, status: va.status || qr.status, code: va.code || qr.code, publicKey: pub, ms,
    mode: k.mode, host, vaSiap, qrisSiap: qrSiap,
    va, qris: qr,
    message: `Terhubung ke Winpay ${k.mode === 'production' ? 'PRODUCTION' : 'SANDBOX'} dalam ${ms} ms · `
      + `Client ID & signature DITERIMA. ${ringkas('Virtual Account', va, vaSiap)} · ${ringkas('QRIS', qr, qrSiap)}.`
      + catatanQR
      + (pub ? ' Kredensial: X-PARTNER-ID ' + String(k.apiKey).slice(0, 8) + '… (RSA Public Key merchant siap ditempel di dashboard Winpay).' : '')
  };
}

/**
 * **Uji channel** yang benar-benar aktif di akun merchant.
 *
 * Caranya jujur: **buat** kode bayar/VA nominal Rp 1.000 yang berlaku 2 menit
 * untuk tiap channel, lalu **batalkan** lagi (`delete-va`) sehingga tidak ada
 * tagihan menggantung. Channel yang belum diaktifkan dijawab `4002700`.
 *
 * @param {object} k konfigurasi gateway
 * @param {string[]} [daftar] channel yang diuji (default semua)
 */
async function ujiChannel(k, daftar) {
  if (!k || !k.apiKey) return { ok: false, message: 'Client ID (X-PARTNER-ID) Winpay belum diisi.' };
  if (!privateValid(k.privateKey)) return { ok: false, message: 'RSA Private Key merchant belum diisi / tidak valid.' };
  const semua = (Array.isArray(daftar) && daftar.length ? daftar : VA_CHANNEL.map(c => c.kode))
    .filter(ch => vaChannel(ch));
  const hasil = [];
  for (const ch of semua) {
    const ref = 'UJI' + String(ch).slice(0, 3) + String(Date.now()).slice(-8);
    const buat = await vaCreate(k, { trxId: ref, amount: 1000, nama: 'Uji Channel', channel: ch, validitasMenit: 2 });
    if (!buat.ok) {
      hasil.push({
        channel: ch, label: vaChannelLabel(ch), jenis: vaChannelJenis(ch), ok: false,
        code: buat.code || '', aktif: false,
        message: buat.channelTidakAktif
          ? 'belum diaktifkan di akun Winpay (4002700)'
          : String(buat.message || '').slice(0, 160)
      });
      continue;
    }
    /* Batalkan supaya tidak ada transaksi menggantung. */
    let batal = false;
    try {
      const out = await panggil(k, 'DELETE', PATH.vaDelete, {
        virtualAccountNo: buat.va, trxId: buat.trxId,
        additionalInfo: { contractId: buat.contractId || '', channel: buat.channel || ch }
      }, `winpay va delete ${ref}`);
      batal = out.ok;
    } catch (e) { batal = false; }
    hasil.push({
      channel: ch, label: vaChannelLabel(ch), jenis: vaChannelJenis(ch), ok: true, aktif: true,
      code: buat.code || '', va: buat.va, dibatalkan: batal,
      message: 'aktif' + (batal ? ' (transaksi uji dibatalkan)' : ' (transaksi uji 2 menit, otomatis kedaluwarsa)')
    });
  }
  const aktif = hasil.filter(h => h.aktif);
  return {
    ok: aktif.length > 0,
    aktif: aktif.map(h => h.channel),
    bank: aktif.filter(h => h.jenis === 'bank').map(h => h.channel),
    retail: aktif.filter(h => h.jenis === 'retail').map(h => h.channel),
    hasil,
    message: aktif.length
      ? `${aktif.length}/${hasil.length} channel AKTIF: ${aktif.map(h => h.label).join(', ')}.`
      : `Tidak ada channel yang aktif dari ${hasil.length} channel yang diuji — `
        + 'aktifkan channel di dashboard Winpay → Setting → API SNAP (BI).'
  };
}

/**
 * **Uji produk QRIS** secara nyata: buat satu QRIS kecil (Rp 1.000, berlaku
 * 2 menit) lalu **batalkan** lagi lewat `qr-mpm-cancel`, sehingga tidak ada
 * tagihan menggantung. Dipakai tombol “Uji QRIS” di halaman Payment Gateway —
 * satu-satunya cara jujur membuktikan QRIS aktif/tidak (Winpay menjawab
 * `4004700 Bad Request` bila produk QRIS belum didaftarkan pada Client ID).
 */
async function ujiQris(k) {
  if (!k || !k.apiKey) return { ok: false, message: 'Client ID (X-PARTNER-ID) Winpay belum diisi.' };
  if (!privateValid(k.privateKey)) return { ok: false, message: 'RSA Private Key merchant belum diisi / tidak valid.' };
  const ref = 'UJIQR' + String(Date.now()).slice(-9);
  const buat = await qrisCreate(k, { referenceNo: ref, amount: 1000, validitasMenit: 2 });
  if (!buat.ok) {
    return {
      ok: false, code: buat.code, belumAktif: !!buat.belumAktif,
      message: buat.message + (buat.belumAktif
        ? ' Bukti pendukung: API Virtual Account pada akun ini berjalan normal, jadi kredensial sudah benar.'
        : '')
    };
  }
  /* Bersihkan: batalkan QRIS uji supaya tidak ada transaksi menggantung. */
  let batal = null;
  try {
    const out = await panggil(k, 'POST', PATH.qrisCancel, {
      originalPartnerReferenceNo: buat.partnerReferenceNo,
      reason: 'Uji koneksi QRIS dari aplikasi',
      additionalInfo: { contractId: String(buat.contractId || '') }
    }, `winpay qris cancel ${ref}`);
    batal = { ok: out.ok, code: out.code, message: out.pesan };
  } catch (e) { batal = { ok: false, message: e.message }; }
  return {
    ok: true, code: buat.code, contractId: buat.contractId, qrUrl: buat.qrUrl, batal,
    message: `QRIS AKTIF — Winpay membuat QRIS uji (contractId ${String(buat.contractId).slice(0, 12)}…, nominal Rp 1.000). `
      + (batal && batal.ok ? 'QRIS uji sudah dibatalkan lagi.' : `QRIS uji tidak bisa dibatalkan (${batal && batal.code}: ${batal && batal.message}) — akan kedaluwarsa sendiri dalam 2 menit.`)
  };
}

/* --------------------------------------------- verifikasi callback Winpay */

/**
 * Verifikasi `X-SIGNATURE` pada callback Winpay memakai **public key Winpay**.
 *
 * Dokumentasi hanya mencontohkan path callback milik merchant (mis.
 * `/sandbox_prod/url_listener.php/v1.0/transfer-va/payment`) sehingga bentuk
 * pasti path yang ditandatangani vendor bisa berbeda antar merchant. Karena itu
 * fungsi ini mencoba beberapa kandidat `stringToSign`:
 *   • path apa adanya (termasuk akhiran SNAP),
 *   • path dasar merchant + tiap endpoint SNAP,
 *   • **hanya** path SNAP (`/v1.0/transfer-va/payment`,
 *     `/v1.0/debit/notify`, `/v1.0/qr/qr-mpm-notify`),
 *   • body mentah vs body ternormalisasi.
 * Kandidat yang cocok dikembalikan. Bila tidak ada yang cocok → `ok:false`
 * (pemanggil TIDAK boleh menandai lunas hanya dari payload; status tetap
 * ditanyakan ke API Winpay).
 *
 * @param {{publicKey:string}} k konfigurasi gateway
 * @param {{method?:string, path?:string, basePrefix?:string, rawBody?:string, body?:any,
 *          timestamp?:string, signature?:string}} data
 *   `basePrefix` = `X-Public-Base-Path` (mis. `/billingnet`): platform men-strip
 *   prefix itu sebelum request sampai ke aplikasi, sedangkan Winpay bisa
 *   menandatangani path **lengkap** yang didaftarkan di dashboard.
 */
function verifyCallbackSignature(k, data = {}) {
  const pubPem = kePem(k && k.publicKey, 'public');
  if (!pubPem) return { ok: false, message: 'Public key Winpay belum diisi — signature callback tidak bisa diverifikasi.', dicoba: 0 };
  const signature = String(data.signature || '').trim();
  if (!signature) return { ok: false, message: 'Header X-Signature tidak ada pada callback.', dicoba: 0 };
  const tStamp = String(data.timestamp || '').trim();
  if (!tStamp) return { ok: false, message: 'Header X-TIMESTAMP tidak ada pada callback.', dicoba: 0 };

  const method = String(data.method || 'POST').toUpperCase();
  const path = String(data.path || '');
  /** hash body: dari raw body (apa adanya) DAN dari JSON ternormalisasi */
  const hashKandidat = [...new Set([
    data.rawBody ? crypto.createHash('sha256').update(String(data.rawBody), 'utf8').digest('hex').toLowerCase() : '',
    data.body != null ? hashBody(data.body) : ''
  ].filter(Boolean))];
  /* Path kandidat yang ditandatangani Winpay.
   *
   * Callback bisa datang dengan **akhiran path SNAP** (lihat catatan di
   * `verifyCallback`: VA `/v1.0/transfer-va/payment`, eWallet
   * `/v1.0/debit/notify`, QRIS `/v1.0/qr/qr-mpm-notify`), sementara Winpay
   * menandatangani: (a) path callback apa adanya, (b) path dasar merchant +
   * path SNAP, atau (c) **hanya** path SNAP itu sendiri. Ketiganya dicoba agar
   * signature valid tidak ditolak hanya karena perbedaan bentuk URL.
   */
  const pathDasar = path.split('?')[0];
  const NOTIFY_SNAP = [
    '/v1.0/transfer-va/payment',
    '/v1.0/debit/notify',
    '/v1.0/qr/qr-mpm-notify'
  ];
  /** Buang akhiran path SNAP dari sebuah path (bila ada) → path dasar merchant. */
  const tanpaAkhiranSnap = (p) => {
    for (const n of NOTIFY_SNAP) {
      if (p.toLowerCase().endsWith(n)) return p.slice(0, p.length - n.length) || '/';
    }
    for (const n of Object.values(PATH)) {
      if (p.toLowerCase().endsWith(n)) return p.slice(0, p.length - n.length) || '/';
    }
    return p;
  };
  const dasarMerchant = tanpaAkhiranSnap(pathDasar);
  /* Bentuk path yang mungkin ditandatangani vendor: dengan/tanpa prefix publik
     (`X-Public-Base-Path`), karena platform men-strip prefix tersebut. */
  const prefiks = String(data.basePrefix || '').replace(/\/+$/, '');
  const denganPrefiks = (p) => (prefiks && !String(p).startsWith(prefiks) ? `${prefiks}${p}` : String(p));
  /** Akhiran SNAP yang ada pada path (bila ada). */
  const akhiranSnap = NOTIFY_SNAP.find(n => pathDasar.toLowerCase().endsWith(n))
    || Object.values(PATH).find(n => pathDasar.toLowerCase().endsWith(n)) || '';
  /* Path webhook standar aplikasi ini, dipakai sebagai basis kandidat lain
     (vendor bisa didaftarkan di URL dasar sementara request datang di path SNAP,
     atau sebaliknya). */
  const WEBHOOK_DASAR = '/webhook/payment/winpay';
  const dasar = [
    pathDasar,
    dasarMerchant,
    akhiranSnap,                                   // hanya path SNAP
    ...Object.values(PATH).map(p => `${dasarMerchant}${p}`),
    ...NOTIFY_SNAP.map(p => `${dasarMerchant}${p}`),
    ...(akhiranSnap ? [akhiranSnap] : []),
    /* kombinasi dengan path webhook standar aplikasi */
    WEBHOOK_DASAR,
    ...NOTIFY_SNAP.map(p => `${WEBHOOK_DASAR}${p}`),
    ...Object.values(PATH).map(p => `${WEBHOOK_DASAR}${p}`)
  ].filter(Boolean);
  const pathKandidat = [...new Set([
    ...dasar,
    ...dasar.map(denganPrefiks)                    // versi dengan prefix publik
  ])];

  const buf = Buffer.from(signature, 'base64');
  let dicoba = 0;
  for (const p of pathKandidat) {
    for (const hb of hashKandidat) {
      const stringToSign = [method, p, hb, tStamp].join(':');
      dicoba++;
      try {
        const cocok = crypto.createVerify('RSA-SHA256').update(stringToSign, 'utf8').verify(pubPem, buf);
        if (cocok) return { ok: true, cara: 'signature', path: p, dicoba, message: '' };
      } catch (e) { /* kandidat berikutnya */ }
    }
  }
  return {
    ok: false, dicoba,
    message: `Signature callback Winpay tidak cocok (${dicoba} kombinasi path/body dicoba). `
      + 'Pastikan Public Key Winpay yang benar sudah diisi di gateway.'
  };
}

/**
 * Ambil nomor transaksi merchant dari payload callback apa pun
 * (QRIS memakai `originalPartnerReferenceNo`, VA memakai `trxId`).
 */
function nomorDariPayload(body) {
  const b = body || {};
  const kandidat = [
    b.originalPartnerReferenceNo, b.partnerReferenceNo, b.trxId, b.externalId, b.trx_id,
    b.orderId, b.order_id,
    b.additionalInfo && b.additionalInfo.originalPartnerReferenceNo,
    b.additionalInfo && b.additionalInfo.trxId
  ];
  for (const v of kandidat) {
    if (v != null && String(v).trim()) return String(v).trim();
  }
  return '';
}

/** `contractId` dari payload callback (kalau ada). */
function contractDariPayload(body) {
  const b = body || {};
  return String((b.additionalInfo && (b.additionalInfo.contractId || b.additionalInfo.ContractId))
    || b.contractId || '').trim();
}

/** Apakah payload callback menyatakan pembayaran sukses? */
function suksesDariPayload(body) {
  const b = body || {};
  const status = String(b.latestTransactionStatus || b.transactionStatus || b.status || '');
  if (status) return status === '00' || /success|paid|settle/i.test(status);
  return false;
}

module.exports = {
  HOST, PATH, VA_CHANNEL, NOTIFY_PATH, base, kePem, publicDariPrivate, privateValid,
  vaChannelJenis, urutanChannel,
  DEBIT_CHANNEL, debitChannel, debitChannelLabel, debitChannelJenis, adalahDebit,
  debitCreate, debitStatus, debitCancel, namaCustomer, teleponCustomer,
  timestamp, minify, hashBody, ttd, externalId, header, panggil, pesanGagal,
  vaChannel, vaChannelLabel, vaNama, refAman,
  qrisCreate, qrisQuery, statusTeks, tes, ujiQris, ujiChannel,
  vaCreate, vaStatus, vaInquiry,
  verifyCallbackSignature, nomorDariPayload, contractDariPayload, suksesDariPayload
};

'use strict';

const express = require('express');
const { db, nowISO, getSetting } = require('../db');
const pg = require('../integrations/payments');
const moota = require('../integrations/moota');
const mutasi = require('../lib/mutasi');
const util = require('../lib/util');

const r = express.Router();

/**
 * Provider payment gateway yang punya webhook.
 *
 * **Path tambahan WAJIB diterima.** Beberapa vendor (Winpay SNAP) mengirim
 * callback ke URL yang diberi akhiran path SNAP-nya sendiri, mis.
 *   VA      : `/v1.0/transfer-va/payment`
 *   eWallet : `/v1.0/debit/notify`
 *   QRIS    : `/v1.0/qr/qr-mpm-notify`
 * Dulu route-nya hanya `/webhook/payment/:provider` sehingga request ke
 * `/webhook/payment/winpay/v1.0/transfer-va/payment` dijawab **404**. Sekarang
 * semua variasi itu dilayani handler yang sama.
 */
const PROVIDER_WEBHOOK = ['midtrans', 'xendit', 'tripay', 'duitku', 'bniva', 'winpay'];

/** Handler bersama untuk semua bentuk URL callback payment gateway. */
async function terimaWebhook(req, res, providerMinta) {
  const provider = String(providerMinta || req.params.provider || '').toLowerCase();
  if (!PROVIDER_WEBHOOK.includes(provider)) {
    return res.status(404).json({ ok: false, message: 'Provider tidak dikenal.' });
  }
  // verifyCallback bisa memanggil API vendor (Xendit tanpa callback token),
  // jadi WAJIB di-await di dalam handler async ini.
  const check = await pg.verifyCallback(provider, req);
  if (!check.ok) {
    const alasan = check.message || 'Signature tidak valid';
    util.logIntegrasi('payment', `webhook ${provider}`, 'gagal',
      `${alasan}${check.cara ? ` (verifikasi: ${check.cara})` : ''}`, check.orderId || '', 0);
    return res.status(401).json({ ok: false, message: alasan, cara: check.cara || '' });
  }
  if (!check.orderId) return res.status(400).json({ ok: false, message: 'order_id tidak ada pada payload.' });
  if (!check.paid) {
    util.logIntegrasi('payment', `webhook ${provider}`, 'ok', `status belum dibayar ${check.orderId}`, check.orderId, 0);
    return res.json({ ok: true, message: 'Status diterima, belum dibayar.' });
  }
  /* Nomor transaksi vendor bisa berupa nomor invoice ATAU trxId tersimpan di
     `pg_meta` (Virtual Account Winpay memakai akhiran unik bila diulang). */
  const t = pg.tagihanDariOrder(check.orderId);
  if (!t) {
    // Nomor bukan invoice tagihan → mungkin nomor TOPUP WALLET.
    const topup = require('../lib/wallet').ambilNomor(check.orderId);
    if (topup) {
      const hasil = require('../lib/wallet').tandaiLunas(topup.id, { provider });
      util.logIntegrasi('payment', `webhook ${provider} topup`, hasil.ok ? 'ok' : 'gagal', hasil.message, check.orderId, 0);
      return res.json({ ok: hasil.ok, topup: hasil.nomor || topup.nomor, saldo: hasil.saldo || 0, message: hasil.message });
    }
    return res.status(404).json({ ok: false, message: 'Invoice tidak ditemukan.' });
  }
  /* Satu jalur pelunasan dengan tombol “Cek status pembayaran” di invoice
     publik: kas, buka isolir, profil PPPoE, dan notifikasi WA identik. */
  const out = await pg.lunasiTagihan(t, {
    provider, orderId: check.orderId,
    amount: check.amount || (t.total - t.dibayar), cara: check.cara, label: `webhook ${provider}`
  });
  res.json({ ok: out.ok, message: out.message || 'Pembayaran dicatat.' });
}

/** Webhook payment gateway — signature diverifikasi sesuai dokumentasi tiap provider. */
r.post('/webhook/payment/:provider', (req, res) => terimaWebhook(req, res));

/* Path tambahan setelah nama provider (mis. `/webhook/payment/winpay/v1.0/...`).
   Pola `*` di Express 4 tetap mengisi `req.params.provider`. */
r.post('/webhook/payment/:provider/*', (req, res) => terimaWebhook(req, res));

/**
 * Callback SNAP **Winpay di akar domain** — dashboard Winpay bisa memakai URL
 * dasar lalu MENAMBAHKAN path SNAP sendiri, sehingga request datang ke
 * `/v1.0/transfer-va/payment`, `/v1.0/debit/notify`, atau
 * `/v1.0/qr/qr-mpm-notify` (juga bila aplikasi berada di subpath: prefix
 * platform sudah di-strip sebelum sampai ke sini).
 */
const PATH_SNAP_WINPAY = [
  '/v1.0/transfer-va/payment',
  '/v1.0/debit/notify',
  '/v1.0/qr/qr-mpm-notify'
];

/**
 * Info cara pakai (GET) — supaya membuka URL callback di browser TIDAK tampak
 * seperti halaman rusak/404, dan admin bisa memastikan URL-nya benar.
 */
function infoCallback(req, res, jenis) {
  res.json({
    ok: true,
    webhook: 'payment',
    provider: 'winpay',
    jenis: jenis || 'umum',
    pesan: 'Endpoint callback Winpay aktif. Kirim POST berisi payload SNAP (JSON) dengan header X-SIGNATURE & X-TIMESTAMP.',
    path_diterima: [
      '/webhook/payment/winpay',
      '/webhook/payment/winpay/v1.0/transfer-va/payment',
      '/webhook/payment/winpay/v1.0/debit/notify',
      '/webhook/payment/winpay/v1.0/qr/qr-mpm-notify',
      ...PATH_SNAP_WINPAY
    ]
  });
}

r.get('/webhook/payment/:provider', (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase();
  if (!PROVIDER_WEBHOOK.includes(provider)) return res.status(404).json({ ok: false, message: 'Provider tidak dikenal.' });
  if (provider === 'winpay') return infoCallback(req, res, 'umum');
  res.json({ ok: true, webhook: 'payment', provider, pesan: 'Endpoint aktif — gunakan metode POST dari vendor.' });
});
r.get('/webhook/payment/:provider/*', (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase();
  if (!PROVIDER_WEBHOOK.includes(provider)) return res.status(404).json({ ok: false, message: 'Provider tidak dikenal.' });
  res.json({ ok: true, webhook: 'payment', provider, path: req.originalUrl, pesan: 'Endpoint aktif — gunakan metode POST dari vendor.' });
});

for (const jalur of PATH_SNAP_WINPAY) {
  const jenis = /qr-mpm-notify/.test(jalur) ? 'QRIS' : (/debit\/notify/.test(jalur) ? 'eWallet' : 'Virtual Account');
  r.post(jalur, (req, res) => terimaWebhook(req, res, 'winpay'));
  r.get(jalur, (req, res) => infoCallback(req, res, jenis));
  /* Bentuk dengan segmen tambahan (mis. dashboard menambahkan path lagi di
     belakang URL yang sudah berisi path SNAP) tetap dilayani → tidak 404. */
  r.post(`${jalur}/*`, (req, res) => terimaWebhook(req, res, 'winpay'));
  r.get(`${jalur}/*`, (req, res) => infoCallback(req, res, jenis));
}

/**
 * Jaring pengaman: SEMUA `POST /v1.0/*` dianggap callback SNAP Winpay.
 * Aplikasi ini tidak memakai prefix `/v1.0` untuk hal lain (API vendor ada di
 * `/api/v1`), jadi tidak ada risiko tabrakan — dan tidak ada lagi callback
 * yang dijawab 404 karena perbedaan bentuk URL.
 */
r.post('/v1.0/*', (req, res) => terimaWebhook(req, res, 'winpay'));
r.get('/v1.0/*', (req, res) => infoCallback(req, res, 'SNAP'));
r.post('/v1.0', (req, res) => terimaWebhook(req, res, 'winpay'));
r.get('/v1.0', (req, res) => infoCallback(req, res, 'SNAP'));

/**
 * Ambil **pesan masuk** dari payload webhook WhatsApp vendor.
 *
 * Kontrak vendor berbeda-beda, jadi parser ini menerima beberapa bentuk yang
 * benar-benar dipakai StarSender/WeaGate:
 *   StarSender : {type:'incoming_message', from:'628…', message|text|body, pushName, id|messageId}
 *   WeaGate    : {event:'message', from|sender, message|text, name}
 *   Umum       : {data:{from,text}} / array pesan
 * Mengembalikan `{ada:false}` bila payload hanya status pengiriman — sehingga
 * pencatatan status lama tetap berjalan seperti sebelumnya.
 */
function pesanMasukDari(payload) {
  const kosong = { ada: false };
  const ambil = (o) => {
    if (!o || typeof o !== 'object') return kosong;
    const jenis = String(o.type || o.event || o.eventType || o.message_type || '').toLowerCase();
    const dari = String(o.from || o.sender || o.senderNumber || o.phone || o.msisdn || o.author || '').trim();
    const teks = String(o.message ?? o.text ?? o.body ?? o.messageText ?? o.content ?? o.pesan ?? '').trim();
    const nama = String(o.pushName || o.senderName || o.name || o.profileName || '').trim();
    const waId = String(o.id || o.messageId || o.msgId || o.key || '').trim();
    /* Status pengiriman memakai field `status` dan tidak punya isi teks masuk. */
    const statusPengiriman = o.status && !teks;
    const cocokJenis = /incoming|receive|received|masuk|message/.test(jenis) || !!o.from;
    if (dari && teks && !statusPengiriman && cocokJenis) {
      return { ada: true, nomor: dari, teks, nama, waId };
    }
    return kosong;
  };
  if (Array.isArray(payload)) {
    for (const x of payload) { const h = ambil(x); if (h.ada) return h; }
    return kosong;
  }
  const langsung = ambil(payload);
  if (langsung.ada) return langsung;
  if (payload && typeof payload === 'object') {
    for (const k of ['data', 'message', 'messages', 'payload', 'body']) {
      const v = payload[k];
      if (v && typeof v === 'object') {
        const h = pesanMasukDari(Array.isArray(v) ? v : [v]);
        if (h.ada) return h;
      }
    }
  }
  return kosong;
}

/**
 * Webhook WhatsApp dari vendor (StarSender/WeaGate), dua fungsi:
 *   1. **Pesan MASUK pelanggan** → disimpan ke inbox + dibalas otomatis oleh
 *      mesin Chat AI (`lib/chat-ai.js`, otak lokal tanpa API key).
 *   2. **Status pengiriman** (sent/delivered/failed) → dicatat seperti dulu.
 * Tidak ada data karangan: payload mentah dicatat ke log_integrasi.
 */
r.post('/webhook/wa/:key', async (req, res) => {
  const key = String(req.params.key || '');
  const akun = db.prepare('SELECT * FROM wa_akun WHERE webhook_key = ? OR CAST(id AS TEXT) = ?').get(key, key);
  if (!akun) {
    util.logIntegrasi('whatsapp', 'webhook', 'gagal', `Key webhook tidak dikenal: ${key.slice(0, 24)}`, key.slice(0, 24), 0);
    return res.status(404).json({ ok: false, message: 'Akun WhatsApp tidak ditemukan untuk key ini.' });
  }
  const b = req.body || {};

  /* ---- 1) pesan masuk → Chat AI ---------------------------------------- */
  let masuk = pesanMasukDari(b);
  /* Mode uji: `{test:true, from, message}` supaya bisa dicoba tanpa vendor. */
  if (!masuk.ada && b && b.test && (b.from || b.nomor) && (b.message || b.teks)) {
    masuk = { ada: true, nomor: String(b.from || b.nomor), teks: String(b.message || b.teks), nama: String(b.name || ''), waId: '' };
  }
  if (masuk.ada) {
    util.logIntegrasi('whatsapp', `pesan masuk ${akun.nama}`, 'ok',
      `${masuk.nomor} → ${String(masuk.teks).slice(0, 200)}`, key.slice(0, 24), 0);
    let hasil;
    try {
      hasil = await require('../lib/chat-ai').terima(masuk, { akun });
    } catch (err) {
      hasil = { ok: false, alasan: err.message };
      util.logIntegrasi('chat-ai', 'proses pesan masuk', 'gagal', err.message, String(masuk.nomor || ''), 0);
    }
    return res.json({
      ok: true, diterima: true, nomor: masuk.nomor,
      dibalas: !!hasil.balas, ok_balasan: !!hasil.ok,
      intent: hasil.intent || '', alasan: hasil.alasan || hasil.message || ''
    });
  }

  /* ---- 2) status pengiriman -------------------------------------------- */
  const status = String(b.status || b.messageStatus || b.state || '').toLowerCase();
  const nomor = String(b.to || b.number || b.phone || '');
  const pesan = String(b.message || b.reason || status || 'payload diterima');
  const gagal = /fail|error|undeliver|reject/.test(status);
  const terkirim = /sent|deliver|read|success|sukses/.test(status);
  if (terkirim) {
    db.prepare('UPDATE wa_akun SET kuota_terkirim = kuota_terkirim + 1, koneksi_status = ?, koneksi_at = ? WHERE id = ?')
      .run('online', nowISO(), akun.id);
  }
  util.logIntegrasi('whatsapp', `webhook ${akun.nama}`, gagal ? 'gagal' : 'ok',
    `${nomor ? nomor + ' · ' : ''}${pesan}`.slice(0, 300), key.slice(0, 24), 0);
  res.json({ ok: true, akun: akun.nama, tercatat: true, status: status || 'tidak disebutkan' });
});

/** Halaman info webhook WhatsApp (GET) — supaya cek URL di browser tidak 404. */
r.get('/webhook/wa/:key', (req, res) => {
  const key = String(req.params.key || '');
  const akun = db.prepare('SELECT * FROM wa_akun WHERE webhook_key = ? OR CAST(id AS TEXT) = ?').get(key, key);
  res.json({
    ok: true,
    akun: akun ? akun.nama : null,
    keterangan: 'Kirim POST ke URL ini. Pesan masuk pelanggan diproses Chat AI WhatsApp; status pengiriman ikut dicatat.',
    contoh_pesan_masuk: { type: 'incoming_message', from: '62812xxxxxxx', message: 'berapa tagihan saya?' }
  });
});

/* ------------------------------------------------------- webhook mutasi */

/**
 * Apakah payload ini hanya "ping" (tombol “Check URL” di dashboard Moota)?
 * Moota mengirim POST tanpa data mutasi; jangan dianggap mutasi kosong yang gagal.
 */
function hanyaPing(payload) {
  if (payload == null) return true;
  if (Array.isArray(payload)) return payload.length === 0;
  if (typeof payload !== 'object') return true;
  const data = Array.isArray(payload.data) ? payload.data : null;
  if (data && data.length) return false;
  const kunciMutasi = ['mutation_id', 'amount', 'nominal', 'id', 'external_id'];
  const punyaMutasi = kunciMutasi.some(k => payload[k] !== undefined && String(payload[k]).trim() !== '' && !Number.isNaN(Number(String(payload[k]).replace(/[^\d.-]/g, '') || 'x')));
  if (punyaMutasi) return false;
  // Body hanya berisi token/secret atau kosong → ping.
  const sisa = Object.keys(payload).filter(k => !/^(token|secret|secret_token|secretToken|key|webhook_key|ping|test|check)$/i.test(k));
  return sisa.length === 0;
}

/** Susun daftar baris mutasi dari payload apa pun. */
function daftarBaris(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.data)) return payload.data;
  return [payload];
}

/**
 * Handler bersama untuk semua URL webhook mutasi.
 *
 * URL yang didukung:
 *   POST /webhook/mutasi/<webhook_key>   ← URL yang ditampilkan di aplikasi (disarankan)
 *   POST /webhook                        ← kompatibilitas: URL yang sering dipakai di Moota
 *   POST /webhook/moota
 *
 * Keputusan penting (dari kasus nyata): dashboard Moota hanya punya SATU kolom
 * “URL”, dan banyak akun sudah menulisnya sebagai `https://domain/webhook` sehingga
 * menerima **404 Not Found** (HTML aplikasi) dan tombol “Check URL” gagal. Karena itu
 * `/webhook` kini dilayani: integrasi dicari dari `?key=`/`?webhook_key=`/body, atau
 * otomatis satu-satunya integrasi Moota aktif. Secret Token tetap WAJIB benar.
 *
 * Token Secret diterima dari query `?token=` (cara paling praktis di Moota), header
 * `X-Moota-Token`/`X-Webhook-Token`, atau field body `token`/`secret_token`.
 */
async function handlerMutasi(req, res, opsi = {}) {
  const kunciUrl = opsi.key || req.params.key || req.query.key || req.query.webhook_key
    || (req.body && (req.body.webhook_key || req.body.key)) || '';
  let akun = kunciUrl ? mutasi.akunByKey(kunciUrl) : null;
  // Tanpa kode: pakai integrasi aktif (vendor apa pun — Moota/MutasiBank/Mesin Otomatis).
  if (!akun && !kunciUrl) akun = mutasi.akunAktif();
  // `/webhook/moota` boleh menunjuk integrasi Moota mana pun yang aktif.
  if (!akun && opsi.moota) akun = mutasi.akunAktif('moota');

  if (!akun) {
    util.logIntegrasi('moota', 'webhook mutasi', 'gagal',
      kunciUrl ? `Kode webhook ${kunciUrl} tidak dikenal` : 'Belum ada integrasi mutasi Moota aktif', '', 0);
    return res.status(404).json({
      ok: false,
      message: kunciUrl
        ? `Kode webhook "${kunciUrl}" tidak dikenal. Salin URL lengkap dari Integrasi → Mutasi Bank → Profil.`
        : 'Belum ada integrasi mutasi aktif. Buat di Integrasi → Mutasi Bank.'
    });
  }

  const secret = mutasi.secretAkun(akun);
  const tokenDikirim = mutasi.tokenDariReq(req);
  const ping = hanyaPing(req.body);
  const ip = mutasi.ipDiizinkan(akun, mutasi.ipPemanggil(req));

  /**
   * Tombol **Check URL** di dashboard vendor hanya mengirim POST kosong (tanpa
   * token) dan menganggap URL gagal bila balasannya bukan 2xx. Karena itu
   * permintaan **ping** SELALU dijawab 200 — tidak ada data yang ditulis — dengan
   * `peringatan` yang jujur bila ada yang belum beres (secret kosong, token tidak
   * cocok, integrasi nonaktif, atau IP belum di whitelist). Mutasi sungguhan tetap
   * wajib lolos semua pemeriksaan di bawah.
   */
  if (ping) {
    const peringatan = [];
    if (!Number(akun.status)) peringatan.push(`Integrasi ${akun.nama} sedang NONAKTIF — aktifkan agar mutasi diproses.`);
    if (!secret) {
      peringatan.push('Token Secret Webhook belum diisi — isi di Integrasi → Mutasi Bank (tombol Edit) '
        + 'lalu salin ke kolom “Secret Token” di dashboard vendor.');
    } else if (tokenDikirim && String(tokenDikirim) !== String(secret)) {
      peringatan.push('Token yang dikirim tidak cocok dengan Token Secret Webhook aplikasi.');
    } else if (!tokenDikirim) {
      peringatan.push('Pemeriksaan URL tidak menyertakan token. Mutasi sungguhan wajib menyertakan '
        + 'Secret Token (kolom “Secret Token” di dashboard vendor atau ?token=<secret> pada URL).');
    }
    if (!ip.ok) peringatan.push(`${ip.alasan} Mutasi TIDAK akan diproses sampai IP vendor diizinkan.`);
    mutasi.tandaiPesan(akun.id, `Pemeriksaan URL webhook (ping) diterima${peringatan.length ? ' — ' + peringatan[0] : ''}`);
    util.logIntegrasi(akun.vendor, 'webhook mutasi', 'ok',
      `ping pemeriksaan URL (${peringatan.length ? peringatan.join(' | ') : 'semua siap'})`.slice(0, 400), akun.webhook_key, 0);
    return res.status(200).json({
      ok: true,
      ping: true,
      pesan: peringatan.length ? 'Endpoint webhook aktif (ada pengaturan yang perlu dilengkapi).' : 'Endpoint webhook aktif.',
      integrasi: { nama: akun.nama, vendor: akun.vendor, key: akun.webhook_key },
      secret_terisi: !!secret,
      ip: ip.ip,
      peringatan: peringatan.length ? peringatan : undefined
    });
  }

  /* ------------------------------------------- mutasi sungguhan (wajib lengkap) */
  if (!Number(akun.status)) {
    util.logIntegrasi(akun.vendor, 'webhook mutasi', 'gagal', `Integrasi ${akun.nama} nonaktif`, akun.webhook_key, 0);
    return res.status(403).json({ ok: false, message: `Integrasi ${akun.nama} sedang nonaktif.` });
  }

  const pakaiKunciUrl = !!kunciUrl;
  if (!secret && !pakaiKunciUrl) {
    util.logIntegrasi(akun.vendor, 'webhook mutasi', 'gagal',
      'Token Secret Webhook belum diisi — URL /mutation/webhook ditolak', akun.webhook_key, 0);
    mutasi.tandaiPesan(akun.id, 'Webhook ditolak — Token Secret Webhook belum diisi');
    return res.status(401).json({
      ok: false,
      message: 'Token Secret Webhook belum diisi pada integrasi ini.',
      bantuan: 'Isi Token Secret Webhook di Integrasi → Mutasi Bank (tombol Edit), '
        + 'lalu salin nilai yang sama ke kolom “Secret Token” di dashboard vendor.'
    });
  }

  if (secret && String(tokenDikirim) !== String(secret)) {
    util.logIntegrasi(akun.vendor, 'webhook mutasi', 'gagal',
      `Token webhook tidak valid (token diterima: ${tokenDikirim ? 'ada, tidak cocok' : 'tidak ada'})`, akun.webhook_key, 0);
    mutasi.tandaiPesan(akun.id, `Webhook ditolak — Token Secret ${tokenDikirim ? 'tidak cocok' : 'tidak dikirim'}`);
    return res.status(401).json({
      ok: false,
      message: 'Token webhook tidak valid.',
      bantuan: 'Isi kolom “Secret Token” di dashboard vendor dengan Token Secret Webhook dari aplikasi, '
        + 'atau tambahkan ?token=<token-secret> pada URL.'
    });
  }

  if (!ip.ok) {
    const h = mutasi.ringkasHeaderIp(req);
    const rantai = `xff=[${h.xff}] cf=[${h.cf}] real=[${h.real}] socket=[${h.socket}]`;
    util.logIntegrasi(akun.vendor, 'webhook mutasi', 'gagal', `${ip.alasan} · ${rantai}`, akun.webhook_key, 0);
    mutasi.tandaiPesan(akun.id, `Webhook ditolak — ${ip.alasan}`);
    return res.status(403).json({ ok: false, message: ip.alasan, ip: ip.ip, rantai: h });
  }

  const out = await mutasi.proses({ akun, baris: daftarBaris(req.body) });
  res.json({ ok: true, masuk: out.dicatat, dilewati: out.dilewati, tagihan: out.tagihan, ganda: out.ganda, pesan: out.message });
}

/** URL kompatibilitas: `POST /webhook` (dipakai banyak akun Moota). */
r.post('/webhook', (req, res, next) => Promise.resolve(handlerMutasi(req, res)).catch(next));
/** URL lama: `POST /webhook/moota`. */
r.post('/webhook/moota', (req, res, next) => Promise.resolve(handlerMutasi(req, res, { moota: true })).catch(next));
/**
 * URL webhook yang diminta pemilik aplikasi (dipakai di dashboard vendor):
 *   POST /mutation/webhook          ← dipasang di dashboard Moota/MutasiBank/Mesin Otomatis
 *   POST /mutation/webhook/<key>    ← opsional, untuk beberapa integrasi sekaligus
 * Keduanya memakai handler yang sama dengan /webhook/mutasi/<key>.
 */
r.post('/mutation/webhook', (req, res, next) => Promise.resolve(handlerMutasi(req, res)).catch(next));
r.post('/mutation/webhook/:key', (req, res, next) => Promise.resolve(handlerMutasi(req, res)).catch(next));

/** URL per integrasi (kompatibilitas): `POST /webhook/mutasi/<webhook_key>`. */
r.post('/webhook/mutasi/:key', (req, res, next) => Promise.resolve(handlerMutasi(req, res)).catch(next));

/** GET pada URL webhook: jelaskan cara pakai (tidak memproses apa pun). */
r.get(['/webhook', '/webhook/moota', '/webhook/mutasi/:key', '/mutation/webhook', '/mutation/webhook/:key'], (req, res) => {
  const akun = req.params.key ? mutasi.akunByKey(req.params.key) : mutasi.akunAktif('moota');
  res.json({
    ok: true,
    metode: 'POST',
    pesan: 'Endpoint webhook mutasi aktif. Vendor mengirim data dengan metode POST (JSON).',
    integrasi: akun ? { nama: akun.nama, vendor: akun.vendor, key: akun.webhook_key } : null
  });
});

r.get('/webhook/payment/:provider', (req, res) => {
  res.json({ ok: true, message: 'Endpoint webhook aktif. Gunakan metode POST dari payment gateway.' });
});

module.exports = r;

// Uji integrasi **Winpay — API SNAP** (BI SNAP) secara nyata, memakai server
// Winpay TIRUAN yang MEMVERIFIKASI signature RSA-SHA256 seperti dokumentasi:
//
//   stringToSign = METHOD:PATH:LowercaseHex(SHA256(minify(body))):X-TIMESTAMP
//   signature    = base64(RSA-SHA256(private_key_merchant, stringToSign))
//
// Yang diuji:
//  1) Halaman Payment Gateway: tab/kartu “Kredensial Winpay SNAP” menampilkan
//     Client ID (X-PARTNER-ID), URL Callback, RSA Public Key merchant (hasil
//     turunan private key) & status Public Key Winpay.
//  2) Simpan gateway Winpay (mode sandbox) dari form admin.
//  3) Tes koneksi: signature diverifikasi server Winpay → sukses; private key
//     salah / client id salah → pesan jujur (401/404), bukan “berhasil” palsu.
//  4) Buat QRIS dari halaman invoice publik → header SNAP lengkap
//     (X-TIMESTAMP, X-SIGNATURE, X-PARTNER-ID, X-EXTERNAL-ID, CHANNEL-ID),
//     signature VALID, nominal & validityPeriod benar → pelanggan diarahkan ke qrUrl.
//  5) Callback tanpa public key: status diverifikasi ke API (qr-mpm-query) →
//     tagihan lunas + kas + log. Payload palsu (API bilang belum dibayar) → 401.
//  6) Callback dengan public key Winpay: X-SIGNATURE diverifikasi (cara
//     'signature+api').
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8222';
const DATA_DIR = process.env.BC_DATA_DIR;
const WINPAY_PORT = Number(process.env.FAKE_WINPAY_PORT || 29901);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* --------------------------------------------------------- kunci RSA uji */
const pasangan = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});
const merchantPriv = pasangan.privateKey;
const merchantPub = pasangan.publicKey;
// Kunci milik "Winpay" untuk menandatangani callback.
const winpayKeys = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});

/* --------------------------------------------- server Winpay SNAP tiruan */
const PARTNER_ID = '7d65af2e-6641-4021-bd49-f18691940429';
const state = { panggilan: [], transaksi: new Map(), partnerId: PARTNER_ID, publikKey: merchantPub };

function sha256hex(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex').toLowerCase(); }

function mulaiWinpay() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const path = String(req.url || '').split('?')[0];
      const catat = { path, raw, headers: req.headers, waktu: new Date().toISOString() };
      state.panggilan.push(catat);

      // --- verifikasi signature seperti Winpay -------------------------
      const h = req.headers;
      const partner = String(h['x-partner-id'] || '');
      const tStamp = String(h['x-timestamp'] || '');
      const sig = String(h['x-signature'] || '');
      const ext = String(h['x-external-id'] || '');
      const channel = String(h['channel-id'] || '');
      const stringToSign = ['POST', path, sha256hex(raw || ''), tStamp].join(':');
      const valid = (() => {
        if (!sig) return false;
        try { return crypto.createVerify('RSA-SHA256').update(stringToSign).verify(state.publikKey, Buffer.from(sig, 'base64')); }
        catch (e) { return false; }
      })();
      catat.stringToSign = stringToSign;
      catat.signatureValid = valid;

      if (partner !== state.partnerId) return kirim(404, { responseCode: '4044716', responseMessage: 'Partner not found' });
      if (!valid) return kirim(401, { responseCode: '4014700', responseMessage: 'Invalid signature' });
      if (!tStamp || !ext || !channel) {
        return kirim(400, { responseCode: '4004702', responseMessage: `Invalid mandatory field ${!tStamp ? 'X-TIMESTAMP' : (!ext ? 'X-EXTERNAL-ID' : 'CHANNEL-ID')}` });
      }
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (e) { body = {}; }

      /* ---------------------------- QRIS create ---------------------------- */
      if (path === '/v1.0/qr/qr-mpm-generate') {
        if (!body.partnerReferenceNo || !body.amount || !body.amount.value) {
          return kirim(400, { responseCode: '4004702', responseMessage: 'Invalid mandatory field partnerReferenceNo' });
        }
        const ref = String(body.partnerReferenceNo);
        if (state.transaksi.has(ref)) {
          return kirim(409, { responseCode: '4094701', responseMessage: 'Duplicate partnerReferenceNo' });
        }
        const contractId = 'qr' + crypto.randomUUID();
        state.transaksi.set(ref, {
          ref, contractId, amount: Number(String(body.amount.value).replace(/[^\d.]/g, '')),
          expiredAt: body.validityPeriod, dibayar: false, isStatic: !!(body.additionalInfo && body.additionalInfo.isStatic)
        });
        return kirim(200, {
          responseCode: '2004700', responseMessage: 'Success', partnerReferenceNo: ref,
          qrContent: null,
          qrUrl: `http://127.0.0.1:${WINPAY_PORT}/qr/${contractId}.png`,
          terminalId: body.terminalId || '',
          additionalInfo: { contractId, expiredAt: body.validityPeriod, isStatic: false }
        });
      }

      /* ----------------------------- QRIS query ---------------------------- */
      if (path === '/v1.0/qr/qr-mpm-query') {
        const ref = String(body.originalPartnerReferenceNo || '');
        const t = state.transaksi.get(ref);
        if (!t) {
          return kirim(200, {
            responseCode: '2005100', responseMessage: 'Success', originalPartnerReferenceNo: ref,
            serviceCode: '47', latestTransactionStatus: '07', transactionStatusDesc: 'Not found'
          });
        }
        if (!t.dibayar) {
          return kirim(200, {
            responseCode: '2005100', responseMessage: 'Success', originalPartnerReferenceNo: ref,
            serviceCode: '47', latestTransactionStatus: '03', transactionStatusDesc: 'Pending',
            amount: { value: `${t.amount}.00`, currency: 'IDR' }
          });
        }
        return kirim(200, {
          responseCode: '2005100', responseMessage: 'Success', originalPartnerReferenceNo: ref,
          serviceCode: '47', latestTransactionStatus: '00', transactionStatusDesc: 'Success',
          paidTime: new Date().toISOString(),
          amount: { value: `${t.amount}.00`, currency: 'IDR' }, feeAmount: { value: '0.00', currency: 'IDR' },
          additionalInfo: { issuer: 'BCA', rrn: '123456789012', buyerReff: 'Uji' }
        });
      }

      return kirim(404, { responseCode: '4044700', responseMessage: `Path tidak dikenal: ${path}` });
    });
  });
  return new Promise((r) => server.listen(WINPAY_PORT, '127.0.0.1', () => r({ server, close: () => new Promise((x) => server.close(x)) })));
}

/* --------------------------------------------------------------- klien */
function client() {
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
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(data || {})) {
      if (Array.isArray(v)) v.forEach((x) => qs.append(k, String(x)));
      else qs.append(k, String(v));
    }
    return req(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: qs.toString() });
  };
  return { req, post, csrf };
}

const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const win = await mulaiWinpay();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  /* ------------------------------------------------------- 1) halaman */
  console.log('\n== 1) Halaman Payment Gateway: vendor & kartu Winpay ==');
  let r = await c.req('/admin/integrasi/payment');
  ok(r.status === 200, 'halaman payment gateway terbuka', String(r.status));
  ok(/option value="winpay"/.test(r.text), 'vendor Winpay (SNAP) tersedia di form');
  ok(/id="kartu-winpay"/.test(r.text), 'kartu “Kredensial Winpay SNAP” ada');
  ok(/Client ID \(X-PARTNER-ID\)/.test(teks(r.text)), 'label Client ID (X-PARTNER-ID) tampil');
  ok(/URL Callback/.test(teks(r.text)), 'URL callback tampil untuk ditempel di dashboard Winpay');
  ok(/docs\.winpay\.id/.test(r.text), 'tautan dokumentasi SNAP resmi ada');
  ok(/Belum ada gateway Winpay/.test(teks(r.text)), 'empty state Winpay jujur (belum ada gateway)');
  ok(/name="public_key"/.test(r.text), 'field Public Key Winpay ada di modal');
  ok(/data-untuk="winpay"/.test(r.text), 'blok field khusus Winpay ada');
  let tok = c.csrf(r.text);

  /* --------------------------------------------- 2) simpan gateway winpay */
  console.log('\n== 2) Simpan gateway Winpay (sandbox) ==');
  r = await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, vendor: 'winpay', mode: 'sandbox', api_key: PARTNER_ID,
    private_key: merchantPriv, public_key: '', merchant_code: '', bank: '',
    biaya_admin: '0', expired_hari: '1', status: '1', tipe: ['tagihan'], keterangan: 'uji winpay'
  });
  ok(/disimpan/.test(loc(r)), 'gateway Winpay disimpan', loc(r).slice(0, 140));
  const gw = db.prepare("SELECT * FROM payment_gateway WHERE vendor='winpay' ORDER BY id DESC LIMIT 1").get();
  ok(!!gw, 'baris payment_gateway vendor winpay dibuat');
  ok(gw && gw.api_key === PARTNER_ID, 'Client ID (X-PARTNER-ID) tersimpan');
  ok(gw && /BEGIN RSA PRIVATE KEY/.test(gw.private_key || ''), 'RSA private key tersimpan');
  ok(gw && gw.mode === 'sandbox', 'mode sandbox tersimpan');
  ok(String(gw.public_key || '') === '', 'public key Winpay masih kosong (opsional)');

  console.log('\n== RSA Public Key merchant ditampilkan untuk dashboard Winpay ==');
  r = await c.req('/admin/integrasi/payment');
  const d = r.text;
  ok(/RSA Public Key merchant/.test(teks(d)), 'label “RSA Public Key merchant” tampil');
  ok(new RegExp(PARTNER_ID).test(d), 'Client ID tampil (untuk disalin ke Winpay)');
  const blokPub = (d.match(/id="winpay-\d+-pub">([\s\S]*?)<\/textarea>/) || [])[1] || '';
  const pubTampil = blokPub.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  ok(/BEGIN PUBLIC KEY/.test(pubTampil), 'public key merchant (turunan private key) dirender', pubTampil.slice(0, 40));
  ok(pubTampil.replace(/\s+/g, '') === merchantPub.replace(/\s+/g, ''), 'public key turunan = public key asli pasangan private key');
  /* Isi kunci asli (bukan placeholder) tidak boleh muncul di HTML mana pun. */
  const sidikPriv = merchantPriv.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '').slice(20, 60);
  ok(!d.includes(sidikPriv), 'isi RSA private key TIDAK bocor ke HTML halaman');
  ok(!(d.match(/window\.PG_DAFTAR[\s\S]*?<\/script>/) || [''])[0].includes(sidikPriv),
    'isi private key juga tidak ada di window.PG_DAFTAR');
  ok(!/private_key_ada[^,]*:\s*true[^}]*private_key\s*:/.test(d), 'window.PG_DAFTAR tidak memuat nilai private key');
  ok(/data-salin-target="winpay-\d+-pub"/.test(d), 'tombol Salin public key ada');

  /* --------------------------------------------------- 3) tes koneksi */
  console.log('\n== 3) Tes koneksi ke API SNAP (signature diverifikasi server) ==');
  r = await c.req('/admin/integrasi/payment');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/payment/${gw.id}/tes`, { _csrf: tok });
  const pesanTes = loc(r);
  ok(/ok=|Terhubung|DITERIMA/i.test(pesanTes) || /ok=/.test(pesanTes), 'tes koneksi menjawab', pesanTes.slice(0, 200));
  const panggilanTes = state.panggilan.filter((x) => x.path === '/v1.0/qr/qr-mpm-query');
  ok(panggilanTes.length >= 1, 'tes koneksi benar-benar memanggil /v1.0/qr/qr-mpm-query', String(panggilanTes.length));
  const t0 = panggilanTes[panggilanTes.length - 1];
  ok(t0 && t0.signatureValid === true, 'signature tes koneksi VALID menurut server Winpay');
  ok(t0 && /^\+07:00$/.test(String(t0.headers['x-timestamp'] || '').slice(-6)), 'X-TIMESTAMP memakai offset +07:00',
    String(t0 && t0.headers['x-timestamp']));
  ok(t0 && String(t0.headers['x-partner-id']) === PARTNER_ID, 'X-PARTNER-ID = Client ID');
  ok(t0 && String(t0.headers['x-external-id'] || '').length >= 8, 'X-EXTERNAL-ID terkirim', String(t0 && t0.headers['x-external-id']));
  ok(t0 && String(t0.headers['channel-id']) === 'WEB', 'CHANNEL-ID = WEB', String(t0 && t0.headers['channel-id']));
  ok(/ok=/.test(pesanTes), 'tes koneksi dilaporkan SUKSES', pesanTes.slice(0, 220));
  const logTes = db.prepare("SELECT * FROM log_integrasi WHERE aksi LIKE 'tes integrasi%' ORDER BY id DESC LIMIT 1").get();
  ok(!!logTes && logTes.status === 'ok', 'hasil tes dicatat di log_integrasi', logTes && logTes.status);

  console.log('\n== Tes koneksi dengan private key salah → pesan jujur (bukan sukses) ==');
  const kunciLain = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' }
  }).privateKey;
  db.prepare("UPDATE payment_gateway SET private_key = ? WHERE id = ?").run(kunciLain, gw.id);
  r = await c.req('/admin/integrasi/payment');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/payment/${gw.id}/tes`, { _csrf: tok });
  ok(/err=/.test(loc(r)), 'private key salah → tes GAGAL', loc(r).slice(0, 120));
  ok(/Signature DITOLAK|Invalid signature|4014700/i.test(loc(r)), 'pesan menyebut signature ditolak',
    loc(r).slice(0, 240));
  db.prepare("UPDATE payment_gateway SET private_key = ? WHERE id = ?").run(merchantPriv, gw.id);

  console.log('\n== Tes koneksi dengan Client ID salah → 404 partner ==');
  db.prepare("UPDATE payment_gateway SET api_key = 'salah-partner-id' WHERE id = ?").run(gw.id);
  r = await c.req('/admin/integrasi/payment');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/payment/${gw.id}/tes`, { _csrf: tok });
  ok(/err=/.test(loc(r)) && /tidak dikenali|4044716|Partner/i.test(loc(r)), 'Client ID salah → pesan partner tidak dikenali',
    loc(r).slice(0, 240));
  db.prepare("UPDATE payment_gateway SET api_key = ? WHERE id = ?").run(PARTNER_ID, gw.id);

  /* ------------------------------- 4) buat QRIS dari invoice publik */
  console.log('\n== 4) Buat QRIS dari halaman invoice pelanggan ==');
  const now = new Date().toISOString();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, email, alamat, aktif, tanggal_daftar, created_at)
    VALUES ('WP-001','Pelanggan Winpay','081300000999','wp@contoh.id','Jl Uji 1',1,'2026-07-01',?)`).run(now).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, status, tarif, tanggal_aktif, jatuh_tempo)
    VALUES ('wp00001',?,'aktif',150000,'2026-07-01',10)`).run(pel).lastInsertRowid;
  const tagId = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, created_at)
    VALUES ('INV/WP/0001',?,?,?,150000,0,'belum','2026-07-10',?)`).run(pel, lay, '2026-07', now).lastInsertRowid;

  /* Nomor invoice mengandung “/” → harus di-encode, sama seperti tautan
     {linktagihan} pada pesan WhatsApp (encodeURIComponent). */
  const URL1 = '/invoice/' + encodeURIComponent('INV/WP/0001');
  r = await c.req(URL1);
  ok(r.status === 200 && /Bayar sekarang \(Winpay\)/.test(r.text), 'tombol bayar memakai Winpay (SNAP)',
    String(r.status));

  const sebelum = state.panggilan.length;
  r = await c.post(URL1 + '/bayar', {});
  const panggilanQris = state.panggilan.slice(sebelum);
  ok(r.status === 302, 'permintaan bayar dijawab redirect', String(r.status));
  const qCreate = panggilanQris.find((x) => x.path === '/v1.0/qr/qr-mpm-generate');
  ok(!!qCreate, 'API SNAP /v1.0/qr/qr-mpm-generate benar-benar dipanggil');
  ok(qCreate && qCreate.signatureValid === true, 'signature pembuatan QRIS VALID');
  const bodyQris = (() => { try { return JSON.parse(qCreate.raw); } catch (e) { return {}; } })();
  ok(String(bodyQris.partnerReferenceNo || '').replace(/[^\w-]/g, '') === 'INVWP0001',
    'partnerReferenceNo = nomor invoice tanpa karakter terlarang', bodyQris.partnerReferenceNo);
  ok(bodyQris.amount && bodyQris.amount.value === '150000.00', 'nominal dikirim sebagai string desimal 150000.00',
    JSON.stringify(bodyQris.amount));
  ok(bodyQris.amount && bodyQris.amount.currency === 'IDR', 'currency IDR');
  ok(bodyQris.additionalInfo && bodyQris.additionalInfo.isStatic === false, 'isStatic=false (QRIS dinamis)');
  ok(/\+\d{2}:\d{2}$/.test(String(bodyQris.validityPeriod || '')), 'validityPeriod ISO8601 dengan offset',
    String(bodyQris.validityPeriod));
  /* Perilaku baru: QRIS TIDAK melempar pelanggan ke halaman gambar Winpay —
     setelah dibuat, halaman invoice kembali dengan blok QRIS (gambar QR, nominal,
     masa berlaku, tombol cek status). */
  ok(/\/invoice\//.test(loc(r)) && /ok=/.test(loc(r)),
    'setelah QRIS dibuat pelanggan kembali ke halaman invoice (bukan situs vendor)', loc(r).slice(0, 90));
  const metaQ = (() => { try { return JSON.parse(db.prepare('SELECT pg_meta FROM tagihan WHERE id=?').get(tagId).pg_meta || '{}'); } catch (e) { return {}; } })();
  ok(metaQ.jenis === 'qris' && !!metaQ.contractId, 'jenis QRIS & contractId tersimpan di pg_meta',
    JSON.stringify({ jenis: metaQ.jenis, cid: !!metaQ.contractId }));
  ok(!!metaQ.qrUrl || !!metaQ.qrContent, 'URL/konten QR tersimpan untuk ditampilkan di invoice',
    String(metaQ.qrUrl || '').slice(0, 50));
  const halQ = await c.req(URL1);
  ok(/QRIS — scan untuk membayar/.test(halQ.text), 'invoice menampilkan blok QRIS');
  const tagSetelah = db.prepare('SELECT pg_provider, pg_ref FROM tagihan WHERE id=?').get(tagId);
  ok(tagSetelah.pg_provider === 'winpay', 'tagihan mencatat pg_provider = winpay', tagSetelah.pg_provider);
  ok(/^qr[0-9a-f-]{36}$/.test(String(tagSetelah.pg_ref || '')), 'pg_ref = contractId dari Winpay', String(tagSetelah.pg_ref));
  const logQris = db.prepare("SELECT * FROM log_integrasi WHERE aksi LIKE 'winpay qris%' ORDER BY id DESC LIMIT 1").get();
  ok(!!logQris && logQris.status === 'ok', 'pembuatan QRIS dicatat di log_integrasi');

  /* --------------------- 5) callback TANPA public key (verifikasi API) */
  console.log('\n== 5) Callback Winpay tanpa public key → status dicek ke API ==');
  // Vendor belum menandai dibayar → payload "sukses" palsu harus DITOLAK.
  r = await fetch(`${BASE}/webhook/payment/winpay`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      originalPartnerReferenceNo: 'INV/WP/0001', latestTransactionStatus: '00',
      additionalInfo: { contractId: tagSetelah.pg_ref }
    })
  });
  ok(r.status === 401, 'payload “sukses” palsu ditolak saat API bilang belum dibayar', String(r.status));
  let j = await r.json().catch(() => ({}));
  ok(j.ok === false, 'respons menandai gagal (tidak menipu)', JSON.stringify(j).slice(0, 140));
  ok(Number(db.prepare('SELECT dibayar FROM tagihan WHERE id=?').get(tagId).dibayar) === 0,
    'tagihan TIDAK dilunasi oleh payload palsu');

  // Tandai dibayar di sisi Winpay → callback yang sama harus melunasi tagihan.
  const trx = state.transaksi.get('INVWP0001');
  ok(!!trx, 'transaksi tercatat di server Winpay tiruan', String(state.transaksi.size));
  if (trx) trx.dibayar = true;
  r = await fetch(`${BASE}/webhook/payment/winpay`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      originalPartnerReferenceNo: 'INV/WP/0001', latestTransactionStatus: '00',
      amount: { value: '150000.00', currency: 'IDR' },
      additionalInfo: { contractId: tagSetelah.pg_ref }
    })
  });
  ok(r.status === 200, 'callback setelah dibayar dijawab 200', String(r.status));
  j = await r.json().catch(() => ({}));
  ok(j.ok === true, 'respons webhook ok', JSON.stringify(j).slice(0, 140));
  const tagLunas = db.prepare('SELECT * FROM tagihan WHERE id=?').get(tagId);
  ok(tagLunas.status === 'lunas', 'tagihan menjadi LUNAS', tagLunas.status);
  ok(Number(tagLunas.dibayar) === 150000, 'nominal dibayar 150000', String(tagLunas.dibayar));
  const kas = db.prepare("SELECT * FROM keuangan WHERE sumber='tagihan' AND ref_id=?").get(tagId);
  ok(!!kas && Number(kas.nominal) === 150000, 'kas masuk tercatat dari pembayaran Winpay', kas && String(kas.nominal));
  const logCb = db.prepare("SELECT * FROM log_integrasi WHERE aksi LIKE 'webhook winpay%' ORDER BY id DESC LIMIT 1").get();
  ok(!!logCb && logCb.status === 'ok', 'webhook winpay dicatat di log', logCb && logCb.status);
  ok(/api/.test(String(logCb && logCb.aksi)), 'log menyebut verifikasi lewat API', logCb && logCb.aksi);

  /* ------------------- 6) callback DENGAN public key Winpay (signature) */
  console.log('\n== 6) Callback dengan Public Key Winpay → signature diverifikasi ==');
  db.prepare("UPDATE payment_gateway SET public_key = ? WHERE id = ?").run(winpayKeys.publicKey, gw.id);
  // Tagihan kedua supaya bisa diuji ulang dari nol.
  const tag2 = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, created_at)
    VALUES ('INV/WP/0002',?,?,?,150000,0,'belum','2026-07-10',?)`).run(pel, lay, '2026-08', now).lastInsertRowid;
  const kontrak2 = 'qr11111111-2222-3333-4444-555555555555';
  db.prepare('UPDATE tagihan SET pg_provider=?, pg_ref=? WHERE id=?').run('winpay', kontrak2, tag2);
  state.transaksi.set('INVWP0002', { ref: 'INVWP0002', contractId: kontrak2, amount: 150000, dibayar: true, expiredAt: '' });

  const payload2 = {
    originalPartnerReferenceNo: 'INV/WP/0002', latestTransactionStatus: '00',
    amount: { value: '150000.00', currency: 'IDR' },
    additionalInfo: { contractId: kontrak2 }
  };
  const raw2 = JSON.stringify(payload2);
  const tStampCb = '2026-07-11T09:15:00+07:00';
  const pathCb = '/webhook/payment/winpay';
  const cbSign = (path, raw, t) => crypto.createSign('RSA-SHA256')
    .update([('POST'), path, sha256hex(raw), t].join(':'))
    .sign(winpayKeys.privateKey, 'base64');

  // 6a) signature tidak valid DAN transaksi belum dibayar menurut API → ditolak
  const tag5 = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, created_at)
    VALUES ('INV/WP/0005',?,?,?,90000,0,'belum','2026-07-10',?)`).run(pel, lay, '2026-11', now).lastInsertRowid;
  const kontrak5 = 'qr00000000-1111-2222-3333-444444444444';
  db.prepare('UPDATE tagihan SET pg_provider=?, pg_ref=? WHERE id=?').run('winpay', kontrak5, tag5);
  state.transaksi.set('INVWP0005', { ref: 'INVWP0005', contractId: kontrak5, amount: 90000, dibayar: false, expiredAt: '' });
  const payload5 = {
    originalPartnerReferenceNo: 'INV/WP/0005', latestTransactionStatus: '00',
    amount: { value: '90000.00', currency: 'IDR' }, additionalInfo: { contractId: kontrak5 }
  };
  const raw5 = JSON.stringify(payload5);
  r = await fetch(`${BASE}${pathCb}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-TIMESTAMP': tStampCb, 'X-SIGNATURE': 'AAAA' + 'A'.repeat(340) },
    body: raw5
  });
  ok(r.status === 401, 'signature salah + API bilang belum dibayar → 401', String(r.status));
  ok(Number(db.prepare('SELECT dibayar FROM tagihan WHERE id=?').get(tag5).dibayar) === 0,
    'tagihan tidak dilunasi oleh payload tanpa signature sah');
  /* Signature sah tetap TIDAK melunasi bila API menyatakan belum dibayar. */
  r = await fetch(`${BASE}${pathCb}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-TIMESTAMP': tStampCb, 'X-SIGNATURE': cbSign(pathCb, raw5, tStampCb) },
    body: raw5
  });
  ok(r.status === 401 && Number(db.prepare('SELECT dibayar FROM tagihan WHERE id=?').get(tag5).dibayar) === 0,
    'signature sah tapi API bilang belum dibayar → tetap 401 (sumber kebenaran API)', String(r.status));

  // 6b) signature valid untuk path apa adanya
  r = await fetch(`${BASE}${pathCb}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-TIMESTAMP': tStampCb, 'X-SIGNATURE': cbSign(pathCb, raw2, tStampCb) },
    body: raw2
  });
  ok(r.status === 200, 'callback dengan signature VALID diterima', String(r.status));
  const dopo = db.prepare('SELECT status, dibayar FROM tagihan WHERE id=?').get(tag2);
  ok(dopo.status === 'lunas' && Number(dopo.dibayar) === 150000, 'tagihan kedua LUNAS via callback bertanda tangan',
    `${dopo.status}/${dopo.dibayar}`);
  const logCb2 = db.prepare("SELECT * FROM log_integrasi WHERE aksi LIKE 'webhook winpay%' ORDER BY id DESC LIMIT 1").get();
  ok(/signature/.test(String(logCb2 && logCb2.aksi)), 'log menyebut verifikasi signature', logCb2 && logCb2.aksi);
  ok(/signature\+api/.test(String(logCb2 && logCb2.aksi)), 'verifikasi signature + API dipakai', logCb2 && logCb2.aksi);

  // 6c) signature valid untuk path + endpoint SNAP (format contoh dokumentasi)
  const tag3 = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, created_at)
    VALUES ('INV/WP/0003',?,?,?,120000,0,'belum','2026-07-10',?)`).run(pel, lay, '2026-09', now).lastInsertRowid;
  const kontrak3 = 'qr99999999-8888-7777-6666-555555555555';
  db.prepare('UPDATE tagihan SET pg_provider=?, pg_ref=? WHERE id=?').run('winpay', kontrak3, tag3);
  state.transaksi.set('INVWP0003', { ref: 'INVWP0003', contractId: kontrak3, amount: 120000, dibayar: true, expiredAt: '' });
  const payload3 = {
    originalPartnerReferenceNo: 'INV/WP/0003', latestTransactionStatus: '00',
    amount: { value: '120000.00', currency: 'IDR' }, additionalInfo: { contractId: kontrak3 }
  };
  const raw3 = JSON.stringify(payload3);
  r = await fetch(`${BASE}${pathCb}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'X-TIMESTAMP': tStampCb,
      'X-SIGNATURE': cbSign(`${pathCb}/v1.0/qr/qr-mpm-generate`, raw3, tStampCb)
    },
    body: raw3
  });
  ok(r.status === 200, 'signature dengan path + endpoint SNAP juga diterima', String(r.status));
  ok(db.prepare('SELECT status FROM tagihan WHERE id=?').get(tag3).status === 'lunas', 'tagihan ketiga lunas');

  /* -------------------------------------------------- 7) detail lain */
  console.log('\n== 7) Gateway nonaktif & tipe penggunaan ==');
  db.prepare("UPDATE payment_gateway SET status = 0 WHERE id = ?").run(gw.id);
  r = await c.req('/admin/integrasi/payment');
  tok = c.csrf(r.text);
  const tag4 = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, created_at)
    VALUES ('INV/WP/0004',?,?,?,100000,0,'belum','2026-07-10',?)`).run(pel, lay, '2026-10', now).lastInsertRowid;
  r = await c.post('/invoice/' + encodeURIComponent('INV/WP/0004') + '/bayar', {});
  ok(/tidak diaktifkan|nonaktif|Belum ada payment gateway aktif/i.test(loc(r)),
    'gateway nonaktif tidak dipakai untuk transaksi baru', loc(r).slice(0, 160));
  db.prepare("UPDATE payment_gateway SET status = 1 WHERE id = ?").run(gw.id);

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  await win.close();
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

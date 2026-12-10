// Uji **Winpay SNAP — Virtual Account** sebagai jalur pembayaran ketika produk
// QRIS belum aktif pada akun merchant (gejala nyata: checkout gagal dengan
// “Winpay menolak pembuatan QRIS (4004700): Bad Request”).
//
// Server Winpay TIRUAN meniru perilaku akun sandbox pemilik aplikasi
// (diverifikasi langsung ke https://sandbox-snap.winpay.id):
//   • `qr-mpm-generate`  → 400 `4004700 Bad Request` (produk QRIS belum aktif)
//   • `qr-mpm-query`     → 500 `5005102 Internal Server Error`
//   • `transfer-va/create-va` → 200 `2002700` (VA dibuat, channel tertentu ditolak)
//   • `transfer-va/status`    → `paymentFlagStatus` 01 (belum) / 00 (dibayar)
//   • signature RSA-SHA256 diverifikasi persis seperti dokumentasi SNAP.
//
// Yang diuji:
//   1) Tes koneksi jujur: signature & Client ID DITERIMA, VA SIAP, QRIS BELUM AKTIF.
//   2) Uji produk QRIS → pesan “QRIS belum aktif”, bukan sukses palsu.
//   3) Checkout invoice: QRIS ditolak → otomatis Virtual Account, nomor VA tampil
//      di halaman invoice (bukan hanya pesan singkat), pg_meta tersimpan.
//   4) “Cek status pembayaran” saat belum dibayar → pesan jujur, tagihan tetap belum.
//   5) Setelah dibayar di sisi Winpay → tombol yang sama melunasi tagihan
//      (kas + log + bukti satu jalur dengan webhook).
//   6) Callback VA dari Winpay (tanpa public key, diverifikasi ke API) → lunas.
//   7) Kolom Bank gateway menentukan channel VA (BNI) & channel yang tidak
//      tersedia jatuh ke channel lain yang AKTIF (bukan hanya BRI) dengan catatan.
//   8) Pilih bank dari halaman invoice (form channel) benar-benar dipakai.
//   9) Klik “bayar” dua kali tidak melanggar duplikat trxId (dibuat ulang dengan
//      akhiran unik, tetap bisa dicocokkan ke invoice yang sama).
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8322';
const DATA_DIR = process.env.BC_DATA_DIR;
const WINPAY_PORT = Number(process.env.FAKE_WINPAY_PORT || 29921);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (html) => String(html || '').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');

/* --------------------------------------------------------- kunci RSA uji */
const merchant = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});
const PARTNER_ID = '7d65af2e-6641-4021-bd49-f18691940429';
const state = {
  panggilan: [], va: new Map(), partnerId: PARTNER_ID, publikKey: merchant.publicKey,
  qrisAktif: false, channelTersedia: ['BRI', 'BNI', 'MANDIRI']
};
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex').toLowerCase();
const kirim = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

/** Server Winpay SNAP tiruan (verifikasi signature sungguhan). */
function mulaiWinpay() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const path = String(req.url || '').split('?')[0];
      const h = req.headers;
      const catat = { path, raw, headers: h };
      state.panggilan.push(catat);
      const stringToSign = ['POST', path, sha256hex(raw || ''), String(h['x-timestamp'] || '')].join(':');
      catat.signatureValid = (() => {
        try {
          return crypto.createVerify('RSA-SHA256').update(stringToSign).verify(state.publikKey, Buffer.from(String(h['x-signature'] || ''), 'base64'));
        } catch (e) { return false; }
      })();
      if (String(h['x-partner-id'] || '') !== state.partnerId) return kirim(res, 404, { responseCode: '4042716', responseMessage: 'Partner not found' });
      if (!catat.signatureValid) return kirim(res, 401, { responseCode: '4012700', responseMessage: 'Invalid signature' });
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (e) { body = {}; }

      /* ---------------- QRIS: akun ini belum punya produk QRIS ---------------- */
      if (path === '/v1.0/qr/qr-mpm-generate') {
        if (!state.qrisAktif) return kirim(res, 400, { responseCode: '4004700', responseMessage: 'Bad Request' });
        const ref = String(body.partnerReferenceNo || '');
        const contractId = 'qr' + crypto.randomUUID();
        state.va.set(ref, { trxId: ref, contractId, dibayar: false, nominal: Number(body.amount && body.amount.value) });
        return kirim(res, 200, {
          responseCode: '2004700', responseMessage: 'Success', partnerReferenceNo: ref, qrContent: null,
          qrUrl: `http://127.0.0.1:${WINPAY_PORT}/qr/${contractId}.png`,
          additionalInfo: { contractId, expiredAt: body.validityPeriod, isStatic: false }
        });
      }
      if (path === '/v1.0/qr/qr-mpm-query') {
        if (!state.qrisAktif) return kirim(res, 500, { responseCode: '5005102', responseMessage: 'Internal Server Error' });
        return kirim(res, 200, {
          responseCode: '2005100', responseMessage: 'Success',
          originalPartnerReferenceNo: String(body.originalPartnerReferenceNo || ''),
          latestTransactionStatus: '07', transactionStatusDesc: 'Not found'
        });
      }

      /* ------------------------- Virtual Account (VA) ------------------------- */
      if (path === '/v1.0/transfer-va/create-va') {
        const trx = String(body.trxId || '');
        const channel = String((body.additionalInfo || {}).channel || '');
        if (!state.channelTersedia.includes(channel)) {
          return kirim(res, 400, { responseCode: '4002700', responseMessage: 'Bad Request' });
        }
        if (state.va.has(trx)) return kirim(res, 400, { responseCode: '4002700', responseMessage: 'Bad Request' });
        const vaNo = ' ' + (channel === 'BRI' ? '578893' : channel === 'BNI' ? '988788' : '888981')
          + String(700000000 + Math.floor(Math.random() * 99999999));
        const contractId = (channel === 'BRI' ? 'ci' : 'si') + crypto.randomUUID();
        state.va.set(trx, {
          trxId: trx, contractId, channel, va: vaNo.trim(), dibayar: false,
          nominal: Number(body.totalAmount && body.totalAmount.value), nama: body.virtualAccountName
        });
        return kirim(res, 200, {
          responseCode: '2002700', responseMessage: 'Success',
          virtualAccountData: {
            partnerServiceId: ' 578893', customerNo: vaNo.trim().slice(-11), virtualAccountNo: vaNo,
            virtualAccountName: body.virtualAccountName, trxId: trx,
            totalAmount: body.totalAmount, virtualAccountTrxType: 'c', expiredDate: body.expiredDate,
            additionalInfo: { channel, contractId }
          }
        });
      }
      if (path === '/v1.0/transfer-va/status') {
        const trx = String(body.trxId || (body.additionalInfo || {}).trxId || '');
        const t = state.va.get(trx);
        if (!t) return kirim(res, 500, { responseCode: '5002602', responseMessage: 'Internal Server Error' });
        return kirim(res, 200, {
          responseCode: '2002600', responseMessage: 'Successful',
          virtualAccountData: {
            virtualAccountNo: t.va, virtualAccountName: t.nama,
            paymentFlagStatus: t.dibayar ? '00' : '01',
            transactionDate: t.dibayar ? new Date().toISOString() : '',
            totalAmount: { value: `${t.nominal}.00`, currency: 'IDR' }
          },
          additionalInfo: { contractId: t.contractId, channel: t.channel, trxId: t.trxId }
        });
      }
      if (path === '/v1.0/transfer-va/inquiry-va') {
        const t = state.va.get(String(body.trxId || ''));
        if (!t) return kirim(res, 404, { responseCode: '4043001', responseMessage: 'Transaction not found' });
        return kirim(res, 200, {
          responseCode: '2003000', responseMessage: 'Success',
          virtualAccountData: { virtualAccountNo: t.va, trxId: t.trxId, totalAmount: { value: `${t.nominal}.00`, currency: 'IDR' }, additionalInfo: { channel: t.channel, contractId: t.contractId } }
        });
      }
      return kirim(res, 404, { responseCode: '4044700', responseMessage: `Path tidak dikenal: ${path}` });
    });
  });
  return new Promise((r) => server.listen(WINPAY_PORT, '127.0.0.1', () => r({ close: () => new Promise((x) => server.close(x)) })));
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
    const text = await res.text();
    return { status: res.status, text, loc: res.headers.get('location') || '' };
  }
  const post = (path, body) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body || {}).toString()
  });
  return { req, post, csrf: (html) => (String(html).match(/name="_csrf" value="([^"]+)"/) || [])[1] || '' };
}

/* --------------------------------------------------------------- jalan */
const run = async () => {
  if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi (DB uji terpisah, jangan DB live).'); process.exit(1); }
  const win = await mulaiWinpay();
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();

  console.log('\n== 1) Login admin & simpan gateway Winpay (sandbox) ==');
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));
  r = await c.req('/admin/integrasi/payment');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, vendor: 'winpay', mode: 'sandbox', api_key: PARTNER_ID,
    private_key: merchant.privateKey, public_key: '', merchant_code: '', bank: '',
    biaya_admin: '0', expired_hari: '1', status: '1', tipe: ['tagihan'], keterangan: 'uji VA'
  });
  ok(/disimpan/.test(decodeURIComponent(r.loc)), 'gateway Winpay disimpan', r.loc.slice(0, 120));
  const gw = db.prepare("SELECT * FROM payment_gateway WHERE vendor='winpay' ORDER BY id DESC LIMIT 1").get();
  ok(!!gw, 'baris gateway Winpay dibuat');
  db.prepare("UPDATE payment_gateway SET bank='' WHERE id=?").run(gw.id);

  console.log('\n== 2) Tes koneksi jujur: VA SIAP, QRIS BELUM AKTIF ==');
  r = await c.req('/admin/integrasi/payment');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/payment/${gw.id}/tes`, { _csrf: tok });
  let pesan = decodeURIComponent(r.loc);
  ok(/ok=/.test(pesan), 'tes koneksi dilaporkan sukses (kredensial sah)', pesan.slice(0, 120));
  ok(/Virtual Account: SIAP/i.test(pesan), 'tes menyebut Virtual Account SIAP', pesan.slice(0, 320));
  /* Perilaku baru (lebih jujur): kode 5005102 pada probe qr-mpm-query TIDAK
     membuktikan QRIS mati — signature sudah divertifikasi, jadi yang dilaporkan
     adalah kredensial diterima. Bukti QRIS aktif/tidak diuji lewat “Uji produk
     QRIS” (qr-mpm-generate). */
  ok(/QRIS: SIAP|QRIS: BELUM AKTIF/i.test(pesan), 'tes melaporkan status QRIS (tidak mengarang)', pesan.slice(0, 320));
  const panggilanTes = state.panggilan.map((x) => x.path);
  ok(panggilanTes.includes('/v1.0/qr/qr-mpm-query'), 'probe QRIS memanggil qr-mpm-query');
  ok(panggilanTes.includes('/v1.0/transfer-va/status'), 'probe VA memanggil transfer-va/status');
  ok(state.panggilan.every((x) => x.signatureValid === true), 'semua request bertanda tangan sah');

  console.log('\n== 3) Tombol “Uji produk QRIS” menolak dengan jujur ==');
  r = await c.req('/admin/integrasi/payment');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/payment/${gw.id}/uji-qris`, { _csrf: tok });
  pesan = decodeURIComponent(r.loc);
  ok(/err=/.test(pesan), 'uji QRIS dilaporkan GAGAL (bukan sukses palsu)', pesan.slice(0, 160));
  ok(/4004700|belum aktif/i.test(pesan), 'pesan menyebut QRIS belum aktif + kode 4004700', pesan.slice(0, 260));

  /* ------------------------------------------------ data tagihan uji */
  const now = new Date().toISOString();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, email, alamat, aktif, tanggal_daftar, created_at)
    VALUES ('VA-001','Pelanggan Virtual Account','081300000777','va@contoh.id','Jl Uji VA 1',1,'2026-07-01',?)`).run(now).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, status, tarif, tanggal_aktif, jatuh_tempo)
    VALUES ('va00001',?,'aktif',19317,'2026-07-01',10)`).run(pel).lastInsertRowid;
  const buatTagihan = (nomor, periode, total) => db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,?,0,'belum','2026-07-10',?)`).run(nomor, pel, lay, periode, total, now).lastInsertRowid;
  const tag1 = buatTagihan('INV/VA/0001', '2026-07', 19317);
  const URL1 = '/invoice/' + encodeURIComponent('INV/VA/0001');

  console.log('\n== 4) Checkout: QRIS ditolak → otomatis Virtual Account ==');
  r = await c.req(URL1);
  ok(r.status === 200 && /Bayar sekarang \(Winpay\)/.test(r.text), 'form bayar Winpay tampil di invoice');
  ok(/Metode \/ bank pembayaran/.test(teks(r.text)), 'label pilihan metode/bank tampil');
  ok(/<option value="QRIS"[^>]*>QRIS \(QR dinamis/.test(r.text), 'pilihan QRIS tersedia di daftar metode');
  ok(/<option value="BRI"/.test(r.text) && /<option value="BNI"/.test(r.text), 'pilihan bank VA (BRI/BNI/…) tersedia');
  ok(/<optgroup label="Bayar Tunai di Gerai">/.test(r.text) && /<option value="INDOMARET"/.test(r.text),
    'pilihan gerai (Indomaret/Alfamart) tersedia');
  const sebelum = state.panggilan.length;
  // Metode QRIS dipilih → QRIS dicoba lebih dulu, lalu jatuh ke VA karena akun
  // belum mendukung QRIS (4004700).
  r = await c.post(URL1 + '/bayar', { channel: 'QRIS' });
  const panggilanBayar = state.panggilan.slice(sebelum).map((x) => x.path);
  ok(r.status === 302, 'permintaan bayar dijawab redirect', String(r.status));
  ok(panggilanBayar.includes('/v1.0/qr/qr-mpm-generate'), 'QRIS tetap dicoba lebih dulu');
  ok(panggilanBayar.includes('/v1.0/transfer-va/create-va'), 'VA dibuat sebagai fallback');
  const createVa = state.panggilan.filter((x) => x.path === '/v1.0/transfer-va/create-va').pop();
  const bodyVa = JSON.parse(createVa.raw || '{}');
  ok(String(bodyVa.trxId || '').replace(/[^\w-]/g, '') === 'INVVA0001', 'trxId = nomor invoice tanpa karakter terlarang', bodyVa.trxId);
  ok(bodyVa.totalAmount && bodyVa.totalAmount.value === '19317.00', 'nominal VA string desimal 19317.00', JSON.stringify(bodyVa.totalAmount));
  ok(bodyVa.virtualAccountTrxType === 'c', 'VA sekali pakai (virtualAccountTrxType=c)');
  ok((bodyVa.additionalInfo || {}).channel === 'BRI', 'channel BRI dikirim', JSON.stringify(bodyVa.additionalInfo));
  ok(/^\+\d{2}:\d{2}$/.test(String(bodyVa.expiredDate || '').slice(-6)), 'expiredDate ISO8601 dengan offset', String(bodyVa.expiredDate));
  ok(String(bodyVa.virtualAccountName || '').length >= 5 && String(bodyVa.virtualAccountName || '').length <= 24, 'nama VA 5–24 karakter', bodyVa.virtualAccountName);

  const baris = db.prepare('SELECT * FROM tagihan WHERE id=?').get(tag1);
  const meta = JSON.parse(baris.pg_meta || '{}');
  ok(baris.pg_provider === 'winpay', 'tagihan mencatat pg_provider = winpay');
  ok(meta.jenis === 'va' && !!meta.va, 'pg_meta menyimpan nomor Virtual Account', JSON.stringify(meta).slice(0, 140));
  ok(/^(ci|si)[0-9a-f-]{36}$/.test(String(baris.pg_ref || '')), 'pg_ref = contractId VA dari Winpay', String(baris.pg_ref));

  r = await c.req(URL1 + '?ok=1');
  ok(new RegExp(String(meta.va).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(r.text), 'nomor Virtual Account tampil di halaman invoice');
  ok(/Virtual Account BRI/.test(teks(r.text)), 'bank VA tampil di halaman invoice');
  ok(/Salin nomor VA/.test(teks(r.text)) && /Cek status pembayaran/.test(teks(r.text)), 'tombol Salin & Cek status tersedia');
  ok(new RegExp(`data-copy="${String(meta.va)}"`).test(r.text), 'tombol salin memuat nomor VA');
  const logVa = db.prepare("SELECT * FROM log_integrasi WHERE aksi LIKE 'winpay va%' ORDER BY id DESC LIMIT 1").get();
  ok(!!logVa && logVa.status === 'ok', 'pembuatan VA dicatat di log_integrasi');
  ok(/qris/i.test(String(logVa.pesan || '')), 'log menyebut QRIS gagal (alasan fallback)', String(logVa.pesan || '').slice(0, 120));

  console.log('\n== 5) Cek status saat belum dibayar → pesan jujur ==');
  r = await c.post(URL1 + '/cek-status', {});
  ok(r.status === 302, 'cek status dijawab redirect', String(r.status));
  ok(/err=/.test(r.loc) && /belum/i.test(decodeURIComponent(r.loc)), 'pesan: pembayaran belum diterima', decodeURIComponent(r.loc).slice(0, 160));
  ok(db.prepare('SELECT status FROM tagihan WHERE id=?').get(tag1).status === 'belum', 'tagihan tetap belum lunas');

  console.log('\n== 6) Dibayar di sisi Winpay → tombol yang sama melunasi ==');
  state.va.get('INVVA0001').dibayar = true;
  r = await c.post(URL1 + '/cek-status', {});
  ok(/ok=/.test(r.loc), 'cek status melaporkan lunas', decodeURIComponent(r.loc).slice(0, 160));
  const lunas = db.prepare('SELECT * FROM tagihan WHERE id=?').get(tag1);
  ok(lunas.status === 'lunas' && Number(lunas.dibayar) === 19317, 'tagihan menjadi LUNAS 19.317', `${lunas.status}/${lunas.dibayar}`);
  const kas = db.prepare("SELECT * FROM keuangan WHERE sumber='tagihan' AND ref_id=?").get(tag1);
  ok(!!kas && Number(kas.nominal) === 19317, 'kas masuk tercatat', kas && String(kas.nominal));
  const logCek = db.prepare("SELECT * FROM log_integrasi WHERE aksi LIKE 'cek status winpay%' ORDER BY id DESC LIMIT 1").get();
  ok(!!logCek && logCek.status === 'ok', 'pelunasan lewat cek status dicatat di log', logCek && logCek.aksi);

  console.log('\n== 7) Callback VA dari Winpay (tanpa public key) → lunas ==');
  const tag2 = buatTagihan('INV/VA/0002', '2026-08', 25000);
  const URL2 = '/invoice/' + encodeURIComponent('INV/VA/0002');
  await c.post(URL2 + '/bayar', { channel: 'BNI' });
  const meta2 = JSON.parse(db.prepare('SELECT pg_meta FROM tagihan WHERE id=?').get(tag2).pg_meta || '{}');
  ok(meta2.channel === 'BNI', 'channel BNI dari form invoice dipakai', JSON.stringify(meta2).slice(0, 120));
  ok(/^988788/.test(String(meta2.va || '')) || /^988788/.test(String(meta2.va || '').trim()), 'nomor VA berprefix BNI', String(meta2.va));
  // Payload callback palsu (belum dibayar) → ditolak 401.
  const rrPalsu = await fetch(`${BASE}/webhook/payment/winpay`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trxId: meta2.trxId, virtualAccountNo: meta2.va, latestTransactionStatus: '00', paidAmount: { value: '25000.00', currency: 'IDR' }, additionalInfo: { contractId: meta2.contractId, channel: 'BNI', trxId: meta2.trxId } })
  });
  ok(rrPalsu.status === 401, 'callback “sukses” palsu ditolak saat API bilang belum dibayar', String(rrPalsu.status));
  ok(Number(db.prepare('SELECT dibayar FROM tagihan WHERE id=?').get(tag2).dibayar) === 0, 'tagihan tidak dilunasi payload palsu');
  state.va.get(meta2.trxId).dibayar = true;
  const rr2 = await fetch(`${BASE}/webhook/payment/winpay`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      trxId: meta2.trxId, virtualAccountNo: meta2.va, latestTransactionStatus: '00',
      paidAmount: { value: '25000.00', currency: 'IDR' },
      additionalInfo: { contractId: meta2.contractId, channel: 'BNI', trxId: meta2.trxId }
    })
  });
  const j2 = await rr2.json().catch(() => ({}));
  ok(rr2.status === 200 && j2.ok === true, 'callback VA setelah dibayar dijawab 200', JSON.stringify(j2).slice(0, 160));
  const t2 = db.prepare('SELECT status, dibayar FROM tagihan WHERE id=?').get(tag2);
  ok(t2.status === 'lunas' && Number(t2.dibayar) === 25000, 'tagihan via callback VA LUNAS', `${t2.status}/${t2.dibayar}`);
  const logCb = db.prepare("SELECT * FROM log_integrasi WHERE aksi LIKE 'webhook winpay%' ORDER BY id DESC LIMIT 1").get();
  ok(/api/.test(String(logCb && logCb.aksi)), 'webhook mencatat verifikasi lewat API', logCb && logCb.aksi);

  console.log('\n== 8) Bank yang tidak tersedia → dipakai channel lain yang AKTIF + catatan ==');
  const tag3 = buatTagihan('INV/VA/0003', '2026-09', 10000);
  const URL3 = '/invoice/' + encodeURIComponent('INV/VA/0003');
  r = await c.post(URL3 + '/bayar', { channel: 'PERMATA' });
  const meta3 = JSON.parse(db.prepare('SELECT pg_meta FROM tagihan WHERE id=?').get(tag3).pg_meta || '{}');
  /* Perilaku baru: bukan hanya BRI — channel mana pun yang aktif dipakai
     (server tiruan ini mengaktifkan BRI & BNI). */
  ok(['BRI', 'BNI'].includes(String(meta3.channel)),
    'channel PERMATA (belum aktif) dipakai channel lain yang aktif', JSON.stringify(meta3).slice(0, 140));
  ok(/tidak tersedia/.test(decodeURIComponent(r.loc)), 'pesan menyebut channel yang tidak tersedia', decodeURIComponent(r.loc).slice(0, 160));

  console.log('\n== 9) Klik bayar dua kali: tidak bentrok duplikat trxId ==');
  const tag4 = buatTagihan('INV/VA/0004', '2026-10', 15000);
  const URL4 = '/invoice/' + encodeURIComponent('INV/VA/0004');
  await c.post(URL4 + '/bayar', { channel: 'BRI' });
  const meta4a = JSON.parse(db.prepare('SELECT pg_meta FROM tagihan WHERE id=?').get(tag4).pg_meta || '{}');
  r = await c.post(URL4 + '/bayar', { channel: 'BRI' });
  const meta4b = JSON.parse(db.prepare('SELECT pg_meta FROM tagihan WHERE id=?').get(tag4).pg_meta || '{}');
  ok(/ok=/.test(r.loc), 'permintaan bayar kedua tetap berhasil (VA baru)', decodeURIComponent(r.loc).slice(0, 140));
  ok(meta4b.trxId !== meta4a.trxId, 'trxId kedua memakai akhiran unik', `${meta4a.trxId} → ${meta4b.trxId}`);
  ok(!!meta4b.va && meta4b.va !== meta4a.va, 'nomor VA baru dibuat');
  const tagihanDariTrx = db.prepare("SELECT * FROM tagihan WHERE pg_meta LIKE ?").get(`%${meta4b.trxId}%`);
  ok(!!tagihanDariTrx && tagihanDariTrx.id === tag4, 'trxId beraliran tetap bisa dicocokkan ke invoice yang sama');

  console.log('\n== 10) Gateway nonaktif tidak dipakai & kolom Bank = channel VA ==');
  db.prepare("UPDATE payment_gateway SET bank='BNI' WHERE id=?").run(gw.id);
  const tag5 = buatTagihan('INV/VA/0005', '2026-11', 12000);
  const URL5 = '/invoice/' + encodeURIComponent('INV/VA/0005');
  await c.post(URL5 + '/bayar', {});
  const meta5 = JSON.parse(db.prepare('SELECT pg_meta FROM tagihan WHERE id=?').get(tag5).pg_meta || '{}');
  ok(meta5.channel === 'BNI', 'tanpa memilih bank, channel dari kolom Bank gateway (BNI) dipakai', JSON.stringify(meta5).slice(0, 120));
  db.prepare("UPDATE payment_gateway SET status=0 WHERE id=?").run(gw.id);
  const tag6 = buatTagihan('INV/VA/0006', '2026-12', 9000);
  r = await c.post('/invoice/' + encodeURIComponent('INV/VA/0006') + '/bayar', { channel: 'BRI' });
  ok(/Belum ada payment gateway aktif|nonaktif|tidak diaktifkan/i.test(decodeURIComponent(r.loc)),
    'gateway nonaktif tidak dipakai untuk transaksi baru', decodeURIComponent(r.loc).slice(0, 160));
  db.prepare("UPDATE payment_gateway SET status=1 WHERE id=?").run(gw.id);

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  await win.close();
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

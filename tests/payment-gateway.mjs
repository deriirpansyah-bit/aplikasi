// Uji Integrasi → Payment Gateway (daftar gateway + modal “Edit Payment Gateway”).
//
// Server vendor DITIRU dengan kontrak resmi, dan aplikasi dijalankan dengan
// PG_XENDIT_BASE / PG_MIDTRANS_BASE / PG_TRIPAY_BASE diarahkan ke server tiruan
// (override lewat env, bukan lewat formulir) sehingga alur transaksi & webhook
// benar-benar dieksekusi:
//   Xendit   GET /v2/invoices?limit=1 · POST /v2/invoices · GET /v2/invoices/{id}
//   Midtrans GET /v2/{order}/status
//   Tripay   POST /transaction/create
//
// Yang diperiksa:
//  1. halaman: status aktif/nonaktif, Daftar Payment Gateway + referral, tabel lengkap
//  2. tambah/edit/hapus gateway; API key TIDAK pernah dikirim ke browser
//  3. tes integrasi: key benar → sukses, key salah → pesan jujur 401
//  4. Expired & Callback URL benar-benar dipakai saat membuat invoice
//  5. tipe penggunaan: tanpa “Bayar Tagihan” → transaksi tagihan ditolak
//  6. status nonaktif → gateway tidak dipakai; tombol global Aktif/Nonaktifkan
//  7. webhook Xendit: callback token cocok/tidak, verifikasi ke API saat token
//     dikosongkan, payload palsu TIDAK boleh melunasi tagihan
//
// Jalankan dengan DB BERSIH di luar folder app:
//   BC_DATA_DIR=/…/.tpgt PG_XENDIT_BASE=http://127.0.0.1:29021 \
//     TEST_BASE=http://127.0.0.1:6530 node tests/payment-gateway.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6530';
const DATA_DIR = process.env.BC_DATA_DIR;
const VENDOR_PORT = Number(process.env.FAKE_PG_PORT || 29021);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- server vendor tiruan */
function mulaiVendor() {
  const state = {
    apiKey: 'xnd_production_UJI123',
    midtransKey: 'SB-Mid-server-UJI',
    tripayKey: 'DEV-uji-tripay',
    invoice: null,
    statusInvoice: 'PENDING',
    panggilan: []
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const auth = String(req.headers.authorization || '');
      const token = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString().replace(/:$/, '') : '';
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      state.panggilan.push({ method: req.method, url: req.url, body });

      if (req.url.startsWith('/v2/invoices')) {
        if (token !== state.apiKey) return kirim(401, { error_code: 'INVALID_API_KEY', message: 'API key is not valid' });
        const idPath = /^\/v2\/invoices\/([^?]+)/.exec(req.url);
        if (req.method === 'GET' && idPath) {
          const id = decodeURIComponent(idPath[1]);
          if (!state.invoice || state.invoice.id !== id) return kirim(404, { error_code: 'DATA_NOT_FOUND', message: 'Invoice not found' });
          return kirim(200, { ...state.invoice, status: state.statusInvoice });
        }
        if (req.method === 'GET') return kirim(200, state.invoice ? [state.invoice] : []);
        state.invoice = {
          id: 'inv_' + Date.now(),
          external_id: body.external_id,
          amount: body.amount,
          invoice_duration: body.invoice_duration,
          success_redirect_url: body.success_redirect_url,
          status: 'PENDING',
          invoice_url: `http://127.0.0.1:${VENDOR_PORT}/checkout/${body.external_id}`
        };
        state.statusInvoice = 'PENDING';
        return kirim(200, state.invoice);
      }

      if (/^\/v2\/[^/]+\/status/.test(req.url)) {
        if (token !== state.midtransKey) return kirim(401, { status_code: '401', status_message: 'Access denied' });
        return kirim(404, { status_code: '404', status_message: "Transaction doesn't exist." });
      }

      if (/transaction\/create$/.test(req.url)) {
        if (auth !== 'Bearer ' + state.tripayKey) return kirim(401, { success: false, message: 'Invalid API Key' });
        state.invoice = {
          id: 'tr_' + Date.now(), external_id: body.merchant_ref, amount: body.amount,
          callback_url: body.callback_url, expired_time: body.expired_time
        };
        return kirim(200, {
          success: true,
          data: { checkout_url: `http://127.0.0.1:${VENDOR_PORT}/tripay/${body.merchant_ref}`, reference: state.invoice.id, qr_string: 'qr-uji' }
        });
      }
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

/* ----------------------------------------------------------------- client */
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
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

const run = async () => {
  const vendor = await mulaiVendor();
  const c = client();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const hariIni = new Date().toISOString().slice(0, 10);
  const periode = hariIni.slice(0, 7);
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== 1) Halaman Payment Gateway (struktur seperti gambar) ==');
  let r = await c.req('/admin/integrasi/payment');
  ok(r.status === 200, 'halaman /admin/integrasi/payment 200');
  const wajib = ['Daftar Payment Gateway', 'Kode referral Xendit', 'Daftar Tripay', 'Daftar Xendit',
    'Salin Referral Xendit', 'Tambah Gateway', 'Info Callback &amp; IP Server',
    'Biaya Admin', 'Expired', 'Callback URL', 'Merchant Code', 'Bank', 'Status', 'Aksi',
    'modal-gateway', 'modal-callback', 'payment-gateway.js', 'Tipe Penggunaan',
    'Bayar Tagihan / Invoice'];
  for (const t of wajib) ok(r.text.includes(t), `teks "${t}" ada`);
  ok(/data-edit-gateway="\d+"/.test(r.text), 'tombol Edit per baris ada');
  ok(/data-toggle-secret="f-api_key"/.test(r.text), 'tombol tampilkan/sembunyikan API key ada');
  ok(/name="tipe"/.test(r.text), 'checkbox tipe penggunaan ada');

  console.log('\n== 2) Migrasi setting lama → baris gateway ==');
  const migrasi = db.prepare('SELECT * FROM payment_gateway ORDER BY id').all();
  ok(migrasi.length >= 1, 'tabel payment_gateway terisi otomatis', String(migrasi.length));
  ok(/Migrated|Dibuat otomatis/i.test(migrasi[0].keterangan), 'keterangan asal data terisi', migrasi[0].keterangan);

  console.log('\n== 3) Tambah gateway Xendit (API key tidak bocor ke browser) ==');
  let tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, vendor: 'xendit', mode: 'production', api_key: vendor.state.apiKey,
    callback_token: '', biaya_admin: '5000', expired_hari: '30', status: '1',
    callback_url: '', keterangan: 'Gateway Xendit uji', tipe: ['tagihan']
  });
  ok(r.status === 302 && /disimpan/i.test(loc(r)), 'gateway Xendit tersimpan', loc(r).slice(0, 130));
  const xendit = db.prepare("SELECT * FROM payment_gateway WHERE vendor='xendit' ORDER BY id DESC LIMIT 1").get();
  ok(!!xendit && xendit.api_key === vendor.state.apiKey, 'API key tersimpan di DB');
  // Expired dalam HARI: expired_hari = 30 & expired_jam = 30*24 (kompatibilitas).
  ok(xendit.biaya_admin === 5000 && xendit.expired_hari === 30 && xendit.expired_jam === 720,
    'Biaya Admin & Expired (hari) tersimpan', `${xendit.biaya_admin}/${xendit.expired_hari} hari`);
  ok(xendit.tipe === 'tagihan', 'tipe penggunaan tersimpan', xendit.tipe);

  r = await c.req('/admin/integrasi/payment');
  ok(!r.text.includes(vendor.state.apiKey), 'API key TIDAK dikirim ke browser');
  ok(/"api_key_ada":true/.test(r.text.replace(/\s+/g, '')), 'daftar hanya menandai “api key ada” (tanpa nilai key)');
  ok(new RegExp(`data-edit-gateway="${xendit.id}"`).test(r.text), 'baris gateway tampil di tabel');
  ok(/Rp\s*5\.000/.test(r.text), 'biaya admin tampil Rp 5.000');
  ok(/30 hari/.test(r.text), 'expired tampil 30 hari');

  console.log('\n== 4) Tes integrasi ke API vendor (server uji) ==');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/payment/${xendit.id}/tes`, { _csrf: tok });
  let pesanTes = loc(r);
  ok(r.status === 302, 'tes dijalankan');
  ok(/Terhubung ke Xendit/.test(pesanTes), 'tes sukses melaporkan koneksi', pesanTes.slice(0, 160));
  ok(/API Key diterima/.test(pesanTes), 'API key diterima vendor');
  ok(/Callback Token kosong/.test(pesanTes), 'tes menjelaskan verifikasi webhook tanpa token', pesanTes.slice(0, 210));

  tok = c.csrf((await c.req('/admin/integrasi/payment')).text);
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, id: String(xendit.id), vendor: 'xendit', mode: 'production', api_key: 'xnd_production_SALAH',
    biaya_admin: '5000', expired_hari: '30', status: '1', keterangan: 'Gateway Xendit uji', tipe: ['tagihan']
  });
  r = await c.post(`/admin/integrasi/payment/${xendit.id}/tes`, { _csrf: tok });
  ok(/API Key ditolak Xendit \(401\)/.test(loc(r)), 'API key salah dilaporkan apa adanya', loc(r).slice(0, 140));

  // Midtrans: key benar → 404 "Transaction doesn't exist" = kredensial diterima
  tok = c.csrf((await c.req('/admin/integrasi/payment')).text);
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, vendor: 'midtrans', mode: 'sandbox', api_key: vendor.state.midtransKey,
    biaya_admin: '0', expired_hari: '1', status: '1', keterangan: 'Midtrans uji', tipe: ['tagihan']
  });
  const midtrans = db.prepare("SELECT * FROM payment_gateway WHERE vendor='midtrans' ORDER BY id DESC LIMIT 1").get();
  r = await c.post(`/admin/integrasi/payment/${midtrans.id}/tes`, { _csrf: tok });
  ok(/Terhubung ke Midtrans sandbox/.test(loc(r)), 'tes Midtrans sandbox sukses', loc(r).slice(0, 150));

  console.log('\n== 5) Kembalikan gateway Xendit sebagai gateway aktif ==');
  tok = c.csrf((await c.req('/admin/integrasi/payment')).text);
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, id: String(xendit.id), vendor: 'xendit', mode: 'production', api_key: vendor.state.apiKey,
    biaya_admin: '5000', expired_hari: '30', status: '1', callback_url: '',
    keterangan: 'Gateway Xendit uji', tipe: ['tagihan']
  });
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, id: String(midtrans.id), vendor: 'midtrans', mode: 'sandbox', api_key: vendor.state.midtransKey,
    biaya_admin: '0', expired_hari: '1', status: '0', keterangan: 'Midtrans uji (nonaktif)', tipe: ['tagihan']
  });
  await c.post('/admin/integrasi/payment/aktif', { _csrf: tok, aktif: '1' });
  ok(/diaktifkan/.test(loc(await c.post('/admin/integrasi/payment/aktif', { _csrf: tok, aktif: '1' }))), 'payment gateway global aktif');
  ok(db.prepare("SELECT value FROM settings WHERE key='pg.aktif'").get().value === '1', 'setting pg.aktif = 1');

  console.log('\n== 6) Siapkan pelanggan + tagihan, lalu bayar lewat portal ==');
  let rr = await c.req('/admin/area');
  tok = c.csrf(rr.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;
  rr = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(rr.text);
  rr = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Budi PG', telepon: '6281200000301', alamat: 'Jl PG', area_id: String(areaId),
    tanggal_daftar: hariIni, aktif: '1', paket_id: '1', tarif: '200000', jatuh_tempo: '10',
    kode_unik_aktif: '0', mt_action: '', auto_isolir: '0', aksi_isolir: 'change-profile'
  });
  const pelId = Number((/\/pelanggan\/(\d+)/.exec(loc(rr)) || [])[1]);
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelId);
  const tokTagihan = c.csrf((await c.req('/admin/tagihan/baru')).text);
  await c.post('/admin/tagihan', { _csrf: tokTagihan, layanan_id: String(lay.id), periode, jumlah: '200000' });
  const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? ORDER BY id DESC LIMIT 1').get(lay.id);
  ok(!!tag && tag.total === 200000, 'tagihan uji Rp 200.000 dibuat');

  vendor.state.panggilan.length = 0;
  const bayar = await fetch(`${BASE}/invoice/${encodeURIComponent(tag.nomor)}/bayar`, { method: 'POST', redirect: 'manual' });
  ok(bayar.status === 302, 'tombol bayar online mengalihkan ke gateway', String(bayar.status));
  const invoiceUrl = bayar.headers.get('location') || '';
  ok(/checkout/.test(invoiceUrl), 'diarahkan ke invoice_url dari vendor', invoiceUrl.slice(0, 90));
  const buat = vendor.state.panggilan.find(p => p.method === 'POST' && p.url === '/v2/invoices');
  ok(!!buat, 'aplikasi memanggil POST /v2/invoices (kontrak Xendit)');
  ok(buat && buat.body.amount === 200000, 'nominal invoice = sisa tagihan', buat && String(buat.body.amount));
  ok(buat && Number(buat.body.invoice_duration) === 30 * 86400,
    'Expired (30 hari) dipakai sebagai invoice_duration', buat && String(buat.body.invoice_duration));
  ok(buat && /\/invoice\//.test(String(buat.body.success_redirect_url || '')), 'success_redirect_url memakai origin publik', buat && String(buat.body.success_redirect_url).slice(0, 80));

  console.log('\n== 7) Webhook Xendit tanpa Callback Token → verifikasi ke API ==');
  const webhook = (payload, headers = {}) => fetch(`${BASE}/webhook/payment/xendit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload)
  });

  // payload palsu: id tidak dikenal vendor → verifikasi API 404 → ditolak
  let w = await webhook({ external_id: tag.nomor, id: 'inv_palsu', status: 'PAID', paid_amount: 200000 });
  ok(w.status === 401, 'payload palsu (invoice tidak ada di vendor) DITOLAK', String(w.status));
  ok(db.prepare('SELECT status FROM tagihan WHERE id=?').get(tag.id).status === 'belum', 'tagihan belum lunas setelah payload palsu');

  // vendor masih PENDING → bukan lunas
  ok(!!(vendor.state.invoice && vendor.state.invoice.id), 'invoice vendor tercatat di server tiruan',
    JSON.stringify(vendor.state.invoice && vendor.state.invoice.id));
  const idVendor = vendor.state.invoice ? vendor.state.invoice.id : 'inv_tidak_ada';
  w = await webhook({ external_id: tag.nomor, id: idVendor, status: 'PAID', paid_amount: 200000 });
  let j = await w.json();
  // Verifikasi ke API menemukan status PENDING → permintaan ditolak (bukan dilunasi).
  ok(j.ok === false && /belum dibayar/i.test(String(j.message || '')),
    'vendor PENDING → webhook tidak dilunasi paralel dengan status vendor', JSON.stringify(j).slice(0, 130));
  ok(db.prepare('SELECT status FROM tagihan WHERE id=?').get(tag.id).status === 'belum', 'tagihan tetap belum lunas');

  // vendor PAID → lunas
  vendor.state.statusInvoice = 'PAID';
  w = await webhook({ external_id: tag.nomor, id: vendor.state.invoice.id, status: 'PAID', paid_amount: 200000 });
  j = await w.json();
  ok(w.status === 200 && j.ok === true, 'webhook diverifikasi API → pembayaran dicatat', JSON.stringify(j).slice(0, 120));
  ok(db.prepare('SELECT status FROM tagihan WHERE id=?').get(tag.id).status === 'lunas', 'tagihan menjadi LUNAS lewat verifikasi API');
  const logApi = db.prepare("SELECT * FROM log_integrasi WHERE layanan='payment' AND pesan LIKE '%api%' ORDER BY id DESC LIMIT 1").get();
  ok(!!logApi, 'log integrasi mencatat verifikasi API', logApi ? String(logApi.aksi) : '-');

  console.log('\n== 8) Webhook Xendit dengan Callback Token ==');
  // tagihan kedua
  const periode2 = '2031-07';
  db.prepare('DELETE FROM tagihan WHERE layanan_id=? AND periode=?').run(lay.id, periode2);
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon, denda,
      total, dibayar, jatuh_tempo, status, created_at) VALUES (?,?,?,?,?,0,0,0,0,?,0,?,'belum',?)`)
    .run('INV-PG-2', pelId, lay.id, periode2, 150000, 150000, hariIni, new Date().toISOString());
  tok = c.csrf((await c.req('/admin/integrasi/payment')).text);
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, id: String(xendit.id), vendor: 'xendit', mode: 'production', api_key: vendor.state.apiKey,
    callback_token: 'CB-RAHASIA', biaya_admin: '5000', expired_hari: '30', status: '1',
    keterangan: 'Xendit + token', tipe: ['tagihan']
  });
  ok(db.prepare('SELECT callback_token FROM payment_gateway WHERE id=?').get(xendit.id).callback_token === 'CB-RAHASIA', 'callback token tersimpan');

  w = await webhook({ external_id: 'INV-PG-2', id: 'inv_x', status: 'PAID', paid_amount: 150000 });
  ok(w.status === 401, 'tanpa header token → 401', String(w.status));
  w = await webhook({ external_id: 'INV-PG-2', id: 'inv_x', status: 'PAID', paid_amount: 150000 }, { 'x-callback-token': 'SALAH' });
  ok(w.status === 401, 'token salah → 401', String(w.status));
  ok(db.prepare("SELECT status FROM tagihan WHERE nomor='INV-PG-2'").get().status === 'belum', 'tagihan belum lunas saat token salah');

  w = await webhook({ external_id: 'INV-PG-2', id: 'inv_x', status: 'PAID', paid_amount: 150000 }, { 'x-callback-token': 'CB-RAHASIA' });
  j = await w.json();
  ok(w.status === 200 && j.ok === true, 'token cocok → pembayaran dicatat', JSON.stringify(j).slice(0, 110));
  ok(db.prepare("SELECT status FROM tagihan WHERE nomor='INV-PG-2'").get().status === 'lunas', 'tagihan LUNAS dengan token cocok');

  console.log('\n== 9) Tipe penggunaan & status gateway benar-benar berpengaruh ==');
  tok = c.csrf((await c.req('/admin/integrasi/payment')).text);
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, id: String(xendit.id), vendor: 'xendit', mode: 'production', api_key: vendor.state.apiKey,
    callback_token: '', biaya_admin: '5000', expired_hari: '30', status: '1',
    keterangan: 'tanpa tagihan', tipe: ['topup']
  });
  // tagihan ketiga untuk uji gating
  const periode3 = '2031-08';
  db.prepare('DELETE FROM tagihan WHERE layanan_id=? AND periode=?').run(lay.id, periode3);
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon, denda,
      total, dibayar, jatuh_tempo, status, created_at) VALUES (?,?,?,?,?,0,0,0,0,?,0,?,'belum',?)`)
    .run('INV-PG-3', pelId, lay.id, periode3, 100000, 100000, hariIni, new Date().toISOString());
  let bayar3 = await fetch(`${BASE}/invoice/INV-PG-3/bayar`, { method: 'POST', redirect: 'manual' });
  let pesan3 = decodeURIComponent(bayar3.headers.get('location') || '');
  ok(/tidak diaktifkan untuk/i.test(pesan3), 'gateway tanpa tipe “tagihan” menolak pembayaran tagihan', pesan3.slice(-160));

  tok = c.csrf((await c.req('/admin/integrasi/payment')).text);
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, id: String(xendit.id), vendor: 'xendit', mode: 'production', api_key: vendor.state.apiKey,
    callback_token: '', biaya_admin: '5000', expired_hari: '30', status: '0',
    keterangan: 'nonaktif', tipe: ['tagihan']
  });
  ok(db.prepare('SELECT status FROM payment_gateway WHERE id=?').get(xendit.id).status === 0, 'gateway dinonaktifkan');
  bayar3 = await fetch(`${BASE}/invoice/INV-PG-3/bayar`, { method: 'POST', redirect: 'manual' });
  pesan3 = decodeURIComponent(bayar3.headers.get('location') || '');
  ok(/Kredensial .* belum diisi|nonaktif|Belum ada payment gateway/i.test(pesan3),
    'tidak ada gateway aktif → pembayaran online ditolak dengan alasan', pesan3.slice(-160));

  // kembalikan aktif
  tok = c.csrf((await c.req('/admin/integrasi/payment')).text);
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, id: String(xendit.id), vendor: 'xendit', mode: 'production', api_key: vendor.state.apiKey,
    callback_token: '', biaya_admin: '5000', expired_hari: '30', status: '1',
    keterangan: 'Gateway Xendit uji', tipe: ['tagihan']
  });

  console.log('\n== 10) Kode referral & Info Callback ==');
  r = await c.post('/admin/integrasi/payment/referral', { _csrf: tok, referral_xendit: '99887766', referral_tripay: 'TP-1' });
  ok(/disimpan/i.test(loc(r)), 'kode referral disimpan');
  r = await c.req('/admin/integrasi/payment');
  ok(/99887766/.test(r.text), 'kode referral Xendit tampil');
  ok(/TP-1/.test(r.text), 'kode referral Tripay tampil');
  ok(/modal-callback/.test(r.text), 'modal info callback ada');
  ok(/webhook\/payment\/xendit/.test(unesc(r.text)), 'URL callback Xendit ditampilkan');
  ok(/webhook\/payment\/midtrans/.test(unesc(r.text)), 'URL callback Midtrans ditampilkan');
  ok(/x-callback-token/.test(unesc(r.text)), 'cara verifikasi Xendit dijelaskan');
  ok(/IP keluar \(egress\)/.test(unesc(r.text)), 'keterangan IP server jujur (tidak mengarang angka)');

  console.log('\n== 11) Hapus gateway ==');
  const mid = db.prepare("SELECT * FROM payment_gateway WHERE vendor='midtrans' ORDER BY id DESC LIMIT 1").get();
  tok = c.csrf((await c.req('/admin/integrasi/payment')).text);
  r = await c.post(`/admin/integrasi/payment/${mid.id}/hapus`, { _csrf: tok });
  ok(/dihapus/i.test(loc(r)), 'gateway Midtrans dihapus', loc(r).slice(0, 120));
  ok(db.prepare("SELECT value FROM settings WHERE key='pg.aktif'").get().value === '1',
    'setting pg.aktif tetap mengikuti gateway aktif yang tersisa');
  ok(db.prepare('SELECT COUNT(*) c FROM payment_gateway WHERE id=?').get(mid.id).c === 0, 'baris hilang dari DB');
  r = await c.req('/admin/integrasi/payment');
  ok(!new RegExp(`data-edit-gateway="${mid.id}"`).test(r.text), 'baris tidak tampil lagi');

  await vendor.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

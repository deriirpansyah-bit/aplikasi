// Uji KONEKSI webhook Moota ↔ BillingNet.
//
// Latar belakang (kasus nyata dari dashboard Moota):
//   URL di Moota: https://internet.cisfo.co.id/webhook
//   Hasil “Check URL”: 404 Not Found + HTML <!doctype html> … (halaman 404 aplikasi)
// Penyebab: path yang dilayani adalah /webhook/mutasi/<kode>; /webhook saja tidak ada.
//
// Yang diperiksa:
//   1. Halaman Profil integrasi menampilkan URL yang benar (3 varian) + tombol salin
//   2. `POST /webhook` (URL yang terlanjur dipakai Moota) sekarang DILAYANI:
//      token dari query / header / body, salah token 401, kode salah 404
//   3. Ping “Check URL” dijawab 200 (tanpa menulis data)
//   4. Mutasi nyata tercatat dengan nominal benar
//   5. Pembatasan IP: ping tetap 200 + peringatan, mutasi nyata 403
//   6. Tombol “Uji URL webhook” benar-benar memanggil URL publik & melaporkan HTTP-nya
//
// Jalankan dengan DB BERSIH di luar folder app:
//   BC_DATA_DIR=/…/.twk TEST_BASE=http://127.0.0.1:6570 node tests/moota-webhook.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6570';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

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
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');

const kirim = (path, body, headers = {}) => fetch(BASE + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
});
const ambilJson = async (res) => { const t = await res.text(); try { return JSON.parse(t); } catch (e) { return { _teks: t }; } };

const run = async () => {
  const c = client();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const hariIni = new Date().toISOString().slice(0, 10);

  // Siapkan integrasi Moota dengan secret + tanpa pembatasan IP.
  let akun = db.prepare("SELECT * FROM integrasi_mutasi WHERE vendor='moota'").get();
  ok(!!akun, 'integrasi Moota otomatis dibuat');
  db.prepare("UPDATE integrasi_mutasi SET webhook_secret='SEC-MOOTA-UJI', batasi_ip=0, status=1, kirim_wa=0 WHERE id=?").run(akun.id);
  akun = db.prepare('SELECT * FROM integrasi_mutasi WHERE id=?').get(akun.id);
  const KEY = akun.webhook_key;
  const SECRET = akun.webhook_secret;

  console.log('\n== 1) Halaman Profil menampilkan URL yang BENAR ==');
  let r = await c.req(`/admin/integrasi/mutasi/${akun.id}/profil`);
  ok(r.status === 200, 'halaman Profil 200');
  const teks = unesc(r.text);
  // URL utama sekarang /mutation/webhook (permintaan terbaru pemilik aplikasi);
  // bentuk /webhook/mutasi/<kode> tetap tersedia sebagai alternatif.
  ok(teks.includes(`/mutation/webhook?token=${SECRET}`), 'URL /mutation/webhook + Secret Token tampil',
    `/mutation/webhook?token=…`);
  ok(teks.includes('/mutation/webhook'), 'URL /mutation/webhook tanpa token tampil');
  ok(teks.includes(`/mutation/webhook/${KEY}?token=${SECRET}`), 'URL /mutation/webhook/<kode> tersedia');
  ok(/\/webhook\?token=/.test(teks), 'URL lama /webhook?token= tetap ditampilkan sebagai kompatibel');
  ok(/data-salin-wh=/.test(r.text), 'tombol salin URL ada');
  ok(/Uji URL webhook/i.test(teks), 'tombol “Uji URL webhook” ada');
  ok(!/Token Secret Webhook belum diisi/.test(teks), 'tidak ada peringatan secret kosong (secret sudah diisi)');
  ok(/tidak dapat dijangkau|404/i.test(teks), 'halaman menjelaskan penyebab 404 di Moota');

  console.log('\n== 2) POST /webhook (URL yang terlanjur dipakai Moota) ==');
  let res = await kirim(`/webhook?token=${SECRET}`, { ping: true });
  let j = await ambilJson(res);
  ok(res.status === 200 && j.ok === true, '/webhook + token di query → 200', `${res.status} ${JSON.stringify(j).slice(0, 80)}`);

  res = await fetch(`${BASE}/webhook?token=${SECRET}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"ping":true}' });
  j = await ambilJson(res);
  ok(res.status === 200, '/webhook?token=… → 200');

  res = await kirim('/webhook', { ping: true }, { 'X-Moota-Token': SECRET });
  ok(res.status === 200, 'token lewat header X-Moota-Token → 200');

  res = await kirim('/webhook', { secret_token: SECRET });
  j = await ambilJson(res);
  ok(res.status === 200 && j.ping === true, 'token lewat body (secret_token) → 200 ping', JSON.stringify(j).slice(0, 90));

  res = await kirim('/webhook', { ping: true }, { Authorization: `Bearer ${SECRET}` });
  ok(res.status === 200, 'token lewat Authorization: Bearer → 200');

  // Ping “Check URL” TIDAK membawa token: tetap 200 (tanpa menulis data) + peringatan jujur.
  res = await kirim('/webhook', { ping: true });
  j = await ambilJson(res);
  ok(res.status === 200 && j.ping === true, 'ping tanpa token → 200 (Check URL vendor lolos)', String(res.status));
  ok((j.peringatan || []).some(p => /tidak menyertakan token/i.test(p)),
    'ping tanpa token memberi peringatan bahwa token wajib untuk mutasi',
    JSON.stringify(j.peringatan || []).slice(0, 160));

  // Mutasi sungguhan tanpa token → ditolak 401.
  const mutasiTanpaToken = (path, headers = {}) => fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify([{ mutation_id: 'tanpa-token-' + Date.now(), amount: '12345.00', type: 'CR' }])
  });
  res = await mutasiTanpaToken('/webhook');
  j = await ambilJson(res);
  ok(res.status === 401 && /Token webhook tidak valid/.test(j.message || ''), 'mutasi tanpa token → 401 dengan penjelasan');
  ok(/Secret Token/.test(j.bantuan || ''), 'pesan 401 memberi petunjuk kolom vendor', JSON.stringify(j).slice(0, 140));
  ok(/tidak dikirim/.test(String(db.prepare('SELECT terakhir_pesan FROM integrasi_mutasi WHERE id=?').get(akun.id).terakhir_pesan || '')),
    'sebab penolakan tercatat di baris integrasi (mudah dilihat admin)',
    String(db.prepare('SELECT terakhir_pesan FROM integrasi_mutasi WHERE id=?').get(akun.id).terakhir_pesan));

  // Token salah: ping tetap 200 + peringatan; mutasi nyata 401.
  res = await kirim('/webhook?token=SALAH', { ping: true });
  j = await ambilJson(res);
  ok(res.status === 200 && (j.peringatan || []).some(p => /tidak cocok/i.test(p)),
    'ping dengan token salah → 200 + peringatan token tidak cocok', JSON.stringify(j.peringatan || []).slice(0, 140));
  res = await mutasiTanpaToken('/webhook?token=SALAH');
  ok(res.status === 401, 'mutasi dengan token salah → 401');
  ok(/tidak cocok/.test(String(db.prepare('SELECT terakhir_pesan FROM integrasi_mutasi WHERE id=?').get(akun.id).terakhir_pesan || '')),
    'sebab penolakan token salah tercatat di baris integrasi',
    String(db.prepare('SELECT terakhir_pesan FROM integrasi_mutasi WHERE id=?').get(akun.id).terakhir_pesan));

  console.log('\n== 3) URL per integrasi & URL lama ==');
  for (const [nama, path] of [
    ['/webhook/mutasi/<key>', `/webhook/mutasi/${KEY}?token=${SECRET}`],
    ['/webhook/moota', `/webhook/moota?token=${SECRET}`]
  ]) {
    res = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"ping":true}' });
    ok(res.status === 200, `${nama} → 200`);
  }
  res = await fetch(`${BASE}/webhook/mutasi/kode-tidak-ada?token=${SECRET}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  j = await ambilJson(res);
  ok(res.status === 404 && /tidak dikenal/.test(j.message || ''), 'kode webhook salah → 404 dengan penjelasan');

  res = await fetch(`${BASE}/webhook`);
  j = await ambilJson(res);
  ok(res.status === 200 && j.metode === 'POST', 'GET /webhook menjelaskan cara pakai (bukan 404)');

  console.log('\n== 3b) URL tanpa kode & tanpa Token Secret DITOLAK (mutasi bisa melunasi tagihan) ==');
  db.prepare("UPDATE integrasi_mutasi SET webhook_secret='' WHERE id=?").run(akun.id);
  // Ping tetap 200 (Check URL vendor lolos) tetapi memberi peringatan secret kosong.
  res = await fetch(`${BASE}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  j = await ambilJson(res);
  ok(res.status === 200 && (j.peringatan || []).some(p => /Token Secret Webhook belum diisi/i.test(p)),
    'ping saat secret kosong → 200 + peringatan secret belum diisi',
    `${res.status} ${JSON.stringify(j.peringatan || []).slice(0, 140)}`);
  // Mutasi sungguhan tetap ditolak 401 karena secret belum dikonfigurasi.
  res = await fetch(`${BASE}/webhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ mutation_id: 'x-nosecret-' + Date.now(), amount: '10000.00', type: 'CR' }])
  });
  j = await ambilJson(res);
  ok(res.status === 401 && /Token Secret Webhook belum diisi/.test(j.message || ''),
    'mutasi tanpa secret dikonfigurasi → 401', `${res.status} ${JSON.stringify(j).slice(0, 110)}`);
  res = await fetch(`${BASE}/webhook/moota`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ mutation_id: 'x-nosecret2-' + Date.now(), amount: '10000.00', type: 'CR' }])
  });
  ok(res.status === 401, '/webhook/moota mutasi tanpa secret juga 401', String(res.status));
  // URL per integrasi tetap boleh tanpa secret karena kode webhook itu sendiri kredensialnya.
  res = await fetch(`${BASE}/webhook/mutasi/${KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"ping":true}' });
  ok(res.status === 200, '/webhook/mutasi/<kode> tetap dilayani tanpa secret (kode = kredensial)', String(res.status));
  db.prepare("UPDATE integrasi_mutasi SET webhook_secret='SEC-MOOTA-UJI' WHERE id=?").run(akun.id);

  console.log('\n== 4) Ping “Check URL” tidak menulis data ==');
  const sebelum = db.prepare("SELECT COUNT(*) c FROM mutasi_bank WHERE sumber='moota'").get().c;
  res = await fetch(`${BASE}/webhook?token=${SECRET}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  j = await ambilJson(res);
  ok(res.status === 200 && j.ping === true && /Endpoint webhook aktif/.test(j.pesan || ''), 'body kosong dianggap ping', JSON.stringify(j).slice(0, 100));
  ok(db.prepare("SELECT COUNT(*) c FROM mutasi_bank WHERE sumber='moota'").get().c === sebelum, 'ping tidak menambah baris mutasi');
  ok(j.integrasi && j.integrasi.key === KEY, 'balasan ping menyebut integrasi yang dipakai', JSON.stringify(j.integrasi || {}));

  console.log('\n== 5) Mutasi nyata lewat URL singkat /webhook ==');
  const mutasiUji = {
    mutation_id: 'wh-uji-1', bank_id: 'V1ajMoBakvL', account_number: '1761611611',
    date: `${hariIni} 00:00:00`, amount: '175038.00', type: 'CR',
    description: 'TRSF E-BANKING CR UJI WEBHOOK', note: '', balance: '1000000.00'
  };
  res = await fetch(`${BASE}/webhook?token=${SECRET}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([mutasiUji])
  });
  j = await ambilJson(res);
  ok(res.status === 200 && j.masuk === 1, 'mutasi tercatat lewat /webhook', JSON.stringify(j).slice(0, 100));
  const row = db.prepare("SELECT * FROM mutasi_bank WHERE referensi='moota:wh-uji-1'").get();
  ok(!!row && row.jumlah === 175038, 'nominal "175038.00" → 175038 (bukan 17503800)', row && String(row.jumlah));
  ok(row && row.tipe === 'masuk', 'tipe CR → masuk');

  // idempoten
  res = await fetch(`${BASE}/webhook?token=${SECRET}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([mutasiUji])
  });
  j = await ambilJson(res);
  ok(j.masuk === 0 && j.dilewati >= 1, 'kiriman ulang tidak menggandakan mutasi', JSON.stringify(j).slice(0, 100));

  console.log('\n== 6) Pembatasan IP: ping lolos, mutasi ditolak ==');
  db.prepare("UPDATE integrasi_mutasi SET batasi_ip=1, whitelist_ip='103.236.201.178' WHERE id=?").run(akun.id);
  res = await fetch(`${BASE}/webhook?token=${SECRET}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  j = await ambilJson(res);
  ok(res.status === 200 && j.ok === true && /whitelist/.test(j.peringatan || ''),
    'ping dari IP non-whitelist → 200 + peringatan jujur', JSON.stringify(j).slice(0, 150));
  const jumlahSebelum = db.prepare("SELECT COUNT(*) c FROM mutasi_bank WHERE sumber='moota'").get().c;
  res = await fetch(`${BASE}/webhook?token=${SECRET}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([{ ...mutasiUji, mutation_id: 'wh-uji-2' }])
  });
  j = await ambilJson(res);
  ok(res.status === 403 && /whitelist/.test(j.message || ''), 'mutasi dari IP non-whitelist → 403', String(res.status));
  ok(db.prepare("SELECT COUNT(*) c FROM mutasi_bank WHERE sumber='moota'").get().c === jumlahSebelum, 'mutasi terlarang tidak tercatat');
  ok(/Webhook ditolak — IP .* whitelist/.test(String(db.prepare('SELECT terakhir_pesan FROM integrasi_mutasi WHERE id=?').get(akun.id).terakhir_pesan || '')),
    'penolakan IP juga tercatat di baris integrasi',
    String(db.prepare('SELECT terakhir_pesan FROM integrasi_mutasi WHERE id=?').get(akun.id).terakhir_pesan));
  db.prepare('UPDATE integrasi_mutasi SET batasi_ip=0, whitelist_ip=\'\' WHERE id=?').run(akun.id);

  console.log('\n== 7) Tombol “Uji URL webhook” benar-benar memanggil URL publik ==');
  let tok = c.csrf((await c.req('/admin/integrasi/mutasi')).text);
  r = await c.post(`/admin/integrasi/mutasi/${akun.id}/uji-webhook`, { _csrf: tok });
  const isi = unesc(r.text);
  ok(r.status === 200, 'aksi uji mengembalikan halaman Profil');
  ok(/URL webhook merespons/.test(isi) && /HTTP 200/.test(isi), 'hasil uji menyebut HTTP 200', (isi.match(/URL webhook[^<]{0,80}/) || [])[0]);
  ok(/Endpoint webhook aktif/.test(isi), 'balasan JSON dari endpoint ikut ditampilkan');
  ok(/\/webhook\/mutasi\//.test(isi), 'URL yang diuji ditampilkan');
  const logUji = db.prepare("SELECT * FROM log_integrasi WHERE layanan='moota' AND aksi='uji URL webhook' ORDER BY id DESC LIMIT 1").get();
  ok(!!logUji && logUji.status === 'ok', 'uji URL tercatat di log integrasi', logUji ? logUji.pesan.slice(0, 70) : '-');

  console.log('\n== 8) Master rekening tidak dobel walau Moota punya 2 bank bernomor sama ==');
  const mutasi = require('../src/lib/mutasi.js');
  const peta = mutasi.sinkronBank([
    { bank_id: 'A1', label: 'BCA Bisnis', nomor: '1761611611', atas_nama: 'PT Uji' },
    { bank_id: 'B2', label: 'BCA Bisnis', nomor: '1761611611', atas_nama: 'PT Uji' }
  ], 'moota');
  const jumlahRek = db.prepare("SELECT COUNT(*) c FROM rekening_bank WHERE vendor='moota' AND nomor='1761611611'").get().c;
  ok(jumlahRek === 1, 'nomor rekening sama tidak digandakan di master', String(jumlahRek));
  ok(Object.keys(peta.peta).length === 2, 'kedua bank_id tetap dipetakan', JSON.stringify(peta.peta));

  console.log('\n== 9) Log integrasi mencatat semua percobaan ==');
  const log = db.prepare("SELECT * FROM log_integrasi WHERE layanan='moota' ORDER BY id").all();
  ok(log.some(l => /Token webhook tidak valid/.test(l.pesan) && l.status === 'gagal'), 'log token salah');
  ok(log.some(l => /ping pemeriksaan URL/.test(l.pesan)), 'log ping');
  ok(log.some(l => /whitelist/.test(l.pesan)), 'log penolakan IP');
  ok(log.some(l => /Kode webhook .* tidak dikenal/.test(l.pesan)), 'log kode webhook salah');

  db.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

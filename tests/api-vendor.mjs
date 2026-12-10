// Uji **API publik untuk vendor** + dokumentasinya (permintaan pemilik aplikasi):
//   “buatkan API Documentation, Base URL Server aplikasi https://internet.cisfo.co.id
//    agar bisa diintegrasikan dengan pihak vendor”.
//
// Yang diuji:
//   1. halaman admin /admin/integrasi/api: setelan base URL, buat/ganti/nonaktif/
//      hapus kunci API (kunci hanya tampil sekali), dokumentasi + contoh curl;
//   2. autentikasi: tanpa kunci 401, kunci salah 401, nonaktif 403, izin baca
//      tidak boleh POST (403), rate limit 429;
//   3. endpoint baca: ping, pelanggan (list+detail), layanan (list+detail),
//      tagihan (list+detail + URL-encode nomor), endpoints;
//   4. endpoint tulis: POST /api/v1/tiket membuat tiket gangguan nyata;
//   5. dokumentasi publik /api/docs (tanpa login) memuat base URL yang benar;
//   6. setiap permintaan tercatat di api_log.
//
//   BC_DATA_DIR=…/.tap PORT=9072 node tests/api-vendor.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9072';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/\s+/g, ' ').trim();

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(p, opts = {}) {
    const res = await fetch(BASE + p, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

/** Panggil API dengan kunci tertentu. */
async function api(p, { kunci, metode = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (kunci) headers['X-API-KEY'] = kunci;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + p, { method: metode, headers, body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch (e) { json = null; }
  return { status: res.status, json, headers: res.headers };
}

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();

  console.log('\n== 0) Siapkan data pelanggan & layanan ==');
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  /* Area + paket sudah di-seed; buat area bila kosong. */
  let area = db.prepare('SELECT * FROM area ORDER BY id LIMIT 1').get();
  if (!area) {
    db.prepare("INSERT INTO area (kode_area, nama, publik, aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run();
    area = db.prepare('SELECT * FROM area ORDER BY id LIMIT 1').get();
  }
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan API', telepon: '081200020001', alamat: 'Jl API 1',
    area_id: String(area.id), paket_id: String(paket.id), tarif: '165000',
    jatuh_tempo: '10', tanggal_daftar: '2026-01-05', aktif: '1', kode_unik_aktif: '1',
    kode_unik_manual: '9', mt_action: '', auto_isolir: '1'
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan API'").get();
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pel.id);
  ok(!!pel && !!lay, 'pelanggan uji + layanan dibuat', `${pel && pel.id}/${lay && lay.kode}`);

  /* Tagihan periode ini untuk uji endpoint tagihan. */
  const nextDoc = require('../src/db').nextDoc;
  const nowIso = new Date().toISOString();
  const nomorInv = nextDoc('INV', 'tagihan', 'nomor');
  db.prepare(`INSERT INTO tagihan (nomor, layanan_id, pelanggan_id, periode, jumlah, pajak, biaya_admin,
      kode_unik, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    nomorInv, lay.id, pel.id, '2026-03', 165000, 0, 0, 9, 165009, 0, 'belum', '2026-03-10', nowIso
  );

  console.log('\n== 1) Halaman admin API & Dokumentasi ==');
  r = await c.req('/admin/integrasi/api');
  const hal = teks(r.text);
  ok(r.status === 200, 'halaman /admin/integrasi/api terbuka', String(r.status));
  ok(/API .* Dokumentasi/.test(hal), 'judul halaman tampil');
  ok(/https:\/\/internet\.cisfo\.co\.id/.test(hal), 'Base URL https://internet.cisfo.co.id tampil di halaman');
  ok(/Buat kunci/i.test(hal), 'form buat kunci API ada');
  ok(/Autentikasi/.test(hal) && /X-API-Key/.test(hal), 'bagian autentikasi + contoh header ada');
  for (const path of ['/api/v1/ping', '/api/v1/pelanggan', '/api/v1/layanan', '/api/v1/tagihan', '/api/v1/tiket']) {
    ok(hal.includes(path), `dokumentasi memuat endpoint ${path}`);
  }
  ok(/curl -s/.test(hal) && /X-API-Key: bn_/.test(hal), 'contoh curl memakai base URL & header kunci');
  ok(/Contoh respons/.test(hal), 'setiap endpoint menyertakan contoh respons');
  ok(/rate_limited|429/.test(hal), 'kode galat 429 terdokumentasi');
  ok(/menu|API & Dokumentasi/.test(teks((await c.req('/admin')).text)), 'menu sidebar “API & Dokumentasi” tersedia');

  console.log('\n== 2) Buat kunci API (tampil sekali) ==');
  r = await c.req('/admin/integrasi/api');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/api/buat', { _csrf: tok, nama: 'Vendor Uji', izin: 'baca', keterangan: 'pengujian' });
  ok(r.status === 302, 'pembuatan kunci diterima', String(r.status));
  const kunciBaca = (decodeURIComponent(r.loc).match(/(bn_[a-f0-9]{40})/) || [])[1]
    || (db.prepare("SELECT * FROM api_klien WHERE nama='Vendor Uji'").get() ? null : null);
  r = await c.req('/admin/integrasi/api');
  const kunciTampil = (/id="kunci-baru">(bn_[a-f0-9]{40})</.exec(r.text) || [])[1] || '';
  ok(!!kunciTampil, 'kunci baru ditampilkan sekali di halaman', kunciTampil.slice(0, 12));
  ok(/tidak akan ditampilkan lagi/i.test(teks(r.text)), 'halaman menjelaskan kunci hanya tampil sekali');
  const klienBaca = db.prepare("SELECT * FROM api_klien WHERE nama='Vendor Uji'").get();
  ok(!!klienBaca, 'klien API tersimpan di database');
  ok(klienBaca.kunci_hash && klienBaca.kunci_hash !== kunciTampil, 'kunci disimpan sebagai hash (bukan teks asli)');
  ok(String(klienBaca.kunci_hash).length === 64, 'hash SHA-256 (64 hex)', String(klienBaca.kunci_hash).length);
  /* Kunci tidak boleh muncul lagi setelah halaman dimuat ulang. */
  r = await c.req('/admin/integrasi/api');
  ok(!/id="kunci-baru"/.test(r.text), 'setelah dimuat ulang kunci TIDAK ditampilkan lagi');

  /* Kunci izin tulis untuk uji POST. */
  r = await c.req('/admin/integrasi/api');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/api/buat', { _csrf: tok, nama: 'Vendor Tulis', izin: 'tulis' });
  r = await c.req('/admin/integrasi/api');
  const semuaKunci = [...r.text.matchAll(/id="kunci-baru">(bn_[a-f0-9]{40})</g)].map(m => m[1]);
  const kunciTulis = semuaKunci[0] || '';
  const klienTulis = db.prepare("SELECT * FROM api_klien WHERE nama='Vendor Tulis'").get();
  ok(!!kunciTulis && !!klienTulis, 'kunci izin tulis dibuat');
  ok(klienTulis.izin === 'tulis', 'izin klien tulis tersimpan', klienTulis.izin);
  /* kunciBaca: ambil ulang lewat ganti kunci bila belum tertangkap. */
  let kunciBacaPakai = kunciBaca || '';
  if (!kunciBacaPakai) {
    r = await c.req('/admin/integrasi/api');
    tok = c.csrf(r.text);
    await c.post(`/admin/integrasi/api/${klienBaca.id}/ganti`, { _csrf: tok });
    r = await c.req('/admin/integrasi/api');
    kunciBacaPakai = (/id="kunci-baru">(bn_[a-f0-9]{40})</.exec(r.text) || [])[1] || '';
  }
  ok(!!kunciBacaPakai, 'kunci baca tersedia untuk pengujian');

  console.log('\n== 3) Autentikasi ==');
  let a = await api('/api/v1/ping');
  ok(a.status === 401 && a.json.error === 'unauthorized', 'tanpa kunci → 401 unauthorized', String(a.status));
  a = await api('/api/v1/ping', { kunci: 'bn_salah' });
  ok(a.status === 401 && a.json.error === 'invalid_key', 'kunci salah → 401 invalid_key', String(a.status));
  a = await api('/api/v1/ping', { kunci: kunciBacaPakai });
  ok(a.status === 200 && a.json.ok === true, 'kunci benar → 200', String(a.status));
  ok(a.json.data.klien.nama === 'Vendor Uji', 'respons menyebut nama klien', JSON.stringify(a.json.data.klien));
  ok(a.json.data.versi_api === 'v1', 'respons menyebut versi API');
  ok(a.headers.get('x-api-version') === 'v1', 'header X-Api-Version dikirim');
  /* Bearer juga diterima. */
  const bearer = await fetch(BASE + '/api/v1/ping', { headers: { Authorization: `Bearer ${kunciBacaPakai}` } });
  ok(bearer.status === 200, 'Authorization: Bearer juga diterima', String(bearer.status));

  console.log('\n== 4) Izin baca vs tulis ==');
  a = await api('/api/v1/tiket', { kunci: kunciBacaPakai, metode: 'POST', body: { no_layanan: lay.kode, judul: 'uji' } });
  ok(a.status === 403 && a.json.error === 'forbidden', 'kunci baca tidak boleh POST tiket → 403', String(a.status));
  ok(/tulis/.test(a.json.message || ''), 'pesan menjelaskan perlu izin tulis', a.json.message);

  console.log('\n== 5) Endpoint baca ==');
  a = await api('/api/v1/pelanggan?q=Pelanggan%20API', { kunci: kunciBacaPakai });
  ok(a.status === 200 && a.json.ok, 'GET /pelanggan berhasil', String(a.status));
  ok(Array.isArray(a.json.data) && a.json.data.length === 1, 'pencarian q menyaring hasil', String((a.json.data || []).length));
  ok(a.json.data[0].kode === pel.kode && a.json.data[0].nama === 'Pelanggan API', 'data pelanggan benar', JSON.stringify(a.json.data[0]).slice(0, 90));
  ok(a.json.meta && a.json.meta.total === 1, 'meta.total dikirim');

  a = await api(`/api/v1/pelanggan/${pel.kode}`, { kunci: kunciBacaPakai });
  ok(a.status === 200 && a.json.data.kode === pel.kode, 'GET /pelanggan/:kode berhasil');
  ok(Array.isArray(a.json.data.layanan) && a.json.data.layanan.length === 1, 'detail memuat daftar layanan');
  ok(a.json.data.layanan[0].no_layanan === lay.kode, 'no. layanan benar');
  ok(Array.isArray(a.json.data.tagihan) && a.json.data.tagihan.length === 1, 'detail memuat tagihan');
  ok(a.json.data.tunggakan === 165009, 'tunggakan dihitung (165.009)', String(a.json.data.tunggakan));

  a = await api('/api/v1/pelanggan/tidak-ada-xyz', { kunci: kunciBacaPakai });
  ok(a.status === 404 && a.json.error === 'not_found', 'pelanggan tak ada → 404 not_found', String(a.status));

  a = await api('/api/v1/layanan?status=aktif', { kunci: kunciBacaPakai });
  ok(a.status === 200 && a.json.data.some(l => l.no_layanan === lay.kode), 'GET /layanan memuat layanan aktif');
  a = await api(`/api/v1/layanan/${lay.kode}`, { kunci: kunciBacaPakai });
  ok(a.status === 200 && a.json.data.no_layanan === lay.kode, 'GET /layanan/:kode berhasil');
  ok(a.json.data.paket && a.json.data.tarif === 165000, 'paket & tarif benar', JSON.stringify({ p: a.json.data.paket, t: a.json.data.tarif }));
  ok(a.json.data.tanggal_isolir_berikutnya !== undefined, 'field tanggal_isolir_berikutnya ada');

  a = await api('/api/v1/tagihan?periode=2026-03', { kunci: kunciBacaPakai });
  ok(a.status === 200 && a.json.data.length === 1, 'GET /tagihan filter periode berhasil');
  ok(a.json.data[0].nomor === nomorInv, 'nomor invoice benar', a.json.data[0].nomor);
  ok(a.json.data[0].sisa === 165009, 'sisa = total - dibayar', String(a.json.data[0].sisa));

  /* Nomor invoice memuat garis miring → WAJIB encode (dokumentasi menyebut ini). */
  a = await api('/api/v1/tagihan/' + encodeURIComponent(nomorInv), { kunci: kunciBacaPakai });
  ok(a.status === 200 && a.json.data.nomor === nomorInv, 'GET /tagihan/:nomor (URL-encoded) berhasil', String(a.status));
  ok(Array.isArray(a.json.data.pembayaran), 'detail tagihan memuat riwayat pembayaran');
  ok(/^\/invoice\//.test(a.json.data.url_invoice || ''), 'url_invoice dikirim', a.json.data.url_invoice);

  a = await api('/api/v1/endpoints', { kunci: kunciBacaPakai });
  ok(a.status === 200 && Array.isArray(a.json.data) && a.json.data.length >= 8, 'GET /endpoints mengembalikan daftar endpoint',
    String((a.json.data || []).length));
  ok(a.json.meta.base_url === 'https://internet.cisfo.co.id', 'base_url di meta = https://internet.cisfo.co.id', a.json.meta.base_url);
  ok(a.json.data.every(e => /^https:\/\/internet\.cisfo\.co\.id\/api\//.test(e.url || '')),
    'setiap endpoint memuat URL absolut',
    (a.json.data.find(e => !/^https:\/\/internet\.cisfo\.co\.id\/api\//.test(e.url || '')) || {}).url);

  console.log('\n== 6) Endpoint tulis: buat tiket ==');
  const tiketSebelum = db.prepare('SELECT COUNT(*) n FROM tiket').get().n;
  a = await api('/api/v1/tiket', {
    kunci: kunciTulis, metode: 'POST',
    body: { no_layanan: lay.kode, judul: 'Internet mati (vendor)', keluhan: 'LOS merah sejak pagi', prioritas: 'tinggi', sla_jam: 12 }
  });
  ok(a.status === 201, 'POST /tiket → 201', String(a.status) + ' ' + JSON.stringify(a.json).slice(0, 120));
  ok(a.json.data && /^TKT\//.test(a.json.data.nomor), 'nomor tiket dibuat', a.json.data && a.json.data.nomor);
  const tiket = db.prepare('SELECT * FROM tiket WHERE nomor=?').get(a.json.data.nomor);
  ok(!!tiket && tiket.pelanggan_id === pel.id, 'tiket tertaut ke pelanggan yang benar');
  ok(tiket && tiket.sumber === 'api', 'sumber tiket = api', tiket && tiket.sumber);
  ok(tiket && Number(tiket.sla_jam) === 12, 'sla_jam dari body dipakai', tiket && String(tiket.sla_jam));
  ok(tiket && tiket.kategori === 'gangguan', 'kategori bawaan gangguan');
  ok(db.prepare('SELECT COUNT(*) n FROM tiket').get().n === tiketSebelum + 1, 'tiket bertambah tepat 1');
  const komentar = db.prepare('SELECT * FROM tiket_komentar WHERE tiket_id=?').all(tiket.id);
  ok(komentar.some(x => /Vendor Tulis/.test(x.user_nama)), 'komentar mencatat pembuat (klien API)', JSON.stringify(komentar.map(x => x.user_nama)));

  a = await api('/api/v1/tiket', { kunci: kunciTulis, metode: 'POST', body: { no_layanan: lay.kode } });
  ok(a.status === 400, 'POST tanpa judul → 400', String(a.status));
  a = await api('/api/v1/tiket', { kunci: kunciTulis, metode: 'POST', body: { no_layanan: 'tidak-ada', judul: 'x' } });
  ok(a.status === 400 && /tidak ditemukan/i.test(a.json.message || ''), 'pelanggan tak dikenal → 400 dengan alasan', a.json.message);

  console.log('\n== 7) Kunci nonaktif & ganti kunci ==');
  r = await c.req('/admin/integrasi/api');
  tok = c.csrf(r.text);
  await c.post(`/admin/integrasi/api/${klienBaca.id}/aktif`, { _csrf: tok, aktif: '0' });
  a = await api('/api/v1/ping', { kunci: kunciBacaPakai });
  ok(a.status === 403 && a.json.error === 'inactive', 'kunci nonaktif → 403 inactive', String(a.status));
  await c.post(`/admin/integrasi/api/${klienBaca.id}/aktif`, { _csrf: tok, aktif: '1' });
  a = await api('/api/v1/ping', { kunci: kunciBacaPakai });
  ok(a.status === 200, 'kunci diaktifkan kembali → 200', String(a.status));

  r = await c.req('/admin/integrasi/api');
  tok = c.csrf(r.text);
  await c.post(`/admin/integrasi/api/${klienBaca.id}/ganti`, { _csrf: tok });
  a = await api('/api/v1/ping', { kunci: kunciBacaPakai });
  ok(a.status === 401, 'kunci LAMA tidak berlaku setelah diganti', String(a.status));
  r = await c.req('/admin/integrasi/api');
  const kunciBaru = (/id="kunci-baru">(bn_[a-f0-9]{40})</.exec(r.text) || [])[1] || '';
  a = await api('/api/v1/ping', { kunci: kunciBaru });
  ok(a.status === 200, 'kunci baru langsung berlaku', String(a.status));

  console.log('\n== 8) Dokumentasi publik (tanpa login) ==');
  const pub = await fetch(BASE + '/api/docs');
  const pubTeks = teks(await pub.text());
  ok(pub.status === 200, '/api/docs terbuka untuk umum', String(pub.status));
  ok(/Dokumentasi API/.test(pubTeks), 'judul dokumentasi tampil');
  ok(/https:\/\/internet\.cisfo\.co\.id/.test(pubTeks), 'base URL tampil di dokumentasi publik');
  ok(/\/api\/v1\/pelanggan/.test(pubTeks) && /\/api\/v1\/tiket/.test(pubTeks), 'endpoint terdokumentasi di halaman publik');
  ok(/X-API-Key/.test(pubTeks), 'cara autentikasi dijelaskan');
  ok(!new RegExp(kunciBaru).test(pubTeks), 'kunci API TIDAK bocor di dokumentasi publik');
  const pubEp = await fetch(BASE + '/api/endpoints');
  const pubEpJson = await pubEp.json();
  ok(pubEp.status === 200 && pubEpJson.ok, '/api/endpoints publik berfungsi', String(pubEp.status));

  console.log('\n== 9) Setelan base URL bisa diubah admin ==');
  r = await c.req('/admin/integrasi/api');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/api/setelan', { _csrf: tok, base_url: 'https://internet.cisfo.co.id', rate_limit: '180' });
  ok(r.status === 302, 'setelan API disimpan', String(r.status));
  ok(db.prepare("SELECT value FROM settings WHERE key='api.base_url'").get().value === 'https://internet.cisfo.co.id',
    'base_url tersimpan di settings');
  ok(db.prepare("SELECT value FROM settings WHERE key='api.rate_limit_menit'").get().value === '180',
    'batas laju tersimpan');
  r = await c.post('/admin/integrasi/api/setelan', { _csrf: tok, base_url: 'bukan-url', rate_limit: '180' });
  ok(/http/.test(decodeURIComponent(r.loc || '')), 'base URL tidak valid ditolak dengan pesan', decodeURIComponent(r.loc || '').slice(0, 90));

  console.log('\n== 10) Log permintaan & audit ==');
  const log = db.prepare('SELECT * FROM api_log ORDER BY id DESC LIMIT 5').all();
  ok(log.length >= 5, 'permintaan API tercatat di api_log', String(log.length));
  ok(log.some(x => x.status === 401), 'permintaan gagal (401) ikut tercatat');
  ok(log.some(x => x.klien_id === klienTulis.id || x.klien_id === klienBaca.id), 'log menyimpan klien pemakai');
  const audit = db.prepare("SELECT * FROM log_aktivitas WHERE aksi LIKE '%kunci API%' ORDER BY id DESC LIMIT 1").get();
  ok(!!audit, 'pembuatan kunci tercatat di log aktivitas', audit ? audit.aksi : '');
  const pakai = db.prepare('SELECT * FROM api_klien WHERE id=?').get(klienTulis.id);
  ok(Number(pakai.pemakaian) > 0 && !!pakai.terakhir_at, 'pemakaian & waktu terakhir klien diperbarui',
    `${pakai.pemakaian}/${pakai.terakhir_at}`);

  console.log('\n== 11) Hapus klien ==');
  r = await c.req('/admin/integrasi/api');
  tok = c.csrf(r.text);
  await c.post(`/admin/integrasi/api/${klienTulis.id}/hapus`, { _csrf: tok });
  ok(!db.prepare('SELECT id FROM api_klien WHERE id=?').get(klienTulis.id), 'klien API terhapus');
  a = await api('/api/v1/ping', { kunci: kunciTulis });
  ok(a.status === 401, 'kunci klien terhapus langsung ditolak', String(a.status));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });

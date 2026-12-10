// Uji tombol “Sinkronkan” di SEMUA dashboard:
//  • tombolnya benar-benar ada di /admin, /admin/cepat, /admin/tiket,
//    /admin/tiket/pasang-baru, /admin/keuangan, /admin/monitoring-server;
//  • POST /admin/sinkronkan benar-benar mengerjakan langkah nyata:
//      - port  : hitung ulang odp.terpakai
//      - promo : tandai penerapan promo berakhir sebagai selesai
//      - tiket : isi resolved_at tiket selesai/ditutup yang kosong
//      - tiket-pasang : buat tiket pemasangan untuk layanan yang belum punya
//      - router/koneksi/mutasi : jujur "dilewati" bila belum ada perangkat/integrasi
//  • respons JSON (dipakai tombol) + redirect + flash (fallback tanpa JS);
//  • lingkup tak dikenal & izin kurang ditolak dengan pesan jelas;
//  • catatan “terakhir sinkron” tersimpan setelah benar-benar dijalankan.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7622';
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
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  const json = (path, data) => req(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'fetch', Accept: 'application/json'
    },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, json, csrf };
}

const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  /* ---------------------------------------------------------------- setup */
  console.log('\n== Setup data ==');
  let r = await c.req('/admin/area');
  let tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'SINKRON', nama: 'Sinkron', publik: '1', aktif: '1' });
  r = await c.req('/admin/area');
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];
  ok(!!areaId, 'area uji tersedia', String(areaId));

  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odp', { _csrf: tok, kode: 'SKR-01', nama: 'ODP Sinkron', area_id: String(areaId), kapasitas: '8' });
  const odp = db.prepare("SELECT * FROM odp WHERE kode='SKR-01'").get();
  ok(!!odp, 'ODP uji dibuat');

  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Sinkron', telepon: '081300000901', alamat: 'Jl Sinkron 1',
    area_id: String(areaId), tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '200000', jatuh_tempo: '10', kode_unik_aktif: '0',
    odp_id: String(odp.id), port_odp: '3', mt_action: ''
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Sinkron'").get();
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pel.id);
  ok(!!lay, 'pelanggan + layanan uji dibuat', lay && lay.kode);

  /* ------------------------------------------------- tombol di dashboard */
  console.log('\n== 1) Tombol “Sinkronkan” ada di semua dashboard ==');
  const halaman = [
    ['/admin', 'dashboard', 'Dashboard'],
    ['/admin/cepat', 'operasional', 'Langkah Cepat'],
    ['/admin/tiket', 'tiket', 'Dashboard Tiket Gangguan'],
    ['/admin/tiket/pasang-baru', 'pasang-baru', 'Monitoring Tiket Pasang Baru'],
    ['/admin/keuangan', 'keuangan', 'Kas & Transaksi'],
    ['/admin/monitoring-server', 'jaringan', 'Monitoring Server']
  ];
  for (const [url, lingkup, judul] of halaman) {
    r = await c.req(url);
    const h = r.text;
    ok(r.status === 200, `${url} terbuka (${judul})`, String(r.status));
    ok(new RegExp(`data-sinkron`).test(h), `${url} memuat form sinkron`);
    ok(new RegExp(`name="lingkup" value="${lingkup}"`).test(h), `${url} memakai lingkup "${lingkup}"`);
    ok(/\/admin\/sinkronkan/.test(h), `${url} mengarah ke /admin/sinkronkan`);
    ok(/sinkron\.js/.test(h), `${url} memuat skrip sinkron.js`);
    ok(/Sinkronkan/.test(teks(h)), `${url} menampilkan label “Sinkronkan”`);
  }

  /* ------------------------------------------------- langkah nyata: port */
  console.log('\n== 2) Sinkronisasi benar-benar memperbaiki data ==');
  // rusak sengaja: odp.terpakai diset 7 padahal layanan aktif cuma 1
  db.prepare('UPDATE odp SET terpakai = 7 WHERE id = ?').run(odp.id);
  ok(Number(db.prepare('SELECT terpakai FROM odp WHERE id=?').get(odp.id).terpakai) === 7, 'odp.terpakai sengaja dibuat salah (7)');
  r = await c.req('/admin');
  tok = c.csrf(r.text);
  let out = await c.json('/admin/sinkronkan', { _csrf: tok, lingkup: 'dashboard' });
  let j = JSON.parse(out.text);
  ok(out.status === 200 || out.status === 207, 'POST JSON sinkron dashboard menjawab', String(out.status));
  ok(j.ok === true, 'hasil sinkron dashboard = ok', JSON.stringify(j.message).slice(0, 120));
  ok(Array.isArray(j.langkah) && j.langkah.length >= 3, 'laporan per langkah dikembalikan', String((j.langkah || []).length));
  const namaLangkah = (j.langkah || []).map(x => x.nama);
  ok(namaLangkah.some(n => /port ODP/i.test(n)), 'langkah “Pemakaian port ODP” dijalankan', namaLangkah.join(', '));
  ok(Number(db.prepare('SELECT terpakai FROM odp WHERE id=?').get(odp.id).terpakai) === 1,
    'odp.terpakai dihitung ulang menjadi 1', String(db.prepare('SELECT terpakai FROM odp WHERE id=?').get(odp.id).terpakai));
  const lr = (j.langkah || []).find(x => x.status === 'lewati');
  ok(!!lr && /belum ada|webhook|tidak ada/i.test(lr.pesan), 'langkah tanpa perangkat dilaporkan “dilewati” dengan alasan', lr && lr.pesan);

  /* promo: penerapan yang periodenya sudah lewat ditandai selesai */
  console.log('\n== Langkah promo: tandai penerapan berakhir ==');
  r = await c.req('/admin/promo');
  tok = c.csrf(r.text);
  await c.post('/admin/promo', {
    _csrf: tok, nama: 'Promo Sinkron', paket_id: '', durasi_bulan: '1', harga_promo: '50000',
    keterangan: 'uji sinkron', aktif: '1'
  });
  const promo = db.prepare("SELECT * FROM promo WHERE nama='Promo Sinkron'").get();
  db.prepare(`INSERT INTO promo_langganan (promo_id, layanan_id, pelanggan_id, mulai, periode_mulai, periode_selesai,
      harga_normal, harga_promo, status, created_at) VALUES (?,?,?,?,?,?,?,?, 'aktif', ?)`)
    .run(promo.id, lay.id, pel.id, '2020-01-01', '2020-01', '2020-01', 200000, 50000, new Date().toISOString());
  r = await c.req('/admin');
  tok = c.csrf(r.text);
  out = await c.json('/admin/sinkronkan', { _csrf: tok, lingkup: 'dashboard' });
  const pl = db.prepare('SELECT status FROM promo_langganan WHERE pelanggan_id = ?').get(pel.id);
  ok(pl && pl.status === 'selesai', 'promo kedaluwarsa ditandai selesai oleh sinkronisasi', pl && pl.status);

  /* tiket: resolved_at dilengkapi */
  console.log('\n== Langkah tiket: waktu selesai dilengkapi ==');
  const nomorTk = 'TKT/SKR/' + Date.now();
  const infoTk = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi,
      prioritas, status, sla_jam, created_by, created_at, updated_at, resolved_at)
    VALUES (?,?,?, 'gangguan', 'admin', 'Uji sinkron', '-', 'normal', 'selesai', 24, 'uji', ?, ?, NULL)`)
    .run(nomorTk, pel.id, lay.id, new Date().toISOString(), new Date().toISOString());
  r = await c.req('/admin/tiket');
  tok = c.csrf(r.text);
  out = await c.json('/admin/sinkronkan', { _csrf: tok, lingkup: 'tiket' });
  j = JSON.parse(out.text);
  const tk = db.prepare('SELECT * FROM tiket WHERE id=?').get(infoTk.lastInsertRowid);
  ok(!!tk.resolved_at, 'tiket selesai mendapat resolved_at', String(tk.resolved_at));
  ok((j.langkah || []).some(x => /Waktu selesai tiket/i.test(x.nama)), 'langkah tiket dilaporkan pada lingkup tiket');

  /* tiket-pasang: layanan tanpa tiket pemasangan dibuatkan */
  console.log('\n== Langkah tiket pasang baru ==');
  db.prepare("DELETE FROM tiket WHERE layanan_id = ? AND kategori = 'pemasangan'").run(lay.id);
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  out = await c.json('/admin/sinkronkan', { _csrf: tok, lingkup: 'pasang-baru' });
  const tp = db.prepare("SELECT * FROM tiket WHERE layanan_id = ? AND kategori = 'pemasangan'").get(lay.id);
  ok(!!tp, 'tiket pemasangan dibuat untuk layanan yang belum punya', tp && tp.nomor);
  ok(tp && !['selesai', 'ditutup', 'batal'].includes(tp.status), 'tiket pemasangan berstatus terbuka', tp && tp.status);

  /* keuangan: mutasi dilewati bila belum ada integrasi */
  console.log('\n== Lingkup keuangan ==');
  r = await c.req('/admin/keuangan');
  tok = c.csrf(r.text);
  out = await c.json('/admin/sinkronkan', { _csrf: tok, lingkup: 'keuangan' });
  j = JSON.parse(out.text);
  const mutasi = (j.langkah || []).find(x => /Mutasi bank/i.test(x.nama));
  ok(!!mutasi, 'langkah mutasi bank ada pada lingkup keuangan');
  ok(mutasi && ['lewati', 'gagal', 'ok'].includes(mutasi.status), 'status mutasi jujur (lewati/gagal/ok)', mutasi && mutasi.status);
  ok(mutasi && /integrasi mutasi|webhook|rekening|mutasi/i.test(mutasi.pesan), 'alasan mutasi dijelaskan', mutasi && mutasi.pesan);

  /* jaringan: router dilewati bila belum ada router */
  console.log('\n== Lingkup jaringan ==');
  r = await c.req('/admin/monitoring-server');
  tok = c.csrf(r.text);
  out = await c.json('/admin/sinkronkan', { _csrf: tok, lingkup: 'jaringan' });
  j = JSON.parse(out.text);
  const routerLangkah = (j.langkah || []).find(x => /router Mikrotik/i.test(x.nama));
  ok(!!routerLangkah, 'langkah router ada pada lingkup jaringan');
  ok(routerLangkah && ['lewati', 'ok', 'gagal'].includes(routerLangkah.status), 'status router jujur', routerLangkah && routerLangkah.status);

  /* ----------------------- router nyata tak terjangkau: hasil harus jujur */
  console.log('\n== Langkah router & koneksi terhadap perangkat yang TIDAK terjangkau ==');
  r = await c.req('/admin/mikrotik/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/mikrotik', {
    _csrf: tok, nama: 'Router Uji Sinkron', host: '127.0.0.1', port: '1', api_port: '1',
    username: 'admin', password: 'x', mode: 'api', aktif: '1', cache_aktif: '0',
    timeout_ms: '2500', tunnel_tipe: 'none'
  });
  const devUji = db.prepare("SELECT * FROM mikrotik WHERE nama='Router Uji Sinkron'").get();
  ok(!!devUji, 'router uji (port tertutup) dibuat', devUji && String(devUji.host + ':' + devUji.port));
  db.prepare('UPDATE layanan SET mikrotik_id = ? WHERE id = ?').run(devUji.id, lay.id);
  r = await c.req('/admin');
  tok = c.csrf(r.text);
  out = await c.json('/admin/sinkronkan', { _csrf: tok, lingkup: 'dashboard' });
  j = JSON.parse(out.text);
  const lr2 = (j.langkah || []).find(x => /router Mikrotik/i.test(x.nama));
  ok(!!lr2, 'langkah router dijalankan lagi');
  ok(lr2 && lr2.status === 'gagal', 'router tak terjangkau dilaporkan gagal (bukan “berhasil”)', lr2 && lr2.status);
  ok(lr2 && /tidak terhubung|tidak bisa|gagal/i.test(lr2.pesan), 'pesan router menyebut tidak terhubung', lr2 && lr2.pesan);
  const statusDev = db.prepare('SELECT status, checked_at FROM mikrotik WHERE id=?').get(devUji.id);
  ok(statusDev && statusDev.status === 'offline', 'status router tersimpan “offline” dari hasil nyata', statusDev && statusDev.status);
  ok(statusDev && !!statusDev.checked_at, 'waktu pemeriksaan router tersimpan', statusDev && statusDev.checked_at);
  const kl = (j.langkah || []).find(x => /Koneksi layanan/i.test(x.nama));
  ok(!!kl && kl.status === 'ok', 'langkah koneksi layanan dijalankan', kl && kl.status);
  ok(kl && Number(kl.jumlah) >= 1, 'ada layanan yang benar-benar dicek', kl && String(kl.jumlah));
  const konekLay = db.prepare('SELECT koneksi_status FROM layanan WHERE id=?').get(lay.id);
  ok(konekLay && !!konekLay.koneksi_status, 'status koneksi layanan tersimpan dari hasil nyata', konekLay && konekLay.koneksi_status);
  ok(konekLay && konekLay.koneksi_status !== 'online', 'layanan tidak dilaporkan online karena perangkat tidak terjangkau', konekLay && konekLay.koneksi_status);

  /* ------------------------------------------- fallback form & keamanan */
  console.log('\n== Fallback tanpa JS, validasi & izin ==');
  r = await c.req('/admin/cepat');
  tok = c.csrf(r.text);
  r = await c.post('/admin/sinkronkan', { _csrf: tok, lingkup: 'operasional', kembali: '/admin/cepat' });
  ok(r.status === 302 && /\/admin\/cepat/.test(loc(r)), 'form biasa dialihkan kembali ke dashboard asal', loc(r).slice(0, 120));
  ok(/ok=/.test(loc(r)) || /err=/.test(loc(r)), 'redirect membawa flash hasil', loc(r).slice(0, 80));

  r = await c.post('/admin/sinkronkan', { _csrf: tok, lingkup: 'tidak-ada', kembali: '/admin' });
  ok(/err=/.test(loc(r)) && /tidak dikenal/.test(loc(r)), 'lingkup tidak dikenal ditolak', loc(r).slice(0, 120));

  r = await c.post('/admin/sinkronkan', { _csrf: tok, lingkup: 'dashboard', kembali: 'https://jahat.example/x' });
  ok(/\/admin(\?|$)/.test(loc(r)), 'path “kembali” eksternal tidak dipakai (dialihkan ke /admin)', loc(r).slice(0, 120));

  r = await c.post('/admin/sinkronkan', { lingkup: 'dashboard' });
  ok(r.status === 403, 'tanpa CSRF ditolak', String(r.status));

  console.log('\n== Catatan “terakhir sinkron” ==');
  const settingTerakhir = db.prepare("SELECT value FROM settings WHERE key='sinkron.terakhir.dashboard'").get();
  ok(settingTerakhir && !!settingTerakhir.value, 'waktu sinkron terakhir tersimpan', settingTerakhir && settingTerakhir.value);
  const pesanTerakhir = db.prepare("SELECT value FROM settings WHERE key='sinkron.terakhir_pesan.dashboard'").get();
  ok(pesanTerakhir && /langkah/.test(pesanTerakhir.value), 'ringkasan terakhir tersimpan', pesanTerakhir && pesanTerakhir.value.slice(0, 80));
  r = await c.req('/admin');
  ok(/terakhir/i.test(teks(r.text)), 'tombol menampilkan waktu sinkron terakhir');

  /* role tanpa izin: kasir tanpa izin tiket tidak boleh sinkron tiket */
  console.log('\n== Izin per lingkup ==');
  r = await c.req('/admin/pengguna/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Kasir Uji Sinkron', username: 'kasirsinkron', password: 'kasir123456',
    role: 'kasir', email: '', telepon: '', jabatan: '', gaji_pokok: '0', aktif: '1'
  });
  const ck = client();
  await ck.post('/login', { username: 'kasirsinkron', password: 'kasir123456' });
  r = await ck.req('/admin/keuangan');
  let tokK = c.csrf(r.text);
  ok(r.status === 200 && /data-sinkron/.test(r.text), 'kasir melihat tombol sinkron di dashboard keuangan');
  r = await ck.json('/admin/sinkronkan', { _csrf: tokK, lingkup: 'tiket' });
  ok(r.status === 403, 'kasir ditolak menyinkronkan lingkup tiket (izin tiket)', String(r.status));
  let jk = {};
  try { jk = JSON.parse(r.text); } catch (e) { jk = {}; }
  ok(/izin/i.test(jk.message || ''), 'pesan penolakan menyebut izin', jk.message || '');
  r = await ck.json('/admin/sinkronkan', { _csrf: tokK, lingkup: 'keuangan' });
  ok([200, 207].includes(r.status), 'kasir boleh menyinkronkan lingkup keuangan', String(r.status));

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

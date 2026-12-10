// Uji Integrasi → Mutasi Bank (Moota / webhook bank).
//
// Yang diuji benar-benar lewat HTTP + DB nyata:
//  - halaman Pengaturan Integrasi (field lengkap seperti aplikasi referensi + sample text)
//  - simpan token/secret/Whitelist IP/Text Pemasukan & Pengeluaran
//  - webhook mutasi: verifikasi token, pembatasan IP, pencatatan mutasi
//  - Ubah Status Tagihan Otomatis (nominal = sisa tagihan & sisa + kode unik),
//    nominal ganda tidak dilunasi otomatis tetapi dikirim notifikasi
//  - Kirim Webhook ke WhatsApp memakai template Text Pemasukan / Pengeluaran
//    (vendor WhatsApp ditiru: kontrak StarSender POST /api/send)
//  - aksi Profil / Blank / Mutasi / Hapus
//
// Jalankan dengan DB BERSIH di luar folder app:
//   BC_DATA_DIR=/…/.tmb TEST_BASE=http://127.0.0.1:6321 node tests/mutasi-bank.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6321';
const DATA_DIR = process.env.BC_DATA_DIR;
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 28551);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-MUTASI-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const auth = String(req.headers.authorization || '');
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (auth !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        if (!body.to) return kirim(406, { success: false, message: 'The to field is required.' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device Mutasi' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [{ id: 1, name: 'Device Mutasi', status: 'connected' }] });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ server, state, close: () => new Promise(x => server.close(x)) })));
}

/* ------------------------------------------------------------------- client */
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
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf };
}

const run = async () => {
  const vendor = await mulaiVendor();
  const c = client();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const hariIni = new Date().toISOString().slice(0, 10);
  const periode = hariIni.slice(0, 7);

  console.log('\n== 1) Halaman Mutasi Bank (pengaturan vendor) ==');
  let r = await c.req('/admin/integrasi/mutasi');
  ok(r.status === 200, 'halaman /admin/integrasi/mutasi 200');
  const wajib = [
    'Pengaturan Integrasi - Moota', 'Token / API Key', 'Token Secret Webhook', 'Kirim Webhook Ke Whatsapp',
    'No Whatsapp', 'Ubah Status Tagihan Otomatis', 'Pembatasan IP Webhook', 'Whitelist IP Webhook',
    'Text Pemasukan', 'Text Pengeluaran', 'Sample Text', 'Cara Integrasi Moota',
    'Cara Kerja Ubah Status Tagihan Otomatis', 'Data Mutasi Masuk', 'Data Mutasi Keluar',
    '{norek}', '{nominal}', '{remark}', '{saldo}', '{date}', '{mutasi_id}',
    'Health Integrasi', 'Payment Gateway', 'modal-wide'
  ];
  for (const teks of wajib) ok(r.text.includes(teks), `field/teks "${teks}" ada di halaman`);

  r = await c.req('/admin/integrasi/moota');
  ok(r.status === 302 && /\/admin\/integrasi\/mutasi/.test(r.headers.get('location') || ''), 'halaman lama /integrasi/moota diarahkan ke halaman baru');

  let akun = db.prepare("SELECT * FROM integrasi_mutasi WHERE vendor='moota'").get();
  ok(!!akun && !!akun.webhook_key, 'integrasi Moota otomatis dibuat dengan webhook_key', akun && akun.webhook_key);

  console.log('\n== 2) Simpan pengaturan (token, secret, WA, template) ==');
  r = await c.req('/admin/integrasi/mutasi');
  let tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), vendor: 'moota', nama: 'Moota Utama',
    token: 'TOKEN-MOOTA-UJI', webhook_secret: 'SEC-MUTASI',
    kirim_wa: '1', no_wa: '6281200000999, 6281200000888',
    auto_status: '1', batasi_ip: '0', whitelist_ip: '103.236.201.178',
    base_url: 'https://sandbox.moota.co',
    text_masuk: 'MASUK {norek} {nominal} {remark} {saldo} {date} {mutasi_id}',
    text_keluar: 'KELUAR {norek} {nominal} {remark} {saldo} {date} {mutasi_id}'
  });
  ok(r.status === 302 && /disimpan/.test(decodeURIComponent(r.headers.get('location') || '')), 'pengaturan integrasi disimpan', (r.headers.get('location') || '').slice(0, 160));
  akun = db.prepare('SELECT * FROM integrasi_mutasi WHERE id=?').get(akun.id);
  ok(akun.token === 'TOKEN-MOOTA-UJI' && akun.webhook_secret === 'SEC-MUTASI', 'token & secret tersimpan');
  ok(akun.kirim_wa === 1 && akun.no_wa.includes('6281200000999'), 'Kirim Webhook ke WhatsApp + nomor tersimpan');
  ok(akun.auto_status === 1 && akun.batasi_ip === 0, 'Ubah Status Tagihan Otomatis & pembatasan IP tersimpan');
  ok(akun.text_masuk.startsWith('MASUK') && akun.text_keluar.startsWith('KELUAR'), 'Text Pemasukan/Pengeluaran tersimpan');
  ok(db.prepare("SELECT value FROM settings WHERE key='moota.token'").get().value === 'TOKEN-MOOTA-UJI', 'setting moota.token lama ikut disinkronkan');
  ok(db.prepare("SELECT value FROM settings WHERE key='moota.base_url'").get().value === 'https://sandbox.moota.co', 'Base URL API tersimpan di setting');

  r = await c.req('/admin/integrasi/mutasi');
  ok(r.text.includes('Moota Utama') && r.text.includes(akun.webhook_key.slice(0, 6)), 'daftar integrasi menampilkan nama + URL webhook');

  console.log('\n== 3) Siapkan akun WhatsApp (vendor tiruan) ==');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Mutasi', nomor: '6281200000777', vendor: 'starsender', tujuan: 'pembayaran', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`, sender: '6281200000777'
  });
  ok(r.status === 302 && db.prepare("SELECT COUNT(*) AS c FROM wa_akun WHERE nama='WA Mutasi'").get().c === 1, 'akun WhatsApp tersimpan');

  console.log('\n== 4) Siapkan pelanggan + tagihan ==');
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;

  async function buatPelanggan(nama, telepon, tarif) {
    let rl = await c.req('/admin/pelanggan/baru');
    const t = c.csrf(rl.text);
    rl = await c.post('/admin/pelanggan', {
      _csrf: t, nama, telepon, alamat: 'Jl Uji Mutasi', area_id: String(areaId), tanggal_daftar: hariIni,
      aktif: '1', paket_id: '1', tarif: String(tarif), jatuh_tempo: '10', kode_unik_aktif: '0',
      mt_action: '', auto_isolir: '0', aksi_isolir: 'change-profile'
    });
    const pelId = Number((/\/pelanggan\/(\d+)/.exec(rl.headers.get('location') || '') || [])[1]);
    const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelId);
    await c.req('/admin/tagihan/baru');
    const t2 = c.csrf((await c.req('/admin/tagihan')).text);
    await c.post('/admin/tagihan', { _csrf: t2, layanan_id: String(lay.id), periode, jumlah: String(tarif) });
    const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? ORDER BY id DESC LIMIT 1').get(lay.id);
    return { pel: db.prepare('SELECT * FROM pelanggan WHERE id=?').get(pelId), lay, tag };
  }

  const A = await buatPelanggan('Andi Mutasi', '6281200000001', 200000);
  ok(!!A.tag && A.tag.status === 'belum', 'tagihan pelanggan A dibuat', JSON.stringify(A.tag && { total: A.tag.total, sisa: A.tag.total - A.tag.dibayar }));

  const url = `/webhook/mutasi/${akun.webhook_key}`;
  const kirimWebhook = (data, headers = {}) => fetch(BASE + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data)
  });

  console.log('\n== 5) Webhook: token & IP ==');
  let wr = await kirimWebhook({ mutasi_id: 'Mt-1', nominal: A.tag.total, norek: '1234567890' });
  ok(wr.status === 401, 'tanpa token → 401', String(wr.status));
  wr = await fetch(BASE + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mutasi_id: 'Mt-1', nominal: 1000 }) });
  ok(wr.status === 401, 'URL webhook tanpa token tetap 401');
  wr = await fetch(BASE + `/webhook/mutasi/kode-tidak-ada`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' });
  ok(wr.status === 404, 'kode webhook tidak dikenal → 404');

  console.log('\n== 6) Mutasi masuk = sisa tagihan → LUNAS + WhatsApp ==');
  vendor.state.terkirim.length = 0;
  wr = await kirimWebhook({
    mutasi_id: 'Mt-100', norek: '1234567890', nominal: A.tag.total, saldo: 5000000,
    tanggal: hariIni, keterangan: 'TRANSFER ANDI', tipe: 'masuk'
  }, { 'X-Moota-Token': 'SEC-MUTASI' });
  const body6 = await wr.json();
  ok(wr.status === 200 && body6.ok && body6.masuk === 1, 'webhook diterima & 1 mutasi dicatat', JSON.stringify(body6));
  const tagA = db.prepare('SELECT * FROM tagihan WHERE id=?').get(A.tag.id);
  ok(tagA.status === 'lunas', 'status tagihan otomatis menjadi lunas', tagA.status);
  const mutA = db.prepare("SELECT * FROM mutasi_bank WHERE referensi='moota:Mt-100'").get();
  ok(!!mutA && mutA.sumber === 'moota' && mutA.terrekonsiliasi === 1, 'mutasi tercatat + terrekonsiliasi');
  ok(!!mutA && mutA.tagihan_id === A.tag.id, 'mutasi tertaut ke tagihan yang dilunasi');
  const waMasuk = vendor.state.terkirim.filter(m => m.to.endsWith('81200000999'));
  ok(vendor.state.terkirim.length === 2, 'WhatsApp dikirim ke 2 nomor pada No Whatsapp', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(waMasuk.length === 1 && waMasuk[0].body.startsWith('MASUK'), 'nomor pertama menerima Text Pemasukan');
  ok(waMasuk.length === 1 && waMasuk[0].body.includes('1234567890') && waMasuk[0].body.includes(String(A.tag.total)), 'placeholder {norek} & {nominal} terisi', (waMasuk[0] || {}).body);
  ok(waMasuk.length === 1 && !/\{[a-z_]+\}/.test(waMasuk[0].body), 'tidak ada placeholder tersisa');

  console.log('\n== 7) Idempoten: mutasi_id sama tidak dicatat dua kali ==');
  vendor.state.terkirim.length = 0;
  wr = await kirimWebhook({ mutasi_id: 'Mt-100', nominal: A.tag.total, norek: '1234567890', tipe: 'masuk' }, { 'X-Moota-Token': 'SEC-MUTASI' });
  const body7 = await wr.json();
  ok(wr.status === 200 && body7.masuk === 0, 'mutasi ganda tidak dicatat ulang', JSON.stringify(body7));
  ok(db.prepare("SELECT COUNT(*) AS c FROM mutasi_bank WHERE referensi='moota:Mt-100'").get().c === 1, 'hanya satu baris mutasi');
  ok(vendor.state.terkirim.length === 0, 'tidak mengirim WhatsApp ulang');

  console.log('\n== 8) Mutasi keluar memakai Text Pengeluaran ==');
  vendor.state.terkirim.length = 0;
  wr = await kirimWebhook({
    mutasi_id: 'Mt-200', norek: '1234567890', nominal: 50000, saldo: 4000000,
    tanggal: hariIni, keterangan: 'BIAYA ADMIN', tipe: 'keluar'
  }, { 'X-Moota-Token': 'SEC-MUTASI' });
  ok(wr.status === 200, 'mutasi keluar diterima');
  const keluar = db.prepare("SELECT * FROM mutasi_bank WHERE referensi='moota:Mt-200'").get();
  ok(!!keluar && keluar.tipe === 'keluar', 'tercatat sebagai mutasi keluar');
  const waKeluar = vendor.state.terkirim[0];
  ok(!!waKeluar && waKeluar.body.startsWith('KELUAR'), 'Text Pengeluaran dipakai untuk mutasi keluar', (waKeluar || {}).body);
  ok(!!waKeluar && waKeluar.body.includes('50000'), 'nominal pengeluaran terisi');

  console.log('\n== 9) Nominal tidak cocok → tagihan tidak berubah ==');
  const B = await buatPelanggan('Budi Mutasi', '6281200000002', 150000);
  vendor.state.terkirim.length = 0;
  wr = await kirimWebhook({ mutasi_id: 'Mt-300', nominal: 7777, norek: '1234567890', tipe: 'masuk' }, { 'X-Moota-Token': 'SEC-MUTASI' });
  ok(wr.status === 200, 'mutasi nominal lain tetap dicatat');
  const tagB = db.prepare('SELECT * FROM tagihan WHERE id=?').get(B.tag.id);
  ok(tagB.status === 'belum', 'tagihan tidak berubah karena nominal tidak sama');
  const mutB = db.prepare("SELECT * FROM mutasi_bank WHERE referensi='moota:Mt-300'").get();
  ok(!!mutB && mutB.terrekonsiliasi === 0, 'mutasi tercatat belum terrekonsiliasi');

  console.log('\n== 10) Kode unik ikut dihitung (nominal = sisa + kode unik) ==');
  db.prepare('UPDATE layanan SET kode_unik_aktif=1, kode_unik=137 WHERE id=?').run(B.lay.id);
  vendor.state.terkirim.length = 0;
  wr = await kirimWebhook({ mutasi_id: 'Mt-301', nominal: B.tag.total + 137, norek: '1234567890', tipe: 'masuk' }, { 'X-Moota-Token': 'SEC-MUTASI' });
  ok(wr.status === 200, 'webhook nominal + kode unik diterima');
  ok(db.prepare('SELECT status FROM tagihan WHERE id=?').get(B.tag.id).status === 'lunas', 'tagihan lunas walau nominal = sisa + kode unik');

  console.log('\n== 11) Nominal ganda → tidak dilunasi otomatis, WhatsApp peringatan ==');
  const C = await buatPelanggan('Cici Mutasi', '6281200000003', 100000);
  const D = await buatPelanggan('Dedi Mutasi', '6281200000004', 100000);
  vendor.state.terkirim.length = 0;
  wr = await kirimWebhook({ mutasi_id: 'Mt-400', nominal: 100000, norek: '1234567890', tipe: 'masuk' }, { 'X-Moota-Token': 'SEC-MUTASI' });
  const body11 = await wr.json();
  ok(wr.status === 200 && Array.isArray(body11.ganda) && body11.ganda.length === 1, 'nominal ganda terdeteksi', JSON.stringify(body11));
  ok(db.prepare('SELECT status FROM tagihan WHERE id=?').get(C.tag.id).status === 'belum', 'tagihan C tidak dilunasi otomatis');
  ok(db.prepare('SELECT status FROM tagihan WHERE id=?').get(D.tag.id).status === 'belum', 'tagihan D tidak dilunasi otomatis');
  const waGanda = vendor.state.terkirim[0];
  ok(!!waGanda && /cocok dengan 2 tagihan/i.test(waGanda.body), 'WhatsApp memberi peringatan nominal ganda', (waGanda || {}).body);

  console.log('\n== 12) Ubah Status Tagihan Otomatis = Nonaktif ==');
  r = await c.req('/admin/integrasi/mutasi');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota Utama', auto_status: '0', status: '1',
    kirim_wa: '1', no_wa: '6281200000999', batasi_ip: '0', base_url: 'https://api.moota.co',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });
  vendor.state.terkirim.length = 0;
  wr = await kirimWebhook({ mutasi_id: 'Mt-500', nominal: 100000, norek: '1234567890', tipe: 'masuk' }, { 'X-Moota-Token': 'SEC-MUTASI' });
  ok(wr.status === 200, 'webhook diproses walau auto status nonaktif');
  ok(db.prepare('SELECT status FROM tagihan WHERE id=?').get(C.tag.id).status === 'belum', 'tagihan tidak dilunasi saat auto status nonaktif');
  ok(db.prepare("SELECT COUNT(*) AS c FROM mutasi_bank WHERE referensi='moota:Mt-500'").get().c === 1, 'mutasi tetap dicatat');
  ok(vendor.state.terkirim.length === 1, 'WhatsApp tetap dikirim sesuai setelan Kirim Webhook');

  console.log('\n== 13) Pembatasan IP webhook ==');
  r = await c.req('/admin/integrasi/mutasi');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota Utama', auto_status: '1', status: '1',
    kirim_wa: '0', no_wa: '', batasi_ip: '1', whitelist_ip: '8.8.8.8',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });
  wr = await kirimWebhook({ mutasi_id: 'Mt-600', nominal: 12345 }, { 'X-Moota-Token': 'SEC-MUTASI' });
  ok(wr.status === 403, 'IP di luar whitelist ditolak 403', String(wr.status));
  ok(db.prepare("SELECT COUNT(*) AS c FROM mutasi_bank WHERE referensi='moota:Mt-600'").get().c === 0, 'mutasi dari IP terlarang tidak dicatat');

  r = await c.req('/admin/integrasi/mutasi');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota Utama', auto_status: '1', status: '1',
    kirim_wa: '0', no_wa: '', batasi_ip: '1', whitelist_ip: '127.0.0.1, 10.0.0.0/8',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });
  wr = await kirimWebhook({ mutasi_id: 'Mt-601', nominal: 12345 }, { 'X-Moota-Token': 'SEC-MUTASI' });
  ok(wr.status === 200, 'IP di whitelist dilayani', String(wr.status));

  console.log('\n== 14) Integrasi nonaktif ==');
  r = await c.req('/admin/integrasi/mutasi');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota Utama', status: '0', auto_status: '1',
    kirim_wa: '0', no_wa: '', batasi_ip: '0', whitelist_ip: '',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });
  wr = await kirimWebhook({ mutasi_id: 'Mt-700', nominal: 12345 }, { 'X-Moota-Token': 'SEC-MUTASI' });
  ok(wr.status === 403, 'integrasi nonaktif menolak webhook (403)', String(wr.status));
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota Utama', status: '1', auto_status: '1',
    kirim_wa: '0', no_wa: '', batasi_ip: '0', whitelist_ip: '',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });

  console.log('\n== 15) Webhook lama /webhook/moota?token=SECRET ==');
  wr = await fetch(BASE + '/webhook/moota?token=SEC-MUTASI', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'Mt-800', amount: 11111, type: 'CR', date: hariIni, note: 'Legacy webhook' })
  });
  const body15 = await wr.json();
  ok(wr.status === 200 && body15.ok, 'webhook lama tetap bekerja', JSON.stringify(body15));
  ok(db.prepare("SELECT COUNT(*) AS c FROM mutasi_bank WHERE referensi='moota:Mt-800'").get().c === 1, 'mutasi webhook lama tercatat');

  console.log('\n== 16) Aksi Profil / Blank / Mutasi / Hapus ==');
  r = await c.req(`/admin/integrasi/mutasi/${akun.id}/profil`);
  ok(r.status === 200 && r.text.includes('Profil Integrasi') && r.text.includes('/webhook/mutasi/'), 'halaman Profil menampilkan URL webhook');
  ok(r.text.includes('Contoh Payload Uji') && r.text.includes('curl -X POST'), 'halaman Profil memberi contoh payload & curl');
  ok(r.text.includes('Kirim webhook ke WhatsApp') && r.text.includes('Ubah status tagihan otomatis'), 'Profil merangkum sakelar integrasi');

  r = await c.req('/admin/keuangan/mutasi?sumber=moota');
  ok(r.status === 200 && r.text.includes('Pengaturan Integrasi'), 'halaman Mutasi Bank bisa difilter per sumber');
  ok(r.text.includes('Mt-100') || r.text.includes('moota:Mt-100'), 'mutasi dari vendor tampil di halaman mutasi');

  r = await c.req('/admin/integrasi/mutasi');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/mutasi/${akun.id}/blank`, { _csrf: tok });
  ok(r.status === 302 && /template bawaan/.test(decodeURIComponent(r.headers.get('location') || '')), 'aksi Blank mengembalikan template bawaan');
  const setelahBlank = db.prepare('SELECT * FROM integrasi_mutasi WHERE id=?').get(akun.id);
  ok(setelahBlank.text_masuk.includes('Data Mutasi Masuk') && setelahBlank.text_masuk.includes('{norek}'), 'text masuk = template bawaan', setelahBlank.text_masuk);

  r = await c.req('/admin/integrasi/mutasi');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/mutasi/${akun.id}/hapus`, { _csrf: tok });
  ok(r.status === 302 && /dihapus/.test(decodeURIComponent(r.headers.get('location') || '')), 'integrasi dihapus');
  ok(db.prepare('SELECT COUNT(*) AS c FROM integrasi_mutasi WHERE id=?').get(akun.id).c === 0, 'baris integrasi hilang dari DB');
  ok(db.prepare("SELECT COUNT(*) AS c FROM mutasi_bank WHERE sumber='moota'").get().c > 0, 'mutasi yang sudah tercatat tetap disimpan');
  wr = await kirimWebhook({ mutasi_id: 'Mt-900', nominal: 1234 }, { 'X-Moota-Token': 'SEC-MUTASI' });
  ok(wr.status === 404, 'webhook untuk integrasi terhapus → 404', String(wr.status));

  console.log('\n== 17) Log integrasi mencatat aktivitas mutasi ==');
  const log = db.prepare("SELECT * FROM log_integrasi WHERE layanan IN ('moota','generik') ORDER BY id DESC LIMIT 5").all();
  ok(log.length > 0, 'aktivitas webhook mutasi tercatat di log integrasi', String(log.length));
  ok(log.some(l => /mutasi|webhook/.test(String(l.aksi))), 'log memuat aksi webhook mutasi', JSON.stringify(log.map(l => l.aksi)));

  await vendor.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

// Uji form Pelanggan Baru (pasang baru):
//  1) User Mikrotik terisi otomatis = no. layanan (dan tersimpan di layanan.pppoe_user)
//  2) Nomor Kode Unik otomatis MELANJUTKAN angka terakhir (1 → 2 → 3 …)
//  3) "Kirim Tagihan = Ya" → invoice dibuat + WA template tagihan baru ke pelanggan
//  4) Centang "Kirim WhatsApp data pelanggan" → WA template data pelanggan ke pelanggan
//  5) Centang "Kirim WhatsApp ke Grup" → WA template pasang baru grup ke ID grup tujuan Pasang Baru
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6111';
const DATA_DIR = process.env.BC_DATA_DIR;
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 28444);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-PASANG-1' };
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
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device Pasang' } });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ server, state, close: () => new Promise(x => server.close(x)) })));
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
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const vendor = await mulaiVendor();
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const periode = new Date().toISOString().slice(0, 7);

  console.log('\n== Setup: akun WA, grup Pasang Baru, area, template ==');
  let r = await c.req('/admin/integrasi/whatsapp');
  let tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'CS Pasang', nomor: '628100000001', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`, sender: '628100000001'
  });
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/jadwal/pesan', { _csrf: tok, kanal: 'whatsapp', aktif: '1', interval_menit: '0', limit: '500', jam_mulai: '00:00', jam_selesai: '23:59' });
  r = await c.req('/admin/situs');
  tok = c.csrf(r.text);
  await c.post('/admin/situs', {
    _csrf: tok, nama: 'BillingNet Uji', tagline: '', website: 'https://contoh.id/billing', alamat: '', telepon: '',
    email: '', zona: 'Asia/Jakarta', portal_aktif: '1', portal_judul: 'Cek', portal_pesan: 'Isi'
  });
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  r = await c.req('/admin/area'); // halaman HARUS dibaca ulang agar area baru muncul
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];
  ok(!!areaId, 'area CIKONENG tersimpan', String(areaId));
  // grup tujuan Pasang Baru
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup NOC', id_1: '120363000000000001@g.us', tujuan_1: 'gangguan', status_1: '1',
    nama_2: 'Grup Pasang Baru', id_2: '120363000000000002@g.us', tujuan_2: 'pasang-baru', status_2: '1',
    nama_3: 'G3', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'G4', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'G5', id_5: '', tujuan_5: 'semua', status_5: '0'
  });
  ok(/ID grup WhatsApp disimpan/.test(loc(r)), 'grup tujuan Pasang Baru disiapkan');

  console.log('\n== Form pelanggan baru memuat kontrol baru ==');
  r = await c.req('/admin/pelanggan/baru');
  ok(r.status === 200, 'form pelanggan baru terbuka');
  ok(/Kirim WhatsApp Setelah Simpan/.test(r.text), 'blok "Kirim WhatsApp Setelah Simpan" ada');
  ok(/name="kirim_wa_pelanggan"/.test(r.text), 'centang kirim WA data pelanggan ada');
  ok(/name="kirim_wa_grup"/.test(r.text), 'centang kirim WA ke grup ada');
  ok(/name="kirim_tagihan"/.test(r.text), 'pilihan Kirim Tagihan (Ya/Tidak) ada');
  ok(/melanjutkan nomor terakhir paket yang dipilih/.test(r.text), 'hint kode unik menjelaskan melanjutkan nomor per paket');
  ok(/Dikosongkan = dibuat otomatis dari kode layanan/.test(r.text), 'hint user mikrotik otomatis dari no. layanan');

  console.log('\n== 1) User Mikrotik otomatis = no. layanan ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasang Satu', telepon: '081200000551', alamat: 'Jl Otomatis 1', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', tarif: '200000', jatuh_tempo: '10',
    kode_unik_aktif: '1', kode_unik_manual: '', pppoe_user: '', wa_form: '1', kirim_tagihan: '0',
    kirim_wa_pelanggan: '0', kirim_wa_grup: '0', mt_action: ''
  });
  ok(r.status === 302 && /ok=/.test(loc(r)), 'pelanggan 1 tersimpan', loc(r).slice(0, 160));
  const pel1 = db.prepare("SELECT * FROM pelanggan WHERE nama='Pasang Satu'").get();
  const lay1 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pel1.id);
  ok(lay1.pppoe_user === lay1.kode, 'user Mikrotik = no. layanan', `${lay1.pppoe_user} vs ${lay1.kode}`);
  ok(/^ckn\d{5}$/.test(lay1.kode), 'no. layanan sesuai kode area', lay1.kode);

  console.log('\n== 2) Kode unik melanjutkan angka terakhir ==');
  ok(Number(lay1.kode_unik) === 1, 'kode unik pertama = 1', String(lay1.kode_unik));
  /* Nomor kode unik dipisah PER PAKET → tanya nomor untuk paket 1. */
  r = await c.req('/admin/api/kode-unik?paket_id=1');
  let js = JSON.parse(r.text);
  ok(js.ok && js.kode === 2 && js.terakhir === 1, 'API menyarankan kode unik berikutnya paket 1 = 2', JSON.stringify(js));

  r = await c.req('/admin/pelanggan/baru?paket=1');
  ok(/name="kode_unik_manual"[^>]*value="2"/.test(r.text), 'form baru langsung terisi 2 (melanjutkan)', (r.text.match(/name="kode_unik_manual"[^>]*value="(\d+)"/) || []).join(' '));
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasang Dua', telepon: '081200000552', alamat: 'Jl Otomatis 2', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', tarif: '200000', jatuh_tempo: '10',
    kode_unik_aktif: '1', kode_unik_manual: '', wa_form: '1', kirim_tagihan: '0', kirim_wa_pelanggan: '0', kirim_wa_grup: '0', mt_action: ''
  });
  const pel2 = db.prepare("SELECT * FROM pelanggan WHERE nama='Pasang Dua'").get();
  const lay2 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pel2.id);
  ok(Number(lay2.kode_unik) === 2, 'kode unik pelanggan 2 = 2 (bukan acak)', String(lay2.kode_unik));
  ok(lay2.pppoe_user === lay2.kode, 'user Mikrotik pelanggan 2 = no. layanannya', `${lay2.pppoe_user} vs ${lay2.kode}`);

  r = await c.req('/admin/pelanggan/baru?paket=1');
  ok(/name="kode_unik_manual"[^>]*value="3"/.test(r.text), 'form berikutnya terisi 3');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasang Tiga', telepon: '081200000553', alamat: 'Jl Otomatis 3', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', tarif: '200000', jatuh_tempo: '10',
    kode_unik_aktif: '1', kode_unik_manual: '3', wa_form: '1', kirim_tagihan: '0', kirim_wa_pelanggan: '0', kirim_wa_grup: '0', mt_action: ''
  });
  const lay3 = db.prepare("SELECT l.* FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id WHERE p.nama='Pasang Tiga'").get();
  ok(Number(lay3.kode_unik) === 3, 'kode unik manual 3 tersimpan', String(lay3.kode_unik));
  js = JSON.parse((await c.req('/admin/api/kode-unik?paket_id=1')).text);
  ok(js.kode === 4 && js.terakhir === 3, 'API lanjut ke 4 setelah 3 terpakai (paket 1)', JSON.stringify(js));

  // kode unik duplikat ditolak
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Duplikat Kode', telepon: '081200000554', alamat: 'Jl', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', jatuh_tempo: '10',
    kode_unik_aktif: '1', kode_unik_manual: '3', wa_form: '1', kirim_tagihan: '0', kirim_wa_pelanggan: '0', kirim_wa_grup: '0', mt_action: ''
  });
  ok(/sudah dipakai layanan lain/.test(teks(r.text)), 'kode unik duplikat ditolak', teks(r.text).slice(0, 160));

  console.log('\n== 3) Kirim Tagihan = Ya → invoice + WA template tagihan baru ==');
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasang Tagihan', telepon: '081200000661', alamat: 'Jl Tagihan 1', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', tarif: '250000', jatuh_tempo: '10',
    kode_unik_aktif: '0', wa_form: '1', buat_tagihan_saat_simpan: '1', kirim_tagihan: '1', kirim_wa_pelanggan: '0', kirim_wa_grup: '0', mt_action: ''
  });
  ok(r.status === 302 && /Invoice/.test(loc(r)), 'invoice dibuat saat Kirim Tagihan = Ya', loc(r).slice(0, 200));
  ok(/Tagihan dikirim ke pelanggan/.test(loc(r)), 'pesan sukses menyebut tagihan dikirim', loc(r).slice(0, 240));
  const pelT = db.prepare("SELECT * FROM pelanggan WHERE nama='Pasang Tagihan'").get();
  const layT = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelT.id);
  const inv = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? AND periode=?').get(layT.id, periode);
  ok(!!inv, 'tagihan periode berjalan tersimpan', JSON.stringify(inv && { n: inv.nomor, t: inv.total }));
  const waTagihan = vendor.state.terkirim.filter(m => m.to === '6281200000661');
  ok(waTagihan.length === 1, 'satu WhatsApp terkirim ke pelanggan', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(waTagihan[0] && /Jatuh Tempo Pembayaran|tagihan internet|Tagihan/i.test(waTagihan[0].body), 'isi memakai template tagihan baru', (waTagihan[0] || {}).body?.slice(0, 100));
  ok(waTagihan[0] && new RegExp(inv.nomor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(waTagihan[0].body) || /Rp ?250\.000/.test((waTagihan[0] || {}).body), 'nominal/invoice masuk ke pesan');
  ok(waTagihan[0] && !/\{[a-z_]+\}/.test(waTagihan[0].body), 'variabel template sudah diganti');

  // Kirim Tagihan = Tidak → tidak ada WA tagihan
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Tanpa Tagihan', telepon: '081200000662', alamat: 'Jl', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', jatuh_tempo: '10',
    kode_unik_aktif: '0', wa_form: '1', kirim_tagihan: '0', kirim_wa_pelanggan: '0', kirim_wa_grup: '0', mt_action: ''
  });
  ok(r.status === 302, 'pelanggan tanpa kirim tagihan tersimpan');
  ok(vendor.state.terkirim.length === 0, 'tidak ada WA tagihan saat Kirim Tagihan = Tidak', JSON.stringify(vendor.state.terkirim.map(m => m.to)));

  console.log('\n== 4) Centang "Kirim WhatsApp data pelanggan" ==');
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasang Data WA', telepon: '081200000771', alamat: 'Jl Data 1', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', tarif: '200000', jatuh_tempo: '10',
    kode_unik_aktif: '0', wa_form: '1', kirim_tagihan: '0', kirim_wa_pelanggan: '1', kirim_wa_grup: '0', mt_action: ''
  });
  ok(r.status === 302 && /WA:/.test(loc(r)), 'pesan otomatis dijalankan', loc(r).slice(0, 200));
  const waData = vendor.state.terkirim.filter(m => m.to === '6281200000771');
  ok(waData.length === 1, 'WA data pelanggan terkirim ke pelanggan', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(waData[0] && /SELAMAT DATANG[\s\S]*Pasang Data WA/i.test(waData[0].body), 'memakai template data pelanggan (pelanggan_baru)', (waData[0] || {}).body?.slice(0, 90));
  ok(waData[0] && /Password\s*:/.test(waData[0].body), 'user & password PPPoE masuk ke pesan');
  ok(vendor.state.terkirim.filter(m => /@g\.us$/.test(m.to)).length === 0, 'grup tidak dikirimi karena centang grup mati');

  // centang mati → tidak ada WA
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasang Tanpa WA', telepon: '081200000772', alamat: 'Jl', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', jatuh_tempo: '10',
    kode_unik_aktif: '0', wa_form: '1', kirim_tagihan: '0', kirim_wa_pelanggan: '0', kirim_wa_grup: '0', mt_action: ''
  });
  ok(vendor.state.terkirim.length === 0, 'centang data pelanggan mati → tidak ada WA', JSON.stringify(vendor.state.terkirim.map(m => m.to)));

  console.log('\n== 5) Centang "Kirim WhatsApp ke Grup" ==');
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasang Grup WA', telepon: '081200000881', alamat: 'Jl Grup 1', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', tarif: '200000', jatuh_tempo: '10',
    kode_unik_aktif: '0', wa_form: '1', kirim_tagihan: '0', kirim_wa_pelanggan: '0', kirim_wa_grup: '1', mt_action: ''
  });
  const keGrup = vendor.state.terkirim.filter(m => m.to === '120363000000000002@g.us');
  ok(keGrup.length === 1, 'WA terkirim ke ID grup tujuan Pasang Baru', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(keGrup[0] && /PENDAFTARAN PASANG BARU/.test(keGrup[0].body), 'memakai template pasang baru grup', (keGrup[0] || {}).body?.slice(0, 90));
  ok(keGrup[0] && /Pasang Grup WA/.test(keGrup[0].body), 'nama pelanggan masuk ke pesan grup');
  ok(vendor.state.terkirim.filter(m => m.to === '120363000000000001@g.us').length === 0, 'grup Gangguan tidak menerima');

  console.log('\n== Ketiga centang aktif bersamaan ==');
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasang Lengkap', telepon: '081200000991', alamat: 'Jl Lengkap 1', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', tarif: '300000', jatuh_tempo: '10',
    kode_unik_aktif: '1', wa_form: '1', buat_tagihan_saat_simpan: '1', kirim_tagihan: '1', kirim_wa_pelanggan: '1', kirim_wa_grup: '1', mt_action: ''
  });
  const kePelanggan = vendor.state.terkirim.filter(m => m.to === '6281200000991');
  const keGrupLengkap = vendor.state.terkirim.filter(m => m.to === '120363000000000002@g.us');
  ok(kePelanggan.length === 2, 'pelanggan menerima 2 pesan (data pelanggan + tagihan)', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(kePelanggan.some(m => /SELAMAT DATANG[\s\S]*Pasang Lengkap/i.test(m.body)), 'pesan data pelanggan ada');
  ok(kePelanggan.some(m => /Rp ?300\.000|tagihan/i.test(m.body)), 'pesan tagihan ada');
  ok(keGrupLengkap.length === 1, 'grup Pasang Baru menerima 1 pesan');
  ok(/WA:/.test(loc(r)), 'ringkasan flash menyebut pengiriman WA', loc(r).slice(0, 240));

  console.log('\n== Kirim Tagihan pada pelanggan kedua (invoice sudah ada) tidak dobel ==');
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasang Ulang', telepon: '081200000992', alamat: 'Jl', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', jatuh_tempo: '10',
    kode_unik_aktif: '0', wa_form: '1', buat_tagihan_saat_simpan: '1', kirim_tagihan: '1', kirim_wa_pelanggan: '0', kirim_wa_grup: '0', mt_action: ''
  });
  const pelU = db.prepare("SELECT * FROM pelanggan WHERE nama='Pasang Ulang'").get();
  const layU = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelU.id);
  ok(db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE layanan_id=?').get(layU.id).c === 1, 'hanya satu invoice per periode (tidak dobel)');
  ok(vendor.state.terkirim.filter(m => m.to === '6281200000992').length === 1, 'tagihan tetap terkirim ke pelanggan baru');

  await vendor.close();
  db.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error(e); process.exit(1); });

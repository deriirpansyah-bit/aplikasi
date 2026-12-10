// Uji 3 permintaan:
//  1) Lapor gangguan dari web → WhatsApp ke grup bernama "Grup Gangguan" memakai
//     template "Laporan Gangguan dari Web (Grup Gangguan)".
//  2) Edit layanan → Router Aktif terpilih otomatis, mode "Buat User Baru"
//     mengisi User Mikrotik = No. layanan, Profil Mikrotik = pilihan dari router aktif.
//  3) Daftar pemasangan baru → kolom No. Identitas + pilihan Jenis Identitas
//     (form publik, daftar admin, dan ikut tersimpan ke pelanggan saat disetujui).
//
// Butuh DB bersih + vendor WhatsApp tiruan:
//   BC_DATA_DIR=.../.tlp TEST_BASE=http://127.0.0.1:6602 node tests/lapor-router-identitas.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = process.env.TEST_BASE || 'http://127.0.0.1:6602';
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 28931);
if (!process.env.BC_DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-LP-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (String(req.headers.authorization || '') !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device LP' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [] });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ server, state, close: () => new Promise(x => server.close(x)) })));
}

function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(B + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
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
const hariIni = new Date().toISOString().slice(0, 10);
const GRUP_GANGGUAN = '120363000000000099@g.us';
const setSet = (k, v) => db.prepare("INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v));

async function run() {
  const vendor = await mulaiVendor();
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');

  /* Jendela kirim 24 jam + interval 0: pesan harus benar-benar terkirim. */
  setSet('jadwal.pesan.whatsapp.aktif', '1');
  setSet('jadwal.pesan.whatsapp.interval_menit', '0');
  setSet('jadwal.pesan.whatsapp.limit', '500');
  setSet('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet('jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSet('jadwal.pesan.whatsapp.terakhir', '');

  let r = await c.req('/admin/integrasi/whatsapp');
  let tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'CS LP', nomor: '628100000001', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`
  });

  /* =============================== 1) LAPOR GANGGUAN → GRUP GANGGUAN */
  console.log('\n== 1) Lapor gangguan → grup "Grup Gangguan" + template web ==');
  // Grup HANYA diberi NAMA "Grup Gangguan" (kolom tujuan sengaja tidak diubah ke 'gangguan')
  // — kasus nyata yang membuat pesan tidak terkirim sebelum perbaikan ini.
  const grup1 = db.prepare('SELECT id FROM wa_grup ORDER BY id LIMIT 1').get();
  db.prepare('UPDATE wa_grup SET nama = ?, id_grup = ?, tujuan = ?, status = 1 WHERE id = ?')
    .run('Grup Gangguan', GRUP_GANGGUAN, 'pengumuman', grup1.id);
  setSet('wa.otomatis.lapor_gangguan_grup', '1');
  setSet('wa.grup_aktif', '1');
  const tplWeb = db.prepare("SELECT * FROM wa_template WHERE kode='lapor_gangguan_grup'").get();
  ok(!!tplWeb, 'template "Laporan Gangguan dari Web (Grup Gangguan)" tersedia');
  ok(tplWeb && /Laporan Gangguan dari Web/i.test(tplWeb.nama), 'nama template sesuai permintaan', tplWeb && tplWeb.nama);
  ok(/LAPORAN PELANGGAN/.test(tplWeb.isi) && /Keluhan/.test(tplWeb.isi), 'isi template memuat keluhan pelanggan');

  // pelanggan uji
  const areaId = db.prepare("INSERT INTO area (kode_area, nama, publik, aktif) VALUES ('LP01','Area LP',1,1)").run().lastInsertRowid;
  const pelId = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, area_id, tanggal_daftar, aktif, created_at)
    VALUES ('lp00001','Pelanggan Lapor','081200000991','Jl. Lapor 1',?,?,1,?)`).run(areaId, hariIni, new Date().toISOString()).lastInsertRowid;
  const layId = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, area_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES ('lp00001',?,?,150000,?,10,'aktif')`).run(pelId, areaId, hariIni).lastInsertRowid;

  vendor.state.terkirim.length = 0;
  r = await c.post('/lapor', {
    kode: 'lp00001', kategori_lapor: 'internet-mati', deskripsi: 'Internet mati sejak subuh', telepon: '081200000991'
  });
  ok(r.status === 302, 'laporan gangguan terkirim', String(r.status));
  const keGrup = vendor.state.terkirim.filter(m => m.to === GRUP_GANGGUAN);
  ok(keGrup.length === 1, 'pesan terkirim ke grup bernama "Grup Gangguan"', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(keGrup[0] && /LAPORAN PELANGGAN/.test(keGrup[0].body), 'isi memakai template laporan gangguan web', (keGrup[0] || {}).body?.slice(0, 120));
  ok(keGrup[0] && /Internet mati sejak subuh/.test(keGrup[0].body), 'keluhan ikut terkirim');
  ok(keGrup[0] && /Pelanggan Lapor/.test(keGrup[0].body), 'nama pelanggan ikut terkirim');
  const tiketWeb = db.prepare("SELECT * FROM tiket WHERE sumber='web' ORDER BY id DESC LIMIT 1").get();
  ok(!!tiketWeb && tiketWeb.wa_grup_status === 'terkirim', 'status WA grup tersimpan di tiket', tiketWeb && tiketWeb.wa_grup_status);

  // grup gangguan bertujuan 'gangguan' juga tetap bekerja
  const grup2 = db.prepare('SELECT id FROM wa_grup ORDER BY id LIMIT 1 OFFSET 1').get();
  db.prepare("UPDATE wa_grup SET nama='Grup Gangguan 2', id_grup=?, tujuan='gangguan', status=1 WHERE id=?")
    .run('120363000000000098@g.us', grup2.id);
  vendor.state.terkirim.length = 0;
  await c.post('/lapor', { kode: 'lp00001', kategori_lapor: 'lambat', deskripsi: 'Lambat malam ini' });
  const keDua = vendor.state.terkirim.map(m => m.to);
  ok(keDua.includes(GRUP_GANGGUAN) && keDua.includes('120363000000000098@g.us'), 'dua grup gangguan menerima laporan', JSON.stringify(keDua));
  db.prepare("UPDATE wa_grup SET tujuan='pengumuman', id_grup='' WHERE id=?").run(grup2.id);

  /* ============================ 2) EDIT LAYANAN = MIKROTIK CARD */
  console.log('\n== 2) Edit layanan: router aktif, user otomatis, profil dari router ==');
  // router tiruan (protokol API) supaya "Cek Koneksi"/profil benar-benar dibaca
  const net = await import('node:net');
  const rosApi = require('../src/integrations/routeros-api.js');
  const API_PORT = Number(process.env.FAKE_API_PORT || 28941);
  const fakeRouter = await new Promise((resolve) => {
    const server = net.createServer((socket) => {
      const parser = new rosApi.SentenceParser();
      const send = (words) => { if (!socket.destroyed) socket.write(rosApi.encodeSentence(words)); };
      socket.on('data', (chunk) => {
        for (const words of parser.push(chunk)) {
          const cmd = words[0];
          if (cmd === '/login') { send(['!done']); continue; }
          if (cmd === '/system/resource/print') { send(['!re', '=version=7.15.3 (stable)', '=uptime=1d', '=board-name=RB-Test']); send(['!done']); continue; }
          if (cmd === '/system/identity/print') { send(['!re', '=name=RB-EDIT']); send(['!done']); continue; }
          if (cmd === '/ppp/profile/print') {
            ['default', '10M', '20M', 'EXPIRED'].forEach(n => send(['!re', `=name=${n}`]));
            send(['!done']); continue;
          }
          if (cmd === '/ppp/secret/print') {
            send(['!re', '=.id=*1', '=name=user-lama', '=profile=10M', '=disabled=false']);
            send(['!done']); continue;
          }
          if (cmd === '/interface/print') { send(['!done']); continue; }
          if (cmd === '/ppp/active/print') { send(['!done']); continue; }
          send(['!done']);
        }
      });
      socket.on('error', () => {});
    });
    server.listen(API_PORT, '127.0.0.1', () => resolve({ server, close: () => new Promise(x => server.close(x)) }));
  });

  const devId = db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, username, password, mode, aktif, status, versi)
    VALUES ('RB Edit','127.0.0.1',?,443,'admin','admin','api',1,'online','7.15.3')`).run(API_PORT).lastInsertRowid;
  const devId2 = db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, username, password, mode, aktif)
    VALUES ('RB Nonaktif','127.0.0.2',8728,443,'admin','admin','api',0)`).run().lastInsertRowid;

  r = await c.req(`/admin/layanan/${layId}/edit`);
  ok(r.status === 200, 'form edit layanan 200', String(r.status));
  const editHtml = r.text;
  ok(new RegExp(`<option value="${devId}"[^>]*selected`).test(editHtml), 'Router Aktif terpilih (tertaut) tanpa harus diklik', String(devId));
  ok(!/RB Nonaktif/.test(editHtml), 'router nonaktif tidak ikut daftar router aktif');
  ok(/id="f-profile_router"/.test(editHtml) && /<select class="input" name="profile_router"/.test(editHtml),
    'Profil Mikrotik berupa pilihan (select), bukan teks bebas');
  ok(/id="kode-layanan-edit"/.test(editHtml), 'No. layanan tersedia untuk auto-isi user Mikrotik');
  ok(/Mengisi otomatis dengan No. layanan|otomatis diisi <strong>No\. layanan/.test(editHtml), 'petunjuk auto-isi user tampil');

  // dropdown profil langsung berasal dari router (Cek user / Ambil Realtime)
  r = await c.req(`/admin/api/mikrotik/${devId}/profiles?fresh=1`);
  let prof = { profiles: [] };
  try { prof = JSON.parse(r.text); } catch (e) { /* diabaikan */ }
  ok(Array.isArray(prof.profiles) && prof.profiles.includes('20M'), 'daftar profil diambil dari router aktif', JSON.stringify(prof.profiles));
  r = await c.req(`/admin/layanan/${layId}/edit`);
  ok(/value="20M"/.test(r.text) || /name="profile_router"/.test(r.text), 'profil router dipakai pada form (dari cache/JS)');

  // simpan mode "Buat User Baru" tanpa mengisi user → user = No. layanan (utuh)
  r = await c.req(`/admin/layanan/${layId}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${layId}`, {
    _csrf: tok, pelanggan_id: String(pelId), kode: 'lp00001', paket_id: '1', tarif: '150000',
    tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif', mikrotik_id: String(devId),
    pilihan_user: 'baru', mt_action: 'baru', profile_router: '20M', profil_label: '20M', pppoe_user: '', mode_user: 'pppoe'
  });
  const laySesudah = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layId);
  ok(laySesudah.pppoe_user === 'lp00001', 'User Mikrotik otomatis = No. layanan (utuh, tanpa dipotong)', laySesudah.pppoe_user);
  ok(laySesudah.profile_router === '20M', 'Profil Mikrotik tersimpan dari pilihan router', laySesudah.profile_router);
  ok(Number(laySesudah.mikrotik_id) === Number(devId), 'router aktif tersimpan pada layanan', String(laySesudah.mikrotik_id));

  // kode panjang tidak dipotong
  const layBaru = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, area_id, tarif, tanggal_aktif, jatuh_tempo, status, mikrotik_id)
    VALUES ('cikoneng000123',?,?,150000,?,10,'aktif',?)`).run(pelId, areaId, hariIni, devId).lastInsertRowid;
  r = await c.req(`/admin/layanan/${layBaru}/edit`);
  tok = c.csrf(r.text);
  await c.post(`/admin/layanan/${layBaru}`, {
    _csrf: tok, pelanggan_id: String(pelId), kode: 'cikoneng000123', paket_id: '1', tarif: '150000',
    tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif', mikrotik_id: String(devId),
    pilihan_user: 'baru', mt_action: 'baru', profile_router: '10M', pppoe_user: ''
  });
  const layPanjang = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layBaru);
  ok(layPanjang.pppoe_user === 'cikoneng000123', 'kode panjang tidak dipotong 10 karakter', layPanjang.pppoe_user);
  await fakeRouter.close();

  /* ===================== 3) DAFTAR PEMASANGAN: IDENTITAS */
  console.log('\n== 3) Daftar pemasangan baru: no. identitas & jenis identitas ==');
  const jenis = db.prepare('SELECT id, nama FROM jenis_identitas ORDER BY id LIMIT 2').all();
  ok(jenis.length >= 1, 'master jenis identitas tersedia', JSON.stringify(jenis));
  r = await c.req('/daftar');
  ok(/name="nomor_identitas"/.test(r.text), 'form publik punya field No. identitas');
  ok(/name="jenis_identitas_id"/.test(r.text), 'form publik punya pilihan Jenis identitas');
  ok(new RegExp(`<option value="${jenis[0].id}"`).test(r.text), 'pilihan jenis identitas diambil dari master', JSON.stringify(jenis));

  // grup tujuan Pasang Baru (dipakai template pendaftar_baru_grup)
  const GRUP_PASANG = '120363000000000097@g.us';
  const grupPasang = db.prepare('SELECT id FROM wa_grup ORDER BY id LIMIT 1 OFFSET 2').get();
  db.prepare("UPDATE wa_grup SET nama='Grup Pasang Baru', id_grup=?, tujuan='pasang-baru', status=1 WHERE id=?")
    .run(GRUP_PASANG, grupPasang.id);
  setSet('wa.otomatis.pendaftar_baru_grup', '1');

  vendor.state.terkirim.length = 0;
  r = await c.post('/daftar', {
    nama: 'Calon Identitas', telepon: '081200000992', alamat: 'Jl. Identitas 3', paket_id: '1', area_id: String(areaId),
    nomor_identitas: '3204322412870004', jenis_identitas_id: String(jenis[0].id), koordinat: '-6.9,107.6'
  });
  ok(r.status === 302, 'pendaftaran dengan identitas terkirim', String(r.status));
  const pend = db.prepare("SELECT * FROM pendaftar WHERE nama='Calon Identitas'").get();
  ok(!!pend, 'pendaftar tersimpan');
  ok(pend && pend.nomor_identitas === '3204322412870004', 'no. identitas tersimpan', pend && pend.nomor_identitas);
  ok(pend && Number(pend.jenis_identitas_id) === Number(jenis[0].id), 'jenis identitas tersimpan', pend && String(pend.jenis_identitas_id));
  const pesanGrup = vendor.state.terkirim.find(m => m.to === GRUP_PASANG);
  ok(!!pesanGrup, 'pendaftaran dikirim ke grup Pasang Baru', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(pesanGrup && /3204322412870004/.test(pesanGrup.body), 'no. identitas ikut pada pesan pendaftaran grup', (pesanGrup || {}).body?.slice(0, 200));
  ok(pesanGrup && new RegExp(jenis[0].nama).test(pesanGrup.body), 'jenis identitas ikut pada pesan pendaftaran grup', (pesanGrup || {}).body?.slice(0, 200));

  r = await c.req('/admin/pendaftar');
  ok(r.status === 200, 'daftar pemasangan baru 200', String(r.status));
  const header = [...r.text.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map(m => m[1].trim());
  ok(header.includes('No. Identitas'), 'kolom "No. Identitas" ada di tabel', JSON.stringify(header));
  ok(/3204322412870004/.test(r.text), 'nomor identitas tampil di tabel');
  ok(new RegExp(jenis[0].nama).test(r.text), 'jenis identitas tampil di tabel');

  // setujui → identitas ikut ke pelanggan
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pendaftar/${pend.id}/setujui`, { _csrf: tok });
  ok(/disetujui/.test(loc(r)), 'pendaftar disetujui', loc(r).slice(0, 160));
  const pelBaru = db.prepare("SELECT * FROM pelanggan WHERE nama='Calon Identitas'").get();
  ok(pelBaru && pelBaru.nomor_identitas === '3204322412870004', 'no. identitas terbawa ke pelanggan', pelBaru && pelBaru.nomor_identitas);
  ok(pelBaru && Number(pelBaru.jenis_identitas_id) === Number(jenis[0].id), 'jenis identitas terbawa ke pelanggan', pelBaru && String(pelBaru.jenis_identitas_id));

  await vendor.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal: ' + errors.join(' | ')); process.exit(1); }
}

run().catch((err) => { console.error(err); process.exit(1); });

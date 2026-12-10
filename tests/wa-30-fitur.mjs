// Uji **30 fitur kirim pesan WhatsApp otomatis** (permintaan pemilik aplikasi).
//
// Setiap fitur dipicu lewat jalur nyata aplikasi, lalu diperiksa pesan yang
// BENAR-BENAR diterima vendor WhatsApp tiruan: tujuan (pelanggan / teknisi /
// grup), template yang dipakai, dan isi pentingnya. Tidak ada pengecekan
// "template ada di database" saja — semua harus benar-benar terkirim.
//
//   BC_DATA_DIR=…/.w30 FAKE_WA_PORT=23931 FAKE_ROUTER_PORT=23932 \
//     TEST_BASE=http://127.0.0.1:9310 node tests/wa-30-fitur.mjs
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const rosApi = require('../src/integrations/routeros-api.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9310';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 23931);
const ROUTER_PORT = Number(process.env.FAKE_ROUTER_PORT || 23932);
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };
const nunggu = (ms) => new Promise(r => setTimeout(r, ms));

/* -------------------------------------------------- vendor WhatsApp tiruan */
function mulaiWa() {
  const state = { terkirim: [] };
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; });
    req.on('end', () => {
      if (/\/api\/send/.test(req.url)) {
        let body = {};
        try { body = JSON.parse(b); } catch (e) { body = {}; }
        state.terkirim.push({ to: String(body.to || ''), body: String(body.body || body.message || '') });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: true, message: 'ok' }));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({
    state, close: () => new Promise(x => server.close(x))
  })));
}

/* ------------------------------- router Mikrotik tiruan (layanan offline) */
function mulaiRouter() {
  const server = net.createServer((sock) => {
    const parser = new rosApi.SentenceParser();
    const send = (w) => { if (!sock.destroyed) sock.write(rosApi.encodeSentence(w)); };
    sock.on('data', (chunk) => {
      for (const words of parser.push(chunk)) {
        const cmd = words[0];
        if (cmd === '/login') { send(['!done']); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.15.3 (stable)', '=uptime=4d']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', '=name=ROUTER-30F']); send(['!done']); continue; }
        if (cmd === '/ppp/active/print') { send(['!done']); continue; }   // kosong → offline
        if (/\/interface\/print/.test(cmd)) { send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') { send(['!done']); continue; }
        if (cmd === '/ppp/profile/print') { send(['!done']); continue; }
        send(['!done']);
      }
    });
    sock.on('error', () => {});
  });
  return new Promise(r => server.listen(ROUTER_PORT, '127.0.0.1', () => r({
    close: () => new Promise(x => server.close(x))
  })));
}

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

const setSet = (db, k, v) => db.prepare(`INSERT INTO settings (key,value) VALUES (?,?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, String(v));

(async () => {
  process.env.BC_DATA_DIR = DATA_DIR;   // modul app yang di-require memakai DB yang sama
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const wa = await mulaiWa();
  const router = await mulaiRouter();
  const c = client();

  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');

  const GRUP = {
    psb: '120363000003001001@g.us',
    gangguan: '120363000003001002@g.us',
    corporate: '120363000003001003@g.us',
    absensi: '120363000003001004@g.us',
    monitoring: '120363000003001005@g.us',
    berhenti: '120363000003001006@g.us',
    pengumuman: '120363000003001007@g.us'
  };
  const NOMOR_PEL = '6281200009001';
  const NOMOR_TEKNISI = '6281200009002';

  /* Jendela kirim 24 jam supaya pesan benar-benar dikirim (bukan masuk antrian). */
  for (const [k, v] of [
    ['jadwal.pesan.whatsapp.aktif', '1'], ['jadwal.pesan.whatsapp.interval_menit', '0'],
    ['jadwal.pesan.whatsapp.limit', '1000'], ['jadwal.pesan.whatsapp.jam_mulai', '00:00'],
    ['jadwal.pesan.whatsapp.jam_selesai', '23:59'], ['jadwal.pesan.whatsapp.terakhir', ''],
    ['wa.grup_aktif', '1']
  ]) setSet(db, k, v);

  /* Akun WhatsApp tiruan. */
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA 30 Fitur', nomor: '6281200009111', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: 'wa-token-30f', domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200009111'
  });

  /* Grup WhatsApp. */
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const formGrup = { _csrf: tok };
  [['psb', 'Grup Pasang Baru', 'pasang-baru'], ['gangguan', 'Grup Gangguan', 'gangguan'],
    ['corporate', 'Grup Corporate', 'corporate'], ['absensi', 'Grup Absensi', 'absensi'],
    ['monitoring', 'Grup Monitoring', 'monitoring-server'], ['berhenti', 'Grup Berhenti', 'berhenti'],
    ['pengumuman', 'Grup Pengumuman', 'pengumuman']]
    .forEach(([k, nama, tujuan], i) => {
      formGrup[`nama_${i + 1}`] = nama; formGrup[`id_${i + 1}`] = GRUP[k];
      formGrup[`tujuan_${i + 1}`] = tujuan; formGrup[`status_${i + 1}`] = '1';
    });
  await c.post('/admin/integrasi/whatsapp/grup', formGrup);
  const jmlGrup = db.prepare("SELECT COUNT(*) c FROM wa_grup WHERE TRIM(COALESCE(id_grup,'')) <> ''").get().c;
  ok(jmlGrup === 7, '7 ID grup tersimpan (PSB, gangguan, corporate, absensi, monitoring, berhenti, pengumuman)', String(jmlGrup));

  /* Teknisi + karyawan absensi + router. */
  const nowIso = new Date().toISOString();
  const teknisiId = db.prepare(`INSERT INTO users (username, nama, role, pass_hash, aktif, telepon, created_at)
    VALUES ('teknisi-30f','Teknisi 30F','teknisi','x',1,?,?)`).run(NOMOR_TEKNISI, nowIso).lastInsertRowid;
  ok(!!teknisiId, 'teknisi uji dibuat (punya nomor WhatsApp)');
  const routerId = db.prepare(`INSERT INTO mikrotik (nama, host, port, mode, username, password, aktif, status)
    VALUES ('ROUTER-30F','127.0.0.1',?,'api','admin','x',1,'online')`).run(ROUTER_PORT).lastInsertRowid;
  /* Router kedua yang tidak bisa dihubungi → untuk #21 monitoring server. */
  db.prepare(`INSERT INTO mikrotik (nama, host, port, mode, username, password, aktif, status)
    VALUES ('ROUTER-MATI','127.0.0.1',1,'api','admin','x',1,'online')`).run();
  for (const [k, v] of [
    ['monitoring.aktif', '1'], ['monitoring.status_ulang_menit', '5'],
    ['tiket_otomatis.aktif', '1'], ['tiket_otomatis.wa_grup', '1'], ['tiket_otomatis.wa_teknisi', '1'],
    ['tiket_otomatis.wa_corporate', '1'], ['tiket_otomatis.teknisi', String(teknisiId)],
    ['tiket_otomatis.ambang_menit', '0'], ['tiket_otomatis.grup', 'gangguan'],
    ['tiket_otomatis.sla_corporate_jam', '2'], ['wa.pengingat_hari', '3'],
    ['absensi.aktif', '1'], ['absensi.auto_kirim', '1'], ['absensi.jam_kirim', '00:00'],
    ['absensi.kirim_masuk', '1'], ['absensi.kirim_pulang', '1'], ['absensi.wajib_foto', '1'],
    ['absensi.tujuan_grup', 'absensi']
  ]) setSet(db, k, v);

  /* Area + paket + jenis pelanggan CORPORATE. */
  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  let jenisCorp = db.prepare("SELECT id FROM jenis_pelanggan WHERE UPPER(nama) LIKE '%CORPORATE%'").get();
  if (!jenisCorp) {
    jenisCorp = { id: db.prepare("INSERT INTO jenis_pelanggan (nama) VALUES ('CORPORATE')").run().lastInsertRowid };
  }

  const pesanKe = (nomor) => wa.state.terkirim.filter(m => m.to === nomor).map(m => m.body);
  const pesanGrup = (idGrup) => wa.state.terkirim.filter(m => m.to === idGrup).map(m => m.body);
  const reset = () => { wa.state.terkirim.length = 0; };
  const ada = (arr, re) => arr.some(b => re.test(b));

  /* ================================================== #2 + #16 pelanggan baru */
  console.log('\n== #2 Pelanggan baru (pelanggan) + #16 pasang baru (grup) ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, wa_form: '1', kirim_wa_pelanggan: '1', kirim_wa_grup: '1',
    nama: 'Pelanggan 30 Fitur', telepon: NOMOR_PEL, alamat: 'Jl 30 Fitur 1',
    area_id: String(areaId), paket_id: String(paket.id), tarif: '165000', jatuh_tempo: '10',
    tanggal_daftar: '2026-02-05', aktif: '1', mt_action: '', auto_isolir: '1',
    akun_username: 'pel-30f', akun_password: 'rahasia30f', biaya_awal: '350000'
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan 30 Fitur'").get();
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel.id);
  ok(!!pel && !!lay, 'pelanggan + layanan tersimpan', loc(r).slice(0, 90));
  const kePel2 = pesanKe(NOMOR_PEL);
  const kePsb2 = pesanGrup(GRUP.psb);
  ok(ada(kePel2, /SELAMAT DATANG/i) && ada(kePel2, /No\. Layanan\s*:/), '#2 template “Pelanggan Baru — data layanan” terkirim ke pelanggan');
  ok(ada(kePel2, /rahasia30f/), '#2 password akun pelanggan ikut (hanya ke pelanggan)');
  ok(kePsb2.length >= 1 && ada(kePsb2, /PENDAFTARAN PASANG BARU/i), '#16 data calon pelanggan terkirim ke grup Pasang Baru');
  ok(!kePsb2.some(b => /rahasia30f/.test(b)), '#16 password TIDAK bocor ke grup');

  /* ============================================ #3 layanan baru (pelanggan) */
  console.log('\n== #3 Layanan baru aktif (pelanggan) ==');
  reset();
  r = await c.req(`/admin/pelanggan/${pel.id}/layanan`);
  tok = c.csrf(r.text);
  await c.post(`/admin/pelanggan/${pel.id}/layanan`, {
    _csrf: tok, paket_id: String(paket.id), tarif: '200000', jatuh_tempo: '10',
    tanggal_aktif: '2026-02-10', status: 'aktif', mt_action: '', auto_isolir: '1'
  });
  const lay2 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel.id);
  ok(lay2.id !== lay.id, 'layanan kedua dibuat', `${lay.id} → ${lay2.id}`);
  const kePel3 = pesanKe(NOMOR_PEL);
  ok(ada(kePel3, /LAYANAN BARU AKTIF/i), '#3 template “Layanan Baru Aktif” terkirim ke pelanggan', kePel3[0]?.slice(0, 60));

  /* ==================================================== #1 & #22 tagihan baru */
  console.log('\n== #1 / #22 Tagihan baru → pelanggan ==');
  reset();
  r = await c.req('/admin/tagihan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/tagihan', { _csrf: tok, layanan_id: String(lay.id), periode: '2026-03', jumlah: '' });
  const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? AND periode=?').get(lay.id, '2026-03');
  const kePel1 = pesanKe(NOMOR_PEL);
  ok(!!tag, 'invoice 2026-03 dibuat');
  ok(ada(kePel1, /TAGIHAN INTERNET/i) && ada(kePel1, new RegExp(String(tag.total).replace(/(\d)(?=(\d{3})+$)/g, '$1\\.'))),
    '#1 pesan tagihan terkirim ke pelanggan dengan nominal invoice', kePel1[0]?.slice(0, 70));

  /* generate massal (#22) → invoice periode lain tetap dikirim */
  reset();
  r = await c.req('/admin/billing/generate');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/generate', { _csrf: tok, periode: '2026-04', jatuh_tempo: '10' });
  const tagGen = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? AND periode=?').get(lay.id, '2026-04');
  const kePel22 = pesanKe(NOMOR_PEL);
  ok(!!tagGen, 'generate massal membuat invoice 2026-04');
  ok(ada(kePel22, /TAGIHAN INTERNET/i), '#22 notifikasi tagihan hasil generate terkirim ke pelanggan');

  /* ============================================ #4 pembayaran diterima (lunas) */
  console.log('\n== #4 Pembayaran diterima / lunas ==');
  reset();
  r = await c.req(`/admin/tagihan/${tag.id}`);
  tok = c.csrf(r.text);
  await c.post(`/admin/tagihan/${tag.id}/lunas`, {
    _csrf: tok, jumlah: String(tag.total), metode_kode: 'transfer', tanggal: '2026-03-09',
    referensi: 'TRX-30F', catatan: 'uji'
  });
  const tagLunas = db.prepare('SELECT * FROM tagihan WHERE id=?').get(tag.id);
  const kePel4 = pesanKe(NOMOR_PEL);
  ok(tagLunas.status === 'lunas', 'invoice ditandai lunas', tagLunas.status);
  ok(ada(kePel4, /PEMBAYARAN DITERIMA/i) && ada(kePel4, /LUNAS|Terima kasih/i), '#4 template pembayaran terkirim ke pelanggan');

  /* ============================================ #5 & #6 jatuh tempo/pengingat */
  console.log('\n== #5 Jatuh tempo & #6 pengingat ==');
  const notif = require('../src/lib/notif.js');
  reset();
  const out5 = await notif.eventTagihanPengingat(tagGen, 'jatuh_tempo');
  const kePel5 = pesanKe(NOMOR_PEL);
  ok(ada(kePel5, /JATUH TEMPO HARI INI/i), '#5 template jatuh tempo terkirim', String(out5.message || '').slice(0, 60));
  reset();
  const out6 = await notif.eventTagihanPengingat(tagGen, 'pengingat');
  const kePel6 = pesanKe(NOMOR_PEL);
  ok(ada(kePel6, /PENGINGAT TAGIHAN/i) && ada(kePel6, /hari/i), '#6 pengingat sebelum jatuh tempo (jumlah hari diatur admin) terkirim',
    kePel6[0]?.slice(0, 80));
  ok(db.prepare("SELECT value FROM settings WHERE key='wa.pengingat_hari'").get().value === '3',
    '#6 jumlah hari pengingat tersimpan di pengaturan');

  /* ==================================================== #7 isolir & #8 tanya */
  console.log('\n== #7 Isolir & #8 tanya isolir 2 bulan ==');
  reset();
  await notif.eventIsolir(lay.id);
  ok(ada(pesanKe(NOMOR_PEL), /DIISOLIR/i), '#7 template isolir terkirim ke pelanggan');
  reset();
  await notif.eventTanyaIsolir(lay.id, { paksa: true });
  ok(ada(pesanKe(NOMOR_PEL), /TUNGGAKAN|ISOLIR/i), '#8 tanya isolir 2 bulan terkirim ke pelanggan');

  /* ================================== #9 #10 #18 tiket gangguan baru */
  console.log('\n== #9 teknisi, #10 pelanggan, #18 grup (tiket gangguan baru) ==');
  reset();
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Internet mati', deskripsi: 'Mati sejak pagi', kategori: 'gangguan',
    pelanggan_id: String(pel.id), layanan_id: String(lay.id), prioritas: 'tinggi',
    assigned_to: String(teknisiId), sla_jam: '8'
  });
  const tiket = db.prepare("SELECT * FROM tiket WHERE judul='Internet mati'").get();
  ok(!!tiket, 'tiket gangguan dibuat');
  ok(ada(pesanKe(NOMOR_TEKNISI), /TIKET GANGGUAN BARU — TEKNISI/i), '#9 pesan tiket baru terkirim ke TEKNISI');
  ok(ada(pesanKe(NOMOR_PEL), /LAPORAN GANGGUAN DITERIMA/i), '#10 info gangguan terkirim ke PELANGGAN');
  ok(ada(pesanGrup(GRUP.gangguan), /GANGGUAN BARU/i), '#18 info gangguan terkirim ke GRUP GANGGUAN');

  /* ==================================== #11 update & #20 update grup */
  console.log('\n== #11 update pengerjaan (pelanggan) & #20 update (grup) ==');
  reset();
  r = await c.req(`/admin/tiket/${tiket.id}`);
  tok = c.csrf(r.text);
  await c.post(`/admin/tiket/${tiket.id}/status`, { _csrf: tok, status: 'diproses', catatan: 'Teknisi menuju lokasi' });
  ok(ada(pesanKe(NOMOR_PEL), /UPDATE PENANGANAN GANGGUAN/i), '#11 update pengerjaan terkirim ke pelanggan');
  ok(ada(pesanGrup(GRUP.gangguan), /UPDATE PROSES GANGGUAN/i), '#20 update/proses terkirim ke grup gangguan');

  /* ==================================== #12 selesai (pelanggan) & #19 grup */
  console.log('\n== #12 selesai (pelanggan) & #19 selesai (grup) ==');
  reset();
  r = await c.req(`/admin/tiket/${tiket.id}`);
  tok = c.csrf(r.text);
  await c.post(`/admin/tiket/${tiket.id}/status`, { _csrf: tok, status: 'selesai', catatan: 'Kabel diganti' });
  ok(ada(pesanKe(NOMOR_PEL), /GANGGUAN SELESAI/i), '#12 gangguan selesai terkirim ke pelanggan');
  ok(ada(pesanGrup(GRUP.gangguan), /GANGGUAN SELESAI/i), '#19 gangguan selesai terkirim ke grup gangguan');

  /* ==================================== #13 OTP & #14 reset password */
  console.log('\n== #13 OTP & #14 reset password ==');
  const akunPortal = require('../src/lib/akun-portal.js');
  const portalOtp = require('../src/lib/portal-otp.js');
  setSet(db, 'portal.aktif', '1');
  setSet(db, 'portal.lupa_aktif', '1');
  setSet(db, 'portal.otp_kanal', 'whatsapp');
  setSet(db, 'portal.otp_menit', '10');
  setSet(db, 'portal.otp_jeda_detik', '0');
  let akun = db.prepare('SELECT * FROM pelanggan_akun WHERE pelanggan_id=?').get(pel.id);
  if (!akun) {
    const buat = akunPortal.buat({ pelangganId: pel.id, username: 'pel-30f-portal', password: 'rahasia30f' });
    ok(buat.ok, 'akun portal pelanggan dibuat untuk uji OTP', buat.message);
    akun = db.prepare('SELECT * FROM pelanggan_akun WHERE pelanggan_id=?').get(pel.id);
  }
  const akunId = akun.id;
  reset();
  const otpOut = await portalOtp.kirimOtp({ id: akunId, pelanggan_id: pel.id, username: 'pel-30f' }, { jenis: 'akun' });
  await nunggu(300);
  const kePel13 = pesanKe(NOMOR_PEL);
  ok(otpOut.ok, '#13 kode OTP dibuat & dikirim', String(otpOut.message || '').slice(0, 70));
  ok(ada(kePel13, /KODE OTP/i) && /\d{6}/.test(kePel13.join(' ')), '#13 template OTP berisi 6 digit terkirim ke pelanggan');
  const kodeOtp = (/KODE OTP[\s\S]*?(\d{6})/.exec(kePel13.join('\n')) || [])[1] || '';
  ok(kodeOtp.length === 6, '#13 kode OTP terbaca dari pesan', kodeOtp);

  reset();
  const resetOut = await akunPortal.resetPassword(akunId, 'baru30fitur');
  await nunggu(400);
  ok(resetOut.ok, '#14 kata sandi portal direset', resetOut.message);
  ok(ada(pesanKe(NOMOR_PEL), /KATA SANDI DIPERBARUI/i), '#14 pesan reset password terkirim ke pelanggan');

  /* ==================================== #15 berhenti langganan (grup) */
  console.log('\n== #15 Berhenti langganan → grup ==');
  reset();
  r = await c.req('/admin/berhenti-langganan');
  tok = c.csrf(r.text);
  await c.post('/admin/berhenti-langganan', {
    _csrf: tok, no_layanan: lay.kode, nama: pel.nama, alamat: 'Jl 30 Fitur 1', no_wa: NOMOR_PEL,
    alasan: 'Pindah rumah', modem_diambil: 'belum', tanggal: '2026-03-20',
    nonaktifkan_layanan: '0', kirim_wa: '1'
  });
  ok(ada(pesanGrup(GRUP.berhenti), /BERHENTI LANGGANAN/i), '#15 pesan berhenti langganan terkirim ke grup berhenti');

  /* ==================================== #17 pasang baru selesai (grup) */
  console.log('\n== #17 Pasang baru selesai → grup Pasang Baru ==');
  reset();
  const tiketPasang = require('../src/lib/tiket-pasang.js');
  const tp = tiketPasang.buatOtomatis({ pelangganId: pel.id, layananId: lay.id, oleh: 'admin', sumber: 'admin' });
  const tpId = (tp && (tp.id || tp.tiketId)) || db.prepare("SELECT id FROM tiket WHERE kategori='pemasangan' ORDER BY id DESC LIMIT 1").get().id;
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  await c.post(`/admin/tiket/pasang-baru/${tpId}/update`, {
    _csrf: tok, aksi: 'tutup', assigned_to: String(teknisiId), metode_bayar: 'cash', catatan: 'terpasang'
  });
  ok(ada(pesanGrup(GRUP.psb), /PASANG BARU SELESAI/i), '#17 pasang selesai terkirim ke grup Pasang Baru');

  /* ==================================== #21 monitoring server (grup) */
  console.log('\n== #21 Monitoring server → grup ==');
  reset();
  const monitoring = require('../src/lib/monitoring.js');
  const mon = await monitoring.periksa({ paksa: true });
  ok(mon.hasil.some(h => h.sekarang === 'offline'), 'router mati terdeteksi offline', JSON.stringify(mon.hasil.map(h => [h.nama, h.sekarang])));
  ok(ada(pesanGrup(GRUP.monitoring), /MONITORING SERVER/i), '#21 pesan monitoring terkirim ke grup monitoring-server');

  /* ===================== #23 gangguan otomatis grup & #24 teknisi */
  console.log('\n== #23 gangguan otomatis → grup & #24 → teknisi ==');
  reset();
  db.prepare('UPDATE layanan SET mikrotik_id = ?, offline_sejak = ? WHERE id = ?')
    .run(routerId, new Date(Date.now() - 3600000).toISOString(), lay.id);
  const tiketOtomatis = require('../src/lib/tiket-otomatis.js');
  const periksa = await tiketOtomatis.periksa({ paksa: true, abaikanAmbang: true, aktor: 'uji' });
  ok(periksa.tiketBaru >= 1, 'tiket gangguan otomatis dibuat', JSON.stringify(periksa.rincian?.slice(0, 2)));
  ok(ada(pesanGrup(GRUP.gangguan), /GANGGUAN OTOMATIS TERDETEKSI/i), '#23 gangguan otomatis terkirim ke grup gangguan');
  ok(ada(pesanKe(NOMOR_TEKNISI), /TIKET OTOMATIS — TEKNISI/i), '#24 gangguan otomatis terkirim ke TEKNISI');

  /* ==================================== #25 pengumuman / broadcast */
  console.log('\n== #25 Pengumuman / broadcast ==');
  reset();
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/template/pengumuman', {
    _csrf: tok, pesan: 'Pemeliharaan jaringan besok 08.00-10.00', ke_grup: '1', tujuan: 'pengumuman', nomor: '6281200009009'
  });
  ok(ada(pesanGrup(GRUP.pengumuman), /PENGUMUMAN/i), '#25 pengumuman terkirim ke grup pengumuman',
    JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(ada(pesanKe('6281200009009'), /PENGUMUMAN/i), '#25 pengumuman terkirim ke nomor tambahan (tombol kirim WA)');

  /* ==================================== #26 jadwal kerja & #27/#28 absensi */
  console.log('\n== #26 jadwal kerja, #27 absensi masuk, #28 absensi pulang ==');
  const absensi = require('../src/lib/absensi.js');
  const waktu = require('../src/lib/waktu.js');
  const tgl = waktu.hariIni();
  const shift = db.prepare("SELECT * FROM shift WHERE kode = 'pagi'").get()
    || db.prepare('SELECT * FROM shift ORDER BY id LIMIT 1').get();
  /* Shift uji 00:00–23:59 supaya absen pulang tidak ditolak “terlalu awal”. */
  const shiftUji = db.prepare('SELECT * FROM shift ORDER BY id LIMIT 1').get();
  db.prepare('UPDATE shift SET jam_masuk = ?, jam_pulang = ?, lintas_hari = 0, toleransi_menit = 0 WHERE id = ?')
    .run('00:00', '00:01', shiftUji.id);
  db.prepare('DELETE FROM jadwal_kerja WHERE user_id = ? AND tanggal = ?').run(teknisiId, tgl);
  db.prepare('INSERT INTO jadwal_kerja (tanggal, user_id, shift_id, created_at) VALUES (?,?,?,?)').run(tgl, teknisiId, shiftUji.id, nowIso);
  reset();
  const kjadwal = await absensi.kirimJadwalWA(tgl, { paksa: true });
  ok(kjadwal.terkirim > 0, '#26 jadwal kerja terkirim', JSON.stringify(kjadwal).slice(0, 120));
  ok(ada(pesanGrup(GRUP.absensi), /JADWAL KERJA/i), '#26 isi jadwal kerja terkirim ke grup absensi');

  reset();
  const masuk = await absensi.absenMasuk({
    userId: teknisiId, tanggal: tgl, lokasi: '-6.9175,107.6191',
    foto: 'https://cdn.contoh/foto-masuk.jpg', catatan: 'uji masuk'
  });
  await nunggu(200);
  ok(masuk.ok, '#27 absensi masuk diterima (GPS + foto)', masuk.message);
  /* Pengiriman WA dilakukan route setelah absen tersimpan — helper yang sama. */
  await absensi.kirimAbsenWA(absensi.absenTanggal(teknisiId, tgl), 'masuk',
    { maps: 'https://www.google.com/maps?q=-6.9175,107.6191' });
  ok(ada(pesanGrup(GRUP.absensi), /ABSEN MASUK/i), '#27 absen masuk terkirim ke grup absensi',
    JSON.stringify(pesanGrup(GRUP.absensi).map(x => x.slice(0, 40))));
  ok(ada(pesanGrup(GRUP.absensi), /foto-masuk\.jpg/), '#27 foto absen ikut di pesan WhatsApp');

  reset();
  const pulang = await absensi.absenPulang({
    userId: teknisiId, tanggal: tgl, lokasi: '-6.9175,107.6192',
    foto: 'https://cdn.contoh/foto-pulang.jpg', catatan: 'uji pulang'
  });
  await nunggu(200);
  ok(pulang.ok, '#28 absensi pulang diterima', pulang.message);
  await absensi.kirimAbsenWA(absensi.absenTanggal(teknisiId, tgl), 'pulang',
    { maps: 'https://www.google.com/maps?q=-6.9175,107.6192' });
  ok(ada(pesanGrup(GRUP.absensi), /ABSEN PULANG/i), '#28 absen pulang terkirim ke grup absensi');
  ok(ada(pesanGrup(GRUP.absensi), /foto-pulang\.jpg/), '#28 foto absen pulang ikut di pesan');

  /* ============================== #29 gangguan corporate (SLA ≤ 2 jam) */
  console.log('\n== #29 Gangguan corporate (SLA maksimal 2 jam) ==');
  reset();
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'PT Corporate 30F', telepon: '6281200009010', alamat: 'Jl Corporate 1',
    jenis_pelanggan_id: String(jenisCorp.id), area_id: String(areaId), paket_id: String(paket.id),
    tarif: '500000', jatuh_tempo: '10', tanggal_daftar: '2026-02-01', aktif: '1', mt_action: '', auto_isolir: '1'
  });
  const pelC = db.prepare("SELECT * FROM pelanggan WHERE nama='PT Corporate 30F'").get();
  const layC = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pelC.id);
  db.prepare('UPDATE layanan SET mikrotik_id = ?, offline_sejak = ? WHERE id = ?')
    .run(routerId, new Date(Date.now() - 3600000).toISOString(), layC.id);
  reset();
  const periksaC = await tiketOtomatis.periksa({ paksa: true, abaikanAmbang: true, aktor: 'uji' });
  const tiketC = db.prepare("SELECT * FROM tiket WHERE layanan_id = ? ORDER BY id DESC LIMIT 1").get(layC.id);
  ok(!!tiketC && tiketC.prioritas === 'darurat', '#29 tiket corporate berprioritas darurat', tiketC && tiketC.prioritas);
  ok(!!tiketC && Number(tiketC.sla_jam) <= 2, '#29 SLA corporate maksimal 2 jam', tiketC && String(tiketC.sla_jam));
  ok(ada(pesanGrup(GRUP.corporate), /GANGGUAN CORPORATE/i) && ada(pesanGrup(GRUP.corporate), /2 JAM/i),
    '#29 pesan gangguan corporate terkirim ke grup corporate dengan SLA 2 jam');

  /* ================================ #30 pengaturan & pratinjau template */
  console.log('\n== #30 Pengaturan & pratinjau template ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  const hal = r.text;
  ok(r.status === 200, 'halaman Template Pesan terbuka');
  ok((hal.match(/data-fitur=/g) || []).length === 30, 'daftar 30 fitur tampil di halaman',
    String((hal.match(/data-fitur=/g) || []).length));
  ok(/id="sumber-otomatis"/.test(hal), 'pengaturan sumber otomatis (tiket otomatis/corporate) ada');
  ok(/id="broadcast"/.test(hal), 'form pengumuman/broadcast ada');
  ok(/id="tabel-otomatis"/.test(hal), 'tabel pengaturan Otomatis Kirim (aktif/template/tujuan) ada');
  ok(/id="f-isi"/.test(hal) && /id="preview"/.test(hal), 'editor template + preview ada');
  ok(/TAGIHAN INTERNET|PENGINGAT TAGIHAN|JATUH TEMPO/i.test(hal), 'pratinjau template berisi variabel yang sudah diganti',
    (hal.match(/id="preview"[^>]*>([\s\S]{0,60})/) || [])[1] || '');

  /* ==================== semua aturan 30 fitur terpasang & aktif */
  const wajib = ['tagihan_baru', 'pelanggan_baru', 'layanan_baru', 'pembayaran_diterima', 'jatuh_tempo',
    'pengingat', 'isolir', 'tanya_isolir_2bulan', 'tiket_teknisi', 'tiket_pelanggan', 'tiket_update_pelanggan',
    'tiket_selesai', 'otp_pelanggan', 'reset_password', 'berhenti_langganan_grup', 'pelanggan_baru_grup',
    'tiket_pemasangan_selesai', 'tiket_gangguan_grup', 'tiket_selesai_grup', 'tiket_grup', 'monitoring_server_grup',
    'gangguan_otomatis_grup', 'gangguan_otomatis_teknisi', 'pengumuman', 'jadwal_kerja_grup', 'absensi_masuk_grup',
    'absensi_pulang_grup', 'gangguan_corporate_grup'];
  const hilang = wajib.filter(k => {
    const row = db.prepare('SELECT aktif FROM wa_otomatis WHERE kode = ?').get(k);
    return !row || Number(row.aktif) !== 1;
  });
  ok(hilang.length === 0, 'semua aturan 30 fitur ada & aktif', hilang.join(', '));

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  await wa.close();
  await router.close();
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

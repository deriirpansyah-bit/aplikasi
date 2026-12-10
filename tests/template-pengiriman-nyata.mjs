// Uji **pengiriman NYATA** 13 template WhatsApp baru: setiap kejadian dipicu
// lewat aplikasi, lalu diperiksa pesan yang benar-benar diterima vendor
// (vendor WhatsApp tiruan) — termasuk TUJUANNYA (pelanggan / grup PSB /
// grup gangguan / teknisi), bukan hanya keberadaan template.
//
//   BC_DATA_DIR=…/.tpsn TEST_BASE=http://127.0.0.1:9210 FAKE_WA_PORT=23921 \
//     FAKE_ROUTER_PORT=23922 node tests/template-pengiriman-nyata.mjs
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const rosApi = require('../src/integrations/routeros-api.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9210';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 23921);
const ROUTER_PORT = Number(process.env.FAKE_ROUTER_PORT || 23922);
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };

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

/* ------------------------- router Mikrotik tiruan (untuk tiket otomatis) */
function mulaiRouter() {
  const server = net.createServer((sock) => {
    const parser = new rosApi.SentenceParser();
    const send = (w) => { if (!sock.destroyed) sock.write(rosApi.encodeSentence(w)); };
    sock.on('data', (chunk) => {
      for (const words of parser.push(chunk)) {
        const cmd = words[0];
        if (cmd === '/login') { send(['!done']); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.15.3 (stable)', '=uptime=3d']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', '=name=ROUTER-UJI']); send(['!done']); continue; }
        /* /ppp/active: kosong → layanan dianggap offline */
        if (cmd === '/ppp/active/print') { send(['!done']); continue; }
        if (/\/interface\/print/.test(cmd)) { send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') { send(['!done']); continue; }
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
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const wa = await mulaiWa();
  const router = await mulaiRouter();
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  const GRUP_PSB = '120363000000000011@g.us';
  const GRUP_GANGGUAN = '120363000000000012@g.us';
  const NOMOR_PEL = '6281200007001';
  const NOMOR_TEKNISI = '6281200007002';

  /* Jendela kirim 24 jam + interval 0 supaya pesan benar-benar dikirim. */
  for (const [k, v] of [
    ['jadwal.pesan.whatsapp.aktif', '1'], ['jadwal.pesan.whatsapp.interval_menit', '0'],
    ['jadwal.pesan.whatsapp.limit', '500'], ['jadwal.pesan.whatsapp.jam_mulai', '00:00'],
    ['jadwal.pesan.whatsapp.jam_selesai', '23:59'], ['jadwal.pesan.whatsapp.terakhir', ''],
    ['wa.grup_aktif', '1']
  ]) setSet(db, k, v);

  /* Akun WA + grup. */
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Uji', nomor: '6281200001111', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: 'wa-token-uji', domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200001111'
  });

  /* Teknisi (users) untuk notifikasi teknisi. */
  const teknisiId = db.prepare(`INSERT INTO users (username, nama, role, pass_hash, aktif, telepon, created_at)
    VALUES ('teknisi-uji','Teknisi Uji','teknisi','x',1,?,?)`).run(NOMOR_TEKNISI, new Date().toISOString()).lastInsertRowid;
  ok(!!teknisiId, 'teknisi uji dibuat');

  /* Aktifkan semua kejadian yang diuji + pemetaan template baru. */
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const otomatis = {
    pelanggan_baru: 'psb_pelanggan', pelanggan_baru_grup: 'psb_grup', pendaftar_baru_grup: 'psb_web',
    tiket_pelanggan: 'gangguan_pelanggan', tiket_gangguan_grup: 'gangguan_grup', tiket_teknisi: 'gangguan_teknisi',
    tiket_selesai: 'gangguan_selesai_pelanggan', tiket_selesai_grup: 'gangguan_selesai_grup',
    lapor_gangguan_grup: 'gangguan_web',
    tiket_pemasangan: 'tiket_pasang', tiket_pemasangan_pelanggan: 'tiket_pasang_pelanggan',
    tiket_pemasangan_selesai: 'psb_selesai_grup',
    tiket_pemasangan_selesai_pelanggan: 'tiket_pasang_selesai_pelanggan',
    gangguan_otomatis_grup: 'gangguan_otomatis_grup', gangguan_otomatis_teknisi: 'gangguan_otomatis_teknisi'
  };
  const form = { _csrf: tok, pengingat_hari: '3', grup_aktif: '1' };
  for (const [k, tpl] of Object.entries(otomatis)) { form[`otomatis_${k}`] = '1'; form[`tpl_${k}`] = tpl; }
  /* Grup default pengingat dikosongkan agar tidak menerima duplikat. */
  for (let i = 1; i <= 5; i++) { form[`gnama_${i}`] = ''; form[`gid_${i}`] = ''; form[`gtujuan_${i}`] = 'semua'; }
  await c.post('/admin/integrasi/whatsapp/template/otomatis', form);
  /* Form “Otomatis Kirim” juga menyimpan 5 slot ID grup → grup ditulis SESUDAH
     form itu agar tidak ikut terhapus. */
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup Pasang Baru', id_1: GRUP_PSB, tujuan_1: 'pasang-baru', status_1: '1',
    nama_2: 'Grup Gangguan', id_2: GRUP_GANGGUAN, tujuan_2: 'gangguan', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '0'
  });
  const grupDb = db.prepare("SELECT nama, id_grup, tujuan, status FROM wa_grup WHERE TRIM(COALESCE(id_grup,'')) <> ''").all();
  ok(grupDb.length === 2, '2 ID grup tersimpan (PSB & gangguan)', JSON.stringify(grupDb));
  const aktif = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(`wa.otomatis.${k}`)?.value === '1';
  ok(aktif('pelanggan_baru') && aktif('tiket_teknisi') && aktif('gangguan_otomatis_grup'),
    'kejadian otomatis untuk uji diaktifkan');

  /* Area + paket. */
  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();

  /* ================================================================== 1 */
  console.log('\n== 1) PELANGGAN BARU → psb_pelanggan (pelanggan) + psb_grup (grup PSB) ==');
  wa.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, wa_form: '1', kirim_wa_pelanggan: '1', kirim_wa_grup: '1',
    nama: 'Pelanggan Template', telepon: NOMOR_PEL, alamat: 'Jl Template 1',
    area_id: String(areaId), paket_id: String(paket.id), tarif: '165000', jatuh_tempo: '10',
    tanggal_daftar: '2026-01-05', aktif: '1', mt_action: '', auto_isolir: '1',
    akun_username: 'pel-template', akun_password: 'rahasia123', biaya_awal: '350000'
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Template'").get();
  ok(!!pel, 'pelanggan baru tersimpan', loc(r).slice(0, 100));
  const kePel = wa.state.terkirim.filter(m => m.to === NOMOR_PEL).map(m => m.body);
  const kePsb = wa.state.terkirim.filter(m => m.to === GRUP_PSB).map(m => m.body);
  ok(kePel.length === 1, '1 pesan ke PELANGGAN (bukan ke grup)', JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(/SELAMAT DATANG/.test(kePel[0] || '') && /No\. Layanan/.test(kePel[0] || ''),
    'isi memakai template “Pasang Baru (Pelanggan)”', (kePel[0] || '').slice(0, 80));
  ok(/rahasia123/.test(kePel[0] || ''), 'password akun pelanggan ikut di pesan pelanggan');
  ok(kePsb.length === 1, '1 pesan ke GRUP PSB');
  ok(/PENDAFTARAN PASANG BARU/.test(kePsb[0] || ''), 'isi memakai template “Pasang Baru (Grup)”', (kePsb[0] || '').slice(0, 80));
  ok(!/rahasia123/.test(kePsb[0] || ''), 'password TIDAK bocor ke grup');
  ok(new RegExp(pel.kode).test(kePsb[0] || ''), 'no. layanan ikut di pesan grup', pel.kode);

  /* ================================================================== 2 */
  console.log('\n== 2) PENDAFTARAN WEB → psb_web (grup PSB) ==');
  wa.state.terkirim.length = 0;
  r = await c.req('/daftar');
  tok = c.csrf(r.text);
  r = await c.post('/daftar', {
    _csrf: tok, nama: 'Pendaftar Web Uji', telepon: '6281200007003', alamat: 'Jl Web 1',
    paket_id: String(paket.id), area_id: String(areaId), catatan: 'daftar dari web'
  });
  const kePsbWeb = wa.state.terkirim.filter(m => m.to === GRUP_PSB).map(m => m.body);
  ok(kePsbWeb.length >= 1, 'pendaftaran web mengirim pesan ke grup PSB', String(kePsbWeb.length));
  ok(/PENDAFTARAN BARU DARI WEBSITE/.test(kePsbWeb[0] || ''), 'isi memakai template “Pasang Baru (Web)”',
    (kePsbWeb[0] || '').slice(0, 90));
  ok(/Pendaftar Web Uji/.test(kePsbWeb[0] || ''), 'nama pendaftar ikut terkirim');

  /* ================================================================== 3 */
  console.log('\n== 3) GANGGUAN BARU → pelanggan + grup gangguan + teknisi ==');
  wa.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Internet lambat', deskripsi: 'Lambat sejak pagi', kategori: 'gangguan',
    pelanggan_id: String(pel.id), prioritas: 'tinggi', assigned_to: String(teknisiId), sla_jam: '8'
  });
  ok(r.status === 302, 'tiket gangguan dibuat', loc(r).slice(0, 120));
  const kePelG = wa.state.terkirim.filter(m => m.to === NOMOR_PEL).map(m => m.body);
  const keGrupG = wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN).map(m => m.body);
  const keTek = wa.state.terkirim.filter(m => m.to === NOMOR_TEKNISI).map(m => m.body);
  ok(kePelG.length === 1 && /LAPORAN GANGGUAN DITERIMA/.test(kePelG[0] || ''),
    'template “Gangguan Baru (Pelanggan)” terkirim ke pelanggan', (kePelG[0] || '').slice(0, 80));
  ok(keGrupG.length === 1 && /GANGGUAN BARU/.test(keGrupG[0] || ''),
    'template “Gangguan Baru (Grup)” terkirim ke grup gangguan', (keGrupG[0] || '').slice(0, 80));
  ok(keTek.length === 1 && /TIKET GANGGUAN BARU — TEKNISI/.test(keTek[0] || ''),
    'template “Gangguan Baru (Teknisi)” terkirim ke teknisi', (keTek[0] || '').slice(0, 80));
  ok(/Internet lambat/.test(keGrupG[0] || '') && /Internet lambat/.test(keTek[0] || ''),
    'topik tiket ikut di pesan grup & teknisi');

  /* ================================================================== 4 */
  console.log('\n== 4) GANGGUAN SELESAI → pelanggan + grup gangguan ==');
  const tiketG = db.prepare("SELECT * FROM tiket WHERE judul='Internet lambat'").get();
  wa.state.terkirim.length = 0;
  r = await c.req(`/admin/tiket/${tiketG.id}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/${tiketG.id}/status`, {
    _csrf: tok, status: 'selesai', action: 'Kabel di ODP diganti'
  });
  ok(r.status === 302, 'status tiket gangguan diubah menjadi selesai', loc(r).slice(0, 120));
  const pelSelesai = wa.state.terkirim.filter(m => m.to === NOMOR_PEL).map(m => m.body);
  const grupSelesai = wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN).map(m => m.body);
  ok(pelSelesai.some(b => /GANGGUAN SELESAI/.test(b)),
    'template “Gangguan Selesai (Pelanggan)” terkirim', JSON.stringify(pelSelesai.map(b => b.slice(0, 40))));
  ok(grupSelesai.some(b => /GANGGUAN SELESAI/.test(b)),
    'template “Gangguan Selesai (Grup)” terkirim', JSON.stringify(grupSelesai.map(b => b.slice(0, 40))));

  /* ================================================================== 5 */
  console.log('\n== 5) LAPORAN WEB → gangguan_web (grup gangguan) ==');
  wa.state.terkirim.length = 0;
  r = await c.req('/lapor');
  tok = c.csrf(r.text);
  /* Field form publik: `kode`, `kategori_lapor` (kode master topik), `deskripsi`. */
  const topikKode = (db.prepare('SELECT kode FROM topik_lapor WHERE aktif = 1 ORDER BY urutan, kode LIMIT 1').get() || {}).kode || 'lainnya';
  r = await c.post('/lapor', {
    _csrf: tok, kode: pel.kode, kategori_lapor: topikKode, deskripsi: 'Lampu LOS merah'
  });
  ok(r.status === 302, 'formulir lapor gangguan diterima', loc(r).slice(0, 120));
  const lapor = wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN).map(m => m.body);
  ok(lapor.length >= 1, 'laporan web mengirim ke grup gangguan', String(lapor.length));
  ok(/LAPORAN GANGGUAN DARI WEB/.test(lapor[0] || ''), 'isi memakai template “Gangguan Baru (Web)”', (lapor[0] || '').slice(0, 90));

  /* ================================================================== 6 */
  console.log('\n== 6) PASANG BARU SELESAI → pelanggan + grup PSB ==');
  const tiketPasang = db.prepare("SELECT * FROM tiket WHERE kategori='pemasangan' AND pelanggan_id=? ORDER BY id DESC LIMIT 1").get(pel.id);
  ok(!!tiketPasang, 'tiket pemasangan otomatis tersedia untuk pelanggan baru', tiketPasang ? tiketPasang.nomor : '-');
  wa.state.terkirim.length = 0;
  r = await c.req(`/admin/tiket/${tiketPasang.id}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/${tiketPasang.id}/status`, {
    _csrf: tok, status: 'selesai', action: 'Terpasang & internet normal'
  });
  ok(r.status === 302, 'tiket pemasangan ditutup', loc(r).slice(0, 120));
  const pelPasang = wa.state.terkirim.filter(m => m.to === NOMOR_PEL).map(m => m.body);
  const grupPasang = wa.state.terkirim.filter(m => m.to === GRUP_PSB).map(m => m.body);
  ok(pelPasang.some(b => /PASANG BARU SELESAI|JADWAL PEMASANGAN/.test(b)),
    'template “Pasang Baru Selesai (Pelanggan)” terkirim', JSON.stringify(pelPasang.map(b => b.slice(0, 50))));
  ok(grupPasang.some(b => /PASANG BARU SELESAI/.test(b)),
    'template “Pasang Baru Selesai (Grup)” terkirim', JSON.stringify(grupPasang.map(b => b.slice(0, 50))));

  /* ================================================================== 7 */
  console.log('\n== 7) GANGGUAN OTOMATIS → grup gangguan + teknisi ==');
  /* Siapkan layanan + router yang tidak terjangkau → offline → tiket otomatis. */
  const mikrotikId = db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, username, password, mode, aktif, status)
    VALUES ('ROUTER-UJI','127.0.0.1',?,443,'admin','rahasia','api',1,'online')`).run(ROUTER_PORT).lastInsertRowid;
  setSet(db, 'tiket_otomatis.aktif', '1');
  setSet(db, 'tiket_otomatis.ambang_menit', '0');
  setSet(db, 'tiket_otomatis.wa_grup', '1');
  setSet(db, 'tiket_otomatis.wa_teknisi', '1');
  setSet(db, 'tiket_otomatis.teknisi', String(teknisiId));
  setSet(db, 'tiket_otomatis.router_gagal', '1');
  db.prepare('UPDATE layanan SET mikrotik_id=?, pppoe_user=?, koneksi_status=? WHERE pelanggan_id=?')
    .run(mikrotikId, pel.kode, 'offline', pel.id);

  wa.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/otomatis');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket/otomatis/periksa', { _csrf: tok });
  ok(r.status === 302, 'periksa tiket otomatis dijalankan', loc(r).slice(0, 140));
  const grupAuto = wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN).map(m => m.body);
  const tekAuto = wa.state.terkirim.filter(m => m.to === NOMOR_TEKNISI).map(m => m.body);
  ok(grupAuto.some(b => /GANGGUAN OTOMATIS TERDETEKSI/.test(b)),
    'template “Gangguan Baru Otomatis (Grup)” terkirim ke grup gangguan',
    JSON.stringify(grupAuto.map(b => b.slice(0, 50))));
  ok(tekAuto.some(b => /TIKET OTOMATIS — TEKNISI/.test(b)),
    'template “Gangguan Baru Otomatis (Teknisi)” terkirim ke teknisi',
    JSON.stringify(tekAuto.map(b => b.slice(0, 60))));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  await wa.close(); await router.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

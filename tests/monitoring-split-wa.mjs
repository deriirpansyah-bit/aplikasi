// Uji permintaan besar:
//   1. Monitoring Pelanggan & Monitoring Topologi DIPISAH (dua dashboard).
//   2. WA otomatis saat layanan TIDAK terhubung → pelanggan + grup gangguan
//      (template bisa diedit), SEKALI per kejadian.
//   3. WA otomatis saat layanan KEMBALI terhubung → pelanggan + grup gangguan.
//   4. WA otomatis saat ROUTER tidak terhubung → grup monitoring.
//   5. WA otomatis saat ROUTER kembali terhubung → grup monitoring.
//   6. Dashboard Isolir Pelanggan khusus (hanya data isolir, aksi buka/WA/hapus).
//   7. Aksi Kirim WA (pilih template + pratinjau) di Data Pelanggan, Daftar
//      Layanan, Berhenti Langganan, dan Isolir.
//
//   BC_DATA_DIR=…/.sm FAKE_ROUTER_PORT=24311 FAKE_WA_PORT=24312 \
//     TEST_BASE=http://127.0.0.1:5901 TZ=Asia/Jakarta node tests/monitoring-split-wa.mjs
import net from 'node:net';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5901';
const DATA_DIR = process.env.BC_DATA_DIR;
const ROUTER_PORT = Number(process.env.FAKE_ROUTER_PORT || 24311);
const WA_PORT = Number(process.env.FAKE_WA_PORT || 24312);
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

/* -------------------------------------------- router Mikrotik tiruan */
function mulaiRouter() {
  const state = { online: new Set(), semua: new Set(), mati: false };
  const server = net.createServer((sock) => {
    const parser = new rosApi.SentenceParser();
    const send = (w) => { if (!sock.destroyed) sock.write(rosApi.encodeSentence(w)); };
    const attrs = (words) => {
      const a = {};
      for (const w of words.slice(1)) {
        if (w.charAt(0) !== '=') continue;
        const eq = w.indexOf('=', 1);
        if (eq > 0) a[w.slice(1, eq)] = w.slice(eq + 1);
      }
      return a;
    };
    sock.on('data', (chunk) => {
      for (const words of parser.push(chunk)) {
        const cmd = words[0];
        if (cmd === '/login') { send(['!done']); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.16 (stable)', '=uptime=3w']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', '=name=SM-UJI']); send(['!done']); continue; }
        if (cmd === '/ppp/active/print') {
          for (const nama of state.online) {
            send(['!re', `=name=${nama}`, '=address=10.30.40.50', '=service=pppoe', '=uptime=4h5m', '=caller-id=AA:BB:CC:11:22:33']);
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/print') {
          for (const nama of state.semua) {
            send(['!re', `=.id=*${nama}`, `=name=${nama}`, '=service=pppoe', '=profile=default', '=disabled=false']);
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') { send(['!re', '=name=default']); send(['!done']); continue; }
        if (/\/interface\/print/.test(cmd)) { send(['!done']); continue; }
        if (cmd === '/ip/hotspot/active/print') { send(['!done']); continue; }
        send(['!done']);
      }
    });
    sock.on('error', () => {});
  });
  return new Promise(r => server.listen(ROUTER_PORT, '127.0.0.1', () => r({
    state, close: () => new Promise(x => server.close(x))
  })));
}

/* --------------------------------------------- vendor WhatsApp tiruan */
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
const getSet = (db, k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;

(async () => {
  process.env.BC_DATA_DIR = DATA_DIR;
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const router = await mulaiRouter();
  const wa = await mulaiWa();
  const c = client();
  const notif = require('../src/lib/notif.js');
  const ai = require('../src/lib/monitoring-topologi.js');
  const kw = require('../src/lib/kirim-wa.js');

  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));

  /* ============================================ 1) dashboard dipisah */
  console.log('\n== 1) Monitoring Pelanggan & Monitoring Topologi dipisah ==');
  r = await c.req('/admin/monitoring-pelanggan');
  tok = c.csrf(r.text) || tok;
  ok(r.status === 200, 'halaman Monitoring Pelanggan 200', String(r.status));
  ok(/Pelanggan \/ Layanan Tidak Terhubung/.test(teks(r.text)), 'menampilkan tabel pelanggan');
  ok(!/ODP Bermasalah/.test(r.text) && !/OLT Bermasalah/.test(r.text),
    'TIDAK menampilkan tabel ODP/ODC/FIDER/OLT (sudah dipisah)');
  ok(/layanan_offline_pelanggan/.test(r.text) && /layanan_online_pelanggan/.test(r.text),
    'menyebut template offline & online pelanggan');
  r = await c.req('/admin/monitoring-topologi');
  ok(r.status === 200, 'halaman Monitoring Topologi 200', String(r.status));
  for (const label of ['ODP Bermasalah', 'ODC Bermasalah', 'FIDER Bermasalah', 'OLT Bermasalah']) {
    ok(r.text.includes(label), `tabel “${label}” ada`);
  }
  ok(!/Pelanggan \/ Layanan Tidak Terhubung/.test(teks(r.text)),
    'Topologi TIDAK menampilkan tabel pelanggan (sudah dipisah)');
  ok(/monitoring-pelanggan/.test(r.text) && /monitoring-topologi/.test(r.text), 'tab penghubung kedua dashboard ada');
  r = await c.req('/admin');
  ok(/Monitoring Pelanggan/.test(r.text) && /Monitoring Topologi/.test(r.text), 'kedua menu ada di sidebar');

  /* ==================================== 2) template baru bisa diedit */
  console.log('\n== 2) Template WhatsApp baru tersedia & bisa diedit ==');
  const kodes = ['layanan_offline_pelanggan', 'layanan_offline_grup', 'layanan_online_pelanggan',
    'layanan_online_grup', 'router_offline_grup', 'router_online_grup'];
  for (const kode of kodes) {
    const t = db.prepare('SELECT * FROM wa_template WHERE kode = ?').get(kode);
    ok(!!t && Number(t.aktif), `template ${kode} ada & aktif`, t ? t.nama : 'tidak ada');
  }
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(r.status === 200, 'halaman Template Pesan terbuka');
  for (const kode of kodes) ok(r.text.includes(kode), `template ${kode} muncul di halaman Template Pesan`);
  /* Edit template lewat halaman → isi tersimpan (ini yang dimaksud “bisa diedit”). */
  tok = c.csrf(r.text);
  const tplOff = db.prepare('SELECT * FROM wa_template WHERE kode = ?').get('layanan_offline_pelanggan');
  r = await c.post('/admin/integrasi/whatsapp/template/simpan', {
    _csrf: tok, id: String(tplOff.id), kode: 'layanan_offline_pelanggan', ke: 'layanan_offline_pelanggan',
    nama: tplOff.nama, aktif: '1',
    isi: 'UJI EDIT: {nama} ({id}) terputus sejak {offline_sejak} ({durasi_offline}). {keterangan_koneksi}'
  });
  ok(r.status === 302, 'simpan template dijawab redirect', String(r.status));
  ok(/UJI EDIT/.test(db.prepare('SELECT isi FROM wa_template WHERE kode = ?').get('layanan_offline_pelanggan').isi),
    'isi template benar-benar berubah (bisa diedit admin)');

  /* ================================================ prasyarat jaringan */
  console.log('\n== 3) Prasyarat: router, grup, layanan ==');
  const nowIso = new Date().toISOString();
  const routerId = db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, mode, username, password, aktif, status)
    VALUES ('SM-UJI','127.0.0.1',?,'443','api','admin','x',1,'online')`).run(ROUTER_PORT).lastInsertRowid;
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Split', nomor: '6281200001401', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: 'wa-split', domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200001401'
  });
  const GRUP_GANGGUAN = '120363000006161001@g.us';
  const GRUP_MON = '120363000006161002@g.us';
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup Gangguan', id_1: GRUP_GANGGUAN, tujuan_1: 'gangguan', status_1: '1',
    nama_2: 'Grup Monitoring', id_2: GRUP_MON, tujuan_2: 'monitoring-server', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '0'
  });
  for (const [k, v] of [
    ['jadwal.pesan.whatsapp.aktif', '1'], ['jadwal.pesan.whatsapp.interval_menit', '0'],
    ['jadwal.pesan.whatsapp.limit', '1000'], ['jadwal.pesan.whatsapp.jam_mulai', '00:00'],
    ['jadwal.pesan.whatsapp.jam_selesai', '23:59'], ['jadwal.pesan.whatsapp.terakhir', ''],
    ['wa.grup_aktif', '1'], ['mon_topo.aktif', '1'], ['mon_topo.wa_aktif', '1'],
    ['mon_topo.wa_pelanggan', '1'], ['mon_topo.wa_grup', '1'],
    ['mon_topo.grup_pelanggan', 'gangguan'], ['mon_topo.grup', 'monitoring-server'],
    ['mon_topo.ulang_menit', '5'], ['monitoring.wa_offline', '1'], ['monitoring.wa_online', '1'],
    ['monitoring.aktif', '1'], ['monitoring.status_ulang_menit', '5']
  ]) setSet(db, k, v);

  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const NOMOR_PEL = '6281200009501';
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, wa_form: '0', nama: 'Pelanggan Split', telepon: NOMOR_PEL, alamat: 'Jl Split 1',
    area_id: String(areaId), paket_id: String(paket.id), tarif: '165000', jatuh_tempo: '10',
    tanggal_daftar: '2026-01-05', aktif: '1', mt_action: '', auto_isolir: '1', kode_unik_aktif: '0'
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Split'").get();
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel.id);
  db.prepare('UPDATE layanan SET mikrotik_id = ?, pppoe_user = ? WHERE id = ?').run(routerId, lay.kode, lay.id);
  router.state.semua.add(lay.kode);
  router.state.online.add(lay.kode);
  ok(!!pel && !!lay, 'pelanggan + layanan uji siap', lay && lay.kode);
  /* Layanan isolir (harus dikecualikan & muncul di dashboard isolir). */
  db.prepare('UPDATE layanan SET status = ? WHERE id = ?').run('isolir', lay.id);

  /* ============ 4) WA OFFLINE layanan → pelanggan + grup gangguan ===== */
  console.log('\n== 4) Layanan terputus → WA ke pelanggan & grup gangguan ==');
  db.prepare('UPDATE layanan SET status = ? WHERE id = ?').run('aktif', lay.id);
  db.prepare("DELETE FROM mon_topo_status").run();
  db.prepare("DELETE FROM mon_topo_cek").run();
  router.state.online.add(lay.kode);
  await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });          // baseline online
  router.state.online.delete(lay.kode);                                    // terputus
  wa.state.terkirim.length = 0;
  await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  const kePel = wa.state.terkirim.filter(m => String(m.to).includes('6281200009501')).map(m => m.body);
  const keGrupG = wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN).map(m => m.body);
  ok(kePel.length === 1, 'WA terkirim ke PELANGGAN saat terputus', JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(kePel[0] && /UJI EDIT/.test(kePel[0]), 'memakai template yang DIEDIT admin', (kePel[0] || '').slice(0, 70));
  ok(kePel[0] && kePel[0].includes(lay.kode), 'nomor layanan terisi di pesan');
  ok(kePel[0] && /terputus sejak/i.test(kePel[0]) && !/\{offline_sejak\}/.test(kePel[0]),
    'variabel {offline_sejak} terisi (tidak tersisa)', (kePel[0] || '').slice(0, 90));
  ok(keGrupG.length === 1, 'WA terkirim ke GRUP GANGGUAN', JSON.stringify(keGrupG.map(b => b.slice(0, 30))));
  ok(keGrupG[0] && /LAYANAN TIDAK TERHUBUNG/i.test(keGrupG[0]), 'grup memakai template layanan_offline_grup');
  ok(wa.state.terkirim.filter(m => m.to === GRUP_MON).length === 0,
    'pesan layanan TIDAK dikirim ke grup monitoring');

  /* Tidak berulang selama masih terputus */
  wa.state.terkirim.length = 0;
  await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  ok(wa.state.terkirim.filter(m => /LAYANAN TIDAK TERHUBUNG|UJI EDIT/.test(m.body)).length === 0,
    'tidak dikirim ulang selama masih terputus');

  /* ============ 5) WA ONLINE layanan → pelanggan + grup gangguan ====== */
  console.log('\n== 5) Layanan kembali terhubung → WA ke pelanggan & grup ==');
  router.state.online.add(lay.kode);
  wa.state.terkirim.length = 0;
  await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  const pelOn = wa.state.terkirim.filter(m => String(m.to).includes('6281200009501')).map(m => m.body);
  const grupOn = wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN).map(m => m.body);
  ok(pelOn.length === 1, 'WA “kembali terhubung” terkirim ke pelanggan', JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(pelOn[0] && /KEMBALI NORMAL|kembali terhubung/i.test(pelOn[0]), 'memakai template layanan_online_pelanggan',
    (pelOn[0] || '').slice(0, 70));
  ok(grupOn.some(b => /KEMBALI TERHUBUNG/i.test(b)), 'grup menerima template layanan_online_grup');
  ok(pelOn[0] && /\d/.test(pelOn[0]) && !/\{durasi_offline\}/.test(pelOn[0]), 'variabel durasi gangguan terisi');

  /* ================= 6) WA ROUTER offline & online → grup monitoring === */
  console.log('\n== 6) Router putus & kembali → WA ke grup monitoring ==');
  /* Pertama: semua layanan online supaya tidak ada noise. */
  router.state.online.add(lay.kode);
  await ai.periksa({ oleh: 'uji', kirimWa: false, paksa: true });
  const monitoring = require('../src/lib/monitoring.js');
  db.prepare("UPDATE mikrotik SET status='online' WHERE id=?").run(routerId);
  await router.close();                      // router mati
  wa.state.terkirim.length = 0;
  const mati = await c.post('/admin/monitoring-topologi/periksa', { _csrf: tok, kembali: '/admin/monitoring-topologi' });
  ok(mati.status === 302, 'tombol Periksa sekarang berjalan', String(mati.status));
  let mon = await monitoring.periksa({ paksa: true });
  let keMon = wa.state.terkirim.filter(m => m.to === GRUP_MON).map(m => m.body);
  ok(keMon.some(b => /ROUTER TIDAK TERHUBUNG/i.test(b)), 'WA router OFFLINE terkirim ke grup monitoring',
    JSON.stringify(keMon.map(b => b.slice(0, 40))));
  ok(keMon.some(b => /SM-UJI/.test(b)), 'nama router ada di pesan');
  ok(keMon.every(b => !/MONITORING PELANGGAN/i.test(b)), 'pesan router bukan pesan pelanggan');

  /* Router hidup lagi → template online. */
  const router2 = await mulaiRouter();
  db.prepare("UPDATE mikrotik SET status='offline' WHERE id=?").run(routerId);
  wa.state.terkirim.length = 0;
  mon = await monitoring.periksa({ paksa: true });
  keMon = wa.state.terkirim.filter(m => m.to === GRUP_MON).map(m => m.body);
  ok(keMon.some(b => /ROUTER KEMBALI TERHUBUNG/i.test(b)), 'WA router ONLINE terkirim ke grup monitoring',
    JSON.stringify(keMon.map(b => b.slice(0, 40))));
  const routerAktif = router2;

  /* Sakelar WA router bisa dimatikan */
  setSet(db, 'monitoring.wa_online', '0');
  db.prepare("UPDATE mikrotik SET status='offline' WHERE id=?").run(routerId);
  wa.state.terkirim.length = 0;
  await monitoring.periksa({ paksa: true });
  ok(wa.state.terkirim.filter(m => /ROUTER KEMBALI/i.test(m.body)).length === 0,
    'sakelar “router kembali” nonaktif → tidak mengirim');
  setSet(db, 'monitoring.wa_online', '1');
  r = await c.req('/admin/monitoring-server');
  ok(/router_online_grup/.test(r.text) && /router_offline_grup/.test(r.text),
    'halaman Monitoring Server menampilkan kedua template');
  tok = c.csrf(r.text) || tok;

  /* ================ 7) Dashboard Isolir Pelanggan (khusus) ============ */
  console.log('\n== 7) Dashboard Isolir Pelanggan ==');
  db.prepare('UPDATE layanan SET status = ? WHERE id = ?').run('isolir', lay.id);
  db.prepare(`INSERT INTO isolir_riwayat (layanan_id, layanan_kode, pelanggan_id, jenis, tanggal, alasan, profil, user_nama, created_at)
    VALUES (?,?,?, 'isolir', ?, 'uji isolir', 'EXPIRED', 'uji', ?)`)
    .run(lay.id, lay.kode, pel.id, '2026-11-20', nowIso);
  r = await c.req('/admin/isolir-pelanggan');
  ok(r.status === 200, 'halaman Isolir Pelanggan 200', String(r.status));
  ok(/Data Isolir Pelanggan/.test(teks(r.text)), 'judul “Data Isolir Pelanggan” tampil');
  ok(r.text.includes(lay.kode), 'baris layanan isolir tampil', lay.kode);
  ok(/data-wa-kirim/.test(r.text) && /data-entitas="isolir"/, 'aksi Kirim WA tersedia');
  ok(/\/isolir-pelanggan\/\d+\/buka/.test(r.text), 'aksi Buka isolir tersedia');
  ok(/\/isolir-pelanggan\/\d+\/hapus/.test(r.text), 'aksi Hapus data isolir tersedia');

  /* Hapus data isolir → riwayat hilang, layanan TETAP ada & tetap isolir */
  const jmlRiwayat = db.prepare('SELECT COUNT(*) c FROM isolir_riwayat WHERE layanan_id = ?').get(lay.id).c;
  r = await c.post(`/admin/isolir-pelanggan/${lay.id}/hapus`, { _csrf: tok });
  ok(r.status === 302 && /dihapus/.test(loc(r)), 'hapus data isolir berhasil', loc(r).slice(0, 100));
  ok(db.prepare('SELECT COUNT(*) c FROM isolir_riwayat WHERE layanan_id = ?').get(lay.id).c === 0,
    `riwayat isolir terhapus (${jmlRiwayat} → 0)`);
  ok(!!db.prepare('SELECT id FROM layanan WHERE id = ?').get(lay.id), 'layanan TIDAK ikut terhapus');
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(lay.id).status === 'isolir',
    'status layanan tidak berubah oleh hapus data isolir');

  /* Buka isolir ditolak bila masih ada tunggakan (jujur) */
  const billing = require('../src/lib/billing.js');
  const tg = billing.buatTagihan({ ...lay, tarif: 165000, ppn: 0, diskon: 0 }, '2026-09');
  ok(tg.ok, 'invoice uji dibuat untuk uji buka isolir', tg.message);
  r = await c.post(`/admin/isolir-pelanggan/${lay.id}/buka`, { _csrf: tok });
  ok(/err=/.test(r.loc) && /belum lunas/i.test(loc(r)), 'buka isolir ditolak bila masih ada tunggakan',
    loc(r).slice(0, 120));
  /* Lunasi lalu buka isolir berhasil */
  const tgh = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? AND periode = ?').get(lay.id, '2026-09');
  db.prepare("UPDATE tagihan SET status='lunas', dibayar=total, paid_at=? WHERE id=?").run(nowIso, tgh.id);
  r = await c.post(`/admin/isolir-pelanggan/${lay.id}/buka`, { _csrf: tok });
  ok(r.status === 302, 'buka isolir dijalankan', String(r.status));
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(lay.id).status === 'aktif',
    'status layanan kembali aktif setelah isolir dibuka', loc(r).slice(0, 100));

  /* ============ 8) Aksi Kirim WA di 4 dashboard (template + pratinjau) == */
  console.log('\n== 8) Aksi Kirim WA + pratinjau di 4 dashboard ==');
  /* Pastikan tiap dashboard punya minimal satu baris supaya tombol aksi
     (yang dirender per baris) benar-benar ada. */
  db.prepare(`INSERT INTO berhenti_langganan (pelanggan_id, layanan_id, no_layanan, nama, alamat, no_wa, alasan,
      modem_diambil, tanggal, status, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?, 'belum', ?, 'aktif', ?, ?)`)
    .run(pel.id, lay.id, lay.kode, pel.nama, pel.alamat, NOMOR_PEL, 'uji kirim WA', '2026-11-26', nowIso, nowIso);
  db.prepare("UPDATE layanan SET status='isolir' WHERE id=?").run(lay.id);
  for (const [path, entitas, label] of [
    ['/admin/pelanggan', 'pelanggan', 'Data Pelanggan'],
    ['/admin/layanan', 'layanan', 'Daftar Layanan'],
    ['/admin/berhenti-langganan', 'berhenti', 'Berhenti Langganan'],
    ['/admin/isolir-pelanggan', 'isolir', 'Isolir Pelanggan']
  ]) {
    const x = await c.req(path);
    const punyaModal = /id="modal-kirim-wa"/.test(x.text);
    const punyaPemicu = x.text.includes('data-wa-kirim') || /data-wa-layanan/.test(x.text);
    const punyaScript = /kirim-wa\.js|layanan-wa\.js/.test(x.text);
    ok(x.status === 200 && punyaPemicu, `${label}: aksi kirim WA ada`, String(x.status));
    ok(punyaModal || entitas === 'layanan', `${label}: modal template tersedia`);
    ok(punyaScript, `${label}: skrip modal dimuat`);
  }

  /* Pratinjau = pesan yang benar-benar akan dikirim */
  r = await c.req(`/admin/api/kirim-wa/preview?entitas=pelanggan&id=${pel.id}&template=tagihan_baru`);
  let pj = {};
  try { pj = JSON.parse(r.text); } catch (e) { pj = {}; }
  ok(r.status === 200 && pj.ok, 'API pratinjau menjawab OK', r.text.slice(0, 120));
  ok(pj.isi && pj.isi.includes(pel.nama) && !/\{nama\}/.test(pj.isi),
    'pratinjau memakai data nyata pelanggan', String(pj.isi || '').slice(0, 90));
  r = await c.req(`/admin/api/kirim-wa/preview?entitas=pelanggan&id=${pel.id}&template=tidak_ada_tpl`);
  ok(r.status === 400, 'template tidak ada ditolak (400)', String(r.status));

  r = await c.req(`/admin/api/kirim-wa/opsi?entitas=pelanggan&id=${pel.id}`);
  let oj = {};
  try { oj = JSON.parse(r.text); } catch (e) { oj = {}; }
  ok(r.status === 200 && Array.isArray(oj.templates) && oj.templates.length > 5, 'API opsi mengirim daftar template',
    String((oj.templates || []).length));
  ok(oj.nomor && String(oj.nomor).includes('9501'), 'API opsi mengirim nomor pelanggan', String(oj.nomor));

  /* Kirim benar-benar terkirim (pelanggan + grup) */
  wa.state.terkirim.length = 0;
  r = await c.post('/admin/kirim-wa', {
    _csrf: tok, entitas: 'pelanggan', id: String(pel.id), template: 'tagihan_baru',
    tujuan: 'gangguan', ke_pelanggan: '1', kembali: '/admin/pelanggan'
  });
  ok(r.status === 302 && /terkirim/i.test(loc(r)), 'kirim WA dari dashboard berhasil', loc(r).slice(0, 120));
  ok(wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN).length >= 1, 'pesan masuk grup gangguan');
  ok(wa.state.terkirim.filter(m => String(m.to).includes('6281200009501')).length >= 1, 'pesan masuk nomor pelanggan');

  /* Validasi: tanpa tujuan & tanpa nomor → ditolak */
  r = await c.post('/admin/kirim-wa', {
    _csrf: tok, entitas: 'pelanggan', id: String(pel.id), template: 'tagihan_baru', tujuan: 'tidak', kembali: '/admin/pelanggan'
  });
  ok(/err=/.test(r.loc), 'tanpa tujuan dinolak dengan pesan', loc(r).slice(0, 100));

  /* Entitas berhenti & isolir bisa dipratinjau */
  const bh = db.prepare('SELECT * FROM berhenti_langganan ORDER BY id DESC LIMIT 1').get();
  r = await c.req(`/admin/api/kirim-wa/preview?entitas=berhenti&id=${bh.id}&template=berhenti_langganan_grup`);
  let bj = {};
  try { bj = JSON.parse(r.text); } catch (e) { bj = {}; }
  ok(r.status === 200 && bj.ok && /uji/i.test(String(bj.isi || '')), 'pratinjau berhenti langganan memuat alasan',
    String(bj.isi || '').slice(0, 80));
  db.prepare("UPDATE layanan SET status='isolir' WHERE id=?").run(lay.id);
  r = await c.req(`/admin/api/kirim-wa/preview?entitas=isolir&id=${lay.id}&template=tanya_isolir_2bulan`);
  ok(r.status === 200 && JSON.parse(r.text).ok, 'pratinjau isolir berhasil', r.text.slice(0, 90));
  db.prepare("UPDATE layanan SET status='aktif' WHERE id=?").run(lay.id);

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  await routerAktif.close().catch(() => {});
  await wa.close().catch(() => {});
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

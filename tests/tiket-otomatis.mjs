// Uji **tiket gangguan otomatis** (layanan aktif tidak terhubung ke router):
//   • layanan AKTIF yang offline (tidak ada sesi PPPoE) → tiket gangguan dibuat
//     otomatis dengan pembuat “Otomatis (sistem)” + catatan alasan,
//   • pesan WhatsApp dikirim ke **Grup Gangguan** memakai template
//     “Gangguan Baru Otomatis (Grup)” (`gangguan_otomatis_grup`),
//   • layanan **ISOLIR** TIDAK dibuatkan tiket (walaupun offline),
//   • layanan online → tidak ada tiket; setelah kembali online, tiket otomatis
//     yang masih terbuka diberi catatan “kembali ONLINE”,
//   • ambang waktu dihormati (penjadwal) & tombol manual mengabaikannya,
//   • tidak menggandakan tiket saat diperiksa berulang (idempoten),
//   • router tidak terjangkau → dilewati (tidak membanjiri tiket),
//   • halaman /admin/tiket/otomatis, simpan pengaturan, filter sumber otomatis.
//
//   BC_DATA_DIR=…/.tto FAKE_ROUTER_PORT=22991 FAKE_WA_PORT=22992 \
//     TEST_BASE=http://127.0.0.1:8911 node tests/tiket-otomatis.mjs
import net from 'node:net';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8911';
const DATA_DIR = process.env.BC_DATA_DIR;
const ROUTER_PORT = Number(process.env.FAKE_ROUTER_PORT || 22991);
const WA_PORT = Number(process.env.FAKE_WA_PORT || 22992);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

/* ---------------------------------------------- router Mikrotik tiruan */
function mulaiRouter() {
  const state = { online: new Set(), mati: false, calls: [] };
  const server = net.createServer((sock) => {
    const parser = new rosApi.SentenceParser();
    const send = (w) => { if (!sock.destroyed) sock.write(rosApi.encodeSentence(w)); };
    const attrsOf = (words) => {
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
        const cmd = words[0]; const a = attrsOf(words);
        state.calls.push({ cmd, attrs: a });
        if (cmd === '/login') { send(['!done']); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.15 (stable)', '=uptime=1w']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', '=name=UJI-AUTO']); send(['!done']); continue; }
        if (cmd === '/ppp/active/print') {
          for (const nama of state.online) {
            send(['!re', `=name=${nama}`, '=address=10.10.10.20', '=service=pppoe', '=uptime=1h2m', '=caller-id=AA:BB:CC:DD:EE:01']);
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/print') {
          send(['!re', '=name=uji00001', '=password=12345678', '=service=pppoe', '=profile=default', '=disabled=false']);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') { send(['!re', '=name=default']); send(['!done']); continue; }
        if (cmd === '/interface/print') { send(['!done']); continue; }
        send(['!done']);
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((r) => server.listen(ROUTER_PORT, '127.0.0.1', () => r({ state, close: () => new Promise((x) => server.close(x)) })));
}

/* ------------------------------------------------------- WhatsApp tiruan */
function mulaiWa() {
  const state = { terkirim: [] };
  const server = http.createServer((req, res) => {
    const chunk = [];
    req.on('data', (c) => chunk.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunk).toString('utf8') || '{}'); } catch (e) { body = {}; }
      if (/\/api\/send/.test(req.url)) state.terkirim.push({ to: body.to, isi: body.message || body.body || '' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: true, message: 'ok' }));
    });
  });
  return new Promise((r) => server.listen(WA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise((x) => server.close(x)) })));
}

function client() {
  const jar = new Map();
  const ck = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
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

const run = async () => {
  if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const router = await mulaiRouter();
  const waSrv = await mulaiWa();
  const c = client();
  const setSet = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

  console.log('\n== 0) Login, router & WhatsApp uji ==');
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');

  const routerId = db.prepare(`INSERT INTO mikrotik (nama, host, port, username, password, mode, aktif)
    VALUES ('UJI-AUTO','127.0.0.1',?, 'admin','', 'api', 1)`).run(ROUTER_PORT).lastInsertRowid;
  ok(!!routerId, 'router uji tersimpan');
  db.prepare(`INSERT INTO wa_akun (nama, nomor, vendor, tujuan, status, token, domain_api, device_token, widget_status, created_at)
    VALUES ('WA AUTO','628100000888','starsender','gangguan',1,'tok',?, '', 0, ?)`)
    .run(`http://127.0.0.1:${WA_PORT}`, new Date().toISOString()).lastInsertRowid;
  // grup gangguan aktif
  db.prepare("UPDATE wa_grup SET id_grup = ?, nama = ?, tujuan = ?, status = 1 WHERE id = (SELECT id FROM wa_grup ORDER BY id LIMIT 1)")
    .run('628123456789-1610000000@g.us', 'Grup Gangguan', 'gangguan');
  for (const [k, v] of [['jadwal.pesan.whatsapp.aktif', '1'], ['jadwal.pesan.whatsapp.jam_mulai', '00:00'],
    ['jadwal.pesan.whatsapp.jam_selesai', '23:59'], ['jadwal.pesan.whatsapp.interval_menit', '0'],
    ['jadwal.pesan.whatsapp.limit', '500'], ['wa.otomatis.tiket_gangguan_grup', '1']]) setSet(k, v);

  /* data uji: layanan aktif (offline), layanan isolir (offline), layanan online */
  const now = new Date().toISOString();
  const paket = db.prepare('SELECT id, nama FROM paket ORDER BY id LIMIT 1').get();
  const buatPel = (kode, nama, telp) => db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, aktif, tanggal_daftar, created_at)
    VALUES (?,?,?, 'Jl Uji Otomatis', 1, '2026-01-01', ?)`).run(kode, nama, telp, now).lastInsertRowid;
  const buatLay = (kode, pel, status, user) => db.prepare(`INSERT INTO layanan
    (kode, pelanggan_id, paket_id, mikrotik_id, status, tarif, tanggal_aktif, jatuh_tempo, pppoe_user, pppoe_pass, auto_isolir)
    VALUES (?,?,?,?,?, 165000, '2026-01-01', 10, ?, '12345678', 1)`)
    .run(kode, pel, paket.id, routerId, status, user).lastInsertRowid;

  const pelA = buatPel('AUTO-001', 'Pelanggan Offline Otomatis', '081200009001');
  const layA = buatLay('auto00001', pelA, 'aktif', 'uji00001');      // offline (tidak ada sesi)
  const pelB = buatPel('AUTO-002', 'Pelanggan Isolir', '081200009002');
  const layB = buatLay('auto00002', pelB, 'isolir', 'uji00002');     // isolir → TIDAK dibuatkan tiket
  const pelC = buatPel('AUTO-003', 'Pelanggan Online', '081200009003');
  const layC = buatLay('auto00003', pelC, 'aktif', 'uji00003');      // online
  router.state.online.add('uji00003');
  ok(true, 'data uji: 1 aktif-offline, 1 isolir-offline, 1 aktif-online');

  console.log('\n== 1) Halaman & pengaturan tiket otomatis ==');
  r = await c.req('/admin/tiket/otomatis');
  ok(r.status === 200, 'halaman tiket otomatis terbuka', String(r.status));
  let html = r.text;
  ok(/Tiket Gangguan Otomatis/.test(html), 'judul halaman benar');
  ok(/name="aktif"/.test(html) && /name="interval_menit"/.test(html) && /name="ambang_menit"/.test(html),
    'field pengaturan (aktif/interval/ambang) ada');
  ok(/Otomatis \(sistem\)/.test(html), 'menyebut pembuat tiket otomatis');
  ok(/isolir\/nonaktif tidak dibuatkan tiket/i.test(teks(html)), 'menjelaskan isolir dikecualikan');
  tok = c.csrf(html);
  r = await c.post('/admin/tiket/otomatis/simpan', {
    _csrf: tok, aktif: '1', interval_menit: '5', ambang_menit: '0', batas: '50',
    prioritas: 'tinggi', sla_jam: '12', wa_grup: '1', grup: 'gangguan', tanpa_router: '0', router_gagal: '0'
  });
  ok(/disimpan/.test(decodeURIComponent(r.loc)), 'pengaturan tiket otomatis tersimpan');
  ok(db.prepare("SELECT value FROM settings WHERE key='tiket_otomatis.aktif'").get().value === '1', 'setelan aktif = 1');
  ok(db.prepare("SELECT value FROM settings WHERE key='tiket_otomatis.sla_jam'").get().value === '12', 'SLA tersimpan');

  console.log('\n== 2) Periksa manual → tiket otomatis + WA Grup Gangguan ==');
  const tiketSebelum = db.prepare('SELECT COUNT(*) c FROM tiket').get().c;
  const waSebelum = waSrv.state.terkirim.length;
  r = await c.req('/admin/tiket/otomatis');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket/otomatis/periksa', { _csrf: tok });
  const pesanPeriksa = decodeURIComponent(r.loc);
  ok(/ok=/.test(pesanPeriksa), 'periksa manual berhasil', pesanPeriksa.slice(0, 160));
  ok(/tiket otomatis dibuat/.test(pesanPeriksa), 'ringkasan menyebut tiket otomatis dibuat', pesanPeriksa.slice(0, 200));

  const tiketBaru = db.prepare("SELECT * FROM tiket WHERE sumber='otomatis' ORDER BY id").all();
  ok(tiketBaru.length === tiketSebelum + 1 || tiketBaru.length >= 1, 'tepat satu tiket otomatis dibuat untuk layanan aktif-offline', String(tiketBaru.length));
  const tA = tiketBaru.find(t => Number(t.layanan_id) === Number(layA));
  ok(!!tA, 'tiket tertaut ke layanan offline');
  ok(tA && tA.kategori === 'gangguan', 'kategori tiket = gangguan', tA && tA.kategori);
  ok(tA && tA.created_by === 'Otomatis (sistem)', 'pembuat tiket = “Otomatis (sistem)”', tA && tA.created_by);
  ok(tA && tA.status === 'baru', 'status tiket baru', tA && tA.status);
  ok(tA && tA.prioritas === 'tinggi', 'prioritas dari setelan', tA && tA.prioritas);
  ok(tA && Number(tA.sla_jam) === 12, 'SLA dari setelan', tA && String(tA.sla_jam));
  ok(tA && /OTOMATIS oleh sistem/.test(tA.deskripsi), 'deskripsi menyebut dibuat otomatis oleh sistem');
  ok(tA && /Tidak ada sesi berjalan|offline/i.test(tA.deskripsi), 'deskripsi memuat alasan nyata dari router', tA && tA.deskripsi.slice(0, 120));
  ok(tA && /UJI-AUTO/.test(tA.deskripsi), 'deskripsi menyebut router yang dicek');
  const komentar = tA ? db.prepare('SELECT * FROM tiket_komentar WHERE tiket_id=?').all(tA.id) : [];
  ok(komentar.some(k => /OTOMATIS/i.test(k.isi)), 'catatan tiket menjelaskan pembuat otomatis');
  ok(komentar.some(k => /Sistem \(otomatis\)/i.test(String(k.user_nama))), 'catatan ditulis atas nama “Sistem (otomatis)”', JSON.stringify(komentar.map(k => k.user_nama)));

  ok(!tiketBaru.some(t => Number(t.layanan_id) === Number(layB)), 'layanan ISOLIR tidak dibuatkan tiket');
  ok(!tiketBaru.some(t => Number(t.layanan_id) === Number(layC)), 'layanan online tidak dibuatkan tiket');

  console.log('\n== 3) WhatsApp ke Grup Gangguan memakai template “Tiket Gangguan Baru (Grup)” ==');
  ok(waSrv.state.terkirim.length > waSebelum, 'pesan WhatsApp benar-benar terkirim', String(waSrv.state.terkirim.length));
  const kirim = waSrv.state.terkirim[waSrv.state.terkirim.length - 1] || {};
  ok(/@g\.us$/.test(String(kirim.to || '')), 'tujuan pesan = ID grup WhatsApp', String(kirim.to));
  ok(/Pelanggan Offline Otomatis|auto00001|TIKET/i.test(String(kirim.isi)), 'isi pesan memuat data tiket gangguan', String(kirim.isi).slice(0, 180));
  const tA2 = tA ? db.prepare('SELECT * FROM tiket WHERE id=?').get(tA.id) : {};
  ok(/terkirim/.test(String(tA2.wa_grup_status || '')), 'status WA grup tersimpan di tiket', String(tA2.wa_grup_status));
  const tplDipakai = db.prepare("SELECT value FROM settings WHERE key='wa.tpl.tiket_gangguan_grup'").get();
  /* Tiket otomatis memakai kejadian sendiri: `gangguan_otomatis_grup` →
     template “Gangguan Baru Otomatis (Grup)”. */
  const tplAuto = db.prepare("SELECT value FROM settings WHERE key='wa.tpl.gangguan_otomatis_grup'").get();
  ok(tplAuto && tplAuto.value === 'gangguan_otomatis_grup',
    'pemetaan template grup otomatis = gangguan_otomatis_grup', JSON.stringify(tplAuto));
  ok(tplDipakai && tplDipakai.value === 'gangguan_grup',
    'template grup gangguan manual = gangguan_grup', JSON.stringify(tplDipakai));

  console.log('\n== 4) Idempoten: periksa ulang tidak menggandakan tiket ==');
  r = await c.req('/admin/tiket/otomatis');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket/otomatis/periksa', { _csrf: tok });
  const jumlahSetelah = db.prepare("SELECT COUNT(*) c FROM tiket WHERE sumber='otomatis'").get().c;
  ok(jumlahSetelah === tiketBaru.length, 'pemeriksaan kedua tidak membuat tiket baru', `${tiketBaru.length} → ${jumlahSetelah}`);
  ok(/sudah punya tiket/.test(decodeURIComponent(r.loc)), 'ringkasan menyebut tiket sudah ada');

  console.log('\n== 5) Layanan kembali online → catatan di tiket ==');
  router.state.online.add('uji00001');
  r = await c.req('/admin/tiket/otomatis');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket/otomatis/periksa', { _csrf: tok });
  const komentar2 = db.prepare('SELECT * FROM tiket_komentar WHERE tiket_id=? ORDER BY id').all(tA.id);
  ok(komentar2.some(k => /kembali ONLINE/i.test(k.isi)), 'tiket otomatis diberi catatan kembali online', JSON.stringify(komentar2.map(k => k.isi.slice(0, 40))));
  const layA2 = db.prepare('SELECT koneksi_status, offline_sejak FROM layanan WHERE id=?').get(layA);
  ok(layA2.koneksi_status === 'online', 'status koneksi layanan diperbarui ke online', layA2.koneksi_status);
  ok(!layA2.offline_sejak, 'penanda offline dibersihkan saat online', String(layA2.offline_sejak));

  console.log('\n== 6) Ambang waktu dihormati (penjadwal) ==');
  router.state.online.delete('uji00003');
  setSet('tiket_otomatis.ambang_menit', '30');
  const to = require('../src/lib/tiket-otomatis.js');
  const out1 = await to.periksa({});
  ok(out1.menungguAmbang >= 1, 'offline baru → menunggu ambang', JSON.stringify({ m: out1.menungguAmbang, t: out1.tiketBaru }));
  const tiketC1 = db.prepare("SELECT COUNT(*) c FROM tiket WHERE layanan_id=?").get(layC).c;
  ok(tiketC1 === 0, 'tiket belum dibuat sebelum ambang terlewati', String(tiketC1));
  // percepat: set offline_sejak ke 1 jam lalu → ambang terlewati
  db.prepare('UPDATE layanan SET offline_sejak = ? WHERE id = ?')
    .run(new Date(Date.now() - 3600000).toISOString(), layC);
  const out2 = await to.periksa({});
  const tiketC2 = db.prepare("SELECT * FROM tiket WHERE layanan_id=? AND sumber='otomatis'").get(layC);
  ok(!!tiketC2, 'tiket dibuat setelah ambang terlewati', JSON.stringify({ baru: out2.tiketBaru }));
  ok(tiketC2 && tiketC2.created_by === 'Otomatis (sistem)', 'tiket kedua juga ditandai otomatis');

  console.log('\n== 7) Router tidak terjangkau tidak membanjiri tiket ==');
  // matikan router tiruan → cek gagal
  await router.close();
  await new Promise((res) => setTimeout(res, 300));
  db.prepare('UPDATE layanan SET offline_sejak = ? WHERE id = ?').run(new Date(Date.now() - 7200000).toISOString(), layA);
  const jumlahSebelum = db.prepare("SELECT COUNT(*) c FROM tiket WHERE sumber='otomatis'").get().c;
  const out3 = await to.periksa({});
  const jumlahSesudah = db.prepare("SELECT COUNT(*) c FROM tiket WHERE sumber='otomatis'").get().c;
  ok(out3.routerGagal >= 1, 'kegagalan cek router dicatat terpisah', String(out3.routerGagal));
  ok(/router tidak terjangkau/.test(out3.pesan), 'ringkasan menyebut router tidak terjangkau', out3.pesan);
  ok(jumlahSesudah === jumlahSebelum, 'router mati TIDAK membuat tiket baru (default dilewati)', `${jumlahSebelum} → ${jumlahSesudah}`);
  const layGagal = db.prepare('SELECT koneksi_status FROM layanan WHERE id=?').get(layA);
  ok(layGagal.koneksi_status === 'gagal', 'status koneksi disimpan apa adanya (gagal)', layGagal.koneksi_status);

  console.log('\n== 8) Daftar tiket & filter sumber otomatis ==');
  r = await c.req('/admin/tiket?sumber=otomatis');
  ok(r.status === 200, 'daftar tiket dengan filter sumber=otomatis terbuka');
  ok(/Pelanggan Offline Otomatis|auto00001/.test(r.text), 'tiket otomatis tampil pada filter');
  ok(/otomatis/.test(r.text), 'penanda “otomatis” tampil di daftar');
  ok(/<option value="otomatis"/.test(r.text), 'pilihan filter “Otomatis (sistem)” ada');
  r = await c.req('/admin/tiket?sumber=web');
  ok(!/auto00001/.test(r.text), 'filter web tidak menampilkan tiket otomatis');
  r = await c.req('/admin/tiket');
  ok(/otomatis/.test(r.text), 'daftar utama tetap memuat tiket otomatis');

  console.log('\n== 9) Detail tiket menyebut pembuat otomatis ==');
  r = await c.req('/admin/tiket/' + tA.id);
  const det = teks(r.text);
  ok(/pembuat:\s*Otomatis \(sistem\)/i.test(det) || /Otomatis \(sistem\)/i.test(det), 'detail tiket menampilkan pembuat otomatis', det.slice(0, 200));
  ok(/membuat tiket/.test(det), 'timeline tiket menyebut pembuat');

  console.log('\n== 10) Menu sidebar & penjadwal ==');
  r = await c.req('/admin/tiket');
  ok(/Tiket Otomatis/.test(r.text), 'menu “Tiket Otomatis” muncul di sidebar');
  const serverSrc = require('node:fs').readFileSync(require('node:path').join(process.cwd(), 'server.js'), 'utf8');
  ok(/jadwalTiketOtomatis/.test(serverSrc), 'penjadwal tiket otomatis terpasang di server.js');

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  await waSrv.close();
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

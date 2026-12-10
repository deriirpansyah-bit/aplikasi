// Uji 8 permintaan lanjutan (tanpa aplikasi HP — lihat tests/app-hp.mjs):
//  1) Harga Paket terisi otomatis mengikuti paket (manual tetap bisa),
//  2) Media koneksi LAN → field Nama Hub & Port Hub (tersimpan di layanan),
//  3) Konfigurasi Mikrotik tanpa field “Profil” (Profil Mikrotik tetap ada),
//  4) Kata sandi Mikrotik otomatis acak 8 angka,
//  5) Backup APLIKASI otomatis & manual + pengaturan (+ ringkasan Telegram),
//  6) Backup ROUTER otomatis & manual + pengaturan (+ file .rsc ke Telegram),
//  7) Template WhatsApp “Tanya Isolir 2 Bulan” tersedia + sakelar otomatis,
//  8) Pengingat bulanan otomatis untuk layanan menunggak > 2 bulan.
//
// Router & Telegram tiruan yang benar-benar memverifikasi lalu lintasnya.
//
//   BC_DATA_DIR=…/.tf9 FAKE_ROUTER_PORT=22961 FAKE_TG_PORT=22962 \
//     TELEGRAM_API_BASE=http://127.0.0.1:22962 TEST_BASE=http://127.0.0.1:8601 \
//     node tests/permintaan-9.mjs
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8601';
const DATA_DIR = process.env.BC_DATA_DIR;
const ROUTER_PORT = Number(process.env.FAKE_ROUTER_PORT || 22961);
const TG_PORT = Number(process.env.FAKE_TG_PORT || 22962);
const WA_PORT = Number(process.env.FAKE_WA_PORT || 22963);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

/* ------------------------------------------------ RouterOS API tiruan */
function mulaiRouter() {
  const state = { calls: [], exports: [], backups: [] };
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
        if (cmd === '/system/identity/print') { send(['!re', '=name=UJI-BACKUP']); send(['!done']); continue; }
        if (cmd === '/export') {
          // RouterOS asli bisa mengembalikan baris konfigurasi; kita tiru bentuk itu.
          const baris = ['# jan/01/2026 by RouterOS 7.15', '/interface bridge add name=bridge-lan', '/ip address add address=10.10.10.1/24 interface=bridge-lan'];
          for (const b of baris) send(['!re', `=output=${b}`]);
          state.exports.push(baris.join('\n'));
          send(['!done']); continue;
        }
        if (cmd === '/system/backup/save') { state.backups.push(a.name || ''); send(['!done']); continue; }
        send(['!done']);
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((r) => server.listen(ROUTER_PORT, '127.0.0.1', () => r({ state, close: () => new Promise((x) => server.close(x)) })));
}

/* ----------------------------------------------------- Telegram tiruan */
function mulaiTelegram() {
  const state = { pesan: [], dokumen: [] };
  const server = http.createServer((req, res) => {
    const chunk = [];
    req.on('data', (c) => chunk.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunk);
      const jenis = /sendDocument/.test(req.url) ? 'dokumen' : 'pesan';
      if (jenis === 'dokumen') {
        const teks = body.toString('latin1');
        const nama = (/filename="([^"]+)"/.exec(teks) || [])[1] || '';
        state.dokumen.push({ nama, byte: body.length, isi: teks });
      } else {
        let isi = {};
        try { isi = JSON.parse(body.toString('utf8')); } catch (e) { isi = {}; }
        state.pesan.push(isi);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: state.pesan.length + 1 } }));
    });
  });
  return new Promise((r) => server.listen(TG_PORT, '127.0.0.1', () => r({ state, close: () => new Promise((x) => server.close(x)) })));
}

/* --------------------------------------------------------- WA tiruan */
function mulaiWa() {
  const state = { terkirim: [] };
  const server = http.createServer((req, res) => {
    const chunk = [];
    req.on('data', (c) => chunk.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunk).toString('utf8') || '{}'); } catch (e) { body = {}; }
      if (/\/api\/send/.test(req.url)) {
        state.terkirim.push({ to: body.to, isi: body.message || body.body || '' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: true, message: 'ok' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: true }));
    });
  });
  return new Promise((r) => server.listen(WA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise((x) => server.close(x)) })));
}

/* -------------------------------------------------------------- klien */
function client() {
  let cookie = '';
  async function req(p, opts = {}) {
    const res = await fetch(BASE + p, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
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
  const tg = await mulaiTelegram();
  const waSrv = await mulaiWa();
  const c = client();

  console.log('\n== 0) Login admin & siapkan integrasi uji ==');
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');

  const setSet = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
  setSet('telegram.bot_token', '123456:UJI');
  setSet('telegram.chat_id', '999');
  const mkRouter = db.prepare(`INSERT INTO mikrotik (nama, host, port, username, password, mode, aktif)
    VALUES ('UJI-BACKUP','127.0.0.1',?, 'admin','', 'api', 1)`).run(ROUTER_PORT).lastInsertRowid;
  ok(!!mkRouter, 'router uji tersimpan');
  const waAkun = db.prepare(`INSERT INTO wa_akun (nama, nomor, vendor, tujuan, status, token, domain_api, device_token, widget_status, created_at)
    VALUES ('WA UJI','628100000999','starsender','semua',1,'tok',?, '', 0, ?)`)
    .run(`http://127.0.0.1:${WA_PORT}`, new Date().toISOString()).lastInsertRowid;
  ok(!!waAkun, 'akun WhatsApp uji tersimpan');
  // jendela kirim 24 jam agar pesan tidak masuk antrian
  for (const [k, v] of [['jadwal.pesan.whatsapp.aktif', '1'], ['jadwal.pesan.whatsapp.jam_mulai', '00:00'],
    ['jadwal.pesan.whatsapp.jam_selesai', '23:59'], ['jadwal.pesan.whatsapp.interval_menit', '0'],
    ['jadwal.pesan.whatsapp.limit', '500']]) setSet(k, v);

  /* --------------------------------------------- 1) Harga paket otomatis */
  console.log('\n== 1) Harga Paket mengikuti paket (manual tetap bisa) ==');
  r = await c.req('/admin/pelanggan/baru');
  let html = r.text;
  ok(/name="paket_id"[^>]*id="f-paket_id"/.test(html), 'select paket ada');
  ok(/<option value="\d+"[^>]*data-harga="\d+"/.test(html), 'setiap paket membawa data-harga untuk pengisian otomatis');
  const js = fs.readFileSync(path.join(process.cwd(), 'public/js/pelanggan-form.js'), 'utf8');
  ok(/terapkanHarga/.test(js) && /tarifManual/.test(js), 'JS mengisi tarif dari paket & menghormati isian manual');
  ok(/paketSel\.addEventListener\('change', function \(\) \{ terapkanHarga\(true\); \}\)/.test(js),
    'mengganti paket memperbarui tarif');

  /* ------------------------- 2) Media koneksi LAN: Nama Hub & Port Hub */
  console.log('\n== 2) Media koneksi LAN → Nama Hub & Port Hub ==');
  ok(/id="f-nama_hub"/.test(html) && /id="f-port_hub"/.test(html), 'field Nama Hub & Port Hub ada di form pelanggan baru');
  ok(/data-media-lan/.test(html), 'field hub disembunyikan sampai media LAN dipilih');
  ok(/data-nama=/.test(html), 'pilihan media membawa nama untuk deteksi LAN');
  const lanId = db.prepare("SELECT id FROM media_koneksi WHERE nama LIKE '%LAN%' LIMIT 1").get();
  ok(!!lanId, 'master media koneksi LAN tersedia', String(lanId && lanId.id));
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  r = await c.post('/admin/pelanggan', {
    _csrf: c.csrf((await c.req('/admin/pelanggan/baru')).text),
    nama: 'Pelanggan Hub LAN', telepon: '081200007001', alamat: 'Jl Hub 1', aktif: '1',
    paket_id: String(paket.id), tarif: '175000', jatuh_tempo: '10', kode_unik_aktif: '0',
    media_koneksi_id: String(lanId.id), nama_hub: 'HUB-CIKONENG-01', port_hub: '12', mt_action: 'baru'
  });
  ok(r.status === 302, 'pelanggan dengan media LAN tersimpan', r.loc.slice(0, 120));
  const layHub = db.prepare(`SELECT l.* FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id
    WHERE p.nama='Pelanggan Hub LAN'`).get();
  ok(layHub && layHub.nama_hub === 'HUB-CIKONENG-01', 'Nama Hub tersimpan di layanan', layHub && layHub.nama_hub);
  ok(layHub && String(layHub.port_hub) === '12', 'Port Hub tersimpan di layanan', layHub && layHub.port_hub);
  ok(layHub && Number(layHub.tarif) === 175000, 'tarif manual 175.000 tetap dipakai (tidak ditimpa harga paket)', layHub && String(layHub.tarif));

  /* ----------------------- 3 & 4) Konfigurasi Mikrotik: tanpa Profil, 8 angka */
  console.log('\n== 3-4) Konfigurasi Mikrotik: “Profil” dihapus, sandi 8 angka ==');
  ok(!/name="pilih_profile"/.test(html), 'field “Profil” TIDAK ada lagi');
  ok(/name="profile_router"/.test(html), 'field “Profil Mikrotik” tetap ada');
  ok(/data-auto-pass="8"/.test(html) && /id="btn-pass-acak"/.test(html), 'input sandi bertanda otomatis 8 angka + tombol acak');
  ok(/assets\/js\/sandi-acak\.js/.test(html), 'script pengacak sandi dimuat');
  const sandiJs = fs.readFileSync(path.join(process.cwd(), 'public/js/sandi-acak.js'), 'utf8');
  ok(/data-auto-pass/.test(sandiJs) && /Math\.floor\(Math\.random\(\) \* 10\)/.test(sandiJs), 'pengacak menghasilkan angka 0–9');
  r = await c.post('/admin/pelanggan', {
    _csrf: c.csrf((await c.req('/admin/pelanggan/baru')).text),
    nama: 'Pelanggan Sandi Otomatis', telepon: '081200007002', alamat: 'Jl Sandi', aktif: '1',
    paket_id: String(paket.id), jatuh_tempo: '10', kode_unik_aktif: '0', mt_action: 'baru', pppoe_pass: ''
  });
  const laySandi = db.prepare(`SELECT l.* FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id
    WHERE p.nama='Pelanggan Sandi Otomatis'`).get();
  ok(laySandi && /^\d{8}$/.test(String(laySandi.pppoe_pass)), 'sandi kosong → dibuat 8 angka', laySandi && laySandi.pppoe_pass);
  ok(laySandi && laySandi.pppoe_user === laySandi.kode, 'user mikrotik tetap = no. layanan');

  /* ------------------------------------------ 5) Backup aplikasi */
  console.log('\n== 5) Backup aplikasi: manual, pengaturan, Telegram ==');
  r = await c.req('/admin/pengaturan/backup');
  html = r.text;
  ok(r.status === 200 && /Backup Aplikasi/.test(html), 'halaman Backup terbuka');
  ok(/name="backup_aktif"/.test(html) && /name="backup_interval"/.test(html) && /name="backup_maks"/.test(html),
    'pengaturan otomatis (aktif/interval/maksimal) tersedia');
  ok(/Kirim ke Telegram/.test(html), 'opsi kirim ke Telegram ada');
  tok = c.csrf(html);
  r = await c.post('/admin/pengaturan/backup/simpan', {
    _csrf: tok, jenis: 'app', backup_aktif: '1', backup_interval: '12', backup_maks: '3', backup_telegram: '1'
  });
  ok(/disimpan/.test(decodeURIComponent(r.loc)), 'pengaturan backup aplikasi tersimpan', decodeURIComponent(r.loc).slice(0, 120));
  ok(db.prepare("SELECT value FROM settings WHERE key='backup.aktif'").get().value === '1', 'setting backup.aktif = 1');
  ok(db.prepare("SELECT value FROM settings WHERE key='backup.interval_jam'").get().value === '12', 'interval 12 jam tersimpan');
  ok(db.prepare("SELECT value FROM settings WHERE key='backup.maks'").get().value === '3', 'maksimal berkas 3 tersimpan');

  const sebelumTg = tg.state.pesan.length;
  r = await c.req('/admin/pengaturan/backup');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pengaturan/backup/jalankan', { _csrf: tok });
  const pesanBackup = decodeURIComponent(r.loc);
  ok(/ok=/.test(pesanBackup) && /Snapshot/.test(pesanBackup), 'backup manual berhasil', pesanBackup.slice(0, 140));
  const folderBackup = path.join(DATA_DIR, 'backups');
  const berkas = fs.existsSync(folderBackup) ? fs.readdirSync(folderBackup).filter(f => /\.sqlite$/.test(f)) : [];
  ok(berkas.length >= 1, 'berkas snapshot database dibuat', String(berkas.length));
  ok(tg.state.pesan.length > sebelumTg, 'ringkasan backup dikirim ke Telegram', String(tg.state.pesan.length));
  const isiTg = JSON.stringify(tg.state.pesan[tg.state.pesan.length - 1] || {});
  ok(/Backup aplikasi selesai/.test(isiTg), 'isi pesan Telegram menyebut backup aplikasi', isiTg.slice(0, 160));
  // retensi: maksimal 3 berkas
  for (let i = 0; i < 4; i++) {
    await c.req('/admin/pengaturan/backup');
    const t2 = c.csrf((await c.req('/admin/pengaturan/backup')).text);
    await new Promise(res => setTimeout(res, 1100)); // nama berkas memakai detik
    await c.post('/admin/pengaturan/backup/jalankan', { _csrf: t2 });
  }
  const berkas2 = fs.readdirSync(folderBackup).filter(f => /\.sqlite$/.test(f));
  ok(berkas2.length <= 3, 'berkas lama dihapus otomatis sesuai “simpan maksimal”', String(berkas2.length));

  /* -------------------------------------------- 6) Backup router */
  console.log('\n== 6) Backup router: /export nyata, pengaturan, file ke Telegram ==');
  r = await c.req('/admin/pengaturan/backup');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pengaturan/backup/simpan', {
    _csrf: tok, jenis: 'router', backup_router_aktif: '1', backup_router_interval: '24',
    backup_router_maks: '5', backup_router_telegram: '1', backup_router_id: ''
  });
  ok(/disimpan/.test(decodeURIComponent(r.loc)), 'pengaturan backup router tersimpan');
  ok(db.prepare("SELECT value FROM settings WHERE key='backup.router_aktif'").get().value === '1', 'setting backup.router_aktif = 1');

  const dokSebelum = tg.state.dokumen.length;
  r = await c.req('/admin/pengaturan/backup');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pengaturan/backup/router/jalankan', { _csrf: tok });
  const pesanRouter = decodeURIComponent(r.loc);
  ok(/ok=/.test(pesanRouter), 'backup router berhasil', pesanRouter.slice(0, 160));
  ok(router.state.calls.some(x => x.cmd === '/export'), 'perintah /export benar-benar dijalankan ke router');
  const folderRouter = path.join(folderBackup, 'router');
  const rsc = fs.existsSync(folderRouter) ? fs.readdirSync(folderRouter).filter(f => f.endsWith('.rsc')) : [];
  ok(rsc.length >= 1, 'file .rsc konfigurasi disimpan', String(rsc.length));
  const isiRsc = rsc.length ? fs.readFileSync(path.join(folderRouter, rsc[0]), 'utf8') : '';
  ok(/interface bridge add name=bridge-lan/.test(isiRsc), 'isi .rsc berasal dari router (bukan karangan)', isiRsc.slice(0, 80));
  ok(tg.state.dokumen.length > dokSebelum, 'file .rsc dikirim sebagai dokumen Telegram', String(tg.state.dokumen.length));
  const dokTerakhir = tg.state.dokumen[tg.state.dokumen.length - 1] || {};
  ok(/\.rsc/.test(String(dokTerakhir.nama)), 'nama dokumen Telegram berakhiran .rsc', String(dokTerakhir.nama));

  // router tidak terjangkau → dilaporkan gagal (bukan sukses palsu)
  db.prepare('UPDATE mikrotik SET host = ? WHERE id = ?').run('127.0.0.1:1', mkRouter);
  r = await c.req('/admin/pengaturan/backup');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pengaturan/backup/router/jalankan', { _csrf: tok });
  const gagalRouter = decodeURIComponent(r.loc);
  ok(/err=/.test(gagalRouter), 'router tak terjangkau dijawab error', gagalRouter.slice(0, 140));
  db.prepare('UPDATE mikrotik SET host = ? WHERE id = ?').run('127.0.0.1', mkRouter);

  /* --------------------------------- 7) Template tanya isolir 2 bulan */
  console.log('\n== 7) Template WhatsApp “Tanya Isolir 2 Bulan” ==');
  const tpl = db.prepare("SELECT * FROM wa_template WHERE kode='tanya_isolir_2bulan'").get();
  ok(!!tpl && Number(tpl.aktif) === 1, 'template tersedia & aktif di database');
  ok(tpl && /tunggakan/.test(tpl.isi) && /jumlahbulan/.test(tpl.isi), 'template memakai variabel tunggakan & jumlah bulan');
  r = await c.req('/admin/integrasi/whatsapp/template');
  html = r.text;
  ok(/tanya_isolir_2bulan/.test(html), 'kejadian “Tanya Isolir 2 Bulan” tampil di halaman Template Pesan');
  ok(/Tanya Isolir 2 Bulan/.test(html), 'label kejadian terbaca jelas');
  ok(/tunggakan/.test(html), 'variabel {tunggakan} tersedia di daftar variabel');

  /* --------------------------- 8) Pengingat bulanan otomatis > 2 bulan */
  console.log('\n== 8) Pengingat otomatis layanan menunggak > 2 bulan ==');
  const now = new Date().toISOString();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, aktif, tanggal_daftar, created_at)
    VALUES ('ISO-2BL','Pelanggan Isolir 2 Bulan','081200007777','Jl Isolir Lama',1,'2025-01-01',?)`).run(now).lastInsertRowid;
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, status, tarif, tanggal_aktif, jatuh_tempo, auto_isolir)
    VALUES ('iso00001',?,?, 'isolir', 165000, '2025-01-01', 10, 1)`).run(pel, paket.id).lastInsertRowid;
  const buatTunggakan = (periode, bulanLalu) => {
    const d = new Date(); d.setMonth(d.getMonth() - bulanLalu); d.setDate(5);
    db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, dibayar, status, jatuh_tempo, created_at)
      VALUES (?,?,?,?,165000,165000,0,'belum',?,?)`).run(`INV/ISO/${periode}`, pel, lay, periode, d.toISOString().slice(0, 10), now);
  };
  buatTunggakan('2026-08', 4); buatTunggakan('2026-09', 3); buatTunggakan('2026-10', 2);
  // layanan isolir dengan 1 tunggakan saja → TIDAK ikut
  const pel2 = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, aktif, tanggal_daftar, created_at)
    VALUES ('ISO-1BL','Pelanggan Isolir 1 Bulan','081200007778','Jl Baru',1,'2025-01-01',?)`).run(now).lastInsertRowid;
  const lay2 = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, status, tarif, tanggal_aktif, jatuh_tempo, auto_isolir)
    VALUES ('iso00002',?,?, 'isolir', 165000, '2025-01-01', 10, 1)`).run(pel2, paket.id).lastInsertRowid;
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, dibayar, status, jatuh_tempo, created_at)
    VALUES ('INV/ISO/1BL',?,?, '2026-10',165000,165000,0,'belum','2026-10-05',?)`).run(pel2, lay2, now);

  setSet('wa.otomatis.tanya_isolir_2bulan', '1');
  const tanya = require('../src/lib/tanya-isolir.js');
  const kandidat = tanya.kandidat();
  ok(kandidat.some(k => Number(k.layanan_id) === Number(lay)), 'layanan menunggak 3 bulan masuk kandidat', JSON.stringify(kandidat.map(k => k.kode)));
  ok(!kandidat.some(k => Number(k.layanan_id) === Number(lay2)), 'layanan menunggak 1 bulan TIDAK ikut');

  const waSebelum = waSrv.state.terkirim.length;
  const out = await tanya.jalankan({ paksa: true, batas: 10 });
  ok(out.kandidat >= 1, 'menjalankan pengingat menemukan kandidat', String(out.kandidat));
  ok(waSrv.state.terkirim.length > waSebelum, 'pesan WhatsApp benar-benar terkirim ke pelanggan', String(waSrv.state.terkirim.length));
  const pesanTerakhir = waSrv.state.terkirim[waSrv.state.terkirim.length - 1] || {};
  ok(String(pesanTerakhir.to || '').includes('6281200007777') || String(pesanTerakhir.to || '').includes('081200007777'),
    'tujuan pesan = nomor pelanggan', String(pesanTerakhir.to));
  ok(/tunggakan|Tunggakan/i.test(String(pesanTerakhir.isi)), 'isi pesan memuat total tunggakan', String(pesanTerakhir.isi).slice(0, 160));
  ok(/3 bulan|September|Oktober/i.test(String(pesanTerakhir.isi)), 'isi pesan menyebut jumlah bulan / periode tertunggak', String(pesanTerakhir.isi).slice(0, 200));

  // idempoten: dijalankan lagi di bulan yang sama tidak mengirim ulang
  const waKedua = waSrv.state.terkirim.length;
  const out2 = await tanya.jalankan({ paksa: true, batas: 10 });
  ok(waSrv.state.terkirim.length === waKedua, 'dijalankan ulang bulan yang sama tidak mengirim ganda', JSON.stringify({ terkirim: out2.terkirim }));
  const antri = db.prepare("SELECT * FROM pesan_antrian WHERE ref LIKE 'tanya-isolir%'").all();
  ok(antri.length >= 1, 'pesan tercatat di antrian (idempoten per bulan)', String(antri.length));

  // sakelar mati → tidak mengirim
  setSet('wa.otomatis.tanya_isolir_2bulan', '0');
  const waKetiga = waSrv.state.terkirim.length;
  const out3 = await tanya.jalankan({});
  ok(out3.dilewati === true, 'sakelar nonaktif → pengingat dilewati');
  ok(waSrv.state.terkirim.length === waKetiga, 'tidak ada pesan saat sakelar mati');

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  await router.close();
  await tg.close();
  await waSrv.close();
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

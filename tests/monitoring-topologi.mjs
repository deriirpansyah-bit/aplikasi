// Uji **Dashboard Monitoring Pelanggan & Topologi** (pelanggan/ODP/ODC/FIDER/OLT/ROUTER).
//
// Permintaan pemilik aplikasi: dashboard khusus monitoring yang menandai
// **simbol merah realtime** + keterangan + data entitas, plus pesan otomatis ke
// grup monitoring, dengan aturan:
//   • Pelanggan : layanan tidak terhubung ke router (ISOLIR dikecualikan).
//   • ODP       : lebih dari 3 layanan pada ODP itu tidak terhubung.
//   • ODC       : lebih dari 2 ODP berbeda (tertaut ODC) punya layanan terputus.
//   • FIDER     : lebih dari 2 ODC berbeda (tertaut fider) punya layanan terputus.
//   • OLT       : lebih dari 2 FIDER berbeda (tertaut OLT) punya layanan terputus.
//   • ROUTER    : router tidak terhubung.
//
// Router Mikrotik tiruan (protokol API nyata) menentukan layanan mana yang
// online — jadi status merah benar-benar berasal dari “perangkat”.
//
//   BC_DATA_DIR=…/.mt FAKE_ROUTER_PORT=24111 FAKE_WA_PORT=24112 \
//     TEST_BASE=http://127.0.0.1:5811 TZ=Asia/Jakarta node tests/monitoring-topologi.mjs
import net from 'node:net';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');
const Database = require('better-sqlite3');
let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5811';
const DATA_DIR = process.env.BC_DATA_DIR;
const ROUTER_PORT = Number(process.env.FAKE_ROUTER_PORT || 24111);
const WA_PORT = Number(process.env.FAKE_WA_PORT || 24112);
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };

/* --------------------------------------------- router Mikrotik tiruan */
function mulaiRouter() {
  /* `semua` = seluruh user yang ada di router (secret), `online` = yang punya
     sesi aktif. Dengan begitu layanan offline berstatus “tidak ada sesi
     berjalan” (bukan “user tidak ada di router”). */
  const state = { online: new Set(), semua: new Set(), mati: false };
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
        const cmd = words[0];
        if (cmd === '/login') { send(['!done']); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.15 (stable)', '=uptime=2w']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', `=name=${state.mati ? 'MATI' : 'TOPO-UJI'}`]); send(['!done']); continue; }
        if (cmd === '/ppp/active/print') {
          for (const nama of state.online) {
            send(['!re', `=name=${nama}`, '=address=10.20.30.40', '=service=pppoe', '=uptime=2h3m', '=caller-id=AA:BB:CC:00:11:22']);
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

/* ----------------------------------------------- vendor WhatsApp tiruan */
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

  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));

  /* ================================================== 1) halaman & menu */
  console.log('\n== 1) Halaman dashboard & pengaturan ==');
  r = await c.req('/admin/monitoring-topologi');
  tok = c.csrf(r.text);
  ok(r.status === 200, 'dashboard terbuka', String(r.status));
  for (const label of ['Monitoring Topologi', 'ODP Bermasalah', 'ODC Bermasalah',
    'FIDER Bermasalah', 'OLT Bermasalah', 'Status Router', 'Periksa sekarang', 'mon-interval']) {
    ok(r.text.includes(label), `bagian “${label}” ada`);
  }
  ok(/monitoring-topologi\.js/.test(r.text), 'skrip realtime dimuat');
  ok(!/data-mon-count="Pelanggan"/.test(r.text), 'Topologi tidak memuat kartu Pelanggan (dipisah)');
  ok(/data-mon-count="ODP"/.test(r.text), 'kartu ringkasan topologi punya penanda angka realtime');
  const rPel = await c.req('/admin/monitoring-pelanggan');
  ok(rPel.status === 200, 'halaman Monitoring Pelanggan terbuka', String(rPel.status));
  ok(/data-mon-count="Pelanggan"/.test(rPel.text) && /Tidak Terhubung/.test(rPel.text),
    'Monitoring Pelanggan menampilkan kartu & tabel pelanggan');
  ok(!/ODP Bermasalah/.test(rPel.text), 'Monitoring Pelanggan tidak memuat tabel ODP (dipisah)');

  r = await c.req('/admin/monitoring-topologi/pengaturan');
  tok = c.csrf(r.text);
  ok(r.status === 200, 'halaman pengaturan terbuka', String(r.status));
  for (const nm of ['odp_ambang', 'odc_ambang', 'fider_ambang', 'olt_ambang', 'wa_aktif', 'ulang_menit', 'grup', 'grup_pelanggan', 'interval_menit']) {
    ok(new RegExp(`name="${nm}"`).test(r.text), `setelan ${nm} ada`);
  }
  ok(/name="odp_ambang"[^>]*value="3"/.test(r.text), 'ambang ODP default 3 (lebih dari 3)');
  ok(/name="odc_ambang"[^>]*value="2"/.test(r.text), 'ambang ODC default 2 (lebih dari 2)');
  ok(/name="fider_ambang"[^>]*value="2"/.test(r.text), 'ambang FIDER default 2');
  ok(/name="olt_ambang"[^>]*value="2"/.test(r.text), 'ambang OLT default 2');
  r = await c.req('/admin');
  ok(/Monitoring Topologi/.test(r.text), 'menu sidebar “Monitoring Topologi” ada');

  /* ============================================== 2) prasyarat jaringan */
  console.log('\n== 2) Prasyarat: router, grup WA, topologi OLT→FIDER→ODC→ODP ==');
  const nowIso = new Date().toISOString();
  const routerId = db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, mode, username, password, aktif, status)
    VALUES ('TOPO-UJI','127.0.0.1',?,'443','api','admin','x',1,'online')`).run(ROUTER_PORT).lastInsertRowid;
  ok(!!routerId, 'router tiruan terdaftar');
  ok(getSet(db, 'mon_topo.grup_pelanggan') === 'gangguan', 'grup pelanggan bawaan = gangguan',
    String(getSet(db, 'mon_topo.grup_pelanggan')));

  /* Akun WA + grup monitoring-server. */
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Topo', nomor: '6281200001301', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: 'wa-topo', domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200001301'
  });
  const GRUP_MON = '120363000005151001@g.us';      // tujuan monitoring-server (jaringan)
  const GRUP_GANGGUAN = '120363000005151002@g.us'; // tujuan gangguan (pelanggan/layanan)
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup Monitoring', id_1: GRUP_MON, tujuan_1: 'monitoring-server', status_1: '1',
    nama_2: 'Grup Gangguan', id_2: GRUP_GANGGUAN, tujuan_2: 'gangguan', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '0'
  });
  for (const [k, v] of [
    ['jadwal.pesan.whatsapp.aktif', '1'], ['jadwal.pesan.whatsapp.interval_menit', '0'],
    ['jadwal.pesan.whatsapp.limit', '1000'], ['jadwal.pesan.whatsapp.jam_mulai', '00:00'],
    ['jadwal.pesan.whatsapp.jam_selesai', '23:59'], ['jadwal.pesan.whatsapp.terakhir', ''],
    ['wa.grup_aktif', '1'], ['mon_topo.aktif', '1'], ['mon_topo.wa_aktif', '1'],
    ['mon_topo.grup', 'monitoring-server'], ['mon_topo.grup_pelanggan', 'gangguan'],
    ['mon_topo.ulang_menit', '60'], ['mon_topo.batas_layanan', '300']
  ]) setSet(db, k, v);

  /* Topologi: 1 OLT → 3 FIDER → (per fider 3 ODC) → (per ODC 4 ODP) → layanan.
     Struktur ini membuat aturan ODC (>2 ODP) & FIDER (>2 ODC) bisa diuji
     dengan mengatur layanan mana yang offline. */
  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const oltId = db.prepare(`INSERT INTO olt (nama, host, port, vendor, tipe_olt, jumlah_pon, aktif, status)
    VALUES ('OLT-TOPO','10.0.0.1',23,'zte','gpon',8,1,'online')`).run().lastInsertRowid;
  const fiderIds = [];
  for (let f = 1; f <= 3; f++) {
    fiderIds.push(db.prepare(`INSERT INTO fider (kode, nama, olt_id, area_id, jumlah_port, aktif, created_at)
      VALUES (?,?,?,?,16,1,?)`).run(`FDR-${f}`, `Fider ${f}`, oltId, areaId, nowIso).lastInsertRowid);
  }
  const odcIds = [];   // [fiderIdx][odcIdx]
  for (let f = 0; f < 3; f++) {
    odcIds[f] = [];
    for (let o = 1; o <= 3; o++) {
      odcIds[f].push(db.prepare('INSERT INTO odc (kode, nama, area_id, port_total, fider_id, port_fider) VALUES (?,?,?,8,?,?)')
        .run(`ODC-${f + 1}${o}`, `ODC ${f + 1}-${o}`, areaId, fiderIds[f], o).lastInsertRowid);
    }
  }
  const odpIds = [];   // [fiderIdx][odcIdx][odpIdx]
  for (let f = 0; f < 3; f++) {
    odpIds[f] = [];
    for (let o = 0; o < 3; o++) {
      odpIds[f][o] = [];
      for (let p = 1; p <= 4; p++) {
        odpIds[f][o].push(db.prepare('INSERT INTO odp (odc_id, area_id, kode, nama, kapasitas, port_total) VALUES (?,?,?,?,8,8)')
          .run(odcIds[f][o], areaId, `ODP-${f + 1}${o + 1}${p}`, `ODP ${f + 1}-${o + 1}-${p}`).lastInsertRowid);
      }
    }
  }
  ok(fiderIds.length === 3 && odcIds.length === 3 && odpIds[0][0].length === 4,
    'topologi uji dibuat (1 OLT · 3 fider · 9 ODC · 36 ODP)');

  /* Pelanggan + layanan: 1 layanan per ODP (4 ODP per ODC) = 36 layanan. */
  const layanan = [];
  const insPel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, area_id, aktif, tanggal_daftar, created_at)
    VALUES (?,?,?,?,?,1,?,?)`);
  const insLay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, area_id, odp_id, odc_id, tarif,
      tanggal_aktif, jatuh_tempo, status, pppoe_user, pppoe_pass, mikrotik_id, olt_id, auto_isolir)
    VALUES (?,?,?,?,?,?,?,?,10,?,?,?,?,?,1)`);
  let n = 0;
  for (let f = 0; f < 3; f++) {
    for (let o = 0; o < 3; o++) {
      for (let p = 0; p < 4; p++) {
        n++;
        const kode = `topo${String(n).padStart(5, '0')}`;
        const pelId = insPel.run(kode, `Pelanggan Topo ${n}`, `628120001${String(n).padStart(4, '0')}`,
          `Jl Topo ${n}`, areaId, '2026-01-05', nowIso).lastInsertRowid;
        const layId = insLay.run(kode, pelId, paket.id, areaId, odpIds[f][o][p], odcIds[f][o],
          paket.harga, '2026-01-05', 'aktif', kode, 'rahasia', routerId, oltId).lastInsertRowid;
        layanan.push({ id: layId, kode, f, o, p, pelId });
      }
    }
  }
  ok(layanan.length === 36, '36 layanan uji dibuat', String(layanan.length));
  /* Satu layanan ISOLIR untuk membuktikan dikecualikan. */
  const isolirPel = insPel.run('topo-isolir', 'Pelanggan Isolir', '6281200099999', 'Jl Isolir', areaId, '2026-01-05', nowIso).lastInsertRowid;
  const isolirLay = insLay.run('topo-isolir', isolirPel, paket.id, areaId, odpIds[0][0][0], odcIds[0][0],
    paket.harga, '2026-01-05', 'isolir', 'topo-isolir', 'x', routerId, oltId).lastInsertRowid;

  /* ============================== 3) semua online → tidak ada simbol merah */
  console.log('\n== 3) Semua layanan online → tidak ada merah ==');
  layanan.forEach(l => { router.state.online.add(l.kode); router.state.semua.add(l.kode); });
  router.state.semua.add('topo-isolir');
  const ai = require('../src/lib/monitoring-topologi.js');
  wa.state.terkirim.length = 0;
  let out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  ok(out.ok, 'pemeriksaan berjalan', String(out.message || '').slice(0, 90));
  ok(out.merah === 0, 'tidak ada entitas merah saat semua online', stringifyRingkas(out));
  ok(wa.state.terkirim.length === 0, 'tidak ada WhatsApp saat semua normal');
  let d = ai.dashboard();
  ok(d.jumlah.total === 0, 'dashboard: total merah 0', String(d.jumlah.total));
  ok(d.statistik.online === 36, 'dashboard: 36 layanan online', String(d.statistik.online));
  ok(d.statistik.isolir_dikecualikan === 1, 'dashboard: 1 layanan isolir dikecualikan');

  /* ========== 4) PELANGGAN: 1 layanan offline → merah + WA grup ========== */
  console.log('\n== 4) Pelanggan offline → simbol merah + keterangan + WA grup ==');
  const target = layanan[0];           // ODP[0][0][0]
  router.state.online.delete(target.kode);
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  ok(out.merah >= 1, 'ada entitas merah', String(out.merah));
  const ePel = out.entitas.pelanggan.find(x => x.id === target.id);
  ok(!!ePel, 'layanan offline terdeteksi sebagai pelanggan merah', JSON.stringify(out.entitas.pelanggan.map(x => x.kode)));
  ok(ePel && ePel.status_koneksi === 'offline', 'status koneksi nyata “offline”', ePel && ePel.status_koneksi);
  ok(ePel && /tidak ada sesi/i.test(ePel.keterangan), 'keterangan menjelaskan sebabnya', ePel && ePel.keterangan.slice(0, 70));
  ok(ePel && ePel.odp_kode && ePel.odc_kode && ePel.fider_kode && /OLT/i.test(String(ePel.olt_nama)),
    'data jalur (ODP/ODC/FIDER/OLT) ikut terkirim', JSON.stringify({
      odp: ePel && ePel.odp_kode, odc: ePel && ePel.odc_kode, fider: ePel && ePel.fider_kode, olt: ePel && ePel.olt_nama
    }));
  const waPel = wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN).map(m => m.body);
  const waPelKeMon = wa.state.terkirim.filter(m => m.to === GRUP_MON).map(m => m.body);
  ok(waPel.length === 1, 'pesan pelanggan terkirim ke GRUP GANGGUAN', JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(waPelKeMon.length === 0, 'pesan pelanggan TIDAK dikirim ke grup monitoring server',
    JSON.stringify(waPelKeMon.map(b => b.slice(0, 40))));
  ok(/LAYANAN TIDAK TERHUBUNG/i.test(waPel[0] || ''), 'judul pesan “LAYANAN TIDAK TERHUBUNG”', (waPel[0] || '').slice(0, 60));
  ok(/Sejak\s*:|Durasi\s*:/i.test(waPel[0] || ''),
    'pesan memuat waktu/durasi terputus', (waPel[0] || '').slice(-140));
  ok(waPel[0] && waPel[0].includes(target.kode), 'nomor layanan ada di pesan');
  ok(waPel[0] && /Sejak\s*:\s*\d{4}-\d{2}-\d{2}|Durasi\s*:/i.test(waPel[0]), 'waktu offline disebut di pesan',
    (waPel[0] || '').slice(0, 200));
  /* ISOLIR tetap dikecualikan walau offline (memang diputus). */
  const eIsolir = (out.entitas.pelanggan || []).some(x => x.kode === 'topo-isolir');
  ok(!eIsolir, 'layanan ISOLIR tidak dihitung merah (dikecualikan)');

  /* ---- 4b) TIDAK berulang selama masih terputus ---- */
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  const ulangPel = wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN && /LAYANAN (TIDAK TERHUBUNG|KEMBALI TERHUBUNG)/i.test(m.body));
  ok(ulangPel.length === 0, 'pemeriksaan berikutnya TIDAK mengirim ulang pesan pelanggan',
    JSON.stringify(ulangPel.map(b => b.slice(0, 50))));
  /* Jeda kirim ulang pun tidak berpengaruh untuk pelanggan. */
  setSet(db, 'mon_topo.ulang_menit', '5');
  db.prepare("UPDATE mon_topo_status SET terkirim_at = ? WHERE tipe = 'pelanggan'")
    .run(new Date(Date.now() - 600 * 60000).toISOString());
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  ok(wa.state.terkirim.filter(m => /LAYANAN (TIDAK TERHUBUNG|KEMBALI TERHUBUNG)/i.test(m.body)).length === 0,
    'walau jeda kirim ulang terlewati, pelanggan yang masih terputus tetap tidak dikirimi ulang',
    JSON.stringify(wa.state.terkirim.map(m => m.to)));

  /* ---- 4c) terhubung lagi → terputus lagi = kejadian BARU → kirim lagi ---- */
  router.state.online.add(target.kode);
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  ok(!(out.entitas.pelanggan || []).some(x => x.id === target.id), 'setelah terhubung lagi layanan tidak merah lagi');
  ok(wa.state.terkirim.filter(m => /LAYANAN TIDAK TERHUBUNG/i.test(m.body)).length === 0,
    'tidak ada pesan “terputus” saat layanan kembali normal');
  ok(wa.state.terkirim.filter(m => /LAYANAN KEMBALI TERHUBUNG/i.test(m.body)).length >= 1,
    'pesan “kembali terhubung” dikirim saat normal kembali');
  const stOk = db.prepare("SELECT * FROM mon_topo_status WHERE tipe='pelanggan' AND ref_id=?").get(target.id);
  ok(stOk && stOk.status === 'ok' && !stOk.terkirim_at,
    'status kembali “ok” dan penanda kirim direset', JSON.stringify(stOk && { s: stOk.status, at: stOk.terkirim_at }));

  router.state.online.delete(target.kode);   // terputus LAGI
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  const waBaru = wa.state.terkirim.filter(m => m.to === GRUP_GANGGUAN && /LAYANAN (TIDAK TERHUBUNG|KEMBALI TERHUBUNG)/i.test(m.body));
  ok(waBaru.length === 1, 'terputus lagi setelah sempat terhubung → pesan WA baru dikirim',
    JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(waBaru[0] && waBaru[0].body.includes(target.kode), 'pesan baru memuat nomor layanan yang sama', target.kode);
  ok(wa.state.terkirim.filter(m => m.to === GRUP_MON).length === 0,
    'pesan pelanggan tetap tidak masuk grup monitoring server');

  /* ============ 5) ODP: > 3 layanan offline pada satu ODP =============== */
  console.log('\n== 5) ODP merah bila > 3 layanan offline ==');
  /* ODP[0][0][0] punya 1 layanan; buat ODP baru berisi 5 layanan. */
  const odpBesar = db.prepare('INSERT INTO odp (odc_id, area_id, kode, nama, kapasitas, port_total) VALUES (?,?,?,?,8,8)')
    .run(odcIds[0][0], areaId, 'ODP-BESAR', 'ODP Besar').lastInsertRowid;
  const layananBesar = [];
  for (let i = 1; i <= 5; i++) {
    const kode = `besar${i}`;
    const pelId = insPel.run(kode, `Pelanggan Besar ${i}`, `6281200020${String(i).padStart(3, '0')}`,
      `Jl Besar ${i}`, areaId, '2026-01-05', nowIso).lastInsertRowid;
    const layId = insLay.run(kode, pelId, paket.id, areaId, odpBesar, odcIds[0][0], paket.harga,
      '2026-01-05', 'aktif', kode, 'x', routerId, oltId).lastInsertRowid;
    layananBesar.push({ id: layId, kode, pelId });
    router.state.online.add(kode);        // semua online dulu (kondisi awal netral)
    router.state.semua.add(kode);
  }
  /* 3 offline dulu → BELUM merah (ambang “lebih dari 3”). */
  layananBesar.slice(0, 3).forEach(l => router.state.online.delete(l.kode));
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  ok(!(out.entitas.odp || []).some(x => x.id === odpBesar), '3 layanan offline → ODP belum merah (ambang > 3)',
    JSON.stringify((out.entitas.odp || []).map(x => x.kode)));
  /* 4 offline → merah. */
  router.state.online.delete(layananBesar[3].kode);
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  const eOdp = (out.entitas.odp || []).find(x => x.id === odpBesar);
  ok(!!eOdp, '4 layanan offline → ODP merah', JSON.stringify((out.entitas.odp || []).map(x => [x.kode, x.jumlah_tidak_terhubung])));
  ok(eOdp && eOdp.jumlah_tidak_terhubung === 4, 'jumlah layanan tak terhubung dihitung', eOdp && String(eOdp.jumlah_tidak_terhubung));
  ok(eOdp && /lebih dari|ambang/i.test(eOdp.keterangan), 'keterangan menyebut ambang', eOdp && eOdp.keterangan);
  const waOdp = wa.state.terkirim.filter(m => m.to === GRUP_MON).map(m => m.body);
  ok(waOdp.some(b => /MONITORING ODP/i.test(b)), 'WA peringatan ODP terkirim ke grup', JSON.stringify(waOdp.map(b => b.slice(0, 40))));

  /* ============ 6) ODC: > 2 ODP berbeda ================================= */
  console.log('\n== 6) ODC merah bila > 2 ODP berbeda bermasalah ==');
  /* ODC[0][1] punya 4 ODP (masing 1 layanan). Buat offline di 3 ODP berbeda. */
  const odcUji = odcIds[0][1];
  const layananOdc = layanan.filter(x => x.o === 1 && x.f === 0);
  ok(layananOdc.length === 4, '4 layanan pada ODC uji (satu per ODP)', String(layananOdc.length));
  layananOdc.slice(0, 2).forEach(l => router.state.online.delete(l.kode));
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  ok(!(out.entitas.odc || []).some(x => x.id === odcUji), '2 ODP bermasalah → ODC belum merah (ambang > 2)',
    JSON.stringify((out.entitas.odc || []).map(x => [x.kode, x.jumlah_odp_bermasalah])));
  router.state.online.delete(layananOdc[2].kode);
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  const eOdc = (out.entitas.odc || []).find(x => x.id === odcUji);
  ok(!!eOdc, '3 ODP berbeda bermasalah → ODC merah', JSON.stringify((out.entitas.odc || []).map(x => [x.kode, x.jumlah_odp_bermasalah])));
  ok(eOdc && eOdc.jumlah_odp_bermasalah === 3, 'jumlah ODP berbeda dihitung', eOdc && String(eOdc.jumlah_odp_bermasalah));
  ok(eOdc && (eOdc.daftar_odp || []).length === 3, 'daftar kode ODP disebut', JSON.stringify(eOdc && eOdc.daftar_odp));
  ok(wa.state.terkirim.some(m => m.to === GRUP_MON && /MONITORING ODC/i.test(m.body)), 'WA peringatan ODC terkirim');

  /* ============ 7) FIDER: > 2 ODC berbeda =============================== */
  console.log('\n== 7) FIDER merah bila > 2 ODC berbeda bermasalah ==');
  /* FIDER[0] punya 3 ODC. Setelah langkah 6, ODC[0][1] sudah merah.
     Buat 2 ODC lain (ODC[0][2] dan ODC[0][3] tidak ada) → gunakan ODC[0][2] + ODC baru. */
  const odcBaru = db.prepare('INSERT INTO odc (kode, nama, area_id, port_total, fider_id, port_fider) VALUES (?,?,?,8,?,?)')
    .run('ODC-BARU', 'ODC Baru', areaId, fiderIds[0], 9).lastInsertRowid;
  const odpBaru = db.prepare('INSERT INTO odp (odc_id, area_id, kode, nama, kapasitas, port_total) VALUES (?,?,?,?,8,8)')
    .run(odcBaru, areaId, 'ODP-BARU', 'ODP Baru').lastInsertRowid;
  const kodeBaru = 'baruodc1';
  const pelBaru = insPel.run(kodeBaru, 'Pelanggan ODC Baru', '6281200030001', 'Jl Baru', areaId, '2026-01-05', nowIso).lastInsertRowid;
  insLay.run(kodeBaru, pelBaru, paket.id, areaId, odpBaru, odcBaru, paket.harga, '2026-01-05', 'aktif',
    kodeBaru, 'x', routerId, oltId);
  router.state.semua.add(kodeBaru);      // ada di router,
  router.state.online.delete(kodeBaru);  // tetapi TIDAK punya sesi → offline
  /* ODC[0][2] → buat satu layanannya offline. */
  const layOdc3 = layanan.find(x => x.f === 0 && x.o === 2);
  router.state.online.delete(layOdc3.kode);
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  const eFider = (out.entitas.fider || []).find(x => x.id === fiderIds[0]);
  ok(!!eFider, '3 ODC berbeda bermasalah → FIDER merah', JSON.stringify((out.entitas.fider || []).map(x => [x.nama, x.jumlah_odc_bermasalah])));
  ok(eFider && eFider.jumlah_odc_bermasalah >= 3, 'jumlah ODC berbeda dihitung', eFider && String(eFider.jumlah_odc_bermasalah));
  ok(eFider && (eFider.daftar_odc || []).length === eFider.jumlah_odc_bermasalah,
    'daftar kode ODC lengkap sesuai jumlah', JSON.stringify(eFider && eFider.daftar_odc));
  ok(wa.state.terkirim.some(m => m.to === GRUP_MON && /MONITORING FIDER/i.test(m.body)), 'WA peringatan FIDER terkirim');

  /* ============ 8) OLT: > 2 FIDER berbeda =============================== */
  console.log('\n== 8) OLT merah bila > 2 FIDER berbeda bermasalah ==');
  /* FIDER[0] sudah merah. Buat FIDER[1] & FIDER[2] merah juga. */
  for (const f of [1, 2]) {
    const layF = layanan.filter(x => x.f === f).slice(0, 4);   // 4 ODP berbeda pada ODC pertama
    layF.forEach(l => router.state.online.delete(l.kode));
  }
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  const eOlt = (out.entitas.olt || []).find(x => x.id === oltId);
  ok(!!eOlt, '3 FIDER berbeda bermasalah → OLT merah', JSON.stringify((out.entitas.olt || []).map(x => [x.nama, x.jumlah_fider_bermasalah])));
  ok(eOlt && eOlt.jumlah_fider_bermasalah >= 3, 'jumlah FIDER berbeda dihitung', eOlt && String(eOlt.jumlah_fider_bermasalah));
  ok(wa.state.terkirim.some(m => m.to === GRUP_MON && /MONITORING OLT/i.test(m.body)), 'WA peringatan OLT terkirim');

  /* ============ 9) ROUTER tidak terhubung =============================== */
  console.log('\n== 9) Router tidak terhubung → merah + WA ==');
  await router.close();
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  const eRouter = (out.entitas.router || []).find(x => x.id === routerId);
  ok(!!eRouter, 'router mati terdeteksi merah', JSON.stringify((out.entitas.router || []).map(x => x.nama)));
  ok(eRouter && /tidak terhubung/i.test(String(eRouter.keterangan || '') + String(eRouter.status || '')),
    'keterangan router jelas', eRouter && eRouter.status);
  ok(wa.state.terkirim.some(m => m.to === GRUP_MON && /MONITORING ROUTER/i.test(m.body)), 'WA peringatan router terkirim');

  /* ============ 10) Anti-spam: tidak kirim ulang sebelum jeda =========== */
  console.log('\n== 10) Anti-spam peringatan (jeda kirim ulang) ==');
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  ok(wa.state.terkirim.length === 0, 'pemeriksaan berikutnya tidak mengirim ulang sebelum jeda',
    String(wa.state.terkirim.length));
  setSet(db, 'mon_topo.ulang_menit', '5');
  db.prepare("UPDATE mon_topo_status SET terkirim_at = ?").run(new Date(Date.now() - 10 * 60000).toISOString());
  wa.state.terkirim.length = 0;
  out = await ai.periksa({ oleh: 'uji', kirimWa: true, paksa: true });
  ok(wa.state.terkirim.length > 0, 'setelah jeda terlewati peringatan dikirim lagi', String(wa.state.terkirim.length));

  /* ============ 11) Kembali normal → simbol hilang ====================== */
  console.log('\n== 11) Kembali online → merah hilang (bukan sekadar disembunyikan) ==');
  /* Router tiruan sudah ditutup pada langkah 9 → matikan pemantauan router di
     dashboard ini supaya uji “kembali normal” murni menguji layanan/topologi. */
  setSet(db, 'mon_topo.router_aktif', '0');
  const sisaMerah = db.prepare("SELECT COUNT(*) c FROM mon_topo_status WHERE status='merah'").get().c;
  ok(sisaMerah > 0, 'sebelum normalisasi ada entitas merah', String(sisaMerah));
  /* Matikan semua layanan uji dari daftar periksa (jadikan nonaktif) → tidak ada merah. */
  db.prepare("UPDATE layanan SET status='nonaktif' WHERE kode LIKE 'topo%' OR kode LIKE 'besar%' OR kode='baruodc1'").run();
  out = await ai.periksa({ oleh: 'uji', kirimWa: false, paksa: true });
  const merahSetelah = db.prepare("SELECT COUNT(*) c FROM mon_topo_status WHERE status='merah'").get().c;
  const sisa = db.prepare("SELECT tipe, ref_id, jumlah, substr(pesan,1,40) pesan FROM mon_topo_status WHERE status='merah'").all();
  ok(merahSetelah === 0, 'semua entitas kembali “ok” setelah sumbernya normal',
    `${merahSetelah} · ${JSON.stringify(sisa)} · periksa=${JSON.stringify(String(out.message || '').slice(0, 120))}`);
  d = ai.dashboard();
  ok(d.jumlah.total === 0, 'dashboard tidak lagi menampilkan merah', String(d.jumlah.total));

  /* ============ 12) API realtime & tampilan ============================ */
  console.log('\n== 12) API realtime & halaman ==');
  r = await c.req('/admin/api/monitoring-topologi');
  let api = {};
  try { api = JSON.parse(r.text); } catch (e) { api = {}; }
  ok(r.status === 200 && api.ok, 'API realtime menjawab JSON', r.text.slice(0, 90));
  ok(api.jumlah && typeof api.jumlah.total === 'number', 'API memuat jumlah merah', JSON.stringify(api.jumlah));
  ok(api.statistik && typeof api.statistik.online === 'number', 'API memuat statistik layanan');
  ok(Array.isArray(api.semua_router), 'API memuat daftar router');
  const adaLewat = await c.req('/admin/monitoring-topologi');
  ok(/tidak terhubung|Terhubung|Belum diperiksa/.test(adaLewat.text), 'halaman menampilkan status koneksi di tabel router');

  /* pengaturan tersimpan */
  r = await c.req('/admin/monitoring-topologi/pengaturan');
  tok = c.csrf(r.text);
  await c.post('/admin/monitoring-topologi/pengaturan', {
    _csrf: tok, aktif: '1', interval_menit: '7', batas_layanan: '500',
    odp_ambang: '4', odc_ambang: '3', fider_ambang: '3', olt_ambang: '3',
    wa_aktif: '1', grup: 'monitoring-server', grup_pelanggan: 'gangguan', ulang_menit: '30', router_aktif: '1'
  });
  ok(getSet(db, 'mon_topo.grup_pelanggan') === 'gangguan', 'grup pelanggan tersimpan (gangguan)',
    String(getSet(db, 'mon_topo.grup_pelanggan')));
  ok(getSet(db, 'mon_topo.odp_ambang') === '4', 'ambang ODP tersimpan (4)', getSet(db, 'mon_topo.odp_ambang'));
  ok(getSet(db, 'mon_topo.odc_ambang') === '3', 'ambang ODC tersimpan (3)');
  ok(getSet(db, 'mon_topo.fider_ambang') === '3' && getSet(db, 'mon_topo.olt_ambang') === '3', 'ambang FIDER & OLT tersimpan');
  ok(getSet(db, 'mon_topo.interval_menit') === '7' && getSet(db, 'mon_topo.ulang_menit') === '30', 'interval & jeda tersimpan');
  ok(getSet(db, 'mon_topo.batas_layanan') === '500', 'batas layanan tersimpan');
  /* batas nilai dijaga */
  await c.post('/admin/monitoring-topologi/pengaturan', {
    _csrf: tok, aktif: '1', interval_menit: '0', batas_layanan: '0',
    odp_ambang: '0', odc_ambang: '0', fider_ambang: '0', olt_ambang: '0', wa_aktif: '1',
    grup: 'monitoring-server', grup_pelanggan: 'gangguan', ulang_menit: '1'
  });
  ok(getSet(db, 'mon_topo.odp_ambang') === '1' && getSet(db, 'mon_topo.interval_menit') === '1'
    && getSet(db, 'mon_topo.ulang_menit') === '5', 'nilai 0/terlalu kecil dibatasi aman',
    `${getSet(db, 'mon_topo.odp_ambang')}/${getSet(db, 'mon_topo.interval_menit')}/${getSet(db, 'mon_topo.ulang_menit')}`);

  /* ============ 13) Tampilan browser: simbol merah & realtime ========== */
  console.log('\n== 13) Browser: simbol merah tampil & auto-refresh ==');
  if (!chromium) {
    console.log('  (playwright tidak tersedia — uji tampilan dilewati)');
  } else {
    /* Buat kondisi merah lagi: satu layanan aktif tanpa sesi + periksa. */
    setSet(db, 'mon_topo.router_aktif', '0');
    db.prepare("UPDATE layanan SET status='aktif' WHERE kode IN ('topo00001','topo00002')").run();
    await ai.periksa({ oleh: 'uji', kirimWa: false, paksa: true });

    const browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });
    await page.goto(BASE + '/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
    await page.goto(BASE + '/admin/monitoring-topologi', { waitUntil: 'networkidle' });

    ok(await page.locator('.mon-card').count() >= 5, 'kartu ringkasan tampil',
      String(await page.locator('.mon-card').count()));
    const merah = await page.locator('.mon-dot.merah').count();
    ok(merah > 0, 'simbol merah tampil di halaman', String(merah));
    ok(await page.locator('.mon-dot.merah').count() > 0, 'simbol merah tampil di kartu/tabel');
    /* Kartu & tabel PELANGGAN ada di dashboard terpisah (Monitoring Pelanggan). */
    await page.goto(BASE + '/admin/monitoring-pelanggan', { waitUntil: 'networkidle' });
    const kartuPel = await page.locator('[data-mon-count="Pelanggan"]').innerText();
    ok(Number(kartuPel) > 0, 'kartu Pelanggan di dashboard pelanggan menunjukkan jumlah merah', kartuPel);
    ok(await page.locator('#tabel-pelanggan tbody tr').count() > 0, 'tabel pelanggan berisi baris merah');
    ok(await page.locator('.mon-dot.merah').count() > 0, 'simbol merah tampil di dashboard pelanggan');
    await page.waitForTimeout(1200);
    const livePel = await page.locator('#mon-live').innerText();
    ok(/entitas merah/.test(livePel), 'penanda realtime dashboard pelanggan aktif', livePel.slice(0, 60));
    await page.waitForTimeout(1200);
    const live = await page.locator('#mon-live').innerText();
    ok(/WIB|WITA|WIT/.test(live), 'penanda realtime menampilkan jam & zona', live.slice(0, 60));
    ok(/entitas merah/.test(live), 'penanda realtime menyebut jumlah entitas merah', live.slice(0, 60));
    const pilihan = await page.locator('#mon-interval').inputValue();
    ok(['0', '10', '30', '60'].includes(pilihan), 'pilihan auto-refresh tersedia', pilihan);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!overflow, 'desktop tanpa overflow horizontal');
    await page.screenshot({ path: `${process.env.SHOT_DIR || '/tmp/shots'}/monitoring-topologi.png`, fullPage: true }).catch(() => {});
    ok(errs.length === 0, 'tidak ada error JavaScript', errs.slice(0, 3).join(' | '));
    await browser.close();

    const b2 = await chromium.launch();
    const p2 = await b2.newPage({ viewport: { width: 390, height: 844 } });
    await p2.goto(BASE + '/login');
    await p2.fill('input[name="username"]', 'admin');
    await p2.fill('input[name="password"]', 'admin123');
    await Promise.all([p2.waitForNavigation(), p2.click('button[type="submit"]')]);
    await p2.goto(BASE + '/admin/monitoring-topologi', { waitUntil: 'networkidle' });
    const ofM = await p2.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!ofM, 'mobile 390px tanpa overflow horizontal', String(await p2.evaluate(() => document.documentElement.scrollWidth)));
    ok(await p2.locator('.mon-dot.merah').count() > 0, 'simbol merah juga tampil di mobile');
    await p2.screenshot({ path: `${process.env.SHOT_DIR || '/tmp/shots'}/monitoring-topologi-mobile.png`, fullPage: true }).catch(() => {});
    await b2.close();
  }

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  await wa.close().catch(() => {});
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

function stringifyRingkas(out) {
  return JSON.stringify(out.ringkas || {}).slice(0, 140);
}

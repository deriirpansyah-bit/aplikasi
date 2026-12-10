'use strict';

/**
 * **Dashboard real-time (WebSocket)** — hub untuk mengirim angka statistik ke
 * browser tanpa refresh.
 *
 * Kenapa `ws` + `noServer`: aplikasi ini dibuat dengan `http.createServer(app)`
 * supaya upgrade WebSocket bisa ditangani sendiri, lalu Caddy meneruskannya
 * (pola yang sama dengan aplikasi SmashClub yang sudah terbukti live).
 *
 * **Path**: klien menyambung ke `<base>/ws`. Platform men-strip prefix
 * `/<slug>` dari request HTTP biasa, tetapi untuk upgrade kita TIDAK boleh
 * mengandalkan itu — jadi hub menerima path **apa pun yang berakhiran `/ws`**
 * (baik `/ws`, `/billingnet/ws`, maupun `/billingnet/billingnet/ws`).
 *
 * **Keamanan**: upgrade hanya diterima bila cookie sesi (`bc_sid`) valid DAN
 * user boleh `dashboard.lihat`. Tanpa itu dijawab **401** dan socket ditutup —
 * angka kas/pelanggan tidak boleh bocor ke pengunjung tanpa login.
 *
 * **Isi pesan** (JSON):
 *   { tipe: 'halo', interval, zona, jam }        → sekali saat tersambung
 *   { tipe: 'stat', data: {...}, jam, ts }        → setiap ada perubahan/tick
 *   { tipe: 'pong', ts }                          → jawaban ping klien
 *
 * Angka dihitung oleh **satu penyedia** (`daftarPenyedia`), didaftarkan modul
 * dashboard lewat `rt.sediakan(fn)` sehingga modul ini tidak perlu meng-require
 * router (menghindari circular require).
 */

const { WebSocketServer } = require('ws');

/** Path upgrade yang dianggap milik hub ini. */
const AKHIRAN = '/ws';

/** Interval kirim berkala (ms). Bisa diubah lewat env untuk pengujian. */
const INTERVAL = Math.max(1000, Number(process.env.RT_INTERVAL_MS) || 5000);

/**
 * Seberapa sering sesi klien diperiksa ulang (ms).
 *
 * Tanpa ini, admin yang **logout / sesinya kedaluwarsa / izinnya dicabut** tetap
 * menerima angka dashboard lewat socket yang sudah terbuka. Pemeriksaan dilakukan
 * pada saat siaran (bukan timer sendiri) dan hasilnya di-cache per socket,
 * jadi bebannya satu query ringan per klien per menit — bukan per pesan.
 */
const REVALIDASI = Math.max(1000, Number(process.env.RT_REVALIDATE_MS) || 60000);

let wss = null;
let jumlahKlien = 0;
let timer = null;
let antrePush = null;
/** Penyedia snapshot: fungsi yang mengembalikan objek angka statistik. */
let penyedia = null;

/* ------------------------------------------------------------------ util --- */

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (!k) return;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { out[k] = part.slice(i + 1).trim(); }
  });
  return out;
}

/** Jam dinding zona aplikasi (WIB/WITA/WIT) — sama dengan yang dilihat admin. */
function jam() {
  try {
    const waktu = require('./waktu');
    return waktu.teksLengkap();
  } catch (e) {
    return new Date().toISOString();
  }
}

/**
 * Verifikasi sesi + izin untuk sebuah request upgrade.
 * Mengembalikan objek user bila boleh, atau `null`.
 */
function pengguna(req) {
  try {
    const sid = parseCookies(req.headers.cookie).bc_sid;
    if (!sid) return null;
    const { db } = require('../db');
    const row = db.prepare(`SELECT s.expires, s.user_id AS user_id, u.* FROM sessions s
      JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(sid);
    if (!row) return null;
    if (!(Number(row.expires) > Date.now())) return null;
    if (!row.aktif || Number(row.punya_akun) === 0) return null;
    const user = { id: row.user_id, nama: row.nama, username: row.username, role: row.role };
    const { can } = require('../auth');
    if (!can(user, 'dashboard.lihat')) return null;
    return user;
  } catch (e) {
    return null;
  }
}

/* -------------------------------------------------------------- snapshot --- */

/** Daftarkan penyedia snapshot (dipanggil modul dashboard saat dimuat). */
function sediakan(fn) {
  if (typeof fn === 'function') penyedia = fn;
}

/** Ambil snapshot terbaru; `null` bila penyedia belum siap / gagal. */
function snapshot() {
  if (!penyedia) return null;
  try {
    const data = penyedia();
    return data && typeof data === 'object' ? data : null;
  } catch (e) {
    console.error('[rt] gagal menghitung statistik:', e.message);
    return null;
  }
}

/* ------------------------------------------------------------ pengiriman --- */

function kirim(ws, pesan) {
  if (ws.readyState !== 1) return;
  try { ws.send(JSON.stringify(pesan)); } catch (e) { /* klien sudah pergi */ }
}

/** Kirim snapshot ke semua klien (satu kali hitung untuk semua). */
function siarkan() {
  if (!wss || jumlahKlien === 0) return { terkirim: 0 };
  const data = snapshot();
  if (!data) return { terkirim: 0 };
  const pesan = { tipe: 'stat', data, jam: jam(), ts: Date.now() };
  const sekarang = Date.now();
  let terkirim = 0;
  for (const ws of wss.clients) {
    if (ws.readyState !== 1) continue;
    /* Sesi diperiksa ulang berkala (lihat REVALIDASI). Klien yang sudah tidak
       berhak diputus, bukan dibiarkan terus menerima angka. */
    if (sekarang - (ws.terakhirCek || 0) > REVALIDASI) {
      ws.terakhirCek = sekarang;
      if (!pengguna({ headers: { cookie: ws.cookieHeader || '' } })) {
        try { ws.close(4001, 'Sesi berakhir'); } catch (e) { /* telah tertutup */ }
        continue;
      }
    }
    kirim(ws, pesan);
    terkirim++;
  }
  return { terkirim, jumlah: jumlahKlien };
}

/**
 * Minta kirim snapshot **segera** (digabung dalam satu putaran pendek).
 *
 * Dipanggil setiap kali data berubah (POST/PUT/DELETE di panel admin) dan tidak
 * boleh memperlambat request: penggabungan 300 ms membuat 20 perubahan beruntun
 * hanya menghasilkan satu hitung + satu kiriman.
 */
function dorong() {
  if (!wss || jumlahKlien === 0) return;
  if (antrePush) return;
  antrePush = setTimeout(() => {
    antrePush = null;
    siarkan();
  }, 300);
  if (antrePush.unref) antrePush.unref();
}

/* ------------------------------------------------------------------ hub --- */

function attach(server) {
  if (wss) return wss;
  wss = new WebSocketServer({ noServer: true, clientTracking: true, maxPayload: 4096 });

  server.on('upgrade', (req, socket, head) => {
    const path = String(req.url || '').split('?')[0];
    if (!path.endsWith(AKHIRAN)) return; // bukan milik hub ini → biarkan
    const user = pengguna(req);
    if (!user) {
      const badan = 'Sesi tidak valid';
      try {
        socket.write('HTTP/1.1 401 Unauthorized\r\n'
          + 'Connection: close\r\n'
          + 'Content-Type: text/plain; charset=utf-8\r\n'
          + `Content-Length: ${Buffer.byteLength(badan)}\r\n\r\n${badan}`);
      } catch (e) { /* socket sudah tertutup */ }
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.pengguna = user;
      /* Cookie asli disimpan untuk pemeriksaan ulang sesi (lihat REVALIDASI). */
      ws.cookieHeader = String(req.headers.cookie || '');
      ws.terakhirCek = Date.now();
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    jumlahKlien++;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      let m = null;
      try { m = JSON.parse(String(raw || '{}')); } catch (e) { m = null; }
      if (m && m.tipe === 'ping') kirim(ws, { tipe: 'pong', ts: Date.now() });
    });
    ws.on('close', () => { jumlahKlien = Math.max(0, jumlahKlien - 1); });
    ws.on('error', () => { /* diabaikan; 'close' tetap dipanggil */ });

    kirim(ws, {
      tipe: 'halo',
      interval: INTERVAL,
      jam: jam(),
      pengguna: { nama: ws.pengguna.nama, role: ws.pengguna.role }
    });
    const data = snapshot();
    if (data) kirim(ws, { tipe: 'stat', data, jam: jam(), ts: Date.now() });
  });

  /* Heartbeat: putuskan klien yang tidak menjawab ping (tab ditutup paksa,
     jaringan hilang) supaya jumlah klien tidak menumpuk. */
  const heartbeat = setInterval(() => {
    if (!wss) return;
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { try { ws.terminate(); } catch (e) { /* ignore */ } continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch (e) { /* ignore */ }
    }
  }, 30000);
  if (heartbeat.unref) heartbeat.unref();

  /* Tick berkala: angka tetap segar walau tidak ada perubahan data (mis.
     tagihan jatuh tempo hari ini, atau perubahan dari perangkat lain). */
  timer = setInterval(() => siarkan(), INTERVAL);
  if (timer.unref) timer.unref();

  return wss;
}

/** Ringkasan untuk halaman/uji: jumlah klien & konfigurasi. */
function info() {
  return { aktif: !!wss, klien: jumlahKlien, interval: INTERVAL, adaPenyedia: !!penyedia };
}

module.exports = { attach, sediakan, snapshot, siarkan, dorong, info, pengguna, INTERVAL };

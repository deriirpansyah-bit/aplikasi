'use strict';

/**
 * Klien protokol RouterOS API (binary) — TCP 8728, atau TLS 8729 untuk api-ssl.
 *
 * Ini protokol asli Mikrotik (bukan REST), dipakai aplikasi billing ISP pada
 * umumnya. Format kata: <panjang><isi>, satu kalimat diakhiri kata kosong.
 * Login mendukung dua versi RouterOS:
 *   - v6.43+  : /login dengan =name= dan =password= langsung
 *   - < 6.43  : /login mengembalikan =ret= (challenge), lalu kirim md5(0x00+password+challenge)
 *
 * Tidak ada data simulasi di sini: semua fungsi membuka socket sungguhan.
 */

const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const { splitHost } = require('../lib/hostport');

/* ------------------------------------------------------------ encoding */

function encodeLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x4000) {
    const v = len | 0x8000;
    return Buffer.from([(v >> 8) & 0xff, v & 0xff]);
  }
  if (len < 0x200000) {
    const v = len | 0xc00000;
    return Buffer.from([(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  }
  if (len < 0x10000000) {
    const v = len | 0xe0000000;
    return Buffer.from([(v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  }
  const out = Buffer.alloc(5);
  out[0] = 0xf0;
  out.writeUInt32BE(len, 1);
  return out;
}

function encodeWord(word) {
  const body = Buffer.from(String(word), 'utf8');
  return Buffer.concat([encodeLength(body.length), body]);
}

function encodeSentence(words) {
  const parts = [];
  for (const w of words) parts.push(encodeWord(w));
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

/** Parser kalimat masuk. push() mengembalikan daftar kalimat (array kata). */
class SentenceParser {
  constructor() {
    this.buf = Buffer.alloc(0);
    this.words = [];
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
    const out = [];
    let guard = 0;
    for (;;) {
      if (guard++ > 200000) break;
      const word = this._readWord();
      if (word === null) break;
      if (word === '') {
        out.push(this.words);
        this.words = [];
      } else {
        this.words.push(word);
      }
    }
    return out;
  }

  _readWord() {
    const b = this.buf;
    if (!b.length) return null;
    const b0 = b[0];
    let len;
    let off;
    if ((b0 & 0x80) === 0) { len = b0; off = 1; }
    else if ((b0 & 0xc0) === 0x80) { if (b.length < 2) return null; len = ((b0 & 0x3f) << 8) | b[1]; off = 2; }
    else if ((b0 & 0xe0) === 0xc0) { if (b.length < 3) return null; len = ((b0 & 0x1f) << 16) | (b[1] << 8) | b[2]; off = 3; }
    else if ((b0 & 0xf0) === 0xe0) {
      if (b.length < 4) return null;
      len = ((b0 & 0x0f) << 24) | (b[1] << 16) | (b[2] << 8) | b[3];
      off = 4;
    } else if (b0 === 0xf0) { if (b.length < 5) return null; len = b.readUInt32BE(1); off = 5; }
    else { this.buf = Buffer.alloc(0); return null; }
    if (b.length < off + len) return null;
    const text = b.slice(off, off + len).toString('utf8');
    this.buf = b.slice(off + len);
    return text;
  }
}

/* -------------------------------------------------------------- pesan */

/** Ubah error jaringan/kredensial jadi petunjuk yang bisa langsung ditindak. */
function friendly(err, target) {
  const raw = String((err && err.message) || err || 'Gagal terhubung');
  const t = target ? `${target.host}:${target.port}` : '';
  if (/ENOTFOUND/i.test(raw) && target && target.host && /[:/]/.test(String(target.rawHost || ''))) {
    return `Alamat "${target.rawHost}" tidak dapat diresolusi. Bila memakai tunnel/VPN, pastikan hostname tunnel aktif dan tulis host:port tanpa spasi (cth. sg02.konekterus.com:14552).`;
  }
  if (/ECONNREFUSED/i.test(raw)) {
    return `Koneksi ke ${t} ditolak. Pastikan service API aktif di router (/ip service set api disabled=no) dan port API benar.`;
  }
  if (/EHOSTUNREACH|EHOSTDOWN/i.test(raw)) return `Host ${target ? target.host : ''} tidak dapat dijangkau dari server ini.`;
  if (/ENOTFOUND/i.test(raw)) return `Alamat ${target ? target.host : ''} tidak ditemukan (DNS). Gunakan IP address.`;
  if (/ECONNRESET|EPIPE|socket hang up/i.test(raw)) return 'Router menutup koneksi. Periksa service API dan batas akses alamat (allowed address).';
  if (/Timeout|ETIMEDOUT/i.test(raw)) {
    return `Tidak ada respons dari ${t}. Bila TCP terbuka tetapi protokol tidak menjawab, biasanya IP server ini belum diizinkan pada service tersebut — di router jalankan /ip service set api address=<ip-server>/32 (atau www-ssl untuk REST), lalu ulangi tes.`;
  }
  if (/invalid user name or password|cannot log ?in|not allowed|login failure/i.test(raw)) {
    return 'Login ditolak router — periksa username/password dan group user (butuh policy api/read/write).';
  }
  if (/certificate|self.signed|SSL|TLS/i.test(raw)) return `TLS gagal: ${raw}. Untuk router tanpa sertifikat, gunakan mode API (8728).`;
  return raw;
}

/* --------------------------------------------------------------- klien */

class RouterOsApi {
  constructor(device) {
    const mode = String(device.mode || 'api').toLowerCase();
    const alamat = splitHost(device.host);
    this.tls = mode === 'api-ssl';
    // Port yang ditulis pada alamat (host:port) menang: itu port endpoint
    // tunnel/port-forward yang benar-benar menerima koneksi.
    this.host = alamat.host || String(device.host || '').trim();
    this.port = alamat.port || Number(device.port) || (this.tls ? 8729 : 8728);
    this.servername = String(device.sni_host || '').trim() || undefined;
    this.user = device.username || 'admin';
    this.password = device.password || '';
    this.timeout = Number(device.timeout) || Number(device.timeout_ms) || 9000;
    this.parser = new SentenceParser();
    this.rows = [];
    this.socket = null;
    this.closed = false;
    this.connected = false;
    this.chain = Promise.resolve();
    this.resolve = null;
    this.reject = null;
    /* Jumlah !done yang masih "utang" setelah jawaban error (!trap). */
    this.sisaDone = 0;
    this.fatal = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { socket.destroy(); } catch (e) { /* diabaikan */ }
        reject(new Error(`Timeout ${this.timeout} ms`));
      }, this.timeout);

      const socket = this.tls
        ? tls.connect({
          host: this.host,
          port: this.port,
          rejectUnauthorized: false,
          ...(this.servername ? { servername: this.servername } : {}),
          // Tunnel TLS (stunnel/sslh) kadang memakai sertifikat tanpa SNI;
          // minVersion diturunkan agar tetap bisa bernegosiasi.
          minVersion: 'TLSv1'
        })
        : net.connect({ host: this.host, port: this.port });
      this.socket = socket;
      socket.setNoDelay(true);

      const ready = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connected = true;
        resolve();
      };
      socket.once(this.tls ? 'secureConnect' : 'connect', ready);
      socket.on('data', (chunk) => this._onData(chunk));
      socket.on('error', (err) => {
        this.closed = true;
        if (!settled) { settled = true; clearTimeout(timer); reject(err); }
        this._failPending(err);
      });
      socket.on('close', () => {
        this.closed = true;
        this._failPending(new Error('Koneksi ke router ditutup'));
      });
    });
  }

  _onData(chunk) {
    for (const sentence of this.parser.push(chunk)) this._onSentence(sentence);
  }

  _onSentence(words) {
    const head = String(words[0] || '');
    const attrs = {};
    for (const w of words.slice(1)) {
      if (w.charAt(0) === '=') {
        const eq = w.indexOf('=', 1);
        if (eq > 0) attrs[w.slice(1, eq)] = w.slice(eq + 1);
        else attrs[w.slice(1)] = '';
      }
    }
    if (head === '!re') { this.rows.push(attrs); return; }
    if (head === '!done') {
      /* RouterOS SELALU menutup jawaban error dengan !trap + !done. Bila kedua
         kalimat itu tiba dalam dua paket TCP terpisah (umum pada perangkat
         nyata), !done milik perintah yang GAGAL bisa "nyasar" dan menyelesaikan
         perintah berikutnya lebih awal → data tertukar antar perintah. Karena
         itu !done sisa dari trap sebelumnya dibuang di sini. */
      if (this.sisaDone > 0) { this.sisaDone--; return; }
      const done = this.resolve;
      this.resolve = null;
      this.reject = null;
      if (done) done({ rows: this.rows, attrs });
      return;
    }
    if (head === '!trap' || head === '!fatal') {
      const fail = this.reject;
      this.resolve = null;
      this.reject = null;
      // !fatal menutup koneksi; !trap selalu diikuti !done.
      if (head === '!trap') this.sisaDone = (this.sisaDone || 0) + 1;
      else this.fatal = true;
      if (fail) fail(new Error(attrs.message || attrs.category || 'Perintah ditolak router'));
    }
  }

  _failPending(err) {
    const fail = this.reject;
    this.resolve = null;
    this.reject = null;
    if (fail) fail(err);
  }

  send(words) {
    const run = () => new Promise((resolve, reject) => {
      if (this.closed || !this.socket) return reject(new Error('Koneksi ke router tidak aktif'));
      this.rows = [];
      const timer = setTimeout(() => {
        const fail = this.reject;
        this.resolve = null;
        this.reject = null;
        if (fail) fail(new Error('Router tidak merespons perintah (timeout)'));
      }, this.timeout);
      this.resolve = (val) => { clearTimeout(timer); resolve(val); };
      this.reject = (err) => { clearTimeout(timer); reject(err); };
      this.socket.write(encodeSentence(words));
    });
    const p = this.chain.then(run, run);
    this.chain = p.then(() => {}, () => {});
    return p;
  }

  async login() {
    let first;
    try {
      first = await this.send(['/login', `=name=${this.user}`, `=password=${this.password}`]);
    } catch (err) {
      // RouterOS lama menolak login plaintext; coba alur challenge.
      const probe = await this.send(['/login']);
      if (!probe.attrs || !probe.attrs.ret) throw err;
      await this._legacyLogin(probe.attrs.ret);
      return;
    }
    if (first.attrs && first.attrs.ret) await this._legacyLogin(first.attrs.ret);
  }

  async _legacyLogin(ret) {
    const challenge = Buffer.from(String(ret), 'hex');
    const hash = crypto.createHash('md5')
      .update(Buffer.concat([Buffer.from([0]), Buffer.from(this.password), challenge]))
      .digest('hex');
    await this.send(['/login', `=name=${this.user}`, `=password=${hash}`]);
  }

  async call(command, attrs = {}) {
    const words = [command];
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue;
      words.push(`=${k}=${v}`);
    }
    return this.send(words);
  }

  async print(path, proplist) {
    const words = [`${path}/print`];
    if (proplist && proplist.length) words.push(`=.proplist=${proplist.join(',')}`);
    const res = await this.send(words);
    return res.rows;
  }

  close() {
    this.closed = true;
    try { if (this.socket) this.socket.destroy(); } catch (e) { /* diabaikan */ }
  }
}

/**
 * Buka koneksi, login, jalankan fn, lalu tutup.
 * @returns {{ok:boolean, result?:any, error?:string, ms:number}}
 */
/** Error yang biasanya hanya "gangguan sesaat" koneksi tunnel/VPN. */
function bisaDiulang(err) {
  return /ECONNRESET|EPIPE|socket hang up|ETIMEDOUT|Timeout|EAI_AGAIN|ECONNABORTED/i
    .test(String((err && err.message) || err || ''));
}

async function withApi(device, fn) {
  const started = Date.now();
  const percobaan = Math.max(1, Math.min(3, Number(device.retry) || 2));
  let terakhir = null;
  for (let i = 0; i < percobaan; i++) {
    const api = new RouterOsApi(device);
    try {
      await api.connect();
      await api.login();
      const result = await fn(api);
      return { ok: true, result, ms: Date.now() - started, percobaan: i + 1 };
    } catch (err) {
      terakhir = err;
      // Login salah / perintah ditolak tidak perlu diulang.
      if (!bisaDiulang(err) || i === percobaan - 1) break;
      await new Promise(r => setTimeout(r, 400 * (i + 1)));
    } finally {
      api.close();
    }
  }
  const api = new RouterOsApi(device);
  return {
    ok: false,
    error: friendly(terakhir, { host: api.host, port: api.port, rawHost: device.host }),
    raw: String(terakhir && terakhir.message),
    ms: Date.now() - started
  };
}

module.exports = { RouterOsApi, withApi, friendly, encodeSentence, encodeWord, encodeLength, SentenceParser };

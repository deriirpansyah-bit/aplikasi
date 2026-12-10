'use strict';

/**
 * Klien OLT berbasis Telnet (TCP 23) — nyata, bukan simulasi.
 * Mendukung profil perintah ZTE / Huawei / Fiberhome / VSOL.
 * Login otomatis berdasarkan prompt yang dikenali (login:, username:, Password:).
 */

const net = require('net');
const { logIntegrasi } = require('../lib/util');

/**
 * Profil perintah per vendor.
 *
 * `rename` = daftar perintah untuk **mengganti nama/deskripsi ONU** menjadi
 * nomor layanan. Placeholder:
 *   `{pon}`  → jalur PON tanpa nomor ONU (mis. `1/1/1` atau `0/1`)
 *   `{onu}`  → nomor ONU pada PON (mis. `5`)
 *   `{label}`→ label lengkap dari daftar ONU (mis. `1/1/1:5`)
 *   `{name}` → nama tujuan (nomor layanan, mis. `ckn00001`)
 * Vendor yang belum didukung tidak punya `rename` → aplikasi menjawab jujur.
 */
const VENDOR = {
  zte: {
    name: 'ZTE', enable: ['enable'], version: ['show version'], onu: ['show gpon onu state'], prompt: /[>#]\s*$/,
    rename: ['conf t', 'interface gpon-onu_{label}', 'name {name}', 'exit', 'exit']
  },
  huawei: {
    name: 'Huawei', enable: ['enable'], version: ['display version'], onu: ['display ont info summary 0'], prompt: /[>#\]]\s*$/,
    rename: ['config', 'interface gpon {pon}', 'ont modify {onu} desc {name}', 'quit', 'quit']
  },
  fiberhome: {
    name: 'Fiberhome', enable: [], version: ['show version'], onu: ['show onu info'], prompt: /[>#]\s*$/,
    rename: ['conf t', 'set onu name {label} {name}', 'exit']
  },
  vsol: {
    name: 'VSOL', enable: [], version: ['show version'], onu: ['show onu all'], prompt: /[>#]\s*$/,
    rename: ['conf t', 'onu {label} name {name}', 'exit']
  },
  /* Vendor tambahan: profil generik (perintah “show” umum), prompt CLI standar.
     Nama tampilan memakai `olt.vendor_lain` bila diisi manual admin. */
  hioso: { name: 'HIOSO', enable: [], version: ['show version'], onu: ['show onu info'], prompt: /[>#]\s*$/ },
  hsgq: { name: 'HSGQ', enable: [], version: ['show version'], onu: ['show onu info'], prompt: /[>#]\s*$/ },
  cdata: { name: 'CDATA', enable: [], version: ['show version'], onu: ['show onu info'], prompt: /[>#]\s*$/ },
  generik: { name: 'Generik', enable: [], version: ['show version'], onu: ['show onu'], prompt: /[>#]\s*$/ }
};

/** Daftar vendor untuk form (kunci + label). `lainnya` = isi nama manual. */
function daftarVendor() {
  return [
    ['zte', 'ZTE'], ['huawei', 'Huawei'], ['fiberhome', 'Fiberhome'], ['vsol', 'VSOL'],
    ['hioso', 'HIOSO'], ['hsgq', 'HSGQ'], ['cdata', 'CDATA'], ['lainnya', 'Lainnya (isi manual)'],
    ['generik', 'Generik']
  ];
}

/** Nama vendor yang ditampilkan: vendor manual (`vendor_lain`) menang bila ada. */
function namaVendor(olt) {
  const lain = String((olt && olt.vendor_lain) || '').trim();
  if (lain) return lain;
  const v = VENDOR[String((olt && olt.vendor) || '')];
  return v ? v.name : String((olt && olt.vendor) || '-');
}

/** Profil perintah efektif: vendor `lainnya` memakai profil generik. */
function profilVendor(olt) {
  return VENDOR[String((olt && olt.vendor) || '')] || VENDOR.generik;
}

function stripTelnet(buf) {
  // Buang negosiasi IAC (0xFF ...) agar output terbaca.
  const out = [];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 255) {
      const cmd = buf[i + 1];
      if (cmd >= 251 && cmd <= 254) { i += 2; continue; } // WILL/WONT/DO/DONT + option
      if (cmd === 250) { // SB ... SE
        while (i < buf.length && !(buf[i] === 255 && buf[i + 1] === 240)) i++;
        i += 1; continue;
      }
      i += 1; continue;
    }
    out.push(buf[i]);
  }
  return Buffer.from(out).toString('utf8');
}

function openSession(olt, { timeout = 12000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = new net.Socket();
    let buffer = '';
    let closed = false;
    const state = { socket, buffer: () => buffer, clear: () => { buffer = ''; } };

    socket.setTimeout(timeout);
    socket.on('data', (chunk) => {
      const text = stripTelnet(chunk);
      buffer += text;
      // jawab negosiasi telnet agar sesi tidak menggantung
      if (chunk.includes(255)) socket.write(Buffer.from([255, 252, 1, 255, 252, 3, 255, 251, 1, 255, 251, 3]));
    });
    socket.on('timeout', () => { if (!closed) { closed = true; socket.destroy(); resolve({ ok: false, error: `Timeout ${timeout} ms`, ms: Date.now() - started }); } });
    socket.on('error', (err) => { if (!closed) { closed = true; resolve({ ok: false, error: err.message, ms: Date.now() - started }); } });
    socket.connect(Number(olt.port || 23), olt.host, () => {
      resolve({ ok: true, state, ms: Date.now() - started });
    });
  });
}

function waitFor(state, matcher, timeout = 8000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const buf = state.buffer();
      if (matcher.test(buf)) return resolve(true);
      if (Date.now() - started > timeout) return resolve(false);
      setTimeout(tick, 120);
    };
    tick();
  });
}

async function session(olt, commands) {
  const opened = await openSession(olt);
  if (!opened.ok) {
    logIntegrasi('olt', `koneksi ${olt.nama}`, 'gagal', opened.error, olt.host, opened.ms);
    return { ok: false, error: opened.error, output: '' };
  }
  const { state } = opened;
  let output = '';
  try {
    await waitFor(state, /(login|username|user)\s*[:>]/i, 6000);
    let first = state.buffer();
    if (/password\s*[:>]/i.test(first) && !/login|username/i.test(first)) {
      state.socket.write(`${olt.username}\r\n`);
    } else {
      state.socket.write(`${olt.username}\r\n`);
      state.clear();
      await waitFor(state, /password\s*[:>]/i, 5000);
      state.socket.write(`${olt.password}\r\n`);
    }
    state.clear();
    const vendor = profilVendor(olt);
    await waitFor(state, vendor.prompt, 6000);
    output += state.buffer();
    state.clear();
    for (const cmd of (vendor.enable || [])) {
      state.socket.write(cmd + '\r\n');
      await new Promise(r => setTimeout(r, 500));
      state.clear();
      await waitFor(state, vendor.prompt, 4000);
    }
    for (const cmd of commands) {
      state.socket.write(cmd + '\r\n');
      await new Promise(r => setTimeout(r, 900));
      await waitFor(state, vendor.prompt, 7000);
      output += state.buffer();
      state.clear();
    }
    state.socket.write('exit\r\n');
    logIntegrasi('olt', `perintah ${olt.nama}`, 'ok', commands.join(', '), olt.host, Date.now() - opened.ms);
    return { ok: true, output, ms: Date.now() - opened.ms };
  } catch (err) {
    return { ok: false, error: err.message, output };
  } finally {
    setTimeout(() => { try { state.socket.destroy(); } catch (e) {} }, 400);
  }
}

async function test(olt) {
  const vendor = profilVendor(olt);
  const res = await session(olt, vendor.version);
  if (!res.ok) return { ok: false, message: res.error || 'Tidak bisa terhubung' };
  const clean = String(res.output || '').replace(/\r/g, '').trim();
  const failedLogin = /(login incorrect|authentication fail|invalid|access denied)/i.test(clean);
  if (failedLogin) return { ok: false, message: 'Login ditolak oleh OLT — periksa username/password.', output: clean.slice(0, 400) };
  const versionLine = clean.split('\n').map(l => l.trim()).filter(l => l).slice(0, 6).join(' | ');
  return { ok: true, message: `Terhubung ke ${vendor.name} (${res.ms} ms)`, output: clean.slice(0, 1500), version: versionLine };
}

/**
 * Ambil daftar ONU dari OLT dan uraikan menjadi baris terstruktur.
 * Format keluaran berbeda per vendor, jadi yang dilakukan adalah ekstraksi
 * pola umum: port `frame/slot/port` (+ ONU id) dan serial 16 karakter hex.
 * Bila pola tidak ditemukan, baris mentah tetap dikembalikan agar bisa dibaca
 * operator — tidak ada data yang dikarang.
 */
async function onuList(olt) {
  const vendor = profilVendor(olt);
  const cmds = olt.vendor === 'zte'
    ? ['show gpon onu state', 'show gpon onu base-info']
    : vendor.onu;
  const res = await session(olt, cmds);
  if (!res.ok) return { ok: false, message: res.error, rows: [], ports: [], raw: '' };

  const raw = String(res.output || '').replace(/\r/g, '');
  const rePort = /(\d+\/\d+\/\d+)(?::(\d+))?/;
  // Serial ONU: ZTE 12 karakter (4 huruf + 8 digit), Huawei/HWTC 16 karakter.
  const reSerial = /\b((?=[0-9A-Z]{12,16}\b)(?=[A-Z0-9]*\d)[0-9A-Z]{12,16})\b/;
  const peta = new Map();
  for (const line of raw.split('\n')) {
    const teks = line.trim();
    if (!teks || /^-+$/.test(teks)) continue;
    const mp = rePort.exec(teks);
    if (!mp) continue;
    const portPath = mp[1];
    const onuId = mp[2] || '';
    const label = onuId ? `${portPath}:${onuId}` : portPath;
    const ms = reSerial.exec(teks);
    /* MAC ONU (bila vendor menampilkannya) — dipakai mencocokkan ke
       `layanan.mac_address` saat menghubungkan ONU ke pelanggan. */
    const mm = /\b([0-9a-f]{2}(?:[:-][0-9a-f]{2}){5})\b/i.exec(teks);
    const potongan = teks.split(/\s{2,}/).map(x => x.trim()).filter(Boolean).filter(x => !rePort.test(x));
    const kataKunci = potongan.filter(x => /^(working|los|dying|gasp|offline|online|active|inactive|enable|disable)$/i.test(x));
    const fase = kataKunci.find(x => /working|los|dying|gasp|offline|online/i.test(x)) || '';
    const admin = kataKunci.find(x => /enable|disable/i.test(x)) || '';

    const ada = peta.get(label) || { port: portPath, onu: onuId, label, serial: '', mac: '', nama: '', fase: '', admin: '', raw: '' };
    if (ms && !ada.serial) ada.serial = ms[1].toUpperCase();
    if (mm && !ada.mac) ada.mac = mm[1].toUpperCase().replace(/-/g, ':');
    if (fase && !ada.fase) ada.fase = fase;
    if (admin && !ada.admin) ada.admin = admin;
    if (!ada.raw) ada.raw = teks.slice(0, 200);
    peta.set(label, ada);
  }
  const unik = [...peta.values()].map(r => {
    const state = (r.fase || r.admin || '').toLowerCase();
    const online = /working|online|active/.test(state) && !/los|dying|offline|disable/.test(state);
    return { ...r, state: r.fase || r.admin || '', online };
  }).sort((a, b) => a.label.localeCompare(b.label));
  const ports = [...new Set(unik.map(r => r.port))];

  const message = unik.length
    ? `${unik.length} ONU terdeteksi pada ${ports.size} port.`
    : 'Perintah berhasil dijalankan tetapi tidak ada baris ONU yang bisa diuraikan. Periksa format keluaran vendor.';
  return { ok: true, rows: unik.slice(0, 500), ports: [...ports], message, raw: raw.slice(0, 8000) };
}

/**
 * **Ganti nama ONU di OLT** menjadi nomor layanan pelanggan.
 *
 * Perintahnya berbeda per vendor (lihat `VENDOR[*].rename`). Sesudah perintah
 * dikirim, daftar ONU dibaca ULANG dan dicari apakah nama baru benar-benar
 * muncul — jadi aplikasi tidak pernah mengaku berhasil bila perangkat menolak.
 *
 * @param {object} olt baris tabel `olt`
 * @param {{label:string, name:string}} opsi
 * @returns {Promise<{ok:boolean, message:string, perintah?:string[], raw?:string}>}
 */
async function onuSetName(olt, { label, name } = {}) {
  const jalur = String(label || '').trim();
  const nama = String(name || '').trim();
  if (!jalur) return { ok: false, message: 'Port/label ONU tidak dipilih.' };
  if (!nama) return { ok: false, message: 'Nama ONU (nomor layanan) kosong.' };
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(nama)) {
    return { ok: false, message: `Nama ONU “${nama}” tidak valid (hanya huruf, angka, titik, garis bawah, tanda hubung).` };
  }
  const vendor = profilVendor(olt);
  if (!Array.isArray(vendor.rename) || !vendor.rename.length) {
    return {
      ok: false,
      message: `Ganti nama ONU belum didukung untuk vendor ${namaVendor(olt)}. `
        + 'Lakukan penggantian nama lewat CLI perangkat, lalu cocokkan portnya di aplikasi.'
    };
  }
  const m = /^(\d+\/\d+\/\d+)(?::(\d+))?$/.exec(jalur);
  const pon = m ? m[1] : jalur.split(':')[0];
  const onuNo = m && m[2] ? m[2] : (jalur.split(':')[1] || '');
  const perintah = vendor.rename.map(c => c
    .replace(/\{label\}/g, jalur)
    .replace(/\{pon\}/g, pon)
    .replace(/\{onu\}/g, onuNo)
    .replace(/\{name\}/g, nama));

  const res = await session(olt, perintah);
  if (!res.ok) return { ok: false, message: res.error, perintah, raw: '' };

  const raw = String(res.output || '');
  const gagal = /(invalid|error|unknown|incomplete|failed|not exist|denied|permission)/i.test(raw);
  /* Verifikasi: baca ulang daftar ONU, pastikan nama baru benar-benar muncul. */
  const ulang = await onuList(olt);
  const terlihat = !!(ulang && ulang.ok && new RegExp(`(^|[^A-Za-z0-9])${nama.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9]|$)`, 'i')
    .test(String(ulang.raw || '')));
  if (gagal && !terlihat) {
    return {
      ok: false, perintah, raw: raw.slice(0, 500),
      message: 'OLT menolak perintah ganti nama: ' + (raw.split('\n').map(x => x.trim()).filter(Boolean)
        .find(x => /invalid|error|unknown|failed|denied/i.test(x)) || 'tanpa pesan').slice(0, 200)
    };
  }
  if (!terlihat) {
    return {
      ok: false, perintah, raw: raw.slice(0, 500),
      message: `Perintah ganti nama sudah dikirim, tetapi nama “${nama}” belum terbaca pada daftar ONU `
        + '(mungkin perlu beberapa saat / nama tidak ditampilkan perangkat ini). Periksa manual di perangkat.'
    };
  }
  logIntegrasi('olt', `ganti nama ONU ${jalur} → ${nama}`, 'ok', `${olt.nama}`, olt.host, res.ms);
  return { ok: true, message: `Nama ONU ${jalur} di ${olt.nama} diubah menjadi “${nama}”.`, perintah };
}

module.exports = { test, session, onuList, onuSetName, VENDOR, daftarVendor, namaVendor, profilVendor };

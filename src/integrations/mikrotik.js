'use strict';

/**
 * Klien Mikrotik RouterOS — dua transport:
 *  1. "api"     : protokol RouterOS API di port 8728 (default, paling umum)
 *  2. "api-ssl" : protokol yang sama di atas TLS, port 8729
 *  3. "rest"    : REST API RouterOS v7 lewat HTTPS/HTTP (port 443/80)
 *
 * Semua fungsi benar-benar membuka koneksi ke perangkat berdasarkan IP + port
 * yang diisi admin. Tidak ada data simulasi: kalau perangkat tidak menjawab,
 * error asli dikembalikan dan dicatat di log_integrasi.
 */

const https = require('https');
const http = require('http');
const net = require('net');
const { URL } = require('url');
const { logIntegrasi } = require('../lib/util');
const { splitHost, hostForUrl, formatTarget } = require('../lib/hostport');
const rosApi = require('./routeros-api');

const TIMEOUT = 9000;

/* ----------------------------------------------------------- transport */

function transportOf(device) {
  const mode = String(device.mode || 'api').toLowerCase();
  if (mode === 'rest' || mode === 'rest-http' || mode === 'rest-https') return 'rest';
  if (mode === 'api-ssl' || mode === 'api-tls') return 'api-ssl';
  return 'api';
}

/** Port yang diisi di kolom form (tanpa melihat port pada alamat). */
function apiPortOf(device) {
  const t = transportOf(device);
  return Number(device.port) || (t === 'api-ssl' ? 8729 : 8728);
}

function restPortOf(device) {
  const mode = String(device.mode || '').toLowerCase();
  return Number(device.api_port) || (mode === 'rest-http' ? 80 : 443);
}

/**
 * Alamat efektif yang benar-benar dipakai untuk membuka koneksi.
 *
 * Mendukung integrasi lewat **tunnel / VPN / port-forward**: bila admin menulis
 * `sg02.konekterus.com:14552` pada kolom IP Address, port 14552 itulah endpoint
 * TCP yang dihubungi (bukan 8728) — hostname tunnel biasanya memetakan port
 * tertentu ke service API router.
 *
 * @returns {{host:string, port:number, transport:string, scheme:string,
 *            fromHostPort:boolean, target:string, timeout:number, tunnel:string}}
 */
function endpoint(device) {
  const alamat = splitHost(device.host);
  const t = transportOf(device);
  const configured = t === 'rest' ? restPortOf(device) : apiPortOf(device);
  const port = alamat.port || configured;
  const mode = String(device.mode || '').toLowerCase();
  const bawaan = t === 'rest' ? (mode === 'rest-http' ? 'http' : 'https') : (t === 'api-ssl' ? 'tls' : 'tcp');
  const skemaDariAlamat = ['http', 'https', 'tcp', 'tls'].includes(alamat.scheme) ? alamat.scheme : '';
  const scheme = skemaDariAlamat || bawaan;
  return {
    host: alamat.host || String(device.host || '').trim(),
    port,
    transport: t,
    scheme,
    fromHostPort: !!alamat.port,
    target: formatTarget(alamat.host || device.host, port),
    timeout: Number(device.timeout_ms) || TIMEOUT,
    tunnel: String(device.tunnel_tipe || 'none')
  };
}

/** Salinan device dengan host/port sudah bersih (untuk klien API/REST). */
function normalize(device) {
  const ep = endpoint(device);
  return { ...device, host: ep.host, port: ep.port, timeout: device.timeout || ep.timeout };
}

/** Label ringkas untuk daftar/detail: "API · 192.168.88.1:8728" */
function describe(device) {
  const ep = endpoint(device);
  const label = ep.transport === 'api' ? 'API' : ep.transport === 'api-ssl' ? 'API-SSL'
    : (String(device.mode).toLowerCase() === 'rest-http' ? 'REST HTTP' : 'REST HTTPS');
  return {
    transport: ep.transport, port: ep.port, label, target: ep.target,
    host: ep.host, fromHostPort: ep.fromHostPort, tunnel: ep.tunnel
  };
}

const TUNNEL_LABEL = {
  none: 'Langsung (IP publik/lokal)',
  vpn: 'VPN (site-to-site / L2TP / WireGuard / OpenVPN)',
  tunnel: 'Tunnel (cloud tunnel / stunnel / sslh)',
  'port-forward': 'Port forward / NAT'
};

/* -------------------------------------------------------------- REST */

function rosRequest(device, pathName, method = 'GET', body = null, timeout = null) {
  return new Promise((resolve) => {
    const started = Date.now();
    // Tunnel/VPN: host bisa berisi :port (endpoint tunnel) — pakai endpoint().
    const ep = endpoint(device);
    const scheme = ep.scheme === 'http' ? 'http' : 'https';
    const port = ep.port;
    const batas = timeout || ep.timeout || TIMEOUT;
    let url;
    try {
      url = new URL('/rest' + pathName, `${scheme}://${hostForUrl(ep.host)}:${port}`);
    } catch (err) {
      return resolve({ ok: false, status: 0, error: 'Host tidak valid', ms: 0 });
    }
    const payload = body == null ? null : JSON.stringify(body);
    const headers = {
      Authorization: 'Basic ' + Buffer.from(`${device.username || 'admin'}:${device.password || ''}`).toString('base64'),
      Accept: 'application/json'
    };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const sni = String(device.sni_host || '').trim();
    const mod = scheme === 'http' ? http : https;
    const req = mod.request({
      method,
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port,
      path: url.pathname,
      headers,
      rejectUnauthorized: false,
      ...(sni ? { servername: sni } : {}),
      timeout: batas
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let data = raw;
        try { data = raw ? JSON.parse(raw) : null; } catch (err) { /* teks biasa */ }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data, text: raw, ms: Date.now() - started });
      });
    });
    req.on('timeout', () => { req.destroy(new Error(`Timeout ${batas} ms`)); });
    req.on('error', (err) => resolve({ ok: false, status: 0, error: err.message, ms: Date.now() - started }));
    if (payload) req.write(payload);
    req.end();
  });
}

function errText(res) {
  if (!res) return 'Tidak ada respons';
  if (res.error) return res.error;
  const d = res.data;
  if (d && typeof d === 'object') return d.message || d.error || d.detail || `HTTP ${res.status}`;
  if (typeof d === 'string' && d.trim()) return d.trim().slice(0, 200);
  return `HTTP ${res.status}`;
}

/* ------------------------------------------------- helper konversi API */

function boolOf(v) { return v === true || String(v).toLowerCase() === 'true' || String(v).toLowerCase() === 'yes'; }
function numOf(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/* --------------------------------------------------------------- tes */

async function test(device) {
  const ep = endpoint(device);
  const t = ep.transport;
  const target = { host: ep.host, port: ep.port };
  const viaTunnel = ep.tunnel !== 'none' || ep.fromHostPort;

  if (t === 'rest') {
    const res = await rosRequest(device, '/system/resource');
    if (!res.ok) {
      const msg = rosApi.friendly(new Error(errText(res)), { host: target.host, port: target.port, rawHost: device.host });
      logIntegrasi('mikrotik', `tes ${device.nama || device.host}`, 'gagal', msg, target.host, res.ms);
      return { ok: false, message: msg, latency: res.ms, transport: t };
    }
    const r = res.data || {};
    logIntegrasi('mikrotik', `tes ${device.nama || device.host}`, 'ok', `REST · RouterOS ${r.version || '?'}`, target.host, res.ms);
    return {
      ok: true, latency: res.ms, transport: t, target: ep.target, viaTunnel,
      version: r.version || '', uptime: r.uptime || '', board: r['board-name'] || r.architecture || '',
      cpu: r['cpu-load'], identity: '',
      message: `Terhubung via REST — RouterOS ${r.version || '?'} (${res.ms} ms)`
    };
  }

  const out = await rosApi.withApi({ ...normalize(device), timeout: device.timeout || ep.timeout }, async (api) => {
    const resource = (await api.print('/system/resource'))[0] || {};
    let identity = '';
    try { identity = ((await api.print('/system/identity'))[0] || {}).name || ''; } catch (e) { identity = ''; }
    let board = resource['board-name'] || resource.platform || resource['architecture-name'] || '';
    return { resource, identity, board };
  });

  if (!out.ok) {
    logIntegrasi('mikrotik', `tes ${device.nama || device.host}`, 'gagal', out.error, target.host, out.ms);
    return { ok: false, message: out.error, latency: out.ms, transport: t, target: ep.target, viaTunnel };
  }
  const r = out.result.resource || {};
  const label = t === 'api-ssl' ? 'API-SSL' : 'API';
  logIntegrasi('mikrotik', `tes ${device.nama || device.host}`, 'ok', `${label} · RouterOS ${r.version || '?'}`, target.host, out.ms);
  return {
    ok: true, latency: out.ms, transport: t, target: ep.target, viaTunnel,
    version: r.version || '', uptime: r.uptime || '', board: out.result.board, cpu: r['cpu-load'],
    identity: out.result.identity,
    message: `Terhubung via ${label} ${ep.target}${viaTunnel ? ' (tunnel/VPN)' : ''} — RouterOS ${r.version || '?'}${out.result.identity ? ` (${out.result.identity})` : ''} (${out.ms} ms)`
  };
}

/** Cek TCP murni: apakah port benar-benar menerima koneksi. */
function tcpCheck(host, port, timeout = 4000) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const socket = net.connect({ host, port });
    const finish = (ok, note) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch (e) { /* diabaikan */ }
      resolve({ ok, note, ms: Date.now() - started });
    };
    const timer = setTimeout(() => finish(false, 'timeout'), timeout);
    socket.on('connect', () => finish(true, 'terbuka'));
    socket.on('error', (err) => finish(false, err.code === 'ECONNREFUSED' ? 'ditolak' : (err.code || err.message)));
  });
}

/**
 * Uji beberapa kemungkinan port sekaligus: port yang tersimpan lebih dulu,
 * lalu default API 8728, API-SSL 8729, REST 443 dan REST HTTP pada port tersimpan.
 * Setiap baris juga membawa hasil cek TCP supaya jelas bedanya
 * "port tertutup" vs "port terbuka tapi service tidak membalas".
 */
async function diagnose(device) {
  const ep = endpoint(device);
  const storedApi = Number(device.port) || 8728;
  const storedRest = Number(device.api_port) || 443;
  const raw = [
    { mode: device.mode || 'api', host: ep.host, port: storedApi, api_port: storedRest, label: `Tersimpan (${device.mode || 'api'})` }
  ];
  // Endpoint tunnel/port-forward (host:port) diuji apa adanya lebih dulu.
  if (ep.fromHostPort) {
    raw.unshift({ mode: device.mode || 'api', host: `${hostForUrl(ep.host)}:${ep.port}`, port: ep.port, api_port: ep.port, label: `Endpoint tunnel (:${ep.port})` });
    raw.push({ mode: 'rest', host: `${hostForUrl(ep.host)}:${ep.port}`, api_port: ep.port, label: `Endpoint tunnel REST (:${ep.port})` });
  }
  raw.push(
    { mode: 'api', host: ep.host, port: 8728 },
    { mode: 'api-ssl', host: ep.host, port: 8729 },
    { mode: 'rest', host: ep.host, api_port: storedRest },
    { mode: 'rest', host: ep.host, api_port: 443 },
    { mode: 'rest-http', host: ep.host, api_port: storedRest }
  );
  const seen = new Set();
  const candidates = [];
  for (const c of raw) {
    const d = { ...device, ...c, timeout: 6000 };
    const e = endpoint(d);
    const t = e.transport;
    const key = `${e.scheme}:${e.host}:${e.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      device: d, transport: t, port: e.port, scheme: e.scheme,
      label: c.label || (t === 'api' ? 'API' : t === 'api-ssl' ? 'API-SSL' : t === 'rest-http' ? 'REST HTTP' : 'REST HTTPS')
    });
  }
  const results = [];
  for (const c of candidates) {
    const hostUji = splitHost(c.device.host).host;
    const portUji = endpoint(c.device).port;
    const tcp = await tcpCheck(hostUji, portUji, 4000);
    const out = await test(c.device);
    results.push({
      mode: c.transport,
      label: `${c.label}${c.label.includes('(') ? '' : ` · ${c.transport.toUpperCase()}`}`,
      protocol: c.transport === 'api' ? 'RouterOS API' : c.transport === 'api-ssl' ? 'API-SSL' : (c.scheme === 'http' ? 'REST HTTP' : 'REST HTTPS'),
      target: formatTarget(hostUji, portUji),
      tcp: tcp.ok, tcpNote: tcp.note,
      ok: out.ok, message: out.message, ms: out.latency || 0, version: out.version || ''
    });
  }
  return results;
}

/* ------------------------------------------------------- data jaringan */

async function interfaces(device) {
  if (transportOf(device) === 'rest') {
    const res = await rosRequest(device, '/interface');
    if (!res.ok) throw new Error(rosApi.friendly(new Error(errText(res)), { host: device.host, port: restPortOf(device) }));
    return (Array.isArray(res.data) ? res.data : []).map(i => ({
      name: i.name, type: i.type, running: boolOf(i.running), disabled: boolOf(i.disabled),
      rx: numOf(i['rx-byte']), tx: numOf(i['tx-byte'])
    }));
  }
  const out = await rosApi.withApi(normalize(device), (api) => api.print('/interface', ['.id', 'name', 'type', 'running', 'disabled', 'rx-byte', 'tx-byte']));
  if (!out.ok) throw new Error(out.error);
  return (out.result || []).map(i => ({
    name: i.name, type: i.type, running: boolOf(i.running), disabled: boolOf(i.disabled),
    rx: numOf(i['rx-byte']), tx: numOf(i['tx-byte'])
  }));
}

async function pppActive(device) {
  if (transportOf(device) === 'rest') {
    const res = await rosRequest(device, '/ppp/active');
    if (!res.ok) throw new Error(rosApi.friendly(new Error(errText(res)), { host: device.host, port: restPortOf(device) }));
    return (Array.isArray(res.data) ? res.data : []).map(p => ({
      name: p.name, address: p.address, service: p.service, uptime: p.uptime,
      caller: p['caller-id'], bytesIn: numOf(p['bytes-in']), bytesOut: numOf(p['bytes-out'])
    }));
  }
  const out = await rosApi.withApi(normalize(device), (api) => api.print('/ppp/active', ['name', 'address', 'service', 'uptime', 'caller-id', 'bytes-in', 'bytes-out']));
  if (!out.ok) throw new Error(out.error);
  return (out.result || []).map(p => ({
    name: p.name, address: p.address, service: p.service, uptime: p.uptime,
    caller: p['caller-id'], bytesIn: numOf(p['bytes-in']), bytesOut: numOf(p['bytes-out'])
  }));
}

async function pppSecrets(device) {
  if (transportOf(device) === 'rest') {
    const res = await rosRequest(device, '/ppp/secret');
    if (!res.ok) throw new Error(rosApi.friendly(new Error(errText(res)), { host: device.host, port: restPortOf(device) }));
    return (Array.isArray(res.data) ? res.data : []).map(p => ({
      id: p['.id'], name: p.name, password: p.password, service: p.service,
      profile: p.profile, disabled: boolOf(p.disabled)
    }));
  }
  const out = await rosApi.withApi(normalize(device), (api) => api.print('/ppp/secret', ['.id', 'name', 'password', 'service', 'profile', 'disabled']));
  if (!out.ok) throw new Error(out.error);
  return (out.result || []).map(p => ({
    id: p['.id'], name: p.name, password: p.password, service: p.service,
    profile: p.profile, disabled: boolOf(p.disabled)
  }));
}

async function hotspotActive(device) {
  if (transportOf(device) === 'rest') {
    const res = await rosRequest(device, '/ip/hotspot/active');
    if (!res.ok) throw new Error(errText(res));
    return Array.isArray(res.data) ? res.data : [];
  }
  const out = await rosApi.withApi(normalize(device), (api) => api.print('/ip/hotspot/active'));
  if (!out.ok) throw new Error(out.error);
  return out.result || [];
}

async function arp(device) {
  if (transportOf(device) === 'rest') {
    const res = await rosRequest(device, '/ip/arp');
    if (!res.ok) throw new Error(errText(res));
    return Array.isArray(res.data) ? res.data : [];
  }
  const out = await rosApi.withApi(normalize(device), (api) => api.print('/ip/arp'));
  if (!out.ok) throw new Error(out.error);
  return out.result || [];
}

async function reboot(device) {
  if (transportOf(device) === 'rest') {
    const res = await rosRequest(device, '/system/reboot', 'POST', {});
    const ok = res.ok || /ECONNRESET|socket hang up|Timeout/i.test(String(res.error || ''));
    logIntegrasi('mikrotik', `reboot ${device.nama}`, ok ? 'ok' : 'gagal', ok ? 'Perintah reboot dikirim' : errText(res), device.host, res.ms);
    return { ok, message: ok ? 'Perintah reboot terkirim, perangkat akan restart.' : errText(res) };
  }
  const out = await rosApi.withApi(normalize(device), (api) => api.call('/system/reboot'));
  // RouterOS memutus socket saat reboot → koneksi terputus setelah perintah diterima = sukses.
  const ok = out.ok || /ditutup|ECONNRESET|socket hang up|Timeout/i.test(String(out.error || ''));
  logIntegrasi('mikrotik', `reboot ${device.nama}`, ok ? 'ok' : 'gagal', ok ? 'Perintah reboot dikirim via API' : out.error, device.host, out.ms);
  return { ok, message: ok ? 'Perintah reboot terkirim via API, perangkat akan restart.' : out.error };
}

/**
 * Tambah atau perbarui secret PPPoE langsung di perangkat.
 * Dipakai saat membuat layanan atau menekan "Sinkron ke Mikrotik".
 *
 * `tanpaSandi: true` → **jangan kirim atribut password sama sekali** saat
 * secret-nya sudah ada, sehingga kata sandi pelanggan di router tidak berubah.
 * Ini yang dipakai mode “Sinkronisasi User” tanpa isian “Kata Sandi baru”
 * (tanpa ini, kata sandi acak dari tab “Buat User Baru” akan menimpa sandi
 * pelanggan dan membuatnya tidak bisa konek).
 */
async function upsertSecret(device, { name, password, profile, disabled, tanpaSandi }) {
  const secretName = String(name || '').trim();
  if (!secretName) return { ok: false, message: 'PPPoE user kosong.' };
  const disable = disabled ? true : false;
  const tanpa = tanpaSandi === true;

  if (transportOf(device) === 'rest') {
    const existing = await pppSecrets(device);
    const found = existing.find(s => s.name === secretName);
    const body = { name: secretName, service: 'pppoe', profile: profile || 'default', disabled: disable ? 'true' : 'false' };
    if (!found || !tanpa) body.password = password || '';
    const res = found
      ? await rosRequest(device, `/ppp/secret/${encodeURIComponent(found.id)}`, 'PATCH', body)
      : await rosRequest(device, '/ppp/secret', 'PUT', body);
    const ok = res.ok;
    logIntegrasi('mikrotik', `${found ? 'ubah' : 'tambah'} secret ${secretName}`, ok ? 'ok' : 'gagal', ok ? 'REST' : errText(res), device.host, res.ms);
    return { ok, message: ok ? `Secret PPPoE ${secretName} ${found ? 'diperbarui' : 'dibuat'} (REST).` : errText(res) };
  }

  const out = await rosApi.withApi(normalize(device), async (api) => {
    const existing = await api.print('/ppp/secret', ['.id', 'name']);
    const found = existing.find(s => s.name === secretName);
    const attrs = { name: secretName, password: password || '', service: 'pppoe', profile: profile || 'default', disabled: disable ? 'yes' : 'no' };
    if (found) {
      const set = { '.id': found['.id'], profile: attrs.profile, service: 'pppoe', disabled: attrs.disabled };
      if (!tanpa) set.password = attrs.password;
      await api.call('/ppp/secret/set', set);
      return { created: false };
    }
    await api.call('/ppp/secret/add', attrs);
    return { created: true };
  });
  if (!out.ok) {
    logIntegrasi('mikrotik', `secret ${secretName}`, 'gagal', out.error, device.host, out.ms);
    return { ok: false, message: out.error };
  }
  logIntegrasi('mikrotik', `secret ${secretName}`, 'ok', out.result.created ? 'dibuat via API' : 'diperbarui via API', device.host, out.ms);
  return { ok: true, message: `Secret PPPoE ${secretName} ${out.result.created ? 'dibuat' : 'diperbarui'} via API.` };
}

async function disableSecret(device, name, disabled) {
  const secretName = String(name || '').trim();
  if (!secretName) return { ok: false, message: 'PPPoE user kosong.' };

  if (transportOf(device) === 'rest') {
    const existing = await pppSecrets(device);
    const found = existing.find(s => s.name === secretName);
    if (!found) return { ok: false, message: `Secret "${secretName}" tidak ditemukan di perangkat.` };
    const res = await rosRequest(device, `/ppp/secret/${encodeURIComponent(found.id)}`, 'PATCH', { disabled: disabled ? 'true' : 'false' });
    return { ok: res.ok, message: res.ok ? `Secret ${secretName} ${disabled ? 'dinonaktifkan' : 'diaktifkan'}.` : errText(res) };
  }

  const out = await rosApi.withApi(normalize(device), async (api) => {
    const existing = await api.print('/ppp/secret', ['.id', 'name']);
    const found = existing.find(s => s.name === secretName);
    if (!found) throw new Error(`Secret "${secretName}" tidak ditemukan di perangkat.`);
    await api.call('/ppp/secret/set', { '.id': found['.id'], disabled: disabled ? 'yes' : 'no' });
    return true;
  });
  logIntegrasi('mikrotik', `status ${secretName}`, out.ok ? 'ok' : 'gagal', out.ok ? (disabled ? 'disabled=yes' : 'disabled=no') : out.error, device.host, out.ms);
  return { ok: out.ok, message: out.ok ? `Secret ${secretName} ${disabled ? 'dinonaktifkan' : 'diaktifkan'} via API.` : out.error };
}

/**
 * Ubah **profil** dan/atau status aktif secret PPPoE tanpa menyentuh kata sandi.
 *
 * Dipakai isolir otomatis (`change-profile` → profil `EXPIRED`) dan sinkron profil
 * setelah lunas. `upsertSecret()` sengaja TIDAK dipakai di sini: fungsi itu selalu
 * mengirim `password`, sehingga bila kata sandi tidak tersimpan di aplikasi
 * (`layanan.pppoe_pass` kosong) kata sandi pelanggan di router ikut terhapus dan
 * pelanggan tidak bisa konek lagi.
 *
 * @param {object} device baris tabel `mikrotik`
 * @param {{name:string, profile?:string, disabled?:boolean}} data
 * @returns {Promise<{ok:boolean, message:string, tidakAda?:boolean, profil?:string}>}
 */
async function setProfileSecret(device, { name, profile, disabled }) {
  const secretName = String(name || '').trim();
  if (!secretName) return { ok: false, message: 'PPPoE user kosong.' };
  const prof = profile == null ? null : String(profile);
  const nonaktif = disabled === undefined || disabled === null ? null : !!disabled;
  const body = {};
  if (prof !== null) body.profile = prof;
  if (nonaktif !== null) body.disabled = nonaktif;

  if (transportOf(device) === 'rest') {
    const existing = await pppSecrets(device);
    const found = existing.find(s => String(s.name || '').toLowerCase() === secretName.toLowerCase());
    if (!found) return { ok: false, tidakAda: true, message: `Secret "${secretName}" tidak ditemukan di perangkat.` };
    const payload = {};
    if (body.profile !== undefined) payload.profile = body.profile;
    if (body.disabled !== undefined) payload.disabled = body.disabled ? 'true' : 'false';
    const res = await rosRequest(device, `/ppp/secret/${encodeURIComponent(found.id)}`, 'PATCH', payload);
    const pesan = res.ok
      ? `Secret ${secretName}: profil ${found.profile || '-'} → ${payload.profile || found.profile || '-'}${payload.disabled ? `, ${payload.disabled === 'true' ? 'nonaktif' : 'aktif'}` : ''} (REST).`
      : errText(res);
    logIntegrasi('mikrotik', `profil secret ${secretName}`, res.ok ? 'ok' : 'gagal', pesan, device.host, res.ms);
    return { ok: res.ok, message: pesan, profil: payload.profile };
  }

  const out = await rosApi.withApi(normalize(device), async (api) => {
    const existing = await api.print('/ppp/secret', ['.id', 'name', 'profile']);
    const found = existing.find(s => String(s.name || '').toLowerCase() === secretName.toLowerCase());
    if (!found) return { tidakAda: true };
    const attrs = { '.id': found['.id'] };
    if (body.profile !== undefined) attrs.profile = body.profile;
    if (body.disabled !== undefined) attrs.disabled = body.disabled ? 'yes' : 'no';
    await api.call('/ppp/secret/set', attrs);
    return { tidakAda: false, dari: found.profile };
  });
  if (!out.ok) {
    logIntegrasi('mikrotik', `profil secret ${secretName}`, 'gagal', out.error, device.host, out.ms);
    return { ok: false, message: out.error };
  }
  if (out.result.tidakAda) {
    const pesan = `Secret "${secretName}" tidak ditemukan di perangkat.`;
    logIntegrasi('mikrotik', `profil secret ${secretName}`, 'gagal', pesan, device.host, out.ms);
    return { ok: false, tidakAda: true, message: pesan };
  }
  const pesan = `Secret ${secretName}: profil ${out.result.dari || '-'} → ${prof || out.result.dari || '-'}`
    + `${nonaktif === true ? ', dinonaktifkan' : (nonaktif === false ? ', diaktifkan' : '')} via API.`;
  logIntegrasi('mikrotik', `profil secret ${secretName}`, 'ok', pesan, device.host, out.ms);
  return { ok: true, message: pesan, profil: prof };
}

/**
 * Hapus secret PPPoE dari perangkat (dipakai saat data pelanggan dihapus).
 * @returns {{ok:boolean, message:string, tidakAda?:boolean}}
 */
async function hapusSecret(device, name) {
  const secretName = String(name || '').trim();
  if (!secretName) return { ok: false, message: 'PPPoE user kosong.' };

  if (transportOf(device) === 'rest') {
    const existing = await pppSecrets(device);
    const found = existing.find(s => s.name === secretName);
    if (!found) {
      logIntegrasi('mikrotik', `hapus secret ${secretName}`, 'ok', 'tidak ada di perangkat', device.host, 0);
      return { ok: true, tidakAda: true, message: `Secret ${secretName} memang tidak ada di router.` };
    }
    const res = await rosRequest(device, `/ppp/secret/${encodeURIComponent(found.id)}`, 'DELETE');
    logIntegrasi('mikrotik', `hapus secret ${secretName}`, res.ok ? 'ok' : 'gagal', res.ok ? 'REST' : errText(res), device.host, res.ms);
    return { ok: res.ok, message: res.ok ? `Secret ${secretName} dihapus dari router (REST).` : errText(res) };
  }

  const out = await rosApi.withApi(normalize(device), async (api) => {
    const existing = await api.print('/ppp/secret', ['.id', 'name']);
    const found = existing.find(s => s.name === secretName);
    if (!found) return { tidakAda: true };
    // Kunci RouterOS apa adanya adalah `.id` (bukan `id`).
    await api.call('/ppp/secret/remove', { '.id': found['.id'] });
    return { tidakAda: false };
  });
  if (!out.ok) {
    logIntegrasi('mikrotik', `hapus secret ${secretName}`, 'gagal', out.error, device.host, out.ms);
    return { ok: false, message: out.error };
  }
  logIntegrasi('mikrotik', `hapus secret ${secretName}`, 'ok', out.result.tidakAda ? 'tidak ada di perangkat' : 'dihapus via API', device.host, out.ms);
  return {
    ok: true, tidakAda: out.result.tidakAda,
    message: out.result.tidakAda ? `Secret ${secretName} memang tidak ada di router.` : `Secret ${secretName} dihapus dari router.`
  };
}

/** Putus sesi PPPoE aktif (aksi isolir "putus-sesi"). */
async function kickSession(device, name) {
  const target = String(name || '').trim();
  if (!target) return { ok: false, message: 'PPPoE user kosong.' };

  if (transportOf(device) === 'rest') {
    const res = await rosRequest(device, '/ppp/active');
    if (!res.ok) return { ok: false, message: errText(res) };
    const sesi = (Array.isArray(res.data) ? res.data : []).find(p => p.name === target);
    if (!sesi) return { ok: false, message: `Sesi ${target} tidak sedang aktif.` };
    const del = await rosRequest(device, `/ppp/active/${encodeURIComponent(sesi['.id'])}`, 'DELETE');
    logIntegrasi('mikrotik', `putus sesi ${target}`, del.ok ? 'ok' : 'gagal', del.ok ? 'REST' : errText(del), device.host, del.ms);
    return { ok: del.ok, message: del.ok ? `Sesi ${target} diputus.` : errText(del) };
  }

  const out = await rosApi.withApi(normalize(device), async (api) => {
    const aktif = await api.print('/ppp/active', ['.id', 'name']);
    const sesi = aktif.find(x => x.name === target);
    if (!sesi) throw new Error(`Sesi ${target} tidak sedang aktif.`);
    await api.call('/ppp/active/remove', { '.id': sesi['.id'] });
    return true;
  });
  logIntegrasi('mikrotik', `putus sesi ${target}`, out.ok ? 'ok' : 'gagal', out.ok ? 'API' : out.error, device.host, out.ms);
  return { ok: out.ok, message: out.ok ? `Sesi ${target} diputus.` : out.error };
}

/**
 * Counter traffic per user PPPoE/hotspot.
 * RouterOS 7 tidak lagi mengirim bytes-in/bytes-out pada /ppp/active, jadi
 * counter dibaca dari interface dinamis `<pppoe-USERNAME>` (atau <USERNAME>).
 * Query dikirim langsung ke satu interface supaya ringan (bukan seluruh daftar).
 * @returns {Promise<{name:string,rx:number,tx:number,running:boolean}|null>}
 */
async function interfaceTraffic(device, userName) {
  const target = String(userName || '').trim();
  if (!target) return null;
  const nama = [`<pppoe-${target}>`, `pppoe-${target}`, `<${target}>`, target];
  const rapikan = (row) => ({
    name: row.name,
    rx: numOf(row['rx-byte'] != null ? row['rx-byte'] : row.rx),
    tx: numOf(row['tx-byte'] != null ? row['tx-byte'] : row.tx),
    running: boolOf(row.running),
    disabled: boolOf(row.disabled)
  });

  // 1) coba query per nama interface (paling ringan)
  for (const nm of nama) {
    if (transportOf(device) === 'rest') {
      try {
        const res = await rosRequest(device, `/interface?name=${encodeURIComponent(nm)}`);
        if (res.ok && Array.isArray(res.data) && res.data.length) return rapikan(res.data[0]);
      } catch (err) { /* coba berikutnya */ }
    } else {
      const out = await rosApi.withApi(normalize(device), async (api) => {
        const hasil = await api.send(['/interface/print', `?name=${nm}`, '=.proplist=name,rx-byte,tx-byte,running,disabled']);
        return hasil.rows;
      });
      if (out.ok && Array.isArray(out.result) && out.result.length) return rapikan(out.result[0]);
    }
  }

  // 2) fallback: baca daftar interface lalu cocokkan polanya
  try {
    const daftar = await interfaces(device);
    const cocok = nama.map(n => n.toLowerCase());
    let found = daftar.find(i => cocok.includes(String(i.name).toLowerCase()));
    if (!found && target.length >= 3) {
      // toleransi nama dinamis lain (mis. <pppoe-USERNAME> dengan awalan berbeda)
      found = daftar.find(i => /pppoe/i.test(String(i.type)) && String(i.name).toLowerCase().includes(target.toLowerCase()));
    }
    if (!found) return null;
    return { name: found.name, rx: found.rx, tx: found.tx, running: found.running, disabled: found.disabled };
  } catch (err) {
    return null;
  }
}

/** Baca profil PPP yang tersedia (untuk pilihan saat sinkron layanan). */
async function pppProfiles(device) {
  if (transportOf(device) === 'rest') {
    const res = await rosRequest(device, '/ppp/profile');
    if (!res.ok) throw new Error(errText(res));
    return (Array.isArray(res.data) ? res.data : []).map(p => p.name);
  }
  const out = await rosApi.withApi(normalize(device), (api) => api.print('/ppp/profile', ['name']));
  if (!out.ok) throw new Error(out.error);
  return (out.result || []).map(p => p.name);
}

/* --------------------------------------------------------- backup config */

/**
 * **Backup konfigurasi router** (teks `/export`).
 *
 * Dua jalur, sesuai transport router:
 *   • `rest`  → `POST /rest/export` mengembalikan seluruh konfigurasi sebagai
 *     teks (RouterOS v7). Ini jalur utama untuk file `.rsc`.
 *   • `api`   → perintah `/export` lewat RouterOS API. Bila router tidak
 *     mengembalikan baris konfigurasi (banyak versi hanya mencetak ke console),
 *     fungsi **tidak mengarang**: ia membuat backup biner di router memakai
 *     `/system/backup/save` dan melaporkan apa adanya bahwa file tersimpan di
 *     perangkat (perlu FTP/unduh manual atau pindah ke mode REST).
 *
 * @param {object} device baris tabel `mikrotik`
 * @param {{nama?:string}} opsi
 * @returns {Promise<{ok:boolean, metode?:string, teks?:string, namaFile?:string,
 *                    byte?:number, message:string}>}
 */
async function exportConfig(device, opsi = {}) {
  const t = transportOf(device);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const namaFile = String(opsi.nama || `export-${stamp}`).replace(/[^\w.-]/g, '_');

  if (t === 'rest') {
    const res = await rosRequest(device, '/export', 'POST', {});
    if (!res.ok) {
      return { ok: false, message: `Router menolak /rest/export (${res.status || 0}): ${errText(res) || res.error || 'tanpa alasan'}` };
    }
    const data = res.data;
    let teks = '';
    if (typeof data === 'string') teks = data;
    else if (Array.isArray(data)) teks = data.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n');
    else if (data && typeof data === 'object') teks = Object.values(data).flat().map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n');
    if (!String(teks).trim()) {
      return { ok: false, message: 'Router membalas /rest/export tanpa isi konfigurasi.' };
    }
    return { ok: true, metode: 'rest', teks, namaFile: `${namaFile}.rsc`, byte: Buffer.byteLength(teks), message: 'Konfigurasi router dibaca via REST /export.' };
  }

  /* RouterOS API: coba /export, lalu jatuh ke backup di perangkat. */
  const out = await rosApi.withApi(normalize(device), (api) => api.call('/export', {}));
  if (out.ok) {
    const rows = Array.isArray(out.result) ? out.result : (out.result && out.result.rows) || [];
    const baris = [];
    for (const r of rows) {
      const isi = r && (r.output || r.data || r.line);
      if (isi) baris.push(String(isi));
      else if (r && typeof r === 'object') {
        const nilai = Object.values(r).filter(v => typeof v === 'string');
        if (nilai.length) baris.push(nilai.join(' '));
      }
    }
    const teks = baris.join('\n');
    if (String(teks).trim()) {
      return { ok: true, metode: 'api', teks, namaFile: `${namaFile}.rsc`, byte: Buffer.byteLength(teks), message: 'Konfigurasi router dibaca via perintah /export (API).' };
    }
  }

  /* Jalur cadangan: buat backup biner DI ROUTER (tidak diunduh ke server). */
  const namaBackup = `billingnet-${stamp}`.replace(/[:.]/g, '-');
  const cadangan = await rosApi.withApi(normalize(device), (api) => api.call('/system/backup/save', { name: namaBackup }));
  if (!cadangan.ok) {
    return {
      ok: false,
      message: `Perintah /export tidak mengembalikan konfigurasi dan /system/backup/save gagal: ${cadangan.error || 'tanpa alasan'}. `
        + 'Ubah metode koneksi router ke REST (RouterOS v7) agar file .rsc bisa diunduh aplikasi.'
    };
  }
  return {
    ok: true,
    metode: 'router-file',
    namaFile: `${namaBackup}.backup`,
    teks: '',
    byte: 0,
    pesanRouter: cadangan.result,
    message: `Backup konfigurasi dibuat DI ROUTER (${namaBackup}.backup). File biner tidak dapat diunduh lewat API — `
      + 'unduh manual via FTP/Winbox, atau ubah metode koneksi ke REST agar aplikasi menyimpan file .rsc.'
  };
}

/** Daftar file backup yang ada di router (untuk verifikasi). */
async function daftarBackupRouter(device) {
  if (transportOf(device) === 'rest') {
    const res = await rosRequest(device, '/file');
    if (!res.ok) throw new Error(errText(res));
    return (Array.isArray(res.data) ? res.data : [])
      .filter(f => /backup/i.test(String(f.name || '')) || /\.backup$/i.test(String(f.name || '')))
      .map(f => ({ nama: String(f.name || ''), ukuran: Number(f.size) || 0 }));
  }
  const out = await rosApi.withApi(normalize(device), (api) => api.print('/file', ['name', 'size']));
  if (!out.ok) throw new Error(out.error);
  return (out.result || [])
    .filter(f => /backup/i.test(String(f.name || '')))
    .map(f => ({ nama: String(f.name || ''), ukuran: Number(f.size) || 0 }));
}

module.exports = {
  test, diagnose, describe, transportOf, apiPortOf, restPortOf, endpoints: endpoint, normalize, tcpCheck,
  TUNNEL_LABEL, exportConfig, daftarBackupRouter,
  interfaces, pppActive, pppSecrets, pppProfiles, hotspotActive, arp,
  reboot, upsertSecret, setProfileSecret, disableSecret, hapusSecret, kickSession, interfaceTraffic, rosRequest, errText, friendly: rosApi.friendly
};

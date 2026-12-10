'use strict';

const { logIntegrasi } = require('./util');

/**
 * HTTP client untuk integrasi nyata (Mikrotik REST, payment gateway,
 * WhatsApp gateway, Telegram, Moota, FCM). Semua panggilan punya timeout
 * dan dicatat ke log_integrasi supaya bisa diaudit dari halaman Integrasi.
 */
async function request(url, opts = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeout || 12000);
  try {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: opts.headers || {},
      body: opts.body,
      signal: controller.signal,
      redirect: 'follow'
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
    // Header ikut dikembalikan supaya pemanggil bisa membaca rate limit
    // (mis. Moota: x-ratelimit-remaining / retry-after).
    const headers = {};
    try { for (const [k, v] of res.headers) headers[k.toLowerCase()] = v; } catch (e) { /* opsional */ }
    return { ok: res.ok, status: res.status, data, text, headers, ms: Date.now() - started };
  } catch (err) {
    const msg = err.name === 'AbortError' ? `Timeout ${opts.timeout || 12000} ms` : (err.message || String(err));
    return { ok: false, status: 0, data: null, text: msg, error: msg, ms: Date.now() - started };
  } finally {
    clearTimeout(timeout);
  }
}

/** Ringkas pesan error dari respons apa pun. */
function errorMessage(res, fallback = 'Permintaan gagal') {
  if (!res) return fallback;
  const d = res.data;
  if (d && typeof d === 'object') {
    const msg = d.message || d.error || d.error_message || d.status_message || d.detail ||
      (Array.isArray(d.errors) ? d.errors.map(e => e.message || e).join(', ') : '') ||
      (d.data && (d.data.message || d.data.status_message));
    if (msg) return String(msg).slice(0, 400);
  }
  if (typeof d === 'string' && d.trim()) return d.trim().slice(0, 400);
  if (res.error) return res.error;
  return `${fallback} (HTTP ${res.status || 0})`;
}

function basicAuth(user, pass) {
  return 'Basic ' + Buffer.from(`${user || ''}:${pass || ''}`).toString('base64');
}

/**
 * Request JSON dengan pencatatan otomatis ke log_integrasi.
 * @returns {{ok:boolean,status:number,data:any,text:string,ms:number,error?:string}}
 */
async function tracked(layanan, aksi, url, opts = {}) {
  const res = await request(url, opts);
  if (!opts.silent) {
    logIntegrasi(layanan, aksi, res.ok ? 'ok' : 'gagal', res.ok ? (opts.okNote || 'OK') : errorMessage(res), opts.ref || '', res.ms);
  }
  return res;
}

module.exports = { request, tracked, errorMessage, basicAuth };

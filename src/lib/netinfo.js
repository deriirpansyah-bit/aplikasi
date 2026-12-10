'use strict';

/**
 * Info jaringan keluar server — dipakai halaman Diagnosa Mikrotik untuk
 * menunjukkan IP publik yang harus diizinkan pada `/ip service ... address=`.
 * Hasil di-cache 10 menit; tidak pernah menebak nilai bila semua sumber gagal.
 */

let cache = { ip: '', at: 0 };
const SOURCES = [
  'https://api.ipify.org?format=json',
  'https://ifconfig.me/all.json',
  'https://icanhazip.com',
  'https://api64.ipify.org?format=json',
  'https://ipinfo.io/json',
  'http://ifconfig.me/ip'
];

async function publicIp(force = false) {
  if (!force && cache.ip && Date.now() - cache.at < 10 * 60 * 1000) return cache.ip;
  for (const url of SOURCES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json, text/plain', 'User-Agent': 'BillingNet/1.0 (+diagnosa mikrotik)' }
      });
      if (!res.ok) continue;
      const text = (await res.text()).trim();
      let ip = '';
      try {
        const json = JSON.parse(text);
        ip = json.ip || json.ip_addr || '';
      } catch (e) {
        ip = text.split('\n')[0];
      }
      ip = String(ip).trim();
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || /^[0-9a-f:]+$/i.test(ip)) {
        cache = { ip, at: Date.now() };
        return ip;
      }
    } catch (err) {
      /* coba sumber berikutnya */
    } finally {
      clearTimeout(timer);
    }
  }
  return cache.ip || '';
}

module.exports = { publicIp };

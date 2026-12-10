'use strict';

/**
 * Normalisasi alamat perangkat jaringan (Mikrotik) supaya integrasi lewat
 * **tunnel / VPN / port-forward** bekerja seperti IP lokal biasa.
 *
 * Admin sering menuliskan alamat seperti pada aplikasi billing lain:
 *   sg02.konekterus.com:14552      → hostname tunnel + port endpoint
 *   103.55.37.42:1611             → IP publik + port forward
 *   [2001:db8::1]:8728            → IPv6 + port
 *   https://router.contoh.id:8443 → URL lengkap (skema ikut dipakai)
 * Aplikasi lama memakai string itu apa adanya sebagai `host` sehingga
 * `net.connect({host:'sg02…:14552'})` gagal ENOTFOUND dan semua fungsi
 * (tes koneksi, secret, sesi, reboot) ikut mati. Fungsi di bawah memisahkan
 * host & port dengan benar, sehingga SEMUA pemanggil memakai host bersih.
 */

/** Pisahkan host/port/skema dari satu isian. Port eksplisit = prioritas tertinggi. */
function splitHost(raw) {
  let s = String(raw == null ? '' : raw).trim();
  let scheme = '';
  if (!s) return { host: '', port: null, scheme: '' };
  const m = /^(https?|tcp|tls):\/\//i.exec(s);
  if (m) {
    scheme = m[1].toLowerCase();
    s = s.slice(m[0].length);
  }
  // buang path/query bila ada (mis. https://host:8443/rest)
  s = s.replace(/\/.*$/, '');
  // buang userinfo bila ada
  s = s.replace(/^[^@/]*@/, '');
  if (!s) return { host: '', port: null, scheme };

  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end > 0) {
      const host = s.slice(1, end);
      const rest = s.slice(end + 1).replace(/^:/, '');
      const port = /^\d+$/.test(rest) ? Number(rest) : null;
      return { host, port, scheme };
    }
  }
  const idx = s.lastIndexOf(':');
  if (idx > 0 && s.indexOf(':') === idx) {
    const portPart = s.slice(idx + 1);
    if (/^\d+$/.test(portPart)) {
      const port = Number(portPart);
      if (port > 0 && port <= 65535) return { host: s.slice(0, idx), port, scheme };
    }
  }
  // IPv6 tanpa tanda kurung (lebih dari satu titik dua) → host apa adanya
  return { host: s, port: null, scheme };
}

/** Host siap dipakai di URL / socket (IPv6 dibungkus tanda kurung). */
function hostForUrl(host) {
  const h = String(host || '');
  return h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
}

/** "host:port" untuk ditampilkan. */
function formatTarget(host, port) {
  return `${hostForUrl(host)}:${port}`;
}

module.exports = { splitHost, hostForUrl, formatTarget };

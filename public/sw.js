/* BillingNet — service worker PWA portal pelanggan.
 *
 * Strategi: network-first untuk halaman (supaya tagihan selalu terbaru),
 * cache-first hanya untuk aset statis (CSS/JS/ikon). Tidak pernah menyajikan
 * data tagihan dari cache saat jaringan tersedia — angka tagihan harus nyata.
 */
'use strict';

const VERSI = 'billingnet-pwa-v1';
const ASET = ['./assets/css/app.css', './assets/js/app.js', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSI).then((c) => c.addAll(ASET).catch(() => null)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSI).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const statis = /\/assets\/(css|js|icons?|vendor)\//.test(url.pathname)
    || /\/icons\//.test(url.pathname);
  if (statis) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        const salinan = res.clone();
        caches.open(VERSI).then((c) => c.put(req, salinan)).catch(() => null);
        return res;
      }).catch(() => hit))
    );
    return;
  }

  /* Halaman: selalu coba jaringan dulu (data tagihan harus segar). */
  e.respondWith(fetch(req).catch(() => caches.match(req)));
});

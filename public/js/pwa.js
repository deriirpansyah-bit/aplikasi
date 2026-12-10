/* BillingNet — dukungan PWA (install di Android/iPhone).
 *
 * • Mendaftarkan service worker (cache aset, data tagihan tetap dari jaringan).
 * • Menyimpan prompt `beforeinstallprompt` dan menampilkan tombol “Install
 *   aplikasi” (elemen dengan atribut `data-pwa-install`).
 * • Di iPhone/iPad tidak ada event tersebut: tampilkan petunjuk manual
 *   (Bagikan → Tambah ke Layar Utama) supaya pelanggan tidak bingung.
 */
(function () {
  'use strict';

  var link = document.querySelector('link[rel="stylesheet"][href*="/assets/css/app.css"]');
  var base = link ? String(link.getAttribute('href')).split('/assets/css/app.css')[0] : '';

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register(base + '/sw.js', { scope: base + '/' }).catch(function () { /* diabaikan */ });
    });
  }

  var prompt = null;
  var tombol = document.querySelectorAll('[data-pwa-install]');
  var isiOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  function tampil() {
    for (var i = 0; i < tombol.length; i++) tombol[i].hidden = standalone;
    var petunjuk = document.getElementById('pwa-ios-hint');
    if (petunjuk) petunjuk.hidden = !(isiOS && !standalone);
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    prompt = e;
    tampil();
  });

  for (var i = 0; i < tombol.length; i++) {
    tombol[i].addEventListener('click', function (e) {
      e.preventDefault();
      if (prompt) {
        prompt.prompt();
        prompt.userChoice.then(function () { prompt = null; tampil(); });
        return;
      }
      var hint = document.getElementById('pwa-ios-hint');
      if (hint) { hint.hidden = false; hint.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      else window.alert('Buka menu browser → “Install aplikasi” / “Tambahkan ke Layar Utama”.');
    });
  }
  tampil();
})();

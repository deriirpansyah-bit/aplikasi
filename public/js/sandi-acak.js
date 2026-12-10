/* BillingNet — kata sandi Mikrotik otomatis 8 angka.
 *
 * Field dengan atribut `data-auto-pass="8"` diisi acak 8 angka saat halaman
 * dimuat (kalau masih kosong) dan tombol `#btn-pass-acak` mengacak ulang.
 * Admin tetap boleh mengetik kata sandi sendiri; nilai manual tidak ditimpa.
 */
(function () {
  'use strict';

  function acak(jumlah) {
    var out = '';
    for (var i = 0; i < jumlah; i++) out += String(Math.floor(Math.random() * 10));
    return out;
  }

  var input = document.querySelector('[data-auto-pass]');
  if (!input) return;
  var panjang = Number(input.getAttribute('data-auto-pass')) || 8;
  if (!input.value) input.value = acak(panjang);

  var tombol = document.getElementById('btn-pass-acak');
  if (tombol) {
    tombol.addEventListener('click', function () {
      input.value = acak(panjang);
      input.dispatchEvent(new Event('input'));
    });
  }
})();

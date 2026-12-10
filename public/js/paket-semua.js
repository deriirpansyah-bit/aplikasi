/* Edit Layanan — pilihan “Tampilkan semua paket”.
 *
 * Paket yang dinonaktifkan tidak ditampilkan pada pilihan Paket (perilaku biasa).
 * Mencentang kotak ini menampilkan SEMUA paket, termasuk yang nonaktif, tanpa
 * memuat ulang halaman. Pilihan disimpan di URL (`?semua_paket=1`) supaya tetap
 * berlaku setelah halaman dimuat ulang / setelah simpan gagal validasi — server
 * juga membaca parameter itu sebagai fallback tanpa JavaScript.
 *
 * Paket yang sedang dipakai layanan selalu ditampilkan (walaupun nonaktif) agar
 * menyimpan form tidak diam-diam mengganti paket pelanggan.
 */
(function () {
  'use strict';

  var kotak = document.querySelector('[data-semua-paket]');
  var pilih = document.getElementById('f-paket_id');
  if (!kotak || !pilih) return;

  function opsiNonaktif() {
    return Array.prototype.slice.call(pilih.querySelectorAll('option[data-paket-nonaktif="1"]'));
  }

  /** Tampilkan/sembunyikan paket nonaktif; paket yang sedang terpilih tetap tampil. */
  function terapkan(aktif) {
    opsiNonaktif().forEach(function (op) {
      var terpilih = op.selected || String(op.value) === String(pilih.value);
      if (aktif || terpilih) op.removeAttribute('hidden');
      else op.setAttribute('hidden', 'hidden');
    });
  }

  function simpanKeUrl(aktif) {
    try {
      var url = new URL(window.location.href);
      if (aktif) url.searchParams.set('semua_paket', '1');
      else url.searchParams.delete('semua_paket');
      window.history.replaceState({}, '', url.toString());
    } catch (e) { /* history bisa dibatasi browser — abaikan */ }
  }

  kotak.addEventListener('change', function () {
    terapkan(kotak.checked);
    simpanKeUrl(kotak.checked);
    if (window.toast) {
      var n = opsiNonaktif().length;
      window.toast(kotak.checked
        ? 'Menampilkan semua paket (termasuk ' + n + ' paket nonaktif)'
        : 'Hanya paket aktif yang ditampilkan');
    }
  });

  /* Menyimpan form: paket nonaktif yang `hidden` tetap terkirim bila terpilih,
     jadi tidak perlu mengubah apa pun — cukup pastikan status awal benar. */
  terapkan(kotak.checked);

  /* Bila browser mengembalikan nilai select dari cache (back/forward), sesuaikan
     lagi supaya paket terpilih tidak tersembunyi. */
  pilih.addEventListener('change', function () { terapkan(kotak.checked); });
})();

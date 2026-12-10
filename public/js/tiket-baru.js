/* BillingNet — form Tiket Baru: daftar Layanan mengikuti Pelanggan yang dipilih.
 *
 * Ketiga isian (Pelanggan, Layanan, Penanganan) memakai komponen pencarian
 * `ui.cariSelect` (`public/js/cari-user.js`): admin cukup mengetik, hasilnya
 * menyempit otomatis. Skrip kecil ini hanya menambahkan satu aturan tambahan:
 * begitu **Pelanggan** dipilih, pilihan **Layanan** dibatasi pada layanan milik
 * pelanggan itu (opsi layanan lain disembunyikan). Layanan yang sudah terpilih
 * tetapi bukan milik pelanggan tersebut dilepas, dengan catatan penjelas —
 * supaya tiket tidak tersimpan dengan pasangan pelanggan ↔ layanan yang salah.
 */
(function () {
  'use strict';

  function mulai() {
    var pel = document.getElementById('f-pelanggan_id');
    var lay = document.getElementById('f-layanan_id');
    if (!pel || !lay) return;
    var info = document.getElementById('layanan-info');
    var catatanTerakhir = '';

    function opsiLayanan() {
      return Array.prototype.filter.call(lay.options, function (o) { return !!o.value; });
    }

    function info_(teks) {
      if (!info) return;
      info.hidden = !teks;
      if (teks) info.innerHTML = '<strong>' + teks + '</strong>';
    }

    function saring(awal) {
      var pilih = String(pel.value || '');
      var terpilih = String(lay.value || '');
      var jumlah = 0;
      opsiLayanan().forEach(function (op) {
        var cocok = !pilih || String(op.getAttribute('data-pelanggan') || '') === pilih;
        op.hidden = !cocok;
        op.disabled = !cocok;
        if (cocok) jumlah++;
      });

      /* Layanan terpilih bukan milik pelanggan yang dipilih → lepas. */
      if (terpilih && pilih) {
        var sekarang = opsiLayanan().find(function (o) { return o.value === terpilih; });
        if (sekarang && sekarang.hidden) {
          lay.value = '';
          lay.dispatchEvent(new Event('change', { bubbles: true }));
          catatanTerakhir = 'Layanan yang tadi dipilih dilepas karena bukan milik pelanggan ini.';
        }
      }

      if (!pilih) {
        info_(awal ? '' : 'Pilih pelanggan untuk menyaring daftar layanan.');
        return;
      }
      if (!jumlah) {
        info_('Pelanggan ini belum punya layanan — tiket tetap bisa dibuat tanpa layanan.');
        return;
      }
      info_(jumlah + ' layanan milik pelanggan ini. Ketik no. layanan untuk mencari.'
        + (catatanTerakhir ? ' ' + catatanTerakhir : ''));
      catatanTerakhir = '';
    }

    pel.addEventListener('change', function () {
      catatanTerakhir = '';
      saring(false);
    });
    /* Nilai awal (mis. dari tautan ?pelanggan=) juga disaring. */
    saring(true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mulai);
  else mulai();
})();

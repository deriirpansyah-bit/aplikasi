/* BillingNet — form ODC & ODP:
   1) “Port total”/“Kapasitas port” terisi otomatis 8 (data-default) bila kosong;
   2) mengetik “Kode ODC”/“Kode ODP” otomatis menyalin ke “Nama” (mis. CAP → CAP,
      CAP-01 → CAP-01), selama nama belum diubah manual oleh pengguna.
 *
 * Penanda dari server:
 *   data-salin-ke="<id field nama>"   pada input kode
 *   data-salin-dari="<id field kode>" pada input nama
 *   data-default="8"                  pada input angka yang punya nilai bawaan
 */
(function () {
  'use strict';

  /* ------------------------------------------------ nilai bawaan angka */
  Array.prototype.slice.call(document.querySelectorAll('[data-default]')).forEach(function (el) {
    var bawaan = el.getAttribute('data-default');
    if (!bawaan) return;
    if (String(el.value || '').trim() === '' || String(el.value) === '0') {
      // hanya isi bila memang belum ada nilai (0/nol dianggap belum diisi)
      el.value = bawaan;
    }
    el.addEventListener('input', function () {
      if (String(el.value || '').trim() === '') el.value = bawaan;
    });
    el.addEventListener('blur', function () {
      if (String(el.value || '').trim() === '') el.value = bawaan;
    });
  });

  /* --------------------------------------------- salin kode → nama */
  Array.prototype.slice.call(document.querySelectorAll('[data-salin-ke]')).forEach(function (kode) {
    var nama = document.getElementById(kode.getAttribute('data-salin-ke'));
    if (!nama) return;
    // Nilai terakhir yang diisikan otomatis. Bila isi nama berbeda dari ini,
    // berarti pengguna mengubahnya sendiri → berhenti menimpa.
    var otomatis = String(nama.value || '');
    /* Pada halaman EDIT, nama sudah terisi dan biasanya memang nama sebenarnya
       (mis. “ODC Cikoneng Pusat”) → anggap diisi manual supaya tidak ditimpa
       ketika kode diubah. Pada form tambah keduanya kosong. */
    var manual = String(nama.value || '') !== '' && String(nama.value) !== String(kode.value);
    if (manual) nama.setAttribute('data-manual', '1');

    nama.addEventListener('input', function () {
      manual = String(nama.value) !== '' && String(nama.value) !== String(kode.value);
      if (String(nama.value) === '') manual = false; // dikosongkan → aktif lagi
      if (manual) nama.setAttribute('data-manual', '1');
      else nama.removeAttribute('data-manual');
    });

    kode.addEventListener('input', function () {
      if (manual && nama.hasAttribute('data-manual')) return;
      var isi = String(kode.value || '');
      // Jangan timpa nama yang sudah diisi manual dan berbeda dari nilai otomatis.
      if (String(nama.value) !== '' && String(nama.value) !== otomatis) {
        manual = true;
        nama.setAttribute('data-manual', '1');
        return;
      }
      if (nama.value !== isi) nama.value = isi;
      otomatis = isi;
      manual = false;
      nama.removeAttribute('data-manual');
    });

    // Bila nama diubah manual lalu kode dikosongkan, nama tetap dipertahankan.
    kode.addEventListener('blur', function () {
      if (manual) return;
      if (String(nama.value) === '' && String(kode.value) !== '') {
        nama.value = String(kode.value);
        otomatis = nama.value;
      }
    });
  });
})();

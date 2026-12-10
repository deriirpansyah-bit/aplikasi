/* BillingNet — Monitoring Tiket Pasang Baru
   1) pilih semua pada tabel kirim WA grup
   2) metode pembayaran wajib dipilih saat aksi = “Sudah terpasang → tutup tiket” */
(function () {
  'use strict';

  var form = document.getElementById('form-pasang-baru');
  if (form) {
    var semua = form.querySelector('[data-cek-semua]');
    if (semua) {
      var kotak = function () { return Array.prototype.slice.call(form.querySelectorAll('[name="pilih"]')); };
      semua.addEventListener('change', function () {
        kotak().forEach(function (c) { c.checked = semua.checked; });
      });
      kotak().forEach(function (c) {
        c.addEventListener('change', function () {
          var list = kotak();
          semua.checked = list.length > 0 && list.every(function (x) { return x.checked; });
        });
      });
    }
  }

  /* Metode pembayaran: wajib ketika tindakan = tutup (sudah terpasang),
     ditandai visual supaya admin tidak lupa memilihnya. */
  Array.prototype.slice.call(document.querySelectorAll('.pb-form')).forEach(function (f) {
    var aksi = f.querySelector('[data-aksi-pasang]');
    var bayar = f.querySelector('[name="metode_bayar"]');
    if (!aksi || !bayar) return;
    var wajib = function (el) {
      if (el.value === 'tutup') {
        bayar.setAttribute('required', 'required');
        bayar.style.borderColor = 'var(--accent)';
        bayar.closest('.fld').classList.add('fld-wajib');
      } else {
        bayar.removeAttribute('required');
        bayar.style.borderColor = '';
        bayar.closest('.fld').classList.remove('fld-wajib');
      }
    };
    aksi.addEventListener('change', function () { wajib(aksi); });
    wajib(aksi);
    f.addEventListener('submit', function (e) {
      if (aksi.value === 'tutup' && !bayar.value) {
        e.preventDefault();
        bayar.focus();
        bayar.style.borderColor = 'var(--danger)';
      }
    });
  });
})();

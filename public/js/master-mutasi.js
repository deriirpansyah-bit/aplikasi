/* BillingNet — Master Data → Mutasi Stok (Transaksi):
 * baris item dinamis (tambah/hapus), total kuantitas, dan penanda arah tipe.
 *
 * Form tetap bekerja tanpa JS (server menerima array item_id[]/jumlah[]/ket[]),
 * tombol “Tambah baris” di sini hanya menyalin baris terakhir sebagai template.
 */
(function () {
  'use strict';

  var form = document.getElementById('form-trx');
  var body = document.querySelector('[data-trx-body]');
  if (!form || !body) return;

  var totalEl = form.querySelector('[data-trx-total]');
  var selTipe = document.getElementById('f-trx-tipe');
  var selArah = form.querySelector('[name="arah"]');

  /* --------------------------------------------------- total kuantitas */
  function hitungTotal() {
    if (!totalEl) return;
    var jumlah = 0;
    Array.prototype.forEach.call(body.querySelectorAll('[data-trx-jumlah]'), function (inp) {
      var v = parseFloat(String(inp.value || '').replace(',', '.'));
      if (isFinite(v) && v > 0) jumlah += v;
    });
    totalEl.textContent = jumlah.toLocaleString('id-ID', { maximumFractionDigits: 2 });
  }

  function urutkan() {
    Array.prototype.forEach.call(body.querySelectorAll('.trx-row'), function (tr, i) {
      var sel = tr.querySelector('.kecil');
      if (sel) sel.textContent = String(i + 1);
      tr.setAttribute('data-baris', String(i));
    });
  }

  /* ----------------------------------------------------- tambah baris */
  function tambahBaris() {
    var contoh = body.querySelector('.trx-row');
    if (!contoh) return null;
    var baru = contoh.cloneNode(true);
    Array.prototype.forEach.call(baru.querySelectorAll('input, select'), function (el) {
      if (el.tagName === 'SELECT') el.selectedIndex = 0;
      else el.value = '';
    });
    body.appendChild(baru);
    urutkan();
    hitungTotal();
    var fokus = baru.querySelector('[data-trx-item]');
    if (fokus) fokus.focus();
    return baru;
  }

  form.addEventListener('click', function (e) {
    var tambah = e.target.closest('[data-trx-tambah]');
    if (tambah) {
      e.preventDefault();
      tambahBaris();
      return;
    }
    var hapus = e.target.closest('[data-trx-hapus]');
    if (hapus) {
      e.preventDefault();
      var tr = hapus.closest('.trx-row');
      if (!tr) return;
      /* sisakan minimal satu baris supaya form tidak kosong sama sekali */
      if (body.querySelectorAll('.trx-row').length <= 1) {
        Array.prototype.forEach.call(tr.querySelectorAll('input, select'), function (el) {
          if (el.tagName === 'SELECT') el.selectedIndex = 0; else el.value = '';
        });
      } else {
        tr.parentNode.removeChild(tr);
      }
      urutkan();
      hitungTotal();
    }
  });

  form.addEventListener('input', function (e) {
    if (e.target && e.target.matches('[data-trx-jumlah]')) hitungTotal();
  });

  /* ------------------------------- penanda arah mengikuti tipe terpilih */
  function arahTipe() {
    if (!selTipe) return '';
    var o = selTipe.options[selTipe.selectedIndex];
    return o ? String(o.getAttribute('data-arah') || '') : '';
  }
  if (selTipe && selArah) {
    selTipe.addEventListener('change', function () {
      var arah = arahTipe();
      /* hanya mengisi otomatis bila admin belum memilih arah manual */
      if (!selArah.value && arah) selArah.value = arah;
    });
    if (!selArah.value && arahTipe()) selArah.value = arahTipe();
  }

  hitungTotal();
})();

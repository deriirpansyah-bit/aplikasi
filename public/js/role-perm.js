/* BillingNet — halaman Pengaturan Role (izin rinci).
   Menangani: "Centang / Uncheck Semua" per grup, hitungan izin terpilih,
   tombol centang/kosongkan semua, dan ikon ⓘ yang tidak boleh
   men-toggle checkbox di dalam <label>. */
(function () {
  'use strict';

  var form = document.getElementById('form-izin');
  if (!form) return;

  var kotak = function () {
    return Array.prototype.slice.call(form.querySelectorAll('input[type="checkbox"][data-perm]'));
  };

  function hitungGrup(card) {
    var semua = Array.prototype.slice.call(card.querySelectorAll('input[data-perm]'));
    var aktif = semua.filter(function (c) { return c.checked; }).length;
    var jumlah = card.querySelector('[data-perm-jumlah]');
    if (jumlah) jumlah.textContent = String(aktif);
    var semuaBox = card.querySelector('[data-perm-semua]');
    if (semuaBox) {
      semuaBox.checked = aktif > 0 && aktif === semua.length;
      semuaBox.indeterminate = aktif > 0 && aktif < semua.length;
    }
    semua.forEach(function (c) {
      var item = c.closest('.perm-item');
      if (item) item.classList.toggle('on', c.checked);
    });
  }

  function hitungTotal() {
    var total = kotak().filter(function (c) { return c.checked; }).length;
    var el = form.querySelector('[data-perm-total]');
    if (el) el.textContent = String(total);
  }

  // select-all per grup
  Array.prototype.forEach.call(form.querySelectorAll('[data-perm-semua]'), function (box) {
    box.addEventListener('change', function () {
      var card = box.closest('[data-perm-card]');
      if (!card) return;
      Array.prototype.forEach.call(card.querySelectorAll('input[data-perm]'), function (c) {
        if (c.disabled) return;
        c.checked = box.checked;
      });
      hitungGrup(card);
      hitungTotal();
    });
  });

  // perubahan satu izin
  form.addEventListener('change', function (e) {
    var c = e.target;
    if (!c || !c.matches || !c.matches('input[data-perm]')) return;
    var card = c.closest('[data-perm-card]');
    if (card) hitungGrup(card);
    hitungTotal();
  });

  // tombol global
  var semuaBtn = form.querySelector('[data-perm-pilih-semua]');
  if (semuaBtn) semuaBtn.addEventListener('click', function () {
    kotak().forEach(function (c) { c.checked = true; });
    Array.prototype.forEach.call(form.querySelectorAll('[data-perm-card]'), hitungGrup);
    hitungTotal();
  });
  var kosongBtn = form.querySelector('[data-perm-kosongkan]');
  if (kosongBtn) kosongBtn.addEventListener('click', function () {
    kotak().forEach(function (c) { if (!c.disabled) c.checked = false; });
    Array.prototype.forEach.call(form.querySelectorAll('[data-perm-card]'), hitungGrup);
    hitungTotal();
  });

  // ikon ⓘ: tampilkan tooltip, jangan ubah centang
  form.addEventListener('click', function (e) {
    var info = e.target.closest && e.target.closest('.perm-info');
    if (!info) return;
    e.preventDefault();
    e.stopPropagation();
    form.querySelectorAll('.perm-info.aktif').forEach(function (el) {
      if (el !== info) el.classList.remove('aktif');
    });
    info.classList.toggle('aktif');
  });

  /* ---------------------------------------------- matriks Lihat/Tambah/Edit/Hapus
     Satu sel matriks mewakili beberapa izin rinci (daftar kuncinya ada di
     data-aksi-izin). Centang sel = nyalakan semuanya, lepas = matikan semuanya,
     dan angka kecil di sebelahnya mengikuti jumlah izin rinci yang menyala. */
  function kotakDariIzin(daftar) {
    var kunci = String(daftar || '').split(',').filter(Boolean);
    return kotak().filter(function (c) { return kunci.indexOf(c.value) >= 0; });
  }

  function perbaruiMatriks() {
    Array.prototype.forEach.call(form.querySelectorAll('[data-aksi-matrix]'), function (box) {
      var isi = kotakDariIzin(box.getAttribute('data-aksi-izin'));
      if (!isi.length) return;
      var aktif = isi.filter(function (c) { return c.checked; }).length;
      box.checked = aktif === isi.length;
      box.indeterminate = aktif > 0 && aktif < isi.length;
      var label = box.parentNode ? box.parentNode.querySelector('.small') : null;
      if (label) label.textContent = aktif + '/' + isi.length;
    });
  }

  form.addEventListener('change', function (e) {
    var box = e.target;
    if (!box || !box.matches || !box.matches('[data-aksi-matrix]')) return;
    kotakDariIzin(box.getAttribute('data-aksi-izin')).forEach(function (c) {
      if (c.disabled) return;
      c.checked = box.checked;
      var item = c.closest('.perm-item');
      if (item) item.classList.toggle('on', c.checked);
    });
    Array.prototype.forEach.call(form.querySelectorAll('[data-perm-card]'), hitungGrup);
    hitungTotal();
    perbaruiMatriks();
  });

  // perubahan izin rinci → sel matriks ikut menyesuaikan
  form.addEventListener('change', function (e) {
    var c = e.target;
    if (c && c.matches && c.matches('input[data-perm]')) perbaruiMatriks();
  });

  Array.prototype.forEach.call(form.querySelectorAll('[data-perm-card]'), hitungGrup);
  perbaruiMatriks();
  hitungTotal();
})();

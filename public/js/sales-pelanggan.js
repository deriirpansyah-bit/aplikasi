/* BillingNet — halaman “Pelanggan Sales” (Data Sales → pelanggan sales ini).
 *
 * Dua hal kecil yang tidak nyaman dilakukan tanpa JS:
 *   1. menyaring daftar pelanggan saat mengetik (tanpa memuat ulang halaman —
 *      ini bukan filter server, jadi daftar tetap utuh saat disimpan);
 *   2. centang “Pilih semua yang tampil” — hanya mencentang baris yang lolos
 *      pencarian, supaya tidak salah menghubungkan ratusan pelanggan.
 */
(function () {
  'use strict';

  var cari = document.getElementById('cari-pelanggan-sales');
  var daftar = document.getElementById('daftar-pelanggan-sales');
  var semua = document.getElementById('pilih-semua-sales');
  if (!daftar) return;

  var baris = Array.prototype.slice.call(daftar.querySelectorAll('.sales-pilih-item'));

  function tampil(el) { return !el.hidden; }

  function saring() {
    var kata = String((cari && cari.value) || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
    var n = 0;
    baris.forEach(function (el) {
      var teks = el.getAttribute('data-cari') || '';
      var cocok = kata.every(function (k) { return teks.indexOf(k) !== -1; });
      el.hidden = !cocok;
      if (cocok) n++;
    });
    var info = document.getElementById('info-saring-sales');
    if (!info) {
      info = document.createElement('div');
      info.id = 'info-saring-sales';
      info.className = 'small muted';
      info.style.margin = '6px 0 0';
      daftar.parentNode.insertBefore(info, daftar.nextSibling);
    }
    info.textContent = n === baris.length
      ? baris.length + ' pelanggan ditampilkan.'
      : n + ' dari ' + baris.length + ' pelanggan cocok dengan “' + String(cari.value).trim() + '”.';
    if (semua) semua.checked = false;
  }

  if (cari) {
    cari.addEventListener('input', saring);
    saring();
  }

  if (semua) {
    semua.addEventListener('change', function () {
      baris.forEach(function (el) {
        if (!tampil(el)) return;
        var cb = el.querySelector('input[type=checkbox]');
        if (cb) cb.checked = semua.checked;
      });
    });
  }

  /* Klik di mana pun pada baris (selain checkbox) ikut mencentang. */
  daftar.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('.sales-pilih-item') : null;
    if (!el) return;
    var cb = el.querySelector('input[type=checkbox]');
    if (!cb || e.target === cb) return;
    cb.checked = !cb.checked;
  });
})();

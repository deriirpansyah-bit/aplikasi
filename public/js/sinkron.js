/* BillingNet — tombol “Sinkronkan” di semua dashboard.
 *
 * Form `[data-sinkron]` tetap bekerja sebagai POST biasa (fallback tanpa JS):
 * server menjalankan sinkronisasi lalu mengalihkan kembali ke dashboard dengan
 * flash berisi hasil nyata per langkah.
 *
 * Dengan JS: hasil dikirim lewat fetch (satu kali jalan), pesan disimpan di
 * sessionStorage, lalu halaman dimuat ulang supaya SELURUH angka dashboard
 * memakai data hasil sinkronisasi (tanpa menjalankan sinkronisasi dua kali).
 */
(function () {
  'use strict';

  var KUNCI = 'bn-sinkron-flash';

  function esc(t) {
    return String(t || '').replace(/[<>&]/g, function (c) {
      return { '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c];
    });
  }

  /* Tampilkan pesan hasil sinkronisasi setelah halaman dimuat ulang. */
  function tampilkanTertunda() {
    var isi = '';
    try { isi = sessionStorage.getItem(KUNCI) || ''; sessionStorage.removeItem(KUNCI); } catch (e) { return; }
    if (!isi) return;
    var area = document.querySelector('.content');
    if (!area) return;
    var data;
    try { data = JSON.parse(isi); } catch (e) { data = { message: isi, ok: true }; }
    var kotak = document.createElement('div');
    kotak.className = 'flash ' + (data.ok ? 'ok' : 'err') + ' sinkron-flash';
    kotak.innerHTML = '<span>' + esc(data.message) + '</span>';
    area.insertBefore(kotak, area.firstChild);
  }

  document.addEventListener('submit', function (e) {
    var form = e.target.closest('form[data-sinkron]');
    if (!form || !window.fetch) return;
    e.preventDefault();

    var tombol = form.querySelector('[data-sinkron-tombol]');
    var label = form.querySelector('[data-sinkron-label]');
    var teksAsli = label ? label.textContent : '';
    if (tombol) tombol.disabled = true;
    if (label) label.textContent = 'Menyinkronkan…';

    fetch(form.getAttribute('action'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Requested-With': 'fetch',
        Accept: 'application/json'
      },
      body: new URLSearchParams(new FormData(form)).toString(),
      credentials: 'same-origin'
    })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        try {
          sessionStorage.setItem(KUNCI, JSON.stringify({ ok: !!(j && j.ok), message: (j && j.message) || 'Sinkronisasi selesai.' }));
        } catch (e) { /* sessionStorage bisa diblokir */ }
        /* jeda singkat supaya status “Menyinkronkan…” sempat terlihat sebelum
           halaman dimuat ulang dengan angka terbaru */
        setTimeout(function () { location.reload(); }, 350);
      })
      .catch(function () {
        if (tombol) tombol.disabled = false;
        if (label) label.textContent = teksAsli;
        try {
          sessionStorage.setItem(KUNCI, JSON.stringify({ ok: false, message: 'Gagal menyinkronkan data. Periksa koneksi lalu coba lagi.' }));
        } catch (e) { /* diabaikan */ }
        location.reload();
      });
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tampilkanTertunda);
  else tampilkanTertunda();
})();

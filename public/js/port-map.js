/* BillingNet — Menu Port & Pindah Port (ODP / ODC / Fider / OLT).
 *
 * Tombol `[data-port-map="odp:12"]` membuka dialog `#modal-port` lalu memuat
 * fragmen tabel port dari server (`GET /admin/port/<tipe>/<id>?frag=1`).
 * Form pindah port di dalam tabel dikirim lewat fetch; server membalas
 * `{ok, message, html}` dengan fragmen terbaru, jadi tabel langsung diperbarui
 * tanpa memuat ulang halaman. Bila JavaScript mati, form tetap bekerja seperti
 * form biasa (server redirect + flash).
 */
(function () {
  'use strict';

  var dialog = document.getElementById('modal-port');
  if (!dialog) return;

  function basePath() {
    var link = document.querySelector('link[href*="/assets/css/app.css"]');
    var href = link ? link.getAttribute('href') : '';
    return href ? href.split('/assets/css/app.css')[0] : '';
  }
  var BASE = basePath();

  var body = document.getElementById('port-body');
  var judul = document.getElementById('judul-port');
  var sub = document.getElementById('sub-port');
  var tautan = document.getElementById('port-detail-link');

  var HALAMAN = { odp: 'odp', odc: 'odc', fider: 'fider', olt: 'olt' };
  var NAMA = { odp: 'Port ODP', odc: 'Port ODC', fider: 'Port Fider', olt: 'Port ONU (OLT)' };

  function pesanKotak(teks, jenis) {
    if (!body) return;
    var kotak = document.createElement('div');
    kotak.className = 'flash ' + (jenis === 'err' ? 'err' : 'ok');
    kotak.style.margin = '0 0 12px';
    kotak.textContent = teks;
    body.insertBefore(kotak, body.firstChild);
  }

  function muat(tipe, id) {
    if (!body) return;
    body.innerHTML = '<p class="muted small">Memuat data port…</p>';
    if (sub) sub.textContent = 'Mengambil data terhubung per port…';
    fetch(BASE + '/admin/port/' + tipe + '/' + id + '?frag=1', { headers: { Accept: 'text/html' } })
      .then(function (r) {
        if (r.redirected) {
          if (judul) judul.textContent = 'Port';
          body.innerHTML = '<div class="alert err">Sesi berakhir atau halaman tidak dapat diakses. Muat ulang halaman lalu coba lagi.</div>';
          return null;
        }
        return r.text();
      })
      .then(function (html) {
        if (html == null) return;
        body.innerHTML = html;
        var kepala = body.querySelector('.port-map-head strong');
        if (judul && kepala) judul.textContent = kepala.textContent.trim();
        if (sub) {
          var s = body.querySelector('.port-map-head .small.muted');
          sub.textContent = s ? s.textContent.trim() : '';
        }
        if (tautan) {
          tautan.href = BASE + '/admin/port/' + tipe + '/' + id;
          tautan.style.display = '';
        }
      })
      .catch(function () {
        body.innerHTML = '<div class="alert err">Gagal memuat data port. Periksa koneksi lalu coba lagi.</div>';
      });
  }

  function buka(tipe, id) {
    if (!HALAMAN[tipe]) return;
    if (judul) judul.textContent = NAMA[tipe] || 'Port';
    if (sub) sub.textContent = 'Memuat data port…';
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', 'open');
    }
    muat(tipe, id);
  }

  /* ------------------------------------------------------------- pemicu */
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-port-map]');
    if (btn) {
      e.preventDefault();
      var bagian = String(btn.getAttribute('data-port-map') || '').split(':');
      buka(bagian[0], bagian[1]);
      return;
    }
    var tutup = e.target.closest('[data-close-modal]');
    if (tutup && tutup.closest('#modal-port')) {
      e.preventDefault();
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  });

  /* ------------------------------------------------------ pindah port */
  if (!body) return;
  body.addEventListener('submit', function (e) {
    var form = e.target.closest('form[data-pindah-port]');
    if (!form) return;
    e.preventDefault();
    var tombol = form.querySelector('button[type="submit"]');
    if (tombol) { tombol.disabled = true; tombol.textContent = '…'; }
    var tipe = (form.querySelector('[name="tipe"]') || {}).value || '';
    var id = (form.querySelector('[name="perangkat_id"]') || {}).value || '';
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
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (out) {
        var j = out.j || {};
        if (j.html) body.innerHTML = j.html;
        else if (tombol) { tombol.disabled = false; tombol.textContent = 'Pindah'; }
        if (j.message) {
          pesanKotak(j.message, j.ok ? 'ok' : 'err');
          if (window.toast) window.toast(j.message, j.ok ? '' : 'err');
        }
        if (window.billingNetPortReload) window.billingNetPortReload(tipe, id);
      })
      .catch(function () {
        if (tombol) { tombol.disabled = false; tombol.textContent = 'Pindah'; }
        pesanKotak('Gagal memindahkan port. Periksa koneksi lalu coba lagi.', 'err');
      });
  });
})();

/* BillingNet — Form Berhenti Langganan: cari pelanggan (no. layanan / nama / no. HP)
 * lalu isi otomatis nama, alamat, no. WhatsApp, serial modem & layanan_id. */
(function () {
  'use strict';

  var input = document.getElementById('f-no_layanan');
  if (!input) return;
  var url = input.getAttribute('data-cari-pelanggan') || '';
  var hasil = document.getElementById('bh-hasil');
  var info = document.getElementById('bh-cari-info');
  var timer = null;
  var terakhir = '';

  function el(n) { return document.querySelector('[data-berhenti-form] [name="' + n + '"]'); }
  function set(n, v) { var f = el(n); if (f && v != null) f.value = v; }

  function isi(p, noLayanan) {
    set('layanan_id', p.layanan_id);
    set('pelanggan_id', p.pelanggan_id);
    set('no_layanan', noLayanan || p.no_layanan);
    set('nama', p.nama);
    set('alamat', p.alamat || '');
    set('no_wa', p.telepon || '');
    if (p.serial_number) set('serial_number', p.serial_number);
    if (info) {
      info.textContent = 'Terisi otomatis dari ' + p.nama + ' · status layanan: ' + (p.status_layanan || '-');
    }
    if (hasil) hasil.innerHTML = '';
  }

  function tampilkan(daftar) {
    if (!hasil) return;
    if (!daftar.length) {
      hasil.innerHTML = '<p class="small muted">Tidak ada pelanggan yang cocok.</p>';
      return;
    }
    hasil.innerHTML = '<div class="bh-hasil-list">' + daftar.map(function (p, i) {
      return '<button type="button" class="bh-hasil-item" data-idx="' + i + '">' +
        '<span class="mono">' + (p.no_layanan || '-') + '</span>' +
        '<span class="bh-hasil-nama">' + p.nama + '</span>' +
        '<span class="small muted">' + (p.telepon || '-') + ' · ' + (p.status_layanan || '-') + '</span>' +
        '</button>';
    }).join('') + '</div>';
    Array.prototype.forEach.call(hasil.querySelectorAll('[data-idx]'), function (btn) {
      btn.addEventListener('click', function () {
        isi(daftar[Number(btn.getAttribute('data-idx'))]);
      });
    });
  }

  function cari(q) {
    if (!q || q === terakhir) return;
    terakhir = q;
    fetch(url + '?q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (j) { tampilkan((j && j.data) || []); })
      .catch(function () { if (hasil) hasil.innerHTML = '<p class="small muted">Pencarian gagal.</p>'; });
  }

  input.addEventListener('input', function () {
    clearTimeout(timer);
    var q = input.value.trim();
    if (q.length < 2) { if (hasil) hasil.innerHTML = ''; return; }
    timer = setTimeout(function () { cari(q); }, 280);
  });

  // Isi otomatis saat no. layanan diketik tepat (mis. hasil scan kartu).
  input.addEventListener('change', function () {
    var q = input.value.trim();
    if (q.length < 3 || !url) return;
    fetch(url + '?q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        var cocok = ((j && j.data) || []).filter(function (p) {
          return String(p.no_layanan || '').toLowerCase() === q.toLowerCase();
        })[0];
        if (cocok) isi(cocok);
      })
      .catch(function () { /* abaikan */ });
  });
})();

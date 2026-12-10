/* BillingNet — bantuan nomor kode unik pada form Layanan.
   Nomor kode unik dipisah PER PAKET: tombol “nomor berikutnya” mengisi nomor
   lanjutan paket yang sedang dipilih, dan saat paket diganti nomornya ikut
   diperbarui (selama admin belum mengetik nomor sendiri). Isi 0 = tetap
   dilanjutkan otomatis oleh server. */
(function () {
  'use strict';

  var input = document.getElementById('f-kode_unik_manual');
  if (!input) return;

  var link = document.querySelector('link[href*="/assets/css/app.css"]');
  var base = link ? String(link.getAttribute('href')).split('/assets/css/app.css')[0] : '';
  var paketSel = document.getElementById('f-paket_id');
  var otomatis = String(input.value || '');

  function berikut() {
    var paketId = paketSel ? paketSel.value : '';
    var url = base + '/admin/api/kode-unik' + (paketId ? '?paket_id=' + encodeURIComponent(paketId) : '');
    return fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (data) { return data && data.ok ? data : null; })
      .catch(function () { return null; });
  }

  /** Perbarui semua petunjuk “nomor berikutnya” + daftar nomor terpakai paket. */
  function perbaruiPetunjuk(data) {
    if (!data) return;
    var berikut = document.querySelectorAll('[data-kode-unik-berikut]');
    for (var i = 0; i < berikut.length; i++) berikut[i].textContent = data.kode;
  }

  var tombol = document.getElementById('btn-kode-unik-berikut');
  if (tombol) {
    tombol.addEventListener('click', function () {
      var awal = tombol.innerHTML;
      tombol.disabled = true;
      berikut().then(function (data) {
        tombol.disabled = false;
        tombol.innerHTML = awal;
        if (data && data.kode != null) {
          input.value = data.kode;
          otomatis = String(data.kode);
          input.dispatchEvent(new Event('input'));
          perbaruiPetunjuk(data);
        }
      });
    });
  }

  /* Paket diganti → nomor menyesuaikan paket barunya (nomor ketikan admin tetap). */
  if (paketSel) {
    paketSel.addEventListener('change', function () {
      if (!paketSel.value) {
        // Paket dikosongkan → jangan menebak nomor paket lain.
        if (!input.value || input.value === otomatis) { input.value = ''; otomatis = ''; }
        return;
      }
      var nilai = String(input.value || '').trim();
      if (nilai && nilai !== '0' && nilai !== otomatis) return;
      berikut().then(function (data) {
        if (!data || data.kode == null) return;
        input.value = data.kode;
        otomatis = String(data.kode);
        perbaruiPetunjuk(data);
      });
    });
  }

  /* Ketikan admin sendiri → jangan ditimpa lagi. */
  input.addEventListener('input', function () {
    var nilai = String(input.value || '').trim();
    if (nilai === '0') otomatis = '0';
    else if (nilai !== otomatis) otomatis = '';
  });
})();

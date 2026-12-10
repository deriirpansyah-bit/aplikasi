/* Dashboard Monitoring Pelanggan & Topologi — pembaruan realtime.
 *
 * Halaman sudah dirender server (bekerja tanpa JS). Skrip ini hanya:
 *   1. mengambil ringkasan terbaru dari `/admin/api/monitoring-topologi`,
 *   2. memperbarui angka kartu + simbol titik + titik tabel pelanggan,
 *   3. menampilkan penanda “diperbarui …” dan jumlah merah,
 *   4. menyegarkan seluruh halaman bila jumlah entitas merah BERUBAH
 *      (supaya tabel detail ikut akurat) — tanpa mengganggu pilihan interval.
 *
 * Tidak pernah memanggil router; semua data berasal dari hasil pemeriksaan
 * penjadwal. Kegagalan jaringan hanya menampilkan status “gagal memperbarui”.
 */
(function () {
  'use strict';

  var KUNCI = 'bn-mon-topo-interval';
  var pilih = document.getElementById('mon-interval');
  var status = document.getElementById('mon-live');
  var base = (function () {
    var l = document.querySelector('link[rel="stylesheet"][href*="/assets/css/"]');
    return l ? l.getAttribute('href').replace(/\/assets\/css\/.*$/, '') : '';
  })();

  var timer = null;
  var jumlahTerakhir = null;
  var sedang = false;

  function teks(el, v) { if (el) el.textContent = v; }

  function setelLive(ok, pesan) {
    if (!status) return;
    status.innerHTML = '<span class="mon-dot ' + (ok ? 'hijau' : 'merah') + '"></span><span>' +
      String(pesan).replace(/[<>&]/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]; }) + '</span>';
  }

  function perbaruiKartu(j) {
    var peta = {
      'Pelanggan': j.jumlah.pelanggan, 'ODP': j.jumlah.odp, 'ODC': j.jumlah.odc,
      'FIDER': j.jumlah.fider, 'OLT': j.jumlah.olt, 'Router': j.jumlah.router
    };
    Object.keys(peta).forEach(function (label) {
      var n = Number(peta[label]) || 0;
      var angka = document.querySelector('[data-mon-count="' + label + '"]');
      if (angka) angka.textContent = n.toLocaleString('id-ID');
      var titik = document.querySelector('[data-mon-dot="' + label + '"]');
      if (titik) { titik.classList.toggle('merah', n > 0); titik.classList.toggle('hijau', n === 0); }
      var kartu = angka ? angka.closest('.mon-card') : null;
      if (kartu) kartu.classList.toggle('merah', n > 0);
    });
  }

  function perbaruiTitikPelanggan(j) {
    /* Titik per baris pelanggan: cocokkan lewat tautan detail layanan. */
    var peta = {};
    (j.pelanggan || []).forEach(function (e) { peta['/admin/layanan/' + e.id] = e; });
    document.querySelectorAll('#tabel-pelanggan tbody tr').forEach(function (tr) {
      var a = tr.querySelector('a[href*="/admin/layanan/"]');
      if (!a) return;
      var jalur = a.getAttribute('href').replace(base, '');
      var e = peta[jalur];
      if (e) tr.classList.add('mon-baru');
    });
  }

  function ambil() {
    if (sedang) return;
    sedang = true;
    fetch(base + '/admin/api/monitoring-topologi', {
      headers: { 'X-Requested-With': 'fetch', Accept: 'application/json' },
      credentials: 'same-origin'
    })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.message) || 'respons tidak dikenal');
        perbaruiKartu(j);
        perbaruiTitikPelanggan(j);
        teks(document.getElementById('mon-terakhir'), j.terakhir ? 'diperbarui ' + j.jam + ' ' + j.zona : 'belum pernah');
        var total = Number(j.jumlah.total) || 0;
        setelLive(true, j.jam + ' ' + j.zona + ' · ' + total + ' entitas merah');
        /* Jumlah merah berubah → muat ulang halaman agar tabel detail akurat. */
        if (jumlahTerakhir !== null && total !== jumlahTerakhir) {
          setTimeout(function () { window.location.reload(); }, 600);
        }
        jumlahTerakhir = total;
      })
      .catch(function (e) {
        setelLive(false, 'gagal memperbarui: ' + e.message);
      })
      .then(function () { sedang = false; });
  }

  function jadwalkan(detik) {
    if (timer) { clearInterval(timer); timer = null; }
    if (!detik) return;
    timer = setInterval(ambil, Math.max(5, detik) * 1000);
  }

  if (pilih) {
    var tersimpan = null;
    try { tersimpan = localStorage.getItem(KUNCI); } catch (e) { tersimpan = null; }
    if (tersimpan !== null && pilih.querySelector('option[value="' + tersimpan + '"]')) pilih.value = tersimpan;
    jadwalkan(Number(pilih.value) || 0);
    pilih.addEventListener('change', function () {
      try { localStorage.setItem(KUNCI, pilih.value); } catch (e) { /* diblokir */ }
      jadwalkan(Number(pilih.value) || 0);
      if (!Number(pilih.value)) setelLive(true, 'auto-refresh dimatikan');
      else ambil();
    });
  }

  /* Muat sekali di awal supaya angka langsung segar, dan hentikan polling saat
     tab disembunyikan (hemat koneksi & tidak membanjiri server). */
  ambil();
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) jadwalkan(0);
    else jadwalkan(Number(pilih && pilih.value) || 0);
  });
})();

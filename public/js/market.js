/* Website publik — interaksi ringan.
 *
 *   1. Banner besar: slide otomatis, tombol ← →, titik navigasi, swipe.
 *   2. Baris ikon layanan: geser horizontal di layar kecil.
 *   3. Tab kategori paket + sub-tab (filter kecepatan) tanpa memuat ulang.
 *   4. Tombol panah pada daftar kartu paket (bila kartu melebihi layar).
 *   5. Dropdown menu header (klik & Esc) + menu mobile (burger).
 *   6. Pilihan kota: menuju halaman cakupan dengan penanda kota.
 *
 * Tanpa JavaScript halaman tetap terbuka: banner pertama tampil, tab pertama
 * aktif, dan semua paket sudah dirender server.
 */
(function () {
  'use strict';

  /* --------------------------------------------------------- banner besar */
  function siapkanBanner() {
    var wrap = document.querySelector('[data-mk-slider]');
    if (!wrap) return;
    var slides = Array.prototype.slice.call(wrap.querySelectorAll('[data-mk-slide]'));
    var dots = Array.prototype.slice.call(wrap.querySelectorAll('[data-mk-slide-to]'));
    if (slides.length < 1) return;
    var index = 0;
    var jeda = Math.max(1500, Number(wrap.getAttribute('data-interval')) || 6000);
    var timer = null;

    function tampil(i) {
      if (!slides.length) return;
      index = (i + slides.length) % slides.length;
      slides.forEach(function (s, n) {
        var aktif = n === index;
        s.classList.toggle('is-active', aktif);
        s.setAttribute('aria-hidden', aktif ? 'false' : 'true');
      });
      dots.forEach(function (d, n) { d.classList.toggle('active', n === index); });
    }

    function mulai() {
      if (slides.length < 2) return;
      henti();
      timer = setInterval(function () { tampil(index + 1); }, jeda);
    }
    function henti() { if (timer) { clearInterval(timer); timer = null; } }

    Array.prototype.forEach.call(wrap.querySelectorAll('[data-mk-slide-nav]'), function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        tampil(index + Number(btn.getAttribute('data-mk-slide-nav')));
        mulai();
      });
    });
    dots.forEach(function (d) {
      d.addEventListener('click', function () {
        tampil(Number(d.getAttribute('data-mk-slide-to')));
        mulai();
      });
    });

    /* Swipe (sentuh) sederhana. */
    var mulaiX = null;
    wrap.addEventListener('touchstart', function (e) { mulaiX = e.touches[0].clientX; }, { passive: true });
    wrap.addEventListener('touchend', function (e) {
      if (mulaiX === null) return;
      var geser = e.changedTouches[0].clientX - mulaiX;
      if (Math.abs(geser) > 45) tampil(index + (geser < 0 ? 1 : -1));
      mulaiX = null;
    });

    wrap.addEventListener('mouseenter', henti);
    wrap.addEventListener('mouseleave', mulai);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) henti(); else mulai();
    });
    mulai();
  }

  /* ---------------------------------------- panah daftar kartu (overflow) */
  var gridPerbarui = [];
  function siapkanGrid() {
    Array.prototype.forEach.call(document.querySelectorAll('.mk-grid-wrap'), function (wadah) {
      var grid = wadah.querySelector('.mk-paket-grid');
      var tombol = wadah.querySelector('[data-mk-grid-nav]');
      if (!grid || !tombol) return;
      function perlu() { return grid.scrollWidth - grid.clientWidth > 24; }
      function perbarui() {
        tombol.style.display = perlu() ? 'inline-flex' : 'none';
        tombol.style.visibility = 'visible';
      }
      grid.classList.add('mk-grid-bisa-geser');
      tombol.addEventListener('click', function () {
        grid.scrollBy({ left: Math.max(240, grid.clientWidth * 0.8), behavior: 'smooth' });
      });
      perbarui();
      gridPerbarui.push(perbarui);
      window.addEventListener('resize', perbarui);
    });
  }
  /** Hitung ulang visibilitas tombol panah (dipanggil setelah filter/tab). */
  function segarkanPanah() {
    gridPerbarui.forEach(function (f) { try { f(); } catch (e) { /* abaikan */ } });
  }

  /* ---------------------------------------------------------- tab paket */
  var tombolTab = Array.prototype.slice.call(document.querySelectorAll('[data-mk-tab]'));
  var panel = Array.prototype.slice.call(document.querySelectorAll('[data-mk-panel]'));

  function bukaTab(id) {
    tombolTab.forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-mk-tab') === String(id)); });
    panel.forEach(function (p) { p.classList.toggle('active', p.getAttribute('data-mk-panel') === String(id)); });
    segarkanPanah();
  }
  tombolTab.forEach(function (b) {
    b.addEventListener('click', function () { bukaTab(b.getAttribute('data-mk-tab')); });
  });

  /* -------------------------------------------------------- sub-tab filter */
  /** Saring kartu paket dalam satu grid sesuai nilai sub-tab (JSON {min,max,q}). */
  function saringGrid(grid, nilai) {
    if (!grid) return;
    var kartu = Array.prototype.slice.call(grid.querySelectorAll('.mk-paket'));
    var opsi = {};
    try { opsi = nilai ? JSON.parse(nilai) : {}; } catch (e) { opsi = {}; }
    var min = Number(opsi.min) || 0;
    var max = Number(opsi.max) || 0;
    var q = String(opsi.q || '').toLowerCase();

    kartu.forEach(function (el) {
      var speed = Number(el.getAttribute('data-mk-speed')) || 0;
      var teks = String(el.getAttribute('data-mk-teks') || '').toLowerCase();
      var tampil = (!min || speed >= min) && (!max || speed <= max) && (!q || teks.indexOf(q) >= 0);
      el.hidden = !tampil;
    });
    /* Bila filter tidak menghasilkan apa pun, tampilkan pesan (bukan kosong). */
    var pesan = grid.querySelector('.mk-kosong-filter');
    var ada = kartu.some(function (el) { return !el.hidden; });
    if (!ada && !pesan) {
      var p = document.createElement('p');
      p.className = 'mk-kosong mk-kosong-filter';
      p.textContent = 'Belum ada paket pada kategori ini.';
      grid.appendChild(p);
    } else if (pesan && ada) {
      pesan.remove();
    }
    grid.scrollLeft = 0;
    segarkanPanah();
  }

  /* Terapkan filter awal (sub-tab pertama) — server mengirim SEMUA kartu paket
     supaya sub-tab lain tetap bisa menampilkan paketnya. */
  Array.prototype.forEach.call(document.querySelectorAll('[data-mk-grid][data-mk-filter-awal]'), function (grid) {
    saringGrid(grid, grid.getAttribute('data-mk-filter-awal'));
  });

  Array.prototype.slice.call(document.querySelectorAll('[data-mk-subtab]')).forEach(function (btn) {
    btn.addEventListener('click', function () {
      var panelAktif = btn.closest('[data-mk-panel]');
      if (!panelAktif) return;
      panelAktif.querySelectorAll('[data-mk-subtab]').forEach(function (x) { x.classList.remove('active'); });
      btn.classList.add('active');
      saringGrid(panelAktif.querySelector('[data-mk-grid]'), btn.getAttribute('data-mk-filter') || '');
    });
  });

  /* ----------------------------------------------------- dropdown menu */
  document.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('[data-mk-drop]') : null;
    if (btn) {
      var wrap = btn.closest('.mk-navdrop');
      var bukaSekarang = !wrap.classList.contains('buka');
      document.querySelectorAll('.mk-navdrop.buka').forEach(function (w) { w.classList.remove('buka'); });
      if (bukaSekarang) wrap.classList.add('buka');
      btn.setAttribute('aria-expanded', bukaSekarang ? 'true' : 'false');
      return;
    }
    if (!e.target.closest || !e.target.closest('.mk-navdrop')) {
      document.querySelectorAll('.mk-navdrop.buka').forEach(function (w) { w.classList.remove('buka'); });
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      document.querySelectorAll('.mk-navdrop.buka').forEach(function (w) { w.classList.remove('buka'); });
    }
  });

  /* ------------------------------------------------------- menu mobile */
  var burger = document.querySelector('[data-mk-burger]');
  var mobile = document.querySelector('[data-mk-mobile]');
  if (burger && mobile) {
    burger.addEventListener('click', function () {
      mobile.hidden = !mobile.hidden;
      mobile.classList.toggle('buka', !mobile.hidden);
    });
  }

  /* --------------------------------------------------------- pilih kota */
  var pilihKota = document.querySelector('[data-mk-kota]');
  if (pilihKota) {
    pilihKota.addEventListener('change', function () {
      var v = pilihKota.value;
      if (!v) return;
      var prefiks = (document.querySelector('link[rel="stylesheet"][href*="/assets/css/"]') || {}).getAttribute
        ? document.querySelector('link[rel="stylesheet"][href*="/assets/css/"]').getAttribute('href').replace(/\/assets\/css\/.*$/, '')
        : '';
      window.location.href = prefiks + '/cakupan?q=' + encodeURIComponent(v);
    });
  }

  /* ------------------------------------------------------- jalankan semua */
  siapkanBanner();
  siapkanGrid();
})();

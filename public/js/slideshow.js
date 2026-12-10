/* BillingNet — slide show gambar di beranda.
   Navigasi: tombol prev/next, titik indikator, panah keyboard, swipe.
   Autoplay mengikuti data-slide-interval (detik) dan berhenti saat kursor di
   atas slide atau tab tidak aktif — hemat kuota & tidak mengagetkan pembaca. */
(function () {
  'use strict';
  var root = document.querySelector('.site-slides');
  if (!root) return;
  var view = root.querySelector('[data-slide-view]');
  if (!view) return;
  var slides = Array.prototype.slice.call(view.querySelectorAll('[data-slide]'));
  if (slides.length === 0) return;

  var dots = Array.prototype.slice.call(view.querySelectorAll('[data-slide-to]'));
  var jeda = Number(root.getAttribute('data-slide-interval')) || 5000;
  var sekarang = 0;
  var timer = null;
  var berhenti = false;

  function tampil(i) {
    sekarang = (i + slides.length) % slides.length;
    slides.forEach(function (el, n) {
      var aktif = n === sekarang;
      el.classList.toggle('is-active', aktif);
      el.setAttribute('aria-hidden', aktif ? 'false' : 'true');
    });
    dots.forEach(function (d, n) { d.classList.toggle('active', n === sekarang); });
  }

  function jalan() {
    if (slides.length < 2 || berhenti) return;
    henti();
    timer = setInterval(function () {
      if (document.hidden || berhenti) return;
      tampil(sekarang + 1);
    }, Math.max(2000, jeda));
  }

  function henti() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  view.querySelectorAll('[data-slide-nav]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      tampil(sekarang + Number(btn.getAttribute('data-slide-nav')));
      jalan();
    });
  });
  dots.forEach(function (d, n) {
    d.addEventListener('click', function () {
      tampil(n);
      jalan();
    });
  });

  root.addEventListener('mouseenter', function () { berhenti = true; henti(); });
  root.addEventListener('mouseleave', function () { berhenti = false; jalan(); });
  root.addEventListener('focusin', function () { berhenti = true; henti(); });
  root.addEventListener('focusout', function () { berhenti = false; jalan(); });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) jalan();
  });

  root.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight') { tampil(sekarang + 1); jalan(); }
    if (e.key === 'ArrowLeft') { tampil(sekarang - 1); jalan(); }
  });

  // swipe (sentuh / trackpad)
  var mulaiX = null;
  var mulaiY = null;
  view.addEventListener('pointerdown', function (e) { mulaiX = e.clientX; mulaiY = e.clientY; });
  view.addEventListener('pointerup', function (e) {
    if (mulaiX == null) return;
    var dx = e.clientX - mulaiX;
    var dy = e.clientY - mulaiY;
    mulaiX = null; mulaiY = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
      tampil(sekarang + (dx < 0 ? 1 : -1));
      jalan();
    }
  });

  var kurangiGerak = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  tampil(0);
  if (!kurangiGerak) jalan();
})();

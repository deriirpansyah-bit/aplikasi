/* BillingNet — Setting → Desain Website: pratinjau langsung + unggah gambar */
(function () {
  'use strict';

  var form = document.getElementById('form-desain');
  if (!form) return;

  var base = '';
  var css = document.querySelector('link[href*="/assets/css/app.css"]');
  if (css) base = String(css.getAttribute('href')).split('/assets/css/app.css')[0];

  /* ---------------------------------------------------- pratinjau langsung */
  function ikat(nama, target, ke) {
    var el = form.querySelector('[name="' + nama + '"]');
    var out = document.getElementById(target);
    if (!el || !out) return;
    el.addEventListener('input', function () {
      var v = el.value.trim();
      out.textContent = v || ke;
    });
    el.addEventListener('change', function () { el.dispatchEvent(new Event('input')); });
  }
  ikat('hero_kicker', 'pv-kicker', '');
  ikat('hero_judul', 'pv-judul', 'JUDUL WEBSITE');
  ikat('hero_sub', 'pv-sub', '');
  ikat('hero_cta_teks', 'pv-cta', 'Tombol utama');
  ikat('hero_cta2_teks', 'pv-cta2', 'Tombol kedua');

  var latar = form.querySelector('[name="hero_latar"]');
  var pvImg = document.querySelector('.desain-preview-img');
  if (latar && pvImg) {
    latar.addEventListener('input', function () {
      var v = latar.value.trim();
      pvImg.style.backgroundImage = "url('" + (v || '/assets/hero-default.svg') + "')";
    });
  }

})();

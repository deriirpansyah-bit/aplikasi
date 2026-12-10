/* BillingNet — halaman Promo:
 *   1) pratinjau harga (normal → promo → kembali normal) saat mengisi form;
 *   2) tombol “Terapkan” per baris promo mengisi form penerapan;
 *   3) layanan & promo saling menyesuaikan paket (promo khusus paket hanya untuk
 *      layanan dengan paket itu).
 */
(function () {
  'use strict';

  function rp(n) {
    return 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');
  }

  /* ------------------------------------------------ pratinjau harga */
  var fPaket = document.getElementById('f-paket_id');
  var fHarga = document.getElementById('f-harga_promo');
  var fTotal = document.getElementById('f-harga_total');
  var fDurasi = document.getElementById('f-durasi_bulan');
  var fJenis = document.getElementById('f-jenis');
  var paket = (window.PROMO_PAKET || []);

  function bayarLangsung() {
    var j = fJenis ? String(fJenis.value) : 'diskon';
    return j === 'tahunan' || j === 'bulanan';
  }

  /** Sesuaikan field yang relevan dengan jenis promo + kunci durasi tahunan. */
  function aturJenis() {
    var j = fJenis ? String(fJenis.value) : 'diskon';
    var langsung = bayarLangsung();
    /* Paket Tahunan selalu 12 bulan (dikunci). */
    if (fDurasi) {
      if (j === 'tahunan') { fDurasi.value = 12; fDurasi.readOnly = true; }
      else { fDurasi.readOnly = false; }
    }
    /* Field yang tidak dipakai disembunyikan agar admin tidak salah isi. */
    var wrapBulanan = fHarga ? fHarga.closest('.fld') : null;
    var wrapTotal = fTotal ? fTotal.closest('.fld') : null;
    if (wrapBulanan) wrapBulanan.hidden = langsung;
    if (wrapTotal) wrapTotal.hidden = !langsung;
  }

  function hargaPaket(id) {
    var p = paket.filter(function (x) { return String(x.id) === String(id); })[0];
    return p ? Number(p.harga) || 0 : 0;
  }

  function pratinjau() {
    var box = document.getElementById('pratinjau-promo');
    if (!box) return;
    var normal = hargaPaket(fPaket && fPaket.value);
    var durasi = Number(fDurasi && fDurasi.value) || 0;
    var langsung = bayarLangsung();
    var total = Number(fTotal && fTotal.value) || 0;
    var promoHarga = langsung
      ? (durasi ? Math.floor(total / durasi) : 0)
      : (Number(fHarga && fHarga.value) || 0);
    var el = function (k) { return box.querySelector('[data-preview="' + k + '"]'); };

    if (fHarga) fHarga.style.borderColor = (!langsung && normal && promoHarga >= normal) ? 'var(--danger)' : '';
    if (fTotal) fTotal.style.borderColor = (langsung && normal && durasi && total && total >= normal * durasi) ? 'var(--danger)' : '';

    if (el('normal')) {
      el('normal').textContent = normal ? rp(normal) + ' / bulan' : '— pilih paket —';
    }
    if (el('promo')) {
      el('promo').textContent = promoHarga
        ? rp(promoHarga) + ' / bulan selama ' + durasi + ' bulan' + (langsung ? ' (LUNAS di muka)' : '')
        : '—';
    }
    if (el('total')) {
      if (langsung) {
        el('total').textContent = total
          ? rp(total) + ' dibayar sekali untuk ' + durasi + ' bulan'
          : '— isi total harga paket —';
      } else {
        el('total').textContent = (promoHarga && durasi) ? rp(promoHarga * durasi) + ' selama ' + durasi + ' bulan' : '—';
      }
    }
    if (el('hemat')) {
      var hem = (normal && durasi && promoHarga) ? (normal * durasi) - (promoHarga * durasi) : 0;
      el('hemat').textContent = hem > 0 ? rp(hem) + ' dari ' + durasi + ' bulan' : '—';
    }
    if (el('kembali')) {
      el('kembali').textContent = normal
        ? 'kembali ' + rp(normal) + ' / bulan setelah ' + durasi + ' bulan'
        : 'kembali ke harga normal setelah ' + durasi + ' bulan';
    }
  }
  function ubah() { aturJenis(); pratinjau(); }
  if (fPaket) fPaket.addEventListener('change', pratinjau);
  if (fHarga) fHarga.addEventListener('input', pratinjau);
  if (fTotal) fTotal.addEventListener('input', pratinjau);
  if (fDurasi) fDurasi.addEventListener('input', pratinjau);
  if (fJenis) fJenis.addEventListener('change', ubah);
  ubah();

  /* ------------------------------------ filter promo ↔ paket layanan */
  var selLayanan = document.getElementById('f-terap-layanan');
  var selPromo = document.getElementById('f-terap-promo');
  function saringPromo() {
    if (!selLayanan || !selPromo) return;
    var opt = selLayanan.options[selLayanan.selectedIndex];
    var paketId = opt ? String(opt.getAttribute('data-paket') || '') : '';
    Array.prototype.slice.call(selPromo.options).forEach(function (o) {
      if (!o.value) return;
      var p = String(o.getAttribute('data-paket') || '');
      var cocok = !p || !paketId || p === paketId;
      o.hidden = !cocok;
      o.disabled = !cocok;
    });
    if (selPromo.selectedOptions.length && selPromo.selectedOptions[0].disabled) selPromo.value = '';
  }
  if (selLayanan) selLayanan.addEventListener('change', saringPromo);
  saringPromo();

  /* ------------------------------- tombol “Terapkan” per baris promo */
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-promo-terapkan]') : null;
    if (!btn) return;
    e.preventDefault();
    var id = btn.getAttribute('data-promo-terapkan');
    if (selPromo) {
      selPromo.value = id;
      saringPromo();
      selPromo.value = id;
    }
    if (selLayanan) selLayanan.focus();
    var box = document.getElementById('terapkan-promo');
    if (box && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (selLayanan && window.toast) {
      window.toast('Promo “' + (btn.getAttribute('data-promo-nama') || '') + '” dipilih — pilih layanan & tanggal mulai.');
    }
  });
})();

/* BillingNet — Integrasi Mutasi Bank: modal Pengaturan Integrasi (Moota / webhook bank).
 *
 * Satu modal dipakai untuk Tambah dan Edit. Data baris ada di window.MUTASI_DAFTAR
 * (tanpa token: token tidak pernah dikirim ke browser), template bawaan di
 * window.MUTASI_TEXT_DEFAULT. Pratinjau "Sample Text" ikut berubah saat mengetik.
 */
(function () {
  'use strict';

  /* Salin URL webhook — didaftarkan SEBELUM guard modal karena halaman Profil
     tidak punya #modal-mutasi. Kalau diletakkan setelah `if (!modal) return`,
     tombol Salin di halaman Profil tidak berfungsi sama sekali. */
  document.addEventListener('click', function (e) {
    var salin = e.target.closest('[data-salin-wh]');
    if (salin) {
      e.preventDefault();
      var teks = salin.getAttribute('data-salin-wh') || '';
      var asli = salin.innerHTML;
      var selesai = function (ok) {
        salin.innerHTML = ok ? 'Tersalin!' : 'Gagal';
        setTimeout(function () { salin.innerHTML = asli; }, 1500);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(teks).then(function () { selesai(true); }, function () { selesai(false); });
      } else {
        try {
          var t = document.createElement('textarea');
          t.value = teks; document.body.appendChild(t); t.select();
          document.execCommand('copy'); document.body.removeChild(t);
          selesai(true);
        } catch (err) { selesai(false); }
      }
      return;
    }
  });

  var modal = document.getElementById('modal-mutasi');
  if (!modal) return;
  var form = modal.querySelector('form');
  var daftar = Array.isArray(window.MUTASI_DAFTAR) ? window.MUTASI_DAFTAR : [];
  var TEKS_DEFAULT = window.MUTASI_TEXT_DEFAULT || { masuk: '', keluar: '' };

  // Katalog vendor dari server (window.MUTASI_VENDOR): nama, host, api, catatan.
  var VENDOR = window.MUTASI_VENDOR || {};
  function infoVendor(k) {
    return VENDOR[k] || { nama: k, host: '', api: '', catatan: '' };
  }
  function labelVendor(k) {
    var v = infoVendor(k);
    return v.host ? v.nama + ' — ' + v.host : v.nama;
  }

  /* Nilai contoh untuk pratinjau sample text (sama dengan server). */
  var CONTOH = {
    norek: '1234567890', nominal: '150000', remark: 'TRANSFER BCA 150000',
    saldo: '1250000', date: new Date().toISOString().slice(0, 10), mutasi_id: 'Mt-0001'
  };

  function buka(d) {
    if (!d) return;
    if (d.showModal) { try { d.showModal(); return; } catch (e) { /* fallback */ } }
    d.setAttribute('open', '');
  }
  function tutup(d) {
    if (!d) return;
    if (d.close) { try { d.close(); return; } catch (e) { /* fallback */ } }
    d.removeAttribute('open');
  }

  function el(nama) { return form.querySelector('[name="' + nama + '"]'); }
  function set(nama, nilai) { var f = el(nama); if (f) f.value = nilai == null ? '' : String(nilai); }
  function get(nama) { var f = el(nama); return f ? f.value : ''; }

  function render(teks, ctx) {
    var out = String(teks == null ? '' : teks);
    Object.keys(ctx).forEach(function (k) {
      out = out.split('{' + k + '}').join(ctx[k] == null ? '' : String(ctx[k]));
    });
    return out;
  }

  function pratinjau() {
    var masuk = document.getElementById('sample-masuk');
    var keluar = document.getElementById('sample-keluar');
    if (masuk) masuk.textContent = render(get('text_masuk') || TEKS_DEFAULT.masuk, CONTOH);
    if (keluar) keluar.textContent = render(get('text_keluar') || TEKS_DEFAULT.keluar, CONTOH);
  }

  /**
   * Sesuaikan seluruh bagian modal dengan vendor yang dipilih:
   * chip & judul, Base URL API, panduan langkah, dan catatan vendor.
   */
  function aturVendor(urlWebhook) {
    var v = get('vendor') || 'moota';
    var info = infoVendor(v);
    var chip = modal.querySelector('[data-vendor-chip]');
    if (chip) chip.textContent = labelVendor(v);
    var judul = document.getElementById('judul-modal-mutasi');
    if (judul) judul.textContent = 'Pengaturan Integrasi - ' + info.nama;

    // Base URL: ikuti default vendor (kecuali admin sudah mengubahnya manual).
    var base = el('base_url');
    if (base) {
      var apiLama = base.getAttribute('data-api-lama') || '';
      if (!base.value.trim() || base.value.trim() === apiLama) {
        base.value = info.api || '';
      }
      base.setAttribute('data-api-lama', info.api || '');
    }

    // Judul & langkah panduan per vendor.
    var h = modal.querySelector('[data-help-judul]');
    if (h) h.textContent = 'Cara Integrasi ' + info.nama;
    Array.prototype.forEach.call(modal.querySelectorAll('[data-help]'), function (ol) {
      if (ol.getAttribute('data-help') === v) ol.removeAttribute('hidden');
      else ol.setAttribute('hidden', '');
    });
    var catatan = modal.querySelector('[data-help-catatan] span');
    if (catatan) catatan.textContent = info.catatan || '';

    var url = modal.querySelector('.mutasi-url');
    if (url && urlWebhook) url.textContent = urlWebhook;
  }

  /** Isi form untuk integrasi baru. */
  function modeBaru() {
    form.reset();
    set('id', '');
    set('vendor', 'moota');
    set('nama', infoVendor('moota').nama || 'Moota');
    set('status', '1');
    set('token', '');
    set('webhook_secret', '');
    set('kirim_wa', '0');
    set('no_wa', '');
    set('auto_status', '1');
    set('batasi_ip', '0');
    set('whitelist_ip', '');
    set('text_masuk', TEKS_DEFAULT.masuk);
    set('text_keluar', TEKS_DEFAULT.keluar);
    aturVendor('');
    pratinjau();
    buka(modal);
  }

  /** Isi form dari baris terpilih (token tidak pernah dikirim ke browser). */
  function modeEdit(id) {
    var a = daftar.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!a) return;
    form.reset();
    set('id', a.id);
    set('vendor', a.vendor);
    set('nama', a.nama);
    set('status', String(a.status));
    set('token', '');
    set('webhook_secret', '');
    set('base_url', a.base_url || '');
    set('kirim_wa', String(a.kirim_wa));
    set('no_wa', a.no_wa);
    set('auto_status', String(a.auto_status));
    set('batasi_ip', String(a.batasi_ip));
    set('whitelist_ip', a.whitelist_ip);
    set('text_masuk', a.text_masuk);
    set('text_keluar', a.text_keluar);
    aturVendor(a.webhook_url);
    pratinjau();
    buka(modal);
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest('#btn-mutasi-baru')) { e.preventDefault(); modeBaru(); return; }
    var edit = e.target.closest('[data-edit-mutasi]');
    if (edit) { e.preventDefault(); modeEdit(edit.getAttribute('data-edit-mutasi')); return; }
    var close = e.target.closest('[data-close-modal]');
    if (close) { tutup(close.closest('dialog')); return; }
    if (e.target.closest('[data-reset-modal]')) {
      var id = get('id');
      if (id) modeEdit(id); else modeBaru();
    }
  });

  form.addEventListener('input', function (e) {
    if (e.target.name === 'text_masuk' || e.target.name === 'text_keluar') pratinjau();
  });
  form.addEventListener('change', function (e) {
    if (e.target.name === 'vendor') aturVendor('');
  });

  /* klik di luar kotak dialog = tutup */
  modal.addEventListener('click', function (e) {
    if (e.target === modal) tutup(modal);
  });

  /* buka langsung lewat URL (?baru=1 / ?edit=<id>) */
  var q = new URLSearchParams(window.location.search);
  if (q.has('edit')) modeEdit(q.get('edit'));
  else if (q.has('baru')) modeBaru();
})();

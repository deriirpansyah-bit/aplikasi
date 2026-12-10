/* BillingNet — Payment Gateway: modal Tambah/Edit gateway, info callback,
 * salin kode referral, tampilkan/sembunyikan API key.
 *
 * Data baris ada di window.PG_DAFTAR (tanpa kredensial: api_key/private_key/
 * callback_token tidak pernah dikirim ke browser), metadata vendor di
 * window.PG_VENDOR, dan daftar tipe penggunaan di window.PG_TIPE.
 */
(function () {
  'use strict';

  var modal = document.getElementById('modal-gateway');
  var modalCb = document.getElementById('modal-callback');
  if (!modal) return;
  var form = modal.querySelector('form');
  var daftar = Array.isArray(window.PG_DAFTAR) ? window.PG_DAFTAR : [];
  var VENDOR = window.PG_VENDOR || {};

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
  /** Semua elemen dalam satu NodeList menjadi array (NodeList.forEach aman, tapi
   *  kita normalisasi supaya perilakunya sama di semua browser). */
  function semua(root, sel) { return Array.prototype.slice.call(root.querySelectorAll(sel)); }
  function el(n) { return form.querySelector('[name="' + n + '"]'); }
  function set(n, v) { var f = el(n); if (f) f.value = v == null ? '' : String(v); }
  function get(n) { var f = el(n); return f ? f.value : ''; }

  /* Tampilkan hanya field yang relevan untuk vendor terpilih. */
  function aturVendor() {
    var v = get('vendor') || 'xendit';
    semua(form, '[data-untuk]').forEach(function (box) {
      var daftarVendor = String(box.getAttribute('data-untuk')).split(/\s+/);
      box.style.display = daftarVendor.indexOf(v) >= 0 ? '' : 'none';
    });
    var meta = VENDOR[v] || {};
    var judul = modal.querySelector('[data-pg-info-judul]');
    var isi = modal.querySelector('[data-pg-info-isi]');
    if (judul) judul.textContent = meta.nama || v;
    if (isi) isi.textContent = meta.catatan || '';
    var hint = modal.querySelector('[data-pg-kredensial-hint]');
    if (hint) hint.textContent = meta.kredensial || '';
    /* Label field mengikuti vendor: Winpay menyebut “Client ID (X-PARTNER-ID)”
       dan “RSA Private Key merchant”. */
    var apiLabel = modal.querySelector('[data-pg-api-label]');
    if (apiLabel) apiLabel.textContent = v === 'winpay' ? '— Client ID (X-PARTNER-ID)'
      : (v === 'midtrans' ? '— Server Key' : (v === 'tripay' ? '— API Key' : ''));
    var privLabel = modal.querySelector('[data-pg-priv-label]');
    if (privLabel) privLabel.textContent = v === 'winpay' ? '— RSA Private Key merchant (PEM / base64)'
      : (v === 'bniva' ? '— Client Secret' : '');
    var judulModal = document.getElementById('judul-modal-gateway');
    var id = get('id');
    if (judulModal) judulModal.textContent = (id ? 'Edit Payment Gateway - ' : 'Tambah Payment Gateway - ') + (meta.nama || v);
  }

  function aturTipe(terpilih) {
    var pilih = Array.isArray(terpilih) ? terpilih : ['tagihan'];
    semua(form, '[name="tipe"]').forEach(function (cb) {
      cb.checked = pilih.indexOf(cb.value) >= 0;
    });
  }

  /** Isi textarea “RSA Public Key merchant” (hanya tampilan, tidak dikirim server). */
  function isiPublicMerchant(teks) {
    var ta = document.getElementById('f-public_merchant');
    if (ta) ta.value = teks || '';
  }

  function modeBaru() {
    form.reset();
    set('id', '');
    set('vendor', 'xendit');
    set('mode', 'production');
    set('bank', '');
    set('merchant_code', '');
    set('api_key', '');
    set('private_key', '');
    set('callback_token', '');
    set('biaya_admin', '5000');
    set('expired_hari', '1');
    set('status', '1');
    set('callback_url', '');
    set('keterangan', '');
    isiPublicMerchant('');
    aturTipe(['tagihan']);
    // Vendor tidak bisa diubah pada gateway yang sudah ada; untuk baru boleh.
    var sel = el('vendor');
    if (sel) sel.disabled = false;
    aturVendor();
    buka(modal);
  }

  function modeEdit(id) {
    var g = daftar.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!g) return;
    form.reset();
    set('id', g.id);
    set('vendor', g.vendor);
    set('mode', g.mode || 'production');
    set('bank', g.bank);
    set('merchant_code', g.merchant_code);
    set('api_key', '');
    set('private_key', '');
    set('callback_token', '');
    set('biaya_admin', g.biaya_admin);
    set('expired_hari', g.expired_hari);
    set('status', String(g.status));
    set('callback_url', g.callback_url);
    set('keterangan', g.keterangan);
    isiPublicMerchant(g.public_key_merchant || '');
    aturTipe(g.tipe);
    var sel = el('vendor');
    if (sel) sel.disabled = true;
    aturVendor();
    buka(modal);
  }

  /* ------------------------------------------------ salin / info callback */

  function salin(teks, tombol) {
    var asli = tombol ? tombol.innerHTML : '';
    var selesai = function (ok) {
      if (!tombol) return;
      tombol.innerHTML = ok ? tombol.innerHTML.replace(/Salin Referral Xendit|Salin/, 'Tersalin!') : 'Gagal menyalin';
      setTimeout(function () { tombol.innerHTML = asli; }, 1600);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(teks).then(function () { selesai(true); }, function () { selesai(false); });
      return;
    }
    try {
      var t = document.createElement('textarea');
      t.value = teks; document.body.appendChild(t); t.select();
      document.execCommand('copy'); document.body.removeChild(t);
      selesai(true);
    } catch (e) { selesai(false); }
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest('#btn-gateway-baru')) { e.preventDefault(); modeBaru(); return; }
    var edit = e.target.closest('[data-edit-gateway]');
    if (edit) { e.preventDefault(); modeEdit(edit.getAttribute('data-edit-gateway')); return; }
    if (e.target.closest('#btn-info-callback') || e.target.closest('[data-callback-gateway]')) {
      e.preventDefault();
      buka(modalCb);
      return;
    }
    var salinBtn = e.target.closest('[data-salin-referral]');
    if (salinBtn) {
      e.preventDefault();
      var kode = document.querySelector('[data-referral-xendit]');
      var teks = kode ? kode.textContent.trim() : '';
      if (teks && teks.charAt(0) !== '(') salin(teks, salinBtn);
      return;
    }
    /* Salin generik: dari isi elemen ([data-salin-target="id"]) atau teks langsung. */
    var salinTarget = e.target.closest('[data-salin-target]');
    if (salinTarget) {
      e.preventDefault();
      var src = document.getElementById(salinTarget.getAttribute('data-salin-target'));
      if (src && String(src.value || src.textContent || '').trim()) salin(String(src.value || src.textContent).trim(), salinTarget);
      return;
    }
    var salinValue = e.target.closest('[data-salin-value]');
    if (salinValue) {
      e.preventDefault();
      salin(String(salinValue.getAttribute('data-salin-value') || ''), salinValue);
      return;
    }
    var salinPub = e.target.closest('[data-salin-pubmerchant]');
    if (salinPub) {
      e.preventDefault();
      var pub = document.getElementById('f-public_merchant');
      if (pub && String(pub.value || '').trim()) salin(String(pub.value).trim(), salinPub);
      return;
    }
    var toggle = e.target.closest('[data-toggle-secret]');
    if (toggle) {
      e.preventDefault();
      var inp = document.getElementById(toggle.getAttribute('data-toggle-secret'));
      if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
      return;
    }
    var close = e.target.closest('[data-close-modal]');
    if (close) { tutup(close.closest('dialog')); return; }
  });

  form.addEventListener('change', function (e) {
    if (e.target.name === 'vendor') aturVendor();
  });

  [modal, modalCb].forEach(function (d) {
    if (!d) return;
    d.addEventListener('click', function (e) { if (e.target === d) tutup(d); });
  });

  var q = new URLSearchParams(window.location.search);
  if (q.has('edit')) modeEdit(q.get('edit'));
  else if (q.has('baru')) modeBaru();
})();

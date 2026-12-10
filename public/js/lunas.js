/* BillingNet — “Tandai Lunas / Pembayaran Cepat”.
 *
 * Dua bagian:
 *   1) Modal `#modal-lunas` (dari `ui.modalLunas`) yang dibuka tombol `[data-lunas]`
 *      (dari `ui.tombolLunas`): nominal, metode (cash/transfer/pg/va), tanggal,
 *      referensi, bukti pembayaran (unggah gambar), catatan.
 *   2) Unggah bukti pembayaran untuk SEMUA blok `[data-unggah-bukti]` — termasuk
 *      form “Catat Pembayaran” di detail tagihan (input hidden `name="bukti"`).
 *
 * Bukti dikirim sebagai byte mentah ke `/admin/tagihan/unggah-bukti`
 * (header X-CSRF-Token); URL hasilnya disimpan di input hidden `bukti`.
 */
(function () {
  'use strict';

  var modal = document.getElementById('modal-lunas');
  var base = (modal && modal.getAttribute('data-base'))
    || (document.querySelector('link[href*="/assets/css/app.css"]') || {}).href
    || '';
  if (base && base.indexOf('/assets/') > 0) base = base.split('/assets/')[0];
  var unggahUrl = (modal && modal.getAttribute('data-unggah')) || (base + '/admin/tagihan/unggah-bukti');

  function csrf() {
    var el = document.querySelector('input[name="_csrf"]');
    return el ? el.value : '';
  }

  function rupiah(n) {
    return 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');
  }

  /* ==================================================== 1) modal lunas */
  if (modal) {
    var form = modal.querySelector('form');
    var elNomor = modal.querySelector('[data-lunas-nomor]');
    var elSisa = modal.querySelector('[data-lunas-sisa]');
    var elPelanggan = modal.querySelector('[data-lunas-pelanggan]');
    var elJumlah = modal.querySelector('[name="jumlah"]');
    var elBukti = modal.querySelector('[name="bukti"]');
    var elNama = modal.querySelector('[data-bukti-nama]');
    var elPratinjau = modal.querySelector('[data-bukti-pratinjau]');
    var elFile = modal.querySelector('input[type=file]');
    var elReferensi = modal.querySelector('[name="referensi"]');
    var elCatatan = modal.querySelector('[name="catatan"]');

    var buka = function (tombol) {
      var id = tombol.getAttribute('data-lunas');
      var sisa = Number(tombol.getAttribute('data-sisa') || 0);
      var nomor = tombol.getAttribute('data-nomor') || '';
      var pelanggan = tombol.getAttribute('data-pelanggan') || '';
      var action = tombol.getAttribute('data-action') || '';
      if (action) form.setAttribute('action', action);
      if (elNomor) elNomor.textContent = nomor || ('#' + id);
      if (elSisa) elSisa.textContent = sisa ? rupiah(sisa) : '—';
      if (elPelanggan) {
        elPelanggan.textContent = pelanggan
          ? 'Pelanggan: ' + pelanggan + (sisa ? ' · sisa ' + rupiah(sisa) : '')
          : 'Isi data pembayaran tagihan';
      }
      if (elJumlah) {
        elJumlah.value = sisa > 0 ? sisa : '';
        elJumlah.style.borderColor = '';
        if (sisa > 0) elJumlah.max = sisa; else elJumlah.removeAttribute('max');
      }
      if (elReferensi) elReferensi.value = '';
      if (elCatatan) elCatatan.value = '';
      if (elBukti) elBukti.value = '';
      if (elFile) elFile.value = '';
      if (elNama) { elNama.textContent = 'Tidak ada file yang dipilih'; elNama.style.color = ''; }
      if (elPratinjau) elPratinjau.innerHTML = '';
      if (typeof modal.showModal === 'function') modal.showModal();
      else modal.setAttribute('open', 'open');
      setTimeout(function () { if (elJumlah) elJumlah.focus(); }, 60);
    };
    var tutup = function () {
      if (typeof modal.close === 'function') modal.close();
      else modal.removeAttribute('open');
    };

    document.addEventListener('click', function (e) {
      var tombol = e.target && e.target.closest ? e.target.closest('[data-lunas]') : null;
      if (tombol) { e.preventDefault(); buka(tombol); return; }
      if (e.target && e.target.closest && e.target.closest('[data-lunas-tutup]')) { e.preventDefault(); tutup(); }
    });
    modal.addEventListener('click', function (e) { if (e.target === modal) tutup(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal.open) tutup();
    });

    form.addEventListener('submit', function (e) {
      var n = Number(elJumlah && elJumlah.value);
      if (!n || n <= 0) {
        e.preventDefault();
        if (elJumlah) { elJumlah.focus(); elJumlah.style.borderColor = 'var(--danger)'; }
      }
    });
  }

  /* ============================================ 2) unggah bukti bayar */
  function pasangUnggah(blok) {
    var fileEl = blok.querySelector('input[type=file]');
    if (!fileEl || fileEl.getAttribute('data-siap') === '1') return;
    fileEl.setAttribute('data-siap', '1');
    var wadah = blok.closest('.fld') || blok.parentNode;

    function cari(sel) {
      var el = wadah ? wadah.querySelector(sel) : null;
      if (el) return el;
      return document.querySelector(sel.indexOf('[data-') === 0 ? sel : '');
    }
    /* Input hidden `bukti` bisa berada di luar blok .lunas-bukti (mis. di awal
       form modal) → cari juga di seluruh form terdekat. */
    var formBlok = blok.closest('form') || (wadah && wadah.closest('form')) || null;
    var hidden = (wadah && wadah.querySelector('input[name="bukti"]'))
      || (formBlok && formBlok.querySelector('input[name="bukti"]'))
      || null;
    var status = (wadah && (wadah.querySelector('[data-bukti-nama]') || wadah.querySelector('[data-bayar-bukti-nama]'))) || null;
    var pratinjau = (wadah && (wadah.querySelector('[data-bukti-pratinjau]') || wadah.querySelector('.lunas-pratinjau'))) || null;

    fileEl.addEventListener('change', function () {
      var file = fileEl.files && fileEl.files[0];
      if (!file) return;
      if (status) { status.textContent = 'Mengunggah ' + file.name + '…'; status.style.color = ''; }
      if (pratinjau) pratinjau.innerHTML = '';
      fetch(unggahUrl + '?nama=' + encodeURIComponent(file.name), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': csrf() },
        credentials: 'same-origin',
        body: file
      }).then(function (res) {
        return res.json().catch(function () { return { ok: false, message: 'Respons server tidak dapat dibaca.' }; });
      }).then(function (data) {
        if (data && data.ok && data.url) {
          if (hidden) hidden.value = data.url;
          if (status) { status.textContent = file.name + ' — terunggah'; status.style.color = 'var(--ok)'; }
          if (pratinjau) {
            pratinjau.innerHTML = '<a href="' + data.url + '" target="_blank" rel="noopener">'
              + '<img src="' + data.url + '" alt="Bukti pembayaran"></a>';
          }
        } else {
          if (status) {
            status.textContent = (data && data.message) || 'Gagal mengunggah bukti.';
            status.style.color = 'var(--danger)';
          }
          if (hidden) hidden.value = '';
        }
      }).catch(function (err) {
        if (status) { status.textContent = 'Gagal mengunggah: ' + err.message; status.style.color = 'var(--danger)'; }
      });
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-unggah-bukti], .lunas-bukti'), function (el) {
    var blok = el.classList && el.classList.contains('lunas-bukti') ? el : (el.closest('.lunas-bukti') || el.parentNode);
    if (blok) pasangUnggah(blok);
  });
})();

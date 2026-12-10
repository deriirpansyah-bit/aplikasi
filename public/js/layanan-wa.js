/* BillingNet — Daftar Layanan: modal “Kirim pesan WhatsApp” pada kolom Aksi.
 *
 * Admin memilih **Template pesan** dan **Tujuan (grup)**; isi pesan mengikuti
 * template yang dipilih dan grup mengikuti pengaturan Tujuan di halaman Template
 * Pesan (bukan hardcode di tombol). Bisa juga mengirim ke nomor pelanggan atau
 * nomor tambahan.
 */
(function () {
  'use strict';

  var modal = document.getElementById('modal-wa-layanan');
  if (!modal) return;
  var form = modal.querySelector('form');
  var data = window.WA_LAYANAN || { templates: [], tujuan: [], base: '' };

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

  function isiModal(btn) {
    var id = btn.getAttribute('data-wa-layanan');
    var kode = btn.getAttribute('data-wa-kode') || '';
    var nama = btn.getAttribute('data-wa-nama') || '';
    var telepon = btn.getAttribute('data-wa-telepon') || '';

    form.setAttribute('action', (data.base || '') + '/admin/layanan/' + id + '/wa');
    var csrf = form.querySelector('[name="_csrf"]');
    if (csrf) {
      // Token CSRF diambil dari form massal di halaman (selalu ada di Daftar Layanan).
      var sumber = document.querySelector('#form-layanan [name="_csrf"]') || document.querySelector('[name="_csrf"]');
      csrf.value = sumber ? sumber.value : '';
    }
    var info = document.getElementById('wa-layanan-info');
    if (info) info.textContent = kode + (nama ? ' · ' + nama : '') + (telepon ? ' · ' + telepon : '');

    var cbPelanggan = form.querySelector('#f-wa-pelanggan');
    var labelNomor = document.getElementById('wa-layanan-nomor');
    if (cbPelanggan) {
      cbPelanggan.checked = !!telepon;
      cbPelanggan.disabled = !telepon;
    }
    if (labelNomor) {
      labelNomor.textContent = telepon ? 'Kirim ke nomor pelanggan (' + telepon + ')' : 'Nomor pelanggan belum diisi';
    }
    var nomor = form.querySelector('[name="nomor"]');
    if (nomor) nomor.value = '';

    buka(modal);
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-wa-layanan]');
    if (btn) {
      e.preventDefault();
      isiModal(btn);
      return;
    }
    var close = e.target.closest('[data-close-modal]');
    if (close) {
      var d = close.closest('dialog');
      if (d === modal) tutup(modal);
    }
  });

  modal.addEventListener('click', function (e) {
    if (e.target === modal) tutup(modal);
  });
})();

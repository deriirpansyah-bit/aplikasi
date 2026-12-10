/* Halaman Template Pesan WhatsApp: sisip variabel + pratinjau langsung. */
(function () {
  'use strict';

  var isi = document.getElementById('f-isi');
  var preview = document.getElementById('preview');

  function render(teks, vars) {
    return String(teks || '')
      .replace(/\{\{\s*([\w.]+)\s*\}\}/g, function (m, k) { return vars[k] == null ? '' : String(vars[k]); })
      .replace(/\{([\w.]+)\}/g, function (m, k) { return vars[k] == null ? m : String(vars[k]); });
  }

  function perbaruiPreview() {
    if (!preview || !isi) return;
    preview.textContent = render(isi.value, window.WA_VAR_CONTOH || {});
  }

  if (isi) {
    isi.addEventListener('input', perbaruiPreview);
    perbaruiPreview();
  }

  /* ------------------------------------------------ pengaturan Tujuan */
  var formTujuan = document.getElementById('form-tujuan');
  var btnBatal = document.getElementById('btn-tujuan-batal');
  var daftarTujuan = Array.isArray(window.WA_TUJUAN) ? window.WA_TUJUAN : [];

  function isiFormTujuan(t) {
    if (!formTujuan) return;
    formTujuan.querySelector('[name="kode_lama"]').value = t ? t.kode : '';
    var kode = formTujuan.querySelector('[name="kode"]');
    if (kode) { kode.value = t ? t.kode : ''; kode.readOnly = !!t; kode.classList.toggle('readonly', !!t); }
    formTujuan.querySelector('[name="nama"]').value = t ? t.nama : '';
    formTujuan.querySelector('[name="keterangan"]').value = t ? t.keterangan : '';
    formTujuan.querySelector('[name="aktif"]').value = t ? String(t.aktif) : '1';
    if (btnBatal) btnBatal.style.display = t ? '' : 'none';
    formTujuan.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  document.addEventListener('click', function (e) {
    var edit = e.target.closest('[data-edit-tujuan]');
    if (edit) {
      var kode = edit.getAttribute('data-edit-tujuan');
      var t = daftarTujuan.filter(function (x) { return x.kode === kode; })[0];
      if (t) isiFormTujuan(t);
      return;
    }
    if (e.target.closest('#btn-tujuan-batal')) {
      e.preventDefault();
      isiFormTujuan(null);
    }
  });

  /* Klik variabel → sisipkan pada posisi kursor. */
  document.querySelectorAll('[data-var]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var token = btn.getAttribute('data-var') || '';
      if (!isi) return;
      var mulai = isi.selectionStart || 0;
      var akhir = isi.selectionEnd || 0;
      var nilai = isi.value;
      isi.value = nilai.slice(0, mulai) + token + nilai.slice(akhir);
      isi.focus();
      isi.selectionStart = isi.selectionEnd = mulai + token.length;
      perbaruiPreview();
      if (window.toast) window.toast('Variabel ' + token + ' disisipkan');
    });
  });
})();

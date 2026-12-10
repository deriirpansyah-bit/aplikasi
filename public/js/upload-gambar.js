/* BillingNet — unggah gambar generik.
   Tombol: <label data-upload-target="<id input>">…<input type=file hidden></label>
   Status ditulis ke [data-upload-status="<id input>"].
   Dipakai halaman Setting → Desain Website, Slide Show, dan Logo Billing. */
(function () {
  'use strict';

  var base = '';
  var linkCss = document.querySelector('link[href*="/assets/css/app.css"]');
  if (linkCss) base = String(linkCss.getAttribute('href')).split('/assets/css/app.css')[0];
  if (!base) base = (document.body && document.body.getAttribute('data-base')) || '';

  function csrf() {
    var el = document.querySelector('input[name="_csrf"]');
    return el ? el.value : '';
  }

  function setStatus(id, pesan, salah) {
    var el = document.querySelector('[data-upload-status="' + id + '"]');
    if (!el) return;
    el.textContent = pesan;
    el.style.color = salah ? 'var(--danger)' : 'var(--ink-2)';
  }

  function unggah(input, targetId) {
    var file = input.files && input.files[0];
    if (!file) return;
    var field = document.getElementById(targetId);
    if (!field) return;
    setStatus(targetId, 'Mengunggah ' + file.name + '…', false);
    fetch(base + '/admin/unggah-gambar?nama=' + encodeURIComponent(file.name), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': csrf() },
      credentials: 'same-origin',
      body: file
    }).then(function (res) {
      return res.json().catch(function () { return { ok: false, message: 'Respons server tidak dapat dibaca.' }; });
    }).then(function (data) {
      if (data && data.ok && data.url) {
        field.value = data.url;
        field.dispatchEvent(new Event('input'));
        field.dispatchEvent(new Event('change'));
        setStatus(targetId, 'Gambar terunggah. Simpan untuk menerapkan.', false);
      } else {
        setStatus(targetId, (data && data.message) || 'Gagal mengunggah gambar.', true);
      }
    }).catch(function (err) {
      setStatus(targetId, 'Gagal mengunggah: ' + (err.message || 'jaringan bermasalah'), true);
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-upload-target]'), function (label) {
    var target = label.getAttribute('data-upload-target');
    var input = label.querySelector('input[type="file"]');
    if (!input) return;
    input.addEventListener('change', function () { unggah(input, target); });
  });
})();

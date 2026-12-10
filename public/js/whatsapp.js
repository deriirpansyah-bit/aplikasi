/* BillingNet — WhatsApp Gateway: modal Tambah/Edit akun, Test Pesan, isi template */
(function () {
  'use strict';

  var modalAkun = document.getElementById('modal-akun');
  var formAkun = document.getElementById('form-akun');
  var modalTest = document.getElementById('modal-test');
  var daftar = Array.isArray(window.WA_AKUN) ? window.WA_AKUN : [];

  // base path dari href CSS (tanpa query ?v=…)
  var base = '';
  var linkCss = document.querySelector('link[href*="/assets/css/app.css"]');
  if (linkCss) base = String(linkCss.getAttribute('href')).split('/assets/css/app.css')[0];
  if (!base) base = (document.body && document.body.getAttribute('data-base')) || '';

  function buka(d) { if (d && d.showModal) { try { d.showModal(); } catch (e) { d.setAttribute('open', ''); } } }
  function tutup(d) { if (d && d.close) { try { d.close(); } catch (e) { d.removeAttribute('open'); } } }

  function kotakWidget() { return document.getElementById('box-widget-weagate'); }

  var HINT = {
    wagateway: {
      token: 'Token device dari panel WaGateway (menu Devices → tombol Salin pada kolom Token).',
      domain: 'Contoh: https://deri1611.vibecoder.co.id/wagateway (tanpa garis miring di akhir).',
      api: 'WaGateway: kirim pesan POST /api/send-message (header X-Device-Token); tes koneksi POST /api/device-status.',
      domainDefault: ''
    },
    starsender: {
      token: 'Device API key / Account API key dari dashboard StarSender (menu Device atau Profile).',
      domain: 'Default StarSender V3: https://api.starsender.online',
      api: 'StarSender V3: kirim pesan POST /api/send (header Authorization = Device API key); tes koneksi memakai GET /api/devices (Account API key) atau POST /api/status (Device API key).',
      domainDefault: 'https://api.starsender.online'
    },
    weagate: {
      token: 'Token dari dashboard WeaGate (menu Device → Token).',
      domain: 'Default WeaGate: https://mywifi.weagate.com',
      api: 'WeaGate: token diambil dari dashboard → Device → Token; pengiriman memakai POST /api/send-message.',
      domainDefault: 'https://mywifi.weagate.com'
    },
    generik: {
      token: 'Token / API key dari penyedia gateway Anda.',
      domain: 'Domain API penyedia gateway Anda.',
      api: 'Generik: aplikasi memanggil {domain}/send dengan header Bearer + X-Api-Key.',
      domainDefault: ''
    }
  };

  function aturHint(vendor) {
    var h = HINT[vendor] || HINT.starsender;
    var t = document.getElementById('hint-token');
    var d = document.getElementById('hint-domain');
    var a = document.getElementById('hint-api');
    if (t) t.textContent = h.token;
    if (d) d.textContent = h.domain;
    if (a) a.innerHTML = h.api;
  }

  function statusKey(html, jenis) {
    var el = document.getElementById('key-status');
    if (!el) return;
    el.innerHTML = html
      ? '<span style="color:' + (jenis === 'ok' ? 'var(--ok)' : jenis === 'err' ? 'var(--danger)' : 'var(--muted)') + '">' + html + '</span>'
      : '';
  }

  function tesApiKey() {
    if (!formAkun) return;
    var btn = document.getElementById('btn-tes-key');
    var tokenEl = formAkun.querySelector('[name="token"]');
    var domainEl = formAkun.querySelector('[name="domain_api"]');
    var vendorEl = formAkun.querySelector('[name="vendor"]');
    var idEl = formAkun.querySelector('[name="id"]');
    var csrfEl = formAkun.querySelector('[name="_csrf"]');
    if (!tokenEl || !vendorEl) return;
    if (!tokenEl.value.trim() && !(idEl && idEl.value)) {
      statusKey('Isi API key terlebih dahulu.', 'err');
      return;
    }
    var pakaiTersimpan = !tokenEl.value.trim() && idEl && idEl.value;
    statusKey('<span class="spin"></span> ' + (pakaiTersimpan ? 'Menguji API key tersimpan…' : 'Menguji API key ke vendor…'));
    if (btn) btn.disabled = true;
    fetch(base + '/admin/integrasi/whatsapp/tes-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfEl ? csrfEl.value : '' },
      credentials: 'same-origin',
      body: JSON.stringify({
        vendor: vendorEl.value,
        domain_api: domainEl ? domainEl.value : '',
        token: tokenEl.value,
        akun_id: idEl ? idEl.value : '',
        nomor: (formAkun.querySelector('[name="nomor"]') || {}).value || ''
      })
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        statusKey((d && d.message) || (d && d.ok ? 'API key valid.' : 'Gagal menguji API key.'), d && d.ok ? 'ok' : 'err');
      })
      .catch(function (err) { statusKey('Gagal menguji API key: ' + err.message, 'err'); })
      .then(function () { if (btn) btn.disabled = false; });
  }

  function aturVendor() {
    if (!formAkun) return;
    var vendor = formAkun.querySelector('[name="vendor"]');
    var box = kotakWidget();
    if (!vendor || !box) return;
    var wea = vendor.value === 'weagate';
    if (wea) box.removeAttribute('hidden'); else box.setAttribute('hidden', '');
    var domain = formAkun.querySelector('[name="domain_api"]');
    var DEFAULT = {
      weagate: HINT.weagate.domainDefault,
      starsender: HINT.starsender.domainDefault,
      generik: HINT.generik.domainDefault,
      wagateway: HINT.wagateway.domainDefault
    };
    aturHint(vendor.value);
    if (domain) {
      var sekarang = String(domain.value || '').trim().replace(/\/+$/, '');
      var semuaDefault = Object.keys(DEFAULT).map(function (k) { return DEFAULT[k]; }).filter(Boolean);
      if (vendor.value === 'wagateway') {
        // WaGateway = alamat milik pengguna sendiri: JANGAN menimpa ketikan,
        // hanya buang bila nilainya masih default vendor lain.
        if (semuaDefault.indexOf(sekarang) !== -1) domain.value = '';
        domain.placeholder = 'https://domain-anda.com/wagateway';
      } else {
        var defaultLain = Object.keys(DEFAULT)
          .filter(function (k) { return k !== (wea ? 'weagate' : 'starsender'); })
          .map(function (k) { return DEFAULT[k]; });
        var bolehGanti = !sekarang || defaultLain.indexOf(sekarang) !== -1;
        if (bolehGanti) domain.value = wea ? DEFAULT.weagate : (sekarang === DEFAULT.weagate ? DEFAULT.starsender : (sekarang || DEFAULT.starsender));
        if (!domain.value) domain.value = wea ? DEFAULT.weagate : DEFAULT.starsender;
        domain.placeholder = 'https://api.starsender.online';
      }
    }
    var script = formAkun.querySelector('[name="widget_script_url"]');
    if (script) script.placeholder = (domain && domain.value ? domain.value.replace(/\/$/, '') : 'https://mywifi.weagate.com') + '/js/livechat.js';
  }

  document.addEventListener('change', function (e) {
    if (e.target && e.target.matches('#form-akun [name="vendor"]')) aturVendor();
    if (e.target && e.target.matches('#form-akun [name="domain_api"]')) aturVendor();
  });

  document.addEventListener('click', function (e) {
    if (e.target.closest('#btn-tes-key')) {
      e.preventDefault();
      tesApiKey();
    }
  });

  document.addEventListener('click', function (e) {
    var close = e.target.closest('[data-close-modal]');
    if (close) {
      var d = close.closest('dialog');
      tutup(d);
      return;
    }
    var baru = e.target.closest('#btn-akun-baru');
    if (baru && modalAkun && formAkun) {
      formAkun.reset();
      formAkun.querySelector('[name="id"]').value = '';
      formAkun.querySelector('[name="status"]').value = '1';
      formAkun.querySelector('[name="vendor"]').value = 'starsender';
      formAkun.querySelector('[name="tujuan"]').value = 'semua';
      formAkun.querySelector('[name="domain_api"]').value = 'https://api.starsender.online';
      var judul = modalAkun.querySelector('#modal-title');
      if (judul) judul.textContent = 'Tambah Akun Whatsapp';
      statusKey('');
      aturVendor();
      buka(modalAkun);
      return;
    }
    var edit = e.target.closest('[data-edit-akun]');
    if (edit && modalAkun && formAkun) {
      var id = edit.getAttribute('data-edit-akun');
      var a = daftar.filter(function (x) { return String(x.id) === String(id); })[0];
      if (!a) return;
      formAkun.querySelector('[name="id"]').value = a.id;
      formAkun.querySelector('[name="nama"]').value = a.nama || '';
      formAkun.querySelector('[name="nomor"]').value = a.nomor || '';
      formAkun.querySelector('[name="vendor"]').value = a.vendor || 'starsender';
      formAkun.querySelector('[name="tujuan"]').value = a.tujuan || 'semua';
      formAkun.querySelector('[name="status"]').value = String(a.status);
      formAkun.querySelector('[name="domain_api"]').value = a.domain_api || 'https://api.starsender.online';
      formAkun.querySelector('[name="sender"]').value = a.sender || '';
      formAkun.querySelector('[name="keterangan"]').value = a.keterangan || '';
      formAkun.querySelector('[name="device_token"]').value = a.device_token || '';
      formAkun.querySelector('[name="widget_status"]').value = String(a.widget_status || 0);
      formAkun.querySelector('[name="widget_script_url"]').value = a.widget_script_url || '';
      formAkun.querySelector('[name="widget_kanal"]').value = a.widget_kanal || 'web-app';
      formAkun.querySelector('[name="widget_lokasi"]').value = a.widget_lokasi || 'depan-log';
      aturVendor();
      formAkun.querySelector('[name="token"]').value = '';
      formAkun.querySelector('[name="token"]').placeholder = 'Kosongkan bila tidak diubah';
      statusKey('');
      var judul2 = modalAkun.querySelector('#modal-title');
      if (judul2) judul2.textContent = 'Edit Akun Whatsapp';
      buka(modalAkun);
      return;
    }
    var tes = e.target.closest('[data-test-akun]');
    if (tes && modalTest) {
      var idTes = tes.getAttribute('data-test-akun');
      var form = document.getElementById('form-test');
      if (form) {
        form.action = form.action.replace(/\/whatsapp\/\d+\/test-pesan/, '/whatsapp/' + idTes + '/test-pesan');
        var a2 = daftar.filter(function (x) { return String(x.id) === String(idTes); })[0];
        var judulTes = modalTest.querySelector('#test-title');
        if (judulTes && a2) judulTes.textContent = 'Test Pesan — ' + a2.nama;
      }
      buka(modalTest);
      return;
    }
    var tpl = e.target.closest('[data-edit-template]');
    if (tpl) {
      var formTpl = document.querySelector('form[action$="/whatsapp/template"]');
      if (!formTpl) return;
      var baris = tpl.closest('tr');
      var sel = baris ? baris.querySelectorAll('td') : [];
      if (sel.length >= 3) {
        formTpl.querySelector('[name="kode"]').value = sel[0].textContent.trim();
        formTpl.querySelector('[name="nama"]').value = sel[1].textContent.trim();
      }
      formTpl.querySelector('[name="id"]').value = tpl.getAttribute('data-edit-template');
      var isiLengkap = (window.WA_TEMPLATE || {})[tpl.getAttribute('data-edit-template')] || '';
      if (isiLengkap) formTpl.querySelector('[name="isi"]').value = isiLengkap;
      formTpl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      formTpl.querySelector('[name="isi"]').focus();
      return;
    }
    // klik di luar kotak dialog = tutup
    if (e.target.tagName === 'DIALOG') tutup(e.target);
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    [modalAkun, modalTest].forEach(function (d) { if (d && d.open) tutup(d); });
  });
})();

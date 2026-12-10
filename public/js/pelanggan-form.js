/* BillingNet — form input pelanggan: Konfigurasi Mikrotik, port ODP, billing, peta */
(function () {
  'use strict';

  var form = document.getElementById('form-pelanggan');
  if (!form) return;

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var base = form.getAttribute('data-base') || '';
  if (base === null) base = '';
  if (!base) {
    // fallback: turunkan dari href CSS (buang query string ?v=…)
    var link = document.querySelector('link[href*="/assets/css/app.css"]');
    if (link) base = String(link.getAttribute('href')).split('/assets/css/app.css')[0];
  }

  var routerSel = $('#f-mikrotik_id');
  var statusBox = $('#router-status');
  var cacheInfo = $('#cache-info');
  var state = { profiles: [], secrets: [], routerOk: false, loaded: false };

  function setStatus(html, kind) {
    if (!statusBox) return;
    statusBox.setAttribute('data-state', kind || 'idle');
    statusBox.innerHTML = html;
  }

  function api(path) {
    return fetch(base + path, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .catch(function (err) { return { ok: false, message: err.message }; });
  }

  function isiSelect(sel, items, current, placeholder) {
    if (!sel) return;
    var nilai = current || sel.getAttribute('data-current') || sel.value;
    var html = placeholder ? '<option value="">' + placeholder + '</option>' : '';
    items.forEach(function (it) {
      var val = it.value != null ? it.value : it;
      var label = it.label != null ? it.label : it;
      var extra = '';
      if (it.disabled) extra = ' data-terpakai="1"';
      html += '<option value="' + String(val).replace(/"/g, '&quot;') + '"' + extra +
        (String(val) === String(nilai) ? ' selected' : '') + '>' + label + '</option>';
    });
    sel.innerHTML = html;
  }

  /* ------------------------------------------------ tab mode mikrotik */
  function tampilkanPanel() {
    var dipilih = (form.querySelector('input[name="mt_action"]:checked') || {}).value || 'baru';
    $$('.mt-panel', form).forEach(function (p) {
      p.classList.toggle('active', p.getAttribute('data-panel') === dipilih);
    });
  }
  $$('input[name="mt_action"]', form).forEach(function (r) { r.addEventListener('change', tampilkanPanel); });
  tampilkanPanel();

  /* --------------------------------------------- cek koneksi & data router */
  function cekRouter() {
    var id = routerSel && routerSel.value;
    if (!id) { setStatus('Pilih router terlebih dahulu', 'warn'); return Promise.resolve(); }
    setStatus('<span class="spin"></span> Menghubungi router…', 'loading');
    return api('/admin/api/mikrotik/' + id + '/status').then(function (res) {
      if (res.ok) {
        state.routerOk = true;
        setStatus('<span class="dot ok"></span> Connected ' + (res.version ? 'v' + res.version.replace(/\s*\(.*\)/, '') : '') +
          (res.latency ? ' · ' + res.latency + ' ms' : '') + ' <span class="muted small">' + (res.target || '') + '</span>', 'ok');
      } else {
        state.routerOk = false;
        setStatus('<span class="dot err"></span> ' + (res.message || 'Gagal terhubung'), 'err');
      }
    });
  }

  function muatDataRouter(fresh) {
    var id = routerSel && routerSel.value;
    if (!id) {
      if (cacheInfo) cacheInfo.textContent = 'Pilih router untuk memuat profil & user';
      return Promise.resolve();
    }
    if (cacheInfo) cacheInfo.textContent = 'Memuat profil & user dari router…';
    var q = fresh ? '?fresh=1' : '';
    return Promise.all([
      api('/admin/api/mikrotik/' + id + '/profiles' + q),
      api('/admin/api/mikrotik/' + id + '/secrets' + q)
    ]).then(function (hasil) {
      var prof = hasil[0];
      var sec = hasil[1];
      state.profiles = prof.ok ? prof.profiles : [];
      state.secrets = sec.ok ? sec.secrets : [];
      state.loaded = true;

      isiSelect($('#f-profil_label'), state.profiles, null, 'default');
      isiSelect($('#f-profile_router'), state.profiles, null, 'default');
      isiSelect($('#f-sinkron_profile'), state.profiles, null, 'default');
      if (!state.profiles.length) {
        ['profil_label', 'profile_router', 'sinkron_profile'].forEach(function (id2) {
          var el = document.getElementById('f-' + id2);
          if (el) el.innerHTML = '<option value="default">default (router tidak mengembalikan profil)</option>';
        });
      }

      var users = state.secrets.map(function (s) {
        return {
          value: s.name,
          label: s.name + ' · ' + s.profile + (s.disabled ? ' (nonaktif)' : '') + (s.terpakai ? ' · sudah dipakai' : ''),
          disabled: s.terpakai
        };
      });
      isiSelect($('#f-pilih_user'), users, null, 'Pilih user PPPoE');
      isiSelect($('#f-sinkron_user'), users.map(function (u) { return { value: u.value, label: u.label }; }), null, 'Pilih user PPPoE');

      var pesan = [];
      if (prof.ok) pesan.push(prof.message);
      else pesan.push('Profil: ' + prof.message);
      if (sec.ok) pesan.push(sec.message);
      else pesan.push('User: ' + sec.message);
      if (cacheInfo) cacheInfo.textContent = pesan.join(' · ');

      /* Daftar profil di atas dibangun ulang → terapkan lagi profil user yang
         sedang dipilih pada mode Sinkronisasi User (tanpa menyentuh kata sandi
         yang mungkin sudah diubah admin). */
      terapkanSinkron({ sandi: false });
    });
  }

  if (routerSel) {
    routerSel.addEventListener('change', function () {
      state.loaded = false;
      cekRouter().then(function () { return muatDataRouter(false); });
    });
    // muat otomatis bila router sudah terpilih (mis. saat form tampil ulang karena validasi)
    if (routerSel.value) { cekRouter().then(function () { return muatDataRouter(false); }); }
  }
  var btnCek = $('#btn-cek-router');
  if (btnCek) btnCek.addEventListener('click', function () { cekRouter(); });
  var btnFresh = $('#btn-realtime');
  if (btnFresh) btnFresh.addEventListener('click', function () { muatDataRouter(true); });

  /* pilih user → ikut isi profil (field “Profil” dihapus; profil diambil dari user) */
  var pilihUser = $('#f-pilih_user');
  if (pilihUser) {
    pilihUser.addEventListener('change', function () {
      var s = state.secrets.find(function (x) { return x.name === pilihUser.value; });
      if (!s) return;
      ['f-profil_label', 'f-profile_router'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el && s.profile) el.value = s.profile;
      });
      var passEl = document.getElementById('f-pilih_pass');
      if (passEl && !passEl.value && s.password) passEl.value = s.password;
    });
  }

  /* ---------------- Sinkronisasi User: isi otomatis dari router ----------
     Permintaan pemilik aplikasi: begitu admin memilih “User Mikrotik yang
     disinkronkan”, field **Profil tujuan** & **Kata Sandi baru** langsung
     terisi sesuai data user itu di router. Kata sandi diambil lewat endpoint
     satu-user (`/admin/api/mikrotik/:id/secret?name=`) — bukan dari daftar —
     dan nilainya hanya ditimpa selama masih berisi isian otomatis kita, jadi
     ketikan admin tidak pernah hilang. */
  var sinkronUserSel = $('#f-sinkron_user');
  var sinkronProfilSel = $('#f-sinkron_profile');
  var sinkronPassEl = $('#f-sinkron_pass');
  var sinkronInfo = $('#sinkron-info');
  var sinkronOtomatis = { user: '', pass: '' };
  var sinkronMintaKe = 0; // penjaga balapan respons (user A lalu B dengan cepat)

  function infoSinkron(teks, jenis) {
    if (!sinkronInfo) return;
    sinkronInfo.textContent = teks || '';
    sinkronInfo.setAttribute('data-jenis', jenis || '');
    sinkronInfo.hidden = !teks;
  }

  /** Pastikan sebuah profil ada sebagai <option> (profil bisa belum ada di cache). */
  function pastikanOpsiProfil(sel, nilai) {
    if (!sel || !nilai) return;
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === String(nilai)) return;
    }
    var o = document.createElement('option');
    o.value = String(nilai);
    o.textContent = String(nilai);
    sel.appendChild(o);
  }

  function userRouter(nama) {
    if (!nama) return null;
    for (var i = 0; i < state.secrets.length; i++) {
      if (state.secrets[i].name === nama) return state.secrets[i];
    }
    return null;
  }

  /** Ambil profil + kata sandi SATU user dari router, lalu isi kedua field. */
  function muatSinkron(nama) {
    var id = routerSel && routerSel.value;
    if (!id || !nama) return Promise.resolve();
    var urut = ++sinkronMintaKe;
    return api('/admin/api/mikrotik/' + id + '/secret?name=' + encodeURIComponent(nama)).then(function (res) {
      if (urut !== sinkronMintaKe) return;           // jawaban usang (user sudah berganti)
      if (sinkronUserSel && sinkronUserSel.value !== nama) return;
      if (!res || !res.ok || !res.secret) {
        infoSinkron('Profil tujuan terisi dari router. Kata sandi tidak bisa dibaca: '
          + ((res && res.message) || 'router tidak mengirim data user ini') + '.', 'warn');
        return;
      }
      if (sinkronProfilSel && res.secret.profile) {
        pastikanOpsiProfil(sinkronProfilSel, res.secret.profile);
        sinkronProfilSel.value = res.secret.profile;
        sinkronProfilSel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      var sandi = res.secret.password == null ? '' : String(res.secret.password);
      if (sandi && sinkronPassEl) {
        sinkronPassEl.value = sandi;
        sinkronOtomatis = { user: nama, pass: sandi };
        infoSinkron('Profil tujuan & kata sandi terisi otomatis dari router (user ' + nama
          + (res.secret.disabled ? ' — NONAKTIF di router' : '') + '). Boleh diubah sebelum disimpan.', 'ok');
      } else {
        sinkronOtomatis = { user: nama, pass: '' };
        infoSinkron('Profil tujuan terisi otomatis. Router tidak mengembalikan kata sandi untuk ' + nama
          + ' — biarkan kosong bila kata sandi tidak ingin diubah.', 'warn');
      }
    });
  }

  /**
   * Terapkan data user router yang sedang dipilih ke field Sinkronisasi User.
   * @param {{sandi?:boolean}} opts sandi=false → hanya profil (dipakai saat daftar dimuat ulang)
   */
  function terapkanSinkron(opts) {
    var opsi = opts || {};
    if (!sinkronUserSel || !sinkronUserSel.value) return;
    var nama = sinkronUserSel.value;
    var s = userRouter(nama);
    if (s && s.profile && sinkronProfilSel) {
      pastikanOpsiProfil(sinkronProfilSel, s.profile);
      sinkronProfilSel.value = s.profile;
    }
    if (opsi.sandi !== false) muatSinkron(nama);
    else if (s && s.profile) {
      infoSinkron('Profil tujuan mengikuti user ' + nama + ' (profil ' + s.profile + ') dari router.', 'ok');
    }
  }

  if (sinkronUserSel) {
    sinkronUserSel.addEventListener('change', function () {
      var nama = sinkronUserSel.value;
      if (!nama) {
        /* Lepas isian otomatis saja — ketikan admin sendiri tidak dihapus. */
        if (sinkronPassEl && sinkronOtomatis.pass && sinkronPassEl.value === sinkronOtomatis.pass) {
          sinkronPassEl.value = '';
        }
        sinkronOtomatis = { user: '', pass: '' };
        sinkronMintaKe++;
        infoSinkron('');
        return;
      }
      terapkanSinkron({ sandi: true });
    });
    /* Form tampil ulang (mis. validasi gagal) dengan user sudah terpilih. */
    if (sinkronUserSel.value) terapkanSinkron({ sandi: true });
  }

  /* ------------------------------ kata sandi acak 8 angka (default) */
  function sandiAcak8() {
    var out = '';
    for (var i = 0; i < 8; i++) out += String(Math.floor(Math.random() * 10));
    return out;
  }
  var passEl = document.getElementById('f-pppoe_pass');
  if (passEl) {
    var autoPass = passEl.getAttribute('data-auto-pass');
    if ((!passEl.value || passEl.value === '') && autoPass) passEl.value = sandiAcak8();
    var btnPass = document.getElementById('btn-pass-acak');
    if (btnPass) {
      btnPass.addEventListener('click', function () {
        passEl.value = sandiAcak8();
        passEl.dispatchEvent(new Event('input'));
      });
    }
  }

  /* --------------------- media koneksi LAN → Nama Hub & Port Hub */
  var mediaSel = document.getElementById('f-media_koneksi_id');
  function tampilHub() {
    if (!mediaSel) return;
    var opt = mediaSel.options[mediaSel.selectedIndex];
    var nama = opt ? (opt.getAttribute('data-nama') || opt.textContent || '') : '';
    var lan = /lan/i.test(nama) && !/wireless/i.test(nama);
    var rows = document.querySelectorAll('[data-media-lan]');
    for (var i = 0; i < rows.length; i++) rows[i].hidden = !lan;
  }
  if (mediaSel) {
    mediaSel.addEventListener('change', tampilHub);
    tampilHub();
  }

  /* ------------------------------------------ no. layanan per kode area */
  var kodeEl = document.getElementById('f-kode');
  var kodeInfo = document.getElementById('kode-info');
  var areaSel = document.getElementById('f-area_id');
  var kodeManual = false;
  if (kodeEl) {
    kodeEl.addEventListener('input', function () {
      kodeManual = true;
      cekKode();
      isiUserMikrotik(kodeEl.value.trim()); // User Mikrotik mengikuti no. layanan
    });
  }
  function tampilKode(pesan, warna) {
    if (!kodeInfo) return;
    kodeInfo.innerHTML = pesan ? '<span class="small" style="color:' + (warna || 'var(--muted)') + '">' + pesan + '</span>' : '';
  }
  function cekKode() {
    var kode = kodeEl && kodeEl.value.trim();
    if (!kode) { tampilKode(''); return; }
    api('/admin/api/kode-layanan/cek?kode=' + encodeURIComponent(kode)).then(function (res) {
      if (res.ok) tampilKode('No. layanan ' + kode + ' tersedia.', 'var(--ok)');
      else tampilKode(res.message || 'No. layanan tidak tersedia.', 'var(--danger)');
    });
  }
  /* User Mikrotik diisi otomatis mengikuti no. layanan (bila belum diubah manual). */
  var userEl = document.getElementById('f-pppoe_user');
  var userManual = !!(userEl && userEl.value && userEl.value.trim());
  if (userEl) {
    userEl.addEventListener('input', function () { userManual = !!userEl.value.trim(); });
  }
  function isiUserMikrotik(kode) {
    if (!userEl || userManual || !kode) return;
    userEl.value = kode;
  }
  function kodeDariArea() {
    var id = areaSel && areaSel.value;
    if (!id) { tampilKode('Pilih area untuk membuat no. layanan otomatis.'); return; }
    api('/admin/api/area/' + id + '/kode-layanan').then(function (res) {
      if (!res.ok) { tampilKode(res.message || 'Gagal membuat no. layanan', 'var(--danger)'); return; }
      if (kodeEl && (!kodeManual || !kodeEl.value)) {
        kodeEl.value = res.kode;
        kodeManual = false;
      }
      isiUserMikrotik(kodeEl ? kodeEl.value.trim() : res.kode);
      tampilKode('Awalan kode area <strong>' + res.prefix + '</strong> (' + res.area.kode_area + ') → ' + res.kode);
    });
  }
  if (areaSel) {
    areaSel.addEventListener('change', function () { kodeManual = false; kodeDariArea(); filterWilayah(); });
    if (!kodeEl || !kodeEl.value) kodeDariArea();
  }
  var btnKode = document.getElementById('btn-kode-ulang');
  if (btnKode) btnKode.addEventListener('click', function () { kodeManual = false; kodeDariArea(); });

  /* ------------------------------------------ filter ODC & ODP per area */
  var odcSel = document.getElementById('f-odc_id');
  var odpSel = document.getElementById('f-odp_id');
  function filterWilayah() {
    var area = areaSel ? areaSel.value : '';
    if (odcSel) {
      Array.prototype.forEach.call(odcSel.options, function (opt) {
        if (!opt.value) return;
        var cocok = !area || String(opt.getAttribute('data-area')) === String(area) || !opt.getAttribute('data-area');
        opt.hidden = !cocok; opt.disabled = !cocok;
      });
      if (odcSel.selectedIndex > 0 && odcSel.options[odcSel.selectedIndex].hidden) odcSel.value = '';
    }
    filterOdp();
  }
  var odpAwal = true; // pemuatan pertama (form edit) → pulihkan ODP dari data-current
  function filterOdp(opts) {
    if (!odpSel) return;
    var reset = !!(opts && opts.kosongkan);
    var area = areaSel ? areaSel.value : '';
    var odc = odcSel ? odcSel.value : '';
    var current = odpSel.value || odpSel.getAttribute('data-current') || '';
    /* ODC diganti/dikosongkan admin → lepas ODP lama supaya ODP yang tersimpan
       tidak tertinggal dari ODC yang berbeda. */
    if (reset) odpSel.value = '';
    Array.prototype.forEach.call(odpSel.options, function (opt) {
      if (!opt.value) return;
      var okArea = !area || String(opt.getAttribute('data-area')) === String(area) || !opt.getAttribute('data-area');
      var okOdc = !odc || String(opt.getAttribute('data-odc')) === String(odc);
      opt.hidden = !(okArea && okOdc);
      opt.disabled = !(okArea && okOdc);
    });
    if (odc && !odpSel.value) {
      var pertama = Array.prototype.find.call(odpSel.options, function (o) { return o.value && !o.hidden; });
      if (pertama) odpSel.value = pertama.value;
    }
    if (!odpSel.value && current && (odpAwal || !reset)) {
      var ada = Array.prototype.find.call(odpSel.options, function (o) { return o.value === current && !o.hidden; });
      if (ada) odpSel.value = current;
    }
    odpAwal = false;
    muatPort();
  }
  if (odcSel) odcSel.addEventListener('change', function () { filterOdp({ kosongkan: true }); });
  filterWilayah();

  /* ------------------------------------------------ cek serial ONT */
  var serialEl = document.getElementById('f-serial_number');
  var serialInfo = document.getElementById('serial-info');
  function tampilSerial(html, warna) {
    if (serialInfo) serialInfo.innerHTML = '<div class="small" style="color:' + (warna || 'var(--muted)') + '">' + html + '</div>';
  }
  function cekSerial() {
    var sn = serialEl && serialEl.value.trim();
    if (!sn) { tampilSerial(''); return; }
    api('/admin/api/ont?serial=' + encodeURIComponent(sn)).then(function (res) {
      if (res.ditemukan) {
        tampilSerial(res.message + ' (' + res.item.nama + ' · ' + res.item.kode + ')',
          res.item.status_pakai === 'terpasang' ? 'var(--danger)' : 'var(--ok)');
      } else {
        tampilSerial((res.message || 'Serial tidak ditemukan di stok.') + ' Serial tetap disimpan sebagai catatan.', 'var(--warn, #b45309)');
      }
    });
  }
  var btnSerial = document.getElementById('btn-cek-serial');
  if (btnSerial) btnSerial.addEventListener('click', cekSerial);
  if (serialEl) {
    serialEl.addEventListener('change', cekSerial);
    serialEl.addEventListener('input', function () {
      // cocokkan serial dengan ONU di OLT untuk mengisi port otomatis
      if (oltRows.length) {
        var sn = serialEl.value.trim().toUpperCase();
        var cocok = oltRows.find(function (r) { return r.serial && r.serial.toUpperCase() === sn; });
        if (cocok) {
          var portEl = document.getElementById('f-olt_port');
          if (portEl && !portEl.value) portEl.value = cocok.label;
          tampilOlt('Serial ' + sn + ' terdeteksi pada ONU ' + cocok.label + ' — port diisi otomatis.', 'var(--ok)');
        }
      }
    });
  }

  /* ------------------------------------------------ integrasi OLT */
  var oltSel = document.getElementById('f-olt_id');
  var oltPortEl = document.getElementById('f-olt_port');
  var oltList = document.getElementById('list-olt-port');
  var oltInfo = document.getElementById('olt-info');
  var oltRows = [];
  function tampilOlt(html, warna) {
    if (oltInfo) oltInfo.innerHTML = '<div class="small" style="color:' + (warna || 'var(--muted)') + '">' + html + '</div>';
  }
  function bacaOlt() {
    var id = oltSel && oltSel.value;
    if (!id) { tampilOlt('Pilih OLT terlebih dahulu.', 'var(--warn, #b45309)'); return; }
    tampilOlt('<span class="spin"></span> Membaca ONU dari OLT (bisa 5–15 detik)…');
    api('/admin/api/olt/' + id + '/onus').then(function (res) {
      if (!res.ok) { tampilOlt((res.message || 'Gagal membaca OLT') + ' — isi port manual bila perlu.', 'var(--danger)'); return; }
      oltRows = res.rows || [];
      if (oltList) {
        oltList.innerHTML = oltRows.filter(function (r) { return !r.terpakai; })
          .map(function (r) { return '<option value="' + r.label + '">' + (r.serial ? r.serial + ' · ' : '') + (r.state || '') + '</option>'; }).join('');
      }
      var dipakai = oltRows.filter(function (r) { return r.terpakai; }).length;
      tampilOlt(res.message + ' ' + dipakai + ' ONU sudah tertaut ke layanan.', dipakai ? 'var(--warn, #b45309)' : 'var(--ok)');
      var sn = serialEl && serialEl.value.trim().toUpperCase();
      if (sn) {
        var cocok = oltRows.find(function (r) { return r.serial && r.serial.toUpperCase() === sn; });
        if (cocok && oltPortEl && !oltPortEl.value) { oltPortEl.value = cocok.label; tampilOlt('Serial ' + sn + ' cocok dengan ONU ' + cocok.label + '.', 'var(--ok)'); }
      }
    });
  }
  var btnOlt = document.getElementById('btn-baca-olt');
  if (btnOlt) btnOlt.addEventListener('click', bacaOlt);
  if (oltSel) oltSel.addEventListener('change', function () { oltRows = []; if (oltList) oltList.innerHTML = ''; if (oltSel.value) bacaOlt(); });

  /* ------------------------------------------------ paket & harga */
  var paketSel = $('#f-paket_id');
  var tarifInput = $('#f-tarif');
  if (paketSel && tarifInput) {
    var hargaPaket = function () {
      var opt = paketSel.options[paketSel.selectedIndex];
      if (!opt) return '';
      var dari = opt.getAttribute('data-harga');
      if (dari && /^\d+$/.test(dari)) return dari;
      var m = /\(Rp\s?([\d.]+)\)/.exec(opt.textContent);
      return m ? m[1].replace(/\./g, '') : '';
    };
    /* Isi manual tetap dihormati: begitu admin mengetik harga sendiri, harga paket
       tidak lagi menimpanya. Selama belum diubah, harga mengikuti paket. */
    var tarifManual = false;
    var tarifAwal = tarifInput.value;
    tarifInput.addEventListener('input', function () {
      var harga = hargaPaket();
      tarifManual = !!tarifInput.value && tarifInput.value !== harga;
    });
    var terapkanHarga = function (paksa) {
      var harga = hargaPaket();
      if (!harga) return;
      if (paksa || !tarifManual) {
        tarifInput.value = harga;
        tarifInput.setAttribute('data-harga-paket', harga);
        tarifManual = false;
      }
      hitungSimulasi();
    };
    paketSel.addEventListener('change', function () { terapkanHarga(true); });
    // Saat halaman tampil: isi dari paket bila belum ada harga / masih sama dengan paket.
    if (paketSel.value) {
      var hargaAwal = hargaPaket();
      if (!tarifAwal || tarifAwal === tarifInput.getAttribute('data-harga-paket') || tarifAwal === hargaAwal) terapkanHarga(false);
      else tarifManual = true;
    }
  }
  var chkSemua = form.querySelector('input[name="tampilkan_semua_paket"]');
  function terapkanFilterPaket() {
    if (!paketSel) return;
    var semua = chkSemua && chkSemua.checked;
    $$('option', paketSel).forEach(function (opt) {
      if (!opt.value) return;
      var nonaktif = opt.getAttribute('data-nonaktif') === '1';
      opt.hidden = !semua && nonaktif;
      opt.disabled = !semua && nonaktif;
    });
  }
  if (chkSemua) { chkSemua.addEventListener('change', terapkanFilterPaket); terapkanFilterPaket(); }

  /* ------------------------------------------------ simulasi isolir */
  function tanggalIndo(d) {
    var bulan = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    return d.getDate() + ' ' + bulan[d.getMonth()] + ' ' + d.getFullYear();
  }
  /* Hitung tanggal isolir dengan aturan yang SAMA seperti server
     (src/lib/isolir.js → tanggalIsolirLayanan):
       • isolir_tanggal 1–31 → tanggal itu pada bulan jatuh tempo; bila lebih awal
         dari tanggal jatuh tempo dipakai bulan berikutnya (tanggal 31 di bulan
         pendek memakai hari terakhir bulan).
       • isolir_tanggal 0   → jatuh tempo + maks_hari_isolir. */
  /* ---------------------------------------------------------------
     BULAN PERTAMA JADWAL ISOLIR (sama seperti server):
     pelanggan baru mendapat satu bulan penuh dulu — pasang 16 Nov dengan
     Tanggal Isolir 16 → isolir pertama 16 Des. Pengecualian: bila
     “Buat Tagihan Saat Simpan” dicentang, tagihan periode berjalan sudah
     dibuat → jadwal memakai aturan lama (bulan berjalan).
     --------------------------------------------------------------- */
  function bulanMulaiIsolir(hariIsolir) {
    if (!(hariIsolir >= 1 && hariIsolir <= 31)) return '';
    var cek = form.querySelector('[name="buat_tagihan_saat_simpan"]');
    if (cek && cek.checked) return '';
    var daftar = (document.getElementById('f-tanggal_daftar') || {}).value || '';
    var m = /^(\d{4})-(\d{2})/.exec(String(daftar));
    var th; var bl;
    if (m) { th = parseInt(m[1], 10); bl = parseInt(m[2], 10); }
    else { var now2 = new Date(); th = now2.getFullYear(); bl = now2.getMonth() + 1; }
    th += Math.floor(bl / 12);
    bl = (bl % 12) + 1;
    return th + '-' + (bl < 10 ? '0' + bl : bl);
  }

  /** Tanggal isolir ke-`hari` pada periode 'YYYY-MM' (dibatasi hari terakhir bulan). */
  function tanggalDiPeriode(periode, hari) {
    var m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
    if (!m) return null;
    var th = parseInt(m[1], 10);
    var bl = parseInt(m[2], 10) - 1;
    var akhir = new Date(th, bl + 1, 0).getDate();
    return new Date(th, bl, Math.min(hari, akhir));
  }

  /**
   * Keterangan langsung di panel isolir: apa yang terjadi pada **bulan berjalan**
   * tergantung centang “Buat Tagihan Saat Simpan”.
   *   dicentang  → invoice bulan berjalan dibuat & jadwal isolir bulan ini aktif
   *   tidak      → tanpa invoice & tanpa isolir bulan ini (mulai bulan berikutnya)
   */
  function tulisStatusTagihan(tagihan, isolir, dasar, hariIsolir) {
    var box = document.getElementById('sim-tagihan-status');
    if (!box) return;
    var teksEl = box.querySelector('[data-teks-tagihan]') || box;
    var cek = form.querySelector('[name="buat_tagihan_saat_simpan"]');
    var aktif = !!(cek && cek.checked);
    var tglTagihan = tanggalIndo(tagihan);
    if (aktif) {
      box.setAttribute('data-jenis', 'ok');
      teksEl.innerHTML = '<strong>Buat Tagihan Saat Simpan = Ya.</strong> Invoice <strong>bulan berjalan</strong> '
        + '(' + tglTagihan + ') dibuat saat menyimpan. '
        + (hariIsolir >= 1
          ? 'Jadwal isolir bulan ini <strong>aktif</strong> — ' + tanggalIndo(isolir) + ' bila tagihan belum lunas.'
          : 'Isolir mengikuti jatuh tempo + maks hari (' + tanggalIndo(isolir) + ').');
    } else {
      box.setAttribute('data-jenis', 'warn');
      teksEl.innerHTML = '<strong>Buat Tagihan Saat Simpan = Tidak.</strong> Tidak ada invoice dan tidak ada isolir '
        + 'di bulan berjalan' + (hariIsolir >= 1
          ? ' — isolir pertama <strong>' + tanggalIndo(isolir) + '</strong> (bulan berikutnya).'
          : '.');
    }
  }

  function hitungSimulasi() {
    var tgl = parseInt((document.getElementById('f-jatuh_tempo') || {}).value, 10) || 1;
    var maks = parseInt((document.getElementById('f-maks_hari_isolir') || {}).value, 10) || 0;
    var hariIsolir = parseInt((document.getElementById('f-isolir_tanggal') || {}).value, 10) || 0;
    /* Periode tagihan PERTAMA = bulan tanggal daftar (invoice periode berjalan
       dibuat saat pelanggan disimpan). Dulu dipakai “bulan depan dari hari ini”,
       sehingga jadwal yang ditampilkan tidak sama dengan yang dihitung server. */
    var daftarTeks = (document.getElementById('f-tanggal_daftar') || {}).value || '';
    var md = /^(\d{4})-(\d{2})/.exec(String(daftarTeks));
    var now = new Date();
    var thDasar = md ? parseInt(md[1], 10) : now.getFullYear();
    var blDasar = md ? parseInt(md[2], 10) - 1 : now.getMonth();
    var akhirBulan = new Date(thDasar, blDasar + 1, 0).getDate();
    var tagihan = new Date(thDasar, blDasar, Math.min(tgl, akhirBulan));
    var isolir;
    var dasar;
    if (hariIsolir >= 1 && hariIsolir <= 31) {
      var th = tagihan.getFullYear();
      var bl = tagihan.getMonth();
      var akhir = new Date(th, bl + 1, 0).getDate();
      var tanggal = Math.min(hariIsolir, akhir);
      if (tanggal < tagihan.getDate()) {
        bl += 1;
        akhir = new Date(th, bl + 1, 0).getDate();
        tanggal = Math.min(hariIsolir, akhir);
      }
      isolir = new Date(th, bl, tanggal);
      dasar = '(tanggal ' + hariIsolir + ' setiap bulan)';
      /* Bulan isolir pertama: jangan pernah lebih awal dari tanggal isolir
         pada bulan itu (pelanggan baru dapat satu bulan penuh dulu). */
      var mulai = bulanMulaiIsolir(hariIsolir);
      if (mulai) {
        var minTgl = tanggalDiPeriode(mulai, hariIsolir);
        if (minTgl) {
          if (isolir < minTgl) isolir = minTgl;
          dasar = '(tanggal ' + hariIsolir + ' setiap bulan, mulai '
            + NAMA_BULAN_PANJANG[minTgl.getMonth()] + ' ' + minTgl.getFullYear() + ')';
        }
      }
    } else {
      isolir = new Date(tagihan.getTime() + maks * 86400000);
      dasar = '(' + maks + ' hari setelah jatuh tempo)';
    }
    var elTempo = $('#sim-tempo');
    var elTagihan = $('#sim-tagihan');
    var elIsolir = $('#sim-isolir');
    var elDasar = $('#sim-dasar');
    if (elTempo) elTempo.textContent = tgl;
    if (elTagihan) elTagihan.textContent = tanggalIndo(tagihan);
    if (elIsolir) elIsolir.textContent = tanggalIndo(isolir);
    if (elDasar) elDasar.textContent = dasar;
    tulisStatusTagihan(tagihan, isolir, dasar, hariIsolir);
    gambarJadwalIsolir(hariIsolir, maks, tgl);
  }

  /* --------- pratinjau 12 bulan: tanggal isolir tetap (1–31) setiap bulan ---
     Aturan SAMA dengan server (src/lib/isolir.js → tanggalIsolirLayanan):
     tanggal yang tidak ada pada suatu bulan dipakai HARI TERAKHIR bulan itu
     (31 → 28 di Februari, 29 pada tahun kabisat), lalu kembali ke 31 di Maret.
     Nilai yang dikirim/disimpan tidak diubah — hanya tampilan per bulannya. */
  var NAMA_BULAN_SINGKAT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  var NAMA_BULAN_PANJANG = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
    'September', 'Oktober', 'November', 'Desember'];
  var simJadwal = document.getElementById('sim-jadwal');

  function hariTerakhirBulan(tahun, bulan) {
    return new Date(tahun, bulan + 1, 0).getDate();
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function gambarJadwalIsolir(hariIsolir, maks, hariTempo) {
    var wadah = simJadwal ? simJadwal.querySelector('[data-jadwal-list]') : null;
    if (!wadah) return;
    var tetap = hariIsolir >= 1 && hariIsolir <= 31;
    /* Dasar pratinjau = bulan tanggal daftar (periode tagihan pertama), sama
       seperti perhitungan di atas — bukan “bulan ini”. */
    var daftarTeks2 = (document.getElementById('f-tanggal_daftar') || {}).value || '';
    var md2 = /^(\d{4})-(\d{2})/.exec(String(daftarTeks2));
    var now = new Date();
    var dasarTahun = md2 ? parseInt(md2[1], 10) : now.getFullYear();
    var dasarBulan = md2 ? parseInt(md2[2], 10) - 1 : now.getMonth();
    /* Pratinjau dimulai dari **bulan pertama isolir** bila pelanggan baru
       (bulan setelah tanggal daftar) — jadi baris pertama bukan bulan ini. */
    var mulai = bulanMulaiIsolir(hariIsolir);
    if (mulai) {
      var mk = /^(\d{4})-(\d{2})$/.exec(mulai);
      if (mk) {
        var mTh = parseInt(mk[1], 10);
        var mBl = parseInt(mk[2], 10) - 1;
        if (mTh > dasarTahun || (mTh === dasarTahun && mBl > dasarBulan)) {
          dasarTahun = mTh; dasarBulan = mBl;
        }
      }
    }
    var html = '';
    for (var i = 0; i < 12; i++) {
      var th = dasarTahun;
      var bl = dasarBulan + i;
      th += Math.floor(bl / 12);
      bl = bl % 12;
      var akhir = hariTerakhirBulan(th, bl);
      var tempoHari = Math.min(hariTempo || 1, akhir);
      var tagihan = new Date(th, bl, tempoHari);
      var tanggal;
      var disesuaikan = false;
      if (tetap) {
        var akhirIsolir = hariTerakhirBulan(tagihan.getFullYear(), tagihan.getMonth());
        var hari = Math.min(hariIsolir, akhirIsolir);
        if (hari < tagihan.getDate()) {
          tagihan = new Date(tagihan.getFullYear(), tagihan.getMonth() + 1, 1);
          akhirIsolir = hariTerakhirBulan(tagihan.getFullYear(), tagihan.getMonth());
          hari = Math.min(hariIsolir, akhirIsolir);
        }
        tanggal = new Date(tagihan.getFullYear(), tagihan.getMonth(), hari);
        disesuaikan = hari !== hariIsolir;
      } else {
        tanggal = new Date(tagihan.getTime() + (maks || 0) * 86400000);
      }
      html += '<span class="jadwal-chip' + (disesuaikan ? ' disesuaikan' : '') + '"'
        + ' title="' + (disesuaikan
          ? 'tanggal ' + hariIsolir + ' tidak ada di bulan ini — dipakai tanggal ' + tanggal.getDate()
          : (tetap ? 'tanggal ' + hariIsolir + ' setiap bulan' : maks + ' hari setelah jatuh tempo')) + '">'
        + '<span class="jc-bulan">' + NAMA_BULAN_SINGKAT[tanggal.getMonth()] + ' ' + tanggal.getFullYear() + '</span>'
        + '<span class="jc-tgl">' + tanggal.getDate() + '</span>'
        + (disesuaikan ? '<span class="jc-tanda">hari terakhir</span>' : '')
        + '</span>';
    }
    wadah.innerHTML = html;
  }
  ['f-jatuh_tempo', 'f-maks_hari_isolir', 'f-isolir_tanggal', 'f-tanggal_daftar'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('input', hitungSimulasi);
    if (el) el.addEventListener('change', hitungSimulasi);
  });
  /* Centang “Buat Tagihan Saat Simpan” mengubah jadwal isolir pertama
     (dicentang = aturan lama / bulan berjalan), jadi simulasi ikut dihitung ulang. */
  var cekTagihan = form.querySelector('[name="buat_tagihan_saat_simpan"]');
  if (cekTagihan) cekTagihan.addEventListener('change', hitungSimulasi);
  /* Sorot kotak centang saat mengubah jadwal (efeknya besar). */
  if (cekTagihan) {
    cekTagihan.addEventListener('change', function () {
      var lbl = cekTagihan.closest('.chk') || cekTagihan.parentNode;
      if (lbl && lbl.classList) {
        lbl.classList.toggle('chk-aktif-tinggi', cekTagihan.checked);
      }
    });
  }
  hitungSimulasi();
  // Auto Isolir = Tidak → tanggal isolir tidak dipakai; beri petunjuk visual.
  var selAuto = document.getElementById('f-auto_isolir');
  var boxSim = document.getElementById('isolir-simulasi');
  function tandaiAuto() {
    if (!selAuto || !boxSim) return;
    var mati = selAuto.value === '0';
    boxSim.style.opacity = mati ? '0.55' : '1';
    boxSim.setAttribute('data-auto', mati ? '0' : '1');
  }
  if (selAuto) { selAuto.addEventListener('change', tandaiAuto); tandaiAuto(); }

  /* ------------------------------ kode unik: melanjutkan nomor per PAKET
   *
   * Penomoran dipisah sesuai paket (mis. paket 15 Mbps 1 → 2 → 3, paket lain
   * punya urutan sendiri). Nomor diambil dari server untuk paket yang sedang
   * dipilih dan diisi ulang setiap paket diganti — kecuali admin sudah
   * mengetik nomornya sendiri (ketikan admin tidak pernah ditimpa).
   */
  var kodeUnikEl = document.getElementById('f-kode_unik_manual');
  var kodeUnikOtomatis = kodeUnikEl ? String(kodeUnikEl.value || '') : '';

  function hintKodeUnik(res) {
    if (!kodeUnikEl) return;
    var hint = kodeUnikEl.parentElement && kodeUnikEl.parentElement.querySelector('.fld-hint');
    if (!hint) return;
    hint.innerHTML = 'Terisi otomatis <strong>melanjutkan nomor terakhir paket yang dipilih</strong>'
      + (res && res.paket ? ' (' + res.paket + ')' : '')
      + (res && res.terakhir ? ' (terakhir dipakai: ' + res.terakhir + ')' : '')
      + (res ? ' → berikutnya ' + res.kode : '')
      + '. <strong>Isi 0 = tetap dilanjutkan otomatis.</strong>';
    var berikut = document.querySelectorAll('[data-kode-unik-berikut]');
    for (var i = 0; i < berikut.length; i++) {
      if (res && res.kode != null) berikut[i].textContent = res.kode;
    }
  }

  function ambilKodeUnik() {
    if (!kodeUnikEl) return;
    var paketId = paketSel ? paketSel.value : '';
    var nilaiSkr = String(kodeUnikEl.value || '').trim();
    // Paket belum dipilih → jangan menebak nomor (nomor milik paket lain bisa
    // bentrok saat disimpan). Server otomatis melanjutkan nomor bila kosong.
    if (!paketId) {
      if (!nilaiSkr || nilaiSkr === kodeUnikOtomatis) {
        kodeUnikEl.value = '';
        kodeUnikOtomatis = '';
      }
      return;
    }
    api('/admin/api/kode-unik?paket_id=' + encodeURIComponent(paketId))
      .then(function (res) {
        if (!res || !res.ok) return;
        hintKodeUnik(res);
        // Timpa hanya bila field masih kosong/0 atau masih berisi nomor otomatis
        // sebelumnya — nomor yang diketik manual oleh admin dibiarkan.
        var nilai = String(kodeUnikEl.value || '').trim();
        if (!nilai || nilai === '0' || nilai === kodeUnikOtomatis) {
          kodeUnikEl.value = res.kode;
          kodeUnikOtomatis = String(res.kode);
        }
      });
  }

  if (kodeUnikEl) {
    ambilKodeUnik();
    // Saat admin mengetik nomor sendiri, hentikan pengisian otomatis berikutnya.
    kodeUnikEl.addEventListener('input', function () {
      var nilai = String(kodeUnikEl.value || '').trim();
      if (nilai && nilai !== kodeUnikOtomatis) kodeUnikOtomatis = '';
      if (nilai === '0') kodeUnikOtomatis = '0';
    });
    if (paketSel) paketSel.addEventListener('change', ambilKodeUnik);
  }

  /* ------------------------------------------------ port ODP */
  var odpSel = $('#f-odp_id');
  var portSel = $('#f-port_odp');
  function muatPort() {
    if (!odpSel || !portSel) return;
    var id = odpSel.value;
    if (!id) {
      portSel.innerHTML = '<option value="">Pilih ODP dulu</option>';
      portSel.disabled = true;
      return;
    }
    portSel.disabled = true;
    portSel.innerHTML = '<option value="">Memuat port…</option>';
    api('/admin/api/odp/' + id + '/ports').then(function (res) {
      if (!res.ok) {
        portSel.innerHTML = '<option value="">' + (res.message || 'Gagal memuat port') + '</option>';
        return;
      }
      var html = '<option value="">Tanpa port</option>';
      res.ports.forEach(function (p) {
        var label = 'Port ' + p.port + (p.terpakai ? ' — ' + p.pelanggan + (p.milik_sendiri ? ' (layanan ini)' : '') : ' — kosong');
        html += '<option value="' + p.port + '"' + (p.terpakai && !p.milik_sendiri ? ' disabled data-terpakai="1"' : '') + '>' + label + '</option>';
      });
      portSel.innerHTML = html;
      portSel.disabled = false;
      var hint = portSel.parentElement && portSel.parentElement.querySelector('.fld-hint');
      if (hint) hint.textContent = 'Terpakai ' + res.terpakai + ' dari ' + res.odp.kapasitas + ' port pada ' + res.odp.kode + '.';
      var current = portSel.getAttribute('data-current');
      if (current) portSel.value = current;
    });
  }
  if (odpSel) { odpSel.addEventListener('change', muatPort); muatPort(); }

  /* ------------------------------------------------ peta titik koordinat */
  var btnPeta = $('#btn-peta');
  var petaWrap = $('#peta-picker');
  var mapInput = null;
  var markerInput = null;
  function isiKoordinat(lat, lng) {
    var latEl = document.getElementById('f-latitude');
    var lngEl = document.getElementById('f-longitude');
    var koord = document.getElementById('f-koordinat');
    if (latEl) latEl.value = lat.toFixed(7);
    if (lngEl) lngEl.value = lng.toFixed(7);
    if (koord) koord.value = lat.toFixed(7) + ',' + lng.toFixed(7);
  }
  function bukaPeta() {
    if (!petaWrap || !window.L) return;
    var tampil = petaWrap.style.display !== 'none';
    petaWrap.style.display = tampil ? 'none' : 'block';
    if (tampil) return;
    var koord = document.getElementById('f-koordinat');
    var m = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec((koord && koord.value) || '');
    var lat = m ? parseFloat(m[1]) : -6.9175;
    var lng = m ? parseFloat(m[2]) : 107.6191;
    if (!mapInput) {
      mapInput = window.L.map('map-input').setView([lat, lng], m ? 16 : 11);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(mapInput);
      markerInput = window.L.marker([lat, lng]).addTo(mapInput);
      mapInput.on('click', function (e) {
        markerInput.setLatLng(e.latlng);
        isiKoordinat(e.latlng.lat, e.latlng.lng);
      });
    } else {
      mapInput.setView([lat, lng], m ? 16 : 11);
      markerInput.setLatLng([lat, lng]);
    }
    setTimeout(function () { mapInput.invalidateSize(); }, 200);
  }
  if (btnPeta) btnPeta.addEventListener('click', bukaPeta);

  var koordEl = document.getElementById('f-koordinat');
  if (koordEl) {
    koordEl.addEventListener('blur', function () {
      var m = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(koordEl.value || '');
      if (!m) return;
      var latEl = document.getElementById('f-latitude');
      var lngEl = document.getElementById('f-longitude');
      if (latEl && !latEl.value) latEl.value = parseFloat(m[1]).toFixed(7);
      if (lngEl && !lngEl.value) lngEl.value = parseFloat(m[2]).toFixed(7);
    });
  }
  var latEl = document.getElementById('f-latitude');
  var lngEl = document.getElementById('f-longitude');
  [latEl, lngEl].forEach(function (el) {
    if (!el) return;
    el.addEventListener('blur', function () {
      if (!latEl.value || !lngEl.value || !koordEl) return;
      koordEl.value = parseFloat(latEl.value).toFixed(7) + ',' + parseFloat(lngEl.value).toFixed(7);
    });
  });

  /* ------------------------------------------------ saran user PPPoE */
  var userEl = document.getElementById('f-pppoe_user');
  if (userEl) {
    userEl.addEventListener('focus', function () {
      if (userEl.value || userEl.getAttribute('data-saran') === '1') return;
      userEl.setAttribute('data-saran', '1');
      api('/admin/api/pppoe-saran').then(function (res) {
        if (res.ok && !userEl.value) {
          userEl.placeholder = 'saran: ' + res.user;
          var passEl = document.getElementById('f-pppoe_pass');
          if (passEl && !passEl.value) passEl.placeholder = 'saran: ' + res.password;
        }
      });
    });
  }

  /* ------------- ODP terdekat: jarak JALUR JALAN + rute + Street View --------- */
  var btnOdp = document.getElementById('btn-odp-terdekat');
  var infoOdp = document.getElementById('odp-terdekat-info');
  var lapisanRute = null;   // polyline jalur jalan di peta input
  var hasilTerakhir = null; // balasan /api/odp-terdekat terakhir (untuk Street View)

  function koordinatSekarang() {
    var k = document.getElementById('f-koordinat');
    if (k && k.value.trim()) return k.value.trim();
    var la = document.getElementById('f-latitude');
    var ln = document.getElementById('f-longitude');
    if (la && ln && la.value && ln.value) return la.value + ',' + ln.value;
    return '';
  }

  /** Gambar jalur jalan (geometri dari OSRM) di peta input bila peta terbuka. */
  function gambarRute(geometri, odpKoordinat, titikPelanggan) {
    if (!mapInput || !window.L) return;
    if (lapisanRute) { mapInput.removeLayer(lapisanRute); lapisanRute = null; }
    var titikAwal = titikPelanggan || koordinatSekarang();
    var m = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(titikAwal || '');
    var tujuan = odpKoordinat || '';
    var md = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(String(tujuan));
    var garis = Array.isArray(geometri) && geometri.length
      ? geometri
      : (m && md ? [[parseFloat(m[1]), parseFloat(m[2])], [parseFloat(md[1]), parseFloat(md[2])]] : []);
    if (!garis.length) return;
    lapisanRute = window.L.polyline(garis, { color: '#4f46e5', weight: 5, opacity: .85 }).addTo(mapInput);
    if (md) {
      window.L.circleMarker([parseFloat(md[1]), parseFloat(md[2])], {
        radius: 7, color: '#0ea5e9', fillColor: '#0ea5e9', fillOpacity: .9, weight: 2
      }).addTo(mapInput).bindTooltip('ODP tujuan');
    }
    try { mapInput.fitBounds(lapisanRute.getBounds(), { padding: [24, 24] }); } catch (e) { /* diabaikan */ }
  }

  /** Panel Street View (embed Google, tanpa API key) untuk satu koordinat. */
  function tampilStreetView(kode, sv) {
    var panel = document.getElementById('odp-streetview');
    if (!panel || !sv) return;
    panel.style.display = 'block';
    panel.innerHTML = '<div class="sv-head"><strong>Street View — sekitar ' + kode + '</strong>'
      + '<span class="row" style="gap:6px">'
      + '<a class="btn btn-xs btn-ghost" href="' + sv.buka + '" target="_blank" rel="noopener">Buka di tab baru</a>'
      + '<button class="btn btn-xs btn-ghost" type="button" data-tutup-sv>Tutup</button></span></div>'
      + '<div class="sv-frame"><iframe src="' + sv.embed + '" loading="lazy" referrerpolicy="no-referrer-when-downgrade"'
      + ' title="Street View ' + kode + '" allowfullscreen></iframe></div>'
      + '<p class="small muted" style="margin:6px 0 0">Street View berasal dari Google Maps; bila kosong, jaringan/izin'
      + ' browser memblokir iframe — gunakan tombol “Buka di tab baru”.</p>';
    var tutup = panel.querySelector('[data-tutup-sv]');
    if (tutup) tutup.addEventListener('click', function () { panel.style.display = 'none'; panel.innerHTML = ''; });
  }

  /** Tombol rute ke ODP tertentu (dari baris tabel) → gambar jalur + tampilkan info. */
  function ambilRute(id) {
    var titik = koordinatSekarang();
    if (!titik) { infoOdp.innerHTML = '<div class="alert info">Isi koordinat calon pelanggan dulu.</div>'; return; }
    var url = (btnOdp.getAttribute('data-rute-url') || '/admin/api/rute-odp')
      + '?koordinat=' + encodeURIComponent(titik) + '&odp_id=' + encodeURIComponent(id);
    var status = document.getElementById('rute-status');
    if (status) status.innerHTML = '<span class="small muted">Menghitung jalur jalan…</span>';
    fetch(url, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        var pesan = (!j || (!j.geometri && !j.ok)) ? ((j && j.message) || 'Rute tidak tersedia.') : '';
        // Pastikan peta dalam keadaan terbuka sebelum jalur digambar.
        if (petaWrap && petaWrap.style.display === 'none') bukaPeta();
        if (j && (j.geometri || j.ok)) {
          gambarRute(j.geometri, j.odp && j.odp.koordinat, titik);
          tampilStreetView(j.odp ? j.odp.kode : '', j.streetview);
        }
        var isi = pesan
          ? '<div class="alert info">' + pesan + '</div>'
          : '<div class="alert info">Jalur ke <strong>' + (j.odp ? j.odp.kode : 'ODP') + '</strong>: '
            + j.jarak_teks + (j.durasi_teks ? ' · ±' + j.durasi_teks : '')
            + ' <span class="small muted">(' + (j.sumber === 'osrm' ? 'jalur jalan' : 'garis lurus') + ')</span>'
            + (j.maps_url ? ' · <a href="' + j.maps_url + '" target="_blank" rel="noopener">Buka rute Google Maps</a>' : '')
            + '</div>';
        if (status) status.innerHTML = isi;
        else infoOdp.insertAdjacentHTML('afterbegin', isi);
      })
      .catch(function (e) {
        var st2 = document.getElementById('rute-status');
        if (st2) st2.innerHTML = '<div class="alert info">Gagal menghitung rute: ' + e.message + '</div>';
      });
  }

  if (btnOdp && infoOdp) {
    btnOdp.addEventListener('click', function () {
      var titik = koordinatSekarang();
      if (!titik) {
        infoOdp.innerHTML = '<div class="alert info">Isi Latitude/Longitude (atau klik peta) dulu agar jarak ke ODP bisa dihitung.</div>';
        return;
      }
      var areaSel = document.getElementById('f-area_id');
      var url = (btnOdp.getAttribute('data-url') || '/admin/api/odp-terdekat')
        + '?koordinat=' + encodeURIComponent(titik)
        + (areaSel && areaSel.value ? '&area_id=' + encodeURIComponent(areaSel.value) : '')
        + '&limit=5';
      infoOdp.innerHTML = '<p class="small muted">Menghitung jarak jalur jalan ke ODP…</p>';
      fetch(url, { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j || !j.ok) {
            infoOdp.innerHTML = '<div class="alert info">' + (j && j.message ? j.message : 'Tidak ada ODP berkoordinat.') + '</div>';
            return;
          }
          hasilTerakhir = j;
          var p = j.pilihan;
          var html = '<div class="card" style="margin:0"><div class="card-body">'
            + '<h4 class="small muted" style="text-transform:uppercase;margin-bottom:6px">Rekomendasi ODP terdekat</h4>'
            + '<p style="margin:0 0 6px"><strong>' + (p ? p.kode + ' — ' + p.jarak_teks : '-') + '</strong>'
            + (p && p.durasi_teks ? ' · ±' + p.durasi_teks : '')
            + (p ? ' · ' + p.sisa + '/' + p.kapasitas + ' port tersedia' : '') + '</p>'
            + '<p class="small muted" style="margin:0 0 10px">' + (j.message || '') + '</p>'
            + '<div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:10px">'
            + (p && p.maps_url ? '<a class="btn btn-xs btn-ghost" href="' + p.maps_url + '" target="_blank" rel="noopener">Rute Google Maps</a>' : '')
            + (p && p.streetview ? '<button class="btn btn-xs btn-ghost" type="button" data-sv-odp="' + p.id + '">Street View</button>' : '')
            + (p ? '<button class="btn btn-xs btn-primary" type="button" data-pilih-odp="' + p.id + '">Pilih ' + p.kode + '</button>' : '')
            + '</div>'
            + '<div class="table-wrap"><table class="table"><thead><tr><th>ODP</th><th>Jarak jalan</th><th>Waktu</th><th>Port</th><th></th></tr></thead><tbody>'
            + (j.daftar || []).map(function (d) {
              return '<tr><td><strong class="mono">' + d.kode + '</strong><span class="sub">' + (d.nama || '') + '</span></td>'
                + '<td><strong>' + d.jarak_teks + '</strong><span class="sub">garis lurus ' + d.jarak_lurus_teks + '</span></td>'
                + '<td>' + (d.durasi_teks || '-') + '</td>'
                + '<td>' + d.sisa + '/' + d.kapasitas + '<span class="sub">' + d.keterangan + '</span></td>'
                + '<td><div class="acts">'
                + '<button type="button" class="act" title="Lihat rute" data-rute-odp="' + d.id + '">Rute</button>'
                + '<button type="button" class="btn btn-xs btn-ghost" data-pilih-odp="' + d.id + '">Pilih</button>'
                + '</div></td></tr>';
            }).join('')
            + '</tbody></table></div>'
            + '<p class="small muted" style="margin:8px 0 0">Jarak &amp; waktu mengikuti <strong>jalur jalan</strong> '
            + (j.sumber === 'osrm' ? '(OSRM)' : '(routing tidak tersedia — memakai garis lurus)') + '. Klik “Rute” untuk melihat jalurnya di peta.</p>'
            + '<div id="rute-status" style="margin-top:8px"></div>'
            + '<div id="odp-streetview" class="sv-panel" style="display:none"></div>'
            + '</div></div>';
          infoOdp.innerHTML = html;

          if (p) {
            // Buka peta lebih dulu supaya jalur langsung terlihat, lalu gambar.
            if (petaWrap && petaWrap.style.display === 'none') bukaPeta();
            gambarRute(j.rute && j.rute.geometri, p.koordinat, titik);
            setTimeout(function () { gambarRute(j.rute && j.rute.geometri, p.koordinat, titik); }, 300);
          }
        })
        .catch(function (e) {
          infoOdp.innerHTML = '<div class="alert info">Gagal menghitung jarak: ' + e.message + '</div>';
        });
    });

    // Delegasi klik untuk tombol di dalam panel (Pilih / Rute / Street View).
    infoOdp.addEventListener('click', function (e) {
      var pilih = e.target.closest('[data-pilih-odp]');
      if (pilih) {
        var sel = document.getElementById('f-odp_id');
        if (sel) {
          sel.value = pilih.getAttribute('data-pilih-odp');
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        var infoAfter = infoOdp.querySelector('.alert');
        if (infoAfter) infoAfter.textContent = 'ODP dipilih. Pilih port ODP sesuai kebutuhan.';
        return;
      }
      var ruteBtn = e.target.closest('[data-rute-odp]');
      if (ruteBtn) { e.preventDefault(); ambilRute(ruteBtn.getAttribute('data-rute-odp')); return; }
      var sv = e.target.closest('[data-sv-odp]');
      if (sv) {
        var idSv = sv.getAttribute('data-sv-odp');
        var acuan = hasilTerakhir || {};
        var entri = (acuan.daftar || []).filter(function (d) { return String(d.id) === String(idSv); })[0];
        var data = entri || acuan.pilihan;
        if (!data || !data.streetview) {
          var panelKosong = document.getElementById('odp-streetview');
          if (panelKosong) {
            panelKosong.style.display = 'block';
            panelKosong.innerHTML = '<div class="alert info">ODP ini belum punya koordinat sehingga Street View tidak tersedia.</div>';
          }
          return;
        }
        tampilStreetView(data.kode, data.streetview);
        return;
      }
    });
  }

  /* konfirmasi sebelum simpan */
  form.addEventListener('submit', function (e) {
    var submit = e.submitter;
    if (submit && submit.hasAttribute('data-confirm') && !window.confirm(submit.getAttribute('data-confirm'))) {
      e.preventDefault();
    }
  });
})();

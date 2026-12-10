/* BillingNet — kartu "Konfigurasi Mikrotik" pada form layanan.
   Semua daftar user/profil diambil dari ROUTER AKTIF (bukan data statis):
   - Cek user di Mikrotik  → GET /admin/api/mikrotik/:id/secrets
   - Ambil Realtime        → sama, tetapi ?fresh=1 (abaikan cache)
   - Memilih user di Daftar User mengisi Profil, Profil Mikrotik, dan User Mikrotik. */
(function () {
  'use strict';

  var form = document.querySelector('form[action*="/admin/layanan"]');
  if (!form || !document.getElementById('f-mikrotik_id')) return;

  var $ = function (sel) { return document.querySelector(sel); };
  var routerSel = $('#f-mikrotik_id');
  var btnCekRouter = $('#btn-cek-router');
  var statusEl = $('#router-status');
  var chk = $('#chk-sinkron');
  var btnCekUser = $('#btn-cek-user');
  var btnRealtime = $('#btn-realtime');
  var daftar = $('#daftar-user');
  var profilSel = $('#f-profil_label');
  var profilRouterEl = $('#f-profile_router');   // <select> profil dari router aktif
  var kodeEl = $('#kode-layanan-edit');          // No. layanan yang sedang diedit
  var userEl = $('#f-pppoe_user');
  var hasilUser = $('#user-result');
  var cacheInfo = $('#cache-info');
  var hint = $('#sinkron-hint');
  var mtAction = $('#mt-action');
  var radioSync = $('#pilih-sync');
  var radioBaru = $('#pilih-baru');
  var btnPanduan = $('#btn-panduan');
  var panduan = $('#panduan-mikrotik');
  var btnPanduanTutup = $('#btn-panduan-tutup');

  var state = {
    secrets: [], profiles: [], dimuat: false,
    profilAwal: profilSel ? profilSel.value : 'default',
    // Nilai user yang diisi OTOMATIS (No. layanan) — boleh ditimpa saat No. layanan berubah,
    // tetapi tidak boleh menimpa user yang sudah diketik admin sendiri.
    userOtomatis: ''
  };

  function nomorLayanan() {
    return kodeEl ? String(kodeEl.value || '').trim() : '';
  }

  var base = '';
  var link = document.querySelector('link[href*="/assets/css/app.css"]');
  if (link) base = String(link.getAttribute('href')).split('/assets/css/app.css')[0];

  function api(path) {
    return fetch(base + path, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .catch(function (err) { return { ok: false, message: err.message }; });
  }

  function setStatus(teks, jenis) {
    if (!statusEl) return;
    statusEl.setAttribute('data-state', jenis || 'idle');
    statusEl.textContent = teks;
  }

  function pesan(html, jenis) {
    if (!hasilUser) return;
    hasilUser.innerHTML = html
      ? '<span style="color:' + (jenis === 'ok' ? 'var(--ok)' : jenis === 'err' ? 'var(--danger)' : 'var(--muted)') + '">' + html + '</span>'
      : '';
  }

  function infoCache(teks) {
    if (cacheInfo) cacheInfo.textContent = teks;
  }

  /* ------------------------------------------------------- daftar user */
  function isiDaftarUser() {
    if (!daftar) return;
    var terpilih = ((userEl && userEl.value.trim()) || daftar.getAttribute('data-current') || '').toLowerCase();
    if (!state.secrets.length) {
      daftar.innerHTML = '<option value="">— belum ada user dari router —</option>';
      return;
    }
    var html = '<option value="">— pilih user dari router —</option>';
    state.secrets.forEach(function (s) {
      var label = s.name + (s.profile ? '  ·  ' + s.profile : '') + (s.disabled ? '  (nonaktif)' : '');
      html += '<option value="' + String(s.name).replace(/"/g, '&quot;') + '"' +
        (s.name.toLowerCase() === terpilih ? ' selected' : '') + '>' + label + '</option>';
    });
    daftar.innerHTML = html;
  }

  function daftarProfil() {
    var list = state.profiles.slice();
    var semua = [state.profilAwal, profilSel && profilSel.value, profilRouterEl && profilRouterEl.value]
      .filter(Boolean);
    semua.forEach(function (p) { if (list.indexOf(p) === -1) list.unshift(p); });
    return list;
  }

  function isiProfil(pilih) {
    var list = daftarProfil();
    if (!list.length) list = ['default'];
    if (profilSel) {
      var nilai = pilih || profilSel.getAttribute('data-current') || profilSel.value || list[0];
      if (list.indexOf(nilai) === -1) list.unshift(nilai);
      profilSel.innerHTML = list.map(function (p) {
        return '<option value="' + String(p).replace(/"/g, '&quot;') + '"' + (p === nilai ? ' selected' : '') + '>' + p + '</option>';
      }).join('');
      profilSel.setAttribute('data-current', nilai);
    }
  }

  /** Isi <select> Profil Mikrotik dengan profil yang benar-benar ada di router aktif. */
  function isiProfilRouter(pilih) {
    if (!profilRouterEl) return;
    var list = state.profiles.slice();
    var nilai = pilih || profilRouterEl.getAttribute('data-current') || profilRouterEl.value || 'default';
    if (list.indexOf(nilai) === -1) list.unshift(nilai);
    if (!list.length) list = ['default'];
    profilRouterEl.innerHTML = list.map(function (p) {
      return '<option value="' + String(p).replace(/"/g, '&quot;') + '"' + (p === nilai ? ' selected' : '') + '>' + p + '</option>';
    }).join('');
    profilRouterEl.setAttribute('data-current', nilai);
  }

  /* --------------------------------------------------------- muat data */
  function muatData(fresh) {
    var id = routerSel && routerSel.value;
    if (!id) { pesan('Pilih Router Aktif terlebih dahulu.', 'err'); infoCache('Router belum dipilih.'); return Promise.resolve(); }
    pesan('Membaca user & profil dari router aktif…');
    infoCache(fresh ? 'Mengambil data terbaru dari router…' : 'Memuat data dari router…');
    var q = fresh ? '?fresh=1' : '';
    return Promise.all([
      api('/admin/api/mikrotik/' + id + '/secrets' + q),
      api('/admin/api/mikrotik/' + id + '/profiles' + q)
    ]).then(function (hasil) {
      var sec = hasil[0] || {};
      var prof = hasil[1] || {};
      state.secrets = sec.ok ? (sec.secrets || []) : [];
      state.profiles = prof.ok ? (prof.profiles || []) : [];
      state.dimuat = true;
      isiDaftarUser();
      isiProfil();
      isiProfilRouter();

      if (!sec.ok) {
        infoCache('Gagal memuat user dari router.');
        pesan(sec.message || 'Gagal membaca user dari router.', 'err');
        return;
      }
      var waktu = 'baru saja';
      if (sec.fromCache && typeof sec.age === 'number') {
        var menit = Math.floor(sec.age / 60);
        waktu = menit >= 1 ? menit + ' menit yang lalu' : Math.max(1, Math.round(sec.age)) + ' detik yang lalu';
      }
      infoCache('Data diambil dari ' + (sec.fromCache ? 'cache router update ' + waktu : 'router aktif (langsung)') + '.');
      var info = 'Router aktif mengembalikan ' + state.secrets.length + ' user PPPoE dan ' + state.profiles.length + ' profil.';
      var terpilih = state.secrets.filter(function (s) {
        return s.name.toLowerCase() === ((userEl && userEl.value) || '').toLowerCase();
      })[0];
      if (terpilih) info += ' User ' + terpilih.name + ' sudah ada — mode Sinkronisasi User tidak mengubah password.';
      pesan(info, 'ok');
    });
  }

  /* -------------------------------------------------------- cek koneksi */
  function cekRouter() {
    var id = routerSel && routerSel.value;
    if (!id) { setStatus('Belum dicek', 'idle'); return Promise.resolve(null); }
    setStatus('Menghubungi router…', 'idle');
    return api('/admin/api/mikrotik/' + id + '/status').then(function (res) {
      if (res.ok) {
        var versi = res.version ? String(res.version).replace(/\s*\(.*\)/, '') : '';
        setStatus('Terhubung' + (versi ? ' (' + versi + ')' : ''), 'ok');
      } else {
        setStatus(res.message || 'Gagal terhubung', 'err');
      }
      return res;
    });
  }

  if (btnCekRouter) btnCekRouter.addEventListener('click', function () { cekRouter(); });
  if (routerSel) {
    routerSel.addEventListener('change', function () {
      state.secrets = []; state.profiles = []; state.dimuat = false;
      pesan('');
      if (routerSel.value) {
        cekRouter().then(function () { return muatData(false); });
      } else {
        setStatus('Belum dicek', 'idle');
        infoCache('Router belum dipilih.');
        isiDaftarUser();
      }
    });
    if (routerSel.value) { cekRouter().then(function () { return muatData(false); }); }
  }
  if (btnCekUser) btnCekUser.addEventListener('click', function () { muatData(false); });
  if (btnRealtime) btnRealtime.addEventListener('click', function () {
    var teksAwal = btnRealtime.innerHTML;
    muatData(true).then(function () {
      btnRealtime.innerHTML = teksAwal.replace('Ambil Realtime', 'Diperbarui');
      setTimeout(function () { btnRealtime.innerHTML = teksAwal; }, 1600);
    });
  });

  /* --------------------------------- pilih user → isi Profil & User Mikrotik */
  if (daftar) {
    daftar.addEventListener('change', function () {
      var nama = daftar.value;
      if (!nama) return;
      if (userEl) userEl.value = nama;
      var s = null;
      for (var i = 0; i < state.secrets.length; i++) {
        if (state.secrets[i].name === nama) { s = state.secrets[i]; break; }
      }
      if (s && s.profile) {
        isiProfil(s.profile);
        if (profilRouterEl) profilRouterEl.value = s.profile;
      }
      if (s && s.disabled) pesan('User ' + nama + ' ada di router tetapi NONAKTIF (disabled).', 'err');
      else if (s) pesan('User ' + nama + ' dipilih · profil ' + (s.profile || 'default') + '.', 'ok');
    });
  }

  /**
   * Mode “Buat User Baru”: User Mikrotik diisi otomatis dengan No. layanan yang
   * sedang diedit (mis. ckn00001). Nilai hanya ditimpa bila field masih kosong
   * atau masih berisi nilai otomatis sebelumnya — ketikan admin tidak diubah.
   */
  function isiUserOtomatis(paksa) {
    if (!userEl) return;
    var kode = nomorLayanan();
    if (!kode) return;
    var sekarang = String(userEl.value || '').trim();
    if (paksa || !sekarang || sekarang === state.userOtomatis) {
      userEl.value = kode;
      state.userOtomatis = kode;
    }
  }

  /* ------------------------------- checkbox + radio → aksi ke router */
  function sinkronkanState() {
    var aktif = !!(chk && chk.checked);
    var mode = radioBaru && radioBaru.checked ? 'baru' : 'sinkron';
    if (mtAction) mtAction.value = aktif ? mode : '';
    if (mode === 'baru') isiUserOtomatis(false);
    form.classList.toggle('mt-sinkron-on', aktif);
    if (hint) {
      if (!aktif) {
        hint.textContent = 'Centang “Ganti koneksi / sinkronisasi user” agar user & profil ditulis ke router saat layanan disimpan.';
      } else if (mode === 'baru') {
        hint.textContent = 'Saat disimpan: aplikasi MEMBUAT user baru di router (PPPoE secret / hotspot / static) dengan profil di atas.';
      } else {
        hint.textContent = 'Saat disimpan: aplikasi hanya menautkan user yang sudah ada di router (password tidak diubah).';
      }
    }
  }
  if (chk) chk.addEventListener('change', sinkronkanState);
  if (radioSync) radioSync.addEventListener('change', sinkronkanState);
  if (radioBaru) radioBaru.addEventListener('change', function () {
    if (radioBaru.checked) isiUserOtomatis(false);
    sinkronkanState();
  });
  // No. layanan diubah (mis. diganti manual) → ikuti selama field user masih otomatis.
  var kodeInput = $('#f-kode');
  if (kodeInput) {
    kodeInput.addEventListener('input', function () {
      if (kodeEl) kodeEl.value = kodeInput.value.trim();
      if (radioBaru && radioBaru.checked) isiUserOtomatis(false);
    });
  }
  // Saat halaman edit dibuka dalam mode Buat User Baru, user langsung terisi No. layanan.
  if (radioBaru && radioBaru.checked) isiUserOtomatis(false);
  sinkronkanState();

  /* Dua field profil selalu sinkron: memilih salah satu langsung mengisi yang lain. */
  if (profilSel) {
    profilSel.addEventListener('change', function () {
      if (profilRouterEl && profilSel.value) {
        if (!state.profiles.length || state.profiles.indexOf(profilSel.value) !== -1) {
          isiProfilRouter(profilSel.value);
        }
      }
    });
  }
  if (profilRouterEl) {
    profilRouterEl.addEventListener('change', function () {
      if (profilSel && profilRouterEl.value) isiProfil(profilRouterEl.value);
    });
  }

  /* ------------------------------------------------------------ panduan */
  function bukaPanduan(open) {
    if (!panduan) return;
    panduan.hidden = !open;
    if (open && panduan.scrollIntoView) panduan.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  if (btnPanduan) btnPanduan.addEventListener('click', function () { bukaPanduan(panduan && panduan.hidden); });
  if (btnPanduanTutup) btnPanduanTutup.addEventListener('click', function () { bukaPanduan(false); });

  /* ------------------------------------------------- validasi saat simpan */
  form.addEventListener('submit', function (e) {
    if (!chk || !chk.checked) return;
    if (userEl && !userEl.value.trim()) {
      e.preventDefault();
      pesan('Isi User Mikrotik dulu (pilih dari Daftar User) sebelum menyinkronkan ke router.', 'err');
      if (daftar && daftar.focus) daftar.focus();
      return;
    }
    if (radioBaru && radioBaru.checked && state.dimuat) {
      var ada = state.secrets.some(function (s) { return s.name.toLowerCase() === userEl.value.trim().toLowerCase(); });
      if (ada) pesan('User ' + userEl.value.trim() + ' sudah ada di router — pilih “Sinkronisasi User” agar password tidak tertimpa.', 'err');
    }
  });
})();

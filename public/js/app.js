/* BillingNet — interaksi UI (tanpa dependensi) */
(function () {
  'use strict';

  var THEME_KEY = 'billingnet-theme';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /* ---------------------------------------------------------- tema */
  function applyTheme(mode) {
    document.documentElement.setAttribute('data-theme', mode === 'dark' ? 'dark' : 'light');
    try { localStorage.setItem(THEME_KEY, mode); } catch (e) {}
  }
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-theme-toggle]');
    if (!btn) return;
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    applyTheme(isDark ? 'light' : 'dark');
  });

  /* ------------------------------------------------------ sidebar */
  function openSidebar(open) {
    var sb = $('#sidebar');
    var scrim = $('.scrim');
    if (!sb) return;
    sb.classList.toggle('open', open);
    if (scrim) scrim.classList.toggle('show', open);
  }
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-sidebar-open]')) { openSidebar(true); return; }
    if (e.target.closest('[data-sidebar-close]')) { openSidebar(false); return; }
    var head = e.target.closest('.nav-head');
    if (head) {
      var group = head.closest('.nav-group');
      var open = group.classList.toggle('open');
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    var dismiss = e.target.closest('[data-dismiss]');
    if (dismiss) {
      var flash = dismiss.closest('.flash');
      if (flash) flash.remove();
    }
    var copy = e.target.closest('[data-copy]');
    if (copy) {
      var text = copy.getAttribute('data-copy');
      if (navigator.clipboard) {
        // Clipboard bisa ditolak browser (izin/tanpa HTTPS) → jangan biarkan
        // promise rejection jadi error halaman; beri tahu lewat toast.
        navigator.clipboard.writeText(text)
          .then(function () { toast('Disalin: ' + text); })
          .catch(function () { toast('Tidak bisa menyalin otomatis — salin manual: ' + text); });
      }
    }
    var print = e.target.closest('[data-print]');
    if (print) { e.preventDefault(); window.print(); }
  });

  /* ----------------------------------------- konfirmasi destruktif */
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (form.matches('[data-confirm]')) {
      var msg = form.getAttribute('data-confirm') || 'Yakin melanjutkan?';
      if (!window.confirm(msg)) { e.preventDefault(); return; }
    }
    // tombol submit dengan konfirmasi sendiri
    var trigger = e.submitter;
    if (trigger && trigger.hasAttribute && trigger.hasAttribute('data-confirm')) {
      if (!window.confirm(trigger.getAttribute('data-confirm'))) e.preventDefault();
    }
  });

  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[data-confirm]');
    if (a && !window.confirm(a.getAttribute('data-confirm'))) e.preventDefault();
  });

  /* ------------------------------------------------------- toast */
  window.toast = function (message, kind) {
    var wrap = $('.toast-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'toast-wrap';
      document.body.appendChild(wrap);
    }
    var el = document.createElement('div');
    el.className = 'toast' + (kind === 'err' ? ' err' : '');
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(function () { el.remove(); }, 3800);
  };

  /* ================= pencarian & filter OTOMATIS (tanpa klik) =========
   * Semua form GET yang berisi kotak pencarian (.search-inp / [name=q] /
   * [name=kata]) atau filter ([data-autosubmit], .filter-bar) langsung
   * mengirim hasilnya:
   *   • mengetik  → otomatis setelah 600 ms berhenti mengetik;
   *   • memilih / mengubah tanggal → otomatis seketika;
   *   • Enter / tombol (bila ada) tetap bekerja seperti biasa.
   * Posisi gulir & fokus kolom pencarian dikembalikan setelah halaman dimuat
   * supaya tidak “meloncat ke atas” setiap kali hasil diperbarui.
   */
  var AF_JEDA = 600;
  var afTimer = null;
  var afKirim = false;
  // Hanya di panel admin — halaman publik (cek tagihan / status) tetap memakai
  // tombol, supaya pelanggan tidak memicu banyak permintaan saat mengetik kode.
  var AF_ADMIN = !!document.querySelector('.sidebar, .topbar');

  function afAdalah(el) {
    if (!AF_ADMIN) return false;
    if (!el || el.tagName !== 'FORM') return false;
    if (el.hasAttribute('data-autofilter-off')) return false;
    if (String(el.getAttribute('method') || 'get').toLowerCase() !== 'get') return false;
    if (el.hasAttribute('data-af-otomatis')) return true;
    return !!(el.querySelector('.search-inp, [name="q"], [name="kata"], [data-autosubmit], .filter-bar select'));
  }

  function afSiapkan(form) {
    if (form.getAttribute('data-af-siap') === '1') return;
    form.setAttribute('data-af-siap', '1');
    form.classList.add('autofilter');
    var cari = form.querySelector('.search-inp, input[name="q"], input[name="kata"]');
    if (cari) {
      cari.setAttribute('title', 'Hasil muncul otomatis saat mengetik — tidak perlu klik tombol');
      cari.setAttribute('aria-label', cari.getAttribute('aria-label') || 'Pencarian otomatis');
      // penanda kecil “otomatis” di samping kolom pencarian
      if (!cari.parentNode.querySelector('.af-chip')) {
        var chip = document.createElement('span');
        chip.className = 'af-chip';
        chip.title = 'Pencarian & filter berjalan otomatis';
        chip.textContent = 'otomatis';
        cari.parentNode.insertBefore(chip, cari.nextSibling);
      }
    }
    var tombol = form.querySelector('button[type="submit"], button:not([type])');
    if (tombol) {
      tombol.classList.add('btn-cadangan');
      tombol.setAttribute('title', 'Filter berjalan otomatis — tombol ini hanya cadangan');
    }
  }

  function afKirimForm(form) {
    if (afKirim || form.getAttribute('data-af-kirim') === '1') return;
    form.setAttribute('data-af-kirim', '1');
    try {
      sessionStorage.setItem('bn-af-scroll', String(window.scrollY || 0));
      var aktif = document.activeElement;
      if (aktif && aktif.name) sessionStorage.setItem('bn-af-fokus', aktif.name);
    } catch (err) { /* storage bisa diblokir */ }
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.submit();
  }

  function afJadwalkan(form) {
    clearTimeout(afTimer);
    afTimer = setTimeout(function () { afKirimForm(form); }, AF_JEDA);
  }

  // Ketik di kolom pencarian → tunda sebentar lalu kirim.
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (!el || !el.tagName || el.tagName !== 'INPUT') return;
    var tipe = String(el.getAttribute('type') || 'text').toLowerCase();
    if (['checkbox', 'radio', 'submit', 'button', 'file', 'date', 'month', 'time', 'range'].indexOf(tipe) >= 0) return;
    var form = el.form || el.closest('form');
    if (!afAdalah(form)) return;
    afSiapkan(form);
    afJadwalkan(form);
  }, true);

  // Pilih dropdown / ubah tanggal → kirim seketika.
  document.addEventListener('change', function (e) {
    var el = e.target;
    var form = el ? (el.form || (el.closest ? el.closest('form') : null)) : null;
    if (!form) return;
    var otomatis = el.matches('[data-autosubmit]') || afAdalah(form);
    if (!otomatis) return;
    var hanyaTeks = el.tagName === 'INPUT' && ['checkbox', 'radio'].indexOf(String(el.getAttribute('type') || '')) < 0
      && ['date', 'month', 'time'].indexOf(String(el.getAttribute('type') || '')) < 0;
    if (hanyaTeks) return; // kolom teks memakai jeda mengetik di atas
    afSiapkan(form);
    clearTimeout(afTimer);
    afKirimForm(form);
  });

  // Klik tombol/link di dalam form → batalkan pengiriman otomatis yang tertunda
  // supaya tidak ada dua permintaan (klik manual yang menang).
  document.addEventListener('click', function (e) {
    var form = e.target && e.target.closest ? e.target.closest('form.autofilter') : null;
    if (form) clearTimeout(afTimer);
  }, true);

  // Siapkan di awal + kembalikan posisi gulir/fokus setelah halaman dimuat.
  Array.prototype.slice.call(document.querySelectorAll('form')).forEach(function (f) {
    if (afAdalah(f)) afSiapkan(f);
  });
  (function afPulihkan() {
    try {
      var y = sessionStorage.getItem('bn-af-scroll');
      if (y !== null) {
        sessionStorage.removeItem('bn-af-scroll');
        var pos = parseInt(y, 10) || 0;
        if (pos > 0) window.scrollTo(0, pos);
      }
      var nama = sessionStorage.getItem('bn-af-fokus');
      if (nama) {
        sessionStorage.removeItem('bn-af-fokus');
        var formAktif = document.querySelector('form.autofilter');
        var el = document.querySelector('form.autofilter [name="' + nama + '"]')
          || (formAktif && formAktif.id ? document.querySelector('[name="' + nama + '"][form="' + formAktif.id + '"]') : null);
        if (el) {
          el.focus();
          try { el.setSelectionRange(el.value.length, el.value.length); } catch (err) { /* bukan input teks */ }
        }
      }
    } catch (err) { /* storage diblokir */ }
  })();

  /* ============== Bagikan lokasi (GPS perangkat) untuk semua form ==============
   * Setiap tombol [data-geo-ambil="<id input>"] mengisi input koordinat dengan
   * “lat,lng” dari navigator.geolocation. Bekerja di form pelanggan, layanan,
   * area, ODC, ODP, fider, perangkat peta, dsb. (public form memakai lokasi.js).
   * Tempelan tautan Google Maps pada kolom koordinat juga diurai otomatis.
   */
  function geoUrai(teks) {
    var v = String(teks || '').trim();
    if (!v) return '';
    // Sudah “lat,lng” → rapikan spasinya saja (jangan buang angka di belakang koma).
    var m = /^(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(v);
    if (m) return m[1] + ',' + m[2];
    m = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(v)
      || /[?&](?:q|ll|daddr)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(v)
      || /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(v)
      || /\/place\/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(v);
    return m ? m[1] + ',' + m[2] : '';
  }
  function geoPetaUrl(koor) {
    return 'https://www.google.com/maps?q=' + encodeURIComponent(String(koor || '').replace(/\s+/g, ''));
  }
  function geoStatus(input, teks, salah) {
    var blok = input.closest('.fld') || input.parentNode;
    var el = blok ? blok.querySelector('[data-geo-status]') : null;
    if (el) {
      el.style.color = salah ? 'var(--danger)' : '';
      el.innerHTML = teks;
    }
    var link = blok ? blok.querySelector('[data-geo-peta]') : null;
    if (link) {
      if (input.value) { link.href = geoPetaUrl(input.value); link.hidden = false; }
      else { link.href = '#'; link.hidden = true; }
    }
  }
  function geoIsi(input, koor, pesan, salah) {
    if (koor) {
      input.value = koor;
      // beri tahu peta/form lain yang mendengarkan perubahan koordinat
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));
    }
    var isi = koor
      ? 'Titik terpilih: <span class="mono">' + koor + '</span>' + (pesan ? ' — ' + pesan : '')
      : (pesan || 'Lokasi belum diambil.');
    geoStatus(input, isi, salah);
  }

  document.addEventListener('click', function (e) {
    var tombol = e.target && e.target.closest ? e.target.closest('[data-geo-ambil]') : null;
    if (!tombol) return;
    e.preventDefault();
    var input = document.getElementById(tombol.getAttribute('data-geo-ambil'));
    if (!input) return;
    if (!navigator.geolocation) {
      geoIsi(input, '', 'Perangkat/browser ini tidak mendukung pembagian lokasi. Tempel tautan Google Maps pada kolom koordinat.', true);
      return;
    }
    var teksAwal = tombol.innerHTML;
    tombol.disabled = true;
    tombol.innerHTML = 'Mengambil lokasi…';
    geoIsi(input, input.value, 'Menunggu izin lokasi dari perangkat…');
    navigator.geolocation.getCurrentPosition(function (pos) {
      var koor = pos.coords.latitude.toFixed(7) + ',' + pos.coords.longitude.toFixed(7);
      geoIsi(input, koor, 'akurasi ±' + Math.round(pos.coords.accuracy || 0) + ' m');
      if (window.toast) window.toast('Lokasi terisi: ' + koor);
      tombol.disabled = false;
      tombol.innerHTML = teksAwal;
    }, function (err) {
      var alasan = err && err.code === 1
        ? 'Izin lokasi ditolak. Aktifkan izin lokasi pada browser lalu coba lagi, atau tempel tautan Google Maps.'
        : 'Lokasi tidak dapat diambil (' + ((err && err.message) || 'tidak diketahui') + '). Tempel tautan Google Maps.';
      geoIsi(input, '', alasan, true);
      tombol.disabled = false;
      tombol.innerHTML = teksAwal;
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });

  // Tempel tautan Google Maps / koordinat → langsung dirapikan jadi "lat,lng".
  document.addEventListener('change', function (e) {
    var el = e.target;
    if (!el || el.tagName !== 'INPUT' || !el.closest) return;
    if (!el.closest('.geo-row')) return;
    var koor = geoUrai(el.value);
    if (koor && koor !== String(el.value).trim()) {
      geoIsi(el, koor, 'dari tautan Google Maps');
    } else if (koor) {
      geoStatus(el, 'Titik terpilih: <span class="mono">' + koor + '</span>');
    }
  });

  /* ------------------------------------------ salin / cetak kartu */
  window.bnScanResult = function (text) {
    var field = $('#scan-result');
    if (field) { field.value = text; field.focus(); }
    var form = $('#scan-form');
    if (form) {
      var hidden = $('#scan-kode');
      if (hidden) hidden.value = text;
      form.submit();
    }
  };

  /* --------------------------------------------- kamera scanner */
  var scanStream = null;
  window.bnStartScan = function () {
    var video = $('#scan-video');
    var status = $('#scan-status');
    if (!video) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (status) status.textContent = 'Browser tidak mendukung kamera. Masukkan kode secara manual.';
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (stream) {
      scanStream = stream;
      video.srcObject = stream;
      video.play();
      if (status) status.textContent = 'Arahkan kamera ke barcode kartu tagihan…';
      if ('BarcodeDetector' in window) {
        var detector = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'ean_13'] });
        var tick = function () {
          if (!scanStream) return;
          detector.detect(video).then(function (codes) {
            if (codes && codes.length) {
              if (status) status.textContent = 'Terdeteksi: ' + codes[0].rawValue;
              window.bnScanResult(codes[0].rawValue);
              window.bnStopScan();
            } else {
              requestAnimationFrame(tick);
            }
          }).catch(function () { requestAnimationFrame(tick); });
        };
        requestAnimationFrame(tick);
      } else if (status) {
        status.textContent = 'Browser belum mendukung deteksi otomatis — ketik kode kartu di kolom pencarian.';
      }
    }).catch(function (err) {
      if (status) status.textContent = 'Kamera tidak bisa dibuka: ' + err.message;
    });
  };
  window.bnStopScan = function () {
    if (scanStream) { scanStream.getTracks().forEach(function (t) { t.stop(); }); scanStream = null; }
  };
  window.addEventListener('beforeunload', window.bnStopScan);

  /* ------------------------------------------------- jam topbar */
  (function jam() {
    var els = $$('[data-clock]');
    if (!els.length) return;
    function tick() {
      var now = new Date();
      els.forEach(function (el) {
        var tz = el.getAttribute('data-tz') || 'Asia/Jakarta';
        var opt = { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: tz };
        var tanggal = '';
        var waktu = '';
        try {
          tanggal = now.toLocaleDateString('id-ID', opt);
          waktu = now.toLocaleTimeString('id-ID', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit' });
        } catch (e) {
          tanggal = now.toLocaleDateString('id-ID');
          waktu = now.toLocaleTimeString('id-ID');
        }
        el.textContent = tanggal.charAt(0).toUpperCase() + tanggal.slice(1) + ' · ' + waktu;
      });
    }
    tick();
    setInterval(tick, 1000);
  })();

  /* ------------------------------------------ pilih semua & kolom tabel */
  document.addEventListener('change', function (e) {
    var all = e.target.closest('[data-check-all]');
    if (all) {
      var scope = all.closest('form') || document;
      $$('[data-check-row]', scope).forEach(function (cb) { cb.checked = all.checked; });
      return;
    }
    var col = e.target.closest('[data-col-input]');
    if (col) {
      var table = col.getAttribute('data-col-table');
      var key = col.getAttribute('data-col-input');
      var state = {};
      try { state = JSON.parse(localStorage.getItem('billingnet-cols') || '{}'); } catch (err) { state = {}; }
      state[table] = state[table] || {};
      state[table][key] = col.checked;
      try { localStorage.setItem('billingnet-cols', JSON.stringify(state)); } catch (err) { /* diabaikan */ }
      applyCols();
    }
  });

  function applyCols() {
    var state = {};
    try { state = JSON.parse(localStorage.getItem('billingnet-cols') || '{}'); } catch (err) { state = {}; }
    $$('[data-col-table]').forEach(function (tbl) {
      var name = tbl.getAttribute('data-col-table');
      var conf = state[name] || {};
      $$('[data-col]', tbl).forEach(function (cell) {
        var key = cell.getAttribute('data-col');
        var visible = conf[key] !== false;
        cell.style.display = visible ? '' : 'none';
      });
      $$('[data-col-input][data-col-table="' + name + '"]').forEach(function (input) {
        input.checked = conf[input.getAttribute('data-col-input')] !== false;
      });
    });
  }
  applyCols();

  /* ---------------------------------------------- shortcut "/" cari */
  document.addEventListener('keydown', function (e) {
    if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
      var input = $('.global-search input');
      if (input) { e.preventDefault(); input.focus(); }
    }
    if (e.key === 'Escape') openSidebar(false);
  });

  /* ------------------------------ salin isi QRIS/invoice ke clipboard */
  document.addEventListener('click', function (e) {
    var tab = e.target.closest('[data-tab]');
    if (!tab) return;
    var target = tab.getAttribute('data-tab');
    $$('[data-tab-panel]').forEach(function (p) {
      p.style.display = p.getAttribute('data-tab-panel') === target ? '' : 'none';
    });
    var group = tab.closest('.tabs');
    if (group) $$('.tab', group).forEach(function (t) { t.classList.toggle('active', t === tab); });
  });

  /* --------------------- hitung mundur masa berlaku kode OTP portal */
  $$('[data-otp-countdown]').forEach(function (el) {
    var sisa = parseInt(el.getAttribute('data-otp-countdown'), 10);
    if (!isFinite(sisa) || sisa <= 0) return;
    function tulis() {
      if (sisa <= 0) {
        el.textContent = 'kedaluwarsa — minta kode baru';
        el.classList.add('otp-expired');
        return;
      }
      var m = Math.floor(sisa / 60);
      el.textContent = (m > 0 ? m + ' menit ' : '') + (sisa % 60) + ' detik';
      sisa--;
      setTimeout(tulis, 1000);
    }
    tulis();
  });

  /* kode OTP: hanya angka, otomatis fokus ke field berikutnya tidak diperlukan
     karena satu input 6 digit — cukup buang karakter non-angka saat mengetik. */
  document.addEventListener('input', function (e) {
    var inp = e.target.closest('.otp-input');
    if (!inp) return;
    var bersih = inp.value.replace(/[^\d]/g, '').slice(0, 6);
    if (bersih !== inp.value) inp.value = bersih;
  });
})();

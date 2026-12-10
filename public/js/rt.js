/* BillingNet — dashboard real-time lewat WebSocket.
 *
 * Angka statistik (KPI, komposisi status, status pembayaran, kesehatan layanan,
 * dua panel tiket) diperbarui **tanpa refresh**: server mengirim pesan
 * `{tipe:'stat', data:{...}, jam, ts}` setiap ada perubahan data dan setiap
 * beberapa detik.
 *
 * Prinsip:
 *  - Nomor di layar ditandai `data-live="kunci"` (lihat `lib/dash-stat`).
 *    Klien hanya menulis `textContent` — tidak pernah menyusun ulang HTML, jadi
 *    tautan, tooltip, dan atribut lain tetap utuh.
 *  - Bila WebSocket gagal/diblokir (proxy ketat, jaringan kantor), klien jatuh
 *    ke **polling** `GET <base>/admin/api/dashboard-live` dengan bentuk data
 *    yang sama, dan indikator berubah menjadi "Polling".
 *  - Koneksi dicoba ulang dengan jeda bertambah (1s → 2s → 4s … maks 30s) dan
 *    saat tab kembali aktif (`visibilitychange`).
 *  - Polling berhenti saat tab disembunyikan supaya tidak membebani server.
 */
(function () {
  'use strict';

  var hub = document.querySelector('[data-rt-hub]');
  if (!hub) return;

  /* ------------------------------------------------------------------ base ---
     Server mengirim `data-ws-path` = "<base>/ws" (mis. "/ws" atau "/billingnet/ws").
     Base aplikasi = atribut itu TANPA akhiran "/ws" (dipakai juga untuk URL
     cadangan HTTP). Fallback: potong dari href CSS, tanpa query string (?v=). */
  function dasar() {
    var p = hub.getAttribute('data-ws-path');
    if (p !== null && p !== undefined) {
      return String(p).replace(/\/ws\/?$/, '').replace(/\/+$/, '');
    }
    var link = document.querySelector('link[href*="/assets/css/app.css"]');
    if (!link) return '';
    var href = String(link.getAttribute('href') || '').split('?')[0];
    return href.split('/assets/css/app.css')[0] || '';
  }
  var BASE = dasar();

  var label = hub.querySelector('[data-rt-label]');
  var jamEl = hub.querySelector('[data-rt-jam]');

  var ws = null;
  var percobaan = 0;
  var timerSambung = null;
  var timerPolling = null;
  var tertutupSengaja = false;

  /* --------------------------------------------------------------- render --- */

  function angka(n) {
    var v = Number(n);
    if (!isFinite(v)) return '0';
    return v.toLocaleString('id-ID', { maximumFractionDigits: 0 });
  }

  function tulis(el, teks) {
    if (!el) return;
    if (el.textContent === teks) return;
    el.textContent = teks;
  }

  /**
   * Terapkan satu snapshot. `data` = objek datar `{ 'kpi.pelanggan': 12, ... }`.
   */
  function terapkan(data) {
    if (!data || typeof data !== 'object') return;
    var berubah = 0;

    var semua = document.querySelectorAll('[data-live]');
    for (var i = 0; i < semua.length; i++) {
      var el = semua[i];
      var kunci = el.getAttribute('data-live');
      if (!Object.prototype.hasOwnProperty.call(data, kunci)) continue;
      var baru = angka(data[kunci]);
      if (el.textContent !== baru) {
        el.textContent = baru;
        berubah++;
        /* Sorot singkat angka yang berubah supaya mata admin tertarik. */
        el.classList.remove('rt-naik');
        /* reflow kecil agar animasi bisa diputar ulang */
        void el.offsetWidth;
        el.classList.add('rt-naik');
        (function (node) {
          setTimeout(function () { node.classList.remove('rt-naik'); }, 1200);
        }(el));
      }
    }

    /* Persentase pada legenda donut + panjang busur donut. */
    var total = Number(data['layanan.semua']) || 0;
    var pct = document.querySelectorAll('[data-live-pct]');
    for (var j = 0; j < pct.length; j++) {
      var k = pct[j].getAttribute('data-live-pct');
      var nilai = Number(data['layanan.' + k]) || 0;
      var p = total ? (nilai / total) * 100 : 0;
      tulis(pct[j], p.toFixed(1) + '%');
    }
    gambarDonut(data, total);

    /* Panel tiket: badge "N terbuka" pada kepala kartu. */
    badgeTiket('pasang-baru', data['tiket.pasang.buka']);
    badgeTiket('gangguan', data['tiket.gangguan.buka']);

    hub.setAttribute('data-rt-berubah', String(berubah));
    hub.setAttribute('data-rt-ts', String(Date.now()));
  }

  /** Busur donut dihitung ulang dari angka (rumus sama dengan server). */
  function gambarDonut(data, total) {
    var R = 62;
    var C = 2 * Math.PI * R;
    var urutan = ['aktif', 'isolir', 'menunggu', 'nonaktif'];
    var offset = 0;
    for (var i = 0; i < urutan.length; i++) {
      var seg = document.querySelector('.donut-seg[data-seg="' + urutan[i] + '"]');
      if (!seg) continue;
      var nilai = Number(data['layanan.' + urutan[i]]) || 0;
      var porsi = total ? nilai / total : 0;
      var dash = porsi * C;
      seg.setAttribute('stroke-dasharray', dash.toFixed(2) + ' ' + (C - dash).toFixed(2));
      seg.setAttribute('stroke-dashoffset', (-offset).toFixed(2));
      offset += dash;
    }
  }

  /* Warna badge = salinan `BADGE_COLORS` di src/ui.js (memakai CSS variable). */
  var WARNA = {
    green: ['#dcfce7', '#15803d'],
    amber: ['#fef3c7', '#b45309'],
    red: ['#fee2e2', '#b91c1c'],
    slate: ['#f1f5f9', '#475569']
  };

  /** Badge jumlah tiket terbuka pada kepala panel tiket. */
  function badgeTiket(panel, jumlah) {
    var kartu = document.querySelector('.tiket-panel[data-panel="' + panel + '"]');
    if (!kartu || jumlah === undefined || jumlah === null) return;
    var badge = kartu.querySelector('.card-head .badge');
    if (!badge) return;
    var n = Number(jumlah) || 0;
    var teks = n ? angka(n) + ' terbuka' : (panel === 'gangguan' ? 'tidak ada gangguan' : 'tidak ada tunggakan');
    tulis(badge, teks);
    var w = WARNA[n ? (panel === 'gangguan' ? 'red' : 'amber') : 'green'] || WARNA.slate;
    badge.style.setProperty('--b-bg', w[0]);
    badge.style.setProperty('--b-ink', w[1]);
  }

  /* --------------------------------------------------------------- status --- */

  function status(keadaan, teks) {
    hub.setAttribute('data-rt-status', keadaan);
    if (label) label.textContent = teks;
    if (jamEl) jamEl.hidden = keadaan !== 'live' && keadaan !== 'polling';
  }

  function setJam(jam) {
    if (!jamEl) return;
    tulis(jamEl, jam ? String(jam) : '');
  }

  /* ------------------------------------------------------------ websocket --- */

  function urlWs() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host + BASE + '/ws';
  }

  function sambung() {
    if (tertutupSengaja) return;
    if (!window.WebSocket) { mulaiPolling('browser tanpa WebSocket'); return; }
    status('menyambung', 'Menghubungkan…');
    var socket;
    try {
      socket = new WebSocket(urlWs());
    } catch (e) {
      mulaiPolling('gagal membuka WebSocket');
      return;
    }
    ws = socket;

    socket.onopen = function () {
      percobaan = 0;
      status('live', 'Live');
      hentikanPolling();
    };

    socket.onmessage = function (ev) {
      var pesan = null;
      try { pesan = JSON.parse(ev.data); } catch (e) { return; }
      if (!pesan) return;
      if (pesan.tipe === 'stat') {
        terapkan(pesan.data);
        setJam(pesan.jam);
        status('live', 'Live');
      } else if (pesan.tipe === 'pong') {
        /* tidak perlu apa pun; bukti koneksi hidup */
      }
    };

    socket.onclose = function () {
      ws = null;
      if (tertutupSengaja) return;
      /* Gagal berulang → pindah ke polling (tetap real-time-ish, 10 detik). */
      percobaan++;
      if (percobaan >= 3) {
        mulaiPolling('WebSocket tidak tersedia');
        return;
      }
      status('putus', 'Menyambung ulang…');
      jadwalkanSambung(Math.min(30000, 1000 * Math.pow(2, percobaan - 1)));
    };

    socket.onerror = function () { /* 'onclose' yang menangani */ };
  }

  function jadwalkanSambung(ms) {
    if (timerSambung) clearTimeout(timerSambung);
    timerSambung = setTimeout(function () { timerSambung = null; sambung(); }, ms);
  }

  /* --------------------------------------------------------------- polling --- */

  function alamatJson() {
    return BASE + '/admin/api/dashboard-live';
  }

  function sekaliPolling() {
    if (!window.fetch) return;
    fetch(alamatJson(), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (pesan) {
        terapkan(pesan.data);
        setJam(pesan.jam);
        status('polling', 'Polling');
      })
      .catch(function () {
        status('putus', 'Terputus');
      });
  }

  function mulaiPolling(alasan) {
    if (timerPolling) return;
    hub.setAttribute('data-rt-alasan', String(alasan || ''));
    sekaliPolling();
    timerPolling = setInterval(function () {
      if (document.hidden) return;
      sekaliPolling();
    }, 10000);
  }

  function hentikanPolling() {
    if (timerPolling) { clearInterval(timerPolling); timerPolling = null; }
  }

  /* ------------------------------------------------------- siklus hidup tab --- */

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    /* Tab aktif lagi: pastikan data segar tanpa menunggu tick berikutnya. */
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify({ tipe: 'ping' })); } catch (e) { /* ignore */ }
    } else if (timerPolling) {
      sekaliPolling();
    } else {
      percobaan = 0;
      sambung();
    }
  });

  window.addEventListener('online', function () {
    if (!ws) { percobaan = 0; sambung(); }
  });

  /* Jangan memaksa koneksi baru saat halaman ditinggalkan. */
  window.addEventListener('pagehide', function () {
    tertutupSengaja = true;
    if (ws) { try { ws.close(); } catch (e) { /* ignore */ } }
    hentikanPolling();
    if (timerSambung) clearTimeout(timerSambung);
  });

  /* Tandai bahwa skrip berjalan (dipakai uji otomatis & debugging). */
  hub.setAttribute('data-rt-siap', '1');
  sambung();
}());

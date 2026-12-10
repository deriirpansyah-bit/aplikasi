/* BillingNet — **Cek Koneksi & Live Traffic** dari Dashboard Tiket Gangguan.
 *
 * Satu modal dipakai untuk semua baris tiket. Tombol per baris membawa
 * `data-koneksi-tiket="<id>"`; modal membaca:
 *   GET /admin/api/tiket/:id/koneksi   → status sambungan + sampel pertama
 *   GET /admin/api/tiket/:id/traffic   → grafik berjalan (polling interval)
 *
 * Status & laju berasal dari router sungguhan (`lib/koneksi.js`): tidak ada
 * angka karangan — bila router tidak terjangkau, modal menampilkan alasannya
 * dan grafik tetap 0 bps.
 */
(function () {
  'use strict';

  var modal = document.getElementById('modal-koneksi-tiket');
  if (!modal) return;

  var base = '';
  var link = document.querySelector('link[href*="/assets/css/app.css"]');
  if (link) base = String(link.getAttribute('href')).split('/assets/css/app.css')[0];

  var el = {
    nomor: modal.querySelector('[data-koneksi="nomor"]'),
    pelanggan: modal.querySelector('[data-koneksi="pelanggan"]'),
    layanan: modal.querySelector('[data-koneksi="layanan"]'),
    pppoe: modal.querySelector('[data-koneksi="pppoe"]'),
    status: modal.querySelector('[data-koneksi-status]'),
    badge: modal.querySelector('[data-koneksi-badge]'),
    teks: modal.querySelector('[data-koneksi-teks]'),
    rx: modal.querySelector('[data-tk="rx"]'),
    tx: modal.querySelector('[data-tk="tx"]'),
    total: modal.querySelector('[data-tk="total"]'),
    alamat: modal.querySelector('[data-tk="alamat"]'),
    grid: modal.querySelector('[data-tk-grid]'),
    lineRx: modal.querySelector('[data-tk-line="rx"]'),
    lineTx: modal.querySelector('[data-tk-line="tx"]'),
    catatan: modal.querySelector('[data-tk-catatan]'),
    interval: modal.querySelector('[data-tk-interval]'),
    refresh: modal.querySelector('[data-tk-refresh]'),
    detail: modal.querySelector('[data-tk-detail]')
  };

  var tiketId = 0;
  var sampel = [];
  var timer = null;
  var permintaanKe = 0; // penjaga respons usang saat baris diganti cepat

  function formatBps(v) {
    var n = Number(v) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(2) + ' Gbps';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + ' Mbps';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + ' Kbps';
    return Math.round(n) + ' bps';
  }

  function formatJam(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '-';
    function p(n) { return String(n).padStart(2, '0'); }
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function setStatus(teks, jenis) {
    if (el.teks) el.teks.textContent = teks || '';
    if (el.status) el.status.setAttribute('data-state', jenis || 'idle');
  }

  function setBadge(teks, jenis) {
    if (!el.badge) return;
    el.badge.textContent = teks;
    el.badge.setAttribute('data-jenis', jenis || 'idle');
  }

  function isiMeta(d) {
    var t = (d && d.tiket) || {};
    var l = (d && d.layanan) || {};
    if (el.nomor) el.nomor.textContent = t.nomor || '—';
    if (el.pelanggan) el.pelanggan.textContent = t.pelanggan || 'Umum';
    if (el.layanan) el.layanan.textContent = l.kode || '—';
    if (el.pppoe) el.pppoe.textContent = l.pppoe_user || '—';
    if (el.detail) el.detail.setAttribute('href', base + '/admin/tiket/' + (tiketId || ''));
  }

  function gambar() {
    if (!el.lineRx || !el.lineTx || !el.grid) return;
    var W = 720, H = 220, padKiri = 52, padBawah = 22, padAtas = 10;
    var data = sampel.slice(-60);
    var maxV = Math.max(1000, Math.max.apply(null, data.map(function (s) {
      return Math.max(s.rxBps || 0, s.txBps || 0);
    })));
    var step = Math.pow(10, Math.floor(Math.log10(maxV)));
    maxV = Math.ceil(maxV / (step / 2)) * (step / 2);

    var areaW = W - padKiri - 10;
    var areaH = H - padAtas - padBawah;

    var g = '';
    for (var i = 0; i <= 4; i++) {
      var y = padAtas + (areaH / 4) * i;
      var nilai = maxV - (maxV / 4) * i;
      g += '<line x1="' + padKiri + '" y1="' + y + '" x2="' + W + '" y2="' + y +
        '" stroke="currentColor" stroke-opacity="0.12" stroke-width="1"/>';
      g += '<text x="' + (padKiri - 6) + '" y="' + (y + 4) +
        '" text-anchor="end" font-size="10" fill="currentColor" fill-opacity="0.55">' +
        formatBps(nilai) + '</text>';
    }
    el.grid.innerHTML = g;

    function titik(key) {
      if (!data.length) return '';
      return data.map(function (s, idx) {
        var x = padKiri + (data.length === 1 ? areaW : (areaW / (data.length - 1)) * idx);
        var y = padAtas + areaH - ((s[key] || 0) / maxV) * areaH;
        return x.toFixed(1) + ',' + y.toFixed(1);
      }).join(' ');
    }
    el.lineRx.setAttribute('points', titik('rxBps'));
    el.lineTx.setAttribute('points', titik('txBps'));
  }

  function terapkan(d) {
    if (el.rx) el.rx.textContent = formatBps(d.rxBps);
    if (el.tx) el.tx.textContent = formatBps(d.txBps);
    if (el.total) el.total.textContent = formatBps(d.totalBps);
    if (el.alamat) el.alamat.textContent = d.address || (d.perangkat && d.perangkat.host) || '—';
    if (Array.isArray(d.sampel) && d.sampel.length) sampel = d.sampel;
    else sampel.push({ t: Date.now(), rxBps: d.rxBps || 0, txBps: d.txBps || 0 });

    if (d.online) {
      setBadge('● Online', 'ok');
      setStatus((d.keterangan || 'Sesi pelanggan aktif di router.')
        + (d.mode ? ' · mode ' + d.mode : '') + (d.address ? ' · ' + d.address : '')
        + ' · diperiksa ' + formatJam(d.checkedAt || Date.now()), 'ok');
    } else {
      setBadge('● Tidak terhubung', 'err');
      setStatus((d.keterangan || 'Pelanggan tidak memiliki sesi aktif.')
        + ' · diperiksa ' + formatJam(d.checkedAt || Date.now()), 'err');
    }
    if (el.catatan) {
      el.catatan.textContent = d.online
        ? 'Sumber: ' + (d.sumberCounter || d.sumber || 'router') + (d.jedaDetik ? ' · jeda ' + d.jedaDetik + ' dtk' : '')
        : (d.keterangan || 'Tidak terhubung — menampilkan 0 bps');
    }
    gambar();
  }

  function ambil(jalur, fresh) {
    var urut = ++permintaanKe;
    var url = base + '/admin/api/tiket/' + tiketId + '/' + jalur + (fresh ? '?fresh=1' : '');
    return fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (urut !== permintaanKe) return null; // jawaban usang
        if (!d || d.ok === false) {
          if (d && d.tiket) isiMeta(d);
          setBadge('Tidak bisa dicek', 'err');
          setStatus((d && d.message) || 'Gagal mengambil status koneksi.', 'err');
          if (el.catatan) el.catatan.textContent = (d && d.message) || '';
          return null;
        }
        isiMeta(d);
        terapkan(d);
        return d;
      })
      .catch(function (err) {
        if (urut !== permintaanKe) return null;
        setBadge('Gagal', 'err');
        setStatus('Gagal menghubungi server: ' + err.message, 'err');
        return null;
      });
  }

  function jadwalkan() {
    if (timer) clearInterval(timer);
    var ms = parseInt((el.interval && el.interval.value) || '5000', 10);
    timer = setInterval(function () {
      if (document.hidden) return;         // hemat: jangan polling saat tab disembunyikan
      if (!modal.open) return;
      ambil('traffic', false);
    }, ms);
  }

  function buka(id) {
    tiketId = Number(id) || 0;
    sampel = [];
    if (!tiketId) return;
    setBadge('Memeriksa…', 'idle');
    setStatus('Mengambil status koneksi langsung dari router…', 'idle');
    if (el.rx) el.rx.textContent = '-';
    if (el.tx) el.tx.textContent = '-';
    if (el.total) el.total.textContent = '-';
    if (el.alamat) el.alamat.textContent = '-';
    if (el.catatan) el.catatan.textContent = 'Menunggu data…';
    if (typeof modal.showModal === 'function') modal.showModal(); else modal.setAttribute('open', '');
    /* Sampel pertama (acuan counter) lalu sampel kedua setelah 1,2 detik agar
       laju langsung terlihat, bukan 0 bps. */
    ambil('koneksi', true).then(function (d) {
      if (!d || !d.online) return;
      setTimeout(function () {
        if (modal.open && tiketId === Number(id)) ambil('traffic', false);
      }, 1200);
    });
    jadwalkan();
  }

  function tutup() {
    if (timer) { clearInterval(timer); timer = null; }
    permintaanKe += 1;
    if (typeof modal.close === 'function' && modal.open) modal.close();
    else modal.removeAttribute('open');
  }

  /* Tombol per baris (delegasi supaya baris hasil filter/pager tetap bekerja). */
  document.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('[data-koneksi-tiket]') : null;
    if (btn) {
      e.preventDefault();
      buka(btn.getAttribute('data-koneksi-tiket'));
      return;
    }
    if (e.target.closest && e.target.closest('[data-koneksi-tutup]')) {
      e.preventDefault();
      tutup();
    }
  });

  if (el.refresh) {
    el.refresh.addEventListener('click', function () {
      setBadge('Memeriksa…', 'idle');
      ambil('koneksi', true);
    });
  }
  if (el.interval) el.interval.addEventListener('change', function () { jadwalkan(); });

  /* Klik latar modal (di luar kartu) menutup, seperti modal lain di aplikasi. */
  modal.addEventListener('click', function (e) { if (e.target === modal) tutup(); });
  modal.addEventListener('close', function () { if (timer) { clearInterval(timer); timer = null; } });
  modal.addEventListener('cancel', function () { if (timer) { clearInterval(timer); timer = null; } });
})();

/* BillingNet — panel Live Traffic pada detail pelanggan (polling + grafik SVG) */
(function () {
  'use strict';

  var panel = document.getElementById('panel-traffic');
  if (!panel) return;

  var endpoint = panel.getAttribute('data-endpoint');
  if (!endpoint) return;

  var sel = document.getElementById('int-traffic');
  var btn = document.getElementById('btn-traffic-refresh');
  var statusEl = document.getElementById('traffic-status');
  var svg = document.getElementById('traffic-svg');
  var lineRx = panel.querySelector('[data-line="rx"]');
  var lineTx = panel.querySelector('[data-line="tx"]');
  var grid = panel.querySelector('[data-grid]');
  var stats = {
    rx: panel.querySelector('[data-ts="rx"]'),
    tx: panel.querySelector('[data-ts="tx"]'),
    total: panel.querySelector('[data-ts="total"]'),
    update: panel.querySelector('[data-ts="update"]')
  };

  var sampel = [];
  var timer = null;
  var aktif = true;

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
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function gambar() {
    if (!svg || !lineRx || !lineTx) return;
    var W = 720, H = 220, padKiri = 44, padBawah = 22, padAtas = 10;
    var data = sampel.slice(-60);
    var maxV = Math.max(1000, Math.max.apply(null, data.map(function (s) { return Math.max(s.rxBps || 0, s.txBps || 0); })));
    // bulatkan skala ke angka yang enak dibaca
    var step = Math.pow(10, Math.floor(Math.log10(maxV)));
    maxV = Math.ceil(maxV / (step / 2)) * (step / 2);

    var areaW = W - padKiri - 10;
    var areaH = H - padAtas - padBawah;

    // grid + label sumbu Y
    if (grid) {
      var g = '';
      for (var i = 0; i <= 4; i++) {
        var y = padAtas + (areaH / 4) * i;
        var nilai = maxV - (maxV / 4) * i;
        g += '<line x1="' + padKiri + '" y1="' + y + '" x2="' + W + '" y2="' + y + '" stroke="currentColor" stroke-opacity="0.12" stroke-width="1"/>';
        g += '<text x="' + (padKiri - 6) + '" y="' + (y + 4) + '" text-anchor="end" font-size="10" fill="currentColor" fill-opacity="0.55">' + formatBps(nilai) + '</text>';
      }
      grid.innerHTML = g;
    }

    function titik(key) {
      if (!data.length) return '';
      return data.map(function (s, i) {
        var x = padKiri + (data.length === 1 ? areaW : (areaW / (data.length - 1)) * i);
        var y = padAtas + areaH - ((s[key] || 0) / maxV) * areaH;
        return x.toFixed(1) + ',' + y.toFixed(1);
      }).join(' ');
    }
    lineRx.setAttribute('points', titik('rxBps'));
    lineTx.setAttribute('points', titik('txBps'));

    // label waktu di bawah (maks 6 label)
    var labels = panel.querySelector('[data-waktu]');
    if (!labels) {
      labels = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      labels.setAttribute('data-waktu', '1');
      svg.appendChild(labels);
    }
    var isi = '';
    var langkah = Math.max(1, Math.ceil(data.length / 6));
    data.forEach(function (s, i) {
      if (i % langkah !== 0 && i !== data.length - 1) return;
      var x = padKiri + (data.length === 1 ? areaW : (areaW / (data.length - 1)) * i);
      var jam = formatJam(s.t).slice(11);
      isi += '<text x="' + x.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="9" fill="currentColor" fill-opacity="0.5">' + jam + '</text>';
    });
    labels.innerHTML = isi;
  }

  function terapkan(d) {
    if (stats.rx) stats.rx.textContent = formatBps(d.rxBps);
    if (stats.tx) stats.tx.textContent = formatBps(d.txBps);
    if (stats.total) stats.total.textContent = formatBps(d.totalBps);
    if (stats.update) stats.update.textContent = formatJam(d.update || d.checkedAt);
    if (Array.isArray(d.sampel) && d.sampel.length) sampel = d.sampel;
    else sampel.push({ t: Date.now(), rxBps: d.rxBps || 0, txBps: d.txBps || 0 });
    if (statusEl) {
      if (d.online) {
        var sumber = d.sumber ? 'Sumber: ' + d.sumber : 'Sumber: router aktif';
        statusEl.innerHTML = '<span style="color:var(--ok);font-weight:600">● Trafik langsung dari router</span>' +
          ' · ' + sumber + (d.keterangan ? ' — ' + d.keterangan : '');
      } else {
        statusEl.textContent = d.keterangan || 'Tidak terhubung — menampilkan 0 bps';
      }
    }
    gambar();
  }

  function ambil(fresh) {
    if (!aktif) return Promise.resolve(null);
    var url = endpoint + (fresh ? '?fresh=1' : '');
    return fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || d.ok === false) {
          if (statusEl) statusEl.textContent = (d && d.message) || 'Gagal mengambil data traffic.';
          return null;
        }
        terapkan(d);
        return d;
      })
      .catch(function (err) {
        if (statusEl) statusEl.textContent = 'Gagal mengambil data: ' + err.message;
        return null;
      });
  }

  function jadwalkan() {
    if (timer) clearInterval(timer);
    var ms = parseInt((sel && sel.value) || '5000', 10);
    timer = setInterval(function () { ambil(false); }, ms);
  }

  if (btn) btn.addEventListener('click', function () { ambil(true); });
  if (sel) sel.addEventListener('change', function () { jadwalkan(); ambil(true); });

  // sembunyikan / tampilkan panel traffic
  var toggle = document.getElementById('btn-toggle-traffic');
  if (toggle) {
    toggle.addEventListener('click', function () {
      var target = document.getElementById(toggle.getAttribute('data-target'));
      if (!target) return;
      aktif = !aktif;
      target.style.display = aktif ? '' : 'none';
      toggle.innerHTML = toggle.innerHTML
        .replace(aktif ? 'Tampilkan Traffic' : 'Sembunyikan Traffic', aktif ? 'Sembunyikan Traffic' : 'Tampilkan Traffic');
      if (aktif) {
        if (statusEl) statusEl.textContent = 'Mengambil trafik langsung dari router…';
        // sampel pertama (acuan counter) lalu sampel kedua 1,2 detik kemudian supaya laju langsung terlihat
        ambil(true).then(function (d) {
          if (!d || !d.online) return;
          setTimeout(function () { if (aktif) ambil(false); }, 1200);
        });
        jadwalkan();
      } else if (timer) { clearInterval(timer); timer = null; }
    });
  }

  // hentikan polling saat tab tidak aktif
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      if (timer) { clearInterval(timer); timer = null; }
    } else if (aktif) {
      ambil(false); jadwalkan();
    }
  });

  ambil(true);
  jadwalkan();
})();

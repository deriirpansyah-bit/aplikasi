/* BillingNet — peta cakupan area (website publik)
 *
 * Menggambar titik area (dengan radius cakupan), fider, ODC, dan ODP dari
 * window.CAKUPAN (data nyata dari server). Tombol “Deteksi lokasi saya”
 * memakai GPS browser lalu meminta jaringan terdekat ke /cakupan/cari —
 * angka jarak dihitung di server (lib/cakupan), bukan dikarang di klien.
 */
(function () {
  'use strict';
  var data = window.CAKUPAN;
  var mapEl = document.getElementById('cakupan-map');
  if (!data || !mapEl || typeof L === 'undefined') return;

  var base = data.base || '';
  var s = data.setelan || {};
  var state = {
    area: data.areaDipilih || '',
    layer: {
      area: !s.layer || s.layer.area !== false,
      fider: !s.layer || s.layer.fider !== false,
      odc: !s.layer || s.layer.odc !== false,
      odp: !s.layer || s.layer.odp !== false,
      label: s.label !== false
    }
  };

  var map = L.map('cakupan-map', { zoomControl: true, scrollWheelZoom: true }).setView([-2.5, 118], 5);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap'
  }).addTo(map);

  var groups = {
    area: L.layerGroup(),
    fider: L.layerGroup(),
    odc: L.layerGroup(),
    odp: L.layerGroup(),
    saya: L.layerGroup()
  };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function pin(color, text, bentuk) {
    return L.divIcon({
      className: '', iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -14],
      html: '<div class="cov-pin cov-pin--' + (bentuk || 'bulat') + '" style="--pin:' + color + '"><span>' + esc(text || '') + '</span></div>'
    });
  }

  function labelMarker(teks, color) {
    return L.divIcon({
      className: '', iconSize: [1, 1], iconAnchor: [0, 0],
      html: '<span class="cov-label" style="--pin:' + color + '">' + esc(teks) + '</span>'
    });
  }

  function daftarArea() {
    return data.area.filter(function (a) { return !state.area || String(a.id) === String(state.area); });
  }

  function lolos(item, kunci) {
    if (!state.area) return true;
    var id = item && item[kunci || 'area_id'];
    return String(id) === String(state.area);
  }

  function gambar() {
    Object.keys(groups).forEach(function (k) { groups[k].clearLayers(); });
    var semua = [];

    daftarArea().forEach(function (a) {
      var ll = [a.koordinat[0], a.koordinat[1]];
      semua.push(ll);
      if (state.layer.area) {
        L.circle(ll, {
          radius: s.radius || 800, color: '#0ea5e9', weight: 1.4, fillColor: '#0ea5e9', fillOpacity: 0.08
        }).addTo(groups.area);
        L.marker(ll, { icon: pin('#0ea5e9', 'A', 'kotak') })
          .bindPopup('<div class="cov-pop"><strong>' + esc(a.nama) + '</strong>'
            + '<span class="mono">' + esc(a.kode) + '</span>'
            + '<br>Cakupan radius ' + (s.radius || 800) + ' m'
            + '<br>' + a.layanan_aktif + ' layanan aktif · ' + a.odp_total + ' ODP · ' + a.odc_total + ' ODC'
            + (a.alamat ? '<br>' + esc(a.alamat) : '')
            + '<br><a href="' + base + '/daftar?area=' + a.id + '">Daftar di area ini</a></div>')
          .addTo(groups.area);
      }
      if (state.layer.label) {
        L.marker(ll, { icon: labelMarker(a.nama, '#0369a1'), interactive: false }).addTo(groups.area);
      }
    });

    data.fider.forEach(function (f) {
      if (!lolos(f) || !state.layer.fider) return;
      semua.push(f.koordinat);
      L.marker(f.koordinat, { icon: pin('#8b5cf6', 'F', 'segitiga') })
        .bindPopup('<div class="cov-pop"><strong>Fider ' + esc(f.nama) + '</strong>'
          + '<span class="mono">' + esc(f.kode) + '</span>'
          + (f.area ? '<br>Area: ' + esc(f.area) : '')
          + (f.olt ? '<br>OLT: ' + esc(f.olt) : '')
          + '<br>Port: ' + f.odc_dipakai + ' ODC terpasang dari ' + f.jumlah_port + ' port'
          + (f.arah ? '<br>' + esc(f.arah) : '') + '</div>')
        .addTo(groups.fider);
    });

    data.odc.forEach(function (c) {
      if (!lolos(c) || !state.layer.odc) return;
      semua.push(c.koordinat);
      L.marker(c.koordinat, { icon: pin('#f59e0b', 'C', 'wajik') })
        .bindPopup('<div class="cov-pop"><strong>ODC ' + esc(c.kode) + '</strong>' + esc(c.nama)
          + (c.area ? '<br>Area: ' + esc(c.area) : '')
          + '<br>Port: ' + c.port_total + ' · ' + c.odp_total + ' ODP tersambung</div>')
        .addTo(groups.odc);
    });

    data.odp.forEach(function (o) {
      if (!lolos(o) || !state.layer.odp) return;
      semua.push(o.koordinat);
      var penuh = o.sisa <= 0;
      L.marker(o.koordinat, { icon: pin(penuh ? '#f43f5e' : '#14b8a6', 'P', 'bulat') })
        .bindPopup('<div class="cov-pop"><strong>ODP ' + esc(o.kode) + '</strong>' + esc(o.nama)
          + (o.area ? '<br>Area: ' + esc(o.area) : '')
          + (o.odc ? '<br>ODC: ' + esc(o.odc) : '')
          + '<br>Port terpakai: ' + o.terpakai + '/' + o.kapasitas
          + '<br>' + (penuh ? '<span class="cov-badge cov-badge--penuh">Port penuh</span>'
            : '<span class="cov-badge">' + o.sisa + ' port tersedia</span>') + '</div>')
        .addTo(groups.odp);
      if (state.layer.label) {
        L.marker(o.koordinat, { icon: labelMarker(o.kode, '#0f766e'), interactive: false }).addTo(groups.odp);
      }
    });

    ['area', 'fider', 'odc', 'odp'].forEach(function (k) {
      if (state.layer[k]) {
        if (!map.hasLayer(groups[k])) groups[k].addTo(map);
      } else if (map.hasLayer(groups[k])) {
        map.removeLayer(groups[k]);
      }
    });
    return semua;
  }

  function pusatkan() {
    var pts = [];
    daftarArea().forEach(function (a) { pts.push(a.koordinat); });
    data.fider.forEach(function (f) { if (lolos(f)) pts.push(f.koordinat); });
    data.odc.forEach(function (c) { if (lolos(c)) pts.push(c.koordinat); });
    data.odp.forEach(function (o) { if (lolos(o)) pts.push(o.koordinat); });
    if (s.pusat) {
      map.setView([s.pusat.lat, s.pusat.lng], s.zoom || 12);
      return;
    }
    if (!pts.length) return;
    try { map.fitBounds(L.latLngBounds(pts).pad(0.18), { maxZoom: 15 }); } catch (e) { /* diabaikan */ }
  }

  /* ---------------------------------------------------- jaringan terdekat */

  var statusEl = document.getElementById('cov-status');
  var hasilEl = document.getElementById('cov-hasil');
  var mintaKe = 0;

  function status(teks, salah) {
    if (!statusEl) return;
    statusEl.textContent = teks || '';
    statusEl.style.color = salah ? '#dc2626' : '';
  }

  function baris(judul, isi, aksi) {
    return '<div class="cov-row"><span class="cov-row-k">' + judul + '</span>'
      + '<span class="cov-row-v">' + isi + '</span>' + (aksi ? '<span class="cov-row-a">' + aksi + '</span>' : '') + '</div>';
  }

  function tampilHasil(h) {
    if (!hasilEl) return;
    if (!h || !h.ok) {
      hasilEl.setAttribute('data-kosong', '1');
      hasilEl.innerHTML = '<p class="small muted" style="margin:0">' + esc((h && h.message) || 'Lokasi tidak bisa dibaca.') + '</p>';
      return;
    }
    hasilEl.removeAttribute('data-kosong');
    var html = '';
    html += '<div class="cov-hasil-head">'
      + '<span class="cov-badge ' + (h.dalam_cakupan ? '' : 'cov-badge--di-luar') + '">'
      + (h.dalam_cakupan ? 'Dalam cakupan area' : 'Di luar radius cakupan area') + '</span>'
      + '<span class="small muted">' + esc(h.titik.lat.toFixed(5)) + ', ' + esc(h.titik.lng.toFixed(5)) + '</span></div>';
    if (h.area_cakupan) {
      html += baris('Area Anda', '<strong>' + esc(h.area_cakupan.nama) + '</strong><span class="sub">'
        + h.area_cakupan.jarak_teks + ' dari pusat area (radius ' + h.radius_area + ' m)</span>',
        '<a class="btn btn-xs btn-ghost" href="' + base + '/daftar?area=' + h.area_cakupan.id + '">Daftar</a>');
    } else if (h.area) {
      html += baris('Area terdekat', esc(h.area.nama) + '<span class="sub">' + h.area.jarak_teks + ' dari lokasi Anda</span>',
        '<a class="btn btn-xs btn-ghost" href="' + base + '/daftar?area=' + h.area.id + '">Daftar</a>');
    }
    if (h.odp) {
      html += baris('ODP terdekat',
        '<strong class="mono">' + esc(h.odp.kode) + '</strong> ' + esc(h.odp.nama || '')
        + '<span class="sub">' + h.odp.jarak_teks + ' · ' + (h.odp.sisa > 0 ? h.odp.sisa + ' port tersedia' : 'port penuh') + '</span>',
        '<a class="btn btn-xs btn-primary" href="' + esc(h.odp.maps_url) + '" target="_blank" rel="noopener">Rute</a>');
    }
    if (h.odc) {
      html += baris('ODC terdekat', '<strong class="mono">' + esc(h.odc.kode) + '</strong><span class="sub">'
        + h.odc.jarak_teks + ' · ' + h.odc.odp_total + ' ODP tersambung</span>');
    }
    if (h.fider) {
      html += baris('Fider terdekat', '<strong class="mono">' + esc(h.fider.kode) + '</strong> ' + esc(h.fider.nama || '')
        + '<span class="sub">' + h.fider.jarak_teks + '</span>');
    }
    if (h.pilihan && h.pilihan.length > 1) {
      html += '<div class="cov-hasil-list"><span class="cov-list-head">ODP terdekat lainnya</span>';
      h.pilihan.slice(1).forEach(function (o) {
        html += '<div class="cov-list-row"><span class="mono">' + esc(o.kode) + '</span>'
          + '<span class="small muted">' + esc(o.nama || '') + '</span>'
          + '<span class="small">' + o.jarak_teks + ' · ' + (o.sisa > 0 ? o.sisa + ' port' : 'penuh') + '</span></div>';
      });
      html += '</div>';
    }
    html += '<p class="small muted cov-catatan">' + esc(h.keterangan || '') + '<br>' + esc(h.catatan || '') + '</p>';
    hasilEl.innerHTML = html;
  }

  function tandaiSaya(lat, lng) {
    groups.saya.clearLayers();
    var ll = [lat, lng];
    L.circle(ll, {
      radius: 60, color: '#ef4444', weight: 1.5, fillColor: '#ef4444', fillOpacity: 0.25
    }).addTo(groups.saya);
    L.marker(ll, { icon: pin('#ef4444', 'Anda', 'bulat') })
      .bindPopup('<div class="cov-pop"><strong>Lokasi Anda</strong><br><span class="mono">'
        + lat.toFixed(5) + ', ' + lng.toFixed(5) + '</span></div>')
      .addTo(groups.saya);
    groups.saya.addTo(map);
  }

  function cari(lat, lng, dariPeta) {
    var nomor = ++mintaKe;
    status('Menghitung jaringan terdekat…');
    if (!dariPeta) tandaiSaya(lat, lng);
    var url = base + '/cakupan/cari?lat=' + encodeURIComponent(lat) + '&lng=' + encodeURIComponent(lng)
      + (state.area ? '&area=' + encodeURIComponent(state.area) : '');
    fetch(url, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (h) {
        if (nomor !== mintaKe) return;
        if (!h || !h.ok) { status((h && h.message) || 'Lokasi tidak bisa diperiksa.', true); tampilHasil(h); return; }
        status('Jaringan terdekat ditemukan.');
        tampilHasil(h);
        tandaiSaya(lat, lng);
        if (h.odp && h.odp.koordinat) {
          map.fitBounds(L.latLngBounds([[lat, lng], h.odp.koordinat]).pad(0.5), { maxZoom: 16 });
        } else {
          map.setView([lat, lng], Math.max(13, s.zoom || 13));
        }
      })
      .catch(function () { status('Gagal memeriksa lokasi. Periksa koneksi lalu coba lagi.', true); });
  }

  /* --------------------------------------------------------------- event */

  var btn = document.getElementById('cov-lokasi');
  if (btn) {
    btn.addEventListener('click', function () {
      if (!navigator.geolocation) {
        status('Browser ini tidak mendukung deteksi lokasi. Masukkan koordinat manual di bawah.', true);
        return;
      }
      btn.disabled = true;
      status('Meminta izin lokasi…');
      navigator.geolocation.getCurrentPosition(function (pos) {
        btn.disabled = false;
        cari(pos.coords.latitude, pos.coords.longitude, false);
      }, function (err) {
        btn.disabled = false;
        var pesan = err && err.code === 1
          ? 'Izin lokasi ditolak. Izinkan akses lokasi di browser, atau masukkan koordinat manual.'
          : 'Lokasi tidak bisa dibaca (' + ((err && err.message) || 'tidak diketahui') + '). Coba lagi di area terbuka.';
        status(pesan, true);
      }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
    });
  }

  var formManual = document.getElementById('cov-form-manual');
  if (formManual) {
    formManual.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = String((document.getElementById('cov-titik') || {}).value || '').trim();
      var m = /^(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(v);
      if (!m) { status('Format koordinat: lat,lng — contoh -7.2175,107.9023', true); return; }
      cari(Number(m[1]), Number(m[2]), false);
    });
  }

  var selArea = document.getElementById('cov-area');
  if (selArea) {
    selArea.addEventListener('change', function () {
      state.area = selArea.value;
      gambar();
      pusatkan();
      try {
        var u = new URL(window.location.href);
        if (state.area) u.searchParams.set('area', state.area); else u.searchParams.delete('area');
        window.history.replaceState({}, '', u.toString());
      } catch (e) { /* diabaikan */ }
    });
  }

  var btnUlang = document.getElementById('cov-ulang');
  if (btnUlang) btnUlang.addEventListener('click', pusatkan);

  Array.prototype.slice.call(document.querySelectorAll('[data-cov-layer]')).forEach(function (el) {
    el.addEventListener('change', function () {
      state.layer[el.getAttribute('data-cov-layer')] = el.checked;
      gambar();
    });
  });

  map.on('click', function (e) {
    cari(Number(e.latlng.lat.toFixed(7)), Number(e.latlng.lng.toFixed(7)), false);
  });

  gambar();
  pusatkan();
  setTimeout(function () { map.invalidateSize(); }, 250);
})();

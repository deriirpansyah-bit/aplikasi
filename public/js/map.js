/* BillingNet — peta pelanggan (Leaflet) */
(function () {
  'use strict';
  var data = window.BILINGNET_MAP;
  if (!data || typeof L === 'undefined') return;

  var map = L.map('map', { zoomControl: true, scrollWheelZoom: true }).setView([-2.5, 118], 5);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap'
  }).addTo(map);

  var groups = {
    pelanggan: L.layerGroup().addTo(map),
    odp: L.layerGroup().addTo(map),
    odc: L.layerGroup().addTo(map),
    fider: L.layerGroup().addTo(map),
    perangkat: L.layerGroup().addTo(map),
    jalur: L.layerGroup().addTo(map),
    radius: L.layerGroup()
  };

  var STATUS_COLOR = { aktif: '#22c55e', isolir: '#f59e0b', nonaktif: '#94a3b8', berhenti: '#ef4444', pending: '#0ea5e9' };
  var state = { area: '', status: '', koneksi: '', radius: 800, label: false, cari: '' };
  var allPoints = [];

  function pin(color, text) {
    return L.divIcon({
      className: '', iconSize: [26, 26], iconAnchor: [13, 26], popupAnchor: [0, -22],
      html: '<div class="map-pin" style="background:' + color + '"><span>' + (text || '') + '</span></div>'
    });
  }

  function money(n) { return 'Rp ' + (Math.round(n || 0)).toLocaleString('id-ID'); }

  function passFilter(item) {
    if (state.area && String(item.area_id) !== String(state.area)) return false;
    if (state.cari) {
      var teks = [item.nama, item.kode, item.layanan, item.alamat, item.pppoe, item.paket, item.telepon]
        .join(' ').toLowerCase();
      if (teks.indexOf(state.cari) < 0) return false;
    }
    if (state.status && String(item.status) !== state.status) return false;
    if (state.koneksi) {
      var k = String(item.koneksi_status || 'belum');
      if (state.koneksi === 'online' && k !== 'online') return false;
      if (state.koneksi === 'offline' && !(k === 'offline' || k === 'gagal')) return false;
      if (state.koneksi === 'belum' && k !== 'belum' && k !== '') return false;
    }
    return true;
  }

  function render() {
    groups.pelanggan.clearLayers();
    groups.odp.clearLayers();
    groups.odc.clearLayers();
    groups.fider.clearLayers();
    groups.perangkat.clearLayers();
    groups.jalur.clearLayers();
    groups.radius.clearLayers();
    allPoints = [];

    data.odc.forEach(function (o) {
      if (state.area && String(o.area_id || '') !== String(state.area)) return;
      allPoints.push(o.koordinat);
      L.marker(o.koordinat, { icon: pin('#8b5cf6', 'C') })
        .bindPopup('<div class="map-pop"><strong>' + o.kode + '</strong>' + o.nama + '<br>Area: ' + (o.area || '-') +
          '<br>Port: ' + o.port + '<br><a href="' + window.location.pathname.replace(/\/peta$/, '') + '/odc/' + o.id + '">Detail ODC</a></div>')
        .addTo(groups.odc);
    });

    data.odp.forEach(function (o) {
      if (state.area && String(o.area_id || '') !== String(state.area)) return;
      allPoints.push(o.koordinat);
      var pct = o.kapasitas ? Math.round(o.dipakai / o.kapasitas * 100) : 0;
      L.marker(o.koordinat, { icon: pin(pct > 85 ? '#f59e0b' : '#0ea5e9', 'P') })
        .bindPopup('<div class="map-pop"><strong>' + o.kode + '</strong>' + o.nama + '<br>Area: ' + (o.area || '-') +
          '<br>Terpakai: ' + o.dipakai + '/' + o.kapasitas + ' (' + pct + '%)</div>')
        .addTo(groups.odp);
      if (document.getElementById('l-label') && document.getElementById('l-label').checked) {
        L.marker(o.koordinat, { icon: L.divIcon({ className: '', html: '<span style="font-size:10px;font-weight:700;color:#0369a1;background:#fff;padding:1px 4px;border-radius:3px;white-space:nowrap">' + o.kode + '</span>', iconAnchor: [-6, 14] }) }).addTo(groups.odp);
      }
    });

    (data.fider || []).forEach(function (f) {
      if (state.area && String(f.area_id || '') !== String(state.area)) return;
      allPoints.push(f.koordinat);
      L.marker(f.koordinat, { icon: pin('#6366f1', 'F') })
        .bindPopup('<div class="map-pop"><strong>Fider ' + f.nama + '</strong>' + f.kode +
          '<br>Area: ' + (f.area || '-') + (f.olt ? '<br>OLT: ' + f.olt : '') +
          '<br>ODC terpasang: ' + f.odc_dipakai + '/' + f.jumlah_port + ' port</div>')
        .addTo(groups.fider);
    });

    data.perangkat.forEach(function (d) {
      allPoints.push(d.koordinat);
      L.marker(d.koordinat, { icon: pin('#f59e0b', 'D') })
        .bindPopup('<div class="map-pop"><strong>' + d.nama + '</strong>Perangkat: ' + d.tipe + '<br>Status: ' + (d.status || '-') + '</div>')
        .addTo(groups.perangkat);
    });

    data.markers.forEach(function (p) {
      if (!passFilter(p)) return;
      allPoints.push(p.koordinat);
      // Marker pelanggan berwarna status sambungan NYATA ke router:
      // hijau = online, merah = tidak terhubung, abu-abu = belum dicek (#17).
      var color = p.warna || (p.online ? '#22c55e' : '#ef4444');
      var statusTeks = p.online ? 'Online (terhubung router)'
        : (p.koneksi_status === 'offline' || p.koneksi_status === 'gagal' ? 'Tidak terhubung' : 'Belum dicek');
      var m = L.marker(p.koordinat, { icon: pin(color, '') })
        .bindPopup('<div class="map-pop"><strong>' + p.nama + '</strong>' +
          '<span class="mono">' + p.kode + '</span><br>' + (p.alamat || '') + '<br>' +
          (p.paket ? 'Paket: ' + p.paket + '<br>' : '') +
          (p.layanan ? 'No. Layanan: ' + p.layanan + '<br>' : '') +
          (p.pppoe ? 'User PPPoE: ' + p.pppoe + '<br>' : '') +
          (p.telepon ? 'Telp: ' + p.telepon + '<br>' : '') +
          (p.area ? 'Area: ' + p.area + '<br>' : '') +
          (p.odc ? 'ODC: ' + p.odc + (p.port_odp ? ' · Port ODP ' + p.port_odp : '') + '<br>' : '') +
          (p.odp ? 'ODP: ' + p.odp + (p.jarak_odp_teks ? ' · jarak ' + p.jarak_odp_teks : '') + '<br>' : '') +
          'Status: ' + p.status + '<br>Tarif: ' + money(p.tarif) + '<br>' +
          '<strong style="color:' + color + '">' + statusTeks + '</strong>' +
          (p.koneksi_pesan ? '<br><span class="small">' + p.koneksi_pesan + '</span>' : '') +
          (p.koneksi_at ? '<br><span class="small">dicek ' + p.koneksi_at + '</span>' : '') +
          '<br><a href="' + window.location.pathname.replace(/\/peta$/, '') + '/pelanggan/' + p.id + '">Buka pelanggan</a></div>')
        .addTo(groups.pelanggan);
      if (state.label) m.bindTooltip(p.nama, { permanent: true, direction: 'right', className: 'small' });
      if (document.getElementById('l-jalur') && document.getElementById('l-jalur').checked && p.odp_koordinat) {
        L.polyline([p.odp_koordinat, p.koordinat], { color: color, weight: 1.4, opacity: .55, dashArray: '4 4' }).addTo(groups.jalur);
      }
    });

    if (document.getElementById('l-radius') && document.getElementById('l-radius').checked) {
      data.area.forEach(function (a) {
        if (!a.koordinat) return;
        if (state.area && String(a.id) !== String(state.area)) return;
        L.circle(a.koordinat, { radius: state.radius, color: '#14b8a6', weight: 1, fillColor: '#14b8a6', fillOpacity: .06 })
          .bindTooltip(a.kode + ' · radius ' + state.radius + ' m', { permanent: false }).addTo(groups.radius);
      });
    }
  }

  function applyVisibility() {
    var map_ = { 'l-pelanggan': 'pelanggan', 'l-odp': 'odp', 'l-odc': 'odc', 'l-fider': 'fider', 'l-perangkat': 'perangkat', 'l-jalur': 'jalur', 'l-radius': 'radius' };
    Object.keys(map_).forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var layer = groups[map_[id]];
      if (el.checked) { map.addLayer(layer); } else { map.removeLayer(layer); }
    });
    render();
  }

  render();
  if (allPoints.length) {
    try { map.fitBounds(L.latLngBounds(allPoints).pad(0.2), { maxZoom: 15 }); } catch (e) { /* diabaikan */ }
  }

  ['l-pelanggan', 'l-odp', 'l-odc', 'l-fider', 'l-perangkat', 'l-jalur', 'l-radius', 'l-label'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', applyVisibility);
  });
  var fArea = document.getElementById('f-area');
  if (fArea) fArea.addEventListener('change', function () { state.area = fArea.value; render(); });
  var fStatus = document.getElementById('f-status');
  if (fStatus) fStatus.addEventListener('change', function () { state.status = fStatus.value; render(); });
  var fKoneksi = document.getElementById('f-koneksi');
  if (fKoneksi) fKoneksi.addEventListener('change', function () { state.koneksi = fKoneksi.value; render(); });
  var fCari = document.getElementById('f-cari');
  if (fCari) fCari.addEventListener('input', function () {
    state.cari = String(fCari.value || '').trim().toLowerCase();
    render();
  });
  var fRadius = document.getElementById('f-radius');
  if (fRadius) fRadius.addEventListener('change', function () { state.radius = Math.max(0, parseInt(fRadius.value, 10) || 0); render(); });

  setTimeout(function () { map.invalidateSize(); }, 250);
})();

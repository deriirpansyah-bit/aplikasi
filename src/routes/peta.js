'use strict';

const express = require('express');
const { db } = require('../db');
const auth = require('../auth');
const ui = require('../ui');

const r = express.Router();

function titik(str) {
  const m = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(String(str || ''));
  return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
}

r.get('/peta', auth.guard('map'), (req, res) => {
  const base = res.locals.base;
  const area = db.prepare('SELECT * FROM area ORDER BY nama').all();
  const pelanggan = db.prepare(`SELECT p.id, p.kode, p.nama, p.alamat, p.koordinat, p.telepon, p.area_id,
      s.nama AS status_nama, s.warna AS status_warna, o.kode AS odp_kode, o.koordinat AS odp_koordinat, o.id AS odp_id,
      c.kode AS odc_kode, c.koordinat AS odc_koordinat, a.nama AS area_nama,
      pk.nama AS paket_nama, l.kode AS kode_layanan, l.tarif, l.status AS status_layanan,
      l.koneksi_status, l.koneksi_at, l.koneksi_pesan, l.pppoe_user, l.port_odp,
      m.nama AS router_nama
    FROM pelanggan p LEFT JOIN status_pelanggan s ON s.id=p.status_id
    LEFT JOIN odp o ON o.id=p.odp_id LEFT JOIN odc c ON c.id=o.odc_id
    LEFT JOIN area a ON a.id=p.area_id
    LEFT JOIN layanan l ON l.pelanggan_id=p.id AND l.status IN ('aktif','isolir')
    LEFT JOIN paket pk ON pk.id=l.paket_id LEFT JOIN mikrotik m ON m.id=l.mikrotik_id
    WHERE p.aktif=1 GROUP BY p.id`).all();
  const odp = db.prepare(`SELECT o.*, a.nama AS area_nama, (SELECT COUNT(*) FROM layanan l WHERE l.odp_id=o.id AND l.status='aktif') AS dipakai
    FROM odp o LEFT JOIN area a ON a.id=o.area_id`).all();
  const odc = db.prepare('SELECT o.*, a.nama AS area_nama FROM odc o LEFT JOIN area a ON a.id=o.area_id').all();
  const fider = db.prepare(`SELECT f.*, a.nama AS area_nama, o.nama AS olt_nama,
      (SELECT COUNT(*) FROM odc c WHERE c.fider_id=f.id) AS odc_dipakai
    FROM fider f LEFT JOIN area a ON a.id=f.area_id LEFT JOIN olt o ON o.id=f.olt_id WHERE f.aktif=1`).all();
  const perangkat = db.prepare("SELECT id, nama, tipe, koordinat, status FROM perangkat WHERE koordinat IS NOT NULL AND koordinat<>''").all();

  const jarak = require('../lib/jarak');
  const markers = pelanggan.filter(p => titik(p.koordinat)).map(p => {
    // Warna marker mengikuti status sambungan NYATA ke router (permintaan #17):
    // online = hijau, offline = merah, belum dicek = abu-abu.
    const koneksi = String(p.koneksi_status || 'belum');
    const online = koneksi === 'online';
    const warna = online ? '#22c55e' : (koneksi === 'offline' || koneksi === 'gagal' ? '#ef4444' : '#94a3b8');
    return {
      id: p.id, nama: p.nama, kode: p.kode, koordinat: titik(p.koordinat), alamat: p.alamat || '',
      telepon: p.telepon || '', status: p.status_layanan || p.status_nama || 'aktif', area_id: p.area_id,
      area: p.area_nama || '', status_pelanggan: p.status_nama || '',
      paket: p.paket_nama || '', layanan: p.kode_layanan || '', tarif: p.tarif || 0,
      pppoe: p.pppoe_user || '', port_odp: p.port_odp || '',
      router: p.router_nama || '',
      koneksi_status: koneksi, koneksi_at: p.koneksi_at || '', koneksi_pesan: p.koneksi_pesan || '',
      online, warna,
      odp: p.odp_kode || '', odp_koordinat: titik(p.odp_koordinat),
      odc: p.odc_kode || '', odc_koordinat: titik(p.odc_koordinat),
      jarak_odp: p.odp_koordinat ? jarak.jarakMeter(p.koordinat, p.odp_koordinat) : null,
      jarak_odp_teks: p.odp_koordinat ? jarak.formatJarak(jarak.jarakMeter(p.koordinat, p.odp_koordinat)) : ''
    };
  });
  const odpMarkers = odp.filter(o => titik(o.koordinat)).map(o => ({
    id: o.id, kode: o.kode, nama: o.nama, koordinat: titik(o.koordinat), area: o.area_nama || '', area_id: o.area_id || '',
    kapasitas: o.kapasitas || o.port_total || 0, dipakai: o.dipakai
  }));
  const odcMarkers = odc.filter(o => titik(o.koordinat)).map(o => ({
    id: o.id, kode: o.kode, nama: o.nama, koordinat: titik(o.koordinat), area: o.area_nama || '', area_id: o.area_id || '', port: o.port_total
  }));
  const deviceMarkers = perangkat.map(d => ({ ...d, koordinat: titik(d.koordinat) })).filter(d => d.koordinat);
  const fiderMarkers = fider.filter(f => titik(f.koordinat)).map(f => ({
    id: f.id, kode: f.kode || '', nama: f.nama, koordinat: titik(f.koordinat),
    area: f.area_nama || '', area_id: f.area_id || '', olt: f.olt_nama || '', jumlah_port: f.jumlah_port || 0, odc_dipakai: f.odc_dipakai || 0
  }));
  const tanpaKoordinat = pelanggan.length - markers.length;
  const jumlahOnline = markers.filter(m => m.online).length;
  const jumlahOffline = markers.filter(m => m.koneksi_status === 'offline' || m.koneksi_status === 'gagal').length;
  const belumDicek = markers.length - jumlahOnline - jumlahOffline;
  const data = { markers, odp: odpMarkers, odc: odcMarkers, fider: fiderMarkers, perangkat: deviceMarkers, area: area.map(a => ({ id: a.id, nama: a.nama, kode: a.kode_area, koordinat: titik(a.koordinat), radius: 800 })) };

  const body = `
  ${ui.toolbar(`<div class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" id="f-cari" placeholder="Cari nama / kode / no. layanan / serial" style="min-width:240px" autocomplete="off">
      <select class="input" id="f-area"><option value="">Semua area</option>${area.map(a => `<option value="${a.id}">${ui.esc(a.nama)}</option>`).join('')}</select>
      <select class="input" id="f-status"><option value="">Semua status</option>
        <option value="aktif">Aktif</option><option value="isolir">Isolir</option><option value="nonaktif">Nonaktif</option></select>
      <select class="input" id="f-koneksi"><option value="">Semua sambungan</option>
        <option value="online">Online</option><option value="offline">Tidak terhubung</option><option value="belum">Belum dicek</option></select>
      <input class="input" id="f-radius" type="number" min="0" step="100" value="800" title="Radius area (meter)" style="width:140px">
      <span class="small muted">radius (m)</span>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/pelanggan">${ui.icon('users', 15)} Data pelanggan</a>
      <a class="btn btn-ghost" href="${res.locals.base}/cakupan" target="_blank" rel="noopener">${ui.icon('map', 15)} Peta cakupan publik</a>
    </div>`)}
  <div class="grid-5" style="margin-bottom:18px">
    ${ui.statCard('Pelanggan di peta', ui.num(markers.length), { icon: 'map', color: '#0ea5e9', foot: `${tanpaKoordinat} belum ada koordinat` })}
    ${ui.statCard('ODP', ui.num(odpMarkers.length), { icon: 'box', color: '#14b8a6' })}
    ${ui.statCard('ODC', ui.num(odcMarkers.length), { icon: 'layers', color: '#8b5cf6' })}
    ${ui.statCard('Fider', ui.num(fiderMarkers.length), { icon: 'link', color: '#6366f1' })}
    ${ui.statCard('Perangkat', ui.num(deviceMarkers.length), { icon: 'router', color: '#f59e0b' })}
  </div>
  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Online (terhubung router)', ui.num(jumlahOnline), { icon: 'signal', color: '#22c55e', foot: 'marker hijau di peta' })}
    ${ui.statCard('Tidak terhubung', ui.num(jumlahOffline), { icon: 'power', color: '#ef4444', foot: 'marker merah di peta' })}
    ${ui.statCard('Belum dicek', ui.num(belumDicek), { icon: 'clock', color: '#94a3b8', foot: 'marker abu-abu' })}
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/koneksi" style="--kpi:#0ea5e9">
      <span class="kpi-label">Cek koneksi massal</span><strong class="kpi-value">${ui.icon('plug', 22)}</strong>
      <span class="kpi-sub">Perbarui status semua layanan</span></a>
  </div>
  ${tanpaKoordinat ? `<div class="alert">${ui.icon('warning', 17)} ${tanpaKoordinat} pelanggan belum memiliki titik koordinat sehingga tidak tampil di peta. Lengkapi di halaman edit pelanggan (format <span class="mono">lat,lng</span>).</div>` : ''}
  <div class="map-shell">
    <div id="map"></div>
    <div class="map-panel">
      <h4>Layer</h4>
      <div class="map-legend">
        <label><input type="checkbox" id="l-pelanggan" checked> Pelanggan <span class="muted small">(${markers.length})</span></label>
        <label><input type="checkbox" id="l-odp" checked> ODP <span class="muted small">(${odpMarkers.length})</span></label>
        <label><input type="checkbox" id="l-odc" checked> ODC <span class="muted small">(${odcMarkers.length})</span></label>
        <label><input type="checkbox" id="l-fider" checked> Fider <span class="muted small">(${fiderMarkers.length})</span></label>
        <label><input type="checkbox" id="l-perangkat" checked> Perangkat <span class="muted small">(${deviceMarkers.length})</span></label>
        <label><input type="checkbox" id="l-jalur" checked> Jalur ODP → pelanggan</label>
        <label><input type="checkbox" id="l-radius"> Radius area</label>
        <label><input type="checkbox" id="l-label"> Label nama</label>
      </div>
      <hr style="border:0;border-top:1px solid var(--line);margin:10px 0">
      <h4>Legenda</h4>
      <div class="map-legend small">
        <span><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#22c55e"></i> Online (terhubung router)</span>
        <span><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#ef4444"></i> Tidak terhubung</span>
        <span><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#94a3b8"></i> Belum dicek</span>
        <span><i style="display:inline-block;width:10px;height:10px;transform:rotate(45deg);background:#0ea5e9"></i> ODP</span>
        <span><i style="display:inline-block;width:10px;height:10px;transform:rotate(45deg);background:#8b5cf6"></i> ODC</span>
        <span><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:#6366f1"></i> Fider</span>
      </div>
    </div>
  </div>
  `;
  const script = `<script>window.BILINGNET_MAP = ${JSON.stringify(data).replace(/<\//g, '<\\/')};</script>
  <script src="${base}/assets/js/map.js?v=${res.locals.assetVersion}"></script>`;
  res.send(ui.layoutAdmin(res, { title: 'Peta Pelanggan', subtitle: 'Monitoring lokasi pelanggan, ODC & ODP', body, wide: true, script }));
});

module.exports = r;

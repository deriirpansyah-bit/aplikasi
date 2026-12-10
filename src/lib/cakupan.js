'use strict';

/**
 * Data & perhitungan **peta cakupan area** untuk website publik.
 *
 * Satu sumber data dipakai dua tempat:
 *  - halaman publik `GET /cakupan` (marker area / fider / ODC / ODP), dan
 *  - endpoint `GET /cakupan/cari` (deteksi lokasi → jaringan terdekat).
 *
 * Angka jarak dihitung di server memakai `lib/jarak` (Haversine, jarak garis
 * lurus). Tidak ada angka karangan: titik tanpa koordinat tidak ditampilkan,
 * dan bila belum ada perangkat berkoordinat jawabannya jujur “belum bisa diukur”.
 */

const { db, getSetting } = require('../db');
const jarak = require('./jarak');

function num(v, bawaan = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : bawaan;
}

/** Radius lingkaran tiap area (meter) dari pengaturan. */
function radiusArea() {
  return Math.max(50, Math.min(50000, num(getSetting('situs.cakupan_radius', '800'), 800)));
}

/** Radius pencarian “jaringan terdekat” (meter). */
function radiusCari() {
  return Math.max(100, Math.min(100000, num(getSetting('situs.cakupan_cari_radius', '3000'), 3000)));
}

/** Setelan tampilan peta cakupan (dipakai halaman & JS). */
function setelan() {
  const pusat = jarak.titik(getSetting('situs.cakupan_pusat', ''));
  return {
    aktif: String(getSetting('situs.cakupan_aktif', '1')) === '1',
    judul: getSetting('situs.cakupan_judul', 'Peta Cakupan Area'),
    sub: getSetting('situs.cakupan_sub', ''),
    radius: radiusArea(),
    radius_cari: radiusCari(),
    pusat: pusat ? { lat: pusat[0], lng: pusat[1] } : null,
    zoom: Math.max(3, Math.min(19, num(getSetting('situs.cakupan_zoom', '12'), 12))),
    label: String(getSetting('situs.cakupan_label', '1')) === '1',
    deteksi: String(getSetting('situs.cakupan_deteksi', '1')) === '1',
    layer: {
      area: String(getSetting('situs.cakupan_layer_area', '1')) === '1',
      fider: String(getSetting('situs.cakupan_layer_fider', '1')) === '1',
      odc: String(getSetting('situs.cakupan_layer_odc', '1')) === '1',
      odp: String(getSetting('situs.cakupan_layer_odp', '1')) === '1'
    }
  };
}

/** Semua titik jaringan (area, fider, ODC, ODP) yang punya koordinat. */
function data() {
  const area = db.prepare(`SELECT a.id, a.kode_area, a.nama, a.alamat, a.koordinat, a.keterangan,
      (SELECT COUNT(*) FROM layanan l WHERE l.area_id = a.id AND l.status = 'aktif') AS layanan_aktif,
      (SELECT COUNT(*) FROM odc c WHERE c.area_id = a.id) AS odc_total,
      (SELECT COUNT(*) FROM odp o WHERE o.area_id = a.id) AS odp_total,
      (SELECT COUNT(*) FROM fider f WHERE f.area_id = a.id) AS fider_total
    FROM area a WHERE a.aktif = 1 ORDER BY a.nama`).all();

  const fider = db.prepare(`SELECT f.id, f.kode, f.nama, f.koordinat, f.jumlah_port, f.area_id, f.arah,
      a.nama AS area_nama, o.nama AS olt_nama,
      (SELECT COUNT(*) FROM odc c WHERE c.fider_id = f.id) AS odc_dipakai
    FROM fider f LEFT JOIN area a ON a.id = f.area_id LEFT JOIN olt o ON o.id = f.olt_id
    WHERE f.aktif = 1 ORDER BY f.nama`).all();

  const odc = db.prepare(`SELECT c.id, c.kode, c.nama, c.koordinat, c.port_total, c.area_id,
      a.nama AS area_nama, (SELECT COUNT(*) FROM odp o WHERE o.odc_id = c.id) AS odp_total
    FROM odc c LEFT JOIN area a ON a.id = c.area_id ORDER BY c.kode`).all();

  const odp = db.prepare(`SELECT o.id, o.kode, o.nama, o.koordinat, o.kapasitas, o.port_total, o.area_id, o.odc_id,
      a.nama AS area_nama, c.kode AS odc_kode,
      (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = o.id AND l.status = 'aktif') AS terpakai
    FROM odp o LEFT JOIN area a ON a.id = o.area_id LEFT JOIN odc c ON c.id = o.odc_id ORDER BY o.kode`).all();

  const titikArea = area.filter(a => jarak.titik(a.koordinat)).map(a => ({
    id: a.id, kode: a.kode_area || '', nama: a.nama, alamat: a.alamat || '',
    koordinat: jarak.titik(a.koordinat), keterangan: a.keterangan || '',
    layanan_aktif: num(a.layanan_aktif), odc_total: num(a.odc_total), odp_total: num(a.odp_total),
    fider_total: num(a.fider_total)
  }));
  const titikFider = fider.filter(f => jarak.titik(f.koordinat)).map(f => ({
    id: f.id, kode: f.kode || '', nama: f.nama, koordinat: jarak.titik(f.koordinat),
    area_id: f.area_id || '', area: f.area_nama || '', olt: f.olt_nama || '',
    jumlah_port: num(f.jumlah_port), odc_dipakai: num(f.odc_dipakai), arah: f.arah || ''
  }));
  const titikOdc = odc.filter(c => jarak.titik(c.koordinat)).map(c => ({
    id: c.id, kode: c.kode || '', nama: c.nama, koordinat: jarak.titik(c.koordinat),
    area_id: c.area_id || '', area: c.area_nama || '', port_total: num(c.port_total),
    odp_total: num(c.odp_total)
  }));
  const titikOdp = odp.filter(o => jarak.titik(o.koordinat)).map(o => {
    const kapasitas = num(o.kapasitas || o.port_total, 0);
    const terpakai = num(o.terpakai);
    return {
      id: o.id, kode: o.kode || '', nama: o.nama, koordinat: jarak.titik(o.koordinat),
      area_id: o.area_id || '', area: o.area_nama || '', odc: o.odc_kode || '',
      kapasitas, terpakai, sisa: Math.max(0, kapasitas - terpakai)
    };
  });

  return {
    area: titikArea, fider: titikFider, odc: titikOdc, odp: titikOdp,
    tanpa_koordinat: {
      area: area.length - titikArea.length,
      fider: fider.length - titikFider.length,
      odc: odc.length - titikOdc.length,
      odp: odp.length - titikOdp.length
    }
  };
}

/** Titik terdekat dari sebuah daftar (yang sudah punya `koordinat`). */
function terdekatDari(titikAwal, daftar) {
  let hasil = null;
  for (const it of daftar) {
    const j = jarak.jarakMeter(titikAwal, it.koordinat);
    if (j == null) continue;
    if (!hasil || j < hasil.jarak) hasil = { ...it, jarak: j, jarak_teks: jarak.formatJarak(j) };
  }
  return hasil;
}

/**
 * Deteksi lokasi: cari area/ODP/ODC/fider terdekat dari sebuah koordinat.
 * @param {string|number[]} koordinat "lat,lng"
 * @param {{area_id?:number|string, limit?:number}} [opsi]
 */
function terdekat(koordinat, opsi = {}) {
  const titikAwal = jarak.titik(koordinat);
  if (!titikAwal) {
    return { ok: false, message: 'Titik lokasi tidak valid. Aktifkan izin lokasi di browser atau masukkan koordinat manual.' };
  }
  const d = data();
  const saring = (arr) => (opsi.area_id ? arr.filter(x => String(x.area_id) === String(opsi.area_id)) : arr);

  const radius = radiusArea();
  const areaDekat = terdekatDari(titikAwal, d.area);
  const areaCakupan = d.area
    .map(a => ({ ...a, jarak: jarak.jarakMeter(titikAwal, a.koordinat) }))
    .filter(a => a.jarak != null && a.jarak <= radius)
    .sort((a, b) => a.jarak - b.jarak)[0] || null;

  /* ODP: urut jarak, tetapi pilihan rekomendasi = yang masih punya port.
     Bila semua penuh, tetap sebutkan yang terdekat beserta alasannya. */
  const odpUrut = saring(d.odp)
    .map(o => ({ ...o, jarak: jarak.jarakMeter(titikAwal, o.koordinat) }))
    .filter(o => o.jarak != null)
    .sort((a, b) => a.jarak - b.jarak);
  const odpTersedia = odpUrut.filter(o => o.sisa > 0);
  const odpPilih = odpTersedia[0] || odpUrut[0] || null;
  const limit = Math.max(1, Math.min(20, num(opsi.limit, 5)));
  const odpList = odpUrut.slice(0, limit).map(o => ({
    ...o, jarak_teks: jarak.formatJarak(o.jarak),
    maps_url: `https://www.google.com/maps/dir/?api=1&destination=${o.koordinat[0]},${o.koordinat[1]}&travelmode=driving`
  }));

  const odcDekat = terdekatDari(titikAwal, saring(d.odc));
  const fiderDekat = terdekatDari(titikAwal, saring(d.fider));

  let keterangan = '';
  if (odpPilih) {
    const dalam = odpPilih.jarak <= radiusCari();
    keterangan = `ODP ${odpPilih.kode} berjarak ${jarak.formatJarak(odpPilih.jarak)} dari lokasi Anda`
      + (odpPilih.sisa > 0 ? ` dan masih punya ${odpPilih.sisa} port tersedia.` : ' (port sedang penuh).')
      + (dalam ? '' : ` Jarak ini di luar radius layanan ${jarak.formatJarak(radiusCari())} — hubungi kami untuk konfirmasi.`);
  } else if (d.odp.length) {
    keterangan = 'Belum ada ODP dengan koordinat pada area ini, jadi jaringan terdekat belum bisa diukur.';
  } else {
    keterangan = 'Belum ada data ODP berkoordinat. Isi titik ODP di panel admin agar pencarian jaringan terdekat berfungsi.';
  }

  return {
    ok: true,
    titik: { lat: titikAwal[0], lng: titikAwal[1] },
    sumber: 'garis-lurus',
    catatan: 'Jarak dihitung garis lurus dari titik lokasi Anda ke perangkat (bukan jarak jalur jalan).',
    radius_area: radius,
    radius_cari: radiusCari(),
    dalam_cakupan: !!areaCakupan,
    area_cakupan: areaCakupan
      ? { ...areaCakupan, jarak_teks: jarak.formatJarak(areaCakupan.jarak) }
      : null,
    area: areaDekat ? { ...areaDekat, dalam_radius: areaDekat.jarak <= radius } : null,
    odp: odpPilih ? { ...odpPilih, jarak_teks: jarak.formatJarak(odpPilih.jarak) } : null,
    odc: odcDekat ? { ...odcDekat, jarak_teks: jarak.formatJarak(odcDekat.jarak) } : null,
    fider: fiderDekat ? { ...fiderDekat, jarak_teks: jarak.formatJarak(fiderDekat.jarak) } : null,
    pilihan: odpList,
    keterangan
  };
}

module.exports = { data, setelan, terdekat, radiusArea, radiusCari };

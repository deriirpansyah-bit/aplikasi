'use strict';

/**
 * Hitung jarak (meter) antara dua koordinat "lat,lng" memakai formula Haversine.
 * Semua perhitungan dilakukan di server supaya angka yang ditampilkan konsisten
 * dan bisa diuji — tidak ada angka karangan.
 */

function titik(nilai) {
  if (Array.isArray(nilai) && nilai.length === 2) {
    const lat = Number(nilai[0]);
    const lng = Number(nilai[1]);
    return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
  }
  const m = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(String(nilai || ''));
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return [lat, lng];
}

/** Jarak meter antara dua koordinat (Haversine, radius bumi 6.371 km). */
function jarakMeter(a, b) {
  const p1 = titik(a);
  const p2 = titik(b);
  if (!p1 || !p2) return null;
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(p2[0] - p1[0]);
  const dLng = rad(p2[1] - p1[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(p1[0])) * Math.cos(rad(p2[0])) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}

/** Format jarak ramah: < 1000 m → “850 m”, ≥ 1 km → “1,24 km”. */
function formatJarak(meter) {
  const m = Number(meter);
  if (!Number.isFinite(m) || m < 0) return '-';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(2).replace('.', ',')} km`;
}

/**
 * ODP terdekat dari sebuah koordinat.
 *
 * @param {string|number[]} koordinat
 * @param {{area_id?:number|string, limit?:number, abaikanOdpId?:number}} [opsi]
 * @returns {{ok:boolean, message?:string, hasil:Array<{odp:object, jarak:number, keterangan:string}>}}
 */
function odpTerdekat(koordinat, opsi = {}) {
  const { db } = require('../db');
  const titikAwal = titik(koordinat);
  if (!titikAwal) return { ok: false, message: 'Koordinat pelanggan belum diisi / tidak valid.', hasil: [] };
  let sql = "SELECT o.*, c.kode AS odc_kode, a.nama AS area_nama FROM odp o LEFT JOIN odc c ON c.id = o.odc_id LEFT JOIN area a ON a.id = o.area_id";
  const params = [];
  if (opsi.area_id) { sql += ' WHERE o.area_id = ?'; params.push(opsi.area_id); }
  sql += ' ORDER BY o.kode';
  const rows = db.prepare(sql).all(...params);

  const hasil = [];
  for (const o of rows) {
    if (opsi.abaikanOdpId && Number(o.id) === Number(opsi.abaikanOdpId)) continue;
    const j = jarakMeter(titikAwal, o.koordinat);
    if (j == null) continue;
    const kapasitas = Number(o.kapasitas || o.port_total || 0);
    const terpakai = db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE odp_id = ? AND port_odp IS NOT NULL").get(o.id).c;
    const sisa = Math.max(0, kapasitas - terpakai);
    hasil.push({
      odp: o, jarak: j, kapasitas, terpakai, sisa,
      keterangan: sisa > 0 ? `${sisa} port tersedia` : 'port penuh'
    });
  }
  hasil.sort((a, b) => a.jarak - b.jarak);
  const limit = Math.max(1, Math.min(50, Number(opsi.limit) || 5));
  return {
    ok: hasil.length > 0,
    message: hasil.length ? `${hasil.length} ODP punya koordinat.` : 'Belum ada ODP dengan koordinat — isi koordinat ODP agar bisa diukur.',
    titik: titikAwal,
    hasil: hasil.slice(0, limit),
    semua: hasil
  };
}

/**
 * Rekomendasi ODP: yang punya port tersedia dan paling dekat.
 * Bila semua ODP penuh, kembalikan yang terdekat dengan catatan “port penuh”.
 */
function rekomendasi(koordinat, opsi = {}) {
  const out = odpTerdekat(koordinat, { ...opsi, limit: 50 });
  if (!out.ok) return { ...out, pilihan: null, alasan: out.message };
  const tersedia = out.hasil.filter(h => h.sisa > 0);
  const pilihan = tersedia[0] || out.hasil[0];
  const alasan = tersedia.length
    ? `ODP ${pilihan.odp.kode} paling dekat (${formatJarak(pilihan.jarak)}) dan masih punya ${pilihan.sisa} port.`
    : `Semua ODP terdekat penuh — ${pilihan.odp.kode} paling dekat (${formatJarak(pilihan.jarak)}) tetapi port habis.`;
  return { ...out, pilihan, alasan };
}

module.exports = { titik, jarakMeter, formatJarak, odpTerdekat, rekomendasi };

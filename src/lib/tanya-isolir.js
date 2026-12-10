'use strict';

/**
 * **Tanya Isolir 2 Bulan** — pengingat bulanan otomatis.
 *
 * Permintaan pemilik aplikasi: bila tagihan/invoice sebuah layanan menunggak
 * **lebih dari 2 bulan** dan layanan sudah diisolir, kirim WhatsApp memakai
 * template `tanya_isolir_2bulan` **setiap bulan** ke nomor pelanggan.
 *
 * Aturan yang dipakai (semuanya dari data nyata, bukan perkiraan):
 *   • layanan berstatus `isolir` (diisolir penjadwal maupun manual), dan
 *   • memiliki **≥ 2 periode** tagihan berstatus `belum`/`sebagian` yang sudah
 *     lewat jatuh tempo (menunggak lebih dari 2 bulan → minimal 3 periode bila
 *     dihitung periode berjalan; lihat `MIN_BULAN`).
 *
 * Idempoten: `ref` pesan memuat layanan + periode berjalan (`<layanan>-<YYYY-MM>`)
 * sehingga pesan hanya terkirim SEKALI per bulan per layanan walaupun penjadwal
 * berjalan berkali-kali atau beberapa worker saling menimpa.
 */

const { db, getSetting } = require('../db');

/** Minimal jumlah periode tertunggak agar pesan dikirim (2 bulan). */
const MIN_BULAN = 2;

/** Apakah fitur aktif (setting `wa.otomatis.tanya_isolir_2bulan`). */
function aktif() {
  return String(getSetting('wa.otomatis.tanya_isolir_2bulan', '0')) === '1';
}

/**
 * Layar kandidat: layanan isolir dengan tunggakan ≥ MIN_BULAN periode.
 * @returns {Array<{id:number,kode:string,pelanggan:string,telepon:string,layanan_id:number,
 *   jumlah_bulan:number,total:number,periode:string}>}
 */
function kandidat(opsi = {}) {
  const batas = Math.max(1, Number(opsi.minBulan || MIN_BULAN));
  const rows = db.prepare(`
    SELECT l.id AS layanan_id, l.kode, l.status, p.nama AS pelanggan, p.telepon,
           COUNT(t.id) AS jumlah_bulan,
           SUM(CASE WHEN t.status = 'belum' THEN t.total ELSE (t.total - COALESCE(t.dibayar,0)) END) AS total,
           GROUP_CONCAT(t.periode) AS periode
      FROM layanan l
      JOIN pelanggan p ON p.id = l.pelanggan_id
      JOIN tagihan t ON t.layanan_id = l.id
     WHERE l.status = 'isolir'
       AND t.status IN ('belum', 'sebagian')
       AND t.jatuh_tempo < date('now')
     GROUP BY l.id
    HAVING COUNT(t.id) >= ?
     ORDER BY COUNT(t.id) DESC, l.id`).all(batas);
  return rows.map(r => ({
    ...r,
    jumlah_bulan: Number(r.jumlah_bulan) || 0,
    total: Number(r.total) || 0
  }));
}

/**
 * Kirim pengingat bulanan untuk semua kandidat.
 * @param {{paksa?:boolean, aktor?:string, batas?:number}} opsi
 */
async function jalankan(opsi = {}) {
  const notif = require('./notif');
  if (!aktif() && !opsi.paksa) {
    return { ok: true, dilewati: true, terkirim: 0, gagal: 0, kandidat: 0, message: 'Tanya isolir 2 bulan nonaktif.' };
  }
  const daftar = kandidat({ minBulan: opsi.minBulan });
  const batas = Math.max(1, Number(opsi.batas) || 40);
  const hasil = [];
  for (const k of daftar.slice(0, batas)) {
    try {
      const out = await notif.eventTanyaIsolir(k.layanan_id, { paksa: !!opsi.paksa });
      hasil.push({
        layanan_id: k.layanan_id, kode: k.kode, pelanggan: k.pelanggan,
        jumlah_bulan: k.jumlah_bulan, total: k.total,
        ok: !!out.ok, dilewati: !!out.dilewati,
        message: out.message || ''
      });
    } catch (err) {
      hasil.push({
        layanan_id: k.layanan_id, kode: k.kode, pelanggan: k.pelanggan,
        jumlah_bulan: k.jumlah_bulan, total: k.total, ok: false, message: err.message
      });
    }
  }
  const terkirim = hasil.filter(h => h.ok).length;
  const gagal = hasil.filter(h => !h.ok && !h.dilewati).length;
  const dilewati = hasil.filter(h => h.dilewati).length;
  return {
    ok: gagal === 0,
    kandidat: daftar.length,
    diproses: hasil.length,
    terkirim,
    gagal,
    dilewati,
    hasil,
    message: `Tanya isolir 2 bulan: ${daftar.length} layanan menunggak ≥ ${MIN_BULAN} bulan · `
      + `${terkirim} pesan terkirim, ${dilewati} dilewati, ${gagal} gagal.`
  };
}

module.exports = { MIN_BULAN, aktif, kandidat, jalankan };

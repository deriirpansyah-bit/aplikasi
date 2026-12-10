'use strict';

/**
 * **Satu sumber angka dashboard** — dipakai dua jalur:
 *  1. render HTML dashboard (`routes/dashboard.js`), dan
 *  2. siaran WebSocket real-time (`lib/rt.js`).
 *
 * Kalau angkanya dihitung di dua tempat, cepat atau lambat keduanya berbeda dan
 * dashboard akan "meloncat" saat socket mengirim angka. Karena itu semua angka
 * live dikumpulkan di `snapshot()` dan `ringkasanDashboard()` hanya membungkus
 * hasilnya.
 *
 * Tanggal & periode memakai **zona aplikasi** (`lib/waktu`), bukan jam UTC
 * server — tanpa itu, antara pukul 00:00–07:00 WIB bulan berjalan masih
 * terbaca bulan sebelumnya.
 */

const { db } = require('../db');
const waktu = require('./waktu');

const satu = (sql, ...p) => { const r = db.prepare(sql).get(...p); return r ? (r.v || 0) : 0; };

const PASANG = "COALESCE(kategori,'gangguan') = 'pemasangan'";
const GANGGUAN = "COALESCE(kategori,'gangguan') <> 'pemasangan'";
const BUKA = "status IN ('baru','ditugaskan','diproses')";

/** Angka tiket untuk dua dashboard terpisah (pasang baru vs gangguan). */
function ringkasTiket() {
  const bulan = waktu.periodeSekarang();
  return {
    pasang: {
      buka: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${PASANG} AND ${BUKA}`),
      baru: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${PASANG} AND status = 'baru'`),
      proses: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${PASANG} AND status IN ('ditugaskan','diproses')`),
      kendala: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${PASANG} AND status = 'kendala'`),
      selesaiBulanIni: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${PASANG} AND status IN ('selesai','ditutup')
        AND substr(COALESCE(resolved_at, updated_at),1,7) = ?`, bulan),
      lewatSla: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${PASANG} AND ${BUKA}
        AND (julianday('now') - julianday(created_at)) * 24 > sla_jam`)
    },
    gangguan: {
      buka: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${GANGGUAN} AND ${BUKA}`),
      baru: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${GANGGUAN} AND status = 'baru'`),
      proses: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${GANGGUAN} AND status IN ('ditugaskan','diproses')`),
      kendala: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${GANGGUAN} AND status = 'kendala'`),
      web: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${GANGGUAN} AND COALESCE(sumber,'admin') = 'web'`),
      lewatSla: satu(`SELECT COUNT(*) AS v FROM tiket WHERE ${GANGGUAN} AND ${BUKA}
        AND (julianday('now') - julianday(created_at)) * 24 > sla_jam`)
    }
  };
}

/** Ringkasan pelanggan/layanan/tagihan (dipakai KPI + donut + kesehatan). */
function ringkasan() {
  const thisMonth = waktu.periodeSekarang();
  const prevMonth = (() => {
    const [y, m] = thisMonth.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 2, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  })();
  return {
    thisMonth, prevMonth,
    pelanggan: satu('SELECT COUNT(*) AS v FROM pelanggan'),
    pelangganAktif: satu('SELECT COUNT(*) AS v FROM pelanggan WHERE aktif = 1'),
    layanan: satu('SELECT COUNT(*) AS v FROM layanan'),
    layananAktif: satu("SELECT COUNT(*) AS v FROM layanan WHERE status = 'aktif'"),
    isolir: satu("SELECT COUNT(*) AS v FROM layanan WHERE status = 'isolir'"),
    baruBulanIni: satu('SELECT COUNT(*) AS v FROM pelanggan WHERE substr(tanggal_daftar,1,7) = ?', thisMonth),
    baruBulanLalu: satu('SELECT COUNT(*) AS v FROM pelanggan WHERE substr(tanggal_daftar,1,7) = ?', prevMonth),
    /* “Layanan Lunas” = layanan yang invoice periode berjalan sudah LUNAS (satu
       layanan dihitung sekali walau punya beberapa invoice periode itu). */
    lunasBulanIni: satu(`SELECT COUNT(DISTINCT layanan_id) AS v FROM tagihan
      WHERE periode = ? AND status = 'lunas'`, thisMonth),
    belumLunasBulanIni: satu(`SELECT COUNT(DISTINCT layanan_id) AS v FROM tagihan
      WHERE periode = ? AND status IN ('belum','sebagian')`, thisMonth)
  };
}

/** Komposisi status layanan untuk donut + komponen status lainnya. */
function komposisi() {
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM layanan GROUP BY status').all();
  const n = Object.fromEntries(rows.map(x => [x.status, x.n]));
  return {
    aktif: n.aktif || 0,
    isolir: n.isolir || 0,
    menunggu: n.pending || 0,
    nonaktif: (n.nonaktif || 0) + (n.berhenti || 0)
  };
}

/**
 * Snapshot angka **live** yang dikirim lewat WebSocket.
 *
 * Kunci datar (dot) supaya klien cukup menulis
 * `document.querySelector('[data-live="kpi.pelanggan"]')` — tidak ada mapping
 * khusus di sisi browser.
 */
function snapshot() {
  const k = ringkasan();
  const t = ringkasTiket();
  const c = komposisi();
  const layananNonAktif = k.layanan - k.layananAktif;
  return {
    'kpi.pelanggan': k.pelanggan,
    'kpi.layanan': k.layanan,
    'kpi.baruBulanIni': k.baruBulanIni,
    'kpi.isolir': k.isolir,
    'kpi.lunasBulanIni': k.lunasBulanIni,

    'layanan.total': k.layanan,
    'layanan.aktif': c.aktif,
    'layanan.isolir': c.isolir,
    'layanan.menunggu': c.menunggu,
    'layanan.nonaktif': c.nonaktif,
    'layanan.semua': c.aktif + c.isolir + c.menunggu + c.nonaktif,

    'bayar.lunas': k.lunasBulanIni,
    'bayar.belum': k.belumLunasBulanIni,

    'kes.aktif': k.layananAktif,
    'kes.nonaktif': layananNonAktif,
    'kes.baruBulanLalu': k.baruBulanLalu,

    'tiket.pasang.buka': t.pasang.buka,
    'tiket.pasang.baru': t.pasang.baru,
    'tiket.pasang.proses': t.pasang.proses,
    'tiket.pasang.kendala': t.pasang.kendala,
    'tiket.pasang.selesai': t.pasang.selesaiBulanIni,
    'tiket.pasang.lewatSla': t.pasang.lewatSla,

    'tiket.gangguan.buka': t.gangguan.buka,
    'tiket.gangguan.baru': t.gangguan.baru,
    'tiket.gangguan.proses': t.gangguan.proses,
    'tiket.gangguan.kendala': t.gangguan.kendala,
    'tiket.gangguan.web': t.gangguan.web,
    'tiket.gangguan.lewatSla': t.gangguan.lewatSla,

    'meta.periode': k.thisMonth,
    'meta.pelangganAktif': k.pelangganAktif
  };
}

module.exports = { snapshot, ringkasan, ringkasTiket, komposisi };

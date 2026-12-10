'use strict';

/**
 * **Promo harga** — diskon berjangka untuk paket layanan.
 *
 * Studi kasus yang diminta pemilik aplikasi:
 *   nama promo “Promo 3 Bulan”, paket “Home 10 Mbps” (Rp 154.000/bulan),
 *   harga promo Rp 104.000/bulan selama **3 bulan**, lalu pelanggan otomatis
 *   kembali ke harga normal paket (Rp 154.000/bulan).
 *
 * Cara kerja:
 *   • Satu baris tabel `promo` = satu program (nama, paket, durasi bulan, harga promo).
 *   • Promo dipasang ke layanan lewat tabel `promo_langganan` dengan **tanggal mulai
 *     manual** dari admin. Masa promo = periode bulan `mulai` s/d
 *     `mulai + (durasi-1) bulan`.
 *   • `billing.hitungTagihan()` memakai `promo.untukLayanan(layananId, periode)`;
 *     tagihan di dalam masa promo berharga promo, setelah itu **otomatis** memakai
 *     tarif normal paket/layanan (tidak perlu aksi tambahan).
 */

const { db, nowISO } = require('../db');
const util = require('./util');
const waktu = require('./waktu');

/**
 * Jenis promo (permintaan pemilik aplikasi):
 *   • `diskon`  — harga per BULAN dipotong selama masa promo (perilaku awal),
 *   • `tahunan` — **Paket Tahunan, bayar langsung**: admin mengisi TOTAL harga
 *     (mis. Rp 950.000 untuk 12 bulan); saat diterapkan semua invoice 12 bulan
 *     dibuat & langsung **LUNAS**, setelah 12 bulan kembali ke harga paket normal.
 *   • `bulanan` — **Paket Bulanan, bayar langsung**: sama, tetapi durasi bebas
 *     (mis. 6 bulan dengan total Rp 600.000).
 * Jenis bayar langsung TIDAK memotong harga invoice berikutnya setelah masa
 * berakhir — masa promo habis = tarif paket normal kembali otomatis.
 */
const JENIS = {
  diskon: 'Diskon harga per bulan',
  tahunan: 'Paket Tahunan — bayar langsung (12 bulan lunas)',
  bulanan: 'Paket Bulanan — bayar langsung (N bulan lunas)'
};
const JENIS_BAYAR_LANGSUNG = ['tahunan', 'bulanan'];

function jenisSah(jenis) {
  return Object.prototype.hasOwnProperty.call(JENIS, String(jenis || '')) ? String(jenis) : 'diskon';
}
function bayarLangsung(jenis) {
  return JENIS_BAYAR_LANGSUNG.includes(jenisSah(jenis));
}
function labelJenis(jenis) {
  const j = jenisSah(jenis);
  if (j === 'tahunan') return 'Paket Tahunan';
  if (j === 'bulanan') return 'Paket Bulanan';
  return 'Diskon';
}

/** Periode (YYYY-MM) dari sebuah tanggal YYYY-MM-DD. */
function periodeDari(tanggal) {
  const t = String(tanggal || '').trim();
  if (/^\d{4}-\d{2}/.test(t)) return t.slice(0, 7);
  return new Date().toISOString().slice(0, 7);
}

function labelPeriode(periode) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  if (!m) return periode || '';
  const bulan = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  return `${bulan[Number(m[2]) - 1]} ${m[1]}`;
}

/** Ambil satu promo (dengan nama paket & harga normal). */
function ambil(id) {
  return db.prepare(`SELECT pr.*, pk.nama AS paket_nama, pk.harga AS paket_harga,
      (SELECT COUNT(*) FROM promo_langganan pl WHERE pl.promo_id = pr.id AND pl.status = 'aktif') AS jumlah_aktif
    FROM promo pr LEFT JOIN paket pk ON pk.id = pr.paket_id WHERE pr.id = ?`).get(Number(id) || 0) || null;
}

/** Daftar promo (+ jumlah penerapan aktif/selesai). */
function daftar(filter = {}) {
  let sql = `SELECT pr.*, pk.nama AS paket_nama, pk.harga AS paket_harga,
      (SELECT COUNT(*) FROM promo_langganan pl WHERE pl.promo_id = pr.id AND pl.status = 'aktif') AS jumlah_aktif,
      (SELECT COUNT(*) FROM promo_langganan pl WHERE pl.promo_id = pr.id) AS jumlah_total
    FROM promo pr LEFT JOIN paket pk ON pk.id = pr.paket_id WHERE 1=1`;
  const params = [];
  if (filter.aktif === '1') sql += ' AND pr.aktif = 1';
  if (filter.aktif === '0') sql += ' AND pr.aktif = 0';
  const q = String(filter.q || '').trim();
  if (q) { sql += ' AND (pr.nama LIKE ? OR pk.nama LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
  sql += ' ORDER BY pr.aktif DESC, pr.id DESC';
  return db.prepare(sql).all(...params);
}

/**
 * Harga per bulan yang dipakai untuk jenis **bayar langsung**: total dibagi durasi.
 * Sisa pembagian ditaruh di bulan pertama supaya jumlah seluruh invoice = total.
 * @returns {{perBulan:number, total:number, durasi:number, sisa:number}}
 */
function bagiTotal(promo) {
  const durasi = Math.max(1, Math.min(60, Number(promo && promo.durasi_bulan) || 1));
  const total = Math.max(0, Number(promo && (promo.harga_total || 0)) || 0);
  const perBulan = Math.floor(total / durasi);
  return { perBulan, total, durasi, sisa: total - perBulan * durasi };
}

/** Nominal invoice bulan ke-`index` (0 = bulan pertama) untuk promo bayar langsung. */
function nominalBulan(promo, index) {
  const b = bagiTotal(promo);
  if (!b.total) return 0;
  // Sisa pembulatan ditambahkan pada bulan pertama agar totalnya tetap persis.
  return index === 0 ? b.perBulan + b.sisa : b.perBulan;
}

/** Promo aktif untuk dipilih pada form (opsional difilter per paket). */
function pilihan(paketId) {
  let sql = `SELECT pr.*, pk.nama AS paket_nama, pk.harga AS paket_harga FROM promo pr
    LEFT JOIN paket pk ON pk.id = pr.paket_id WHERE pr.aktif = 1`;
  const params = [];
  if (paketId) { sql += ' AND (pr.paket_id IS NULL OR pr.paket_id = ?)'; params.push(Number(paketId)); }
  sql += ' ORDER BY pr.nama';
  return db.prepare(sql).all(...params);
}

/**
 * Penerapan promo pada satu layanan yang mencakup sebuah periode.
 * @param {number} layananId
 * @param {string} periode YYYY-MM
 * @returns {object|null} baris promo_langganan + data promo
 */
function untukLayanan(layananId, periode) {
  if (!layananId || !periode) return null;
  const p = String(periode);
  const row = db.prepare(`SELECT pl.*, pr.nama AS promo_nama, pr.durasi_bulan, pr.paket_id AS promo_paket_id
    FROM promo_langganan pl JOIN promo pr ON pr.id = pl.promo_id
    WHERE pl.layanan_id = ? AND pl.status = 'aktif'
      AND pl.periode_mulai <= ? AND pl.periode_selesai >= ?
    ORDER BY pl.periode_mulai DESC LIMIT 1`).get(Number(layananId) || 0, p, p);
  return row || null;
}

/** Semua penerapan aktif milik satu layanan (untuk form edit / detail). */
function penerapanLayanan(layananId) {
  return db.prepare(`SELECT pl.*, pr.nama AS promo_nama, pr.durasi_bulan
    FROM promo_langganan pl JOIN promo pr ON pr.id = pl.promo_id
    WHERE pl.layanan_id = ? ORDER BY (pl.status = 'aktif') DESC, pl.id DESC`).all(Number(layananId) || 0);
}

/** Penerapan aktif terbaru satu layanan (tanpa memandang periode). */
function aktifLayanan(layananId) {
  return db.prepare(`SELECT pl.*, pr.nama AS promo_nama, pr.durasi_bulan
    FROM promo_langganan pl JOIN promo pr ON pr.id = pl.promo_id
    WHERE pl.layanan_id = ? AND pl.status = 'aktif' ORDER BY pl.id DESC LIMIT 1`).get(Number(layananId) || 0) || null;
}

/** Tandai penerapan yang masa promonya sudah lewat sebagai 'selesai'. */
function sinkronStatus() {
  // Periode pada zona aplikasi (situs.timezone), bukan UTC.
  const periode = waktu.periodeSekarang();
  const info = db.prepare(`UPDATE promo_langganan SET status = 'selesai'
    WHERE status = 'aktif' AND periode_selesai < ?`).run(periode);
  return { selesai: info.changes };
}

/**
 * Terapkan promo ke satu layanan.
 *
 * @param {{promo_id:number, layanan_id:number, mulai?:string, user?:string, harga_normal?:number}} data
 * @returns {{ok:boolean, message:string, id?:number, periode_mulai?:string, periode_selesai?:string}}
 */
function terapkan(data = {}) {
  const promo = ambil(data.promo_id);
  if (!promo) return { ok: false, message: 'Promo tidak ditemukan.' };
  if (!Number(promo.aktif)) return { ok: false, message: `Promo “${promo.nama}” berstatus nonaktif.` };
  const layanan = db.prepare(`SELECT l.*, p.nama AS pelanggan, pk.nama AS paket_nama, pk.harga AS paket_harga
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE l.id = ?`).get(Number(data.layanan_id) || 0);
  if (!layanan) return { ok: false, message: 'Layanan tidak ditemukan.' };
  if (promo.paket_id && Number(layanan.paket_id) !== Number(promo.paket_id)) {
    return {
      ok: false,
      message: `Promo “${promo.nama}” hanya untuk paket ${promo.paket_nama || '#' + promo.paket_id}, `
        + `sedangkan layanan ${layanan.kode} memakai paket ${layanan.paket_nama || '—'}.`
    };
  }
  const mulai = String(data.mulai || '').trim() || waktu.hariIni();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(mulai)) return { ok: false, message: 'Tanggal mulai promo tidak valid (format YYYY-MM-DD).' };
  /* Paket Tahunan selalu 12 bulan; Paket Bulanan mengikuti durasi program. */
  const durasi = promo.jenis === 'tahunan'
    ? 12
    : Math.max(1, Math.min(60, Number(promo.durasi_bulan) || 1));
  const periodeMulai = periodeDari(mulai);
  const periodeSelesai = util.periodAdd(periodeMulai, durasi - 1);
  const hargaNormal = Number(data.harga_normal) || Number(layanan.tarif) || Number(paket0(layanan).harga) || 0;
  const prepaid = bayarLangsung(promo.jenis);
  const bagi = bagiTotal(promo);
  /* Bayar langsung: harga per bulan = total / durasi (bukan harga_promo program). */
  const hargaPromo = prepaid ? bagi.perBulan : Math.max(0, Number(promo.harga_promo) || 0);
  const hargaTotal = prepaid ? bagi.total : 0;
  if (prepaid && hargaTotal <= 0) {
    return { ok: false, message: `Promo “${promo.nama}” belum punya total harga paket. Isi “Total harga paket” lebih dari 0.` };
  }

  /* Semua penulisan dalam SATU transaksi: promo + invoice + pembayaran tidak boleh
     setengah jadi (mis. 7 dari 12 invoice sudah lunas lalu gagal). */
  const jalankan = db.transaction(() => {
    // Satu layanan hanya punya satu promo aktif: hentikan yang lama lebih dulu.
    db.prepare("UPDATE promo_langganan SET status = 'batal' WHERE layanan_id = ? AND status = 'aktif'").run(layanan.id);
    const info = db.prepare(`INSERT INTO promo_langganan (promo_id, layanan_id, pelanggan_id, mulai, periode_mulai,
        periode_selesai, harga_normal, harga_promo, jenis, harga_total, jumlah_tagihan, total_dibayar,
        status, user_nama, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'aktif', ?, ?)`).run(
      promo.id, layanan.id, layanan.pelanggan_id, mulai, periodeMulai, periodeSelesai,
      hargaNormal, hargaPromo, jenisSah(promo.jenis), hargaTotal, 0, 0,
      data.user || 'sistem', nowISO());
    return { id: info.lastInsertRowid };
  });
  const hasil = jalankan();

  /* ---------------------------------------------------------------------------
   * BAYAR LANGSUNG (Paket Tahunan / Bulanan): buat invoice tiap bulan dalam masa
   * promo lalu langsung dilunasi. Pelanggan mendapat status **LUNAS** untuk semua
   * bulan itu; setelah masa promo habis, tagihan kembali ke harga paket normal
   * (promo_langganan.periode_selesai sudah lewat → `untukLayanan()` kosong).
   * ------------------------------------------------------------------------- */
  let tagihan = [];
  if (prepaid) {
    const billing = require('./billing');
    const tanggalBayar = /^\d{4}-\d{2}-\d{2}$/.test(String(data.tanggal_bayar || '')) ? String(data.tanggal_bayar) : mulai;
    for (let i = 0; i < durasi; i++) {
      const periode = util.periodAdd(periodeMulai, i);
      const nominal = nominalBulan({ harga_total: hargaTotal, durasi_bulan: durasi }, i);
      let t = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? AND periode = ?').get(layanan.id, periode);
      let dibuat = false;
      if (!t) {
        const out = billing.buatTagihan(layanan, periode, {
          dasar_manual: nominal,
          promo,
          promo_id: promo.id,
          catatan: `Paket ${promo.jenis === 'tahunan' ? 'Tahunan' : 'Bulanan'} “${promo.nama}” — `
            + `bulan ${i + 1} dari ${durasi} (total ${formatRp(hargaTotal)}, normal ${formatRp(hargaNormal)}/bulan)`
        });
        if (!out.ok) continue;
        t = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(out.id);
        dibuat = true;
      }
      /* Invoice yang sudah ada tetap dipakai apa adanya (nominalnya tidak diubah);
         bila belum lunas, dilunasi dengan sisa tagihannya sendiri. */
      let dibayar = 0;
      if (t && t.status !== 'batal' && Number(t.dibayar) < Number(t.total)) {
        const out = billing.bayar(t.id, {
          jumlah: Number(t.total) - Number(t.dibayar),
          tanggal: tanggalBayar,
          referensi: `promo-${promo.id}-${layanan.id}-${periode}`,
          catatan: `Pelunasan promo ${labelJenis(promo.jenis)} “${promo.nama}” (bulan ${i + 1}/${durasi})`,
          user_nama: data.user || 'sistem'
        });
        if (out.ok) dibayar = Number(out.dibayar) || 0;
      }
      tagihan.push({ periode, tagihan_id: t ? t.id : null, nomor: t ? t.nomor : '', nominal: t ? Number(t.total) : nominal, dibayar, dibuat });
    }
    const totalDibayar = tagihan.reduce((n, x) => n + (Number(x.dibayar) || 0), 0);
    db.prepare('UPDATE promo_langganan SET jumlah_tagihan = ?, total_dibayar = ? WHERE id = ?')
      .run(tagihan.length, totalDibayar, hasil.id);
    hasil.total_dibayar = totalDibayar;
  }

  db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, entitas_id, detail, ip, created_at)
    VALUES (NULL, ?, 'terapkan promo', 'layanan', ?, ?, '', ?)`).run(
    data.user || 'sistem', String(layanan.id),
    `${layanan.kode} · ${promo.nama} (${jenisSah(promo.jenis)}) · ${labelPeriode(periodeMulai)}–${labelPeriode(periodeSelesai)} · `
    + (prepaid
      ? `bayar langsung ${formatRp(hargaTotal)} · ${tagihan.length} invoice lunas · ${formatRp(hasil.total_dibayar || 0)} tercatat`
      : `${formatRp(hargaPromo)}/bulan (normal ${formatRp(hargaNormal)})`), nowISO());

  if (prepaid) {
    const lunas = tagihan.filter(x => x.dibayar > 0).length;
    return {
      ok: true, id: hasil.id, periode_mulai: periodeMulai, periode_selesai: periodeSelesai,
      harga_promo: hargaPromo, harga_normal: hargaNormal, harga_total: hargaTotal,
      jenis: jenisSah(promo.jenis), tagihan, total_dibayar: hasil.total_dibayar || 0,
      message: `${labelJenis(promo.jenis)} “${promo.nama}” diterapkan ke ${layanan.kode}: dibayar `
        + `${formatRp(hasil.total_dibayar || hargaTotal)} untuk ${durasi} bulan `
        + `(${labelPeriode(periodeMulai)} – ${labelPeriode(periodeSelesai)}) — `
        + `${lunas} invoice sudah LUNAS (${formatRp(hargaPromo)}/bulan). `
        + `Setelah ${durasi} bulan tagihan kembali ke harga paket normal ${formatRp(hargaNormal)}/bulan.`
    };
  }

  return {
    ok: true, id: hasil.id, periode_mulai: periodeMulai, periode_selesai: periodeSelesai,
    harga_promo: hargaPromo, harga_normal: hargaNormal, jenis: 'diskon',
    message: `Promo “${promo.nama}” diterapkan ke ${layanan.kode}: ${formatRp(hargaPromo)}/bulan `
      + `selama ${durasi} bulan (${labelPeriode(periodeMulai)} – ${labelPeriode(periodeSelesai)}), `
      + `setelah itu kembali ${formatRp(hargaNormal)}/bulan.`
  };
}

function paket0(layanan) {
  return layanan && layanan.paket_id ? (db.prepare('SELECT * FROM paket WHERE id = ?').get(layanan.paket_id) || {}) : {};
}

function formatRp(n) {
  return 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');
}

/** Hentikan (batalkan) satu penerapan promo. */
function hentikan(id, user) {
  const row = db.prepare('SELECT * FROM promo_langganan WHERE id = ?').get(Number(id) || 0);
  if (!row) return { ok: false, message: 'Penerapan promo tidak ditemukan.' };
  if (row.status !== 'aktif') return { ok: false, message: 'Penerapan promo ini sudah tidak aktif.' };
  db.prepare("UPDATE promo_langganan SET status = 'batal' WHERE id = ?").run(row.id);
  /* Promo bayar langsung: invoice yang sudah LUNAS tetap lunas (uang sudah masuk).
     Yang berubah hanya harga tagihan berikutnya (kembali ke tarif normal). */
  const catatanLangsung = bayarLangsung(row.jenis)
    ? ` Invoice yang sudah lunas TIDAK dibatalkan (${row.jumlah_tagihan || 0} invoice, `
      + `${formatRp(row.total_dibayar || 0)}); tagihan berikutnya memakai harga normal.`
    : '';
  db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, entitas_id, detail, ip, created_at)
    VALUES (NULL, ?, 'hentikan promo', 'layanan', ?, ?, '', ?)`).run(
    user || 'sistem', String(row.layanan_id), `Penerapan promo #${row.id} dihentikan`, nowISO());
  return { ok: true, message: 'Promo dihentikan — tagihan berikutnya memakai harga normal.' + catatanLangsung };
}

/** Hentikan semua promo aktif milik satu layanan (dipakai form edit layanan). */
function hentikanLayanan(layananId, user) {
  const n = db.prepare("SELECT COUNT(*) AS c FROM promo_langganan WHERE layanan_id = ? AND status = 'aktif'").get(Number(layananId) || 0).c;
  if (!n) return { ok: true, dilewati: true, message: 'Tidak ada promo aktif pada layanan ini.' };
  db.prepare("UPDATE promo_langganan SET status = 'batal' WHERE layanan_id = ? AND status = 'aktif'").run(Number(layananId) || 0);
  return { ok: true, message: `Promo pada layanan ini dihentikan (${n} penerapan). Tagihan berikutnya memakai harga normal.` };
}

/**
 * Harga yang dipakai `billing.hitungTagihan()` untuk sebuah periode.
 * @returns {{harga:number, promo:object|null, normal:number}}
 */
function hargaUntuk(layanan, periode) {
  const tarif = Math.max(0, (Number(layanan && layanan.tarif) || 0));
  const diskon = Math.max(0, (Number(layanan && layanan.diskon) || 0));
  const normal = Math.max(0, tarif - diskon);
  const row = untukLayanan(layanan && layanan.id, periode);
  if (!row) return { harga: normal, promo: null, normal };
  return { harga: Math.max(0, Number(row.harga_promo) || 0), promo: row, normal };
}

/**
 * Ringkasan promo untuk satu layanan (dipakai panel detail pelanggan/layanan).
 * Menjelaskan masa promo, harga, dan bahwa setelahnya kembali ke paket normal.
 */
function ringkasLayanan(layananId) {
  const row = aktifLayanan(layananId);
  if (!row) return null;
  const prepaid = bayarLangsung(row.jenis);
  const total = Number(row.harga_total) || 0;
  const perBulan = Number(row.harga_promo) || 0;
  return {
    ...row,
    prepaid,
    label_jenis: labelJenis(row.jenis),
    teks: prepaid
      ? `${labelJenis(row.jenis)} “${row.promo_nama}” — dibayar ${formatRp(total)} untuk `
        + `${labelPeriode(row.periode_mulai)}–${labelPeriode(row.periode_selesai)} (${formatRp(perBulan)}/bulan, LUNAS). `
        + `Setelah itu kembali ke harga paket normal.`
      : `Promo “${row.promo_nama}” — ${formatRp(perBulan)}/bulan selama `
        + `${labelPeriode(row.periode_mulai)}–${labelPeriode(row.periode_selesai)}, `
        + `lalu kembali ke harga normal ${formatRp(row.harga_normal)}/bulan.`
  };
}

/** Ringkasan untuk halaman Promo. */
function ringkas() {
  const p = db.prepare('SELECT COUNT(*) AS c FROM promo').get().c;
  const aktif = db.prepare('SELECT COUNT(*) AS c FROM promo WHERE aktif = 1').get().c;
  const terpasang = db.prepare("SELECT COUNT(*) AS c FROM promo_langganan WHERE status = 'aktif'").get().c;
  const hemat = db.prepare(`SELECT COALESCE(SUM(pl.harga_normal - pl.harga_promo),0) AS v
    FROM promo_langganan pl WHERE pl.status = 'aktif'`).get().v;
  /* Promo bayar langsung: jumlah penerapan & uang yang benar-benar tercatat lunas. */
  const langsung = db.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(total_dibayar),0) AS v
    FROM promo_langganan WHERE status = 'aktif' AND jenis IN ('tahunan','bulanan')`).get();
  const programLangsung = db.prepare("SELECT COUNT(*) AS c FROM promo WHERE jenis IN ('tahunan','bulanan')").get().c;
  return { total: p, aktif, terpasang, hemat, langsung: langsung.c, uang_langsung: langsung.v, program_langsung: programLangsung };
}

module.exports = {
  JENIS, JENIS_BAYAR_LANGSUNG, jenisSah, bayarLangsung, labelJenis, bagiTotal, nominalBulan,
  periodeDari, labelPeriode, ambil, daftar, pilihan, untukLayanan, penerapanLayanan, aktifLayanan,
  sinkronStatus, terapkan, hentikan, hentikanLayanan, hargaUntuk, ringkas, ringkasLayanan, formatRp
};

'use strict';

/**
 * Fee sales — dihitung dari DATA BILLING (layanan + tagihan), bukan tabel
 * penjualan terpisah. Ini yang membuat Laporan Fee & Penjualan selalu cocok
 * dengan tagihan yang benar-benar ada.
 *
 * Identitas pihak pada satu pelanggan:
 *   1. `pelanggan.sales_id` → tabel `sales`   (sub-label "Sales")
 *   2. `pelanggan.mitra_id` → tabel `mitra`   (sub-label "Mitra")
 *   3. tidak ada keduanya   → baris "Tanpa Sales" (tidak disembunyikan)
 * Kunci pihak: `s<id>` untuk sales, `m<id>` untuk mitra, `x` untuk tanpa sales.
 *
 * Statistik per layanan pada satu periode (satu layanan hanya boleh punya satu
 * tagihan per periode, dijaga UNIQUE(layanan_id, periode)):
 *   • tidak ada tagihan / tagihan batal → "Tidak Ada Tagihan"
 *   • tagihan lunas                      → "Lunas", dipecah "Tepat Waktu" bila
 *                                          dibayar ≤ jatuh tempo, "Telat Bayar" bila lewat
 *   • tagihan belum/sebagian             → "Belum Lunas"
 *   Total Layanan = Lunas + Belum Lunas + Tidak Ada Tagihan.
 *
 * Fee disimpan per invoice di tabel `fee_sales` saat tombol "Terapkan Ulang
 * Yang Fee" dijalankan. Nominal fee memakai fee_tipe/fee_nilai milik sales
 * (persen ATAU nominal manual).
 *
 * Eksekusi pembayaran fee (tombol "Sudah Dibayar") disimpan di tabel
 * `fee_pembayaran` per (periode, pihak) dan menulis kas keluar kategori fee.
 */

const { db, getSetting, setSetting, nowISO } = require('../db');
const util = require('./util');

const hariIni = () => new Date().toISOString().slice(0, 10);

const TANPA = { kunci: 'x', nama: 'Tanpa Sales', tipe: '—', sales_id: null, mitra_id: null, fee_tipe: 'persen', fee_nilai: 0 };

/** 'YYYY-MM' dari pilihan bulan (1-12) & tahun. */
function periodeDari(bulan, tahun) {
  const b = Math.min(12, Math.max(1, parseInt(bulan, 10) || (new Date().getMonth() + 1)));
  const y = parseInt(tahun, 10) || new Date().getFullYear();
  return `${y}-${String(b).padStart(2, '0')}`;
}

function pecahPeriode(periode) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  if (!m) {
    const d = new Date();
    return { tahun: d.getFullYear(), bulan: d.getMonth() + 1 };
  }
  return { tahun: Number(m[1]), bulan: Number(m[2]) };
}

/** Teks fee untuk tampilan: "Rp 100.000" (nominal) atau "10%" (persen). */
function formatFee(feeTipe, feeNilai) {
  const n = Number(feeNilai) || 0;
  if (feeTipe !== 'nominal') return `${n}%`;
  return 'Rp ' + Math.round(n).toLocaleString('id-ID');
}

/* ------------------------------------------------------------ master sales */

function daftarSalesAktif() {
  return db.prepare('SELECT * FROM sales WHERE aktif = 1 ORDER BY nama').all();
}

function semuaSales() {
  return db.prepare(`SELECT s.*,
      (SELECT COUNT(*) FROM pelanggan p WHERE p.sales_id = s.id) AS pelanggan,
      (SELECT COALESCE(SUM(f.fee_total),0) FROM fee_sales f WHERE f.sales_id = s.id) AS fee_invoice
    FROM sales s ORDER BY s.nama`).all();
}

function getSales(id) {
  return db.prepare('SELECT * FROM sales WHERE id = ?').get(Number(id) || 0);
}

/** Simpan/ubah data sales. */
function simpanSales(b) {
  const data = {
    kode: String(b.kode || '').trim(),
    nama: String(b.nama || '').trim(),
    telepon: String(b.telepon || '').trim(),
    email: String(b.email || '').trim(),
    alamat: String(b.alamat || '').trim(),
    fee_tipe: b.fee_tipe === 'persen' ? 'persen' : 'nominal',
    fee_nilai: Math.max(0, Number(b.fee_nilai) || 0),
    aktif: String(b.aktif || '0') === '1' ? 1 : 0,
    catatan: String(b.catatan || '').slice(0, 400)
  };
  if (!data.nama) return { ok: false, message: 'Nama sales wajib diisi.' };
  /* Tolak sales ganda: nama, kode, atau No HP yang sama dengan sales lain. */
  const dupSales = require('./duplikat').periksa('sales', data, { id: Number(b.id) || 0 });
  if (dupSales) {
    return { ok: false, message: `${dupSales.pesan} Lihat data: ${dupSales.href || ''}`.trim() };
  }
  if (b.id) {
    const ada = getSales(b.id);
    if (!ada) return { ok: false, message: 'Sales tidak ditemukan.' };
    db.prepare(`UPDATE sales SET kode=?, nama=?, telepon=?, email=?, alamat=?, fee_tipe=?, fee_nilai=?, aktif=?, catatan=? WHERE id=?`)
      .run(data.kode, data.nama, data.telepon, data.email, data.alamat, data.fee_tipe, data.fee_nilai, data.aktif, data.catatan, ada.id);
    return { ok: true, id: ada.id, message: `Sales ${data.nama} diperbarui (fee ${formatFee(data.fee_tipe, data.fee_nilai)}).` };
  }
  const info = db.prepare(`INSERT INTO sales (kode, nama, telepon, email, alamat, fee_tipe, fee_nilai, aktif, catatan, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(data.kode, data.nama, data.telepon, data.email, data.alamat,
    data.fee_tipe, data.fee_nilai, data.aktif, data.catatan, nowISO());
  return { ok: true, id: info.lastInsertRowid, message: `Sales ${data.nama} ditambahkan (fee ${formatFee(data.fee_tipe, data.fee_nilai)}).` };
}

function hapusSales(id) {
  const s = getSales(id);
  if (!s) return { ok: false, message: 'Sales tidak ditemukan.' };
  const dipakai = db.prepare('SELECT COUNT(*) AS c FROM pelanggan WHERE sales_id = ?').get(s.id).c;
  if (dipakai) return { ok: false, message: `Sales ${s.nama} masih dipakai ${dipakai} pelanggan. Pindahkan pelanggannya atau nonaktifkan sales ini.` };
  db.prepare('DELETE FROM sales WHERE id = ?').run(s.id);
  return { ok: true, message: `Sales ${s.nama} dihapus.` };
}

/* ------------------------------------------------------------ identitas */

/** Daftar pihak (sales + mitra) untuk filter & tabel rekap. */
function daftarPihak() {
  const sales = semuaSales().map(s => ({
    kunci: `s${s.id}`, tipe: 'Sales', nama: s.nama, sales_id: s.id, mitra_id: null,
    fee_tipe: s.fee_tipe || 'nominal', fee_nilai: Number(s.fee_nilai || 0),
    jumlah: s.pelanggan, aktif: Number(s.aktif)
  }));
  const mitra = db.prepare(`SELECT m.*,
      (SELECT COUNT(*) FROM pelanggan p WHERE p.mitra_id = m.id) AS jumlah
    FROM mitra m ORDER BY m.nama`).all().map(m => ({
    kunci: `m${m.id}`, tipe: 'Mitra', nama: m.nama, sales_id: null, mitra_id: m.id,
    fee_tipe: m.fee_tipe || 'persen', fee_nilai: Number(m.fee_nilai || 0), jumlah: m.jumlah, aktif: Number(m.aktif)
  }));
  return [...sales, ...mitra];
}

/** Alias lama (dipakai halaman lain). */
const daftarSales = daftarPihak;

/** Identitas pihak untuk satu baris pelanggan. */
function salesPelanggan(p) {
  if (p.sales_id) {
    const s = getSales(p.sales_id);
    if (s) {
      return {
        kunci: `s${s.id}`, tipe: 'Sales', nama: s.nama, sales_id: s.id, mitra_id: null,
        fee_tipe: s.fee_tipe || 'nominal', fee_nilai: Number(s.fee_nilai || 0)
      };
    }
  }
  if (p.mitra_id) {
    const m = db.prepare('SELECT * FROM mitra WHERE id = ?').get(p.mitra_id);
    if (m) {
      return {
        kunci: `m${m.id}`, tipe: 'Mitra', nama: m.nama, sales_id: null, mitra_id: m.id,
        fee_tipe: m.fee_tipe || 'persen', fee_nilai: Number(m.fee_nilai || 0)
      };
    }
  }
  return { ...TANPA };
}

/** Pecah kunci pihak menjadi id sales / mitra. */
function pihakDari(kunci) {
  const k = String(kunci || '');
  if (k.startsWith('s')) return { kunci: k, sales_id: Number(k.slice(1)) || null, mitra_id: null };
  if (k.startsWith('m')) return { kunci: k, sales_id: null, mitra_id: Number(k.slice(1)) || null };
  return { kunci: 'x', sales_id: null, mitra_id: null };
}

/** Hitung nilai fee untuk sebuah dasar (nilai rupiah). */
function hitung(dasar, feeTipe, feeNilai) {
  const d = Math.max(0, Math.round(Number(dasar) || 0));
  const n = Number(feeNilai) || 0;
  if (feeTipe === 'nominal') return Math.max(0, Math.round(n));
  return Math.max(0, Math.round(d * n / 100));
}

/** Tanggal pembayaran efektif sebuah tagihan (paid_at, atau pembayaran terakhir). */
function tanggalBayar(t) {
  if (t.paid_at) return String(t.paid_at).slice(0, 10);
  const p = db.prepare('SELECT MAX(tanggal) AS tgl FROM pembayaran WHERE tagihan_id = ?').get(t.id);
  return p && p.tgl ? String(p.tgl).slice(0, 10) : '';
}

/** Tepat waktu bila dibayar pada/sebelum jatuh tempo. */
function tepatWaktu(t) {
  const bayar = tanggalBayar(t);
  if (!bayar || !t.jatuh_tempo) return false;
  return bayar <= String(t.jatuh_tempo).slice(0, 10);
}

/* ---------------------------------------------------------------- rekap */

/**
 * Rekap fee per sales/mitra untuk satu periode.
 * @param {string} periode YYYY-MM
 * @param {{sales?:string}} opts sales = kunci pihak (s<id>/m<id>/x)
 */
function rekap(periode, opts = {}) {
  const per = /^\d{4}-\d{2}$/.test(String(periode)) ? String(periode) : new Date().toISOString().slice(0, 7);

  const rows = db.prepare(`SELECT l.id AS layanan_id, l.kode AS layanan_kode, l.status AS status_layanan,
      l.paket_id, l.tarif, p.id AS pelanggan_id, p.kode AS pelanggan_kode, p.nama AS pelanggan, p.sales_id, p.mitra_id,
      t.id AS tagihan_id, t.nomor AS tagihan_nomor, t.total, t.dibayar, t.status AS status_tagihan, t.jatuh_tempo, t.paid_at
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    LEFT JOIN tagihan t ON t.layanan_id = l.id AND t.periode = ?
    ORDER BY p.nama`).all(per);

  const feeRows = db.prepare('SELECT * FROM fee_sales WHERE periode = ?').all(per);
  const feePerPihak = {};
  const feePerTagihan = {};
  for (const f of feeRows) {
    const kunci = f.sales_id ? `s${f.sales_id}` : (f.mitra_id ? `m${f.mitra_id}` : 'x');
    feePerPihak[kunci] = (feePerPihak[kunci] || 0) + Number(f.fee_total || 0);
    feePerTagihan[f.tagihan_id] = f;
  }

  // Fee dari penjualan manual (komisi pemasangan) pada periode yang sama.
  const feeManual = {};
  for (const r of db.prepare(`SELECT mitra_id, sales_id, COALESCE(SUM(fee_total),0) AS fee
      FROM penjualan WHERE substr(tanggal,1,7)=? AND status<>'batal' GROUP BY mitra_id, sales_id`).all(per)) {
    if (r.sales_id) feeManual[`s${r.sales_id}`] = (feeManual[`s${r.sales_id}`] || 0) + Number(r.fee || 0);
    if (r.mitra_id) feeManual[`m${r.mitra_id}`] = (feeManual[`m${r.mitra_id}`] || 0) + Number(r.fee || 0);
  }

  // Status pembayaran fee periode ini (sudah dibayar / belum).
  const bayarPer = {};
  for (const b of db.prepare('SELECT * FROM fee_pembayaran WHERE periode = ?').all(per)) bayarPer[b.pihak_key] = b;

  const peta = new Map();
  const buatBaris = (pihak) => ({
    kunci: pihak.kunci, nama: pihak.nama, tipe: pihak.tipe,
    fee_tipe: pihak.fee_tipe, fee_nilai: pihak.fee_nilai,
    total_layanan: 0, lunas: 0, belum_lunas: 0, tepat_waktu: 0, telat_bayar: 0, tidak_ada_tagihan: 0,
    fee_invoice: Number(feePerPihak[pihak.kunci] || 0), fee_manual: Number(feeManual[pihak.kunci] || 0),
    total_fee: Number(feePerPihak[pihak.kunci] || 0) + Number(feeManual[pihak.kunci] || 0),
    fee_diterapkan: 0, fee_proyeksi: 0,
    status_fee: bayarPer[pihak.kunci] ? 'dibayar' : 'belum',
    fee_dibayar: bayarPer[pihak.kunci] ? Number(bayarPer[pihak.kunci].nominal || 0) : 0,
    fee_dibayar_tanggal: bayarPer[pihak.kunci] ? bayarPer[pihak.kunci].tanggal : '',
    layanan: []
  });

  for (const row of rows) {
    const pihak = salesPelanggan(row);
    if (!peta.has(pihak.kunci)) peta.set(pihak.kunci, buatBaris(pihak));
    const g = peta.get(pihak.kunci);
    g.total_layanan += 1;

    const adaTagihan = row.tagihan_id && row.status_tagihan !== 'batal';
    let status = 'tanpa';
    if (!adaTagihan) {
      g.tidak_ada_tagihan += 1;
    } else if (row.status_tagihan === 'lunas') {
      g.lunas += 1;
      const tepat = tepatWaktu(row);
      if (tepat) g.tepat_waktu += 1; else g.telat_bayar += 1;
      status = tepat ? 'tepat' : 'telat';
    } else {
      g.belum_lunas += 1;
      status = 'belum';
    }

    const sudah = feePerTagihan[row.tagihan_id];
    if (sudah) g.fee_diterapkan += 1;
    else if (adaTagihan && (getSetting('fee.hanya_lunas', '1') !== '1' || row.status_tagihan === 'lunas')) {
      const dasar = getSetting('fee.dasar', 'invoice') === 'tarif' ? Number(row.tarif || 0) : Number(row.total || 0);
      g.fee_proyeksi += hitung(dasar, pihak.fee_tipe, pihak.fee_nilai);
    }

    g.layanan.push({
      layanan_id: row.layanan_id, layanan_kode: row.layanan_kode, status_layanan: row.status_layanan,
      pelanggan_id: row.pelanggan_id, pelanggan_kode: row.pelanggan_kode, pelanggan: row.pelanggan,
      tagihan_id: row.tagihan_id, tagihan_nomor: row.tagihan_nomor || '',
      total: Number(row.total || 0), dibayar: Number(row.dibayar || 0),
      status_tagihan: row.status_tagihan || 'tanpa', status,
      jatuh_tempo: row.jatuh_tempo || '',
      tepat_waktu: adaTagihan && row.status_tagihan === 'lunas' ? tepatWaktu(row) : null,
      fee: sudah ? Number(sudah.fee_total || 0) : 0,
      fee_diterapkan: !!sudah
    });
  }

  // Pihak yang belum punya layanan tetap tampil (kolom 0) — memudahkan input data.
  for (const pihak of daftarPihak()) {
    if (!peta.has(pihak.kunci)) peta.set(pihak.kunci, buatBaris(pihak));
  }

  let hasil = [...peta.values()].sort((a, b) => b.total_fee - a.total_fee
    || b.total_layanan - a.total_layanan || a.nama.localeCompare(b.nama));
  if (opts.sales && opts.sales !== 'semua') hasil = hasil.filter(x => x.kunci === opts.sales);
  return hasil;
}

/** Total baris tabel rekap (untuk footer). */
function totalRekap(rows) {
  return rows.reduce((s, x) => ({
    total_layanan: s.total_layanan + x.total_layanan, lunas: s.lunas + x.lunas,
    belum_lunas: s.belum_lunas + x.belum_lunas, tepat_waktu: s.tepat_waktu + x.tepat_waktu,
    telat_bayar: s.telat_bayar + x.telat_bayar, tidak_ada_tagihan: s.tidak_ada_tagihan + x.tidak_ada_tagihan,
    total_fee: s.total_fee + x.total_fee, fee_dibayar: s.fee_dibayar + x.fee_dibayar
  }), {
    total_layanan: 0, lunas: 0, belum_lunas: 0, tepat_waktu: 0, telat_bayar: 0,
    tidak_ada_tagihan: 0, total_fee: 0, fee_dibayar: 0
  });
}

/* ------------------------------------------------------- terapkan fee */

/**
 * Terapkan (atau terapkan ulang) fee ke invoice satu periode.
 * @param {string} periode YYYY-MM
 * @param {{sales?:string, actor?:string}} opts sales = kunci pihak
 */
function terapkan(periode, opts = {}) {
  const per = /^\d{4}-\d{2}$/.test(String(periode)) ? String(periode) : new Date().toISOString().slice(0, 7);
  const hanyaLunas = getSetting('fee.hanya_lunas', '1') === '1';
  const dasarMode = getSetting('fee.dasar', 'invoice');
  const target = opts.sales && opts.sales !== 'semua' ? opts.sales : '';

  const rows = db.prepare(`SELECT t.*, l.tarif, l.kode AS layanan_kode,
      p.nama AS pelanggan, p.sales_id, p.mitra_id
    FROM tagihan t JOIN layanan l ON l.id = t.layanan_id JOIN pelanggan p ON p.id = t.pelanggan_id
    WHERE t.periode = ? AND t.status <> 'batal' ORDER BY t.id`).all(per);

  const hasil = { periode: per, dibuat: 0, diperbarui: 0, dilewati: 0, total_fee: 0, baris: [] };
  const tx = db.transaction(() => {
    for (const t of rows) {
      if (hanyaLunas && t.status !== 'lunas') { hasil.dilewati++; continue; }
      const pihak = salesPelanggan(t);
      if (target && pihak.kunci !== target) { hasil.dilewati++; continue; }
      const dasar = dasarMode === 'tarif' ? Number(t.tarif || 0) : Number(t.total || 0);
      const feeTotal = hitung(dasar, pihak.fee_tipe, pihak.fee_nilai);
      const ada = db.prepare('SELECT id FROM fee_sales WHERE tagihan_id = ?').get(t.id);
      const statusBayar = t.status === 'lunas' ? 'lunas' : (t.dibayar > 0 ? 'sebagian' : 'belum');
      if (ada) {
        db.prepare(`UPDATE fee_sales SET sales_id=?, mitra_id=?, periode=?, dasar=?, fee_tipe=?, fee_nilai=?,
          fee_total=?, status_bayar=?, updated_at=? WHERE id=?`).run(
          pihak.sales_id, pihak.mitra_id, per, dasar, pihak.fee_tipe, pihak.fee_nilai, feeTotal, statusBayar, nowISO(), ada.id);
        hasil.diperbarui++;
      } else {
        db.prepare(`INSERT INTO fee_sales (tagihan_id, layanan_id, pelanggan_id, sales_id, mitra_id, periode, dasar,
          fee_tipe, fee_nilai, fee_total, status_bayar, status, created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?, 'tertunda', ?)`).run(
          t.id, t.layanan_id, t.pelanggan_id, pihak.sales_id, pihak.mitra_id, per, dasar,
          pihak.fee_tipe, pihak.fee_nilai, feeTotal, statusBayar, nowISO());
        hasil.dibuat++;
      }
      hasil.total_fee += feeTotal;
      hasil.baris.push({ tagihan: t.nomor, layanan: t.layanan_kode, pelanggan: t.pelanggan, sales: pihak.nama, fee: feeTotal });
    }
  });
  tx();
  util.logIntegrasi('penjualan', `terapkan fee ${per}`, 'ok',
    `${hasil.dibuat} baru, ${hasil.diperbarui} diperbarui, ${hasil.dilewati} dilewati, total ${hasil.total_fee}`, per, 0);
  if (opts.actor) {
    db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, detail, ip, created_at)
      VALUES (NULL, ?, 'terapkan fee invoice', 'fee_sales', ?, '', ?)`)
      .run(opts.actor, `${per}: ${hasil.dibuat} baru, ${hasil.diperbarui} diperbarui, ${hasil.dilewati} dilewati`.slice(0, 900), nowISO());
  }
  return hasil;
}

/* ------------------------------------------------- eksekusi bayar fee */

/** Nominal fee yang harus dibayar ke satu pihak pada satu periode. */
function nominalFee(periode, kunci) {
  const baris = rekap(periode, { sales: kunci })[0];
  return baris ? Number(baris.total_fee || 0) : 0;
}

/**
 * Tandai fee satu pihak pada satu periode SUDAH dibayar.
 * Menulis kas keluar kategori fee agar laporan keuangan tetap balance.
 */
function bayarFee(periode, kunci, opts = {}) {
  const per = /^\d{4}-\d{2}$/.test(String(periode)) ? String(periode) : new Date().toISOString().slice(0, 7);
  const pihak = pihakDari(kunci);
  const baris = rekap(per, { sales: pihak.kunci })[0];
  if (!baris) return { ok: false, message: 'Data sales/mitra tidak ditemukan.' };
  const nominal = opts.nominal != null && String(opts.nominal) !== '' ? Math.max(0, Math.round(Number(opts.nominal)))
    : Math.round(Number(baris.total_fee || 0));
  if (nominal <= 0) return { ok: false, message: `Total fee ${baris.nama} pada periode ini masih Rp 0. Terapkan fee ke invoice dulu.` };
  const tanggal = opts.tanggal || hariIni();

  const sudah = db.prepare('SELECT * FROM fee_pembayaran WHERE periode = ? AND pihak_key = ?').get(per, pihak.kunci);
  const tx = db.transaction(() => {
    if (sudah) {
      db.prepare(`UPDATE fee_pembayaran SET nominal=?, status='dibayar', tanggal=?, user_nama=?, catatan=?, created_at=? WHERE id=?`)
        .run(nominal, tanggal, opts.user || 'sistem', String(opts.catatan || '').slice(0, 400), nowISO(), sudah.id);
    } else {
      db.prepare(`INSERT INTO fee_pembayaran (periode, pihak_key, sales_id, mitra_id, nama, nominal, status, tanggal, user_nama, catatan, created_at)
        VALUES (?,?,?,?,?,?, 'dibayar', ?, ?, ?, ?)`).run(per, pihak.kunci, pihak.sales_id, pihak.mitra_id,
        baris.nama, nominal, tanggal, opts.user || 'sistem', String(opts.catatan || '').slice(0, 400), nowISO());
    }
    // Ganti baris kas lama untuk periode+pihak ini agar tidak dobel.
    db.prepare(`DELETE FROM keuangan WHERE ref_tipe = 'fee_sales' AND sumber = ?`).run(`fee:${per}:${pihak.kunci}`);
    db.prepare(`INSERT INTO keuangan (tanggal, jenis, kategori, sumber, keterangan, nominal, ref_tipe, ref_id, user_nama, created_at)
      VALUES (?, 'keluar', 'fee', ?, ?, ?, 'fee_sales', ?, ?, ?)`).run(
      tanggal, `fee:${per}:${pihak.kunci}`,
      `Pembayaran fee ${baris.tipe} ${baris.nama} periode ${per}`, nominal,
      (sudah && sudah.id) || null, opts.user || 'sistem', nowISO());
    db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, detail, ip, created_at)
      VALUES (NULL, ?, 'bayar fee sales', 'fee_pembayaran', ?, '', ?)`)
      .run(opts.user || 'sistem', `${per} · ${baris.nama} · ${nominal}`.slice(0, 900), nowISO());
  });
  tx();
  return {
    ok: true, nominal, pihak: baris.nama, periode: per,
    message: `Fee ${baris.tipe} ${baris.nama} periode ${per} ditandai SUDAH dibayar (${formatFee('nominal', nominal)}).`
  };
}

/** Batalkan status sudah dibayar (kembali ke belum) + hapus kas keluar terkait. */
function batalBayarFee(periode, kunci, opts = {}) {
  const per = /^\d{4}-\d{2}$/.test(String(periode)) ? String(periode) : new Date().toISOString().slice(0, 7);
  const pihak = pihakDari(kunci);
  const ada = db.prepare('SELECT * FROM fee_pembayaran WHERE periode = ? AND pihak_key = ?').get(per, pihak.kunci);
  if (!ada) return { ok: false, message: 'Fee pihak ini belum ditandai dibayar.' };
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM fee_pembayaran WHERE id = ?').run(ada.id);
    db.prepare("DELETE FROM keuangan WHERE ref_tipe = 'fee_sales' AND sumber = ?").run(`fee:${per}:${pihak.kunci}`);
    db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, detail, ip, created_at)
      VALUES (NULL, ?, 'batalkan bayar fee', 'fee_pembayaran', ?, '', ?)`)
      .run(opts.user || 'sistem', `${per} · ${ada.nama} · ${ada.nominal}`.slice(0, 900), nowISO());
  });
  tx();
  return { ok: true, message: `Status pembayaran fee ${ada.nama} ${per} dikembalikan ke BELUM dibayar.` };
}

/** Ringkasan pembayaran fee satu periode (tab Pembayaran Fee). */
function pembayaranFee(periode) {
  const baris = rekap(periode);
  return baris.map(b => ({
    ...b,
    status_fee: b.status_fee || 'belum'
  }));
}

/* ------------------------------------------------------------ tampilan */

/** Ringkasan mode fee yang sedang dipakai. */
function setelan() {
  return {
    dasar: getSetting('fee.dasar', 'invoice'),
    hanyaLunas: getSetting('fee.hanya_lunas', '1') === '1',
    persenDefault: Number(getSetting('fee.persen_default', '10')) || 0,
    metodeDefault: getSetting('fee.metode_default', 'nominal')
  };
}

function simpanSetelan(b) {
  setSetting('fee.dasar', b.dasar === 'tarif' ? 'tarif' : 'invoice');
  setSetting('fee.hanya_lunas', b.hanya_lunas === '0' ? '0' : '1');
  setSetting('fee.persen_default', String(Math.max(0, Number(b.persen_default) || 0)));
  setSetting('fee.metode_default', b.metode_default === 'persen' ? 'persen' : 'nominal');
}

/** Baris fee mentah satu periode (Riwayat Fee / Belum Sinkron). */
function riwayat(periode, opts = {}) {
  let sql = `SELECT f.*, t.nomor AS invoice, t.status AS status_tagihan, t.jatuh_tempo, t.paid_at,
      l.kode AS layanan_kode, p.nama AS pelanggan, p.kode AS pelanggan_kode,
      s.nama AS sales_nama, m.nama AS sales_mitra
    FROM fee_sales f LEFT JOIN tagihan t ON t.id = f.tagihan_id
    LEFT JOIN layanan l ON l.id = f.layanan_id LEFT JOIN pelanggan p ON p.id = f.pelanggan_id
    LEFT JOIN sales s ON s.id = f.sales_id LEFT JOIN mitra m ON m.id = f.mitra_id
    WHERE f.periode = ?`;
  const params = [periode];
  if (opts.sales && opts.sales !== 'semua') {
    const pihak = pihakDari(opts.sales);
    if (pihak.sales_id) { sql += ' AND f.sales_id = ?'; params.push(pihak.sales_id); }
    else if (pihak.mitra_id) { sql += ' AND f.mitra_id = ?'; params.push(pihak.mitra_id); }
    else { sql += ' AND f.sales_id IS NULL AND f.mitra_id IS NULL'; }
  }
  sql += ' ORDER BY f.fee_total DESC, f.id DESC';
  return db.prepare(sql).all(...params).map(f => ({
    ...f,
    sales: f.sales_nama || f.sales_mitra || TANPA.nama,
    tipe_sales: f.sales_nama ? 'Sales' : (f.sales_mitra ? 'Mitra' : '—')
  }));
}

/** Statistik fee per bulan dalam satu tahun. */
function statistikTahunan(tahun) {
  const y = parseInt(tahun, 10) || new Date().getFullYear();
  return db.prepare(`SELECT substr(periode, 6, 2) AS bulan,
      COUNT(*) AS transaksi, COALESCE(SUM(fee_total),0) AS fee, COALESCE(SUM(dasar),0) AS dasar
    FROM fee_sales WHERE substr(periode, 1, 4) = ? GROUP BY substr(periode, 6, 2) ORDER BY bulan`).all(String(y));
}

/** Invoice yang sudah lunas tapi belum punya baris fee (tab Belum Sinkron). */
function belumSinkron(periode) {
  return db.prepare(`SELECT t.id, t.nomor, t.total, t.jatuh_tempo, t.paid_at, t.status,
      l.kode AS layanan_kode, p.nama AS pelanggan, p.sales_id, p.mitra_id
    FROM tagihan t JOIN layanan l ON l.id = t.layanan_id JOIN pelanggan p ON p.id = t.pelanggan_id
    WHERE t.periode = ? AND t.status = 'lunas'
      AND NOT EXISTS (SELECT 1 FROM fee_sales f WHERE f.tagihan_id = t.id)
    ORDER BY p.nama`).all(periode).map(r => ({ ...r, sales: salesPelanggan(r).nama }));
}

/* -------------------------------------------------------- drill-down */

/**
 * Apakah satu baris layanan termasuk status drill-down tertentu.
 * status: semua | lunas | belum | tepat | telat | tanpa
 * ("lunas" mencakup tepat waktu + telat bayar, karena keduanya sudah dibayar.)
 */
function cocokStatus(l, status) {
  const s = String(status || 'semua');
  if (s === 'semua') return true;
  if (s === 'lunas') return l.status === 'tepat' || l.status === 'telat';
  return l.status === s;
}

/**
 * Detail layanan/invoice untuk satu pihak + satu status (dipakai saat angka
 * di tabel rekap diklik).
 */
function detail(periode, kunci, status) {
  const baris = rekap(periode, { sales: kunci })[0];
  if (!baris) return { baris: null, layanan: [] };
  return { baris, layanan: baris.layanan.filter(l => cocokStatus(l, status)) };
}

module.exports = {
  periodeDari, pecahPeriode, formatFee,
  daftarSales, daftarSalesAktif, daftarPihak, semuaSales, getSales, simpanSales, hapusSales,
  salesPelanggan, pihakDari, hitung, tepatWaktu, tanggalBayar,
  rekap, totalRekap, terapkan, setelan, simpanSetelan, riwayat, statistikTahunan, belumSinkron,
  nominalFee, bayarFee, batalBayarFee, pembayaranFee, detail, cocokStatus
};

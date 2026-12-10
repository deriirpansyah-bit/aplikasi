'use strict';

/**
 * **Transaksi Stok** (Master Data → Mutasi Stok).
 *
 * Satu transaksi = satu dokumen berisi banyak item (header `stok_transaksi` +
 * baris `stok_transaksi_item`), dengan **tipe manual** dari tabel `tipe_mutasi`
 * (mis. Pembelian, Pemakaian Teknisi, Barang Rusak — semuanya bisa ditambah/
 * diubah/dihapus admin) yang menentukan arahnya: `masuk` (+) atau `keluar` (−).
 *
 * Aturan penting supaya stok tidak pernah “melayang”:
 *   1. Setiap baris transaksi WAJIB diterapkan ke `inventaris_item.stok` **dan**
 *      dicatat di `stok_mutasi` (kolom `transaksi_id`), sehingga Kartu Stok,
 *      Mutasi Stok, dan Laporan Stok tetap memakai satu jalur data.
 *   2. Mengedit transaksi = **balik dulu** efek lamanya (stok & baris
 *      `stok_mutasi` dihapus), baru terapkan isi baru — di dalam SATU transaksi DB
 *      sehingga tidak pernah setengah jadi.
 *   3. Menghapus transaksi = balik efeknya lalu hapus header & barisnya.
 *   4. Stok yang tidak cukup untuk tipe `keluar` ditolak dengan pesan yang
 *      menyebut nama barang & sisa stoknya (tidak ada stok minus).
 */

const { db, nowISO, nextDoc } = require('../db');

const ARAH = ['masuk', 'keluar'];
const LABEL_ARAH = { masuk: 'Masuk (+)', keluar: 'Keluar (−)' };

function angka(v) {
  const n = Number(String(v == null ? '' : v).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function teks(v, maks = 300) {
  return String(v == null ? '' : v).trim().slice(0, maks);
}

/* ---------------------------------------------------------------- tipe */

function daftarTipe(opts = {}) {
  const rows = db.prepare('SELECT * FROM tipe_mutasi ORDER BY aktif DESC, nama').all();
  return opts.aktifSaja ? rows.filter(r => Number(r.aktif)) : rows;
}

function tipeById(id) {
  return db.prepare('SELECT * FROM tipe_mutasi WHERE id = ?').get(Number(id) || 0) || null;
}

/* ----------------------------------------------------------- transaksi */

/** Nomor transaksi berikutnya (TRX/<tahun>/<urut 6 digit>). */
function nomorBerikut() {
  return nextDoc('TRX', 'stok_transaksi', 'nomor');
}

function items(id) {
  return db.prepare(`SELECT ti.*, i.kode AS kode_barang, i.nama AS barang, i.stok AS stok_sekarang,
      s.nama AS satuan
    FROM stok_transaksi_item ti
    JOIN inventaris_item i ON i.id = ti.item_id
    LEFT JOIN satuan s ON s.id = i.satuan_id
    WHERE ti.transaksi_id = ? ORDER BY ti.id`).all(Number(id) || 0);
}

function ambil(id) {
  const t = db.prepare('SELECT * FROM stok_transaksi WHERE id = ?').get(Number(id) || 0);
  if (!t) return null;
  return { ...t, items: items(t.id) };
}

/**
 * Daftar transaksi (header) + ringkasan jumlah baris & total kuantitas.
 * @param {{q?:string, tipe?:string, dari?:string, sampai?:string, limit?:number}} [f]
 */
function daftar(f = {}) {
  let where = ' WHERE 1=1';
  const p = [];
  const q = teks(f.q, 60);
  if (q) {
    where += ' AND (t.nomor LIKE ? OR t.keterangan LIKE ? OR t.ref LIKE ? OR t.tipe_nama LIKE ?)';
    p.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (teks(f.tipe, 20)) { where += ' AND t.tipe_id = ?'; p.push(Number(f.tipe)); }
  if (teks(f.dari, 12)) { where += ' AND t.tanggal >= ?'; p.push(teks(f.dari, 12)); }
  if (teks(f.sampai, 12)) { where += ' AND t.tanggal <= ?'; p.push(teks(f.sampai, 12)); }
  const limit = Math.min(500, Math.max(1, Number(f.limit) || 200));
  return db.prepare(`SELECT t.*, g.nama AS gudang_nama,
      (SELECT COUNT(*) FROM stok_transaksi_item ti WHERE ti.transaksi_id = t.id) AS jumlah_baris,
      (SELECT COALESCE(SUM(ti.jumlah),0) FROM stok_transaksi_item ti WHERE ti.transaksi_id = t.id) AS total_qty
    FROM stok_transaksi t LEFT JOIN gudang g ON g.id = t.gudang_id
    ${where} ORDER BY t.tanggal DESC, t.id DESC LIMIT ?`).all(...p, limit);
}

/** Ringkasan angka untuk kartu halaman. */
function ringkas() {
  const satu = (sql) => (db.prepare(sql).get() || {}).n || 0;
  return {
    transaksi: satu('SELECT COUNT(*) AS n FROM stok_transaksi'),
    baris: satu('SELECT COUNT(*) AS n FROM stok_transaksi_item'),
    masuk: satu("SELECT COUNT(*) AS n FROM stok_transaksi WHERE arah = 'masuk'"),
    keluar: satu("SELECT COUNT(*) AS n FROM stok_transaksi WHERE arah = 'keluar'"),
    totalQty: satu('SELECT COALESCE(SUM(jumlah),0) AS n FROM stok_transaksi_item'),
    tipe: satu('SELECT COUNT(*) AS n FROM tipe_mutasi WHERE aktif = 1')
  };
}

/* --------------------------------------------------- terapkan / balikkan */

/** Hitung perubahan stok bertanda untuk satu baris. */
function bertanda(arah, jumlah) {
  return String(arah) === 'keluar' ? -Math.abs(jumlah) : Math.abs(jumlah);
}

/**
 * Terapkan satu baris transaksi ke stok + catat di `stok_mutasi`.
 * Melempar Error bila stok tidak cukup (transaksi DB akan dibatalkan pemanggil).
 */
function terapkanBaris(trx, baris, aktor) {
  const item = db.prepare('SELECT * FROM inventaris_item WHERE id = ?').get(Number(baris.item_id) || 0);
  if (!item) throw new Error(`Barang pada baris ${baris.urutan || ''} tidak ditemukan.`);
  const jumlah = angka(baris.jumlah);
  if (!(jumlah > 0)) throw new Error(`Jumlah untuk ${item.nama} harus lebih dari 0.`);
  const delta = bertanda(trx.arah, jumlah);
  const stokBaru = angka(item.stok) + delta;
  if (stokBaru < 0) {
    throw new Error(`Stok ${item.nama} tidak cukup: stok sekarang ${item.stok}, diminta keluar ${jumlah}.`);
  }
  db.prepare('UPDATE inventaris_item SET stok = ? WHERE id = ?').run(stokBaru, item.id);
  const tipe = String(trx.arah) === 'keluar' ? 'keluar' : 'masuk';
  db.prepare(`INSERT INTO stok_mutasi
      (item_id, tanggal, tipe, jumlah, gudang_id, ref, keterangan, user_nama, petugas, transaksi_id, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    item.id, trx.tanggal, tipe, jumlah, trx.gudang_id || null, trx.nomor,
    [trx.tipe_nama ? `[${trx.tipe_nama}]` : '', trx.keterangan, baris.keterangan].filter(Boolean).join(' · ').slice(0, 300),
    aktor || trx.user_nama || '', trx.petugas || '', trx.id, nowISO());
  return { item: item.nama, jumlah, stokBaru, delta };
}

/**
 * Balikkan efek transaksi: stok dikembalikan & baris `stok_mutasi` milik
 * transaksi itu dihapus. Aman dipanggil walau tidak ada baris mutasi.
 */
function balikkan(transaksiId) {
  const trx = db.prepare('SELECT * FROM stok_transaksi WHERE id = ?').get(Number(transaksiId) || 0);
  const baris = db.prepare('SELECT * FROM stok_mutasi WHERE transaksi_id = ?').all(Number(transaksiId) || 0);
  let dibalik = 0;
  for (const m of baris) {
    const delta = String(m.tipe) === 'keluar' ? angka(m.jumlah) : -angka(m.jumlah);
    const item = db.prepare('SELECT id, stok FROM inventaris_item WHERE id = ?').get(m.item_id);
    if (item) {
      db.prepare('UPDATE inventaris_item SET stok = ? WHERE id = ?').run(angka(item.stok) + delta, item.id);
      dibalik++;
    }
  }
  db.prepare('DELETE FROM stok_mutasi WHERE transaksi_id = ?').run(Number(transaksiId) || 0);
  return { transaksi: trx, baris: baris.length, dibalik };
}

/* ------------------------------------------------------------------ simpan */

/**
 * Simpan transaksi stok (baru atau edit) beserta item-itemnya.
 *
 * @param {{id?:number, tanggal?:string, tipe_id?:number, gudang_id?:number,
 *          ref?:string, keterangan?:string, petugas?:string,
 *          items?:Array<{item_id:any, jumlah:any, keterangan?:string}>}} data
 * @param {{aktor?:string}} [opsi]
 * @returns {{ok:boolean, message:string, id?:number, nomor?:string, perubahan?:Array}}
 */
function simpan(data = {}, opsi = {}) {
  const aktor = teks(opsi.aktor, 120) || 'sistem';
  const tipe = tipeById(data.tipe_id);
  if (!tipe) return { ok: false, message: 'Tipe mutasi wajib dipilih (Master Data → Tipe Mutasi).' };
  if (!Number(tipe.aktif)) return { ok: false, message: `Tipe mutasi “${tipe.nama}” berstatus nonaktif.` };
  const arah = ARAH.includes(String(data.arah || tipe.arah)) ? String(data.arah || tipe.arah) : tipe.arah;
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(data.tanggal || '')) ? String(data.tanggal) : new Date().toISOString().slice(0, 10);

  const baris = (Array.isArray(data.items) ? data.items : [])
    .map((b, i) => ({
      item_id: Number(b.item_id) || 0,
      jumlah: angka(b.jumlah),
      keterangan: teks(b.keterangan, 200),
      urutan: i + 1
    }))
    .filter(b => b.item_id || b.jumlah);
  if (!baris.length) return { ok: false, message: 'Tambahkan minimal satu item transaksi (barang + jumlah).' };
  const tanpaItem = baris.find(b => !b.item_id);
  if (tanpaItem) return { ok: false, message: `Baris ${tanpaItem.urutan}: barang belum dipilih.` };
  const nol = baris.find(b => !(b.jumlah > 0));
  if (nol) return { ok: false, message: `Baris ${nol.urutan}: jumlah harus lebih dari 0.` };

  const lama = data.id ? ambil(data.id) : null;
  if (data.id && !lama) return { ok: false, message: 'Transaksi tidak ditemukan.' };

  const hasil = [];
  let id;
  let nomor;
  const tx = db.transaction(() => {
    if (lama) {
      // 1) balikkan efek lama supaya perhitungan stok memakai kondisi bersih
      balikkan(lama.id);
      id = lama.id;
      nomor = lama.nomor;
      db.prepare(`UPDATE stok_transaksi SET tanggal=?, tipe_id=?, tipe_nama=?, arah=?, gudang_id=?, ref=?,
          keterangan=?, petugas=?, user_nama=?, updated_at=? WHERE id=?`).run(
        tanggal, tipe.id, tipe.nama, arah, Number(data.gudang_id) || null, teks(data.ref, 120),
        teks(data.keterangan, 300), teks(data.petugas, 120), aktor, nowISO(), id);
      db.prepare('DELETE FROM stok_transaksi_item WHERE transaksi_id = ?').run(id);
    } else {
      nomor = nomorBerikut();
      const info = db.prepare(`INSERT INTO stok_transaksi
          (nomor, tanggal, tipe_id, tipe_nama, arah, gudang_id, ref, keterangan, petugas, user_nama, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        nomor, tanggal, tipe.id, tipe.nama, arah, Number(data.gudang_id) || null, teks(data.ref, 120),
        teks(data.keterangan, 300), teks(data.petugas, 120), aktor, nowISO());
      id = info.lastInsertRowid;
    }
    const trx = db.prepare('SELECT * FROM stok_transaksi WHERE id = ?').get(id);
    const insBaris = db.prepare('INSERT INTO stok_transaksi_item (transaksi_id, item_id, jumlah, keterangan) VALUES (?,?,?,?)');
    for (const b of baris) {
      insBaris.run(id, b.item_id, b.jumlah, b.keterangan);
      hasil.push(terapkanBaris(trx, b, aktor));
    }
  });
  try {
    tx();
  } catch (err) {
    return { ok: false, message: 'Transaksi dibatalkan: ' + err.message };
  }
  return {
    ok: true, id, nomor, arah, tipe: tipe.nama,
    perubahan: hasil,
    message: `${lama ? 'Transaksi' : 'Transaksi baru'} ${nomor} disimpan — ${hasil.length} item, `
      + `stok ${arah === 'keluar' ? 'dikurangi' : 'ditambah'} (${tipe.nama}).`
  };
}

/**
 * Hapus transaksi + balikkan efek stoknya.
 * @returns {{ok:boolean, message:string}}
 */
function hapus(id, opsi = {}) {
  const trx = ambil(id);
  if (!trx) return { ok: false, message: 'Transaksi tidak ditemukan.' };
  const tx = db.transaction(() => {
    balikkan(trx.id);
    db.prepare('DELETE FROM stok_transaksi_item WHERE transaksi_id = ?').run(trx.id);
    db.prepare('DELETE FROM stok_transaksi WHERE id = ?').run(trx.id);
  });
  try {
    tx();
  } catch (err) {
    return { ok: false, message: 'Gagal menghapus transaksi: ' + err.message };
  }
  const aktor = teks(opsi.aktor, 120);
  return {
    ok: true, nomor: trx.nomor,
    message: `Transaksi ${trx.nomor} dihapus — stok ${trx.items.length} item dikembalikan ke kondisi sebelum transaksi`
      + `${aktor ? ` (oleh ${aktor})` : ''}.`
  };
}

/** Baris `stok_mutasi` milik satu transaksi (untuk pratinjau/diagnosa). */
function mutasiTransaksi(id) {
  return db.prepare(`SELECT m.*, i.nama AS barang, i.kode AS kode_barang FROM stok_mutasi m
    JOIN inventaris_item i ON i.id = m.item_id WHERE m.transaksi_id = ? ORDER BY m.id`).all(Number(id) || 0);
}

/** Apakah sebuah tipe mutasi masih dipakai transaksi (menahan penghapusan). */
function tipeDipakai(tipeId) {
  return db.prepare('SELECT COUNT(*) AS c FROM stok_transaksi WHERE tipe_id = ?').get(Number(tipeId) || 0).c;
}

module.exports = {
  ARAH, LABEL_ARAH, daftarTipe, tipeById, nomorBerikut, daftar, ambil, items, ringkas,
  simpan, hapus, balikkan, mutasiTransaksi, tipeDipakai
};

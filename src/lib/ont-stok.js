'use strict';

/**
 * Integrasi stok aset berserial (ONT & perangkat lain) <-> data pelanggan.
 *
 * Model data:
 *   inventaris_item.tracking = 'serial' → stoknya berupa unit fisik yang
 *   masing-masing punya baris di `inventaris_serial` (serial unik).
 *   inventaris_item.stok = jumlah unit yang masih TERSEDIA (dikurangi/ditambah
 *   setiap kali satu serial dipasang / dilepas).
 *
 * Alur:
 *   pasang serial ke layanan pelanggan → serial.status = 'terpasang',
 *     serial.layanan_id/pelanggan_id diisi, stok item −1, mutasi 'keluar'
 *   lepas / ganti / layanan dihapus → serial.status = 'tersedia', stok item +1,
 *     mutasi 'masuk'
 *
 * Tidak ada perubahan stok tanpa jejak: setiap perubahan menulis baris
 * `stok_mutasi` dengan referensi kode layanan / serial.
 */

const { db, nowISO } = require('../db');

const hariIni = () => new Date().toISOString().slice(0, 10);
const norm = (v) => String(v == null ? '' : v).trim();

function mutasi(itemId, tipe, jumlah, ref, keterangan, user) {
  db.prepare(`INSERT INTO stok_mutasi (item_id, tanggal, tipe, jumlah, gudang_id, ref, keterangan, user_nama, created_at)
    VALUES (?,?,?,?, (SELECT gudang_id FROM inventaris_item WHERE id = ?), ?, ?, ?, ?)`)
    .run(itemId, hariIni(), tipe, jumlah, itemId, ref || '', keterangan || '', user || 'sistem', nowISO());
}

/* ------------------------------------------------------------------ baca */

/** Cari satu unit aset dari serial number-nya (gabungan barang + baris serial). */
function cariSerial(serial) {
  const sn = norm(serial);
  if (!sn) return null;
  const row = db.prepare(`SELECT s.*, i.kode, i.nama, i.hpp, i.harga_jual, i.stok, i.is_ont, i.tracking,
      i.satuan_id, sa.nama AS satuan
    FROM inventaris_serial s JOIN inventaris_item i ON i.id = s.item_id
    LEFT JOIN satuan sa ON sa.id = i.satuan_id
    WHERE LOWER(s.serial) = LOWER(?)`).get(sn);
  if (!row) return null;
  // Bentuk hasil dibuat kompatibel dengan pemakai lama: `id` = id barang.
  return {
    ...row,
    serial_id: row.id,
    id: row.item_id,
    item_id: row.item_id,
    serial: row.serial,
    status_pakai: row.status,
    layanan_id: row.layanan_id
  };
}

/** Alias lama (dipakai halaman/API stok ONT). */
const cariOntSerial = cariSerial;

/** Unit aset yang masih tersedia (untuk datalist form pelanggan/layanan). */
function serialTersedia(limit = 300, opts = {}) {
  const hanyaOnt = !!opts.ontOnly;
  return db.prepare(`SELECT s.id AS serial_id, s.serial, s.item_id, s.status AS status_pakai,
      i.kode, i.nama, i.hpp, i.harga_jual, i.stok, i.is_ont, i.tracking,
      g.nama AS gudang, b.nama AS brand, sa.nama AS satuan
    FROM inventaris_serial s JOIN inventaris_item i ON i.id = s.item_id
    LEFT JOIN gudang g ON g.id = s.gudang_id LEFT JOIN brand b ON b.id = i.brand_id
    LEFT JOIN satuan sa ON sa.id = i.satuan_id
    WHERE s.status = 'tersedia' AND i.aktif = 1${hanyaOnt ? ' AND i.is_ont = 1' : ''}
    ORDER BY i.nama, s.serial LIMIT ?`).all(limit);
}

/** Alias lama. */
function ontTersedia(limit = 200) { return serialTersedia(limit, { ontOnly: true }); }

/** Daftar serial milik satu barang. */
function serialBarang(itemId) {
  return db.prepare(`SELECT s.*, p.nama AS pelanggan, l.kode AS layanan_kode
    FROM inventaris_serial s
    LEFT JOIN layanan l ON l.id = s.layanan_id
    LEFT JOIN pelanggan p ON p.id = COALESCE(s.pelanggan_id, l.pelanggan_id)
    WHERE s.item_id = ? ORDER BY CASE s.status WHEN 'tersedia' THEN 0 ELSE 1 END, s.serial`).all(itemId);
}

function ringkasSerial(opts = {}) {
  const hanyaOnt = !!opts.ontOnly;
  const row = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN s.status = 'tersedia' THEN 1 ELSE 0 END),0) AS tersedia,
      COALESCE(SUM(CASE WHEN s.status = 'terpasang' THEN 1 ELSE 0 END),0) AS terpasang,
      COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN s.status = 'terpasang' THEN i.hpp ELSE 0 END),0) AS nilai_terpasang
    FROM inventaris_serial s JOIN inventaris_item i ON i.id = s.item_id
    WHERE i.aktif = 1${hanyaOnt ? ' AND i.is_ont = 1' : ''}`).get();
  return row || { tersedia: 0, terpasang: 0, total: 0, nilai_terpasang: 0 };
}

/** Ringkasan stok ONT (dipertahankan untuk kartu statistik & alert form). */
function ringkasOnt() { return ringkasSerial({ ontOnly: true }); }

/* ----------------------------------------------------------- tambah/hapus */

/**
 * Tambah unit serial ke stok sebuah barang (boleh banyak sekaligus).
 * @returns {{ok:boolean, ditambah:number, dobel:string[], message:string}}
 */
function tambahSerial(itemId, daftar, user, opts = {}) {
  const item = db.prepare('SELECT * FROM inventaris_item WHERE id = ?').get(itemId);
  if (!item) return { ok: false, ditambah: 0, dobel: [], message: 'Barang tidak ditemukan.' };
  const unik = [];
  for (const raw of daftar || []) {
    const sn = norm(raw);
    if (sn && !unik.some(u => u.toLowerCase() === sn.toLowerCase())) unik.push(sn);
  }
  if (!unik.length) return { ok: false, ditambah: 0, dobel: [], message: 'Daftar serial number masih kosong.' };

  const tanggal = opts.tanggal || hariIni();
  const dobel = [];
  let n = 0;
  let stokBaru = Number(item.stok) || 0;
  const tx = db.transaction(() => {
    const adaStmt = db.prepare('SELECT id FROM inventaris_serial WHERE LOWER(serial) = LOWER(?)');
    const ins = db.prepare(`INSERT INTO inventaris_serial
      (item_id, serial, status, gudang_id, tanggal_masuk, keterangan, created_at) VALUES (?,?, 'tersedia',?,?,?,?)`);
    const baris = db.prepare('SELECT stok FROM inventaris_item WHERE id = ?');
    for (const sn of unik) {
      if (adaStmt.get(sn)) { dobel.push(sn); continue; }
      ins.run(itemId, sn, opts.gudang_id || item.gudang_id || null, tanggal, opts.keterangan || '', nowISO());
      n++;
    }
    if (n) {
      stokBaru = (Number(baris.get(itemId).stok) || 0) + n;
      db.prepare("UPDATE inventaris_item SET stok = ?, tracking = 'serial' WHERE id = ?").run(stokBaru, itemId);
      mutasi(itemId, 'masuk', n, opts.ref || 'serial-baru', `Tambah ${n} serial number${opts.keterangan ? ' — ' + opts.keterangan : ''}`, user);
    }
  });
  tx();

  if (!n) return { ok: false, ditambah: 0, dobel, message: `Tidak ada serial baru. Sudah terdaftar: ${dobel.join(', ')}.` };
  const pesan = `${n} serial ditambahkan ke ${item.nama} — stok sekarang ${stokBaru}${dobel.length ? ` (${dobel.length} duplikat dilewati: ${dobel.join(', ')})` : ''}.`;
  return { ok: true, ditambah: n, dobel, stokBaru, message: pesan, item };
}

/** Lepas satu serial dari layanan berdasarkan id baris serial. */
function lepasSerialById(serialId, user) {
  const s = db.prepare('SELECT * FROM inventaris_serial WHERE id = ?').get(serialId);
  if (!s) return { ok: false, message: 'Serial tidak ditemukan.' };
  if (s.status !== 'terpasang') return { ok: false, message: `Serial ${s.serial} sudah tersedia di stok.` };
  const item = db.prepare('SELECT * FROM inventaris_item WHERE id = ?').get(s.item_id);
  const layanan = s.layanan_id ? db.prepare('SELECT * FROM layanan WHERE id = ?').get(s.layanan_id) : null;
  const tx = db.transaction(() => {
    db.prepare("UPDATE inventaris_serial SET status = 'tersedia', layanan_id = NULL, pelanggan_id = NULL, tanggal_pakai = '', updated_at = ? WHERE id = ?")
      .run(nowISO(), s.id);
    if (item) db.prepare('UPDATE inventaris_item SET stok = ?, status_pakai = ?, layanan_id = NULL WHERE id = ?')
      .run((Number(item.stok) || 0) + 1, 'tersedia', item.id);
    if (layanan && norm(layanan.serial_number).toLowerCase() === norm(s.serial).toLowerCase()) {
      db.prepare("UPDATE layanan SET serial_number = '', item_ont_id = NULL WHERE id = ?").run(layanan.id);
    }
    mutasi(s.item_id, 'masuk', 1, layanan ? layanan.kode : s.serial,
      `Serial ${s.serial} dilepas${layanan ? ` dari layanan ${layanan.kode}` : ' dari pelanggan'}`, user);
  });
  tx();
  return { ok: true, message: `Serial ${s.serial} dikembalikan ke stok.` };
}

/** Hapus unit serial dari stok (hanya yang belum terpasang). */
function hapusSerial(serialId, user) {
  const s = db.prepare('SELECT * FROM inventaris_serial WHERE id = ?').get(serialId);
  if (!s) return { ok: false, message: 'Serial tidak ditemukan.' };
  if (s.status === 'terpasang') return { ok: false, message: `Serial ${s.serial} masih terpasang. Lepas dulu dari pelanggan.` };
  const item = db.prepare('SELECT * FROM inventaris_item WHERE id = ?').get(s.item_id);
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM inventaris_serial WHERE id = ?').run(s.id);
    if (item) db.prepare('UPDATE inventaris_item SET stok = ? WHERE id = ?')
      .run(Math.max(0, (Number(item.stok) || 0) - 1), item.id);
    mutasi(s.item_id, 'keluar', 1, s.serial, `Serial ${s.serial} dihapus dari stok`, user);
  });
  tx();
  return { ok: true, message: `Serial ${s.serial} dihapus dari stok.` };
}

/* ------------------------------------------------- pasang / lepas layanan */

/**
 * Pasang satu unit aset (berdasarkan serial) ke sebuah layanan pelanggan.
 * @returns {{ok:boolean, message:string, item?:object, stokBaru?:number}}
 */
function pasangSerial(layanan, serial, user) {
  const sn = norm(serial);
  if (!sn) return { ok: true, message: 'Tanpa serial number.' };
  const row = cariSerial(sn);

  if (!row) {
    // Serial di luar stok: tetap disimpan, hanya diberi catatan agar jelas bukan dari gudang.
    return { ok: true, message: `Serial ${sn} disimpan, tetapi tidak ditemukan pada stok aset.`, diLuarStok: true };
  }
  if (row.status === 'terpasang' && String(row.layanan_id || '') === String(layanan.id || '')) {
    return { ok: true, message: `Serial ${sn} memang sudah terpasang pada layanan ini.`, item: row };
  }
  if (row.status === 'terpasang') {
    const lain = row.layanan_id
      ? db.prepare('SELECT l.kode, p.nama FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.id = ?').get(row.layanan_id)
      : null;
    return { ok: false, message: `Serial ${sn} masih terpasang${lain ? ` pada ${lain.nama} (${lain.kode})` : ''}. Lepas dulu dari layanan tersebut.` };
  }
  if (Number(row.stok) <= 0) {
    return { ok: false, message: `Stok ${row.nama} (${sn}) kosong. Perbarui stok masuk terlebih dahulu.` };
  }

  const stokLama = Number(row.stok);
  const stokBaru = Math.max(0, stokLama - 1);
  const pelangganId = layanan.pelanggan_id || null;
  const label = Number(row.is_ont) ? 'ONT' : 'Aset';
  const tx = db.transaction(() => {
    db.prepare(`UPDATE inventaris_serial SET status = 'terpasang', layanan_id = ?, pelanggan_id = ?, tanggal_pakai = ?, updated_at = ?
      WHERE id = ?`).run(layanan.id, pelangganId, hariIni(), nowISO(), row.serial_id);
    const sisaTerpasang = db.prepare("SELECT COUNT(*) AS c FROM inventaris_serial WHERE item_id = ? AND status = 'terpasang'").get(row.item_id).c;
    db.prepare('UPDATE inventaris_item SET stok = ?, status_pakai = ?, layanan_id = ? WHERE id = ?')
      .run(stokBaru, sisaTerpasang ? 'terpasang' : 'tersedia', layanan.id, row.item_id);
    mutasi(row.item_id, 'keluar', 1, layanan.kode, `Pemasangan ${label} ${sn} ke ${layanan.kode}`, user);
  });
  tx();
  return { ok: true, message: `${label} ${sn} diambil dari stok (${row.nama}) — stok ${stokLama} → ${stokBaru}.`, item: row, stokBaru };
}

/** Lepas aset yang tertaut pada sebuah layanan (kembali ke stok). */
function lepasSerial(layanan, user) {
  const row = db.prepare("SELECT * FROM inventaris_serial WHERE layanan_id = ? AND status = 'terpasang'").get(layanan.id);
  if (!row) return { ok: true, message: 'Tidak ada aset tertaut.' };
  const item = db.prepare('SELECT * FROM inventaris_item WHERE id = ?').get(row.item_id);
  const stokBaru = (Number(item ? item.stok : 0) || 0) + 1;
  const tx = db.transaction(() => {
    db.prepare("UPDATE inventaris_serial SET status = 'tersedia', layanan_id = NULL, pelanggan_id = NULL, tanggal_pakai = '', updated_at = ? WHERE id = ?")
      .run(nowISO(), row.id);
    db.prepare("UPDATE inventaris_item SET stok = ?, status_pakai = 'tersedia', layanan_id = NULL WHERE id = ?").run(stokBaru, row.item_id);
    mutasi(row.item_id, 'masuk', 1, layanan.kode, `Aset ${row.serial} dilepas dari ${layanan.kode}`, user);
  });
  tx();
  return { ok: true, message: `ONT ${row.serial} dikembalikan ke stok (${stokBaru}).`, item, stokBaru, serial: row.serial };
}

/** Ganti serial: lepas yang lama lalu pasang yang baru (atomik). */
function gantiSerial(layanan, serialBaru, user) {
  const snBaru = norm(serialBaru);
  const rowLama = db.prepare("SELECT * FROM inventaris_serial WHERE layanan_id = ? AND status = 'terpasang'").get(layanan.id);
  if (rowLama && snBaru && String(rowLama.serial || '').toLowerCase() === snBaru.toLowerCase()) {
    return { ok: true, message: 'Serial number tidak berubah.' };
  }
  const tx = db.transaction(() => {
    const hasil = [];
    if (rowLama) hasil.push(lepasSerial(layanan, user));
    hasil.push(pasangSerial(layanan, snBaru, user));
    return hasil;
  });
  const hasil = tx();
  const gagal = hasil.find(h => h && h.ok === false);
  if (gagal) return gagal;
  return { ok: true, message: hasil.map(h => h && h.message).filter(Boolean).join(' '), item: (hasil[hasil.length - 1] || {}).item };
}

module.exports = {
  cariSerial, cariOntSerial, serialTersedia, ontTersedia, serialBarang, ringkasSerial, ringkasOnt,
  tambahSerial, hapusSerial, lepasSerialById, pasangSerial, lepasSerial, gantiSerial, mutasi
};

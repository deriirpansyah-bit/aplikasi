'use strict';

/**
 * Modem / aset berserial yang terpasang pada pelanggan.
 *
 * Sumber kebenaran tetap `inventaris_serial` (stok aset serial number).
 * Serial yang diisi pada form pasang baru otomatis menjadi baris
 * `inventaris_serial` berstatus `terpasang` (lihat `pasangSerial`), jadi
 * daftar di sini adalah data nyata yang sama dengan halaman
 * Inventaris → Aset Serial Number — bukan salinan terpisah.
 *
 * `modem_riwayat` hanya menyimpan jejak pemasangan/pergantian
 * (serial lama → serial baru) agar riwayatnya bisa ditampilkan.
 */

const { db, nowISO } = require('../db');
const ontStok = require('./ont-stok');

const norm = (v) => String(v == null ? '' : v).trim();

/** Serial/aset yang sedang terpasang pada seluruh layanan pelanggan. */
function terpasang(pelangganId) {
  const rows = db.prepare(`SELECT s.id AS serial_id, s.serial, s.status, s.tanggal_pakai, s.keterangan,
      i.id AS item_id, i.kode AS item_kode, i.nama AS item_nama, i.is_ont, b.nama AS brand, m.nama AS model,
      sa.nama AS satuan, g.nama AS gudang,
      l.id AS layanan_id, l.kode AS layanan_kode, l.serial_number, l.status AS layanan_status
    FROM inventaris_serial s
    JOIN inventaris_item i ON i.id = s.item_id
    LEFT JOIN brand b ON b.id = i.brand_id
    LEFT JOIN model_barang m ON m.id = i.model_id
    LEFT JOIN satuan sa ON sa.id = i.satuan_id
    LEFT JOIN gudang g ON g.id = s.gudang_id
    LEFT JOIN layanan l ON l.id = s.layanan_id
    WHERE s.status = 'terpasang' AND (s.pelanggan_id = ? OR l.pelanggan_id = ?)
    ORDER BY s.tanggal_pakai DESC, s.serial`).all(pelangganId, pelangganId);

  /* Serial yang diisi pada layanan tetapi TIDAK ada di stok aset (mis. input
     manual / barang lama). Tetap ditampilkan sebagai catatan jujur. */
  const dikenal = new Set(rows.map(r => norm(r.serial).toLowerCase()));
  const layanan = db.prepare('SELECT id, kode, serial_number, status FROM layanan WHERE pelanggan_id = ?').all(pelangganId);
  for (const l of layanan) {
    const sn = norm(l.serial_number);
    if (!sn || dikenal.has(sn.toLowerCase())) continue;
    rows.push({
      serial_id: null, serial: sn, status: 'terpasang', tanggal_pakai: '', keterangan: 'Di luar stok aset',
      item_id: null, item_kode: '', item_nama: 'Tidak terdaftar pada aset serial number', is_ont: 0,
      brand: '', model: '', satuan: '', gudang: '',
      layanan_id: l.id, layanan_kode: l.kode, serial_number: sn, layanan_status: l.status, di_luar_stok: true
    });
  }
  return rows;
}

/** Riwayat pemasangan / pergantian modem pelanggan. */
function riwayat(pelangganId, limit = 20) {
  return db.prepare(`SELECT r.*, l.kode AS layanan_kode_sekarang, i.nama AS item_nama, i.kode AS item_kode
    FROM modem_riwayat r LEFT JOIN layanan l ON l.id = r.layanan_id
    LEFT JOIN inventaris_item i ON i.id = r.item_id
    WHERE r.pelanggan_id = ? ORDER BY r.id DESC LIMIT ?`).all(pelangganId, limit);
}

function catatRiwayat({ pelanggan_id, layanan_id, serial_lama, serial_baru, item_id, jenis, alasan, user, tanggal }) {
  const out = db.prepare(`INSERT INTO modem_riwayat
    (pelanggan_id, layanan_id, serial_lama, serial_baru, item_id, jenis, tanggal, alasan, user_nama, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    pelanggan_id || null, layanan_id || null, String(serial_lama || ''), String(serial_baru || ''),
    item_id || null, jenis || 'ganti', tanggal || new Date().toISOString().slice(0, 10),
    String(alasan || ''), String(user || 'sistem'), nowISO());
  return out.lastInsertRowid;
}

/**
 * Ganti modem/ONT sebuah layanan pelanggan.
 * Memakai `ontStok.gantiSerial` supaya stok aset ikut bergerak
 * (serial lama kembali ke stok, serial baru diambil dari stok).
 */
function gantiModem({ pelangganId, layananId, serialBaru, alasan, user }) {
  const layanan = db.prepare('SELECT * FROM layanan WHERE id = ? AND pelanggan_id = ?').get(layananId, pelangganId);
  if (!layanan) return { ok: false, message: 'Layanan tidak ditemukan untuk pelanggan ini.' };
  const snBaru = norm(serialBaru);
  if (!snBaru) return { ok: false, message: 'Serial number modem baru wajib diisi.' };

  const lama = db.prepare("SELECT * FROM inventaris_serial WHERE layanan_id = ? AND status = 'terpasang'").get(layanan.id);
  const serialLama = norm(layanan.serial_number) || (lama ? norm(lama.serial) : '');
  if (serialLama && serialLama.toLowerCase() === snBaru.toLowerCase()) {
    return { ok: false, message: `Serial ${snBaru} sudah terpasang pada layanan ini.` };
  }

  // Tolak serial baru yang masih terpasang di layanan lain (pesan dari ontStok).
  const cek = ontStok.cariSerial(snBaru);
  if (cek && cek.status === 'terpasang' && String(cek.layanan_id || '') !== String(layanan.id)) {
    const lain = cek.layanan_id
      ? db.prepare('SELECT l.kode, p.nama FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.id = ?').get(cek.layanan_id)
      : null;
    return { ok: false, message: `Serial ${snBaru} masih terpasang${lain ? ` pada ${lain.nama} (${lain.kode})` : ' di layanan lain'}.` };
  }
  if (cek && Number(cek.stok) <= 0 && cek.status !== 'terpasang') {
    return { ok: false, message: `Stok ${cek.nama} kosong — catat stok masuk dulu di Inventaris → Aset Serial Number.` };
  }

  const hasil = ontStok.gantiSerial(layanan, snBaru, user);
  if (!hasil.ok) return hasil;

  // Sinkronkan kolom layanan dengan serial yang benar-benar terpasang.
  const barisBaru = db.prepare("SELECT * FROM inventaris_serial WHERE layanan_id = ? AND status = 'terpasang'").get(layanan.id);
  db.prepare('UPDATE layanan SET serial_number = ?, item_ont_id = ? WHERE id = ?')
    .run(snBaru, barisBaru ? barisBaru.item_id : null, layanan.id);

  catatRiwayat({
    pelanggan_id: pelangganId, layanan_id: layanan.id, serial_lama: serialLama, serial_baru: snBaru,
    item_id: cek ? cek.item_id : (barisBaru ? barisBaru.item_id : null), jenis: serialLama ? 'ganti' : 'pasang',
    alasan, user
  });
  return { ok: true, message: hasil.message, serial_lama: serialLama, serial_baru: snBaru, diLuarStok: !!hasil.diLuarStok };
}

/** Catat pemasangan pertama (dipakai form pasang baru lewat pelanggan route). */
function catatPasang({ pelangganId, layananId, serial, itemId, user, alasan }) {
  if (!norm(serial)) return null;
  return catatRiwayat({
    pelanggan_id: pelangganId, layanan_id: layananId, serial_lama: '', serial_baru: norm(serial),
    item_id: itemId, jenis: 'pasang', alasan: alasan || 'Pemasangan baru', user
  });
}

module.exports = { terpasang, riwayat, catatRiwayat, catatPasang, gantiModem };

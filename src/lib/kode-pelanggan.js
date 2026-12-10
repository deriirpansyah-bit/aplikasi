'use strict';

/**
 * Sinkronisasi **No. layanan ↔ ID (kode) pelanggan**.
 *
 * Aturan aplikasi ini: **kode pelanggan = No. layanan**. Bila nomor layanan
 * dirubah (dari Edit Pelayanan maupun Edit Pelanggan), kode pelanggan harus ikut
 * berubah supaya Data Pelanggan tidak “berbeda” dengan data layanan
 * (kasus nyata: pelanggan “Upi Sulastri” nomor layanannya diubah tetapi ID
 * pelanggannya tetap nomor lama).
 *
 * Pelanggan dengan **beberapa layanan** memakai nomor **layanan pertama**
 * (yang paling awal dibuat) sebagai kode pelanggan — mengubah nomor layanan
 * kedua tidak menimpa ID pelanggan.
 *
 * Catatan sirkular: `db.js` memakai modul ini saat bootstrap, jadi koneksi
 * diambil lazily (bukan `require('../db')` di level modul).
 */

function koneksi(database) {
  return database || require('../db').db;
}

/** Layanan “utama” = layanan paling awal milik pelanggan (penentu kode pelanggan). */
function layananUtama(pelangganId, database) {
  return koneksi(database).prepare('SELECT id, kode, status FROM layanan WHERE pelanggan_id = ? ORDER BY id LIMIT 1')
    .get(pelangganId);
}

/**
 * Sinkronkan kode pelanggan dengan No. layanan utamanya.
 *
 * @param {number|string} pelangganId
 * @param {{database?:object, paksa?:boolean}} [opsi] `paksa` = tetap tulis walau
 *   sudah sama (tidak perlu; disediakan untuk pemanggil yang ingin memastikan).
 * @returns {{ok:boolean, berubah:boolean, kode:string, lama?:string, message:string}}
 */
function sinkronPelanggan(pelangganId, opsi = {}) {
  const db = koneksi(opsi.database);
  const p = db.prepare('SELECT id, kode, nama FROM pelanggan WHERE id = ?').get(pelangganId);
  if (!p) return { ok: false, berubah: false, kode: '', message: 'Pelanggan tidak ditemukan.' };

  const utama = layananUtama(p.id, db);
  const kodePelanggan = String(p.kode || '').trim();
  if (!utama || !String(utama.kode || '').trim()) {
    return {
      ok: true, berubah: false, kode: kodePelanggan,
      message: `${p.nama} belum punya layanan — kode pelanggan ${kodePelanggan || '-'} dipertahankan.`
    };
  }

  const kodeLayanan = String(utama.kode).trim();
  if (kodeLayanan.toLowerCase() === kodePelanggan.toLowerCase()) {
    return { ok: true, berubah: false, kode: kodePelanggan, message: `Kode pelanggan sudah sama dengan No. layanan ${kodeLayanan}.` };
  }

  /* kode pelanggan UNIQUE → jangan menimpa pelanggan lain. */
  const bentrok = db.prepare('SELECT id, nama, kode FROM pelanggan WHERE LOWER(kode) = LOWER(?) AND id <> ?')
    .get(kodeLayanan, p.id);
  if (bentrok) {
    return {
      ok: false, berubah: false, kode: kodePelanggan,
      message: `ID pelanggan tidak diubah: ${kodeLayanan} sudah dipakai pelanggan ${bentrok.nama}.`
    };
  }

  try {
    db.prepare('UPDATE pelanggan SET kode = ? WHERE id = ?').run(kodeLayanan, p.id);
  } catch (err) {
    return { ok: false, berubah: false, kode: kodePelanggan, message: `ID pelanggan gagal diubah: ${err.message}` };
  }
  return {
    ok: true, berubah: true, kode: kodeLayanan, lama: kodePelanggan,
    message: `ID pelanggan ${kodePelanggan || '-'} → ${kodeLayanan} (mengikuti No. layanan).`
  };
}

/**
 * Sinkronkan SEMUA pelanggan (dipakai saat bootstrap untuk memperbaiki data
 * lama yang tidak sinkron, mis. nomor layanan sudah diubah tetapi kode
 * pelanggan masih nomor lama).
 *
 * @returns {{diubah:number, dilewati:Array<{pelanggan:string, kode:string, alasan:string}>}}
 */
function sinkronSemua(opsi = {}) {
  const db = koneksi(opsi.database);
  const rows = db.prepare(`SELECT DISTINCT p.id FROM pelanggan p
    JOIN layanan l ON l.pelanggan_id = p.id ORDER BY p.id`).all();
  const diubah = [];
  const dilewati = [];
  for (const r of rows) {
    const out = sinkronPelanggan(r.id, { database: db });
    if (out.berubah) diubah.push({ pelanggan_id: r.id, ...out });
    else if (!out.ok) dilewati.push({ pelanggan_id: r.id, alasan: out.message });
  }
  return { diubah, dilewati };
}

/**
 * Ubah No. layanan **sekaligus** menyinkronkan kode pelanggan.
 * Dipakai Edit Pelanggan (field “No. Layanan”) supaya satu aksi = dua data sinkron.
 *
 * @param {{layananId:number|string, kode:string}} opsi
 * @returns {{ok:boolean, message:string, kode?:string, lama?:string}}
 */
function ubahNoLayanan({ layananId, kode, database } = {}) {
  const db = koneksi(database);
  const lay = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
  if (!lay) return { ok: false, message: 'Layanan tidak ditemukan.' };
  const baru = String(kode || '').trim();
  if (!baru) return { ok: false, message: 'No. layanan tidak boleh dikosongkan.' };
  if (baru.toLowerCase() === String(lay.kode || '').toLowerCase()) {
    return { ok: true, message: `No. layanan ${baru} tidak berubah.`, kode: baru, lama: lay.kode };
  }

  /* No. layanan unik di tabel layanan. */
  const dupLayanan = db.prepare('SELECT id, kode FROM layanan WHERE LOWER(kode) = LOWER(?) AND id <> ?').get(baru, lay.id);
  if (dupLayanan) {
    return { ok: false, message: `No. layanan ${baru} sudah dipakai layanan lain (id ${dupLayanan.id}). Gunakan nomor lain.` };
  }
  const layananLain = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ?').all(lay.pelanggan_id);
  for (const l of layananLain) {
    if (Number(l.id) === Number(lay.id)) continue;
    if (String(l.kode || '').toLowerCase() === baru.toLowerCase()) {
      return { ok: false, message: `No. layanan ${baru} sudah dipakai layanan lain pelanggan ini.` };
    }
  }
  /* Kode pelanggan milik pelanggan lain juga tidak boleh bentrok. */
  const dupPelanggan = db.prepare('SELECT id, nama, kode FROM pelanggan WHERE LOWER(kode) = LOWER(?) AND id <> ?')
    .get(baru, lay.pelanggan_id);
  if (dupPelanggan) {
    return {
      ok: false,
      message: `No. layanan ${baru} sudah dipakai sebagai ID pelanggan ${dupPelanggan.nama}. Gunakan nomor lain.`
    };
  }

  const lama = String(lay.kode || '');
  db.prepare('UPDATE layanan SET kode = ? WHERE id = ?').run(baru, lay.id);
  let pesan = `No. layanan ${lama} → ${baru}.`;

  /* Kode pelanggan mengikuti layanan UTAMA (layanan pertama). */
  const utama = layananUtama(lay.pelanggan_id, db);
  const p = db.prepare('SELECT id, kode, nama FROM pelanggan WHERE id = ?').get(lay.pelanggan_id);
  if (p && utama && Number(utama.id) === Number(lay.id)) {
    const sync = sinkronPelanggan(p.id, { database: db });
    pesan += sync.berubah
      ? ` ${sync.message}`
      : (String(p.kode).toLowerCase() === baru.toLowerCase()
        ? ' ID pelanggan sudah memakai nomor baru.'
        : ` ${sync.message}`);
  } else {
    pesan += ` ID pelanggan tetap ${p ? p.kode : '-'} (kode pelanggan memakai nomor layanan pertama).`;
  }
  return { ok: true, message: pesan, kode: baru, lama };
}

module.exports = { sinkronPelanggan, sinkronSemua, ubahNoLayanan, layananUtama };

'use strict';

/**
 * Penomoran layanan per kode area.
 *
 * Awalan diambil dari huruf konsonan kode area (cara yang dipakai aplikasi billing
 * sejenis): CIKONENG → ckn, CIGADUNG → cgd, BANJARAN → bnj. Bila konsonannya
 * kurang dari 3 huruf, dipakai huruf awal apa adanya. Kode area yang sudah pendek
 * (≤3 huruf) dipakai langsung.
 */

/**
 * Catatan sirkular: modul ini juga dipakai `db.js` saat bootstrap (sebelum
 * `module.exports` db selesai). Karena itu setiap fungsi menerima parameter
 * `database` opsional; bila tidak diberikan, dipakai koneksi dari ../db.
 */
function koneksi(database) {
  return database || require('../db').db;
}

function prefixArea(kodeArea) {
  const huruf = String(kodeArea || '').replace(/[^a-zA-Z]/g, '').toLowerCase();
  if (!huruf) return 'lyn';
  if (huruf.length <= 3) return huruf;
  const konsonan = huruf.replace(/[aeiou]/g, '');
  if (konsonan.length >= 3) return konsonan.slice(0, 3);
  return (konsonan + huruf).slice(0, 3);
}

/**
 * Nomor layanan berikutnya untuk sebuah area.
 * @returns {{ok:boolean, kode?:string, prefix?:string, area?:object, message?:string}}
 */
/** Nomor berikutnya untuk prefix apa pun (dipakai juga saat area belum dipilih). */
function kodeBerikutPrefix(prefix, database) {
  const db = koneksi(database);
  const p = String(prefix || 'lyn').toLowerCase();
  let urut = 1;
  for (const row of db.prepare('SELECT kode FROM layanan WHERE lower(kode) LIKE ?').all(`${p}%`)) {
    const m = /(\d+)$/.exec(String(row.kode));
    if (m) urut = Math.max(urut, parseInt(m[1], 10) + 1);
  }
  return p + String(urut).padStart(5, '0');
}

function kodeBerikut(areaId, database) {
  const db = koneksi(database);
  const area = db.prepare('SELECT * FROM area WHERE id = ?').get(Number(areaId) || 0);
  // Tanpa area: tetap nomori dengan prefix "lyn" agar tidak menabrak nomor yang sudah ada.
  const prefix = area ? prefixArea(area.kode_area) : 'lyn';
  return {
    ok: true,
    kode: kodeBerikutPrefix(prefix, database),
    prefix,
    area: area ? { id: area.id, kode_area: area.kode_area, nama: area.nama } : null
  };
}

/**
 * Kode pelanggan baru.
 *
 * Kode pelanggan memakai nomor layanan (permintaan user: "PLG/2026/000008"
 * diganti nomor layanan). Saat pelanggan belum punya layanan, nomor dibuat
 * dengan awalan area yang sama dan melanjutkan urutan nomor layanan/pelanggan
 * yang sudah ada supaya tidak bentrok.
 */
function kodePelangganBaru(areaId, database) {
  const db = koneksi(database);
  const area = db.prepare('SELECT * FROM area WHERE id = ?').get(Number(areaId) || 0);
  const prefix = area ? prefixArea(area.kode_area) : 'lyn';
  let urut = 1;
  const pola = `${prefix}%`;
  const rows = [
    ...db.prepare('SELECT kode FROM layanan WHERE lower(kode) LIKE ?').all(pola),
    ...db.prepare('SELECT kode FROM pelanggan WHERE lower(kode) LIKE ?').all(pola)
  ];
  for (const row of rows) {
    const m = /(\d+)$/.exec(String(row.kode));
    if (m) urut = Math.max(urut, parseInt(m[1], 10) + 1);
  }
  return prefix + String(urut).padStart(5, '0');
}

/**
 * Nomor kode unik berikutnya — **dihitung per paket**.
 *
 * Permintaan pemilik aplikasi: penomoran kode unik dipisah sesuai paket, jadi
 * “Home 15 Mbps” bisa berjalan 1 → 2 → 3 sementara “Home 25 Mbps” juga
 * 1 → 2 → 3. Nomor tetap MELANJUTKAN angka terakhir paket itu (bukan acak),
 * mis. paket Home 15 Mbps terakhir 318 → berikutnya 319.
 *
 * @param {number|string} paketId id paket (0/kosong = layanan tanpa paket)
 * @param {object} database koneksi (opsional, untuk pemakaian dari db.js).
 *   Bila argumen pertama adalah koneksi DB (pemanggil lama `kodeUnikBerikut(db)`),
 *   keduanya digeser agar tetap kompatibel.
 */
function kodeUnikBerikut(paketId, database) {
  let pid = paketId;
  let db = database;
  if (pid && typeof pid === 'object' && typeof pid.prepare === 'function') {
    db = pid;
    pid = 0;
  }
  const konek = koneksi(db);
  const id = String(pid == null ? '' : pid).trim();
  const baris = id === '' || Number(id) === 0
    ? konek.prepare('SELECT kode_unik FROM layanan WHERE kode_unik > 0 AND (paket_id IS NULL OR paket_id = 0)').all()
    : konek.prepare('SELECT kode_unik FROM layanan WHERE kode_unik > 0 AND paket_id = ?').all(Number(id));
  const terpakai = baris.map(r => Number(r.kode_unik)).filter(n => Number.isFinite(n) && n > 0);
  const set = new Set(terpakai);
  const maks = terpakai.reduce((a, b) => Math.max(a, b), 0);
  if (maks < 999 && !set.has(maks + 1)) return maks + 1;
  for (let i = 1; i <= 999; i++) if (!set.has(i)) return i;
  return 0; // seluruh 1–999 terpakai pada paket ini (tidak mungkin dalam praktik)
}

/** Nomor kode unik yang sudah dipakai pada satu paket (untuk petunjuk & datalist). */
function kodeUnikTerpakai(paketId, database) {
  const konek = koneksi(database);
  const id = String(paketId == null ? '' : paketId).trim();
  const baris = id === '' || Number(id) === 0
    ? konek.prepare('SELECT kode_unik FROM layanan WHERE kode_unik > 0 AND (paket_id IS NULL OR paket_id = 0) ORDER BY kode_unik').all()
    : konek.prepare('SELECT kode_unik FROM layanan WHERE kode_unik > 0 AND paket_id = ? ORDER BY kode_unik').all(Number(id));
  return baris.map(r => Number(r.kode_unik));
}

/* ---------------------------------------------------------------------------
 * Nomor identitas pelanggan berurutan (permintaan pemilik aplikasi):
 * “Nomor identitas” pada form Pelanggan Baru terisi otomatis 1, 2, 3, …
 *
 * Hanya nilai yang **murni angka dan pendek** (≤ 6 digit) yang ikut urutan;
 * nomor KTP/NIB/paspor (16 digit dsb.) yang pernah diisi admin TIDAK menggeser
 * urutan menjadi angka raksasa. Nilai tetap boleh diubah manual di form.
 * ------------------------------------------------------------------------- */
const MAKS_DIGIT_URUT_IDENTITAS = 6;

/** Nomor identitas berikutnya (string angka) — mis. “1”, “2”, “3”. */
function nomorIdentitasBerikut(database) {
  const db = koneksi(database);
  let maks = 0;
  const baris = db.prepare(`SELECT nomor_identitas FROM pelanggan
    WHERE TRIM(COALESCE(nomor_identitas, '')) <> ''`).all();
  for (const r of baris) {
    const v = String(r.nomor_identitas).trim();
    if (!/^\d+$/.test(v) || v.length > MAKS_DIGIT_URUT_IDENTITAS) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n > maks) maks = n;
  }
  return String(maks + 1);
}

module.exports = {
  prefixArea, kodeBerikut, kodeBerikutPrefix, kodePelangganBaru,
  kodeUnikBerikut, kodeUnikTerpakai,
  nomorIdentitasBerikut, MAKS_DIGIT_URUT_IDENTITAS
};

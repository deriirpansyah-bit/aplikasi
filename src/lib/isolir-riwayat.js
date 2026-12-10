'use strict';

/**
 * Riwayat isolir & buka isolir.
 *
 * Setiap eksekusi isolir (otomatis, manual, atau lewat ubah status layanan)
 * menulis satu baris `isolir_riwayat`; begitu juga saat isolir dibuka.
 * Data inilah yang dipakai angka “Jumlah isolir” pada data pelanggan dan
 * halaman “Data Isolir” per pelanggan — tidak ada angka karangan: jumlah
 * selalu COUNT(*) dari tabel ini.
 */

/* Catatan: modul ini di-require oleh `src/db.js` saat bootstrap (migrasi
   riwayat dari log). Karena itu akses ke db dibuat lazy — destructure di
   level modul akan mendapat `undefined` selama circular require berlangsung. */
function db() { return require('../db').db; }
function nowISO() { return require('../db').nowISO(); }
function getSetting(k, d) { return require('../db').getSetting(k, d); }
function setSetting(k, v) { return setSetting(k, v); }

function hariIni() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Catat satu kejadian isolir.
 * @param {{layanan?:object, pelanggan_id?:number, jenis?:string, alasan?:string,
 *          profil?:string, tunggakan?:number, hasil?:string, user?:string}} data
 */
function catat(data = {}) {
  const l = data.layanan || (data.layanan_id
    ? db().prepare('SELECT * FROM layanan WHERE id = ?').get(data.layanan_id) : null);
  const pelangganId = data.pelanggan_id != null ? data.pelanggan_id : (l ? l.pelanggan_id : null);
  if (!pelangganId && !l) return { ok: false, message: 'Pelanggan/layanan tidak dikenal.' };
  const jenis = data.jenis === 'buka' ? 'buka' : 'isolir';
  let tunggakan = data.tunggakan;
  if (tunggakan == null && l) {
    tunggakan = db().prepare(`SELECT COALESCE(SUM(total-dibayar),0) AS v FROM tagihan
      WHERE layanan_id = ? AND status IN ('belum','sebagian')`).get(l.id).v;
  }
  const out = db().prepare(`INSERT INTO isolir_riwayat
    (pelanggan_id, layanan_id, layanan_kode, jenis, tanggal, alasan, profil, tunggakan, hasil_router, user_nama, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    pelangganId || null, l ? l.id : (data.layanan_id || null), (l && l.kode) || data.layanan_kode || '',
    jenis, data.tanggal || hariIni(), String(data.alasan || ''), String(data.profil || ''),
    Number(tunggakan) || 0, String(data.hasil || '').slice(0, 500), String(data.user || 'sistem'), nowISO());
  return { ok: true, id: out.lastInsertRowid };
}

/** Jumlah kejadian isolir (bukan buka isolir) per pelanggan. */
function jumlah(pelangganId) {
  const row = db().prepare("SELECT COUNT(*) AS c FROM isolir_riwayat WHERE pelanggan_id = ? AND jenis = 'isolir'")
    .get(pelangganId);
  return row ? row.c : 0;
}

/** Jumlah isolir untuk banyak pelanggan sekaligus: Map id → jumlah. */
function jumlahBanyak() {
  const rows = db().prepare("SELECT pelanggan_id, COUNT(*) AS c FROM isolir_riwayat WHERE jenis = 'isolir' GROUP BY pelanggan_id").all();
  return new Map(rows.map(r => [Number(r.pelanggan_id), r.c]));
}

/** Semua baris riwayat satu pelanggan (terbaru dulu). */
function daftar(pelangganId, limit = 500) {
  return db().prepare(`SELECT ir.*, l.status AS layanan_status, pk.nama AS paket
    FROM isolir_riwayat ir LEFT JOIN layanan l ON l.id = ir.layanan_id
    LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE ir.pelanggan_id = ? ORDER BY ir.tanggal DESC, ir.id DESC LIMIT ?`).all(pelangganId, limit);
}

/** Pasangan isolir → buka isolir untuk menghitung durasi isolir. */
function berpasangan(pelangganId) {
  const rows = daftar(pelangganId).slice().reverse();
  const buka = rows.filter(r => r.jenis === 'buka');
  const pakai = new Set();
  return rows.filter(r => r.jenis === 'isolir').map(r => {
    const lanjut = buka.find(b => !pakai.has(b.id) && b.layanan_id === r.layanan_id && String(b.tanggal) >= String(r.tanggal));
    if (lanjut) pakai.add(lanjut.id);
    const hari = lanjut ? Math.max(0, Math.round((new Date(lanjut.tanggal) - new Date(r.tanggal)) / 86400000)) : null;
    return { ...r, buka_tanggal: lanjut ? lanjut.tanggal : '', durasi_hari: hari };
  }).reverse();
}

/**
 * Migrasi sekali jalan: isi riwayat dari `log_aktivitas` lama supaya angka
 * “Jumlah isolir” tidak nol untuk data yang sudah pernah diisolir sebelum
 * tabel ini ada. Ditandai setting `migrasi.isolir_riwayat` agar tidak
 * menggandakan data saat bootstrap berikutnya.
 */
function migrasiDariLog() {
  if (String(getSetting('migrasi.isolir_riwayat', '0')) === '1') return { dilewati: true };
  let masuk = 0;
  try {
    const logs = db().prepare(`SELECT * FROM log_aktivitas
      WHERE aksi IN ('isolir otomatis','buka isolir','isolir manual') AND entitas = 'layanan'
      ORDER BY id`).all();
    const tx = db.transaction(() => {
      for (const lg of logs) {
        const layananId = Number(lg.entitas_id) || null;
        const l = layananId ? db().prepare('SELECT * FROM layanan WHERE id = ?').get(layananId) : null;
        const jenis = lg.aksi === 'buka isolir' ? 'buka' : 'isolir';
        db().prepare(`INSERT INTO isolir_riwayat
          (pelanggan_id, layanan_id, layanan_kode, jenis, tanggal, alasan, profil, tunggakan, hasil_router, user_nama, created_at)
          VALUES (?,?,?,?,?,?,?,0,?,?,?)`).run(
          l ? l.pelanggan_id : null, layananId, l ? l.kode : '', jenis,
          String(lg.created_at || '').slice(0, 10), 'Migrasi dari log aktivitas', '',
          String(lg.detail || ''), lg.user_nama || 'sistem', lg.created_at || nowISO());
        masuk++;
      }
    });
    tx();
  } catch (e) { /* tabel log lama mungkin tidak ada → abaikan */ }
  setSetting('migrasi.isolir_riwayat', '1');
  return { masuk };
}

module.exports = { catat, jumlah, jumlahBanyak, daftar, berpasangan, migrasiDariLog };

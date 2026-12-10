'use strict';

/**
 * Snapshot database SQLite ke folder `DATA_DIR/backups`.
 * Memakai `db.backup()` (aman dijalankan saat ada request lain) dan menyimpan
 * maksimal 5 snapshot terbaru. Hasil nyata dicatat di settings
 * `isolir.last_backup` / `isolir.last_backup_pesan` sehingga halaman jadwal
 * menampilkan waktu backup yang benar-benar terjadi — bukan angka karangan.
 */

const fs = require('fs');
const path = require('path');
const { db, DATA_DIR, getSetting, setSetting, nowISO } = require('../db');
const waktu = require('./waktu');

/** Jumlah snapshot yang disimpan (bisa diatur admin di Pengaturan → Backup). */
const MAKS_BAWAAN = 7;

function maks() {
  return Math.min(60, Math.max(1, Number(getSetting('backup.maks', String(MAKS_BAWAAN))) || MAKS_BAWAAN));
}

/** Setelan backup aplikasi (dipakai halaman Pengaturan & penjadwal). */
function setelan() {
  return {
    aktif: String(getSetting('backup.aktif', '0')) === '1',
    intervalJam: Math.min(720, Math.max(1, Number(getSetting('backup.interval_jam', '24')) || 24)),
    maks: maks(),
    telegram: String(getSetting('backup.telegram', '1')) === '1',
    terakhir: getSetting('backup.terakhir', '') || getSetting('isolir.last_backup', ''),
    pesan: getSetting('backup.pesan', '') || getSetting('isolir.last_backup_pesan', '')
  };
}

/** Interval (jam) sudah terlewati sejak backup terakhir? */
function jatuhTempo(s = setelan()) {
  if (!s.terakhir) return true;
  const lewat = (Date.now() - new Date(s.terakhir).getTime()) / 3600000;
  return !Number.isFinite(lewat) || lewat >= s.intervalJam;
}

function folder() {
  const dir = path.join(DATA_DIR, 'backups');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function daftar() {
  try {
    const dir = folder();
    return fs.readdirSync(dir).filter(f => /^backup-.*\.sqlite$/.test(f))
      .map(f => {
        const st = fs.statSync(path.join(dir, f));
        return { nama: f, ukuran: st.size, waktu: st.mtime.toISOString() };
      })
      .sort((a, b) => (a.waktu < b.waktu ? 1 : -1));
  } catch (err) {
    return [];
  }
}

/** Ambil snapshot sekarang (async, memakai better-sqlite3 db.backup). */
async function snapshot(label = 'manual', actor = 'sistem') {
  try {
    const dir = folder();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const nama = `backup-${stamp}-${String(label).replace(/[^\w-]/g, '')}.sqlite`;
    const tujuan = path.join(dir, nama);
    await db.backup(tujuan);
    const ukuran = fs.existsSync(tujuan) ? fs.statSync(tujuan).size : 0;
    // Simpan maksimal `backup.maks` snapshot.
    for (const f of daftar().slice(maks())) {
      try { fs.unlinkSync(path.join(dir, f.nama)); } catch (e) { /* diabaikan */ }
    }
    const pesan = `Snapshot ${nama} (${Math.round(ukuran / 1024)} KB) oleh ${actor}.`;
    setSetting('isolir.last_backup', nowISO());
    setSetting('isolir.last_backup_pesan', pesan);
    setSetting('backup.terakhir', nowISO());
    setSetting('backup.pesan', pesan);
    require('./util').logIntegrasi('backup', 'snapshot database', 'ok', pesan, nama, 0);
    /* Notifikasi Telegram (bukan pengiriman file database): ringkasan hasil backup. */
    let telegram = null;
    if (String(getSetting('backup.telegram', '1')) === '1') {
      try {
        const tg = require('../integrations/telegram');
        const namaApp = getSetting('situs.nama', 'BillingNet');
        telegram = await tg.send(
          `<b>Backup aplikasi selesai</b>\n${namaApp}\n`
          + `File: <code>${nama}</code>\nUkuran: ${Math.round(ukuran / 1024)} KB\n`
          + `Oleh: ${actor}\nWaktu: ${waktu.teksLengkap()}\n`
          + 'File tersimpan di folder <code>data/backups</code> pada server aplikasi.'
        );
      } catch (err) { telegram = { ok: false, message: err.message }; }
    }
    return { ok: true, nama, ukuran, message: pesan, telegram };
  } catch (err) {
    const pesan = 'Backup gagal: ' + err.message;
    setSetting('isolir.last_backup_pesan', pesan);
    require('./util').logIntegrasi('backup', 'snapshot database', 'gagal', err.message, '', 0);
    return { ok: false, message: pesan };
  }
}

/** Ringkasan untuk halaman Pengaturan → Backup. */
function ringkas() {
  const s = setelan();
  const semua = daftar();
  return {
    ...s,
    jumlah: semua.length,
    totalByte: semua.reduce((n, f) => n + (Number(f.ukuran) || 0), 0),
    terbaru: semua[0] || null,
    daftar: semua
  };
}

/**
 * Backup otomatis: dipanggil penjadwal. Melakukan snapshot HANYA bila fitur
 * aktif dan intervalnya sudah terlewati (tidak membanjiri disk).
 */
async function autoJalan() {
  const s = setelan();
  if (!s.aktif) return { ok: true, dilewati: true, message: 'Backup otomatis nonaktif.' };
  if (!jatuhTempo(s)) return { ok: true, dilewati: true, message: `Belum waktunya (interval ${s.intervalJam} jam).` };
  const out = await snapshot('otomatis', 'penjadwal');
  return out;
}

module.exports = { snapshot, daftar, folder, setelan, jatuhTempo, ringkas, autoJalan, maks };

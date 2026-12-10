'use strict';

/**
 * Koneksi + skema + seed master data BillingNet.
 * Semua DDL dijalankan dalam SATU transaksi agar tidak fsync per statement.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.BC_DATA_DIR
  ? path.resolve(process.env.BC_DATA_DIR)
  : path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'billingnet.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

/* ------------------------------------------------------------------ utils */

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  try {
    const [salt, hash] = String(stored || '').split(':');
    if (!salt || !hash) return false;
    const test = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(test, 'hex'));
  } catch (err) {
    return false;
  }
}

function nowISO() { return new Date().toISOString(); }

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value == null ? '' : String(value));
}

function allSettings() {
  const out = {};
  for (const row of db.prepare('SELECT key, value FROM settings').all()) out[row.key] = row.value;
  return out;
}

/** Nomor dokumen berurutan: INV/2025/000123 */
function nextDoc(kind, table, column) {
  const year = new Date().getFullYear();
  const prefix = `${kind}/${year}/`;
  const row = db.prepare(`SELECT ${column} AS n FROM ${table} WHERE ${column} LIKE ? ORDER BY id DESC LIMIT 1`).get(prefix + '%');
  let seq = 1;
  if (row && row.n) {
    const last = parseInt(String(row.n).split('/').pop(), 10);
    if (!Number.isNaN(last)) seq = last + 1;
  }
  return prefix + String(seq).padStart(6, '0');
}

function logAktivitas(user, aksi, entitas, entitasId, detail, ip) {
  try {
    db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, entitas_id, detail, ip, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      user ? user.id : null, user ? user.nama : 'sistem', aksi, entitas || '', entitasId == null ? null : String(entitasId),
      detail == null ? '' : String(detail).slice(0, 2000), ip || '', nowISO());
  } catch (err) { /* logging tidak boleh mematikan request */ }
}

/* ----------------------------------------------------------------- schema */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  email TEXT DEFAULT '',
  telepon TEXT DEFAULT '',
  jabatan TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  gaji_pokok INTEGER NOT NULL DEFAULT 0,
  fee_tipe TEXT NOT NULL DEFAULT 'persen',
  fee_nilai REAL NOT NULL DEFAULT 0,
  punya_akun INTEGER NOT NULL DEFAULT 1,
  nik TEXT DEFAULT '',
  jenis_kelamin TEXT DEFAULT '',
  tempat_lahir TEXT DEFAULT '',
  tanggal_lahir TEXT DEFAULT '',
  alamat TEXT DEFAULT '',
  pendidikan TEXT DEFAULT '',
  departemen TEXT DEFAULT '',
  status_karyawan TEXT NOT NULL DEFAULT 'tetap',
  tanggal_masuk TEXT DEFAULT '',
  tanggal_keluar TEXT DEFAULT '',
  tunjangan_jabatan INTEGER NOT NULL DEFAULT 0,
  tunjangan_transport INTEGER NOT NULL DEFAULT 0,
  tunjangan_lain INTEGER NOT NULL DEFAULT 0,
  potongan_bpjs INTEGER NOT NULL DEFAULT 0,
  potongan_lain INTEGER NOT NULL DEFAULT 0,
  bank TEXT DEFAULT '',
  rekening TEXT DEFAULT '',
  npwp TEXT DEFAULT '',
  deskripsi_kerja TEXT DEFAULT '',
  catatan_karyawan TEXT DEFAULT '',
  pelanggan_id INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  csrf TEXT NOT NULL,
  expires INTEGER NOT NULL,
  ip TEXT DEFAULT '',
  user_agent TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS log_aktivitas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  user_nama TEXT DEFAULT '',
  aksi TEXT DEFAULT '',
  entitas TEXT DEFAULT '',
  entitas_id TEXT,
  detail TEXT DEFAULT '',
  ip TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catatan_perubahan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entitas TEXT NOT NULL,
  entitas_id TEXT,
  aksi TEXT NOT NULL,
  sebelum TEXT DEFAULT '',
  sesudah TEXT DEFAULT '',
  user_nama TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

/* ---------------------------------------------------------- master data */
CREATE TABLE IF NOT EXISTS paket (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  kode TEXT DEFAULT '',
  kecepatan_down INTEGER NOT NULL DEFAULT 0,
  kecepatan_up INTEGER NOT NULL DEFAULT 0,
  harga INTEGER NOT NULL DEFAULT 0,
  pajak_persen REAL NOT NULL DEFAULT 0,
  aktif INTEGER NOT NULL DEFAULT 1,
  urutan INTEGER NOT NULL DEFAULT 0,
  profil_router TEXT DEFAULT '',
  keterangan TEXT DEFAULT ''
);

/* Promo harga: satu baris = satu program promo untuk satu paket layanan.
   Contoh: “Promo 3 Bulan”, paket 154.000, harga promo 104.000 selama 3 bulan,
   lalu otomatis kembali ke harga normal paket. */
CREATE TABLE IF NOT EXISTS promo (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  paket_id INTEGER,
  durasi_bulan INTEGER NOT NULL DEFAULT 1,
  harga_promo INTEGER NOT NULL DEFAULT 0,
  /* Jenis promo:
       'diskon'  = harga per BULAN dipotong selama masa promo (perilaku awal),
       'tahunan' = paket 12 bulan BAYAR LANGSUNG (total manual, semua bulan lunas),
       'bulanan' = paket N bulan BAYAR LANGSUNG (total manual, semua bulan lunas).
     Untuk jenis bayar langsung, harga_total = total yang dibayar sekali;
     harga_promo diisi otomatis = harga_total / durasi (nilai per bulan).
     JANGAN menulis backtick di komentar dalam template literal SCHEMA ini. */
  jenis TEXT NOT NULL DEFAULT 'diskon',
  harga_total INTEGER NOT NULL DEFAULT 0,
  keterangan TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT
);

/* Penerapan promo ke satu layanan (pelanggan). Masa promo dihitung dari tanggal
   mulai yang diisi admin: periode_mulai = YYYY-MM(mulai),
   periode_selesai = periode_mulai + (durasi_bulan - 1). */
CREATE TABLE IF NOT EXISTS promo_langganan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  promo_id INTEGER NOT NULL,
  layanan_id INTEGER NOT NULL,
  pelanggan_id INTEGER,
  mulai TEXT NOT NULL,
  periode_mulai TEXT NOT NULL,
  periode_selesai TEXT NOT NULL,
  harga_normal INTEGER NOT NULL DEFAULT 0,
  harga_promo INTEGER NOT NULL DEFAULT 0,
  /* 'diskon' | 'tahunan' | 'bulanan' — disalin dari program saat diterapkan. */
  jenis TEXT NOT NULL DEFAULT 'diskon',
  harga_total INTEGER NOT NULL DEFAULT 0,
  jumlah_tagihan INTEGER NOT NULL DEFAULT 0,
  total_dibayar INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'aktif',
  user_nama TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_promolan_layanan ON promo_langganan(layanan_id);
CREATE INDEX IF NOT EXISTS idx_promolan_promo ON promo_langganan(promo_id);

CREATE TABLE IF NOT EXISTS area (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode_area TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  alamat TEXT DEFAULT '',
  koordinat TEXT DEFAULT '',
  operator TEXT DEFAULT '',
  publik INTEGER NOT NULL DEFAULT 1,
  odc_total INTEGER NOT NULL DEFAULT 0,
  odp_total INTEGER NOT NULL DEFAULT 0,
  aktif INTEGER NOT NULL DEFAULT 1,
  keterangan TEXT DEFAULT ''
);

/* Master operator / petugas lapangan. Operator bisa ditetapkan ke banyak
   area lewat tabel area_operator; kolom area.operator_id menyimpan operator utama. */
CREATE TABLE IF NOT EXISTS operator (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  jabatan TEXT DEFAULT '',
  telepon TEXT DEFAULT '',
  email TEXT DEFAULT '',
  wilayah TEXT DEFAULT '',
  catatan TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS area_operator (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  area_id INTEGER NOT NULL,
  operator_id INTEGER NOT NULL,
  peran TEXT DEFAULT 'operator',
  created_at TEXT NOT NULL,
  UNIQUE(area_id, operator_id)
);
CREATE INDEX IF NOT EXISTS idx_areaop_area ON area_operator(area_id);

/* FIDER = jalur kabel feeder dari OLT menuju ODC. Satu fider punya sejumlah port
   dan terhubung ke cakupan area (area_id) + OLT induk (olt_id). */
CREATE TABLE IF NOT EXISTS fider (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT DEFAULT '',
  nama TEXT NOT NULL,
  olt_id INTEGER,
  area_id INTEGER,
  jumlah_port INTEGER NOT NULL DEFAULT 0,
  arah TEXT DEFAULT '',
  koordinat TEXT DEFAULT '',
  keterangan TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS odc (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  area_id INTEGER,
  kode TEXT NOT NULL,
  nama TEXT NOT NULL,
  koordinat TEXT DEFAULT '',
  port_total INTEGER NOT NULL DEFAULT 0,
  fider_id INTEGER,
  port_fider INTEGER,
  keterangan TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS odp (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  odc_id INTEGER,
  area_id INTEGER,
  kode TEXT NOT NULL,
  nama TEXT NOT NULL,
  koordinat TEXT DEFAULT '',
  kapasitas INTEGER NOT NULL DEFAULT 8,
  port_total INTEGER NOT NULL DEFAULT 8,
  terpakai INTEGER NOT NULL DEFAULT 0,
  keterangan TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS status_pelanggan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  warna TEXT DEFAULT 'slate',
  keterangan TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS jenis_pelanggan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS jenis_identitas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS media_koneksi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS rekening_bank (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama_bank TEXT NOT NULL,
  nomor TEXT DEFAULT '',
  atas_nama TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  kode_vendor TEXT DEFAULT '',
  vendor TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS metode_pembayaran (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  kode TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  keterangan TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS mitra (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT DEFAULT '',
  nama TEXT NOT NULL,
  telepon TEXT DEFAULT '',
  alamat TEXT DEFAULT '',
  fee_tipe TEXT NOT NULL DEFAULT 'persen',
  fee_nilai REAL NOT NULL DEFAULT 0,
  aktif INTEGER NOT NULL DEFAULT 1,
  catatan TEXT DEFAULT ''
);

/* -------------------------------------------------------------- jaringan */
CREATE TABLE IF NOT EXISTS mikrotik (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 8728,
  api_port INTEGER NOT NULL DEFAULT 443,
  username TEXT DEFAULT 'admin',
  password TEXT DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'api',
  integrasi TEXT NOT NULL DEFAULT 'router',
  hotspot INTEGER NOT NULL DEFAULT 0,
  lokasi TEXT DEFAULT '',
  area_id INTEGER,
  aktif INTEGER NOT NULL DEFAULT 1,
  cache_aktif INTEGER NOT NULL DEFAULT 1,
  cache_sync_user INTEGER NOT NULL DEFAULT 1,
  cache_monitor INTEGER NOT NULL DEFAULT 1,
  cache_secret INTEGER NOT NULL DEFAULT 1,
  cache_profile INTEGER NOT NULL DEFAULT 1,
  cache_active INTEGER NOT NULL DEFAULT 1,
  ttl_secret INTEGER NOT NULL DEFAULT 300,
  ttl_profile INTEGER NOT NULL DEFAULT 1800,
  ttl_active INTEGER NOT NULL DEFAULT 60,
  status TEXT DEFAULT 'belum-dicek',
  latency_ms INTEGER,
  versi TEXT DEFAULT '',
  uptime TEXT DEFAULT '',
  checked_at TEXT,
  catatan TEXT DEFAULT '',
  tunnel_tipe TEXT NOT NULL DEFAULT 'none',
  tunnel_catatan TEXT DEFAULT '',
  sni_host TEXT DEFAULT '',
  timeout_ms INTEGER NOT NULL DEFAULT 9000
);

CREATE TABLE IF NOT EXISTS olt (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 23,
  username TEXT DEFAULT '',
  password TEXT DEFAULT '',
  vendor TEXT NOT NULL DEFAULT 'zte',
  vendor_lain TEXT DEFAULT '',
  tipe_olt TEXT NOT NULL DEFAULT 'gpon',
  jumlah_pon INTEGER NOT NULL DEFAULT 0,
  arah_jalur_fider TEXT DEFAULT '',
  lokasi TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  status TEXT DEFAULT 'belum-dicek',
  checked_at TEXT,
  catatan TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS acs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  url TEXT DEFAULT '',
  username TEXT DEFAULT '',
  password TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 0,
  catatan TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS perangkat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  tipe TEXT NOT NULL DEFAULT 'odp',
  serial TEXT DEFAULT '',
  pelanggan_id INTEGER,
  odp_id INTEGER,
  mikrotik_id INTEGER,
  koordinat TEXT DEFAULT '',
  status TEXT DEFAULT 'aktif',
  catatan TEXT DEFAULT ''
);

/* ------------------------------------------------------------- pelanggan */
CREATE TABLE IF NOT EXISTS pelanggan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  nomor_identitas TEXT DEFAULT '',
  jenis_identitas_id INTEGER,
  jenis_pelanggan_id INTEGER,
  status_id INTEGER,
  telepon TEXT DEFAULT '',
  email TEXT DEFAULT '',
  alamat TEXT DEFAULT '',
  area_id INTEGER,
  odp_id INTEGER,
  koordinat TEXT DEFAULT '',
  media_koneksi_id INTEGER,
  mitra_id INTEGER,
  sales_id INTEGER,
  tanggal_daftar TEXT NOT NULL,
  tanggal_lahir TEXT DEFAULT '',
  biaya_awal INTEGER NOT NULL DEFAULT 0,
  biaya_awal_ket TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  catatan TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS pendaftar (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  nomor_identitas TEXT DEFAULT '',
  jenis_identitas_id INTEGER,
  telepon TEXT DEFAULT '',
  email TEXT DEFAULT '',
  alamat TEXT DEFAULT '',
  paket_id INTEGER,
  area_id INTEGER,
  koordinat TEXT DEFAULT '',
  catatan TEXT DEFAULT '',
  sumber TEXT DEFAULT 'web',
  status TEXT NOT NULL DEFAULT 'baru',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS layanan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  pelanggan_id INTEGER NOT NULL,
  paket_id INTEGER,
  area_id INTEGER,
  odp_id INTEGER,
  odc_id INTEGER,
  item_ont_id INTEGER,
  alamat TEXT DEFAULT '',
  koordinat TEXT DEFAULT '',
  tarif INTEGER NOT NULL DEFAULT 0,
  diskon INTEGER NOT NULL DEFAULT 0,
  tanggal_aktif TEXT NOT NULL,
  jatuh_tempo INTEGER NOT NULL DEFAULT 10,
  status TEXT NOT NULL DEFAULT 'aktif',
  pppoe_user TEXT DEFAULT '',
  pppoe_pass TEXT DEFAULT '',
  mikrotik_id INTEGER,
  olt_id INTEGER,
  kode_unik INTEGER NOT NULL DEFAULT 0,
  kode_unik_aktif INTEGER NOT NULL DEFAULT 1,
  kode_unik_manual INTEGER NOT NULL DEFAULT 0,
  profile_router TEXT NOT NULL DEFAULT 'default',
  profil_label TEXT DEFAULT '',
  nama_hub TEXT DEFAULT '',
  port_hub TEXT DEFAULT '',
  mode_user TEXT NOT NULL DEFAULT 'pppoe',
  tipe_ip TEXT NOT NULL DEFAULT 'dhcp',
  local_address TEXT DEFAULT '',
  remote_address TEXT DEFAULT '',
  mac_address TEXT DEFAULT '',
  billing_tipe TEXT NOT NULL DEFAULT 'pascabayar',
  bulan_jatuh_tempo TEXT NOT NULL DEFAULT 'sesuai-periode',
  penyesuaian_jatuh_tempo TEXT NOT NULL DEFAULT 'tetap',
  ppn INTEGER NOT NULL DEFAULT 0,
  kirim_tagihan INTEGER NOT NULL DEFAULT 1,
  buat_tagihan_saat_simpan INTEGER NOT NULL DEFAULT 0,
  catatan_item TEXT DEFAULT '',
  auto_isolir INTEGER NOT NULL DEFAULT 0,
  maks_hari_isolir INTEGER NOT NULL DEFAULT 0,
  isolir_tanggal INTEGER NOT NULL DEFAULT 0,
  /* Bulan PERTAMA jadwal isolir berlaku ('YYYY-MM'). Untuk pelanggan baru diisi
     bulan berikutnya dari tanggal pasang (kecuali “Buat Tagihan Saat Simpan”
     dicentang) supaya pelanggan mendapat satu bulan penuh dulu — mis. pasang
     16 Nov dengan Tanggal Isolir 16 → isolir pertama 16 Des. */
  isolir_mulai TEXT DEFAULT '',
  aksi_isolir TEXT NOT NULL DEFAULT 'change-profile',
  secret_diisolir INTEGER NOT NULL DEFAULT 0,
  acs_id INTEGER,
  device_id TEXT DEFAULT '',
  serial_number TEXT DEFAULT '',
  olt_port TEXT DEFAULT '',
  port_odp INTEGER,
  ip_statis TEXT DEFAULT '',
  sinkron_status TEXT NOT NULL DEFAULT 'belum',
  sinkron_at TEXT,
  sinkron_pesan TEXT DEFAULT '',
  koneksi_status TEXT NOT NULL DEFAULT 'belum',
  offline_sejak TEXT DEFAULT '',
  koneksi_at TEXT,
  koneksi_pesan TEXT DEFAULT '',
  catatan TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS pemakaian (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  layanan_id INTEGER NOT NULL,
  periode TEXT NOT NULL,
  pakai_gb REAL NOT NULL DEFAULT 0,
  quota_gb REAL NOT NULL DEFAULT 0,
  uptime_jam REAL NOT NULL DEFAULT 0,
  sumber TEXT DEFAULT 'mikrotik',
  diambil_at TEXT NOT NULL,
  UNIQUE(layanan_id, periode)
);

/* --------------------------------------------------------------- billing */
CREATE TABLE IF NOT EXISTS tagihan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nomor TEXT NOT NULL UNIQUE,
  pelanggan_id INTEGER NOT NULL,
  layanan_id INTEGER NOT NULL,
  periode TEXT NOT NULL,
  jumlah INTEGER NOT NULL DEFAULT 0,
  pajak INTEGER NOT NULL DEFAULT 0,
  biaya_admin INTEGER NOT NULL DEFAULT 0,
  diskon INTEGER NOT NULL DEFAULT 0,
  denda INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  dibayar INTEGER NOT NULL DEFAULT 0,
  jatuh_tempo TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'belum',
  metode_id INTEGER,
  pg_provider TEXT DEFAULT '',
  pg_ref TEXT DEFAULT '',
  pg_meta TEXT DEFAULT '',
  paid_at TEXT,
  catatan TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(layanan_id, periode)
);

CREATE TABLE IF NOT EXISTS pembayaran (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tagihan_id INTEGER,
  pelanggan_id INTEGER,
  tanggal TEXT NOT NULL,
  jumlah INTEGER NOT NULL DEFAULT 0,
  metode_id INTEGER,
  referensi TEXT DEFAULT '',
  provider TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'lunas',
  catatan TEXT DEFAULT '',
  bukti TEXT DEFAULT '',
  bukti_nama TEXT DEFAULT '',
  user_nama TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

/* Fee sales per invoice (dipakai Laporan Fee & Penjualan).
   Satu baris = satu invoice yang fee-nya sudah diterapkan; periode = periode
   tagihan sehingga "Terapkan Ulang Yang Fee" bisa mengganti isi satu periode. */
CREATE TABLE IF NOT EXISTS fee_sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tagihan_id INTEGER NOT NULL UNIQUE,
  layanan_id INTEGER,
  pelanggan_id INTEGER,
  sales_id INTEGER,
  mitra_id INTEGER,
  periode TEXT NOT NULL,
  dasar INTEGER NOT NULL DEFAULT 0,
  fee_tipe TEXT NOT NULL DEFAULT 'persen',
  fee_nilai REAL NOT NULL DEFAULT 0,
  fee_total INTEGER NOT NULL DEFAULT 0,
  status_bayar TEXT NOT NULL DEFAULT 'belum',
  status TEXT NOT NULL DEFAULT 'tertunda',
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_fee_periode ON fee_sales(periode);
CREATE INDEX IF NOT EXISTS idx_fee_sales ON fee_sales(sales_id);

/* Master SALES (data sales untuk penjualan & fee).
   Fee bisa persen atau nominal manual per sales. */
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT DEFAULT '',
  nama TEXT NOT NULL,
  telepon TEXT DEFAULT '',
  email TEXT DEFAULT '',
  alamat TEXT DEFAULT '',
  fee_tipe TEXT NOT NULL DEFAULT 'nominal',
  fee_nilai REAL NOT NULL DEFAULT 0,
  aktif INTEGER NOT NULL DEFAULT 1,
  catatan TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

/* Eksekusi pembayaran fee per sales/mitra per periode (sudah dibayar / belum). */
CREATE TABLE IF NOT EXISTS fee_pembayaran (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  periode TEXT NOT NULL,
  pihak_key TEXT NOT NULL,
  sales_id INTEGER,
  mitra_id INTEGER,
  nama TEXT DEFAULT '',
  nominal INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'dibayar',
  tanggal TEXT NOT NULL,
  user_nama TEXT DEFAULT '',
  catatan TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(periode, pihak_key)
);

CREATE TABLE IF NOT EXISTS keuangan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tanggal TEXT NOT NULL,
  jenis TEXT NOT NULL DEFAULT 'masuk',
  kategori TEXT DEFAULT 'operasional',
  sumber TEXT DEFAULT 'manual',
  keterangan TEXT DEFAULT '',
  nominal INTEGER NOT NULL DEFAULT 0,
  ref_tipe TEXT DEFAULT '',
  ref_id INTEGER,
  user_nama TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mutasi_bank (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_id INTEGER,
  tanggal TEXT NOT NULL,
  tipe TEXT NOT NULL DEFAULT 'masuk',
  jumlah INTEGER NOT NULL DEFAULT 0,
  keterangan TEXT DEFAULT '',
  referensi TEXT DEFAULT '',
  tagihan_id INTEGER,
  sumber TEXT DEFAULT 'manual',
  terrekonsiliasi INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

/* Integrasi vendor mutasi rekening (Moota / webhook bank generik).
   Satu baris = satu integrasi; webhook_key dipakai pada URL webhook. */
CREATE TABLE IF NOT EXISTS integrasi_mutasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor TEXT NOT NULL DEFAULT 'moota',
  nama TEXT NOT NULL DEFAULT 'Moota',
  base_url TEXT DEFAULT '',
  token TEXT DEFAULT '',
  webhook_secret TEXT DEFAULT '',
  webhook_key TEXT NOT NULL DEFAULT '',
  status INTEGER NOT NULL DEFAULT 1,
  kirim_wa INTEGER NOT NULL DEFAULT 0,
  no_wa TEXT DEFAULT '',
  auto_status INTEGER NOT NULL DEFAULT 1,
  batasi_ip INTEGER NOT NULL DEFAULT 0,
  whitelist_ip TEXT DEFAULT '',
  text_masuk TEXT DEFAULT '',
  text_keluar TEXT DEFAULT '',
  terakhir_at TEXT,
  terakhir_pesan TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

/* ------------------------------------------------------------- ticketing */
CREATE TABLE IF NOT EXISTS tiket (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nomor TEXT NOT NULL UNIQUE,
  pelanggan_id INTEGER,
  layanan_id INTEGER,
  kategori TEXT DEFAULT 'gangguan',
  sumber TEXT NOT NULL DEFAULT 'admin',
  judul TEXT NOT NULL,
  deskripsi TEXT DEFAULT '',
  prioritas TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'baru',
  assigned_to INTEGER,
  sla_jam INTEGER NOT NULL DEFAULT 24,
  wa_grup_at TEXT,
  wa_grup_status TEXT DEFAULT '',
  wa_grup_pesan TEXT DEFAULT '',
  /* Notifikasi WhatsApp ke PELANGGAN yang dikirim MANUAL dari dashboard
     Monitoring Tiket Pasang Baru (tombol “Kirim ke pelanggan” / “Jangan kirim”). */
  wa_pelanggan_at TEXT,
  wa_pelanggan_status TEXT DEFAULT '',
  wa_pelanggan_pesan TEXT DEFAULT '',
  wa_pelanggan_by TEXT DEFAULT '',
  kendala TEXT DEFAULT '',
  metode_bayar TEXT DEFAULT '',
  password TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS tiket_komentar (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tiket_id INTEGER NOT NULL,
  user_nama TEXT DEFAULT '',
  isi TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tiket_id INTEGER NOT NULL,
  teknisi_id INTEGER,
  jadwal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'dijadwalkan',
  catatan TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  selesai_at TEXT
);

/* ------------------------------------------------- penjualan, fee, stok */
CREATE TABLE IF NOT EXISTS penjualan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nomor TEXT NOT NULL UNIQUE,
  tanggal TEXT NOT NULL,
  mitra_id INTEGER,
  pelanggan_id INTEGER,
  layanan_id INTEGER,
  jenis TEXT DEFAULT 'pemasangan',
  penjual_id INTEGER,
  nilai INTEGER NOT NULL DEFAULT 0,
  fee_tipe TEXT NOT NULL DEFAULT 'persen',
  fee_nilai REAL NOT NULL DEFAULT 0,
  fee_total INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'belum',
  sinkron INTEGER NOT NULL DEFAULT 0,
  catatan TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kategori_barang (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS brand (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS model_barang (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_id INTEGER,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS satuan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gudang (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT DEFAULT '',
  nama TEXT NOT NULL,
  lokasi TEXT DEFAULT '',
  keterangan TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS inventaris_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  kategori_id INTEGER,
  brand_id INTEGER,
  model_id INTEGER,
  satuan_id INTEGER,
  gudang_id INTEGER,
  serial TEXT DEFAULT '',
  stok_awal REAL NOT NULL DEFAULT 0,
  stok REAL NOT NULL DEFAULT 0,
  stok_min REAL NOT NULL DEFAULT 0,
  hpp INTEGER NOT NULL DEFAULT 0,
  harga_jual INTEGER NOT NULL DEFAULT 0,
  lokasi TEXT DEFAULT '',
  tracking TEXT NOT NULL DEFAULT 'quantity',
  is_ont INTEGER NOT NULL DEFAULT 0,
  status_pakai TEXT NOT NULL DEFAULT 'tersedia',
  layanan_id INTEGER,
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

/* Satu baris = satu unit fisik ber-serial (aset).
   Stok barang induk (inventaris_item.stok) = jumlah unit yang masih tersedia. */
CREATE TABLE IF NOT EXISTS inventaris_serial (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL,
  serial TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'tersedia',
  layanan_id INTEGER,
  pelanggan_id INTEGER,
  gudang_id INTEGER,
  tanggal_masuk TEXT DEFAULT '',
  tanggal_pakai TEXT DEFAULT '',
  keterangan TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_serial_item ON inventaris_serial(item_id);
CREATE INDEX IF NOT EXISTS idx_serial_layanan ON inventaris_serial(layanan_id);

CREATE TABLE IF NOT EXISTS stok_mutasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL,
  tanggal TEXT NOT NULL,
  tipe TEXT NOT NULL,
  jumlah REAL NOT NULL DEFAULT 0,
  gudang_id INTEGER,
  ref TEXT DEFAULT '',
  keterangan TEXT DEFAULT '',
  user_nama TEXT DEFAULT '',
  petugas TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

/* ---------------------------------------------------------------------------
   MASTER LANJUTAN — daftar pilihan yang dulu di-hardcode di dalam kode menu
   (kategori kas, topik lapor gangguan, alasan hapus pelanggan, departemen).
   Semuanya dikelola dari Master Data: bisa tambah / ubah / hapus.
   --------------------------------------------------------------------------- */

/* Kategori Kas & Transaksi (Keuangan). Kolom jenis = masuk | keluar. */
CREATE TABLE IF NOT EXISTS kategori_keuangan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  jenis TEXT NOT NULL DEFAULT 'masuk',
  aktif INTEGER NOT NULL DEFAULT 1,
  urutan INTEGER NOT NULL DEFAULT 0,
  keterangan TEXT DEFAULT ''
);

/* Topik / kategori laporan gangguan pada form publik lapor. */
CREATE TABLE IF NOT EXISTS topik_lapor (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  aktif INTEGER NOT NULL DEFAULT 1,
  urutan INTEGER NOT NULL DEFAULT 0,
  keterangan TEXT DEFAULT ''
);

/* Alasan hapus pelanggan (dialog Hapus customer). */
CREATE TABLE IF NOT EXISTS alasan_hapus_pelanggan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  aktif INTEGER NOT NULL DEFAULT 1,
  urutan INTEGER NOT NULL DEFAULT 0
);

/* Departemen / unit kerja karyawan (dipakai form Data Karyawan). */
CREATE TABLE IF NOT EXISTS departemen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT ''
);

/* Jabatan karyawan (dipakai form Data Karyawan & Data Pengguna). */
CREATE TABLE IF NOT EXISTS jabatan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT ''
);

/* Tipe mutasi stok MANUAL (master data): nama tipe + arahnya (masuk/keluar).
   Dipakai sebagai pilihan "Tipe" saat membuat transaksi stok di
   Master Data → Mutasi Stok. Bisa ditambah/ubah/hapus admin. */
CREATE TABLE IF NOT EXISTS tipe_mutasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL,
  nama TEXT NOT NULL,
  arah TEXT NOT NULL DEFAULT 'masuk',
  aktif INTEGER NOT NULL DEFAULT 1,
  keterangan TEXT DEFAULT '',
  created_at TEXT
);

/* Transaksi stok (header) + item transaksi (baris).
   Satu transaksi = satu dokumen (nomor TRX/...) berisi banyak barang.
   Saat disimpan, setiap baris diterapkan ke inventaris_item.stok dan dicatat
   di stok_mutasi (kolom transaksi_id) supaya kartu stok & laporan tetap satu jalur. */
CREATE TABLE IF NOT EXISTS stok_transaksi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nomor TEXT NOT NULL UNIQUE,
  tanggal TEXT NOT NULL,
  tipe_id INTEGER,
  tipe_nama TEXT DEFAULT '',
  arah TEXT NOT NULL DEFAULT 'masuk',
  gudang_id INTEGER,
  ref TEXT DEFAULT '',
  keterangan TEXT DEFAULT '',
  petugas TEXT DEFAULT '',
  user_nama TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_stok_trx_tanggal ON stok_transaksi(tanggal);

CREATE TABLE IF NOT EXISTS stok_transaksi_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaksi_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  jumlah REAL NOT NULL DEFAULT 0,
  keterangan TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_stok_trx_item ON stok_transaksi_item(transaksi_id);

CREATE TABLE IF NOT EXISTS pickup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pelanggan_id INTEGER,
  item_id INTEGER,
  jumlah REAL NOT NULL DEFAULT 1,
  tanggal TEXT NOT NULL,
  teknisi_id INTEGER,
  status TEXT NOT NULL DEFAULT 'diminta',
  catatan TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

/* ---------------------------------------- akun portal & riwayat pelanggan */

/* Akun login portal pelanggan. Satu akun boleh dilepas dari pelanggan
   (pelanggan_id NULL) saat pelanggan dihapus — barisnya TETAP disimpan
   dalam status nonaktif sebagai riwayat, bukan dihapus. */
CREATE TABLE IF NOT EXISTS pelanggan_akun (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pelanggan_id INTEGER,
  username TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL DEFAULT '',
  nama TEXT DEFAULT '',
  telepon TEXT DEFAULT '',
  email TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  terakhir_login TEXT,
  catatan TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pakun_pelanggan ON pelanggan_akun(pelanggan_id);

CREATE TABLE IF NOT EXISTS portal_sesi (
  id TEXT PRIMARY KEY,
  akun_id INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  ip TEXT DEFAULT '',
  jenis TEXT NOT NULL DEFAULT 'akun',
  created_at TEXT NOT NULL
);

/* Kode OTP portal pelanggan (lupa password / reset password).
   Satu baris = satu permintaan kode; kolom token dipakai pada URL halaman reset,
   kode_hash = sha256(kode|token) supaya kode asli tidak tersimpan di DB. */
CREATE TABLE IF NOT EXISTS portal_otp (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  akun_id INTEGER NOT NULL,
  jenis TEXT NOT NULL DEFAULT 'akun',
  token TEXT NOT NULL,
  kode_hash TEXT NOT NULL,
  kanal TEXT DEFAULT '',
  tujuan TEXT DEFAULT '',
  wa_nomor TEXT DEFAULT '',
  email TEXT DEFAULT '',
  percobaan INTEGER NOT NULL DEFAULT 0,
  terpakai INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL,
  ip TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_portal_otp_token ON portal_otp(token);
CREATE INDEX IF NOT EXISTS idx_portal_otp_akun ON portal_otp(akun_id);

/* Kode OTP panel admin (lupa password panel: /lupa & /reset).
   Sama seperti portal_otp: kode disimpan sebagai hash, token untuk URL reset. */
CREATE TABLE IF NOT EXISTS otp_admin (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token TEXT NOT NULL,
  kode_hash TEXT NOT NULL,
  kanal TEXT DEFAULT '',
  tujuan TEXT DEFAULT '',
  wa_nomor TEXT DEFAULT '',
  email TEXT DEFAULT '',
  percobaan INTEGER NOT NULL DEFAULT 0,
  terpakai INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL,
  ip TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_otp_admin_token ON otp_admin(token);

/* Payment gateway sebagai DAFTAR (bukan satu setelan per vendor).
   Satu baris = satu gateway yang bisa dipakai; kolomnya mengikuti formulir
   “Edit Payment Gateway” di aplikasi referensi: mode, API key, biaya admin,
   expired, status, callback URL, keterangan, dan tipe penggunaan. */
CREATE TABLE IF NOT EXISTS payment_gateway (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor TEXT NOT NULL DEFAULT 'xendit',
  bank TEXT DEFAULT '',
  merchant_code TEXT DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'production',
  api_key TEXT DEFAULT '',
  private_key TEXT DEFAULT '',
  callback_token TEXT DEFAULT '',
  callback_url TEXT DEFAULT '',
  biaya_admin INTEGER NOT NULL DEFAULT 0,
  expired_jam INTEGER NOT NULL DEFAULT 24,
  status INTEGER NOT NULL DEFAULT 1,
  keterangan TEXT DEFAULT '',
  tipe TEXT NOT NULL DEFAULT 'tagihan',
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_otp_admin_user ON otp_admin(user_id);

/* Riwayat pemasangan / pergantian modem (ONT) per pelanggan.
   Sumber kebenaran stok tetap inventaris_serial; tabel ini menyimpan
   jejak kapan serial lama dilepas dan serial baru dipasang. */
CREATE TABLE IF NOT EXISTS modem_riwayat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pelanggan_id INTEGER,
  layanan_id INTEGER,
  serial_lama TEXT DEFAULT '',
  serial_baru TEXT DEFAULT '',
  item_id INTEGER,
  jenis TEXT NOT NULL DEFAULT 'ganti',
  tanggal TEXT NOT NULL,
  alasan TEXT DEFAULT '',
  user_nama TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_modem_pelanggan ON modem_riwayat(pelanggan_id);

/* Riwayat isolir & buka isolir — dipakai angka “Jumlah isolir” pada
   data pelanggan dan halaman daftar isolir per pelanggan. */
CREATE TABLE IF NOT EXISTS isolir_riwayat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pelanggan_id INTEGER,
  layanan_id INTEGER,
  layanan_kode TEXT DEFAULT '',
  jenis TEXT NOT NULL DEFAULT 'isolir',
  tanggal TEXT NOT NULL,
  alasan TEXT DEFAULT '',
  profil TEXT DEFAULT '',
  tunggakan INTEGER NOT NULL DEFAULT 0,
  hasil_router TEXT DEFAULT '',
  user_nama TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_isolir_pelanggan ON isolir_riwayat(pelanggan_id);
CREATE INDEX IF NOT EXISTS idx_isolir_layanan ON isolir_riwayat(layanan_id);

/* -------------------------------------------------------------- HR & ops */
/* ============================ ABSENSI & JADWAL KERJA ============================
   Permintaan pemilik aplikasi: jadwal shift karyawan (pagi/middle/siang/malam),
   absen masuk & pulang dengan GPS + foto, penolakan pulang lebih awal, hitung
   telat, cuti/izin/libur/lembur, laporan & performa, plus pengiriman jadwal
   H-1 ke grup WhatsApp absensi.
   ------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS shift (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  jam_masuk TEXT NOT NULL DEFAULT '08:00',
  jam_pulang TEXT NOT NULL DEFAULT '17:00',
  /* 1 = shift melewati tengah malam (mis. malam 21:00 → 08:00 besoknya). */
  lintas_hari INTEGER NOT NULL DEFAULT 0,
  /* Toleransi keterlambatan (menit) sebelum dihitung TELAT. */
  toleransi_menit INTEGER NOT NULL DEFAULT 0,
  warna TEXT DEFAULT 'sky',
  keterangan TEXT DEFAULT '',
  urutan INTEGER NOT NULL DEFAULT 0,
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS jadwal_kerja (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tanggal TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  shift_id INTEGER NOT NULL,
  catatan TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(tanggal, user_id)
);
CREATE INDEX IF NOT EXISTS idx_jadwal_tanggal ON jadwal_kerja(tanggal);
CREATE INDEX IF NOT EXISTS idx_jadwal_user ON jadwal_kerja(user_id);

/* Hari libur: nasional / cuti bersama / libur perusahaan. Kolom berulang = ulang
   setiap tahun pada bulan-tanggal yang sama (mis. 17 Agustus, 25 Desember). */
CREATE TABLE IF NOT EXISTS hari_libur (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tanggal TEXT NOT NULL,
  nama TEXT NOT NULL,
  jenis TEXT NOT NULL DEFAULT 'nasional',
  berulang INTEGER NOT NULL DEFAULT 0,
  keterangan TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_libur_tanggal ON hari_libur(tanggal);

/* Pengajuan cuti / izin / sakit / lembur. Kolom status = menunggu|disetujui|ditolak.
   Lembur memakai jam_mulai & jam_selesai (tanggal_mulai = tanggal_selesai). */
CREATE TABLE IF NOT EXISTS absensi_izin (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  jenis TEXT NOT NULL DEFAULT 'izin',
  tanggal_mulai TEXT NOT NULL,
  tanggal_selesai TEXT NOT NULL,
  jam_mulai TEXT DEFAULT '',
  jam_selesai TEXT DEFAULT '',
  alasan TEXT DEFAULT '',
  lampiran TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'menunggu',
  oleh TEXT DEFAULT '',
  catatan_admin TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_izin_user ON absensi_izin(user_id, tanggal_mulai);

/* Master Data → Otomatis Kirim: SATU baris = satu aturan pesan otomatis.
   Kolom bawaan menandai aturan yang disediakan aplikasi (tidak boleh dihapus);
   baris TAMBAHAN dibuat admin dan bisa diubah/dihapus. Kolom pemicu = kejadian
   nyata yang dipancarkan aplikasi (lihat lib/wa-otomatis.PEMICU); kolom sasaran
   menentukan penerima pesan. JANGAN memakai backtick di komentar SCHEMA ini. */
CREATE TABLE IF NOT EXISTS wa_otomatis (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  pemicu TEXT NOT NULL DEFAULT 'manual',
  sasaran TEXT NOT NULL DEFAULT 'grup',
  tujuan TEXT DEFAULT 'semua',
  template TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 0,
  keterangan TEXT DEFAULT '',
  urutan INTEGER NOT NULL DEFAULT 900,
  bawaan INTEGER NOT NULL DEFAULT 0,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS absensi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  tanggal TEXT NOT NULL,
  masuk TEXT DEFAULT '',
  keluar TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'hadir',
  catatan TEXT DEFAULT '',
  UNIQUE(user_id, tanggal)
);

CREATE TABLE IF NOT EXISTS penggajian (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  periode TEXT NOT NULL,
  gaji_pokok INTEGER NOT NULL DEFAULT 0,
  tunjangan INTEGER NOT NULL DEFAULT 0,
  potongan INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft',
  paid_at TEXT,
  catatan TEXT DEFAULT '',
  UNIQUE(user_id, periode)
);

CREATE TABLE IF NOT EXISTS notifikasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  judul TEXT NOT NULL,
  isi TEXT DEFAULT '',
  jenis TEXT DEFAULT 'info',
  link TEXT DEFAULT '',
  dibaca INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fcm_token (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  token TEXT NOT NULL UNIQUE,
  platform TEXT DEFAULT 'web',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS log_integrasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  layanan TEXT NOT NULL,
  aksi TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok',
  pesan TEXT DEFAULT '',
  ref TEXT DEFAULT '',
  durasi_ms INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wa_akun (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  nomor TEXT DEFAULT '',
  vendor TEXT NOT NULL DEFAULT 'starsender',
  tujuan TEXT NOT NULL DEFAULT 'semua',
  status INTEGER NOT NULL DEFAULT 1,
  token TEXT DEFAULT '',
  domain_api TEXT DEFAULT 'https://api.starsender.online',
  sender TEXT DEFAULT '',
  keterangan TEXT DEFAULT '',
  webhook_key TEXT DEFAULT '',
  device_token TEXT DEFAULT '',
  widget_status INTEGER NOT NULL DEFAULT 0,
  widget_script_url TEXT DEFAULT '',
  widget_kanal TEXT NOT NULL DEFAULT 'web-app',
  widget_lokasi TEXT NOT NULL DEFAULT 'depan-log',
  koneksi_status TEXT NOT NULL DEFAULT 'belum',
  koneksi_at TEXT,
  koneksi_pesan TEXT DEFAULT '',
  kuota_terkirim INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wa_template (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  isi TEXT NOT NULL,
  aktif INTEGER NOT NULL DEFAULT 1
);

/* Grup WhatsApp tujuan otomatis (maks 5 slot dipakai di UI). */
/* Tujuan grup WhatsApp — sebelumnya pilihan tujuan di-hardcode di kode.
   Sekarang bisa ditambah/diubah/dihapus admin dari Template Pesan WhatsApp. */
/* Topup Wallet pelanggan (via payment gateway). Satu baris = satu permintaan
   topup; saldo pelanggan bertambah setelah pembayaran terverifikasi. */
CREATE TABLE IF NOT EXISTS topup_saldo (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nomor TEXT NOT NULL UNIQUE,
  pelanggan_id INTEGER NOT NULL,
  nominal INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'menunggu',
  provider TEXT DEFAULT '',
  pg_ref TEXT DEFAULT '',
  pg_url TEXT DEFAULT '',
  pg_meta TEXT DEFAULT '',
  paid_at TEXT,
  metode_kode TEXT DEFAULT '',
  bukti TEXT DEFAULT '',
  bukti_nama TEXT DEFAULT '',
  catatan TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

/* Riwayat pergerakan saldo wallet (masuk dari topup, keluar saat dipakai bayar). */
CREATE TABLE IF NOT EXISTS wallet_mutasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pelanggan_id INTEGER NOT NULL,
  jenis TEXT NOT NULL DEFAULT 'masuk',
  nominal INTEGER NOT NULL DEFAULT 0,
  sumber TEXT DEFAULT '',
  ref_tipe TEXT DEFAULT '',
  ref_id INTEGER,
  keterangan TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

/* Katalog VARIABEL PESAN WHATSAPP yang bisa dipakai di template.
   Satu baris = satu variabel:
     kode       nama variabel tanpa kurung kurawal (mis. nama, odpjarak)
     label      keterangan yang tampil di halaman Template Pesan & Master Data
     nilai      HANYA untuk variabel TAMBAHAN (bawaan=0): teks/nilai statis yang
                boleh memuat variabel lain (mis. "Pelanggan {nama} · {paket}").
                Variabel bawaan mengambil nilainya dari lib/notif.variabel(),
                jadi kolom nilai sengaja diabaikan untuk bawaan=1.
     bawaan     1 = disediakan aplikasi (label boleh diubah, TIDAK boleh dihapus)
   Ditambahkan lewat Master Data → Variabel Pesan WhatsApp. */
CREATE TABLE IF NOT EXISTS wa_variabel (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  nilai TEXT DEFAULT '',
  keterangan TEXT DEFAULT '',
  urutan INTEGER NOT NULL DEFAULT 0,
  aktif INTEGER NOT NULL DEFAULT 1,
  bawaan INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wa_tujuan (
  kode TEXT PRIMARY KEY,
  nama TEXT NOT NULL,
  keterangan TEXT DEFAULT '',
  urutan INTEGER NOT NULL DEFAULT 0,
  aktif INTEGER NOT NULL DEFAULT 1,
  bawaan INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

/* API publik untuk vendor. Satu baris = satu kunci akses (per vendor).
   Kunci disimpan sebagai HASH SHA-256; nilai aslinya hanya ditampilkan sekali
   saat dibuat sehingga tidak ada cara membacanya kembali dari database.
   kolom izin = 'baca' (read-only) atau 'tulis' (boleh membuat tiket). */
CREATE TABLE IF NOT EXISTS api_klien (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  vendor TEXT DEFAULT '',
  keterangan TEXT DEFAULT '',
  kunci_hash TEXT NOT NULL UNIQUE,
  izin TEXT NOT NULL DEFAULT 'baca',
  aktif INTEGER NOT NULL DEFAULT 1,
  pemakaian INTEGER NOT NULL DEFAULT 0,
  terakhir_at TEXT,
  terakhir_ip TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  klien_id INTEGER,
  kunci_nama TEXT DEFAULT '',
  metode TEXT DEFAULT '',
  path TEXT DEFAULT '',
  status INTEGER NOT NULL DEFAULT 0,
  ip TEXT DEFAULT '',
  durasi_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_log_waktu ON api_log (created_at);

/* Berhenti langganan (customer churn). Satu baris = satu permintaan berhenti.
   Menyimpan data yang diisi admin (nama, no. layanan, alamat, no. WA, alasan,
   status modem & serial) plus jejak pengiriman WhatsApp ke grup. */
CREATE TABLE IF NOT EXISTS berhenti_langganan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pelanggan_id INTEGER,
  layanan_id INTEGER,
  nama TEXT NOT NULL DEFAULT '',
  no_layanan TEXT DEFAULT '',
  alamat TEXT DEFAULT '',
  no_wa TEXT DEFAULT '',
  alasan TEXT DEFAULT '',
  modem_diambil TEXT NOT NULL DEFAULT 'belum',
  serial_number TEXT DEFAULT '',
  tanggal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'berhenti',
  nonaktifkan_layanan INTEGER NOT NULL DEFAULT 1,
  catatan TEXT DEFAULT '',
  wa_grup_at TEXT,
  wa_grup_status TEXT DEFAULT '',
  wa_grup_pesan TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT
);

/* ============================== KONTEN WEBSITE PUBLIK (tampilan market)
   Satu baris = satu item yang tampil di halaman depan (menu, channel, kota,
   tab paket, kolom footer, butir syarat, halaman statis). Dikelola di
   Setting Website → Konten Website. Lihat lib/situs-konten.js. */
CREATE TABLE IF NOT EXISTS situs_konten (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  jenis TEXT NOT NULL,
  induk INTEGER,
  judul TEXT NOT NULL DEFAULT '',
  sub TEXT DEFAULT '',
  link TEXT DEFAULT '',
  gambar TEXT DEFAULT '',
  nilai TEXT DEFAULT '',
  isi TEXT DEFAULT '',
  ikon TEXT DEFAULT '',
  cta TEXT DEFAULT '',
  urutan INTEGER NOT NULL DEFAULT 900,
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_situs_konten ON situs_konten(jenis, induk, urutan);

/* ============================ HALAMAN WEBSITE BUATAN ADMIN (page builder)
   Satu baris = satu halaman publik (/halaman/<slug>) yang isinya disusun admin
   dari blok (foto, teks, kartu, form, daftar). Dipakai untuk menu RITEL,
   BISNIS, CORPORATE, PAKET, PROMO, dan halaman bebas lainnya.
   Lihat lib/situs-halaman.js + routes/situs-halaman.js. */
CREATE TABLE IF NOT EXISTS situs_halaman (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  judul TEXT NOT NULL DEFAULT '',
  menu_label TEXT DEFAULT '',
  jenis TEXT NOT NULL DEFAULT 'umum',
  kicker TEXT DEFAULT '',
  ringkasan TEXT DEFAULT '',
  gambar TEXT DEFAULT '',
  isi TEXT DEFAULT '',
  cta_teks TEXT DEFAULT '',
  cta_link TEXT DEFAULT '',
  form_aktif INTEGER NOT NULL DEFAULT 0,
  form_judul TEXT DEFAULT '',
  form_teks TEXT DEFAULT '',
  di_menu INTEGER NOT NULL DEFAULT 1,
  meta TEXT DEFAULT '',
  urutan INTEGER NOT NULL DEFAULT 900,
  aktif INTEGER NOT NULL DEFAULT 1,
  dibuat TEXT,
  diubah TEXT
);
CREATE INDEX IF NOT EXISTS idx_situs_halaman ON situs_halaman(jenis, urutan);

/* Blok isi halaman (urut dari atas ke bawah). tipe:
   teks | gambar | gambar-teks | kartu | form | daftar */
CREATE TABLE IF NOT EXISTS situs_blok (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  halaman_id INTEGER NOT NULL,
  tipe TEXT NOT NULL DEFAULT 'teks',
  judul TEXT DEFAULT '',
  isi TEXT DEFAULT '',
  gambar TEXT DEFAULT '',
  link TEXT DEFAULT '',
  cta TEXT DEFAULT '',
  urutan INTEGER NOT NULL DEFAULT 900,
  aktif INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_situs_blok ON situs_blok(halaman_id, urutan);

/* Pesan dari form yang dipasang admin di halaman publik. */
CREATE TABLE IF NOT EXISTS situs_pesan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  halaman_id INTEGER,
  slug TEXT DEFAULT '',
  nama TEXT DEFAULT '',
  telepon TEXT DEFAULT '',
  email TEXT DEFAULT '',
  pesan TEXT DEFAULT '',
  ip TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'baru',
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_situs_pesan ON situs_pesan(halaman_id, created_at);

/* ==================================== MONITORING PELANGGAN & TOPOLOGI
   Hasil pemeriksaan koneksi per layanan (mon_topo_cek) dan status per entitas
   jaringan (mon_topo_status) untuk dashboard realtime + peringatan WhatsApp.
   Lihat lib/monitoring-topologi.js. */
CREATE TABLE IF NOT EXISTS mon_topo_cek (
  layanan_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'belum',
  keterangan TEXT DEFAULT '',
  router_id INTEGER,
  checked_at TEXT,
  offline_sejak TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS mon_topo_status (
  tipe TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok',
  jumlah INTEGER NOT NULL DEFAULT 0,
  pesan TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  checked_at TEXT,
  terkirim_at TEXT,
  terkirim_status TEXT DEFAULT '',
  terkirim_pesan TEXT DEFAULT '',
  PRIMARY KEY (tipe, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_mon_topo_status ON mon_topo_status(tipe, status);

/* ============================================================ CHAT AI WA
   Inbox percakapan WhatsApp + mesin balasan otomatis (lib/chat-ai.js).
   wa_chat = satu percakapan per nomor WhatsApp pelanggan.
   wa_chat_pesan = satu baris per pesan masuk/keluar (dengan intent & entitas
   hasil analisis otak lokal, dipakai halaman analitik).
   wa_faq = basis pengetahuan jawaban; dikelola admin dan dipakai mesin
   sebagai jawaban ketika tidak ada intent billing yang cocok.
   CATATAN: komentar di dalam template literal SCHEMA tidak boleh memakai
   backtick (pernah membuat node --check gagal). */
CREATE TABLE IF NOT EXISTS wa_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nomor TEXT NOT NULL UNIQUE,
  nama TEXT DEFAULT '',
  pelanggan_id INTEGER,
  layanan_id INTEGER,
  status TEXT NOT NULL DEFAULT 'ai',
  ai_aktif INTEGER NOT NULL DEFAULT 1,
  belum_dibaca INTEGER NOT NULL DEFAULT 0,
  menunggu TEXT DEFAULT '',
  intent_terakhir TEXT DEFAULT '',
  pesan_terakhir TEXT DEFAULT '',
  terakhir_at TEXT,
  diambil_oleh TEXT DEFAULT '',
  diambil_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wa_chat_pesan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  arah TEXT NOT NULL,
  oleh TEXT NOT NULL DEFAULT 'ai',
  isi TEXT NOT NULL,
  intent TEXT DEFAULT '',
  keyakinan INTEGER DEFAULT 0,
  entitas TEXT DEFAULT '',
  wa_id TEXT DEFAULT '',
  status TEXT DEFAULT 'terkirim',
  pesan_error TEXT DEFAULT '',
  terjawab INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_chat_pesan_waid ON wa_chat_pesan(wa_id) WHERE wa_id <> '';
CREATE INDEX IF NOT EXISTS idx_wa_chat_pesan_chat ON wa_chat_pesan(chat_id, id);
CREATE INDEX IF NOT EXISTS idx_wa_chat_pesan_intent ON wa_chat_pesan(intent);

CREATE TABLE IF NOT EXISTS wa_faq (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pertanyaan TEXT NOT NULL,
  jawaban TEXT NOT NULL,
  kata_kunci TEXT DEFAULT '',
  kategori TEXT DEFAULT 'umum',
  urutan INTEGER NOT NULL DEFAULT 900,
  aktif INTEGER NOT NULL DEFAULT 1,
  bawaan INTEGER NOT NULL DEFAULT 0,
  dipakai INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wa_grup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  id_grup TEXT NOT NULL DEFAULT '',
  tujuan TEXT NOT NULL DEFAULT 'semua',
  status INTEGER NOT NULL DEFAULT 1,
  keterangan TEXT DEFAULT '',
  default_pengingat INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

/* Antrian pesan keluar (WhatsApp/Email/SMS/Telecore) yang diproses penjadwal
   dengan batas interval, kuota harian, dan jam kirim. */
CREATE TABLE IF NOT EXISTS pesan_antrian (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kanal TEXT NOT NULL DEFAULT 'whatsapp',
  tujuan TEXT NOT NULL,
  subjek TEXT DEFAULT '',
  isi TEXT NOT NULL,
  kode TEXT DEFAULT '',
  ref TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'menunggu',
  percobaan INTEGER NOT NULL DEFAULT 0,
  pesan_error TEXT DEFAULT '',
  tujuan_akun TEXT DEFAULT 'pengumuman',
  kejadian TEXT DEFAULT '',
  area_id INTEGER,
  dibuat_at TEXT NOT NULL,
  dikirim_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_antrian_unik ON pesan_antrian(kode, ref) WHERE ref <> '';
CREATE INDEX IF NOT EXISTS idx_antrian_status ON pesan_antrian(status, kanal);

CREATE TABLE IF NOT EXISTS konten (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  judul TEXT NOT NULL,
  isi TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tagihan_status ON tagihan(status);
CREATE INDEX IF NOT EXISTS idx_tagihan_periode ON tagihan(periode);
CREATE INDEX IF NOT EXISTS idx_pelanggan_nama ON pelanggan(nama);
CREATE INDEX IF NOT EXISTS idx_layanan_pelanggan ON layanan(pelanggan_id);
CREATE INDEX IF NOT EXISTS idx_keuangan_tanggal ON keuangan(tanggal);
CREATE INDEX IF NOT EXISTS idx_log_created ON log_aktivitas(created_at);
`;

/* ------------------------------------------------------------ seed master */

const DEFAULT_SETTINGS = {
  // Tiket pasang baru otomatis saat pelanggan baru (dengan layanan) disimpan.
  'pasang.auto_tiket': '1',
  'pasang.sla_jam': '48',
  'situs.nama': 'BillingNet',
  'situs.tagline': 'Billing & Operasional ISP',
  'situs.alamat': '',
  'situs.telepon': '',
  'situs.email': '',
  'situs.website': '',
  /* API publik untuk vendor — base URL yang ditampilkan di dokumentasi. */
  'api.base_url': 'https://internet.cisfo.co.id',
  'api.rate_limit_menit': '120',
  'situs.logo_teks': 'BN',
  'situs.warna': '#0ea5e9',
  'situs.portal_aktif': '1',
  'situs.portal_judul': 'Cek Tagihan & Status Layanan',
  'situs.portal_pesan': 'Masukkan kode layanan atau nomor pelanggan untuk melihat tagihan.',
  /* --- desain website publik (halaman Setting → Desain Website) --- */
  /* --- Website publik: tampilan marketplace (mengikuti contoh referensi) --- */
  'situs.market_aktif': '1',
  'situs.market_deskripsi': 'Internet fiber cepat, stabil, dan hemat untuk rumah & usaha.',
  'situs.market_app_teks': 'Download Aplikasi',
  'situs.market_app_link': '/portal/app',
  'situs.market_app_label': 'DOWNLOAD APLIKASI',
  'situs.market_appstore': '',
  'situs.market_playstore': '',
  'situs.market_bantuan_teks': 'Bantuan',
  'situs.market_bantuan_link': '/lapor',
  'situs.market_teman_teks': 'Ajak Teman',
  'situs.market_teman_link': '/daftar',
  'situs.market_pesanan_teks': 'Cek Pesanan',
  'situs.market_pesanan_link': '/status',
  'situs.market_lokasi_teks': 'Cek Lokasi Kamu di sini',
  'situs.market_lokasi_link': '/cakupan',
  'situs.market_cta_teks': 'Langganan Sekarang',
  'situs.market_cta_link': '/daftar',
  /* Bar atas: pil “ID” di kanan (mis. bahasa/akun) */
  'situs.market_id_teks': 'ID',
  /* Banner besar (slide show di atas halaman depan) */
  'situs.market_banner_aktif': '1',
  'situs.market_banner_interval': '6',
  'situs.market_banner_tinggi': '420',
  /* Baris ikon layanan cepat (Internet, Gamer, Promo, …) */
  'situs.market_ikon_aktif': '1',
  'situs.market_ikon_judul': '',
  /* Seksi “Cara Berlangganan” */
  'situs.market_langkah_aktif': '1',
  'situs.market_langkah_judul': 'Cara Berlangganan Nikmati Wifi Internet Rumah',
  'situs.market_langkah_sub': 'Tiga langkah mudah untuk menggunakan layanan dari kami',
  /* Tombol WhatsApp mengambang */
  'situs.market_wa_label': 'Klik di Sini',
  'situs.market_channel_judul': 'Channel TV & Hiburan',
  /* Kosong = tombol “Lihat Selengkapnya” tidak dirender. Dulu menunjuk
     `/halaman/channel-tv` yang tidak pernah dibuat sehingga 404. */
  'situs.market_channel_link_teks': '',
  'situs.market_channel_link': '',
  'situs.market_kota_judul': '',
  'situs.market_kota_sub': 'Nikmati internet terbaik dengan layanan kami di kota Anda. Cek sekarang apakah kotamu sudah tercover oleh jaringan kami.',
  'situs.market_kota_label': 'Cek kota mu di sini',
  'situs.market_hero_aktif': '1',
  'situs.market_hero_gambar': '',
  'situs.market_hero_judul': 'Internetan Super Lancar dan Unlimited!',
  'situs.market_hero_sub': 'Hemat besar untuk streaming lancar, gaming tanpa lag, dan keluarga online sepuasnya.',
  'situs.market_hero_cta_teks': 'Langganan Sekarang',
  'situs.market_hero_cta_link': '/daftar',
  'situs.market_paket_judul': 'Nikmati Wifi Internet Rumah #WifiTerbaik Fiber',
  'situs.market_paket_sub': 'Hemat besar mulai dari paket hemat kami — streaming lancar, gaming tanpa lag, dan keluarga online sepuasnya.',
  'situs.market_ppn_catatan': 'Harga belum termasuk PPN',
  'situs.market_legal_judul': 'Syarat dan Ketentuan',
  'situs.market_hiburan_aktif': '1',
  'situs.market_hiburan_kicker': 'Akses Hiburan Terlengkap',
  'situs.market_hiburan_judul': 'Hiburan Terlengkap Untuk Keluarga',
  'situs.market_hiburan_sub': 'Nikmati channel dan platform video streaming terlengkap',
  'situs.market_hiburan_harga_label': 'Mulai dari',
  'situs.market_hiburan_harga': 'Rp 99.000',
  'situs.market_hiburan_cta_teks': 'Lihat Paket Hiburan',
  'situs.market_hiburan_cta_link': '/daftar',
  'situs.market_hiburan_gambar': '',
  'situs.market_footer_deskripsi': 'Sebagai penyedia internet terbaik dengan koneksi ultra cepat, kami hadir dengan berbagai paket internet yang sesuai dengan kebutuhan kamu.',
  'situs.market_wa_aktif': '1',
  'situs.market_wa_nomor': '',
  'situs.market_wa_teks': 'Yuk, Langganan Sekarang!',
  'situs.market_wa_pesan': 'Halo, saya ingin berlangganan internet.',
  'situs.market_pwa': '1',
  'situs.hero_aktif': '1',
  'situs.hero_latar': '',
  'situs.hero_warna': '#0f766e',
  'situs.hero_kicker': 'Internet Rumah Tanpa Batas',
  'situs.hero_judul': 'INTERNET TANPA BATAS',
  'situs.hero_sub': 'Nikmati koneksi fiber yang stabil untuk rumah dan usaha Anda. Cek tagihan, pantau status layanan, dan ajukan pemasangan baru langsung dari satu portal.',
  'situs.hero_sapaan': 'Halo, Selamat Datang!',
  'situs.hero_nomor': '01',
  'situs.hero_cta_teks': 'Lihat Paket',
  'situs.hero_cta_link': '/daftar',
  'situs.hero_cta2_teks': 'Cek Tagihan',
  'situs.hero_cta2_link': '/cek',
  'situs.kartu_1_judul': 'Internet Rumah',
  'situs.kartu_1_sub': 'Fiber optik simetris',
  'situs.kartu_1_gambar': '',
  'situs.kartu_1_link': '/daftar',
  'situs.kartu_2_judul': 'Cek Tagihan',
  'situs.kartu_2_sub': 'Bayar tanpa antre',
  'situs.kartu_2_gambar': '',
  'situs.kartu_2_link': '/cek',
  'situs.kartu_3_judul': 'Status Gangguan',
  'situs.kartu_3_sub': 'Pantau perbaikan',
  'situs.kartu_3_gambar': '',
  'situs.kartu_3_link': '/status',
  'situs.kartu_4_judul': 'Pasang Baru',
  'situs.kartu_4_sub': 'Daftar dalam 2 menit',
  'situs.kartu_4_gambar': '',
  'situs.kartu_4_link': '/daftar',
  'situs.seksi_paket_judul': 'Pilih Paket Sesuai Kebutuhan',
  'situs.seksi_paket_sub': 'Harga transparan, tanpa biaya tersembunyi. Semua paket sudah termasuk perangkat dan pemasangan.',
  'situs.seksi_area_judul': 'Cakupan Area',
  'situs.seksi_bantuan_judul': 'Butuh Bantuan?',
  'situs.seksi_bantuan_teks': 'Tim support kami siap membantu setiap hari, 08.00–22.00 WIB.',
  'situs.nav_beranda': 'Beranda',
  'situs.nav_cek': 'Cek Tagihan',
  'situs.nav_daftar': 'Daftar Layanan',
  'situs.nav_status': 'Status Gangguan',
  'situs.nav_login': 'Login Admin',
  'situs.nav_portal': 'Portal Pelanggan',
  'situs.nav_lapor': 'Lapor Gangguan',
  /* --- peta cakupan area (halaman publik /cakupan) --- */
  'situs.nav_cakupan': 'Cakupan Area',
  'situs.cakupan_aktif': '1',
  'situs.cakupan_judul': 'Peta Cakupan Area',
  'situs.cakupan_sub': 'Lihat titik area, fider, ODC, dan ODP kami di peta. Tekan “Deteksi lokasi saya” untuk mengetahui jaringan terdekat dari lokasi Anda.',
  'situs.cakupan_radius': '800',
  'situs.cakupan_cari_radius': '3000',
  'situs.cakupan_pusat': '',
  'situs.cakupan_zoom': '12',
  'situs.cakupan_label': '1',
  'situs.cakupan_deteksi': '1',
  'situs.cakupan_layer_area': '1',
  'situs.cakupan_layer_fider': '1',
  'situs.cakupan_layer_odc': '1',
  'situs.cakupan_layer_odp': '1',
  'lapor.aktif': '1',
  'lapor.judul': 'Lapor Gangguan',
  'lapor.pesan': 'Sampaikan gangguan layanan Anda. Laporan langsung diteruskan ke grup teknisi melalui WhatsApp.',
  /* Laporan pelanggan dari web & pendaftaran baru: default aktif karena permintaan
     pemilik aplikasi — pesan grup pasang baru/gangguan harus terkirim saat pelanggan
     mengirim formulir. Bisa dimatikan di WhatsApp → Template Pesan → Otomatis Kirim. */
  'wa.otomatis.pendaftar_baru_grup': '1',
  'wa.otomatis.lapor_gangguan_grup': '1',
  'situs.footer_teks': 'Layanan internet rumah & usaha.',
  /* --- slide show gambar di beranda --- */
  'situs.slide_aktif': '1',
  'situs.slide_interval': '5',
  'situs.slide_judul': 'Galeri Jaringan Kami',
  'situs.slide_sub': 'Dokumentasi pemasangan, perangkat, dan tim kami di lapangan.',
  /* --- logo pada dokumen billing (invoice cetak & invoice publik) --- */
  'billing.logo': '',
  'billing.logo_aktif': '1',
  'billing.logo_tinggi': '46',
  'billing.prefix': 'INV',
  'billing.jatuh_tempo_hari': '10',
  'billing.pajak_persen': '0',
  'billing.biaya_admin': '0',
  'billing.denda_persen': '0',
  'billing.denda_mulai_hari': '0',
  'billing.grace_hari': '0',
  'billing.auto_isolir': '0',
  'billing.kartu_judul': 'Kartu Tagihan',
  /* Kode unik ikut masuk ke total tagihan (10.000 + 512 = 10.512). */
  'billing.kode_unik_masuk_total': '1',
  /* Monitoring server (router Mikrotik tidak terhubung → WA grup monitoring). */
  'monitoring.aktif': '1',
  'monitoring.interval_menit': '10',
  'monitoring.wa_offline': '1',
  'monitoring.wa_online': '1',
  'monitoring.ulang_menit': '60',
  'monitoring.terakhir_at': '',
  'monitoring.terakhir_pesan': '',
  /* Topup wallet. */
  'wallet.aktif': '1',
  'wallet.minimal': '10000',
  'wallet.kelipatan': '10000',
  /* --- pelanggan: alasan hapus & portal pelanggan --- */
  'pelanggan.alasan_hapus': 'Pindah alamat|Berhenti berlangganan|Menunggak / tidak membayar|Duplikat data|Permintaan pelanggan|Lainnya',
  'portal.aktif': '1',
  'portal.judul': 'Portal Pelanggan',
  'portal.pesan': 'Masuk dengan akun portal Anda untuk melihat tagihan, layanan, dan perangkat yang terpasang.',
  /* --- portal: lupa password & reset password lewat OTP --- */
  'portal.lupa_aktif': '1',
  'portal.otp_kanal': 'keduanya',
  'portal.otp_menit': '10',
  'portal.otp_percobaan': '5',
  'portal.otp_jeda_detik': '60',
  /* --- panel admin: lupa password lewat OTP --- */
  'admin.lupa_aktif': '1',
  'admin.otp_kanal': 'keduanya',
  'admin.otp_menit': '10',
  'admin.otp_percobaan': '5',
  'admin.otp_jeda_detik': '60',
  'admin.otp_kontak_wa': '',
  'admin.otp_kontak_email': '',
  'admin.otp_pakai_kontak_situs': '1',
  'admin.otp_maks_per_ip': '10',
  'wa.provider': 'starsender',
  'wa.api_key': '',
  'wa.base_url': 'https://api.starsender.online',
  'wa.sender': '',
  'wa.weagate_url': '',
  'wa.weagate_token': '',
  'wa.negara': '62',
  'wa.routing_mode': 'tujuan',
  'wa.tutorial_url': 'https://doc.starsender.online',
  'telegram.bot_token': '',
  'telegram.chat_id': '',
  'telegram.aktif': '0',
  'email.host': '',
  'email.port': '587',
  'email.secure': '0',
  'email.user': '',
  'email.pass': '',
  'email.from': '',
  'email.aktif': '0',
  'fcm.project_id': '',
  'fcm.service_account': '',
  'fcm.aktif': '0',
  'pg.provider': 'midtrans',
  'pg.midtrans_server_key': '',
  'pg.midtrans_client_key': '',
  'pg.midtrans_mode': 'sandbox',
  'pg.xendit_secret': '',
  'pg.xendit_callback': '',
  'pg.tripay_merchant': '',
  'pg.tripay_api_key': '',
  'pg.tripay_private_key': '',
  'pg.tripay_mode': 'sandbox',
  'pg.duitku_merchant': '',
  'pg.duitku_api_key': '',
  'pg.duitku_mode': 'sandbox',
  'pg.bni_client_id': '',
  'pg.bni_secret': '',
  'pg.bni_base': 'https://apibni.co.id',
  'pg.aktif': '0',
  'pg.referral_xendit': '47278567',
  'pg.referral_tripay': '',
  'qris.payload': '',
  'qris.nama_merchant': '',
  'qris.aktif': '0',
  'moota.token': '',
  'moota.webhook_secret': '',
  'moota.base_url': 'https://api.moota.co',
  'moota.aktif': '0',
  'olt.aktif': '0',
  'notif.tagihan_baru': '1',
  'notif.pembayaran': '1',
  'notif.gangguan': '1',
  'notif.jatuh_tempo': '1',
  'layanan.profile_default': 'default',
  'layanan.kode_prefix_area': '1',
  'layanan.auto_sync': '0',
  'layanan.tampil_default': '15',
  'situs.timezone': 'Asia/Jakarta',
  'app.versi': '1.0.0',

  /* --- WhatsApp otomatis per-kejadian (1 = kirim otomatis) --- */
  'wa.otomatis.tagihan_baru': '0',
  'wa.otomatis.pelanggan_baru': '0',
  'wa.otomatis.layanan_baru': '0',
  'wa.otomatis.pembayaran_gateway': '0',
  'wa.otomatis.pembayaran_diterima': '0',
  'wa.otomatis.jatuh_tempo': '0',
  'wa.otomatis.pengingat': '0',
  'wa.otomatis.isolir': '0',
  'wa.otomatis.tanya_isolir_2bulan': '0',
  /* Backup aplikasi (database) & router — diatur di Pengaturan → Backup. */
  'backup.aktif': '0',
  'backup.interval_jam': '24',
  'backup.maks': '7',
  'backup.telegram': '1',
  'backup.terakhir': '',
  'backup.pesan': '',
  'backup.router_aktif': '0',
  'backup.router_interval_jam': '24',
  'backup.router_maks': '7',
  'backup.router_telegram': '1',
  'backup.router_id': '',
  'backup.router_terakhir': '',
  'backup.router_pesan': '',
  /* Tiket gangguan otomatis (layanan aktif yang tidak terhubung ke router). */
  'tiket_otomatis.aktif': '0',
  'tiket_otomatis.interval_menit': '15',
  'tiket_otomatis.ambang_menit': '10',
  'tiket_otomatis.batas': '25',
  'tiket_otomatis.prioritas': 'tinggi',
  'tiket_otomatis.sla_jam': '24',
  'tiket_otomatis.wa_grup': '1',
  'tiket_otomatis.grup': 'gangguan',
  'tiket_otomatis.tanpa_router': '0',
  'tiket_otomatis.router_gagal': '0',
  'tiket_otomatis.terakhir': '',
  'tiket_otomatis.pesan': '',
  'wa.otomatis.ulang_tahun': '0',
  'wa.otomatis.tiket_teknisi': '0',
  'wa.otomatis.tiket_pelanggan': '0',
  'wa.otomatis.tiket_grup': '0',
  /* Gangguan terdeteksi otomatis (tiket otomatis) — ke grup & ke teknisi. */
  'wa.otomatis.gangguan_otomatis_grup': '0',
  'wa.otomatis.gangguan_otomatis_teknisi': '0',
  /* Setelan tiket otomatis: kirim juga ke teknisi (template khusus). */
  'tiket_otomatis.wa_teknisi': '0',
  'tiket_otomatis.teknisi': '0',
  'wa.otomatis.tiket_update': '0',
  'wa.otomatis.tiket_update_pelanggan': '0',
  'wa.otomatis.tiket_selesai': '0',
  'wa.otomatis.tiket_gangguan_grup': '0',
  'wa.otomatis.tiket_pasang_grup': '0',
  'wa.otomatis.berhenti_langganan_grup': '1',
  'wa.otomatis.pengumuman': '0',
  'wa.otomatis.monitoring_server_grup': '1',
  'wa.tpl.pengumuman': 'pengumuman',
  'wa.tpl.monitoring_server_grup': 'grup_monitoring_server',
  /* Tujuan (wa_tujuan.kode) per kejadian — diatur di Template Pesan. */
  'wa.tujuan.monitoring_server_grup': 'monitoring-server',
  'wa.tujuan.pengumuman': 'pengumuman',
  'wa.otomatis.pelanggan_baru_grup': '0',
  'wa.otomatis.tiket_selesai_grup': '0',
  'wa.otomatis.tiket_pemasangan_selesai': '0',
  'wa.otomatis.tiket_pemasangan': '0',
  'wa.pengingat_hari': '3',

  /* --- Absensi & jadwal kerja --------------------------------------------
     `absensi.jam_kirim` = jam kirim pesan WhatsApp jadwal kerja H-1 (zona
     `situs.timezone`, default 21:00). Jadwal tanggal 5 dikirim tanggal 4. */
  'absensi.aktif': '1',
  'absensi.auto_kirim': '1',
  'absensi.jam_kirim': '21:00',

  /* --- Monitoring pelanggan & topologi (ODP/ODC/FIDER/OLT/ROUTER) -------
     Ambang “lebih dari N” sesuai permintaan: ODP > 3 layanan, ODC > 2 ODP,
     FIDER > 2 ODC, OLT > 2 FIDER. 0 tidak dipakai (minimal 1). */
  'mon_topo.aktif': '1',
  'mon_topo.interval_menit': '5',
  'mon_topo.batas_layanan': '300',
  'mon_topo.odp_ambang': '3',
  'mon_topo.odc_ambang': '2',
  'mon_topo.fider_ambang': '2',
  'mon_topo.olt_ambang': '2',
  'mon_topo.wa_aktif': '1',
  'mon_topo.grup': 'monitoring-server',
  /* Peringatan “layanan tidak terhubung” dikirim ke grup GANGGUAN (bukan grup
     monitoring server) dan hanya SEKALI per kejadian. */
  'mon_topo.grup_pelanggan': 'gangguan',
  'mon_topo.ulang_menit': '60',
  'mon_topo.router_aktif': '1',
  'mon_topo.wa_pelanggan': '1',
  'mon_topo.wa_grup': '1',
  'mon_topo.terakhir': '',
  'mon_topo.pesan': '',
  'absensi.tujuan_grup': 'absensi',

  /* --- CHAT AI WhatsApp: balasan otomatis berbasis data billing -----------
     Otak lokal (lib/chat-ai.js) — tanpa API key, tanpa kirim data pelanggan ke
     pihak ketiga. Semua setelan di bawah dibaca mesin saat membalas. */
  'chat_ai.aktif': '1',
  'chat_ai.nama_asisten': 'CS',
  'chat_ai.salam': 'Halo {nama} 👋 Saya {asisten} {perusahaan}. Saya bisa bantu cek tagihan, status layanan, cara bayar, atau gangguan.',
  'chat_ai.tanda_tangan': '',
  'chat_ai.keyakinan_min': '55',
  'chat_ai.hanya_pelanggan': '1',
  'chat_ai.jam_aktif': '1',
  'chat_ai.jam_mulai': '07:00',
  'chat_ai.jam_selesai': '22:00',
  'chat_ai.pesan_luar_jam': 'Terima kasih sudah menghubungi {perusahaan}. Saat ini di luar jam layanan ({jam}). Pesan Anda kami catat dan akan dibalas pada jam kerja.',
  'chat_ai.pesan_tidak_dikenal': 'Mohon maaf, saya belum memahami pertanyaan itu. Anda bisa mengetik nomor layanan (mis. ckn00001) untuk cek tagihan, atau ketik *MENU* untuk melihat pilihan.',
  'chat_ai.eskalasi_otomatis': '1',
  'chat_ai.eskalasi_setelah': '2',
  'chat_ai.eskalasi_grup': 'gangguan',
  'chat_ai.eskalasi_wa': '1',
  'chat_ai.tiket_otomatis': '1',
  'chat_ai.maks_balasan_jam': '12',
  'chat_ai.panjang_maks': '900',
  'chat_ai.sapaan_baru': '1',
  'wa.tpl.tagihan_baru': 'tagihan_baru',
  'wa.tpl.layanan_baru': 'psb_pelanggan',
  'wa.tpl.pendaftar_baru_grup': 'psb_web',
  'wa.tpl.pelanggan_baru': 'psb_pelanggan',
  'wa.tpl.pembayaran_gateway': 'pembayaran_diterima',
  'wa.tpl.pembayaran_diterima': 'pembayaran_diterima',
  'wa.tpl.pembayaran_sebagian': 'pembayaran_sebagian',
  'wa.tpl.jatuh_tempo': 'jatuh_tempo',
  'wa.tpl.pengingat': 'pengingat',
  'wa.tpl.isolir': 'isolir',
  'wa.tpl.tanya_isolir_2bulan': 'tanya_isolir_2bulan',
  'wa.tpl.ulang_tahun': 'ulang_tahun',
  'wa.tpl.tiket_teknisi': 'gangguan_teknisi',
  /* Gangguan terdeteksi otomatis oleh sistem (tiket-otomatis) — grup & teknisi. */
  'wa.tpl.gangguan_otomatis_grup': 'gangguan_otomatis_grup',
  'wa.tpl.gangguan_otomatis_teknisi': 'gangguan_otomatis_teknisi',
  'wa.tpl.tiket_pelanggan': 'gangguan_pelanggan',
  /* Template “Update Tiket Internal / Group Teknisi” (tiket_grup) dan
     “Tiket Pasang Baru ke Grup” (tiket_pasang_grup) SUDAH DIHAPUS. Pesan grup
     dialihkan ke template grup yang tersisa: gangguan → `lapor_gangguan_grup`,
     pasang baru → `pendaftar_baru_grup`. Jangan kembalikan kode lama di sini. */
  'wa.tpl.tiket_grup': 'gangguan_grup',
  'wa.tpl.tiket_pemasangan': 'tiket_pasang',
  'wa.tpl.tiket_pemasangan_pelanggan': 'tiket_pasang_pelanggan',
  'wa.tpl.tiket_pemasangan_grup': 'psb_grup',
  'wa.tpl.tiket_update': 'tiket_update',
  'wa.tpl.tiket_update_pelanggan': 'tiket_update',
  'wa.tpl.tiket_selesai': 'gangguan_selesai_pelanggan',
  'wa.tpl.tiket_gangguan_grup': 'gangguan_grup',
  'wa.tpl.lapor_gangguan_grup': 'gangguan_web',
  'wa.tpl.tiket_pasang_grup': 'psb_grup',
  'wa.tpl.berhenti_langganan_grup': 'berhenti_langganan_grup',
  'wa.tpl.pelanggan_baru_grup': 'psb_grup',
  'wa.tpl.tiket_selesai_grup': 'gangguan_selesai_grup',
  'wa.tpl.tiket_pemasangan_selesai_pelanggan': 'psb_selesai_pelanggan',
  'wa.tpl.tiket_pemasangan_selesai': 'psb_selesai_grup',
  'fee.dasar': 'invoice',
  'fee.hanya_lunas': '1',
  'fee.persen_default': '10',
  'fee.metode_default': 'persen',
  'wa.grup_default': '',
  'wa.grup_aktif': '1',

  /* --- isolir --- */
  'isolir.profile': 'EXPIRED',
  'isolir.buka_otomatis': '1',
  'isolir.backup': '0',
  'isolir.last_backup': '',
  'isolir.last_backup_pesan': '',

  /* --- jadwal generate tagihan --- */
  'jadwal.generate.aktif': '0',
  'jadwal.generate.periode_prabayar': 'bulan-berjalan',
  'jadwal.generate.periode_pascabayar': 'bulan-berjalan',
  'jadwal.generate.metode': 'tanggal',
  'jadwal.generate.tanggal': '1',
  'jadwal.generate.lead_hari': '0',
  'jadwal.generate.terakhir': '',
  'jadwal.generate.terakhir_hasil': '',

  /* --- jadwal kirim pesan per kanal --- */
  'jadwal.pesan.whatsapp.aktif': '1',
  'jadwal.pesan.whatsapp.interval_menit': '1',
  'jadwal.pesan.whatsapp.limit': '100',
  'jadwal.pesan.whatsapp.jam_mulai': '08:00',
  'jadwal.pesan.whatsapp.jam_selesai': '21:00',
  'jadwal.pesan.whatsapp.terakhir': '',
  'jadwal.pesan.email.aktif': '1',
  'jadwal.pesan.email.interval_menit': '5',
  'jadwal.pesan.email.limit': '50',
  'jadwal.pesan.email.jam_mulai': '00:00',
  'jadwal.pesan.email.jam_selesai': '23:59',
  'jadwal.pesan.email.terakhir': '',
  'jadwal.pesan.sms.aktif': '0',
  'jadwal.pesan.sms.interval_menit': '1',
  'jadwal.pesan.sms.limit': '50',
  'jadwal.pesan.sms.jam_mulai': '08:00',
  'jadwal.pesan.sms.jam_selesai': '21:00',
  'jadwal.pesan.sms.terakhir': '',
  'jadwal.pesan.telecore.aktif': '0',
  'jadwal.pesan.telecore.interval_menit': '1',
  'jadwal.pesan.telecore.limit': '50',
  'jadwal.pesan.telecore.jam_mulai': '08:00',
  'jadwal.pesan.telecore.jam_selesai': '21:00',
  'jadwal.pesan.telecore.terakhir': ''
};

// Slot slide show di beranda (1–6). Kosong = slide tidak ditampilkan.
for (let i = 1; i <= 6; i++) {
  DEFAULT_SETTINGS[`situs.slide_${i}_gambar`] = '';
  DEFAULT_SETTINGS[`situs.slide_${i}_judul`] = '';
  DEFAULT_SETTINGS[`situs.slide_${i}_teks`] = '';
  DEFAULT_SETTINGS[`situs.slide_${i}_link`] = '';
}

/* CMS ringan halaman publik (`/admin/situs/cms`): kunci `cms.*` + teks bawaan.
   Hanya kunci yang belum ada yang ditambahkan, supaya tidak menimpa setelan
   yang sudah punya definisi sendiri (mis. `lapor.judul`, `portal.judul`).
   `lib/cms.js` sengaja TIDAK me-require db.js di level modul, jadi aman. */
for (const [k, val] of Object.entries(require('./lib/cms').defaultSettings())) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) DEFAULT_SETTINGS[k] = val;
}

/* Tipe mutasi stok bawaan (Master Data → Tipe Mutasi). Bisa diubah/dihapus admin. */
const TIPE_MUTASI_DEFAULT = [
  ['pembelian', 'Pembelian / Barang Masuk', 'masuk'],
  ['retur', 'Retur dari Pelanggan', 'masuk'],
  ['pemakaian', 'Pemakaian Teknisi', 'keluar'],
  ['rusak', 'Barang Rusak / Hilang', 'keluar'],
  ['penyesuaian', 'Penyesuaian Stok', 'masuk']
];

/* Seed master lanjutan (INSERT OR IGNORE per kode / hanya bila tabel kosong). */
const KATEGORI_KEUANGAN_DEFAULT = [
  ['pendapatan', 'Pendapatan', 'masuk'], ['penjualan', 'Penjualan', 'masuk'],
  ['fee', 'Fee / Komisi', 'masuk'], ['lain-lain', 'Lain-lain', 'masuk'],
  ['operasional', 'Operasional', 'keluar'], ['gaji', 'Gaji & Tunjangan', 'keluar'],
  ['inventaris', 'Inventaris / Pembelian Barang', 'keluar'], ['pemeliharaan', 'Pemeliharaan', 'keluar'],
  ['transport', 'Transport', 'keluar']
];
const TOPIK_LAPOR_DEFAULT = [
  ['internet-mati', 'Internet mati / tidak bisa konek'], ['lambat', 'Koneksi lambat'],
  ['putus-nyambung', 'Sering putus / tidak stabil'], ['kabel', 'Kabel / perangkat rusak'],
  ['wifi', 'WiFi lemah / tidak terdeteksi'], ['lainnya', 'Lainnya']
];
const DEPARTEMEN_DEFAULT = ['Teknis', 'NOC', 'Keuangan', 'Penjualan', 'Administrasi'];
const JABATAN_DEFAULT = ['Teknisi', 'NOC Support', 'Kasir', 'Admin', 'Manajer', 'Sales'];

const SEED = {
  paket: [
    ['Home 10 Mbps', 'H10', 10, 10, 150000, 0],
    ['Home 20 Mbps', 'H20', 20, 20, 200000, 0],
    ['Home 30 Mbps', 'H30', 30, 30, 275000, 0],
    ['Bisnis 50 Mbps', 'B50', 50, 50, 550000, 0],
    ['Dedicated 100 Mbps', 'D100', 100, 100, 1500000, 0]
  ],
  status_pelanggan: [['Aktif', 'green'], ['Isolir', 'amber'], ['Nonaktif', 'slate'], ['Calon Pelanggan', 'sky']],
  jenis_pelanggan: [['Perumahan'], ['Bisnis'], ['Instansi'], ['Reseller']],
  jenis_identitas: [['KTP'], ['SIM'], ['NPWP'], ['Paspor']],
  media_koneksi: [['Fiber Optic'], ['Wireless PtP'], ['Kabel LAN'], ['Radio HTB']],
  rekening_bank: [['BCA', '', ''], ['BRI', '', ''], ['Mandiri', '', ''], ['BNI', '', '']],
  metode_pembayaran: [['Tunai', 'cash'], ['Transfer Bank', 'transfer'], ['QRIS', 'qris'], ['Virtual Account', 'va'], ['Payment Gateway', 'pg']],
  kategori_barang: [['Kabel & Aksesoris'], ['Perangkat Jaringan'], ['Perangkat Pelanggan'], ['Tools']],
  satuan: [['pcs'], ['meter'], ['roll'], ['unit'], ['box']],
  gudang: [['GD-01', 'Gudang Pusat', 'Kantor pusat']],
  wa_template: [
    ['tagihan_baru', 'Tagihan Baru', 'Halo {{nama}}, tagihan internet periode {{periode}} sebesar {{total}} jatuh tempo {{jatuh_tempo}}. Nomor invoice {{nomor}}. Terima kasih.'],
    ['pembayaran', 'Konfirmasi Pembayaran', 'Terima kasih {{nama}}, pembayaran {{total}} untuk {{nomor}} sudah kami terima. Layanan aktif kembali.'],
    ['gangguan', 'Update Gangguan', 'Halo {{nama}}, tiket {{nomor}} sedang ditangani teknisi kami. Estimasi selesai {{sla}}.'],
    ['isolir', 'Pemberitahuan Isolir', 'Halo {{nama}}, layanan {{kode_layanan}} diisolir sementara karena tagihan {{periode}} belum dibayar. Total {{total}}.']
  ]
};

/* Template pesan bawaan. `INSERT OR IGNORE` per kode, jadi template baru
   otomatis muncul juga di database lama tanpa menimpa isi yang sudah diubah. */
const TEMPLATE_DEFAULT = [
  ['tagihan_baru', 'Notifikasi Tagihan (Tambah/Generate)',
    'Terima Kasih Atas Kepercayaan anda Menggunakan {companyname}\n\nkami informasikan Jatuh Tempo Pembayaran {periode} {duedate}\nHarap Segera Melakukan Pembayaran agar layanan Tetap aktif\nNama : {nama}\nNo Pelanggan : {nowoc}\nsebesar Rp {nominal}\nperiode : {periode}\nklik link pembayaran resmi :\n{linktagihan}\n\nTerima kasih.'],
  ['tagihan_custom', 'Notifikasi Tagihan Custom',
    'Halo {nama}, tagihan {periode} sebesar Rp {nominal} jatuh tempo {duedate}. Invoice {invoice}. Detail: {linkinvoice}'],
  ['pembayaran_diterima', 'Konfirmasi Pembayaran Diterima',
    'Terima kasih {nama}, pembayaran Rp {nominal} untuk invoice {invoice} ({periode}) sudah kami terima LUNAS pada {tgl}.\nLayanan Anda kembali normal. Sisa tagihan: Rp {remaining}.'],
  ['pembayaran_sebagian', 'Konfirmasi Pembayaran Sebagian',
    'Terima kasih {nama}, pembayaran Rp {nominal} untuk invoice {invoice} sudah kami terima.\nSisa tagihan yang harus dibayar: Rp {remaining}. Mohon dilunasi sebelum {duedate}.'],
  ['pembayaran_custom', 'Konfirmasi Pembayaran Custom',
    'Halo {nama}, pembayaran Rp {nominal} sudah tercatat melalui {payment_method}. Terima kasih.'],
  ['pengingat', 'Pengingat 3 Hari Sebelum Jatuh Tempo',
    '{nama} yang terhormat,\n\nKami ingatkan tagihan internet periode {periode} sebesar Rp {nominal} akan jatuh tempo dalam {date_reminder} hari ({duedate}).\nMohon lakukan pembayaran sebelum tanggal tersebut agar layanan tetap aktif.\nNo. Layanan: {nowoc}\nLink pembayaran: {linktagihan}\n\nTerima kasih.'],
  ['pengingat_custom', 'Pengingat Custom Sebelum Jatuh Tempo',
    'Halo {nama}, tagihan {periode} Rp {nominal} jatuh tempo {duedate} ({date_reminder} hari lagi). Bayar: {linktagihan}'],
  ['jatuh_tempo', 'Info Jatuh Tempo (Hari H)',
    'Halo {nama}, hari ini adalah tanggal jatuh tempo tagihan {periode} sebesar Rp {nominal}.\nMohon segera melakukan pembayaran agar layanan tidak diisolir pada {isoldate}.\nLink pembayaran: {linktagihan}'],
  ['jatuh_tempo_custom', 'Info Jatuh Tempo Custom (Hari H)',
    '{nama}, tagihan {periode} Rp {nominal} jatuh tempo hari ini ({duedate}). Isolir otomatis: {isoldate}.'],
  ['isolir', 'Info Isolir',
    'Halo {nama}, layanan {nowoc} diisolir sementara karena tagihan {periode} sebesar Rp {nominal} belum dibayar (jatuh tempo {duedate}).\nLayanan aktif kembali otomatis setelah pembayaran lunas.\nLink pembayaran: {linktagihan}'],
  ['tanya_isolir_2bulan', 'Tanya Isolir 2 Bulan',
    'Halo {nama}, layanan {nowoc} ({paket}) sudah diisolir sementara karena tagihan belum dibayar lebih dari 2 bulan.\n'
    + 'Jumlah tagihan tertunggak: {jumlahbulan} bulan ({periode_tertunggak})\n'
    + 'Total tunggakan: Rp {tunggakan}\n'
    + 'Tanggal isolir: {isoldate}\n\n'
    + 'Apakah layanan ingin dilanjutkan? Silakan lakukan pembayaran melalui link berikut agar layanan aktif kembali otomatis:\n'
    + '{linktagihan}\n\n'
    + 'Bila sudah tidak ingin melanjutkan, balas pesan ini agar kami proses berhenti langganan. Terima kasih.\n{companyname}'],
  ['pelanggan_baru', 'User & Password Sertai Tambah Pelanggan',
    'Selamat datang {nama} di {companyname}.\n\nLayanan {paket} Anda sudah aktif.\nNo. Layanan: {nowoc}\nUsername PPPoE: {nowoc}\nPassword: {password}\nAlamat: {address}\n\nLink tagihan: {link}\nTerima kasih atas kepercayaan Anda.'],
  ['layanan_aktif', 'Layanan Baru Aktif',
    'Halo {nama}, layanan {paket} dengan nomor {nowoc} sudah aktif sejak {tgl}.\nKelola tagihan Anda di {link}'],
  ['reset_password', 'Reset Password',
    'Halo {nama}, password layanan Anda telah direset menjadi: {password}\nSegera ganti password setelah login.'],
  ['otp', 'Kirim Kode OTP',
    'Kode OTP Anda: {password}. Berlaku 5 menit. Jangan bagikan kode ini kepada siapa pun.'],
  ['checkout_pg', 'Checkout Payment Gateway',
    'Halo {nama}, silakan selesaikan pembayaran tagihan {invoice} sebesar Rp {nominal} melalui link berikut:\n{linkinvoice}'],
  /* ------------------------- Pasang baru & gangguan (permintaan pemilik aplikasi)
     Satu template per TUJUAN pesan, namanya menyebut tujuan itu agar admin tidak
     salah pilih:
       psb_pelanggan        → pesan ke PELANGGAN saat pasang baru
       psb_grup             → pesan ke GRUP PSB saat pasang baru
       psb_web              → pesan ke GRUP PSB untuk pendaftaran dari website
       psb_selesai_pelanggan→ pasang baru SELESAI ke pelanggan
       psb_selesai_grup     → pasang baru SELESAI ke grup PSB
       gangguan_pelanggan   → gangguan baru ke pelanggan
       gangguan_grup        → gangguan baru ke grup gangguan
       gangguan_teknisi     → gangguan baru ke teknisi
       gangguan_web         → laporan gangguan dari web ke grup gangguan
       gangguan_otomatis_grup    → gangguan terdeteksi sistem ke grup gangguan
       gangguan_otomatis_teknisi → gangguan terdeteksi sistem ke teknisi
       gangguan_selesai_pelanggan → gangguan selesai ke pelanggan
       gangguan_selesai_grup      → gangguan selesai ke grup gangguan */
  ['psb_pelanggan', 'Pasang Baru (Pelanggan)',
    'Selamat datang {nama} di {companyname}.\n\nLayanan {paket} Anda sudah aktif.\n'
    + 'No. Layanan: {id}\nUsername PPPoE: {id}\nPassword: {password}\nAlamat: {address}\n'
    + 'Biaya awal: Rp {biayaawal}\n\nJalur jaringan:\nOLT: {olt}\nFIDER: {fider}\nODC: {odc}\nODP: {odp}\n\n'
    + 'Link tagihan: {link}\nTerima kasih atas kepercayaan Anda.'],
  ['psb_grup', 'Pasang Baru (Grup)',
    '[PASANG BARU] {nama}\nNo. Tiket: {noticket}\nNo. Layanan: {id}\nPaket: {paket}\nNo. HP: {nohp}\nAlamat: {address}\n'
    + 'ODP terdekat: {odpterdekat}\nBiaya awal: Rp {biayaawal}\n'
    + 'Jalur: OLT {olt} · FIDER {fider} · ODC {odc} · ODP {odp}\nTeknisi: {teknisi}\n'
    + 'Catatan: {laporan}\n'
    + 'Dibuat: {dateticket} oleh {dibuat}\n\nMohon dijadwalkan pemasangan.'],
  ['psb_web', 'Pasang Baru (Web)',
    '[PENDAFTARAN WEB] {tanggal}\nNama: {nama}\nNo. Identitas: {jenisidentitas} {noidentitas}\n'
    + 'No. HP: {nohp}\nAlamat: {address}\nPaket: {paket}\nArea: {area}\nLokasi peta: {maps}\n'
    + 'ODP terdekat: {odpterdekat}\nBiaya awal: Rp {biayaawal}\nCatatan: {catatan}\n\n'
    + 'Mohon verifikasi & penjadwalan pemasangan.'],
  ['psb_selesai_pelanggan', 'Pasang Baru Selesai (Pelanggan)',
    'Halo {nama}, pemasangan layanan {paket} ({id}) sudah SELESAI dikerjakan teknisi {teknisi} pada {dateticket}.\n'
    + 'Pembayaran: {metodebayar}\nBiaya awal: Rp {biayaawal}\nCatatan: {action}\n\n'
    + 'Terima kasih telah menggunakan layanan {companyname}.'],
  ['psb_selesai_grup', 'Pasang Baru Selesai (Grup)',
    '[PASANG SELESAI] {nama}\nNo. Layanan: {id}\nPaket: {paket}\nAlamat: {address}\nTeknisi: {teknisi}\n'
    + 'Pembayaran: {metodebayar}\nBiaya awal: Rp {biayaawal}\n'
    + 'Jalur: OLT {olt} · FIDER {fider} · ODC {odc} · ODP {odp}\nLaporan: {laporan}\n'
    + 'Selesai: {dateticket}\nDitutup oleh: {updatedby}\n\n{companyname}'],
  ['gangguan_pelanggan', 'Gangguan Baru (Pelanggan)',
    'Halo {nama}, laporan gangguan Anda sudah kami terima.\nNo. Tiket: {noticket}\nTopik: {topik}\n'
    + 'Keluhan: {laporan}\nNo. Layanan: {id}\nStatus: {status}\nEstimasi: {estimasi}\nTeknisi: {teknisi}\n\n'
    + 'Kami akan menghubungi Anda kembali. {companyname}'],
  ['gangguan_grup', 'Gangguan Baru (Grup)',
    '[GANGGUAN BARU] {topik}\nNo. Tiket: {noticket}\nPelanggan: {nama} ({id})\nNo. HP: {nohp}\n'
    + 'Alamat: {address}\nJalur: OLT {olt} · FIDER {fider} · ODC {odc} · ODP {odp}\n'
    + 'Keluhan: {laporan}\nStatus: {status}\nDilaporkan: {dateticket}\n\nMohon segera ditindaklanjuti.'],
  ['gangguan_teknisi', 'Gangguan Baru (Teknisi)',
    'Tiket gangguan untuk teknisi {teknisi}\n\nNo. Tiket: {noticket}\nPelanggan: {nama}\nNo. Layanan: {id}\n'
    + 'No. HP: {nohp}\nTopik: {topik}\nKeluhan: {laporan}\nAlamat: {address}\n'
    + 'Jalur: OLT {olt} · FIDER {fider} · ODC {odc} · ODP {odp}\nEstimasi: {estimasi}\n'
    + 'Dibuat: {dateticket}\n\nMohon ditindaklanjuti.'],
  ['gangguan_selesai_pelanggan', 'Gangguan Selesai (Pelanggan)',
    'Halo {nama}, tiket {noticket} ({topik}) sudah SELESAI ditangani oleh {teknisi} pada {dateticket}.\n'
    + 'Catatan: {action}\n\nTerima kasih telah menggunakan layanan {companyname}.'],
  ['gangguan_selesai_grup', 'Gangguan Selesai (Grup)',
    '[SELESAI] {topik}\nNo. Tiket: {noticket}\nPelanggan: {nama} ({id})\nAlamat: {address}\n'
    + 'Teknisi: {teknisi}\nLaporan: {laporan}\nTindakan: {action}\nSelesai: {dateticket}\n'
    + 'Ditutup oleh: {updatedby}\n\n{companyname}'],
  ['gangguan_web', 'Gangguan Baru (Web)',
    '[LAPORAN WEB] {noticket}\nNama: {nama}\nNo. HP: {nohp}\nNo. Layanan: {id}\nAlamat: {address}\n'
    + 'Topik: {topik}\nKeluhan: {laporan}\nDilaporkan: {dateticket}\n\nMohon segera ditindaklanjuti.'],
  ['gangguan_otomatis_grup', 'Gangguan Baru Otomatis (Grup)',
    '[GANGGUAN OTOMATIS] {noticket}\nPelanggan: {nama} ({id})\nAlamat: {address}\nTopik: {topik}\n'
    + 'Deteksi: {laporan}\nJalur: OLT {olt} · FIDER {fider} · ODC {odc} · ODP {odp}\nWaktu: {dateticket}\n\n'
    + 'Layanan terdeteksi OFFLINE oleh sistem. Mohon dicek.'],
  ['gangguan_otomatis_teknisi', 'Gangguan Baru Otomatis (Teknisi)',
    'Tiket gangguan OTOMATIS untuk teknisi {teknisi}\n\nNo. Tiket: {noticket}\nPelanggan: {nama}\n'
    + 'No. Layanan: {id}\nAlamat: {address}\nDeteksi: {laporan}\n'
    + 'Jalur: OLT {olt} · FIDER {fider} · ODC {odc} · ODP {odp}\nWaktu: {dateticket}\n\n'
    + 'Mohon segera dicek ke lokasi/pelanggan.'],
  ['tiket_baru', 'Tiket Baru ke Teknisi',
    'Tiket baru untuk teknisi {teknisi}\n\nNo. Tiket: {ticketid}\nPelanggan: {nama}\nNo. Layanan: {nowoc}\nTopik: {topik}\nKeluhan: {laporan}\nAlamat: {address}\nTanggal: {dateticket}\nStatus: {status}\n\nMohon ditindaklanjuti.'],
  ['tiket_pelanggan', 'Tiket Dibuat (Notif Pelanggan)',
    'Halo {nama}, laporan Anda sudah kami terima.\nNo. Tiket: {ticketid}\nTopik: {topik}\nKeluhan: {laporan}\nTeknisi: {teknisi}\nStatus: {status}\nKami akan menghubungi Anda kembali.'],
  ['tiket_update', 'Update / Proses Tiket',
    'Update tiket {ticketid}\nPelanggan: {nama}\nTopik: {topik}\nStatus: {status}\nDitangani oleh: {teknisi}\nUpdate: {action}\n\n{companyname}'],
  ['tiket_selesai', 'Tiket Selesai',
    'Halo {nama}, tiket {ticketid} ({topik}) sudah SELESAI ditangani oleh {teknisi} pada {dateticket}.\nTerima kasih telah menggunakan layanan {companyname}.'],
  ['pendaftar_baru_grup', 'Pendaftaran Pasang Baru (Grup Pasang Baru)',
    '[PENDAFTARAN BARU]\nNo. Tiket: {noticket}\nNama: {nama}\nNo. Identitas: {jenisidentitas} {noidentitas}\nNo. HP: {nohp}\nAlamat: {alamat}\nPaket: {paket}\nArea: {area}\nLokasi peta: {maps}\nODP terdekat: {odpterdekat}\nBiaya awal: Rp {biayaawal}\nLaporan: {laporan}\nCatatan: {catatan}\nTeknisi: {teknisi}\nDidaftarkan: {tanggal}\n\nMohon ditindaklanjuti (verifikasi & penjadwalan pemasangan).'],
  ['lapor_gangguan_grup', 'Laporan Gangguan dari Web (Grup Gangguan)',
    '[LAPORAN PELANGGAN]\nNo. Tiket: {ticketid}\nNama: {nama}\nNo. HP: {nohp}\nNo. Layanan: {nowoc}\nAlamat: {address}\nTopik: {topik}\nKeluhan: {laporan}\nDilaporkan: {dateticket}\n\nMohon segera ditindaklanjuti.'],
  ['tiket_pasang', 'Tiket Pasang Baru ke Teknisi',
    'TIKET PEMASANGAN BARU\n\nNo. Tiket: {ticketid}\nPelanggan: {nama}\nPaket: {paket}\nNo. Layanan: {nowoc}\nAlamat: {address}\nTanggal: {dateticket}\nTeknisi: {teknisi}\nCatatan: {laporan}\n\nMohon segera dijadwalkan pemasangan.'],
  ['tiket_pasang_pelanggan', 'Notif Pelanggan Pasang Baru',
    'Halo {nama}, permintaan pemasangan baru Anda sudah kami terima.\nNo. Tiket: {ticketid}\nPaket: {paket}\nTeknisi: {teknisi}\nJadwal survey/pemasangan akan diinformasikan oleh teknisi kami.\nTerima kasih, {companyname}.'],
  ['pengumuman', 'Pengumuman / Broadcast',
    '[PENGUMUMAN] {companyname}\n\n{pesan}\n\nTanggal: {tanggal}\n\nTerima kasih.'],
  ['monitoring_topologi', 'Monitoring Topologi (ODP/ODC/FIDER/OLT)',
    '{pesan}'],

  /* ---- koneksi LAYANAN (monitoring pelanggan) → pelanggan & grup gangguan ---- */
  ['layanan_offline_pelanggan', 'Layanan Tidak Terhubung (Pelanggan)',
    '*PEMBERITAHUAN GANGGUAN LAYANAN*\n'
    + 'Halo {nama}, kami mendeteksi layanan internet Anda *tidak terhubung* ke jaringan kami.\n\n'
    + 'No. Layanan : {id}\n'
    + 'Paket       : {paket}\n'
    + 'Status      : {koneksi}\n'
    + 'Keterangan  : {keterangan_koneksi}\n'
    + 'Sejak       : {offline_sejak}\n'
    + 'Durasi      : {durasi_offline}\n'
    + 'Alamat      : {address}\n\n'
    + 'Langkah awal yang bisa dicoba:\n'
    + '1. Pastikan adaptor listrik perangkat (modem/router) terpasang & menyala.\n'
    + '2. Cabut–pasang adaptor selama 1 menit, lalu tunggu 2–3 menit.\n'
    + '3. Periksa kabel fiber/LOS — bila lampu merah, tim kami akan menangani.\n\n'
    + 'Bila tetap terputus, balas pesan ini atau ketik *GANGGUAN* agar kami buatkan tiket.\n'
    + '— {companyname}'],
  ['layanan_offline_grup', 'Layanan Tidak Terhubung (Grup Gangguan)',
    '*⚠️ LAYANAN TIDAK TERHUBUNG KE ROUTER*\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Paket     : {paket}\n'
    + 'Alamat    : {address}\n'
    + 'No. HP    : {nohp}\n'
    + 'Koneksi   : {koneksi}\n'
    + 'Keterangan: {keterangan_koneksi}\n'
    + 'Sejak     : {offline_sejak}\n'
    + 'Durasi    : {durasi_offline}\n'
    + 'Jalur     : {olt} → {fider} → {odc} → {odp}\n'
    + 'Dicek     : {tanggal} {jam_server}\n\n'
    + 'Mohon ditindaklanjuti.'],

  /* ---- koneksi LAYANAN kembali normal → pelanggan & grup gangguan ---- */
  ['layanan_online_pelanggan', 'Layanan Kembali Terhubung (Pelanggan)',
    '*LAYANAN KEMBALI NORMAL* ✅\n'
    + 'Halo {nama}, layanan internet Anda sudah *kembali terhubung* ke jaringan kami.\n\n'
    + 'No. Layanan : {id}\n'
    + 'Paket       : {paket}\n'
    + 'Status      : {koneksi}\n'
    + 'Durasi gangguan: {durasi_offline}\n'
    + 'Dicek       : {tanggal} {jam_server}\n\n'
    + 'Silakan coba kembali. Bila masih bermasalah, balas pesan ini atau ketik *GANGGUAN*.\n'
    + 'Terima kasih atas kesabarannya — {companyname}'],
  ['layanan_online_grup', 'Layanan Kembali Terhubung (Grup Gangguan)',
    '*✅ LAYANAN KEMBALI TERHUBUNG*\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Paket     : {paket}\n'
    + 'Koneksi   : {koneksi}\n'
    + 'Durasi gangguan: {durasi_offline}\n'
    + 'Jalur     : {olt} → {fider} → {odc} → {odp}\n'
    + 'Dicek     : {tanggal} {jam_server}\n\n'
    + 'Tidak ada tindakan lanjutan yang diperlukan.'],

  /* ---- ROUTER (grup monitoring) ---- */
  ['router_offline_grup', 'Router Tidak Terhubung Internet (Grup Monitoring)',
    '*🔴 ROUTER TIDAK TERHUBUNG*\n'
    + 'Router    : {router}\n'
    + 'Host      : {host}\n'
    + 'Status    : {status_server}\n'
    + 'Keterangan: {pesan}\n'
    + 'Waktu     : {tanggal} {jam_server}\n\n'
    + 'Mohon segera diperiksa — pelanggan pada router ini berpotensi terputus.'],
  ['router_online_grup', 'Router Kembali Terhubung (Grup Monitoring)',
    '*🟢 ROUTER KEMBALI TERHUBUNG*\n'
    + 'Router    : {router}\n'
    + 'Host      : {host}\n'
    + 'Status    : {status_server}\n'
    + 'Keterangan: {pesan}\n'
    + 'Waktu     : {tanggal} {jam_server}\n\n'
    + 'Koneksi router sudah normal kembali.'],
  ['grup_monitoring_server', 'Grup Monitoring Server',
    '[MONITORING SERVER] {status}\nRouter: {router}\nHost: {host}\nPesan: {pesan}\nWaktu: {tanggal} {jam}\n\nMohon segera dicek.'],
  ['berhenti_langganan_grup', 'Grup Berhenti Langganan',
    '[BERHENTI LANGGANAN]\nNama: {nama}\nNo. Layanan: {nowoc}\nAlamat: {address}\nNo. WhatsApp: {nohp}\nAlasan: {alasan}\nModem diambil: {modem}\nSerial Number: {serial}\nTanggal: {tanggal}\n\nMohon diproses (penarikan perangkat & penutupan layanan).'],
  ['tiket_selesai_grup', 'Tiket Selesai Gangguan (Grup)',
    '[SELESAI {ticketid}] Gangguan {topik}\nPelanggan: {nama} ({nowoc})\nAlamat: {address}\nTeknisi: {teknisi}\nLaporan: {laporan}\nSelesai: {dateticket}\nCatatan: {action}\nDitutup oleh: {updatedby}\n\n{companyname}'],
  ['tiket_pasang_selesai_grup', 'Tiket Pasang Baru Selesai (Grup)',
    '[PASANG SELESAI {ticketid}] {nama}\nPaket: {paket}\nNo. Layanan: {nowoc}\nAlamat: {address}\nTeknisi: {teknisi}\nPembayaran: {metodebayar}\nBiaya awal: Rp {biayaawal}\nLaporan: {laporan}\nSelesai: {dateticket}\nCatatan: {action}\nDitutup oleh: {updatedby}\n\n{companyname}'],
  ['tiket_pasang_selesai_pelanggan', 'Tiket Pasang Baru Selesai (Pelanggan)',
    'Halo {nama}, pemasangan layanan {paket} ({nowoc}) sudah SELESAI dikerjakan teknisi {teknisi} pada {dateticket}.\nPembayaran: {metodebayar}\nBiaya awal: Rp {biayaawal}\nCatatan: {action}\n\nTerima kasih telah menggunakan layanan {companyname}.'],
  ['ulang_tahun', 'Ucapan Ulang Tahun',
    'Selamat ulang tahun {nama}! 🎉\nSemoga sehat dan sukses selalu. Terima kasih telah menjadi pelanggan {companyname}.'],
  /* Isi pesan jadwal dibentuk `absensi.teksJadwal()`; template hanya wadah. */
  ['jadwal_kerja_grup', 'Jadwal Kerja Karyawan (Grup Absensi)', '{jadwal}'],
  ['absensi_masuk_grup', 'Absensi Masuk (Grup Absensi)',
    '[ABSEN MASUK]\nKaryawan: {karyawan}{jabatan}\nShift: {shift} ({jam_shift})\nTanggal: {tanggal}\n'
    + 'Jam masuk: {jam}\nStatus: {status}\nKeterangan: {keterangan}\nLokasi: {maps}\n\n'
    + 'Absen dikirim otomatis dari aplikasi.'],
  ['absensi_pulang_grup', 'Absensi Pulang (Grup Absensi)',
    '[ABSEN PULANG]\nKaryawan: {karyawan}{jabatan}\nShift: {shift} ({jam_shift})\nTanggal: {tanggal}\n'
    + 'Jam pulang: {jam}\nStatus: {status}\nKeterangan: {keterangan}\nLembur: {lembur}\nLokasi: {maps}\n\n'
    + 'Absen dikirim otomatis dari aplikasi.'],
  ['pembayaran', 'Konfirmasi Pembayaran (lama)',
    'Terima kasih {{nama}}, pembayaran {{total}} untuk {{nomor}} sudah kami terima. Layanan aktif kembali.'],
  ['gangguan', 'Update Gangguan (lama)',
    'Halo {{nama}}, tiket {{nomor}} sedang ditangani teknisi kami. Estimasi selesai {{sla}}.']
];

/**
 * Apakah admin sudah **mengosongkan data WhatsApp** (template, Otomatis Kirim,
 * tujuan)? Lihat `lib/wa-data.js` (tombol “Kosongkan semua data” di halaman
 * Template Pesan). Selama penanda ini ada, semua seed data WA dilewati supaya
 * data yang sengaja dihapus tidak muncul kembali setiap restart/republish.
 */
function waDikosongkan() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'wa.data_kosong'").get();
    return !!row && String(row.value) === '1';
  } catch (e) {
    return false;
  }
}

/** Pastikan semua template bawaan ada (tanpa menimpa yang sudah diubah). */
function seedTemplateBaru() {
  if (waDikosongkan()) return;
  const ins = db.prepare('INSERT OR IGNORE INTO wa_template (kode, nama, isi) VALUES (?, ?, ?)');
  for (const [kode, nama, isi] of TEMPLATE_DEFAULT) ins.run(kode, nama, isi);

  // Template lama yang isinya masih PERSIS teks bawaan lama diperbarui ke teks
  // bawaan baru (variabel {nama}). Template yang sudah diedit admin tidak disentuh.
  const lama = {
    tagihan_baru: 'Halo {{nama}}, tagihan internet periode {{periode}} sebesar {{total}} jatuh tempo {{jatuh_tempo}}. Nomor invoice {{nomor}}. Terima kasih.',
    pembayaran: 'Terima kasih {{nama}}, pembayaran {{total}} untuk {{nomor}} sudah kami terima. Layanan aktif kembali.',
    gangguan: 'Halo {{nama}}, tiket {{nomor}} sedang ditangani teknisi kami. Estimasi selesai {{sla}}.',
    isolir: 'Halo {{nama}}, layanan {{kode_layanan}} diisolir sementara karena tagihan {{periode}} belum dibayar. Total {{total}}.'
  };
  for (const [kode, teksLama] of Object.entries(lama)) {
    const baru = TEMPLATE_DEFAULT.find(t => t[0] === kode);
    if (!baru) continue;
    db.prepare('UPDATE wa_template SET nama = ?, isi = ? WHERE kode = ? AND TRIM(isi) = ?').run(baru[1], baru[2], kode, teksLama);
  }
}

/**
 * Tambahkan baris **“ODP terdekat: {odpterdekat}”** ke template grup Pasang Baru
 * pada instalasi lama, supaya pesan pasang baru langsung memuat ODP terdekat
 * menurut jalur jalan tanpa admin harus mengedit template lebih dulu.
 *
 * Hanya menambah satu baris di akhir isi template dan hanya bila template itu
 * BELUM memakai variabel `{odp…}`. Isi template lain yang sudah diedit admin
 * tidak diubah. Sekali jalan (penanda `migrasi.template_odp`).
 */
function migrasiTemplateOdp() {
  /* Data WhatsApp sengaja dikosongkan admin → jangan migrasi/seed apa pun. */
  if (waDikosongkan()) return { diubah: 0 };
  if (db.prepare("SELECT value FROM settings WHERE key = 'migrasi.template_odp'").get()) return { diubah: 0 };
  const stmt = db.prepare('UPDATE wa_template SET isi = ? WHERE kode = ?');
  let diubah = 0;
  /* `tiket_pasang_grup` sudah dihapus — pesan grup pasang baru memakai
     `pendaftar_baru_grup` (lihat migrasiHapusTemplateLama). */
  for (const kode of ['pendaftar_baru_grup']) {
    const t = db.prepare('SELECT kode, isi FROM wa_template WHERE kode = ?').get(kode);
    if (!t) continue;
    const isi = String(t.isi || '');
    if (/\{odp[a-z]*\}/i.test(isi)) continue;
    stmt.run(isi.replace(/\s+$/, '') + '\nODP terdekat: {odpterdekat}', kode);
    diubah++;
  }
  db.prepare("INSERT INTO settings (key,value) VALUES ('migrasi.template_odp','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  return { diubah };
}

/**
 * Tambahkan baris **“Pembayaran: {metodebayar}”** ke template pasang selesai
 * (grup & pelanggan) pada instalasi lama, supaya metode pembayaran yang dipilih
 * saat menutup tiket pasang baru ikut terkirim tanpa admin mengedit template.
 *
 * Hanya menambah satu baris, hanya bila template belum memakai `{metodebayar}`,
 * dan hanya sekali jalan (penanda `migrasi.template_metode_bayar`).
 */
function migrasiTemplateMetodeBayar() {
  /* Data WhatsApp sengaja dikosongkan admin → jangan migrasi/seed apa pun. */
  if (waDikosongkan()) return { diubah: 0 };
  if (db.prepare("SELECT value FROM settings WHERE key = 'migrasi.template_metode_bayar'").get()) return { diubah: 0 };
  const targets = ['tiket_pasang_selesai_grup', 'tiket_pasang_selesai_pelanggan', 'tiket_selesai'];
  let diubah = 0;
  for (const kode of targets) {
    const t = db.prepare('SELECT kode, isi FROM wa_template WHERE kode = ?').get(kode);
    if (!t) continue;
    const isi = String(t.isi || '');
    if (/\{metodebayar\}/i.test(isi)) continue;
    // `tiket_selesai` dipakai juga oleh tiket gangguan → hanya tambahkan pada yang
    // sudah memuat penanda pasang baru agar tidak muncul baris kosong di gangguan.
    if (kode === 'tiket_selesai' && !/pasang/i.test(isi)) continue;
    db.prepare('UPDATE wa_template SET isi = ? WHERE kode = ?')
      .run(isi.replace(/\s+$/, '') + '\nPembayaran: {metodebayar}', kode);
    diubah++;
  }
  db.prepare("INSERT INTO settings (key,value) VALUES ('migrasi.template_metode_bayar','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  return { diubah };
}

/**
 * Tambahkan baris **“Biaya awal: Rp {biayaawal}”** ke template grup Pasang Baru
 * pada instalasi lama, supaya biaya awal yang diisi pada form pelanggan baru
 * langsung ikut terkirim ke grup tanpa admin mengedit template lebih dulu.
 *
 * Sama seperti `migrasiTemplateOdp()`: hanya menambah satu baris di akhir isi,
 * hanya bila template belum memakai `{biayaawal}`, dan hanya sekali jalan
 * (penanda `migrasi.template_biaya_awal`). Isi editan admin tidak diubah.
 */
function migrasiTemplateBiayaAwal() {
  /* Data WhatsApp sengaja dikosongkan admin → jangan migrasi/seed apa pun. */
  if (waDikosongkan()) return { diubah: 0 };
  /* Penanda lama (target `tiket_pasang_grup`) tetap dihormati, tetapi template
     grup pasang baru sekarang `pendaftar_baru_grup` → diurus migrasi terpisah
     `migrasiTemplateBiayaAwalGrup()` supaya instalasi lama ikut mendapatkannya. */
  if (db.prepare("SELECT value FROM settings WHERE key = 'migrasi.template_biaya_awal'").get()) return { diubah: 0 };
  const t = db.prepare("SELECT kode, isi FROM wa_template WHERE kode = 'pendaftar_baru_grup'").get();
  let diubah = 0;
  if (t && !/\{biayaawal\}/i.test(String(t.isi || ''))) {
    db.prepare('UPDATE wa_template SET isi = ? WHERE kode = ?')
      .run(String(t.isi || '').replace(/\s+$/, '') + '\nBiaya awal: Rp {biayaawal}', t.kode);
    diubah++;
  }
  db.prepare("INSERT INTO settings (key,value) VALUES ('migrasi.template_biaya_awal','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  return { diubah };
}

/**
 * Tambahkan baris **“Biaya awal: Rp {biayaawal}”** ke `pendaftar_baru_grup` untuk
 * instalasi yang penanda `migrasi.template_biaya_awal`-nya sudah terpakai
 * (dulu hanya menambahkan ke `tiket_pasang_grup` yang sekarang dihapus).
 *
 * Setelah template grup pasang baru dialihkan ke `pendaftar_baru_grup`, biaya
 * awal harus tetap ikut terkirim ke grup. Hanya menambah satu baris & hanya bila
 * belum memakai `{biayaawal}`. Sekali jalan (penanda `migrasi.template_biaya_awal_grup`).
 */
function migrasiTemplateBiayaAwalGrup() {
  /* Data WhatsApp sengaja dikosongkan admin → jangan migrasi/seed apa pun. */
  if (waDikosongkan()) return { diubah: 0 };
  if (db.prepare("SELECT value FROM settings WHERE key = 'migrasi.template_biaya_awal_grup'").get()) return { diubah: 0 };
  const t = db.prepare("SELECT kode, isi FROM wa_template WHERE kode = 'pendaftar_baru_grup'").get();
  let diubah = 0;
  if (t && !/\{biayaawal\}/i.test(String(t.isi || ''))) {
    let isi = String(t.isi || '').replace(/\s+$/, '');
    const baris = 'Biaya awal: Rp {biayaawal}';
    /* Sisipkan tepat setelah baris ODP terdekat bila ada (urutan pesan tetap
       rapi: data lokasi dulu, lalu biaya), kalau tidak ada tambahkan di akhir. */
    const re = /^(.*\{odp(?:terdekat|jarak)?\}.*)$/im;
    if (re.test(isi)) isi = isi.replace(re, (m0) => `${m0}\n${baris}`);
    else isi += `\n${baris}`;
    db.prepare('UPDATE wa_template SET isi = ? WHERE kode = ?').run(isi, t.kode);
    diubah++;
  }
  db.prepare("INSERT INTO settings (key,value) VALUES ('migrasi.template_biaya_awal_grup','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  return { diubah };
}

/**
 * **Hapus template yang sudah tidak dipakai** — “Update Tiket Internal / Group
 * Teknisi” (`tiket_grup`) dan “Tiket Pasang Baru ke Grup” (`tiket_pasang_grup`).
 *
 * Pesan grup yang dulu memakai keduanya DIALIHKAN ke template grup yang tersisa
 * (keputusan pemilik aplikasi):
 *   • grup gangguan   → `lapor_gangguan_grup` (“Laporan Gangguan dari Web”)
 *   • grup pasang baru → `pendaftar_baru_grup` (“Pendaftaran Pasang Baru”)
 *
 * Pemetaan `wa.tpl.<kejadian>` yang masih menunjuk kode lama ikut diperbaiki,
 * supaya pengiriman grup tidak berhenti karena template-nya hilang. Sekali jalan
 * (penanda `migrasi.hapus_template_lama`) dan idempoten.
 */
function migrasiHapusTemplateLama() {
  const PENANDA = 'migrasi.hapus_template_lama';
  if (db.prepare('SELECT value FROM settings WHERE key = ?').get(PENANDA)) return { dihapus: 0, dipetakan: 0 };
  /* Data WhatsApp sengaja dikosongkan admin → jangan migrasi/seed apa pun. */
  if (waDikosongkan()) return { dihapus: 0, dipetakan: 0 };
  const peta = {
    tiket_grup: 'lapor_gangguan_grup',
    tiket_pasang_grup: 'pendaftar_baru_grup'
  };
  let dihapus = 0;
  for (const kode of Object.keys(peta)) {
    dihapus += db.prepare('DELETE FROM wa_template WHERE kode = ?').run(kode).changes;
  }
  /* Pemetaan template per kejadian yang masih menunjuk kode lama. */
  let dipetakan = 0;
  /* Pengecualian: kejadian `tiket_update` dipakai untuk pesan INTERNAL ke teknisi
     (bukan pesan grup), jadi dialihkan ke template `tiket_update`
     (“Update / Proses Tiket”) — bukan ke template grup gangguan. */
  const khusus = { 'wa.tpl.tiket_update': 'tiket_update' };
  const baris = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'wa.tpl.%'").all();
  const ubah = db.prepare('UPDATE settings SET value = ? WHERE key = ?');
  for (const row of baris) {
    const nilai = String(row.value || '').trim();
    if (khusus[row.key] && peta[nilai]) { ubah.run(khusus[row.key], row.key); dipetakan++; continue; }
    const tujuanBaru = peta[nilai];
    if (!tujuanBaru) continue;
    ubah.run(tujuanBaru, row.key);
    dipetakan++;
  }
  setSetting(PENANDA, '1');
  return { dihapus, dipetakan };
}

/**
 * Lengkapi `pendaftar_baru_grup` (template grup Pasang Baru) dengan baris
 * **No. Tiket / Laporan / Teknisi** pada instalasi lama.
 *
 * Setelah template “Tiket Pasang Baru ke Grup” dihapus, pesan grup pasang baru
 * memakai `pendaftar_baru_grup`. Tanpa baris ini pesan untuk TIKET pemasangan
 * kehilangan nomor tiket & laporan. Baris yang variabelnya kosong (mis. pada
 * pendaftaran web) otomatis dibuang oleh `notif.bersihkanBarisKosong()`.
 * Sekali jalan (penanda `migrasi.template_pasang_grup`).
 */
function migrasiTemplatePasangGrup() {
  /* Data WhatsApp sengaja dikosongkan admin → jangan migrasi/seed apa pun. */
  if (waDikosongkan()) return { diubah: 0 };
  if (db.prepare("SELECT value FROM settings WHERE key = 'migrasi.template_pasang_grup'").get()) return { diubah: 0 };
  const t = db.prepare("SELECT kode, isi FROM wa_template WHERE kode = 'pendaftar_baru_grup'").get();
  let diubah = 0;
  if (t) {
    let isi = String(t.isi || '');
    const asli = isi;
    if (!/\{noticket\}/i.test(isi)) {
      const baris = String(isi).split('\n');
      baris.splice(1, 0, 'No. Tiket: {noticket}');
      isi = baris.join('\n');
    }
    if (!/\{laporan\}/i.test(isi)) isi = isi.replace(/\s+$/, '') + '\nLaporan: {laporan}';
    if (!/\{teknisi\}/i.test(isi)) isi = isi.replace(/\s+$/, '') + '\nTeknisi: {teknisi}';
    if (isi !== asli) {
      db.prepare('UPDATE wa_template SET isi = ? WHERE kode = ?').run(isi, t.kode);
      diubah = 1;
    }
  }
  db.prepare("INSERT INTO settings (key,value) VALUES ('migrasi.template_pasang_grup','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  return { diubah };
}

/**
 * **Alihkan template lama → template “Pasang Baru / Gangguan” yang baru.**
 *
 * Permintaan pemilik aplikasi: template harus jelas per TUJUAN (pelanggan, grup
 * PSB, grup gangguan, teknisi, web, otomatis). Instalasi lama masih menunjuk
 * template lama (`pelanggan_baru`, `tiket_pelanggan`, `tiket_grup`, …), jadi
 * pemetaan `wa.tpl.<kejadian>` dipindahkan SEKALI JALAN.
 *
 * Setiap kejadian punya daftar nilai lama sendiri (bukan satu peta global),
 * supaya mis. `pendaftar_baru_grup` tidak salah pindah ke template grup PSB
 * hanya karena kejadian lain juga memakai template yang sama.
 * Nilai yang sudah diubah admin menjadi template lain TIDAK disentuh.
 * Penanda: `migrasi.template_psb_gangguan`.
 */
function migrasiTemplatePsbGangguan() {
  const PENANDA = 'migrasi.template_psb_gangguan';
  if (db.prepare('SELECT value FROM settings WHERE key = ?').get(PENANDA)) return { dipetakan: 0 };
  /* Data WhatsApp sengaja dikosongkan admin → jangan migrasi/seed apa pun. */
  if (waDikosongkan()) return { dipetakan: 0 };
  const peta = {
    /* Nilai `pendaftar_baru_grup`/`tiket_pasang_grup` ikut didaftarkan: pada
       instalasi yang sudah pernah dimigrasi, `wa.tpl.pelanggan_baru` sempat
       menunjuk template GRUP (salah tujuan) — sekarang dikembalikan ke template
       pelanggan yang benar. */
    'wa.tpl.pelanggan_baru': {
      lama: ['pelanggan_baru', 'layanan_aktif', 'pendaftar_baru_grup', 'tiket_pasang_grup', 'psb_grup', 'psb_web'],
      baru: 'psb_pelanggan'
    },
    'wa.tpl.layanan_baru': {
      lama: ['pelanggan_baru', 'layanan_aktif', 'pendaftar_baru_grup', 'tiket_pasang_grup', 'psb_grup', 'psb_web'],
      baru: 'psb_pelanggan'
    },
    'wa.tpl.pelanggan_baru_grup': { lama: ['pendaftar_baru_grup', 'tiket_pasang_grup'], baru: 'psb_grup' },
    'wa.tpl.tiket_pasang_grup': { lama: ['pendaftar_baru_grup', 'tiket_pasang_grup'], baru: 'psb_grup' },
    'wa.tpl.tiket_pemasangan_grup': { lama: ['pendaftar_baru_grup', 'tiket_pasang_grup'], baru: 'psb_grup' },
    'wa.tpl.pendaftar_baru_grup': { lama: ['pendaftar_baru_grup', 'psb_web'], baru: 'psb_web' },
    'wa.tpl.tiket_pelanggan': { lama: ['tiket_pelanggan'], baru: 'gangguan_pelanggan' },
    'wa.tpl.tiket_teknisi': { lama: ['tiket_baru'], baru: 'gangguan_teknisi' },
    'wa.tpl.tiket_gangguan_grup': { lama: ['tiket_grup', 'lapor_gangguan_grup'], baru: 'gangguan_grup' },
    'wa.tpl.tiket_grup': { lama: ['tiket_grup', 'lapor_gangguan_grup'], baru: 'gangguan_grup' },
    'wa.tpl.lapor_gangguan_grup': { lama: ['lapor_gangguan_grup', 'tiket_grup'], baru: 'gangguan_web' },
    'wa.tpl.tiket_selesai': { lama: ['tiket_selesai'], baru: 'gangguan_selesai_pelanggan' },
    'wa.tpl.tiket_selesai_grup': { lama: ['tiket_selesai_grup'], baru: 'gangguan_selesai_grup' },
    'wa.tpl.tiket_pemasangan_selesai': { lama: ['tiket_pasang_selesai_grup'], baru: 'psb_selesai_grup' },
    'wa.tpl.tiket_pemasangan_selesai_pelanggan': {
      lama: ['tiket_pasang_selesai_pelanggan'], baru: 'psb_selesai_pelanggan'
    }
  };
  let dipetakan = 0;
  const ubah = db.prepare('UPDATE settings SET value = ? WHERE key = ?');
  for (const [kunci, aturan] of Object.entries(peta)) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(kunci);
    if (!row) continue;
    const nilai = String(row.value || '').trim();
    if (!aturan.lama.includes(nilai)) continue; // sudah diubah admin → hormati
    if (nilai === aturan.baru) continue;
    ubah.run(aturan.baru, kunci);
    dipetakan++;
  }
  setSetting(PENANDA, '1');
  return { dipetakan };
}

/** Siapkan 5 slot grup WhatsApp (id grup diisi admin lewat halaman integrasi). */
/** Tujuan grup WhatsApp awal (bawaan). Idempoten: INSERT OR IGNORE. */
/**
 * **Katalog variabel pesan WhatsApp bawaan** (`bawaan = 1`).
 *
 * Satu sumber: dipakai `seedWaVariabel()` di sini (mengisi tabel `wa_variabel`
 * dengan INSERT OR IGNORE sehingga instalasi lama ikut mendapatkannya) dan
 * `lib/wa-variabel.js` untuk halaman Template Pesan & Master Data.
 * Nilainya tetap dihitung `lib/notif.variabel()` — jangan menaruh nilai di sini.
 */
const WA_VARIABEL_BAWAAN = [
  ['nama', 'Nama Pelanggan'], ['penerima', 'Penerima Tagihan'], ['paket', 'Paket / Layanan'],
  ['id', 'ID Pelanggan / No Layanan'], ['email', 'Email'],
  ['username', 'Username Akun Pelanggan'],
  ['password', 'Password aplikasi / akun pelanggan'],
  ['passwordpppoe', 'Password PPPoE'], ['passwordticket', 'Password Tiket'],
  ['otp', 'Kode OTP'],
  ['nominal', 'Jumlah Tagihan'], ['sisa', 'Sisa Tagihan'], ['invoice', 'No Invoice'],
  ['pembayaran_url', 'URL Pembayaran'], ['metode_pembayaran', 'Metode Pembayaran'],
  ['periode', 'Periode (mis. November 2026)'], ['tgl', 'Tanggal Hari Ini'], ['thn', 'Tahun'],
  ['date_reminder', 'Jumlah hari pengingat sebelum jatuh tempo'], ['jatuh_tempo', 'Tanggal Jatuh Tempo'],
  ['isolir', 'Tanggal Isolir'],
  ['tunggakan', 'Total Tunggakan (Rp)'], ['jumlahbulan', 'Jumlah Bulan Menunggak'],
  ['periode_tertunggak', 'Daftar Periode Tertunggak'],
  ['invdate', 'Tanggal Invoice'],
  ['companyname', 'Nama Perusahaan'], ['slogan', 'Slogan Perusahaan'],
  ['address', 'Alamat Pelanggan'], ['nohp', 'No HP Pelanggan'],
  ['maps', 'Link Google Maps pelanggan'],
  ['link', 'Alamat Website'], ['linktagihan', 'Link Tagihan Pelanggan'], ['linkinvoice', 'Link Detail Invoice'],
  ['topik', 'Topik Tiket'], ['laporan', 'Laporan Tiket'],
  ['keterangan', 'Keterangan Tiket'], ['idgrup', 'ID Group Maps'],
  ['dateticket', 'Tanggal Tiket Dibuat'], ['noticket', 'No. Tiket'],
  ['urlticket', 'URL Tiket'], ['estimasi', 'Estimasi Perbaikan'],
  ['teknisi', 'Nama Teknisi'], ['status', 'Status Tiket'], ['action', 'Action Tiket'],
  ['hargatiket', 'Harga Tiket'], ['dibuat', 'Dibuat Oleh'],
  ['updatedby', 'Diubah Oleh'],
  /* Jalur jaringan layanan + PORT yang dipakai. */
  ['olt', 'OLT yang dipakai + port ONU (mis. OLT-CKN (port ONU 1/1/1:5))'],
  ['oltnama', 'Nama OLT saja'], ['oltport', 'Port ONU pada OLT'],
  ['fider', 'Fider yang dipakai + port (mis. FIDER-01 (port 3))'],
  ['fidernama', 'Nama fider saja'], ['fiderport', 'Port fider'],
  ['odc', 'ODC yang dipakai + port (mis. ODC-CKN-01 (port 4))'],
  ['odcnama', 'Kode ODC saja'], ['odcport', 'Port ODC'],
  ['odp', 'ODP yang dipakai + port (mis. ODP-CKN-01 (port 2))'],
  ['odpportpakai', 'Port ODP layanan (angka)'],
  ['odpterdekat', 'ODP Terdekat — ringkasan (kode · jarak jalan · waktu · port · rute)'],
  ['odpnama', 'ODP Terdekat — nama'],
  ['odpjarak', 'ODP Terdekat — jarak jalur jalan (mis. 1,24 km)'],
  ['odpjaraklurus', 'ODP Terdekat — jarak garis lurus'],
  ['odpdurasi', 'ODP Terdekat — estimasi waktu tempuh'],
  ['odpport', 'ODP Terdekat — sisa port'],
  ['odpmaps', 'ODP Terdekat — link rute Google Maps'],
  ['odpalasan', 'ODP Terdekat — alasan rekomendasi'],
  ['odpsumber', 'ODP Terdekat — sumber ukuran (jalur jalan / garis lurus)'],
  ['metodebayar', 'Metode Pembayaran Pemasangan (Cash / Transfer — dipilih saat tiket ditutup)'],
  ['biayaawal', 'Biaya Awal / Biaya Pasang Baru (angka, mis. 350.000)'],
  ['biayaawalket', 'Keterangan Biaya Awal'],
  ['e', 'Enter / Baris Baru']
];

/**
 * Isi tabel `wa_variabel` dengan katalog bawaan (INSERT OR IGNORE, idempoten).
 * Label yang sudah diubah admin TIDAK ditimpa.
 */
function seedWaVariabel() {
  const ins = db.prepare(`INSERT OR IGNORE INTO wa_variabel (kode, label, nilai, keterangan, urutan, aktif, bawaan, created_at)
    VALUES (?,?, '', '', ?, 1, 1, ?)`);
  let dibuat = 0;
  WA_VARIABEL_BAWAAN.forEach(([kode, label], i) => { dibuat += ins.run(kode, label, i + 1, nowISO()).changes; });
  return { dibuat };
}

const TUJUAN_WA_DEFAULT = [
  ['semua', 'Semua', 'Grup menerima semua pesan grup (default).'],
  ['tagihan', 'Tagihan', 'Pesan tagihan & pengingat.'],
  ['gangguan', 'Gangguan', 'Tiket gangguan & laporan pelanggan.'],
  ['pasang-baru', 'Pasang Baru', 'Pendaftaran, tiket pemasangan baru.'],
  ['berhenti', 'Berhenti Langganan', 'Pelanggan berhenti langganan / penarikan perangkat.'],
  ['monitoring-server', 'Monitoring Server', 'Peringatan router/perangkat tidak terhubung.'],
  ['absensi', 'Absensi & Jadwal Kerja', 'Jadwal shift karyawan serta absen masuk/pulang.'],
  ['pengumuman', 'Pengumuman', 'Broadcast / informasi umum.']
];

function seedTujuanWa() {
  if (waDikosongkan()) return;
  const ins = db.prepare(`INSERT OR IGNORE INTO wa_tujuan (kode, nama, keterangan, urutan, aktif, bawaan, created_at)
    VALUES (?,?,?,?,1,1,?)`);
  TUJUAN_WA_DEFAULT.forEach(([kode, nama, ket], i) => ins.run(kode, nama, ket, i + 1, nowISO()));
}

/** Daftar tujuan grup aktif (dipakai halaman template & validasi). */
function daftarTujuanWa() {
  return db.prepare('SELECT * FROM wa_tujuan ORDER BY urutan, kode').all();
}

/** Jumlah slot ID grup WhatsApp (10). */
const SLOT_GRUP_WA = 10;

function seedGrupWa() {
  if (db.prepare('SELECT COUNT(*) AS c FROM wa_grup').get().c) return;
  const ins = db.prepare('INSERT INTO wa_grup (nama, id_grup, tujuan, status, keterangan, created_at) VALUES (?,?,?,?,?,?)');
  // 10 slot grup (dulu 5). Slot tambahan diberi nama netral agar admin mudah mengenali.
  for (let i = 1; i <= SLOT_GRUP_WA; i++) ins.run(`Grup ${i}`, '', 'semua', 1, 'Isi ID grup WhatsApp (berakhiran @g.us)', nowISO());
}

/**
 * Pastikan selalu ada 10 baris `wa_grup`. Instalasi lama (5 slot) otomatis
 * mendapat 5 baris tambahan tanpa menghapus/menimpa grup yang sudah diisi.
 */
function pastikanSlotGrupWa() {
  const jumlah = db.prepare('SELECT COUNT(*) AS c FROM wa_grup').get().c;
  if (jumlah >= SLOT_GRUP_WA) return { ditambah: 0 };
  const ins = db.prepare('INSERT INTO wa_grup (nama, id_grup, tujuan, status, keterangan, created_at) VALUES (?,?,?,?,?,?)');
  let ditambah = 0;
  for (let i = jumlah + 1; i <= SLOT_GRUP_WA; i++) {
    ins.run(`Grup ${i}`, '', 'semua', 1, 'Slot tambahan ID grup WhatsApp', nowISO());
    ditambah++;
  }
  return { ditambah };
}

/**
 * Migrasi setelan kirim ke GRUP dari kunci lama ke kunci per-kejadian.
 * Dulu "Tiket Dibuat (Grup)" memakai `wa.otomatis.tiket_grup` dan tiket
 * pemasangan memakai `wa.otomatis.tiket_pemasangan`. Sekarang ada kejadian
 * khusus `tiket_gangguan_grup` & `tiket_pasang_grup`; nilai lama disalin sekali
 * agar instalasi yang sudah mengaktifkannya tidak berhenti mengirim.
 */
function migrasiEventGrupWa() {
  const sudah = db.prepare("SELECT value FROM settings WHERE key = 'wa.ev.migrasi_grup'").get();
  if (sudah) return;
  const baca = (k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;
  if (baca('wa.otomatis.tiket_grup') === '1') {
    db.prepare("INSERT INTO settings (key,value) VALUES ('wa.otomatis.tiket_gangguan_grup','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  }
  if (baca('wa.otomatis.tiket_pemasangan') === '1') {
    db.prepare("INSERT INTO settings (key,value) VALUES ('wa.otomatis.tiket_pasang_grup','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
    db.prepare("INSERT INTO settings (key,value) VALUES ('wa.otomatis.pelanggan_baru_grup','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  }
  db.prepare("INSERT INTO settings (key,value) VALUES ('wa.ev.migrasi_grup','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
}

/**
 * Isi tipe mutasi bawaan (INSERT OR IGNORE per kode) supaya instalasi baru &
 * lama sama-sama punya pilihan “Tipe” saat membuat transaksi stok. Tipe yang
 * sudah diubah admin tidak disentuh (kode sama = dilewati).
 */
function seedTipeMutasi() {
  try {
    const stmt = db.prepare(`INSERT OR IGNORE INTO tipe_mutasi (kode, nama, arah, aktif, keterangan, created_at)
      VALUES (?,?,?,1,'',?)`);
    const ada = db.prepare('SELECT COUNT(*) AS c FROM tipe_mutasi').get().c;
    if (ada) return 0;
    for (const [kode, nama, arah] of TIPE_MUTASI_DEFAULT) stmt.run(kode, nama, arah, nowISO());
    return TIPE_MUTASI_DEFAULT.length;
  } catch (e) {
    return 0;
  }
}

/**
 * Seed master lanjutan (kategori kas, topik lapor, alasan hapus, departemen).
 * Idempoten: kategori/topik memakai INSERT OR IGNORE per kode, alasan hapus &
 * departemen hanya diisi bila tabelnya masih kosong — data yang sudah diubah
 * admin tidak pernah ditimpa.
 */
function seedMasterLanjutan() {
  try {
    const insKategori = db.prepare(`INSERT OR IGNORE INTO kategori_keuangan
      (kode, nama, jenis, aktif, urutan, keterangan) VALUES (?,?,?,1,?,'')`);
    KATEGORI_KEUANGAN_DEFAULT.forEach(([kode, nama, jenis], i) => insKategori.run(kode, nama, jenis, i + 1));

    const insTopik = db.prepare(`INSERT OR IGNORE INTO topik_lapor (kode, nama, aktif, urutan, keterangan) VALUES (?,?,1,?,'')`);
    TOPIK_LAPOR_DEFAULT.forEach(([kode, nama], i) => insTopik.run(kode, nama, i + 1));

    if (!db.prepare('SELECT COUNT(*) AS c FROM alasan_hapus_pelanggan').get().c) {
      /* migrasi dari setting lama `pelanggan.alasan_hapus` (dipisah “|”) */
      const setting = String(getSetting('pelanggan.alasan_hapus', '') || '').trim();
      const daftar = (setting ? setting.split('|') : ['Pindah alamat', 'Berhenti berlangganan', 'Lainnya'])
        .map(x => String(x).trim()).filter(Boolean);
      const ins = db.prepare('INSERT INTO alasan_hapus_pelanggan (nama, aktif, urutan) VALUES (?,1,?)');
      daftar.forEach((nama, i) => ins.run(nama, i + 1));
    }
    if (!db.prepare('SELECT COUNT(*) AS c FROM departemen').get().c) {
      const ins = db.prepare("INSERT INTO departemen (nama, keterangan) VALUES (?,'')");
      DEPARTEMEN_DEFAULT.forEach(nama => ins.run(nama));
    }
    if (!db.prepare('SELECT COUNT(*) AS c FROM jabatan').get().c) {
      const ins = db.prepare("INSERT INTO jabatan (nama, keterangan) VALUES (?,'')");
      JABATAN_DEFAULT.forEach(nama => ins.run(nama));
    }
  } catch (e) { /* master lanjutan opsional */ }
}

function seedMaster() {
  const count = (t) => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
  if (!count('paket')) {
    const insPaket = db.prepare('INSERT INTO paket (nama, kode, kecepatan_down, kecepatan_up, harga, pajak_persen, urutan) VALUES (?, ?, ?, ?, ?, ?, ?)');
    SEED.paket.forEach((p, i) => insPaket.run(...p, i + 1));
  }
  const simple = [['status_pelanggan', 'nama, warna'], ['jenis_pelanggan', 'nama'], ['jenis_identitas', 'nama'],
    ['media_koneksi', 'nama'], ['kategori_barang', 'nama'], ['satuan', 'nama']];
  for (const [table, cols] of simple) {
    if (count(table)) continue;
    const names = cols.split(',').map(s => s.trim());
    const stmt = db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`);
    for (const row of SEED[table]) stmt.run(...row);
  }
  if (!count('rekening_bank')) {
    const stmt = db.prepare('INSERT INTO rekening_bank (nama_bank, nomor, atas_nama) VALUES (?, ?, ?)');
    SEED.rekening_bank.forEach(r => stmt.run(...r));
  }
  if (!count('metode_pembayaran')) {
    const stmt = db.prepare('INSERT INTO metode_pembayaran (nama, kode) VALUES (?, ?)');
    SEED.metode_pembayaran.forEach(r => stmt.run(...r));
  }
  if (!count('gudang')) {
    const stmt = db.prepare('INSERT INTO gudang (kode, nama, lokasi) VALUES (?, ?, ?)');
    SEED.gudang.forEach(r => stmt.run(...r));
  }
  if (!count('wa_akun')) {
    const token = db.prepare("SELECT value FROM settings WHERE key = 'wa.api_key'").get();
    const domain = db.prepare("SELECT value FROM settings WHERE key = 'wa.base_url'").get();
    if (token && token.value && String(token.value).trim()) {
      db.prepare(`INSERT INTO wa_akun (nama, nomor, vendor, tujuan, status, token, domain_api, keterangan, webhook_key, created_at)
        VALUES (?, ?, 'starsender', 'semua', 1, ?, ?, 'Dibuat otomatis dari konfigurasi lama', ?, ?)`)
        .run('Akun Utama', db.prepare("SELECT value FROM settings WHERE key = 'wa.sender'").get()?.value || '',
          String(token.value).trim(), String((domain && domain.value) || 'https://api.starsender.online').replace(/\/$/, ''),
          require('crypto').randomBytes(12).toString('hex'), nowISO());
    }
  }
  /* `SEED.wa_template` = 4 template lama (tagihan_baru/pembayaran/gangguan/isolir).
     Dilewati bila admin sudah mengosongkan data WhatsApp — kalau tidak, keempat
     template itu muncul kembali setiap restart sehingga halaman tidak benar-benar
     kosong (lihat lib/wa-data.js). */
  if (!count('wa_template') && !waDikosongkan()) {
    const stmt = db.prepare('INSERT INTO wa_template (kode, nama, isi) VALUES (?, ?, ?)');
    SEED.wa_template.forEach(r => stmt.run(...r));
  }
  if (!count('users')) {
    db.prepare(`INSERT INTO users (nama, username, pass_hash, role, jabatan, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run('Administrator', 'admin', hashPassword('admin123'), 'admin', 'Administrator', nowISO());
  }
}

/** Tambah kolom yang belum ada pada tabel lama (idempotent). */
function ensureColumns(table, columns) {
  const ada = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
  for (const [name, ddl] of Object.entries(columns)) {
    if (!ada.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
  }
}

/**
 * Migrasi stok berbasis serial.
 * Barang lama bertanda `is_ont = 1` (atau yang punya kolom `serial`) diubah
 * menjadi pelacakan serial, dan setiap serialnya dibuatkan baris
 * `inventaris_serial` sesuai status pemakaian terakhir.
 */
function migrasiSerialInventaris() {
  db.exec(`UPDATE inventaris_item SET tracking = 'serial'
    WHERE tracking <> 'serial' AND (is_ont = 1 OR TRIM(COALESCE(serial, '')) <> '')`);
  const items = db.prepare("SELECT * FROM inventaris_item WHERE tracking = 'serial'").all();
  const cari = db.prepare('SELECT id FROM inventaris_serial WHERE LOWER(serial) = LOWER(?)');
  const ins = db.prepare(`INSERT INTO inventaris_serial
    (item_id, serial, status, layanan_id, pelanggan_id, gudang_id, tanggal_masuk, tanggal_pakai, keterangan, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const hariIni = new Date().toISOString().slice(0, 10);
  for (const it of items) {
    const sn = String(it.serial || '').trim();
    if (!sn || cari.get(sn)) continue;
    const terpasang = String(it.status_pakai || '') === 'terpasang' && it.layanan_id;
    const layanan = it.layanan_id ? db.prepare('SELECT pelanggan_id FROM layanan WHERE id = ?').get(it.layanan_id) : null;
    ins.run(it.id, sn, terpasang ? 'terpasang' : 'tersedia', terpasang ? it.layanan_id : null,
      layanan ? layanan.pelanggan_id : null, it.gudang_id || null,
      String(it.created_at || '').slice(0, 10) || hariIni, terpasang ? hariIni : '', 'Migrasi stok serial lama',
      nowISO());
  }
  // Sinkronkan penanda lama pada barang dengan baris serial yang nyata.
  db.exec(`UPDATE inventaris_item SET status_pakai = 'terpasang',
      layanan_id = (SELECT s.layanan_id FROM inventaris_serial s WHERE s.item_id = inventaris_item.id AND s.status = 'terpasang' LIMIT 1)
    WHERE tracking = 'serial' AND EXISTS (SELECT 1 FROM inventaris_serial s WHERE s.item_id = inventaris_item.id AND s.status = 'terpasang')`);
}

/**
 * Kode pelanggan = nomor layanan.
 * Data lama berformat "PLG/2026/000008" diubah menjadi nomor layanannya
 * (mis. ckn00001) agar sama dengan tampilan di aplikasi & template pesan.
 */
function samakanKodePelanggan() {
  const kodeLib = require('./lib/kode');
  const polaDokumen = /^[A-Za-z]+\/\d{4}\/\d+$/; // PLG/2026/000008, LYN/2026/000002, …
  // DB lama (skema minimal) bisa belum punya kolom area_id → baca kolom yang ada saja.
  const kolomPelanggan = new Set(db.prepare('PRAGMA table_info(pelanggan)').all().map(c => c.name));
  const rows = db.prepare(`SELECT id, kode${kolomPelanggan.has('area_id') ? ', area_id' : ''} FROM pelanggan`).all()
    .map(r => ({ ...r, area_id: r.area_id == null ? null : r.area_id }));

  const dipakaiPelanggan = new Set(rows.map(r => String(r.kode || '').toLowerCase()));
  const dipakaiLayanan = new Set(db.prepare('SELECT kode FROM layanan').all().map(r => String(r.kode || '').toLowerCase()));

  /** Kode berikutnya yang belum dipakai layanan maupun pelanggan. */
  const kodeBebas = (areaId) => {
    let kandidat = kodeLib.kodePelangganBaru(areaId, db);
    for (let i = 0; i < 50; i++) {
      if (!dipakaiPelanggan.has(kandidat.toLowerCase()) && !dipakaiLayanan.has(kandidat.toLowerCase())) return kandidat;
      const prefix = kandidat.replace(/\d+$/, '');
      const nomor = parseInt(String(kandidat).replace(/\D+/g, ''), 10) || 0;
      kandidat = prefix + String(nomor + 1).padStart(5, '0');
    }
    return kandidat;
  };

  const target = rows.filter(r => polaDokumen.test(String(r.kode || '').trim()));
  // Pelanggan yang sudah punya layanan diproses lebih dulu agar nomor layanannya dipakai untuknya.
  target.sort((a, b) => {
    const la = db.prepare('SELECT id FROM layanan WHERE pelanggan_id = ? LIMIT 1').get(a.id) ? 0 : 1;
    const lb = db.prepare('SELECT id FROM layanan WHERE pelanggan_id = ? LIMIT 1').get(b.id) ? 0 : 1;
    return la - lb;
  });

  for (const p of target) {
    const kodeLama = String(p.kode || '').trim();
    const layanan = db.prepare('SELECT id, kode FROM layanan WHERE pelanggan_id = ? ORDER BY id LIMIT 1').get(p.id);
    let kodeBaru = '';

    if (layanan && polaDokumen.test(String(layanan.kode || '').trim())) {
      // Nomor layanan yang masih berformat dokumen ikut dinomori ulang sesuai kode area.
      const baru = kodeBebas(p.area_id);
      try {
        db.prepare('UPDATE layanan SET kode = ? WHERE id = ?').run(baru, layanan.id);
        dipakaiLayanan.delete(String(layanan.kode || '').toLowerCase());
        dipakaiLayanan.add(baru.toLowerCase());
        kodeBaru = baru;
      } catch (err) { /* dibiarkan */ }
    }
    if (!kodeBaru && layanan && String(layanan.kode || '').trim()) kodeBaru = String(layanan.kode).trim();
    if (!kodeBaru) kodeBaru = kodeBebas(p.area_id); // pelanggan tanpa layanan
    if (!kodeBaru || kodeBaru.toLowerCase() === kodeLama.toLowerCase()) continue;
    if (db.prepare('SELECT id FROM pelanggan WHERE LOWER(kode) = LOWER(?) AND id <> ?').get(kodeBaru, p.id)) continue;
    try {
      db.prepare('UPDATE pelanggan SET kode = ? WHERE id = ?').run(kodeBaru, p.id);
      dipakaiPelanggan.delete(kodeLama.toLowerCase());
      dipakaiPelanggan.add(kodeBaru.toLowerCase());
    } catch (err) { /* dibiarkan */ }
  }
}

/**
 * Migrasi data sales lama (yang dulu menempel ke tabel `users`) ke tabel `sales`.
 * Baris sales dibuat dengan id yang SAMA sehingga `pelanggan.sales_id` dan
 * `fee_sales.sales_id` yang sudah ada tetap menunjuk orang yang benar.
 */
function migrasiSales() {
  const kolomPelanggan = new Set(db.prepare('PRAGMA table_info(pelanggan)').all().map(c => c.name));
  const ids = new Set();
  if (kolomPelanggan.has('sales_id')) {
    for (const r of db.prepare('SELECT DISTINCT sales_id FROM pelanggan WHERE sales_id IS NOT NULL').all()) ids.add(r.sales_id);
  }
  for (const r of db.prepare('SELECT DISTINCT sales_id FROM fee_sales WHERE sales_id IS NOT NULL').all()) ids.add(r.sales_id);
  for (const r of db.prepare('SELECT DISTINCT sales_id FROM penjualan WHERE sales_id IS NOT NULL').all()) ids.add(r.sales_id);

  for (const id of ids) {
    if (!id || db.prepare('SELECT id FROM sales WHERE id = ?').get(id)) continue;
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) continue;
    try {
      db.prepare(`INSERT INTO sales (id, kode, nama, telepon, email, alamat, fee_tipe, fee_nilai, aktif, catatan, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(u.id, u.username || '', u.nama, u.telepon || '', u.email || '', '',
        u.fee_tipe || 'nominal', Number(u.fee_nilai || 0), 1, 'Dimigrasikan dari data pengguna', nowISO());
    } catch (err) { /* dibiarkan */ }
  }
}

/**
 * Shift kerja bawaan (permintaan pemilik aplikasi):
 *   pagi 08:00–18:00 · middle 11:00–21:00 · siang 13:00–22:00 · malam 21:00–08:00.
 * `INSERT OR IGNORE` per kode → shift yang sudah diedit admin tidak ditimpa.
 */
const SHIFT_DEFAULT = [
  ['pagi', 'Shift Pagi', '08:00', '18:00', 0, 'sky', 1],
  ['middle', 'Shift Middle', '11:00', '21:00', 0, 'violet', 2],
  ['siang', 'Shift Siang', '13:00', '22:00', 0, 'amber', 3],
  ['malam', 'Shift Malam', '21:00', '08:00', 1, 'slate', 4]
];

function seedShift() {
  const ins = db.prepare(`INSERT OR IGNORE INTO shift
    (kode, nama, jam_masuk, jam_pulang, lintas_hari, warna, urutan, aktif, created_at)
    VALUES (?,?,?,?,?,?,?,1,?)`);
  for (const [kode, nama, masuk, pulang, lintas, warna, urutan] of SHIFT_DEFAULT) {
    ins.run(kode, nama, masuk, pulang, lintas, warna, urutan, nowISO());
  }
}

/**
 * **Daftar Otomatis Kirim bawaan** (dipindah dari hardcode `routes/wa-template.js`).
 *
 * Urutan: [kode, nama, pemicu, sasaran, tujuan, templateBawaan]
 *   - pemicu   = kejadian nyata yang dipancarkan aplikasi (lib/wa-otomatis.PEMICU)
 *   - sasaran  = pelanggan | grup | teknisi
 *   - template = kode template bawaan (kosong = pakai pemetaan lama)
 */
const WA_OTOMATIS_BAWAAN = [
  ['tagihan_baru', 'Buat Tagihan', 'tagihan_baru', 'pelanggan', '', 'tagihan_baru'],
  ['pelanggan_baru', 'Pelanggan Baru', 'pelanggan_baru', 'pelanggan', '', 'psb_pelanggan'],
  ['pelanggan_baru_grup', 'Pelanggan Baru (Grup Pasang Baru)', 'pelanggan_baru', 'grup', 'pasang-baru', 'psb_grup'],
  ['layanan_baru', 'Layanan Baru Aktif', 'layanan_baru', 'pelanggan', '', 'psb_pelanggan'],
  ['pembayaran_gateway', 'Pembayaran Gateway', 'pembayaran_gateway', 'pelanggan', '', 'pembayaran_diterima'],
  ['pembayaran_diterima', 'Pembayaran Diterima', 'pembayaran_diterima', 'pelanggan', '', 'pembayaran_diterima'],
  ['jatuh_tempo', 'Jatuh Tempo', 'jatuh_tempo', 'pelanggan', '', 'jatuh_tempo'],
  ['pengingat', 'Pengingat', 'pengingat', 'pelanggan', '', 'pengingat'],
  ['pendaftar_baru_grup', 'Pendaftaran Pasang Baru (Grup)', 'pendaftar_baru', 'grup', 'pasang-baru', 'psb_web'],
  ['lapor_gangguan_grup', 'Laporan Gangguan dari Web (Grup)', 'lapor_gangguan', 'grup', 'gangguan', 'gangguan_web'],
  ['berhenti_langganan_grup', 'Berhenti Langganan (Grup)', 'berhenti_langganan', 'grup', 'berhenti', 'berhenti_langganan_grup'],
  ['pengumuman', 'Pengumuman / Broadcast', 'pengumuman', 'grup', 'pengumuman', 'pengumuman'],
  ['monitoring_server_grup', 'Monitoring Server (Router Tidak Terhubung)', 'monitoring_server', 'grup', 'monitoring-server', 'grup_monitoring_server'],
  ['isolir', 'Isolir', 'isolir', 'pelanggan', '', 'isolir'],
  ['tanya_isolir_2bulan', 'Tanya Isolir 2 Bulan (menunggak > 2 bulan)', 'tanya_isolir_2bulan', 'pelanggan', '', 'tanya_isolir_2bulan'],
  ['ulang_tahun', 'Ulang Tahun', 'ulang_tahun', 'pelanggan', '', 'ulang_tahun'],
  ['tiket_teknisi', 'Tiket Dibuat (Teknisi)', 'tiket_baru', 'teknisi', '', 'gangguan_teknisi'],
  ['tiket_pelanggan', 'Tiket Dibuat (Pelanggan)', 'tiket_baru', 'pelanggan', '', 'gangguan_pelanggan'],
  ['tiket_gangguan_grup', 'Tiket Gangguan Baru (Grup)', 'tiket_baru', 'grup', 'gangguan', 'gangguan_grup'],
  ['tiket_pasang_grup', 'Tiket Pasang Baru (Grup)', 'tiket_baru', 'grup', 'pasang-baru', 'psb_grup'],
  ['tiket_grup', 'Update Tiket (Grup)', 'tiket_update', 'grup', 'gangguan', 'gangguan_grup'],
  ['tiket_pemasangan', 'Tiket Pasang Baru', 'tiket_baru', 'teknisi', '', 'tiket_pasang'],
  ['tiket_update', 'Tiket Update', 'tiket_update', 'teknisi', '', 'tiket_update'],
  ['tiket_update_pelanggan', 'Tiket Update (Pelanggan)', 'tiket_update', 'pelanggan', '', 'tiket_update'],
  ['tiket_selesai', 'Tiket Selesai', 'tiket_selesai', 'pelanggan', '', 'gangguan_selesai_pelanggan'],
  ['tiket_selesai_grup', 'Tiket Selesai Gangguan (Grup)', 'tiket_selesai', 'grup', 'gangguan', 'gangguan_selesai_grup'],
  ['tiket_pemasangan_selesai', 'Tiket Pasang Baru Selesai (Grup)', 'tiket_selesai', 'grup', 'pasang-baru', 'psb_selesai_grup'],
  ['tiket_pemasangan_selesai_pelanggan', 'Tiket Pasang Baru Selesai (Pelanggan)', 'tiket_selesai', 'pelanggan', '', 'psb_selesai_pelanggan'],
  ['gangguan_otomatis_grup', 'Gangguan Otomatis Terdeteksi (Grup Gangguan)', 'gangguan_otomatis', 'grup', 'gangguan', 'gangguan_otomatis_grup'],
  ['gangguan_otomatis_teknisi', 'Gangguan Otomatis Terdeteksi (Teknisi)', 'gangguan_otomatis', 'teknisi', '', 'gangguan_otomatis_teknisi'],
  /* Baris contoh TAMBAHAN: dikirim HANYA lewat tombol “Kirim sekarang” —
     memperlihatkan cara membuat aturan sendiri tanpa mengubah kode. */
  ['contoh_pemberitahuan', 'Contoh: Pemberitahuan Tambahan (manual)', 'manual', 'pelanggan', '', 'pengumuman', 0]
];

/**
 * Seed tabel `wa_otomatis` dari daftar bawaan.
 * `INSERT OR IGNORE` per kode → perubahan admin (nama/aktif/template/tujuan)
 * TIDAK ditimpa saat restart. Nilai awal `aktif`/`template`/`tujuan` diambil
 * dari settings lama (`wa.otomatis.*`, `wa.tpl.*`, `wa.tujuan.*`) supaya
 * instalasi yang sudah berjalan tidak berubah perilakunya.
 */
function seedWaOtomatis() {
  if (waDikosongkan()) return;
  const ins = db.prepare(`INSERT OR IGNORE INTO wa_otomatis
    (kode, nama, pemicu, sasaran, tujuan, template, aktif, keterangan, urutan, bawaan, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const cariSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
  const nilai = (kunci, cadangan) => {
    const row = cariSetting.get(kunci);
    return row && row.value !== '' ? row.value : cadangan;
  };
  WA_OTOMATIS_BAWAAN.forEach(([kode, nama, pemicu, sasaran, tujuan, tpl, bawaan], i) => {
    const aktif = nilai(`wa.otomatis.${kode}`, '0') === '1' ? 1 : 0;
    const tplDipakai = nilai(`wa.tpl.${kode}`, tpl || '');
    const tj = nilai(`wa.tujuan.${kode}`, tujuan || 'semua');
    /* Entri ke-7 (opsional) = 0 menandai aturan TAMBAHAN contoh; selain itu
       dianggap aturan BAWAAN (tidak boleh dihapus). */
    const bendera = bawaan == null ? 1 : Number(bawaan);
    ins.run(kode, nama, pemicu, sasaran, tj, tplDipakai, aktif,
      bendera === 0 ? 'Contoh aturan TAMBAHAN — kirim dengan tombol “Kirim sekarang”.' : '',
      (i + 1) * 10, bendera, nowISO());
  });
}

/** Kode unik 3 digit per layanan (dipakai pada kolom Kode Unik). */
function seedKodeUnik() {  const kosong = db.prepare('SELECT id FROM layanan WHERE kode_unik IS NULL OR kode_unik = 0').all();
  if (!kosong.length) return;
  const dipakai = new Set(db.prepare('SELECT kode_unik FROM layanan').all().map(r => r.kode_unik));
  const set = db.prepare('UPDATE layanan SET kode_unik = ? WHERE id = ?');
  for (const row of kosong) {
    let kode = 0;
    for (let i = 0; i < 60; i++) {
      const c = 100 + Math.floor(Math.random() * 900);
      if (!dipakai.has(c)) { kode = c; break; }
    }
    if (!kode) kode = 100 + (row.id % 900);
    dipakai.add(kode);
    set.run(kode, row.id);
  }
}

let ready = false;
function bootstrap() {
  if (ready) return;
  const run = db.transaction(() => {
    db.exec(SCHEMA);
    ensureColumns('layanan', {
      kode_unik: 'INTEGER NOT NULL DEFAULT 0',
      kode_unik_aktif: 'INTEGER NOT NULL DEFAULT 1',
      kode_unik_manual: 'INTEGER NOT NULL DEFAULT 0',
      mode_user: "TEXT NOT NULL DEFAULT 'pppoe'",
      tipe_ip: "TEXT NOT NULL DEFAULT 'dhcp'",
      local_address: "TEXT DEFAULT ''",
      remote_address: "TEXT DEFAULT ''",
      mac_address: "TEXT DEFAULT ''",
      billing_tipe: "TEXT NOT NULL DEFAULT 'pascabayar'",
      bulan_jatuh_tempo: "TEXT NOT NULL DEFAULT 'sesuai-periode'",
      penyesuaian_jatuh_tempo: "TEXT NOT NULL DEFAULT 'tetap'",
      ppn: 'INTEGER NOT NULL DEFAULT 0',
      kirim_tagihan: 'INTEGER NOT NULL DEFAULT 1',
      buat_tagihan_saat_simpan: 'INTEGER NOT NULL DEFAULT 0',
      catatan_item: "TEXT DEFAULT ''",
      auto_isolir: 'INTEGER NOT NULL DEFAULT 0',
      maks_hari_isolir: 'INTEGER NOT NULL DEFAULT 0',
      // Hari isolir tetap setiap bulan (1–31). 0 = pakai jatuh tempo + maks_hari_isolir.
      isolir_tanggal: 'INTEGER NOT NULL DEFAULT 0',
      /* Bulan pertama isolir berlaku — WAJIB di ensureColumns: kalau hanya di
         SCHEMA, DB live 500 saat query menyebut kolom ini. */
      isolir_mulai: "TEXT DEFAULT ''",
      aksi_isolir: "TEXT NOT NULL DEFAULT 'change-profile'",
      acs_id: 'INTEGER',
      device_id: "TEXT DEFAULT ''",
      serial_number: "TEXT DEFAULT ''",
      olt_port: "TEXT DEFAULT ''",
      port_odp: 'INTEGER',
      odc_id: 'INTEGER',
      item_ont_id: 'INTEGER',
      profile_router: "TEXT NOT NULL DEFAULT 'default'",
      profil_label: "TEXT DEFAULT ''",
      // Media koneksi LAN: nama hub/switch & nomor port yang dipakai pelanggan.
      nama_hub: "TEXT DEFAULT ''",
      port_hub: "TEXT DEFAULT ''",
      ip_statis: "TEXT DEFAULT ''",
      sinkron_status: "TEXT NOT NULL DEFAULT 'belum'",
      sinkron_at: 'TEXT',
      sinkron_pesan: "TEXT DEFAULT ''",
      koneksi_status: "TEXT NOT NULL DEFAULT 'belum'",
      koneksi_at: 'TEXT',
      koneksi_pesan: "TEXT DEFAULT ''",
      // Sejak kapan layanan terdeteksi offline (dipakai ambang tiket otomatis).
      offline_sejak: "TEXT DEFAULT ''",
      // Aksi isolir disable-pppoe menonaktifkan seluruh secret milik pelanggan;
      // tanda ini dipakai agar saat isolir dibuka secret-nya diaktifkan kembali.
      secret_diisolir: 'INTEGER NOT NULL DEFAULT 0'
    });
    ensureColumns('paket', { profil_router: "TEXT DEFAULT ''" });
    /* Konten website: kolom ikon (kunci ikon SVG) & cta (teks tombol) dipakai
       jenis `ikon`/`langkah`/`banner` pada tampilan website publik. */
    ensureColumns('situs_konten', { ikon: "TEXT DEFAULT ''", cta: "TEXT DEFAULT ''" });
    /* Halaman website buatan admin: label menu singkat (mis. “RITEL”). */
    ensureColumns('situs_halaman', { menu_label: "TEXT DEFAULT ''" });
    // ODP: port pada ODC induk (tidak boleh bentrok & tidak boleh melebihi port_total ODC).
    ensureColumns('odp', { odc_port: 'INTEGER' });
    // OLT: jumlah PON, tipe GPON/EPON, vendor lain (isi manual), arah jalur fider.
    ensureColumns('olt', {
      vendor_lain: "TEXT DEFAULT ''",
      tipe_olt: "TEXT NOT NULL DEFAULT 'gpon'",
      jumlah_pon: 'INTEGER NOT NULL DEFAULT 0',
      arah_jalur_fider: "TEXT DEFAULT ''"
    });
    // ODC terhubung ke FIDER + port fider (maksimal sesuai fider.jumlah_port).
    ensureColumns('odc', { fider_id: 'INTEGER', port_fider: 'INTEGER' });
    // Saldo wallet pelanggan (topup via payment gateway).
    ensureColumns('pelanggan', { saldo: 'INTEGER NOT NULL DEFAULT 0' });
    // Biaya awal / biaya pasang baru pelanggan (informasi + variabel WA {biayaawal}).
    ensureColumns('pelanggan', {
      biaya_awal: 'INTEGER NOT NULL DEFAULT 0',
      biaya_awal_ket: "TEXT DEFAULT ''"
    });
    // Payment gateway: masa berlaku dalam HARI (dulu jam). Nilai lama dikonversi.
    ensureColumns('payment_gateway', {
      expired_hari: 'INTEGER NOT NULL DEFAULT 0',
      /* Public key (PEM) — dipakai Winpay SNAP untuk memverifikasi signature
         callback yang dikirim Winpay ke /webhook/payment/winpay. */
      public_key: "TEXT DEFAULT ''"
    });
    // Kode unik ikut disimpan di tagihan supaya total invoice = harga + kode unik
    // (mis. 10.000 + 512 = 10.512) dan tidak berubah walau kode unik layanan diganti.
    ensureColumns('tagihan', { kode_unik: 'INTEGER NOT NULL DEFAULT 0' });
    // Detail transaksi payment gateway (JSON): jenis QRIS/VA, nomor Virtual
    // Account, channel bank, trxId & contractId. Nomor VA tidak bisa dihitung
    // ulang dari contractId, jadi wajib disimpan agar bisa ditampilkan lagi dan
    // dipakai saat mengecek status pembayaran / mencocokkan callback.
    ensureColumns('tagihan', { pg_meta: "TEXT DEFAULT ''" });
    ensureColumns('topup_saldo', { pg_meta: "TEXT DEFAULT ''" });
    ensureColumns('pelanggan', { sales_id: 'INTEGER', created_at: 'TEXT' });
    ensureColumns('area', { operator_id: 'INTEGER' });
    ensureColumns('penjualan', { penjual_id: 'INTEGER', sales_id: 'INTEGER' });
    ensureColumns('wa_grup', { default_pengingat: 'INTEGER NOT NULL DEFAULT 0' });
    // Rekening bank hasil integrasi mutasi (Moota): simpan kode rekening vendor
    // supaya menarik mutasi berulang tidak membuat baris rekening baru.
    ensureColumns('rekening_bank', { kode_vendor: "TEXT DEFAULT ''", vendor: "TEXT DEFAULT ''" });
    // Base URL API per integrasi mutasi (vendor berbeda punya host API berbeda).
    ensureColumns('integrasi_mutasi', { base_url: "TEXT DEFAULT ''" });
    ensureColumns('pesan_antrian', {
      tujuan_akun: "TEXT DEFAULT 'pengumuman'",
      kejadian: "TEXT DEFAULT ''",
      area_id: 'INTEGER'
    });
    // Invoice yang memakai harga promo → simpan promo_id agar badge & rincian benar.
    ensureColumns('tagihan', { promo_id: 'INTEGER' });
    /* Promo bayar langsung (Paket Tahunan / Bulanan): jenis + total manual, dan
       ringkasan penerapannya (jumlah invoice & total yang benar-benar dibayar). */
    ensureColumns('promo', {
      jenis: "TEXT NOT NULL DEFAULT 'diskon'",
      harga_total: 'INTEGER NOT NULL DEFAULT 0'
    });
    ensureColumns('promo_langganan', {
      jenis: "TEXT NOT NULL DEFAULT 'diskon'",
      harga_total: 'INTEGER NOT NULL DEFAULT 0',
      jumlah_tagihan: 'INTEGER NOT NULL DEFAULT 0',
      total_dibayar: 'INTEGER NOT NULL DEFAULT 0'
    });
    /* Absensi: shift & jadwal, waktu check-in/out lengkap, lokasi + foto,
       hitungan telat/pulang cepat/lembur, dan keterangan status. */
    ensureColumns('absensi', {
      shift_id: 'INTEGER',
      jadwal_id: 'INTEGER',
      masuk_at: 'TEXT',
      pulang_at: 'TEXT',
      telat_menit: 'INTEGER NOT NULL DEFAULT 0',
      pulang_cepat_menit: 'INTEGER NOT NULL DEFAULT 0',
      lembur_menit: 'INTEGER NOT NULL DEFAULT 0',
      lokasi_masuk: "TEXT DEFAULT ''",
      lokasi_pulang: "TEXT DEFAULT ''",
      foto_masuk: "TEXT DEFAULT ''",
      foto_pulang: "TEXT DEFAULT ''",
      keterangan: "TEXT DEFAULT ''",
      sumber: "TEXT DEFAULT 'manual'"
    });
    // Topup wallet: metode pembayaran + bukti (saat ditandai lunas manual).
    ensureColumns('topup_saldo', {
      metode_kode: "TEXT DEFAULT ''",
      bukti: "TEXT DEFAULT ''",
      bukti_nama: "TEXT DEFAULT ''"
    });
    // Pembayaran: bukti transfer/foto kwitansi (URL media) + nama berkas aslinya.
    ensureColumns('pembayaran', {
      bukti: "TEXT DEFAULT ''",
      bukti_nama: "TEXT DEFAULT ''"
    });
    // Tiket pasang baru: kendala pemasangan (alasan tidak bisa dipasang) — dipakai
    // dashboard Monitoring Tiket Pasang Baru.
    ensureColumns('tiket', {
      kendala: "TEXT DEFAULT ''",
      // Metode pembayaran yang dipilih saat pemasangan selesai (cash/transfer/…).
      metode_bayar: "TEXT DEFAULT ''",
      // Password tiket (variabel WA {passwordticket}) — dipakai pelanggan saat
      // menanyakan status tiket. Dibuat acak saat tiket dibuat.
      password: "TEXT DEFAULT ''"
    });
    // Mutasi stok: nama petugas yang mengambil/mengeluarkan barang + kaitan ke
    // transaksi stok (Master Data → Mutasi Stok) agar barisnya bisa dibalik saat
    // transaksi diedit/dihapus.
    ensureColumns('stok_mutasi', { petugas: "TEXT DEFAULT ''", transaksi_id: 'INTEGER' });
    ensureColumns('users', {
      punya_akun: 'INTEGER NOT NULL DEFAULT 1',
      nik: "TEXT DEFAULT ''",
      jenis_kelamin: "TEXT DEFAULT ''",
      tempat_lahir: "TEXT DEFAULT ''",
      tanggal_lahir: "TEXT DEFAULT ''",
      alamat: "TEXT DEFAULT ''",
      pendidikan: "TEXT DEFAULT ''",
      departemen: "TEXT DEFAULT ''",
      status_karyawan: "TEXT NOT NULL DEFAULT 'tetap'",
      tanggal_masuk: "TEXT DEFAULT ''",
      tanggal_keluar: "TEXT DEFAULT ''",
      tunjangan_jabatan: 'INTEGER NOT NULL DEFAULT 0',
      tunjangan_transport: 'INTEGER NOT NULL DEFAULT 0',
      tunjangan_lain: 'INTEGER NOT NULL DEFAULT 0',
      potongan_bpjs: 'INTEGER NOT NULL DEFAULT 0',
      potongan_lain: 'INTEGER NOT NULL DEFAULT 0',
      bank: "TEXT DEFAULT ''",
      rekening: "TEXT DEFAULT ''",
      npwp: "TEXT DEFAULT ''",
      deskripsi_kerja: "TEXT DEFAULT ''",
      catatan_karyawan: "TEXT DEFAULT ''"
    });
    ensureColumns('users', { fee_tipe: "TEXT NOT NULL DEFAULT 'persen'", fee_nilai: 'REAL NOT NULL DEFAULT 0' });
    /* Akun pengguna aplikasi untuk pelanggan (role 'pelanggan'):
       `pelanggan_id` menautkan akun ke baris pelanggan sehingga akun itu bisa
       masuk ke Portal Pelanggan memakai username & password yang diisi admin
       pada form pelanggan baru. */
    ensureColumns('users', { pelanggan_id: 'INTEGER' });
    ensureColumns('portal_sesi', { jenis: "TEXT NOT NULL DEFAULT 'akun'" });
    ensureColumns('portal_otp', { jenis: "TEXT NOT NULL DEFAULT 'akun'" });
    ensureColumns('tiket', {
      sumber: "TEXT NOT NULL DEFAULT 'admin'",
      created_by: "TEXT DEFAULT ''",
      wa_grup_at: 'TEXT',
      wa_grup_status: "TEXT DEFAULT ''",
      wa_grup_pesan: "TEXT DEFAULT ''",
      /* Notifikasi WhatsApp MANUAL ke pelanggan dari Monitoring Tiket Pasang Baru
         (tombol “Kirim ke pelanggan” / “Jangan kirim”). Wajib di ensureColumns —
         kalau hanya di SCHEMA, DB live 500 saat query menyebut kolom ini. */
      wa_pelanggan_at: 'TEXT',
      wa_pelanggan_status: "TEXT DEFAULT ''",
      wa_pelanggan_pesan: "TEXT DEFAULT ''",
      wa_pelanggan_by: "TEXT DEFAULT ''"
    });
    ensureColumns('pelanggan', { tanggal_lahir: "TEXT DEFAULT ''" });
    ensureColumns('pendaftar', {
      koordinat: "TEXT DEFAULT ''",
      sumber: "TEXT DEFAULT 'web'",
      nomor_identitas: "TEXT DEFAULT ''",
      jenis_identitas_id: 'INTEGER'
    });
    ensureColumns('inventaris_item', {
      tracking: "TEXT NOT NULL DEFAULT 'quantity'",
      is_ont: 'INTEGER NOT NULL DEFAULT 0',
      status_pakai: "TEXT NOT NULL DEFAULT 'tersedia'",
      layanan_id: 'INTEGER'
    });
    ensureColumns('wa_chat_pesan', {
      /* `terjawab` menandai pesan masuk yang benar-benar dijawab mesin/FAQ;
         pesan bertanda 0 dipakai halaman Analitik sebagai “calon FAQ”. */
      terjawab: 'INTEGER NOT NULL DEFAULT 1'
    });
    ensureColumns('wa_chat', {
      menunggu: "TEXT DEFAULT ''",
      ai_aktif: 'INTEGER NOT NULL DEFAULT 1',
      diambil_oleh: "TEXT DEFAULT ''",
      diambil_at: 'TEXT'
    });
    ensureColumns('wa_akun', {
      device_token: "TEXT DEFAULT ''",
      widget_status: 'INTEGER NOT NULL DEFAULT 0',
      widget_script_url: "TEXT DEFAULT ''",
      widget_kanal: "TEXT NOT NULL DEFAULT 'web-app'",
      widget_lokasi: "TEXT NOT NULL DEFAULT 'depan-log'"
    });
    ensureColumns('mikrotik', {
      // Monitoring server: pesan pemeriksaan terakhir & kapan WA terakhir dikirim.
      terakhir_pesan: "TEXT DEFAULT ''",
      terakhir_wa_at: 'TEXT',
      integrasi: "TEXT NOT NULL DEFAULT 'router'",
      hotspot: 'INTEGER NOT NULL DEFAULT 0',
      cache_aktif: 'INTEGER NOT NULL DEFAULT 1',
      cache_sync_user: 'INTEGER NOT NULL DEFAULT 1',
      cache_monitor: 'INTEGER NOT NULL DEFAULT 1',
      cache_secret: 'INTEGER NOT NULL DEFAULT 1',
      cache_profile: 'INTEGER NOT NULL DEFAULT 1',
      cache_active: 'INTEGER NOT NULL DEFAULT 1',
      ttl_secret: 'INTEGER NOT NULL DEFAULT 300',
      ttl_profile: 'INTEGER NOT NULL DEFAULT 1800',
      ttl_active: 'INTEGER NOT NULL DEFAULT 60',
      tunnel_tipe: "TEXT NOT NULL DEFAULT 'none'",
      tunnel_catatan: "TEXT DEFAULT ''",
      sni_host: "TEXT DEFAULT ''",
      timeout_ms: 'INTEGER NOT NULL DEFAULT 9000'
    });
    const setStmt = db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = CASE WHEN settings.value = '' THEN excluded.value ELSE settings.value END`);
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) setStmt.run(k, v);
    seedMaster();
    seedMasterLanjutan();
    seedTipeMutasi();
    seedWaVariabel();
    seedKodeUnik();
    seedTemplateBaru();
    /* Hapus template yang sudah tidak dipakai + alihkan pemetaan kejadiannya
       SEBELUM migrasi template lain supaya migrasi berikutnya bekerja pada
       template yang benar-benar masih ada. */
    migrasiHapusTemplateLama();
    migrasiTemplateOdp();
    migrasiTemplateBiayaAwal();
    migrasiTemplateBiayaAwalGrup();
    migrasiTemplatePasangGrup();
    migrasiTemplatePsbGangguan();
    migrasiTemplateMetodeBayar();
    seedGrupWa();
    seedTujuanWa();
    migrasiEventGrupWa();
    migrasiSerialInventaris();
    samakanKodePelanggan();
    migrasiSales();
    migrasiOperatorArea();
    migrasiIntegrasiMutasi();
    migrasiMutasiVendorBaru();
    pastikanSecretMutasi();
    migrasiPaymentGateway();
    pastikanSlotGrupWa();
    migrasiExpiredHariGateway();
    /* Desain website publik baru: sesuaikan judul seksi paket bawaan lama
       (hanya bila admin belum mengubahnya). */
    migrasiTampilanMarket();
    migrasiSubtabPaket();
    /* Role teknisi & noc boleh membuka Absensi — hanya untuk AKUN SENDIRI
       (`sdm.absensi`), data karyawan lain tetap tertutup. */
    migrasiRoleAbsensi();
    /* Kode pelanggan = No. layanan. Data lama bisa tidak sinkron (nomor layanan
       sudah diubah tetapi ID pelanggan masih nomor lama) — disamakan di sini
       supaya Data Pelanggan selalu cocok dengan data layanannya. Melewati baris
       yang nomornya sudah dipakai pelanggan lain (tidak menimpa data). */
    try {
      /* Koneksi WAJIB diberikan eksplisit: saat bootstrap, `module.exports.db`
         milik db.js belum lengkap (circular require) sehingga modul lain tidak
         boleh mengambil koneksi sendiri. */
      const sync = require('./lib/kode-pelanggan').sinkronSemua({ database: db });
      if (sync.diubah.length) console.log(`[kode-pelanggan] ${sync.diubah.length} kode pelanggan disinkronkan dengan No. layanan.`);
    } catch (e) { /* jangan gagalkan bootstrap */ }
    seedShift();
    seedWaOtomatis();
    /* Konten website publik (menu/channel/kota/tab/footer/legal/halaman) —
       hanya mengisi jenis yang belum punya baris sama sekali (idempoten). */
    try { require('./lib/situs-konten').seedBawaan(); } catch (e) {
      console.error('[situs-konten] gagal seed:', e.message);
    }
    /* Halaman website bawaan (Ritel · Bisnis · Corporate · Paket · Promo) —
       hanya diisi bila tabel situs_halaman masih kosong. */
    try {
      const hsl = require('./lib/situs-halaman').seedBawaan();
      if (hsl.dibuat) console.log(`[situs-halaman] ${hsl.dibuat} halaman bawaan dibuat.`);
    } catch (e) { console.error('[situs-halaman] gagal seed:', e.message); }
    /* Jam shift lama seperti “09.00” dirapikan ke “09:00” — penyebab halaman
       Absensi error “Cannot read properties of null (reading 'jamPulang')”. */
    perbaikiJamShift();
    /* Jam kirim jadwal kerja H-1 → 21:00 (hanya bila masih default lama). */
    migrasiAbsensiJamKirim();
    /* Template jadwal kerja: buang footer dobel (hanya isi bawaan lama). */
    migrasiTemplateJadwal();
    /* Rapikan teks & tautan bawaan website yang tidak nyaman:
       “Roketin Teman” (nama brand template) → “Ajak Teman”, dan tombol
       “Lihat Selengkapnya Channel TV” yang menunjuk halaman yang tidak ada
       (`/halaman/channel-tv` → 404) dikosongkan. Nilai yang SUDAH diubah admin
       tidak disentuh. */
    migrasiTeksWebsite();
    /* Paket 30 fitur WhatsApp otomatis (template + tujuan + aturan Otomatis
       Kirim). Instalasi baru dipasangi otomatis; instalasi yang datanya
       sengaja dikosongkan admin tidak dipaksa (pakai tombol “Pasang paket
       30 fitur” atau berkas `pasang-wa-paket.sekali`). */
    try { require('./lib/wa-paket').pasangBilaBaru(); } catch (e) {
      console.error('[wa-paket] gagal:', e.message);
    }

  });
  run();
  ready = true;
  /* Migrasi riwayat isolir dijalankan SETELAH modul ini selesai dimuat:
     saat bootstrap, `module.exports` belum lengkap sehingga require silang
     akan mendapat nilai undefined. */
  setImmediate(() => {
    try { require('./lib/isolir-riwayat').migrasiDariLog(); } catch (e) { /* opsional */ }
    /* Perintah “sekali jalan” dari berkas penanda di folder aplikasi (mis.
       `kosongkan-wa.sekali` untuk menghapus semua data template/Otomatis Kirim/
       tujuan sesuai permintaan pemilik aplikasi). Dijalankan setelah modul ini
       selesai dimuat supaya `module.exports` sudah lengkap (circular require). */
    try { require('./lib/wa-data').terapkanPenandaSekali(); } catch (e) { /* opsional */ }
    try { require('./lib/wa-paket').terapkanPenandaSekali(); } catch (e) { /* opsional */ }
    /* FAQ bawaan Chat AI WhatsApp. Dijalankan SETELAH db.js selesai dimuat:
       `lib/chat-ai.js` juga me-require `../db`, jadi memanggilnya di dalam
       bootstrap() membuat require melingkar (gejala: "seedFaq is not a function"). */
    try { require('./lib/chat-ai').seedFaq(); } catch (e) {
      console.error('[chat-ai] gagal seed FAQ:', e.message);
    }
  });
}

/* `bootstrap()` dijalankan di AKHIR berkas (setelah `module.exports` terisi):
   modul yang di-require dari dalam bootstrap (mis. lib/wa-paket.js) membutuhkan
   `db`, `getSetting`, `setSetting` yang sudah lengkap — kalau dipanggil di sini,
   require silang mendapat exports setengah jadi (bug nyata: "Cannot read
   properties of undefined (reading 'prepare')"). */

/**
 * **Rapikan template jadwal kerja** (`jadwal_kerja_grup`).
 *
 * Dulu isinya `{jadwal}\n\nDikirim otomatis oleh {companyname}.` sehingga di
 * grup muncul dua baris penutup (satu dari `absensi.teksJadwal()`, satu dari
 * template). Sekarang template hanya `{jadwal}`. Migrasi ini HANYA menyentuh isi
 * yang masih persis bawaan lama — template yang sudah diedit admin dibiarkan.
 * Sekali jalan (penanda `migrasi.template_jadwal`).
 */
function migrasiTemplateJadwal() {
  const PENANDA = 'migrasi.template_jadwal';
  try {
    if (db.prepare('SELECT value FROM settings WHERE key = ?').get(PENANDA)) return { diubah: 0 };
    const lama = [
      '{jadwal}\n\nDikirim otomatis oleh {companyname}.',
      '[JADWAL KERJA]\n{jadwal}'
    ];
    let diubah = 0;
    for (const teks of lama) {
      diubah += db.prepare('UPDATE wa_template SET isi = ? WHERE kode = ? AND TRIM(isi) = ?')
        .run('{jadwal}', 'jadwal_kerja_grup', teks).changes;
    }
    setSetting(PENANDA, '1');
    return { diubah };
  } catch (e) {
    return { diubah: 0, error: e.message };
  }
}

/**
 * Normalisasi **jam shift** kerja menjadi `HH:MM`.
 *
 * Kasus nyata (layar error “Cannot read properties of null (reading
 * 'jamPulang')”): shift “admin pagi” tersimpan dengan `jam_masuk='09.00'` dan
 * `jam_pulang='21.00'` (titik, bukan titik dua), sehingga parser lama gagal dan
 * halaman Absensi error 500. Di sini nilai lama dirapikan sekali jalan; baris
 * yang jamnya benar-benar tidak bisa dibaca dibiarkan (halaman sudah tahan
 * error dan menampilkan pesan “jam shift belum valid”).
 *
 * Dijalankan tiap bootstrap — idempoten (hanya mengubah yang perlu).
 * Parser sengaja ditulis LOKAL (bukan require lib/absensi) untuk menghindari
 * circular require saat bootstrap.
 */
function perbaikiJamShift() {
  const normal = (teks) => {
    const t = String(teks == null ? '' : teks).trim().replace(/\s+/g, '');
    if (!t) return '';
    let j; let mm = 0;
    const pisah = /^(\d{1,2})[:.,](\d{1,2})$/.exec(t);
    if (pisah) { j = Number(pisah[1]); mm = Number(pisah[2]); }
    else if (/^\d{3,4}$/.test(t)) { const isi = t.padStart(4, '0'); j = Number(isi.slice(0, 2)); mm = Number(isi.slice(2)); }
    else if (/^\d{1,2}$/.test(t)) { j = Number(t); }
    else return '';
    if (!Number.isFinite(j) || !Number.isFinite(mm) || j > 23 || mm > 59) return '';
    return `${String(j).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  };
  let diubah = 0;
  try {
    const stmt = db.prepare('UPDATE shift SET jam_masuk = ?, jam_pulang = ? WHERE id = ?');
    for (const r of db.prepare('SELECT id, jam_masuk, jam_pulang FROM shift').all()) {
      const masuk = normal(r.jam_masuk) || String(r.jam_masuk || '');
      const pulang = normal(r.jam_pulang) || String(r.jam_pulang || '');
      if (masuk !== String(r.jam_masuk || '') || pulang !== String(r.jam_pulang || '')) {
        stmt.run(masuk, pulang, r.id);
        diubah++;
      }
    }
    if (diubah) console.log(`[shift] ${diubah} jam shift dinormalkan ke format HH:MM.`);
  } catch (e) {
    console.error('[shift] gagal menormalkan jam shift:', e.message);
  }
  return { diubah };
}

/**
 * Rapikan teks & tautan bawaan tampilan website (sekali jalan, hanya bila masih
 * nilai bawaan lama):
 *  - `situs.market_teman_teks` “Roketin Teman” (nama brand template referensi)
 *    → “Ajak Teman”, istilah yang jelas untuk menu ajak/referral.
 *  - `situs.market_channel_link` bawaan `/halaman/channel-tv` menunjuk halaman
 *    yang tidak pernah dibuat → tombol “Lihat Selengkapnya Channel TV” 404.
 *    Dikosongkan (tombol tidak dirender) sampai admin membuat halamannya.
 *  - `situs.market_channel_link_teks` ikut disesuaikan bila masih bawaan lama.
 * Nilai yang sudah diubah admin TIDAK ditimpa (dibandingkan dulu).
 */
function migrasiTeksWebsite() {
  const PENANDA = 'migrasi.teks_website';
  try {
    if (db.prepare('SELECT value FROM settings WHERE key = ?').get(PENANDA)) return { diubah: false };
    const ubah = (kunci, lama, baru) => {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(kunci);
      const nilai = row ? String(row.value || '').trim() : '';
      if (nilai === lama) { setSetting(kunci, baru); return true; }
      return false;
    };
    const a = ubah('situs.market_teman_teks', 'Roketin Teman', 'Ajak Teman');
    const b = ubah('situs.market_channel_link', '/halaman/channel-tv', '');
    const c = ubah('situs.market_channel_link_teks', 'Lihat Selengkapnya Channel TV', '');
    setSetting(PENANDA, '1');
    return { diubah: a || b || c, teman: a, channel_link: b, channel_teks: c };
  } catch (e) {
    return { diubah: false, error: e.message };
  }
}

/**
 * **Migrasi jam kirim jadwal kerja → 21:00** (permintaan pemilik aplikasi:
 * “kirimkan pesan WhatsApp otomatis setiap hari jam 21.00 WIB, isi jadwal
 * tanggal berikutnya”).
 *
 * Default lama adalah 20:00. Supaya instalasi yang belum pernah mengubahnya ikut
 * memakai 21:00, nilai yang masih `20:00` (atau kosong) diganti **sekali jalan**
 * (penanda `migrasi.absensi_jam_kirim`). Nilai lain (mis. admin sengaja memilih
 * 19:30) TIDAK diubah — jangan menimpa keputusan admin.
 */
function migrasiAbsensiJamKirim() {
  const PENANDA = 'migrasi.absensi_jam_kirim';
  try {
    if (db.prepare('SELECT value FROM settings WHERE key = ?').get(PENANDA)) return { diubah: false };
    const row = db.prepare("SELECT value FROM settings WHERE key = 'absensi.jam_kirim'").get();
    const nilai = row ? String(row.value || '').trim() : '';
    const pakaiDefaultLama = !nilai || nilai === '20:00';
    if (pakaiDefaultLama) setSetting('absensi.jam_kirim', '21:00');
    setSetting(PENANDA, '1');
    return { diubah: pakaiDefaultLama, sebelumnya: nilai || '(kosong)' };
  } catch (e) {
    return { diubah: false, error: e.message };
  }
}

/**
 * Migrasi teks `area.operator` lama menjadi baris master `operator` +
 * penetapan area. Idempoten: hanya berjalan sekali (setting migrasi.operator).
 * Operator dengan nama sama tidak digandakan.
 *//**
 * Teks bawaan pesan mutasi (dipakai bila Text Pemasukan/Pengeluaran kosong).
 * Placeholder: {norek} {nominal} {remark} {saldo} {date} {mutasi_id}
 */
const MUTASI_TEXT_DEFAULT = {
  masuk: 'Data Mutasi Masuk\nNo Rekening: {norek}\nNominal: {nominal}\nTanggal: {date}\nKeterangan: {remark}\nSaldo: {saldo}',
  keluar: 'Data Mutasi Keluar\nNo Rekening: {norek}\nNominal: {nominal}\nTanggal: {date}\nKeterangan: {remark}\nSaldo: {saldo}'
};

/**
 * Integrasi mutasi lama (settings `moota.*`) dipindahkan menjadi satu baris
 * tabel `integrasi_mutasi` supaya halaman Mutasi Bank punya daftar integrasi
 * yang nyata (token, secret webhook, webhook key). Idempoten: hanya berjalan
 * bila tabel masih kosong, jadi konfigurasi yang sudah diubah admin tidak
 * pernah ditimpa.
 */
function migrasiIntegrasiMutasi() {
  const jumlah = db.prepare('SELECT COUNT(*) AS c FROM integrasi_mutasi').get().c;
  if (jumlah) return { dilewati: true };
  const crypto = require('crypto');
  const token = String(getSetting('moota.token', '') || '');
  const secret = String(getSetting('moota.webhook_secret', '') || '');
  // Baris pertama selalu Aktif (seperti aplikasi referensi); integrasi baru benar-benar
  // dipakai setelah token/secret diisi, dan webhook tanpa secret tetap ditolak.
  const info = db.prepare(`INSERT INTO integrasi_mutasi
    (vendor, nama, token, webhook_secret, webhook_key, status, kirim_wa, no_wa, auto_status,
     batasi_ip, whitelist_ip, text_masuk, text_keluar, created_at)
    VALUES ('moota','Moota',?,?,?,1,0,'',1,0,'','','',?)`)
    .run(token, secret, crypto.randomBytes(10).toString('hex'), nowISO());
  return { dibuat: Number(info.lastInsertRowid) };
}

/**
 * Payment gateway lama (satu setelan per vendor di `settings pg.*`) diubah menjadi
 * baris tabel `payment_gateway` supaya halaman baru punya DAFTAR gateway.
 *
 * Idempoten: hanya berjalan bila tabel masih kosong. Baris yang dibuat memakai
 * kredensial yang sudah ada (tidak ada yang hilang), dan keterangannya menandai
 * asal data seperti aplikasi referensi (“Migrated from …”).
 */
function migrasiPaymentGateway() {
  const jumlah = db.prepare('SELECT COUNT(*) AS c FROM payment_gateway').get().c;
  if (jumlah) return { dilewati: true };

  const ins = db.prepare(`INSERT INTO payment_gateway
    (vendor, bank, merchant_code, mode, api_key, private_key, callback_token, callback_url,
     biaya_admin, expired_jam, status, keterangan, tipe, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const buat = [];
  const token = (k) => String(getSetting(k, '') || '').trim();

  if (token('pg.xendit_secret')) {
    buat.push(['xendit', '', '', 'production', token('pg.xendit_secret'), '', token('pg.xendit_callback'),
      '', 5000, 30, 1, 'Migrated from CIS payment_gateway', 'tagihan']);
  }
  if (token('pg.midtrans_server_key')) {
    buat.push(['midtrans', '', '', token('pg.midtrans_mode') === 'production' ? 'production' : 'sandbox',
      token('pg.midtrans_server_key'), '', '', '', 0, 24, 1, 'Migrated from CIS payment_gateway', 'tagihan']);
  }
  if (token('pg.tripay_api_key') || token('pg.tripay_merchant')) {
    buat.push(['tripay', '', token('pg.tripay_merchant'), token('pg.tripay_mode') === 'production' ? 'production' : 'sandbox',
      token('pg.tripay_api_key'), token('pg.tripay_private_key'), '', '', 0, 24, 1, 'Migrated from CIS payment_gateway', 'tagihan']);
  }
  if (token('pg.duitku_merchant') || token('pg.duitku_api_key')) {
    buat.push(['duitku', '', token('pg.duitku_merchant'), token('pg.duitku_mode') === 'production' ? 'production' : 'sandbox',
      token('pg.duitku_api_key'), '', '', '', 0, 24, 1, 'Migrated from CIS payment_gateway', 'tagihan']);
  }
  if (token('pg.bni_client_id') || token('pg.bni_secret')) {
    buat.push(['bniva', 'BNI', '', 'production', token('pg.bni_client_id'), token('pg.bni_secret'),
      '', '', 0, 24, 1, 'Migrated from CIS payment_gateway', 'tagihan']);
  }
  // Belum ada kredensial sama sekali: tetap buat satu baris untuk vendor aktif
  // supaya halaman punya titik awal (status nonaktif, API key kosong).
  if (!buat.length) {
    const vendor = ['midtrans', 'xendit', 'tripay', 'duitku', 'bniva'].includes(getSetting('pg.provider', 'midtrans'))
      ? getSetting('pg.provider', 'midtrans') : 'xendit';
    buat.push([vendor, '', '', 'sandbox', '', '', '', '', 0, 24, 0, 'Dibuat otomatis saat upgrade', 'tagihan']);
  }

  for (const b of buat) ins.run(...b, nowISO());
  return { dibuat: buat.length };
}

/**
 * Payment gateway: dulu `expired_jam`, sekarang `expired_hari`.
 * Nilai lama dikonversi (dibulatkan ke atas, minimal 1 hari) sekali saja sehingga
 * gateway yang sudah dikonfigurasi tidak kehilangan masa berlakunya.
 */
function migrasiExpiredHariGateway() {
  try {
    const rows = db.prepare('SELECT id, expired_jam, expired_hari FROM payment_gateway').all();
    const upd = db.prepare('UPDATE payment_gateway SET expired_hari = ? WHERE id = ?');
    let diubah = 0;
    for (const r of rows) {
      if (Number(r.expired_hari) > 0) continue;
      const hari = Math.max(1, Math.ceil((Number(r.expired_jam) || 24) / 24));
      upd.run(hari, r.id);
      diubah++;
    }
    return { diubah };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * Tampilan website publik dirombak menjadi gaya penyedia internet grand retail
 * (banner slide show, ikon layanan cepat, seksi “Cara Berlangganan”). Judul
 * seksi paket bawaan ikut disesuaikan — HANYA bila admin belum mengubahnya
 * (masih sama dengan teks bawaan lama), sekali jalan.
 */
function migrasiTampilanMarket() {
  try {
    if (getSetting('migrasi.market_redesign', '') === '1') return { dilewati: true };
    const lama = {
      'situs.market_paket_judul': 'Internetan Super Lancar dan Unlimited!',
      'situs.market_paket_sub': 'Hemat besar untuk streaming lancar, gaming tanpa lag, dan keluarga online sepuasnya.'
    };
    let diubah = 0;
    for (const [k, teksLama] of Object.entries(lama)) {
      if (String(getSetting(k, '')).trim() !== teksLama) continue;
      if (DEFAULT_SETTINGS[k] && DEFAULT_SETTINGS[k] !== teksLama) {
        setSetting(k, DEFAULT_SETTINGS[k]);
        diubah++;
      }
    }
    setSetting('migrasi.market_redesign', '1');
    if (diubah) console.log(`[situs] ${diubah} teks tampilan website disesuaikan ke desain baru.`);
    return { diubah };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * Sub-tab paket bawaan lama memakai rentang kecepatan gaya paket besar
 * (100–300, 300–500, …) sehingga daftar paket kecil jadi kosong saat sub-tab
 * diklik. Bila sub-tab itu masih persis bawaan lama (belum diubah admin),
 * rentangnya diganti agar cocok untuk semua ukuran paket.
 */
function migrasiSubtabPaket() {
  try {
    if (getSetting('migrasi.subtab_paket', '') === '1') return { dilewati: true };
    const peta = {
      'Star Movie': { judul: 'Hemat — di bawah 30 Mbps', nilai: '{"max":29}' },
      'Planet Movie': { judul: 'Standar — 30 s/d 100 Mbps', nilai: '{"min":30,"max":100}' },
      'Rocket Sports': { judul: 'Kencang — di atas 100 Mbps', nilai: '{"min":101}' },
      'Galaxy Ultimate': null
    };
    const nilaiLama = { 'Star Movie': '{"min":100,"max":300}', 'Planet Movie': '{"min":300,"max":500}', 'Rocket Sports': '{"min":500,"max":750}', 'Galaxy Ultimate': '{"min":750,"max":99999}' };
    let diubah = 0;
    let dihapus = 0;
    for (const [judul, nilai] of Object.entries(nilaiLama)) {
      const row = db.prepare("SELECT * FROM situs_konten WHERE jenis='subtab' AND judul = ? AND nilai = ?").get(judul, nilai);
      if (!row) continue;
      if (peta[judul] === null) {
        db.prepare('DELETE FROM situs_konten WHERE id = ?').run(row.id);
        dihapus++;
      } else {
        db.prepare('UPDATE situs_konten SET judul = ?, nilai = ? WHERE id = ?').run(peta[judul].judul, peta[judul].nilai, row.id);
        diubah++;
      }
    }
    setSetting('migrasi.subtab_paket', '1');
    return { diubah, dihapus };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * Selaraskan izin **absensi** pada daftar izin granular yang sudah tersimpan
 * (`rbac.gran.<role>`) — sekali jalan, dengan tiga aturan:
 *
 * 1. **teknisi & noc**: sebelum izin absensi dipecah, satu-satunya cara membuka
 *    menu Absensi adalah memberi `sdm.karyawan` (yang sekaligus membuka SELURUH
 *    data karyawan). Karena itu `sdm.karyawan` dicabut dari kedua role ini dan
 *    diganti `sdm.absensi` (absensi akun sendiri) — sesuai permintaan pemilik
 *    aplikasi: teknisi tidak boleh melihat data karyawan lain.
 * 2. Role yang punya izin **HR** (`sdm.karyawan` — mis. manajer/admin) mendapat
 *    `sdm.absensi-semua` (tetap bisa mengelola absensi semua karyawan) sekaligus
 *    `sdm.absensi`.
 * 3. Role tanpa izin `sdm.*` sama sekali dibiarkan (kecuali teknisi/noc).
 *
 * Role yang sengaja diatur admin SETELAH migrasi ini tidak disentuh lagi
 * (penanda `migrasi.role_absensi`).
 */
function migrasiRoleAbsensi() {
  try {
    if (getSetting('migrasi.role_absensi', '') === '1') return { dilewati: true };
    const hasil = [];
    for (const role of authRoleKeysUntukMigrasi()) {
      const baris = db.prepare('SELECT value FROM settings WHERE key = ?').get(`rbac.gran.${role}`);
      if (!baris || !String(baris.value || '').trim()) continue;  // belum disimpan → pakai bawaan
      let gran = String(baris.value).split(',').map(x => x.trim()).filter(Boolean);
      const punyaSdm = gran.some(k => k.startsWith('sdm.'));
      const teknisi = role === 'teknisi' || role === 'noc';
      if (!punyaSdm && !teknisi) continue;

      let ubah = false;
      if (teknisi) {
        if (gran.includes('sdm.karyawan')) { gran = gran.filter(k => k !== 'sdm.karyawan'); ubah = true; }
        if (!gran.includes('sdm.absensi') && !gran.includes('sdm.absensi-semua')) { gran.push('sdm.absensi'); ubah = true; }
      } else if (gran.includes('sdm.karyawan') && !gran.includes('sdm.absensi-semua')) {
        gran.push('sdm.absensi-semua'); ubah = true;
      }
      if (!ubah) continue;
      gran = [...new Set(gran)];
      setSetting(`rbac.gran.${role}`, gran.join(','));
      const permRow = db.prepare('SELECT value FROM settings WHERE key = ?').get(`rbac.perm.${role}`);
      const mentah = permRow ? String(permRow.value || '').trim() : '';
      if (mentah !== '*') {
        const modul = new Set(mentah ? mentah.split(',').map(x => x.trim()).filter(Boolean) : []);
        modul.add('sdm');
        if (!modul.has('dashboard')) modul.add('dashboard');
        setSetting(`rbac.perm.${role}`, [...modul].join(','));
      }
      hasil.push(role);
    }
    setSetting('migrasi.role_absensi', '1');
    if (hasil.length) console.log(`[role] izin absensi diselaraskan untuk role: ${hasil.join(', ')}.`);
    return { diubah: hasil };
  } catch (e) {
    return { error: e.message };
  }
}

/** Daftar role yang punya daftar izin tersimpan (dipakai migrasi role). */
function authRoleKeysUntukMigrasi() {
  const keys = new Set(['teknisi', 'noc', 'manajer', 'kasir', 'admin', 'adm', 'pelanggan']);
  try {
    for (const r of db.prepare("SELECT key FROM settings WHERE key GLOB 'rbac.gran.*'").all()) {
      keys.add(String(r.key).replace('rbac.gran.', ''));
    }
    const roles = db.prepare("SELECT value FROM settings WHERE key = 'rbac.roles'").get();
    if (roles && roles.value) {
      for (const r of JSON.parse(roles.value) || []) if (r && r.key) keys.add(String(r.key));
    }
  } catch (e) { /* abaikan */ }
  return [...keys];
}

/**
 * Permintaan pemilik aplikasi: **hapus konfigurasi mutasi Moota yang lama** lalu
 * buat **integrasi baru** dengan pilihan beberapa vendor
 * (app.moota.co · app.mutasibank.co.id · mesinotomatis.com).
 *
 * Yang dihapus hanya KONFIGURASI (`integrasi_mutasi` + setting `moota.*`).
 * Riwayat `mutasi_bank` TIDAK dihapus karena itu catatan keuangan nyata.
 *
 * Berjalan sekali (penanda `migrasi.mutasi_vendor`), jadi konfigurasi yang nanti
 * diisi admin tidak pernah tertimpa saat restart/republish.
 */
function migrasiMutasiVendorBaru() {
  if (String(getSetting('migrasi.mutasi_vendor', '0')) === '1') return { dilewati: true };
  const crypto = require('crypto');
  const hasil = { dihapus: 0, dibuat: 0 };
  try {
    const run = db.transaction(() => {
      // 1) Hapus seluruh konfigurasi mutasi lama (Moota & lainnya).
      hasil.dihapus = db.prepare('DELETE FROM integrasi_mutasi').run().changes;
      // 2) Buat satu integrasi baru (vendor default Moota — admin bisa menambah
      //    integrasi lain: MutasiBank / Mesin Otomatis / Webhook Bank).
      const info = db.prepare(`INSERT INTO integrasi_mutasi
        (vendor, nama, base_url, token, webhook_secret, webhook_key, status, kirim_wa, no_wa,
         auto_status, batasi_ip, whitelist_ip, text_masuk, text_keluar, created_at)
        VALUES ('moota','Moota','https://api.moota.co','',?,?,1,0,'',1,0,'','','',?)`)
        .run(crypto.randomBytes(4).toString('hex').toUpperCase(), crypto.randomBytes(10).toString('hex'), nowISO());
      hasil.dibuat = Number(info.lastInsertRowid);
      // 3) Bersihkan setelan lama agar tidak ada token “hantu” yang dipakai fallback.
      db.prepare("UPDATE settings SET value = '' WHERE key IN ('moota.token','moota.webhook_secret')").run();
      setSetting('moota.aktif', '1');
      setSetting('migrasi.mutasi_vendor', '1');
    });
    run();
  } catch (e) {
    return { error: e.message };
  }
  return hasil;
}

/**
 * Pastikan setiap integrasi mutasi punya **Token Secret Webhook**.
 * Tanpa secret, webhook menolak mutasi (401) sehingga vendor menganggap URL tidak
 * terjangkau. Secret dibuat di sisi aplikasi (acak 8 karakter), bukan berasal dari
 * vendor, jadi aman dibuatkan otomatis lalu disalin ke dashboard vendor.
 */
function pastikanSecretMutasi() {
  try {
    const crypto = require('crypto');
    const kurang = db.prepare("SELECT id FROM integrasi_mutasi WHERE TRIM(COALESCE(webhook_secret,'')) = ''").all();
    const upd = db.prepare('UPDATE integrasi_mutasi SET webhook_secret = ? WHERE id = ?');
    for (const r of kurang) upd.run(crypto.randomBytes(4).toString('hex').toUpperCase(), r.id);
    return { dibuat: kurang.length };
  } catch (e) {
    return { error: e.message };
  }
}

function migrasiOperatorArea() {
  try {
    if (String(getSetting('migrasi.operator', '0')) === '1') return { dilewati: true };
    const areas = db.prepare("SELECT id, operator FROM area WHERE TRIM(COALESCE(operator,'')) <> ''").all();
    let dibuat = 0;
    const tx = db.transaction(() => {
      for (const a of areas) {
        const nama = String(a.operator || '').trim();
        if (!nama) continue;
        let op = db.prepare('SELECT * FROM operator WHERE LOWER(nama) = LOWER(?)').get(nama);
        if (!op) {
          const id = db.prepare('INSERT INTO operator (nama, jabatan, aktif, created_at) VALUES (?, ?, 1, ?)')
            .run(nama, 'Operator area', nowISO()).lastInsertRowid;
          op = { id };
          dibuat++;
        }
        db.prepare('INSERT OR IGNORE INTO area_operator (area_id, operator_id, peran, created_at) VALUES (?,?,?,?)')
          .run(a.id, op.id, 'operator', nowISO());
        db.prepare('UPDATE area SET operator_id = COALESCE(operator_id, ?) WHERE id = ?').run(op.id, a.id);
      }
    });
    tx();
    setSetting('migrasi.operator', '1');
    return { dibuat };
  } catch (e) {
    return { error: e.message };
  }
}

module.exports = {
  db, DATA_DIR, hashPassword, verifyPassword, nowISO, getSetting, setSetting, allSettings,
  nextDoc, logAktivitas, bootstrap, DEFAULT_SETTINGS, TEMPLATE_DEFAULT, MUTASI_TEXT_DEFAULT,
  TUJUAN_WA_DEFAULT, daftarTujuanWa, SLOT_GRUP_WA, pastikanSlotGrupWa,
  migrasiTemplateOdp, migrasiTemplateBiayaAwal, migrasiTemplateBiayaAwalGrup,
  migrasiTemplateMetodeBayar, migrasiHapusTemplateLama, migrasiTemplatePasangGrup, migrasiTemplatePsbGangguan,
  /* Seed data WhatsApp dipakai tombol “Pulihkan template bawaan” (lib/wa-data.js). */
  seedTemplateBaru, seedTujuanWa, seedWaOtomatis, waDikosongkan,
  samakanKodePelanggan, migrasiSales, migrasiOperatorArea, migrasiAbsensiJamKirim, migrasiTemplateJadwal, perbaikiJamShift, migrasiIntegrasiMutasi, migrasiMutasiVendorBaru,
  TIPE_MUTASI_DEFAULT, seedTipeMutasi, seedMasterLanjutan, WA_VARIABEL_BAWAAN, seedWaVariabel,
  KATEGORI_KEUANGAN_DEFAULT, TOPIK_LAPOR_DEFAULT, DEPARTEMEN_DEFAULT, JABATAN_DEFAULT,
  pastikanSecretMutasi,
  migrasiPaymentGateway
};

/* Bootstrap dijalankan setelah exports lengkap — lihat catatan di atas. */
bootstrap();

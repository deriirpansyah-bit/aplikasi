// Regresi migrasi skema: DB lama (kolom baru belum ada) harus otomatis dilengkapi
// saat bootstrap. Dulu `profil_label` terlewat → INSERT gagal → proses mati → 502.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DIR = process.env.MIGRASI_DIR || '/tmp/billingnet-migrasi';
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const Database = require('better-sqlite3');
const lama = new Database(path.join(DIR, 'billingnet.sqlite'));
lama.pragma('journal_mode = WAL');
// Skema "versi lama": layanan hanya punya kolom dasar + beberapa kolom lama.
lama.exec(`
CREATE TABLE layanan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  pelanggan_id INTEGER NOT NULL,
  paket_id INTEGER,
  tarif INTEGER NOT NULL DEFAULT 0,
  jatuh_tempo INTEGER NOT NULL DEFAULT 10,
  tanggal_aktif TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'aktif',
  pppoe_user TEXT DEFAULT '',
  pppoe_pass TEXT DEFAULT '',
  mikrotik_id INTEGER,
  kode_unik INTEGER NOT NULL DEFAULT 0,
  profile_router TEXT NOT NULL DEFAULT 'default',
  sinkron_status TEXT NOT NULL DEFAULT 'belum',
  sinkron_at TEXT,
  sinkron_pesan TEXT DEFAULT ''
);
CREATE TABLE pelanggan (id INTEGER PRIMARY KEY AUTOINCREMENT, kode TEXT, nama TEXT, tanggal_daftar TEXT, aktif INTEGER DEFAULT 1);
INSERT INTO pelanggan (kode, nama, tanggal_daftar, aktif) VALUES ('PLG/2025/000001', 'Pelanggan Lama', '2025-01-05', 1);
INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, pppoe_user) VALUES ('LYN-OLD-1', 1, 1, 150000, '2025-01-05', 'lama01');
`);
lama.close();

process.env.BC_DATA_DIR = DIR;
const { db } = require('../src/db');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

console.log('\n== Migrasi kolom layanan ==');
const kolom = db.prepare('PRAGMA table_info(layanan)').all().map(c => c.name);
const wajib = ['kode_unik_aktif', 'kode_unik_manual', 'profil_label', 'mode_user', 'tipe_ip', 'local_address', 'remote_address',
  'mac_address', 'billing_tipe', 'bulan_jatuh_tempo', 'penyesuaian_jatuh_tempo', 'ppn', 'kirim_tagihan',
  'buat_tagihan_saat_simpan', 'catatan_item', 'auto_isolir', 'maks_hari_isolir', 'aksi_isolir', 'acs_id', 'device_id',
  'serial_number', 'olt_port', 'port_odp', 'sinkron_status', 'sinkron_at', 'sinkron_pesan', 'ip_statis',
  'odc_id', 'item_ont_id', 'koneksi_status', 'koneksi_at', 'koneksi_pesan'];
for (const k of wajib) ok(kolom.includes(k), `kolom ${k} ditambahkan`);

console.log('\n== Data lama tetap utuh ==');
const baris = db.prepare('SELECT * FROM layanan').get();
ok(baris && baris.kode === 'LYN-OLD-1', 'layanan lama tidak hilang');
ok(Number(baris.kode_unik) > 0, 'kode unik lama diisi otomatis (' + baris.kode_unik + ')');
ok(baris.bulan_jatuh_tempo === 'sesuai-periode', 'default bulan jatuh tempo benar');
ok(Number(baris.ppn) === 0 && Number(baris.auto_isolir) === 0, 'default ppn & auto isolir 0');

console.log('\n== Insert dengan kolom baru berhasil ==');
let gagal = '';
try {
  db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, pppoe_user, profil_label,
      mode_user, tipe_ip, bulan_jatuh_tempo, aksi_isolir, port_odp, serial_number)
    VALUES ('LYN-BARU-1', 1, 1, 200000, '2026-11-11', 'baru01', '25-M', 'pppoe', 'static', 'bulan-berikutnya', 'disable-pppoe', 3, 'SN-1')`).run();
} catch (err) {
  gagal = err.message;
}
ok(!gagal, 'INSERT memakai semua kolom baru', gagal);
const baru = db.prepare("SELECT * FROM layanan WHERE kode = 'LYN-BARU-1'").get();
ok(baru && baru.profil_label === '25-M' && baru.port_odp === 3, 'nilai kolom baru tersimpan');

console.log('\n== Kolom koneksi pada layanan ==');
const kolomLayanan = db.prepare('PRAGMA table_info(layanan)').all().map(c => c.name);
for (const k of ['koneksi_status', 'koneksi_at', 'koneksi_pesan']) ok(kolomLayanan.includes(k), `kolom ${k} ditambahkan`);

console.log('\n== Kolom widget WeaGate pada wa_akun ==');
const kolomWa = db.prepare('PRAGMA table_info(wa_akun)').all().map(c => c.name);
for (const k of ['device_token', 'widget_status', 'widget_script_url', 'widget_kanal', 'widget_lokasi']) {
  ok(kolomWa.includes(k), `kolom wa_akun ${k} ditambahkan`);
}

console.log('\n== Kolom ONT pada inventaris ==');
const kolomInv = db.prepare('PRAGMA table_info(inventaris_item)').all().map(c => c.name);
for (const k of ['is_ont', 'status_pakai', 'layanan_id']) ok(kolomInv.includes(k), `kolom inventaris ${k} ditambahkan`);

console.log('\n== Tabel baru (acs) tersedia ==');
ok(!!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='acs'").get(), 'tabel acs dibuat');

const tabelWajib = ['tagihan', 'pembayaran', 'keuangan', 'tiket', 'mikrotik', 'odp', 'area', 'inventaris_item', 'users', 'settings'];
for (const t of tabelWajib) ok(!!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t), `tabel ${t} ada`);

const settings = db.prepare("SELECT value FROM settings WHERE key = 'layanan.profile_default'").get();
ok(settings && settings.value === 'default', 'setting baru layanan.profile_default di-seed');

console.log(`\n${pass} lulus, ${fail} gagal`);
if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }

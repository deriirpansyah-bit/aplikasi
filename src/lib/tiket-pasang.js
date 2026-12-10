'use strict';

/**
 * Tiket **Pasang Baru** — jembatan antara data pelanggan baru dan dashboard
 * Monitoring Tiket Pasang Baru (menu Gangguan & Tiket).
 *
 * Alur yang diwujudkan modul ini:
 *   1. pelanggan baru disimpan (form pelanggan baru, tambah layanan, atau
 *      persetujuan pendaftar) → `buatOtomatis()` membuat tiket kategori
 *      `pemasangan` yang tertaut ke pelanggan + layanan tersebut, sehingga
 *      langsung tampil di dashboard monitoring;
 *   2. teknisi mengerjakan → `progress()` (status `diproses` + teknisi + catatan);
 *   3. tidak bisa dipasang → `kendala()` (status `kendala` + teks kendala);
 *   4. sudah terpasang → `tutup()` (status `selesai` + waktu selesai).
 *
 * Semua aksi menulis `tiket_komentar` (jejak waktu) dan mengirim notifikasi
 * WhatsApp bila kejadiannya diaktifkan — kegagalan kirim tidak pernah
 * membatalkan perubahan data.
 */

const { db, getSetting, nowISO, nextDoc } = require('../db');

const KATEGORI = 'pemasangan';

/**
 * Password tiket: 6 karakter acak (huruf besar + angka) yang disimpan di
 * `tiket.password`. Dipakai variabel template WhatsApp `{passwordticket}` —
 * pelanggan menyebutkannya saat menanyakan status tiket. Dibuat sekali saat
 * tiket dibuat sehingga tidak berubah-ubah.
 */
function passwordTiket() {
  return require('crypto').randomBytes(3).toString('hex').toUpperCase();
}

/**
 * Metode pembayaran yang bisa dipilih saat pemasangan selesai (“sudah terpasang”).
 * Nilainya `kode` pada tabel master `metode_pembayaran`; label diambil dari master
 * bila ada sehingga nama metode yang diubah admin tetap konsisten.
 */
const METODE_BAYAR = ['cash', 'transfer'];

/** Label metode pembayaran: dari master `metode_pembayaran`, fallback ke peta lokal. */
function labelMetode(kode) {
  const k = String(kode || '').trim().toLowerCase();
  if (!k) return '';
  const master = db.prepare('SELECT nama FROM metode_pembayaran WHERE lower(kode) = ? OR lower(nama) = ? LIMIT 1').get(k, k);
  if (master && master.nama) return master.nama;
  const peta = { cash: 'Cash', transfer: 'Transfer', qris: 'QRIS', va: 'Virtual Account', pg: 'Payment Gateway' };
  return peta[k] || (k.charAt(0).toUpperCase() + k.slice(1));
}

/** Normalisasi kode metode pembayaran dari form ('' bila tidak dikenal). */
function normalMetode(nilai) {
  const k = String(nilai || '').trim().toLowerCase();
  if (METODE_BAYAR.includes(k)) return k;
  // Izinkan nama yang diketik (mis. "Cash"/"Transfer") → kode.
  const master = db.prepare('SELECT kode, nama FROM metode_pembayaran WHERE lower(kode) = ? OR lower(nama) = ? LIMIT 1').get(k, k);
  if (master && METODE_BAYAR.includes(String(master.kode || '').toLowerCase())) return String(master.kode).toLowerCase();
  return METODE_BAYAR.includes(k) ? k : '';
}

function layananRingkas(layananId) {
  if (!layananId) return null;
  return db.prepare(`SELECT l.*, pk.nama AS paket_nama, a.nama AS area_nama, o.kode AS odp_kode, m.nama AS router_nama
    FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id LEFT JOIN area a ON a.id = l.area_id
    LEFT JOIN odp o ON o.id = l.odp_id LEFT JOIN mikrotik m ON m.id = l.mikrotik_id
    WHERE l.id = ?`).get(layananId) || null;
}

function rupiah(n) {
  return 'Rp ' + (Number(n) || 0).toLocaleString('id-ID', { maximumFractionDigits: 0 });
}

/** Judul & deskripsi tiket otomatis dari data pelanggan + layanan. */
function ringkasPelanggan(pelangganId, layananId) {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId) || {};
  const l = layananRingkas(layananId) || {};
  const judul = `Pemasangan baru ${p.nama || 'pelanggan'}${l.kode ? ` (${l.kode})` : ''}`;
  const baris = [
    `Paket: ${l.paket_nama || '-'}`,
    `Area: ${l.area_nama || '-'}`,
    `Alamat: ${l.alamat || p.alamat || '-'}`,
    `No. HP: ${p.telepon || '-'}`,
    `ODP: ${l.odp_kode || '-'}${l.port_odp ? ` port ${l.port_odp}` : ''}`,
    `Router: ${l.router_nama || '-'}${l.pppoe_user ? ` · user ${l.pppoe_user}` : ''}`,
    `Koordinat: ${l.koordinat || p.koordinat || '-'}`
  ];
  if (Number(p.biaya_awal)) baris.push(`Biaya awal: ${rupiah(p.biaya_awal)}${p.biaya_awal_ket ? ` (${p.biaya_awal_ket})` : ''}`);
  return { pelanggan: p, layanan: l, judul, deskripsi: baris.join('\n') };
}

/**
 * Buat tiket pasang baru untuk pelanggan/layanan yang baru dibuat.
 *
 * Idempoten: bila sudah ada tiket pemasangan **terbuka** untuk layanan yang sama
 * (status belum selesai/ditutup/batal), tiket itu yang dipakai ulang — jadi
 * menyimpan ulang data pelanggan tidak pernah menggandakan tiket.
 *
 * @param {{pelangganId:number, layananId?:number, oleh?:string, sumber?:string,
 *          prioritas?:string, sla_jam?:number, catatan?:string}} data
 * @returns {{ok:boolean, id?:number, nomor?:string, dibuat?:boolean, message:string}}
 */
function buatOtomatis(data = {}) {
  const pelangganId = Number(data.pelangganId) || 0;
  if (!pelangganId) return { ok: false, message: 'Pelanggan tidak dikenal.' };
  if (getSetting('pasang.auto_tiket', '1') !== '1') {
    return { ok: false, dilewati: true, message: 'Pembuatan tiket pasang baru otomatis dimatikan (Pengaturan → Pasang Baru).' };
  }
  const layananId = Number(data.layananId) || null;
  if (layananId) {
    const ada = db.prepare(`SELECT id, nomor FROM tiket
      WHERE kategori = ? AND layanan_id = ? AND status NOT IN ('selesai','ditutup','batal')
      ORDER BY id DESC LIMIT 1`).get(KATEGORI, layananId);
    if (ada) return { ok: true, id: ada.id, nomor: ada.nomor, dibuat: false, message: `Tiket ${ada.nomor} sudah ada (tidak digandakan).` };
  }
  const info = ringkasPelanggan(pelangganId, layananId);
  const nomor = nextDoc('TKT', 'tiket', 'nomor');
  const sla = Number(data.sla_jam) || 48;
  const info2 = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi,
      prioritas, status, assigned_to, sla_jam, created_by, password, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    nomor, pelangganId, layananId, KATEGORI, data.sumber === 'web' ? 'web' : 'admin',
    info.judul, [info.deskripsi, data.catatan || ''].filter(Boolean).join('\n'),
    ['rendah', 'normal', 'tinggi', 'kritis'].includes(data.prioritas) ? data.prioritas : 'tinggi',
    data.teknisiId ? 'ditugaskan' : 'baru', data.teknisiId || null, sla,
    data.oleh || 'sistem', passwordTiket(), nowISO(), nowISO());
  const id = info2.lastInsertRowid;
  db.prepare('INSERT INTO tiket_komentar (tiket_id, user_nama, isi, created_at) VALUES (?,?,?,?)')
    .run(id, data.oleh || 'sistem', 'Tiket pasang baru dibuat otomatis dari data pelanggan baru.', nowISO());
  return { ok: true, id, nomor, dibuat: true, message: `Tiket pasang baru ${nomor} dibuat.` };
}

/** Catat satu komentar / jejak waktu pada tiket. */
function catat(tiketId, oleh, isi) {
  if (!String(isi || '').trim()) return;
  db.prepare('INSERT INTO tiket_komentar (tiket_id, user_nama, isi, created_at) VALUES (?,?,?,?)')
    .run(tiketId, oleh || 'sistem', String(isi), nowISO());
}

function ambil(tiketId) {
  return db.prepare('SELECT * FROM tiket WHERE id = ?').get(Number(tiketId) || 0);
}

/**
 * Update progress pemasangan: status → `diproses` (atau `ditugaskan` bila teknisi
 * baru ditetapkan tanpa catatan progress), teknisi diperbarui, catatan masuk
 * riwayat.
 *
 * @param {number} tiketId
 * @param {{catatan?:string, teknisiId?:number, oleh?:string, status?:string}} data
 */
function progress(tiketId, data = {}) {
  const t = ambil(tiketId);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.' };
  if (['selesai', 'ditutup', 'batal'].includes(t.status)) {
    return { ok: false, message: `Tiket ${t.nomor} sudah ${t.status} — progress tidak bisa diubah.` };
  }
  const teknisiId = data.teknisiId ? Number(data.teknisiId) : t.assigned_to;
  const status = ['baru', 'ditugaskan', 'diproses', 'kendala'].includes(data.status)
    ? data.status
    : (String(data.catatan || '').trim() ? 'diproses' : 'ditugaskan');
  db.prepare('UPDATE tiket SET status = ?, assigned_to = ?, updated_at = ? WHERE id = ?')
    .run(status, teknisiId || null, nowISO(), t.id);
  const namaTeknisi = teknisiId
    ? (db.prepare('SELECT nama FROM users WHERE id = ?').get(teknisiId) || {}).nama
    : '';
  catat(t.id, data.oleh, `Progress: status → ${status}${namaTeknisi ? ` · teknisi ${namaTeknisi}` : ''}`
    + `${String(data.catatan || '').trim() ? ` · ${String(data.catatan).trim()}` : ''}`);
  return {
    ok: true, id: t.id, nomor: t.nomor, status, teknisi: namaTeknisi || '',
    message: `Progress tiket ${t.nomor} diperbarui (${status})${namaTeknisi ? ` · teknisi ${namaTeknisi}` : ''}.`
  };
}

/**
 * Tidak bisa dipasang → status `kendala` + kendala disimpan di `tiket.kendala`.
 * @param {number} tiketId
 * @param {{kendala:string, teknisiId?:number, oleh?:string}} data
 */
function kendala(tiketId, data = {}) {
  const t = ambil(tiketId);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.' };
  const teks = String(data.kendala || '').trim();
  if (!teks) return { ok: false, message: 'Kendala wajib diisi (alasan tidak bisa dipasang).' };
  if (['selesai', 'ditutup', 'batal'].includes(t.status)) {
    return { ok: false, message: `Tiket ${t.nomor} sudah ${t.status} — kendala tidak bisa dicatat.` };
  }
  const teknisiId = data.teknisiId ? Number(data.teknisiId) : t.assigned_to;
  db.prepare('UPDATE tiket SET status = ?, kendala = ?, assigned_to = ?, updated_at = ? WHERE id = ?')
    .run('kendala', teks.slice(0, 500), teknisiId || null, nowISO(), t.id);
  const namaTeknisi = teknisiId
    ? (db.prepare('SELECT nama FROM users WHERE id = ?').get(teknisiId) || {}).nama
    : '';
  catat(t.id, data.oleh, `Kendala pemasangan${namaTeknisi ? ` (${namaTeknisi})` : ''}: ${teks}`);
  return {
    ok: true, id: t.id, nomor: t.nomor, status: 'kendala', kendala: teks, teknisi: namaTeknisi || '',
    message: `Kendala tiket ${t.nomor} dicatat: ${teks.slice(0, 120)}`
  };
}

/**
 * Sudah terpasang → tutup tiket (status `selesai`, waktu selesai diisi).
 *
 * Saat menutup, admin memilih **metode pembayaran** (`cash`/`transfer`) yang
 * disimpan di `tiket.metode_bayar`; nilainya ditampilkan di dashboard monitoring
 * dan ikut pada pesan WhatsApp ke grup maupun pelanggan (`{metodebayar}`).
 *
 * @param {number} tiketId
 * @param {{catatan?:string, teknisiId?:number, oleh?:string, metodeBayar?:string, paksa?:boolean}} data
 */
function tutup(tiketId, data = {}) {
  const t = ambil(tiketId);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.' };
  if (['selesai', 'ditutup'].includes(t.status)) {
    return { ok: false, message: `Tiket ${t.nomor} sudah ${t.status}.` };
  }
  const metode = normalMetode(data.metodeBayar);
  if (!metode && !data.paksa) {
    return { ok: false, message: 'Pilih metode pembayaran (Cash / Transfer) saat menutup tiket pemasangan.' };
  }
  const teknisiId = data.teknisiId ? Number(data.teknisiId) : t.assigned_to;
  db.prepare(`UPDATE tiket SET status = 'selesai', assigned_to = ?, metode_bayar = ?, resolved_at = ?, updated_at = ?
    WHERE id = ?`).run(teknisiId || null, metode, nowISO(), nowISO(), t.id);
  const namaTeknisi = teknisiId
    ? (db.prepare('SELECT nama FROM users WHERE id = ?').get(teknisiId) || {}).nama
    : '';
  const namaMetode = labelMetode(metode);
  catat(t.id, data.oleh, `Pemasangan SELESAI${namaTeknisi ? ` oleh ${namaTeknisi}` : ''}`
    + `${namaMetode ? ` · pembayaran ${namaMetode}` : ''}`
    + `${String(data.catatan || '').trim() ? ` · ${String(data.catatan).trim()}` : ''} — tiket ditutup.`);
  return {
    ok: true, id: t.id, nomor: t.nomor, status: 'selesai', teknisi: namaTeknisi || '',
    metode_bayar: metode, metode_label: namaMetode,
    message: `Tiket ${t.nomor} ditutup (pemasangan selesai${namaMetode ? ` · pembayaran ${namaMetode}` : ''})`
      + `${namaTeknisi ? ` · teknisi ${namaTeknisi}` : ''}.`
  };
}

/** Simpan/ubah metode pembayaran pada tiket pasang baru (tanpa menutup tiket). */
function setMetodeBayar(tiketId, nilai, oleh) {
  const t = ambil(tiketId);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.' };
  const metode = normalMetode(nilai);
  if (!metode) return { ok: false, message: 'Metode pembayaran tidak dikenal (pilih Cash atau Transfer).' };
  db.prepare('UPDATE tiket SET metode_bayar = ?, updated_at = ? WHERE id = ?').run(metode, nowISO(), t.id);
  const label = labelMetode(metode);
  catat(t.id, oleh, `Metode pembayaran diubah menjadi ${label}.`);
  return { ok: true, id: t.id, nomor: t.nomor, metode_bayar: metode, metode_label: label, message: `Pembayaran ${t.nomor}: ${label}.` };
}

/** Daftar teknisi aktif (untuk pemilih di dashboard monitoring). */
function daftarTeknisi() {
  return db.prepare("SELECT id, nama FROM users WHERE aktif = 1 AND role <> 'pelanggan' ORDER BY nama").all();
}

module.exports = {
  KATEGORI, METODE_BAYAR, labelMetode, normalMetode, passwordTiket,
  buatOtomatis, progress, kendala, tutup, setMetodeBayar, daftarTeknisi, ringkasPelanggan, catat
};

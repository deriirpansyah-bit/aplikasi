'use strict';

/**
 * Berhenti Langganan (customer churn).
 *
 * Satu baris tabel `berhenti_langganan` = satu permintaan berhenti langganan yang
 * diisi admin: data pelanggan (nama, no. layanan, alamat, no. WhatsApp), alasan,
 * status modem (sudah/belum diambil) beserta serial number-nya.
 *
 * Fungsi nyata yang dijalankan `simpan()`:
 *  1. menyimpan/memperbarui baris `berhenti_langganan`;
 *  2. bila `nonaktifkan_layanan` aktif → `layanan.status = 'berhenti'` dan status
 *     pelanggan diubah ke master “Berhenti” (bila ada), plus serial modem
 *     dikembalikan ke stok aset saat modemnya sudah diambil;
 *  3. mengirim WhatsApp ke **grup tujuan `berhenti`** memakai template
 *     `berhenti_langganan_grup` (hasil nyata vendor disimpan di
 *     `berhenti_langganan.wa_grup_*`), dan opsional ke nomor pelanggan.
 *
 * Kegagalan WhatsApp TIDAK membatalkan penyimpanan data (sama seperti modul lain).
 */

const { db, nowISO } = require('../db');
const util = require('./util');

const MODEM = {
  sudah: 'Sudah diambil',
  belum: 'Belum diambil'
};

const STATUS = {
  berhenti: 'Berhenti',
  menunggu: 'Menunggu penarikan perangkat',
  selesai: 'Selesai'
};

function daftar(filter = {}) {
  let where = ' WHERE 1=1';
  const params = [];
  if (filter.q) {
    where += ' AND (b.nama LIKE ? OR b.no_layanan LIKE ? OR b.no_wa LIKE ? OR b.alasan LIKE ?)';
    const q = `%${filter.q}%`;
    params.push(q, q, q, q);
  }
  if (filter.modem && MODEM[filter.modem]) { where += ' AND b.modem_diambil = ?'; params.push(filter.modem); }
  if (filter.status && STATUS[filter.status]) { where += ' AND b.status = ?'; params.push(filter.status); }
  if (filter.dari) { where += ' AND b.tanggal >= ?'; params.push(filter.dari); }
  if (filter.sampai) { where += ' AND b.tanggal <= ?'; params.push(filter.sampai); }
  return db.prepare(`SELECT b.*, p.kode AS kode_pelanggan, p.telepon AS telepon_pelanggan, l.kode AS kode_layanan_lama
    FROM berhenti_langganan b
    LEFT JOIN pelanggan p ON p.id = b.pelanggan_id
    LEFT JOIN layanan l ON l.id = b.layanan_id
    ${where} ORDER BY b.tanggal DESC, b.id DESC LIMIT 500`).all(...params);
}

function ambil(id) {
  return db.prepare(`SELECT b.*, p.kode AS kode_pelanggan, p.telepon AS telepon_pelanggan,
      p.alamat AS alamat_pelanggan, l.kode AS kode_layanan_lama
    FROM berhenti_langganan b
    LEFT JOIN pelanggan p ON p.id = b.pelanggan_id
    LEFT JOIN layanan l ON l.id = b.layanan_id
    WHERE b.id = ?`).get(Number(id) || 0) || null;
}

function ringkas() {
  const r = db.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN modem_diambil = 'sudah' THEN 1 ELSE 0 END) AS modem_sudah,
      SUM(CASE WHEN modem_diambil = 'belum' THEN 1 ELSE 0 END) AS modem_belum,
      SUM(CASE WHEN wa_grup_status = 'terkirim' THEN 1 ELSE 0 END) AS wa_terkirim
    FROM berhenti_langganan`).get();
  return {
    total: r.total || 0, modem_sudah: r.modem_sudah || 0,
    modem_belum: r.modem_belum || 0, wa_terkirim: r.wa_terkirim || 0
  };
}

/** Cari pelanggan + layanan dari no. layanan / nama / no. HP (untuk prefill form). */
function cariPelanggan(q) {
  const kata = String(q || '').trim();
  if (!kata) return [];
  const like = `%${kata}%`;
  return db.prepare(`SELECT l.id AS layanan_id, l.kode AS no_layanan, l.status AS status_layanan,
      l.serial_number, p.id AS pelanggan_id, p.nama, p.telepon, p.alamat
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE l.kode LIKE ? OR p.nama LIKE ? OR p.kode LIKE ? OR p.telepon LIKE ?
    ORDER BY (l.kode = ?) DESC, p.nama LIMIT 20`).all(like, like, like, like, kata);
}

/** Normalisasi nomor WA agar konsisten disimpan (0… → 62…). */
function rapikanNomor(v) {
  let n = String(v == null ? '' : v).replace(/[^\d+]/g, '');
  if (!n) return '';
  if (n.startsWith('+')) n = n.slice(1);
  if (n.startsWith('0')) n = '62' + n.slice(1);
  if (n.startsWith('620')) n = '62' + n.slice(3);
  return n;
}

/**
 * Simpan (buat/perbarui) satu permintaan berhenti langganan.
 * @returns {Promise<{ok:boolean, message:string, id?:number, wa?:object}>}
 */
async function simpan(body, opts = {}) {
  const b = body || {};
  const id = util.toInt(b.id, 0);
  const lama = id ? ambil(id) : null;
  if (id && !lama) return { ok: false, message: 'Data berhenti langganan tidak ditemukan.' };

  // No. layanan menentukan pelanggan & layanan (bila ada di database).
  const noLayanan = String(b.no_layanan || '').trim();
  let layananRow = null;
  if (b.layanan_id) layananRow = db.prepare('SELECT * FROM layanan WHERE id = ?').get(util.toInt(b.layanan_id, 0)) || null;
  if (!layananRow && noLayanan) {
    layananRow = db.prepare('SELECT * FROM layanan WHERE LOWER(kode) = LOWER(?)').get(noLayanan) || null;
  }
  const pelangganRow = layananRow
    ? db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(layananRow.pelanggan_id)
    : (b.pelanggan_id ? db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(util.toInt(b.pelanggan_id, 0)) : null);

  const nama = String(b.nama || '').trim() || (pelangganRow ? pelangganRow.nama : '');
  const alamat = String(b.alamat || '').trim() || (pelangganRow ? (pelangganRow.alamat || '') : '');
  const noWa = rapikanNomor(b.no_wa || (pelangganRow ? pelangganRow.telepon : ''));
  const alasan = String(b.alasan || '').trim();
  const modem = String(b.modem_diambil) === 'sudah' ? 'sudah' : 'belum';
  const serial = String(b.serial_number || '').trim();
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(b.tanggal || '')) ? String(b.tanggal) : new Date().toISOString().slice(0, 10);
  const status = STATUS[b.status] ? b.status : 'berhenti';
  const nonaktifkan = String(b.nonaktifkan_layanan) === '0' ? 0 : 1;
  const catatan = String(b.catatan || '').trim().slice(0, 500);

  if (!nama) return { ok: false, message: 'Nama pelanggan wajib diisi.' };
  if (!noLayanan && !layananRow) return { ok: false, message: 'No. layanan wajib diisi.' };
  if (!alasan) return { ok: false, message: 'Alasan berhenti langganan wajib diisi (dipakai pada pesan grup).' };
  if (!noWa) return { ok: false, message: 'No. WhatsApp wajib diisi.' };

  const nilai = [
    pelangganRow ? pelangganRow.id : null,
    layananRow ? layananRow.id : null,
    nama, noLayanan || (layananRow ? layananRow.kode : ''), alamat, noWa, alasan,
    modem, serial, tanggal, status, nonaktifkan, catatan
  ];

  let barisId;
  if (lama) {
    db.prepare(`UPDATE berhenti_langganan SET pelanggan_id=?, layanan_id=?, nama=?, no_layanan=?, alamat=?,
        no_wa=?, alasan=?, modem_diambil=?, serial_number=?, tanggal=?, status=?, nonaktifkan_layanan=?,
        catatan=?, updated_at=? WHERE id=?`).run(...nilai, nowISO(), lama.id);
    barisId = lama.id;
  } else {
    barisId = Number(db.prepare(`INSERT INTO berhenti_langganan
      (pelanggan_id, layanan_id, nama, no_layanan, alamat, no_wa, alasan, modem_diambil,
       serial_number, tanggal, status, nonaktifkan_layanan, catatan, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...nilai, nowISO()).lastInsertRowid);
  }

  // Efek nyata pada data pelanggan/layanan.
  const efek = terapkanStatus(barisId, { nonaktifkan, modem, serial, alasan, oleh: opts.oleh });

  // Notifikasi WhatsApp.
  let wa = null;
  const kirimWa = b.kirim_wa === undefined ? true : String(b.kirim_wa) === '1';
  if (kirimWa) {
    try {
      wa = await require('./notif').eventBerhentiLangganan(barisId, {
        ref: `berhenti-${barisId}-${Date.now()}`,
        keNomor: String(b.kirim_wa_pelanggan) === '1'
      });
    } catch (err) {
      wa = { ok: false, terkirim: 0, message: 'Notifikasi gagal: ' + err.message };
    }
  }

  const bagian = [`Data berhenti langganan ${nama} (${noLayanan || '-'}) disimpan.`];
  if (efek.layanan) bagian.push(`Layanan ${efek.layanan} → berhenti.`);
  if (efek.serial) bagian.push(efek.serial);
  if (wa) bagian.push(wa.terkirim ? `WA grup: ${wa.message}` : `WA grup gagal: ${wa.message}`);
  return { ok: true, id: barisId, efek, wa, message: bagian.join(' ') };
}

/**
 * Terapkan akibat dari berhenti langganan. Idempoten.
 * - status layanan → 'berhenti'
 * - status pelanggan → master “Berhenti” (bila ada)
 * - modem sudah diambil → serial dikembalikan ke stok aset
 */
function terapkanStatus(barisId, opsi = {}) {
  const b = ambil(barisId);
  if (!b) return {};
  const hasil = {};
  if (Number(b.nonaktifkan_layanan) && b.layanan_id) {
    const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(b.layanan_id);
    if (l && l.status !== 'berhenti') {
      db.prepare("UPDATE layanan SET status = 'berhenti' WHERE id = ?").run(l.id);
      hasil.layanan = l.kode;
      // Catatan diaudit lewat log_aktivitas (bukan isolir_riwayat: tabel itu
      // menghitung kejadian isolir dan tidak boleh tercampur berhenti langganan).
      try {
        require('../db').logAktivitas({ nama: opsi.oleh || 'sistem' }, 'berhenti langganan',
          'layanan', l.id, `${l.kode} → berhenti. Alasan: ${b.alasan || '-'}`);
      } catch (e) { /* opsional */ }
    }
    if (b.pelanggan_id) {
      const st = db.prepare("SELECT id FROM status_pelanggan WHERE LOWER(nama) LIKE '%berhenti%' LIMIT 1").get();
      if (st) db.prepare('UPDATE pelanggan SET status_id = ? WHERE id = ?').run(st.id, b.pelanggan_id);
    }
  }
  // Modem sudah diambil → serial kembali ke stok (hanya bila masih tertaut ke layanan).
  if (b.modem_diambil === 'sudah' && b.layanan_id) {
    try {
      const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(b.layanan_id);
      const out = l ? require('./ont-stok').lepasSerial(l, opsi.oleh || 'berhenti langganan') : null;
      if (out && out.ok && out.serial) {
        hasil.serial = `Serial ${out.serial} dikembalikan ke stok aset.`;
        db.prepare("UPDATE layanan SET serial_number = '', item_ont_id = NULL WHERE id = ?").run(l.id);
      } else if (out && out.serial) {
        hasil.serial = `Serial ${out.serial}: ${out.message}`;
      }
    } catch (e) {
      hasil.serial = `Serial tidak dapat dilepas: ${e.message}`;
    }
  }
  return hasil;
}

function hapus(id) {
  const b = ambil(id);
  if (!b) return { ok: false, message: 'Data tidak ditemukan.' };
  db.prepare('DELETE FROM berhenti_langganan WHERE id = ?').run(b.id);
  return { ok: true, message: `Data berhenti langganan ${b.nama} dihapus.` };
}

function opsiModem() { return Object.entries(MODEM); }
function opsiStatus() { return Object.entries(STATUS); }

module.exports = {
  MODEM, STATUS, daftar, ambil, ringkas, cariPelanggan, rapikanNomor, simpan, terapkanStatus, hapus,
  opsiModem, opsiStatus
};

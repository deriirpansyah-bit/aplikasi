'use strict';

/**
 * Hapus pelanggan beserta seluruh data terkait.
 *
 * Yang dihapus (dalam satu transaksi):
 *   • pembayaran + baris kas hasil pembayaran (`keuangan` ref tagihan)
 *   • tagihan + fee sales per invoice
 *   • tiket + komentar + dispatch
 *   • penjualan manual (fee pemasangan) milik pelanggan/layanan
 *   • pemakaian, pesan antrian yang menyebut pelanggan, mutasi bank yang
 *     sudah dicocokkan ke invoice pelanggan (hanya penanda cocoknya)
 *   • layanan (serial aset dikembalikan ke stok lebih dulu)
 *   • pelanggan
 *
 * Yang TIDAK dihapus:
 *   • `log_aktivitas` & `catatan_perubahan` (jejak audit tetap)
 *   • baris kas non-tagihan (mis. biaya pemasangan tunai) — hanya pembayaran
 *     invoice yang dibalik, karena kas manual adalah catatan keuangan nyata
 *   • akun portal: dinonaktifkan dan dilepas (pelanggan_id = NULL)
 *
 * Secret PPPoE di router dihapus lebih dulu oleh pemanggil (butuh async).
 */

const { db, nowISO } = require('../db');
const ontStok = require('./ont-stok');
const akunPortal = require('./akun-portal');

/** Ringkasan data yang akan ikut terhapus (dipakai dialog konfirmasi). */
function rangkuman(pelangganId) {
  const satu = (sql, ...p) => {
    try { return db.prepare(sql).get(...p).c || 0; } catch (e) { return 0; }
  };
  const layanan = db.prepare('SELECT id, kode, status, pppoe_user, mikrotik_id, serial_number FROM layanan WHERE pelanggan_id = ?').all(pelangganId);
  const ids = layanan.map(l => l.id);
  const inIds = ids.length ? `(${ids.join(',')})` : '(NULL)';
  const layananIds = ids.length ? ids : [-1];
  const tagihan = db.prepare('SELECT id FROM tagihan WHERE pelanggan_id = ?').all(pelangganId).map(t => t.id);
  return {
    layanan,
    jumlah: {
      layanan: layanan.length,
      tagihan: tagihan.length,
      tiket: satu('SELECT COUNT(*) AS c FROM tiket WHERE pelanggan_id = ?', pelangganId),
      pembayaran: satu('SELECT COUNT(*) AS c FROM pembayaran WHERE pelanggan_id = ? OR tagihan_id IN (SELECT id FROM tagihan WHERE pelanggan_id = ?)', pelangganId, pelangganId),
      pemakaian: satu(`SELECT COUNT(*) AS c FROM pemakaian WHERE layanan_id IN ${inIds}`, ...layananIds),
      penjualan: satu('SELECT COUNT(*) AS c FROM penjualan WHERE pelanggan_id = ? OR layanan_id IN (' + layananIds.join(',') + ')', pelangganId),
      serial: satu('SELECT COUNT(*) AS c FROM inventaris_serial WHERE status = \'terpasang\' AND layanan_id IN (' + layananIds.join(',') + ')'),
      akun: satu('SELECT COUNT(*) AS c FROM pelanggan_akun WHERE pelanggan_id = ?', pelangganId)
        + satu("SELECT COUNT(*) AS c FROM users WHERE pelanggan_id = ? AND role = 'pelanggan'", pelangganId),
      isolir: satu("SELECT COUNT(*) AS c FROM isolir_riwayat WHERE pelanggan_id = ? AND jenis = 'isolir'", pelangganId),
      berhenti: satu('SELECT COUNT(*) AS c FROM berhenti_langganan WHERE pelanggan_id = ?', pelangganId),
      topup: satu('SELECT COUNT(*) AS c FROM topup_saldo WHERE pelanggan_id = ?', pelangganId)
    },
    tagihanIds: tagihan,
    nilaiTagihan: db.prepare('SELECT COALESCE(SUM(total),0) AS v, COALESCE(SUM(dibayar),0) AS d FROM tagihan WHERE pelanggan_id = ?').get(pelangganId)
  };
}

/**
 * Jalankan penghapusan menyeluruh.
 * @returns {{ok:boolean, message:string, rangkuman:object, rincian:object}}
 */
function hapus({ pelangganId, actor = 'sistem', alasan = '' }) {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId);
  if (!p) return { ok: false, message: 'Pelanggan tidak ditemukan.' };
  const ring = rangkuman(pelangganId);
  const ids = ring.layanan.map(l => l.id);
  const idList = ids.length ? ids.join(',') : '';
  const rincian = { serialKembali: [], akun: [], kasDibalik: 0, pembayaran: 0, tagihan: 0, tiket: 0, penjualan: 0, berhenti: 0, wallet: 0, topup: 0 };

  const tx = db.transaction(() => {
    // 1) Serial aset kembali ke stok (memakai jalur resmi supaya mutasi stok tercatat)
    for (const l of ring.layanan) {
      const out = ontStok.lepasSerial(l, actor);
      if (out && out.serial) rincian.serialKembali.push(out.serial);
    }

    // 1b) Data Berhenti Langganan milik pelanggan ini ikut dihapus
    //     (termasuk baris yang hanya mencatat no. layanan saat pelanggan_id kosong).
    const kodeLayanan = ring.layanan.map(l => String(l.kode || '').trim()).filter(Boolean);
    rincian.berhenti = db.prepare('DELETE FROM berhenti_langganan WHERE pelanggan_id = ?').run(pelangganId).changes;
    for (const kode of kodeLayanan) {
      rincian.berhenti += db.prepare('DELETE FROM berhenti_langganan WHERE pelanggan_id IS NULL AND no_layanan = ?').run(kode).changes;
    }

    // 1c) Wallet: riwayat saldo & topup pelanggan ikut dibersihkan.
    rincian.wallet = db.prepare('DELETE FROM wallet_mutasi WHERE pelanggan_id = ?').run(pelangganId).changes;
    rincian.topup = db.prepare('DELETE FROM topup_saldo WHERE pelanggan_id = ?').run(pelangganId).changes;

    if (idList) {
      // 2) Kas hasil pembayaran invoice dibalik (bukan kas manual)
      const kas = db.prepare(`DELETE FROM keuangan WHERE ref_tipe = 'tagihan'
        AND ref_id IN (SELECT id FROM tagihan WHERE pelanggan_id = ?)`).run(pelangganId);
      rincian.kasDibalik = kas.changes;
      rincian.pembayaran = db.prepare('DELETE FROM pembayaran WHERE pelanggan_id = ? OR tagihan_id IN (SELECT id FROM tagihan WHERE pelanggan_id = ?)')
        .run(pelangganId, pelangganId).changes;
      db.prepare('DELETE FROM fee_sales WHERE tagihan_id IN (SELECT id FROM tagihan WHERE pelanggan_id = ?) OR pelanggan_id = ?')
        .run(pelangganId, pelangganId);
      rincian.tagihan = db.prepare('DELETE FROM tagihan WHERE pelanggan_id = ?').run(pelangganId).changes;
      rincian.penjualan = db.prepare(`DELETE FROM penjualan WHERE pelanggan_id = ? OR layanan_id IN (${idList})`)
        .run(pelangganId).changes;

      // 3) Tiket + komentar + dispatch
      db.prepare(`DELETE FROM tiket_komentar WHERE tiket_id IN (SELECT id FROM tiket WHERE pelanggan_id = ?)`).run(pelangganId);
      db.prepare(`DELETE FROM dispatch WHERE tiket_id IN (SELECT id FROM tiket WHERE pelanggan_id = ?)`).run(pelangganId);
      rincian.tiket = db.prepare('DELETE FROM tiket WHERE pelanggan_id = ?').run(pelangganId).changes;

      // 4) Pemakaian & riwayat isolir/modem (riwayat pelanggan ikut dibersihkan)
      db.prepare(`DELETE FROM pemakaian WHERE layanan_id IN (${idList})`).run();
      db.prepare('DELETE FROM isolir_riwayat WHERE pelanggan_id = ?').run(pelangganId);
      db.prepare('DELETE FROM modem_riwayat WHERE pelanggan_id = ?').run(pelangganId);

      // 5) Penanda cocok mutasi bank dilepas (mutasi bank adalah catatan bank nyata)
      db.prepare(`UPDATE mutasi_bank SET tagihan_id = NULL, terrekonsiliasi = 0, keterangan = TRIM(COALESCE(keterangan,'') || ' · pelanggan dihapus')
        WHERE tagihan_id IN (SELECT id FROM tagihan WHERE pelanggan_id = ?)`).run(pelangganId);

      // 6) Antrian pesan yang menyebut layanan pelanggan ini
      for (const l of ring.layanan) {
        db.prepare("DELETE FROM pesan_antrian WHERE ref LIKE ? AND status = 'menunggu'").run(`%${l.kode}%`);
      }

      db.prepare(`DELETE FROM layanan WHERE pelanggan_id = ?`).run(pelangganId);
    }

    // 7) Akun portal: dinonaktifkan & dilepas, bukan dihapus.
    //    Termasuk akun pengguna aplikasi (role `pelanggan`) yang dibuat dari
    //    form Pelanggan Baru — dinonaktifkan & dilepas dari pelanggan.
    rincian.akun = akunPortal.lepasSemua(pelangganId, `Pelanggan dihapus ${new Date().toISOString().slice(0, 10)}${alasan ? ' — ' + alasan : ''}`)
      .map(a => a.username);
    rincian.akunPengguna = akunPortal.lepasSemuaPengguna(pelangganId).map(u => u.username);

    // 8) Pelanggan
    db.prepare('DELETE FROM pelanggan WHERE id = ?').run(pelangganId);

    // 9) Jejak audit perubahan data (log_aktivitas TIDAK dihapus)
    db.prepare(`INSERT INTO catatan_perubahan (entitas, entitas_id, aksi, sebelum, sesudah, user_nama, created_at)
      VALUES ('pelanggan', ?, 'hapus', ?, ?, ?, ?)`).run(
      String(pelangganId),
      JSON.stringify({ kode: p.kode, nama: p.nama, telepon: p.telepon, alasan }),
      JSON.stringify({ dihapus: rincian }), actor, nowISO());
  });
  tx();

  return {
    ok: true, rangkuman: ring, rincian,
    message: `Pelanggan ${p.nama} dihapus — ${ring.jumlah.layanan} layanan, ${rincian.tagihan} invoice, `
      + `${rincian.pembayaran} pembayaran, ${rincian.tiket} tiket, ${rincian.penjualan} penjualan. `
      + `Akun portal/login: ${[...rincian.akun, ...(rincian.akunPengguna || [])].length
        ? [...rincian.akun, ...(rincian.akunPengguna || [])].join(', ') + ' dinonaktifkan & dilepas' : 'tidak ada'}.`
  };
}

/** Daftar pilihan alasan hapus (dari setting, dipisah tanda |). */
/**
 * Daftar alasan hapus pelanggan. Sumber utama = master
 * **Master Data → Alasan Hapus Pelanggan** (`alasan_hapus_pelanggan`), dengan
 * cadangan setting lama `pelanggan.alasan_hapus` (dipisah “|”) bila master kosong.
 */
function alasanList() {
  const { getSetting } = require('../db');
  try {
    const rows = db.prepare('SELECT nama FROM alasan_hapus_pelanggan WHERE aktif = 1 ORDER BY urutan, nama').all();
    if (rows.length) return rows.map(r => r.nama);
  } catch (e) { /* tabel belum ada */ }
  return String(getSetting('pelanggan.alasan_hapus', 'Pindah alamat|Berhenti berlangganan|Lainnya'))
    .split('|').map(x => x.trim()).filter(Boolean);
}

module.exports = { rangkuman, hapus, alasanList };

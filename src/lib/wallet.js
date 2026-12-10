'use strict';

/**
 * Wallet pelanggan & Topup saldo lewat payment gateway.
 *
 * Alur:
 *   1. Admin/pelanggan membuat permintaan topup (`topup_saldo`, status `menunggu`)
 *      → dibuat invoice di gateway (Xendit/Midtrans/Tripay/Duitku) bila aktif.
 *   2. Pembayaran terverifikasi (webhook gateway) menandai topup `lunas` **sekali**
 *      (idempoten) dan menambah `pelanggan.saldo` + baris `wallet_mutasi`.
 *   3. Saldo bisa dipakai membayar tagihan (`pakaiUntukTagihan`) — mengurangi saldo
 *      dan membuat pembayaran biasa lewat `billing.bayar()`, jadi buku kas tetap satu.
 *
 * Nominal & kelipatan mengikuti setelan `wallet.minimal` / `wallet.kelipatan`.
 */

const { db, getSetting, nowISO, nextDoc } = require('../db');
const util = require('./util');

const STATUS = { menunggu: 'Menunggu pembayaran', lunas: 'Lunas', batal: 'Dibatalkan', gagal: 'Gagal' };

function setelan() {
  return {
    aktif: String(getSetting('wallet.aktif', '1')) === '1',
    minimal: Math.max(1, util.toInt(getSetting('wallet.minimal', '10000'), 10000)),
    kelipatan: Math.max(1, util.toInt(getSetting('wallet.kelipatan', '10000'), 10000))
  };
}

function saldo(pelangganId) {
  const p = db.prepare('SELECT saldo FROM pelanggan WHERE id = ?').get(Number(pelangganId) || 0);
  return p ? Number(p.saldo || 0) : 0;
}

function riwayat(pelangganId, limit = 30) {
  return db.prepare(`SELECT * FROM wallet_mutasi WHERE pelanggan_id = ? ORDER BY id DESC LIMIT ?`)
    .all(Number(pelangganId) || 0, Math.min(200, Number(limit) || 30));
}

function daftarTopup(filter = {}) {
  let where = ' WHERE 1=1';
  const params = [];
  if (filter.pelanggan_id) { where += ' AND t.pelanggan_id = ?'; params.push(filter.pelanggan_id); }
  if (filter.status && STATUS[filter.status]) { where += ' AND t.status = ?'; params.push(filter.status); }
  if (filter.q) {
    where += ' AND (t.nomor LIKE ? OR p.nama LIKE ? OR p.kode LIKE ?)';
    const q = `%${filter.q}%`;
    params.push(q, q, q);
  }
  return db.prepare(`SELECT t.*, p.nama AS pelanggan, p.kode AS kode_pelanggan, p.telepon
    FROM topup_saldo t JOIN pelanggan p ON p.id = t.pelanggan_id
    ${where} ORDER BY t.id DESC LIMIT 300`).all(...params);
}

function ambil(id) {
  return db.prepare('SELECT * FROM topup_saldo WHERE id = ?').get(Number(id) || 0) || null;
}

function ambilNomor(nomor) {
  return db.prepare('SELECT * FROM topup_saldo WHERE nomor = ?').get(String(nomor || '')) || null;
}

/** Validasi nominal topup. */
function cekNominal(nominal) {
  const s = setelan();
  const n = util.toInt(nominal);
  if (!s.aktif) return { ok: false, message: 'Topup wallet sedang dinonaktifkan administrator.' };
  if (n < s.minimal) return { ok: false, message: `Nominal topup minimal Rp ${s.minimal.toLocaleString('id-ID')}.` };
  if (s.kelipatan > 1 && n % s.kelipatan !== 0) {
    return { ok: false, message: `Nominal topup harus kelipatan Rp ${s.kelipatan.toLocaleString('id-ID')}.` };
  }
  return { ok: true, nominal: n };
}

/**
 * Buat permintaan topup (+ invoice gateway bila ada).
 * @param {{pelanggan_id:number, nominal:number, origin?:string, catatan?:string}} data
 */
async function buatTopup(data = {}) {
  const cek = cekNominal(data.nominal);
  if (!cek.ok) return cek;
  const pelangganId = util.toInt(data.pelanggan_id);
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId);
  if (!p) return { ok: false, message: 'Pelanggan tidak ditemukan.' };

  const nomor = nextDoc('TU', 'topup_saldo', 'nomor');
  const info = db.prepare(`INSERT INTO topup_saldo (nomor, pelanggan_id, nominal, status, catatan, created_at)
    VALUES (?,?,?, 'menunggu', ?, ?)`).run(nomor, p.id, cek.nominal, String(data.catatan || '').slice(0, 300), nowISO());
  const id = Number(info.lastInsertRowid);

  // Invoice di gateway (memakai tipe penggunaan "topup").
  let charge = null;
  let pesan = `Permintaan topup ${nomor} dibuat (Rp ${cek.nominal.toLocaleString('id-ID')}).`;
  try {
    const pg = require('../integrations/payments');
    const row = pg.gatewayAktif({ tipe: 'topup' });
    if (pg.aktif() && row) {
      charge = await pg.createCharge({
        nomor, total: cek.nominal, gatewayId: row.id, origin: data.origin,
        pelanggan: { nama: p.nama, email: p.email || '', telepon: p.telepon || '' },
        deskripsi: `Topup saldo ${nomor}`
      });
      if (charge && charge.ok) {
        db.prepare('UPDATE topup_saldo SET provider = ?, pg_ref = ?, pg_url = ?, pg_meta = ? WHERE id = ?')
          .run(charge.provider || '', String(charge.contractId || charge.ref || ''), charge.url || '',
            pg.metaJson(charge.meta || {}), id);
        pesan += charge.jenis === 'va'
          ? ` Virtual Account ${charge.va_label || charge.va_channel} ${charge.va} dibuat — transfer tepat Rp ${cek.nominal.toLocaleString('id-ID')}.`
          : ` Invoice ${charge.provider} dibuat.`;
      } else if (charge) {
        pesan += ` Gateway gagal: ${charge.message}. Topup tetap tercatat sebagai “menunggu” (bisa dibayar manual/tunai).`;
        db.prepare('UPDATE topup_saldo SET provider = ? WHERE id = ?').run(charge.provider || '', id);
      }
    } else {
      pesan += ' Payment gateway untuk topup belum aktif — topup tercatat menunggu konfirmasi admin.';
    }
  } catch (err) {
    pesan += ` Gateway gagal: ${err.message}.`;
  }
  return { ok: true, id, nomor, nominal: cek.nominal, url: charge && charge.url ? charge.url : '', charge, message: pesan };
}

/**
 * Tandai topup LUNAS & tambah saldo. Idempoten: topup yang sudah lunas tidak
 * menambah saldo dua kali.
 */
function tandaiLunas(idAtauNomor, opsi = {}) {
  const row = typeof idAtauNomor === 'string' ? ambilNomor(idAtauNomor) : ambil(idAtauNomor);
  if (!row) return { ok: false, message: 'Topup tidak ditemukan.' };
  if (row.status === 'lunas') return { ok: true, dilewati: true, message: `Topup ${row.nomor} sudah lunas.`, saldo: saldo(row.pelanggan_id) };

  /* Metode pembayaran & bukti (opsional) ikut tersimpan bila diisi dari modal
     “Tandai Lunas” pada halaman Topup Wallet. */
  const metode = String(opsi.metode_kode || '').trim().toLowerCase();
  const metodeSah = ['cash', 'transfer', 'pg', 'va'].includes(metode) ? metode : '';
  const tx = db.transaction(() => {
    db.prepare(`UPDATE topup_saldo SET status = 'lunas', paid_at = ?, metode_kode = COALESCE(NULLIF(?,''), metode_kode),
        bukti = COALESCE(NULLIF(?,''), bukti), bukti_nama = COALESCE(NULLIF(?,''), bukti_nama),
        catatan = COALESCE(NULLIF(?,''), catatan) WHERE id = ?`)
      .run(nowISO(), metodeSah, String(opsi.bukti || '').slice(0, 500), String(opsi.bukti_nama || '').slice(0, 160),
        String(opsi.catatan || '').slice(0, 400), row.id);
    db.prepare('UPDATE pelanggan SET saldo = COALESCE(saldo,0) + ? WHERE id = ?').run(row.nominal, row.pelanggan_id);
    db.prepare(`INSERT INTO wallet_mutasi (pelanggan_id, jenis, nominal, sumber, ref_tipe, ref_id, keterangan, created_at)
      VALUES (?, 'masuk', ?, 'topup', 'topup', ?, ?, ?)`).run(
      row.pelanggan_id, row.nominal, row.id, `Topup ${row.nomor} (${opsi.provider || row.provider || 'manual'})`, nowISO());
  });
  tx();
  return {
    ok: true, nomor: row.nomor, nominal: row.nominal, pelanggan_id: row.pelanggan_id,
    saldo: saldo(row.pelanggan_id),
    message: `Topup ${row.nomor} lunas — saldo bertambah Rp ${row.nominal.toLocaleString('id-ID')}.`
  };
}

/** Pakai saldo untuk membayar tagihan. */
function pakaiUntukTagihan(pelangganId, tagihanId, opsi = {}) {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(Number(pelangganId) || 0);
  if (!p) return { ok: false, message: 'Pelanggan tidak ditemukan.' };
  const t = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(Number(tagihanId) || 0);
  if (!t) return { ok: false, message: 'Tagihan tidak ditemukan.' };
  if (t.pelanggan_id !== p.id) return { ok: false, message: 'Tagihan ini bukan milik pelanggan tersebut.' };
  const sisa = Number(t.total) - Number(t.dibayar);
  if (sisa <= 0) return { ok: false, message: 'Tagihan sudah lunas.' };
  const pakai = Math.min(sisa, saldo(p.id));
  if (pakai <= 0) return { ok: false, message: 'Saldo wallet tidak mencukupi.' };

  const billing = require('./billing');
  const metode = db.prepare("SELECT id FROM metode_pembayaran WHERE kode='saldo' OR nama LIKE '%saldo%' LIMIT 1").get();
  const out = billing.bayar(t.id, {
    jumlah: pakai, metode_id: metode ? metode.id : null, referensi: `saldo:${t.nomor}:${Date.now()}`,
    user_nama: opsi.oleh || 'sistem', catatan: 'Dibayar memakai saldo wallet'
  });
  if (!out.ok) return out;

  const tx = db.transaction(() => {
    db.prepare('UPDATE pelanggan SET saldo = COALESCE(saldo,0) - ? WHERE id = ?').run(pakai, p.id);
    db.prepare(`INSERT INTO wallet_mutasi (pelanggan_id, jenis, nominal, sumber, ref_tipe, ref_id, keterangan, created_at)
      VALUES (?, 'keluar', ?, 'tagihan', 'tagihan', ?, ?, ?)`).run(
      p.id, pakai, t.id, `Bayar ${t.nomor} memakai saldo`, nowISO());
  });
  tx();
  return {
    ok: true, dipakai: pakai, bayar: out, saldo: saldo(p.id),
    message: `Saldo Rp ${pakai.toLocaleString('id-ID')} dipakai untuk ${t.nomor}. Sisa saldo Rp ${saldo(p.id).toLocaleString('id-ID')}.`
  };
}

function hapus(id) {
  const row = ambil(id);
  if (!row) return { ok: false, message: 'Topup tidak ditemukan.' };
  if (row.status === 'lunas') {
    return { ok: false, message: 'Topup yang sudah lunas tidak bisa dihapus (saldo sudah masuk). Batalkan lewat riwayat wallet bila perlu.' };
  }
  db.prepare('DELETE FROM topup_saldo WHERE id = ?').run(row.id);
  return { ok: true, message: `Topup ${row.nomor} dihapus.` };
}

module.exports = {
  STATUS, setelan, saldo, riwayat, daftarTopup, ambil, ambilNomor, cekNominal,
  buatTopup, tandaiLunas, pakaiUntukTagihan, hapus
};

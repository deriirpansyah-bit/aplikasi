'use strict';

const { db, getSetting, nowISO, nextDoc } = require('../db');
const util = require('./util');

/**
 * Logika inti billing: pembuatan tagihan, pembayaran, dan sinkronisasi
 * ke buku kas. Dipakai oleh route admin maupun webhook payment gateway.
 */

/**
 * Apakah kode unik ikut dijumlahkan ke total tagihan?
 * Default AKTIF: invoice = harga + kode unik (mis. Rp 10.000 + 512 = Rp 10.512),
 * sehingga nominal transfer pelanggan sudah termasuk kode unik dan mutasi bank
 * langsung cocok. Bisa dimatikan lewat Pengaturan → Billing.
 */
function kodeUnikMasukTotal() {
  return String(getSetting('billing.kode_unik_masuk_total', '1')) === '1';
}

/**
 * Angka kode unik yang dipakai untuk satu layanan (0 bila nonaktif).
 * @param {object} layanan
 * @param {{kode_unik?:number}} [opts] paksa nilai tertentu (dipakai saat menyimpan)
 */
function kodeUnikLayanan(layanan, opts = {}) {
  if (opts.kode_unik != null) return Math.max(0, util.toInt(opts.kode_unik));
  if (layanan == null) return 0;
  if (Number(layanan.kode_unik_aktif) !== 1) return 0;
  return Math.max(0, util.toInt(layanan.kode_unik));
}

/**
 * Hitung komponen tagihan.
 *
 * `total` = jumlah dasar (tarif − diskon) + pajak + biaya admin + **kode unik**
 * (saat `billing.kode_unik_masuk_total` aktif). Kode unik dikembalikan terpisah
 * supaya bisa ditampilkan sebagai baris tersendiri pada invoice.
 */
function hitungTagihan(layanan, opts = {}) {
  const paket = layanan.paket_id ? db.prepare('SELECT * FROM paket WHERE id=?').get(layanan.paket_id) : null;
  /* PROMO: bila periode tagihan berada di dalam masa promo layanan ini, dasar
     tagihan memakai HARGA PROMO (menggantikan tarif). Setelah masa promo habis,
     otomatis kembali ke tarif normal (tarif − diskon) tanpa aksi tambahan. */
  const promoLib = require('./promo');
  const promo = opts.periode ? promoLib.untukLayanan(layanan.id, opts.periode) : null;
  /* `dasar_manual` dipakai promo BAYAR LANGSUNG (Paket Tahunan/Bulanan): total yang
     dibayar di muka dibagi rata per bulan, jadi nominal invoice ditentukan promo
     (bukan tarif paket). Tanpa opsi ini perilakunya tidak berubah. */
  const dasar = opts.dasar_manual != null
    ? Math.max(0, util.toInt(opts.dasar_manual))
    : (promo
      ? Math.max(0, Number(promo.harga_promo) || 0)
      : Math.max(0, (util.toInt(layanan.tarif) || 0) - (util.toInt(layanan.diskon) || 0)));
  // PPN per layanan: bila layanan.ppn = 0 → tanpa pajak (kecuali nominal pajak diminta manual).
  let pajakPersen;
  if (opts.pajak_persen != null) pajakPersen = util.toNum(opts.pajak_persen);
  else if (layanan.ppn != null && Number(layanan.ppn) === 0) pajakPersen = 0;
  else pajakPersen = util.toNum((paket && paket.pajak_persen) || getSetting('billing.pajak_persen', '0'));
  const pajak = Math.round(dasar * pajakPersen / 100);
  const biaya = util.toInt(opts.biaya_admin != null ? opts.biaya_admin : getSetting('billing.biaya_admin', '0'));
  /* Kode unik TIDAK dipakai pada invoice promo bayar langsung: totalnya harus tepat
     sebesar porsi paket (mis. 950.000 / 12), bukan + kode unik layanan. */
  const unik = opts.dasar_manual != null
    ? 0
    : (kodeUnikMasukTotal() || opts.kode_unik != null ? kodeUnikLayanan(layanan, opts) : 0);
  return {
    jumlah: dasar, pajak, biaya_admin: biaya, kode_unik: unik,
    total: dasar + pajak + biaya + unik,
    promo: promo || null,
    promo_id: promo ? promo.promo_id : null,
    promo_nama: promo ? promo.promo_nama : ''
  };
}

function buatTagihan(layanan, periode, opts = {}) {
  const ada = db.prepare('SELECT id FROM tagihan WHERE layanan_id=? AND periode=?').get(layanan.id, periode);
  if (ada) return { ok: false, reason: 'sudah ada', id: ada.id };
  const h = hitungTagihan(layanan, { ...opts, periode });
  const hariJatuhTempo = opts.jatuh_tempo || layanan.jatuh_tempo || getSetting('billing.jatuh_tempo_hari', '10');
  // "Bulan Jatuh Tempo = Bulan Berikutnya" → tagihan periode ini jatuh tempo di bulan berikutnya.
  const periodeJatuhTempo = layanan.bulan_jatuh_tempo === 'bulan-berikutnya' ? util.periodAdd(periode, 1) : periode;
  const jatuhTempo = util.dueDate(periodeJatuhTempo, hariJatuhTempo);
  const nomor = nextDoc(getSetting('billing.prefix', 'INV'), 'tagihan', 'nomor');
  const rupiah = (n) => 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');
  const catatan = opts.catatan
    || (h.promo
      ? (opts.dasar_manual != null
        ? `Promo bayar langsung “${h.promo_nama}” — ${rupiah(opts.dasar_manual)} dari total `
          + `${rupiah(h.promo.harga_total || 0)} (normal ${rupiah(layanan.tarif)}/bulan)`
        : `Harga promo “${h.promo_nama}” ${rupiah(h.promo.harga_promo)}/bulan (normal ${rupiah(layanan.tarif)})`)
      : '');
  const info = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon, denda,
    kode_unik, total, dibayar, jatuh_tempo, status, created_at, catatan, promo_id) VALUES (?,?,?,?,?,?,?,?,0,?,?,0,?,'belum',?,?,?)`).run(
    nomor, layanan.pelanggan_id, layanan.id, periode, h.jumlah, h.pajak, h.biaya_admin, 0, h.kode_unik, h.total,
    jatuhTempo, nowISO(), catatan, h.promo_id || null);
  return {
    ok: true, id: info.lastInsertRowid, nomor, total: h.total, kode_unik: h.kode_unik, jatuh_tempo: jatuhTempo,
    promo_id: h.promo_id || null, promo_nama: h.promo_nama || ''
  };
}

/**
 * Generate tagihan massal.
 *
 * Layanan **isolir tetap ditagih** (status 'aktif' + 'isolir'): pelanggan yang
 * diisolir masih punya kewajiban membayar, dan tanpa tagihan baru isolirnya
 * tidak akan pernah bisa dibuka lewat pembayaran.
 *
 * @param {string} periode YYYY-MM
 * @param {{paket_id?:number, area_id?:number, layanan_id?:number, billing_tipe?:string,
 *          status?:string[], jatuh_tempo_max?:number, jatuh_tempo_min?:number}} filter
 */
function generateMassal(periode, filter = {}) {
  const status = Array.isArray(filter.status) && filter.status.length ? filter.status : ['aktif', 'isolir'];
  let sql = `SELECT * FROM layanan WHERE status IN (${status.map(() => '?').join(',')})`;
  const params = [...status];
  if (filter.billing_tipe) { sql += " AND COALESCE(billing_tipe,'pascabayar')=?"; params.push(filter.billing_tipe); }
  if (filter.paket_id) { sql += ' AND paket_id=?'; params.push(filter.paket_id); }
  if (filter.area_id) { sql += ' AND area_id=?'; params.push(filter.area_id); }
  if (filter.layanan_id) { sql += ' AND id=?'; params.push(filter.layanan_id); }
  // Metode "mengikuti jatuh tempo": hanya layanan yang tanggal jatuh temponya sudah tiba.
  if (filter.jatuh_tempo_max != null) { sql += ' AND COALESCE(jatuh_tempo,10) <= ?'; params.push(filter.jatuh_tempo_max); }
  if (filter.jatuh_tempo_min != null) { sql += ' AND COALESCE(jatuh_tempo,10) >= ?'; params.push(filter.jatuh_tempo_min); }
  const list = db.prepare(sql).all(...params);
  const hasil = { dibuat: 0, dilewati: 0, total: 0, nomor: [], ids: [] };
  const tx = db.transaction(() => {
    for (const l of list) {
      const res = buatTagihan(l, periode, filter);
      if (res.ok) { hasil.dibuat++; hasil.total += res.total; hasil.nomor.push(res.nomor); hasil.ids.push(res.id); }
      else hasil.dilewati++;
    }
  });
  tx();
  return hasil;
}

/** Jumlah layanan yang akan ditagih untuk sebuah periode + filter (tanpa menulis apa pun). */
function perkiraanGenerate(periode, filter = {}) {
  const status = Array.isArray(filter.status) && filter.status.length ? filter.status : ['aktif', 'isolir'];
  let sql = `SELECT COUNT(*) AS c FROM layanan WHERE status IN (${status.map(() => '?').join(',')})`;
  const params = [...status];
  if (filter.billing_tipe) { sql += " AND COALESCE(billing_tipe,'pascabayar')=?"; params.push(filter.billing_tipe); }
  if (filter.jatuh_tempo_max != null) { sql += ' AND COALESCE(jatuh_tempo,10) <= ?'; params.push(filter.jatuh_tempo_max); }
  const total = db.prepare(sql).get(...params).c;
  const sudah = db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE periode = ?').get(periode).c;
  return { layanan: total, tagihan_periode: sudah, akan_dibuat: Math.max(0, total - sudah) };
}

function hitungDenda(tagihan) {
  const persen = util.toNum(getSetting('billing.denda_persen', '0'));
  if (!persen) return 0;
  const mulai = util.toInt(getSetting('billing.denda_mulai_hari', '0'));
  if (new Date().toISOString().slice(0, 10) <= tagihan.jatuh_tempo) return 0;
  const telatHari = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(tagihan.jatuh_tempo + 'T00:00:00').getTime()) / 86400000);
  if (telatHari < mulai) return 0;
  return Math.round(((tagihan.total - tagihan.dibayar) * persen) / 100);
}

/** Catat pembayaran + entri kas. Aman dipanggil berulang (idempoten per referensi). */
function bayar(tagihanId, opts = {}) {
  const t = db.prepare('SELECT * FROM tagihan WHERE id=?').get(tagihanId);
  if (!t) return { ok: false, message: 'Tagihan tidak ditemukan.' };
  if (t.status === 'batal') return { ok: false, message: 'Tagihan sudah dibatalkan.' };
  const sisa = t.total - t.dibayar;
  if (sisa <= 0) return { ok: false, message: 'Tagihan sudah lunas.' };
  if (opts.referensi) {
    const dup = db.prepare('SELECT id FROM pembayaran WHERE referensi=? AND tagihan_id=?').get(opts.referensi, t.id);
    if (dup) return { ok: false, message: 'Pembayaran dengan referensi ini sudah tercatat.' };
  }
  let jumlah = util.toInt(opts.jumlah, sisa);
  if (jumlah <= 0) return { ok: false, message: 'Jumlah pembayaran harus lebih dari nol.' };
  if (jumlah > sisa) jumlah = sisa;
  let denda = 0;
  if (!t.denda) {
    denda = hitungDenda(t);
    if (denda > 0) db.prepare('UPDATE tagihan SET denda=?, total=total+? WHERE id=?').run(denda, denda, t.id);
  }
  const totalBaru = t.total + denda;
  const dibayarBaru = t.dibayar + jumlah;
  const status = dibayarBaru >= totalBaru ? 'lunas' : 'sebagian';
  db.prepare('UPDATE tagihan SET dibayar=?, status=?, paid_at=?, metode_id=?, catatan=COALESCE(NULLIF(?,\'\'), catatan) WHERE id=?')
    .run(dibayarBaru, status, status === 'lunas' ? nowISO() : t.paid_at || null, opts.metode_id || t.metode_id || null, opts.catatan || '', t.id);
  const metode = opts.metode_id ? db.prepare('SELECT nama FROM metode_pembayaran WHERE id=?').get(opts.metode_id) : null;
  /* Bukti pembayaran (foto kwitansi / screenshot transfer) ikut disimpan supaya
     bisa diperiksa kembali di riwayat pembayaran & detail invoice. */
  db.prepare(`INSERT INTO pembayaran (tagihan_id, pelanggan_id, tanggal, jumlah, metode_id, referensi, provider, status,
      catatan, bukti, bukti_nama, user_nama, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(t.id, t.pelanggan_id, opts.tanggal || new Date().toISOString().slice(0, 10), jumlah,
    opts.metode_id || null, opts.referensi || '', opts.provider || '', status === 'lunas' ? 'lunas' : 'sebagian', opts.catatan || '',
    String(opts.bukti || '').slice(0, 500), String(opts.bukti_nama || '').slice(0, 160),
    opts.user_nama || 'sistem', nowISO());
  db.prepare(`INSERT INTO keuangan (tanggal, jenis, kategori, sumber, keterangan, nominal, ref_tipe, ref_id, user_nama, created_at)
    VALUES (?, 'masuk', 'pendapatan', 'tagihan', ?, ?, 'tagihan', ?, ?, ?)`).run(
    opts.tanggal || new Date().toISOString().slice(0, 10),
    `Pembayaran ${t.nomor} — ${metode ? metode.nama : (opts.provider || 'pembayaran')}`,
    jumlah, t.id, opts.user_nama || 'sistem', nowISO());

  // Penyesuaian jatuh tempo: bila layanan memakai "menyesuaikan", tanggal jatuh tempo ikut tanggal bayar.
  try {
    const lay = db.prepare('SELECT * FROM layanan WHERE id = ?').get(t.layanan_id);
    if (lay && lay.penyesuaian_jatuh_tempo === 'menyesuaikan') {
      const hari = new Date(String(opts.tanggal || new Date().toISOString().slice(0, 10)) + 'T00:00:00').getDate();
      if (hari >= 1 && hari <= 31) db.prepare('UPDATE layanan SET jatuh_tempo = ? WHERE id = ?').run(hari, lay.id);
    }
  } catch (err) { /* penyesuaian opsional */ }

  // tagihan terkait mutasi bank yang cocok
  if (opts.mutasi_id) db.prepare('UPDATE mutasi_bank SET terrekonsiliasi=1, tagihan_id=? WHERE id=?').run(t.id, opts.mutasi_id);

  // Buka isolir + ubah profil router kembali ke profil langganan ditangani
  // pemanggil lewat `isolir.setelahBayar()` (butuh aksi router async).
  const sisaLain = db.prepare("SELECT COUNT(*) AS c FROM tagihan WHERE layanan_id=? AND status IN ('belum','sebagian') AND id<>?").get(t.layanan_id, t.id).c;
  return {
    ok: true, status, dibayar: jumlah, total: totalBaru, sisa: totalBaru - dibayarBaru, denda,
    nomor: t.nomor, tagihan_id: t.id, layanan_id: t.layanan_id, sisa_tagihan: sisaLain,
    lunas_layanan: status === 'lunas' && sisaLain === 0
  };
}

/** Pembayaran dari webhook: cari tagihan lewat nomor invoice. */
function bayarByNomor(nomor, opts = {}) {
  const t = db.prepare('SELECT * FROM tagihan WHERE nomor=?').get(nomor);
  if (!t) return { ok: false, message: `Tagihan ${nomor} tidak ditemukan.` };
  return bayar(t.id, { ...opts, referensi: opts.referensi || `${opts.provider || 'pg'}:${nomor}` });
}

function hapusPembayaran(pembayaranId) {
  const p = db.prepare('SELECT * FROM pembayaran WHERE id=?').get(pembayaranId);
  if (!p) return { ok: false, message: 'Pembayaran tidak ditemukan.' };
  const t = db.prepare('SELECT * FROM tagihan WHERE id=?').get(p.tagihan_id);
  if (t) {
    const dibayar = Math.max(0, t.dibayar - p.jumlah);
    db.prepare('UPDATE tagihan SET dibayar=?, status=?, paid_at=? WHERE id=?').run(dibayar, dibayar >= t.total ? 'lunas' : (dibayar > 0 ? 'sebagian' : 'belum'), dibayar >= t.total ? t.paid_at : null, t.id);
  }
  db.prepare("DELETE FROM keuangan WHERE ref_tipe='tagihan' AND ref_id=? AND nominal=?").run(p.tagihan_id, p.jumlah);
  db.prepare('DELETE FROM pembayaran WHERE id=?').run(pembayaranId);
  return { ok: true, message: 'Pembayaran dihapus.' };
}

function batalTagihan(id) {
  const t = db.prepare('SELECT * FROM tagihan WHERE id=?').get(id);
  if (!t) return { ok: false, message: 'Tagihan tidak ditemukan.' };
  if (t.dibayar > 0) return { ok: false, message: 'Tagihan sudah memiliki pembayaran — hapus pembayarannya dulu.' };
  db.prepare("UPDATE tagihan SET status='batal' WHERE id=?").run(id);
  return { ok: true, message: 'Tagihan dibatalkan.' };
}

function hapusTagihan(id) {
  const t = db.prepare('SELECT * FROM tagihan WHERE id=?').get(id);
  if (!t) return { ok: false, message: 'Tagihan tidak ditemukan.' };
  const bayarN = db.prepare('SELECT COUNT(*) AS c FROM pembayaran WHERE tagihan_id=?').get(id).c;
  if (bayarN) return { ok: false, message: 'Tagihan punya riwayat pembayaran. Batalkan saja, jangan dihapus.' };
  db.prepare('DELETE FROM tagihan WHERE id=?').run(id);
  return { ok: true, message: `Tagihan ${t.nomor} dihapus.` };
}

module.exports = { hitungTagihan, kodeUnikLayanan, kodeUnikMasukTotal, buatTagihan, generateMassal, perkiraanGenerate, bayar, bayarByNomor, hapusPembayaran, batalTagihan, hapusTagihan, hitungDenda };

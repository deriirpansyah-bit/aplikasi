'use strict';

/**
 * **Dashboard Monitoring Pelanggan & Topologi Jaringan.**
 *
 * Permintaan pemilik aplikasi: satu dashboard khusus yang memantau
 * PELANGGAN → ODP → ODC → FIDER → OLT → ROUTER secara *real-time* dan menandai
 * **simbol merah** ketika ada bagian jaringan yang bermasalah, lengkap dengan
 * keterangan + data entitas, plus **pesan otomatis ke grup monitoring**.
 *
 * Aturan merah (ambang dapat diubah di halaman Pengaturan):
 *   • **Pelanggan** : layanannya TIDAK terhubung ke router (status `aktif` saja;
 *                     layanan **isolir dikecualikan** — memang sengaja diputus).
 *   • **ODP**       : lebih dari **3** layanan pada ODP itu tidak terhubung.
 *   • **ODC**       : lebih dari **2** ODP *berbeda* (yang tertaut ke ODC itu)
 *                     memiliki layanan tidak terhubung.
 *   • **FIDER**     : lebih dari **2** ODC *berbeda* (yang tertaut ke fider itu)
 *                     memiliki layanan tidak terhubung.
 *   • **OLT**       : lebih dari **2** FIDER *berbeda* (yang tertaut ke OLT itu)
 *                     memiliki layanan tidak terhubung.
 *   • **ROUTER**    : router tidak bisa dihubungi (tidak terhubung internet).
 *
 * Prinsip kejujuran (jangan diubah):
 *   • Status hanya dari hasil panggilan NYATA ke perangkat (`koneksi.cek`,
 *     `mikrotik.test`). Tidak ada status offline karangan.
 *   • Data uji/`tidak ada router`/`belum punya user` dihitung sebagai “tidak
 *     terhubung” hanya bila memang itu hasil perangkat (bukan asumsi).
 *   • Kegagalan kirim WhatsApp dicatat apa adanya (`terkirim_status`), halaman
 *     menampilkannya — tidak pernah mengaku terkirim.
 *
 * Semua hasil disimpan di `mon_topo_cek` (per layanan) dan `mon_topo_status`
 * (per entitas) supaya dashboard bisa tampil cepat tanpa memanggil router
 * berkali-kali, dan penjadwal bisa mengirim peringatan sekali per kejadian.
 */

const { db, getSetting, setSetting, nowISO } = require('../db');
const waktu = require('./waktu');
const util = require('./util');
const koneksi = require('./koneksi');
const monitoring = require('./monitoring');

/** Tipe entitas yang dipantau (urutan tampil di dashboard). */
const TIPE = ['pelanggan', 'odp', 'odc', 'fider', 'olt', 'router'];

const LABEL = {
  pelanggan: 'Pelanggan / Layanan',
  odp: 'ODP',
  odc: 'ODC',
  fider: 'FIDER',
  olt: 'OLT',
  router: 'Router'
};

/** Status koneksi yang dianggap “tidak terhubung” (bukan online). */
const TIDAK_TERHUBUNG = ['offline', 'gagal', 'tanpa-user', 'tanpa-router'];

function angka(v, min, max, cadangan) {
  const n = Number(v);
  if (!Number.isFinite(n)) return cadangan;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Setelan dashboard & penjadwal (semua punya nilai aman). */
function setelan() {
  return {
    aktif: String(getSetting('mon_topo.aktif', '1')) === '1',
    intervalMenit: angka(getSetting('mon_topo.interval_menit', '5'), 1, 720, 5),
    batasLayanan: angka(getSetting('mon_topo.batas_layanan', '300'), 1, 2000, 300),
    ambangOdp: angka(getSetting('mon_topo.odp_ambang', '3'), 1, 100, 3),
    ambangOdc: angka(getSetting('mon_topo.odc_ambang', '2'), 1, 100, 2),
    ambangFider: angka(getSetting('mon_topo.fider_ambang', '2'), 1, 100, 2),
    ambangOlt: angka(getSetting('mon_topo.olt_ambang', '2'), 1, 100, 2),
    waAktif: String(getSetting('mon_topo.wa_aktif', '1')) === '1',
    /* Grup untuk entitas jaringan (ODP/ODC/FIDER/OLT/ROUTER). */
    grup: String(getSetting('mon_topo.grup', 'monitoring-server') || 'monitoring-server'),
    /* PELANGGAN/layanan punya grup SENDIRI (permintaan pemilik aplikasi):
       peringatan “layanan tidak terhubung” dikirim ke grup GANGGUAN, bukan ke
       grup monitoring server. */
    grupPelanggan: String(getSetting('mon_topo.grup_pelanggan', 'gangguan') || 'gangguan'),
    /* Kirim pemberitahuan koneksi layanan ke PELANGGAN dan/atau ke GRUP gangguan
       (dua sakelar terpisah, keduanya aktif secara bawaan). */
    waPelanggan: String(getSetting('mon_topo.wa_pelanggan', '1')) === '1',
    waGrupPelanggan: String(getSetting('mon_topo.wa_grup', '1')) === '1',
    ulangMenit: angka(getSetting('mon_topo.ulang_menit', '60'), 5, 1440, 60),
    routerAktif: String(getSetting('mon_topo.router_aktif', '1')) === '1',
    terakhir: getSetting('mon_topo.terakhir', ''),
    pesan: getSetting('mon_topo.pesan', '')
  };
}

function simpanSetelan(b = {}) {
  const isi = (k, v) => setSetting(k, String(v));
  isi('mon_topo.aktif', b.aktif === '0' ? '0' : '1');
  isi('mon_topo.interval_menit', angka(b.interval_menit, 1, 720, 5));
  isi('mon_topo.batas_layanan', angka(b.batas_layanan, 1, 2000, 300));
  isi('mon_topo.odp_ambang', angka(b.odp_ambang, 1, 100, 3));
  isi('mon_topo.odc_ambang', angka(b.odc_ambang, 1, 100, 2));
  isi('mon_topo.fider_ambang', angka(b.fider_ambang, 1, 100, 2));
  isi('mon_topo.olt_ambang', angka(b.olt_ambang, 1, 100, 2));
  isi('mon_topo.wa_aktif', b.wa_aktif === '0' ? '0' : '1');
  isi('mon_topo.grup', String(b.grup || 'monitoring-server').slice(0, 40));
  isi('mon_topo.grup_pelanggan', String(b.grup_pelanggan || 'gangguan').slice(0, 40));
  isi('mon_topo.wa_pelanggan', b.wa_pelanggan === '0' ? '0' : '1');
  isi('mon_topo.wa_grup', b.wa_grup === '0' ? '0' : '1');
  isi('mon_topo.ulang_menit', angka(b.ulang_menit, 5, 1440, 60));
  isi('mon_topo.router_aktif', b.router_aktif === '0' ? '0' : '1');
  return setelan();
}

/** Interval pemeriksaan sudah terlewati? (penjadwal dipanggil tiap menit) */
function jatuhTempo(s = setelan()) {
  if (!s.terakhir) return true;
  const menit = waktu.menitSejak(s.terakhir);
  return menit == null || menit >= s.intervalMenit;
}

/* =========================================================== data & cek */

/**
 * Daftar layanan yang diperiksa: **status `aktif`** saja.
 * Layanan `isolir` (juga nonaktif/berhenti/pending) TIDAK diperiksa karena
 * memang sengaja diputus — sesuai permintaan (“kecuali status isolir tidak”).
 */
function layananDiperiksa(batas = 300) {
  return db.prepare(`SELECT l.id, l.kode, l.pelanggan_id, l.paket_id, l.odp_id, l.odc_id, l.olt_id,
      l.mikrotik_id, l.pppoe_user, l.mode_user, l.status, l.area_id,
      p.nama AS pelanggan, p.kode AS pelanggan_kode, p.telepon,
      a.nama AS area_nama,
      o.kode AS odp_kode, o.nama AS odp_nama, o.odc_id AS odp_odc_id,
      od.kode AS odc_kode, od.nama AS odc_nama, od.fider_id AS odc_fider_id,
      f.kode AS fider_kode, f.nama AS fider_nama, f.olt_id AS fider_olt_id,
      olt.nama AS olt_nama
    FROM layanan l
    JOIN pelanggan p ON p.id = l.pelanggan_id
    LEFT JOIN area a ON a.id = l.area_id
    LEFT JOIN odp o ON o.id = l.odp_id
    LEFT JOIN odc od ON od.id = COALESCE(l.odc_id, o.odc_id)
    LEFT JOIN fider f ON f.id = od.fider_id
    LEFT JOIN olt olt ON olt.id = COALESCE(l.olt_id, f.olt_id)
    WHERE l.status = 'aktif'
    ORDER BY l.id LIMIT ?`).all(Math.max(1, Number(batas) || 300));
}

/** Simpan hasil cek satu layanan (dipakai dashboard, tanpa menunggu agregasi). */
function simpanCekLayanan(layananId, hasil) {
  const lama = db.prepare('SELECT * FROM mon_topo_cek WHERE layanan_id = ?').get(layananId);
  const tidak = TIDAK_TERHUBUNG.includes(String(hasil.status));
  const offlineSejak = tidak ? (lama && lama.offline_sejak ? lama.offline_sejak : nowISO()) : '';
  db.prepare(`INSERT INTO mon_topo_cek (layanan_id, status, keterangan, router_id, checked_at, offline_sejak)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(layanan_id) DO UPDATE SET status = excluded.status, keterangan = excluded.keterangan,
      router_id = excluded.router_id, checked_at = excluded.checked_at, offline_sejak = excluded.offline_sejak`)
    .run(Number(layananId) || 0, String(hasil.status || 'belum'), String(hasil.keterangan || '').slice(0, 400),
      hasil.routerId || null, nowISO(), offlineSejak);
  return { tidakTerhubung: tidak, offlineSejak };
}

/** Semua hasil cek terakhir per layanan (map layanan_id → baris). */
function petaCek() {
  const out = new Map();
  try {
    for (const r of db.prepare('SELECT * FROM mon_topo_cek').all()) out.set(Number(r.layanan_id), r);
  } catch (e) { /* tabel belum ada */ }
  return out;
}

/* ============================================================== agregasi */

function kosong() {
  return { diperiksa: 0, online: 0, offline: 0, dilewati: 0, gagal: 0, routerDiperiksa: 0, routerGagal: 0 };
}

/**
 * Hitung status seluruh entitas berdasarkan hasil cek terakhir.
 *
 * @param {object} [opsi]
 * @param {string} [opsi.oleh] nama pelaku (audit)
 * @param {boolean} [opsi.kirimWa] kirim WhatsApp untuk entitas yang merah
 * @returns {Promise<{ringkas:object, entitas:object, merah:number}>}
 */
async function susunStatus(opsi = {}) {
  const s = setelan();
  const cek = petaCek();
  const layanan = layananDiperiksa(s.batasLayanan);
  const hasil = { ringkas: kosong(), entitas: {}, merah: 0 };

  /* ---------- 1) PELANGGAN (per layanan) ---------- */
  const pelanggan = [];
  const offlinePerOdp = new Map();
  const offlineOdcDariOdp = new Map();   // odc_id → Set(odp_id)
  for (const l of layanan) {
    const c = cek.get(Number(l.id));
    const status = c ? String(c.status) : 'belum';
    const tidak = TIDAK_TERHUBUNG.includes(status);
    hasil.ringkas.diperiksa++;
    if (status === 'online') hasil.ringkas.online++;
    else if (tidak) hasil.ringkas.offline++;
    else hasil.ringkas.dilewati++;
    if (!tidak) continue;
    pelanggan.push({
      tipe: 'pelanggan', id: l.id, kode: l.kode, nama: l.pelanggan, pelanggan_id: l.pelanggan_id,
      telepon: l.telepon, alamat: null, area: l.area_nama, paket_id: l.paket_id,
      status_layanan: l.status, status_koneksi: status,
      keterangan: (c && c.keterangan) || 'Belum diperiksa.',
      offline_sejak: (c && c.offline_sejak) || '', checked_at: (c && c.checked_at) || '',
      odp_id: l.odp_id, odp_kode: l.odp_kode, odc_id: l.odc_id || l.odp_odc_id,
      odc_kode: l.odc_kode, fider_id: l.odc_fider_id, fider_kode: l.fider_kode,
      olt_id: l.olt_id || l.fider_olt_id, olt_nama: l.olt_nama, mikrotik_id: l.mikrotik_id
    });
    if (l.odp_id) offlinePerOdp.set(Number(l.odp_id), (offlinePerOdp.get(Number(l.odp_id)) || 0) + 1);
    const odcId = Number(l.odc_id || l.odp_odc_id) || 0;
    if (odcId && l.odp_id) {
      if (!offlineOdcDariOdp.has(odcId)) offlineOdcDariOdp.set(odcId, new Set());
      offlineOdcDariOdp.get(odcId).add(Number(l.odp_id));
    }
  }
  hasil.entitas.pelanggan = pelanggan;
  hasil.ringkas.merahPelanggan = pelanggan.length;

  /* ---------- 2) ODP (lebih dari N layanan offline) ---------- */
  const odpMerah = [];
  for (const [odpId, jumlah] of offlinePerOdp) {
    if (jumlah <= s.ambangOdp) continue;
    const o = db.prepare(`SELECT o.*, a.nama AS area_nama, od.kode AS odc_kode, od.id AS odc_id
      FROM odp o LEFT JOIN area a ON a.id = o.area_id LEFT JOIN odc od ON od.id = o.odc_id
      WHERE o.id = ?`).get(odpId);
    if (!o) continue;
    const total = db.prepare("SELECT COUNT(*) c FROM layanan WHERE odp_id = ? AND status = 'aktif'").get(odpId).c;
    odpMerah.push({
      tipe: 'odp', id: odpId, kode: o.kode, nama: o.nama, area: o.area_nama, odc_id: o.odc_id, odc_kode: o.odc_kode,
      jumlah_tidak_terhubung: jumlah, jumlah_layanan: total,
      keterangan: `${jumlah} dari ${total} layanan aktif pada ODP ini tidak terhubung ke router (ambang: > ${s.ambangOdp}).`,
      kapasitas: o.kapasitas, koordinat: o.koordinat
    });
  }
  hasil.entitas.odp = odpMerah;
  hasil.ringkas.merahOdp = odpMerah.length;

  /* ---------- 3) ODC (lebih dari N ODP berbeda) ---------- */
  const odcMerah = [];
  for (const [odcId, setOdp] of offlineOdcDariOdp) {
    if (setOdp.size <= s.ambangOdc) continue;
    const od = db.prepare(`SELECT od.*, a.nama AS area_nama, f.kode AS fider_kode, f.nama AS fider_nama, f.id AS fider_id
      FROM odc od LEFT JOIN area a ON a.id = od.area_id LEFT JOIN fider f ON f.id = od.fider_id
      WHERE od.id = ?`).get(odcId);
    if (!od) continue;
    const daftarOdp = [...setOdp].map(id => (db.prepare('SELECT kode, nama FROM odp WHERE id = ?').get(id) || {}).kode)
      .filter(Boolean);
    odcMerah.push({
      tipe: 'odc', id: odcId, kode: od.kode, nama: od.nama, area: od.area_nama,
      fider_id: od.fider_id, fider_kode: od.fider_kode, fider_nama: od.fider_nama,
      jumlah_odp_bermasalah: setOdp.size, daftar_odp: daftarOdp,
      keterangan: `${setOdp.size} ODP berbeda pada ODC ini memiliki layanan tidak terhubung `
        + `(${daftarOdp.join(', ') || '-'}) — ambang: > ${s.ambangOdc} ODP.`
    });
  }
  hasil.entitas.odc = odcMerah;
  hasil.ringkas.merahOdc = odcMerah.length;

  /* ---------- 4) FIDER (lebih dari N ODC berbeda) ---------- */
  const odcPerFider = new Map();   // fider_id → Set(odc_id)
  for (const [odcId] of offlineOdcDariOdp) {
    const od = db.prepare('SELECT id, fider_id FROM odc WHERE id = ?').get(odcId);
    if (!od || !od.fider_id) continue;
    if (!odcPerFider.has(Number(od.fider_id))) odcPerFider.set(Number(od.fider_id), new Set());
    odcPerFider.get(Number(od.fider_id)).add(Number(od.id));
  }
  const fiderMerah = [];
  for (const [fiderId, setOdc] of odcPerFider) {
    if (setOdc.size <= s.ambangFider) continue;
    const f = db.prepare(`SELECT f.*, o.nama AS olt_nama, o.id AS olt_id, a.nama AS area_nama
      FROM fider f LEFT JOIN olt o ON o.id = f.olt_id LEFT JOIN area a ON a.id = f.area_id WHERE f.id = ?`).get(fiderId);
    if (!f) continue;
    const daftarOdc = [...setOdc].map(id => (db.prepare('SELECT kode FROM odc WHERE id = ?').get(id) || {}).kode)
      .filter(Boolean);
    fiderMerah.push({
      tipe: 'fider', id: fiderId, kode: f.kode, nama: f.nama, area: f.area_nama,
      olt_id: f.olt_id, olt_nama: f.olt_nama, jumlah_port: f.jumlah_port,
      jumlah_odc_bermasalah: setOdc.size, daftar_odc: daftarOdc,
      keterangan: `${setOdc.size} ODC berbeda pada fider ini memiliki layanan tidak terhubung `
        + `(${daftarOdc.join(', ') || '-'}) — ambang: > ${s.ambangFider} ODC.`
    });
  }
  hasil.entitas.fider = fiderMerah;
  hasil.ringkas.merahFider = fiderMerah.length;

  /* ---------- 5) OLT (lebih dari N FIDER berbeda) ---------- */
  const fiderPerOlt = new Map();   // olt_id → Set(fider_id)
  for (const [fiderId] of odcPerFider) {
    const f = db.prepare('SELECT id, olt_id FROM fider WHERE id = ?').get(fiderId);
    if (!f || !f.olt_id) continue;
    if (!fiderPerOlt.has(Number(f.olt_id))) fiderPerOlt.set(Number(f.olt_id), new Set());
    fiderPerOlt.get(Number(f.olt_id)).add(Number(f.id));
  }
  const oltMerah = [];
  for (const [oltId, setFider] of fiderPerOlt) {
    if (setFider.size <= s.ambangOlt) continue;
    const o = db.prepare('SELECT * FROM olt WHERE id = ?').get(oltId);
    if (!o) continue;
    const daftarFider = [...setFider].map(id => (db.prepare('SELECT kode, nama FROM fider WHERE id = ?').get(id) || {}).kode)
      .filter(Boolean);
    oltMerah.push({
      tipe: 'olt', id: oltId, nama: o.nama, kode: o.nama, host: o.host, vendor: o.vendor,
      jumlah_pon: o.jumlah_pon, tipe_olt: o.tipe_olt, status: o.status,
      jumlah_fider_bermasalah: setFider.size, daftar_fider: daftarFider,
      keterangan: `${setFider.size} FIDER berbeda pada OLT ini memiliki layanan tidak terhubung `
        + `(${daftarFider.join(', ') || '-'}) — ambang: > ${s.ambangOlt} FIDER.`
    });
  }
  hasil.entitas.olt = oltMerah;
  hasil.ringkas.merahOlt = oltMerah.length;

  /* ---------- 6) ROUTER ---------- */
  const routerMerah = [];
  /* `mon_topo.router_aktif = 0` → router TIDAK dipantau di dashboard ini
     (pemantauan router bisa dilakukan di menu Monitoring Server). Entitas
     router yang sebelumnya merah otomatis dikembalikan ke “ok”. */
  for (const r of (s.routerAktif ? monitoring.statusTerakhir() : [])) {
    if (!Number(r.aktif)) continue;
    if (String(r.status) === 'online') continue;
    routerMerah.push({
      tipe: 'router', id: r.id, nama: r.nama, kode: r.nama, host: r.host, port: r.port,
      mode: r.mode, status: r.status || 'belum-dicek', checked_at: r.checked_at,
      keterangan: String(r.status) === 'offline'
        ? `Router tidak terhubung: ${r.terakhir_pesan || 'tidak bisa dihubungi'}`
        : 'Router belum pernah/sedang tidak bisa diperiksa.'
    });
  }
  hasil.entitas.router = routerMerah;
  hasil.ringkas.merahRouter = routerMerah.length;

  /* ---------- 7) simpan status entitas + kirim WA ---------- */
  hasil.merah = pelanggan.length + odpMerah.length + odcMerah.length + fiderMerah.length
    + oltMerah.length + routerMerah.length;
  await simpanDanKirim(hasil.entitas, { oleh: opsi.oleh, kirimWa: opsi.kirimWa !== false, setelan: s });
  return hasil;

}

/** Simpan status entitas ke `mon_topo_status` + kirim WhatsApp bila perlu. */
async function simpanDanKirim(entitas, opsi = {}) {
  const s = opsi.setelan || setelan();
  const sekarang = nowISO();
  const wa = [];

  /* Status SEBELUM pembaruan. Dipakai untuk membedakan “kejadian baru” (baru
     terputus / terputus lagi setelah sempat online) dari “masih merah”.
     Wajib dibaca sebelum upsert — kalau dibaca sesudahnya semuanya sudah
     berstatus merah dan pesan pelanggan tidak akan pernah dikirim. */
  const sebelum = new Map();
  try {
    for (const r of db.prepare('SELECT * FROM mon_topo_status').all()) {
      sebelum.set(`${r.tipe}:${Number(r.ref_id)}`, r);
    }
  } catch (e) { /* tabel belum ada */ }

  const simpan = db.prepare(`INSERT INTO mon_topo_status
      (tipe, ref_id, status, jumlah, pesan, detail, checked_at, terkirim_at, terkirim_status, terkirim_pesan)
    VALUES (?,?,?,?,?,?,?, '', '', '')
    ON CONFLICT(tipe, ref_id) DO UPDATE SET status = excluded.status, jumlah = excluded.jumlah,
      pesan = excluded.pesan, detail = excluded.detail, checked_at = excluded.checked_at`);

  const urut = [];
  for (const tipe of TIPE) {
    for (const e of (entitas[tipe] || [])) urut.push({ tipe, e });
  }
  const terlihat = new Set();
  db.transaction(() => {
    for (const { tipe, e } of urut) {
      terlihat.add(`${tipe}:${e.id}`);
      simpan.run(tipe, Number(e.id) || 0, 'merah', Number(e.jumlah_tidak_terhubung
        || e.jumlah_odp_bermasalah || e.jumlah_odc_bermasalah || e.jumlah_fider_bermasalah || 1),
      String(e.keterangan || '').slice(0, 500), JSON.stringify(e).slice(0, 3000), sekarang);
    }
    /* Entitas yang sudah normal → tandai `ok` (bukan dihapus, supaya riwayat
       "kapan terakhir merah" masih bisa dibaca). */
    for (const r of db.prepare("SELECT tipe, ref_id FROM mon_topo_status WHERE status = 'merah'").all()) {
      if (!terlihat.has(`${r.tipe}:${r.ref_id}`)) {
        /* Kembali normal → `ok` DAN penanda kirim direset, supaya kejadian
           terputus berikutnya dihitung sebagai insiden baru (kirim lagi). */
        db.prepare(`UPDATE mon_topo_status SET status = 'ok', jumlah = 0, checked_at = ?,
            terkirim_at = '', terkirim_status = '', terkirim_pesan = ''
          WHERE tipe = ? AND ref_id = ?`).run(sekarang, r.tipe, r.ref_id);
      }
    }
  })();

  /* ---------- daftar layanan yang KEMBALI normal -----------------------
     Dibutuhkan untuk pemberitahuan “layanan kembali terhubung” (pelanggan +
     grup gangguan). Dibaca dari status SEBELUM pemeriksaan: merah → tidak
     merah lagi. */
  const kembali = [];
  for (const [kunci, lama] of sebelum) {
    if (String(lama.status) !== 'merah' || terlihat.has(kunci)) continue;
    if (!kunci.startsWith('pelanggan:')) continue;
    const layananId = Number(kunci.split(':')[1]);
    if (!layananId) continue;
    kembali.push({ layananId, sebelumnya: lama });
  }

  if (opsi.kirimWa === false) return { terkirim: 0, wa, kembali: kembali.length };

  /* Pemberitahuan koneksi layanan: OFFLINE (pelanggan + grup gangguan) dan
     ONLINE/kembali (pelanggan + grup gangguan). Template-nya bisa diedit di
     WhatsApp → Template Pesan (`layanan_offline_*` / `layanan_online_*`). */
  const notif = require('./notif');
  for (const { tipe, e } of urut) {
    if (tipe !== 'pelanggan') continue;
    const lama = sebelum.get(`${tipe}:${Number(e.id)}`) || null;
    if (lama && String(lama.status) === 'merah') continue;   // bukan kejadian baru
    if (!s.waPelanggan && !s.waGrupPelanggan) continue;
    let kirim;
    try {
      kirim = await notif.eventLayananKoneksi(e.id, 'offline', {
        keterangan: e.keterangan,
        offlineSejak: e.offline_sejak,
        kePelanggan: s.waPelanggan,
        keGrup: s.waGrupPelanggan,
        ref: `mon-layanan-offline-${e.id}-${Date.now()}`
      });
    } catch (err) { kirim = { ok: false, terkirim: 0, ringkas: err.message }; }
    wa.push({ tipe, id: e.id, keadaan: 'offline', ok: !!kirim.ok, ringkas: kirim.ringkas || '' });
    db.prepare('UPDATE mon_topo_status SET terkirim_at = ?, terkirim_status = ?, terkirim_pesan = ? WHERE tipe = ? AND ref_id = ?')
      .run(nowISO(), kirim.ok ? 'terkirim' : 'gagal', String(kirim.ringkas || '').slice(0, 400), tipe, Number(e.id));
  }
  for (const k of kembali) {
    if (!s.waPelanggan && !s.waGrupPelanggan) continue;
    let kirim;
    try {
      kirim = await notif.eventLayananKoneksi(k.layananId, 'online', {
        keterangan: 'Layanan kembali terhubung ke router',
        offlineSejak: (k.sebelumnya && k.sebelumnya.checked_at) || '',
        kePelanggan: s.waPelanggan,
        keGrup: s.waGrupPelanggan,
        ref: `mon-layanan-online-${k.layananId}-${Date.now()}`
      });
    } catch (err) { kirim = { ok: false, terkirim: 0, ringkas: err.message }; }
    wa.push({ tipe: 'pelanggan', id: k.layananId, keadaan: 'online', ok: !!kirim.ok, ringkas: kirim.ringkas || '' });
  }

  if (!s.waAktif) return { terkirim: wa.filter(w => w.ok).length, wa, kembali: kembali.length };

  /* Peringatan entitas TOPOLOGI (ODP/ODC/FIDER/OLT/ROUTER) — aturan tidak diubah. */
  for (const { tipe, e } of urut) {
    if (tipe === 'pelanggan') continue;
    const lama = sebelum.get(`${tipe}:${Number(e.id)}`) || null;
    if (!perluKirim(tipe, lama, s)) continue;
    const grupTujuan = grupUntuk(tipe, s);
    const hasilKirim = await kirimPeringatan(tipe, e, s, grupTujuan);
    wa.push({ tipe, id: e.id, grup: grupTujuan, ...hasilKirim });
    db.prepare('UPDATE mon_topo_status SET terkirim_at = ?, terkirim_status = ?, terkirim_pesan = ? WHERE tipe = ? AND ref_id = ?')
      .run(nowISO(), hasilKirim.ok ? 'terkirim' : 'gagal', String(hasilKirim.message || '').slice(0, 400),
        tipe, Number(e.id));
  }
  return { terkirim: wa.filter(w => w.ok).length, wa, kembali: kembali.length };
}

/**
 * Grup tujuan peringatan untuk satu tipe entitas.
 * Pelanggan/layanan → `mon_topo.grup_pelanggan` (bawaan **gangguan**);
 * ODP/ODC/FIDER/OLT/ROUTER → `mon_topo.grup` (bawaan **monitoring-server**).
 */
function grupUntuk(tipe, s = setelan()) {
  return String(tipe) === 'pelanggan' ? s.grupPelanggan : s.grup;
}

/**
 * Apakah peringatan entitas ini perlu dikirim pada putaran ini?
 *
 * **Pelanggan/layanan** (permintaan pemilik aplikasi): dikirim **SEKALI** per
 * kejadian — hanya ketika benar-benar baru terputus:
 *   • sebelumnya belum merah (pertama kali / setelah sempat online lagi), atau
 *   • percobaan kirim sebelumnya GAGAL (dicoba ulang setelah ≥5 menit).
 * Selama masih merah dan sudah terkirim → **tidak** dikirim ulang.
 *
 * Entitas jaringan lain memakai jeda ulang `mon_topo.ulang_menit` (perilaku
 * lama, tidak diubah).
 *
 * @param {string} tipe
 * @param {object|null} lama baris `mon_topo_status` SEBELUM pemeriksaan ini
 * @param {object} s setelan
 */
function perluKirim(tipe, lama, s = setelan()) {
  if (!lama) return true;
  if (String(tipe) === 'pelanggan') {
    if (String(lama.status) !== 'merah') return true;            // kejadian baru
    const sudahTerkirim = String(lama.terkirim_status || '') === 'terkirim' && !!lama.terkirim_at;
    if (sudahTerkirim) return false;                              // sudah diberitahukan
    const menit = lama.terkirim_at ? waktu.menitSejak(lama.terkirim_at) : null;
    return menit == null || menit >= 5;                           // ulangi hanya bila gagal kirim
  }
  if (!lama.terkirim_at) return true;
  const menit = waktu.menitSejak(lama.terkirim_at);
  return menit == null || menit >= s.ulangMenit;
}

/** Susun & kirim pesan peringatan satu entitas ke grup tujuannya. */
async function kirimPeringatan(tipe, e, s, grupTujuan) {
  const notif = require('./notif');
  /* Pastikan template `monitoring_topologi` ada (instalasi lama / data WA yang
     pernah dikosongkan). Dibuat dengan INSERT OR IGNORE — isi yang sudah ada
     tidak ditimpa. */
  try {
    if (!notif.template('monitoring_topologi')) {
      db.prepare('INSERT OR IGNORE INTO wa_template (kode, nama, isi, aktif) VALUES (?,?,?,1)')
        .run('monitoring_topologi', 'Monitoring Topologi (Pelanggan/ODP/ODC/FIDER/OLT/Router)', '{pesan}');
    }
  } catch (err) { /* bila tabel template tidak ada, kegagalan kirim dilaporkan di bawah */ }
  const teks = teksPeringatan(tipe, e, s);
  try {
    const out = await notif.keGrup('monitoring_topologi', {
      extra: { pesan: teks, topik: LABEL[tipe] || tipe }
    }, {
      tujuan: grupTujuan || grupUntuk(tipe, s),
      kejadian: 'monitoring_topologi',
      ref: `mon-topo-${tipe}-${e.id}-${Date.now()}`,
      paksa: true
    });
    return { ok: !!out.terkirim, message: out.message || (out.terkirim ? 'Terkirim.' : 'Gagal mengirim.') };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

/** Teks WhatsApp peringatan (data nyata entitas). */
function teksPeringatan(tipe, e, s = setelan()) {
  const baris = [`*⚠️ MONITORING ${String(LABEL[tipe] || tipe).toUpperCase()}*`,
    `${e.keterangan || ''}`, ''];
  if (tipe === 'pelanggan') {
    baris.push(`Pelanggan : ${e.nama || '-'} (${e.kode || '-'})`,
      `Status layanan : ${e.status_layanan || '-'}`,
      `Koneksi : ${e.status_koneksi || '-'}`,
      `Keterangan : ${e.keterangan || '-'}`,
      e.odp_kode ? `ODP : ${e.odp_kode}` : '',
      e.odc_kode ? `ODC : ${e.odc_kode}` : '',
      e.fider_kode ? `Fider : ${e.fider_kode}` : '',
      e.olt_nama ? `OLT : ${e.olt_nama}` : '',
      e.telepon ? `No. HP : ${e.telepon}` : '',
      e.offline_sejak ? `Offline sejak : ${waktu.bagian(e.offline_sejak).ymd} ${waktu.bagian(e.offline_sejak).jamTeks}` : '');
  } else if (tipe === 'odp') {
    baris.push(`ODP : ${e.kode} — ${e.nama || '-'}`,
      `Layanan tidak terhubung : ${e.jumlah_tidak_terhubung} dari ${e.jumlah_layanan} layanan aktif`,
      e.odc_kode ? `ODC induk : ${e.odc_kode}` : '',
      e.area ? `Area : ${e.area}` : '');
  } else if (tipe === 'odc') {
    baris.push(`ODC : ${e.kode} — ${e.nama || '-'}`,
      `ODP bermasalah : ${e.jumlah_odp_bermasalah}`,
      `Daftar ODP : ${(e.daftar_odp || []).join(', ') || '-'}`,
      e.fider_kode ? `Fider induk : ${e.fider_kode}` : '',
      e.area ? `Area : ${e.area}` : '');
  } else if (tipe === 'fider') {
    baris.push(`FIDER : ${e.kode || '-'} — ${e.nama || '-'}`,
      `ODC bermasalah : ${e.jumlah_odc_bermasalah}`,
      `Daftar ODC : ${(e.daftar_odc || []).join(', ') || '-'}`,
      e.olt_nama ? `OLT induk : ${e.olt_nama}` : '',
      e.area ? `Area : ${e.area}` : '');
  } else if (tipe === 'olt') {
    baris.push(`OLT : ${e.nama || '-'} (${String(e.tipe_olt || '').toUpperCase()} · ${e.jumlah_pon || 0} PON)`,
      e.host ? `Host : ${e.host}` : '',
      `FIDER bermasalah : ${e.jumlah_fider_bermasalah}`,
      `Daftar FIDER : ${(e.daftar_fider || []).join(', ') || '-'}`);
  } else if (tipe === 'router') {
    baris.push(`Router : ${e.nama || '-'}`,
      e.host ? `Host : ${e.host}:${e.port || ''}` : '',
      `Status : ${e.status || '-'}`,
      e.keterangan ? `Keterangan : ${e.keterangan}` : '',
      e.checked_at ? `Terakhir dicek : ${waktu.bagian(e.checked_at).ymd} ${waktu.bagian(e.checked_at).jamTeks}` : '');
  }
  baris.push('', `Waktu : ${waktu.tanggalPanjang()} ${waktu.bagian().jamTeks} ${waktu.labelZona()}`);
  if (tipe === 'pelanggan') {
    /* Pesan pelanggan dikirim SEKALI per kejadian — menyebutkannya membuat
       petugas grup gangguan tahu tidak akan ada pengulangan. */
    baris.push('Catatan : pesan ini dikirim sekali saat layanan baru terputus. '
      + 'Pesan berikutnya hanya bila layanan sempat terhubung lalu terputus lagi.');
  } else {
    baris.push(`Ambang : ODP > ${s.ambangOdp} · ODC > ${s.ambangOdc} ODP · FIDER > ${s.ambangFider} ODC · OLT > ${s.ambangOlt} FIDER`);
  }
  return baris.filter(x => x !== '' && x != null).join('\n').replace(/\n{3,}/g, '\n\n');
}

/* ======================================================== pemeriksaan */

let sedangJalan = false;

/**
 * Jalankan pemeriksaan lengkap: semua router + semua layanan aktif (kecuali
 * isolir) → agregasi topologi → simpan & kirim peringatan.
 *
 * @param {{oleh?:string, kirimWa?:boolean, batas?:number, paksa?:boolean}} [opsi]
 */
async function periksa(opsi = {}) {
  if (sedangJalan) return { ok: false, dilewati: true, message: 'Pemeriksaan topologi sedang berjalan.' };
  sedangJalan = true;
  const mulai = Date.now();
  const s = setelan();
  try {
    if (!s.aktif && !opsi.paksa) {
      return { ok: false, dilewati: true, message: 'Monitoring topologi nonaktif (Pengaturan).' };
    }
    /* ---------- router ---------- */
    const ringkas = kosong();
    if (s.routerAktif) {
      const mikrotik = require('../integrations/mikrotik');
      for (const r of monitoring.routerDipantau()) {
        if (!Number(r.aktif)) continue;
        ringkas.routerDiperiksa++;
        let out;
        try { out = await mikrotik.test(r); } catch (err) { out = { ok: false, message: err.message }; }
        monitoring.simpanStatus(r.id, !!(out && out.ok), out && out.message);
        if (!out || !out.ok) ringkas.routerGagal++;
      }
    }

    /* ---------- layanan ---------- */
    const daftar = layananDiperiksa(opsi.batas || s.batasLayanan);
    for (const l of daftar) {
      let hasil;
      try {
        hasil = await koneksi.cek(l, { force: true });
      } catch (err) {
        hasil = { status: 'gagal', keterangan: `Pemeriksaan gagal: ${err.message}` };
        ringkas.gagal++;
      }
      hasil.routerId = l.mikrotik_id || null;
      simpanCekLayanan(l.id, hasil);
      try { koneksi.simpanStatus(l.id, hasil); } catch (e) { /* kolom opsional */ }
    }

    const susun = await susunStatus({ oleh: opsi.oleh, kirimWa: opsi.kirimWa !== false });
    const total = {
      ...susun.ringkas,
      ...ringkasDi(susun, ringkas),
      merah: susun.merah,
      durasi_ms: Date.now() - mulai
    };
    setSetting('mon_topo.terakhir', nowISO());
    setSetting('mon_topo.pesan', `Diperiksa ${daftar.length} layanan & ${ringkas.routerDiperiksa} router · `
      + `${susun.merah} entitas merah`);
    util.logIntegrasi('monitoring-topologi', 'periksa', 'ok',
      `${daftar.length} layanan · ${susun.merah} merah · ${total.durasi_ms} ms`, '', total.durasi_ms);
    return {
      ok: true, ringkas: total, merah: susun.merah, entitas: susun.entitas,
      message: `Pemeriksaan selesai: ${daftar.length} layanan, ${ringkas.routerDiperiksa} router · `
        + `${susun.merah} entitas merah.`
    };
  } catch (err) {
    util.logIntegrasi('monitoring-topologi', 'periksa', 'gagal', err.message, '', Date.now() - mulai);
    return { ok: false, message: 'Pemeriksaan gagal: ' + err.message };
  } finally {
    sedangJalan = false;
  }
}

function ringkasDi(susun, ringkas) {
  return {
    online: susun.ringkas.online, offline: susun.ringkas.offline,
    diperiksa: susun.ringkas.diperiksa, dilewati: susun.ringkas.dilewati,
    routerDiperiksa: ringkas.routerDiperiksa, routerGagal: ringkas.routerGagal
  };
}

/* ============================================================ tampilan */

/**
 * Data siap-render untuk dashboard (dipakai server-side & API realtime).
 * Tidak memanggil router — hanya membaca hasil pemeriksaan terakhir.
 */
function dashboard() {
  const s = setelan();
  const cek = petaCek();
  const seluruh = layananDiperiksa(s.batasLayanan);
  const layanan = seluruh.map((l) => {
    const c = cek.get(Number(l.id));
    const status = c ? String(c.status) : 'belum';
    return {
      id: l.id, kode: l.kode, pelanggan: l.pelanggan, pelanggan_kode: l.pelanggan_kode,
      telepon: l.telepon, area: l.area_nama, status_layanan: l.status,
      status: status, keterangan: (c && c.keterangan) || 'Belum diperiksa.',
      checked_at: (c && c.checked_at) || '', offline_sejak: (c && c.offline_sejak) || '',
      merah: TIDAK_TERHUBUNG.includes(status),
      odp_kode: l.odp_kode, odc_kode: l.odc_kode, fider_kode: l.fider_kode, olt_nama: l.olt_nama
    };
  });

  /* entitas merah dari tabel status (hasil pemeriksaan terakhir) */
  const peta = {};
  for (const tipe of TIPE) peta[tipe] = [];
  let detail = {};
  try {
    for (const r of db.prepare("SELECT * FROM mon_topo_status WHERE status = 'merah'").all()) {
      if (!peta[r.tipe]) continue;
      let d = {};
      try { d = JSON.parse(r.detail || '{}'); } catch (e) { d = {}; }
      if (!d || !d.id) d = { tipe: r.tipe, id: r.ref_id };
      d.terkirim_at = r.terkirim_at; d.terkirim_status = r.terkirim_status;
      d.terkirim_pesan = r.terkirim_pesan; d.diperiksa_at = r.checked_at;
      peta[r.tipe].push(d);
    }
  } catch (e) { /* tabel belum ada */ }
  const hitung = (tipe) => peta[tipe].length;

  const router = monitoring.statusTerakhir().map(r => ({
    id: r.id, nama: r.nama, host: r.host, port: r.port, mode: r.mode, aktif: Number(r.aktif),
    status: r.status || 'belum-dicek', latency_ms: r.latency_ms, checked_at: r.checked_at,
    pesan: r.terakhir_pesan, terakhir_wa_at: r.terakhir_wa_at,
    merah: Number(r.aktif) === 1 && String(r.status) !== 'online'
  }));

  const totalLayanan = layanan.length;
  const isolir = db.prepare("SELECT COUNT(*) c FROM layanan WHERE status = 'isolir'").get().c;
  return {
    setelan: s,
    terakhir: s.terakhir, pesan: s.pesan,
    zona: waktu.labelZona(), jam: waktu.bagian().jamTeks, hariIni: waktu.hariIni(),
    layanan, router,
    merah: peta,
    jumlah: {
      pelanggan: hitung('pelanggan'), odp: hitung('odp'), odc: hitung('odc'),
      fider: hitung('fider'), olt: hitung('olt'), router: hitung('router'),
      total: TIPE.reduce((x, t) => x + hitung(t), 0)
    },
    statistik: {
      layanan_diperiksa: totalLayanan,
      online: layanan.filter(x => x.status === 'online').length,
      offline: layanan.filter(x => x.merah).length,
      belum: layanan.filter(x => x.status === 'belum' || (!x.merah && x.status !== 'online')).length,
      isolir_dikecualikan: isolir,
      router_total: router.filter(r => r.aktif).length,
      router_online: router.filter(r => r.aktif && r.status === 'online').length
    }
  };
}

/** Ringkasan singkat untuk badge menu / dashboard utama. */
function ringkas() {
  const satu = (tipe) => {
    try { return db.prepare("SELECT COUNT(*) c FROM mon_topo_status WHERE status = 'merah' AND tipe = ?").get(tipe).c || 0; }
    catch (e) { return 0; }
  };
  const s = setelan();
  return {
    aktif: s.aktif, terakhir: s.terakhir, pesan: s.pesan,
    pelanggan: satu('pelanggan'), odp: satu('odp'), odc: satu('odc'),
    fider: satu('fider'), olt: satu('olt'), router: satu('router'),
    total: TIPE.reduce((x, t) => x + satu(t), 0)
  };
}

/**
 * Penjadwal: periksa bila interval terlewati (dipanggil `server.js` tiap menit).
 * Tidak melempar error ke pemanggil — kegagalan dicatat di log integrasi.
 */
async function tick() {
  const s = setelan();
  if (!s.aktif) return { dilewati: true, alasan: 'nonaktif' };
  if (!jatuhTempo(s)) return { dilewati: true, alasan: 'interval belum terlewati' };
  const out = await periksa({ oleh: 'sistem' });
  if (out.ok) console.log(`[monitoring-topologi] ${out.message}`);
  return out;
}

module.exports = {
  TIPE, LABEL, TIDAK_TERHUBUNG,
  setelan, simpanSetelan, jatuhTempo,
  layananDiperiksa, simpanCekLayanan, petaCek,
  periksa, susunStatus, dashboard, ringkas, teksPeringatan, tick,
  grupUntuk, perluKirim
};

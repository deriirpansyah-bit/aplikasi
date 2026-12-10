'use strict';

/**
 * **Tiket gangguan otomatis** — dibuat sistem ketika layanan pelanggan
 * benar-benar tidak terhubung ke router (offline / user tidak ada).
 *
 * Studí kasus pemilik aplikasi: pelanggan mengeluh internet mati tetapi tidak
 * pernah lapor. Sistem memeriksa sesi PPPoE/hotspot di Mikrotik; bila layanan
 * **status `aktif`** tidak terhubung melewati ambang waktu, dibuat **tiket
 * gangguan baru** dengan keterangan pembuatnya **otomatis (sistem)** lalu
 * pesan WhatsApp dikirim ke **Grup Gangguan** memakai template
 * **“Tiket Gangguan Baru (Grup)”** (`tiket_gangguan_grup`).
 *
 * Aturan penting (jangan diubah tanpa permintaan):
 *   • HANYA layanan berstatus **`aktif`**. Status `isolir` (dan `nonaktif`,
 *     `berhenti`, `pending`) **tidak** dibuatkan tiket — pelanggan isolir memang
 *     sengaja diputus karena tagihan.
 *   • Satu layanan hanya punya **satu tiket otomatis terbuka**; pemeriksaan
 *     berulang tidak menggandakan tiket (idempoten).
 *   • Sumber data nyata: `koneksi.cek()` (membaca `/ppp/active` atau
 *     `/ip/hotspot/active`). Tidak ada status offline karangan.
 *   • Router yang tidak terjangkau TIDAK membanjiri tiket (default dilewati);
 *     layanan yang belum ditautkan ke router juga dilewati kecuali diaktifkan.
 */

const { db, getSetting, setSetting, nowISO, nextDoc } = require('../db');
const koneksi = require('./koneksi');
const util = require('./util');
const waktu = require('./waktu');

/** Status tiket yang dianggap masih terbuka. */
const TERBUKA = ['baru', 'ditugaskan', 'diproses', 'kendala'];

function setelan() {
  return {
    aktif: String(getSetting('tiket_otomatis.aktif', '0')) === '1',
    intervalMenit: Math.min(720, Math.max(1, Number(getSetting('tiket_otomatis.interval_menit', '15')) || 15)),
    ambangMenit: Math.min(720, Math.max(0, Number(getSetting('tiket_otomatis.ambang_menit', '10')))),
    batas: Math.min(200, Math.max(1, Number(getSetting('tiket_otomatis.batas', '25')) || 25)),
    prioritas: ['rendah', 'normal', 'tinggi', 'darurat'].includes(String(getSetting('tiket_otomatis.prioritas', 'tinggi')))
      ? String(getSetting('tiket_otomatis.prioritas', 'tinggi')) : 'tinggi',
    slaJam: Math.min(720, Math.max(1, Number(getSetting('tiket_otomatis.sla_jam', '24')) || 24)),
    waGrup: String(getSetting('tiket_otomatis.wa_grup', '1')) === '1',
    tanpaRouter: String(getSetting('tiket_otomatis.tanpa_router', '0')) === '1',
    routerGagal: String(getSetting('tiket_otomatis.router_gagal', '0')) === '1',
    grupTujuan: String(getSetting('tiket_otomatis.grup', 'gangguan') || 'gangguan'),
    /* Kirim juga ke TEKNISI (template “Gangguan Baru Otomatis (Teknisi)”). */
    waTeknisi: String(getSetting('tiket_otomatis.wa_teknisi', '0')) === '1',
    teknisiId: Number(getSetting('tiket_otomatis.teknisi', '0')) || 0,
    /* Pelanggan CORPORATE: SLA dipaksa maksimal 2 jam & dikirim ke grup corporate
       (permintaan #29). `waCorporate` bisa dimatikan admin. */
    slaCorporateJam: Math.min(2, Math.max(1, Number(getSetting('tiket_otomatis.sla_corporate_jam', '2')) || 2)),
    waCorporate: String(getSetting('tiket_otomatis.wa_corporate', '1')) === '1',
    terakhir: getSetting('tiket_otomatis.terakhir', ''),
    pesan: getSetting('tiket_otomatis.pesan', '')
  };
}

/** Interval sudah terlewati sejak pemeriksaan terakhir? */
function jatuhTempo(s = setelan()) {
  if (!s.terakhir) return true;
  const lewatMenit = (Date.now() - new Date(s.terakhir).getTime()) / 60000;
  return !Number.isFinite(lewatMenit) || lewatMenit >= s.intervalMenit;
}

/** Status hasil `koneksi.cek()` yang dianggap gangguan (bukan isolir/konfigurasi). */
function statusGangguan(status, s = setelan()) {
  const st = String(status || '');
  if (st === 'offline' || st === 'tanpa-user') return true;
  if (st === 'tanpa-router') return !!s.tanpaRouter;
  if (st === 'gagal') return !!s.routerGagal;
  return false;
}

const LABEL_STATUS = {
  offline: 'Tidak ada sesi berjalan (offline)',
  'tanpa-user': 'Layanan belum punya user PPPoE/hotspot',
  'tanpa-router': 'Layanan belum ditautkan ke router Mikrotik',
  gagal: 'Router tidak terjangkau'
};

/** Tiket otomatis yang masih terbuka untuk satu layanan (atau null). */
function tiketTerbuka(layananId) {
  return db.prepare(`SELECT * FROM tiket WHERE layanan_id = ? AND sumber = 'otomatis'
    AND status IN (${TERBUKA.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`)
    .get(Number(layananId) || 0, ...TERBUKA) || null;
}

function catatOffline(layananId, sejak) {
  db.prepare('UPDATE layanan SET offline_sejak = ? WHERE id = ?').run(String(sejak || ''), layananId);
}

function tambahKomentar(tiketId, isi, oleh = 'Sistem (otomatis)') {
  db.prepare('INSERT INTO tiket_komentar (tiket_id, user_nama, isi, created_at) VALUES (?,?,?,?)')
    .run(tiketId, oleh, String(isi || '').slice(0, 900), nowISO());
}

/** Susun judul & deskripsi tiket otomatis (memuat alasan nyata dari router). */
function susun(l, hasil, s) {
  const judul = `Layanan offline: ${l.pelanggan || l.kode} (${l.kode})`;
  const baris = [
    `Tiket dibuat OTOMATIS oleh sistem pada ${waktu.teksLengkap()} — tidak dibuat oleh petugas.`,
    '',
    `Pelanggan : ${l.pelanggan || '-'} (${l.pelanggan_kode || '-'})`,
    `Layanan   : ${l.kode} · ${l.paket_nama || 'paket -'}`,
    `Status    : ${LABEL_STATUS[hasil.status] || hasil.status}`,
    `Keterangan: ${hasil.keterangan || '-'}`,
    `Router    : ${hasil.router || '-'}${hasil.target ? ` (${hasil.target})` : ''}`,
    `User      : ${hasil.user || l.pppoe_user || '-'} · mode ${hasil.mode || '-'}`,
    `Cek waktu : ${waktu.teksLengkap(hasil.checkedAt || new Date())}`,
    `Ambang    : offline ≥ ${s.ambangMenit} menit sebelum tiket dibuat`
  ];
  if (l.jenis_pelanggan) baris.push(`Jenis     : ${l.jenis_pelanggan}`);
  if (l.alamat) baris.push(`Alamat    : ${l.alamat}`);
  if (l.telepon) baris.push(`No. HP    : ${l.telepon}`);
  return { judul: judul.slice(0, 200), deskripsi: baris.join('\n') };
}

/**
 * Buat tiket otomatis untuk satu layanan + kirim WhatsApp ke Grup Gangguan.
 * @returns {Promise<{ok:boolean, tiket?:object, wa?:object, message:string}>}
 */
async function buatTiket(l, hasil, s = setelan()) {
  const { judul, deskripsi } = susun(l, hasil, s);
  const nomor = nextDoc('TKT', 'tiket', 'nomor');
  const password = require('./tiket-pasang').passwordTiket();
  /* Pelanggan CORPORATE → prioritas darurat & SLA maksimal 2 jam (permintaan #29).
     SLA tidak pernah lebih dari 2 jam walau setelan umum lebih longgar. */
  const notifLib = require('./notif');
  const corporate = notifLib.isCorporate(db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(l.pelanggan_id));
  const prioritas = corporate ? 'darurat' : s.prioritas;
  const slaJam = corporate ? Math.min(s.slaCorporateJam, 2) : s.slaJam;
  const info = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi, prioritas,
      status, assigned_to, sla_jam, created_by, password, created_at, updated_at)
    VALUES (?,?,?, 'gangguan', 'otomatis', ?,?,?, 'baru', NULL, ?, 'Otomatis (sistem)', ?, ?, ?)`).run(
    nomor, l.pelanggan_id || null, l.id, judul, deskripsi, prioritas, slaJam,
    password, nowISO(), nowISO());
  const tiketId = Number(info.lastInsertRowid);
  tambahKomentar(tiketId, `Tiket dibuat OTOMATIS oleh sistem — alasan: ${LABEL_STATUS[hasil.status] || hasil.status}. `
    + `${hasil.keterangan || ''} (dibuat oleh: Otomatis (sistem), bukan petugas)`);

  util.logIntegrasi('tiket', `tiket otomatis ${nomor}`, 'ok',
    `${l.kode} · ${LABEL_STATUS[hasil.status] || hasil.status} · ${hasil.keterangan || ''}`, l.kode, 0);
  try {
    db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, detail, ip, created_at)
      VALUES (NULL, 'sistem (otomatis)', 'buat tiket otomatis', 'tiket', ?, '', ?)`)
      .run(`${nomor} — ${l.kode} — ${hasil.status}`.slice(0, 500), nowISO());
  } catch (e) { /* log opsional */ }

  /* WhatsApp ke Grup Gangguan memakai template “Tiket Gangguan Baru (Grup)”. */
  let wa = null;
  if (s.waGrup) {
    try {
      const notif = require('./notif');
      /* Template “Gangguan Baru Otomatis (Grup)” — kejadian sendiri supaya bisa
         dipetakan terpisah dari gangguan manual di halaman Template Pesan. */
      wa = await notif.eventTiketGrup(tiketId, {
        tujuan: s.grupTujuan,
        kejadian: 'gangguan_otomatis_grup',
        kodeTpl: notif.tplUntuk('gangguan_otomatis_grup', 'gangguan_otomatis_grup'),
        ref: `tiket-otomatis-grup-${tiketId}`
      });
    } catch (err) {
      wa = { ok: false, message: err.message, terkirim: 0 };
      util.logIntegrasi('notifikasi', `tiket otomatis ${nomor}`, 'gagal', err.message, l.kode, 0);
    }
  }
  /* WhatsApp ke TEKNISI (template “Gangguan Baru Otomatis (Teknisi)”).
     Aktif bila setelan `tiket_otomatis.wa_teknisi=1`; teknisi diambil dari
     setelan, atau petugas pertama yang ditugaskan otomatis bila kosong. */
  let waTeknisi = null;
  const teknisiId = s.teknisiId || 0;
  if (s.waTeknisi && teknisiId) {
    try {
      const notif = require('./notif');
      waTeknisi = await notif.eventGangguanOtomatisTeknisi(tiketId, {
        teknisiId, ref: `tiket-otomatis-teknisi-${tiketId}`
      });
    } catch (err) {
      waTeknisi = { ok: false, message: err.message, terkirim: 0 };
      util.logIntegrasi('notifikasi', `tiket otomatis ${nomor} (teknisi)`, 'gagal', err.message, l.kode, 0);
    }
  }
  /* WhatsApp ke GRUP CORPORATE (permintaan #29) — SLA maksimal 2 jam. */
  let waCorporate = null;
  if (corporate && s.waCorporate) {
    try {
      waCorporate = await notifLib.eventGangguanCorporate(tiketId, { ref: `corporate-grup-${tiketId}` });
    } catch (err) {
      waCorporate = { ok: false, message: err.message, terkirim: 0 };
      util.logIntegrasi('notifikasi', `tiket corporate ${nomor}`, 'gagal', err.message, l.kode, 0);
    }
  }
  const pesanWa = wa ? (wa.terkirim ? ' WA grup terkirim.' : ` WA grup gagal: ${wa.pesan || wa.message || ''}`) : ' WA grup dimatikan.';
  const pesanTeknisi = waTeknisi
    ? (waTeknisi.terkirim ? ' WA teknisi terkirim.' : ` WA teknisi gagal: ${waTeknisi.message || ''}`)
    : '';
  const pesanCorporate = corporate
    ? (waCorporate ? (waCorporate.terkirim ? ' WA grup corporate terkirim (SLA 2 jam).' : ` WA corporate gagal: ${waCorporate.message || ''}`) : ' WA corporate dimatikan.')
    : '';
  return {
    ok: true, tiketId, nomor, wa, waTeknisi, waCorporate, corporate, slaJam,
    message: `Tiket ${nomor} dibuat otomatis${corporate ? ` (CORPORATE, SLA ${slaJam} jam)` : ''}.${pesanWa}${pesanTeknisi}${pesanCorporate}`
  };
}

/**
 * Periksa semua layanan aktif lalu buat tiket otomatis bila perlu.
 * @param {{batas?:number, paksa?:boolean, aktor?:string, abaikanAmbang?:boolean}} opsi
 */
async function periksa(opsi = {}) {
  const s = setelan();
  const batas = Math.max(1, Number(opsi.batas) || s.batas);
  const abaikanAmbang = opsi.abaikanAmbang === true;
  const daftar = db.prepare(`SELECT l.*, p.nama AS pelanggan, p.kode AS pelanggan_kode, p.telepon,
      p.jenis_pelanggan_id, jp.nama AS jenis_pelanggan, pk.nama AS paket_nama
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    LEFT JOIN paket pk ON pk.id = l.paket_id
    LEFT JOIN jenis_pelanggan jp ON jp.id = p.jenis_pelanggan_id
    WHERE l.status = 'aktif'
    ORDER BY l.id LIMIT ?`).all(batas);

  const hasil = { diperiksa: 0, online: 0, gangguan: 0, tiketBaru: 0, sudahAdaTiket: 0, menungguAmbang: 0,
    dilewati: 0, routerGagal: 0, gagal: 0, rincian: [], pesan: '' };

  for (const l of daftar) {
    hasil.diperiksa++;
    let cek;
    try {
      cek = await koneksi.cek(l, { force: true });
    } catch (err) {
      hasil.gagal++;
      hasil.rincian.push({ layanan_id: l.id, kode: l.kode, hasil: 'gagal-cek', pesan: err.message });
      continue;
    }
    koneksi.simpanStatus(l.id, cek);

    /* Router tidak terjangkau: dicatat terpisah. Default TIDAK dianggap offline
       (semua layanan di router itu akan terbaca offline sekaligus). */
    if (cek.status === 'gagal') {
      hasil.routerGagal++;
      hasil.rincian.push({ layanan_id: l.id, kode: l.kode, hasil: 'router-gagal', pesan: String(cek.keterangan || '').slice(0, 160) });
      if (!s.routerGagal) { hasil.dilewati++; continue; }
    }

    if (!statusGangguan(cek.status, s)) {
      // Online / status yang tidak relevan → hapus penanda offline.
      if (l.offline_sejak) catatOffline(l.id, '');
      if (cek.status === 'online') hasil.online++;
      else hasil.dilewati++;
      /* Layanan kembali online: catat di tiket otomatis yang masih terbuka. */
      if (cek.status === 'online') {
        const terbuka = tiketTerbuka(l.id);
        if (terbuka) {
          const kunjung = db.prepare('SELECT isi FROM tiket_komentar WHERE tiket_id = ? ORDER BY id DESC LIMIT 1').get(terbuka.id);
          if (!kunjung || !/kembali ONLINE/i.test(String(kunjung.isi))) {
            tambahKomentar(terbuka.id, `Layanan terdeteksi kembali ONLINE pada ${waktu.teksLengkap()} `
              + `(cek otomatis; ${cek.keterangan || ''}) oleh ${String(opsi.aktor || 'sistem (otomatis)')}. Tiket siap diperiksa/ditutup.`);
          }
        }
      }
      continue;
    }

    hasil.gangguan++;
    /* Ambang waktu: pertama terdeteksi hanya dicatat, belum dibuatkan tiket. */
    let sejak = String(l.offline_sejak || '');
    if (!sejak) {
      sejak = nowISO();
      catatOffline(l.id, sejak);
    }
    const menit = (Date.now() - new Date(sejak).getTime()) / 60000;
    if (!abaikanAmbang && s.ambangMenit > 0 && menit < s.ambangMenit) {
      hasil.menungguAmbang++;
      hasil.rincian.push({ layanan_id: l.id, kode: l.kode, hasil: 'menunggu-ambang', pesan: `offline ${Math.round(menit)} dari ${s.ambangMenit} menit` });
      continue;
    }
    const terbuka = tiketTerbuka(l.id);
    if (terbuka) {
      hasil.sudahAdaTiket++;
      hasil.rincian.push({ layanan_id: l.id, kode: l.kode, hasil: 'sudah-ada-tiket', pesan: terbuka.nomor });
      continue;
    }
    const dibuat = await buatTiket(l, cek, s);
    if (dibuat.ok) {
      hasil.tiketBaru++;
      hasil.rincian.push({ layanan_id: l.id, kode: l.kode, hasil: 'tiket-baru', pesan: dibuat.message });
    } else {
      hasil.gagal++;
      hasil.rincian.push({ layanan_id: l.id, kode: l.kode, hasil: 'gagal-buat', pesan: dibuat.message });
    }
  }

  hasil.pesan = `Periksa ${hasil.diperiksa} layanan aktif: ${hasil.online} online · ${hasil.gangguan} gangguan · `
    + `${hasil.tiketBaru} tiket otomatis dibuat · ${hasil.sudahAdaTiket} sudah punya tiket · `
    + `${hasil.menungguAmbang} menunggu ambang · ${hasil.dilewati} dilewati`
    + (hasil.routerGagal ? ` · ${hasil.routerGagal} router tidak terjangkau` : '') + '.';
  return hasil;
}

/** Dipanggil penjadwal: hanya jalan bila aktif & interval terlewati. */
async function autoJalan() {
  const s = setelan();
  if (!s.aktif) return { ok: true, dilewati: true, message: 'Tiket otomatis nonaktif.' };
  if (!jatuhTempo(s)) return { ok: true, dilewati: true, message: `Belum waktunya (interval ${s.intervalMenit} menit).` };
  const hasil = await periksa({ aktor: 'penjadwal' });
  setSetting('tiket_otomatis.terakhir', nowISO());
  setSetting('tiket_otomatis.pesan', hasil.pesan);
  return { ok: true, ...hasil };
}

/** Ringkasan untuk halaman pengaturan. */
function ringkas() {
  const s = setelan();
  const tiketAuto = db.prepare(`SELECT COUNT(*) AS c FROM tiket WHERE sumber = 'otomatis'
    AND status IN (${TERBUKA.map(() => '?').join(',')})`).get(...TERBUKA).c;
  const offline = db.prepare(`SELECT l.id, l.kode, l.status, l.koneksi_status, l.koneksi_at, l.koneksi_pesan, l.offline_sejak,
      l.pppoe_user, p.nama AS pelanggan
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE l.status = 'aktif' AND l.koneksi_status IN ('offline','tanpa-user','tanpa-router','gagal')
    ORDER BY l.koneksi_at DESC LIMIT 50`).all();
  return { ...s, tiketAutoTerbuka: tiketAuto, offline };
}

module.exports = {
  TERBUKA, LABEL_STATUS, setelan, jatuhTempo, statusGangguan, tiketTerbuka,
  buatTiket, periksa, autoJalan, ringkas
};

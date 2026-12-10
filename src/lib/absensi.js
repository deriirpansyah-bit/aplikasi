'use strict';

/**
 * **Absensi & jadwal kerja karyawan** — inti logika.
 *
 * Permintaan pemilik aplikasi (ringkas):
 *   • Jadwal kerja per tanggal: shift pagi/middle/siang/malam, nama karyawan diisi manual.
 *   • Shift sebagai master data (tambah/edit/hapus).
 *   • Kirim jadwal H-1 ke **grup WhatsApp absensi** (jam kirim bisa diatur).
 *   • Tombol **Masuk** & **Pulang** oleh karyawan: wajib share lokasi + foto di tempat,
 *     dan pesan WhatsApp ke grup absensi.
 *   • **Tolak** absen pulang bila belum waktunya (mis. shift 08:00–18:00 pulang 17:00).
 *   • Hitung & beri keterangan **TELAT** dari jam shift.
 *   • Hari libur, cuti/izin, lembur.
 *   • Laporan, performa karyawan, dan dashboard (hadir/telat/pulang cepat/alpha/izin/sakit).
 *
 * Semua perhitungan jam memakai **jam dinding zona aplikasi** (`lib/waktu.js`,
 * `situs.timezone`) — bukan jam UTC server (lihat catatan di lib/waktu.js).
 */

const { db, getSetting, nowISO } = require('../db');
const waktu = require('./waktu');
const util = require('./util');

const STATUS = ['hadir', 'telat', 'izin', 'sakit', 'cuti', 'libur', 'alpha', 'pulang-cepat'];
const JENIS_IZIN = ['izin', 'sakit', 'cuti', 'lembur'];
const STATUS_IZIN = ['menunggu', 'disetujui', 'ditolak'];

function angka(n, bawaan = 0) {
  const v = Number(n);
  return Number.isFinite(v) ? v : bawaan;
}

/** "HH:MM" → menit sejak tengah malam (null bila tidak valid). */
/**
 * Ubah teks jam menjadi menit sejak 00:00.
 *
 * Menerima format yang benar-benar diketik admin: `08:00`, `8:00`, `08.00`,
 * `8.00`, `08,00`, `0800`, `8`, `8:0`. Dulu hanya `HH:MM` yang diterima,
 * sehingga shift yang disimpan sebagai **“09.00”** membuat `hitungShift()`
 * mengembalikan `null` dan halaman Absensi error
 * **“Cannot read properties of null (reading 'jamPulang')”** (kejadian nyata
 * pada shift “admin pagi”). Kembalikan `null` hanya bila benar-benar tidak sah.
 */
function menitDariJam(jam) {
  const teks = String(jam == null ? '' : jam).trim().replace(/\s+/g, '');
  if (!teks) return null;
  let j; let mm = 0;
  const pisah = /^(\d{1,2})[:.,](\d{1,2})$/.exec(teks);
  if (pisah) { j = Number(pisah[1]); mm = Number(pisah[2]); }
  else if (/^\d{3,4}$/.test(teks)) {        // 0800 / 800  → 08:00 / 08:00
    const isi = teks.padStart(4, '0');
    j = Number(isi.slice(0, 2)); mm = Number(isi.slice(2));
  } else if (/^\d{1,2}$/.test(teks)) { j = Number(teks); }   // 8 → 08:00
  else return null;
  if (!Number.isFinite(j) || !Number.isFinite(mm)) return null;
  if (j > 23 || mm > 59 || j < 0 || mm < 0) return null;
  return j * 60 + mm;
}

/**
 * Normalkan teks jam ke `HH:MM` (24 jam) — dipakai validasi Master Data shift
 * dan form jadwal supaya data seperti “09.00” tidak pernah tersimpan lagi.
 * @returns {string} `HH:MM`, atau `''` bila tidak sah.
 */
function normalJam(jam) {
  const m = menitDariJam(jam);
  if (m == null) return '';
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Menit → "HH:MM". */
function jamDariMenit(menit) {
  const total = ((Math.round(angka(menit)) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Durasi menit → "8 jam 30 menit". */
function teksDurasi(menit) {
  const m = Math.max(0, Math.round(angka(menit)));
  if (!m) return '0 menit';
  const j = Math.floor(m / 60);
  const sisa = m % 60;
  return [j ? `${j} jam` : '', sisa ? `${sisa} menit` : ''].filter(Boolean).join(' ');
}

/* ------------------------------------------------------------------ shift */

function shiftList(opts = {}) {
  const hanya = opts.hanyaAktif !== false;
  return db.prepare(`SELECT * FROM shift ${hanya ? 'WHERE aktif = 1' : ''} ORDER BY urutan, nama`).all();
}

function shiftAmbil(id) {
  return db.prepare('SELECT * FROM shift WHERE id = ?').get(Number(id) || 0) || null;
}

/**
 * Hitung jam kerja & tenggat shift pada satu tanggal.
 * @param {object} shift baris tabel shift
 * @param {string} tanggal YYYY-MM-DD
 */
function hitungShift(shift, tanggal) {
  if (!shift) return null;
  const masuk = menitDariJam(shift.jam_masuk);
  const pulang = menitDariJam(shift.jam_pulang);
  if (masuk == null || pulang == null) return null;
  const lintas = Number(shift.lintas_hari) === 1 || pulang <= masuk;
  const durasi = lintas ? (1440 - masuk) + pulang : pulang - masuk;
  const toleransi = Math.max(0, angka(shift.toleransi_menit));
  return {
    shift,
    tanggal,
    masukMenit: masuk,
    pulangMenit: pulang,
    lintasHari: lintas,
    durasiMenit: durasi,
    toleransiMenit: toleransi,
    /* Batas jam masuk yang masih dianggap tepat waktu (masuk + toleransi). */
    batasMasukMenit: masuk + toleransi,
    jamMasuk: jamDariMenit(masuk),
    jamPulang: jamDariMenit(pulang),
    batasMasuk: jamDariMenit(masuk + toleransi),
    /* Shift malam: jam pulang jatuh pada tanggal + 1. */
    tanggalPulang: lintas ? waktu.tambahHari(tanggal, 1) : tanggal
  };
}

/* ------------------------------------------------------- hari libur & izin */

/** Daftar hari libur pada satu tanggal (termasuk yang berulang tiap tahun). */
function liburTanggal(tanggal) {
  const tgl = String(tanggal || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) return [];
  const bulanHari = tgl.slice(5);
  return db.prepare(`SELECT * FROM hari_libur WHERE tanggal = ?
      OR (berulang = 1 AND substr(tanggal, 6, 5) = ?) ORDER BY nama`).all(tgl, bulanHari);
}

/** Apakah tanggal ini hari libur? (mengembalikan baris pertama atau null) */
function hariLibur(tanggal) {
  const rows = liburTanggal(tanggal);
  return rows.length ? rows[0] : null;
}

/** Pengajuan izin/cuti/sakit/lembur yang DISETUJUI dan mencakup tanggal ini. */
function izinPada(userId, tanggal) {
  const tgl = String(tanggal || '').slice(0, 10);
  return db.prepare(`SELECT * FROM absensi_izin
    WHERE user_id = ? AND status = 'disetujui' AND tanggal_mulai <= ? AND tanggal_selesai >= ?
      AND jenis IN ('izin','sakit','cuti')
    ORDER BY id DESC LIMIT 1`).get(Number(userId) || 0, tgl, tgl) || null;
}

/** Lembur disetujui pada tanggal ini. */
function lemburPada(userId, tanggal) {
  const tgl = String(tanggal || '').slice(0, 10);
  return db.prepare(`SELECT * FROM absensi_izin
    WHERE user_id = ? AND status = 'disetujui' AND jenis = 'lembur'
      AND tanggal_mulai <= ? AND tanggal_selesai >= ?
    ORDER BY id DESC LIMIT 1`).get(Number(userId) || 0, tgl, tgl) || null;
}

/* ------------------------------------------------------------- jadwal kerja */

/** Jadwal satu tanggal (join karyawan + shift). */
function jadwalTanggal(tanggal) {
  return db.prepare(`SELECT j.*, u.nama, u.jabatan, u.departemen, u.telepon,
      s.nama AS shift_nama, s.kode AS shift_kode, s.jam_masuk, s.jam_pulang,
      s.lintas_hari, s.toleransi_menit, s.warna
    FROM jadwal_kerja j JOIN users u ON u.id = j.user_id JOIN shift s ON s.id = j.shift_id
    WHERE j.tanggal = ? ORDER BY s.urutan, u.nama`).all(String(tanggal || '').slice(0, 10));
}

/** Jadwal satu karyawan pada satu tanggal. */
function jadwalKaryawan(userId, tanggal) {
  return db.prepare(`SELECT j.*, s.nama AS shift_nama, s.kode AS shift_kode, s.jam_masuk, s.jam_pulang,
      s.lintas_hari, s.toleransi_menit, s.warna
    FROM jadwal_kerja j JOIN shift s ON s.id = j.shift_id
    WHERE j.user_id = ? AND j.tanggal = ?`).get(Number(userId) || 0, String(tanggal || '').slice(0, 10)) || null;
}

/**
 * Simpan jadwal satu tanggal.
 * @param {string} tanggal
 * @param {Object<string, string|number>} peta {userId: shiftId} — shift kosong/0 = hapus jadwal
 * @param {string} actor
 * @returns {{ok:boolean, disimpan:number, dihapus:number, message:string}}
 */
function simpanJadwal(tanggal, peta = {}, actor = '') {
  const tgl = String(tanggal || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) return { ok: false, disimpan: 0, dihapus: 0, message: 'Tanggal jadwal tidak valid.' };
  const karyawan = new Set(db.prepare("SELECT id FROM users WHERE aktif = 1 AND role <> 'pelanggan'").all().map(r => String(r.id)));
  const shiftAda = new Set(shiftList({ hanyaAktif: false }).map(r => String(r.id)));
  const ins = db.prepare(`INSERT INTO jadwal_kerja (tanggal, user_id, shift_id, catatan, created_by, created_at)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(tanggal, user_id) DO UPDATE SET shift_id = excluded.shift_id, catatan = excluded.catatan,
      created_by = excluded.created_by, created_at = excluded.created_at`);
  const hapus = db.prepare('DELETE FROM jadwal_kerja WHERE tanggal = ? AND user_id = ?');
  let disimpan = 0;
  let dihapus = 0;

  const jalankan = db.transaction(() => {
    for (const [userId, shiftId] of Object.entries(peta)) {
      if (!karyawan.has(String(userId))) continue;
      if (!shiftId || String(shiftId) === '0') {
        const info = hapus.run(tgl, Number(userId));
        if (info.changes) dihapus++;
        continue;
      }
      if (!shiftAda.has(String(shiftId))) continue;
      ins.run(tgl, Number(userId), Number(shiftId), '', actor, nowISO());
      disimpan++;
    }
  });
  jalankan();

  db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, entitas_id, detail, ip, created_at)
    VALUES (NULL, ?, 'simpan jadwal kerja', 'jadwal_kerja', NULL, ?, '', ?)`)
    .run(actor || 'sistem', `${tgl} · ${disimpan} jadwal disimpan, ${dihapus} dihapus`, nowISO());
  return {
    ok: true, disimpan, dihapus,
    message: `Jadwal ${tgl}: ${disimpan} karyawan dijadwalkan${dihapus ? `, ${dihapus} jadwal dihapus` : ''}.`
  };
}

/**
 * Tandai hasil pengiriman jadwal ke grup WhatsApp untuk satu tanggal jadwal.
 *
 * `tanggal_kirim` disimpan dalam **zona aplikasi** (bukan potongan ISO/UTC):
 * penjadwal membandingkannya dengan `waktu.hariIni()` untuk memastikan satu
 * jadwal hanya dikirim **sekali per hari**. Dulu dipakai `info.at.slice(0,10)`
 * (tanggal UTC) sehingga pada jam kirim dini hari (mis. 05:00 WIB = 22:00 UTC
 * hari sebelumnya) pemeriksaan selalu gagal dan pesan terkirim berulang.
 */
function catatKirimJadwal(tanggal, hasil) {
  // Hasil pengiriman disimpan di settings (per tanggal) agar tidak menulis per baris.
  const tgl = String(tanggal).slice(0, 10);
  const kunci = `absensi.jadwal_kirim.${tgl}`;
  require('../db').setSetting(kunci, JSON.stringify({
    at: nowISO(), tanggal_kirim: waktu.hariIni(), ok: !!hasil.ok,
    pesan: String(hasil.message || '').slice(0, 300), terkirim: hasil.terkirim || 0,
    jam_kirim: waktu.bagian().jamTeks, zona: waktu.labelZona()
  }));
}

function infoKirimJadwal(tanggal) {
  try {
    const raw = getSetting(`absensi.jadwal_kirim.${String(tanggal).slice(0, 10)}`, '');
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

/* --------------------------------------------------------------- absensi */

/** Baris absensi karyawan pada satu tanggal. */
function absenTanggal(userId, tanggal) {
  return db.prepare('SELECT * FROM absensi WHERE user_id = ? AND tanggal = ?')
    .get(Number(userId) || 0, String(tanggal || '').slice(0, 10)) || null;
}

/** Menit sejak 00:00 **sekarang** pada zona aplikasi. */
function menitSekarang() {
  return waktu.bagian().menitHari;
}

/**
 * Selisih menit “sekarang” terhadap suatu menit-dalam-hari dengan dukungan shift
 * lintas hari. `selisih = sekarang − acuan`.
 */
function selisihMenit(acuanMenit, sekarangMenit, lintasHari) {
  let d = sekarangMenit - acuanMenit;
  if (lintasHari && d < -720) d += 1440; // sekarang sudah di hari berikutnya
  if (lintasHari && d > 720) d -= 1440;
  return d;
}

/**
 * **Absen MASUK** — dipakai tombol “Masuk”.
 *
 * Aturan:
 *   • wajib punya jadwal shift pada tanggal itu (kalau tidak → ditolak, jujur);
 *   • hari libur / izin / cuti / sakit disetujui → ditolak dengan alasan;
 *   • sudah pernah masuk → ditolak (bukan dobel absen);
 *   • lokasi & foto **wajib** (permintaan pemilik aplikasi);
 *   • keterlambatan dihitung dari jam shift + toleransi → status `telat`.
 *
 * @param {{userId:number, tanggal?:string, lokasi?:string, foto?:string, catatan?:string, sumber?:string}} data
 */
function absenMasuk(data = {}) {
  const userId = Number(data.userId) || 0;
  const tanggal = String(data.tanggal || waktu.hariIni()).slice(0, 10);
  if (!userId) return { ok: false, message: 'Karyawan tidak dikenali.' };
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return { ok: false, message: 'Karyawan tidak ditemukan.' };

  /* Urutan penting: hari libur & izin/cuti/sakit disetujui diperiksa LEBIH DULU
     daripada jadwal — karyawan yang sedang cuti/izin tidak wajib punya jadwal,
     dan absennya memang tidak diperlukan. */
  const libur = hariLibur(tanggal);
  if (libur) return { ok: false, kode: 'libur', message: `${tanggal} adalah hari libur (${libur.nama}) — absensi tidak diperlukan.` };
  const izin = izinPada(userId, tanggal);
  if (izin) {
    return {
      ok: false, kode: 'izin',
      message: `Anda tercatat ${izin.jenis.toUpperCase()} yang sudah disetujui pada ${tanggal} — tidak perlu absen.`
    };
  }
  const jadwal = jadwalKaryawan(userId, tanggal);
  if (!jadwal) {
    return {
      ok: false, kode: 'tanpa-jadwal',
      message: `Belum ada jadwal shift untuk ${user.nama} pada ${tanggal}. Hubungi admin untuk mengatur jadwal.`
    };
  }
  const sudah = absenTanggal(userId, tanggal);
  if (sudah && String(sudah.masuk || '').trim()) {
    return { ok: false, kode: 'sudah-masuk', message: `Anda sudah absen MASUK hari ini pukul ${sudah.masuk}.` };
  }
  if (!String(data.lokasi || '').trim()) {
    return { ok: false, kode: 'lokasi', message: 'Lokasi (GPS) wajib dibagikan saat absen masuk. Aktifkan izin lokasi di browser.' };
  }
  if (!String(data.foto || '').trim()) {
    return { ok: false, kode: 'foto', message: 'Foto wajib diambil langsung di tempat saat absen masuk.' };
  }

  const hitung = hitungShift(jadwal, tanggal);
  /* Shift tersimpan tetapi jam masuk/pulangnya tidak sah → jangan crash,
     beri pesan yang bisa ditindaklanjuti admin. */
  if (!hitung) {
    return {
      ok: false, kode: 'shift-tidak-valid',
      message: `Jam shift “${jadwal.shift_nama || '-'}” belum diisi dengan benar `
        + `(${jadwal.jam_masuk || '-'}–${jadwal.jam_pulang || '-'}). Minta admin memperbaikinya di Master Data → Shift Kerja.`
    };
  }
  const sekarang = menitSekarang();
  const selisih = selisihMenit(hitung.masukMenit, sekarang, false);
  /* Telat hanya dihitung bila melebihi toleransi shift. */
  const telat = Math.max(0, selisih - hitung.toleransiMenit);
  const status = telat > 0 ? 'telat' : 'hadir';
  const keterangan = telat > 0
    ? `TELAT ${teksDurasi(telat)} dari jadwal ${hitung.jamMasuk}` +
      (hitung.toleransiMenit ? ` (toleransi ${hitung.toleransiMenit} menit)` : '')
    : (selisih < -1 ? `Masuk lebih awal ${teksDurasi(-selisih)} dari jadwal ${hitung.jamMasuk}` : 'Tepat waktu');

  const jamMasuk = waktu.bagian().jamTeks;
  if (sudah) {
    db.prepare(`UPDATE absensi SET masuk = ?, masuk_at = ?, shift_id = ?, jadwal_id = ?, status = ?, telat_menit = ?,
        lokasi_masuk = ?, foto_masuk = ?, keterangan = ?, catatan = COALESCE(NULLIF(?,''), catatan), sumber = ?
      WHERE id = ?`).run(jamMasuk, nowISO(), jadwal.shift_id, jadwal.id, status, telat,
      String(data.lokasi || '').slice(0, 200), String(data.foto || '').slice(0, 2000),
      keterangan, String(data.catatan || '').slice(0, 300), String(data.sumber || 'karyawan'), sudah.id);
  } else {
    db.prepare(`INSERT INTO absensi (user_id, tanggal, masuk, masuk_at, shift_id, jadwal_id, status, telat_menit,
        lokasi_masuk, foto_masuk, keterangan, catatan, sumber)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(userId, tanggal, jamMasuk, nowISO(), jadwal.shift_id, jadwal.id,
      status, telat, String(data.lokasi || '').slice(0, 200), String(data.foto || '').slice(0, 2000),
      keterangan, String(data.catatan || '').slice(0, 300), String(data.sumber || 'karyawan'));
  }

  const row = absenTanggal(userId, tanggal);
  return {
    ok: true, row, user, jadwal, hitung, status, telat_menit: telat, keterangan,
    message: `Absen MASUK ${jamMasuk} tercatat — shift ${jadwal.shift_nama || jadwal.nama || 'kerja'}`
      + ` (${hitung.jamMasuk}–${hitung.jamPulang}). `
      + keterangan
  };
}

/**
 * **Absen PULANG** — dipakai tombol “Pulang”.
 *
 * Permintaan pemilik aplikasi: **tolak** absen pulang bila belum waktunya.
 * Contoh shift pagi 08:00–18:00, menekan pulang pukul 17:00 → DITOLAK dengan keterangan
 * sisa waktu. Lembur yang **disetujui** menggeser batas pulang (tidak ditolak).
 */
function absenPulang(data = {}) {
  const userId = Number(data.userId) || 0;
  const tanggal = String(data.tanggal || waktu.hariIni()).slice(0, 10);
  if (!userId) return { ok: false, message: 'Karyawan tidak dikenali.' };
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return { ok: false, message: 'Karyawan tidak ditemukan.' };
  const row = absenTanggal(userId, tanggal);
  if (!row || !String(row.masuk || '').trim()) {
    return { ok: false, kode: 'belum-masuk', message: 'Anda belum absen MASUK hari ini — absen pulang tidak bisa dilakukan.' };
  }
  if (String(row.keluar || '').trim()) {
    return { ok: false, kode: 'sudah-pulang', message: `Anda sudah absen PULANG hari ini pukul ${row.keluar}.` };
  }
  const jadwal = jadwalKaryawan(userId, tanggal);
  const shift = jadwal || (row.shift_id ? shiftAmbil(row.shift_id) : null);
  const hitung = hitungShift(shift, tanggal);
  if (!hitung) {
    return { ok: false, kode: 'tanpa-shift', message: 'Shift kerja tidak ditemukan — hubungi admin.' };
  }
  if (!String(data.lokasi || '').trim()) {
    return { ok: false, kode: 'lokasi', message: 'Lokasi (GPS) wajib dibagikan saat absen pulang.' };
  }
  if (!String(data.foto || '').trim()) {
    return { ok: false, kode: 'foto', message: 'Foto wajib diambil langsung di tempat saat absen pulang.' };
  }

  const sekarang = menitSekarang();
  /* Batas pulang memakai jam shift pada tanggal yang tepat (shift malam → besoknya). */
  const lembur = lemburPada(userId, tanggal);
  const batasPulang = hitung.pulangMenit
    + (lembur && menitDariJam(lembur.jam_selesai) != null ? Math.max(0, 0) : 0);
  const sisa = selisihMenit(batasPulang, sekarang, hitung.lintasHari);
  /* `sisa` = sekarang − jam pulang. Negatif = belum waktunya. */
  const lemburMenit = Math.max(0, sisa);
  const pulangCepat = Math.max(0, -sisa);

  if (sisa < 0) {
    const keteranganTolak = `Absen PULANG ditolak: sekarang ${waktu.bagian().jamTeks} ${waktu.labelZona()}, `
      + `jam kerja shift ${shift.nama || shift.shift_nama || 'kerja'}`
      + ` (${hitung.jamMasuk}–${hitung.jamPulang}) belum selesai. `
      + `Sisa ${teksDurasi(pulangCepat)} lagi (boleh pulang mulai ${hitung.jamPulang}).`;
    try {
      db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, entitas_id, detail, ip, created_at)
        VALUES (?,?, 'absen pulang ditolak', 'absensi', ?, ?, '', ?)`)
        .run(userId, user.nama, row.id, keteranganTolak.slice(0, 300), nowISO());
    } catch (e) { /* log opsional */ }
    return {
      ok: false, kode: 'terlalu-awal', sisa_menit: pulangCepat, sisa_teks: teksDurasi(pulangCepat),
      batas_pulang: hitung.jamPulang, message: keteranganTolak
    };
  }

  const jamPulang = waktu.bagian().jamTeks;
  const statusAkhir = pulangCepat > 0 ? 'pulang-cepat' : (row.status === 'telat' ? 'telat' : 'hadir');
  const keterangan = [
    row.keterangan || '',
    pulangCepat > 0 ? `PULANG CEPAT ${teksDurasi(pulangCepat)}` : '',
    lemburMenit > 0 ? `LEMBUR ${teksDurasi(lemburMenit)}` : ''
  ].filter(Boolean).join(' · ');

  db.prepare(`UPDATE absensi SET keluar = ?, pulang_at = ?, pulang_cepat_menit = ?, lembur_menit = ?,
      lokasi_pulang = ?, foto_pulang = ?, keterangan = ?, status = ? WHERE id = ?`)
    .run(jamPulang, nowISO(), pulangCepat, lemburMenit, String(data.lokasi || '').slice(0, 200),
      String(data.foto || '').slice(0, 2000), keterangan.slice(0, 300), statusAkhir, row.id);

  const durasiKerja = (() => {
    const masuk = menitDariJam(row.masuk);
    if (masuk == null) return 0;
    return Math.max(0, selisihMenit(masuk, sekarang, hitung.lintasHari));
  })();

  return {
    ok: true, row: absenTanggal(userId, tanggal), user, jadwal: shift, hitung,
    status: statusAkhir, lembur_menit: lemburMenit, durasi_kerja_menit: durasiKerja,
    message: `Absen PULANG ${jamPulang} tercatat — shift ${shift.nama || shift.shift_nama || 'kerja'}`
      + ` (${hitung.jamMasuk}–${hitung.jamPulang}). `
      + `Durasi kerja ${teksDurasi(durasiKerja)}.` + (lemburMenit > 0 ? ` Lembur ${teksDurasi(lemburMenit)}.` : '')
  };
}

/* ------------------------------------------------- cetak status per tanggal */
/**
 * Status kehadiran seorang karyawan pada satu tanggal (untuk dashboard/laporan):
 *   libur → izin/sakit/cuti (disetujui) → absensi tersimpan → alpha.
 */
function statusKehadiran(userId, tanggal, opts = {}) {
  const libur = hariLibur(tanggal);
  const izin = izinPada(userId, tanggal);
  const absen = absenTanggal(userId, tanggal);
  const jadwal = jadwalKaryawan(userId, tanggal);
  if (absen && String(absen.masuk || '').trim()) {
    return {
      status: absen.status || 'hadir', absen, jadwal, izin, libur,
      telat_menit: angka(absen.telat_menit), pulang_cepat_menit: angka(absen.pulang_cepat_menit),
      lembur_menit: angka(absen.lembur_menit)
    };
  }
  if (libur) return { status: 'libur', absen, jadwal, izin, libur, telat_menit: 0, pulang_cepat_menit: 0, lembur_menit: 0 };
  if (izin) return { status: izin.jenis, absen, jadwal, izin, libur, telat_menit: 0, pulang_cepat_menit: 0, lembur_menit: 0 };
  /* Belum absen & bukan libur/izin: alpha (hanya dihitung untuk hari yang sudah lewat
     atau bila `hitungHariIni` diminta). */
  if (opts.dihitungAlpha === false) return { status: 'belum', absen, jadwal, izin, libur, telat_menit: 0, pulang_cepat_menit: 0, lembur_menit: 0 };
  return { status: 'alpha', absen, jadwal, izin, libur, telat_menit: 0, pulang_cepat_menit: 0, lembur_menit: 0 };
}

/** Daftar tanggal pada satu bulan (YYYY-MM). */
function tanggalBulan(bulan) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(bulan || ''));
  if (!m) return [];
  const tahun = Number(m[1]);
  const bln = Number(m[2]);
  const jumlah = new Date(tahun, bln, 0).getDate();
  return Array.from({ length: jumlah }, (_, i) => `${m[1]}-${m[2]}-${String(i + 1).padStart(2, '0')}`);
}

/** Karyawan aktif (akun pelanggan dikecualikan). */
function karyawanAktif() {
  return db.prepare(`SELECT id, nama, jabatan, departemen, telepon, role FROM users
    WHERE aktif = 1 AND role <> 'pelanggan' ORDER BY nama`).all();
}

/**
 * Rekap & performa karyawan per bulan.
 * @param {string} bulan YYYY-MM
 * @param {{userId?:number}} [opts] `userId` = batasi ke SATU akun (halaman
 *   “Absensi Saya” untuk role yang tidak boleh melihat data karyawan lain).
 * @returns {{periode:string, hari:number, baris:Array, ringkas:object}}
 */
function rekapBulan(bulan, opts = {}) {
  const periode = /^\d{4}-\d{2}$/.test(String(bulan)) ? String(bulan) : waktu.periodeSekarang();
  const semuaTanggal = tanggalBulan(periode);
  const hariIni = waktu.hariIni();
  const semuaKaryawan = karyawanAktif();
  const karyawan = opts.userId
    ? semuaKaryawan.filter(u => Number(u.id) === Number(opts.userId))
    : semuaKaryawan;
  const baris = [];
  const ringkas = {
    hadir: 0, telat: 0, pulang_cepat: 0, alpha: 0, izin: 0, sakit: 0, cuti: 0, libur: 0,
    total_telat_menit: 0, total_lembur_menit: 0, total_pulang_cepat_menit: 0, hari_kerja: 0
  };

  for (const u of karyawan) {
    const per = { id: u.id, nama: u.nama, jabatan: u.jabatan || '', departemen: u.departemen || '',
      hadir: 0, telat: 0, pulang_cepat: 0, alpha: 0, izin: 0, sakit: 0, cuti: 0, libur: 0,
      telat_menit: 0, lembur_menit: 0, pulang_cepat_menit: 0, hari_kerja: 0, skor: 0, detail: [] };
    for (const tgl of semuaTanggal) {
      if (tgl > hariIni) break;                       // hari yang belum terjadi tidak dihitung
      const hasil = statusKehadiran(u.id, tgl, { dihitungAlpha: !!jadwalKaryawan(u.id, tgl) || tgl < hariIni });
      const jadwalAda = !!jadwalKaryawan(u.id, tgl);
      if (!jadwalAda && hasil.status === 'alpha') continue;   // tanpa jadwal bukan alpha
      if (hasil.status === 'belum') continue;
      per.detail.push({ tanggal: tgl, status: hasil.status, telat_menit: hasil.telat_menit,
        pulang_cepat_menit: hasil.pulang_cepat_menit, lembur_menit: hasil.lembur_menit,
        masuk: hasil.absen ? hasil.absen.masuk : '', keluar: hasil.absen ? hasil.absen.keluar : '' });
      if (hasil.status === 'libur') { per.libur++; continue; }
      if (['izin', 'sakit', 'cuti'].includes(hasil.status)) { per[hasil.status]++; continue; }
      per.hari_kerja++;
      if (hasil.status === 'telat') { per.telat++; per.telat_menit += hasil.telat_menit; }
      else per.hadir++;
      if (hasil.pulang_cepat_menit > 0) { per.pulang_cepat++; per.pulang_cepat_menit += hasil.pulang_cepat_menit; }
      per.lembur_menit += hasil.lembur_menit;
      if (hasil.status === 'alpha') per.alpha++;
    }
    /* Skor performa 0–100: kehadiran − (telat & pulang cepat) + lembur (maks 10). */
    const totalHari = per.hari_kerja + per.alpha + per.izin + per.sakit + per.cuti || 0;
    if (totalHari) {
      const dasarHadir = (per.hadir + per.telat) / totalHari * 100;
      const penaltiTelat = Math.min(30, (per.telat_menit / 60) * 2);
      const penaltiCepat = Math.min(20, (per.pulang_cepat_menit / 60) * 1.5);
      const bonusLembur = Math.min(10, per.lembur_menit / 60);
      per.skor = Math.max(0, Math.min(100, Math.round(dasarHadir - penaltiTelat - penaltiCepat + bonusLembur)));
    }
    per.total_hari = totalHari;
    baris.push(per);
    ringkas.hadir += per.hadir; ringkas.telat += per.telat; ringkas.pulang_cepat += per.pulang_cepat;
    ringkas.alpha += per.alpha; ringkas.izin += per.izin; ringkas.sakit += per.sakit;
    ringkas.cuti += per.cuti; ringkas.libur += per.libur; ringkas.hari_kerja += per.hari_kerja;
    ringkas.total_telat_menit += per.telat_menit; ringkas.total_lembur_menit += per.lembur_menit;
    ringkas.total_pulang_cepat_menit += per.pulang_cepat_menit;
  }
  ringkas.karyawan = karyawan.length;
  return { periode, hari: semuaTanggal.length, baris, ringkas };
}

/** Dashboard kehadiran satu bulan (angka besar + rincian harian). */
function dashboard(bulan, opts = {}) {
  const rekap = rekapBulan(bulan, opts);
  const periode = rekap.periode;
  const semuaKaryawan = karyawanAktif();
  const karyawan = opts.userId
    ? semuaKaryawan.filter(u => Number(u.id) === Number(opts.userId))
    : semuaKaryawan;
  /* Rincian per hari (jumlah hadir/telat/izin/alpha) untuk grafik & tabel. */
  const tanggal = tanggalBulan(periode);
  const hariIni = waktu.hariIni();
  const harian = tanggal.map((tgl) => {
    const libur = hariLibur(tgl);
    const baris = { tanggal: tgl, hadir: 0, telat: 0, izin: 0, sakit: 0, cuti: 0, alpha: 0, libur: !!libur,
      nama_libur: libur ? libur.nama : '', jadwal: jadwalTanggal(tgl).length };
    if (tgl > hariIni) return baris;
    for (const u of karyawan) {
      if (!jadwalKaryawan(u.id, tgl) && !absenTanggal(u.id, tgl) && !libur) continue;
      const h = statusKehadiran(u.id, tgl);
      if (h.status === 'hadir') baris.hadir++;
      else if (h.status === 'telat') { baris.hadir++; baris.telat++; }
      else if (h.status === 'alpha') baris.alpha++;
      else if (['izin', 'sakit', 'cuti'].includes(h.status)) baris[h.status]++;
    }
    return baris;
  });
  const izinMenunggu = opts.userId
    ? db.prepare("SELECT COUNT(*) AS c FROM absensi_izin WHERE status = 'menunggu' AND user_id = ?").get(Number(opts.userId)).c
    : db.prepare("SELECT COUNT(*) AS c FROM absensi_izin WHERE status = 'menunggu'").get().c;
  return { ...rekap, harian, izin_menunggu: izinMenunggu };
}

/* ---------------------------------------------------------------- WhatsApp */

/** Grup tujuan pesan absensi (dipakai juga untuk pratinjau di halaman). */
function tujuanGrup() {
  return String(getSetting('absensi.tujuan_grup', 'absensi') || 'absensi');
}

function setelan() {
  return {
    aktif: getSetting('absensi.aktif', '1') === '1',
    auto_kirim: getSetting('absensi.auto_kirim', '1') === '1',
    /* Default 21:00 WIB — jadwal kerja H-1 dikirim pukul 21:00 malam. */
    jam_kirim: getSetting('absensi.jam_kirim', '21:00') || '21:00',
    tujuan_grup: tujuanGrup(),
    kirim_masuk: getSetting('absensi.kirim_masuk', '1') === '1',
    kirim_pulang: getSetting('absensi.kirim_pulang', '1') === '1',
    wajib_foto: getSetting('absensi.wajib_foto', '1') === '1',
    toleransi_default: angka(getSetting('absensi.toleransi_default', '0')),
    terakhir_jadwal: getSetting('absensi.terakhir_jadwal', ''),
    terakhir_absen: getSetting('absensi.terakhir_absen', '')
  };
}

function simpanSetelan(b = {}) {
  const { setSetting } = require('../db');
  setSetting('absensi.aktif', b.aktif === '0' ? '0' : '1');
  setSetting('absensi.auto_kirim', b.auto_kirim === '0' ? '0' : '1');
  const jam = /^\d{1,2}:\d{2}$/.test(String(b.jam_kirim || '')) ? String(b.jam_kirim).slice(0, 5) : '21:00';
  setSetting('absensi.jam_kirim', jam);
  setSetting('absensi.tujuan_grup', String(b.tujuan_grup || 'absensi').slice(0, 40));
  setSetting('absensi.kirim_masuk', b.kirim_masuk === '0' ? '0' : '1');
  setSetting('absensi.kirim_pulang', b.kirim_pulang === '0' ? '0' : '1');
  setSetting('absensi.wajib_foto', b.wajib_foto === '0' ? '0' : '1');
  setSetting('absensi.toleransi_default', String(Math.max(0, util.toInt(b.toleransi_default))));
  return setelan();
}

/** Nama perusahaan pada footer pesan jadwal (variabel {perusahaan} dibaca template). */
function perusahaanAbsensi() {
  try { return String(getSetting('situs.nama', 'BillingNet') || 'BillingNet'); } catch (e) { return 'BillingNet'; }
}

/** Teks jadwal satu tanggal untuk dikirim ke grup absensi. */
function teksJadwal(tanggal) {
  const tgl = String(tanggal || '').slice(0, 10);
  const rows = jadwalTanggal(tgl);
  const libur = hariLibur(tgl);
  const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
    'September', 'Oktober', 'November', 'Desember'];
  const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const d = new Date(`${tgl}T00:00:00`);
  const judul = `${HARI[d.getDay()]}, ${d.getDate()} ${BULAN[d.getMonth()]} ${d.getFullYear()}`;
  /* Penanda “BESOK” dipakai saat pesan dikirim H-1 (penjadwal 21:00) supaya
     karyawan langsung paham ini jadwal untuk esok hari, bukan hari ini. */
  const besok = waktu.tambahHari(waktu.hariIni(), 1);
  const untukBesok = tgl === besok;
  const label = untukBesok ? 'JADWAL KERJA BESOK' : 'JADWAL KERJA';
  if (!rows.length) {
    return `*${label}*\n${judul}\n\nBelum ada jadwal shift untuk tanggal ini.`;
  }
  /* Kelompokkan per shift agar pesan mudah dibaca. */
  const perShift = new Map();
  for (const r of rows) {
    if (!perShift.has(r.shift_nama)) perShift.set(r.shift_nama, { ...r, nama: [], orang: [] });
    const g = perShift.get(r.shift_nama);
    g.orang.push(r.nama);
  }
  const baris = [...perShift.values()].map(g => {
    const lintas = Number(g.lintas_hari) === 1 ? ' (besok)' : '';
    return `*${g.shift_nama}* (${g.jam_masuk}–${g.jam_pulang}${lintas})\n${g.orang.map((n, i) => `${i + 1}. ${n}`).join('\n')}`;
  }).join('\n\n');
  return `*${label}*\n${judul}${untukBesok ? ' _(besok)_' : ''}\n`
    + `${libur ? `\n⚠️ Hari libur: ${libur.nama}\n` : ''}\n${baris}\n\n`
    + `Absen *Masuk* & *Pulang* wajib membagikan lokasi dan foto di tempat.`
    + `\n\n_Pesan otomatis ${perusahaanAbsensi()} · jadwal H-1 pukul ${setelan().jam_kirim} ${waktu.labelZona()}_`;
}

/**
 * Kirim jadwal satu tanggal ke grup WhatsApp absensi.
 * @param {string} tanggal
 * @param {{paksa?:boolean, actor?:string}} opts
 */
/**
 * Kirim teks jadwal satu tanggal ke grup WhatsApp absensi.
 *
 * @param {string} tanggal tanggal jadwal (YYYY-MM-DD)
 * @param {{paksa?:boolean, otomatis?:boolean}} [opts]
 *   paksa    = kirim ulang walau ref sudah pernah dipakai (tombol manual),
 *   otomatis = pengiriman penjadwal H-1 → **selalu dikirim segera** (`paksa` pada
 *              pesan-jadwal) supaya tidak tertahan antrian/jendela jam kirim.
 */
async function kirimJadwalWA(tanggal, opts = {}) {
  const tgl = String(tanggal || '').slice(0, 10);
  const notif = require('./notif');
  const teks = teksJadwal(tgl);
  const out = await notif.keGrup('jadwal_kerja_grup', { extra: { jadwal: teks, tanggal: tgl } }, {
    tujuan: tujuanGrup(),
    kejadian: 'jadwal_kerja_grup',
    /* Ref stabil per tanggal → kiriman penjadwal tidak pernah dobel. Tombol
       manual memakai akhiran unik supaya boleh dikirim ulang. */
    ref: `jadwal-kerja-${tgl}${opts.paksa ? '-' + Date.now() : ''}`,
    paksa: opts.otomatis === true || opts.paksa === true
  });
  catatKirimJadwal(tgl, out);
  try {
    const { setSetting } = require('../db');
    setSetting('absensi.terakhir_jadwal', nowISO());
  } catch (e) { /* opsional */ }
  return out;
}

/** Kirim info absen masuk/pulang ke grup absensi. */
async function kirimAbsenWA(row, jenis, extra = {}) {
  const notif = require('./notif');
  const kode = jenis === 'masuk' ? 'absensi_masuk_grup' : 'absensi_pulang_grup';
  const user = db.prepare('SELECT nama, jabatan FROM users WHERE id = ?').get(row.user_id) || {};
  const shift = row.shift_id ? shiftAmbil(row.shift_id) : null;
  const ctx = {
    extra: {
      karyawan: user.nama || '', jabatan: user.jabatan || '',
      shift: shift ? shift.nama : '', jam_shift: shift ? `${shift.jam_masuk}–${shift.jam_pulang}` : '',
      jam: jenis === 'masuk' ? row.masuk : row.keluar,
      tanggal: row.tanggal,
      status: row.status || '', keterangan: row.keterangan || '',
      telat: teksDurasi(row.telat_menit), lembur: teksDurasi(row.lembur_menit),
      lokasi: (jenis === 'masuk' ? row.lokasi_masuk : row.lokasi_pulang) || '',
      maps: extra.maps || '',
      foto: (jenis === 'masuk' ? row.foto_masuk : row.foto_pulang) || ''
    }
  };
  const out = await notif.keGrup(kode, ctx, {
    tujuan: tujuanGrup(),
    kejadian: kode,
    ref: `${kode}-${row.id}-${jenis}-${row.tanggal}`
  });
  try {
    const { setSetting } = require('../db');
    setSetting('absensi.terakhir_absen', nowISO());
  } catch (e) { /* opsional */ }
  return out;
}

/**
 * Penjadwal: kirim jadwal **hari berikutnya** pada jam kirim yang diatur.
 * Dipanggil tiap menit oleh server.js; idempoten per tanggal (ref pesan).
 */
/**
 * Penjadwal **jadwal kerja H-1** (dipanggil tiap menit oleh `server.js`).
 *
 * Aturan yang diinginkan pemilik aplikasi:
 *   • pesan dikirim **otomatis setiap hari pukul 21:00 WIB** (jam bisa diubah di
 *     Pengaturan Absensi → “Jam kirim jadwal”);
 *   • isi pesan = jadwal kerja **hari berikutnya** → jadwal tanggal **5 Desember
 *     dikirim pada 4 Desember**;
 *   • satu jadwal hanya dikirim **sekali** (idempoten per tanggal & per hari kirim,
 *     memakai tanggal zona aplikasi — bukan tanggal UTC).
 *
 * Bila server sempat mati pada 21:00, begitu hidup lagi pada hari yang sama pesan
 * langsung dikirim (catch-up). Bila tidak ada jadwal untuk besok, tidak ada pesan
 * yang dikirim (tidak mengirim pesan kosong).
 *
 * @param {{paksa?:boolean}} [opsi] paksa = abaikan syarat jam kirim (dipakai uji/manual)
 * @returns {Promise<{dilewati?:boolean, alasan?:string, tanggal?:string, ok?:boolean, message?:string}>}
 */
async function tickJadwal(opsi = {}) {
  const s = setelan();
  if (!s.aktif) return { dilewati: true, alasan: 'Fitur absensi nonaktif (Pengaturan Absensi).' };
  if (!s.auto_kirim) return { dilewati: true, alasan: 'Pengiriman otomatis jadwal nonaktif (Pengaturan Absensi).' };
  const sekarang = waktu.menitSekarang();
  const jamKirim = menitDariJam(s.jam_kirim);
  if (jamKirim == null) return { dilewati: true, alasan: `Jam kirim "${s.jam_kirim}" tidak valid.` };
  if (sekarang < jamKirim && opsi.paksa !== true) {
    return { dilewati: true, alasan: `Belum jam kirim (${s.jam_kirim} ${waktu.labelZona()}).` };
  }
  const hariIni = waktu.hariIni();
  const besok = waktu.tambahHari(hariIni, 1);
  /* Idempoten: jadwal tanggal besok hanya dikirim SEKALI pada hari ini.
     `tanggal_kirim` disimpan di zona aplikasi; data lama (tanpa field itu)
     dihitung dari `at` memakai zona aplikasi juga. */
  const info = infoKirimJadwal(besok);
  if (info) {
    const tglKirim = info.tanggal_kirim || (info.at ? waktu.bagian(info.at).ymd : '');
    if (tglKirim === hariIni) {
      return { dilewati: true, alasan: `Jadwal ${besok} sudah dikirim hari ini pukul ${info.jam_kirim || '-'}.` };
    }
  }
  const rows = jadwalTanggal(besok);
  if (!rows.length) return { dilewati: true, alasan: `Belum ada jadwal untuk ${besok} — tidak ada pesan yang dikirim.` };
  const out = await kirimJadwalWA(besok, { otomatis: true });
  return { dilewati: false, tanggal: besok, jam_kirim: s.jam_kirim, ...out };
}

/**
 * Isi otomatis status alpha untuk hari yang sudah lewat (tidak ada absensi,
 * tidak ada izin, bukan hari libur, dan karyawan punya jadwal).
 * @param {{batasHari?:number}} opts berapa hari ke belakang diperiksa
 */
function tandaiAlpha(opts = {}) {
  const batas = Math.max(1, Math.min(31, angka(opts.batasHari, 7)));
  const hariIni = waktu.hariIni();
  let jumlah = 0;
  for (let i = 1; i <= batas; i++) {
    const tgl = waktu.tambahHari(hariIni, -i);
    if (hariLibur(tgl)) continue;
    for (const j of jadwalTanggal(tgl)) {
      if (absenTanggal(j.user_id, tgl)) continue;
      if (izinPada(j.user_id, tgl)) continue;
      db.prepare(`INSERT INTO absensi (user_id, tanggal, masuk, keluar, status, keterangan, sumber, shift_id, jadwal_id)
        VALUES (?,?, '', '', 'alpha', 'Tidak ada absensi & tanpa izin (otomatis)', 'sistem', ?, ?)
        ON CONFLICT(user_id, tanggal) DO NOTHING`).run(j.user_id, tgl, j.shift_id, j.id);
      jumlah++;
    }
  }
  return { jumlah, batas };
}

module.exports = {
  STATUS, JENIS_IZIN, STATUS_IZIN,
  menitDariJam, normalJam, jamDariMenit, teksDurasi, selisihMenit,
  shiftList, shiftAmbil, hitungShift,
  liburTanggal, hariLibur, izinPada, lemburPada,
  jadwalTanggal, jadwalKaryawan, simpanJadwal, catatKirimJadwal, infoKirimJadwal,
  absenTanggal, absenMasuk, absenPulang, statusKehadiran, tanggalBulan, karyawanAktif,
  rekapBulan, dashboard,
  setelan, simpanSetelan, tujuanGrup, teksJadwal, kirimJadwalWA, kirimAbsenWA, tickJadwal, tandaiAlpha
};

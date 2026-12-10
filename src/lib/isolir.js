'use strict';

/**
 * Isolir otomatis — dijalankan penjadwal dan bisa dipicu manual dari
 * halaman Billing → Isolir.
 *
 * Aturan per layanan:
 *   auto_isolir      = 1  → ikut diproses
 *   maks_hari_isolir = N  → tanggal isolir = jatuh tempo + N hari
 *   aksi_isolir           → change-profile | disable-pppoe | putus-sesi
 *
 * Eksekusi mengikuti contoh pada permintaan: jatuh tempo 01 November →
 * tanggal isolir 01 November → penjadwal baru mengeksekusi setelah tanggal
 * isolir terlewati (mulai 02 November).
 *
 * Saat dieksekusi:
 *   • profil PPPoE di router diubah menjadi `isolir.profile` (default EXPIRED)
 *     untuk aksi change-profile,
 *   • status layanan = isolir dan status pelanggan = Isolir.
 *
 * Saat tagihan lunas (bukaIsolir):
 *   • profil PPPoE dikembalikan ke profil langganan (layanan.profile_router
 *     atau paket.profil_router),
 *   • status layanan = aktif dan status pelanggan = Aktif.
 *
 * Tidak ada perubahan status tanpa aksi router nyata: bila router tidak bisa
 * dihubungi, status aplikasi tetap diubah dan pesan error asli disimpan.
 */

const { db, getSetting, setSetting, nowISO } = require('../db');
const util = require('./util');
const mikrotik = require('../integrations/mikrotik');
const riwayat = require('./isolir-riwayat');
const waktu = require('./waktu');

function hariTerlambat(jatuhTempo) {
  /* “Hari ini” memakai tanggal zona aplikasi (situs.timezone), bukan UTC server. */
  const selisih = waktu.selisihHari(waktu.hariIni(), String(jatuhTempo || '').slice(0, 10));
  return selisih == null ? 0 : selisih;
}

/** Tanggal isolir = jatuh tempo + maks_hari_isolir. */
function tanggalIsolir(jatuhTempo, maksHari) {
  if (!jatuhTempo) return '';
  const d = new Date(String(jatuhTempo) + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return '';
  d.setDate(d.getDate() + (Number(maksHari) || 0));
  /* WAJIB memakai ymd() (tanggal lokal). `toISOString()` menggeser hasil satu
     hari ke belakang pada zona waktu positif (mis. Asia/Jakarta/WIB), sehingga
     isolir “jatuh tempo + 3 hari” berjalan H-1 dari yang tertulis. */
  return ymd(d);
}

/** yyyy-mm-dd dari objek Date lokal (bukan toISOString yang bergeser zona waktu). */
function ymd(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Hari terakhir sebuah bulan (28/29/30/31). `bulan` 0-based seperti Date.
 * @param {number} tahun
 * @param {number} bulan 0–11
 */
function hariTerakhir(tahun, bulan) {
  return new Date(Number(tahun), Number(bulan) + 1, 0).getDate();
}

/**
 * **Jadwal isolir beberapa bulan ke depan** — untuk pratinjau di form
 * “Tanggal Isolir” (tanggal tetap setiap bulan, 1–31).
 *
 * Aturan yang dipakai SAMA PERSIS dengan penjadwal (`tanggalIsolirLayanan`),
 * jadi angka di layar tidak pernah berbeda dari tanggal eksekusi:
 *   • tanggal yang **tidak tersedia** pada suatu bulan dipakai **hari terakhir**
 *     bulan itu (mis. tanggal isolir **31** → **28** pada Februari 2027,
 *     **29** pada Februari 2028 karena tahun kabisat, lalu **31** lagi mulai Maret);
 *   • nilai `layanan.isolir_tanggal` **tidak pernah diubah** — 31 tetap 31,
 *     pembatasan hanya berlaku per bulan saat tanggalnya dihitung.
 *
 * @param {object} layanan baris `layanan` (butuh `isolir_tanggal`, `maks_hari_isolir`)
 * @param {{mulai?:string, bulan?:number, jatuhTempo?:number|string}} opsi
 *        `mulai` = 'YYYY-MM'; `bulan` = jumlah bulan yang ditampilkan (default 12);
 *        `jatuhTempo` = tanggal jatuh tempo 1–31 (default `layanan.jatuh_tempo`).
 * @returns {Array<{periode:string, tanggal:string, hari_diminta:number, hari:number,
 *                  disesuaikan:boolean, keterangan:string}>}
 */
function jadwalBulanan(layanan, opsi = {}) {
  const l = layanan || {};
  const diminta = Number(l.isolir_tanggal) || 0;
  const jumlah = Math.min(36, Math.max(1, Number(opsi.bulan) || 12));
  const jatuhTempo = Math.min(31, Math.max(1, Number(opsi.jatuhTempo) || Number(l.jatuh_tempo) || 1));
  let tahun; let bulan;
  const m = /^(\d{4})-(\d{2})$/.exec(String(opsi.mulai || ''));
  if (m) { tahun = parseInt(m[1], 10); bulan = parseInt(m[2], 10) - 1; }
  else { const d = new Date(); tahun = d.getFullYear(); bulan = d.getMonth(); }

  /* Bila bulan pertama isolir lebih akhir dari bulan awal pratinjau
     (`isolir_mulai`), pratinjau dimulai dari bulan itu — persis jadwal nyata. */
  const mulaiIsolir = String(l.isolir_mulai || '').trim();
  if (/^\d{4}-\d{2}$/.test(mulaiIsolir)) {
    const awal = `${tahun}-${String(bulan + 1).padStart(2, '0')}`;
    if (mulaiIsolir > awal) {
      tahun = parseInt(mulaiIsolir.slice(0, 4), 10);
      bulan = parseInt(mulaiIsolir.slice(5, 7), 10) - 1;
    }
  }

  const hasil = [];
  for (let i = 0; i < jumlah; i++) {
    const th = tahun + Math.floor((bulan + i) / 12);
    const bl = (bulan + i) % 12;
    /* Periode tagihan = bulan yang sedang ditinjau; jatuh temponya tanggal
       `jatuhTempo` (dibatasi hari terakhir bulan itu, mis. jatuh tempo 31 di
       Februari → 28) supaya sama dengan perhitungan server lainnya. */
    const tempo = ymd(new Date(th, bl, Math.min(jatuhTempo, hariTerakhir(th, bl))));
    const tanggal = tanggalIsolirLayanan({ ...l, isolir_tanggal: diminta }, tempo);
    if (!tanggal) continue;
    const blIsolir = parseInt(tanggal.slice(5, 7), 10) - 1;
    const hari = parseInt(tanggal.slice(8, 10), 10);
    const maksBulan = hariTerakhir(parseInt(tanggal.slice(0, 4), 10), blIsolir);
    const disesuaikan = diminta >= 1 && diminta <= 31 && hari !== diminta;
    hasil.push({
      periode: tanggal.slice(0, 7),
      tanggal,
      hari_diminta: diminta,
      hari,
      hari_terakhir: maksBulan,
      disesuaikan,
      keterangan: diminta >= 1 && diminta <= 31
        ? (disesuaikan
          ? `tanggal ${diminta} tidak ada di bulan ini — dipakai tanggal ${hari}`
          : `tanggal ${diminta} setiap bulan`)
        : `jatuh tempo + ${Number(l.maks_hari_isolir) || 0} hari`
    });
  }
  return hasil;
}

/**
 * Bulan berikutnya dari sebuah periode 'YYYY-MM' (dipakai `isolir_mulai`).
 * @param {string} periode 'YYYY-MM'
 * @returns {string} 'YYYY-MM'
 */
function bulanBerikut(periode) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  if (!m) return '';
  let th = parseInt(m[1], 10);
  let bl = parseInt(m[2], 10); // 1–12 → bulan berikutnya
  th += Math.floor(bl / 12);
  bl = (bl % 12) + 1;
  return `${th}-${String(bl).padStart(2, '0')}`;
}

/** 'YYYY-MM' dari sebuah tanggal 'YYYY-MM-DD' (atau kosong). */
function periodeDariTanggal(tanggal) {
  const t = String(tanggal || '');
  return /^\d{4}-\d{2}/.test(t) ? t.slice(0, 7) : '';
}

/**
 * Tanggal ke-`hari` pada bulan `periode` ('YYYY-MM'), dibatasi hari terakhir
 * bulan itu (mis. hari 31 di Februari → 28/29).
 */
function tanggalDiBulan(periode, hari) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  const n = Number(hari) || 0;
  if (!m || n < 1 || n > 31) return '';
  const th = parseInt(m[1], 10);
  const bl = parseInt(m[2], 10) - 1;
  const akhir = new Date(th, bl + 1, 0).getDate();
  return ymd(new Date(th, bl, Math.min(n, akhir)));
}

/** Label bulan Indonesia untuk 'YYYY-MM' (mis. “Desember 2026”). */
function labelPeriode(periode) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  if (!m) return '';
  const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
    'September', 'Oktober', 'November', 'Desember'];
  return `${BULAN[parseInt(m[2], 10) - 1]} ${m[1]}`;
}

function tanggalIsolirLayanan(layanan, jatuhTempo) {
  const l = layanan || {};
  const hari = Number(l.isolir_tanggal) || 0;
  if (!jatuhTempo) return '';
  const due = new Date(String(jatuhTempo) + 'T00:00:00');
  if (Number.isNaN(due.getTime())) return '';
  if (hari >= 1 && hari <= 31) {
    let tahun = due.getFullYear();
    let bulan = due.getMonth();
    let akhir = new Date(tahun, bulan + 1, 0).getDate();
    let tanggal = Math.min(hari, akhir);
    if (tanggal < due.getDate()) {
      bulan += 1;
      akhir = new Date(tahun, bulan + 1, 0).getDate();
      tanggal = Math.min(hari, akhir);
    }
    const hasil = ymd(new Date(tahun, bulan, tanggal));
    /* **Bulan pertama isolir** (`layanan.isolir_mulai`): untuk pelanggan baru
       diisi bulan berikutnya dari tanggal pasang, sehingga tagihan periode
       pertama tidak langsung mengisolir di bulan yang sama (pasang 16 Nov →
       isolir pertama 16 Des). Tanggal hasil tidak pernah lebih awal dari
       tanggal isolir pada bulan itu; setelah bulan tersebut aturan normal. */
    const minBulan = String(l.isolir_mulai || '').trim();
    if (/^\d{4}-\d{2}$/.test(minBulan)) {
      const minTanggal = tanggalDiBulan(minBulan, hari);
      if (minTanggal && hasil < minTanggal) return minTanggal;
    }
    return hasil;
  }
  return tanggalIsolir(jatuhTempo, l.maks_hari_isolir);
}

/**
 * Keterangan singkat dasar perhitungan tanggal isolir (untuk tabel & detail).
 * @param {object} layanan
 */
function dasarIsolir(layanan) {
  const l = layanan || {};
  const hari = Number(l.isolir_tanggal) || 0;
  if (hari >= 1 && hari <= 31) {
    const mulai = String(l.isolir_mulai || '').trim();
    return /^\d{4}-\d{2}$/.test(mulai)
      ? `tanggal ${hari} setiap bulan (mulai ${labelPeriode(mulai)})`
      : `tanggal ${hari} setiap bulan`;
  }
  /* Mode “maks hari” selalu menyebut angka harinya (termasuk 0) supaya keterangan
     di invoice/halaman sama persis dengan rumus yang dipakai penjadwal. */
  const maks = Number(l.maks_hari_isolir) || 0;
  return `jatuh tempo + ${maks} hari`;
}

/** Hari ini pada zona aplikasi (`situs.timezone`) sebagai 'YYYY-MM-DD'. */
function hariIni() {
  return waktu.hariIni();
}

/**
 * Selisih hari (hari ini - tanggal); > 0 berarti sudah lewat.
 * Memakai tanggal zona aplikasi agar isolir tidak berjalan H-1/H+1.
 */
function selisihHari(tanggal) {
  const hasil = waktu.selisihHari(waktu.hariIni(), String(tanggal || '').slice(0, 10));
  return hasil == null ? null : hasil;
}

/** Profil tujuan saat isolir (default "EXPIRED"). */
function profilIsolir() {
  return String(getSetting('isolir.profile', 'EXPIRED') || 'EXPIRED').trim() || 'EXPIRED';
}

/* --------------------------------------------------- aksi isolir ke router
 * Permintaan pemilik aplikasi: **layanan yang statusnya `isolir` WAJIB memakai
 * aksi `change-profile` (ganti PPP profile → `isolir.profile`, default EXPIRED)**.
 * Jadi bila status layanan sudah isolir, pilihan aksi lain (nonaktifkan PPPoE /
 * putus sesi) tidak dipakai — profil EXPIRED yang berlaku di router.
 * Status lain (aktif / pending / nonaktif / berhenti) tetap memakai pilihan admin.
 */
const AKSI_SAH = ['change-profile', 'disable-pppoe', 'putus-sesi'];

/** Aksi yang benar-benar dijalankan ke router untuk sebuah layanan. */
function aksiUntuk(layanan) {
  const l = layanan || {};
  if (String(l.status || '').toLowerCase() === 'isolir') return 'change-profile';
  const aksi = String(l.aksi_isolir || '');
  return AKSI_SAH.includes(aksi) ? aksi : 'change-profile';
}

/** Label pilihan aksi (dipakai form; profil isolir disebut apa adanya). */
function labelAksi(kode) {
  const profil = profilIsolir();
  if (kode === 'disable-pppoe') return 'Nonaktifkan PPPoE secret';
  if (kode === 'putus-sesi') return 'Putus sesi aktif saja';
  return `Change Profile (ganti ppp profile "${profil}")`;
}

/** Pilihan aksi untuk <select> — nama profil isolir ikut ditampilkan. */
function opsiAksi() {
  return AKSI_SAH.map(k => [k, labelAksi(k)]);
}

/** true bila status layanan berarti isolir (dipakai form & server). */
function statusIsolir(nilai) {
  return String(nilai || '').toLowerCase() === 'isolir';
}

/**
 * Profil langganan yang harus dipulihkan saat isolir dibuka.
 * Prioritas: profil paket langganan (mis. "15-mbps"), lalu profil yang
 * tersimpan pada layanan, terakhir profil default aplikasi.
 */
function profilLangganan(layanan) {
  const paket = layanan && layanan.paket_id ? db.prepare('SELECT * FROM paket WHERE id = ?').get(layanan.paket_id) : null;
  const dariPaket = String((paket && paket.profil_router) || '').trim();
  if (dariPaket && dariPaket.toLowerCase() !== profilIsolir().toLowerCase()) return dariPaket;
  const dariLayanan = String((layanan && layanan.profile_router) || '').trim();
  if (dariLayanan && dariLayanan.toLowerCase() !== profilIsolir().toLowerCase()) return dariLayanan;
  return String(getSetting('layanan.profile_default', 'default') || 'default');
}

/**
 * Daftar layanan yang memenuhi syarat isolir (tanpa mengubah apa pun).
 *
 * Kelayakan: layanan `aktif` + punya tagihan belum lunas + **tanggal isolir sudah
 * TIBA** (`selisihHari >= 0`, bukan menunggu H+1). Jadi pelanggan baru yang
 * mendaftar 20 November dengan Tanggal Isolir 21 langsung dieksekusi pada
 * **21 November** bila tagihannya belum lunas — dan berulang setiap tanggal 21.
 *
 * @param {{termasukNonaktif?:boolean}} [opsi]
 *   `termasukNonaktif` = ikutkan layanan dengan Auto Isolir = Tidak (dipakai menu
 *   Billing → Invoice → Sinkronisasi agar LAYANAN EKSISTING juga ikut diproses).
 */
function kandidat(opsi = {}) {
  const rows = db.prepare(`SELECT l.*, p.nama AS pelanggan, p.telepon, m.nama AS router_nama,
      (SELECT MIN(t.jatuh_tempo) FROM tagihan t
        WHERE t.layanan_id = l.id AND t.status IN ('belum','sebagian')) AS tempo_terdekat,
      (SELECT COALESCE(SUM(t.total - t.dibayar),0) FROM tagihan t
        WHERE t.layanan_id = l.id AND t.status IN ('belum','sebagian')) AS tunggakan
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    LEFT JOIN mikrotik m ON m.id = l.mikrotik_id
    WHERE l.status = 'aktif'${opsi.termasukNonaktif ? '' : ' AND l.auto_isolir = 1'}`).all();

  return rows.map(l => {
    const maks = Number(l.maks_hari_isolir || 0);
    // Tanggal isolir nyata: tanggal tetap bulanan (bila diisi) atau jatuh tempo + maks hari.
    const jadwal = l.tempo_terdekat ? tanggalIsolirLayanan(l, l.tempo_terdekat) : '';
    const lewat = jadwal ? (selisihHari(jadwal) || 0) : 0;
    /* Eksekusi TEPAT pada tanggal isolir (lewat = 0) dan setelahnya.
       Sebelumnya memakai `lewat > 0` sehingga isolir baru berjalan H+1 dari
       tanggal isolir yang ditentukan admin. */
    const tiba = !!jadwal && lewat >= 0;
    const siap = tiba && Number(l.tunggakan) > 0;
    return {
      ...l, lewat, maks, tiba, tanggal_isolir: jadwal, dasar_isolir: dasarIsolir(l), siap
    };
  }).filter(x => x.tempo_terdekat);
}

/**
 * Data untuk menu **Billing → Invoice → Sinkronisasi**: satu tempat untuk melihat
 * semua layanan yang seharusnya sudah terisolir (termasuk LAYANAN EKSISTING),
 * yang belum waktunya, yang Auto Isolir-nya mati, serta yang sudah lunas tetapi
 * statusnya masih isolir.
 */
function ringkasSinkron() {
  const semua = kandidat({ termasukNonaktif: true });
  const aktifAuto = semua.filter(x => Number(x.auto_isolir) === 1);
  const siap = aktifAuto.filter(x => x.siap);
  const menunggu = aktifAuto.filter(x => !x.siap && x.tiba === false);
  const nonaktifSiap = semua.filter(x => Number(x.auto_isolir) === 0 && x.siap);
  // Sudah lunas (tidak ada tunggakan) tetapi status layanan masih isolir.
  const perluDibuka = db.prepare(`SELECT l.id, l.kode, l.pelanggan_id, p.nama AS pelanggan, l.status,
      l.aksi_isolir, l.secret_diisolir
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE l.status = 'isolir'
      AND NOT EXISTS (SELECT 1 FROM tagihan t WHERE t.layanan_id = l.id AND t.status IN ('belum','sebagian'))
    ORDER BY l.kode`).all();
  // Layanan aktif yang belum punya tagihan sama sekali → tidak bisa dinilai lunas/belum.
  const tanpaTagihan = db.prepare(`SELECT COUNT(*) AS c FROM layanan l
    WHERE l.status = 'aktif'
      AND NOT EXISTS (SELECT 1 FROM tagihan t WHERE t.layanan_id = l.id)`).get().c;
  return {
    total: semua.length,
    siap, menunggu, nonaktifSiap, perluDibuka,
    jumlah: {
      semua: semua.length, siap: siap.length, menunggu: menunggu.length,
      nonaktifSiap: nonaktifSiap.length, perluDibuka: perluDibuka.length, tanpaTagihan
    },
    bukaOtomatis: getSetting('isolir.buka_otomatis', '1') === '1',
    jadwalAktif: getSetting('isolir.jadwal_aktif', '1') === '1',
    intervalMenit: util.toInt(getSetting('isolir.interval_menit', '10'), 10),
    profil: profilIsolir(),
    terakhir: getSetting('isolir.terakhir', ''),
    terakhirHasil: getSetting('isolir.terakhir_hasil', '')
  };
}

/** Ringkasan untuk halaman simulasi. */
function ringkas() {
  const semua = kandidat();
  const siap = semua.filter(x => x.siap);
  const jadwalAktif = getSetting('isolir.jadwal_aktif', '1') === '1';
  return {
    total: semua.length, siap: siap.length, siapList: siap,
    nunggu: semua.length - siap.length,
    jadwalAktif,
    intervalMenit: util.toInt(getSetting('isolir.interval_menit', '10'), 10),
    profil: profilIsolir(),
    bukaOtomatis: getSetting('isolir.buka_otomatis', '1') === '1',
    terakhir: getSetting('isolir.terakhir', ''),
    terakhirHasil: getSetting('isolir.terakhir_hasil', ''),
    lastBackup: getSetting('isolir.last_backup', ''),
    lastBackupPesan: getSetting('isolir.last_backup_pesan', ''),
    backupAktif: getSetting('isolir.backup', '0') === '1'
  };
}

/** Ubah status pelanggan menjadi status master tertentu (mis. Isolir / Aktif). */
function setStatusPelanggan(pelangganId, namaStatus) {
  const st = db.prepare('SELECT id, nama FROM status_pelanggan WHERE lower(nama) = lower(?)').get(String(namaStatus));
  if (!st || !pelangganId) return null;
  db.prepare('UPDATE pelanggan SET status_id = ? WHERE id = ?').run(st.id, pelangganId);
  return st;
}

/**
 * Terapkan profil PPPoE tertentu di router **tanpa menyentuh kata sandi**, lalu
 * putus sesi aktif agar profil baru benar-benar dipakai (perubahan profil pada
 * secret tidak memindahkan sesi PPPoE yang sedang berjalan).
 *
 * Bila profil tidak ada di router, secret dinonaktifkan dan pesannya jujur.
 */
async function terapkanProfil(dev, layanan, profil, userNama) {
  if (!dev || !layanan.pppoe_user) return 'Tanpa router / user PPPoE — hanya status aplikasi.';
  try {
    const profiles = await mikrotik.pppProfiles(dev).catch(() => []);
    const profilAda = !Array.isArray(profiles) || !profiles.length || profiles.includes(profil);
    if (!profilAda) {
      const out = await mikrotik.disableSecret(dev, layanan.pppoe_user, true);
      const kick = await putusSesiAman(dev, layanan.pppoe_user);
      return `Profil "${profil}" tidak ada di router (tersedia: ${profiles.slice(0, 6).join(', ')}${profiles.length > 6 ? '…' : ''}) → ${out.message}${kick}`;
    }
    const out = await mikrotik.setProfileSecret(dev, { name: layanan.pppoe_user, profile: profil, disabled: false });
    if (out.tidakAda) {
      // Secret belum ada di router → buat supaya user benar-benar memakai profil itu.
      const buat = await mikrotik.upsertSecret(dev, {
        name: layanan.pppoe_user, password: layanan.pppoe_pass, profile: profil, disabled: false
      });
      return `${out.message} ${buat.message}`;
    }
    if (out.ok === false) return `Router: ${out.message}`;
    const kick = await putusSesiAman(dev, layanan.pppoe_user);
    // Sebutkan profil tujuan agar pesan sinkron di aplikasi menjelaskan hasil nyata.
    return `${out.message} Profil router: ${profil}.${kick}`;
  } catch (err) {
    return 'Router: ' + err.message;
  }
}

/**
 * Putus sesi PPPoE aktif (best-effort). Dipakai setelah profil diubah /
 * secret dinonaktifkan supaya pelanggan langsung terisolir, bukan menunggu
 * sampai modem melakukan reconnect sendiri.
 */
async function putusSesiAman(dev, pppoeUser) {
  try {
    const out = await mikrotik.kickSession(dev, pppoeUser);
    if (out.ok) return ' Sesi aktif diputus.';
    if (/tidak sedang aktif/i.test(String(out.message || ''))) return ' Tidak ada sesi aktif.';
    return ` Sesi gagal diputus: ${out.message}`;
  } catch (err) {
    return ` Sesi gagal diputus: ${err.message}`;
  }
}

/**
 * Semua layanan milik pelanggan yang punya user PPPoE + router.
 * Dipakai aksi isolir `disable-pppoe`: yang dinonaktifkan adalah **seluruh secret
 * PPPoE milik pelanggan**, bukan hanya layanan yang menunggak.
 */
function secretPelanggan(pelangganId) {
  return db.prepare(`SELECT l.*, m.nama AS router_nama FROM layanan l
      JOIN mikrotik m ON m.id = l.mikrotik_id
    WHERE l.pelanggan_id = ? AND TRIM(l.pppoe_user) <> ''
    ORDER BY l.id`).all(pelangganId);
}

/** Nonaktifkan satu secret PPPoE + putus sesinya (aksi isolir disable-pppoe). */
async function nonaktifkanSecret(layanan) {
  const dev = db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(layanan.mikrotik_id);
  if (!dev) return { ok: false, kode: layanan.kode, pesan: 'Data router tidak ditemukan.' };
  try {
    const out = await mikrotik.disableSecret(dev, layanan.pppoe_user, true);
    const kick = out.ok ? await putusSesiAman(dev, layanan.pppoe_user) : '';
    return {
      ok: out.ok !== false, kode: layanan.kode, user: layanan.pppoe_user, router: dev.nama,
      pesan: `${layanan.kode} (${layanan.pppoe_user} @ ${dev.nama}): ${out.message}${kick}`
    };
  } catch (err) {
    return { ok: false, kode: layanan.kode, user: layanan.pppoe_user, router: dev.nama, pesan: `${layanan.kode}: Router: ${err.message}` };
  }
}

/**
 * Isolir satu layanan: ubah status aplikasi + jalankan aksi router yang dipilih.
 *
 * Aksi (`layanan.aksi_isolir`):
 *   • `change-profile` → profil PPP secret diganti ke `isolir.profile` (EXPIRED)
 *   • `disable-pppoe`  → **semua** secret PPPoE milik pelanggan dinonaktifkan
 *   • `putus-sesi`     → sesi PPPoE aktif diputus saja
 * Setelah profil diubah / secret dinonaktifkan, sesi aktif ikut diputus agar
 * isolir berlaku seketika.
 */
async function isolirSatu(layanan, actor) {
  const dev = layanan.mikrotik_id ? db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(layanan.mikrotik_id) : null;
  const aksi = aksiUntuk(layanan);
  let routerMsg = 'Tanpa router — hanya status aplikasi.';
  let dinonaktifkan = [];

  if (dev && layanan.pppoe_user) {
    try {
      if (aksi === 'disable-pppoe') {
        // Seluruh secret PPPoE pelanggan (bisa lebih dari satu layanan / router).
        const semua = secretPelanggan(layanan.pelanggan_id);
        const daftar = semua.length ? semua : [layanan];
        const hasil = [];
        for (const l of daftar) hasil.push(await nonaktifkanSecret(l));
        const sukses = hasil.filter(h => h.ok);
        dinonaktifkan = sukses;
        routerMsg = `${sukses.length}/${hasil.length} secret PPPoE pelanggan dinonaktifkan. `
          + hasil.map(h => h.pesan).join(' ');
        // Tandai layanan yang secret-nya benar-benar dinonaktifkan supaya bisa
        // diaktifkan lagi saat isolir dibuka (tanpa menebak-nebak).
        const stmt = db.prepare('UPDATE layanan SET secret_diisolir = 1, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?');
        for (const h of sukses) {
          const row = daftar.find(x => x.kode === h.kode);
          if (row) stmt.run(nowISO(), `Secret PPPoE dinonaktifkan karena isolir ${layanan.kode}: ${h.pesan}`.slice(0, 300), row.id);
        }
      } else if (aksi === 'putus-sesi') {
        const out = await mikrotik.kickSession(dev, layanan.pppoe_user);
        routerMsg = out.message;
      } else {
        routerMsg = await terapkanProfil(dev, layanan, profilIsolir(), actor);
      }
    } catch (err) {
      routerMsg = 'Router: ' + err.message;
    }
  }
  db.prepare("UPDATE layanan SET status = 'isolir', sinkron_at = ?, sinkron_pesan = ? WHERE id = ?")
    .run(nowISO(), String(routerMsg).slice(0, 300), layanan.id);
  const st = setStatusPelanggan(layanan.pelanggan_id, 'Isolir');
  // Riwayat nyata → dipakai angka “Jumlah isolir” pada data pelanggan.
  try {
    riwayat.catat({
      layanan, jenis: 'isolir',
      alasan: layanan.alasan_isolir || `Auto isolir (${dasarIsolir(layanan)})`,
      profil: aksi === 'change-profile' ? profilIsolir() : aksi, hasil: routerMsg, user: actor || 'penjadwal'
    });
  } catch (e) { /* riwayat gagal tidak boleh membatalkan isolir */ }
  db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, entitas_id, detail, ip, created_at)
    VALUES (NULL, ?, 'isolir otomatis', 'layanan', ?, ?, '', ?)`)
    .run(actor || 'penjadwal', String(layanan.id),
      `${layanan.kode} · ${layanan.pelanggan} · aksi ${aksi}`
      + `${aksi === 'change-profile' ? ` (profil ${profilIsolir()})` : ''} · ${routerMsg}`, nowISO());

  // Pesan otomatis ke pelanggan (bila disetel di WhatsApp Gateway).
  let wa_pesan = '';
  try {
    const notif = require('./notif');
    const out = await notif.eventIsolir(layanan.id);
    if (out && out.message) wa_pesan = out.message;
  } catch (err) { wa_pesan = 'Notifikasi: ' + err.message; }

  return {
    kode: layanan.kode, pelanggan: layanan.pelanggan, ok: true, pesan: routerMsg, aksi,
    profil: aksi === 'change-profile' ? profilIsolir() : aksi,
    secret_dinonaktifkan: dinonaktifkan.map(x => x.kode),
    status_pelanggan: st ? st.nama : '', notifikasi: wa_pesan
  };
}

/**
 * Jalankan isolir untuk semua layanan yang siap (tanggal isolir sudah tiba &
 * belum lunas).
 *
 * @param {{actor?:string, batas?:number, termasukNonaktif?:boolean, bukaLunas?:boolean}} opsi
 *   `termasukNonaktif` = ikutkan layanan Auto Isolir = Tidak (menu Sinkronisasi).
 *   `bukaLunas` = sekaligus buka isolir untuk layanan yang sudah lunas tetapi
 *   statusnya masih isolir (arah sebaliknya dari sinkronisasi).
 */
async function jalankan({ actor = 'manual', batas = 50, termasukNonaktif = false, bukaLunas = false } = {}) {
  const siap = kandidat({ termasukNonaktif }).filter(x => x.siap).slice(0, batas);
  const hasil = [];
  for (const l of siap) hasil.push(await isolirSatu(l, actor));
  let dibuka = [];
  if (bukaLunas) {
    const daftar = db.prepare(`SELECT l.id, l.kode FROM layanan l
      WHERE l.status = 'isolir'
        AND NOT EXISTS (SELECT 1 FROM tagihan t WHERE t.layanan_id = l.id AND t.status IN ('belum','sebagian'))
      ORDER BY l.kode LIMIT ?`).all(batas);
    for (const row of daftar) {
      const out = await bukaIsolir(row.id, actor);
      if (out && out.ok !== false) dibuka.push({ kode: row.kode, pesan: out.message });
    }
  }
  const ringkasan = `${hasil.length} layanan diisolir${dibuka.length ? `, ${dibuka.length} isolir dibuka (sudah lunas)` : ''}`;
  setSetting('isolir.terakhir', nowISO());
  setSetting('isolir.terakhir_hasil', ringkasan);
  if (hasil.length || dibuka.length) {
    db.prepare(`INSERT INTO notifikasi (user_id, judul, isi, jenis, link, created_at) VALUES (NULL, ?, ?, 'tagihan', ?, ?)`)
      .run('Isolir otomatis dijalankan', `${ringkasan} oleh ${actor}.`, '/admin/billing/isolir', nowISO());
  }
  util.logIntegrasi('sistem', 'isolir otomatis', 'ok', `${ringkasan} (${actor})`, '', 0);

  // Backup otomatis setelah eksekusi bila diaktifkan.
  let backup = null;
  if (getSetting('isolir.backup', '0') === '1') {
    try {
      backup = require('./backup').snapshot('isolir', actor);
    } catch (err) {
      backup = { ok: false, message: err.message };
    }
  }
  return { diisolir: hasil.length, hasil, dibuka, backup, ringkasan };
}

/**
 * Aktifkan satu layanan: status aplikasi → aktif, profil PPPoE dikembalikan ke
 * profil langganan (paket) dan sesi lama diputus agar profil itu langsung dipakai.
 *
 * Dipakai `bukaIsolir()` (setelah lunas) **dan** tombol ubah status manual pada
 * daftar/detail layanan, supaya keduanya tidak pernah meninggalkan pelanggan
 * “aktif di aplikasi tetapi masih memakai profil EXPIRED di router”.
 *
 * @param {object} l baris tabel `layanan`
 * @param {string} actor
 * @param {string} [alasan] keterangan untuk riwayat isolir
 */
async function aktifkanSatu(l, actor, alasan) {
  const profil = profilLangganan(l);
  db.prepare("UPDATE layanan SET status = 'aktif', secret_diisolir = 0 WHERE id = ?").run(l.id);
  setStatusPelanggan(l.pelanggan_id, 'Aktif');

  let pesan = `Layanan diaktifkan kembali (profil ${profil}).`;
  let okRouter = true;
  if (l.mikrotik_id && l.pppoe_user) {
    const dev = db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(l.mikrotik_id);
    if (dev) {
      const routerMsg = await terapkanProfil(dev, l, profil, actor);
      pesan += ' ' + routerMsg;
      okRouter = !/Router:|tidak ada di router/.test(routerMsg);
      db.prepare('UPDATE layanan SET sinkron_at = ?, sinkron_pesan = ? WHERE id = ?')
        .run(nowISO(), String(routerMsg).slice(0, 300), l.id);
    }
  }
  try {
    riwayat.catat({
      layanan: l, jenis: 'buka', profil,
      alasan: alasan || 'Isolir dibuka (tagihan lunas)', hasil: pesan, user: actor || 'sistem'
    });
  } catch (e) { /* diabaikan */ }
  db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, entitas_id, detail, ip, created_at)
    VALUES (NULL, ?, 'buka isolir', 'layanan', ?, ?, '', ?)`).run(actor || 'sistem', String(l.id), pesan, nowISO());
  return { ok: okRouter, message: pesan, profil };
}

/**
 * Buka isolir untuk satu layanan (dipakai saat tagihan lunas / manual).
 * Profil PPPoE dikembalikan ke profil langganan (mis. EXPIRED → 15-mbps) dan
 * sesi diputus agar profil baru langsung dipakai. Secret PPPoE milik pelanggan
 * yang sempat dinonaktifkan aksi `disable-pppoe` juga diaktifkan kembali —
 * kecuali layanan yang memang masih terisolir / masih punya tunggakan.
 */
async function bukaIsolir(layananId, actor) {
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
  if (!l) return { ok: false, message: 'Layanan tidak ditemukan.' };
  const sisa = db.prepare("SELECT COUNT(*) AS c FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')").get(l.id).c;
  if (sisa) return { ok: false, message: 'Masih ada tagihan belum lunas.' };

  const utama = await aktifkanSatu(l, actor, 'Isolir dibuka (tagihan lunas / manual)');
  let pesan = utama.message;
  // Secret layanan lain milik pelanggan yang ikut dinonaktifkan saat isolir.
  // Hanya layanan yang masih berjalan (aktif/pending) yang diaktifkan kembali —
  // layanan berhenti/nonaktif sengaja dibiarkan mati.
  const saudara = db.prepare(`SELECT * FROM layanan
    WHERE pelanggan_id = ? AND id <> ? AND secret_diisolir = 1 AND status IN ('aktif','pending')
    ORDER BY id`).all(l.pelanggan_id, l.id);
  const diaktifkan = [];
  for (const s of saudara) {
    const belum = db.prepare("SELECT COUNT(*) AS c FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')").get(s.id).c;
    if (belum) continue;   // layanan itu sendiri masih menunggak → biarkan isolir berjalan
    const devS = db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(s.mikrotik_id);
    if (!devS) continue;
    const msg = await terapkanProfil(devS, s, profilLangganan(s), actor);
    db.prepare('UPDATE layanan SET secret_diisolir = 0, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?')
      .run(nowISO(), String(msg).slice(0, 300), s.id);
    diaktifkan.push(`${s.kode}: ${msg}`);
  }
  if (diaktifkan.length) pesan += ` Secret layanan lain diaktifkan kembali — ${diaktifkan.join(' ')}`;
  return { ok: utama.ok, message: pesan, profil: utama.profil };
}

/**
 * Dipanggil setelah pembayaran berhasil: bila seluruh tagihan layanan lunas
 * dan statusnya isolir, isolir dibuka otomatis (bila disetel).
 */
async function setelahBayar(layananId, actor) {
  if (!layananId) return { ok: false, dilewati: true };
  if (getSetting('isolir.buka_otomatis', '1') !== '1') return { ok: false, dilewati: true };
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
  if (!l || l.status !== 'isolir') return { ok: false, dilewati: true };
  const sisa = db.prepare("SELECT COUNT(*) AS c FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')").get(l.id).c;
  if (sisa) return { ok: false, dilewati: true, message: 'Masih ada tagihan belum lunas.' };
  return bukaIsolir(l.id, actor || 'pembayaran');
}

module.exports = {
  kandidat, ringkas, ringkasSinkron, jalankan, bukaIsolir, setelahBayar, hariTerlambat, tanggalIsolir,
  tanggalIsolirLayanan, dasarIsolir, ymd, hariIni, selisihHari, hariTerakhir, jadwalBulanan,
  bulanBerikut, periodeDariTanggal, tanggalDiBulan, labelPeriode,
  profilIsolir, profilLangganan, setStatusPelanggan,
  aksiUntuk, labelAksi, opsiAksi, statusIsolir, AKSI_SAH,
  terapkanProfil, putusSesiAman, secretPelanggan, isolirSatu, aktifkanSatu, nonaktifkanSecret
};

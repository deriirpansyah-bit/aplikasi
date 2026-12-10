'use strict';

/**
 * **Sinkronkan data terbaru** — satu tombol di setiap dashboard.
 *
 * Semua langkah di sini BENAR-BENAR melakukan pekerjaan (bukan sekadar memuat
 * ulang halaman) dan melaporkan hasil nyata per langkah:
 *
 * | Langkah       | Yang dikerjakan                                                              |
 * |---------------|------------------------------------------------------------------------------|
 * | `port`        | hitung ulang `odp.terpakai` dari layanan aktif                                |
 * | `promo`       | tandai penerapan promo yang periodenya sudah lewat sebagai `selesai`          |
 * | `router`      | hubungi setiap router Mikrotik (`mikrotik.test`) lalu simpan status nyata     |
 * | `koneksi`     | cek sesi PPPoE/hotspot untuk layanan yang paling lama tidak dicek (dibatasi) |
 * | `tiket`       | isi `resolved_at` tiket selesai/ditutup yang masih kosong                     |
 * | `tiket-pasang`| buat tiket pemasangan untuk layanan aktif yang belum punya tiket terbuka      |
 * | `mutasi`      | tarik mutasi bank terbaru dari integrasi yang mendukung API tarik (Moota)     |
 *
 * Langkah yang tidak relevan (mis. belum ada router / integrasi mutasi) berstatus
 * `lewati` dengan alasan jelas — tidak pernah dilaporkan “berhasil” palsu.
 * Setiap lingkup dashboard memakai subset langkah yang masuk akal untuknya.
 */

const { db, getSetting, setSetting, nowISO } = require('../db');

/** Lingkup dashboard → langkah yang dijalankan (berurutan). */
const LINGKUP = {
  dashboard: { label: 'Dashboard', izin: 'dashboard', langkah: ['port', 'promo', 'router', 'koneksi'] },
  operasional: { label: 'Langkah Cepat', izin: 'dashboard', langkah: ['port', 'promo', 'router'] },
  tiket: { label: 'Dashboard Tiket Gangguan', izin: 'tiket', langkah: ['tiket'] },
  'pasang-baru': { label: 'Dashboard Tiket Pasang Baru', izin: 'tiket', langkah: ['tiket', 'tiket-pasang'] },
  keuangan: { label: 'Keuangan', izin: 'keuangan', langkah: ['mutasi'] },
  jaringan: { label: 'Monitoring Server', izin: 'jaringan', langkah: ['router', 'port'] },
  pelanggan: { label: 'Data pelanggan & layanan', izin: 'pelanggan', langkah: ['port', 'promo'] }
};

function lingkupValid(k) {
  return Object.prototype.hasOwnProperty.call(LINGKUP, String(k || ''));
}

function labelLingkup(k) {
  return (LINGKUP[String(k || '')] || {}).label || String(k || '');
}

/** Batas jumlah layanan yang dicek koneksinya dalam satu klik (jaringan nyata). */
function batasKoneksi() {
  const n = parseInt(getSetting('sinkron.koneksi_batas', '10'), 10);
  return Number.isFinite(n) ? Math.min(50, Math.max(1, n)) : 10;
}

/* --------------------------------------------------------------- langkah */

/**
 * Hitung ulang `odp.terpakai` (jumlah layanan aktif per ODP).
 * Dipakai di mana-mana (daftar ODP, peta port) sehingga angka lama bisa
 * tertinggal setelah layanan dipindah/berhenti.
 */
function langkahPort() {
  const sebelum = db.prepare('SELECT COUNT(*) AS c FROM odp WHERE terpakai > 0').get().c;
  db.prepare(`UPDATE odp SET terpakai = (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = odp.id AND l.status = 'aktif')`).run();
  const beda = db.prepare(`SELECT COUNT(*) AS c FROM odp o WHERE o.terpakai <> (
      SELECT COUNT(*) FROM layanan l WHERE l.odp_id = o.id AND l.status = 'aktif')`).get().c;
  return {
    nama: 'Pemakaian port ODP', status: 'ok',
    jumlah: sebelum, beda,
    pesan: `${sebelum} ODP dihitung ulang dari layanan aktif` + (beda ? ` (${beda} belum konsisten)` : ' (konsisten)')
  };
}

/** Tandai penerapan promo yang periodenya sudah berakhir sebagai `selesai`. */
function langkahPromo() {
  const out = require('./promo').sinkronStatus();
  return {
    nama: 'Status promo', status: 'ok', jumlah: out.selesai,
    pesan: out.selesai ? `${out.selesai} penerapan promo ditandai selesai (periode berakhir)` : 'semua promo masih dalam masa berlaku'
  };
}

/**
 * Periksa setiap router Mikrotik lewat panggilan nyata, simpan status terbaru.
 *
 * Sengaja memakai `monitoring.simpanStatus()` tanpa pengiriman WhatsApp —
 * tombol sinkron di dashboard tidak boleh memicu pesan grup; pengiriman WA
 * tetap tugas `monitoring.periksa()` (penjadwal / tombol di halaman monitoring).
 */
async function langkahRouter() {
  const routers = db.prepare('SELECT * FROM mikrotik ORDER BY aktif DESC, nama').all();
  if (!routers.length) {
    return { nama: 'Status router Mikrotik', status: 'lewati', jumlah: 0, pesan: 'belum ada router terdaftar' };
  }
  const mikrotik = require('../integrations/mikrotik');
  const monitoring = require('./monitoring');
  let online = 0; const offline = []; const gagal = [];
  for (const r of routers) {
    let out;
    try {
      out = await mikrotik.test(r);
    } catch (err) {
      out = { ok: false, message: 'Pemeriksaan gagal: ' + err.message };
    }
    const ok = !!(out && out.ok);
    try { monitoring.simpanStatus(r.id, ok, out && out.message); } catch (e) { /* kolom opsional */ }
    if (ok) online++; else { offline.push(r.nama); if (out && out.error) gagal.push(`${r.nama}: ${out.message}`); }
  }
  const pesan = `${online}/${routers.length} router terhubung`
    + (offline.length ? ` · tidak terhubung: ${offline.join(', ')}` : '');
  return {
    nama: 'Status router Mikrotik', status: online ? 'ok' : 'gagal',
    jumlah: routers.length, online, offline, pesan
  };
}

/**
 * Cek koneksi layanan (sesi PPPoE/hotspot) untuk layanan yang paling lama
 * tidak diperiksa. Dibatasi `sinkron.koneksi_batas` agar klik tidak menggantung.
 */
async function langkahKoneksi() {
  const batas = batasKoneksi();
  const daftar = db.prepare(`SELECT l.*, p.nama AS pelanggan FROM layanan l
    JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE l.mikrotik_id IS NOT NULL AND l.status IN ('aktif','isolir')
    ORDER BY (l.koneksi_at IS NULL) DESC, COALESCE(l.koneksi_at, '') ASC, l.id LIMIT ?`).all(batas);
  if (!daftar.length) {
    return { nama: 'Koneksi layanan', status: 'lewati', jumlah: 0, pesan: 'belum ada layanan yang terhubung ke router' };
  }
  const koneksi = require('./koneksi');
  const hitung = { online: 0, offline: 0, gagal: 0 };
  for (const l of daftar) {
    let hasil;
    try {
      hasil = await koneksi.cek(l, { force: true });
    } catch (err) {
      hasil = { status: 'gagal', online: false, keterangan: err.message };
    }
    try { koneksi.simpanStatus(l.id, hasil); } catch (e) { /* kolom opsional */ }
    if (hasil.online) hitung.online++;
    else if (hasil.status === 'gagal') hitung.gagal++;
    else hitung.offline++;
  }
  return {
    nama: 'Koneksi layanan', status: 'ok', jumlah: daftar.length, ...hitung,
    pesan: `${daftar.length} layanan dicek · ${hitung.online} online · ${hitung.offline} tidak terhubung`
      + (hitung.gagal ? ` · ${hitung.gagal} gagal dicek` : '')
  };
}

/** Isi `resolved_at` tiket selesai/ditutup yang masih kosong (data lama). */
function langkahTiket() {
  const info = db.prepare(`UPDATE tiket SET resolved_at = COALESCE(updated_at, created_at)
    WHERE status IN ('selesai','ditutup') AND (resolved_at IS NULL OR resolved_at = '')`).run();
  return {
    nama: 'Waktu selesai tiket', status: 'ok', jumlah: info.changes,
    pesan: info.changes ? `${info.changes} tiket selesai dilengkapi waktu penyelesaian` : 'semua tiket selesai sudah punya waktu penyelesaian'
  };
}

/** Buat tiket pemasangan untuk layanan aktif yang belum punya tiket terbuka. */
function langkahTiketPasang(oleh) {
  const KATEGORI = require('./tiket-pasang').KATEGORI;
  const kandidat = db.prepare(`SELECT l.id AS layanan_id, l.pelanggan_id, l.kode
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE l.status IN ('aktif','pending')
      AND NOT EXISTS (SELECT 1 FROM tiket t WHERE t.layanan_id = l.id
        AND t.kategori = ? AND t.status NOT IN ('selesai','ditutup','batal'))
    ORDER BY l.id LIMIT 100`).all(KATEGORI);
  if (!kandidat.length) {
    return { nama: 'Tiket pasang baru', status: 'ok', jumlah: 0, pesan: 'semua layanan aktif sudah punya tiket pasang baru terbuka' };
  }
  const tiketPasang = require('./tiket-pasang');
  let dibuat = 0; const gagal = [];
  for (const k of kandidat) {
    try {
      const out = tiketPasang.buatOtomatis({
        pelangganId: k.pelanggan_id, layananId: k.layanan_id, oleh: oleh || 'sinkron',
        catatan: 'Dibuat oleh tombol “Sinkronkan” pada dashboard.'
      });
      if (out && out.dibuat) dibuat++;
      else if (out && out.ok === false) gagal.push(`${k.kode}: ${out.message}`);
    } catch (err) { gagal.push(`${k.kode}: ${err.message}`); }
  }
  return {
    nama: 'Tiket pasang baru', status: dibuat ? 'ok' : (gagal.length ? 'gagal' : 'ok'),
    jumlah: dibuat,
    pesan: dibuat
      ? `${dibuat} tiket pasang baru dibuat untuk layanan yang belum punya tiket terbuka`
      : `tidak ada tiket baru dibuat${gagal.length ? ` (${gagal.length} gagal: ${gagal.slice(0, 3).join('; ')})` : ''}`,
    gagal: gagal.slice(0, 5)
  };
}

/**
 * Tarik mutasi bank terbaru dari integrasi yang mendukung API tarik (Moota).
 * Memakai jalur yang sama dengan tombol “Tarik mutasi” di halaman Rekonsiliasi:
 * daftar rekening (cache 5 menit) → mutasi halaman pertama → `mutasi.proses()`.
 */
async function langkahMutasi() {
  const mutasiLib = require('./mutasi');
  const akun = mutasiLib.akunAktif();
  if (!akun) {
    return { nama: 'Mutasi bank', status: 'lewati', jumlah: 0, pesan: 'belum ada integrasi mutasi bank aktif (Integrasi → Mutasi Bank)' };
  }
  if (!mutasiLib.dukungTarik(akun)) {
    return {
      nama: 'Mutasi bank', status: 'lewati', jumlah: 0,
      pesan: `${akun.nama} menerima mutasi lewat webhook (API tarik tidak tersedia) — tidak ada yang bisa ditarik`
    };
  }
  const moota = require('../integrations/moota');
  const bank = await moota.banks(akun);
  if (!bank.ok) return { nama: 'Mutasi bank', status: 'gagal', jumlah: 0, pesan: `gagal mengambil rekening — ${bank.message}` };
  mutasiLib.sinkronBank(bank.bank, akun.vendor || 'moota');
  const tarik = await moota.mutations(1, 100, akun);
  if (!tarik.ok) return { nama: 'Mutasi bank', status: 'gagal', jumlah: 0, pesan: `gagal mengambil mutasi — ${tarik.message}` };
  const out = await mutasiLib.proses({ akun, baris: tarik.rows });
  const bagian = [`${out.dicatat} mutasi baru`, out.dilewati ? `${out.dilewati} sudah tercatat` : '',
    out.tagihan.length ? `${out.tagihan.length} tagihan otomatis lunas` : '',
    out.ganda.length ? `${out.ganda.length} nominal ganda perlu dicek` : ''].filter(Boolean);
  return {
    nama: 'Mutasi bank', status: 'ok', jumlah: out.dicatat,
    pesan: `${bagian.join(' · ')} (${bank.bank.length} rekening ${akun.nama})`,
    ganda: out.ganda.length
  };
}

const LANGKAH = {
  port: langkahPort,
  promo: langkahPromo,
  router: langkahRouter,
  koneksi: langkahKoneksi,
  tiket: langkahTiket,
  'tiket-pasang': langkahTiketPasang,
  mutasi: langkahMutasi
};

/* -------------------------------------------------------------- eksekusi */

/**
 * Jalankan sinkronisasi satu lingkup dashboard.
 *
 * @param {string} lingkup kunci pada `LINGKUP`
 * @param {{oleh?:string}} [opsi]
 * @returns {Promise<{ok:boolean, lingkup:string, label:string, langkah:Array, message:string, waktu:string}>}
 */
async function jalankan(lingkup, opsi = {}) {
  const key = String(lingkup || '');
  const def = LINGKUP[key];
  if (!def) {
    return { ok: false, lingkup: key, label: '', langkah: [], message: `Lingkup sinkronisasi "${key}" tidak dikenal.`, waktu: nowISO() };
  }
  const hasil = [];
  for (const nama of def.langkah) {
    const fn = LANGKAH[nama];
    if (!fn) continue;
    try {
      hasil.push(await fn(opsi.oleh));
    } catch (err) {
      hasil.push({ nama, status: 'gagal', jumlah: 0, pesan: `gagal: ${err.message}` });
    }
  }
  const sukses = hasil.filter(h => h.status === 'ok').length;
  const gagal = hasil.filter(h => h.status === 'gagal').length;
  const lewati = hasil.filter(h => h.status === 'lewati').length;
  const ringkas = `${def.label}: ${sukses} langkah berhasil`
    + (lewati ? `, ${lewati} dilewati` : '')
    + (gagal ? `, ${gagal} gagal` : '');
  const waktu = nowISO();
  try {
    setSetting(`sinkron.terakhir.${key}`, waktu);
    setSetting(`sinkron.terakhir_pesan.${key}`, `${ringkas} · ${hasil.map(h => h.pesan).join(' · ')}`.slice(0, 500));
  } catch (e) { /* setting opsional */ }

  return {
    ok: gagal === 0, lingkup: key, label: def.label, langkah: hasil, waktu,
    message: `${ringkas}. ${hasil.map(h => `${h.status === 'ok' ? '✓' : h.status === 'lewati' ? '–' : '✕'} ${h.nama}: ${h.pesan}`).join(' | ')}`
  };
}

/** Waktu sinkron terakhir untuk satu lingkup (kosong bila belum pernah). */
function terakhir(lingkup) {
  return {
    at: getSetting(`sinkron.terakhir.${lingkup}`, ''),
    pesan: getSetting(`sinkron.terakhir_pesan.${lingkup}`, '')
  };
}

/** Daftar lingkup yang boleh dijalankan user (dipakai halaman/tes). */
function lingkupUntuk(can) {
  const boleh = typeof can === 'function' ? can : () => false;
  return Object.entries(LINGKUP)
    .filter(([, def]) => boleh(def.izin))
    .map(([key, def]) => ({ key, label: def.label, izin: def.izin, langkah: def.langkah }));
}

module.exports = {
  LINGKUP, LANGKAH, lingkupValid, labelLingkup, lingkupUntuk, jalankan, terakhir, batasKoneksi
};

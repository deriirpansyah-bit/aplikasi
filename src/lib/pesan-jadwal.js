'use strict';

/**
 * Antrian & penjadwal pesan keluar per kanal (WhatsApp / Email / SMS / Telecore).
 *
 * Kenapa ada antrian:
 *   Pengaturan jadwal kirim pesan punya interval (menit), limit (pesan per
 *   interval), dan jam kirim (jam mulai–selesai). Bila pesan dibuat di luar
 *   jendela atau kuota sudah penuh, pesan disimpan dulu lalu dikirim oleh
 *   penjadwal — tidak ada pesan yang "hilang" dan tidak ada status palsu.
 *
 * Status antrian: menunggu | terkirim | gagal.
 * Setiap percobaan nyata dicatat di `log_integrasi` oleh adaptor kanal.
 */

const { db, getSetting, setSetting, nowISO } = require('../db');
const wa = require('../integrations/wa');
const email = require('../integrations/email');
const waktu = require('./waktu');

const KANAL = {
  whatsapp: { label: 'WhatsApp', icon: 'chat', adaptor: 'whatsapp' },
  email: { label: 'Email', icon: 'mail', adaptor: 'email' },
  sms: { label: 'SMS', icon: 'send', adaptor: null },
  telecore: { label: 'Telecore', icon: 'signal', adaptor: null }
};

const KANAL_NAMA = Object.keys(KANAL);

function utilLog(kode, pesan) {
  try { require('./util').logIntegrasi('notifikasi', kode, 'gagal', String(pesan || '').slice(0, 300), '', 0); } catch (e) { /* opsional */ }
}

function cfg(kanal) {
  const k = KANAL_NAMA.includes(kanal) ? kanal : 'whatsapp';
  const g = (suffix, fallback) => getSetting(`jadwal.pesan.${k}.${suffix}`, fallback);
  return {
    kanal: k,
    aktif: g('aktif', '1') === '1',
    intervalMenit: Math.max(0, parseInt(g('interval_menit', '1'), 10) || 0),
    limit: Math.max(1, parseInt(g('limit', '100'), 10) || 100),
    jamMulai: g('jam_mulai', '00:00') || '00:00',
    jamSelesai: g('jam_selesai', '23:59') || '23:59',
    terakhir: g('terakhir', '') || ''
  };
}

function simpanCfg(kanal, data) {
  const k = KANAL_NAMA.includes(kanal) ? kanal : 'whatsapp';
  const map = {
    aktif: data.aktif === '1' ? '1' : '0',
    interval_menit: String(Math.max(0, parseInt(data.interval_menit, 10) || 0)),
    limit: String(Math.max(1, parseInt(data.limit, 10) || 100)),
    jam_mulai: String(data.jam_mulai || '00:00').slice(0, 5),
    jam_selesai: String(data.jam_selesai || '23:59').slice(0, 5)
  };
  for (const [suffix, val] of Object.entries(map)) setSetting(`jadwal.pesan.${k}.${suffix}`, val);
}

function menitDariJam(jam) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(jam || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Apakah SEKARANG berada di dalam jendela jam kirim.
 *
 * Jam yang dipakai adalah **jam dinding zona aplikasi** (`situs.timezone`,
 * default Asia/Jakarta) — BUKAN jam server. Server berjalan pada UTC, jadi
 * perbandingan `getHours()` lama membuat jadwal 08:00–21:00 dievaluasi pada
 * UTC (selisih 7 jam → pengiriman terasa “tidak sesuai jadwal”).
 *
 * @param {object} c hasil `cfg(kanal)`
 * @param {Date} [sekarang] boleh diberikan untuk pengujian
 */
function dalamJendela(c, sekarang) {
  const kini = sekarang ? waktu.bagian(sekarang).menitHari : waktu.menitSekarang();
  const mulai = menitDariJam(c.jamMulai);
  const selesai = menitDariJam(c.jamSelesai);
  if (mulai == null || selesai == null) return true;
  if (mulai <= selesai) return kini >= mulai && kini <= selesai;
  // jendela melewati tengah malam (mis. 22:00–03:00)
  return kini >= mulai || kini <= selesai;
}

/** Batas jumlah pesan per putaran (limit) — hitung pengiriman sejak putaran terakhir. */
function terkirimSejakTerakhir(kanal, c) {
  if (!c.terakhir) return 0;
  return db.prepare(`SELECT COUNT(*) AS c FROM pesan_antrian
    WHERE kanal = ? AND status = 'terkirim' AND dikirim_at >= ?`).get(kanal, c.terakhir).c;
}

function terkirimHariIni(kanal) {
  /* `dikirim_at` disimpan UTC; “hari ini” dihitung pada zona aplikasi. */
  const awal = waktu.hariIni();
  const rows = db.prepare(`SELECT dikirim_at FROM pesan_antrian
    WHERE kanal = ? AND status = 'terkirim' AND dikirim_at IS NOT NULL`).all(kanal);
  return rows.filter(r => waktu.bagian(r.dikirim_at).ymd === awal).length;
}

/** Boleh kirim sekarang? (jendela jam + interval + limit per putaran) */
function bolehSekarang(kanal, sekarang) {
  const c = cfg(kanal);
  if (!c.aktif) return { ok: false, alasan: `Jadwal kirim ${KANAL[kanal].label} nonaktif.` };
  if (!dalamJendela(c, sekarang)) {
    return { ok: false, alasan: `Di luar jam kirim ${c.jamMulai}–${c.jamSelesai}.` };
  }
  if (c.intervalMenit > 0 && c.terakhir) {
    const menit = waktu.menitSejak(c.terakhir);
    if (menit != null && menit < c.intervalMenit) {
      return { ok: false, alasan: `Interval ${c.intervalMenit} menit belum terlewati.` };
    }
  }
  if (terkirimSejakTerakhir(kanal, c) >= c.limit) {
    return { ok: false, alasan: `Limit ${c.limit} pesan per putaran sudah tercapai.` };
  }
  return { ok: true };
}

/** Kirim satu pesan langsung lewat adaptor kanal (tanpa antrian). */
async function kirimLangsung(kanal, tujuan, isi, opts = {}) {
  const target = String(tujuan || '').trim();
  if (!target) return { ok: false, message: 'Tujuan pesan kosong.' };
  if (kanal === 'whatsapp') {
    return wa.send(target, isi, {
      tujuan: opts.tujuan || 'pengumuman',
      kejadian: opts.kejadian || '',
      areaId: opts.areaId == null ? null : opts.areaId
    });
  }
  if (kanal === 'email') {
    const subject = opts.subjek || 'Informasi BillingNet';
    const html = String(isi || '').split('\n').map(b => `<p>${b.replace(/[<>&]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[ch]))}</p>`).join('');
    return email.send(target, subject, html);
  }
  if (kanal === 'sms' || kanal === 'telecore') {
    // Tidak ada provider SMS/Telecore yang terhubung pada aplikasi ini.
    // Jangan mengarang "terkirim": pesan ditandai gagal dengan alasan nyata.
    return { ok: false, message: `Provider ${KANAL[kanal].label} belum terhubung ke aplikasi — pesan tidak dikirim.` };
  }
  return { ok: false, message: `Kanal ${kanal} tidak dikenal.` };
}

/**
 * Masukkan pesan ke antrian (idempoten bila `kode` + `ref` sama).
 * `tujuanAkun`, `kejadian`, dan `areaId` ikut disimpan supaya routing akun
 * (area → jenis notifikasi → tujuan) tetap benar saat penjadwal mengirimnya.
 * @returns {{ok:boolean, id?:number, dobel?:boolean, message:string}}
 */
function antri({ kanal = 'whatsapp', tujuan, isi, subjek = '', kode = '', ref = '', tujuanAkun = 'pengumuman', kejadian = '', areaId = null }) {
  const target = String(tujuan || '').trim();
  if (!target) return { ok: false, message: 'Tujuan pesan kosong.' };
  if (!String(isi || '').trim()) return { ok: false, message: 'Isi pesan kosong.' };
  const k = KANAL_NAMA.includes(kanal) ? kanal : 'whatsapp';
  const info = db.prepare(`INSERT OR IGNORE INTO pesan_antrian
    (kanal, tujuan, subjek, isi, kode, ref, status, tujuan_akun, kejadian, area_id, dibuat_at)
    VALUES (?,?,?,?,?,?, 'menunggu', ?,?,?,?)`).run(k, target, String(subjek || ''), String(isi), String(kode || ''),
    String(ref || ''), String(tujuanAkun || 'pengumuman'), String(kejadian || ''),
    areaId == null ? null : Number(areaId), nowISO());
  if (!info.changes) {
    const ada = db.prepare('SELECT id FROM pesan_antrian WHERE kanal = ? AND kode = ? AND ref = ?').get(k, String(kode || ''), String(ref || ''));
    return { ok: true, dobel: true, id: ada ? ada.id : null, message: 'Pesan untuk referensi ini sudah ada di antrian.' };
  }
  return { ok: true, id: info.lastInsertRowid, message: 'Pesan masuk antrian.' };
}

/**
 * Apakah pesan dengan (kanal, kode, ref) sudah pernah dikirim / diantrikan?
 * Dipakai sebagai penjaga anti-duplikat SEBELUM benar-benar mengirim — kalau
 * hanya mengandalkan unique index, pesan sudah terlanjur terkirim lebih dulu
 * lalu INSERT gagal (penerima menerima dua kali).
 */
function sudahAda({ kanal = 'whatsapp', kode = '', ref = '' } = {}) {
  const k = KANAL_NAMA.includes(kanal) ? kanal : 'whatsapp';
  const kd = String(kode || '');
  const rf = String(ref || '');
  if (!kd || !rf) return null;
  return db.prepare('SELECT id, status, dikirim_at FROM pesan_antrian WHERE kanal = ? AND kode = ? AND ref = ?')
    .get(k, kd, rf) || null;
}

/**
 * Kirim pesan otomatis.
 *
 * Notifikasi transaksional (tagihan, pembayaran, tiket, isolir) dikirim
 * SEGERA selama masih di dalam jam kirim, supaya tidak tertahan oleh interval
 * broadcast. Yang diantrikan adalah pesan di luar jam kirim, atau pesan yang
 * datang saat antrian masih berisi (agar urutannya tidak melompat) — antrian
 * itulah yang dilayani penjadwal dengan interval & limit per kanal.
 */
async function kirim({ kanal = 'whatsapp', tujuan, isi, subjek = '', kode = '', ref = '', tujuanAkun = 'pengumuman', kejadian = '', areaId = null, paksa = false }) {
  const k = KANAL_NAMA.includes(kanal) ? kanal : 'whatsapp';
  const c = cfg(k);
  // Anti-duplikat: pesan dengan kode+ref yang sama tidak pernah dikirim dua kali
  // (menunggu = masih di antrian, terkirim = sudah terkirim sebelumnya).
  const ada = sudahAda({ kanal: k, kode, ref });
  if (ada) {
    return {
      ok: ada.status === 'terkirim', dobel: true, sudah: ada.status,
      message: ada.status === 'terkirim'
        ? 'Pesan ini sudah pernah terkirim — tidak dikirim ulang.'
        : 'Pesan ini sudah ada di antrian — tidak diantrikan ulang.'
    };
  }
  const menunggu = db.prepare("SELECT COUNT(*) AS c FROM pesan_antrian WHERE kanal = ? AND status = 'menunggu'").get(k).c;
  /* `paksa` (dipakai tombol MANUAL di dashboard, mis. “Kirim WA ke pelanggan” pada
     Monitoring Tiket Pasang Baru) mengirim segera tanpa menunggu jadwal/antrian —
     notifikasi transaksional yang diminta admin secara eksplisit tidak boleh
     tertahan hanya karena jam kirim atau antrian. Batas limit tetap dihormati
     oleh penjadwal (bukan oleh aksi manual ini). */
  if (!paksa && (!c.aktif || !dalamJendela(c) || menunggu > 0)) {
    const jamKini = waktu.bagian().jamTeks;
    const alasan = !c.aktif
      ? 'Jadwal kirim kanal nonaktif.'
      : !dalamJendela(c)
        ? `Di luar jam kirim ${c.jamMulai}–${c.jamSelesai} (sekarang ${jamKini} ${waktu.labelZona()}).`
        : 'Masih ada pesan lain di antrian (urutan dijaga).';
    const a = antri({ kanal: k, tujuan, isi, subjek, kode, ref, tujuanAkun, kejadian, areaId });
    return { ok: false, diantrikan: a.ok && !a.dobel, message: `${alasan} Pesan diantrikan.` };
  }
  const out = await kirimLangsung(k, tujuan, isi, { subjek, tujuan: tujuanAkun, kejadian, areaId });
  try {
    db.prepare(`INSERT OR IGNORE INTO pesan_antrian (kanal, tujuan, subjek, isi, kode, ref, status, percobaan, pesan_error, tujuan_akun, kejadian, area_id, dibuat_at, dikirim_at)
      VALUES (?,?,?,?,?,?, ?, 1, ?, ?,?,?, ?, ?)`).run(k, String(tujuan || ''), String(subjek || ''), String(isi || ''), String(kode || ''),
      String(ref || '') || `manual-${Date.now()}`, out.ok ? 'terkirim' : 'gagal', String(out.message || '').slice(0, 300),
      String(tujuanAkun || 'pengumuman'), String(kejadian || ''), areaId == null ? null : Number(areaId),
      nowISO(), out.ok ? nowISO() : null);
  } catch (err) {
    // Kunci unik (kode, ref) menolak duplikat → jangan gagalkan pemanggil.
    utilLog(`kirim ${k}`, `duplikat ditolak: ${err.message}`);
  }
  setSetting(`jadwal.pesan.${k}.terakhir`, nowISO());
  return { ok: out.ok, message: out.message, langsung: true };
}

/**
 * Proses antrian satu kanal.
 * @returns {Promise<{kanal:string, terkirim:number, gagal:number, sisa:number, alasan?:string}>}
 */
async function proses(kanal, opts = {}) {
  const k = KANAL_NAMA.includes(kanal) ? kanal : 'whatsapp';
  const c = cfg(k);
  const hasil = { kanal: k, terkirim: 0, gagal: 0, sisa: 0, alasan: '' };
  if (!c.aktif) { hasil.alasan = 'Jadwal kanal nonaktif.'; return hasil; }
  if (!dalamJendela(c)) {
    hasil.alasan = `Di luar jam kirim ${c.jamMulai}–${c.jamSelesai} (sekarang ${waktu.bagian().jamTeks} ${waktu.labelZona()}).`;
    return hasil;
  }
  if (c.intervalMenit > 0 && c.terakhir) {
    const menit = waktu.menitSejak(c.terakhir);
    if (menit != null && menit < c.intervalMenit) { hasil.alasan = `Interval ${c.intervalMenit} menit belum terlewati.`; return hasil; }
  }
  const sisaKuota = Math.max(0, c.limit - terkirimSejakTerakhir(k, c));
  if (!sisaKuota) { hasil.alasan = `Limit ${c.limit} pesan per putaran sudah tercapai.`; return hasil; }
  const maks = Math.min(sisaKuota, opts.maks || sisaKuota, 100);
  const rows = db.prepare("SELECT * FROM pesan_antrian WHERE kanal = ? AND status = 'menunggu' ORDER BY id LIMIT ?").all(k, maks);
  for (const row of rows) {
    const out = await kirimLangsung(k, row.tujuan, row.isi, {
      subjek: row.subjek,
      tujuan: row.tujuan_akun || 'pengumuman',
      kejadian: row.kejadian || '',
      areaId: row.area_id == null ? null : row.area_id
    });
    db.prepare('UPDATE pesan_antrian SET status = ?, percobaan = percobaan + 1, pesan_error = ?, dikirim_at = ? WHERE id = ?')
      .run(out.ok ? 'terkirim' : 'gagal', String(out.message || '').slice(0, 300), out.ok ? nowISO() : null, row.id);
    if (out.ok) hasil.terkirim++; else hasil.gagal++;
  }
  if (rows.length) setSetting(`jadwal.pesan.${k}.terakhir`, nowISO());
  hasil.sisa = db.prepare("SELECT COUNT(*) AS c FROM pesan_antrian WHERE kanal = ? AND status = 'menunggu'").get(k).c;
  return hasil;
}

/** Ringkasan antrian untuk halaman jadwal. */
function ringkas() {
  const per = {};
  for (const k of KANAL_NAMA) {
    per[k] = {
      ...cfg(k),
      label: KANAL[k].label,
      menunggu: db.prepare("SELECT COUNT(*) AS c FROM pesan_antrian WHERE kanal = ? AND status = 'menunggu'").get(k).c,
      terkirim: db.prepare("SELECT COUNT(*) AS c FROM pesan_antrian WHERE kanal = ? AND status = 'terkirim'").get(k).c,
      gagal: db.prepare("SELECT COUNT(*) AS c FROM pesan_antrian WHERE kanal = ? AND status = 'gagal'").get(k).c,
      hariIni: terkirimHariIni(k),
      adaProvider: KANAL[k].adaptor != null
    };
  }
  return per;
}

/** Bersihkan antrian yang sudah selesai (lebih tua dari 7 hari). */
function bersihkan() {
  const batas = new Date(Date.now() - 7 * 86400000).toISOString();
  return db.prepare("DELETE FROM pesan_antrian WHERE status <> 'menunggu' AND dibuat_at < ?").run(batas).changes;
}

module.exports = {
  KANAL, KANAL_NAMA, cfg, simpanCfg, dalamJendela, bolehSekarang, terkirimHariIni,
  kirimLangsung, kirim, antri, proses, ringkas, bersihkan, sudahAda
};

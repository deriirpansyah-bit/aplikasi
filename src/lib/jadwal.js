'use strict';

/**
 * Penjadwal billing: generate tagihan berdasarkan setelan, isolir, dan
 * pengingat jatuh tempo.
 *
 * Semua fungsi di sini menulis waktu eksekusi terakhir yang NYATA ke settings
 * (`jadwal.generate.terakhir`, `isolir.terakhir`, `jadwal.pesan.*.terakhir`)
 * sehingga halaman Jadwal Billing tidak pernah menampilkan waktu fiktif.
 */

const { db, getSetting, setSetting, nowISO } = require('../db');
const util = require('./util');
const billing = require('./billing');
const pesanJadwal = require('./pesan-jadwal');
const waktu = require('./waktu');

const PERIODE = {
  'bulan-berjalan': 'Bulan berjalan',
  'bulan-berikutnya': 'Bulan berikutnya'
};

const METODE = {
  tanggal: 'Satu tanggal tiap bulan (semua layanan sekaligus)',
  'jatuh-tempo': 'Mengikuti tanggal jatuh tempo tiap layanan'
};

/** Periode tagihan (YYYY-MM) menurut tipe layanan & setelan jadwal. */
function periodeUntuk(tipe, sekarang = waktu.sekarang()) {
  const key = tipe === 'prabayar' ? 'jadwal.generate.periode_prabayar' : 'jadwal.generate.periode_pascabayar';
  const mode = getSetting(key, 'bulan-berjalan');
  const dasar = new Date(sekarang.getFullYear(), sekarang.getMonth(), 1);
  if (mode === 'bulan-berikutnya') dasar.setMonth(dasar.getMonth() + 1);
  return `${dasar.getFullYear()}-${String(dasar.getMonth() + 1).padStart(2, '0')}`;
}

function setelanGenerate() {
  return {
    aktif: getSetting('jadwal.generate.aktif', '0') === '1',
    periodePrabayar: getSetting('jadwal.generate.periode_prabayar', 'bulan-berjalan'),
    periodePascabayar: getSetting('jadwal.generate.periode_pascabayar', 'bulan-berjalan'),
    metode: getSetting('jadwal.generate.metode', 'tanggal'),
    tanggal: parseInt(getSetting('jadwal.generate.tanggal', '1'), 10) || 1,
    leadHari: parseInt(getSetting('jadwal.generate.lead_hari', '0'), 10) || 0,
    terakhir: getSetting('jadwal.generate.terakhir', ''),
    terakhirHari: getSetting('jadwal.generate.terakhir_hari', ''),
    terakhirHasil: getSetting('jadwal.generate.terakhir_hasil', '')
  };
}

/** Simpan setelan jadwal generate (satu-satunya sumber yang dibaca penjadwal). */
function simpanSetelanGenerate(b) {
  const baca = (nilai, panjang) => String(nilai == null ? '' : nilai).slice(0, panjang);
  setSetting('jadwal.generate.aktif', b.aktif === '1' ? '1' : '0');
  setSetting('jadwal.generate.periode_prabayar',
    Object.keys(PERIODE).includes(b.periode_prabayar) ? b.periode_prabayar : 'bulan-berjalan');
  setSetting('jadwal.generate.periode_pascabayar',
    Object.keys(PERIODE).includes(b.periode_pascabayar) ? b.periode_pascabayar : 'bulan-berjalan');
  setSetting('jadwal.generate.metode', Object.keys(METODE).includes(b.metode) ? b.metode : 'tanggal');
  setSetting('jadwal.generate.tanggal', String(Math.min(28, Math.max(1, parseInt(baca(b.tanggal, 4), 10) || 1))));
  setSetting('jadwal.generate.lead_hari', String(Math.min(30, Math.max(0, parseInt(baca(b.lead_hari, 4), 10) || 0))));
  // Setelan lama pada halaman Generate Billing disamakan agar tidak ada dua sumber.
  setSetting('billing.auto_generate', b.aktif === '1' ? '1' : '0');
  setSetting('billing.auto_generate_day', String(Math.min(28, Math.max(1, parseInt(baca(b.tanggal, 4), 10) || 1))));
  return setelanGenerate();
}

/** Hari ke berapa tanggal ini (1–31) dan tanggal ISO-nya. */
function tanggalIso(d = waktu.sekarang()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Rencana generate untuk satu tanggal acuan (tanpa menulis apa pun).
 * Dipakai halaman Jadwal Billing untuk pratinjau & tombol generate.
 */
function rencana(sekarang = waktu.sekarang()) {
  const s = setelanGenerate();
  const target = new Date(sekarang.getFullYear(), sekarang.getMonth(), sekarang.getDate() + s.leadHari);
  const hariTarget = target.getDate();
  const baris = [];
  for (const tipe of ['prabayar', 'pascabayar']) {
    const periode = periodeUntuk(tipe, sekarang);
    const filter = { billing_tipe: tipe };
    if (s.metode === 'jatuh-tempo') filter.jatuh_tempo_max = hariTarget;
    const perkiraan = billing.perkiraanGenerate(periode, filter);
    baris.push({
      tipe, periode, label: PERIODE[tipe === 'prabayar' ? s.periodePrabayar : s.periodePascabayar],
      ...perkiraan
    });
  }
  return { setelan: s, sekarang: tanggalIso(sekarang), hariTarget, baris };
}

/**
 * Jalankan generate sesuai metode.
 * @param {{actor?:string, paksa?:boolean}} opts paksa=true (tombol "Generate
 *        sekarang") mengabaikan pengecekan tanggal, sehingga admin bisa
 *        membuat tagihan kapan pun.
 * @returns {{dibuat:number, dilewati:number, periode:string[], hasil:object[], pesan:string, dilewatiJadwal?:boolean}}
 */
async function jalankanGenerate({ actor = 'manual', paksa = false } = {}) {
  const s = setelanGenerate();
  /* Tanggal “hari ini” WAJIB memakai zona aplikasi (situs.timezone): server UTC
     membuat tanggal 1 pukul 00:00–06:59 WIB masih terbaca bulan sebelumnya. */
  const sekarang = waktu.sekarang();
  const hasil = [];
  const periodeDipakai = [];
  const kunci = [];
  const total = { dibuat: 0, dilewati: 0, total_nilai: 0 };
  const idTagihanBaru = [];

  // Metode "satu tanggal": hanya jalan pada/lewat tanggal yang disetel.
  if (s.metode === 'tanggal' && !paksa && sekarang.getDate() < s.tanggal) {
    const pesan = `Metode satu tanggal: dijadwalkan setiap tanggal ${s.tanggal}. Hari ini tanggal ${sekarang.getDate()}, `
      + 'belum dijalankan. Gunakan tombol “Generate sekarang” untuk menjalankan manual.';
    return { dibuat: 0, dilewati: 0, periode: [], hasil: [], pesan, dilewatiJadwal: true };
  }

  const target = new Date(sekarang.getFullYear(), sekarang.getMonth(), sekarang.getDate() + s.leadHari);
  const hariTarget = target.getDate();

  for (const tipe of ['prabayar', 'pascabayar']) {
    const periode = periodeUntuk(tipe, sekarang);
    const kk = `${periode}:${tipe}`;
    if (kunci.includes(kk)) continue;
    kunci.push(kk);

    const filter = { billing_tipe: tipe };
    if (s.metode === 'jatuh-tempo') filter.jatuh_tempo_max = hariTarget;

    const out = billing.generateMassal(periode, filter);
    total.dibuat += out.dibuat;
    total.dilewati += out.dilewati;
    total.total_nilai += out.total;
    periodeDipakai.push(periode);
    idTagihanBaru.push(...(out.ids || []));
    out.nomor.slice(0, 50).forEach(n => hasil.push({ nomor: n, tipe, periode }));
  }

  const periodeUnik = [...new Set(periodeDipakai)];
  const pesan = `${total.dibuat} tagihan dibuat, ${total.dilewati} dilewati`
    + ` (periode ${periodeUnik.join(', ') || '-'}${s.metode === 'jatuh-tempo' ? `, jatuh tempo ≤ tanggal ${hariTarget}` : ''})`
    + `${paksa ? ' — dijalankan manual' : ''}.`;
  setSetting('jadwal.generate.terakhir', nowISO());
  setSetting('jadwal.generate.terakhir_hari', tanggalIso(sekarang));
  setSetting('jadwal.generate.terakhir_hasil', pesan);
  // Samakan penanda lama agar halaman Generate Billing tidak menampilkan status beda.
  setSetting('billing.auto_last', periodeUnik[0] || '');
  db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, detail, ip, created_at)
    VALUES (NULL, ?, 'generate tagihan terjadwal', 'tagihan', ?, '', ?)`)
    .run(actor, pesan.slice(0, 900), nowISO());
  if (total.dibuat) {
    db.prepare(`INSERT INTO notifikasi (user_id, judul, isi, jenis, link, created_at) VALUES (NULL, ?, ?, 'tagihan', ?, ?)`)
      .run('Generate tagihan terjadwal', pesan, `/admin/tagihan?periode=${periodeUnik[0] || ''}`, nowISO());
  }

  // Notifikasi WhatsApp "Buat Tagihan" untuk invoice yang baru dibuat penjadwal.
  let waTerkirim = 0;
  try {
    const notif = require('./notif');
    if (notif.aktif('tagihan_baru')) {
      for (const id of idTagihanBaru.slice(0, 100)) {
        const out = await notif.eventTagihanBaru(id);
        if (out && out.ok) waTerkirim++;
      }
    }
  } catch (err) {
    util.logIntegrasi('notifikasi', 'auto tagihan_baru', 'gagal', err.message, 'jadwal', 0);
  }

  return {
    ...total, periode: periodeUnik, hasil, pesan,
    wa_terkirim: waTerkirim, paksa: !!paksa
  };
}

/**
 * Dipanggil penjadwal tiap 10 menit.
 *  • metode "satu tanggal"  → sekali per bulan (setelah tanggal yang disetel)
 *  • metode "jatuh tempo"   → sekali per hari (mengejar tanggal yang terlewat
 *    karena server sempat mati; tagihan yang sudah ada otomatis dilewati)
 */
function tickGenerate() {
  const s = setelanGenerate();
  if (!s.aktif) return null;
  // Jam & tanggal dinding zona aplikasi (server UTC → selisih 7 jam untuk WIB).
  const sekarang = waktu.sekarang();
  const hariIni = tanggalIso(sekarang);

  if (s.metode === 'tanggal') {
    if (sekarang.getDate() < s.tanggal) return null;
    if (s.terakhir) {
      // Bandingkan pada zona aplikasi, bukan zona server.
      const lalu = waktu.bagian(s.terakhir);
      if (lalu.tahun === sekarang.getFullYear() && lalu.bulan === sekarang.getMonth() + 1) {
        return null; // sudah dijalankan bulan ini
      }
    }
  } else if (s.terakhirHari === hariIni) {
    return null; // sudah dijalankan hari ini
  }
  return jalankanGenerate({ actor: 'penjadwal' });
}

/**
 * Pengingat & info jatuh tempo otomatis.
 *   • `wa.otomatis.pengingat` → H-N sebelum jatuh tempo (wa.pengingat_hari)
 *   • `wa.otomatis.jatuh_tempo` → pada hari jatuh tempo
 * Masing-masing memakai template `pengingat` dan `jatuh_tempo`, dan hanya
 * dikirim sekali per tagihan (dijaga kolom kode+ref di antrian).
 */
/**
 * Tanggal **lokal** sebagai 'YYYY-MM-DD'.
 *
 * Jangan memakai `toISOString()` di sini: pada WIB (UTC+7) antara pukul 00:00–06:59
 * tanggal UTC masih “kemarin”, sehingga pengingat H-N menargetkan hari yang salah,
 * pemeriksaan “jatuh tempo hari ini” tidak pernah cocok, dan ucapan ulang tahun
 * terlewat. Server memakai tanggal lokal di seluruh aplikasi (lihat `isolir.ymd`).
 */
function tglLokal(d) {
  // Jam dinding zona aplikasi (bukan UTC server) — lihat src/lib/waktu.js.
  return d ? waktu.bagian(d).ymd : waktu.hariIni();
}

async function kirimPengingat() {
  const notif = require('./notif');
  const hasil = { pengingat: 0, jatuhTempo: 0, ulangTahun: 0, pesan: [] };
  const hari = Math.max(0, parseInt(getSetting('wa.pengingat_hari', '3'), 10) || 0);

  if (notif.aktif('pengingat')) {
    const tgl = waktu.tambahHari(waktu.hariIni(), hari);
    const rows = db.prepare(`SELECT * FROM tagihan WHERE status IN ('belum','sebagian') AND jatuh_tempo = ?`).all(tgl);
    for (const t of rows) {
      const out = await notif.eventTagihanPengingat(t, 'pengingat', { keGrup: true });
      if (out && out.ok) hasil.pengingat++;
    }
  }
  if (notif.aktif('jatuh_tempo')) {
    const tgl = tglLokal();
    const rows = db.prepare(`SELECT * FROM tagihan WHERE status IN ('belum','sebagian') AND jatuh_tempo = ?`).all(tgl);
    for (const t of rows) {
      const out = await notif.eventTagihanPengingat(t, 'jatuh_tempo', { keGrup: true });
      if (out && out.ok) hasil.jatuhTempo++;
    }
  }
  if (notif.aktif('ulang_tahun')) {
    const bulanHari = tglLokal().slice(5, 10);
    const rows = db.prepare("SELECT * FROM pelanggan WHERE substr(tanggal_lahir, 6, 5) = ? AND aktif = 1").all(bulanHari);
    for (const p of rows) {
      const out = await notif.eventUlangTahun(p);
      if (out && out.ok) hasil.ulangTahun++;
    }
  }
  if (hasil.pengingat || hasil.jatuhTempo || hasil.ulangTahun) {
    setSetting('jadwal.pengingat.terakhir', nowISO());
    hasil.pesan.push(`${hasil.pengingat} pengingat, ${hasil.jatuhTempo} jatuh tempo, ${hasil.ulangTahun} ulang tahun.`);
  }
  return hasil;
}

/** Ringkasan lengkap untuk halaman Jadwal Billing. */
function ringkas() {
  const s = setelanGenerate();
  const pesan = pesanJadwal.ringkas();
  const kini = waktu.sekarang();
  const perJam = waktu.infoJadwal();
  const p = rencana(kini);
  return {
    generate: {
      ...s,
      labelPeriodePrabayar: PERIODE[s.periodePrabayar],
      labelPeriodePascabayar: PERIODE[s.periodePascabayar],
      labelMetode: METODE[s.metode],
      periodeSekarang: { prabayar: periodeUntuk('prabayar', kini), pascabayar: periodeUntuk('pascabayar', kini) },
      hariIni: p.sekarang,
      hariTarget: p.hariTarget,
      rencana: p.baris,
      akanDibuat: p.baris.reduce((n, b) => n + b.akan_dibuat, 0),
      layananTotal: p.baris.reduce((n, b) => n + b.layanan, 0),
      bolehJalanOtomatis: s.metode === 'tanggal' ? kini.getDate() >= s.tanggal : true
    },
    jam: perJam,
    pesan,
    pengingat: {
      terakhir: getSetting('jadwal.pengingat.terakhir', ''),
      hari: getSetting('wa.pengingat_hari', '3')
    }
  };
}

module.exports = {
  PERIODE, METODE, periodeUntuk, setelanGenerate, simpanSetelanGenerate, tanggalIso,
  rencana, jalankanGenerate, tickGenerate, kirimPengingat, ringkas
};

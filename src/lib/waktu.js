'use strict';

/**
 * **Jam aplikasi** — satu sumber waktu untuk SEMUA penjadwalan.
 *
 * Masalah nyata: server ini berjalan pada zona **UTC**, sedangkan aplikasi
 * dipakai pada `situs.timezone` (default **Asia/Jakarta**, UTC+7). Kode lama
 * memakai `new Date().getHours()` / `.getDate()` (= jam server/UTC), sehingga:
 *   • “jam kirim 08:00–21:00” dievaluasi pada UTC → pesan tertahan/terkirim
 *     pada jam yang salah (selisih 7 jam, jadi terasa “jadwal tidak akurat”);
 *   • tanggal 1 pukul 00:00–06:59 WIB masih terbaca bulan sebelumnya (UTC),
 *     sehingga generate tagihan/pengingat H-N memakai tanggal yang salah;
 *   • pengingat “jatuh tempo hari ini” & ucapan ulang tahun bisa terlewat.
 *
 * Modul ini mengembalikan **jam dinding pada zona aplikasi** sehingga semua
 * penjadwal memakai jam yang sama dengan yang dilihat admin di topbar
 * (`data-clock` memakai zona yang sama).
 *
 * Catatan: nilai yang DISIMPAN tetap UTC (`nowISO()`), jadi `new Date(iso)`
 * tetap benar. Yang perlu memakai modul ini adalah keputusan berbasis
 * tanggal/jam dinding (jam kirim, tanggal jadwal, H-N pengingat, dsb.).
 */

function koneksi(database) {
  return database || require('../db').db;
}

const CADANGAN = 'Asia/Jakarta';

/** Zona waktu aplikasi dari setting `situs.timezone` (divalidasi). */
function zona(database) {
  let nilai = '';
  try {
    const db = koneksi(database);
    const row = db.prepare("SELECT value FROM settings WHERE key = 'situs.timezone'").get();
    nilai = row && row.value ? String(row.value).trim() : '';
  } catch (e) { nilai = ''; }
  if (!nilai) return CADANGAN;
  try {
    // Memastikan zona dikenal Intl; kalau tidak, jatuh ke cadangan.
    new Intl.DateTimeFormat('en-CA', { timeZone: nilai }).format(new Date());
    return nilai;
  } catch (e) {
    return CADANGAN;
  }
}

/**
 * Bagian tanggal/jam pada zona aplikasi.
 * @returns {{tahun:number, bulan:number, tanggal:number, jam:number, menit:number, detik:number,
 *            ymd:string, ym:string, jamTeks:string, menitHari:number, zona:string}}
 */
function bagian(waktu = new Date(), zonaOpsi) {
  const d = waktu == null ? new Date() : (waktu instanceof Date ? waktu : new Date(waktu));
  const aman = Number.isNaN(d.getTime()) ? new Date() : d;
  const tz = zonaOpsi || zona();
  // 'en-CA' menghasilkan format YYYY-MM-DD yang mudah diurai.
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
  const o = {};
  for (const p of fmt.formatToParts(aman)) o[p.type] = p.value;
  const tahun = Number(o.year);
  const bulan = Number(o.month);
  const tanggal = Number(o.day);
  // Intl bisa mengembalikan "24" untuk tengah malam pada beberapa runtime.
  const jam = Number(o.hour) % 24;
  const menit = Number(o.minute);
  const detik = Number(o.second) || 0;
  const dua = (n) => String(n).padStart(2, '0');
  return {
    tahun, bulan, tanggal, jam, menit, detik,
    ymd: `${tahun}-${dua(bulan)}-${dua(tanggal)}`,
    ym: `${tahun}-${dua(bulan)}`,
    jamTeks: `${dua(jam)}:${dua(menit)}`,
    menitHari: jam * 60 + menit,
    detikHari: jam * 3600 + menit * 60 + detik,
    zona: tz
  };
}

/** Jam dinding aplikasi sebagai objek Date “digeser” (getter lokal = jam aplikasi). */
function sekarang(zonaOpsi) {
  const b = bagian(new Date(), zonaOpsi);
  return new Date(b.tahun, b.bulan - 1, b.tanggal, b.jam, b.menit, b.detik, 0);
}

/** Tanggal hari ini (YYYY-MM-DD) pada zona aplikasi. */
function hariIni(zonaOpsi) { return bagian(new Date(), zonaOpsi).ymd; }

/** Periode bulan berjalan (YYYY-MM) pada zona aplikasi. */
function periodeSekarang(zonaOpsi) { return bagian(new Date(), zonaOpsi).ym; }

/** Menit sejak tengah malam pada zona aplikasi (untuk jendela jam kirim). */
function menitSekarang(zonaOpsi) { return bagian(new Date(), zonaOpsi).menitHari; }

/** Jam WIB/WITA/WIT untuk label (mis. “WIB”). */
function labelZona(zonaOpsi) {
  const tz = zonaOpsi || zona();
  if (tz === 'Asia/Jakarta') return 'WIB';
  if (tz === 'Asia/Makassar') return 'WITA';
  if (tz === 'Asia/Jayapura') return 'WIT';
  return tz;
}

/** Teks lengkap untuk ditampilkan: “Sen, 01 Des 2026 18:05 WIB”. */
function teksLengkap(waktu = new Date(), zonaOpsi) {
  const tz = zonaOpsi || zona();
  const d = waktu == null ? new Date() : (waktu instanceof Date ? waktu : new Date(waktu));
  if (Number.isNaN(d.getTime())) return '-';
  const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const HARI = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  const bagianHari = new Intl.DateTimeFormat('en-CA', { timeZone: tz, weekday: 'short' }).format(d);
  const peta = { Sun: 'Min', Mon: 'Sen', Tue: 'Sel', Wed: 'Rab', Thu: 'Kam', Fri: 'Jum', Sat: 'Sab' };
  const b = bagian(d, tz);
  const hari = peta[bagianHari] || HARI[new Date(b.tahun, b.bulan - 1, b.tanggal).getDay()] || '';
  return `${hari}, ${String(b.tanggal).padStart(2, '0')} ${BULAN[b.bulan - 1]} ${b.tahun} ${b.jamTeks} ${labelZona(tz)}`;
}

/** Tanggal panjang zona aplikasi: “2 Desember 2026”. */
function tanggalPanjang(waktuOpsi, zonaOpsi) {
  const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
    'September', 'Oktober', 'November', 'Desember'];
  const b = bagian(waktuOpsi || new Date(), zonaOpsi);
  return `${b.tanggal} ${BULAN[b.bulan - 1]} ${b.tahun}`;
}

/** Selisih menit antara waktu ISO tersimpan dan sekarang (boleh negatif). */
function menitSejak(iso, zonaOpsi) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return (Date.now() - t) / 60000;
}

/** Selisih hari kalender (a - b) memakai tanggal pada zona aplikasi. */
function selisihHari(tanggalA, tanggalB = hariIni(), zonaOpsi) {
  const ke = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
    return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  };
  const a = ke(tanggalA);
  const b = ke(tanggalB);
  if (a == null || b == null) return null;
  return Math.round((a - b) / 86400000);
}

/** Tambah/kurangi hari pada tanggal 'YYYY-MM-DD' (tanpa pengaruh zona). */
function tambahHari(tanggal, hari) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(tanggal || ''));
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(hari || 0)));
  const dua = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${dua(d.getUTCMonth() + 1)}-${dua(d.getUTCDate())}`;
}

/** Ringkasan jam aplikasi vs jam server (dipakai halaman Jadwal Billing). */
function infoJadwal(zonaOpsi) {
  const tz = zonaOpsi || zona();
  const b = bagian(new Date(), tz);
  const offsetMenit = (() => {
    /* Offset zona terhadap UTC dalam menit. Selisih jam dinding WAJIB dibulatkan
       ke rentang −12:00…+14:00; tanpa pembulatan, saat WIB (+07:00) sudah
       melewati tengah malam sementara UTC belum, selisihnya terbaca −17:00. */
    const serverMenit = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
    let d = b.menitHari - serverMenit;
    while (d > 720) d -= 1440;
    while (d < -720) d += 1440;
    return d;
  })();
  return {
    zona: tz,
    label: labelZona(tz),
    waktu: teksLengkap(new Date(), tz),
    hariIni: b.ymd,
    jam: b.jamTeks,
    menitHari: b.menitHari,
    offsetMenit,
    offsetTeks: `${offsetMenit >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(offsetMenit) / 60)).padStart(2, '0')}:${String(Math.abs(offsetMenit) % 60).padStart(2, '0')}`,
    serverUtc: `${String(new Date().getUTCHours()).padStart(2, '0')}:${String(new Date().getUTCMinutes()).padStart(2, '0')} UTC`
  };
}

module.exports = {
  CADANGAN, zona, bagian, sekarang, hariIni, periodeSekarang, menitSekarang,
  labelZona, teksLengkap, tanggalPanjang, menitSejak, selisihHari, tambahHari, infoJadwal
};

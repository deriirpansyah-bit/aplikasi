'use strict';

/**
 * **Chat AI WhatsApp — otak lokal (tanpa API key).**
 *
 * Permintaan pemilik aplikasi: balasan otomatis yang cerdas, cepat, dan
 * manusiawi untuk pelanggan — tanpa mengirim data pelanggan ke pihak ketiga.
 *
 * Cara kerja (semua di dalam server ini, tidak ada panggilan LLM):
 *   1. **Normalisasi** teks: huruf kecil, buang tanda baca & diakritik, dan
 *      kamus singkatan Indonesia (“sy”→“saya”, “brp”→“berapa”, “blm”→“belum”).
 *   2. **Deteksi niat** (intent) dengan pencocokan kata kunci berbobot +
 *      toleransi salah ketik (jarak Levenshtein ≤1 untuk kata ≥5 huruf).
 *   3. **Ekstraksi entitas**: nomor layanan (ckn00002), nomor pelanggan, nomor
 *      HP, nomor invoice, periode, nominal.
 *   4. **Jawaban diambil dari data billing NYATA** (`pelanggan`, `layanan`,
 *      `tagihan`, `paket`, `rekening_bank`, `metode_pembayaran`, `tiket`).
 *      Tidak ada angka karangan: bila data belum ada, mesin bertanya balik.
 *   5. **Percakapan berlanjut** (multi-turn): pertanyaan “tagihan” tanpa nomor
 *      layanan disimpan sebagai `wa_chat.menunggu`, lalu jawaban pelanggan
 *      berikutnya (mis. `ckn00002`) dipakai untuk melanjutkan jawaban itu.
 *   6. **FAQ otomatis** (`wa_faq`) dipakai bila tidak ada intent billing yang
 *      cocok; pertanyaan yang tetap tidak dikenali dicatat sebagai
 *      “belum terjawab” untuk halaman **Analitik & Optimalisasi**.
 *
 * Prinsip kejujuran (jangan diubah):
 *   • Tidak pernah mengaku “sudah dibayar”/“sudah diperbaiki” tanpa data.
 *   • Bila gateway WhatsApp gagal, pesan balasan ditandai `gagal` + alasannya.
 *   • Bila pelanggan minta manusia / bertanya bertubi-tubi tak dikenali,
 *     percakapan dialihkan (`status='manusia'`) — bukan dipaksa dijawab AI.
 */

const { db, getSetting, setSetting, nowISO } = require('../db');
const waktu = require('./waktu');
const util = require('./util');

/* ============================================================ normalisasi */

/** Kamus singkatan & salah tulis umum pada chat pelanggan. */
const SLANG = {
  sy: 'saya', sya: 'saya', saia: 'saya', aku: 'saya', gw: 'saya', gue: 'saya', q: 'saya',
  gmn: 'bagaimana', gmna: 'bagaimana', gimana: 'bagaimana', bgmn: 'bagaimana', gni: 'begini',
  brp: 'berapa', brapa: 'berapa', berapakah: 'berapa', bnr: 'benar', yg: 'yang', dgn: 'dengan',
  blm: 'belum', blom: 'belum', blum: 'belum', udh: 'sudah', udah: 'sudah', sdah: 'sudah', dh: 'sudah',
  tdk: 'tidak', gak: 'tidak', ga: 'tidak', gk: 'tidak', engga: 'tidak', enggak: 'tidak', kagak: 'tidak',
  tgl: 'tanggal', tgal: 'tanggal', jt: 'jatuh tempo', jth: 'jatuh tempo', tempo: 'jatuh tempo',
  no: 'nomor', nmr: 'nomor', nomer: 'nomor', nope: 'nomor', nopel: 'nomor', nort: 'nomor',
  hp: 'telepon', tlpn: 'telepon', telp: 'telepon', tlp: 'telepon',
  wa: 'whatsapp', ig: 'instagram', gopay: 'gopay', ovo: 'ovo', dana: 'dana',
  tagihn: 'tagihan', tagiha: 'tagihan', taghan: 'tagihan', tgihan: 'tagihan',
  bayr: 'bayar', byr: 'bayar', pembayarn: 'pembayaran', pembayran: 'pembayaran',
  internetnya: 'internet', wifinya: 'wifi', routernya: 'router',
  lemot: 'lambat', lelet: 'lambat', kenceng: 'cepat', ngebut: 'cepat',
  mati: 'mati', matek: 'mati', mutus: 'putus', putus: 'putus',
  ganti: 'ganti', nambah: 'tambah', naik: 'upgrade', upgarde: 'upgrade',
  langganan: 'langganan', langganannya: 'langganan', berlanggan: 'langganan',
  berhenti: 'berhenti', brenti: 'berhenti', stop: 'berhenti', cabut: 'berhenti',
  pasang: 'pasang', psang: 'pasang', instalasi: 'pasang', pemasangan: 'pasang',
  bang: 'kak', bro: 'kak', min: 'kak', sis: 'kak', gan: 'kak',
  mksh: 'terima kasih', makasih: 'terima kasih', trims: 'terima kasih', thx: 'terima kasih',
  sya: 'saya', mohon: 'mohon', tolong: 'tolong', bantu: 'bantu'
};

/** Kata sandi (dibuang sebelum pencocokan supaya tidak mendominasi skor). */
const STOPWORD = new Set(['yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'pada', 'saya', 'aku',
  'kak', 'min', 'nya', 'itu', 'ini', 'apa', 'apakah', 'ada', 'bisa', 'mau', 'ingin', 'mohon',
  'tolong', 'dong', 'ya', 'sih', 'kah', 'deh', 'kok', 'pak', 'bu', 'mas', 'mbak', 'om', 'tante']);

function tanpaDiakritik(teks) {
  return String(teks == null ? '' : teks)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Teks ternormalisasi: huruf kecil, tanpa tanda baca, singkatan dibakukan. */
function normalisasi(teks) {
  const basic = tanpaDiakritik(teks).toLowerCase()
    .replace(/[^a-z0-9@._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return basic.split(' ').map(w => SLANG[w] || w).join(' ').replace(/\s+/g, ' ').trim();
}

/** Token bermakna (tanpa kata umum). */
function token(teks) {
  return normalisasi(teks).split(' ').filter(w => w && !STOPWORD.has(w));
}

/** Jarak Levenshtein terbatas (untuk toleransi salah ketik). */
function jarak(a, b) {
  const s = String(a || ''); const t = String(b || '');
  if (Math.abs(s.length - t.length) > 2) return 99;
  const dp = Array.from({ length: s.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
  }
  return dp[s.length][t.length];
}

/** Apakah token `kata` muncul di `daftar` (persis atau beda 1 huruf). */
function cocokKata(daftar, kata) {
  const k = String(kata || '');
  if (!k) return false;
  if (daftar.includes(k)) return true;
  if (k.length < 5) return false;
  return daftar.some(w => w.length >= 5 && jarak(w, k) <= 1);
}

/* ================================================================ niat */

/**
 * Daftar niat. `kata` boleh berupa frasa (dicocokkan sebagai substring) atau
 * satu kata (dicocokkan per token, tahan salah ketik). `bobot` menentukan
 * seberapa kuat niat itu ketika kata kuncinya muncul.
 */
const NIAT = [
  { kode: 'salam', label: 'Sapaan', bobot: 3, kata: ['halo', 'hai', 'hallo', 'hi', 'pagi', 'siang', 'sore', 'malam', 'assalamualaikum', 'permisi', 'selamat pagi', 'selamat siang', 'selamat malam'] },
  { kode: 'menu', label: 'Minta menu / bantuan', bobot: 4, kata: ['menu', 'bantuan', 'help', 'pilihan', 'info', 'informasi', 'bisa apa', 'fitur'] },
  { kode: 'tagihan', label: 'Cek tagihan', bobot: 5, inti: ['tagihan', 'tunggakan', 'invoice', 'jatuh tempo'], kata: ['tagihan', 'tagih', 'invoice', 'tunggakan', 'nunggak', 'belum bayar', 'belum dibayar', 'utang', 'hutang', 'jatuh tempo', 'total', 'nominal', 'kode unik', 'berapa', 'sisa', 'kurang', 'tertunggak', 'tunggak', 'bayar berapa'] },
  { kode: 'cara_bayar', label: 'Cara / metode pembayaran', bobot: 5, kata: ['cara bayar', 'cara pembayaran', 'bagaimana bayar', 'rekening', 'transfer', 'qris', 'virtual account', 'va', 'indomaret', 'alfamart', 'atm', 'm banking', 'mbanking', 'link pembayaran', 'link bayar', 'norek', 'nomor rekening', 'metode bayar', 'pembayaran'] },
  { kode: 'status_layanan', label: 'Status layanan', bobot: 4, kata: ['status', 'aktif', 'aktifkah', 'status layanan', 'status langganan', 'layanan saya', 'paket saya', 'langganan saya', 'masih aktif', 'kapan aktif'] },
  { kode: 'paket', label: 'Paket & harga', bobot: 4, kata: ['paket', 'tarif', 'harga', 'kecepatan', 'mbps', 'upgrade', 'ganti paket', 'naik paket', 'daftar harga', 'speed', 'bandwidth'] },
  { kode: 'gangguan', label: 'Gangguan koneksi', bobot: 5, inti: ['gangguan', 'mati', 'offline', 'putus'], kata: ['gangguan', 'mati', 'lambat', 'lelet', 'putus', 'tidak bisa konek', 'tidak bisa connect', 'error', 'los', 'merah', 'offline', 'tidak ada internet', 'wifi mati', 'internet mati', 'koneksi hilang', 'kabel', 'router rusak', 'tidak ada sinyal', 'no internet', 'lemot', 'putus nyambung', 'disconnect'] },
  { kode: 'isolir', label: 'Isolir / pemutusan', bobot: 5, inti: ['isolir', 'diisolir'], kata: ['isolir', 'diisolir', 'pemutusan', 'diputus', 'nonaktif', 'dihentikan', 'diblokir', 'kenapa putus', 'kenapa mati'] },
  { kode: 'pasang_baru', label: 'Pasang baru', bobot: 5, kata: ['pasang baru', 'pemasangan', 'berlangganan', 'cara daftar', 'mau daftar', 'ingin pasang', 'registrasi', 'pindah alamat', 'tambah layanan', 'pemasangan baru'] },
  { kode: 'berhenti', label: 'Berhenti langganan', bobot: 5, kata: ['berhenti langganan', 'hentikan', 'berhenti', 'stop langganan', 'cabut', 'batal langganan', 'tidak mau lanjut', 'berhenti berlangganan'] },
  { kode: 'tiket', label: 'Status tiket / laporan', bobot: 4, kata: ['tiket', 'laporan', 'lapor', 'nomor tiket', 'status tiket', 'progress', 'teknisi', 'sudah dilaporkan', 'kapan diperbaiki'] },
  { kode: 'akun', label: 'Akun / kata sandi portal', bobot: 4, kata: ['password', 'kata sandi', 'sandi', 'lupa sandi', 'lupa password', 'reset password', 'login', 'tidak bisa login', 'akun', 'otp', 'kode otp', 'username'] },
  { kode: 'jam', label: 'Jam operasional', bobot: 3, kata: ['jam operasional', 'jam kerja', 'jam buka', 'kapan buka', 'buka jam', 'tutup jam', 'sampai jam', 'libur'] },
  { kode: 'alamat', label: 'Alamat kantor', bobot: 3, kata: ['alamat', 'lokasi', 'kantor', 'dimana', 'di mana', 'maps', 'tempat', 'lokasi kantor'] },
  { kode: 'manusia', label: 'Minta bicara dengan petugas', bobot: 6, kata: ['manusia', 'orang', 'cs', 'admin', 'customer service', 'sambungkan', 'operator', 'petugas', 'bicara dengan', 'telpon saya', 'telepon saya', 'hubungi saya'] },
  { kode: 'terima_kasih', label: 'Ucapan terima kasih', bobot: 3, kata: ['terima kasih', 'makasih', 'thanks', 'thank you', 'sip', 'oke', 'ok', 'baik', 'mantap'] }
];

function labelNiat(kode) {
  const n = NIAT.find(x => x.kode === kode);
  return n ? n.label : (kode || 'Tidak dikenali');
}

/**
 * Deteksi niat + skor keyakinan (0–100) + entitas.
 * @param {string} teks pesan pelanggan
 * @returns {{intent:string, keyakinan:number, entitas:object, skor:object, teks:string}}
 */
function analisa(teks) {
  const asli = String(teks == null ? '' : teks);
  const norm = normalisasi(asli);
  const kata = norm.split(' ').filter(Boolean);
  const skor = {};
  for (const n of NIAT) {
    let s = 0;
    let tepat = 0;
    for (const k of n.kata) {
      if (k.includes(' ')) {
        if (norm.includes(k)) { s += n.bobot * 1.6; tepat++; }
        continue;
      }
      if (cocokKata(kata, k)) { s += n.bobot; tepat++; }
    }
    /* Kata INTI (mis. “tagihan”, “gangguan”) menang atas frasa umum seperti
       “layanan saya” — supaya “tagihan semua layanan saya” dijawab sebagai
       pertanyaan TAGIHAN, bukan status layanan. */
    for (const k of (n.inti || [])) {
      if (cocokKata(kata, k)) s += n.bobot;
    }
    if (tepat) skor[n.kode] = s;
  }
  /* Niat dengan skor tertinggi; seri → yang lebih spesifik (bobot lebih besar). */
  let intent = 'tidak_dikenal';
  let tertinggi = 0;
  for (const n of NIAT) {
    const s = skor[n.kode] || 0;
    if (s > tertinggi || (s === tertinggi && s > 0 && n.bobot > (NIAT.find(x => x.kode === intent) || {}).bobot)) {
      tertinggi = s; intent = n.kode;
    }
  }
  /* Keyakinan: makin banyak kata kunci cocok makin tinggi (maks 100). */
  const pembagi = Math.max(6, Math.min(16, kata.length * 1.6));
  let keyakinan = tertinggi ? Math.round(Math.min(100, (tertinggi / pembagi) * 100)) : 0;
  /* Pertanyaan “berapa” tanpa konteks tagihan tetap dianggap cek tagihan bila
     pelanggan sudah menyebut nomor layanan/invoice — dijaga oleh entitas. */
  const entitas = ekstrakEntitas(asli);
  if (intent === 'tidak_dikenal' && (entitas.layanan || entitas.invoice)) {
    intent = 'tagihan'; keyakinan = 60;
  }
  if ((intent === 'salam' || intent === 'terima_kasih') && (entitas.layanan || entitas.invoice)) {
    intent = 'tagihan'; keyakinan = Math.max(keyakinan, 60);
  }
  return { intent, keyakinan, entitas, skor, teks: norm, asli };
}

/**
 * Ekstraksi entitas dari teks mentah.
 * - `layanan` : kode layanan bergaya `ckn00002`, `lyn00001`, `abc0001`
 * - `pelanggan`: kode pelanggan numerik (4–10 digit, bukan nomor HP)
 * - `telepon` : 08xx / 62xx
 * - `invoice` : INV/2026/000012 atau kata “invoice” + nomor
 */
function ekstrakEntitas(teks) {
  const t = String(teks == null ? '' : teks);
  const out = { layanan: '', pelanggan: '', telepon: '', invoice: '', periode: '', nominal: 0 };
  const kode = /\b([a-z]{2,5}\s?-?\s?\d{3,8})\b/i.exec(t.replace(/\s+/g, ' '));
  if (kode) out.layanan = kode[1].replace(/[\s-]/g, '').toLowerCase();
  const inv = /(INV[\s/-]*\d{4}[\s/-]*\d{1,6})/i.exec(t);
  if (inv) out.invoice = inv[1].replace(/\s+/g, '').replace(/-/g, '/').toUpperCase();
  const hp = /(\+?62|0)8\d{7,12}/.exec(t.replace(/[\s.-]/g, ''));
  if (hp) out.telepon = hp[0];
  if (!out.layanan) {
    const digit = /\b(\d{4,10})\b/.exec(t);
    if (digit && !out.telepon) out.pelanggan = digit[1];
  }
  const bulan = ['januari', 'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus',
    'september', 'oktober', 'november', 'desember'];
  const norm = normalisasi(t);
  for (let i = 0; i < bulan.length; i++) {
    if (norm.includes(bulan[i])) {
      const th = /(20\d{2})/.exec(norm);
      out.periode = `${th ? th[1] : waktu.bagian().tahun}-${String(i + 1).padStart(2, '0')}`;
      break;
    }
  }
  const nominal = /(\d{1,3}(?:[.,]\d{3})+|\d{4,9})\s*(rb|ribu|k)?/.exec(t);
  if (nominal) {
    let n = Number(String(nominal[1]).replace(/[.,]/g, ''));
    if (/rb|ribu|k/i.test(nominal[2] || '')) n *= 1000;
    out.nominal = Number.isFinite(n) ? n : 0;
  }
  return out;
}

/* ============================================== pencarian & data billing */

/** Normalisasi nomor HP ke bentuk 62… (dipakai untuk mencocokkan pengirim). */
function nomorWa(nomor) {
  let n = String(nomor == null ? '' : nomor).replace(/[^\d+]/g, '');
  n = n.replace(/^\+/, '');
  if (/^0/.test(n)) n = '62' + n.slice(1);
  if (/^8/.test(n)) n = '62' + n;
  return n;
}

/**
 * Cari pelanggan berdasarkan entitas pesan atau nomor pengirim.
 * Urutan: kode layanan → kode pelanggan → nomor pelanggan → nomor pengirim.
 * @returns {{pelanggan?:object, layanan?:object, sumber:string}|null}
 */
function cariPelanggan(entitas = {}, nomorPengirim = '') {
  const cari = (sql, ...args) => { try { return db.prepare(sql).get(...args); } catch (e) { return null; } };

  if (entitas.layanan) {
    const lay = cari(`SELECT l.*, p.nama AS pelanggan_nama FROM layanan l
      LEFT JOIN pelanggan p ON p.id = l.pelanggan_id
      WHERE LOWER(REPLACE(l.kode, '-', '')) = ? LIMIT 1`, String(entitas.layanan).replace(/-/g, ''));
    if (lay) return { pelanggan: cari('SELECT * FROM pelanggan WHERE id = ?', lay.pelanggan_id) || {}, layanan: lay, sumber: 'kode layanan' };
  }
  if (entitas.pelanggan) {
    const p = cari('SELECT * FROM pelanggan WHERE kode = ? LIMIT 1', entitas.pelanggan);
    if (p) return { pelanggan: p, layanan: layananUtama(p.id), sumber: 'kode pelanggan' };
  }
  const hp = entitas.telepon || nomorPengirim;
  if (hp) {
    const tujuan = nomorWa(hp);
    const p = cari(`SELECT * FROM pelanggan WHERE REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(telepon,''),' ',''),'-',''),'+',''),'.','') IN (?, ?)
      OR REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(telepon,''),' ',''),'-',''),'+',''),'.','') LIKE ?
      LIMIT 1`, tujuan, hp, `%${String(tujuan).slice(-9)}`);
    if (p) return { pelanggan: p, layanan: layananUtama(p.id), sumber: 'nomor telepon' };
  }
  return null;
}

function layananUtama(pelangganId) {
  return db.prepare(`SELECT l.*, pk.nama AS paket_nama, pk.harga AS paket_harga,
      a.nama AS area_nama
    FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id LEFT JOIN area a ON a.id = l.area_id
    WHERE l.pelanggan_id = ? ORDER BY CASE l.status WHEN 'aktif' THEN 0 WHEN 'isolir' THEN 1 ELSE 2 END, l.id
    LIMIT 1`).get(pelangganId);
}

function layananSemua(pelangganId) {
  return db.prepare(`SELECT l.*, pk.nama AS paket_nama, pk.harga AS paket_harga
    FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE l.pelanggan_id = ? ORDER BY l.id`).all(pelangganId);
}

/** Tagihan belum lunas (belum/sebagian) sebuah layanan, urut jatuh tempo. */
function tagihanTerbuka(layananId) {
  return db.prepare(`SELECT * FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')
    ORDER BY jatuh_tempo, periode`).all(layananId);
}

function sisaTagihan(t) {
  return Math.max(0, (Number(t.total) || 0) - (Number(t.dibayar) || 0));
}

function rupiah(n) { return `Rp ${Number(n || 0).toLocaleString('id-ID')}`; }

function tanggalId(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  if (!m) return String(ymd || '');
  const bulan = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
    'September', 'Oktober', 'November', 'Desember'];
  return `${Number(m[3])} ${bulan[Number(m[2]) - 1]} ${m[1]}`;
}

function labelPeriode(periode) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  if (!m) return String(periode || '');
  const bulan = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
    'September', 'Oktober', 'November', 'Desember'];
  return `${bulan[Number(m[2]) - 1]} ${m[1]}`;
}

/** Basis URL publik aplikasi (dipakai link invoice/portal pada balasan). */
function webBase() {
  const s = String(getSetting('situs.website', '') || '').replace(/\/+$/, '');
  if (s) return s;
  try {
    const n = require('./notif');
    return n.webBase ? String(n.webBase() || '').replace(/\/+$/, '') : '';
  } catch (e) { return ''; }
}

function linkInvoice(nomor) {
  const base = webBase();
  if (!base || !nomor) return '';
  return `${base}/invoice/${encodeURIComponent(nomor)}`;
}

/** Tanggal isolir satu tagihan memakai aturan yang sama dengan penjadwal. */
function tanggalIsolir(t, layanan) {
  if (!t || !t.jatuh_tempo) return '';
  if (Number(layanan && layanan.auto_isolir) !== 1) return '';
  try {
    return require('./isolir').tanggalIsolirLayanan({ ...layanan, ...t }, t.jatuh_tempo);
  } catch (e) { return ''; }
}

/* ================================================================== FAQ */

/** Skor kemiripan teks pelanggan dengan pertanyaan/kata kunci FAQ. */
function skorFaq(teks, faq) {
  const t = token(teks);
  if (!t.length) return 0;
  const acuan = new Set([...token(faq.pertanyaan || ''), ...token(faq.kata_kunci || '')]);
  if (!acuan.size) return 0;
  let hit = 0;
  for (const w of t) if (cocokKata([...acuan], w)) hit++;
  /* Dua arah: kata pelanggan yang dikenali + cakupan kata kunci. */
  const cakupan = hit / t.length;
  const ketemu = hit / Math.min(acuan.size, 8);
  return Math.round(Math.min(100, (cakupan * 60 + ketemu * 40)));
}

/**
 * Cari FAQ paling cocok (aktif). Mengembalikan null bila skor di bawah ambang.
 * @param {string} teks
 * @param {number} [ambang]
 */
function cocokFaq(teks, ambang = 55) {
  let terbaik = null;
  let skorTerbaik = 0;
  for (const f of db.prepare('SELECT * FROM wa_faq WHERE aktif = 1 ORDER BY urutan, id').all()) {
    const s = skorFaq(teks, f);
    if (s > skorTerbaik) { skorTerbaik = s; terbaik = f; }
  }
  if (!terbaik || skorTerbaik < ambang) return null;
  return { faq: terbaik, skor: skorTerbaik };
}

/* ======================================================== penyusun jawaban */

function namaAsisten() {
  return String(getSetting('chat_ai.nama_asisten', 'CS') || 'CS').trim() || 'CS';
}

function perusahaan() {
  return String(getSetting('situs.nama', 'BillingNet') || 'BillingNet');
}

/** Ganti variabel sederhana pada teks jawaban (nama, asisten, perusahaan). */
function isiVariabel(teks, konteks = {}) {
  const nilai = {
    nama: konteks.nama || 'Pelanggan',
    asisten: namaAsisten(),
    perusahaan: perusahaan(),
    jam: `${getSetting('chat_ai.jam_mulai', '07:00')}–${getSetting('chat_ai.jam_selesai', '22:00')}`,
    telepon: getSetting('situs.telepon', ''),
    website: webBase()
  };
  return String(teks || '').replace(/\{(\w+)\}/g, (m, k) => (nilai[k] == null ? m : String(nilai[k])));
}

function daftarPaket(limit = 5) {
  return db.prepare('SELECT nama, harga FROM paket ORDER BY harga LIMIT ?').all(limit);
}

function rekeningAktif() {
  try {
    return db.prepare("SELECT * FROM rekening_bank WHERE COALESCE(aktif, 1) = 1 ORDER BY id LIMIT 5").all();
  } catch (e) { return []; }
}

function metodeBayar() {
  try { return db.prepare('SELECT nama FROM metode_pembayaran ORDER BY id LIMIT 8').all(); } catch (e) { return []; }
}

/** Menu bantuan singkat (dipakai untuk niat `menu` & fallback). */
function teksMenu() {
  return [
    'Berikut yang bisa saya bantu:',
    '1. Ketik *TAGIHAN* — cek tagihan (boleh langsung sebut nomor layanan, mis. ckn00002)',
    '2. Ketik *STATUS* — status layanan & paket Anda',
    '3. Ketik *BAYAR* — cara & kanal pembayaran',
    '4. Ketik *GANGGUAN* — buat laporan gangguan',
    '5. Ketik *PAKET* — daftar paket & harga',
    '6. Ketik *PASANG* — cara pasang baru',
    '7. Ketik *CS* — bicara dengan petugas'
  ].join('\n');
}

/**
 * Susun jawaban satu niat berdasarkan data nyata.
 * @returns {{teks:string, menunggu?:string, eskalasi?:boolean, tiketId?:number}}
 */
function jawab(niat, konteks = {}) {
  const c = konteks.cocok || null;
  const p = c ? (c.pelanggan || {}) : {};
  const l = c ? (c.layanan || {}) : {};
  const nama = p.nama || konteks.nama || 'Kak';
  const salam = `Halo ${nama} 👋`;
  const statusLabel = { aktif: 'AKTIF', isolir: 'DIISOLIR', berhenti: 'BERHENTI', nonaktif: 'NONAKTIF', pending: 'MENUNGGU PEMASANGAN' };

  switch (niat) {
    /* ------------------------------------------------------------ tagihan */
    case 'tagihan': {
      if (!c) {
        return {
          teks: `${salam}\n\nUntuk mengecek tagihan, boleh sebutkan *nomor layanan* Anda?\nContoh: *ckn00002*.\n\nBila lupa, kirim nomor HP yang terdaftar di layanan kami.`,
          menunggu: 'tagihan'
        };
      }
      /* Pelanggan dengan LEBIH DARI SATU layanan: rincikan per layanan supaya
         tidak ada tagihan yang terlewat (jawaban hanya dari data nyata). */
      const semuaLayanan = layananSemua(p.id);
      if (semuaLayanan.length > 1) {
        const bagian = semuaLayanan.map((la) => {
          const tk = tagihanTerbuka(la.id);
          if (!tk.length) return `• *${la.kode}* — tidak ada tunggakan ✅`;
          const totalL = tk.reduce((x, t) => x + sisaTagihan(t), 0);
          return `• *${la.kode}* (${la.paket_nama || '-'}) — ${rupiah(totalL)} (${tk.length} tagihan)\n`
            + tk.slice(0, 3).map(t => `   - ${labelPeriode(t.periode)}: ${rupiah(sisaTagihan(t))}, jatuh tempo ${tanggalId(t.jatuh_tempo)}`).join('\n');
        }).join('\n\n');
        const totalSemua = semuaLayanan.reduce((x, la) => x + tagihanTerbuka(la.id).reduce((y, t) => y + sisaTagihan(t), 0), 0);
        return {
          teks: `${salam}\n\nTagihan semua layanan Anda (${p.nama || '-'}):\n\n${bagian}\n\n`
            + `*Total tunggakan: ${rupiah(totalSemua)}*\n\n`
            + `Sebutkan nomor layanan tertentu (mis. *${semuaLayanan[0].kode}*) bila ingin rincian lengkap & link pembayaran.`
        };
      }
      const daftar = tagihanTerbuka(l.id);
      if (!daftar.length) {
        const lunasTerakhir = db.prepare(`SELECT * FROM tagihan WHERE layanan_id = ? AND status = 'lunas'
          ORDER BY paid_at DESC, id DESC LIMIT 1`).get(l.id);
        return {
          teks: `${salam}\n\nKabar baik: layanan *${l.kode}* tidak memiliki tagihan belum lunas. ✅\n`
            + (lunasTerakhir ? `Pembayaran terakhir: ${labelPeriode(lunasTerakhir.periode)} — ${rupiah(lunasTerakhir.total)} (LUNAS).\n` : '')
            + `\nStatus layanan: *${statusLabel[l.status] || l.status || '-'}* · Paket ${l.paket_nama || '-'}.`
        };
      }
      const total = daftar.reduce((s, t) => s + sisaTagihan(t), 0);
      const baris = daftar.slice(0, 5).map((t) => {
        const iso = tanggalIsolir(t, l);
        return `• ${labelPeriode(t.periode)} — ${rupiah(sisaTagihan(t))}`
          + `\n  Invoice: ${t.nomor}`
          + `\n  Jatuh tempo: ${tanggalId(t.jatuh_tempo)}`
          + (iso ? `\n  Isolir: ${tanggalId(iso)}` : '');
      }).join('\n\n');
      const link = linkInvoice(daftar[0].nomor);
      return {
        teks: `${salam}\n\nTagihan layanan *${l.kode}* (${p.nama || '-'}) yang belum lunas:\n\n${baris}\n\n`
          + `*Total tunggakan: ${rupiah(total)}* (${daftar.length} tagihan)\n`
          + (link ? `\nBayar / lihat invoice: ${link}\n` : '')
          + `\nMohon transfer *tepat sesuai nominal* agar pembayaran otomatis tercocokkan. Terima kasih 🙏`
      };
    }

    /* -------------------------------------------------------- cara bayar */
    case 'cara_bayar': {
      const rek = rekeningAktif();
      const metode = metodeBayar();
      const bagianRek = rek.length
        ? 'Transfer bank:\n' + rek.map(r => `• ${r.nama_bank || r.bank || r.nama || 'Bank'} ${r.nomor || r.nomor_rekening || ''}${r.atas_nama ? ` a.n. ${r.atas_nama}` : ''}`).join('\n')
        : '';
      const bagianMetode = metode.length ? `\n\nKanal lain: ${metode.map(m => m.nama).join(', ')}.` : '';
      const tagihan = c ? tagihanTerbuka(l.id) : [];
      const link = tagihan.length ? linkInvoice(tagihan[0].nomor) : '';
      return {
        teks: `${salam}\n\nCara membayar tagihan ${perusahaan()}:\n\n`
          + (bagianRek ? `${bagianRek}\n\n` : '')
          + 'Sebutkan *nomor layanan* (contoh: ckn00002) atau *nomor invoice* agar pembayaran mudah dicocokkan.'
          + bagianMetode
          + (link ? `\n\nBayar online: ${link}` : '')
          + (tagihan.length ? `\n\nTotal tagihan Anda saat ini: *${rupiah(tagihan.reduce((s, t) => s + sisaTagihan(t), 0))}*.` : '')
          + `\n\nSetelah transfer, kirim foto bukti ke nomor ini ya. Terima kasih 🙏`
      };
    }

    /* ----------------------------------------------------- status layanan */
    case 'status_layanan': {
      if (!c) {
        return {
          teks: `${salam}\n\nBoleh sebutkan *nomor layanan* Anda (contoh: ckn00002) supaya saya bisa cek status layanan & paketnya?`,
          menunggu: 'status_layanan'
        };
      }
      const semua = layananSemua(p.id);
      const tertunggak = semua.reduce((s, la) => s + tagihanTerbuka(la.id).reduce((x, t) => x + sisaTagihan(t), 0), 0);
      const daftar = semua.map((la) => {
        const tk = tagihanTerbuka(la.id);
        const iso = tk.length ? tanggalIsolir(tk[0], la) : '';
        return `• *${la.kode}* — ${statusLabel[la.status] || la.status || '-'}`
          + `\n  Paket: ${la.paket_nama || '-'} · ${rupiah(la.tarif)}/bulan`
          + `\n  User PPPoE: ${la.pppoe_user || '-'}`
          + `\n  Jatuh tempo: tanggal ${la.jatuh_tempo || '-'}`
          + (iso ? `\n  Isolir berikutnya: ${tanggalId(iso)}` : '')
          + (la.koneksi_status ? `\n  Koneksi terakhir: ${la.koneksi_status}` : '');
      }).join('\n\n');
      return {
        teks: `${salam}\n\nStatus layanan Anda:\n\n${daftar}\n\n`
          + (tertunggak > 0
            ? `⚠️ Ada tunggakan *${rupiah(tertunggak)}*. Ketik *TAGIHAN* untuk rincian.`
            : '✅ Tidak ada tunggakan. Terima kasih sudah membayar tepat waktu.')
      };
    }

    /* -------------------------------------------------------------- paket */
    case 'paket': {
      const paket = daftarPaket(6);
      const daftar = paket.length
        ? paket.map((x, i) => `${i + 1}. ${x.nama} — ${rupiah(x.harga)}/bulan`).join('\n')
        : 'Daftar paket belum tersedia — silakan hubungi petugas.';
      const sekarang = c && l.paket_nama
        ? `\n\nPaket Anda sekarang: *${l.paket_nama}* (${rupiah(l.tarif)}/bulan).`
        : '';
      return {
        teks: `${salam}\n\nPaket yang tersedia:\n\n${daftar}${sekarang}\n\n`
          + `Ingin ganti/upgrade paket? Balas dengan nama paketnya, atau ketik *CS* untuk dibantu petugas.`
      };
    }

    /* ----------------------------------------------------------- gangguan */
    case 'gangguan': {
      if (!c) {
        return {
          teks: `${salam}\n\nMohon maaf atas gangguan yang Anda alami. Boleh sebutkan *nomor layanan* Anda (contoh: ckn00002) supaya laporan bisa langsung kami buatkan tiket?`,
          menunggu: 'gangguan'
        };
      }
      const hasil = buatTiketGangguan(c, konteks);
      const tk = hasil.tiket;
      return {
        teks: `${salam}\n\nLaporan gangguan Anda sudah kami catat. 🙏\n\n`
          + (tk ? `No. Tiket: *${tk.nomor}*\nPrioritas: ${tk.prioritas}\nSLA: ${tk.sla_jam} jam\n\n` : '')
          + `Layanan: ${l.kode} · ${l.paket_nama || '-'}\n`
          + `Teknisi akan menindaklanjuti sesuai antrean. `
          + `Bila perlu, silakan coba cabut–pasang adaptor listrik perangkat selama 1 menit lalu tunggu 2–3 menit.\n\n`
          + `Ketik *TIKET* untuk melihat status laporan. Terima kasih.`
      };
    }

    /* ------------------------------------------------------------ isolir */
    case 'isolir': {
      if (!c) {
        return {
          teks: `${salam}\n\nBoleh sebutkan *nomor layanan* Anda (contoh: ckn00002)? Saya cek apakah layanan sedang diisolir dan berapa tunggakannya.`,
          menunggu: 'isolir'
        };
      }
      const tk = tagihanTerbuka(l.id);
      if (String(l.status) === 'isolir' || tk.length) {
        const total = tk.reduce((s, t) => s + sisaTagihan(t), 0);
        const link = tk.length ? linkInvoice(tk[0].nomor) : '';
        return {
          teks: `${salam}\n\nLayanan *${l.kode}* saat ini: *${statusLabel[l.status] || l.status}*.\n`
            + (tk.length
              ? `Tunggakan: ${rupiah(total)} (${tk.map(t => labelPeriode(t.periode)).join(', ')}).\n`
                + `Jatuh tempo tertua: ${tanggalId(tk[0].jatuh_tempo)}.\n`
                + (link ? `Bayar: ${link}\n` : '')
                + `\nSetelah pembayaran diterima, layanan aktif otomatis (biasanya < 15 menit).`
              : `\nTidak ada tunggakan. Bila layanan masih terputus, ketik *GANGGUAN* agar kami buatkan tiket.`)
        };
      }
      const berikut = tanggalIsolir({ jatuh_tempo: l.jatuh_tempo }, l);
      return {
        teks: `${salam}\n\nLayanan *${l.kode}* masih *AKTIF* ✅\n`
          + `Jatuh tempo tagihan: tanggal ${l.jatuh_tempo || '-'} setiap bulan.\n`
          + (berikut ? `Bila belum dibayar, isolir dijadwalkan ${tanggalId(berikut)}.\n` : '')
          + `\nKetik *TAGIHAN* untuk melihat rincian tagihan.`
      };
    }

    /* -------------------------------------------------------- pasang baru */
    case 'pasang_baru': {
      const paket = daftarPaket(6);
      const base = webBase();
      return {
        teks: `${salam}\n\nTerima kasih atas minat Anda berlangganan ${perusahaan()} 🎉\n\n`
          + (paket.length ? `Paket tersedia:\n${paket.map((x, i) => `${i + 1}. ${x.nama} — ${rupiah(x.harga)}/bulan`).join('\n')}\n\n` : '')
          + `Cara mendaftar:\n1. Isi formulir di ${base ? `${base}/daftar` : 'website kami'}\n`
          + `2. Atau balas pesan ini dengan: NAMA, ALAMAT, PAKET, dan NO. HP.\n\n`
          + `Tim kami akan menghubungi Anda untuk jadwal pemasangan.`
      };
    }

    /* ------------------------------------------------------------ berhenti */
    case 'berhenti': {
      const no = c && l.kode ? ` untuk layanan *${l.kode}*` : '';
      return {
        teks: `${salam}\n\nKami menyesal Anda ingin berhenti berlangganan${no}.\n\n`
          + `Prosedurnya:\n1. Konfirmasi nomor layanan & alasan berhenti\n`
          + `2. Pelunasan tagihan berjalan\n3. Penarikan perangkat (modem) oleh teknisi\n\n`
          + `Balas *YA BERHENTI* bila sudah yakin, atau ketik *CS* untuk dibantu petugas.`
      };
    }

    /* --------------------------------------------------------------- tiket */
    case 'tiket': {
      if (!c) {
        return {
          teks: `${salam}\n\nBoleh sebutkan *nomor layanan* (contoh: ckn00002) supaya saya cek tiket/laporan Anda?`,
          menunggu: 'tiket'
        };
      }
      const daftar = db.prepare(`SELECT * FROM tiket WHERE (layanan_id = ? OR pelanggan_id = ?)
        ORDER BY id DESC LIMIT 5`).all(l.id, p.id);
      if (!daftar.length) {
        return {
          teks: `${salam}\n\nBelum ada tiket/laporan untuk layanan *${l.kode}*.\n\nBila ada gangguan, ketik *GANGGUAN* agar kami buatkan laporan resmi.`
        };
      }
      const statusTiket = { baru: 'BARU', ditugaskan: 'DITUGASKAN', diproses: 'SEDANG DIPROSES', kendala: 'ADA KENDALA', selesai: 'SELESAI', ditutup: 'DITUTUP', batal: 'DIBATALKAN' };
      const baris = daftar.map(t => `• ${t.nomor} — *${statusTiket[t.status] || t.status}*\n  ${t.judul || '-'}\n  Dibuat: ${tanggalId(String(t.created_at || '').slice(0, 10))}`
        + (t.resolved_at ? `\n  Selesai: ${tanggalId(String(t.resolved_at).slice(0, 10))}` : '')).join('\n\n');
      return {
        teks: `${salam}\n\nTiket layanan *${l.kode}*:\n\n${baris}\n\n`
          + `Bila sudah selesai tetapi masih bermasalah, balas *MASIH GANGGUAN*.`
      };
    }

    /* ---------------------------------------------------------------- akun */
    case 'akun': {
      const base = webBase();
      return {
        teks: `${salam}\n\nUntuk akun Portal Pelanggan:\n\n`
          + `1. Buka ${base ? `${base}/portal` : 'halaman Portal Pelanggan'}\n`
          + `2. Klik *Lupa username / password?*\n`
          + `3. Masukkan username / nomor HP / email — kode OTP 6 digit dikirim ke WhatsApp/email Anda\n\n`
          + `Jangan bagikan kode OTP kepada siapa pun, termasuk yang mengaku petugas kami. 🔒`
      };
    }

    /* ------------------------------------------------------------ jam & alamat */
    case 'jam': {
      return {
        teks: `${salam}\n\nJam layanan ${perusahaan()}: *${getSetting('chat_ai.jam_mulai', '07:00')}–${getSetting('chat_ai.jam_selesai', '22:00')}* WIB, setiap hari.\n\n`
          + `Di luar jam tersebut, pesan Anda tetap kami catat dan dibalas pada jam kerja berikutnya.`
      };
    }
    case 'alamat': {
      const alamat = getSetting('situs.alamat', '');
      const telp = getSetting('situs.telepon', '');
      const web = webBase();
      return {
        teks: `${salam}\n\n*${perusahaan()}*\n`
          + (alamat ? `Alamat: ${alamat}\n` : '')
          + (telp ? `Telepon/WA: ${telp}\n` : '')
          + (web ? `Website: ${web}\n` : '')
          + (alamat ? '' : '\nAlamat kantor belum diisi administrator — silakan hubungi petugas.')
      };
    }

    /* --------------------------------------------------------------- menu */
    case 'menu':
      return { teks: `${salam}\n\n${teksMenu()}` };

    /* ------------------------------------------------------------ manusia */
    case 'manusia':
      return {
        teks: `${salam}\n\nBaik, saya sambungkan ke petugas kami. Mohon tunggu sebentar — petugas akan membalas di chat ini. 🙏\n\n(Bila urgent, telepon ${getSetting('situs.telepon', 'kantor kami')}.)`,
        eskalasi: true,
        alasanEskalasi: 'Pelanggan meminta bicara dengan petugas'
      };

    /* --------------------------------------------------------- terima kasih */
    case 'terima_kasih':
      return { teks: `Sama-sama, ${nama} 😊 Bila ada pertanyaan lain, ketik *MENU* ya. — ${perusahaan()}` };

    /* --------------------------------------------------------------- salam */
    case 'salam':
      return { teks: `${salam}\n\n${teksMenu()}` };

    /* ---------------------------------------------------------- tidak jelas */
    default:
      return { teks: '', tidakDikenal: true };
  }
}

/* --------------------------------------------------- tiket gangguan dari chat */

/**
 * Buat tiket gangguan nyata dari percakapan (permintaan “integrasi dengan
 * billing/aplikasi”). Idempoten: bila sudah ada tiket gangguan terbuka untuk
 * layanan itu, tiket tersebut yang dipakai (tidak menggandakan).
 */
function buatTiketGangguan(cocok, konteks = {}) {
  if (String(getSetting('chat_ai.tiket_otomatis', '1')) !== '1') return { ok: false, tiket: null, alasan: 'tiket_otomatis mati' };
  const l = cocok.layanan || {};
  const p = cocok.pelanggan || {};
  if (!l.id) return { ok: false, tiket: null, alasan: 'layanan tidak dikenal' };
  const ada = db.prepare(`SELECT * FROM tiket WHERE layanan_id = ? AND kategori = 'gangguan'
    AND status NOT IN ('selesai','ditutup','batal') ORDER BY id DESC LIMIT 1`).get(l.id);
  if (ada) return { ok: true, tiket: ada, sudahAda: true };

  const corporate = (() => {
    try { return require('./notif').isCorporate(p); } catch (e) { return false; }
  })();
  const prioritas = corporate ? 'darurat' : 'tinggi';
  const sla = corporate ? Math.min(2, Number(getSetting('tiket_otomatis.sla_corporate_jam', '2')) || 2) : 24;
  let nomor; let id;
  try {
    nomor = require('../db').nextDoc('TKT', 'tiket', 'nomor');
    const pass = require('./tiket-pasang').passwordTiket();
    const info = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi,
        prioritas, status, assigned_to, sla_jam, created_by, password, created_at, updated_at)
      VALUES (?,?,?, 'gangguan', 'whatsapp', ?,?,?, 'baru', NULL, ?, 'Chat AI WhatsApp', ?, ?, ?)`).run(
      nomor, p.id || null, l.id,
      `Gangguan dari chat WhatsApp — ${p.nama || l.kode}`,
      `Laporan otomatis dari Chat AI WhatsApp.\nPelanggan: ${p.nama || '-'} (${p.kode || '-'})\n`
        + `Layanan: ${l.kode} · ${l.paket_nama || '-'}\nPesan pelanggan: ${String(konteks.teks || '').slice(0, 500)}`,
      prioritas, sla, pass, nowISO(), nowISO());
    id = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO tiket_komentar (tiket_id, user_nama, isi, created_at) VALUES (?,?,?,?)')
      .run(id, 'Chat AI WhatsApp', `Tiket dibuat otomatis dari chat: "${String(konteks.teks || '').slice(0, 400)}"`, nowISO());
    util.logIntegrasi('chat-ai', `tiket dari chat ${nomor}`, 'ok', `${l.kode} · ${p.nama || '-'}`, l.kode, 0);
  } catch (e) {
    return { ok: false, tiket: null, alasan: e.message };
  }
  const tiket = db.prepare('SELECT * FROM tiket WHERE id = ?').get(id);
  /* Notifikasi grup gangguan (kalau diaktifkan & grup terisi) — kegagalan
     kirim tidak membatalkan tiket. */
  try {
    const notif = require('./notif');
    notif.eventLaporGangguan(id).catch(() => {});
  } catch (e) { /* opsional */ }
  return { ok: true, tiket };
}

/* ==================================================== percakapan & kiriman */

function ambilChat(id) {
  return db.prepare('SELECT * FROM wa_chat WHERE id = ?').get(Number(id) || 0) || null;
}

function chatNomor(nomor) {
  return db.prepare('SELECT * FROM wa_chat WHERE nomor = ?').get(String(nomor || '')) || null;
}

function buatChat(nomor, nama = '') {
  const n = nomorWa(nomor);
  if (!n) return null;
  db.prepare(`INSERT INTO wa_chat (nomor, nama, status, ai_aktif, belum_dibaca, terakhir_at, created_at)
    VALUES (?,?, 'ai', 1, 0, ?, ?) ON CONFLICT(nomor) DO NOTHING`).run(n, String(nama || '').slice(0, 80), nowISO(), nowISO());
  return chatNomor(n);
}

function tambahPesan(chatId, data = {}) {
  const info = db.prepare(`INSERT INTO wa_chat_pesan
    (chat_id, arah, oleh, isi, intent, keyakinan, entitas, wa_id, status, pesan_error, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    chatId, data.arah === 'keluar' ? 'keluar' : 'masuk', String(data.oleh || 'ai').slice(0, 20),
    String(data.isi || ''), String(data.intent || ''), Math.max(0, Math.min(100, Number(data.keyakinan) || 0)),
    data.entitas ? JSON.stringify(data.entitas).slice(0, 800) : '', String(data.wa_id || ''),
    String(data.status || 'terkirim'), String(data.pesan_error || '').slice(0, 400), nowISO());
  return Number(info.lastInsertRowid);
}

/** Pesan masuk dengan `wa_id` yang sama tidak pernah diproses dua kali. */
function sudahAdaWaId(waId) {
  if (!waId) return false;
  return !!db.prepare('SELECT id FROM wa_chat_pesan WHERE wa_id = ?').get(String(waId));
}

/**
 * Apakah nomor ini milik akun WhatsApp kita sendiri? Dipakai sebagai pengaman
 * agar bot tidak membalas pesannya sendiri (loop tak berujung) ketika vendor
 * mengirim balik pesan keluar kita sebagai webhook.
 */
function nomorSendiri(nomor) {
  const n = nomorWa(nomor);
  if (!n) return false;
  try {
    const baris = db.prepare("SELECT nomor FROM wa_akun WHERE TRIM(COALESCE(nomor,'')) <> ''").all();
    return baris.some(b => nomorWa(b.nomor) === n);
  } catch (e) { return false; }
}

/** Batas balasan AI per jam (anti-spam untuk nomor yang mengirim berulang). */
function kenaBatasJam(chatId) {
  const batas = Math.max(1, Number(getSetting('chat_ai.maks_balasan_jam', '12')) || 12);
  const sejak = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const n = db.prepare(`SELECT COUNT(*) c FROM wa_chat_pesan WHERE chat_id = ? AND arah = 'keluar'
    AND oleh = 'ai' AND created_at >= ?`).get(chatId, sejak).c;
  return n >= batas;
}

/** Jam layanan aktif? (memakai jam dinding zona aplikasi, bukan UTC). */
function dalamJamLayanan() {
  if (String(getSetting('chat_ai.jam_aktif', '1')) !== '1') return true;
  const mulai = jamKeMenit(getSetting('chat_ai.jam_mulai', '07:00'));
  const selesai = jamKeMenit(getSetting('chat_ai.jam_selesai', '22:00'));
  const sekarang = waktu.menitSekarang();
  if (mulai == null || selesai == null) return true;
  if (mulai <= selesai) return sekarang >= mulai && sekarang <= selesai;
  return sekarang >= mulai || sekarang <= selesai;   // jendela lewat tengah malam
}

function jamKeMenit(jam) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(jam || '').trim());
  if (!m) return null;
  return Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2]));
}

/** Kirim balasan lewat gateway WA dan catat hasilnya apa adanya. */
async function kirimBalasan(chat, teks, data = {}) {
  const wa = require('../integrations/wa');
  let out;
  try {
    out = await wa.send(chat.nomor, teks, {
      tujuan: 'pengumuman', kejadian: 'chat_ai',
      areaId: data.layanan && data.layanan.area_id != null ? data.layanan.area_id : null
    });
  } catch (e) {
    out = { ok: false, message: e.message };
  }
  tambahPesan(chat.id, {
    arah: 'keluar', oleh: data.oleh || 'ai', isi: teks,
    intent: data.intent || '', keyakinan: data.keyakinan || 0,
    entitas: data.entitas || null,
    status: out.ok ? 'terkirim' : 'gagal', pesan_error: out.ok ? '' : String(out.message || '')
  });
  db.prepare('UPDATE wa_chat SET pesan_terakhir = ?, terakhir_at = ? WHERE id = ?')
    .run(teks.slice(0, 200), nowISO(), chat.id);
  util.logIntegrasi('chat-ai', `balas ${chat.nomor}`, out.ok ? 'ok' : 'gagal',
    String(out.message || '').slice(0, 300), chat.nomor, 0);
  return out;
}

/** Kirim ringkasan eskalasi ke grup WhatsApp (kalau diaktifkan). */
async function eskalasiGrup(chat, alasan) {
  if (String(getSetting('chat_ai.eskalasi_wa', '1')) !== '1') return { ok: false, dilewati: true };
  const tujuan = String(getSetting('chat_ai.eskalasi_grup', 'gangguan') || 'gangguan');
  const pesan = `*CHAT PERLU PETUGAS*\nNomor: ${chat.nomor}\n`
    + (chat.nama ? `Nama: ${chat.nama}\n` : '')
    + `Alasan: ${alasan}\n\nBuka: WhatsApp → Chat AI → Percakapan`;
  try {
    const notif = require('./notif');
    return await notif.keGrup('pengumuman', { extra: { pesan } }, {
      tujuan, kejadian: 'chat_ai_eskalasi', ref: `chat-eskalasi-${chat.id}-${Date.now()}`
    });
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

/**
 * **Terima satu pesan masuk** (dipanggil webhook WhatsApp) lalu balas otomatis.
 *
 * @param {{nomor:string, teks:string, nama?:string, waId?:string}} masuk
 * @param {{akun?:object, paksa?:boolean}} [opsi]
 * @returns {Promise<{ok:boolean, balasan?:string, intent?:string, alasan?:string}>}
 */
async function terima(masuk = {}, opsi = {}) {
  const nomor = nomorWa(masuk.nomor);
  const teks = String(masuk.teks == null ? '' : masuk.teks).trim();
  if (!nomor || !teks) return { ok: false, alasan: 'Nomor atau isi pesan kosong.' };
  if (/@g\.us$|@broadcast$|@newsletter$/i.test(String(masuk.nomor || ''))) {
    return { ok: false, alasan: 'Pesan grup diabaikan (Chat AI hanya untuk percakapan pribadi).' };
  }
  if (nomorSendiri(nomor)) return { ok: false, alasan: 'Nomor milik akun WhatsApp sendiri — tidak dibalas.' };
  if (sudahAdaWaId(masuk.waId)) return { ok: false, alasan: 'Pesan ini sudah pernah diproses (anti dobel).' };

  const chat = buatChat(nomor, masuk.nama);
  if (!chat) return { ok: false, alasan: 'Gagal menyimpan percakapan.' };

  /* --- analisis niat & entitas ------------------------------------------ */
  const hasil = analisa(teks);
  const cocok = cariPelanggan(hasil.entitas, nomor);
  const analitikKonteks = {
    intent: hasil.intent, keyakinan: hasil.keyakinan, entitas: {
      ...hasil.entitas,
      sumber_cocok: cocok ? cocok.sumber : '',
      pelanggan_id: cocok && cocok.pelanggan ? cocok.pelanggan.id : null,
      layanan_id: cocok && cocok.layanan ? cocok.layanan.id : null
    }
  };

  /* Simpan pesan masuk LEBIH DULU supaya tidak hilang walau balasan gagal. */
  tambahPesan(chat.id, {
    arah: 'masuk', oleh: 'pelanggan', isi: teks,
    intent: hasil.intent, keyakinan: hasil.keyakinan, entitas: analitikKonteks.entitas,
    /* wa_id dari vendor dipakai sebagai kunci anti-duplikat: vendor kadang
       mengirim ulang webhook yang sama. */
    wa_id: masuk.waId || ''
  });
  db.prepare(`UPDATE wa_chat SET nama = COALESCE(NULLIF(?,''), nama), pelanggan_id = ?, layanan_id = ?,
      belum_dibaca = belum_dibaca + 1, intent_terakhir = ?, pesan_terakhir = ?, terakhir_at = ?
    WHERE id = ?`).run(
    String(masuk.nama || '').slice(0, 80),
    cocok && cocok.pelanggan ? cocok.pelanggan.id : null,
    cocok && cocok.layanan ? cocok.layanan.id : null,
    hasil.intent, teks.slice(0, 200), nowISO(), chat.id);

  /* --- percakapan diambil alih manusia? -------------------------------- */
  if (String(chat.status) === 'manusia' || !Number(chat.ai_aktif)) {
    return { ok: true, dibalas: false, alasan: 'Percakapan ditangani petugas (AI nonaktif untuk chat ini).', intent: hasil.intent };
  }
  if (String(getSetting('chat_ai.aktif', '1')) !== '1' && !opsi.paksa) {
    return { ok: true, dibalas: false, alasan: 'Chat AI dinonaktifkan di pengaturan.', intent: hasil.intent };
  }

  /* --- lanjutkan pertanyaan yang tertunda (multi-turn) ------------------
     Contoh nyata (permintaan pemilik aplikasi):
       Pelanggan: “berapa tagihan saya?”
       Bot      : “Boleh sebutkan nomor layanan Anda? contoh ckn00002”
       Pelanggan: “ckn00002”  → bot menjawab tagihan layanan itu.
     `chat.menunggu` menyimpan niat yang tertunda; pesan berikutnya yang
     mengandung kode layanan/nomor pelanggan melanjutkan niat tersebut. */
  let niatDipakai = hasil.intent;
  let entitasDipakai = hasil.entitas;
  if (chat.menunggu && cocok && !['salam', 'terima_kasih', 'manusia', 'menu'].includes(hasil.intent)) {
    niatDipakai = String(chat.menunggu);
  }

  /* --- nomor belum terdaftar -------------------------------------------
     `chat_ai.hanya_pelanggan = 1` (bawaan) berarti: pesan dari nomor yang belum
     terdaftar sebagai pelanggan hanya dijawab bila pertanyaannya DIKENALI
     (sapaan, menu, tagihan, pasang baru, …) atau cocok FAQ. Pertanyaan acak
     tidak dibalas supaya nomor asing tidak dibanjiri bot.
     Saat `0`, pesan tak dikenal juga dibalas dengan pesan bantuan. */
  if (!cocok) {
    const hanyaPelanggan = String(getSetting('chat_ai.hanya_pelanggan', '1')) === '1';
    const dikenal = hasil.intent !== 'tidak_dikenal';
    if (hanyaPelanggan && !dikenal) {
      const faq = cocokFaq(teks, Number(getSetting('chat_ai.keyakinan_min', '55')) || 55);
      if (faq) return jawabFaq(chat, faq, teks, hasil);
      db.prepare("UPDATE wa_chat_pesan SET terjawab = 0 WHERE chat_id = ? AND arah = 'masuk' ORDER BY id DESC LIMIT 1").run(chat.id);
      util.logIntegrasi('chat-ai', `abaikan ${chat.nomor}`, 'ok',
        'Nomor belum terdaftar & pertanyaan tidak dikenali — tidak dibalas.', chat.nomor, 0);
      return { ok: true, dibalas: false, alasan: 'Nomor belum terdaftar & pertanyaan belum dikenali.', intent: hasil.intent };
    }
  }

  /* --- jam layanan ------------------------------------------------------ */
  if (!dalamJamLayanan() && !opsi.paksa) {
    const teksLuar = isiVariabel(getSetting('chat_ai.pesan_luar_jam',
      'Terima kasih sudah menghubungi {perusahaan}. Saat ini di luar jam layanan ({jam}).'), { nama: masuk.nama });
    const out = await kirimBalasan(chat, teksLuar, { intent: 'luar_jam', oleh: 'ai' });
    return { ok: out.ok, dibalas: true, balasan: teksLuar, intent: 'luar_jam', alasan: 'Di luar jam layanan' };
  }

  if (kenaBatasJam(chat.id)) {
    /* Tidak dibalas karena batas anti-spam, tetapi pesan ini memang BELUM
       terjawab — dicatat supaya muncul di Analitik dan bisa dijadikan FAQ. */
    db.prepare("UPDATE wa_chat_pesan SET terjawab = 0 WHERE chat_id = ? AND arah = 'masuk' ORDER BY id DESC LIMIT 1").run(chat.id);
    util.logIntegrasi('chat-ai', `batas balasan ${chat.nomor}`, 'ok',
      'Batas balasan otomatis per jam tercapai — pesan menunggu petugas.', chat.nomor, 0);
    return { ok: true, dibalas: false, alasan: 'Batas balasan otomatis per jam tercapai — pesan menunggu petugas.', intent: hasil.intent };
  }

  /* --- niat billing ----------------------------------------------------- */
  const jawaban = jawab(niatDipakai, { cocok, teks, nama: masuk.nama, entitas: entitasDipakai });
  if (jawaban.tidakDikenal) {
    const faq = cocokFaq(teks, Number(getSetting('chat_ai.keyakinan_min', '55')) || 55);
    if (faq) return jawabFaq(chat, faq, teks, hasil);
    /* Belum dikenali: pakai pesan fallback + catat untuk analitik. */
    const fallback = isiVariabel(getSetting('chat_ai.pesan_tidak_dikenal',
      'Mohon maaf, saya belum memahami pertanyaan itu. Ketik *MENU* untuk pilihan.'), { nama: masuk.nama });
    db.prepare("UPDATE wa_chat_pesan SET terjawab = 0 WHERE chat_id = ? AND arah = 'masuk' ORDER BY id DESC LIMIT 1").run(chat.id);
    await kirimBalasan(chat, fallback, { intent: 'tidak_dikenal', keyakinan: hasil.keyakinan });
    /* Eskalasi otomatis setelah N pertanyaan tak dikenali berurutan. */
    const gagalBeruntun = db.prepare(`SELECT COUNT(*) c FROM wa_chat_pesan WHERE chat_id = ? AND arah = 'masuk'
      AND terjawab = 0 AND created_at >= ?`).get(chat.id, new Date(Date.now() - 30 * 60000).toISOString()).c;
    const batas = Math.max(1, Number(getSetting('chat_ai.eskalasi_setelah', '2')) || 2);
    if (String(getSetting('chat_ai.eskalasi_otomatis', '1')) === '1' && gagalBeruntun >= batas) {
      db.prepare("UPDATE wa_chat SET status = 'manusia', diambil_at = ? WHERE id = ?").run(nowISO(), chat.id);
      await eskalasiGrup(chat, `${gagalBeruntun} pertanyaan tidak dikenali AI`);
    }
    return { ok: true, balasan: fallback, intent: 'tidak_dikenal', alasan: 'Pertanyaan tidak dikenali' };
  }

  return jawabDanKirim(chat, niatDipakai, { cocok, teks, nama: masuk.nama, entitas: entitasDipakai },
    { intent: niatDipakai, keyakinan: hasil.keyakinan });
}

/** Kirim jawaban dari `jawab()` lalu perbarui status percakapan. */
async function jawabDanKirim(chat, niat, konteks = {}, meta = {}) {
  const jawaban = jawab(niat, konteks);
  if (jawaban.tidakDikenal) {
    const fallback = isiVariabel(getSetting('chat_ai.pesan_tidak_dikenal', 'Ketik *MENU* untuk pilihan.'), { nama: konteks.nama });
    const out = await kirimBalasan(chat, fallback, { intent: 'tidak_dikenal', keyakinan: meta.keyakinan || 0 });
    return { ok: out.ok, balasan: fallback, intent: 'tidak_dikenal' };
  }
  const teks = isiVariabel(jawaban.teks, { nama: konteks.nama });
  const out = await kirimBalasan(chat, teks, {
    intent: niat, keyakinan: meta.keyakinan || 0,
    layanan: konteks.cocok ? konteks.cocok.layanan : null
  });
  db.prepare('UPDATE wa_chat SET menunggu = ? WHERE id = ?').run(String(jawaban.menunggu || ''), chat.id);
  db.prepare(`UPDATE wa_chat_pesan SET terjawab = 1 WHERE chat_id = ? AND arah = 'masuk' ORDER BY id DESC LIMIT 1`).run(chat.id);
  if (jawaban.eskalasi) {
    db.prepare("UPDATE wa_chat SET status = 'manusia', diambil_at = ? WHERE id = ?").run(nowISO(), chat.id);
    await eskalasiGrup(chat, jawaban.alasanEskalasi || 'Pelanggan meminta petugas');
  }
  return { ok: out.ok, balasan: teks, intent: niat, menunggu: jawaban.menunggu || '', eskalasi: !!jawaban.eskalasi };
}

/** Kirim jawaban dari FAQ (dihitung pemakaiannya). */
async function jawabFaq(chat, hasilFaq, teksMasuk, hasilAnalisa) {
  const f = hasilFaq.faq;
  const teks = isiVariabel(f.jawaban, { nama: chat.nama || 'Kak' });
  const out = await kirimBalasan(chat, teks, { intent: 'faq', keyakinan: hasilFaq.skor });
  db.prepare('UPDATE wa_faq SET dipakai = dipakai + 1 WHERE id = ?').run(f.id);
  db.prepare("UPDATE wa_chat_pesan SET terjawab = 1, intent = 'faq' WHERE chat_id = ? AND arah = 'masuk' ORDER BY id DESC LIMIT 1").run(chat.id);
  db.prepare('UPDATE wa_chat SET intent_terakhir = ?, pesan_terakhir = ? WHERE id = ?')
    .run('faq', String(teksMasuk || '').slice(0, 200), chat.id);
  return { ok: out.ok, balasan: teks, intent: 'faq', faq: f.id, keyakinan: hasilFaq.skor, analisa: hasilAnalisa };
}

/**
 * Pesan keluar yang dikirim ADMIN dari inbox (mengambil alih percakapan).
 * AI otomatis diam untuk chat ini sampai admin mengaktifkannya kembali.
 */
async function kirimAdmin(chatId, teks, opsi = {}) {
  const chat = ambilChat(chatId);
  if (!chat) return { ok: false, message: 'Percakapan tidak ditemukan.' };
  const isi = String(teks || '').trim();
  if (!isi) return { ok: false, message: 'Isi pesan kosong.' };
  const out = await kirimBalasan(chat, isi, { oleh: 'admin', intent: 'admin' });
  if (out.ok && opsi.ambilAlih !== false) {
    db.prepare("UPDATE wa_chat SET status = 'manusia', diambil_oleh = ?, diambil_at = ? WHERE id = ?")
      .run(String(opsi.oleh || 'admin').slice(0, 60), nowISO(), chat.id);
  }
  return { ok: out.ok, message: out.message || (out.ok ? 'Pesan terkirim.' : 'Gagal mengirim.') };
}

/* ================================================================ analitik */

/**
 * Statistik percakapan untuk halaman **Analitik & Optimalisasi**:
 * volume, rasio balasan AI/mandiri, niat teratas, pertanyaan belum terjawab
 * (calon FAQ), jam sibuk, dan FAQ paling terpakai.
 */
function analitik(hari = 30) {
  const sejak = new Date(Date.now() - Math.max(1, Number(hari) || 30) * 86400000).toISOString();
  const satu = (sql, ...a) => { try { return db.prepare(sql).get(...a) || {}; } catch (e) { return {}; } };
  const semua = (sql, ...a) => { try { return db.prepare(sql).all(...a); } catch (e) { return []; } };

  const totalChat = satu('SELECT COUNT(*) c FROM wa_chat').c || 0;
  const chatBaru = satu('SELECT COUNT(*) c FROM wa_chat WHERE created_at >= ?', sejak).c || 0;
  const masuk = satu("SELECT COUNT(*) c FROM wa_chat_pesan WHERE arah = 'masuk' AND created_at >= ?", sejak).c || 0;
  const keluarAi = satu("SELECT COUNT(*) c FROM wa_chat_pesan WHERE arah = 'keluar' AND oleh = 'ai' AND created_at >= ?", sejak).c || 0;
  const keluarAdmin = satu("SELECT COUNT(*) c FROM wa_chat_pesan WHERE arah = 'keluar' AND oleh = 'admin' AND created_at >= ?", sejak).c || 0;
  const ditanganiManusia = satu("SELECT COUNT(*) c FROM wa_chat WHERE status = 'manusia'").c || 0;
  const gagalKirim = satu("SELECT COUNT(*) c FROM wa_chat_pesan WHERE status = 'gagal' AND created_at >= ?", sejak).c || 0;

  const niat = semua(`SELECT COALESCE(NULLIF(intent,''),'tidak_dikenal') AS intent,
      COUNT(*) AS jumlah, SUM(CASE WHEN terjawab = 1 THEN 1 ELSE 0 END) AS terjawab
    FROM wa_chat_pesan WHERE arah = 'masuk' AND created_at >= ?
    GROUP BY COALESCE(NULLIF(intent,''),'tidak_dikenal') ORDER BY jumlah DESC`, sejak)
    .map(r => ({
      ...r,
      label: labelNiat(r.intent) === r.intent && r.intent === 'faq' ? 'FAQ' : labelNiat(r.intent),
      persen_terjawab: r.jumlah ? Math.round((Number(r.terjawab) || 0) / r.jumlah * 100) : 0
    }));

  const belum = semua(`SELECT isi, COUNT(*) AS jumlah, MAX(created_at) AS terakhir
    FROM wa_chat_pesan WHERE arah = 'masuk' AND terjawab = 0 AND created_at >= ?
    GROUP BY LOWER(TRIM(isi)) ORDER BY jumlah DESC, terakhir DESC LIMIT 25`, sejak);

  const jam = semua(`SELECT substr(created_at, 12, 2) AS jam, COUNT(*) AS jumlah
    FROM wa_chat_pesan WHERE arah = 'masuk' AND created_at >= ? GROUP BY jam ORDER BY jam`, sejak)
    .map(r => ({ jam: Number(r.jam), jumlah: r.jumlah }));

  const faqTerpakai = semua('SELECT id, pertanyaan, dipakai FROM wa_faq WHERE dipakai > 0 ORDER BY dipakai DESC LIMIT 10');
  const faqAktif = satu('SELECT COUNT(*) c FROM wa_faq WHERE aktif = 1').c || 0;

  const hariIni = new Date().toISOString().slice(0, 10);
  const pesanHariIni = satu("SELECT COUNT(*) c FROM wa_chat_pesan WHERE arah = 'masuk' AND substr(created_at,1,10) = ?", hariIni).c || 0;

  const rasioAi = masuk ? Math.round(keluarAi / masuk * 100) : 0;
  const saran = [];
  if (!faqAktif) saran.push('Belum ada FAQ aktif — tambahkan pertanyaan yang sering ditanyakan pelanggan.');
  for (const b of belum.slice(0, 5)) {
    if (b.jumlah >= 2) saran.push(`“${String(b.isi).slice(0, 70)}” ditanyakan ${b.jumlah}× dan belum dijawab — jadikan FAQ.`);
  }
  if (niat.length && (niat[0].intent === 'tidak_dikenal') && niat[0].jumlah > 3) {
    saran.push('Banyak pertanyaan tidak dikenali — periksa daftar “Belum terjawab” lalu tambahkan FAQ atau sinonim.');
  }
  if (!saran.length) saran.push('Semua pertanyaan bulan ini dikenali mesin. Pertahankan FAQ tetap diperbarui.');
  return {
    hari, sejak, totalChat, chatBaru, masuk, keluarAi, keluarAdmin, ditanganiManusia,
    gagalKirim, pesanHariIni, rasioAi, niat, belum, jam, faqTerpakai, faqAktif, saran
  };
}

/* ================================================================ FAQ CRUD */

function daftarFaq(opsi = {}) {
  let sql = 'SELECT * FROM wa_faq';
  const a = []; const w = [];
  if (opsi.aktifSaja) w.push('aktif = 1');
  if (opsi.q) { w.push('(pertanyaan LIKE ? OR jawaban LIKE ? OR kata_kunci LIKE ?)'); a.push(`%${opsi.q}%`, `%${opsi.q}%`, `%${opsi.q}%`); }
  if (w.length) sql += ' WHERE ' + w.join(' AND ');
  sql += ' ORDER BY urutan, id';
  try { return db.prepare(sql).all(...a); } catch (e) { return []; }
}

function simpanFaq(b = {}) {
  const id = Number(b.id) || 0;
  const pertanyaan = String(b.pertanyaan || '').trim();
  const jawaban = String(b.jawaban || '').trim();
  if (!pertanyaan) return { ok: false, message: 'Pertanyaan wajib diisi.' };
  if (!jawaban) return { ok: false, message: 'Jawaban wajib diisi.' };
  const kataKunci = String(b.kata_kunci || '').trim().slice(0, 400);
  const kategori = String(b.kategori || 'umum').trim().slice(0, 40) || 'umum';
  const urutan = Math.max(0, Math.min(9999, parseInt(b.urutan, 10) || 900));
  const aktif = b.aktif == null ? 1 : (String(b.aktif) === '1' ? 1 : 0);
  if (id) {
    const ada = db.prepare('SELECT * FROM wa_faq WHERE id = ?').get(id);
    if (!ada) return { ok: false, message: 'FAQ tidak ditemukan.' };
    db.prepare('UPDATE wa_faq SET pertanyaan = ?, jawaban = ?, kata_kunci = ?, kategori = ?, urutan = ?, aktif = ? WHERE id = ?')
      .run(pertanyaan, jawaban, kataKunci, kategori, urutan, aktif, id);
    return { ok: true, id, message: `FAQ “${pertanyaan.slice(0, 50)}” diperbarui.` };
  }
  const info = db.prepare(`INSERT INTO wa_faq (pertanyaan, jawaban, kata_kunci, kategori, urutan, aktif, bawaan, dipakai, created_at)
    VALUES (?,?,?,?,?,?,0,0,?)`).run(pertanyaan, jawaban, kataKunci, kategori, urutan, aktif, nowISO());
  return { ok: true, id: Number(info.lastInsertRowid), message: `FAQ “${pertanyaan.slice(0, 50)}” ditambahkan.` };
}

function hapusFaq(id) {
  const ada = db.prepare('SELECT * FROM wa_faq WHERE id = ?').get(Number(id) || 0);
  if (!ada) return { ok: false, message: 'FAQ tidak ditemukan.' };
  db.prepare('DELETE FROM wa_faq WHERE id = ?').run(ada.id);
  return { ok: true, message: `FAQ “${ada.pertanyaan.slice(0, 50)}” dihapus.` };
}

/** FAQ bawaan supaya mesin langsung berguna setelah dipasang. */
const FAQ_BAWAAN = [
  ['Bagaimana cara bayar tagihan?', 'Pembayaran bisa lewat transfer bank/QRIS/gerai. Sebutkan nomor layanan (contoh ckn00002) atau nomor invoice agar mudah dicocokkan. Setelah bayar, kirim bukti ke nomor ini.', 'bayar, pembayaran, transfer, qris, rekening'],
  ['Jam layanan buka jam berapa?', 'Jam layanan {jam} setiap hari. Di luar jam itu pesan Anda tetap kami catat dan dibalas pada jam kerja berikutnya.', 'jam, buka, tutup, operasional'],
  ['Alamat kantor di mana?', 'Kantor {perusahaan}. Ketik *CS* bila perlu petunjuk arah.', 'alamat, lokasi, kantor, maps'],
  ['Apa saja paket internetnya?', 'Ketik *PAKET* untuk melihat daftar paket dan harga terbaru. Ingin upgrade? Balas nama paketnya atau ketik *CS*.', 'paket, harga, tarif, kecepatan'],
  ['Bagaimana cara pasang baru?', 'Isi formulir pendaftaran di website kami atau balas pesan ini dengan NAMA, ALAMAT, PAKET, dan NO. HP. Tim kami akan mengatur jadwal pemasangan.', 'pasang, daftar, berlangganan'],
  ['Internet saya mati, bagaimana?', 'Mohon maaf. Ketik *GANGGUAN* beserta nomor layanan Anda (contoh ckn00002) — kami buatkan tiket dan teknisi akan menindaklanjuti.', 'gangguan, mati, offline, lambat'],
  ['Kenapa layanan saya diisolir?', 'Isolir terjadi bila tagihan melewati jatuh tempo. Ketik *TAGIHAN* untuk melihat nominal dan tanggal isolir, lalu lakukan pembayaran — layanan aktif otomatis setelah pembayaran diterima.', 'isolir, diputus, nonaktif'],
  ['Lupa password portal, bagaimana?', 'Buka halaman Portal Pelanggan lalu klik “Lupa username / password?”. Kode OTP dikirim ke WhatsApp/email Anda. Jangan bagikan kode OTP ke siapa pun.', 'password, sandi, login, lupa, otp'],
  ['Apa itu kode unik di tagihan?', 'Kode unik adalah 3 angka yang ditambahkan ke total tagihan agar pembayaran Anda mudah dicocokkan otomatis. Mohon transfer tepat sampai 3 angka terakhir.', 'kode unik, unik, nominal'],
  ['Ingin berhenti langganan', 'Kami menyesal. Balas *YA BERHENTI* beserta nomor layanan dan alasan, atau ketik *CS* untuk dibantu petugas. Pastikan tagihan berjalan sudah dilunasi.', 'berhenti, stop, cabut, batal']
];

function seedFaq() {
  let dibuat = 0;
  const ins = db.prepare(`INSERT INTO wa_faq (pertanyaan, jawaban, kata_kunci, kategori, urutan, aktif, bawaan, dipakai, created_at)
    VALUES (?,?,?, 'umum', ?, 1, 1, 0, ?)`);
  FAQ_BAWAAN.forEach(([p, j, kk], i) => {
    const ada = db.prepare('SELECT id FROM wa_faq WHERE pertanyaan = ?').get(p);
    if (ada) return;
    dibuat += ins.run(p, j, kk, (i + 1) * 10, nowISO()).changes;
  });
  return { dibuat };
}

/** Ringkasan untuk badge menu & dashboard. */
function ringkas() {
  const satu = (sql, ...a) => { try { return db.prepare(sql).get(...a).c || 0; } catch (e) { return 0; } };
  return {
    aktif: String(getSetting('chat_ai.aktif', '1')) === '1',
    chat: satu('SELECT COUNT(*) c FROM wa_chat'),
    belumDibaca: satu('SELECT COUNT(*) c FROM wa_chat WHERE belum_dibaca > 0'),
    menungguPetugas: satu("SELECT COUNT(*) c FROM wa_chat WHERE status = 'manusia'"),
    hariIni: satu("SELECT COUNT(*) c FROM wa_chat_pesan WHERE arah = 'masuk' AND substr(created_at,1,10) = ?",
      new Date().toISOString().slice(0, 10)),
    faq: satu('SELECT COUNT(*) c FROM wa_faq WHERE aktif = 1')
  };
}

/** Ambil daftar percakapan untuk inbox (dengan cuplikan terakhir). */
function daftarChat(opsi = {}) {
  let sql = `SELECT c.*, p.nama AS pelanggan_nama, p.kode AS pelanggan_kode,
      (SELECT COUNT(*) FROM wa_chat_pesan x WHERE x.chat_id = c.id) AS jumlah_pesan
    FROM wa_chat c LEFT JOIN pelanggan p ON p.id = c.pelanggan_id`;
  const w = []; const a = [];
  if (opsi.status) { w.push('c.status = ?'); a.push(String(opsi.status)); }
  if (opsi.belum) w.push('c.belum_dibaca > 0');
  if (opsi.q) { w.push('(c.nomor LIKE ? OR c.nama LIKE ? OR p.nama LIKE ? OR c.pesan_terakhir LIKE ?)'); a.push(`%${opsi.q}%`, `%${opsi.q}%`, `%${opsi.q}%`, `%${opsi.q}%`); }
  if (w.length) sql += ' WHERE ' + w.join(' AND ');
  sql += ' ORDER BY COALESCE(c.terakhir_at, c.created_at) DESC LIMIT ?';
  a.push(Math.max(1, Math.min(200, Number(opsi.limit) || 60)));
  try { return db.prepare(sql).all(...a); } catch (e) { return []; }
}

function pesanChat(chatId, limit = 300) {
  return db.prepare('SELECT * FROM wa_chat_pesan WHERE chat_id = ? ORDER BY id LIMIT ?').all(Number(chatId) || 0, limit);
}

module.exports = {
  SLANG, NIAT, FAQ_BAWAAN,
  normalisasi, token, jarak, cocokKata, analisa, ekstrakEntitas, labelNiat,
  nomorWa, cariPelanggan, layananSemua, tagihanTerbuka, sisaTagihan, rupiah, tanggalId, labelPeriode,
  dalamJamLayanan, teksMenu, jawab, cocokFaq, skorFaq,
  terima, kirimAdmin, kirimBalasan, tambahPesan, buatChat, ambilChat, chatNomor, daftarChat, pesanChat,
  eskalasiGrup, buatTiketGangguan, analitik, ringkas,
  daftarFaq, simpanFaq, hapusFaq, seedFaq
};

'use strict';

/**
 * Integrasi mutasi rekening (vendor Moota / webhook bank generik).
 *
 * Satu baris tabel `integrasi_mutasi` = satu integrasi. Modul ini menangani:
 *  - pembacaan konfigurasi integrasi aktif (dipakai juga oleh integrations/moota.js)
 *  - pembatasan IP webhook + whitelist
 *  - pencocokan nominal mutasi dengan tagihan yang belum lunas (auto ubah status)
 *  - pengiriman notifikasi WhatsApp memakai Text Pemasukan / Text Pengeluaran
 *
 * Tidak ada respons simulasi: status tagihan hanya berubah bila benar-benar ada
 * tagihan dengan nominal yang sama, dan pesan WhatsApp hanya dianggap terkirim
 * bila vendor WhatsApp menerima request-nya.
 */

const crypto = require('crypto');
const { db, getSetting, nowISO, MUTASI_TEXT_DEFAULT } = require('../db');
const util = require('./util');
const billing = require('./billing');
const wa = require('../integrations/wa');

/**
 * Katalog vendor mutasi rekening.
 *
 * `kunci` tetap dipakai di DB (`integrasi_mutasi.vendor`, `mutasi_bank.sumber`)
 * agar data lama tidak perlu diubah. `host` = domain dashboard vendor yang dipilih
 * admin, `api` = base URL API bawaan vendor tersebut.
 *
 * `tarik: true` hanya untuk vendor yang kontrak API-nya benar-benar terverifikasi
 * untuk penarikan mutasi (Moota API v2). Vendor lain memakai **webhook** yang sama
 * (POST /mutation/webhook) — bukan diklaim punya API tarik.
 */
const VENDOR = {
  moota: {
    nama: 'Moota', ico: 'database', host: 'app.moota.co',
    api: 'https://api.moota.co', daftar: 'https://moota.co', tarik: true,
    catatan: 'API resmi Moota v2 (bank & mutation) + webhook. Token dibuat di dashboard Moota → Integrasi → Token.'
  },
  mutasibank: {
    nama: 'MutasiBank', ico: 'database', host: 'app.mutasibank.co.id',
    api: 'https://app.mutasibank.co.id', daftar: 'https://app.mutasibank.co.id', tarik: false,
    catatan: 'MutasiBank mengirim mutasi ke webhook billing. API tarik mutasi tidak dipublikasikan, '
      + 'jadi gunakan Webhook + Token Secret (status tes = keterjangkauan host, bukan klaim API).'
  },
  mesinotomatis: {
    nama: 'Mesin Otomatis', ico: 'database', host: 'mesinotomatis.com',
    api: 'https://mesinotomatis.com', daftar: 'https://mesinotomatis.com', tarik: false,
    catatan: 'Mesin Otomatis (cek mutasi otomatis) mengirim notifikasi mutasi ke webhook billing. '
      + 'Format API-nya memerlukan dokumentasi akun; gunakan Webhook + Token Secret.'
  },
  generik: {
    nama: 'Webhook Bank (Generik)', ico: 'globe', host: '',
    api: '', daftar: '', tarik: false,
    catatan: 'Vendor/bank lain yang bisa mengirim POST JSON ke webhook billing. Tidak ada API tarik.'
  }
};

const VENDOR_KEYS = Object.keys(VENDOR);

/** Kunci vendor valid (fallback 'moota'). */
function kunciVendor(v) {
  const k = String(v || '').toLowerCase();
  if (VENDOR[k]) return k;
  // Dukung nilai lama/alias berupa host.
  if (/moota/.test(k)) return 'moota';
  if (/mutasibank/.test(k)) return 'mutasibank';
  if (/mesin.?otomatis/.test(k)) return 'mesinotomatis';
  return 'moota';
}

/** Metadata vendor (nama, host, catatan, dst). */
function infoVendor(v) {
  return VENDOR[kunciVendor(v)] || VENDOR.moota;
}

/**
 * Base URL API efektif untuk satu integrasi:
 * kolom `base_url` (diisi admin) → default vendor → setting lama `moota.base_url`.
 */
function baseAkun(akun) {
  const dariBaris = String((akun && akun.base_url) || '').trim();
  if (dariBaris) return dariBaris.replace(/\/+$/, '');
  const v = infoVendor(akun && akun.vendor);
  if (v.api) return v.api.replace(/\/+$/, '');
  return String(getSetting('moota.base_url', 'https://api.moota.co') || '').replace(/\/+$/, '');
}

/** Vendor ini punya API tarik mutasi yang terverifikasi? */
function dukungTarik(akun) {
  return !!infoVendor(akun && akun.vendor).tarik;
}

/** Vendor ini punya API tarik mutasi yang terverifikasi? */
function dukungTarikVendor(vendor) {
  return !!infoVendor(vendor).tarik;
}

const TEXT_DEFAULT = MUTASI_TEXT_DEFAULT;
const PLACEHOLDER = ['{norek}', '{nominal}', '{remark}', '{saldo}', '{date}', '{mutasi_id}'];

/* ---------------------------------------------------------------- konfigurasi */

function daftar() {
  return db.prepare('SELECT * FROM integrasi_mutasi ORDER BY id').all();
}

function ambil(id) {
  return db.prepare('SELECT * FROM integrasi_mutasi WHERE id = ?').get(id) || null;
}

/**
 * Integrasi yang dipakai untuk panggilan API (token/tes) — aktif lebih dulu.
 * Tanpa argumen: integrasi aktif pertama dari vendor mana pun yang mendukung
 * penarikan mutasi, lalu integrasi aktif pertama.
 */
function akunAktif(vendor) {
  if (vendor) {
    return db.prepare('SELECT * FROM integrasi_mutasi WHERE vendor = ? AND status = 1 ORDER BY id LIMIT 1').get(vendor)
      || db.prepare('SELECT * FROM integrasi_mutasi WHERE vendor = ? ORDER BY id LIMIT 1').get(vendor)
      || null;
  }
  const semua = db.prepare('SELECT * FROM integrasi_mutasi WHERE status = 1 ORDER BY id').all();
  return semua.find(a => dukungTarikVendor(a.vendor)) || semua[0] || null;
}

/** Semua integrasi aktif (dipakai webhook tanpa kode: satu-satunya yang aktif). */
function akunAktifSemua() {
  return db.prepare('SELECT * FROM integrasi_mutasi WHERE status = 1 ORDER BY id').all();
}

function akunByKey(key) {
  const k = String(key || '').trim();
  if (!k) return null;
  return db.prepare('SELECT * FROM integrasi_mutasi WHERE webhook_key = ?').get(k) || null;
}

function keyBaru() {
  return crypto.randomBytes(10).toString('hex');
}

/** Token efektif: baris integrasi lebih dulu, lalu setting lama (kompatibilitas). */
function tokenAkun(akun) {
  return String((akun && akun.token) || getSetting('moota.token', '') || '').trim();
}

function secretAkun(akun) {
  return String((akun && akun.webhook_secret) || getSetting('moota.webhook_secret', '') || '').trim();
}

function teksMasuk(akun) {
  return String((akun && akun.text_masuk) || '').trim() || TEXT_DEFAULT.masuk;
}

function teksKeluar(akun) {
  return String((akun && akun.text_keluar) || '').trim() || TEXT_DEFAULT.keluar;
}

/* --------------------------------------------------------------- rekening */

/**
 * Simpan/segarkan daftar rekening vendor ke master `rekening_bank`.
 * Baris dicocokkan lewat kolom `kode_vendor` + `vendor` sehingga menarik ulang
 * mutasi berkali-kali tidak menggandakan rekening.
 *
 * @param {Array<{bank_id?:string,label?:string,nomor?:string,atas_nama?:string}>} daftar
 * @param {string} vendor
 * @returns {{dibuat:number, diperbarui:number, peta:Object<string,number>}}
 */
function sinkronBank(daftar, vendor = 'moota') {
  const hasil = { dibuat: 0, diperbarui: 0, peta: {} };
  for (const b of (Array.isArray(daftar) ? daftar : [])) {
    const kode = String((b && (b.bank_id || b.kode_vendor || b.id)) || '').trim();
    if (!kode) continue;
    const nama = String((b && (b.label || b.nama_bank || b.bank_type)) || 'Rekening').trim();
    const nomor = String((b && (b.nomor || b.account_number)) || '').trim();
    const atasNama = String((b && (b.atas_nama || b.username)) || '').trim();
    // Cocokkan lewat kode vendor; bila belum ada, cocokkan lewat NOMOR REKENING yang sama
    // (Moota bisa punya dua baris bank dengan akun yang sama → jangan gandakan master).
    const ada = db.prepare('SELECT id FROM rekening_bank WHERE kode_vendor = ? AND vendor = ?').get(kode, vendor)
      || (nomor ? db.prepare('SELECT id FROM rekening_bank WHERE nomor = ? AND vendor = ? ORDER BY id LIMIT 1').get(nomor, vendor) : null);
    if (ada) {
      db.prepare('UPDATE rekening_bank SET nama_bank = ?, nomor = ?, atas_nama = ?, kode_vendor = ?, vendor = ? WHERE id = ?')
        .run(nama, nomor, atasNama || '', kode, vendor, ada.id);
      hasil.diperbarui++;
      hasil.peta[kode] = ada.id;
    } else {
      const info = db.prepare(`INSERT INTO rekening_bank (nama_bank, nomor, atas_nama, kode_vendor, vendor, aktif)
        VALUES (?,?,?,?,?,1)`).run(nama, nomor, atasNama, kode, vendor);
      hasil.dibuat++;
      hasil.peta[kode] = Number(info.lastInsertRowid);
    }
  }
  return hasil;
}

/**
 * Tentukan `rekening_bank.id` untuk satu mutasi.
 * Urutan: id numerik yang sudah dikirim → kode bank vendor → objek `bank` di payload.
 */
function bankIdUntuk(b) {
  if (b.bank_id) return b.bank_id;
  const kode = String(b.kode_bank_vendor || '').trim();
  if (kode) {
    const row = db.prepare('SELECT id FROM rekening_bank WHERE kode_vendor = ? AND vendor = ?').get(kode, b.vendor);
    if (row) return row.id;
  }
  // Payload Moota menyertakan objek bank lengkap di setiap mutasi.
  const bank = b.mentah && b.mentah.bank;
  if (bank && typeof bank === 'object') {
    const peta = sinkronBank([{ ...bank, bank_id: kode || bank.bank_id || bank.token }], b.vendor);
    const id = peta.peta[kode] || Object.values(peta.peta)[0];
    if (id) return id;
  }
  return null;
}

/* -------------------------------------------------------------------- render */

/** Ganti placeholder {norek} {nominal} {remark} {saldo} {date} {mutasi_id}. */
function render(teks, ctx = {}) {
  const nilai = {
    norek: ctx.norek == null ? '' : String(ctx.norek),
    nominal: ctx.nominal == null ? '' : String(ctx.nominal),
    remark: ctx.remark == null ? '' : String(ctx.remark),
    saldo: ctx.saldo == null || ctx.saldo === '' ? '' : String(ctx.saldo),
    date: ctx.date == null ? '' : String(ctx.date),
    mutasi_id: ctx.mutasi_id == null ? '' : String(ctx.mutasi_id)
  };
  let out = String(teks == null ? '' : teks);
  for (const [k, v] of Object.entries(nilai)) {
    out = out.split(`{${k}}`).join(v);
  }
  return out;
}

/* ----------------------------------------------------------------- ip webhook */

/**
 * Token Secret webhook dari request.
 *
 * Diterima dari beberapa tempat karena setiap vendor/akun mengirim berbeda:
 *   - query `?token=` / `?secret=` / `?secret_token=`
 *   - header `X-Moota-Token`, `X-Webhook-Token`, `X-Mutasi-Token`,
 *     `X-Callback-Token`, atau `Authorization: Bearer <token>`
 *   - field body `token` / `secret_token` / `secretToken` / `secret`
 *
 * Kasus nyata: dashboard Moota punya kolom “Secret Token” terpisah dan bisa
 * mengirimkannya di body, sehingga pengecekan hanya-di-query/header membuat
 * webhook selalu 401 walaupun token di dashboard sudah benar.
 */
function tokenDariReq(req) {
  const q = (req && req.query) || {};
  const h = (req && req.headers) || {};
  const b = (req && req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
  const bearer = /^Bearer\s+(.+)$/i.exec(String(h.authorization || '').trim());
  const kandidat = [
    q.token, q.secret, q.secret_token, q.secretToken, q.webhook_token, q.key_token,
    h['x-moota-token'], h['x-webhook-token'], h['x-mutasi-token'], h['x-callback-token'], h['x-token'],
    bearer ? bearer[1].trim() : '',
    b.token, b.secret, b.secret_token, b.secretToken, b.webhook_token
  ];
  return kandidat.map(v => String(v == null ? '' : v).trim()).find(Boolean) || '';
}

/** Buang prefix IPv6-mapped dan spasi. */
function rapikanIp(v) {
  return String(v == null ? '' : v).trim().replace(/^::ffff:/i, '').replace(/^\[|\]$/g, '');
}

/** IP privat / loopback / link-local (bukan IP publik klien). */
function ipPrivat(ip) {
  const t = rapikanIp(ip);
  if (!t) return true;
  if (t === '::1' || t === '::') return true;
  const n = ipv4KeAngka(t);
  if (n == null) {
    // IPv6: anggap privat bila loopback/link-local/ULA.
    return /^f[cd]/i.test(t) || /^fe80/i.test(t);
  }
  const [a, b] = t.split('.').map(Number);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;  // CGNAT
  return false;
}

/** Rentang IP Cloudflare (edge) — dipakai untuk melewati hop CDN saat mencari IP klien. */
const RENTANG_CLOUDFLARE = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'
];

function ipCloudflare(ip) {
  const t = rapikanIp(ip);
  if (!t) return false;
  if (t.includes(':')) return /^(2400:cb00|2606:4700|2803:f800|2405:b500|2405:8100|2a06:98c0|2c0f:f248):/i.test(t);
  return RENTANG_CLOUDFLARE.some(r => cocokIp(t, r));
}

/**
 * IP klien yang bisa dipercaya di balik reverse proxy + CDN.
 *
 * Fakta yang diukur dari server live (jangan diubah tanpa mengukur ulang):
 *   xff = "103.55.37.42, 172.69.165.38", cf-connecting-ip = "103.55.37.42", socket = 127.0.0.1
 *   → Cloudflare mengisi `CF-Connecting-IP` dengan IP klien asli dan **menolak**
 *     permintaan yang mencoba memalsukannya (Cloudflare error 1000); Caddy
 *     menambahkan IP edge Cloudflare di kanan `X-Forwarded-For`.
 *
 * Aturan:
 *  1. Bila hop langsung (socket / entri XFF terkanan) adalah IP Cloudflare dan ada
 *     `CF-Connecting-IP`, pakai header itu — itu satu-satunya nilai yang tidak bisa
 *     dipalsukan klien.
 *  2. Selain itu, telusuri XFF dari KANAN ke KIRI, lewati IP privat DAN IP Cloudflare;
 *     entri publik pertama yang ditemukan adalah klien sebenarnya (entri palsu selalu
 *     berada di kiri karena proxy menambahkan di kanan).
 *  3. Bila semua privat, pakai entri terakhir.
 *
 * Tanpa aturan ini whitelist IP webhook tidak ada artinya: request dengan
 * `curl -H 'X-Forwarded-For: <ip whitelist>'` sudah terbukti lolos sebelum perbaikan.
 */
function ipPemanggil(req) {
  const headers = (req && req.headers) || {};
  const rantai = String(headers['x-forwarded-for'] || '')
    .split(',').map(rapikanIp).filter(Boolean);
  const socket = rapikanIp((req && req.socket && req.socket.remoteAddress) || (req && req.ip) || '');
  const hopLangsung = socket || (rantai.length ? rantai[rantai.length - 1] : '');
  const cf = rapikanIp(headers['cf-connecting-ip'] || '');

  if (cf && ipCloudflare(hopLangsung || (rantai.length ? rantai[rantai.length - 1] : ''))) return cf;

  for (let i = rantai.length - 1; i >= 0; i--) {
    const ip = rantai[i];
    if (ipPrivat(ip) || ipCloudflare(ip)) continue;
    return ip;
  }
  if (socket && !ipPrivat(socket)) return socket;
  return rantai.length ? rantai[rantai.length - 1] : (socket || cf);
}

/** Semua IP pada rantai (untuk keterangan/log saat webhook ditolak). */
function rantaiIp(req) {
  const headers = (req && req.headers) || {};
  const daftar = String(headers['x-forwarded-for'] || '').split(',').map(rapikanIp).filter(Boolean);
  const socket = rapikanIp((req && req.socket && req.socket.remoteAddress) || (req && req.ip) || '');
  if (socket && daftar[daftar.length - 1] !== socket) daftar.push(socket);
  return daftar;
}

/** Ringkasan header IP untuk diagnosa (tanpa membocorkan header lain). */
function ringkasHeaderIp(req) {
  const h = (req && req.headers) || {};
  return {
    xff: String(h['x-forwarded-for'] || ''),
    cf: String(h['cf-connecting-ip'] || ''),
    real: String(h['x-real-ip'] || ''),
    socket: rapikanIp((req && req.socket && req.socket.remoteAddress) || '')
  };
}

function ipv4KeAngka(ip) {
  const p = String(ip).split('.');
  if (p.length !== 4) return null;
  let n = 0;
  for (const bag of p) {
    const v = Number(bag);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    n = (n * 256) + v;
  }
  return n;
}

function cocokIp(ip, aturan) {
  const a = String(aturan || '').trim();
  if (!a) return false;
  if (a === ip) return true;
  if (a.includes('/')) {
    const [dasar, bitRaw] = a.split('/');
    const bit = Number(bitRaw);
    const nIp = ipv4KeAngka(ip);
    const nDasar = ipv4KeAngka(dasar);
    if (nIp == null || nDasar == null || !Number.isInteger(bit) || bit < 0 || bit > 32) return false;
    if (bit === 0) return true;
    const mask = (0xffffffff << (32 - bit)) >>> 0;
    return ((nIp & mask) >>> 0) === ((nDasar & mask) >>> 0);
  }
  return false;
}

/**
 * Webhook hanya boleh dipanggil dari IP pada whitelist bila Pembatasan IP = wajib.
 * @returns {{ok:boolean, ip:string, alasan?:string}}
 */
function ipDiizinkan(akun, ip) {
  const ipBersih = String(ip || '').replace(/^::ffff:/, '');
  if (!Number(akun && akun.batasi_ip)) return { ok: true, ip: ipBersih };
  const daftarIp = String((akun && akun.whitelist_ip) || '')
    .split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
  if (!daftarIp.length) {
    return { ok: false, ip: ipBersih, alasan: 'Pembatasan IP aktif tetapi Whitelist IP kosong — semua permintaan ditolak.' };
  }
  if (daftarIp.some(a => cocokIp(ipBersih, a))) return { ok: true, ip: ipBersih };
  return { ok: false, ip: ipBersih, alasan: `IP ${ipBersih || 'tidak dikenal'} tidak ada di whitelist webhook.` };
}

/* ---------------------------------------------------------------- mutasi rows */

/** Normalisasi payload vendor menjadi bentuk internal. */
function parseBaris(row, akun) {
  const r = row || {};
  const ambil = (...kunci) => {
    for (const k of kunci) {
      if (r[k] !== undefined && r[k] !== null && String(r[k]).trim() !== '') return r[k];
    }
    return '';
  };
  const tipeRaw = String(ambil('tipe', 'type', 'jenis') || '').toUpperCase();
  const tipe = /^(DB|DR|KELUAR|OUT|DEBIT)$/.test(tipeRaw) ? 'keluar' : 'masuk';
  // Nominal vendor bisa berupa string desimal ("210038.00" — format Moota).
  // WAJIB lewat toRupiah(): toInt('210038.00') = 21003800 (100× terlalu besar).
  const nominal = Math.abs(util.toRupiah(ambil('nominal', 'amount', 'jumlah', 'kredit', 'debit')));
  const tanggal = String(ambil('date', 'tanggal', 'transaction_date') || '').slice(0, 10)
    || new Date().toISOString().slice(0, 10);
  const ref = String(ambil('mutasi_id', 'id', 'mutation_id', 'ref', 'referensi') || '');
  const bankRaw = ambil('bank_id', 'bankId', 'rekening_id');
  const saldoRaw = ambil('saldo', 'balance');
  return {
    vendor: (akun && akun.vendor) || 'moota',
    ref,
    bank_id: bankRaw === '' ? null : Number(bankRaw) || null,
    kode_bank_vendor: String(bankRaw === '' ? '' : bankRaw),
    norek: String(ambil('norek', 'account_number', 'no_rekening', 'rekening') || ''),
    saldo: saldoRaw === '' ? '' : util.toRupiah(saldoRaw),
    nominal,
    tipe,
    tanggal,
    remark: String(ambil('remark', 'description', 'note', 'keterangan', 'berita') || ''),
    mentah: r
  };
}

/**
 * Tagihan yang cocok dengan nominal mutasi.
 * Dicocokkan dengan sisa tagihan, dan (bila kode unik aktif) sisa + kode unik —
 * sesuai cara kerja Moota: pelanggan transfer total tagihan termasuk kode unik.
 */
function cariTagihan(nominal) {
  const jumlah = util.toInt(nominal);
  if (!jumlah) return [];
  const rows = db.prepare(`SELECT t.*, l.kode_unik AS unik_layanan, l.kode_unik_aktif, p.nama AS pelanggan
      FROM tagihan t JOIN pelanggan p ON p.id = t.pelanggan_id LEFT JOIN layanan l ON l.id = t.layanan_id
      WHERE t.status IN ('belum','sebagian') AND (t.total - t.dibayar) > 0
      ORDER BY t.jatuh_tempo, t.id`).all();
  return rows.filter(t => {
    const sisa = Number(t.total) - Number(t.dibayar);
    if (sisa === jumlah) return true;
    // Tagihan lama (sebelum kode unik masuk total) belum memuat kode unik,
    // jadi nominal transfer = sisa + kode unik layanan. Tagihan baru sudah
    // memuatnya di total (tagihan.kode_unik > 0) dan cocok lewat `sisa`.
    if (Number(t.kode_unik || 0) > 0) return false;
    const unik = Number(t.kode_unik_aktif) === 1 ? Number(t.unik_layanan || 0) : 0;
    return unik > 0 && sisa + unik === jumlah;
  });
}

function nomorWa(akun) {
  return String((akun && akun.no_wa) || '')
    .split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
}

/**
 * Proses satu (atau beberapa) baris mutasi: catat, ubah status tagihan bila
 * nominal cocok, lalu kirim WhatsApp sesuai Text Pemasukan / Text Pengeluaran.
 *
 * @param {{akun:object, baris:Array<object>}} opts
 */
async function proses({ akun, baris }) {
  const hasil = { dicatat: 0, dilewati: 0, tagihan: [], ganda: [], wa: [] };
  if (!akun) return { ok: false, message: 'Integrasi mutasi tidak ditemukan.', ...hasil };
  for (const raw of (Array.isArray(baris) ? baris : [baris])) {
    const b = parseBaris(raw, akun);
    if (!b.nominal) { hasil.dilewati++; continue; }
    const referensi = b.ref ? `${akun.vendor}:${b.ref}` : `mutasi:${Date.now()}-${hasil.dicatat}`;
    if (b.ref && db.prepare('SELECT id FROM mutasi_bank WHERE referensi = ?').get(referensi)) {
      hasil.dilewati++;
      continue;
    }
    const info = db.prepare(`INSERT INTO mutasi_bank (bank_id, tanggal, tipe, jumlah, keterangan, referensi, sumber, created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(bankIdUntuk(b), b.tanggal, b.tipe, b.nominal, b.remark, referensi, akun.vendor, nowISO());
    hasil.dicatat++;
    const mutasiId = Number(info.lastInsertRowid);
    b.mutasi_id = b.ref || mutasiId;

    /* ------------------------------------------------- auto ubah status tagihan */
    if (Number(akun.auto_status) && b.tipe === 'masuk') {
      const kandidat = cariTagihan(b.nominal);
      if (kandidat.length === 1) {
        const t = kandidat[0];
        const sisa = Number(t.total) - Number(t.dibayar);
        const metode = db.prepare("SELECT id FROM metode_pembayaran WHERE kode='transfer'").get();
        const out = billing.bayar(t.id, {
          jumlah: sisa, metode_id: metode ? metode.id : null, referensi,
          tanggal: b.tanggal, mutasi_id: mutasiId, user_nama: `webhook ${akun.vendor}`,
          catatan: `Rekonsiliasi otomatis mutasi ${akun.vendor}`
        });
        if (out.ok) {
          hasil.tagihan.push({ nomor: t.nomor, pelanggan: t.pelanggan, jumlah: sisa });
          if (out.lunas_layanan) {
            try { await require('./isolir').setelahBayar(out.layanan_id, `mutasi ${akun.vendor}`); } catch (e) { /* dicatat di log */ }
            // Profil PPPoE kembali ke profil paket setelah tagihan lunas.
            try { await require('./profil-lunas').setelahLunas(out.tagihan_id, { actor: `mutasi ${akun.vendor}` }); } catch (e) { /* dicatat di log */ }
          }
          try {
            await require('./notif').eventPembayaran(out.tagihan_id, { provider: akun.vendor, jumlah: out.dibayar, ref: referensi });
          } catch (e) { /* opsional */ }
        }
      } else if (kandidat.length > 1) {
        hasil.ganda.push({ nominal: b.nominal, jumlah: kandidat.length });
        util.logIntegrasi(akun.vendor, 'mutasi ganda', 'gagal',
          `Nominal ${b.nominal} cocok dengan ${kandidat.length} tagihan — cek manual`, referensi, 0);
      }
    }

    /* ------------------------------------------------------- notifikasi WhatsApp */
    const tujuanWa = nomorWa(akun);
    if (Number(akun.kirim_wa) && tujuanWa.length) {
      const dasar = b.tipe === 'masuk' ? teksMasuk(akun) : teksKeluar(akun);
      let pesan = render(dasar, b);
      const dobel = hasil.ganda.find(g => g.nominal === b.nominal);
      if (dobel) pesan += `\n\n⚠️ Nominal ${dobel.nominal} cocok dengan ${dobel.jumlah} tagihan. Mohon cek manual.`;
      for (const nomor of tujuanWa) {
        const out = await wa.send(nomor, pesan, { tujuan: 'pembayaran', kejadian: 'pembayaran_gateway' });
        hasil.wa.push({ nomor, ok: !!out.ok, message: out.message });
      }
    }
  }

  const ringkas = [
    `${hasil.dicatat} mutasi dicatat`,
    hasil.tagihan.length ? `${hasil.tagihan.length} tagihan lunas otomatis` : '',
    hasil.ganda.length ? `${hasil.ganda.length} nominal ganda perlu dicek` : '',
    hasil.wa.length ? `WA ${hasil.wa.filter(w => w.ok).length}/${hasil.wa.length} terkirim` : ''
  ].filter(Boolean).join(' · ');

  db.prepare('UPDATE integrasi_mutasi SET terakhir_at = ?, terakhir_pesan = ? WHERE id = ?')
    .run(nowISO(), ringkas.slice(0, 300), akun.id);
  util.logIntegrasi(akun.vendor, 'webhook mutasi', 'ok', ringkas.slice(0, 400), akun.webhook_key || '', 0);
  return { ok: true, message: ringkas, ...hasil };
}

function tandaiPesan(id, pesan) {
  try {
    db.prepare('UPDATE integrasi_mutasi SET terakhir_at = ?, terakhir_pesan = ? WHERE id = ?')
      .run(nowISO(), String(pesan || '').slice(0, 300), id);
  } catch (e) { /* opsional */ }
}

module.exports = {
  VENDOR, VENDOR_KEYS, kunciVendor, infoVendor, baseAkun, dukungTarik, dukungTarikVendor,
  akunAktifSemua, TEXT_DEFAULT, PLACEHOLDER,
  daftar, ambil, akunAktif, akunByKey, keyBaru, tokenAkun, secretAkun, teksMasuk, teksKeluar,
  render, tokenDariReq, ipPemanggil, rantaiIp, ringkasHeaderIp, ipPrivat, ipCloudflare, rapikanIp, ipDiizinkan, cocokIp, parseBaris, cariTagihan, nomorWa, proses, tandaiPesan,
  sinkronBank, bankIdUntuk
};

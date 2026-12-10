'use strict';

/**
 * Pencegahan **data ganda** di seluruh formulir input aplikasi.
 *
 * Aturan umum: saat menambah/mengubah data, nilai yang bersifat identitas
 * (No WhatsApp, email, nomor identitas, kode, username, nama master, …) tidak
 * boleh dipakai data lain. Bila bentrok, penyimpanan DITOLAK dengan keterangan
 * “<label> sudah digunakan …” beserta tautan ke data yang sudah ada.
 *
 * Pemakaian:
 *   const dup = require('../lib/duplikat');
 *   const tolak = dup.periksa('pelanggan', b, { id: p.id });
 *   if (tolak) return auth.go(res, '/admin/pelanggan', '', tolak.pesan);
 *
 * Atau untuk satu nilai saja:
 *   dup.cek({ tabel: 'pelanggan', kolom: 'telepon', nilai, label: 'No WhatsApp', id })
 *
 * `periksa()` mengembalikan `null` bila tidak ada duplikat, atau objek
 * `{ pesan, tabel, kolom, baris, href }`.
 */

const { db } = require('../db');

/* --------------------------------------------------------------- normalisasi */

/** Normalisasi nomor telepon/WhatsApp ke bentuk 62xxxxxxxxxx agar 0811… = 62811… */
function normalTelepon(nilai) {
  let p = String(nilai || '').replace(/[^\d+]/g, '');
  if (!p) return '';
  if (p.startsWith('+')) p = p.slice(1);
  if (p.startsWith('0')) p = '62' + p.slice(1);
  else if (p.startsWith('8')) p = '62' + p;
  return p;
}

/** Normalisasi teks untuk perbandingan: trim, spasi berlebih & huruf kecil. */
function normalTeks(nilai) {
  return String(nilai == null ? '' : nilai).trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Email: huruf kecil, tanpa spasi. */
function normalEmail(nilai) {
  return String(nilai || '').trim().toLowerCase();
}

/** Serial / kode: tanpa spasi & huruf kecil (serial ONT sering ditulis beda kapital). */
function normalKode(nilai) {
  return String(nilai || '').replace(/\s+/g, '').toLowerCase();
}

/* ------------------------------------------------------------------- katalog */

/**
 * Daftar kolom identitas per tabel.
 * `kolom` (string|array) = kolom yang dibandingkan; `label` = sebutan pada pesan;
 * `jenis` = cara normalisasi (`telepon|email|teks|kode`);
 * `href` = tautan ke data yang sudah ada; `kosongBoleh` = nilai kosong dilewati.
 */
const IDENTITAS = {
  pelanggan: [
    { kolom: 'telepon', label: 'No WhatsApp', jenis: 'telepon', href: (r) => `/admin/pelanggan/${r.id}` },
    { kolom: 'email', label: 'Email', jenis: 'email', href: (r) => `/admin/pelanggan/${r.id}` },
    { kolom: 'nomor_identitas', label: 'Nomor identitas', jenis: 'kode', href: (r) => `/admin/pelanggan/${r.id}` },
    { kolom: 'kode', label: 'Kode pelanggan', jenis: 'kode', href: (r) => `/admin/pelanggan/${r.id}` }
  ],
  layanan: [
    { kolom: 'kode', label: 'No. layanan', jenis: 'kode', href: (r) => `/admin/layanan/${r.id}` },
    { kolom: 'pppoe_user', label: 'User Mikrotik / PPPoE', jenis: 'kode', href: (r) => `/admin/layanan/${r.id}` },
    { kolom: 'serial_number', label: 'Serial number ONT', jenis: 'kode', href: (r) => `/admin/layanan/${r.id}` },
    { kolom: 'ip_statis', label: 'IP statis', jenis: 'kode', href: (r) => `/admin/layanan/${r.id}` }
  ],
  olt: [
    { kolom: 'nama', label: 'Nama OLT', jenis: 'teks', href: (r) => `/admin/olt/${r.id}` },
    { kolom: 'host', label: 'Host / IP OLT', jenis: 'kode', href: (r) => `/admin/olt/${r.id}` }
  ],
  mikrotik: [
    { kolom: 'nama', label: 'Nama router', jenis: 'teks', href: (r) => `/admin/mikrotik/${r.id}` },
    { kolom: 'host', label: 'Host / IP router', jenis: 'kode', href: (r) => `/admin/mikrotik/${r.id}` }
  ],
  fider: [
    { kolom: 'nama', label: 'Nama fider', jenis: 'teks', href: (r) => `/admin/fider/${r.id}` },
    { kolom: 'kode', label: 'Kode fider', jenis: 'kode', href: (r) => `/admin/fider/${r.id}` }
  ],
  odc: [
    { kolom: 'kode', label: 'Kode ODC', jenis: 'kode', href: (r) => `/admin/odc/${r.id}` },
    { kolom: 'nama', label: 'Nama ODC', jenis: 'teks', href: (r) => `/admin/odc/${r.id}` }
  ],
  odp: [
    { kolom: 'kode', label: 'Kode ODP', jenis: 'kode', href: (r) => `/admin/odp/${r.id}` },
    { kolom: 'nama', label: 'Nama ODP', jenis: 'teks', href: (r) => `/admin/odp/${r.id}` }
  ],
  area: [
    { kolom: 'kode_area', label: 'Kode area', jenis: 'kode', href: (r) => `/admin/area/${r.id}` },
    { kolom: 'nama', label: 'Nama area', jenis: 'teks', href: (r) => `/admin/area/${r.id}` }
  ],
  operator: [
    { kolom: 'nama', label: 'Nama operator', jenis: 'teks', href: (r) => `/admin/operator?edit=${r.id}` },
    { kolom: 'telepon', label: 'No HP operator', jenis: 'telepon', href: (r) => `/admin/operator?edit=${r.id}` },
    { kolom: 'email', label: 'Email operator', jenis: 'email', href: (r) => `/admin/operator?edit=${r.id}` }
  ],
  users: [
    { kolom: 'username', label: 'Username', jenis: 'teks', href: (r) => `/admin/pengguna/${r.id}/edit` },
    { kolom: 'email', label: 'Email', jenis: 'email', href: (r) => `/admin/pengguna/${r.id}/edit` },
    { kolom: 'telepon', label: 'No HP', jenis: 'telepon', href: (r) => `/admin/pengguna/${r.id}/edit` },
    { kolom: 'nik', label: 'NIK karyawan', jenis: 'kode', href: (r) => `/admin/karyawan/${r.id}` }
  ],
  sales: [
    { kolom: 'nama', label: 'Nama sales', jenis: 'teks', href: (r) => `/admin/penjualan/sales?edit=${r.id}` },
    { kolom: 'kode', label: 'Kode sales', jenis: 'kode', href: (r) => `/admin/penjualan/sales?edit=${r.id}` },
    { kolom: 'telepon', label: 'No HP sales', jenis: 'telepon', href: (r) => `/admin/penjualan/sales?edit=${r.id}` }
  ],
  mitra: [
    { kolom: 'nama', label: 'Nama mitra', jenis: 'teks', href: (r) => `/admin/penjualan/mitra?edit=${r.id}` },
    { kolom: 'kode', label: 'Kode mitra', jenis: 'kode', href: (r) => `/admin/penjualan/mitra?edit=${r.id}` },
    { kolom: 'telepon', label: 'No HP mitra', jenis: 'telepon', href: (r) => `/admin/penjualan/mitra?edit=${r.id}` }
  ],
  inventaris_item: [
    { kolom: 'kode', label: 'Kode barang', jenis: 'kode', href: (r) => `/admin/inventaris/${r.id}` },
    { kolom: 'nama', label: 'Nama barang', jenis: 'teks', href: (r) => `/admin/inventaris/${r.id}` },
    { kolom: 'serial', label: 'Serial barang', jenis: 'kode', href: (r) => `/admin/inventaris/${r.id}` }
  ],
  wa_akun: [
    { kolom: 'nomor', label: 'Nomor WhatsApp akun', jenis: 'telepon', href: (r) => `/admin/integrasi/whatsapp?edit=${r.id}` }
  ],
  /* ------------------------------------------------------------- master */
  paket: [{ kolom: 'nama', label: 'Nama paket', jenis: 'teks', href: (r) => `/admin/master?tabel=paket&edit=${r.id}` }],
  status_pelanggan: [{ kolom: 'nama', label: 'Nama status', jenis: 'teks', href: (r) => `/admin/master?tabel=status_pelanggan&edit=${r.id}` }],
  jenis_pelanggan: [{ kolom: 'nama', label: 'Nama jenis pelanggan', jenis: 'teks', href: (r) => `/admin/master?tabel=jenis_pelanggan&edit=${r.id}` }],
  jenis_identitas: [{ kolom: 'nama', label: 'Nama jenis identitas', jenis: 'teks', href: (r) => `/admin/master?tabel=jenis_identitas&edit=${r.id}` }],
  media_koneksi: [{ kolom: 'nama', label: 'Nama media koneksi', jenis: 'teks', href: (r) => `/admin/master?tabel=media_koneksi&edit=${r.id}` }],
  rekening_bank: [{ kolom: ['nama_bank', 'nomor'], label: 'Rekening bank (bank + nomor)', jenis: 'teks', href: (r) => `/admin/master?tabel=rekening_bank&edit=${r.id}` }],
  metode_pembayaran: [
    { kolom: 'nama', label: 'Nama metode pembayaran', jenis: 'teks', href: (r) => `/admin/master?tabel=metode_pembayaran&edit=${r.id}` },
    { kolom: 'kode', label: 'Kode metode pembayaran', jenis: 'kode', href: (r) => `/admin/master?tabel=metode_pembayaran&edit=${r.id}` }
  ],
  kategori_barang: [{ kolom: 'nama', label: 'Nama kategori', jenis: 'teks', href: (r) => `/admin/master?tabel=kategori_barang&edit=${r.id}` }],
  brand: [{ kolom: 'nama', label: 'Nama brand', jenis: 'teks', href: (r) => `/admin/master?tabel=brand&edit=${r.id}` }],
  model_barang: [{ kolom: ['brand_id', 'nama'], label: 'Model pada brand tersebut', jenis: 'teks', href: (r) => `/admin/master?tabel=model_barang&edit=${r.id}` }],
  satuan: [{ kolom: 'nama', label: 'Nama satuan', jenis: 'teks', href: (r) => `/admin/master?tabel=satuan&edit=${r.id}` }],
  gudang: [
    { kolom: 'nama', label: 'Nama gudang', jenis: 'teks', href: (r) => `/admin/master?tabel=gudang&edit=${r.id}` },
    { kolom: 'kode', label: 'Kode gudang', jenis: 'kode', href: (r) => `/admin/master?tabel=gudang&edit=${r.id}` }
  ],
  wa_template: [{ kolom: 'kode', label: 'Kode template', jenis: 'kode', href: (r) => `/admin/integrasi/whatsapp/template?tpl=${encodeURIComponent(r.kode)}` }],
  konten: [{ kolom: 'slug', label: 'Slug konten', jenis: 'kode', href: (r) => `/admin/master?tabel=konten&edit=${r.id}` }],
  tipe_mutasi: [
    { kolom: 'kode', label: 'Kode tipe mutasi', jenis: 'kode', href: (r) => `/admin/master?tabel=tipe_mutasi&edit=${r.id}` },
    { kolom: 'nama', label: 'Nama tipe mutasi', jenis: 'teks', href: (r) => `/admin/master?tabel=tipe_mutasi&edit=${r.id}` }
  ],
  stok_transaksi: [{ kolom: 'nomor', label: 'Nomor transaksi stok', jenis: 'kode', href: (r) => `/admin/master/mutasi-stok?edit=${r.id}` }],
  kategori_keuangan: [
    { kolom: 'kode', label: 'Kode kategori kas', jenis: 'kode', href: (r) => `/admin/master?tabel=kategori_keuangan&edit=${r.id}` },
    { kolom: 'nama', label: 'Nama kategori kas', jenis: 'teks', href: (r) => `/admin/master?tabel=kategori_keuangan&edit=${r.id}` }
  ],
  topik_lapor: [
    { kolom: 'kode', label: 'Kode topik laporan', jenis: 'kode', href: (r) => `/admin/master?tabel=topik_lapor&edit=${r.id}` },
    { kolom: 'nama', label: 'Nama topik laporan', jenis: 'teks', href: (r) => `/admin/master?tabel=topik_lapor&edit=${r.id}` }
  ],
  alasan_hapus_pelanggan: [{ kolom: 'nama', label: 'Alasan hapus pelanggan', jenis: 'teks', href: (r) => `/admin/master?tabel=alasan_hapus_pelanggan&edit=${r.id}` }],
  departemen: [{ kolom: 'nama', label: 'Nama departemen', jenis: 'teks', href: (r) => `/admin/master?tabel=departemen&edit=${r.id}` }],
  jabatan: [{ kolom: 'nama', label: 'Nama jabatan', jenis: 'teks', href: (r) => `/admin/master?tabel=jabatan&edit=${r.id}` }],
  perangkat: [
    { kolom: 'nama', label: 'Nama perangkat', jenis: 'teks', href: (r) => `/admin/master?tabel=perangkat&edit=${r.id}` },
    { kolom: 'serial', label: 'Serial perangkat', jenis: 'kode', href: (r) => `/admin/master?tabel=perangkat&edit=${r.id}` }
  ]
};

/** Tabel yang boleh diperiksa (mencegah nama tabel liar masuk ke SQL). */
function tabelSah(tabel) {
  const t = String(tabel || '').trim();
  return Object.prototype.hasOwnProperty.call(IDENTITAS, t) ? t : '';
}

function nilaiKolom(data, kolom) {
  if (Array.isArray(kolom)) return kolom.map(k => String(data[k] == null ? '' : data[k]).trim()).join(' ').trim();
  return String(data[kolom] == null ? '' : data[kolom]).trim();
}

function normal(nilai, jenis) {
  if (jenis === 'telepon') return normalTelepon(nilai);
  if (jenis === 'email') return normalEmail(nilai);
  if (jenis === 'kode') return normalKode(nilai);
  return normalTeks(nilai);
}

/** Apakah tabel benar-benar punya kolom tersebut (DB lama bisa belum punya). */
const cacheKolom = new Map();
function punyaKolom(tabel, kolom) {
  const kunci = `${tabel}.${kolom}`;
  if (cacheKolom.has(kunci)) return cacheKolom.get(kunci);
  let ada = false;
  try {
    ada = db.prepare(`PRAGMA table_info(${tabel})`).all().some(c => String(c.name) === String(kolom));
  } catch (e) { ada = false; }
  cacheKolom.set(kunci, ada);
  return ada;
}

/**
 * Cek satu nilai identitas.
 * @param {{tabel:string, kolom:string, nilai:any, label?:string, jenis?:string,
 *          id?:number, href?:Function|string, tambahan?:string, satuBaris?:boolean}} o
 * @returns {null|{pesan:string, tabel:string, kolom:string, baris:object, href:string}}
 */
function cek(o = {}) {
  const tabel = tabelSah(o.tabel);
  if (!tabel) return null;
  const kolom = o.kolom;
  const label = o.label || kolom;
  const jenis = o.jenis || 'teks';
  const mentah = o.nilai;
  const acuan = normal(mentah, jenis);
  if (!acuan) return null; // nilai kosong tidak dianggap duplikat
  const daftarKolom = Array.isArray(kolom) ? kolom : [kolom];
  if (daftarKolom.some(k => !punyaKolom(tabel, k))) return null;

  // Ambil kandidat: filter ringan di SQL (LIKE untuk teks) lalu bandingkan hasil normalisasi.
  let sql = `SELECT * FROM ${tabel}`;
  const params = [];
  const kondisi = [];
  if (o.id) { kondisi.push('id <> ?'); params.push(Number(o.id) || 0); }
  const nilaiPertama = normal(String(mentah).split(' ')[0] || '', jenis);
  if (jenis === 'telepon') {
    /* Nomor bisa tersimpan 08xx / 628xx / +62… — prefiksnya berbeda sehingga
       pembanding harus memakai 7 digit TERAKHIR dari angka mentah (tanpa konversi
       prefiks), lalu kesamaan penuh dipastikan lewat normalTelepon() di bawah. */
    const digitMentah = String(mentah || '').replace(/[^\d]/g, '');
    const ekor = digitMentah.slice(-7) || String(acuan).slice(-7);
    kondisi.push(`REPLACE(REPLACE(REPLACE(REPLACE(${daftarKolom[0]}, ' ', ''), '-', ''), '+', ''), '.', '') LIKE ?`);
    params.push(`%${ekor}%`);
  } else if (nilaiPertama) {
    kondisi.push(`${daftarKolom[0]} LIKE ?`);
    params.push(`%${String(mentah).trim().split(' ')[0]}%`);
  }
  if (kondisi.length) sql += ' WHERE ' + kondisi.join(' AND ');
  let rows = [];
  try { rows = db.prepare(sql).all(...params); } catch (e) { rows = []; }

  const cocok = rows.find(r => normal(nilaiKolom(r, kolom), jenis) === acuan);
  if (!cocok) return null;

  const href = typeof o.href === 'function' ? o.href(cocok)
    : (o.href || (IDENTITAS[tabel].find(x => x.kolom === kolom) || {}).href || null);
  const tautan = href ? (typeof href === 'function' ? href(cocok) : href) : '';
  const keterangan = o.tambahan || deskripsiBaris(tabel, cocok);
  const pesan = `${label} ${String(mentah).trim()} sudah digunakan${keterangan ? ` oleh ${keterangan}` : ''}. `
    + 'Gunakan data yang sudah ada atau masukkan nilai lain.';
  return { pesan, tabel, kolom: Array.isArray(kolom) ? kolom.join('+') : kolom, baris: cocok, href: tautan };
}

/** Keterangan singkat baris yang sudah ada (nama pelanggan, kode, dsb.). */
function deskripsiBaris(tabel, baris) {
  if (!baris) return '';
  const bagian = [];
  const nama = baris.nama || baris.nama_bank || baris.judul || baris.username || '';
  if (nama) bagian.push(nama);
  if (baris.kode) bagian.push(`kode ${baris.kode}`);
  if (baris.kode_area) bagian.push(`kode area ${baris.kode_area}`);
  if (baris.nomor) bagian.push(`nomor ${baris.nomor}`);
  if (baris.telepon) bagian.push(`No HP ${baris.telepon}`);
  if (baris.slug) bagian.push(`slug ${baris.slug}`);
  if (baris.kode && baris.nama && tabel === 'pelanggan') return `${baris.nama} (${baris.kode})`;
  return bagian.length ? bagian.join(' · ') : `data #${baris.id}`;
}

/** Pesan untuk flash: sertakan tautan ke data yang sudah ada bila ada. */
function pesanLengkap(hasil, base = '') {
  if (!hasil) return '';
  if (!hasil.href) return hasil.pesan;
  return `${hasil.pesan} Lihat data: ${base}${hasil.href}`;
}

/**
 * Periksa SEMUA kolom identitas pada satu tabel sekaligus.
 * @param {string} tabel
 * @param {object} data isian form (bisa berisi nama kolom berbeda dari tabel)
 * @param {{id?:number, peta?:object, lewati?:string[], href?:Function}} [opsi]
 *   `peta` = pemetaan nama field form → kolom tabel (mis. { telepon: 'no_wa' }).
 * @returns {null|{pesan:string, tabel:string, kolom:string, baris:object, href:string}}
 */
function periksa(tabel, data = {}, opsi = {}) {
  const t = tabelSah(tabel);
  if (!t) return null;
  const lewati = new Set((opsi.lewati || []).map(String));
  const peta = opsi.peta || {};
  for (const aturan of IDENTITAS[t]) {
    const kunci = Array.isArray(aturan.kolom) ? aturan.kolom[0] : aturan.kolom;
    if (lewati.has(aturan.kolom) || lewati.has(kunci)) continue;
    const sumberKey = Object.keys(peta).find(k => peta[k] === aturan.kolom || peta[k] === kunci) || kunci;
    const nilai = Array.isArray(aturan.kolom)
      ? aturan.kolom.map(k => data[k])
      : (data[kunci] != null ? data[kunci] : data[sumberKey]);
    const hasil = cek({
      tabel: t, kolom: aturan.kolom, nilai: Array.isArray(nilai) ? nilai.join(' ') : nilai,
      label: aturan.label, jenis: aturan.jenis,
      id: opsi.id, href: opsi.href || aturan.href
    });
    if (hasil) return hasil;
  }
  return null;
}

module.exports = {
  IDENTITAS, cek, periksa, pesanLengkap, normalTelepon, normalTeks, normalEmail, normalKode, tabelSah
};

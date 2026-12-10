'use strict';

/**
 * **Konten website publik** (`situs_konten`) — semua yang tampil di halaman
 * depan bisa diubah/ditambah/dihapus admin tanpa mengedit kode.
 *
 * Satu baris = satu item. `jenis` menentukan kelompoknya:
 *
 * | jenis           | isi                                                          |
 * |-----------------|--------------------------------------------------------------|
 * | `banner`        | banner besar di atas halaman (gambar + judul + sub + cta)    |
 * | `ikon`          | ikon layanan cepat (Internet, Gamer, Promo, …)               |
 * | `langkah`       | langkah “Cara Berlangganan” (nomor, teks, tombol)            |
 * | `menu`          | menu utama header (judul, link)                              |
 * | `submenu`       | sub-menu (induk = id menu)                                   |
 * | `topbar`        | tab kategori di bar paling atas (Residensial/Apartemen/…)     |
 * | `channel`       | logo channel TV (judul = nama, gambar = URL logo)            |
 * | `kota`          | daftar kota/kabupaten pada pita ungu “temukan di kota kamu”  |
 * | `tab`           | tab kategori paket (Internet, Internet + TV, …)               |
 * | `subtab`        | sub-tab paket (induk = id tab); `nilai` = filter speed/keyword |
 * | `footer_kolom`  | judul kolom footer                                           |
 * | `footer_link`   | tautan footer (induk = id kolom)                             |
 * | `unggulan`      | kartu keunggulan pada seksi “Hiburan Terlengkap”             |
 * | `legal`         | butir syarat & ketentuan (accordion)                         |
 * | `halaman`       | halaman statis baru (`sub` = slug, `isi` = isi HTML)          |
 *
 * `nilai` berisi JSON kecil untuk filter paket: `{"min":300,"max":500}` (Mbps)
 * atau `{"q":"gamer"}` (kata kunci nama paket). Kosong = semua paket.
 * `ikon` berisi kunci ikon SVG (lihat `IKON_PILIHAN`) untuk jenis ikon/langkah.
 */

const { db, nowISO } = require('../db');

/** Ikon yang boleh dipakai pada baris `ikon`/`langkah` (kunci → label). */
const IKON_PILIHAN = [
  ['wifi', 'Internet / Wifi'], ['tv', 'TV'], ['gamepad', 'Gamer'],
  ['zap', 'Streaming / Cepat'], ['download2', 'Download'], ['gauge', 'Speed Test'],
  ['headset', 'Pengaduan 24/7'], ['chat', 'Chat / WhatsApp'], ['tag', 'Promo / Harga'],
  ['map', 'Lokasi / Area'], ['user', 'Registrasi / Pelanggan'], ['login', 'Masuk'],
  ['tools', 'Instalasi / Teknisi'], ['creditCard', 'Bayar / Kartu'], ['receipt', 'Tagihan'],
  ['router', 'Router / Perangkat'], ['chart', 'Statistik'], ['calendar', 'Jadwal'],
  ['shield', 'Garansi'], ['star', 'Unggulan'], ['check', 'Selesai'], ['sync', 'Sinkron / Proses'],
  ['briefcase', 'Bisnis / Usaha'], ['clock', 'Jam / 24 Jam'], ['box', 'Perangkat / Box'],
  ['bookmark', 'Favorit'], ['info', 'Informasi'], ['qr', 'QR / Scan']
];

const KUNCI_IKON = IKON_PILIHAN.map(([k]) => k);

const JENIS = {
  banner: { label: 'Banner Halaman Depan', kolom: ['judul', 'sub', 'gambar', 'link', 'cta'] },
  ikon: { label: 'Ikon Layanan Cepat', kolom: ['judul', 'link', 'ikon', 'gambar'] },
  langkah: { label: 'Langkah Cara Berlangganan', kolom: ['judul', 'sub', 'link', 'ikon', 'cta'] },
  topbar: { label: 'Tab Bar Kategori (atas)', kolom: ['judul', 'link'] },
  menu: { label: 'Menu Utama', kolom: ['judul', 'link'] },
  submenu: { label: 'Sub-menu (pilih menu induk)', kolom: ['judul', 'link'], induk: 'menu' },
  channel: { label: 'Channel TV', kolom: ['judul', 'gambar', 'link'] },
  kota: { label: 'Kota / Kabupaten', kolom: ['judul', 'sub'] },
  tab: { label: 'Tab Paket', kolom: ['judul'] },
  subtab: { label: 'Sub-tab Paket (filter)', kolom: ['judul', 'nilai'], induk: 'tab' },
  footer_kolom: { label: 'Kolom Footer', kolom: ['judul'] },
  footer_link: { label: 'Tautan Footer', kolom: ['judul', 'link'], induk: 'footer_kolom' },
  unggulan: { label: 'Keunggulan (Hiburan)', kolom: ['judul', 'sub', 'gambar'] },
  legal: { label: 'Butir Syarat & Ketentuan', kolom: ['judul'] },
  halaman: { label: 'Halaman Statis', kolom: ['judul', 'sub', 'isi'] }
};

const DAFTAR_JENIS = Object.keys(JENIS);

/** Data bawaan (dipakai saat tabel masih kosong untuk jenis itu). */
const BAWAAN = {
  /* Banner besar halaman depan — gambar boleh dikosongkan (memakai latar gradasi). */
  banner: [
    ['Internet Serius untuk Gamer Ambisius', 'Up to 1 Gbps · Roketin Gamingmu, Roketin Harmoni!', '/assets/hero-default.svg', '/daftar', 'Langganan Sekarang'],
    ['Internetan Super Lancar dan Unlimited!', 'Hemat besar mulai Rp 250.000 — streaming lancar, gaming tanpa lag.', '/assets/hero-default.svg', '/daftar', 'Lihat Paket'],
    ['Temukan Jaringan Kami di Kotamu', 'Cek dulu apakah alamatmu sudah tercover jaringan fiber kami.', '/assets/hero-default.svg', '/cakupan', 'Cek Lokasi']
  ],
  /* Baris ikon layanan cepat di bawah banner. */
  ikon: [
    ['Internet', '/daftar', 'wifi'], ['Internet + Streaming', '/daftar', 'zap'],
    ['Internet + TV', '/daftar', 'tv'], ['Gamer', '/daftar', 'gamepad'],
    ['Promo', '/halaman/promo', 'tag'], ['Speed Test', '/status', 'gauge'],
    ['Pengaduan 24/7', '/lapor', 'headset']
  ],
  /* Langkah “Cara Berlangganan”. */
  langkah: [
    ['Registrasi', 'Cek area lokasi pemasangan, pilih paket, dan pilih jadwal pemasangan.', '/daftar', 'login', 'Registrasi Sekarang'],
    ['Instalasi', 'Lacak proses instalasi kemudian nikmati layanan internet kami.', '/status', 'tools', 'Lacak Proses Pesananmu'],
    ['Bayar', 'Bayar tagihan dan nikmati kecepatan layanan tanpa gangguan.', '/cek', 'creditCard', 'Lihat Cara Bayar']
  ],
  topbar: [
    ['Residensial', '/daftar'], ['Apartemen', '/daftar'], ['Bisnis', '/daftar']
  ],
  menu: [
    ['Paket', '/daftar'], ['Promo', '/halaman/promo'], ['Cakupan Area', '/cakupan'],
    ['Tentang Kami', '/halaman/tentang-kami']
  ],
  channel: [
    ['Netflix', '', ''], ['Vidio', '', ''], ['WeTV', '', ''], ['Vision+', '', ''],
    ['YouTube', '', ''], ['Prime Video', '', ''], ['Disney+', '', ''], ['iQIYI', '', '']
  ],
  kota: [
    ['Cikoneng', 'Kab. Ciamis'], ['Ciamis', 'Kab. Ciamis'], ['Tasikmalaya', 'Kota Tasikmalaya'],
    ['Banjar', 'Kota Banjar'], ['Garut', 'Kab. Garut'], ['Bandung', 'Kota Bandung']
  ],
  tab: [['Internet', ''], ['Internet + Streaming', ''], ['Internet + TV', ''], ['Add On', '']],
  footer_kolom: [['PAKET', ''], ['PERUSAHAAN', ''], ['BANTUAN DAN PANDUAN', ''], ['QUICK LINK', '']],
  legal: [
    ['Promo ini hanya berlaku untuk pelanggan baru pada periode yang ditentukan.'],
    ['Pelanggan dapat memilih biaya tambahan yang dikenakan pada pembayaran pertama.'],
    ['Penambahan biaya berlaku untuk promo harga berlangganan bulanan Internet Only, Combo TV, atau Internet + Streaming.'],
    ['Harga yang tertera belum termasuk Pajak Pertambahan Nilai (PPN).'],
    ['Pelanggan berhak mendapatkan gratis speed upgrade paket yang berlaku selama masa berlangganan.'],
    ['Benefit layanan video berlaku mulai dari paket dengan kecepatan menengah ke atas.'],
    ['Khusus paket kecepatan tertentu hanya tersedia pada area terpilih.']
  ],
  unggulan: [
    ['Streaming tanpa batas', 'Akses platform video favorit keluarga', ''],
    ['Gaming rendah latensi', 'Koneksi stabil untuk main game online', ''],
    ['TV interaktif', 'Channel TV lengkap + replay', '']
  ],
  halaman: [
    ['Tentang Kami', 'tentang-kami', '<p>Kami adalah penyedia layanan internet fiber yang melayani rumah dan usaha. Profil perusahaan bisa diubah dari menu <strong>Setting Website → Konten Website</strong>.</p>'],
    ['Promo', 'promo', '<p>Informasi promo terbaru. Ubah isi halaman ini dari <strong>Setting Website → Konten Website → Halaman Statis</strong>.</p>'],
    ['Syarat dan Ketentuan', 'syarat-ketentuan', '<p>Syarat dan ketentuan layanan. Silakan sesuaikan dengan kebijakan perusahaan Anda.</p>'],
    ['Kebijakan Privasi', 'kebijakan-privasi', '<p>Kebijakan privasi pelanggan.</p>'],
    ['Pusat Bantuan', 'pusat-bantuan', '<p>Pusat bantuan: hubungi kami melalui menu Lapor Gangguan atau WhatsApp resmi.</p>'],
    ['Metode Pembayaran', 'metode-pembayaran', '<p>Metode pembayaran yang tersedia dapat dilihat pada halaman invoice.</p>']
  ]
};

function ambil(jenis, opsi = {}) {
  let sql = 'SELECT * FROM situs_konten WHERE jenis = ?';
  const a = [String(jenis)];
  if (opsi.aktifSaja) sql += ' AND aktif = 1';
  if (opsi.induk != null) { sql += ' AND induk = ?'; a.push(Number(opsi.induk)); }
  sql += ' ORDER BY urutan, id';
  try { return db.prepare(sql).all(...a); } catch (e) { return []; }
}

function semua() {
  try { return db.prepare('SELECT * FROM situs_konten ORDER BY jenis, urutan, id').all(); } catch (e) { return []; }
}

function satu(id) {
  return db.prepare('SELECT * FROM situs_konten WHERE id = ?').get(Number(id) || 0) || null;
}

function halamanSlug(slug) {
  return db.prepare("SELECT * FROM situs_konten WHERE jenis = 'halaman' AND sub = ? AND aktif = 1").get(String(slug || '')) || null;
}

function kodeSah(jenis) {
  return DAFTAR_JENIS.includes(String(jenis || ''));
}

/** Urutan berikutnya pada satu jenis (dan induk). */
function urutanBerikut(jenis, induk) {
  try {
    const r = db.prepare('SELECT COALESCE(MAX(urutan),0) m FROM situs_konten WHERE jenis = ? AND IFNULL(induk,0) = ?')
      .get(String(jenis), Number(induk) || 0);
    return (Number(r.m) || 0) + 10;
  } catch (e) { return 900; }
}

/**
 * Simpan item (tambah / ubah).
 * @param {{id?:number, jenis:string, induk?:number, judul?:string, sub?:string,
 *          link?:string, gambar?:string, nilai?:string, isi?:string,
 *          urutan?:number, aktif?:string|number}} b
 */
function simpan(b = {}) {
  const jenis = String(b.jenis || '').trim();
  if (!kodeSah(jenis)) return { ok: false, message: 'Jenis konten tidak dikenal.' };
  const id = Number(b.id) || 0;
  const lama = id ? satu(id) : null;
  if (id && !lama) return { ok: false, message: 'Konten tidak ditemukan.' };

  const judul = String(b.judul == null ? (lama ? lama.judul : '') : b.judul).trim().slice(0, 160);
  if (!judul) return { ok: false, message: 'Judul wajib diisi.' };
  const induk = Number(b.induk || (lama ? lama.induk : 0)) || null;
  if (JENIS[jenis].induk) {
    if (!induk) return { ok: false, message: `${JENIS[jenis].label}: pilih ${JENIS[JENIS[jenis].induk].label} induknya.` };
    const ada = db.prepare('SELECT id FROM situs_konten WHERE id = ? AND jenis = ?').get(induk, JENIS[jenis].induk);
    if (!ada) return { ok: false, message: 'Induk yang dipilih tidak ditemukan.' };
  }
  /* `sub` = slug HANYA untuk jenis halaman (halaman statis). Jenis lain
     (banner, kota, unggulan, …) memakai `sub` sebagai teks keterangan apa
     adanya — jangan diubah menjadi huruf kecil bertanda hubung. */
  const subMentah = String(b.sub == null ? (lama ? lama.sub : '') : b.sub).trim().slice(0, 160);
  const sub = jenis === 'halaman'
    ? subMentah.slice(0, 120).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
    : subMentah;
  if (jenis === 'halaman') {
    if (!sub) return { ok: false, message: 'Slug halaman wajib diisi (mis. tentang-kami).' };
    const bentrok = db.prepare("SELECT id FROM situs_konten WHERE jenis='halaman' AND sub = ? AND id <> ?").get(sub, id);
    if (bentrok) return { ok: false, message: `Slug “${sub}” sudah dipakai halaman lain.` };
  }
  const link = String(b.link == null ? (lama ? lama.link : '') : b.link).trim().slice(0, 300);
  const gambar = String(b.gambar == null ? (lama ? lama.gambar : '') : b.gambar).trim().slice(0, 500);
  const nilai = String(b.nilai == null ? (lama ? lama.nilai : '') : b.nilai).trim().slice(0, 400);
  const isi = String(b.isi == null ? (lama ? lama.isi : '') : b.isi).slice(0, 20000);
  /* Kunci ikon (hanya yang dikenal) & teks tombol pada kartu/ langkah. */
  const ikonMentah = String(b.ikon == null ? (lama ? lama.ikon : '') : b.ikon).trim().toLowerCase();
  const ikon = KUNCI_IKON.includes(ikonMentah) ? ikonMentah : '';
  const cta = String(b.cta == null ? (lama ? lama.cta : '') : b.cta).trim().slice(0, 120);
  const urutan = Number(b.urutan) > 0 ? Number(b.urutan) : (lama ? Number(lama.urutan) || urutanBerikut(jenis, induk) : urutanBerikut(jenis, induk));
  /* Checkbox tidak dikirim browser saat tidak dicentang → dianggap NONAKTIF.
     (Jangan memakai “field tidak ada = pertahankan”: item jadi tidak pernah
     bisa dinonaktifkan dari form.) */
  const aktif = (String(b.aktif) === '1' || b.aktif === true || Number(b.aktif) === 1) ? 1 : 0;

  if (id) {
    db.prepare(`UPDATE situs_konten SET jenis=?, induk=?, judul=?, sub=?, link=?, gambar=?, nilai=?, isi=?, ikon=?, cta=?, urutan=?, aktif=?
      WHERE id=?`).run(jenis, induk, judul, sub, link, gambar, nilai, isi, ikon, cta, urutan, aktif, id);
    return { ok: true, id, message: `Konten “${judul}” diperbarui.` };
  }
  const info = db.prepare(`INSERT INTO situs_konten (jenis, induk, judul, sub, link, gambar, nilai, isi, ikon, cta, urutan, aktif, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(jenis, induk, judul, sub, link, gambar, nilai, isi, ikon, cta, urutan, aktif, nowISO());
  return { ok: true, id: Number(info.lastInsertRowid), message: `Konten “${judul}” ditambahkan.` };
}

/** Hapus item + seluruh anaknya (sub-menu, sub-tab, tautan footer). */
function hapus(id) {
  const row = satu(id);
  if (!row) return { ok: false, message: 'Konten tidak ditemukan.' };
  let anak = 0;
  db.transaction(() => {
    anak = db.prepare('DELETE FROM situs_konten WHERE induk = ?').run(row.id).changes;
    db.prepare('DELETE FROM situs_konten WHERE id = ?').run(row.id);
  })();
  return { ok: true, message: `“${row.judul}” dihapus${anak ? ` (${anak} item turunan ikut dihapus)` : ''}.` };
}

/** Naik/turunkan urutan satu item (tukar dengan tetangga sejenis). */
function geser(id, arah) {
  const row = satu(id);
  if (!row) return { ok: false, message: 'Konten tidak ditemukan.' };
  const naik = String(arah) === 'naik';
  const tetangga = db.prepare(`SELECT * FROM situs_konten WHERE jenis = ? AND IFNULL(induk,0) = ? AND id <> ?
      AND urutan ${naik ? '<' : '>'} ? ORDER BY urutan ${naik ? 'DESC' : 'ASC'} LIMIT 1`)
    .get(row.jenis, Number(row.induk) || 0, row.id, row.urutan);
  if (!tetangga) return { ok: false, message: 'Sudah di urutan paling ' + (naik ? 'atas' : 'bawah') + '.' };
  db.transaction(() => {
    const a = Number(row.urutan); const b = Number(tetangga.urutan);
    db.prepare('UPDATE situs_konten SET urutan = ? WHERE id = ?').run(b === a ? a + (naik ? -1 : 1) : b, row.id);
    db.prepare('UPDATE situs_konten SET urutan = ? WHERE id = ?').run(b === a ? b + (naik ? 1 : -1) : a, tetangga.id);
  })();
  return { ok: true, message: 'Urutan diperbarui.' };
}

/** Isi data bawaan untuk jenis yang masih kosong (idempoten). */
function seedBawaan() {
  let dibuat = 0;
  const ins = (jenis, judul, sub, link, gambar, induk, urutan, isi) => {
    dibuat += db.prepare(`INSERT INTO situs_konten (jenis, induk, judul, sub, link, gambar, nilai, isi, urutan, aktif, created_at)
      VALUES (?,?,?,?,?,?, '', ?, ?, 1, ?)`).run(jenis, induk || null, judul, sub || '', link || '', gambar || '', isi || '', urutan, nowISO()).changes;
  };
  const adaJenis = (j) => db.prepare('SELECT COUNT(*) c FROM situs_konten WHERE jenis = ?').get(j).c > 0;

  if (!adaJenis('banner')) {
    BAWAAN.banner.forEach(([j, s, g, l, c], i) => db.prepare(`INSERT INTO situs_konten
      (jenis, induk, judul, sub, link, gambar, nilai, isi, ikon, cta, urutan, aktif, created_at)
      VALUES ('banner', NULL, ?, ?, ?, ?, '', '', '', ?, ?, 1, ?)`)
      .run(j, s, l, g, c, (i + 1) * 10, nowISO()));
    dibuat += BAWAAN.banner.length;
  }
  if (!adaJenis('ikon')) {
    BAWAAN.ikon.forEach(([j, l, ik], i) => db.prepare(`INSERT INTO situs_konten
      (jenis, induk, judul, sub, link, gambar, nilai, isi, ikon, cta, urutan, aktif, created_at)
      VALUES ('ikon', NULL, ?, '', ?, '', '', '', ?, '', ?, 1, ?)`)
      .run(j, l, ik, (i + 1) * 10, nowISO()));
    dibuat += BAWAAN.ikon.length;
  }
  if (!adaJenis('langkah')) {
    BAWAAN.langkah.forEach(([j, s, l, ik, c], i) => db.prepare(`INSERT INTO situs_konten
      (jenis, induk, judul, sub, link, gambar, nilai, isi, ikon, cta, urutan, aktif, created_at)
      VALUES ('langkah', NULL, ?, ?, ?, '', '', '', ?, ?, ?, 1, ?)`)
      .run(j, s, l, ik, c, (i + 1) * 10, nowISO()));
    dibuat += BAWAAN.langkah.length;
  }
  if (!adaJenis('topbar')) BAWAAN.topbar.forEach(([j, l], i) => ins('topbar', j, '', l, '', null, (i + 1) * 10));
  if (!adaJenis('menu')) BAWAAN.menu.forEach(([j, l], i) => ins('menu', j, '', l, '', null, (i + 1) * 10));
  if (!adaJenis('channel')) BAWAAN.channel.forEach(([j, g, l], i) => ins('channel', j, '', l, g, null, (i + 1) * 10));
  if (!adaJenis('kota')) BAWAAN.kota.forEach(([j, s], i) => ins('kota', j, s, '', '', null, (i + 1) * 10));
  if (!adaJenis('footer_kolom')) {
    BAWAAN.footer_kolom.forEach(([j], i) => ins('footer_kolom', j, '', '', '', null, (i + 1) * 10));
    const kolom = ambil('footer_kolom');
    const isi = {
      PAKET: [['Internet', '/daftar'], ['Internet + TV', '/daftar'], ['Add On', '/daftar'], ['Residensial', '/daftar'], ['Apartemen', '/daftar']],
      PERUSAHAAN: [['Tentang Kami', '/halaman/tentang-kami'], ['Promo', '/halaman/promo'], ['Kebijakan Privasi', '/halaman/kebijakan-privasi']],
      'BANTUAN DAN PANDUAN': [['Lapor Gangguan', '/lapor'], ['Pusat Bantuan', '/halaman/pusat-bantuan'], ['Syarat dan Ketentuan', '/halaman/syarat-ketentuan'], ['Metode Pembayaran', '/halaman/metode-pembayaran']],
      'QUICK LINK': [['Cek Tagihan', '/cek'], ['Status Gangguan', '/status'], ['Cakupan Area', '/cakupan'], ['Portal Pelanggan', '/portal']]
    };
    for (const k of kolom) {
      (isi[k.judul] || []).forEach(([j, l], i) => ins('footer_link', j, '', l, '', k.id, (i + 1) * 10));
    }
  }
  if (!adaJenis('tab')) {
    BAWAAN.tab.forEach(([j], i) => ins('tab', j, '', '', '', null, (i + 1) * 10));
    const tabs = ambil('tab');
    const streaming = tabs.find(t => /streaming/i.test(t.judul));
    if (streaming) {
      /* Sub-tab menyaring kartu paket menurut kecepatan (Mbps) — rentangnya
         dipilih agar cocok untuk paket kecil sampai besar. */
      [['Hemat — di bawah 30 Mbps', '{"max":29}'], ['Standar — 30 s/d 100 Mbps', '{"min":30,"max":100}'],
        ['Kencang — di atas 100 Mbps', '{"min":101}']]
        .forEach(([j, n], i) => db.prepare(`INSERT INTO situs_konten (jenis, induk, judul, sub, link, gambar, nilai, isi, urutan, aktif, created_at)
          VALUES ('subtab', ?, ?, '', '', '', ?, '', ?, 1, ?)`).run(streaming.id, j, n, (i + 1) * 10, nowISO()));
    }
  }
  if (!adaJenis('legal')) BAWAAN.legal.forEach(([j], i) => ins('legal', j, '', '', '', null, (i + 1) * 10));
  if (!adaJenis('unggulan')) BAWAAN.unggulan.forEach(([j, s, g], i) => ins('unggulan', j, s, '', g, null, (i + 1) * 10));
  if (!adaJenis('halaman')) {
    BAWAAN.halaman.forEach(([j, slug, isi], i) => db.prepare(`INSERT INTO situs_konten
      (jenis, induk, judul, sub, link, gambar, nilai, isi, urutan, aktif, created_at)
      VALUES ('halaman', NULL, ?, ?, '', '', '', ?, ?, 1, ?)`).run(j, slug, isi, (i + 1) * 10, nowISO()));
    dibuat += BAWAAN.halaman.length;
  }
  return { dibuat };
}

/** Filter paket berdasarkan `nilai` sub-tab (JSON `{min,max,q}`). */
function filterPaket(paket, nilai) {
  let opsi = {};
  try { opsi = nilai ? JSON.parse(nilai) : {}; } catch (e) { opsi = {}; }
  const min = Number(opsi.min) || 0;
  const max = Number(opsi.max) || 0;
  const q = String(opsi.q || '').trim().toLowerCase();
  return (paket || []).filter((p) => {
    const speed = Number(p.kecepatan_down) || 0;
    if (min && speed < min) return false;
    if (max && speed > max) return false;
    if (q) {
      const teks = `${p.nama || ''} ${p.keterangan || ''}`.toLowerCase();
      if (!teks.includes(q)) return false;
    }
    return true;
  });
}

module.exports = {
  JENIS, DAFTAR_JENIS, BAWAAN, IKON_PILIHAN, KUNCI_IKON,
  ambil, semua, satu, halamanSlug, simpan, hapus, geser, seedBawaan, urutanBerikut, filterPaket
};

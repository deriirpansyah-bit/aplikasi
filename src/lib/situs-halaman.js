'use strict';

/**
 * **Halaman website buatan admin (page builder)** — `situs_halaman` + `situs_blok`.
 *
 * Dipakai untuk menu halaman **RITEL · BISNIS · CORPORATE · PAKET · PROMO** dan
 * halaman bebas (“Buat halaman”). Admin menyusun isi halaman dari blok:
 *
 * | tipe          | isi                                                           |
 * |---------------|---------------------------------------------------------------|
 * | `teks`        | paragraf (boleh HTML sederhana)                               |
 * | `gambar`      | satu gambar + keterangan                                      |
 * | `gambar-teks` | gambar di samping teks + tombol                               |
 * | `kartu`       | satu kartu (judul, keterangan, ikon/gambar, tautan)           |
 * | `daftar`      | daftar butir (satu butir per baris)                           |
 * | `form`        | form minat (nama, telepon, email, pesan) → tabel situs_pesan  |
 *
 * Blok `kartu` berurutan digabung menjadi satu baris kartu (grid), sehingga
 * admin cukup menambah beberapa blok kartu untuk membuat seksi keunggulan.
 *
 * Halaman berjenis `paket` otomatis menampilkan kartu paket nyata (tabel
 * `paket`), dan berjenis `promo` otomatis menampilkan kartu promo (halaman
 * berjenis `promo` lain) — jadi isi halaman selalu memakai data aplikasi.
 */

const { db, nowISO } = require('../db');

/** Jenis halaman + label (dipakai form admin & pengelompokan menu). */
const JENIS = [
  ['ritel', 'Ritel'],
  ['bisnis', 'Bisnis'],
  ['corporate', 'Corporate'],
  ['paket', 'Paket'],
  ['promo', 'Promo'],
  ['umum', 'Halaman bebas']
];

const TIPE_BLOK = [
  ['teks', 'Teks / paragraf'],
  ['gambar', 'Gambar + keterangan'],
  ['gambar-teks', 'Gambar di samping teks'],
  ['kartu', 'Kartu (keunggulan / fitur)'],
  ['daftar', 'Daftar butir'],
  ['form', 'Form minat / pertanyaan']
];

const labelJenis = (j) => (JENIS.find(([k]) => k === String(j)) || [null, String(j || '')])[1];

/** Label yang dipakai di navigasi website (menu_label, fallback judul). */
const labelMenu = (h) => String((h && (h.menu_label || h.judul)) || '').trim();

function slugify(teks) {
  return String(teks || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

const daftarJenis = () => JENIS.map(([k, l]) => ({ kode: k, label: l }));

function daftar(opts = {}) {
  let sql = 'SELECT * FROM situs_halaman WHERE 1=1';
  const a = [];
  if (opts.jenis) { sql += ' AND jenis = ?'; a.push(String(opts.jenis)); }
  if (opts.aktifSaja) sql += ' AND aktif = 1';
  const q = String(opts.q || '').trim();
  if (q) { sql += ' AND (judul LIKE ? OR slug LIKE ? OR ringkasan LIKE ?)'; a.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' ORDER BY urutan, id';
  try { return db.prepare(sql).all(...a); } catch (e) { return []; }
}

function satu(id) {
  try { return db.prepare('SELECT * FROM situs_halaman WHERE id = ?').get(Number(id) || 0) || null; } catch (e) { return null; }
}

function olehSlug(slug, opts = {}) {
  try {
    const row = db.prepare('SELECT * FROM situs_halaman WHERE slug = ?').get(String(slug || ''));
    if (!row) return null;
    if (opts.aktifSaja && Number(row.aktif) !== 1) return null;
    return row;
  } catch (e) { return null; }
}

/** Halaman yang ditautkan di navigasi website publik. */
function menuPublik() {
  return daftar({ aktifSaja: true }).filter(h => Number(h.di_menu) === 1);
}

/** Halaman promo aktif (dipakai seksi promo di beranda & halaman promo). */
function promoAktif() {
  return daftar({ jenis: 'promo', aktifSaja: true });
}

function urlHalaman(slug) { return `/halaman/${slug}`; }

function urutanBerikut(jenis) {
  try {
    const r = db.prepare('SELECT COALESCE(MAX(urutan),0) m FROM situs_halaman WHERE jenis = ?').get(String(jenis || 'umum'));
    return (Number(r.m) || 0) + 10;
  } catch (e) { return 900; }
}

/**
 * Simpan (tambah/ubah) satu halaman.
 * @param {object} b isian form
 */
function simpan(b = {}) {
  const id = Number(b.id) || 0;
  const lama = id ? satu(id) : null;
  if (id && !lama) return { ok: false, message: 'Halaman tidak ditemukan.' };

  const ambil = (k, cadangan = '') => (b[k] == null ? (lama && lama[k] != null ? lama[k] : cadangan) : b[k]);
  const judul = String(ambil('judul')).trim().slice(0, 160);
  if (!judul) return { ok: false, message: 'Judul halaman wajib diisi.' };

  const jenis = JENIS.some(([k]) => k === String(b.jenis)) ? String(b.jenis)
    : (lama && lama.jenis ? lama.jenis : 'umum');
  let slug = slugify(ambil('slug') || judul);
  if (!slug) return { ok: false, message: 'Slug halaman tidak boleh kosong (isi judul atau slug).' };
  const bentrok = db.prepare('SELECT id, judul FROM situs_halaman WHERE slug = ? AND id <> ?').get(slug, id);
  if (bentrok) return { ok: false, message: `Slug “${slug}” sudah dipakai halaman “${bentrok.judul}”.` };

  /* Checkbox yang TIDAK dikirim browser = tidak dicentang. Saat mengubah
     halaman (id ada), form admin selalu mengirim seluruh isian sehingga
     “tidak ada” berarti admin melepas centangnya → 0. Saat membuat halaman
     baru, bawaan yang ramah dipakai bila field memang tidak dikirim sama
     sekali (mis. dari API): aktif & tampil di menu = 1. */
  const cek = (k, bawaanBaru) => {
    if (b[k] == null) return id ? 0 : bawaanBaru;
    return (String(b[k]) === '1' || b[k] === true || b[k] === 1 || b[k] === 'on') ? 1 : 0;
  };

  const nilai = {
    slug,
    judul,
    menu_label: String(ambil('menu_label')).trim().slice(0, 60),
    jenis,
    kicker: String(ambil('kicker')).trim().slice(0, 120),
    ringkasan: String(ambil('ringkasan')).trim().slice(0, 800),
    gambar: String(ambil('gambar')).trim().slice(0, 500),
    isi: String(ambil('isi')).slice(0, 20000),
    cta_teks: String(ambil('cta_teks')).trim().slice(0, 80),
    cta_link: String(ambil('cta_link')).trim().slice(0, 300),
    form_aktif: cek('form_aktif', 0),
    form_judul: String(ambil('form_judul')).trim().slice(0, 160),
    form_teks: String(ambil('form_teks')).trim().slice(0, 400),
    di_menu: cek('di_menu', 1),
    meta: String(ambil('meta')).trim().slice(0, 300),
    urutan: Number(ambil('urutan')) > 0 ? Number(ambil('urutan')) : (lama ? Number(lama.urutan) || urutanBerikut(jenis) : urutanBerikut(jenis)),
    aktif: cek('aktif', 1)
  };

  if (id) {
    db.prepare(`UPDATE situs_halaman SET slug=?, judul=?, menu_label=?, jenis=?, kicker=?, ringkasan=?, gambar=?, isi=?,
        cta_teks=?, cta_link=?, form_aktif=?, form_judul=?, form_teks=?, di_menu=?, meta=?, urutan=?, aktif=?, diubah=?
      WHERE id=?`).run(nilai.slug, nilai.judul, nilai.menu_label, nilai.jenis, nilai.kicker, nilai.ringkasan, nilai.gambar, nilai.isi,
      nilai.cta_teks, nilai.cta_link, nilai.form_aktif, nilai.form_judul, nilai.form_teks, nilai.di_menu, nilai.meta,
      nilai.urutan, nilai.aktif, nowISO(), id);
    return { ok: true, id, message: `Halaman “${judul}” diperbarui.`, slug: nilai.slug };
  }
  const info = db.prepare(`INSERT INTO situs_halaman
      (slug, judul, menu_label, jenis, kicker, ringkasan, gambar, isi, cta_teks, cta_link, form_aktif, form_judul,
       form_teks, di_menu, meta, urutan, aktif, dibuat, diubah)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(nilai.slug, nilai.judul, nilai.menu_label, nilai.jenis, nilai.kicker,
    nilai.ringkasan, nilai.gambar, nilai.isi, nilai.cta_teks, nilai.cta_link, nilai.form_aktif, nilai.form_judul,
    nilai.form_teks, nilai.di_menu, nilai.meta, nilai.urutan, nilai.aktif, nowISO(), nowISO());
  return { ok: true, id: Number(info.lastInsertRowid), message: `Halaman “${judul}” dibuat (${urlHalaman(nilai.slug)}).`, slug: nilai.slug };
}

function hapus(id) {
  const row = satu(id);
  if (!row) return { ok: false, message: 'Halaman tidak ditemukan.' };
  let blok = 0;
  db.transaction(() => {
    blok = db.prepare('DELETE FROM situs_blok WHERE halaman_id = ?').run(row.id).changes;
    db.prepare('DELETE FROM situs_halaman WHERE id = ?').run(row.id);
  })();
  return { ok: true, message: `Halaman “${row.judul}” dihapus${blok ? ` (${blok} blok ikut terhapus)` : ''}.` };
}

function geser(id, arah) {
  const row = satu(id);
  if (!row) return { ok: false, message: 'Halaman tidak ditemukan.' };
  const naik = String(arah) === 'naik';
  const tetangga = db.prepare(`SELECT * FROM situs_halaman WHERE jenis = ? AND id <> ? AND urutan ${naik ? '<' : '>'} ?
      ORDER BY urutan ${naik ? 'DESC' : 'ASC'} LIMIT 1`).get(row.jenis, row.id, row.urutan);
  if (!tetangga) return { ok: false, message: 'Sudah di urutan paling ' + (naik ? 'atas' : 'bawah') + '.' };
  db.transaction(() => {
    db.prepare('UPDATE situs_halaman SET urutan = ? WHERE id = ?').run(tetangga.urutan, row.id);
    db.prepare('UPDATE situs_halaman SET urutan = ? WHERE id = ?').run(row.urutan, tetangga.id);
  })();
  return { ok: true, message: 'Urutan halaman diperbarui.' };
}

/* ------------------------------------------------------------------- blok */

function blok(halamanId, opts = {}) {
  let sql = 'SELECT * FROM situs_blok WHERE halaman_id = ?';
  const a = [Number(halamanId) || 0];
  if (opts.aktifSaja) sql += ' AND aktif = 1';
  sql += ' ORDER BY urutan, id';
  try { return db.prepare(sql).all(...a); } catch (e) { return []; }
}

function blokSatu(id) {
  try { return db.prepare('SELECT * FROM situs_blok WHERE id = ?').get(Number(id) || 0) || null; } catch (e) { return null; }
}

function simpanBlok(b = {}) {
  const halamanId = Number(b.halaman_id) || 0;
  if (!halamanId || !satu(halamanId)) return { ok: false, message: 'Halaman tidak ditemukan.' };
  const id = Number(b.id) || 0;
  const lama = id ? blokSatu(id) : null;
  if (id && !lama) return { ok: false, message: 'Blok tidak ditemukan.' };
  const tipe = TIPE_BLOK.some(([k]) => k === String(b.tipe)) ? String(b.tipe) : (lama ? lama.tipe : 'teks');
  const isi = String(b.isi == null ? (lama ? lama.isi : '') : b.isi).slice(0, 6000);
  const judul = String(b.judul == null ? (lama ? lama.judul : '') : b.judul).trim().slice(0, 160);
  if (!judul && !isi && !String(b.gambar || '').trim() && tipe !== 'form') {
    return { ok: false, message: 'Blok harus punya judul, isi, atau gambar.' };
  }
  const urutan = Number(b.urutan) > 0 ? Number(b.urutan)
    : (lama ? Number(lama.urutan) : blok(halamanId).length * 10 + 10);
  const nilai = [
    tipe, judul, isi,
    String(b.gambar == null ? (lama ? lama.gambar : '') : b.gambar).trim().slice(0, 500),
    String(b.link == null ? (lama ? lama.link : '') : b.link).trim().slice(0, 300),
    String(b.cta == null ? (lama ? lama.cta : '') : b.cta).trim().slice(0, 80),
    urutan,
    b.aktif == null ? (lama ? Number(lama.aktif) : 1) : (String(b.aktif) === '1' ? 1 : 0)
  ];
  if (id) {
    db.prepare(`UPDATE situs_blok SET tipe=?, judul=?, isi=?, gambar=?, link=?, cta=?, urutan=?, aktif=? WHERE id=?`)
      .run(...nilai, id);
    return { ok: true, id, message: `Blok “${judul || tipe}” diperbarui.` };
  }
  const info = db.prepare(`INSERT INTO situs_blok (tipe, judul, isi, gambar, link, cta, urutan, aktif, halaman_id)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(...nilai, halamanId);
  return { ok: true, id: Number(info.lastInsertRowid), message: `Blok “${judul || tipe}” ditambahkan.` };
}

function hapusBlok(id) {
  const row = blokSatu(id);
  if (!row) return { ok: false, message: 'Blok tidak ditemukan.' };
  db.prepare('DELETE FROM situs_blok WHERE id = ?').run(row.id);
  return { ok: true, message: 'Blok dihapus.' };
}

function geserBlok(id, arah) {
  const row = blokSatu(id);
  if (!row) return { ok: false, message: 'Blok tidak ditemukan.' };
  const naik = String(arah) === 'naik';
  const tetangga = db.prepare(`SELECT * FROM situs_blok WHERE halaman_id = ? AND id <> ? AND urutan ${naik ? '<' : '>'} ?
      ORDER BY urutan ${naik ? 'DESC' : 'ASC'} LIMIT 1`).get(row.halaman_id, row.id, row.urutan);
  if (!tetangga) return { ok: false, message: 'Sudah di urutan paling ' + (naik ? 'atas' : 'bawah') + '.' };
  db.transaction(() => {
    db.prepare('UPDATE situs_blok SET urutan = ? WHERE id = ?').run(tetangga.urutan, row.id);
    db.prepare('UPDATE situs_blok SET urutan = ? WHERE id = ?').run(row.urutan, tetangga.id);
  })();
  return { ok: true, message: 'Urutan blok diperbarui.' };
}

/* ------------------------------------------------------------------ pesan */

function simpanPesan(b = {}, ip = '') {
  const nama = String(b.nama || '').trim().slice(0, 120);
  const telepon = String(b.telepon || '').trim().slice(0, 40);
  const pesan = String(b.pesan || '').trim().slice(0, 2000);
  if (!nama) return { ok: false, message: 'Nama wajib diisi.' };
  if (!telepon && !String(b.email || '').trim()) return { ok: false, message: 'Isi nomor WhatsApp atau email agar kami bisa menghubungi Anda.' };
  if (!pesan) return { ok: false, message: 'Tulis pertanyaan/kebutuhan Anda terlebih dahulu.' };
  const info = db.prepare(`INSERT INTO situs_pesan (halaman_id, slug, nama, telepon, email, pesan, ip, status, created_at)
    VALUES (?,?,?,?,?,?,?, 'baru', ?)`).run(
    Number(b.halaman_id) || null, String(b.slug || '').slice(0, 80), nama, telepon,
    String(b.email || '').trim().slice(0, 160), pesan, String(ip || '').slice(0, 60), nowISO());
  return { ok: true, id: Number(info.lastInsertRowid), message: 'Terima kasih! Pesan Anda sudah kami terima.' };
}

function daftarPesan(opts = {}) {
  let sql = 'SELECT p.*, h.judul AS halaman_judul FROM situs_pesan p LEFT JOIN situs_halaman h ON h.id = p.halaman_id WHERE 1=1';
  const a = [];
  if (opts.status) { sql += ' AND p.status = ?'; a.push(String(opts.status)); }
  if (opts.halamanId) { sql += ' AND p.halaman_id = ?'; a.push(Number(opts.halamanId)); }
  const q = String(opts.q || '').trim();
  if (q) { sql += ' AND (p.nama LIKE ? OR p.telepon LIKE ? OR p.pesan LIKE ?)'; a.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' ORDER BY p.id DESC LIMIT 300';
  try { return db.prepare(sql).all(...a); } catch (e) { return []; }
}

function jumlahPesanBaru() {
  try { return db.prepare("SELECT COUNT(*) c FROM situs_pesan WHERE status = 'baru'").get().c; } catch (e) { return 0; }
}

/* ------------------------------------------------------ data bawaan (seed) */

/**
 * Halaman bawaan: RITEL, BISNIS, CORPORATE, PAKET + dua contoh promo.
 * Hanya diisi bila tabel masih kosong (idempoten, tidak menimpa editan admin).
 */
function seedBawaan() {
  let dibuat = 0;
  const ada = (() => { try { return db.prepare('SELECT COUNT(*) c FROM situs_halaman').get().c; } catch (e) { return 0; } })();
  if (ada) return { dibuat };

  const halaman = [
    {
      slug: 'ritel', judul: 'Internet Ritel untuk Rumah', menu_label: 'RITEL', jenis: 'ritel', kicker: 'Paket Ritel',
      ringkasan: 'Internet fiber cepat & stabil untuk rumah, apartemen, dan kos-kosan. Pasang sekali, nikmati tanpa batas kuota.',
      cta_teks: 'Daftar Sekarang', cta_link: '/daftar', urutan: 10,
      blok: [
        ['teks', 'Kenapa memilih paket ritel?', 'Cocok untuk streaming, belajar online, bekerja dari rumah, dan gaming keluarga. Harga terjangkau dengan kecepatan simetris dan tanpa FUP.'],
        ['kartu', 'Pasang Cepat', 'Pendaftaran online, survei lokasi, dan pemasangan oleh teknisi kami.', '', '/daftar', 'Daftar'],
        ['kartu', 'Tanpa Batas Kuota', 'Streaming dan download sepuasnya tanpa kuota tersembunyi.', '', '/halaman/paket', 'Lihat Paket'],
        ['kartu', 'Dukungan 24/7', 'Gangguan dilaporkan lewat WhatsApp dan langsung ditangani teknisi.', '', '/lapor', 'Lapor Gangguan'],
        ['gambar-teks', 'Perangkat modem WiFi termasuk', 'Setiap pemasangan mendapat modem WiFi dual band yang dikonfigurasi teknisi, sudah termasuk garansi selama berlangganan.', '', '/daftar', 'Ajukan Pemasangan']
      ]
    },
    {
      slug: 'bisnis', judul: 'Internet untuk Bisnis & Usaha', menu_label: 'BISNIS', jenis: 'bisnis', kicker: 'Paket Bisnis',
      ringkasan: 'Koneksi dedicated-feel untuk toko, kantor, klinik, sekolah, dan UMKM. Dukungan prioritas dan IP publik opsional.',
      cta_teks: 'Konsultasi Paket Bisnis', cta_link: '/halaman/bisnis', urutan: 20,
      blok: [
        ['teks', 'Fokus pada operasional usaha Anda', 'Kami menyediakan SLA yang jelas, dukungan prioritas, serta pendampingan teknis agar jaringan usaha Anda tetap berjalan.'],
        ['kartu', 'SLA & Prioritas', 'Penanganan gangguan lebih cepat dengan jalur prioritas.', '', '', ''],
        ['kartu', 'IP Publik', 'Tersedia opsi IP statis publik untuk kebutuhan server/CCTV.', '', '', ''],
        ['kartu', 'Tagihan Perusahaan', 'Invoice atas nama perusahaan, cocok untuk administrasi & pajak.', '', '', ''],
        ['form', 'Minta penawaran bisnis', 'Isi data berikut, tim kami akan menghubungi Anda dengan penawaran yang sesuai.']
      ]
    },
    {
      slug: 'corporate', judul: 'Solusi Corporate & Instansi', menu_label: 'CORPORATE', jenis: 'corporate', kicker: 'Corporate',
      ringkasan: 'Jaringan dedicated untuk instansi, kampus, hotel, dan perumahan. Kapasitas besar, monitoring, dan laporan berkala.',
      cta_teks: 'Hubungi Tim Corporate', cta_link: '/lapor', urutan: 30,
      blok: [
        ['teks', 'Kapasitas besar & terukur', 'Kami merancang jalur khusus (dedicated) dengan kapasitas simetris, monitoring 24 jam, dan laporan pemakaian berkala.'],
        ['daftar', 'Lingkup layanan corporate', 'Survei & desain jaringan\nInstalasi perangkat OLT/ODC/ODP\nMonitoring trafik & laporan bulanan\nDukungan teknisi on-call'],
        ['form', 'Ajukan kebutuhan corporate', 'Ceritakan kebutuhan jaringan instansi Anda, kami akan menyiapkan proposal teknis.']
      ]
    },
    {
      slug: 'paket', judul: 'Daftar Paket Internet', menu_label: 'PAKET', jenis: 'paket', kicker: 'Paket & Harga',
      ringkasan: 'Semua paket aktif beserta harga dan kecepatannya. Pilih paket lalu lanjutkan pendaftaran online.',
      cta_teks: 'Daftar Sekarang', cta_link: '/daftar', urutan: 40,
      blok: [
        ['teks', 'Harga transparan, tanpa biaya tersembunyi', 'Harga di bawah adalah tarif bulanan. Biaya pemasangan dan pajak (bila berlaku) diinformasikan saat pendaftaran.'],
        ['teks', 'Butuh kecepatan khusus?', 'Hubungi kami untuk paket bisnis/corporate dengan kapasitas khusus.']
      ]
    },
    {
      slug: 'promo-pasang-baru', judul: 'Promo Pasang Baru', menu_label: 'PROMO', jenis: 'promo', kicker: 'Promo Bulan Ini',
      ringkasan: 'Gratis biaya pemasangan untuk pendaftaran bulan ini. Kuota terbatas setiap bulan.',
      cta_teks: 'Klaim Promo', cta_link: '/daftar', urutan: 10, di_menu: 0,
      blok: [['teks', 'Syarat promo', 'Berlaku untuk pelanggan baru di area yang sudah tercover jaringan. Promo tidak berlaku bersamaan dengan promo lain.']]
    },
    {
      slug: 'promo-upgrade-kecepatan', judul: 'Promo Upgrade Kecepatan', menu_label: 'UPGRADE', jenis: 'promo', kicker: 'Upgrade',
      ringkasan: 'Pelanggan lama bisa naik kecepatan dengan harga khusus selama 3 bulan pertama.',
      cta_teks: 'Ajukan Upgrade', cta_link: '/lapor', urutan: 20, di_menu: 0,
      blok: [['daftar', 'Cara mengajukan', 'Kirim no. layanan lewat WhatsApp/portal\nTim kami memeriksa kapasitas jaringan di lokasi\nPerubahan paket diproses maksimal 1×24 jam']]
    }
  ];

  db.transaction(() => {
    const insBlok = db.prepare(`INSERT INTO situs_blok (tipe, judul, isi, gambar, link, cta, urutan, aktif, halaman_id)
      VALUES (?,?,?,?,?,?,?,1,?)`);
    for (const h of halaman) {
      const formAktif = (h.blok || []).some(b => b[0] === 'form') ? 1 : 0;
      const info = db.prepare(`INSERT INTO situs_halaman
          (slug, judul, menu_label, jenis, kicker, ringkasan, gambar, isi, cta_teks, cta_link,
           form_aktif, form_judul, form_teks, di_menu, meta, urutan, aktif, dibuat, diubah)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`).run(
        h.slug, h.judul, h.menu_label || '', h.jenis, h.kicker || '', h.ringkasan || '', h.gambar || '', h.isi || '',
        h.cta_teks || '', h.cta_link || '', formAktif, 'Ada yang bisa kami bantu?',
        'Tinggalkan kontak Anda, tim kami akan menghubungi.', Number(h.di_menu == null ? 1 : h.di_menu),
        h.meta || '', h.urutan || 900, nowISO(), nowISO());
      (h.blok || []).forEach((b, i) => {
        insBlok.run(b[0], b[1] || '', b[2] || '', b[3] || '', b[4] || '', b[5] || '', (i + 1) * 10, info.lastInsertRowid);
      });
      dibuat++;
    }
  })();
  return { dibuat };
}

module.exports = {
  JENIS, TIPE_BLOK, labelJenis, labelMenu, daftarJenis, slugify,
  daftar, satu, olehSlug, menuPublik, promoAktif, urlHalaman, urutanBerikut,
  simpan, hapus, geser,
  blok, blokSatu, simpanBlok, hapusBlok, geserBlok,
  simpanPesan, daftarPesan, jumlahPesanBaru,
  seedBawaan
};

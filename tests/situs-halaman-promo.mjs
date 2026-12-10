// Uji **Halaman Website (page builder)** + **seksi Promo** + **matriks aksi role**:
//
//   1. Pengaturan Role punya matriks “Lihat · Tambah · Edit · Hapus” per menu dan
//      server benar-benar memberikan izin rinci sesuai centangannya.
//   2. Menu halaman RITEL · BISNIS · CORPORATE · PAKET · PROMO dibuat otomatis,
//      tampil di navigasi website, dan bisa dibuka (/halaman/<slug>).
//   3. Halaman bisa dibuat sendiri (“Buat halaman”), disusun dari blok
//      (teks/gambar/kartu/daftar/form), diberi foto + keterangan, diubah, dihapus.
//   4. Halaman jenis PAKET otomatis menampilkan kartu paket nyata.
//   5. Konten PROMO (foto + keterangan) tampil di beranda + halaman promonya.
//   6. Form di halaman menyimpan pesan ke “Pesan Masuk” admin.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7100';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (r) => { try { return decodeURIComponent(String(r.loc || '')); } catch (e) { return String(r.loc || ''); } };
const teks = (h) => String(h || '').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) }
    });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(d).toString()
  });
  return { req, post, csrf };
}

const run = async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();
  const pub = client();

  /* =============================================== 1) Matriks aksi role */
  console.log('\n[1] Pengaturan Role — Lihat · Tambah · Edit · Hapus per menu');
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin');

  r = await c.req('/admin/pengguna/role/teknisi');
  ok(r.status === 200, 'editor izin role 200', String(r.status));
  for (const label of ['Aksi Dasar per Menu', 'Lihat', 'Tambah', 'Edit', 'Hapus']) {
    ok(new RegExp(label).test(teks(r.text)), `matriks memuat kolom “${label}”`);
  }
  ok(/data-aksi-matrix="pelanggan:tambah"/.test(r.text), 'sel matriks Customer:Tambah ada');
  ok(/name="aksi_pelanggan_hapus"/.test(r.text), 'centang matriks dikirim sebagai form field');
  const jumlahSel = (r.text.match(/data-aksi-matrix="/g) || []).length;
  ok(jumlahSel >= 35, 'matriks punya banyak sel (menu × aksi)', String(jumlahSel));

  // role baru khusus: beri hanya "Lihat" + "Tambah" Customer lewat matriks
  tok = c.csrf(r.text);
  r = await c.post('/admin/pengguna/role', {
    _csrf: tok, key_baru: 'salesuji', label_baru: 'Sales Uji', perm_baru_dashboard: '1'
  });
  ok(r.status === 302, 'role baru dibuat', loc(r).slice(0, 80));
  r = await c.req('/admin/pengguna/role/salesuji');
  ok(r.status === 200, 'editor role baru terbuka');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pengguna/role/salesuji', {
    _csrf: tok, label: 'Sales Uji', aksi_pelanggan_lihat: '1', aksi_pelanggan_tambah: '1'
  });
  ok(r.status === 302, 'simpan role lewat matriks aksi');
  const authMod = require('../src/auth');
  const gran = authMod.granularOf('salesuji');
  ok(gran.includes('customer.lihat'), 'centang “Lihat Customer” memberi customer.lihat', gran.join(','));
  ok(gran.includes('customer.tambah'), 'centang “Tambah Customer” memberi customer.tambah');
  ok(!gran.includes('customer.hapus'), 'aksi “Hapus” yang tidak dicentang TIDAK diberikan');
  ok(!gran.includes('customer.edit'), 'aksi “Edit” yang tidak dicentang TIDAK diberikan');
  ok(!gran.includes('billing.bayar'), 'menu lain tidak ikut mendapat izin');

  /* ======================================== 2) halaman bawaan + navigasi */
  console.log('\n[2] Halaman RITEL · BISNIS · CORPORATE · PAKET · PROMO');
  const semua = db.prepare('SELECT slug, judul, jenis, menu_label, di_menu FROM situs_halaman ORDER BY urutan').all();
  ok(semua.length >= 5, 'halaman bawaan dibuat otomatis', String(semua.length));
  for (const [slug, jenis, label] of [['ritel', 'ritel', 'RITEL'], ['bisnis', 'bisnis', 'BISNIS'],
    ['corporate', 'corporate', 'CORPORATE'], ['paket', 'paket', 'PAKET']]) {
    const h = semua.find(x => x.slug === slug);
    ok(!!h && h.jenis === jenis, `halaman ${slug.toUpperCase()} ada (jenis ${jenis})`);
    ok(!!h && String(h.menu_label) === label, `label menu ${slug.toUpperCase()} = ${label}`, h && h.menu_label);
  }
  ok(semua.some(x => x.jenis === 'promo'), 'ada halaman contoh promo');

  r = await pub.req('/');
  ok(r.status === 200, 'beranda 200');
  const home = r.text;
  /* Sejak navigasi dirapikan (anti-duplikat), satu halaman hanya muncul SEKALI:
     bisa sebagai tab kategori di bar atas ATAU sebagai menu utama — huruf besar/
     kecil mengikuti sumbernya. Yang penting: keempat halaman itu tertaut. */
  const navHtml = (home.match(/<nav class="mk-tabs"[\s\S]*?<\/nav>/) || [''])[0]
    + (home.match(/<nav class="mk-nav"[\s\S]*?<\/nav>/) || [''])[0]
    + (home.match(/<div class="mk-mobile"[\s\S]*?<\/div>/) || [''])[0];
  for (const [label, slug] of [['RITEL', 'ritel'], ['BISNIS', 'bisnis'], ['CORPORATE', 'corporate'], ['PAKET', 'paket']]) {
    ok(new RegExp(`>${label}<`, 'i').test(navHtml), `halaman “${label}” tertaut di navigasi website`);
    ok(new RegExp(`href="[^"]*/halaman/${slug}"`).test(navHtml), `tautan ${label} menuju /halaman/${slug}`);
  }
  /* Tidak ada label yang muncul dua kali (tab kategori + menu utama). */
  const labelNav = [];
  for (const m of navHtml.matchAll(/class="mk-(?:tab|navlink)[^"]*"[^>]*>([^<]+)</g)) {
    labelNav.push(String(m[1] || '').replace(/\s+/g, ' ').trim().toUpperCase());
  }
  const dobel = labelNav.filter((l, i) => l && labelNav.indexOf(l) !== i);
  ok(dobel.length === 0, 'tidak ada menu dobel (tab kategori vs menu utama)', dobel.join(', '));
  ok(/mk-promo-seksi/.test(home), 'seksi Promo tampil di beranda');
  const kartuPromoHome = (home.match(/class="hp-promo"/g) || []).length;
  ok(kartuPromoHome >= 2, 'kartu promo beranda dirender', String(kartuPromoHome));

  for (const slug of ['ritel', 'bisnis', 'corporate', 'paket', 'promo-pasang-baru']) {
    const x = await pub.req(`/halaman/${slug}`);
    ok(x.status === 200, `halaman /halaman/${slug} 200`, String(x.status));
  }
  const ritel = (await pub.req('/halaman/ritel')).text;
  ok(/hp-hero/.test(ritel), 'halaman RITEL punya gambar/judul utama (hero)');
  ok(/hp-kartu/.test(ritel), 'halaman RITEL punya kartu keunggulan');
  ok(/hp-gambar-teks/.test(ritel), 'halaman RITEL punya blok gambar + teks');
  ok(/Internet Ritel untuk Rumah/.test(teks(ritel)), 'judul halaman RITEL tampil');

  const paketPage = (await pub.req('/halaman/paket')).text;
  const kartuPaket = (paketPage.match(/class="mk-paket"/g) || []).length;
  const paketDb = db.prepare('SELECT COUNT(*) c FROM paket WHERE aktif=1').get().c;
  ok(kartuPaket === paketDb && kartuPaket > 0, 'halaman PAKET otomatis menampilkan semua paket aktif',
    `${kartuPaket} vs ${paketDb}`);
  ok(/Rp\s?\d/.test(paketPage), 'harga paket tampil di halaman PAKET');

  /* ========================= 3) “Buat halaman” + blok (foto/keterangan/form) */
  console.log('\n[3] Buat halaman baru + blok isi + unggah gambar');
  r = await c.req('/admin/situs/halaman');
  ok(r.status === 200, 'halaman admin Halaman Website 200', String(r.status));
  ok(/Buat Halaman Baru/.test(teks(r.text)), 'form “Buat Halaman Baru” ada');
  ok(/Ritel/.test(teks(r.text)) && /Corporate/.test(teks(r.text)), 'pilihan jenis halaman lengkap');
  tok = c.csrf(r.text);
  r = await c.post('/admin/situs/halaman/simpan', {
    _csrf: tok, judul: 'Jaringan Kami', jenis: 'umum', slug: 'jaringan-kami', menu_label: 'JARINGAN',
    kicker: 'Infrastruktur', ringkasan: 'Ringkasan halaman uji dari admin.',
    gambar: 'https://cdn.contoh.id/jaringan.jpg', cta_teks: 'Hubungi Kami', cta_link: '/lapor',
    di_menu: '1', aktif: '1', form_aktif: '1', form_judul: 'Tanya jaringan', form_teks: 'Kami bantu cek coverage.'
  });
  ok(r.status === 302, 'halaman baru dibuat', loc(r).slice(0, 80));
  const baru = db.prepare("SELECT * FROM situs_halaman WHERE slug='jaringan-kami'").get();
  ok(!!baru && baru.menu_label === 'JARINGAN', 'label menu tersimpan');
  ok(!!baru && Number(baru.di_menu) === 1, 'di_menu tersimpan');
  ok(!!baru && baru.form_judul === 'Tanya jaringan', 'pengaturan form tersimpan');

  const halamanId = baru.id;
  // blok teks
  tok = c.csrf((await c.req(`/admin/situs/halaman/${halamanId}`)).text);
  let blk = await c.post(`/admin/situs/halaman/${halamanId}/blok`, {
    _csrf: tok, tipe: 'teks', judul: 'Tentang jaringan kami', isi: 'Kami membangun jaringan fiber sendiri.', aktif: '1'
  });
  ok(blk.status === 302, 'blok teks ditambahkan');
  // blok kartu (2 buah → satu baris kartu)
  const blokKartu1 = await c.post(`/admin/situs/halaman/${halamanId}/blok`, {
    _csrf: tok, tipe: 'kartu', judul: 'Backbone Fiber', isi: 'Jalur utama fiber optik.', link: '/halaman/paket', cta: 'Lihat paket', aktif: '1'
  });
  ok(blokKartu1.status === 302, 'blok kartu pertama ditambahkan');
  await c.post(`/admin/situs/halaman/${halamanId}/blok`, {
    _csrf: tok, tipe: 'kartu', judul: 'Monitoring 24 Jam', isi: 'Tim NOC memantau jaringan.', aktif: '1'
  });
  // blok gambar + keterangan
  await c.post(`/admin/situs/halaman/${halamanId}/blok`, {
    _csrf: tok, tipe: 'gambar', judul: 'Topologi jaringan', isi: 'Foto perangkat OLT di kantor kami.',
    gambar_blok: 'https://cdn.contoh.id/topologi.jpg', aktif: '1'
  });
  // blok daftar
  await c.post(`/admin/situs/halaman/${halamanId}/blok`, {
    _csrf: tok, tipe: 'daftar', judul: 'Area tercover', isi: 'Cikoneng\nCiamis\nTasikmalaya', aktif: '1'
  });
  // blok form
  await c.post(`/admin/situs/halaman/${halamanId}/blok`, {
    _csrf: tok, tipe: 'form', judul: 'Cek coverage', isi: 'Isi alamat Anda, kami cek ketersediaan jaringan.', aktif: '1'
  });
  const bloks = db.prepare('SELECT * FROM situs_blok WHERE halaman_id = ? ORDER BY urutan').all(halamanId);
  ok(bloks.length === 6, 'enam blok tersimpan', String(bloks.length));
  ok(bloks.some(b => b.tipe === 'gambar' && b.gambar === 'https://cdn.contoh.id/topologi.jpg'), 'gambar blok tersimpan');
  ok(bloks.some(b => b.tipe === 'daftar' && /Cikoneng/.test(b.isi)), 'blok daftar tersimpan');

  const halamanPub = await pub.req('/halaman/jaringan-kami');
  ok(halamanPub.status === 200, 'halaman baru bisa dibuka publik', String(halamanPub.status));
  const isiHalaman = halamanPub.text;
  ok(/Ringkasan halaman uji dari admin/.test(isiHalaman), 'keterangan (ringkasan) tampil');
  ok(/cdn\.contoh\.id\/jaringan\.jpg/.test(isiHalaman), 'foto utama halaman dipakai');
  ok(/hp-kartu-grid/.test(isiHalaman) && (isiHalaman.match(/class="hp-kartu"/g) || []).length === 2,
    'dua blok kartu digabung menjadi satu baris kartu');
  ok(/cdn\.contoh\.id\/topologi\.jpg/.test(isiHalaman), 'foto blok tampil');
  ok(/Topologi jaringan/.test(teks(isiHalaman)), 'judul blok gambar tampil');
  ok(/Cikoneng/.test(teks(isiHalaman)), 'butir daftar tampil');
  ok(/hp-form-form/.test(isiHalaman), 'form pesan dirender dari blok form');
  ok(/>JARINGAN</.test((await pub.req('/')).text), 'menu halaman baru muncul di navigasi website');

  /* ===================================================== 4) form → pesan */
  console.log('\n[4] Form halaman → Pesan Masuk admin');
  let pesan = await pub.post('/halaman/jaringan-kami/pesan', {
    halaman_id: String(halamanId), slug: 'jaringan-kami', nama: 'Rina Wati',
    telepon: '081255500111', email: 'rina@uji.test', pesan: 'Apakah Cikoneng sudah tercover?'
  });
  ok(pesan.status === 302, 'kirim form berhasil (redirect)', String(pesan.status));
  const p = db.prepare("SELECT * FROM situs_pesan WHERE nama='Rina Wati'").get();
  ok(!!p && p.telepon === '081255500111', 'pesan tersimpan di database');
  ok(!!p && p.halaman_id === halamanId, 'pesan tertaut ke halaman');
  ok(/ok=/.test(pesan.loc), 'pesan sukses dikirim balik ke halaman', loc(pesan).slice(0, 70));

  // validasi: tanpa kontak ditolak
  pesan = await pub.post('/halaman/jaringan-kami/pesan', {
    halaman_id: String(halamanId), nama: 'Tanpa Kontak', pesan: 'Halo'
  });
  ok(pesan.status === 400 && /WhatsApp atau email/.test(teks(pesan.text)), 'pesan tanpa kontak ditolak jujur');

  r = await c.req('/admin/situs/halaman/pesan');
  ok(r.status === 200, 'halaman Pesan Masuk 200', String(r.status));
  ok(/Rina Wati/.test(r.text) && /Cikoneng sudah tercover/.test(r.text), 'pesan tampil di panel admin');
  const idPesan = db.prepare("SELECT id FROM situs_pesan WHERE nama='Rina Wati'").get().id;
  tok = c.csrf(r.text);
  r = await c.post(`/admin/situs/halaman/pesan/${idPesan}/status`, { _csrf: tok, status: 'dibaca' });
  ok(r.status === 302 && db.prepare('SELECT status FROM situs_pesan WHERE id=?').get(idPesan).status === 'dibaca',
    'tandai pesan “dibaca”');

  /* ================================== 5) promo: foto + keterangan + tampil */
  console.log('\n[5] Konten Promo — foto & keterangan');
  tok = c.csrf((await c.req('/admin/situs/halaman?jenis=promo')).text);
  r = await c.post('/admin/situs/halaman/simpan', {
    _csrf: tok, judul: 'Promo Akhir Tahun', jenis: 'promo', slug: 'promo-akhir-tahun', menu_label: 'PROMO',
    kicker: 'Desember', ringkasan: 'Diskon biaya pasang 50% sampai akhir bulan.',
    gambar: 'https://cdn.contoh.id/promo.jpg', cta_teks: 'Ambil Promo', cta_link: '/daftar',
    cta_link_2: '', aktif: '1'
  });
  ok(r.status === 302, 'promo baru dibuat');
  const promo = db.prepare("SELECT * FROM situs_halaman WHERE slug='promo-akhir-tahun'").get();
  ok(!!promo && promo.gambar === 'https://cdn.contoh.id/promo.jpg', 'foto promo tersimpan');
  const home2 = (await pub.req('/')).text;
  ok(/Promo Akhir Tahun/.test(home2), 'judul promo tampil di beranda');
  ok(/Diskon biaya pasang 50%/.test(teks(home2)), 'keterangan promo tampil di beranda');
  ok(/cdn\.contoh\.id\/promo\.jpg/.test(home2), 'foto promo tampil di beranda');
  const promoPage = (await pub.req('/halaman/promo-akhir-tahun')).text;
  ok(/Promo Akhir Tahun/.test(promoPage), 'halaman promo bisa dibuka');
  ok(/Promo lainnya/.test(teks(promoPage)), 'halaman promo menampilkan promo lain');

  /* ================================================= 6) ubah + hapus blok */
  console.log('\n[6] Ubah blok & hapus halaman');
  const blokKartu = bloks.filter(b => b.tipe === 'kartu')[0];
  tok = c.csrf((await c.req(`/admin/situs/halaman/${halamanId}`)).text);
  r = await c.post(`/admin/situs/halaman/${halamanId}/blok`, {
    _csrf: tok, id: String(blokKartu.id), tipe: 'kartu', judul: 'Backbone Fiber Diperbarui',
    isi: 'Jalur utama diperbarui.', aktif: '1'
  });
  ok(r.status === 302, 'edit blok disimpan');
  ok(/Backbone Fiber Diperbarui/.test((await pub.req('/halaman/jaringan-kami')).text), 'perubahan blok tampil');
  r = await c.post(`/admin/situs/halaman/blok/${blokKartu.id}/hapus`, { _csrf: tok });
  ok(r.status === 302, 'hapus blok');
  ok(!db.prepare('SELECT id FROM situs_blok WHERE id = ?').get(blokKartu.id), 'blok terhapus dari DB');

  r = await c.post(`/admin/situs/halaman/${halamanId}/hapus`, { _csrf: tok });
  ok(r.status === 302, 'hapus halaman');
  ok(!db.prepare('SELECT id FROM situs_halaman WHERE id = ?').get(halamanId), 'halaman terhapus');
  ok(db.prepare('SELECT COUNT(*) c FROM situs_blok WHERE halaman_id = ?').get(halamanId).c === 0,
    'blok halaman ikut terhapus');
  const hilang = await pub.req('/halaman/jaringan-kami');
  ok(hilang.status === 404, 'halaman terhapus → 404', String(hilang.status));

  /* ========================= 7) slug ganda & halaman nonaktif ditolak 404 */
  console.log('\n[7] Validasi slug & status');
  tok = c.csrf((await c.req('/admin/situs/halaman')).text);
  r = await c.post('/admin/situs/halaman/simpan', {
    _csrf: tok, judul: 'Ritel Dobel', jenis: 'ritel', slug: 'ritel'
  });
  ok(/err=/.test(r.loc) && /sudah dipakai/.test(loc(r)), 'slug ganda ditolak', loc(r).slice(0, 80));

  const bisnis = db.prepare("SELECT * FROM situs_halaman WHERE slug='bisnis'").get();
  r = await c.post(`/admin/situs/halaman/${bisnis.id}/simpan`, {
    _csrf: tok, judul: bisnis.judul, slug: 'bisnis', jenis: 'bisnis', menu_label: 'BISNIS',
    ringkasan: bisnis.ringkasan, di_menu: '1'
    // aktif tidak dikirim → nonaktif
  });
  ok(r.status === 302, 'simpan halaman tanpa centang aktif');
  ok(Number(db.prepare('SELECT aktif FROM situs_halaman WHERE id=?').get(bisnis.id).aktif) === 0,
    'centang “Aktif” yang dilepas menonaktifkan halaman');
  ok((await pub.req('/halaman/bisnis')).status === 404, 'halaman nonaktif → 404');
  // kembalikan aktif
  r = await c.post(`/admin/situs/halaman/${bisnis.id}/simpan`, {
    _csrf: tok, judul: bisnis.judul, slug: 'bisnis', jenis: 'bisnis', menu_label: 'BISNIS',
    ringkasan: bisnis.ringkasan, di_menu: '1', aktif: '1'
  });
  ok((await pub.req('/halaman/bisnis')).status === 200, 'halaman aktif kembali bisa dibuka');

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' - ' + e)); process.exitCode = 1; }
  db.close();
};

run().catch((e) => { console.error(e); process.exit(1); });

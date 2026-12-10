// Uji tampilan website publik baru (gaya penyedia internet grand retail):
//   • banner slide show, baris ikon layanan, seksi paket bertab, “Cara Berlangganan”
//   • SEMUA isinya bisa diedit / ditambah / dihapus dari Setting Website
//     (Konten Website: banner · ikon · langkah · menu · tab · footer · halaman)
//   • pengaturan di Tampilan Website benar-benar mengubah halaman
//
// Jalankan dengan DB BERSIH + server yang sama (lihat AGENTS.md → Cara test).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5305';
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const ada = (html, teks) => String(html || '').includes(teks);
const hitung = (html, pola) => (String(html || '').match(pola) || []).length;

function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) }
    });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf };
}

/** Ambil semua isian pada satu form (id) → objek siap POST ulang. */
function ambilForm(html, idForm) {
  const mulai = html.indexOf(`id="${idForm}"`);
  if (mulai < 0) return {};
  const akhir = html.indexOf('</form>', mulai);
  const bagian = html.slice(mulai, akhir + 7);
  const data = {};
  const reInput = /<input\b[^>]*>/g;
  let m;
  while ((m = reInput.exec(bagian))) {
    const tag = m[0];
    const name = (/name="([^"]+)"/.exec(tag) || [])[1];
    if (!name) continue;
    const tipe = (/type="([^"]+)"/.exec(tag) || [])[1] || 'text';
    if (tipe === 'submit' || tipe === 'file' || tipe === 'hidden') continue;
    if (tipe === 'checkbox') { if (/\bchecked\b/.test(tag)) data[name] = '1'; continue; }
    data[name] = (/value="([^"]*)"/.exec(tag) || [])[1] || '';
  }
  const reTa = /<textarea\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g;
  while ((m = reTa.exec(bagian))) data[m[1]] = m[2];
  return data;
}

const DB_FILE = `${process.env.BC_DATA_DIR}/billingnet.sqlite`;
function dbBaca() {
  return new Database(DB_FILE, { readonly: true, fileMustExist: true });
}

const run = async () => {
  /* ------------------------------------------------------- A. halaman depan */
  console.log('\n[A] Halaman depan — struktur tampilan');
  const c = client();
  const home = await c.req('/');
  ok(home.status === 200, 'beranda 200');
  const h = home.text;

  ok(ada(h, 'mk-topbar') && ada(h, 'mk-tabs'), 'bar atas: tab kategori (topbar)');
  ok(hitung(h, /class="mk-tab\b/g) === 3, 'bar atas: 3 tab (Residensial/Apartemen/Bisnis)');
  ok(ada(h, 'Residensial') && ada(h, 'Apartemen') && ada(h, 'Bisnis'), 'nama tab kategori tampil');
  ok(ada(h, 'Download Aplikasi') && ada(h, 'Bantuan') && ada(h, 'Cek Pesanan'), 'tautan cepat bar atas');
  ok(ada(h, 'mk-id-btn'), 'pil “ID” di kanan bar atas');

  ok(ada(h, 'mk-header') && ada(h, 'mk-navlink'), 'header + menu utama');
  ok(ada(h, 'Cek Lokasi Kamu di sini'), 'kotak “Cek Lokasi Kamu di sini”');
  ok(ada(h, 'Langganan Sekarang') && ada(h, 'mk-cta'), 'tombol “Langganan Sekarang”');
  ok(ada(h, 'mk-gold'), 'garis emas di bawah header');

  ok(ada(h, 'data-mk-slider'), 'banner slide show ada');
  ok(hitung(h, /class="mk-slide[ "]/g) === 3, 'banner: 3 slide bawaan');
  ok(ada(h, 'data-mk-slide-nav="-1"') && ada(h, 'data-mk-slide-nav="1"'), 'banner: tombol ← →');
  ok(hitung(h, /class="mk-dot\b/g) === 3, 'banner: 3 titik navigasi');
  ok(/data-interval="6000"/.test(h), 'banner: jeda gravitasi 6 detik (bawaan)');

  ok(ada(h, 'mk-quick'), 'baris ikon layanan cepat ada');
  ok(hitung(h, /class="mk-quick-item"/g) === 7, 'ikon cepat: 7 item bawaan');
  for (const label of ['Internet', 'Internet + Streaming', 'Internet + TV', 'Gamer', 'Promo', 'Speed Test', 'Pengaduan 24/7']) {
    ok(ada(h, label), `ikon cepat “${label}”`);
  }

  ok(ada(h, 'Nikmati Wifi Internet Rumah #WifiTerbaik Fiber'), 'judul seksi paket');
  ok(hitung(h, /class="mk-tabpaket/g) === 4, 'tab paket: 4 kategori');
  ok(hitung(h, /data-mk-subtab=/g) === 3, 'sub-tab filter: 3 pilihan');
  ok(hitung(h, /data-mk-panel=/g) === 4, 'panel paket: 4');
  ok(hitung(h, /class="mk-paket"/g) === 20, 'semua kartu paket dirender di SETIAP panel (5 paket × 4 tab)');
  ok(ada(h, 'kecepatan sampai dengan') && ada(h, 'Mbps'), 'kartu paket: pita kecepatan');
  ok(ada(h, 'Harga belum termasuk PPN'), 'kartu paket: catatan PPN');
  ok(ada(h, 'data-mk-filter-awal'), 'grid menyimpan filter awal sub-tab');

  ok(ada(h, 'mk-langkah') && ada(h, 'Cara Berlangganan'), 'seksi “Cara Berlangganan”');
  ok(hitung(h, /class="mk-langkah-item"/g) === 3, 'langkah: 3 langkah');
  ok(ada(h, 'Registrasi Sekarang') && ada(h, 'Lacak Proses Pesananmu') && ada(h, 'Lihat Cara Bayar'), 'tombol tiap langkah');

  ok(ada(h, 'mk-kota') && ada(h, 'data-mk-kota'), 'pita kota + pemilih kota');
  ok(hitung(h, /class="mk-footer-kolom"/g) === 4, 'footer: 4 kolom');
  ok(ada(h, 'mk-channel'), 'pita channel TV');

  /* ---------------------------------------------------------- B. konten CRUD */
  console.log('\n[B] Setting → Konten Website (tambah/ubah/hapus)');
  const login = await c.post('/login', { username: 'admin', password: 'admin123' });
  ok(login.status === 302, 'login admin berhasil');

  const setSitus = await c.req('/admin/situs');
  ok(setSitus.status === 200, 'halaman Setting Website 200');
  ok(ada(setSitus.text, '/admin/situs/konten'), 'Setting Website menaut ke Konten Website');
  ok(ada(setSitus.text, '/admin/situs/tampilan'), 'Setting Website menaut ke Tampilan Website');

  const konten = await c.req('/admin/situs/konten');
  ok(konten.status === 200, 'halaman Konten Website 200');
  ok(ada(konten.text, 'Halaman Depan'), 'grup tab “Halaman Depan” ada');
  ok(ada(konten.text, 'Banner Halaman Depan'), 'tab jenis “Banner Halaman Depan”');
  ok(ada(konten.text, 'Ikon Layanan Cepat'), 'tab jenis “Ikon Layanan Cepat”');
  ok(ada(konten.text, 'Langkah Cara Berlangganan'), 'tab jenis “Langkah Cara Berlangganan”');

  const desain = await c.req('/admin/situs/desain');
  ok(desain.status === 200, 'halaman Desain Website 200');
  ok(ada(desain.text, 'Tampilan website baru sedang aktif'), 'Desain Website menjelaskan tampilan baru aktif + tautan pengaturannya');

  const pageBanner = await c.req('/admin/situs/konten?jenis=banner');
  ok(pageBanner.status === 200, 'halaman jenis banner 200');
  ok(ada(pageBanner.text, 'name="cta"'), 'form banner punya isian “Teks tombol”');
  ok(ada(pageBanner.text, 'data-upload-target'), 'form banner punya tombol unggah gambar');
  const pageIkon = await c.req('/admin/situs/konten?jenis=ikon');
  ok(ada(pageIkon.text, 'name="ikon"') && ada(pageIkon.text, '<option value="gamepad"'), 'form ikon punya pilihan ikon');
  const pageLangkah = await c.req('/admin/situs/konten?jenis=langkah');
  ok(ada(pageLangkah.text, 'name="ikon"') && ada(pageLangkah.text, 'name="cta"'), 'form langkah: ikon + teks tombol');

  const csrfHome = c.csrf(pageIkon.text);
  ok(csrfHome.length > 10, 'token CSRF terbaca');

  // Tambah banner
  let r = await c.post('/admin/situs/konten/simpan', {
    _csrf: csrfHome, jenis: 'banner', judul: 'Banner Uji Otomatis', sub: 'Sub banner uji',
    link: '/daftar', cta: 'Gas Daftar', gambar: '', aktif: '1', urutan: '99'
  });
  ok(r.status === 302 && ada(decodeURIComponent(r.headers.get('location') || ''), 'Banner Uji Otomatis'), 'tambah banner');

  // Tambah ikon cepat
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: csrfHome, jenis: 'ikon', judul: 'Internet Bisnis', link: '/daftar', ikon: 'briefcase', aktif: '1', urutan: '99'
  });
  ok(r.status === 302, 'tambah ikon cepat');

  // Tambah langkah
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: csrfHome, jenis: 'langkah', judul: 'Survey Lokasi', sub: 'Tim kami mengecek lokasi.',
    link: '/cakupan', ikon: 'map', cta: 'Cek Lokasi', aktif: '1', urutan: '99'
  });
  ok(r.status === 302, 'tambah langkah berlangganan');

  const h2 = (await c.req('/')).text;
  ok(ada(h2, 'Banner Uji Otomatis') && ada(h2, 'Gas Daftar'), 'banner baru tampil di beranda (judul + tombol)');
  ok(hitung(h2, /class="mk-slide[ "]/g) === 4, 'jumlah slide bertambah menjadi 4');
  ok(ada(h2, 'Internet Bisnis'), 'ikon cepat baru tampil');
  ok(hitung(h2, /class="mk-quick-item"/g) === 8, 'jumlah ikon cepat menjadi 8');
  ok(ada(h2, '4. Survey Lokasi'), 'langkah baru tampil (nomor 4)');
  ok(ada(h2, 'Cek Lokasi') && hitung(h2, /class="mk-langkah-item"/g) === 4, 'jumlah langkah menjadi 4');

  // Edit ikon (judul) + nonaktifkan
  const db = dbBaca();
  const rowIkon = db.prepare("SELECT * FROM situs_konten WHERE jenis='ikon' AND judul='Internet Bisnis'").get();
  const rowBanner = db.prepare("SELECT * FROM situs_konten WHERE jenis='banner' AND judul='Banner Uji Otomatis'").get();
  const rowLangkah = db.prepare("SELECT * FROM situs_konten WHERE jenis='langkah' AND judul='Survey Lokasi'").get();
  ok(!!rowIkon && rowIkon.ikon === 'briefcase', 'kolom ikon tersimpan (briefcase)');
  ok(!!rowBanner && rowBanner.cta === 'Gas Daftar', 'kolom cta tersimpan');
  ok(!!rowBanner && rowBanner.sub === 'Sub banner uji', 'teks keterangan banner tidak diubah jadi slug', rowBanner && rowBanner.sub);
  db.close();

  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: csrfHome, id: String(rowIkon.id), jenis: 'ikon', judul: 'Internet Kantor', link: '/daftar', ikon: 'briefcase', aktif: '1'
  });
  ok(r.status === 302, 'edit ikon berhasil');
  const h3 = (await c.req('/')).text;
  ok(ada(h3, 'Internet Kantor') && !ada(h3, 'Internet Bisnis'), 'judul ikon berubah di beranda');

  // Nonaktifkan banner
  r = await c.post(`/admin/situs/konten/${rowBanner.id}/geser`, { _csrf: csrfHome, arah: 'naik' });
  ok(r.status === 302, 'geser urutan banner (aksi tersedia)');
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: csrfHome, id: String(rowBanner.id), jenis: 'banner', judul: 'Banner Uji Otomatis', sub: 'Sub', link: '/daftar', cta: 'Gas'
    // aktif tidak dikirim → jadi 0 (semua checkbox tidak dicentang)
  });
  const h4 = (await c.req('/')).text;
  ok(!ada(h4, 'Banner Uji Otomatis'), 'banner nonaktif tidak tampil di beranda');

  // Hapus ketiganya
  for (const row of [rowIkon, rowBanner, rowLangkah]) {
    const del = await c.post(`/admin/situs/konten/${row.id}/hapus`, { _csrf: csrfHome });
    ok(del.status === 302, `hapus konten “${row.judul}”`);
  }
  const h5 = (await c.req('/')).text;
  ok(!ada(h5, 'Internet Kantor') && !ada(h5, 'Banner Uji Otomatis') && !ada(h5, 'Survey Lokasi'), 'konten terhapus hilang dari beranda');
  ok(hitung(h5, /class="mk-slide[ "]/g) === 3, 'slide kembali 3 setelah banner dihapus');

  /* --------------------------------------------------------- C. pengaturan */
  console.log('\n[C] Setting → Tampilan Website');
  const tam = await c.req('/admin/situs/tampilan');
  ok(tam.status === 200, 'halaman Tampilan Website 200');
  for (const [field, label] of [
    ['market_banner_aktif', 'banner aktif'], ['market_banner_interval', 'jeda banner'],
    ['market_banner_tinggi', 'tinggi banner'], ['market_ikon_aktif', 'ikon cepat'],
    ['market_langkah_aktif', 'seksi langkah'], ['market_langkah_judul', 'judul langkah'],
    ['market_wa_label', 'label WhatsApp'], ['market_id_teks', 'teks pil ID']
  ]) {
    ok(ada(tam.text, `name="${field}"`), `pengaturan “${label}” bisa diubah (${field})`);
  }

  const formAsli = ambilForm(tam.text, 'form-tampilan');
  ok(Object.keys(formAsli).length > 30, 'form tampilan memuat semua isian', String(Object.keys(formAsli).length));

  const csrfTam = c.csrf(tam.text);
  ok(csrfTam.length > 10, 'token CSRF halaman tampilan terbaca');

  async function simpanTampilan(ubah) {
    const data = { ...formAsli, _csrf: csrfTam, ...ubah };
    for (const k of Object.keys(data)) if (data[k] == null) data[k] = '';
    // checkbox tidak dicentang = tidak dikirim
    for (const k of Object.keys(ubah)) if (ubah[k] === false) { delete data[k]; delete ubah[k]; }
    return c.post('/admin/situs/tampilan', data);
  }

  let s = await simpanTampilan({ market_banner_interval: '9', market_langkah_judul: 'Cara Daftar Internet' });
  ok(s.status === 302, 'simpan tampilan (jeda 9 dtk + judul langkah)');
  let hh = (await c.req('/')).text;
  ok(/data-interval="9000"/.test(hh), 'jeda banner mengikuti pengaturan (9 dtk)');
  ok(ada(hh, 'Cara Daftar Internet'), 'judul seksi langkah mengikuti pengaturan');

  // Matikan banner
  s = await simpanTampilan({ market_banner_aktif: false });
  hh = (await c.req('/')).text;
  ok(!ada(hh, 'data-mk-slider') && !ada(hh, 'mk-banner'), 'banner disembunyikan saat pengaturan dimatikan');
  ok(ada(hh, 'mk-quick'), 'ikon cepat tetap tampil saat banner dimatikan');
  s = await simpanTampilan({ market_banner_aktif: '1' });

  // Matikan ikon cepat
  s = await simpanTampilan({ market_ikon_aktif: false });
  hh = (await c.req('/')).text;
  ok(!ada(hh, 'class="mk-quick"') && !ada(hh, 'mk-quick-item'), 'baris ikon cepat disembunyikan');
  s = await simpanTampilan({ market_ikon_aktif: '1' });

  // Matikan seksi langkah
  s = await simpanTampilan({ market_langkah_aktif: false });
  hh = (await c.req('/')).text;
  ok(!ada(hh, 'mk-langkah'), 'seksi “Cara Berlangganan” disembunyikan');
  s = await simpanTampilan({ market_langkah_aktif: '1' });

  // Ganti judul seksi paket & teks tombol header
  s = await simpanTampilan({ market_paket_judul: 'Paket Internet Kami', market_cta_teks: 'Daftar Sekarang' });
  hh = (await c.req('/')).text;
  ok(ada(hh, 'Paket Internet Kami'), 'judul seksi paket bisa diganti');
  ok(ada(hh, 'Daftar Sekarang'), 'teks tombol header bisa diganti');

  // Nomor WhatsApp mengambang
  s = await simpanTampilan({ market_wa_aktif: '1', market_wa_nomor: '081234567890', market_wa_teks: 'Yuk Langganan', market_wa_label: 'Chat Kami' });
  hh = (await c.req('/')).text;
  ok(ada(hh, 'wa.me/6281234567890'), 'tombol WhatsApp mengambang memakai nomor pengaturan');
  ok(ada(hh, 'Yuk Langganan') && ada(hh, 'Chat Kami'), 'teks & label tombol WhatsApp');

  /* ------------------------------------------------------------ D. halaman */
  console.log('\n[D] Halaman statis & reset');
  const hal = await c.req('/halaman/tentang-kami');
  ok(hal.status === 200, 'halaman statis /halaman/tentang-kami 200');
  ok(ada(hal.text, 'mk-header') && ada(hal.text, 'mk-footer'), 'halaman statis memakai header & footer baru');
  ok(ada(hal.text, 'Tentang Kami'), 'judul halaman statis tampil');

  const reset = await c.post('/admin/situs/tampilan/reset', { _csrf: c.csrf((await c.req('/admin/situs/tampilan')).text) });
  ok(reset.status === 302, 'reset teks tampilan');
  hh = (await c.req('/')).text;
  ok(/data-interval="6000"/.test(hh), 'reset mengembalikan jeda banner bawaan');
  ok(ada(hh, 'Nikmati Wifi Internet Rumah #WifiTerbaik Fiber'), 'reset mengembalikan judul seksi paket bawaan');
  ok(ada(hh, 'Langganan Sekarang'), 'reset mengembalikan teks tombol bawaan');

  /* ------------------------------------------------------------- E. dataset */
  console.log('\n[E] Data & migrasi');
  const db2 = dbBaca();
  const kolom = db2.prepare('PRAGMA table_info(situs_konten)').all().map(x => x.name);
  ok(kolom.includes('ikon') && kolom.includes('cta'), 'tabel situs_konten punya kolom ikon & cta');
  ok(db2.prepare("SELECT COUNT(*) c FROM situs_konten WHERE jenis='banner'").get().c === 3, 'seed banner = 3');
  ok(db2.prepare("SELECT COUNT(*) c FROM situs_konten WHERE jenis='ikon'").get().c === 7, 'seed ikon cepat = 7');
  ok(db2.prepare("SELECT COUNT(*) c FROM situs_konten WHERE jenis='langkah'").get().c === 3, 'seed langkah = 3');
  const subs = db2.prepare("SELECT judul, nilai FROM situs_konten WHERE jenis='subtab' ORDER BY urutan").all();
  ok(subs.length === 3, 'sub-tab paket = 3 (rentang kecepatan)', JSON.stringify(subs.map(x => x.judul)));
  ok(subs.some(x => String(x.nilai).includes('"max":29')), 'sub-tab pertama menyaring paket < 30 Mbps');
  const set = db2.prepare("SELECT value FROM settings WHERE key='situs.market_langkah_judul'").get();
  ok(!!set, 'setting situs.market_langkah_judul tersimpan di DB');
  db2.close();

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) {
    console.log('Gagal:'); errors.forEach(e => console.log(' - ' + e));
    process.exit(1);
  }
};

run().catch((e) => { console.error(e); process.exit(1); });

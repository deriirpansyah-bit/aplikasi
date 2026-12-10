// Uji **tampilan website publik gaya marketplace** (mengikuti contoh referensi)
// + semua pengaturannya bisa **edit / tambah / hapus**.
//
//   BC_DATA_DIR=…/.mk TEST_BASE=http://127.0.0.1:5951 TZ=Asia/Jakarta \
//     SHOT_DIR=/tmp/shots NODE_PATH=… node tests/situs-market.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5951';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(p, opts = {}) {
    const res = await fetch(BASE + p, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

(async () => {
  process.env.BC_DATA_DIR = DATA_DIR;
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();

  /* ============================================ 1) struktur halaman depan */
  console.log('\n== 1) Halaman depan memakai tampilan marketplace ==');
  /* Nomor telepon situs dipakai tombol WhatsApp mengambang (bila kosong,
     tombol tidak dirender — perilaku yang benar). */
  db.prepare("INSERT INTO settings (key,value) VALUES ('situs.telepon','081200000999') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  let r = await c.req('/');
  const h = r.text;
  ok(r.status === 200, 'beranda 200', String(r.status));
  for (const bagian of ['mk-topbar', 'mk-header', 'mk-gold', 'mk-banner', 'mk-quick', 'mk-paket-seksi',
    'mk-langkah', 'mk-channel', 'mk-kota', 'mk-legal', 'mk-hiburan', 'mk-footer', 'mk-wa']) {
    ok(h.includes(bagian), `bagian “${bagian}” ada di beranda`);
  }
  ok(/market\.css/.test(h), 'CSS tampilan baru dimuat');
  ok(/market\.js/.test(h), 'JS tampilan baru dimuat');
  ok(/Nikmati Wifi Internet Rumah #WifiTerbaik Fiber/.test(teks(h)), 'judul seksi paket tampil');
  ok((h.match(/data-mk-slide="/g) || []).length >= 3, 'banner slide show dirender dari konten',
    String((h.match(/data-mk-slide="/g) || []).length));
  ok((h.match(/class="mk-quick-item"/g) || []).length >= 5, 'baris ikon layanan cepat dirender',
    String((h.match(/class="mk-quick-item"/g) || []).length));
  ok((h.match(/class="mk-langkah-item"/g) || []).length >= 3, 'langkah “Cara Berlangganan” dirender',
    String((h.match(/class="mk-langkah-item"/g) || []).length));
  ok(/Syarat dan Ketentuan/.test(teks(h)), 'accordion syarat & ketentuan tampil');
  ok(/Channel TV/.test(teks(h)), 'pita channel TV tampil');
  ok(/Temukan/.test(teks(h)) && /Kota Kamu/.test(teks(h)), 'pita “temukan di kota kamu” tampil');
  ok(/Langganan Sekarang/.test(teks(h)), 'tombol CTA “Langganan Sekarang” tampil');
  ok(/Cek Lokasi Kamu di sini/.test(teks(h)), 'kotak cek lokasi tampil');
  ok(/DOWNLOAD APLIKASI/i.test(teks(h)), 'blok download aplikasi di footer tampil');
  ok(/App Store/.test(teks(h)) && /Google Play/.test(teks(h)), 'badge App Store & Google Play tampil');

  const kartu = (h.match(/class="mk-paket"/g) || []).length;
  ok(kartu > 0, 'kartu paket dirender dari data nyata', String(kartu));
  const paketAktif = db.prepare('SELECT COUNT(*) c FROM paket WHERE aktif = 1').get().c;
  ok(kartu >= paketAktif, 'jumlah kartu ≥ paket aktif', `${kartu} vs ${paketAktif}`);
  ok(/Rp\s?154\.000/.test(h) || /Rp\s?\d{3}\.\d{3}/.test(h), 'harga paket tampil sebagai Rupiah');
  const tabs = (h.match(/data-mk-tab=/g) || []).length;
  const subtabs = (h.match(/data-mk-subtab=/g) || []).length;
  ok(tabs >= 3, 'tab kategori paket dirender', String(tabs));
  ok(subtabs >= 2, 'sub-tab filter dirender', String(subtabs));

  /* Footer 4 kolom dari database */
  const kolom = db.prepare("SELECT judul FROM situs_konten WHERE jenis='footer_kolom' ORDER BY urutan").all();
  ok(kolom.length >= 3, 'kolom footer tersimpan', String(kolom.length));
  for (const k of kolom) ok(teks(h).includes(k.judul), `kolom footer “${k.judul}” tampil`);

  /* ================================================= 2) halaman statis */
  console.log('\n== 2) Halaman statis buatan admin ==');
  r = await c.req('/halaman/tentang-kami');
  ok(r.status === 200, 'halaman statis /halaman/tentang-kami 200', String(r.status));
  ok(/Tentang Kami/.test(teks(r.text)), 'judul halaman statis tampil');
  r = await c.req('/halaman/tidak-ada-sama-sekali');
  ok(r.status === 404, 'slug tidak ada → 404 (bukan error server)', String(r.status));

  /* ================================= 3) admin: Konten Website (CRUD) */
  console.log('\n== 3) Setting Website → Konten Website (tambah/edit/hapus) ==');
  r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');

  r = await c.req('/admin/situs/konten');
  tok = c.csrf(r.text);
  ok(r.status === 200, 'halaman Konten Website 200', String(r.status));
  for (const grupLabel of ['Halaman Depan', 'Header & Menu', 'Paket & Channel', 'Seksi Halaman', 'Footer', 'Halaman Statis']) {
    ok(teks(r.text).includes(grupLabel), `tab grup “${grupLabel}” ada`);
  }
  /* Tiap jenis konten punya tab sendiri — pastikan bisa dibuka & ada formnya. */
  const jenisUji = [
    ['banner', 'Banner Halaman Depan'], ['ikon', 'Ikon Layanan Cepat'], ['langkah', 'Langkah Cara Berlangganan'],
    ['menu', 'Menu Utama'], ['submenu', 'Sub-menu'], ['topbar', 'Tab Bar Kategori'],
    ['channel', 'Channel TV'], ['kota', 'Kota / Kabupaten'], ['tab', 'Tab Paket'],
    ['subtab', 'Sub-tab Paket'], ['footer_kolom', 'Kolom Footer'], ['footer_link', 'Tautan Footer'],
    ['legal', 'Butir Syarat'], ['unggulan', 'Keunggulan'], ['halaman', 'Halaman Statis']
  ];
  for (const [jenis, label] of jenisUji) {
    const x = await c.req(`/admin/situs/konten?jenis=${jenis}`);
    ok(x.status === 200 && teks(x.text).includes(label) && /name="judul"/.test(x.text),
      `jenis konten “${label}” bisa dikelola (${jenis})`, String(x.status));
  }

  /* TAMBAH menu */
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: tok, jenis: 'menu', judul: 'Uji Menu Baru', link: '/cek', urutan: '99', aktif: '1'
  });
  ok(r.status === 302 && /ditambahkan/.test(loc(r)), 'tambah menu berhasil', loc(r).slice(0, 100));
  const menuBaru = db.prepare("SELECT * FROM situs_konten WHERE jenis='menu' AND judul='Uji Menu Baru'").get();
  ok(!!menuBaru, 'menu baru tersimpan di database');
  r = await c.req('/');
  ok(/Uji Menu Baru/.test(r.text), 'menu baru langsung tampil di halaman depan');

  /* EDIT menu */
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: tok, id: String(menuBaru.id), jenis: 'menu', judul: 'Uji Menu Diubah', link: '/status', urutan: '99', aktif: '1'
  });
  ok(/diperbarui/.test(loc(r)), 'edit menu berhasil', loc(r).slice(0, 90));
  r = await c.req('/');
  ok(/Uji Menu Diubah/.test(r.text) && !/Uji Menu Baru/.test(r.text), 'perubahan menu tampil di beranda');

  /* SUB-MENU (induk) */
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: tok, jenis: 'submenu', induk: String(menuBaru.id), judul: 'Sub Uji', link: '/cakupan', urutan: '10', aktif: '1'
  });
  ok(/ditambahkan/.test(loc(r)), 'tambah sub-menu berhasil');
  const subBaru = db.prepare("SELECT * FROM situs_konten WHERE jenis='submenu' AND judul='Sub Uji'").get();
  ok(subBaru && Number(subBaru.induk) === Number(menuBaru.id), 'sub-menu tersimpan dengan induk benar');
  r = await c.req('/');
  ok(/Sub Uji/.test(r.text), 'sub-menu tampil di dropdown beranda');
  /* sub-menu tanpa induk ditolak */
  r = await c.post('/admin/situs/konten/simpan', { _csrf: tok, jenis: 'submenu', judul: 'Tanpa Induk', link: '/x' });
  ok(/err=/.test(r.loc), 'sub-menu tanpa induk ditolak', loc(r).slice(0, 90));

  /* CHANNEL TV baru + edit + hapus */
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: tok, jenis: 'channel', judul: 'Channel Uji', gambar: '', link: '', urutan: '99', aktif: '1'
  });
  const chBaru = db.prepare("SELECT * FROM situs_konten WHERE jenis='channel' AND judul='Channel Uji'").get();
  ok(!!chBaru, 'tambah channel berhasil');
  r = await c.req('/');
  ok(/Channel Uji/.test(r.text), 'channel baru tampil di beranda');
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: tok, id: String(chBaru.id), jenis: 'channel', judul: 'Channel Uji X', urutan: '99', aktif: '0'
  });
  ok(/diperbarui/.test(loc(r)), 'edit channel berhasil');
  r = await c.req('/');
  ok(!/Channel Uji X/.test(r.text), 'channel nonaktif tidak tampil di beranda');

  /* KOTA baru */
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: tok, jenis: 'kota', judul: 'Kota Uji', sub: 'Kab. Uji', urutan: '99', aktif: '1'
  });
  ok(db.prepare("SELECT id FROM situs_konten WHERE jenis='kota' AND judul='Kota Uji'").get(), 'tambah kota berhasil');
  r = await c.req('/');
  ok(/Kota Uji/.test(r.text), 'kota baru tampil di pemilih kota');

  /* BUTIR SYARAT baru */
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: tok, jenis: 'legal', judul: 'Butir syarat uji dari admin.', urutan: '99', aktif: '1'
  });
  ok(db.prepare("SELECT id FROM situs_konten WHERE jenis='legal' AND judul LIKE 'Butir syarat uji%'").get(),
    'tambah butir syarat berhasil');
  r = await c.req('/');
  ok(/Butir syarat uji dari admin/.test(r.text), 'butir syarat baru tampil');

  /* HALAMAN STATIS baru */
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: tok, jenis: 'halaman', judul: 'Halaman Uji', sub: 'halaman-uji',
    isi: '<p>Isi halaman uji dari admin.</p>', urutan: '99', aktif: '1'
  });
  ok(/ditambahkan/.test(loc(r)), 'tambah halaman statis berhasil', loc(r).slice(0, 90));
  r = await c.req('/halaman/halaman-uji');
  ok(r.status === 200 && /Isi halaman uji dari admin/.test(r.text), 'halaman statis baru bisa dibuka', String(r.status));
  /* slug ganda ditolak */
  r = await c.post('/admin/situs/konten/simpan', {
    _csrf: tok, jenis: 'halaman', judul: 'Halaman Dobel', sub: 'halaman-uji', isi: '<p>x</p>'
  });
  ok(/err=/.test(r.loc) && /sudah dipakai/.test(loc(r)), 'slug ganda ditolak', loc(r).slice(0, 90));

  /* URUTAN (geser) */
  const sebelum = db.prepare("SELECT judul FROM situs_konten WHERE jenis='legal' ORDER BY urutan, id LIMIT 2").all().map(x => x.judul);
  const idPertama = db.prepare("SELECT id FROM situs_konten WHERE jenis='legal' ORDER BY urutan, id LIMIT 1").get().id;
  r = await c.post(`/admin/situs/konten/${idPertama}/geser`, { _csrf: tok, arah: 'turun' });
  const sesudah = db.prepare("SELECT judul FROM situs_konten WHERE jenis='legal' ORDER BY urutan, id LIMIT 2").all().map(x => x.judul);
  ok(JSON.stringify(sebelum) !== JSON.stringify(sesudah), 'tombol urutan mengubah urutan tampil', JSON.stringify(sesudah));

  /* HAPUS (beserta turunan) */
  r = await c.post(`/admin/situs/konten/${menuBaru.id}/hapus`, { _csrf: tok });
  ok(r.status === 302 && /dihapus/.test(loc(r)), 'hapus menu berhasil', loc(r).slice(0, 90));
  ok(!db.prepare('SELECT id FROM situs_konten WHERE id = ?').get(menuBaru.id), 'menu terhapus dari database');
  ok(!db.prepare("SELECT id FROM situs_konten WHERE jenis='submenu' AND judul='Sub Uji'").get(),
    'sub-menu turunannya ikut terhapus');
  r = await c.req('/');
  ok(!/Uji Menu Diubah/.test(r.text), 'menu terhapus tidak tampil lagi');

  /* ==================== 4) admin: Tampilan Website (teks & banner) ===== */
  console.log('\n== 4) Setting Website → Tampilan Website ==');
  r = await c.req('/admin/situs/tampilan');
  tok = c.csrf(r.text);
  ok(r.status === 200, 'halaman Tampilan Website 200', String(r.status));
  for (const label of ['Tampilkan halaman gaya marketplace', 'Teks tombol utama (header)', 'Judul seksi paket',
    'Catatan harga di kartu paket', 'Judul seksi hiburan', 'Nomor WhatsApp tombol mengambang']) {
    ok(r.text.includes(label), `pengaturan “${label}” ada`);
  }
  r = await c.post('/admin/situs/tampilan', {
    _csrf: tok,
    market_aktif: '1', market_deskripsi: 'Deskripsi uji',
    market_app_teks: 'Unduh App', market_app_link: '/portal/app',
    market_bantuan_teks: 'Bantuan Uji', market_bantuan_link: '/lapor',
    market_teman_teks: 'Teman Uji', market_teman_link: '/daftar',
    market_pesanan_teks: 'Pesanan Uji', market_pesanan_link: '/status',
    market_lokasi_teks: 'Cek Lokasi Uji', market_lokasi_link: '/cakupan',
    market_cta_teks: 'Langganan Uji', market_cta_link: '/daftar',
    market_channel_judul: 'Channel Uji', market_channel_link_teks: 'Lihat Semua', market_channel_link: '/halaman/channel-tv',
    market_kota_judul: '', market_kota_sub: 'Sub kota uji', market_kota_label: 'Pilih Kota',
    market_hero_aktif: '1', market_hero_judul: 'Hero Uji', market_hero_sub: 'Sub hero',
    market_hero_cta_teks: 'Tombol Hero', market_hero_cta_link: '/daftar',
    market_paket_judul: 'Paket Uji', market_paket_sub: 'Sub paket', market_ppn_catatan: 'Harga + PPN',
    market_legal_judul: 'Syarat Uji',
    market_hiburan_aktif: '1', market_hiburan_kicker: 'Kicker Uji', market_hiburan_judul: 'Hiburan Uji',
    market_hiburan_sub: 'Sub hiburan', market_hiburan_harga_label: 'Mulai', market_hiburan_harga: 'Rp 1.000',
    market_hiburan_cta_teks: 'Cta Hiburan', market_hiburan_cta_link: '/daftar',
    market_footer_deskripsi: 'Deskripsi footer uji', market_app_label: 'DOWNLOAD UJI',
    market_appstore: '', market_playstore: '',
    market_wa_aktif: '1', market_wa_nomor: '081200001234', market_wa_teks: 'WA Uji', market_wa_pesan: 'Halo uji',
    market_pwa: '1'
  });
  ok(r.status === 302 && /disimpan/.test(loc(r)), 'simpan tampilan berhasil', loc(r).slice(0, 100));
  r = await c.req('/');
  const baru = r.text;
  ok(/Paket Uji/.test(teks(baru)), 'judul seksi paket berubah sesuai pengaturan');
  ok(/Harga \+ PPN/.test(teks(baru)), 'catatan PPN berubah');
  ok(/Hiburan Uji/.test(teks(baru)), 'seksi hiburan berubah');
  ok(/Langganan Uji/.test(teks(baru)), 'tombol CTA header berubah');
  ok(/Cek Lokasi Uji/.test(teks(baru)), 'teks kotak lokasi berubah');
  ok(/Syarat Uji/.test(teks(baru)), 'judul syarat berubah');
  ok(/WA Uji/.test(teks(baru)), 'teks tombol WhatsApp berubah');
  ok(/wa\.me\/6281200001234/.test(baru), 'tautan WhatsApp memakai nomor yang diisi', (baru.match(/wa\.me\/[\d]+/) || [''])[0]);

  /* Reset teks bawaan */
  r = await c.post('/admin/situs/tampilan/reset', { _csrf: tok });
  ok(/bawaan/.test(loc(r)), 'reset teks tampilan berhasil', loc(r).slice(0, 90));
  r = await c.req('/');
  ok(/Nikmati Wifi Internet Rumah #WifiTerbaik Fiber/.test(teks(r.text)), 'teks kembali ke bawaan setelah reset');

  /* Matikan tampilan market → halaman lama dipakai (cadangan) */
  r = await c.post('/admin/situs/tampilan', { _csrf: tok, market_aktif: '0' });
  r = await c.req('/');
  ok(r.status === 200 && !/mk-topbar/.test(r.text), 'market nonaktif → halaman lama dipakai', String(r.status));
  r = await c.post('/admin/situs/tampilan', { _csrf: tok, market_aktif: '1' });
  r = await c.req('/');
  ok(/mk-topbar/.test(r.text), 'market diaktifkan lagi');

  /* ======================= 5) paket nonaktif tidak tampil =============== */
  console.log('\n== 5) Kartu paket hanya dari paket AKTIF ==');
  const nonaktif = db.prepare('SELECT nama FROM paket WHERE aktif = 0 LIMIT 1').get();
  if (nonaktif) {
    r = await c.req('/');
    ok(!new RegExp(nonaktif.nama.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(teks(r.text)),
      'paket nonaktif tidak ditampilkan', nonaktif.nama);
  } else ok(true, '(tidak ada paket nonaktif untuk diuji)');

  /* ============================== 6) tampilan browser =================== */
  console.log('\n== 6) Browser: tampilan & interaksi ==');
  if (!chromium) {
    console.log('  (playwright tidak tersedia — uji tampilan dilewati)');
  } else {
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    ok(await page.locator('.mk-topbar').isVisible(), 'bar atas tampil');
    ok(await page.locator('.mk-header').isVisible(), 'header tampil');
    ok(await page.locator('.mk-channel').isVisible(), 'pita channel tampil');
    ok(await page.locator('.mk-kota').isVisible(), 'pita kota (ungu) tampil');
    ok(await page.locator('.mk-paket').count() > 0, 'kartu paket tampil di browser');
    ok(await page.locator('.mk-legal details').isVisible(), 'accordion syarat tampil');

    /* CTA kuning terlihat */
    const warna = await page.locator('.mk-cta').first().evaluate(el => getComputedStyle(el).backgroundColor);
    ok(/245,\s*166,\s*35/.test(warna), 'tombol CTA kuning/emas seperti referensi', warna);
    const ungu = await page.locator('.mk-kota').evaluate(el => getComputedStyle(el).backgroundColor);
    ok(/91,\s*26,\s*110/.test(ungu), 'pita kota berwarna ungu', ungu);

    /* Klik tab paket → panel berganti */
    const jmlTab = await page.locator('[data-mk-tab]').count();
    if (jmlTab > 1) {
      await page.locator('[data-mk-tab]').nth(1).click();
      await page.waitForTimeout(200);
      ok(await page.locator('[data-mk-panel]').nth(1).evaluate(el => el.classList.contains('active')),
        'klik tab paket mengganti panel');
    } else ok(true, '(hanya satu tab)');

    /* Sub-tab filter menyaring kartu */
    const sub = page.locator('[data-mk-subtab]').first();
    if (await sub.count()) {
      await sub.click();
      await page.waitForTimeout(200);
      ok(await sub.evaluate(el => el.classList.contains('active')), 'sub-tab aktif setelah diklik');
    }

    /* Dropdown menu */
    const drop = page.locator('[data-mk-drop]').first();
    if (await drop.count()) {
      await drop.click();
      await page.waitForTimeout(150);
      ok(await page.locator('.mk-navdrop.buka').count() > 0, 'dropdown menu terbuka saat diklik');
    }

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!overflow, 'desktop tanpa overflow horizontal');
    await page.screenshot({ path: `${SHOT}/situs-market-desktop.png`, fullPage: true }).catch(() => {});
    ok(errs.length === 0, 'tidak ada error JavaScript', errs.slice(0, 3).join(' | '));
    await browser.close();

    /* Mobile */
    const b2 = await chromium.launch();
    const p2 = await b2.newPage({ viewport: { width: 390, height: 844 } });
    await p2.goto(BASE + '/', { waitUntil: 'networkidle' });
    ok(await p2.locator('.mk-burger').isVisible(), 'tombol menu mobile tampil');
    await p2.click('.mk-burger');
    await p2.waitForTimeout(150);
    ok(await p2.locator('[data-mk-mobile]').isVisible(), 'menu mobile terbuka');
    const ofM = await p2.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!ofM, 'mobile 390px tanpa overflow horizontal', String(await p2.evaluate(() => document.documentElement.scrollWidth)));
    await p2.screenshot({ path: `${SHOT}/situs-market-mobile.png`, fullPage: true }).catch(() => {});
    await b2.close();
  }

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

// Uji dua permintaan pemilik aplikasi:
//  1. **Edit Layanan → “Daftar User” (Konfigurasi Mikrotik)** punya fungsi
//     filter/pencarian user (ketik → daftar menyempit, pilih → User Mikrotik &
//     Profil terisi).
//  2. **Master Data → Variabel Pesan WhatsApp** lengkap dengan Tambah / Edit /
//     Hapus, dan variabel tambahan benar-benar terpakai saat pesan dirender.
//
// Router Mikrotik tiruan menyediakan banyak PPPoE secret agar pencarian terasa
// gunanya; pengujian UI memakai Playwright.
//
//   BC_DATA_DIR=…/.tvr TEST_BASE=http://127.0.0.1:9380 FAKE_API_PORT=24391 \
//     SHOT_DIR=/tmp/shots NODE_PATH=… node tests/variabel-wa-daftar-user.mjs
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9380';
const DATA_DIR = process.env.BC_DATA_DIR;
const PORT_API = Number(process.env.FAKE_API_PORT || 24391);
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const PASS = 'rahasia';
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };

/* ---------------------------------------------- router tiruan: banyak secret */
function mulaiRouter(port) {
  const secrets = [];
  for (let i = 1; i <= 40; i++) {
    const n = String(i).padStart(4, '0');
    secrets.push({
      id: '*' + i, name: `ckn16${n}`, password: 'x', service: 'pppoe',
      profile: i % 3 === 0 ? '35M' : (i % 3 === 1 ? '25M' : 'home-10mbps'), disabled: 'false'
    });
  }
  secrets.push({ id: '*90', name: 'gudang-pos', password: 'x', service: 'pppoe', profile: '35M', disabled: 'true' });
  const calls = [];
  const server = net.createServer((sock) => {
    const parser = new rosApi.SentenceParser();
    const send = (w) => { if (!sock.destroyed) sock.write(rosApi.encodeSentence(w)); };
    const attrs = (words) => {
      const a = {};
      for (const w of words.slice(1)) {
        if (w.charAt(0) !== '=') continue;
        const eq = w.indexOf('=', 1);
        if (eq > 0) a[w.slice(1, eq)] = w.slice(eq + 1);
      }
      return a;
    };
    sock.on('data', (chunk) => {
      for (const words of parser.push(chunk)) {
        const cmd = words[0]; const a = attrs(words);
        calls.push({ cmd, attrs: a });
        if (cmd === '/login') { send(a.password === PASS ? ['!done'] : ['!trap', '=message=invalid user name or password']); if (a.password !== PASS) send(['!done']); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.25 (stable)', '=uptime=2w']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', '=name=CIKONENG']); send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') {
          for (const s of secrets) send(['!re', `=.id=${s.id}`, `=name=${s.name}`, `=password=${s.password}`,
            `=service=${s.service}`, `=profile=${s.profile}`, `=disabled=${s.disabled}`]);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') {
          send(['!re', '=name=default']); send(['!re', '=name=25M']); send(['!re', '=name=35M']);
          send(['!re', '=name=home-10mbps']); send(['!done']); continue;
        }
        if (cmd === '/interface/print') { send(['!done']); continue; }
        if (cmd === '/ip/hotspot/active/print') { send(['!done']); continue; }
        if (cmd === '/ppp/active/print') { send(['!done']); continue; }
        send(['!done']);
      }
    });
    sock.on('error', () => {});
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r({
    secrets, calls, close: () => new Promise(x => server.close(x))
  })));
}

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
  return { req, post, csrf, ck };
}

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const router = await mulaiRouter(PORT_API);
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  /* --------------------------------------------------------- prasyarat */
  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();

  r = await c.req('/admin/mikrotik/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/mikrotik', {
    _csrf: tok, integrasi: 'router', nama: 'CIKONENG', host: '127.0.0.1', mode: 'api', port: String(PORT_API),
    api_port: '443', username: 'admin', password: PASS, aktif: '1',
    cache_aktif: '1', cache_sync_user: '1', cache_monitor: '1', cache_secret: '1', cache_profile: '1', cache_active: '1',
    ttl_secret: '300', ttl_profile: '1800', ttl_active: '60'
  });
  const routerId = (/\/admin\/mikrotik\/(\d+)/.exec(r.loc) || [])[1];
  ok(!!routerId, 'router tiruan terdaftar', String(routerId));

  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Daftar User', telepon: '081200090001', alamat: 'Jl Daftar',
    area_id: String(areaId), paket_id: String(paket.id), tarif: '165000', jatuh_tempo: '10',
    tanggal_daftar: '2026-11-20', aktif: '1', kode_unik_aktif: '0', mt_action: ''
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Daftar User'").get();
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel.id);
  ok(!!lay, 'pelanggan + layanan uji dibuat', `layanan ${lay && lay.id}`);

  /* ================================================================== 1 */
  console.log('\n== 1) Edit Layanan: “Daftar User” punya pencarian ==');
  r = await c.req(`/admin/layanan/${lay.id}/edit`);
  ok(r.status === 200, 'halaman Edit Layanan terbuka', String(r.status));
  ok(/data-cari-user/.test(r.text), 'pembungkus pencarian user ada di kartu Konfigurasi Mikrotik');
  ok(/id="cari-daftar-user"/.test(r.text), 'kolom pencarian “Cari user Mikrotik pada Daftar User” ada');
  ok(/id="daftar-user"/.test(r.text), 'daftar user (select) tetap ada sebagai sumber nilai');
  ok(/assets\/js\/cari-user\.js/.test(r.text), 'script cari-user.js dimuat di halaman Edit Layanan');

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
  await page.goto(BASE + `/admin/layanan/${lay.id}/edit`, { waitUntil: 'networkidle' });
  /* Pilih router → daftar user dimuat otomatis dari router tiruan. */
  await page.selectOption('#f-mikrotik_id', String(routerId));
  await page.waitForFunction(() => {
    const s = document.getElementById('daftar-user');
    return s && s.options.length > 5;
  }, { timeout: 25000 });
  const jmlOpsi = await page.evaluate(() => document.getElementById('daftar-user').options.length - 1);
  ok(jmlOpsi === 41, 'daftar user terisi 41 user dari router', String(jmlOpsi));
  ok(!(await page.locator('#daftar-user').isVisible()), 'select lama disembunyikan (nilai form tetap dipakai)');

  /* Halaman ini punya 3 komponen pencarian (Daftar User, ODC, ODP) → selector
     dibatasi ke wrapper milik field Daftar User (#daftar-user). */
  const wrapCari = page.locator('[data-cari-user]:has(#daftar-user)');
  const cari = page.locator('#cari-daftar-user');
  await cari.click();
  ok(await wrapCari.locator('[data-cari-hasil]').isVisible(), 'hasil pencarian terbuka saat kolom difokuskan');
  await cari.type('ckn16000', { delay: 25 });
  await page.waitForTimeout(200);
  const n1 = await wrapCari.locator('.cari-user-baris').count();
  ok(n1 === 9, 'mengetik “ckn16000” menyaring menjadi 9 user', String(n1));
  await cari.fill('35M');
  await page.waitForTimeout(200);
  const n2 = await wrapCari.locator('.cari-user-baris').count();
  ok(n2 > 0 && n2 < 41, 'pencarian juga mencocokkan nama PROFIL', String(n2));
  await cari.fill('gudang');
  await page.waitForTimeout(200);
  ok(/gudang-pos/.test(await wrapCari.locator('.cari-user-baris').first().innerText()), 'pencarian nama lain bekerja');
  ok(/nonaktif/i.test(await wrapCari.locator('.cari-user-baris').first().innerText()), 'user nonaktif diberi penanda');

  /* Pilih user → User Mikrotik & Profil terisi (perilaku lama tetap). */
  await cari.fill('ckn160007');
  await page.waitForTimeout(200);
  await wrapCari.locator('.cari-user-baris', { hasText: 'ckn160007' }).first().click();
  await page.waitForTimeout(250);
  const nilaiSel = await page.evaluate(() => document.getElementById('daftar-user').value);
  ok(nilaiSel === 'ckn160007', 'user terpilih masuk ke select (nilai form)', nilaiSel);
  const userMikrotik = await page.inputValue('#f-pppoe_user');
  ok(userMikrotik === 'ckn160007', 'field “User Mikrotik” terisi dari pilihan', userMikrotik);
  const profil = await page.inputValue('#f-profile_router');
  ok(!!profil && profil !== '', 'field “Profil Mikrotik” ikut terisi', profil);
  await page.screenshot({ path: SHOT + '/daftar-user-cari.png', fullPage: false }).catch(() => {});

  /* Tombol × mengosongkan pencarian & pilihan. */
  await wrapCari.locator('[data-cari-bersih]').click();
  await page.waitForTimeout(150);
  ok(await page.evaluate(() => document.getElementById('daftar-user').value) === '',
    'tombol × mengosongkan pilihan user');
  await ctx.close();

  /* Mobile */
  const m = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await m.newPage();
  await mp.goto(BASE + '/login');
  await mp.fill('input[name="username"]', 'admin');
  await mp.fill('input[name="password"]', 'admin123');
  await Promise.all([mp.waitForNavigation(), mp.click('button[type="submit"]')]);
  await mp.goto(BASE + `/admin/layanan/${lay.id}/edit`, { waitUntil: 'networkidle' });
  await mp.selectOption('#f-mikrotik_id', String(routerId));
  await mp.waitForFunction(() => {
    const s = document.getElementById('daftar-user');
    return s && s.options.length > 5;
  }, { timeout: 25000 });
  const mcari = mp.locator('#cari-daftar-user');
  await mcari.click();
  await mcari.type('ckn16000');
  await mp.waitForTimeout(250);
  const lebar = await mp.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  ok(lebar.doc <= lebar.win + 2, 'pencarian user tidak overflow di 390px', JSON.stringify(lebar));
  ok(await mp.locator('[data-cari-user]:has(#daftar-user) .cari-user-baris').count() > 0, 'hasil pencarian tampil di mobile');
  await mp.screenshot({ path: SHOT + '/daftar-user-cari-mobile.png', fullPage: false }).catch(() => {});
  await m.close();

  /* ================================================================== 2 */
  console.log('\n== 2) Master Data → Variabel Pesan WhatsApp: halaman & daftar ==');
  r = await c.req('/admin/master');
  ok(/master\/variabel-wa/.test(r.text), 'tab “Variabel Pesan WhatsApp” ada di Master Data');
  r = await c.req('/admin/master/variabel-wa');
  let hal = r.text;
  ok(r.status === 200, 'halaman Variabel Pesan WhatsApp terbuka', String(r.status));
  ok(/Variabel Pesan WhatsApp/.test(teks(hal)), 'judul halaman benar');
  ok(/Tambah Variabel/.test(teks(hal)), 'form tambah variabel tersedia');
  ok(/name="kode"/.test(hal) && /name="label"/.test(hal) && /name="nilai"/.test(hal),
    'field kode, label, dan nilai ada di form');
  const bawaanDb = db.prepare('SELECT COUNT(*) AS c FROM wa_variabel WHERE bawaan = 1').get().c;
  ok(bawaanDb > 60, 'variabel bawaan ter-seed ke tabel', String(bawaanDb));
  ok(/badge|bawaan/.test(teks(hal)), 'jenis variabel (bawaan/tambahan) ditampilkan');

  /* ------------------------------ TAMBAH */
  await c.req('/admin/master/variabel-wa');
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  r = await c.post('/admin/master/variabel-wa', {
    _csrf: tok, kode: 'promo_bulan_ini', label: 'Promo bulan ini', nilai: 'Halo {nama}, paket {paket} sedang promo!',
    keterangan: 'uji tambah', urutan: '5', aktif: '1'
  });
  ok(r.status === 302, 'tambah variabel diproses', String(r.status));
  const baru = db.prepare("SELECT * FROM wa_variabel WHERE kode='promo_bulan_ini'").get();
  ok(!!baru && Number(baru.bawaan) === 0, 'variabel tambahan tersimpan (bawaan=0)', JSON.stringify(baru && baru.kode));
  ok(/ditambahkan/.test(loc(r)), 'pesan sukses menyebut ditambahkan', loc(r).slice(0, 100));

  /* Variabel tambahan muncul di halaman Template Pesan. */
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(/data-var="\{promo_bulan_ini\}"/.test(r.text), 'variabel tambahan muncul di daftar Template Pesan');
  ok(/Promo bulan ini/.test(r.text), 'label variabel tampil di Template Pesan');

  /* Nilainya benar-benar dirender (memakai variabel lain). */
  const notif = require('../src/lib/notif');
  const v = notif.variabel({
    pelanggan: { nama: 'Budi', kode: 'ckn1' },
    layanan: { kode: 'ckn1', paket_nama: 'Home 10 Mbps' }
  });
  ok(v.promo_bulan_ini === 'Halo Budi, paket Home 10 Mbps sedang promo!',
    'nilai variabel tambahan dirender dengan variabel lain', v.promo_bulan_ini);
  ok(notif.render('Promo: {promo_bulan_ini}', v) === 'Promo: Halo Budi, paket Home 10 Mbps sedang promo!',
    'render template memakai variabel tambahan');

  /* Validasi: kode tidak sah, kode duplikat, label kosong. */
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  r = await c.post('/admin/master/variabel-wa', { _csrf: tok, kode: 'Salah Kode!', label: 'x' });
  ok(/2–30 karakter|huruf kecil/i.test(loc(r)), 'kode tidak sah ditolak', loc(r).slice(0, 110));
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  r = await c.post('/admin/master/variabel-wa', { _csrf: tok, kode: 'promo_bulan_ini', label: 'duplikat' });
  ok(/sudah ada/i.test(loc(r)), 'kode duplikat ditolak', loc(r).slice(0, 110));
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  r = await c.post('/admin/master/variabel-wa', { _csrf: tok, kode: 'tanpa_label', label: '' });
  ok(/label/i.test(loc(r)), 'label kosong ditolak', loc(r).slice(0, 110));

  /* ------------------------------ EDIT */
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  r = await c.post('/admin/master/variabel-wa', {
    _csrf: tok, id: String(baru.id), kode: 'promo_bulan_ini', label: 'Promo Bulan Ini (diubah)',
    nilai: 'Promo {paket} untuk {nama}', urutan: '7', aktif: '1'
  });
  ok(r.status === 302, 'edit variabel diproses', String(r.status));
  const edit1 = db.prepare('SELECT * FROM wa_variabel WHERE id=?').get(baru.id);
  ok(edit1.label === 'Promo Bulan Ini (diubah)', 'label berubah', edit1.label);
  ok(edit1.nilai === 'Promo {paket} untuk {nama}', 'nilai berubah', edit1.nilai);
  ok(Number(edit1.urutan) === 7, 'urutan berubah', String(edit1.urutan));
  const v2 = notif.variabel({ pelanggan: { nama: 'Ani' }, layanan: { paket_nama: 'Home 20' } });
  ok(v2.promo_bulan_ini === 'Promo Home 20 untuk Ani', 'nilai baru langsung dipakai render', v2.promo_bulan_ini);

  /* Nonaktif → tidak muncul lagi di daftar Template Pesan & tidak dirender. */
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  await c.post('/admin/master/variabel-wa', {
    _csrf: tok, id: String(baru.id), kode: 'promo_bulan_ini', label: 'Promo Bulan Ini (diubah)',
    nilai: 'Promo {paket}', urutan: '7'
  });
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(!/data-var="\{promo_bulan_ini\}"/.test(r.text), 'variabel nonaktif hilang dari daftar Template Pesan');
  ok(notif.variabel({ pelanggan: {}, layanan: {} }).promo_bulan_ini === undefined,
    'variabel nonaktif tidak ikut dirender');
  /* Aktifkan lagi untuk uji hapus. */
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  await c.post('/admin/master/variabel-wa', {
    _csrf: tok, id: String(baru.id), kode: 'promo_bulan_ini', label: 'Promo', nilai: 'Promo {paket}',
    urutan: '7', aktif: '1'
  });

  /* Label variabel BAWAAN boleh diubah, kodenya tidak. */
  const bawaanRow = db.prepare("SELECT * FROM wa_variabel WHERE kode='nama'").get();
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  r = await c.post('/admin/master/variabel-wa', {
    _csrf: tok, id: String(bawaanRow.id), kode: 'nama', label: 'Nama Pelanggan (label baru)'
  });
  ok(/diperbarui/.test(loc(r)), 'label variabel bawaan bisa diubah', loc(r).slice(0, 100));
  ok(db.prepare("SELECT label FROM wa_variabel WHERE kode='nama'").get().label === 'Nama Pelanggan (label baru)',
    'label bawaan tersimpan');
  ok(notif.variabel({ pelanggan: { nama: 'Citra' }, layanan: {} }).nama === 'Citra',
    'nilai variabel bawaan tetap dihitung aplikasi (bukan dari tabel)');
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  r = await c.post('/admin/master/variabel-wa', {
    _csrf: tok, id: String(bawaanRow.id), kode: 'nama_baru', label: 'coba ganti kode'
  });
  ok(/tidak bisa diubah/i.test(loc(r)), 'kode variabel bawaan tidak bisa diubah', loc(r).slice(0, 120));

  /* ------------------------------ HAPUS */
  /* Bawaan tidak boleh dihapus. */
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  r = await c.post(`/admin/master/variabel-wa/${bawaanRow.id}/hapus`, { _csrf: tok });
  ok(/BAWAAN|tidak bisa dihapus/i.test(loc(r)), 'hapus variabel bawaan ditolak dengan alasan', loc(r).slice(0, 130));
  ok(!!db.prepare("SELECT id FROM wa_variabel WHERE kode='nama'").get(), 'variabel bawaan tetap ada');

  /* Variabel tambahan yang masih dipakai template ditolak. */
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  db.prepare(`INSERT INTO wa_template (kode, nama, isi, aktif) VALUES ('uji_var', 'Uji Variabel', 'Pakai {promo_bulan_ini}', 1)`)
    .run();
  r = await c.post(`/admin/master/variabel-wa/${baru.id}/hapus`, { _csrf: tok });
  ok(/masih dipakai 1 template/i.test(loc(r)), 'hapus ditolak saat kode masih dipakai template', loc(r).slice(0, 140));
  db.prepare("DELETE FROM wa_template WHERE kode='uji_var'").run();

  /* Setelah tidak dipakai → berhasil dihapus. */
  tok = c.csrf((await c.req('/admin/master/variabel-wa')).text);
  r = await c.post(`/admin/master/variabel-wa/${baru.id}/hapus`, { _csrf: tok });
  ok(/dihapus/.test(loc(r)), 'hapus variabel tambahan berhasil', loc(r).slice(0, 120));
  ok(!db.prepare('SELECT id FROM wa_variabel WHERE id=?').get(baru.id), 'baris variabel hilang dari tabel');
  ok(notif.variabel({ pelanggan: {}, layanan: {} }).promo_bulan_ini === undefined,
    'variabel terhapus tidak lagi dirender');

  /* ------------------------------ TAMPILAN (Playwright) */
  console.log('\n== 3) Tampilan halaman Variabel Pesan WhatsApp ==');
  const b2 = await chromium.launch();
  const ctx2 = await b2.newContext({ viewport: { width: 1400, height: 1000 } });
  const page2 = await ctx2.newPage();
  const errs2 = [];
  page2.on('pageerror', (e) => errs2.push(e.message));
  page2.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs2.push('console: ' + m.text()); });
  await page2.goto(BASE + '/login');
  await page2.fill('input[name="username"]', 'admin');
  await page2.fill('input[name="password"]', 'admin123');
  await Promise.all([page2.waitForNavigation(), page2.click('button[type="submit"]')]);
  await page2.goto(BASE + '/admin/master/variabel-wa', { waitUntil: 'networkidle' });
  ok(/Variabel Pesan WhatsApp/.test(await page2.locator('body').innerText()), 'halaman master variabel terbuka');
  ok(await page2.locator('input[name="kode"]').count() === 1, 'input kode ada');
  ok(await page2.locator('input[name="label"]').count() === 1, 'input label ada');
  ok(await page2.locator('textarea[name="nilai"]').count() === 1, 'textarea nilai ada');

  /* Filter pencarian di tabel; dropdown jenis otomatis memuat ulang. */
  /* Kotak cari di topbar juga bernama `q` → tulis ke form filter halaman ini. */
  await page2.fill('form[action$="/master/variabel-wa"] input[name="q"]', 'nominal');
  await page2.waitForTimeout(900);
  const barisCari = await page2.locator('table tbody tr').count();
  ok(barisCari >= 1 && barisCari < 20, 'pencarian tabel menyaring variabel', String(barisCari));
  await page2.goto(BASE + '/admin/master/variabel-wa', { waitUntil: 'networkidle' });
  await page2.selectOption('select[name="jenis"]', 'tambahan');
  await page2.waitForTimeout(900);
  const teksJenis = await page2.locator('body').innerText();
  ok(/tambahan/i.test(teksJenis), 'filter jenis “Tambahan” bekerja');

  /* Tambah lewat UI lalu hapus lewat UI. */
  await page2.goto(BASE + '/admin/master/variabel-wa', { waitUntil: 'networkidle' });
  await page2.fill('input[name="kode"]', 'uji_ui_var');
  await page2.fill('input[name="label"]', 'Variabel Uji UI');
  await page2.fill('textarea[name="nilai"]', 'Halo {nama}');
  await Promise.all([page2.waitForNavigation(), page2.click('button:has-text("Tambah variabel")')]);
  ok(/ditambahkan/.test(teks(await page2.locator('body').innerText())), 'tambah variabel lewat UI berhasil');
  const uiVar = db.prepare("SELECT * FROM wa_variabel WHERE kode='uji_ui_var'").get();
  ok(!!uiVar, 'variabel hasil UI tersimpan di database');
  await page2.goto(BASE + `/admin/master/variabel-wa?edit=${uiVar.id}`, { waitUntil: 'networkidle' });
  ok(await page2.inputValue('input[name="label"]') === 'Variabel Uji UI', 'form edit terisi nilai tersimpan');
  await page2.screenshot({ path: SHOT + '/master-variabel-wa.png', fullPage: false }).catch(() => {});
  page2.on('dialog', (d) => d.accept());
  await Promise.all([
    page2.waitForNavigation(),
    page2.locator(`form[action$="/variabel-wa/${uiVar.id}/hapus"] button`).first().click()
  ]);
  ok(/dihapus/.test(teks(await page2.locator('body').innerText())), 'hapus variabel lewat UI berhasil');
  ok(!db.prepare('SELECT id FROM wa_variabel WHERE id=?').get(uiVar.id), 'baris terhapus dari database');

  const lebar2 = await page2.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  ok(lebar2.doc <= lebar2.win + 2, 'halaman tidak overflow horizontal', JSON.stringify(lebar2));
  await ctx2.close();

  const m2 = await b2.newContext({ viewport: { width: 390, height: 844 } });
  const mp2 = await m2.newPage();
  await mp2.goto(BASE + '/login');
  await mp2.fill('input[name="username"]', 'admin');
  await mp2.fill('input[name="password"]', 'admin123');
  await Promise.all([mp2.waitForNavigation(), mp2.click('button[type="submit"]')]);
  await mp2.goto(BASE + '/admin/master/variabel-wa', { waitUntil: 'networkidle' });
  const lebar3 = await mp2.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  ok(lebar3.doc <= lebar3.win + 2, 'halaman variabel tidak overflow di 390px', JSON.stringify(lebar3));
  await mp2.screenshot({ path: SHOT + '/master-variabel-wa-mobile.png', fullPage: false }).catch(() => {});
  await m2.close();

  console.log('\n== 4) Tanpa error konsol ==');
  ok(errs.length === 0 && errs2.length === 0, 'tidak ada page error / error konsol',
    [...errs, ...errs2].slice(0, 3).join(' | '));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  await b2.close();
  await browser.close();
  await router.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Uji **isi otomatis “Profil tujuan” & “Kata Sandi baru”** pada form Pelanggan Baru
// → Konfigurasi Mikrotik → Sinkronisasi User, saat admin memilih
// “User Mikrotik yang disinkronkan”.
//
// Permintaan pemilik aplikasi: begitu user router dipilih, Profil tujuan dan
// Kata Sandi baru **terisi otomatis sesuai data user itu di router**.
//
// Bagian 1 (UI, Playwright): API router ditiru lewat page.route.
// Bagian 2 (HTTP + router REST tiruan): membuktikan endpoint
//   GET /admin/api/mikrotik/:id/secret?name=…  mengembalikan profil & sandi
//   nyata hanya untuk user yang dipilih, dan bahwa menyimpan dengan mode
//   sinkron TANPA sandi baru TIDAK menimpa kata sandi pelanggan di router.
//
//   BC_DATA_DIR=…/.tsu FAKE_ROUTER_PORT=23211 TEST_BASE=http://127.0.0.1:9003 \
//     SHOT_DIR=/tmp/shots NODE_PATH=… node tests/sinkron-user-otomatis.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9003';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const PORT = Number(process.env.FAKE_ROUTER_PORT || 23211);

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------------- data user router */
const USERS = [
  { '.id': '*1', name: 'ckn00004', password: 'SandiRouter4901', profile: 'home-10mbps', disabled: 'false' },
  { '.id': '*2', name: 'ckn00005', password: 'SandiRouter5502', profile: 'bisnis-50mbps', disabled: 'false' },
  { '.id': '*3', name: 'gudang-pos', password: 'SandiGudang77', profile: 'bisnis-50mbps', disabled: 'true' }
];

/* ------------------------------------ router Mikrotik tiruan (REST /rest/*) */
function mulaiRouterRest() {
  const catatan = []; // semua permintaan yang diterima
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      let body = null;
      try { body = b ? JSON.parse(b) : null; } catch (e) { body = b; }
      catatan.push({ method: req.method, path: req.url, body });
      const kirim = (kode, data) => {
        res.writeHead(kode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (req.method === 'GET' && req.url === '/rest/system/resource') {
        return kirim(200, [{ version: '7.15.3 (stable)', uptime: '3d' }]);
      }
      if (req.method === 'GET' && req.url === '/rest/ppp/profile') {
        return kirim(200, [{ name: 'home-10mbps' }, { name: 'bisnis-50mbps' }, { name: 'default' }]);
      }
      if (req.method === 'GET' && req.url === '/rest/ppp/secret') {
        return kirim(200, USERS.map((u) => ({ ...u })));
      }
      const ubah = /^\/rest\/ppp\/secret\/(.+)$/.exec(req.url);
      if (ubah && req.method === 'PATCH') {
        const u = USERS.find((x) => encodeURIComponent(x['.id']) === ubah[1] || x['.id'] === ubah[1]);
        if (!u) return kirim(404, { error: 404, message: 'no such item' });
        if (body && typeof body === 'object') {
          if (body.password !== undefined) u.password = String(body.password);
          if (body.profile !== undefined) u.profile = String(body.profile);
        }
        return kirim(200, [{ '.id': u['.id'] }]);
      }
      return kirim(200, []);
    });
  });
  return new Promise((r) => server.listen(PORT, '127.0.0.1', () => r({
    catatan, users: USERS, close: () => new Promise((x) => server.close(x))
  })));
}

/* ------------------------------------------------------------------ klien */
function klien() {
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
  const db = new Database(process.env.BC_DATA_DIR + '/billingnet.sqlite');
  const router = await mulaiRouterRest();

  /* Router REST tiruan dipakai dua cara: langsung (HTTP) & lewat browser (UI). */
  const idRouter = db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, username, password, mode, aktif, status)
    VALUES ('ROUTER-OTOMATIS','127.0.0.1',8728,?, 'admin','rahasia','rest-http',1,'online')`)
    .run(PORT).lastInsertRowid;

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

  console.log('\n== 1) Endpoint satu-user: profil + kata sandi dari router ==');
  const c = klien();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  r = await c.req(`/admin/api/mikrotik/${idRouter}/secret?name=ckn00004`);
  let json = JSON.parse(r.text);
  ok(json.ok === true, 'GET /secret?name=ckn00004 menjawab ok', r.text.slice(0, 120));
  ok(json.secret.profile === 'home-10mbps', 'profil user terbaca dari router', json.secret && json.secret.profile);
  ok(json.secret.password === 'SandiRouter4901', 'kata sandi user terbaca dari router', json.secret && json.secret.password);

  r = await c.req(`/admin/api/mikrotik/${idRouter}/secret?name=ckn00005`);
  json = JSON.parse(r.text);
  ok(json.secret.profile === 'bisnis-50mbps' && json.secret.password === 'SandiRouter5502',
    'user lain mengembalikan profil & sandi miliknya sendiri');

  r = await c.req(`/admin/api/mikrotik/${idRouter}/secret?name=tidak-ada`);
  json = JSON.parse(r.text);
  ok(json.ok === false && /tidak ada/.test(json.message), 'user tak dikenal dijawab jujur', json.message);

  r = await c.req(`/admin/api/mikrotik/${idRouter}/secret`);
  ok(r.status === 400, 'tanpa parameter name → 400', String(r.status));

  r = await c.req(`/admin/api/mikrotik/${idRouter}/secrets`);
  json = JSON.parse(r.text);
  ok(json.ok && json.secrets && json.secrets.every((s) => s.password === undefined),
    'daftar /secrets TETAP tidak memuat kata sandi (hanya satu-user yang mengirim sandi)');

  console.log('\n== 2) Form: pilih user → Profil tujuan & Kata Sandi terisi otomatis ==');
  await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  await page.locator('.radio-pills label:has-text("Sinkronisasi User")').click();
  await page.selectOption('#f-mikrotik_id', String(idRouter));
  await page.waitForFunction(() => {
    const s = document.getElementById('f-sinkron_user');
    return s && s.options.length > 3;
  }, { timeout: 20000 });

  /* Halaman ini punya 3 komponen pencarian (user Mikrotik, ODC, ODP) → selector
     dibatasi ke wrapper milik field sinkron_user. */
  const wrapCari = page.locator('[data-cari-user]:has(#f-sinkron_user)');
  const cari = page.locator('#f-cari-sinkron_user');
  await cari.click();
  await cari.type('ckn00004');
  await page.waitForTimeout(150);
  await wrapCari.locator('.cari-user-baris', { hasText: 'ckn00004' }).first().click();
  await page.waitForFunction(() => {
    const p = document.getElementById('f-sinkron_pass');
    return p && p.value.length > 0;
  }, { timeout: 10000 });

  const profilEl = page.locator('#f-sinkron_profile');
  const passEl = page.locator('#f-sinkron_pass');
  ok(await profilEl.inputValue() === 'home-10mbps', '“Profil tujuan” terisi otomatis = profil user di router',
    await profilEl.inputValue());
  ok(await passEl.inputValue() === 'SandiRouter4901', '“Kata Sandi baru” terisi otomatis = sandi user di router',
    await passEl.inputValue());
  const info = page.locator('#sinkron-info');
  ok(await info.isVisible(), 'baris info isi-otomatis tampil');
  ok(/terisi otomatis dari router/i.test(await info.innerText()), 'info menjelaskan isian berasal dari router',
    await info.innerText());
  ok(await passEl.getAttribute('type') === 'password', 'kata sandi tetap disamarkan (type=password)');
  await page.screenshot({ path: SHOT + '/sinkron-user-otomatis.png', fullPage: false }).catch(() => {});

  console.log('\n== 3) Ganti user → kedua field ikut berganti ==');
  await cari.fill('ckn00005');
  await page.waitForTimeout(150);
  await wrapCari.locator('.cari-user-baris', { hasText: 'ckn00005' }).first().click();
  await page.waitForFunction(() => {
    const p = document.getElementById('f-sinkron_pass');
    return p && p.value === 'SandiRouter5502';
  }, { timeout: 10000 });
  ok(await profilEl.inputValue() === 'bisnis-50mbps', 'profil ikut user baru', await profilEl.inputValue());
  ok(await passEl.inputValue() === 'SandiRouter5502', 'kata sandi ikut user baru', await passEl.inputValue());

  console.log('\n== 4) Nilai yang dikirim saat form disimpan ==');
  const terkirim = await page.evaluate(() => {
    const f = document.querySelector('form[action*="/admin/pelanggan"]');
    const fd = new FormData(f);
    return {
      user: fd.get('sinkron_user'), profil: fd.get('sinkron_profile'), sandi: fd.get('sinkron_pass')
    };
  });
  ok(terkirim.user === 'ckn00005' && terkirim.profil === 'bisnis-50mbps' && terkirim.sandi === 'SandiRouter5502',
    'FormData memuat user, profil & sandi hasil isi otomatis', JSON.stringify(terkirim));

  console.log('\n== 5) Ketikan admin / pengosongan tidak merusak isian otomatis ==');
  await passEl.fill('SandiKetikanSendiri1');
  ok(await passEl.inputValue() === 'SandiKetikanSendiri1', 'admin boleh mengubah kata sandi hasil isi otomatis');
  await cari.fill('');
  await wrapCari.locator('[data-cari-bersih]').click();
  await page.waitForTimeout(200);
  ok(await page.evaluate(() => document.getElementById('f-sinkron_user').value) === '',
    'mengosongkan pencarian melepas pilihan user');
  ok(await passEl.inputValue() === 'SandiKetikanSendiri1',
    'kata sandi KETIKAN ADMIN tidak dihapus saat pilihan dilepas', await passEl.inputValue());
  ok(await info.isHidden(), 'baris info disembunyikan saat tidak ada user dipilih');

  console.log('\n== 6) Setelah “Ambil Realtime” profil user tetap terpasang ==');
  await cari.fill('ckn00004');
  await page.waitForTimeout(150);
  await wrapCari.locator('.cari-user-baris', { hasText: 'ckn00004' }).first().click();
  await page.waitForFunction(() => document.getElementById('f-sinkron_pass').value === 'SandiRouter4901', { timeout: 10000 });
  await page.locator('#btn-realtime').click();
  await page.waitForTimeout(1200);
  ok(await page.evaluate(() => document.getElementById('f-sinkron_user').value) === 'ckn00004',
    'user tetap terpilih setelah daftar router dimuat ulang');
  ok(await profilEl.inputValue() === 'home-10mbps', 'profil tujuan tetap sesuai user setelah muat ulang',
    await profilEl.inputValue());
  ok(await passEl.inputValue() === 'SandiRouter4901', 'kata sandi tidak hilang setelah muat ulang',
    await passEl.inputValue());

  console.log('\n== 7) Simpan ke server: sandi baru benar-benar dipakai, profil ikut ==');
  /* Simulasi isian minimum form Pelanggan Baru + mode Sinkronisasi User. */
  const paket = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get();
  /* Token CSRF harus dari sesi HTTP client (bukan sesi browser). */
  r = await c.req('/admin/pelanggan/baru');
  const csrfPage = c.csrf(r.text);
  ok(!!csrfPage, 'token CSRF form pelanggan baru terbaca');
  const sebelum = router.users.find((u) => u.name === 'ckn00005');
  const form = {
    _csrf: csrfPage, nama: 'Pelanggan Sinkron Otomatis', telepon: '081200009901',
    alamat: 'Jl Sinkron 1', area_id: '', paket_id: String(paket.id),
    mt_action: 'sinkron', mikrotik_id: String(idRouter),
    sinkron_user: 'ckn00005', sinkron_profile: 'bisnis-50mbps', sinkron_pass: 'SandiBaruDariForm1',
    status: 'aktif', tarif: '165000', jatuh_tempo: '10', tanggal_aktif: '2026-01-01'
  };
  r = await c.post('/admin/pelanggan', form);
  ok(r.status === 302, 'simpan pelanggan baru dengan mode Sinkronisasi User diterima', String(r.status));
  const pesanFlash = decodeURIComponent(r.loc || '');
  ok(/Sinkronisasi user ckn00005/.test(pesanFlash), 'pesan sinkronisasi menyebut user & router', pesanFlash.slice(0, 160));
  ok(sebelum.password === 'SandiBaruDariForm1', 'kata sandi di router berubah sesuai isian form', sebelum.password);
  ok(sebelum.profile === 'bisnis-50mbps', 'profil user di router sesuai Profil tujuan', sebelum.profile);

  console.log('\n== 8) Mode sinkron TANPA sandi baru tidak menimpa kata sandi pelanggan ==');
  const catatanAwal = router.catatan.length;
  r = await c.post('/admin/pelanggan', {
    ...form, nama: 'Pelanggan Sinkron Tanpa Sandi', telepon: '081200009902',
    sinkron_user: 'ckn00005', sinkron_profile: 'home-10mbps', sinkron_pass: '',
    pppoe_pass: '12345678' // 8 angka acak dari tab “Buat User Baru” — tidak boleh ikut ditulis
  });
  ok(r.status === 302, 'simpan kedua diterima', String(r.status));
  const patch = router.catatan.slice(catatanAwal).filter((x) => x.method === 'PATCH');
  ok(patch.length > 0, 'perubahan profil tetap dikirim ke router', JSON.stringify(patch));
  ok(patch.every((x) => !x.body || x.body.password === undefined),
    'permintaan PATCH TIDAK memuat field password (sandi pelanggan tidak berubah)',
    JSON.stringify(patch.map((x) => x.body)));
  ok(router.users.find((u) => u.name === 'ckn00005').password === 'SandiBaruDariForm1',
    'kata sandi pelanggan tetap seperti semula', router.users.find((u) => u.name === 'ckn00005').password);

  console.log('\n== 9) Mobile (390px) ==');
  await ctx.close();
  const m = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await m.newPage();
  await mp.goto(BASE + '/login');
  await mp.fill('input[name="username"]', 'admin');
  await mp.fill('input[name="password"]', 'admin123');
  await Promise.all([mp.waitForNavigation(), mp.click('button[type="submit"]')]);
  await mp.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  await mp.locator('.radio-pills label:has-text("Sinkronisasi User")').click();
  await mp.selectOption('#f-mikrotik_id', String(idRouter));
  await mp.waitForFunction(() => {
    const s = document.getElementById('f-sinkron_user');
    return s && s.options.length > 3;
  }, { timeout: 20000 });
  const mcari = mp.locator('#f-cari-sinkron_user');
  await mcari.click();
  await mcari.type('ckn00004');
  await mp.waitForTimeout(200);
  await mp.locator('[data-cari-user]:has(#f-sinkron_user) .cari-user-baris', { hasText: 'ckn00004' }).first().click();
  await mp.waitForFunction(() => document.getElementById('f-sinkron_pass').value.length > 0, { timeout: 10000 });
  ok(await mp.locator('#f-sinkron_pass').inputValue() === 'SandiRouter4901', 'isi otomatis juga bekerja di mobile');
  const lebar = await mp.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  ok(lebar.doc <= lebar.win + 2, 'tidak ada overflow horizontal di 390px', JSON.stringify(lebar));
  await mp.screenshot({ path: SHOT + '/sinkron-user-mobile.png', fullPage: false }).catch(() => {});
  await m.close();

  console.log('\n== 10) Tanpa error konsol ==');
  ok(errs.length === 0, 'tidak ada error konsol / page error', errs.slice(0, 3).join(' | '));

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) console.log('Gagal:\n - ' + errors.join('\n - '));
  await browser.close();
  await router.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

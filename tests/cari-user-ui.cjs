// Uji TAMPILAN + perilaku **pencarian user Mikrotik** pada form Pelanggan Baru →
// Konfigurasi Mikrotik → Sinkronisasi User → “User Mikrotik yang disinkronkan”.
//
// Permintaan: tambahkan fungsi pencarian/filter yang otomatis menampilkan hasil
// saat mengetik (tanpa klik tombol apa pun).
//
// Daftar user router disimulasikan lewat route interception Playwright
// (`/admin/api/mikrotik/:id/secrets`), jadi tidak butuh router sungguhan.
//
//   BC_DATA_DIR=…/.tcu TEST_BASE=http://127.0.0.1:8996 SHOT_DIR=/tmp/shots \
//     NODE_PATH=… node tests/cari-user-ui.cjs
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8996';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* Daftar user tiruan dari router: cukup banyak agar pencarian terasa gunanya. */
const USERS = [];
for (let i = 1; i <= 40; i++) {
  const n = String(i).padStart(5, '0');
  USERS.push({
    name: `ckn${n}`,
    profile: i % 3 === 0 ? 'home-10mbps' : (i % 3 === 1 ? 'home-20mbps' : 'bisnis-50mbps'),
    disabled: false,
    terpakai: i % 7 === 0
  });
}
USERS.push({ name: 'wifi-tetangga', profile: 'home-20mbps', disabled: false });
USERS.push({ name: 'gudang-pos', profile: 'bisnis-50mbps', disabled: true });

(async () => {
  const db = new Database(process.env.BC_DATA_DIR + '/billingnet.sqlite');
  /* Router aktif untuk form (DB uji bersih belum punya perangkat). API-nya
     disimulasikan lewat page.route, jadi tidak ada koneksi sungguhan. */
  let router = db.prepare('SELECT id, nama FROM mikrotik ORDER BY id LIMIT 1').get();
  if (!router) {
    const id = db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, username, password, mode, aktif, status)
      VALUES ('ROUTER-UJI','10.0.0.1',8728,443,'admin','rahasia','api',1,'online')`).run().lastInsertRowid;
    router = { id, nama: 'ROUTER-UJI' };
  }

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });

  /* ---- tiruan API router: status / profil / daftar user ---- */
  let dipanggilSecrets = 0;
  await page.route('**/admin/api/mikrotik/*/**', async (route) => {
    const url = route.request().url();
    const body = (obj) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    if (/\/status/.test(url)) return body({ ok: true, version: '7.15.3 (stable)', latency: 7, target: '10.0.0.1:8728' });
    if (/\/profiles/.test(url)) return body({ ok: true, profiles: ['home-10mbps', 'home-20mbps', 'bisnis-50mbps'], message: '3 profil' });
    if (/\/secrets/.test(url)) {
      dipanggilSecrets++;
      return body({ ok: true, secrets: USERS, message: `${USERS.length} user PPPoE`, fromCache: false });
    }
    return body({ ok: true });
  });

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

  console.log('\n== 1) Buka form Pelanggan Baru → tab Sinkronisasi User ==');
  await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  const panelSinkron = page.locator('.mt-panel[data-panel="sinkron"]');
  ok(await panelSinkron.count() === 1, 'panel “Sinkronisasi User” ada di kartu Konfigurasi Mikrotik');
  await page.locator('.radio-pills label:has-text("Sinkronisasi User")').click();
  ok(await panelSinkron.isVisible(), 'panel Sinkronisasi User tampil setelah tab diklik');

  /* Form Pelanggan Baru kini punya 3 komponen pencarian (user Mikrotik, ODC, ODP),
     jadi selector WAJIB dibatasi ke wrapper milik field sinkron_user. */
  const wrapCari = page.locator('[data-cari-user]:has(#f-sinkron_user)');
  const cari = page.locator('#f-cari-sinkron_user');
  ok(await cari.count() === 1, 'field pencarian user tersedia di “User Mikrotik yang disinkronkan”');
  ok(await cari.getAttribute('aria-label') !== null, 'input pencarian punya label aksesibilitas');

  console.log('\n== 2) Pilih router → daftar user dimuat & <select> tersembunyi ==');
  await page.selectOption('#f-mikrotik_id', String(router.id));
  await page.waitForFunction(() => {
    const s = document.getElementById('f-sinkron_user');
    return s && s.options.length > 5;
  }, { timeout: 15000 });
  ok(dipanggilSecrets > 0, 'daftar user benar-benar diminta ke API router');
  const jmlOpsi = await page.evaluate(() => document.getElementById('f-sinkron_user').options.length - 1);
  ok(jmlOpsi === USERS.length, `select berisi ${USERS.length} user dari router`, String(jmlOpsi));
  ok(!(await page.locator('#f-sinkron_user').isVisible()), '<select> lama disembunyikan setelah komponen aktif (nilai form tetap ada)');
  const info = wrapCari.locator('.cari-user-info');
  ok(/\d+ user tersedia/.test(await info.innerText()), 'keterangan jumlah user tampil', await info.innerText());

  console.log('\n== 3) Mengetik langsung menampilkan hasil (tanpa klik) ==');
  await cari.click();
  const hasil = wrapCari.locator('[data-cari-hasil]');
  ok(await hasil.isVisible(), 'daftar hasil terbuka begitu kolom difokuskan');
  const jumlahSemula = await wrapCari.locator('.cari-user-baris').count();
  ok(jumlahSemula > 10, 'semua user tampil sebelum mengetik', String(jumlahSemula));

  await cari.type('ckn0000', { delay: 30 });
  await wrapCari.locator('.cari-user-baris').first().waitFor();
  const setelahKetik = await wrapCari.locator('.cari-user-baris').count();
  ok(setelahKetik === 9, 'hasil menyempit otomatis saat mengetik “ckn0000” (9 user)', String(setelahKetik));
  ok(/9 dari 42 user cocok/.test(await info.innerText()), 'keterangan menyebut jumlah cocok', await info.innerText());

  await cari.fill('wifi');
  await page.waitForFunction(() => {
    const w = document.querySelector('[data-cari-user]:has(#f-sinkron_user)')
      || document.querySelector('.mt-panel[data-panel="sinkron"] [data-cari-user]');
    return w && w.querySelectorAll('.cari-user-baris').length === 1;
  });
  ok(await wrapCari.locator('.cari-user-baris').first().innerText().then(t => /wifi-tetangga/.test(t)),
    'pencarian nama lain juga bekerja (wifi-tetangga)');

  await cari.fill('bisnis');
  await page.waitForTimeout(120);
  const bisnis = await wrapCari.locator('.cari-user-baris').count();
  ok(bisnis > 1 && bisnis < USERS.length, 'pencarian juga mencocokkan nama PROFIL (“bisnis”)', String(bisnis));

  await cari.fill('zzz-tidak-ada');
  await page.waitForTimeout(120);
  ok(await wrapCari.locator('.cari-user-kosong').count() === 1, 'tidak ada hasil → pesan “tidak ada user yang cocok”');
  ok(/Tidak ada user yang cocok/.test(await info.innerText()), 'keterangan kosong jelas', await info.innerText());

  console.log('\n== 4) Klik hasil → nilai terkirim di form ==');
  await cari.fill('ckn00004');
  await page.waitForTimeout(150);
  await wrapCari.locator('.cari-user-baris', { hasText: 'ckn00004' }).first().click();
  const nilai = await page.evaluate(() => document.getElementById('f-sinkron_user').value);
  ok(nilai === 'ckn00004', 'user ckn00004 terpilih pada <select> (nilai form)', nilai);
  ok(/Dipilih: ckn00004/.test(await info.innerText()), 'keterangan “Dipilih: …” tampil', await info.innerText());
  ok(await hasil.isHidden(), 'daftar hasil menutup setelah memilih');
  ok((await cari.inputValue()) === 'ckn00004', 'kolom pencarian menampilkan user terpilih');
  await page.screenshot({ path: SHOT + '/cari-user-terpilih.png', fullPage: false }).catch(() => {});

  /* Nilai yang benar-benar diposting ke server. */
  let dikirim = null;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/admin/pelanggan')) dikirim = r.postData() || '';
  });
  await page.locator('.mt-panel[data-panel="sinkron"]').locator('xpath=ancestor::form[1]').evaluate((f) => {
    const aksi = f.querySelector('input[name="mt_action"]');
    if (aksi) aksi.value = 'sinkron';
    const chk = f.querySelector('#chk-sinkron');
    if (chk) { chk.checked = true; chk.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  await page.evaluate(() => {
    const f = document.querySelector('form[action*="/admin/pelanggan"]');
    const fd = new FormData(f);
    window.__sinkronUser = fd.get('sinkron_user');
  });
  ok(await page.evaluate(() => window.__sinkronUser) === 'ckn00004',
    'FormData form memuat sinkron_user=ckn00004 (siap dikirim ke server)');

  console.log('\n== 5) Keyboard: panah & Enter ==');
  await cari.fill('');
  await cari.type('gudang');
  await page.waitForTimeout(120);
  await page.keyboard.press('Enter');
  ok(await page.evaluate(() => document.getElementById('f-sinkron_user').value) === 'gudang-pos',
    'Enter memilih hasil tunggal (gudang-pos)');
  const ketGudang = await info.innerText();
  ok(/nonaktif/.test(ketGudang), 'keterangan menyebut user NONAKTIF', ketGudang);

  await cari.fill('');
  await cari.type('ckn0001');
  await page.waitForTimeout(120);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const kedua = await page.evaluate(() => document.getElementById('f-sinkron_user').value);
  ok(/^ckn0001\d$/.test(kedua), 'panah bawah + Enter memilih baris kedua', kedua);

  console.log('\n== 6) Bersihkan pencarian & nilai ==');
  await wrapCari.locator('[data-cari-bersih]').click();
  ok((await cari.inputValue()) === '', 'tombol × mengosongkan pencarian');
  ok(await page.evaluate(() => document.getElementById('f-sinkron_user').value) === '', 'tombol × melepas pilihan user');

  console.log('\n== 7) Pilihan ikut nilai awal (data-current) ==');
  await page.evaluate(() => {
    const s = document.getElementById('f-sinkron_user');
    s.value = 'ckn00020';
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  ok((await cari.inputValue()) === 'ckn00020',
    'mengubah <select> langsung ikut menampilkan nama user');

  console.log('\n== 8) Daftar dimuat ulang (Ambil Realtime) tetap mempertahankan pilihan ==');
  await page.locator('#btn-realtime').click();
  await page.waitForTimeout(900);
  ok(await page.evaluate(() => document.getElementById('f-sinkron_user').value) === 'ckn00020',
    'pilihan tidak hilang setelah daftar user dimuat ulang');
  const opsiBaru = await page.evaluate(() => document.getElementById('f-sinkron_user').options.length - 1);
  ok(opsiBaru === USERS.length, 'daftar user terisi ulang dari router', String(opsiBaru));

  console.log('\n== 9) Mobile (390px) tanpa overflow ==');
  await ctx.close();
  const m = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await m.newPage();
  mp.on('dialog', (d) => d.accept());
  await mp.route('**/admin/api/mikrotik/*/**', async (route) => {
    const url = route.request().url();
    const body = (obj) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    if (/\/status/.test(url)) return body({ ok: true, version: '7.15.3', target: 'x' });
    if (/\/profiles/.test(url)) return body({ ok: true, profiles: ['home-20mbps'] });
    return body({ ok: true, secrets: USERS, message: 'ok' });
  });
  await mp.goto(BASE + '/login');
  await mp.fill('input[name="username"]', 'admin');
  await mp.fill('input[name="password"]', 'admin123');
  await Promise.all([mp.waitForNavigation(), mp.click('button[type="submit"]')]);
  await mp.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  await mp.locator('.radio-pills label:has-text("Sinkronisasi User")').click();
  await mp.selectOption('#f-mikrotik_id', String(router.id));
  await mp.waitForFunction(() => {
    const s = document.getElementById('f-sinkron_user');
    return s && s.options.length > 5;
  }, { timeout: 15000 });
  const mcari = mp.locator('#f-cari-sinkron_user');
  await mcari.click();
  await mcari.type('ckn0000');
  await mp.waitForTimeout(200);
  const lebar = await mp.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  ok(lebar.doc <= lebar.win + 2, 'hasil pencarian tidak menyebabkan overflow horizontal di 390px', JSON.stringify(lebar));
  ok(await mp.locator('[data-cari-user]:has(#f-sinkron_user) .cari-user-baris').count() > 0, 'hasil pencarian tampil di mobile');
  await mp.screenshot({ path: SHOT + '/cari-user-mobile.png', fullPage: false }).catch(() => {});
  await m.close();

  console.log('\n== 10) Tanpa error konsol ==');
  ok(errs.length === 0, 'tidak ada error konsol / page error', errs.slice(0, 3).join(' | '));

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) console.log('Gagal:\n - ' + errors.join('\n - '));
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

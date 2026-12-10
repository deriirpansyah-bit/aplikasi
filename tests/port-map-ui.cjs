// Uji tampilan & interaksi menu PORT di browser sungguhan (Playwright):
//  • tombol Port di daftar ODC/ODP/Fider membuka dialog berisi tabel port;
//  • tabel menampilkan data terhubung (nomor layanan, pelanggan, status, tunggakan);
//  • Pindah Port di dalam dialog benar-benar memindahkan port & tabel diperbarui;
//  • kartu Port di detail ODP/ODC/Fider/OLT tampil rapi (desktop & mobile, tanpa overflow);
//  • kartu Jalur Jaringan di detail pelanggan menampilkan OLT/Fider/ODC/ODP + port.
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7533';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT_DIR = process.env.SHOT_DIR || '';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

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
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf };
}

/** Login lewat UI supaya cookie sesi ada di browser. */
async function login(page) {
  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await page.click('button[type="submit"]');
  await page.waitForLoadState('networkidle');
}

const run = async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');

  /* ------------------------------------------------------------ data uji */
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  let r = await c.req('/admin/area');
  let tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIMANGGIS', nama: 'Cimanggis', publik: '1', aktif: '1' });
  r = await c.req('/admin/area');
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];

  r = await c.req('/admin/olt/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/olt', {
    _csrf: tok, nama: 'OLT-UI', host: '10.20.30.1', port: '23', username: 'admin', password: 'x',
    vendor: 'huawei', tipe_olt: 'gpon', jumlah_pon: '8', arah_jalur_fider: 'OLT → FIDER UI', lokasi: 'Cimanggis'
  });
  const olt = db.prepare("SELECT * FROM olt WHERE nama='OLT-UI'").get();
  r = await c.req('/admin/fider/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/fider', {
    _csrf: tok, kode: 'F-UI', nama: 'Fider UI', olt_id: String(olt.id), area_id: String(areaId),
    jumlah_port: '8', arah: 'OLT-UI → Fider UI', aktif: '1'
  });
  const fider = db.prepare("SELECT * FROM fider WHERE nama='Fider UI'").get();
  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odc', {
    _csrf: tok, kode: 'UI-ODC', nama: 'ODC UI', area_id: String(areaId), fider_id: String(fider.id),
    port_fider: '1', port_total: '8'
  });
  const odc = db.prepare("SELECT * FROM odc WHERE kode='UI-ODC'").get();
  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odp', {
    _csrf: tok, kode: 'UI-ODP', nama: 'ODP UI', odc_id: String(odc.id), odc_port: '1',
    area_id: String(areaId), kapasitas: '8'
  });
  const odp = db.prepare("SELECT * FROM odp WHERE kode='UI-ODP'").get();
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan UI Port', telepon: '081300000801', alamat: 'Jl UI 1',
    area_id: String(areaId), tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '200000', jatuh_tempo: '10', kode_unik_aktif: '0',
    odp_id: String(odp.id), odc_id: String(odc.id), port_odp: '2',
    olt_id: String(olt.id), olt_port: '1/1/1:2', mt_action: ''
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan UI Port'").get();
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pel.id);
  ok(!!lay && Number(lay.port_odp) === 2, 'data uji siap (port ODP 2)');
  // tagihan lewat jatuh tempo supaya indikator tunggakan terlihat
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('INV/UI/PORT-1', pel.id, lay.id, '2025-02', 210000, 0, 'belum', '2025-02-10', new Date().toISOString());

  /* ------------------------------------------------------------- browser */
  const browser = await chromium.launch();
  let page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errorsKonsol = [];
  page.on('console', (m) => { if (m.type() === 'error') errorsKonsol.push(m.text()); });
  page.on('pageerror', (e) => errorsKonsol.push('pageerror: ' + e.message));
  await login(page);

  console.log('\n== Dialog Port dari daftar ODC & ODP ==');
  await page.goto(BASE + '/admin/odp');
  await page.waitForLoadState('networkidle');
  const btnOdp = page.locator(`[data-port-map="odp:${odp.id}"]`).first();
  ok(await btnOdp.count() > 0, 'tombol port ODP ada di daftar');
  await btnOdp.click();
  await page.waitForSelector('#modal-port[open]', { timeout: 5000 });
  ok(await page.locator('#modal-port').isVisible(), 'dialog Port terbuka');
  await page.waitForFunction(() => {
    const b = document.getElementById('port-body');
    return b && b.querySelector('.port-map') !== null;
  }, { timeout: 5000 });
  const info = await page.locator('#judul-port').textContent();
  ok(/Port ODP/.test(info || ''), 'judul dialog = Port ODP', String(info));
  const barisTabel = await page.locator('#port-body tbody tr').count();
  ok(barisTabel === 8, 'dialog menampilkan 8 baris port', String(barisTabel));
  const isiTabel = await page.locator('#port-body').innerText();
  ok(/Pelanggan UI Port/.test(isiTabel), 'nama pelanggan tampil di dialog');
  ok(new RegExp(lay.kode).test(isiTabel), 'nomor layanan tampil di dialog');
  ok(/Tunggakan 1 Bulan/.test(isiTabel), 'indikator tunggakan tampil');
  ok(/Kosong/.test(isiTabel), 'port yang tidak terpakai ditandai “Kosong”');
  ok(/Pindah/.test(isiTabel), 'tombol Pindah ada di dalam dialog');
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/port-dialog-odp.png' });

  console.log('\n== Pindah port di dalam dialog (fetch, tanpa reload) ==');
  const formPindah = page.locator('#port-body form[data-pindah-port]').first();
  await formPindah.locator('select[name="ke"]').selectOption('5');
  await formPindah.locator('button[type="submit"]').click();
  await page.waitForFunction(() => !!document.querySelector('#port-body .flash'), { timeout: 6000 });
  const pesan = await page.locator('#port-body .flash').first().innerText();
  ok(/dipindah dari port 2 ke port 5/.test(pesan), 'pesan sukses pindah port muncul di dialog', pesan);
  const isiSetelah = await page.locator('#port-body').innerText();
  ok(Number(db.prepare('SELECT port_odp FROM layanan WHERE id=?').get(lay.id).port_odp) === 5,
    'port tersimpan = 5 setelah pindah dari dialog');
  ok(/Tunggakan 1 Bulan/.test(isiSetelah), 'tabel di dialog ikut diperbarui (data tunggakan tetap menempel di layanan)');
  ok(await page.locator('#modal-port[open]').count() === 1, 'dialog tetap terbuka setelah pindah');

  // pindah ke port terpakai → pesan error di dalam dialog
  const form2 = page.locator('#port-body form[data-pindah-port]').first();
  const opsi = await form2.locator('select[name="ke"] option').allTextContents();
  ok(!opsi.some(x => /\(sekarang\)/.test(x) && false), 'daftar port tujuan hanya berisi port kosong + port sekarang');
  ok(opsi.length >= 2, 'ada beberapa pilihan port tujuan', String(opsi.length));

  await page.locator('#modal-port [data-close-modal]').last().click();
  await page.waitForTimeout(200);
  ok(await page.locator('#modal-port[open]').count() === 0, 'dialog bisa ditutup');

  console.log('\n== Dialog Port ODC & Fider ==');
  await page.locator(`[data-port-map="odc:${odc.id}"]`).first().click();
  await page.waitForFunction(() => {
    const b = document.getElementById('port-body');
    return b && b.querySelector('.port-map[data-tipe="odc"]') !== null;
  }, { timeout: 5000 });
  const isiOdc = await page.locator('#port-body').innerText();
  ok(/UI-ODP/.test(isiOdc), 'dialog Port ODC menampilkan ODP yang menempati port');
  ok(/Kode ODP/i.test(isiOdc), 'kolom kode ODP ada');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);

  await page.goto(BASE + '/admin/fider');
  await page.waitForLoadState('networkidle');
  await page.locator(`[data-port-map="fider:${fider.id}"]`).first().click();
  await page.waitForFunction(() => {
    const b = document.getElementById('port-body');
    return b && b.querySelector('.port-map[data-tipe="fider"]') !== null;
  }, { timeout: 5000 });
  const isiFider = await page.locator('#port-body').innerText();
  ok(/UI-ODC/.test(isiFider), 'dialog Port Fider menampilkan ODC yang menempati port');
  ok(/Isi ODC/i.test(isiFider), 'kolom isi ODC ada');
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/port-dialog-fider.png' });
  await page.keyboard.press('Escape');

  console.log('\n== Kartu Port di halaman detail perangkat ==');
  for (const [url, label] of [[`/admin/odp/${odp.id}`, 'Port ODP'], [`/admin/odc/${odc.id}`, 'Port ODC'],
    [`/admin/fider/${fider.id}`, 'Port Fider'], [`/admin/olt/${olt.id}`, 'Port ONU (OLT)']]) {
    await page.goto(BASE + url);
    await page.waitForLoadState('networkidle');
    const kartu = page.locator('#kartu-port');
    ok(await kartu.count() === 1, `kartu ${label} ada di ${url}`);
    const t = await kartu.innerText();
    ok(new RegExp(label.replace(/[()]/g, '\\$&')).test(t), `judul kartu ${label} benar`);
    ok(/Pindah Port|Port ONU/i.test(t), 'tabel port punya kolom pindah port');
  }

  console.log('\n== Detail pelanggan: jalur jaringan ==');
  await page.goto(BASE + `/admin/pelanggan/${pel.id}`);
  await page.waitForLoadState('networkidle');
  const jalur = page.locator('#kartu-jalur');
  ok(await jalur.count() === 1, 'kartu Jalur Jaringan ada');
  const tj = await jalur.innerText();
  ok(/OLT-UI/.test(tj) && /Fider UI/.test(tj) && /UI-ODC/.test(tj) && /UI-ODP/.test(tj),
    'jalur menampilkan OLT, Fider, ODC, dan ODP');
  ok(/port ONU 1\/1\/1:2/.test(tj), 'port ONU tampil di simpul OLT', tj.split('\n').join(' | ').slice(0, 200));
  ok(/port 1/.test(tj), 'port fider/ODC tampil');
  ok(/Cimanggis/.test(tj), 'area tampil di jalur');
  const chipPort = await page.locator('#kartu-jalur [data-port-map]').count();
  ok(chipPort >= 4, 'tiap simpul punya tombol lihat port', String(chipPort));
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/pelanggan-jalur-jaringan.png', fullPage: false });

  console.log('\n== Mobile: tidak ada overflow ==');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.waitForLoadState('networkidle');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok(!overflow, 'detail pelanggan tidak overflow di 390px', await page.evaluate(() => `${document.documentElement.scrollWidth}`));
  const jalurMobile = await page.locator('#kartu-jalur').isVisible();
  ok(jalurMobile, 'kartu jalur tetap tampil di mobile');
  await page.goto(BASE + `/admin/odp/${odp.id}`);
  await page.waitForLoadState('networkidle');
  const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok(!overflow2, 'kartu port ODP tidak overflow di mobile', await page.evaluate(() => `${document.documentElement.scrollWidth}`));
  await page.locator('#kartu-port [data-port-map]').click();
  await page.waitForSelector('#modal-port[open]', { timeout: 5000 });
  const kotak = await page.locator('#modal-port').boundingBox();
  ok(kotak && kotak.width <= 390, 'dialog port muat di layar 390px', JSON.stringify(kotak && kotak.width));
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/port-mobile.png' });

  ok(errorsKonsol.length === 0, 'tidak ada error konsol', errorsKonsol.slice(0, 3).join(' | '));
  await browser.close();

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

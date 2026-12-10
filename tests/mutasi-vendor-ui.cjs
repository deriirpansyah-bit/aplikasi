// Uji tampilan (Playwright):
//  - Integrasi → Mutasi Bank: modal “Pengaturan Integrasi” dengan pilihan beberapa vendor
//    (app.moota.co · app.mutasibank.co.id · mesinotomatis.com), Base URL otomatis,
//    panduan per vendor, dan URL webhook /mutation/webhook
//  - Daftar Invoice: kolom PPN & Tanggal isolir
//  - Daftar Layanan: tombol Aksi → modal kirim pesan WhatsApp (template + tujuan)
// Desktop + mobile.
//
//   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     BC_DATA_DIR=… TEST_BASE=http://127.0.0.1:6760 SHOT_DIR=/tmp/shots node tests/mutasi-vendor-ui.cjs
const { chromium } = require('playwright');
const { createRequire } = require('node:module');
const rq = createRequire(__filename);

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6760';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
const DATA_DIR = process.env.BC_DATA_DIR || '';
let pass = 0; let fail = 0; const errs = [];
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log('  ✓', l); }
  else { fail++; errs.push(l + (e ? ' — ' + e : '')); console.log('  ✗', l, e); }
};
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function masuk(page) {
  await page.goto(BASE + '/login');
  await page.fill('[name="username"]', 'admin');
  await page.fill('[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
}

/** Siapkan data minimal: area, pelanggan + layanan + invoice ber-PPN. */
async function siapkan() {
  const hariIni = new Date().toISOString().slice(0, 10);
  const periode = hariIni.slice(0, 7);
  let cookie = '';
  async function req(p, o = {}) {
    const r = await fetch(BASE + p, { ...o, redirect: 'manual', headers: { ...(o.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (r.headers.getSetCookie ? r.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: r.status, text: await r.text(), headers: r.headers };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  const locOf = (r) => decodeURIComponent(r.headers.get('location') || '');

  await post('/login', { username: 'admin', password: 'admin123' });
  let r = await req('/admin/area');
  let tok = csrf(r.text);
  await post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const db = new rq('better-sqlite3')(DATA_DIR + '/billingnet.sqlite');
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;

  r = await req('/admin/pelanggan/baru');
  tok = csrf(r.text);
  r = await post('/admin/pelanggan', {
    _csrf: tok, nama: 'Dewi Vendor', telepon: '6281200005801', alamat: 'Jl Vendor 5', area_id: String(areaId),
    tanggal_daftar: hariIni, aktif: '1', paket_id: '1', tarif: '100000', jatuh_tempo: '5',
    kode_unik_aktif: '1', kode_unik_manual: '55', mt_action: '', auto_isolir: '1', maks_hari_isolir: '2'
  });
  const pelId = Number((/\/pelanggan\/(\d+)/.exec(locOf(r)) || [])[1]);
  if (pelId) {
    const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelId);
    const t2 = csrf((await req('/admin/tagihan/baru')).text);
    await post('/admin/tagihan', { _csrf: t2, layanan_id: String(lay.id), periode, jumlah: '100000', pajak_persen: '11' });
  }
  db.close();
}

(async () => {
  await siapkan();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const cons = [];
  page.on('console', (m) => { if (m.type() === 'error') cons.push(m.text()); });
  page.on('pageerror', (e) => cons.push('pageerror: ' + e.message));
  await masuk(page);

  /* ------------------------------------- modal integrasi mutasi multi-vendor */
  console.log('\n== Modal Pengaturan Integrasi (multi-vendor) ==');
  await page.goto(BASE + '/admin/integrasi/mutasi');
  ok(await page.locator('#btn-mutasi-baru').count() === 1, 'tombol Tambah integrasi ada');
  await page.click('#btn-mutasi-baru');
  await page.waitForTimeout(200);
  const modal = page.locator('#modal-mutasi');
  ok(await modal.evaluate((el) => el.open === true), 'klik Tambah membuka modal');

  const opsiVendor = await page.locator('#modal-mutasi [name="vendor"] option').allInnerTexts();
  ok(opsiVendor.some((t) => /Moota — app\.moota\.co/.test(t)), 'pilihan Moota (app.moota.co) ada', opsiVendor.join(' | '));
  ok(opsiVendor.some((t) => /MutasiBank — app\.mutasibank\.co\.id/.test(t)), 'pilihan MutasiBank (app.mutasibank.co.id) ada');
  ok(opsiVendor.some((t) => /Mesin Otomatis — mesinotomatis\.com/.test(t)), 'pilihan Mesin Otomatis (mesinotomatis.com) ada');

  // field konfigurasi sesuai gambar
  for (const f of ['token', 'webhook_secret', 'kirim_wa', 'no_wa', 'auto_status', 'batasi_ip', 'whitelist_ip', 'text_masuk', 'text_keluar', 'base_url']) {
    ok(await page.locator(`#modal-mutasi [name="${f}"]`).count() === 1, `field ${f} ada di modal`);
  }
  ok(/Cara Integrasi Moota/.test(await page.innerText('[data-help-judul]')), 'panduan “Cara Integrasi Moota” tampil');
  ok(/Cara Kerja Ubah Status Tagihan Otomatis/.test(await modal.innerText()), 'penjelasan ubah status otomatis tampil');
  ok(/Sample Text/.test(await modal.innerText()), 'blok Sample Text tampil');
  ok(/Data Mutasi Masuk/.test(await modal.innerText()) && /Data Mutasi Keluar/.test(await modal.innerText()),
    'contoh Data Mutasi Masuk & Keluar tampil');

  // base URL otomatis mengikuti vendor
  const baseAwal = await page.inputValue('#modal-mutasi [name="base_url"]');
  ok(/api\.moota\.co/.test(baseAwal), 'Base URL awal = Moota', baseAwal);
  await page.selectOption('#modal-mutasi [name="vendor"]', 'mutasibank');
  await page.waitForTimeout(200);
  ok(/app\.mutasibank\.co\.id/.test(await page.inputValue('#modal-mutasi [name="base_url"]')),
    'pilih MutasiBank → Base URL ikut berubah', await page.inputValue('#modal-mutasi [name="base_url"]'));
  ok(/Cara Integrasi MutasiBank/.test(await page.innerText('[data-help-judul]')), 'judul panduan ikut berubah');
  ok(/mutasibank/i.test(await page.innerText('[data-vendor-chip]')), 'chip vendor ikut berubah');
  await page.selectOption('#modal-mutasi [name="vendor"]', 'mesinotomatis');
  await page.waitForTimeout(200);
  ok(/mesinotomatis\.com/.test(await page.inputValue('#modal-mutasi [name="base_url"]')),
    'pilih Mesin Otomatis → Base URL mesinotomatis.com', await page.inputValue('#modal-mutasi [name="base_url"]'));
  ok(/masih|webhook/i.test(await modal.innerText()), 'catatan vendor ditampilkan');

  const mb = await modal.boundingBox();
  ok(mb.width > 900, 'modal lebar di desktop', `w=${Math.round(mb.width)}`);
  const foot = await page.locator('#modal-mutasi .modal-foot').boundingBox();
  ok(foot.y + foot.height <= 1000.5, 'tombol Reset/Batal/Simpan terlihat penuh', `bottom=${Math.round(foot.y + foot.height)}`);
  await page.screenshot({ path: `${SHOT}/pmv-modal-vendor.png` });
  await page.click('#modal-mutasi [data-close-modal]');

  /* ------------------------------------------------ URL webhook aplikasi */
  console.log('\n== URL webhook /mutation/webhook ==');
  await page.click('.mutasi-table tbody tr a[title="Profil"]');
  await page.waitForTimeout(300);
  const profil = await page.locator('body').innerText();
  ok(/URL Webhook Aplikasi/i.test(profil), 'bagian URL Webhook Aplikasi ada');
  ok(/\/mutation\/webhook/.test(profil), 'URL /mutation/webhook ditampilkan');
  ok(/Base URL API/.test(profil) && /API tarik mutasi/.test(profil), 'informasi vendor (Base URL & API tarik) tampil');
  await page.screenshot({ path: `${SHOT}/pmv-webhook-url.png`, fullPage: true });

  /* -------------------------------------------- daftar invoice PPN/isolir */
  console.log('\n== Daftar Invoice: PPN & Tanggal isolir ==');
  await page.goto(BASE + '/admin/tagihan');
  const th = (await page.locator('table thead th').allInnerTexts()).map((t) => t.trim().toLowerCase());
  ok(th.includes('ppn'), 'kolom PPN ada di daftar invoice', th.join(' | '));
  ok(th.includes('tanggal isolir'), 'kolom Tanggal isolir ada di daftar invoice');
  const isiBaris = await page.locator('table tbody tr').first().innerText();
  ok(/Rp\s*11\.000/.test(isiBaris), 'nilai PPN (11% dari 100.000) tampil di baris', isiBaris.replace(/\s+/g, ' ').slice(0, 120));
  ok(/\d{1,2}\s\w{3}\s\d{4}/.test(isiBaris), 'tanggal isolir tampil di baris', isiBaris.replace(/\s+/g, ' ').slice(0, 160));
  await page.screenshot({ path: `${SHOT}/pmv-invoice-ppn.png`, fullPage: true });

  /* ------------------------------------ daftar layanan: modal WA per aksi */
  console.log('\n== Daftar Layanan: aksi kirim WhatsApp ==');
  await page.goto(BASE + '/admin/layanan');
  ok(await page.locator('[data-wa-layanan]').count() >= 1, 'tombol kirim WhatsApp per baris ada',
    String(await page.locator('[data-wa-layanan]').count()));
  await page.locator('[data-wa-layanan]').first().click();
  await page.waitForTimeout(200);
  const waModal = page.locator('#modal-wa-layanan');
  ok(await waModal.evaluate((el) => el.open === true), 'klik aksi WhatsApp membuka modal');
  ok(await page.locator('#modal-wa-layanan [name="template"] option').count() >= 5,
    'pilihan template terisi dari pengaturan Template Pesan',
    String(await page.locator('#modal-wa-layanan [name="template"] option').count()));
  const opsiTujuan = await page.locator('#modal-wa-layanan [name="tujuan"] option').allInnerTexts();
  ok(opsiTujuan.some((t) => /Tagihan/.test(t)), 'pilihan tujuan grup terisi (Tagihan)', opsiTujuan.join(' | '));
  ok(opsiTujuan.some((t) => /tidak kirim ke grup/.test(t)), 'opsi “tidak kirim ke grup” tersedia');
  ok(/Kirim ke nomor pelanggan/.test(await waModal.innerText()), 'opsi kirim ke nomor pelanggan ada');
  const act = await page.locator('#form-wa-layanan').getAttribute('action');
  ok(/\/admin\/layanan\/\d+\/wa$/.test(act || ''), 'form mengarah ke aksi kirim WA layanan', act);
  const csrfVal = await page.inputValue('#form-wa-layanan [name="_csrf"]');
  ok(csrfVal.length >= 10, 'token CSRF terisi otomatis', csrfVal.slice(0, 8));
  await page.screenshot({ path: `${SHOT}/pmv-modal-wa.png` });
  await page.click('#modal-wa-layanan [data-close-modal]');
  await page.waitForTimeout(150);
  ok(await waModal.evaluate((el) => el.open !== true), 'tombol Batal menutup modal');

  ok(cons.length === 0, 'tidak ada error konsol', cons.slice(0, 2).join(' | '));
  await ctx.close();

  /* --------------------------------------------------------- mobile */
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await masuk(mp);
  await mp.goto(BASE + '/admin/integrasi/mutasi');
  ok(await overflow(mp) <= 1, 'halaman integrasi mutasi tanpa overflow di mobile', `${await overflow(mp)}px`);
  await mp.click('#btn-mutasi-baru');
  await mp.waitForTimeout(200);
  const box = await mp.locator('#modal-mutasi').boundingBox();
  ok(box.width <= 391, 'modal pas di layar mobile', `${Math.round(box.width)}px`);
  await mp.screenshot({ path: `${SHOT}/pmv-modal-mobile.png` });
  await m.close();

  await browser.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errs.forEach((e) => console.log(' -', e)); process.exit(1); }
})();

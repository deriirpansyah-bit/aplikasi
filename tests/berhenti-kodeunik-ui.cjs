// Uji tampilan (Playwright) untuk 7 permintaan:
// - invoice menampilkan kode unik & total (10.000 + 512 = 10.512)
// - data pelanggan & Daftar Layanan menampilkan total yang sama
// - Template Pesan WA: kartu Pengaturan Tujuan (tambah/edit) + template grup berhenti
// - halaman Berhenti Langganan: form lengkap, pilihan modem, pencarian pelanggan
// Desktop + mobile (tanpa overflow).
//
//   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     TEST_BASE=http://127.0.0.1:6620 SHOT_DIR=/tmp/shots node tests/berhenti-kodeunik-ui.cjs
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6620';
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
let pass = 0; let fail = 0; const errs = [];
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log('  ✓', l); }
  else { fail++; errs.push(l + (e ? ' — ' + e : '')); console.log('  ✗', l, e); }
};
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/**
 * Siapkan data minimal lewat HTTP (idempoten): area, pelanggan tarif 10.000 +
 * kode unik 512, invoice periode berjalan, dan grup tujuan “Berhenti Langganan”.
 */
async function siapkanData() {
  const hariIni = new Date().toISOString().slice(0, 10);
  const periode = hariIni.slice(0, 7);
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  const locOf = (r) => decodeURIComponent(r.headers.get('location') || '');

  await post('/login', { username: 'admin', password: 'admin123' });
  let r = await req('/admin/area');
  let tok = csrf(r.text);
  await post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  r = await req('/admin/pelanggan/baru');
  tok = csrf(r.text);
  r = await post('/admin/pelanggan', {
    _csrf: tok, nama: 'Andi Kode Unik', telepon: '6281200000101', alamat: 'Jl Kode Unik 1',
    tanggal_daftar: hariIni, aktif: '1', paket_id: '1', tarif: '10000', jatuh_tempo: '10',
    kode_unik_aktif: '1', kode_unik_manual: '512', mt_action: ''
  });
  const pelId = Number((/\/pelanggan\/(\d+)/.exec(locOf(r)) || [])[1]);
  if (pelId) {
    r = await req('/admin/tagihan/baru');
    tok = csrf(r.text);
    r = await req(`/admin/pelanggan/${pelId}`);
    const kodeLayanan = (/\/admin\/layanan\/(\d+)/.exec(r.text) || [])[1];
    if (kodeLayanan) {
      const t2 = csrf((await req('/admin/tagihan/baru')).text);
      await post('/admin/tagihan', { _csrf: t2, layanan_id: kodeLayanan, periode, jumlah: '10000' });
    }
  }
  r = await req('/admin/integrasi/whatsapp/template');
  tok = csrf(r.text);
  await post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup Berhenti Langganan', id_1: '120363025223544900@g.us', tujuan_1: 'berhenti', status_1: '1',
    nama_2: 'G', id_2: '', tujuan_2: 'semua', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '1',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '1',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '1'
  });
}

async function masuk(page) {
  await page.goto(BASE + '/login');
  await page.fill('[name="username"]', 'admin');
  await page.fill('[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
}

(async () => {
  await siapkanData();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const cons = [];
  page.on('console', (m) => { if (m.type() === 'error') cons.push(m.text()); });
  page.on('pageerror', (e) => cons.push('pageerror: ' + e.message));
  await masuk(page);

  /* ---------------------------------------------- invoice kode unik */
  console.log('\n== Invoice: kode unik & total ==');
  await page.goto(BASE + '/admin/tagihan');
  const link = await page.locator('a.mono[href*="/admin/tagihan/"]').first().getAttribute('href');
  await page.goto(BASE + link.replace(/^.*\/admin/, '/admin'));
  const detail = await page.locator('body').innerText();
  ok(/Kode unik/.test(detail), 'detail invoice menampilkan baris “Kode unik”');
  ok(/10\.512/.test(detail), 'total invoice Rp 10.512 tampil');
  ok(/Total = Rp 10\.000/.test(detail.replace(/\s+/g, ' ')), 'rincian “Total = Rp 10.000 … + kode unik” tampil',
    (/Total = [^\n]{0,110}/.exec(detail.replace(/\s+/g, ' ')) || [])[0]);
  await page.screenshot({ path: `${SHOT}/bk-invoice.png`, fullPage: true });

  /* ------------------------------------- data pelanggan & daftar layanan */
  console.log('\n== Data pelanggan & Daftar Layanan ==');
  await page.goto(BASE + '/admin/pelanggan');
  await page.locator('table.table a[href*="/admin/pelanggan/"]').first().click();
  await page.waitForTimeout(250);
  const dp = await page.locator('body').innerText();
  ok(/Total tagihan \/ bulan/.test(dp), 'panel Info Layanan menampilkan “Total tagihan / bulan”');
  ok(/10\.512/.test(dp), 'total 10.512 tampil di data pelanggan');
  await page.screenshot({ path: `${SHOT}/bk-pelanggan.png`, fullPage: true });

  await page.goto(BASE + '/admin/layanan');
  const dl = await page.locator('body').innerText();
  ok(/10\.512/.test(dl), 'Daftar Layanan menampilkan total 10.512');
  ok(/kode unik/i.test(dl), 'Daftar Layanan menyebut kode unik');
  await page.screenshot({ path: `${SHOT}/bk-layanan.png`, fullPage: true });

  /* ------------------------------------------- template WA & tujuan */
  console.log('\n== Template Pesan WA: Pengaturan Tujuan ==');
  await page.goto(BASE + '/admin/integrasi/whatsapp/template');
  const tpl = await page.locator('body').innerText();
  ok(/Pengaturan Tujuan/.test(tpl), 'kartu “Pengaturan Tujuan” tampil');
  ok(/Grup Berhenti Langganan/.test(tpl), 'template “Grup Berhenti Langganan” ada di daftar template');
  const jmlTujuan = await page.locator('#tabel-tujuan tbody tr').count();
  ok(jmlTujuan >= 6, 'tabel tujuan berisi tujuan bawaan', String(jmlTujuan));
  ok(await page.locator('[data-edit-tujuan]').count() >= 6, 'tombol edit tujuan per baris ada');

  // klik Edit → form terisi
  await page.locator('[data-edit-tujuan]').first().click();
  await page.waitForTimeout(200);
  ok((await page.inputValue('#form-tujuan [name="kode_lama"]')) !== '', 'klik Edit mengisi kode_lama');
  ok(await page.locator('#form-tujuan [name="kode"]').isDisabled()
    || await page.locator('#form-tujuan [name="kode"]').evaluate(el => el.readOnly), 'kode tujuan tidak bisa diubah saat edit');
  ok(await page.locator('#btn-tujuan-batal').isVisible(), 'tombol Batal edit muncul');
  await page.screenshot({ path: `${SHOT}/bk-tujuan.png`, fullPage: true });
  await page.click('#btn-tujuan-batal');

  // template grup berhenti langganan terbuka
  await page.goto(BASE + '/admin/integrasi/whatsapp/template?tpl=berhenti_langganan_grup');
  ok(/BERHENTI LANGGANAN/.test(await page.locator('#f-isi').inputValue()), 'isi template grup berhenti langganan tampil');
  ok(/Modem diambil/.test(await page.locator('#preview').innerText()), 'preview template terisi data contoh');
  ok(await page.locator('[name="otomatis_berhenti_langganan_grup"]').isVisible(), 'sakelar Otomatis Kirim untuk grup berhenti ada');
  await page.screenshot({ path: `${SHOT}/bk-template-berhenti.png`, fullPage: true });

  /* --------------------------------------------- berhenti langganan */
  console.log('\n== Halaman Berhenti Langganan ==');
  await page.goto(BASE + '/admin/berhenti-langganan');
  const bh = await page.locator('body').innerText();
  for (const t of ['Form Berhenti Langganan', 'Nama Pelanggan', 'No. Layanan', 'Alamat', 'No. WhatsApp',
    'Alasan berhenti', 'Pilihan modem diambil', 'Serial Number Modem', 'Data Berhenti Langganan']) {
    ok(bh.includes(t), `teks “${t}” tampil`);
  }
  const modemOpsi = await page.locator('#f-modem_diambil option').allInnerTexts();
  ok(modemOpsi.includes('Sudah diambil') && modemOpsi.includes('Belum diambil'), 'pilihan modem Sudah/Belum diambil ada',
    modemOpsi.join(','));
  ok(bh.includes('Grup Berhenti Langganan') || bh.includes('grup tujuan'), 'info grup tujuan berhenti tampil');

  // pencarian pelanggan: ketik no. layanan → daftar hasil muncul
  await page.fill('#f-no_layanan', 'Andi');
  await page.waitForSelector('.bh-hasil-item', { timeout: 8000 }).catch(() => {});
  const hasilCount = await page.locator('.bh-hasil-item').count();
  ok(hasilCount >= 1, 'pencarian pelanggan menampilkan hasil', String(hasilCount) + ' · ' + (await page.locator('#bh-hasil').innerHTML()).slice(0, 120));
  await page.locator('.bh-hasil-item').first().click();
  await page.waitForTimeout(200);
  ok((await page.inputValue('#f-nama')).length > 0, 'klik hasil mengisi nama otomatis', await page.inputValue('#f-nama'));
  ok((await page.inputValue('#f-no_wa')).length > 0, 'klik hasil mengisi no. WhatsApp otomatis', await page.inputValue('#f-no_wa'));
  await page.screenshot({ path: `${SHOT}/bk-berhenti.png`, fullPage: true });

  ok(cons.length === 0, 'tidak ada error konsol', cons.slice(0, 2).join(' | '));
  await ctx.close();

  /* --------------------------------------------------------- mobile */
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await masuk(mp);
  await mp.goto(BASE + '/admin/berhenti-langganan');
  ok(await overflow(mp) <= 1, 'halaman berhenti tanpa overflow di mobile', `${await overflow(mp)}px`);
  const kartu = await mp.locator('#form-berhenti').boundingBox();
  ok(kartu.width <= 391, 'form berhenti pas di lebar mobile', `${Math.round(kartu.width)}px`);
  await mp.screenshot({ path: `${SHOT}/bk-berhenti-mobile.png`, fullPage: true });

  await mp.goto(BASE + '/admin/integrasi/whatsapp/template');
  ok(await overflow(mp) <= 1, 'halaman template tanpa overflow di mobile', `${await overflow(mp)}px`);
  await m.close();

  await browser.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errs.forEach((e) => console.log(' -', e)); process.exit(1); }
})();

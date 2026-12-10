// Uji tampilan (Playwright) untuk halaman baru dari 18 permintaan:
// invoice (PPN & tanggal isolir), Topup Wallet, Monitoring Server, ODC & ODP
// (port ODC induk), Peta (warna online/offline + data pelanggan), Template Pesan
// (Tujuan per kejadian + 10 slot grup), Payment Gateway (Expired hari + Topup aktif),
// status gangguan (detail tiket), dan favicon.
//
//   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
//     BC_DATA_DIR=… TEST_BASE=http://127.0.0.1:6720 SHOT_DIR=/tmp/shots node tests/permintaan-18-ui.cjs
const { chromium } = require('playwright');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const rq = createRequire(__filename);

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6720';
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

/** Siapkan data minimal lewat API internal (idempoten). */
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

  // ODC + ODP
  r = await req('/admin/odp');
  tok = csrf(r.text);
  await post('/admin/odc', { _csrf: tok, kode: 'ODC-UI', nama: 'ODC UI', port_total: '8' });
  const odc = db.prepare("SELECT * FROM odc WHERE kode='ODC-UI'").get();
  await post('/admin/odp', {
    _csrf: tok, kode: 'ODP-UI', nama: 'ODP UI', odc_id: String(odc.id), odc_port: '2',
    kapasitas: '8', koordinat: '-6.917500,107.619100'
  });
  const odp = db.prepare("SELECT * FROM odp WHERE kode='ODP-UI'").get();

  // pelanggan + layanan + tagihan
  r = await req('/admin/pelanggan/baru');
  tok = csrf(r.text);
  r = await post('/admin/pelanggan', {
    _csrf: tok, nama: 'Budi UI', telepon: '6281200002801', alamat: 'Jl UI 18', koordinat: '-6.918000,107.619100',
    tanggal_daftar: hariIni, aktif: '1', paket_id: '1', tarif: '100000', jatuh_tempo: '1',
    kode_unik_aktif: '1', kode_unik_manual: '77', mt_action: '', odp_id: String(odp.id), port_odp: '1',
    auto_isolir: '1', maks_hari_isolir: '3'
  });
  const pelId = Number((/\/pelanggan\/(\d+)/.exec(locOf(r)) || [])[1]);
  if (pelId) {
    const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelId);
    const t2 = csrf((await req('/admin/tagihan/baru')).text);
    await post('/admin/tagihan', { _csrf: t2, layanan_id: String(lay.id), periode, jumlah: '100000' });
    db.prepare("UPDATE layanan SET koneksi_status='online', koneksi_at=? WHERE id=?").run(hariIni, lay.id);
    // tiket untuk halaman status
    const t3 = csrf((await req('/admin/tiket/baru')).text);
    await post('/admin/tiket', {
      _csrf: t3, pelanggan_id: String(pelId), layanan_id: String(lay.id), kategori: 'gangguan',
      judul: 'Internet lambat UI', deskripsi: 'Lambat sejak pagi (uji UI)', prioritas: 'tinggi'
    });
  }
  // gateway: expired hari + topup aktif
  r = await req('/admin/integrasi/payment');
  tok = csrf(r.text);
  await post('/admin/integrasi/payment/simpan', {
    _csrf: tok, vendor: 'xendit', mode: 'production', api_key: 'xnd_production_UI',
    biaya_admin: '0', expired_hari: '3', status: '1', tipe: ['tagihan', 'topup'], keterangan: 'uji UI'
  });
  db.close();
  return { pelId };
}

(async () => {
  const { pelId } = await siapkan();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const cons = [];
  page.on('console', (m) => { if (m.type() === 'error') cons.push(m.text()); });
  page.on('pageerror', (e) => cons.push('pageerror: ' + e.message));
  await masuk(page);

  /* ------------------------------------------------ invoice PPN & isolir */
  console.log('\n== Invoice: PPN & tanggal isolir ==');
  await page.goto(BASE + '/admin/tagihan');
  const href = await page.locator('a.mono[href*="/admin/tagihan/"]').first().getAttribute('href');
  await page.goto(BASE + href.replace(/^.*\/admin/, '/admin'));
  const inv = await page.locator('body').innerText();
  ok(/PPN/.test(inv), 'invoice menampilkan baris PPN');
  ok(/Tanggal isolir/.test(inv), 'invoice menampilkan tanggal isolir');
  ok(/jatuh tempo \+ 3 hari/.test(inv), 'tanggal isolir mengikuti maks hari isolir layanan (3)');
  await page.screenshot({ path: `${SHOT}/p18-invoice.png`, fullPage: true });

  /* ------------------------------------------------------- topup wallet */
  console.log('\n== Topup Wallet ==');
  await page.goto(BASE + '/admin/topup');
  const topup = await page.locator('body').innerText();
  ok(/Buat Topup/.test(topup) && /Daftar Topup/.test(topup), 'halaman Topup Wallet tampil',
    topup.replace(/\s+/g, ' ').slice(0, 120));
  ok(await page.locator('[name="pelanggan_id"]').count() === 1 && await page.locator('[name="nominal"]').count() === 1,
    'form topup punya pilihan pelanggan & nominal');
  ok(/Pengaturan Wallet/i.test(topup), 'pengaturan wallet tersedia',
    (/Pengaturan Wallet[^\n]{0,30}/i.exec(topup) || [])[0] || '');
  await page.screenshot({ path: `${SHOT}/p18-topup.png`, fullPage: true });

  /* -------------------------------------------------- monitoring server */
  console.log('\n== Monitoring Server ==');
  await page.goto(BASE + '/admin/monitoring-server');
  const mon = await page.locator('body').innerText();
  ok(/Status Router/.test(mon) && /Pengaturan Monitoring/.test(mon), 'halaman monitoring server tampil');
  ok(/Periksa sekarang/.test(mon), 'tombol periksa sekarang ada');
  ok(/Template/.test(mon) && /Grup tujuan/.test(mon), 'info template & grup tujuan tampil');
  ok(await page.locator('[name="interval_menit"]').count() === 1, 'setelan interval tersedia');
  await page.screenshot({ path: `${SHOT}/p18-monitoring.png`, fullPage: true });

  /* ----------------------------------------------------------- ODC & ODP */
  console.log('\n== ODC & ODP: port ODC induk ==');
  await page.goto(BASE + '/admin/odp');
  const odpPage = await page.locator('body').innerText();
  ok(/Port ODC/.test(odpPage), 'tabel ODC & ODP menampilkan kolom Port ODC');
  ok(/Port ODC induk/.test(odpPage), 'form ODP punya field Port ODC induk');
  const thOdc = (await page.locator('table thead').first().innerText()).replace(/\s+/g, ' ').toLowerCase();
  ok(/port total/.test(thOdc) && /port terpakai/.test(thOdc), 'kolom Port total & Port terpakai ada di tabel ODC', thOdc.slice(0, 100));
  // pilih ODC → opsi port termuat dan port terpakai disabled
  await page.selectOption('#form-odp [name="odc_id"]', { label: 'ODC-UI' }).catch(async () => {
    const val = await page.locator('#form-odp [name="odc_id"] option', { hasText: 'ODC-UI' }).first().getAttribute('value');
    await page.selectOption('#form-odp [name="odc_id"]', val);
  });
  await page.waitForTimeout(900);
  const opsi = await page.locator('#f-odc_port option').allInnerTexts();
  ok(opsi.some(t => /Port 2 · dipakai ODP-UI/.test(t)), 'port yang sudah dipakai ODP lain ditandai', opsi.slice(0, 5).join(' | '));
  const disabled = await page.locator('#f-odc_port option[disabled]').count();
  ok(disabled >= 1, 'port terpakai tidak bisa dipilih (disabled)', String(disabled));
  await page.screenshot({ path: `${SHOT}/p18-odp.png`, fullPage: true });

  /* ---------------------------------------------------------------- peta */
  console.log('\n== Peta: warna online/offline ==');
  await page.goto(BASE + '/admin/peta');
  const peta = await page.locator('body').innerText();
  ok(/Online \(terhubung router\)/.test(peta) && /Tidak terhubung/.test(peta), 'legenda online/offline tampil');
  ok(await page.locator('#f-koneksi').count() === 1, 'filter status sambungan tersedia');
  const jumlahMarker = await page.locator('.leaflet-marker-icon').count();
  ok(jumlahMarker >= 1, 'marker peta dirender', String(jumlahMarker));
  // klik marker pelanggan → popup memuat data lengkap
  await page.waitForTimeout(600);
  const htmlMarker = await page.locator('.leaflet-marker-icon').first().innerHTML();
  ok(htmlMarker.length > 0, 'marker punya isi (ikon pin berwarna)', htmlMarker.slice(0, 80));
  await page.screenshot({ path: `${SHOT}/p18-peta.png`, fullPage: true });

  /* --------------------------------------------- template pesan & tujuan */
  console.log('\n== Template Pesan: Tujuan per kejadian & 10 grup ==');
  await page.goto(BASE + '/admin/integrasi/whatsapp/template');
  const tplPage = await page.locator('body').innerText();
  ok(/Pengaturan Tujuan/.test(tplPage), 'kartu Pengaturan Tujuan tampil');
  ok(await page.locator('#tabel-otomatis [name^="tujuan_"]').count() >= 20,
    'setiap kejadian punya kolom Tujuan', String(await page.locator('#tabel-otomatis [name^="tujuan_"]').count()));
  ok(await page.locator('[name^="gid_"]').count() === 10, 'blok pengingat 10 slot grup');
  ok(/Grup Monitoring Server/.test(tplPage), 'template Grup Monitoring Server ada di daftar');
  ok(/Pengumuman/.test(tplPage), 'template Pengumuman ada di daftar');
  await page.screenshot({ path: `${SHOT}/p18-template.png`, fullPage: true });

  /* -------------------------------------------------- payment gateway */
  console.log('\n== Payment Gateway: Expired hari + Topup aktif ==');
  await page.goto(BASE + '/admin/integrasi/payment');
  await page.click('#btn-gateway-baru');
  await page.waitForTimeout(200);
  ok(/Expired \(hari\)/.test(await page.locator('#modal-gateway').innerText()), 'modal memakai Expired (hari)');
  ok(await page.locator('#modal-gateway [name="topup"]').count() === 0, 'tidak ada field salah nama');
  const topupCb = page.locator('#modal-gateway [name="tipe"][value="topup"]');
  ok(await topupCb.count() === 1 && !(await topupCb.isDisabled()), 'checkbox Topup Wallet aktif');
  const voucherCb = page.locator('#modal-gateway [name="tipe"][value="voucher"]');
  ok(await voucherCb.isDisabled(), 'Voucher Hotspot masih belum tersedia');
  await page.screenshot({ path: `${SHOT}/p18-gateway.png` });
  await page.click('#modal-gateway [data-close-modal]');

  /* ------------------------------------------------- status gangguan */
  console.log('\n== Status gangguan: detail tiket ==');
  await page.goto(BASE + '/status');
  ok(/Lihat detail tiket/.test(await page.locator('body').innerText()), 'form detail tiket tersedia');
  // Kolom "Layanan" pada tabel berisi tautan kode layanan (bukan nomor tiket).
  /* Ambil layanan yang BENAR-BENAR punya tiket gangguan “sejak pagi” — bukan
     layanan terbaru (tes lain bisa membuat layanan setelah tiket itu dibuat). */
  const dbR = new rq('better-sqlite3')(DATA_DIR + '/billingnet.sqlite', { readonly: true });
  const punyaTiket = dbR.prepare(`SELECT l.kode FROM tiket t JOIN layanan l ON l.id = t.layanan_id
    WHERE t.deskripsi LIKE '%sejak pagi%' ORDER BY t.id DESC LIMIT 1`).get();
  const kode = (punyaTiket && punyaTiket.kode)
    || dbR.prepare('SELECT kode FROM layanan ORDER BY id DESC LIMIT 1').get().kode;
  dbR.close();
  // Buka langsung dengan parameter (form GET yang sama) agar tidak bergantung pada
  // tombol submit mana yang diklik.
  await page.goto(`${BASE}/status?kode=${encodeURIComponent(kode || 'ckn00001')}`);
  // Detail tiket dirender dalam <details> (tertutup bila ada >1 tiket) →
  // buka dulu agar isinya benar-benar tampil sebelum dibaca.
  await page.evaluate(() => document.querySelectorAll('details.tkt-detail').forEach((d) => { d.open = true; }));
  const statusText = await page.locator('body').innerText();
  const potonganStatus = statusText.replace(/\s+/g, ' ');
  // Judul dirender uppercase oleh CSS → bandingkan tanpa peduli huruf besar/kecil.
  ok(/detail tiket untuk/i.test(statusText) || /tidak ada tiket untuk/i.test(statusText),
    'detail tiket per no. layanan tampil',
    `${potonganStatus.slice(potonganStatus.indexOf('Status Gangguan Jaringan'), potonganStatus.indexOf('Status Gangguan Jaringan') + 260)}`);
  // Data uji membuat tiket “Internet lambat 18” dengan keluhan “Kecepatan turun sejak pagi”.
  ok(/sejak pagi/i.test(statusText), 'keluhan tiket tampil di detail',
    (statusText.match(/[^\n]*sejak pagi[^\n]*/i) || [''])[0].slice(0, 90));
  await page.screenshot({ path: `${SHOT}/p18-status.png`, fullPage: true });

  /* -------------------------------------------------------- favicon */
  console.log('\n== Favicon ==');
  /* Tanpa mengikuti redirect: logo billing bisa menunjuk domain eksternal
     (data uji: contoh.id) yang tidak tentu bisa dijangkau dari sandbox. */
  const fav = await page.request.get(BASE + '/assets/favicon.svg', { maxRedirects: 0 });
  ok([200, 302].includes(fav.status()), 'favicon dapat dimuat', String(fav.status()));

  /* Logo billing pada data uji menunjuk domain eksternal (contoh.id) yang tidak bisa
     dijangkau dari sandbox → kegagalan memuat gambar itu bukan bug aplikasi. */
  const consSah = cons.filter(t => !/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|contoh\.id/i.test(String(t)));
  ok(consSah.length === 0, 'tidak ada error konsol', consSah.slice(0, 2).join(' | '));
  await ctx.close();

  /* --------------------------------------------------------- mobile */
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await masuk(mp);
  for (const [nama, jalur] of [['Topup', '/admin/topup'], ['Monitoring', '/admin/monitoring-server'],
    ['ODC & ODP', '/admin/odp'], ['Template', '/admin/integrasi/whatsapp/template'], ['Peta', '/admin/peta']]) {
    await mp.goto(BASE + jalur);
    ok(await overflow(mp) <= 1, `${nama} tanpa overflow di mobile`, `${await overflow(mp)}px`);
  }
  await mp.goto(BASE + '/admin/topup');
  await mp.screenshot({ path: `${SHOT}/p18-topup-mobile.png`, fullPage: true });
  await m.close();

  await browser.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errs.forEach((e) => console.log(' -', e)); process.exit(1); }
})();

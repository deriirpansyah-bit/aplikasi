// Uji UI BillingNet dengan Playwright: layout, responsif, dark mode, peta, aksesibilitas dasar.
const { chromium } = require('playwright');
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5094';
const SHOT_DIR = process.env.SHOT_DIR || '/tmp/shots';
const fs = require('fs');
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });

let pass = 0, fail = 0;
const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('pageerror', e => consoleErrors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text() + ' @ ' + page.url()); });
  page.on('requestfailed', r => consoleErrors.push('REQFAIL ' + r.url() + ' @ ' + page.url()));
  page.on('response', r => { if (r.status() >= 400) consoleErrors.push('HTTP' + r.status() + ' ' + r.url() + ' @ ' + page.url()); });

  console.log('\n== Login ==');
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
  ok(await page.locator('.login-card').isVisible(), 'kartu login tampil');
  await page.fill('input[name=username]', 'admin');
  await page.fill('input[name=password]', 'admin123');
  await page.click('button[type=submit]');
  await page.waitForLoadState('networkidle');
  ok(page.url().endsWith('/admin'), 'login berhasil');

  console.log('\n== Layout desktop ==');
  const sidebarBox = await page.locator('.sidebar').boundingBox();
  ok(sidebarBox && Math.round(sidebarBox.width) === 252, 'sidebar 252px', String(sidebarBox && sidebarBox.width));
  const stats = await page.locator('.stat-card').count();
  ok(stats >= 4, 'kartu KPI dashboard tampil (' + stats + ')');
  const gaps = await page.evaluate(() => {
    const el = document.querySelector('.dash-kpi');
    return el ? getComputedStyle(el).gap : '';
  });
  ok(/1[6-9]px|2\dpx/.test(gaps), 'gap kartu eksplisit (' + gaps + ')');

  console.log('\n== Dashboard pelanggan ==');
  ok(await page.locator('.dash-tab').count() >= 5, 'tab modul dashboard tampil');
  ok(await page.locator('.dash-kpi a.kpi-link').count() === 5, 'lima kartu KPI dapat diklik');
  const kpiHref = await page.locator('.dash-kpi a.kpi-link').first().getAttribute('href');
  ok(kpiHref === '/admin/pelanggan', 'KPI Total Pelanggan menaut data pelanggan (' + kpiHref + ')');
  ok(await page.locator('.dchart-col').count() === 12, 'grafik pelanggan baru 12 bulan');
  ok(await page.locator('.donut-seg').count() === 4, 'donut komposisi status layanan (4 segmen)');
  ok(await page.locator('.kes-row').count() === 5, 'panel kesehatan layanan 5 baris (termasuk lunas/belum lunas)');
  ok(await page.locator('.pay-row').count() === 2, 'status pembayaran periode berjalan (2 baris) tampil di kartu status');
  ok(/Pelanggan Terbaru/.test(await page.content()), 'tabel pelanggan terbaru tampil');
  const kpiClick = page.locator('.dash-kpi a.kpi-link').first();
  await kpiClick.click();
  await page.waitForLoadState('networkidle');
  ok(page.url().endsWith('/admin/pelanggan'), 'klik KPI membuka data pelanggan', page.url());
  await page.goto(BASE + '/admin', { waitUntil: 'networkidle' });
  const cardPad = await page.evaluate(() => getComputedStyle(document.querySelector('.stat-card')).padding);
  ok(parseInt(cardPad) >= 14, 'padding dalam kartu cukup (' + cardPad + ')');
  const noHScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok(noHScroll, 'tidak ada overflow horizontal di desktop');
  await page.screenshot({ path: SHOT_DIR + '/dashboard.png', fullPage: true });

  console.log('\n== Semua halaman admin ==');
  const pages = ['/admin/pelanggan', '/admin/layanan', '/admin/pemakaian', '/admin/analytics', '/admin/peta',
    '/admin/tagihan', '/admin/billing/generate', '/admin/billing/kalender', '/admin/billing/rekonsiliasi',
    '/admin/billing/kartu', '/admin/billing/scan', '/admin/billing/massal', '/admin/keuangan',
    '/admin/keuangan/mutasi', '/admin/keuangan/laporan', '/admin/tiket', '/admin/dispatch', '/admin/tiket/laporan',
    '/admin/mikrotik', '/admin/olt', '/admin/area', '/admin/odp', '/admin/penjualan', '/admin/penjualan/fee',
    '/admin/penjualan/mitra', '/admin/inventaris', '/admin/inventaris/mutasi', '/admin/inventaris/kartu',
    '/admin/inventaris/pickup', '/admin/inventaris/laporan', '/admin/pengguna', '/admin/absensi', '/admin/penggajian',
    '/admin/log', '/admin/perubahan', '/admin/integrasi', '/admin/integrasi/whatsapp', '/admin/integrasi/payment',
    '/admin/integrasi/qris', '/admin/master', '/admin/situs', '/admin/notifikasi', '/admin/pengaturan', '/admin/cepat',
    '/admin/mikrotik/baru', '/admin/pelanggan/baru', '/admin/billing/isolir', '/admin/koneksi', '/admin/layanan/baru',
    '/admin/isolir', '/admin/operator', '/admin/operator/baru', '/admin/pendaftar', '/admin/tiket?sumber=web',
    '/admin/integrasi/whatsapp'];
  let bad = [];
  for (const p of pages) {
    const res = await page.goto(BASE + p, { waitUntil: 'domcontentloaded' });
    if (res.status() !== 200) { bad.push(p + ':' + res.status()); continue; }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 2) bad.push(p + ':overflow' + overflow);
  }
  ok(bad.length === 0, `${pages.length} halaman admin ter-render tanpa overflow`, bad.join(', '));

  console.log('\n== Form integrasi router ==');
  await page.goto(BASE + '/admin/mikrotik/baru', { waitUntil: 'networkidle' });
  ok(await page.locator('.req').count() === 5, 'lima penanda wajib (Integrasi, Alias, IP, Username, Port)');
  ok(await page.locator('.toggle').count() === 7, 'tujuh sakelar: hotspot + 6 opsi cache');
  ok(await page.locator('.cache-panel').isVisible(), 'panel Cache Data Mikrotik tampil');
  const trackBox = await page.locator('.toggle-track').first().boundingBox();
  ok(trackBox && Math.round(trackBox.width) === 40 && Math.round(trackBox.height) === 22, 'ukuran sakelar 40x22');
  const ttlVals = await page.evaluate(() => ['ttl_secret', 'ttl_profile', 'ttl_active'].map(id => document.getElementById('f-' + id).value));
  ok(ttlVals.join('/') === '300/1800/60', 'TTL default 300/1800/60', ttlVals.join('/'));
  await page.screenshot({ path: SHOT_DIR + '/router-form.png', fullPage: true });

  console.log('\n== Form pelanggan baru (konfigurasi mikrotik) ==');
  await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  const judulKartu = await page.locator('.card-head h2').allTextContents();
  for (const label of ['Data Pelanggan', 'Konfigurasi Mikrotik', 'Billing', 'Isolir', 'Integrasi GenieACS', 'Lokasi & FTTH']) {
    ok(judulKartu.includes(label), 'kartu form: ' + label);
  }
  ok(await page.locator('input[name="mt_action"]').count() === 3, 'tiga mode mikrotik (pilih / baru / sinkron)');
  const panelAktif = await page.locator('.mt-panel.active').getAttribute('data-panel');
  ok(panelAktif === 'baru', 'panel default: Buat User Baru');
  await page.locator('input[name="mt_action"][value="pilih"]').check();
  ok(await page.locator('.mt-panel.active').getAttribute('data-panel') === 'pilih', 'klik tab mengganti panel');
  await page.locator('input[name="mt_action"][value="sinkron"]').check();
  ok(await page.locator('.mt-panel.active').getAttribute('data-panel') === 'sinkron', 'tab Sinkronisasi User aktif');
  await page.locator('input[name="mt_action"][value="baru"]').check();
  const portDisabled = await page.locator('#f-port_odp').isDisabled();
  ok(await page.locator('#f-kode').count() === 1, 'field No. Layanan ada di form');
  ok(await page.locator('#f-odc_id').count() === 1, 'select ODC ada di form');
  ok(await page.locator('#f-serial_number').count() === 1, 'input Serial Number ONT ada');
  ok(await page.locator('#f-olt_id').count() === 1 && await page.locator('#f-olt_port').count() === 1, 'OLT & OLT Port ada');
  ok(await page.locator('#btn-cek-serial').count() === 1 && await page.locator('#btn-baca-olt').count() === 1, 'tombol Cek serial & Baca OLT ada');
  ok(portDisabled, 'port ODP nonaktif sebelum ODP dipilih');
  /* ODP kini memakai komponen pencarian (ui.cariSelect): <select>-nya
     disembunyikan, jadi pilih lewat nilai select + event change — persis yang
     dilakukan komponen saat admin mengklik hasil pencarian. */
  await page.evaluate(() => {
    const s = document.getElementById('f-odp_id');
    const opsi = Array.prototype.filter.call(s.options, (o) => o.value && !o.hidden && !o.disabled);
    if (opsi.length) {
      s.value = opsi[0].value;
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await page.waitForTimeout(400);
  const portEnabled = !(await page.locator('#f-port_odp').isDisabled());
  ok(portEnabled, 'port ODP terisi setelah ODP dipilih');
  // simulasi isolir ikut berubah
  await page.fill('#f-jatuh_tempo', '20');
  await page.fill('#f-maks_hari_isolir', '5');
  await page.waitForTimeout(150);
  const simulasi = await page.locator('#isolir-simulasi').textContent();
  ok(/20/.test(simulasi) && /5 hari/.test(simulasi), 'simulasi isolir menghitung ulang');
  // peta bisa ditampilkan
  await page.locator('#btn-peta').click();
  await page.waitForTimeout(600);
  ok(await page.locator('#map-input').isVisible(), 'peta input koordinat tampil');
  const petaOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(petaOverflow <= 2, 'form pelanggan tanpa overflow horizontal');
  await page.screenshot({ path: SHOT_DIR + '/pelanggan-baru.png', fullPage: true });

  console.log('\n== Detail pelanggan: Live Traffic ==');
  await page.goto(BASE + '/admin/pelanggan', { waitUntil: 'networkidle' });
  const linkPel = await page.locator('table tbody a[href*="/admin/pelanggan/"]').first().getAttribute('href');
  await page.goto(BASE + linkPel, { waitUntil: 'networkidle' });
  ok(await page.locator('.dp-card').count() >= 1, 'panel Data Pelanggan tampil');
  ok(await page.locator('#panel-traffic').count() === 1, 'panel Live Traffic tampil');
  ok(await page.locator('#traffic-svg').count() === 1, 'grafik traffic (SVG) ada');
  ok(await page.locator('#int-traffic option').count() >= 4, 'pemilih interval traffic ada');
  const statsTeks = (await page.locator('.traffic-stats').innerText()).replace(/\s+/g, ' ');
  ok(/RX/.test(statsTeks) && /TX/.test(statsTeks) && /TOTAL/i.test(statsTeks) && /UPDATE/i.test(statsTeks),
    'statistik RX/TX/Total/Update tampil', statsTeks.slice(0, 90));
  await page.waitForTimeout(900);
  const rxTeks = await page.locator('[data-ts="rx"]').innerText();
  ok(/bps|Kbps|Mbps/.test(rxTeks), 'nilai RX terisi format bps (' + rxTeks + ')');
  ok(await page.locator('.dp-actions button').count() >= 3, 'tombol aksi (Cek Koneksi, Isolir, Refresh, Traffic) ada');
  const infoLayanan = await page.locator('.card-head h2').allTextContents();
  for (const label of ['Data Pelanggan', 'Live Traffic', 'Info Layanan', 'Alasan Isolir']) {
    ok(infoLayanan.includes(label), 'kartu: ' + label);
  }
  // sembunyikan / tampilkan traffic
  await page.locator('#btn-toggle-traffic').click();
  ok(!(await page.locator('#panel-traffic').isVisible()), 'tombol menyembunyikan panel traffic');
  await page.locator('#btn-toggle-traffic').click();
  ok(await page.locator('#panel-traffic').isVisible(), 'tombol menampilkan kembali panel traffic');
  await page.waitForTimeout(1500);
  const statusTraffic = (await page.locator('#traffic-status').textContent()).trim();
  ok(statusTraffic.length > 0, 'status sumber trafik ditampilkan (' + statusTraffic.slice(0, 60) + ')');
  const dpOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(dpOverflow <= 2, 'detail pelanggan tanpa overflow horizontal');
  await page.screenshot({ path: SHOT_DIR + '/detail-pelanggan.png', fullPage: true });

  console.log('\n== Edit layanan: konfigurasi sinkronisasi mikrotik ==');
  await page.goto(BASE + '/admin/layanan', { waitUntil: 'networkidle' });
  const linkEdit2 = await page.locator('a[href*="/admin/layanan/"][href$="/edit"]').first().getAttribute('href').catch(() => null);
  const hrefLayanan2 = linkEdit2 || (await page.locator('table tbody a[href*="/admin/layanan/"]').first().getAttribute('href') + '/edit');
  await page.goto(BASE + hrefLayanan2, { waitUntil: 'networkidle' });
  ok(await page.locator('#f-mikrotik_id').count() === 1, 'kartu sinkronisasi: Router Aktif ada');
  ok(await page.locator('select#daftar-user').count() === 1, 'Daftar User (dropdown router) ada');
  ok(await page.locator('#cache-info').count() === 1, 'info cache router ada');
  ok(await page.locator('input[name="pilihan_user"]').count() === 2, 'radio Pilihan User Mikrotik ada (2 opsi)');
  ok(await page.locator('#btn-realtime').isVisible(), 'tombol Ambil Realtime ada');
  ok(await page.locator('#btn-cek-router').isVisible(), 'tombol Cek Koneksi terlihat');
  ok(await page.locator('#btn-cek-user').isVisible(), 'tombol Cek user di Mikrotik terlihat');
  ok(await page.locator('#chk-sinkron').count() === 1, 'checkbox Ganti koneksi / sinkronisasi user ada');
  ok(await page.locator('#panduan-mikrotik').isHidden(), 'panel panduan tersembunyi awalnya');
  await page.locator('#btn-panduan').click();
  ok(await page.locator('#panduan-mikrotik').isVisible(), 'klik Panduan MikroTik membuka panduan');
  await page.locator('#btn-panduan-tutup').click();
  ok(await page.locator('#panduan-mikrotik').isHidden(), 'tombol tutup menyembunyikan panduan');
  await page.locator('#chk-sinkron').uncheck();
  const mtOff0 = await page.locator('#mt-action').inputValue();
  await page.locator('#chk-sinkron').check();
  await page.locator('#pilih-sync').check();
  const mtSync = await page.locator('#mt-action').inputValue();
  await page.locator('#pilih-baru').check();
  const mtBaru = await page.locator('#mt-action').inputValue();
  ok(mtOff0 === '' && mtSync === 'sinkron' && mtBaru === 'baru',
    'checkbox + radio menentukan mt_action (' + mtOff0 + ' / ' + mtSync + ' / ' + mtBaru + ')');
  const hintBaru = (await page.locator('#sinkron-hint').textContent()).trim();
  ok(/MEMBUAT user baru/.test(hintBaru), 'hint berubah untuk mode Buat User Baru');
  await page.locator('#pilih-sync').check();
  await page.locator('#chk-sinkron').uncheck();
  ok(await page.locator('#mt-action').inputValue() === '', 'uncheck mengosongkan mt_action');
  const overflowSync = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(overflowSync <= 2, 'kartu sinkronisasi tanpa overflow horizontal');
  await page.screenshot({ path: SHOT_DIR + '/edit-layanan-sinkron.png', fullPage: true });

  console.log('\n== Edit layanan (form ringkas) ==');
  await page.goto(BASE + '/admin/layanan', { waitUntil: 'networkidle' });
  const linkEdit = await page.locator('a[href*="/admin/layanan/"][href$="/edit"]').first().getAttribute('href').catch(() => null);
  const hrefLayanan = linkEdit || (await page.locator('table tbody a[href*="/admin/layanan/"]').first().getAttribute('href') + '/edit');
  await page.goto(BASE + hrefLayanan, { waitUntil: 'networkidle' });
  const kartuEdit = await page.locator('.card-head h2').allTextContents();
  ok(kartuEdit[0] === 'Edit Layanan' && kartuEdit.includes('Konfigurasi Mikrotik') && kartuEdit.includes('Integrasi GenieACS'),
    'edit layanan: kartu utama + Konfigurasi Mikrotik + GenieACS', kartuEdit.join(' | '));
  ok(await page.locator('#f-kode').count() === 1, 'field No. layanan ada');
  ok(await page.locator('#f-serial_number').count() === 1 && await page.locator('#f-olt_port').count() === 1, 'Serial ONT & OLT Port ada');
  ok(await page.locator('#f-port_odp').count() === 1, 'port ODP ada');
  ok(await page.locator('input[name="mt_action"][type="radio"]').count() === 0, 'tanpa tab 3 mode (memakai checkbox sinkronisasi)');
  const overflowEdit = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(overflowEdit <= 2, 'edit layanan tanpa overflow horizontal');
  // Profil Mikrotik = pilihan (select) dari router aktif, bukan teks bebas
  ok(await page.locator('select#f-profile_router').count() === 1, 'Profil Mikrotik berupa pilihan (select) dari router');
  ok(await page.locator('input#f-profile_router').count() === 0, 'Profil Mikrotik bukan input teks bebas');
  ok(await page.locator('#kode-layanan-edit').count() === 1, 'No. layanan tersedia untuk auto-isi user Mikrotik');
  // Kartu Billing & Kode Unik + Isolir pada form edit layanan (permintaan pemilik aplikasi)
  for (const [label, sel] of [
    ['kode unik aktif', '#f-kode_unik_aktif'],
    ['nomor kode unik', '#f-kode_unik_manual'],
    ['penyesuaian jatuh tempo', '#f-penyesuaian_jatuh_tempo'],
    ['bulan jatuh tempo', '#f-bulan_jatuh_tempo'],
    ['ppn', '#f-ppn'],
    ['kirim tagihan', '#f-kirim_tagihan'],
    ['auto isolir', '#f-auto_isolir'],
    ['maks hari isolir', '#f-maks_hari_isolir'],
    ['aksi isolir', '#f-aksi_isolir']
  ]) ok(await page.locator(sel).count() === 1, 'edit layanan punya field ' + label);
  ok(await page.locator('#f-kode_unik_manual').inputValue() !== '', 'nomor kode unik terisi otomatis');
  ok((await page.locator('input[name="diskon"]').count()) === 1, 'field diskon ada (tidak dobel)');
  // mode "Buat User Baru" → User Mikrotik terisi No. layanan
  const kodeLayanan = await page.locator('#f-kode').inputValue();
  await page.fill('#f-pppoe_user', '');
  await page.check('#pilih-baru');
  const userOtomatis = await page.locator('#f-pppoe_user').inputValue();
  ok(userOtomatis === kodeLayanan, 'Buat User Baru mengisi User Mikrotik = No. layanan ("' + userOtomatis + '")', kodeLayanan);
  await page.fill('#f-pppoe_user', 'user-ketik-manual');
  await page.locator('#f-kode').fill(kodeLayanan + '-x');
  const tetapManual = await page.locator('#f-pppoe_user').inputValue();
  ok(tetapManual === 'user-ketik-manual', 'user yang diketik admin tidak ditimpa otomatis');
  await page.goto(BASE + hrefLayanan, { waitUntil: 'networkidle' });
  await page.screenshot({ path: SHOT_DIR + '/edit-layanan.png', fullPage: true });

  console.log('\n== Daftar Layanan (gaya billing) ==');
  await page.goto(BASE + '/admin/layanan', { waitUntil: 'networkidle' });
  ok(await page.locator('.page-tab').count() === 4, '4 tab atas (Layanan, Pelanggan, Kapasitas ODP, Analytics)');
  const btnLabels = await page.locator('.svc-toolbar .btn, .svc-toolbar summary').allTextContents();
  for (const label of ['Tambah', 'Scan Kartu', 'Export', 'Kolom', 'Laporkan Sinkronisasi Tertinggal', 'Update Massal', 'Update User Profile', 'Hapus Terpilih', 'Cetak Kartu Terpilih']) {
    ok(btnLabels.some(t => t.includes(label)), 'tombol toolbar: ' + label);
  }
  ok(await page.locator('.filter-bar select').count() >= 5, 'filter select lengkap (Tampil/Area/Status/Media/Router/Cari)');
  ok(await page.locator('.tabs .tab').count() >= 8, 'sub-tab layanan lengkap');
  ok(await page.locator('.svc-table thead th').count() >= 12, 'kolom tabel lengkap');
  const overflowSvc = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(overflowSvc <= 2, 'tidak ada overflow horizontal di halaman layanan');
  // pilih semua checkbox
  const rows = await page.locator('[data-check-row]').count();
  await page.locator('[data-check-all]').check();
  const checked = await page.locator('[data-check-row]:checked').count();
  ok(rows > 0 && checked === rows, `pilih semua mencentang ${checked}/${rows} baris`);
  // kolom bisa disembunyikan & tersimpan
  await page.locator('.menu summary').nth(1).click();
  await page.locator('[data-col-input="harga"]').uncheck();
  const hargaVisible = await page.evaluate(() => {
    const cell = document.querySelector('.svc-table tbody td[data-col="harga"]');
    return cell ? getComputedStyle(cell).display : 'none';
  });
  ok(hargaVisible === 'none', 'kolom Harga disembunyikan lewat pemilih kolom');
  await page.reload({ waitUntil: 'networkidle' });
  const hargaSetelahReload = await page.evaluate(() => {
    const cell = document.querySelector('.svc-table tbody td[data-col="harga"]');
    return cell ? getComputedStyle(cell).display : 'none';
  });
  ok(hargaSetelahReload === 'none', 'pilihan kolom tersimpan setelah reload');
  await page.locator('.menu summary').nth(1).click();
  await page.locator('[data-col-input="harga"]').check();
  // jam & timezone
  const clockTxt = await page.locator('[data-clock]').textContent();
  ok(clockTxt && /\d{2}\.\d{2}\.\d{2}/.test(clockTxt), 'jam topbar berjalan (' + (clockTxt || '').trim().slice(-8) + ')');
  await page.screenshot({ path: SHOT_DIR + '/daftar-layanan.png', fullPage: true });

  console.log('\n== WhatsApp Gateway: modal akun ==');
  await page.goto(BASE + '/admin/integrasi/whatsapp', { waitUntil: 'networkidle' });
  ok(await page.locator('#btn-akun-baru').isVisible(), 'tombol Tambah Akun terlihat');
  await page.locator('#btn-akun-baru').click();
  await page.waitForTimeout(250);
  ok(await page.locator('#modal-akun').evaluate(d => d.open), 'modal akun terbuka');
  const hintStar = await page.locator('#hint-token').textContent();
  ok(/StarSender/.test(hintStar), 'hint token menyebut StarSender', hintStar.slice(0, 60));
  const hintDomainStar = await page.locator('#hint-domain').textContent();
  ok(/api\.starsender\.online/.test(hintDomainStar), 'hint domain StarSender benar', hintDomainStar.slice(0, 60));
  ok(await page.locator('#box-widget-weagate').evaluate(el => el.hasAttribute('hidden')), 'kotak widget disembunyikan untuk StarSender');
  ok(await page.locator('#btn-tes-key').isVisible(), 'tombol Tes API Key ada di modal');
  const layoutModal = await page.evaluate(() => {
    const modal = document.getElementById('modal-akun');
    const foot = modal.querySelector('.modal-foot').getBoundingClientRect();
    const btn = modal.querySelector('.modal-foot .btn-primary').getBoundingClientRect();
    const body = modal.querySelector('.modal-body');
    return { btnTerlihat: btn.bottom <= window.innerHeight + 1, footDalam: foot.bottom <= window.innerHeight + 1,
      bodyScroll: getComputedStyle(body).overflowY, footH: Math.round(foot.height) };
  });
  ok(layoutModal.btnTerlihat && layoutModal.footDalam, 'tombol Batal/Simpan selalu terlihat (footer tidak terpotong)',
    JSON.stringify(layoutModal));
  ok(layoutModal.bodyScroll === 'auto', 'isi modal bisa digulir sendiri');
  // ganti vendor → hint & domain ikut berubah
  await page.selectOption('#form-akun [name=vendor]', 'weagate');
  await page.waitForTimeout(250);
  ok(/WeaGate/.test(await page.locator('#hint-token').textContent()), 'hint token berubah untuk WeaGate');
  ok(/mywifi\.weagate\.com/.test(await page.locator('#form-akun [name=domain_api]').inputValue()), 'domain ikut berubah ke WeaGate');
  ok(!(await page.locator('#box-widget-weagate').evaluate(el => el.hasAttribute('hidden'))), 'kotak widget muncul untuk WeaGate');
  await page.selectOption('#form-akun [name=vendor]', 'starsender');
  await page.waitForTimeout(200);
  ok(/api\.starsender\.online/.test(await page.locator('#form-akun [name=domain_api]').inputValue()), 'domain kembali ke StarSender');
  await page.locator('#modal-akun .modal-foot [data-close-modal]').click();
  ok(!(await page.locator('#modal-akun').evaluate(d => d.open)), 'modal bisa ditutup');

  console.log('\n== Peta ==');
  await page.goto(BASE + '/admin/peta', { waitUntil: 'networkidle' }).catch(() => {});
  const mapReady = await page.evaluate(() => !!(window.L && document.querySelector('#map .leaflet-container, #map.leaflet-container')));
  ok(mapReady, 'Leaflet terpasang di #map');
  await page.waitForTimeout(700);
  const markerCount = await page.locator('.leaflet-marker-icon').count();
  ok(markerCount > 0, 'marker pelanggan/ODP tampil (' + markerCount + ')');
  const legend = await page.locator('.map-panel').count();
  ok(legend === 1, 'panel layer & legenda tampil');
  await page.screenshot({ path: SHOT_DIR + '/peta.png' });

  console.log('\n== Filter & interaksi ==');
  await page.goto(BASE + '/admin/pelanggan', { waitUntil: 'domcontentloaded' });
  const rowCount = await page.locator('.table tbody tr').count();
  ok(rowCount >= 2, 'tabel pelanggan berisi data (' + rowCount + ')');
  await page.fill('.toolbar input[name=q]', 'Budi');
  await Promise.all([page.waitForNavigation(), page.click('.toolbar button[type=submit]')]);
  ok(page.url().includes('q=Budi'), 'pencarian pelanggan bekerja');

  await page.goto(BASE + '/admin/tagihan', { waitUntil: 'networkidle' });
  const badge = await page.locator('.badge').count();
  ok(badge > 0, 'badge status tagihan tampil (' + badge + ')');

  await page.goto(BASE + '/admin/keuangan/laporan', { waitUntil: 'networkidle' });
  ok(await page.locator('.bars').count() > 0, 'grafik laporan keuangan tampil');

  await page.goto(BASE + '/admin/billing/kalender', { waitUntil: 'networkidle' });
  ok(await page.locator('.cal-cell').count() >= 28, 'kalender jatuh tempo penuh');
  await page.screenshot({ path: SHOT_DIR + '/kalender.png' });

  console.log('\n== Dark mode ==');
  await page.goto(BASE + '/admin', { waitUntil: 'domcontentloaded' });
  const beforeTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await page.click('[data-theme-toggle]');
  await page.waitForTimeout(200);
  const afterTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  ok(beforeTheme !== afterTheme && afterTheme === 'dark', 'toggle mengubah ke tema gelap', beforeTheme + '→' + afterTheme);
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  ok(/rgb\((7|1[0-9]),/.test(bg) || bg === 'rgb(7, 13, 23)', 'latar gelap diterapkan (' + bg + ')');
  await page.reload({ waitUntil: 'domcontentloaded' });
  const persisted = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  ok(persisted === 'dark', 'tema tersimpan setelah reload');
  const contrast = await page.evaluate(() => {
    const el = document.querySelector('.sc-label') || document.querySelector('.muted');
    if (!el) return null;
    const toRgb = (s) => (s.match(/\d+/g) || []).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => {
      const f = (c) => { c /= 255; return c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };
      return .2126 * f(r) + .7152 * f(g) + .0722 * f(b);
    };
    const fg = lum(toRgb(getComputedStyle(el).color));
    let node = el, bgc = 'rgba(0, 0, 0, 0)';
    while (node && (bgc === 'rgba(0, 0, 0, 0)' || bgc === 'transparent')) { bgc = getComputedStyle(node).backgroundColor; node = node.parentElement; }
    const bg2 = lum(toRgb(bgc));
    return (Math.max(fg, bg2) + .05) / (Math.min(fg, bg2) + .05);
  });
  ok(contrast === null || contrast >= 4.5, 'kontras teks sekunder >= 4.5 (' + (contrast ? contrast.toFixed(2) : '-') + ')');
  await page.screenshot({ path: SHOT_DIR + '/dashboard-dark.png', fullPage: true });
  await page.click('[data-theme-toggle]');

  console.log('\n== Mobile ==');
  const state = await ctx.storageState();
  await page.close();
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: state });
  const mobile = await mctx.newPage();
  await mobile.goto(BASE + '/admin', { waitUntil: 'domcontentloaded' });
  const sb = await mobile.locator('.sidebar').boundingBox();
  ok(sb && sb.x < 0, 'sidebar tersembunyi di mobile (x=' + (sb && sb.x) + ')');
  ok(await mobile.locator('.hamburger').isVisible(), 'tombol hamburger tampil');
  await mobile.click('[data-sidebar-open]');
  await mobile.waitForTimeout(300);
  const sbOpen = await mobile.locator('.sidebar').boundingBox();
  ok(sbOpen && sbOpen.x >= 0, 'menu terbuka setelah hamburger diklik');
  await mobile.click('.side-close');
  await mobile.waitForTimeout(300);
  const noMobileOverflow = await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);
  ok(noMobileOverflow, 'tidak ada overflow horizontal di mobile 390px');
  await mobile.screenshot({ path: SHOT_DIR + '/mobile.png', fullPage: true });
  await mobile.goto(BASE + '/admin/tagihan', { waitUntil: 'domcontentloaded' });
  const tableScroll = await mobile.evaluate(() => {
    const w = document.querySelector('.table-wrap');
    return w ? w.scrollWidth > w.clientWidth : false;
  });
  ok(tableScroll, 'tabel lebar bisa digeser di dalam wrapper');
  await mobile.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
  const formMobileOverflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(formMobileOverflow <= 2, 'form pelanggan baru tanpa overflow di mobile');
  await mobile.screenshot({ path: SHOT_DIR + '/pelanggan-baru-mobile.png', fullPage: true });
  await mobile.goto(BASE + '/admin/layanan', { waitUntil: 'networkidle' });
  const svcMobileOverflow = await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);
  ok(svcMobileOverflow, 'daftar layanan tidak overflow di mobile');
  const wrapScroll = await mobile.evaluate(() => {
    const w = document.querySelector('.svc-table') ? document.querySelector('.svc-table').parentElement : null;
    return w ? w.scrollWidth > w.clientWidth : false;
  });
  ok(wrapScroll, 'tabel layanan bisa digeser horizontal di dalam wrapper');
  await mobile.screenshot({ path: SHOT_DIR + '/daftar-layanan-mobile.png', fullPage: true });
  await mobile.goto(BASE + '/admin/peta', { waitUntil: 'domcontentloaded' });
  const mapH = await mobile.evaluate(() => document.querySelector('#map').clientHeight);
  ok(mapH >= 300, 'peta tetap tampil di mobile (' + mapH + 'px)');

  console.log('\n== Cetak ==');
  await mobile.emulateMedia({ media: 'print' });
  const printHidden = await mobile.evaluate(() => getComputedStyle(document.querySelector('.sidebar')).display);
  ok(printHidden === 'none', 'sidebar disembunyikan saat cetak');
  await mobile.emulateMedia({ media: 'screen' });

  console.log('\n== Aset & error konsol ==');
  const assets = await mobile.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet],script[src]')].map(e => e.href || e.src));
  const localAssets = assets.filter(a => a.includes('/assets/'));
  let assetBad = [];
  for (const a of localAssets) {
    const resp = await mobile.request.get(a);
    if (resp.status() !== 200) assetBad.push(a + ':' + resp.status());
  }
  ok(assetBad.length === 0, 'semua aset lokal 200 (' + localAssets.length + ')', assetBad.join(','));
  ok(consoleErrors.length === 0, 'tidak ada error konsol', consoleErrors.slice(0, 4).join(' | '));

  console.log('\n== Publik ==');
  await mobile.goto(BASE + '/', { waitUntil: 'networkidle' });
  ok(await mobile.locator('.mk-paket').count() >= 3, 'kartu paket di portal');
  ok(await mobile.locator('.mk-banner-view').isVisible(), 'banner halaman depan tampil di portal');
  ok(await mobile.locator('.mk-quick-item').count() >= 5, 'baris ikon layanan cepat tampil');
  const pubOverflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(pubOverflow <= 2, 'portal publik tanpa overflow');
  await mobile.screenshot({ path: SHOT_DIR + '/publik.png', fullPage: true });
  await mobile.goto(BASE + '/cek', { waitUntil: 'domcontentloaded' });
  ok(await mobile.locator('input[name=kode]').isVisible(), 'form cek tagihan tampil');

  console.log('\n== Pendaftaran pasang baru (identitas) ==');
  await mobile.goto(BASE + '/admin/pendaftar', { waitUntil: 'networkidle' });
  const thPendaftar = await mobile.locator('.table thead th').allTextContents();
  ok(thPendaftar.includes('No. Identitas'), 'kolom No. Identitas tampil di daftar pemasangan baru', thPendaftar.join(' | '));

  console.log('\n== Share lokasi & lapor gangguan (publik) ==');
  await mobile.goto(BASE + '/daftar', { waitUntil: 'networkidle' });
  ok(await mobile.locator('input[name=koordinat]').count() === 1, 'input koordinat (share lokasi) ada di form pendaftaran');
  ok(await mobile.locator('[data-lokasi-ambil]').isVisible(), 'tombol Bagikan lokasi saya tampil');
  ok(await mobile.locator('input[name=link_peta]').isVisible(), 'kolom tempel tautan Google Maps ada');
  const daftarOverflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(daftarOverflow <= 2, 'form pendaftaran tanpa overflow (' + daftarOverflow + 'px)');
  await mobile.screenshot({ path: SHOT_DIR + '/daftar-sharelokasi.png', fullPage: true });

  await mobile.goto(BASE + '/lapor', { waitUntil: 'networkidle' });
  ok(await mobile.locator('form[action$="/lapor"]').count() === 1, 'form lapor gangguan tampil');
  ok(await mobile.locator('select[name=kategori_lapor]').isVisible(), 'pilihan kategori gangguan ada');
  ok(await mobile.locator('textarea[name=deskripsi]').isVisible(), 'kolom keluhan tersedia');
  ok(await mobile.locator('[data-lokasi-ambil]').isVisible(), 'share lokasi tersedia di form laporan');
  const laporOverflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(laporOverflow <= 2, 'halaman lapor gangguan tanpa overflow (' + laporOverflow + 'px)');
  ok(/Lapor Gangguan/.test(await mobile.locator('.pub-nav').innerText()), 'menu Lapor Gangguan ada di navigasi publik');
  await mobile.screenshot({ path: SHOT_DIR + '/lapor-gangguan.png', fullPage: true });

  await browser.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });

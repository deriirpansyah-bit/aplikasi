// Uji tampilan (Playwright):
//   1. Matriks “Lihat · Tambah · Edit · Hapus” di Pengaturan Role benar-benar
//      menyalakan/mematikan izin rinci (dua arah) dan tersimpan.
//   2. Halaman website (Ritel/Bisnis/Corporate/Paket/Promo) tampil rapi,
//      menu di navigasi bisa diklik, form pesan bisa diisi dari browser.
//   3. Admin bisa menyusun halaman (tambah blok) lewat halaman Halaman Website.
//   4. Mobile tanpa overflow.
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7100';
let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

async function masuk(p, u, s) {
  await p.goto(BASE + '/login', { waitUntil: 'networkidle' });
  await p.fill('input[name="username"]', u);
  await p.fill('input[name="password"]', s);
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }), p.click('button[type="submit"]')]);
}

(async () => {
  /* ------------------------------------------------ 1) matriks role (admin) */
  console.log('\n[1] Matriks aksi role di browser');
  let b = await chromium.launch();
  let p = await b.newPage({ viewport: { width: 1440, height: 950 } });
  const konsol = [];
  p.on('pageerror', (e) => konsol.push(e.message));
  await masuk(p, 'admin', 'admin123');
  await p.goto(BASE + '/admin/pengguna/role/teknisi', { waitUntil: 'networkidle' });

  const matriks = await p.evaluate(() => ({
    kartu: !!document.querySelector('.perm-aksi-card'),
    sel: document.querySelectorAll('[data-aksi-matrix]').length,
    judul: Array.from(document.querySelectorAll('.perm-aksi-card thead th')).map(t => t.textContent.trim())
  }));
  ok(matriks.kartu, 'kartu “Aksi Dasar per Menu” tampil');
  ok(matriks.sel >= 35, 'sel matriks tersedia', String(matriks.sel));
  ok(['Menu', 'Lihat', 'Tambah', 'Edit', 'Hapus'].every(t => matriks.judul.includes(t)),
    'judul kolom Lihat/Tambah/Edit/Hapus', JSON.stringify(matriks.judul));

  /* Sinkron dua arah: klik sel matriks → izin rinci mengikuti; klik izin rinci →
     sel matriks menyesuaikan (state awal bisa centang/lepas, jadi diuji relatif). */
  const sinkron = await p.evaluate(() => {
    const box = document.querySelector('[data-aksi-matrix="pelanggan:tambah"]');
    const rinci = document.querySelector('input[data-perm="customer.tambah"]');
    const awal = { matriks: box.checked, rinci: rinci.checked };
    box.click();                                   // balikkan
    const setelahKlik = { matriks: box.checked, rinci: rinci.checked };
    box.click();                                   // kembali ke semula
    const balik = { matriks: box.checked, rinci: rinci.checked };
    return { awal, setelahKlik, balik };
  });
  ok(sinkron.awal.matriks === sinkron.awal.rinci, 'state awal matriks = izin rincinya', JSON.stringify(sinkron.awal));
  ok(sinkron.setelahKlik.matriks !== sinkron.awal.matriks, 'klik sel matriks mengubah centangnya');
  ok(sinkron.setelahKlik.rinci === sinkron.setelahKlik.matriks,
    'izin rinci mengikuti centang matriks', JSON.stringify(sinkron.setelahKlik));
  ok(sinkron.balik.rinci === sinkron.awal.rinci, 'klik kedua mengembalikan izin rinci');

  // dua arah: centang izin rinci → sel matriks ikut menyala
  const duaArah = await p.evaluate(() => {
    const box = document.querySelector('[data-aksi-matrix="tiket:hapus"]');
    const rinci = document.querySelector('input[data-perm="tiket.hapus"]');
    if (!rinci.checked) rinci.click();
    const nyala = box.checked;
    rinci.click();          // matikan lagi
    const mati = box.checked;
    rinci.click();          // nyalakan kembali untuk disimpan
    return { nyala, mati };
  });
  ok(duaArah.nyala === true, 'mencentang izin rinci menyalakan sel matriks (dua arah)');
  ok(duaArah.mati === false, 'mematikan izin rinci mematikan sel matriks');

  // simpan & baca ulang
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }), p.click('#form-izin button.btn-primary')]);
  const setelah = await p.evaluate(() => ({
    hapusCustomer: !!document.querySelector('input[data-perm="customer.hapus"]') &&
      document.querySelector('input[data-perm="customer.hapus"]').checked,
    tiketHapus: document.querySelector('input[data-perm="tiket.hapus"]') ?
      document.querySelector('input[data-perm="tiket.hapus"]').checked : null,
    selHapusPelanggan: document.querySelector('[data-aksi-matrix="pelanggan:hapus"]') ?
      document.querySelector('[data-aksi-matrix="pelanggan:hapus"]').checked : null,
    selLihat: document.querySelector('[data-aksi-matrix="pelanggan:lihat"]') ?
      document.querySelector('[data-aksi-matrix="pelanggan:lihat"]').checked : null
  }));
  ok(setelah.hapusCustomer === true, 'izin yang dicentang tersimpan setelah simpan');
  ok(setelah.tiketHapus === true, 'izin tiket.hapus tersimpan');
  ok(setelah.selLihat === true, 'sel matriks “Lihat Customer” ikut menyala dari izin tersimpan');
  ok(konsol.length === 0, 'tidak ada error JavaScript', konsol.slice(0, 2).join(' | '));
  await p.close();
  await b.close();

  /* ------------------------------------------------- 2) halaman publik web */
  console.log('\n[2] Halaman website di browser');
  b = await chromium.launch();
  p = await b.newPage({ viewport: { width: 1440, height: 950 } });
  await p.goto(BASE + '/', { waitUntil: 'networkidle' });
  const navLabels = await p.evaluate(() => Array.from(document.querySelectorAll('.mk-nav .mk-navlink')).map(a => a.textContent.trim()));
  ok(navLabels.includes('RITEL') && navLabels.includes('BISNIS') && navLabels.includes('CORPORATE') && navLabels.includes('PAKET'),
    'menu RITEL/BISNIS/CORPORATE/PAKET ada di navigasi', JSON.stringify(navLabels));
  ok(await p.locator('.mk-promo-seksi .hp-promo').count() >= 1, 'kartu promo tampil di beranda');

  // klik RITEL → halaman ritel
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }),
    p.locator('.mk-nav .mk-navlink', { hasText: /^RITEL$/ }).first().click()]);
  ok(/\/halaman\/ritel$/.test(p.url()), 'klik menu RITEL membuka halaman RITEL', p.url());
  const ritel = await p.evaluate(() => ({
    judul: (document.querySelector('.hp-hero h1') || {}).textContent || '',
    kartu: document.querySelectorAll('.hp-kartu').length,
    gt: !!document.querySelector('.hp-gambar-teks'),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  ok(/Internet Ritel/.test(ritel.judul), 'judul halaman RITEL tampil', ritel.judul);
  ok(ritel.kartu >= 3, 'kartu keunggulan halaman RITEL tampil', String(ritel.kartu));
  ok(ritel.gt, 'blok gambar + teks tampil');
  ok(ritel.overflow <= 0, 'halaman RITEL tanpa overflow horizontal', String(ritel.overflow));

  // halaman PAKET menampilkan paket
  await p.goto(BASE + '/halaman/paket', { waitUntil: 'networkidle' });
  ok(await p.locator('.mk-paket').count() > 0, 'halaman PAKET menampilkan kartu paket');
  ok(await p.locator('.mk-paket-cta').first().isVisible(), 'tombol “Pilih Paket” tersedia');

  // form pesan di halaman corporate
  await p.goto(BASE + '/halaman/corporate', { waitUntil: 'networkidle' });
  ok(await p.locator('#form-pesan').count() === 1, 'form pesan ada di halaman corporate');
  await p.fill('input[name="nama"]', 'Budi Corporate');
  await p.fill('input[name="telepon"]', '081277700222');
  await p.fill('textarea[name="pesan"]', 'Butuh 100 Mbps untuk kantor.');
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }),
    p.click('#form-pesan button.btn-primary')]);
  const isiSetelahKirim = await p.evaluate(() => document.body.innerText);
  ok(/Terima kasih/.test(isiSetelahKirim), 'kirim form dari browser berhasil (pesan konfirmasi tampil)');
  await p.close();
  await b.close();

  /* ------------------------------------ 3) admin menyusun halaman (blok) */
  console.log('\n[3] Admin menyusun halaman & blok');
  b = await chromium.launch();
  p = await b.newPage({ viewport: { width: 1440, height: 950 } });
  await masuk(p, 'admin', 'admin123');
  await p.goto(BASE + '/admin/situs/halaman', { waitUntil: 'networkidle' });
  ok(await p.locator('form[action$="/situs/halaman/simpan"]').count() === 1, 'form Buat Halaman Baru tampil');
  const formBuat = 'form[action$="/situs/halaman/simpan"]';
  await p.fill(`${formBuat} input[name="judul"]`, 'Halaman Uji Browser');
  await p.fill(`${formBuat} input[name="slug"]`, 'halaman-uji-browser');
  await p.fill(`${formBuat} input[name="menu_label"]`, 'UJI');
  await p.fill(`${formBuat} textarea[name="ringkasan"]`, 'Ringkasan dari browser.');
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }),
    p.click('form[action$="/situs/halaman/simpan"] button.btn-primary')]);
  ok(/\/admin\/situs\/halaman\/\d+/.test(p.url()), 'halaman baru tersimpan & membuka penyusunnya', p.url());

  const idHalaman = Number((p.url().match(/halaman\/(\d+)/) || [])[1]);
  await p.selectOption('#form-blok select[name="tipe"]', 'kartu');
  await p.fill('#form-blok input[name="judul"]', 'Kartu dari Browser');
  await p.fill('#form-blok textarea[name="isi"]', 'Keterangan kartu dari browser.');
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }),
    p.click('#form-blok button.btn-primary')]);
  ok(new RegExp(`halaman/${idHalaman}`).test(p.url()), 'kembali ke penyusun setelah tambah blok');
  ok(/Kartu dari Browser/.test(await p.evaluate(() => document.body.innerText)), 'blok baru tampil di tabel isi halaman');

  await p.goto(BASE + `/halaman/halaman-uji-browser`, { waitUntil: 'networkidle' });
  ok(/Kartu dari Browser/.test(await p.evaluate(() => document.body.innerText)), 'blok tampil di halaman publik');
  ok(/UJI/.test(await p.evaluate(() => document.querySelector('.mk-nav') ? document.querySelector('.mk-nav').innerText : '')),
    'label menu halaman baru muncul di navigasi website');
  await p.close();
  await b.close();

  /* ----------------------------------------------------------- 4) mobile */
  console.log('\n[4] Mobile 390 — halaman ritel');
  b = await chromium.launch();
  p = await b.newPage({ viewport: { width: 390, height: 844 } });
  await p.goto(BASE + '/halaman/ritel', { waitUntil: 'networkidle' });
  const mob = await p.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    kartu: document.querySelectorAll('.hp-kartu').length,
    burger: getComputedStyle(document.querySelector('[data-mk-burger]')).display !== 'none'
  }));
  ok(mob.overflow <= 0, 'mobile tanpa overflow horizontal', String(mob.overflow));
  ok(mob.kartu >= 3, 'kartu tetap tampil di mobile', String(mob.kartu));
  ok(mob.burger, 'menu burger tersedia di mobile');
  await p.click('[data-mk-burger]');
  await p.waitForTimeout(150);
  ok(/RITEL/.test(await p.evaluate(() => (document.querySelector('[data-mk-mobile]') || {}).innerText || '')),
    'menu halaman tampil di menu mobile');
  await p.close();
  await b.close();

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' - ' + e)); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });

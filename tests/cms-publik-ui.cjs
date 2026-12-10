// Uji tampilan **CMS ringan halaman publik** (`/admin/situs/cms`) di browser:
//   1. Halaman CMS tampil rapi: 7 kartu halaman + isian + tombol simpan/reset.
//   2. Admin mengetik judul baru lalu Simpan → flash sukses + teks benar-benar
//      berubah di halaman publik (dibuka di tab baru setelah tab admin ditutup).
//   3. Tombol “Reset ke bawaan” (dengan konfirmasi) mengembalikan teks bawaan.
//   4. Tidak ada error JavaScript & tidak ada overflow horizontal di mobile.
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7600';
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

const teksDari = async (p, url) => {
  await p.goto(BASE + url, { waitUntil: 'networkidle' });
  return p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
};

(async () => {
  /* ================================================= 1) halaman CMS (admin) */
  console.log('\n[1] Halaman Manajemen Konten (CMS) tampil');
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 950 } });
  const konsol = [];
  p.on('pageerror', (e) => konsol.push(e.message));
  await masuk(p, 'admin', 'admin123');
  await p.goto(BASE + '/admin/situs/cms', { waitUntil: 'networkidle' });

  const info = await p.evaluate(() => ({
    kartu: document.querySelectorAll('[id^="halaman-"]').length,
    simpan: document.querySelectorAll('button[type="submit"].btn-primary').length,
    reset: document.querySelectorAll('button[formaction$="/cms/reset"]').length,
    preview: document.querySelectorAll('a[href$="/cek"], a[href$="/daftar"]').length,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 2
  }));
  ok(info.kartu === 7, 'tujuh kartu halaman publik tampil', String(info.kartu));
  ok(info.simpan >= 7, 'tiap kartu punya tombol Simpan', String(info.simpan));
  ok(info.reset >= 7, 'tiap kartu punya tombol Reset ke bawaan', String(info.reset));
  ok(info.preview >= 2, 'tombol “Buka halaman” tersedia');
  ok(!info.overflow, 'tidak ada overflow horizontal (desktop)');

  /* ====================================== 2) ubah teks lewat browser → publik */
  console.log('\n[2] Ubah teks lewat browser lalu lihat halaman publik');
  await p.fill('#f-cms-cek-judul', 'Cek Tagihan (diubah dari browser)');
  await p.fill('#f-cms-cek-tombol', 'Cari sekarang');
  await Promise.all([
    p.waitForNavigation({ waitUntil: 'networkidle' }),
    p.click('#halaman-cek button.btn-primary[type="submit"]')
  ]);
  const flash = await p.evaluate(() => (document.querySelector('.flash') || {}).innerText || '');
  ok(/disimpan/i.test(flash), 'flash “disimpan” muncul', flash.trim().slice(0, 80));
  const ubah = await p.evaluate(() => ({
    judul: (document.querySelector('#f-cms-cek-judul') || {}).value,
    badge: document.querySelectorAll('#halaman-cek .badge').length
  }));
  ok(ubah.judul === 'Cek Tagihan (diubah dari browser)', 'nilai bertahan setelah simpan', ubah.judul);
  ok(ubah.badge >= 1, 'badge “diubah” tampil di kartu');
  await b.close();

  /* halaman publik dibuka di browser baru (1 tab per instance) */
  const b2 = await chromium.launch();
  const p2 = await b2.newPage({ viewport: { width: 1440, height: 950 } });
  let isi = await teksDari(p2, '/cek');
  ok(isi.includes('Cek Tagihan (diubah dari browser)'), 'judul baru tampil di halaman publik /cek');
  ok(isi.includes('Cari sekarang'), 'label tombol baru tampil di /cek');
  await b2.close();

  /* ================================================= 3) reset ke bawaan */
  console.log('\n[3] Reset ke bawaan lewat browser');
  const b3 = await chromium.launch();
  const p3 = await b3.newPage({ viewport: { width: 1440, height: 950 } });
  p3.on('dialog', (d) => d.accept());
  await masuk(p3, 'admin', 'admin123');
  await p3.goto(BASE + '/admin/situs/cms', { waitUntil: 'networkidle' });
  await Promise.all([
    p3.waitForNavigation({ waitUntil: 'networkidle' }),
    p3.click('#halaman-cek button[formaction$="/cms/reset"]')
  ]);
  const flash2 = await p3.evaluate(() => (document.querySelector('.flash') || {}).innerText || '');
  ok(/bawaan/i.test(flash2), 'flash reset ke bawaan muncul', flash2.trim().slice(0, 80));
  const kosong = await p3.evaluate(() => (document.querySelector('#f-cms-cek-judul') || {}).value);
  ok(kosong === '', 'isian kembali kosong (memakai bawaan)', JSON.stringify(kosong));
  await b3.close();

  const b4 = await chromium.launch();
  const p4 = await b4.newPage();
  isi = await teksDari(p4, '/cek');
  ok(isi.includes('Cek Tagihan & Status Layanan'), 'teks bawaan kembali di halaman publik');
  ok(!isi.includes('diubah dari browser'), 'teks uji tidak tersisa');
  await b4.close();

  /* ========================================================= 4) mobile */
  console.log('\n[4] Mobile 390px');
  const b5 = await chromium.launch();
  const p5 = await b5.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await masuk(p5, 'admin', 'admin123');
  await p5.goto(BASE + '/admin/situs/cms', { waitUntil: 'networkidle' });
  const mob = await p5.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
    inputTampil: !!document.querySelector('#f-cms-cek-judul') &&
      document.querySelector('#f-cms-cek-judul').getBoundingClientRect().width > 100,
    tinggi: document.querySelector('#f-cms-cek-judul').getBoundingClientRect().height,
    upload: document.querySelectorAll('[data-upload-target]').length
  }));
  ok(!mob.overflow, 'tanpa overflow horizontal di mobile');
  ok(mob.inputTampil, 'isian tetap bisa dipakai di mobile');
  ok(mob.upload >= 5, 'tombol unggah gambar tersedia', String(mob.upload));
  await b5.close();

  const b6 = await chromium.launch();
  const p6 = await b6.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await p6.goto(BASE + '/cek', { waitUntil: 'networkidle' });
  const mobPub = await p6.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  ok(!mobPub, 'halaman publik /cek tanpa overflow di mobile');
  await b6.close();

  ok(konsol.length === 0, 'tidak ada error JavaScript di halaman CMS', konsol.join(' | '));

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log(errors.join('\n')); process.exit(1); }
})();

// Uji tampilan (Playwright) **Absensi per akun login**:
//   • teknisi hanya melihat KARTU absennya sendiri (tidak ada nama karyawan lain)
//   • menu sidebar “Data Karyawan / Pengguna / Role / Penggajian / Pengaturan Absensi”
//     tidak muncul untuk teknisi
//   • admin tetap melihat semua karyawan + form Catat Absensi Manual
//   • mobile tanpa overflow
const { chromium } = require('playwright');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7040';
const DATA_DIR = process.env.BC_DATA_DIR;
const { createRequire } = require('node:module');
const Database = createRequire(__filename)('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

async function masuk(p, username, password) {
  await p.goto(BASE + '/login', { waitUntil: 'networkidle' });
  await p.fill('input[name="username"]', username);
  await p.fill('input[name="password"]', password);
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }), p.click('button[type="submit"]')]);
}

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  /* Siapkan dua karyawan (teknisi & NOC) + jadwal hari ini. */
  const { hashPassword } = require('../src/db');
  db.prepare(`INSERT INTO users (nama, username, pass_hash, role, jabatan, aktif, created_at)
    VALUES (?,?,?,?,?,1,?)`).run('Budi Teknisi', 'budi', hashPassword('teknisi123'), 'teknisi', 'Teknisi Lapangan', new Date().toISOString());
  db.prepare(`INSERT INTO users (nama, username, pass_hash, role, jabatan, aktif, created_at)
    VALUES (?,?,?,?,?,1,?)`).run('Sari NOC', 'sari', hashPassword('teknisi123'), 'noc', 'NOC', new Date().toISOString());
  const budi = db.prepare("SELECT * FROM users WHERE username='budi'").get();
  const hari = new Date().toISOString().slice(0, 10);
  const shift = db.prepare('SELECT * FROM shift ORDER BY id LIMIT 1').get();
  if (shift) {
    db.prepare(`INSERT INTO jadwal_kerja (tanggal, user_id, shift_id, created_at) VALUES (?,?,?,?)
      ON CONFLICT(tanggal, user_id) DO UPDATE SET shift_id=excluded.shift_id`).run(hari, budi.id, shift.id, new Date().toISOString());
  }
  db.close();

  /* ------------------------------------------------------------ teknisi */
  console.log('\n[Desktop 1366] — akun teknisi');
  let b = await chromium.launch();
  let p = await b.newPage({ viewport: { width: 1366, height: 900 } });
  const konsol = [];
  p.on('pageerror', (e) => konsol.push(e.message));
  await masuk(p, 'budi', 'teknisi123');
  await p.goto(BASE + '/admin/absensi', { waitUntil: 'networkidle' });

  const info = await p.evaluate(() => ({
    kartu: document.querySelectorAll('.absen-kartu').length,
    user: document.querySelector('.absen-kartu') ? document.querySelector('.absen-kartu').getAttribute('data-user') : '',
    namaKartu: document.querySelector('.absen-kartu') ? document.querySelector('.absen-kartu').getAttribute('data-nama') : '',
    judul: (document.querySelector('.topbar h1, .page-head h1, h1') || {}).textContent || '',
    adaManual: !!document.querySelector('#form-absensi-manual'),
    tombolMasuk: !!document.querySelector('[data-absen-masuk]'),
    menuItems: Array.from(document.querySelectorAll('.nav-link')).map(a => a.textContent.trim()),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  ok(info.kartu === 1, 'hanya 1 kartu absen (akun sendiri)', String(info.kartu));
  ok(String(info.user) === String(budi.id), 'kartu milik akun yang login', info.user);
  ok(/Budi Teknisi/.test(info.namaKartu), 'nama pada kartu = akun login', info.namaKartu);
  ok(/Absensi Saya/.test(info.judul) || /Absensi Saya/.test(await p.title()), 'judul halaman “Absensi Saya”', info.judul);
  ok(info.tombolMasuk, 'tombol Masuk tersedia untuk presensi sendiri');
  ok(!info.adaManual, 'form Catat Absensi Manual tidak ada');
  ok(!info.menuItems.some(t => t === 'Data Karyawan'), 'menu “Data Karyawan” tidak ada di sidebar');
  ok(!info.menuItems.some(t => t === 'Pengguna'), 'menu “Pengguna” tidak ada');
  ok(!info.menuItems.some(t => t === 'Role & Hak Akses'), 'menu “Role & Hak Akses” tidak ada');
  ok(!info.menuItems.some(t => t === 'Penggajian'), 'menu “Penggajian” tidak ada');
  ok(!info.menuItems.some(t => t === 'Pengaturan Absensi'), 'menu “Pengaturan Absensi” tidak ada');
  ok(info.menuItems.some(t => t === 'Absensi'), 'menu “Absensi” tetap ada');
  ok(info.overflow <= 0, 'tanpa overflow horizontal', String(info.overflow));

  // Klik Masuk tanpa GPS → pesan jelas, bukan error JS
  await p.click('[data-absen-masuk]', { force: true }).catch(() => {});
  await p.waitForTimeout(1200);
  ok(konsol.length === 0, 'tidak ada error JavaScript di halaman absensi', konsol.slice(0, 2).join(' | '));

  // Halaman Data Karyawan ditolak
  const r = await p.goto(BASE + '/admin/karyawan', { waitUntil: 'domcontentloaded' });
  ok(r.status() === 403, 'membuka /admin/karyawan ditolak (403)', String(r.status()));
  await p.close();
  await b.close();

  /* -------------------------------------------------------------- admin */
  console.log('\n[Desktop 1366] — akun admin');
  b = await chromium.launch();
  p = await b.newPage({ viewport: { width: 1366, height: 900 } });
  await masuk(p, 'admin', 'admin123');
  await p.goto(BASE + '/admin/absensi', { waitUntil: 'networkidle' });
  const adm = await p.evaluate(() => ({
    kartu: document.querySelectorAll('.absen-kartu').length,
    adaManual: !!document.querySelector('#form-absensi-manual'),
    menu: Array.from(document.querySelectorAll('.nav-link')).map(a => a.textContent.trim())
  }));
  ok(adm.kartu >= 3, 'admin melihat kartu semua karyawan', String(adm.kartu));
  ok(adm.adaManual, 'admin punya form Catat Absensi Manual');
  ok(adm.menu.includes('Data Karyawan') && adm.menu.includes('Pengguna'), 'menu SDM lengkap untuk admin');
  ok(adm.menu.includes('Pengaturan Absensi'), 'menu Pengaturan Absensi tampil untuk admin');
  await p.close();
  await b.close();

  /* ------------------------------------------------------------- mobile */
  console.log('\n[Mobile 390] — akun teknisi');
  b = await chromium.launch();
  p = await b.newPage({ viewport: { width: 390, height: 844 } });
  await masuk(p, 'budi', 'teknisi123');
  await p.goto(BASE + '/admin/absensi', { waitUntil: 'networkidle' });
  const mob = await p.evaluate(() => ({
    kartu: document.querySelectorAll('.absen-kartu').length,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    tombol: !!document.querySelector('[data-absen-masuk]')
  }));
  ok(mob.kartu === 1 && mob.tombol, 'mobile: 1 kartu + tombol Masuk');
  ok(mob.overflow <= 0, 'mobile tanpa overflow horizontal', String(mob.overflow));
  await p.close();
  await b.close();

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' - ' + e)); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });

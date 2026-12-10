// Uji menu SDM → Data Karyawan: input lengkap (identitas, jabatan + job description,
// gaji pokok + tunjangan − potongan), akun aplikasi opsional, dan integrasi ke
// absensi + generate slip gaji (tunjangan ikut dihitung).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5911';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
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
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const angka = (s) => Number(String(s).replace(/[^\d-]/g, '')) || 0;

/** Ambil angka pada sel ber-atribut data-n. */
function sel(html, nama) {
  const m = new RegExp(`data-n="${nama}"[^>]*>([^<]*)<`).exec(html);
  return m ? angka(m[1]) : null;
}

const run = async () => {
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const db = new Database(DATA_DIR + '/billingnet.sqlite');

  console.log('\n== Menu SDM → Data Karyawan ==');
  let r = await c.req('/admin/karyawan');
  ok(r.status === 200, 'halaman Data Karyawan terbuka');
  ok(/Data Karyawan/.test(r.text), 'judul halaman Data Karyawan');
  for (const kol of ['Nama / NIK', 'Jabatan', 'Departemen', 'Status kerja', 'Gaji pokok', 'Tunjangan', 'Potongan', 'Total diterima', 'Akun']) {
    ok(r.text.includes(kol), `kolom "${kol}" ada`);
  }
  ok(/menu|sidebar/.test(r.text), 'dipasang pada layout admin');
  tokNyata: {
    // memastikan menu sidebar memuat Data Karyawan
    ok(/href="\/admin\/karyawan"/.test(r.text), 'menu sidebar Data Karyawan ada');
  }

  console.log('\n== Input karyawan lengkap (jabatan, job desc, gaji & tunjangan) ==');
  r = await c.req('/admin/karyawan/baru');
  let tok = c.csrf(r.text);
  ok(r.status === 200 && /Data Pribadi/.test(r.text), 'form karyawan baru terbuka');
  for (const field of ['name="nama"', 'name="nik"', 'name="jenis_kelamin"', 'name="tempat_lahir"', 'name="tanggal_lahir"',
    'name="pendidikan"', 'name="jabatan"', 'name="departemen"', 'name="status_karyawan"', 'name="tanggal_masuk"',
    'name="deskripsi_kerja"', 'name="gaji_pokok"', 'name="tunjangan_jabatan"', 'name="tunjangan_transport"',
    'name="tunjangan_lain"', 'name="potongan_bpjs"', 'name="potongan_lain"', 'name="bank"', 'name="rekening"',
    'name="npwp"', 'name="punya_akun"', 'name="username"', 'name="role"']) {
    ok(r.text.includes(field), `field ${field.replace('name=', '')} ada`);
  }

  r = await c.post('/admin/karyawan', {
    _csrf: tok, nama: 'Deri Kurniawan', nik: '3204123456780001', jenis_kelamin: 'L', tempat_lahir: 'Cirebon',
    tanggal_lahir: '1996-04-12', pendidikan: 'S1', alamat: 'Jl. Kepegawaian 1', telepon: '081200000123',
    email: 'deri@contoh.id', npwp: '12.345.678.9-012.000', jabatan: 'Teknisi Lapangan', departemen: 'Teknis',
    status_karyawan: 'tetap', tanggal_masuk: '2025-01-06', deskripsi_kerja: 'Pemasangan & perbaikan jaringan FTTH',
    gaji_pokok: '4500000', tunjangan_jabatan: '500000', tunjangan_transport: '400000', tunjangan_lain: '100000',
    potongan_bpjs: '120000', potongan_lain: '30000', bank: 'BCA', rekening: '1234567890',
    catatan_karyawan: 'Karyawan teladan 2025', punya_akun: '1', username: 'deri.teknisi', password: 'deri12345',
    role: 'teknisi', aktif: '1'
  });
  ok(r.status === 302 && /Karyawan Deri Kurniawan ditambahkan/.test(loc(r)), 'karyawan tersimpan', loc(r).slice(0, 160));
  const kary = db.prepare("SELECT * FROM users WHERE username='deri.teknisi'").get();
  ok(!!kary, 'karyawan masuk tabel users');
  ok(kary.jabatan === 'Teknisi Lapangan' && kary.departemen === 'Teknis', 'jabatan & departemen tersimpan', JSON.stringify({ j: kary.jabatan, d: kary.departemen }));
  ok(/Pemasangan & perbaikan/.test(String(kary.deskripsi_kerja)), 'uraian pekerjaan (job description) tersimpan');
  ok(Number(kary.gaji_pokok) === 4500000 && Number(kary.tunjangan_jabatan) === 500000
    && Number(kary.tunjangan_transport) === 400000 && Number(kary.tunjangan_lain) === 100000
    && Number(kary.potongan_bpjs) === 120000 && Number(kary.potongan_lain) === 30000,
  'komponen gaji & tunjangan tersimpan', JSON.stringify({ p: kary.gaji_pokok, tj: kary.tunjangan_jabatan }));
  ok(kary.status_karyawan === 'tetap' && kary.tanggal_masuk === '2025-01-06', 'status kerja & tanggal masuk tersimpan');
  ok(kary.nik === '3204123456780001' && kary.bank === 'BCA' && kary.rekening === '1234567890', 'NIK & rekening tersimpan');
  ok(Number(kary.punya_akun) === 1, 'karyawan diberi akun aplikasi');

  console.log('\n== Daftar karyawan & total diterima ==');
  r = await c.req('/admin/karyawan');
  ok(/Deri Kurniawan/.test(r.text), 'karyawan tampil di daftar');
  ok(/Teknisi Lapangan/.test(r.text) && /Pemasangan &amp; perbaikan/.test(r.text), 'jabatan + job description tampil');
  const totalDiterima = 4500000 + 500000 + 400000 + 100000 - 120000 - 30000;
  ok(/5\.350\.000/.test(r.text), 'total diterima terhitung & terformat rupiah (5.350.000)', String(totalDiterima));

  console.log('\n== Detail karyawan ==');
  r = await c.req(`/admin/karyawan/${kary.id}`);
  ok(r.status === 200 && /Data Kepegawaian/.test(r.text), 'halaman detail karyawan terbuka');
  ok(/Karyawan Tetap/.test(r.text) && /BCA/.test(r.text) && /3204123456780001/.test(r.text), 'detail memuat status kerja, bank & NIK');
  ok(/Uraian pekerjaan/.test(r.text), 'detail memuat uraian pekerjaan');
  ok(/Absensi Terakhir/.test(r.text) && /Slip gaji/.test(r.text), 'detail memuat absensi & slip gaji');

  console.log('\n== Edit karyawan & karyawan tanpa akun login ==');
  r = await c.req(`/admin/karyawan/${kary.id}/edit`);
  tok = c.csrf(r.text);
  ok(/value="Deri Kurniawan"/.test(r.text), 'form edit memuat data karyawan');
  r = await c.post(`/admin/karyawan/${kary.id}`, {
    _csrf: tok, nama: 'Deri Kurniawan', jabatan: 'Koordinator Teknisi', departemen: 'Teknis',
    status_karyawan: 'kontrak', tanggal_masuk: '2025-01-06', deskripsi_kerja: 'Koordinasi tim pemasangan',
    gaji_pokok: '5000000', tunjangan_jabatan: '700000', tunjangan_transport: '400000', tunjangan_lain: '0',
    potongan_bpjs: '120000', potongan_lain: '0', punya_akun: '1', username: 'deri.teknisi', role: 'teknisi', aktif: '1'
  });
  ok(/Data karyawan diperbarui/.test(loc(r)), 'edit karyawan tersimpan', loc(r).slice(0, 140));
  const kary2 = db.prepare('SELECT * FROM users WHERE id=?').get(kary.id);
  ok(kary2.jabatan === 'Koordinator Teknisi' && kary2.status_karyawan === 'kontrak', 'jabatan & status kerja berubah');
  ok(Number(kary2.gaji_pokok) === 5000000, 'gaji pokok diperbarui');

  // karyawan kedua: tanpa akun login
  r = await c.req('/admin/karyawan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/karyawan', {
    _csrf: tok, nama: 'Sari Admin', jabatan: 'Staf Administrasi', departemen: 'Keuangan', status_karyawan: 'harian',
    tanggal_masuk: '2026-02-02', gaji_pokok: '3000000', tunjangan_jabatan: '0', tunjangan_transport: '200000',
    tunjangan_lain: '0', potongan_bpjs: '0', potongan_lain: '0', punya_akun: '0', aktif: '1'
  });
  ok(/Karyawan Sari Admin ditambahkan/.test(loc(r)), 'karyawan tanpa akun tersimpan', loc(r).slice(0, 140));
  const sari = db.prepare("SELECT * FROM users WHERE nama='Sari Admin'").get();
  ok(sari && Number(sari.punya_akun) === 0, 'penanda tanpa akun tersimpan');
  ok(sari && sari.username && sari.username.startsWith('karyawan'), 'username internal dibuat otomatis', sari && sari.username);

  // karyawan tanpa akun tidak bisa login
  const loginSari = await fetch(BASE + '/login', {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: sari.username, password: 'apa-saja' }).toString()
  });
  ok(loginSari.status === 302 && /err=/.test(decodeURIComponent(loginSari.headers.get('location') || '')), 'karyawan tanpa akun tidak bisa login');

  // username wajib bila membuat akun
  r = await c.req('/admin/karyawan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/karyawan', { _csrf: tok, nama: 'Tanpa Username', punya_akun: '1', password: 'abcdef', jabatan: 'Staf', gaji_pokok: '1000000' });
  ok(/Username wajib/.test(r.text), 'username wajib saat memilih punya akun');
  ok(!db.prepare("SELECT id FROM users WHERE nama='Tanpa Username'").get(), 'tidak ada karyawan setengah jadi');

  console.log('\n== Absensi & slip gaji memakai tunjangan ==');
  r = await c.req('/admin/absensi');
  tok = c.csrf(r.text);
  r = await c.post('/admin/absensi', { _csrf: tok, user_id: String(kary.id), tanggal: new Date().toISOString().slice(0, 10), status: 'hadir', masuk: '08:00', keluar: '17:00' });
  ok(r.status === 302, 'absensi karyawan dicatat');

  const periode = new Date().toISOString().slice(0, 7);
  r = await c.req(`/admin/penggajian?periode=${periode}`);
  tok = c.csrf(r.text);
  r = await c.post('/admin/penggajian/generate', { _csrf: tok, periode });
  ok(/slip gaji dibuat/.test(loc(r)), 'generate slip gaji berjalan', loc(r).slice(0, 140));
  const slip = db.prepare('SELECT * FROM penggajian WHERE user_id=? AND periode=?').get(kary.id, periode);
  ok(!!slip, 'slip gaji karyawan terbentuk');
  const harapTotal = 5000000 + 700000 + 400000 - 120000;
  ok(slip && Number(slip.tunjangan) === 1100000, 'tunjangan slip = tunjangan jabatan + transport + lain', String(slip && slip.tunjangan));
  ok(slip && Number(slip.potongan) === 120000, 'potongan slip = BPJS + lain', String(slip && slip.potongan));
  ok(slip && Number(slip.total) === harapTotal, `total slip = ${harapTotal}`, String(slip && slip.total));

  r = await c.req(`/admin/penggajian?periode=${periode}`);
  ok(/5\.980\.000|5.980.000/.test(r.text) || r.text.includes('5.980.000'), 'total slip tampil di halaman penggajian');

  console.log('\n== Karyawan dihapus → data terkait dibersihkan ==');
  r = await c.req('/admin/karyawan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/karyawan/${sari.id}/hapus`, { _csrf: tok });
  ok(/Karyawan Sari Admin dihapus/.test(loc(r)), 'karyawan dihapus', loc(r).slice(0, 140));
  ok(!db.prepare('SELECT id FROM users WHERE id=?').get(sari.id), 'baris users hilang');
  ok(db.prepare('SELECT COUNT(*) AS c FROM penggajian WHERE user_id=?').get(sari.id).c === 0, 'slip gaji karyawan ikut dihapus');

  // admin tidak boleh menghapus dirinya sendiri
  const admin = db.prepare("SELECT id FROM users WHERE username='admin'").get();
  tok = c.csrf((await c.req('/admin/karyawan')).text);
  r = await c.post(`/admin/karyawan/${admin.id}/hapus`, { _csrf: tok });
  ok(/Tidak bisa menghapus akun sendiri/.test(loc(r)), 'admin tidak bisa menghapus dirinya sendiri', loc(r).slice(0, 200));

  console.log('\n== Export data karyawan ==');
  r = await c.req('/admin/karyawan?export=1');
  ok(r.status === 200 && /Total diterima/.test(r.text.split('\n')[0]), 'export CSV data karyawan', `status=${r.status} awal=${JSON.stringify(r.text.slice(0, 80))}`);
  ok(/Deri Kurniawan/.test(r.text), 'CSV memuat karyawan', r.text.slice(0, 200));
  ok(/5980000/.test(r.text.replace(/\./g, '')), 'CSV memuat total diterima karyawan (5.980.000)', r.text.slice(0, 300));

  console.log('\n== Filter & rekap ==');
  r = await c.req('/admin/karyawan?status=kontrak');
  ok(/Deri Kurniawan/.test(r.text), 'filter status karyawan kontrak', r.text.slice(0, 0) + `bytes=${r.text.length}`);
  ok(!/Sari Admin/.test(r.text), 'karyawan harian tidak ikut filter kontrak');
  r = await c.req('/admin/karyawan?q=Koordinator');
  ok(/Deri Kurniawan/.test(r.text), 'pencarian berdasarkan jabatan', `bytes=${r.text.length}`);

  db.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error(e); process.exit(1); });

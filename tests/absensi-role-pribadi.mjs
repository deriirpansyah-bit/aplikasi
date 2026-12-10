// Uji **Absensi per akun login** + pembatasan role (teknisi tidak melihat data
// karyawan lain):
//
//   1. Halaman Absensi menampilkan HANYA kartu & riwayat AKUN yang login
//      untuk role yang cuma punya izin “Absensi Saya” (sdm.absensi).
//   2. Jadwal kerja / cuti-izin / laporan / dashboard ikut terbatas (baris sendiri,
//      pengajuan sendiri, angka sendiri) — tidak ada nama karyawan lain.
//   3. Aksi pengelola (catat absensi manual, susun jadwal, setujui izin, tambah
//      hari libur, pengaturan absensi) ditolak untuk role tersebut.
//   4. Data Karyawan (`/admin/karyawan` & karyawan lain) ditolak; profil sendiri
//      tetap bisa dibuka.
//   5. API absen hanya boleh untuk akun sendiri.
//   6. Admin / role dengan “Absensi Semua Karyawan” tetap melihat semua.
//   7. Halaman Role & Hak Akses menampilkan kedua izin baru.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7010';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (r) => { try { return decodeURIComponent(String(r.loc || '')); } catch (e) { return String(r.loc || ''); } };
const teks = (h) => String(h || '').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) }
    });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(d).toString()
  });
  const postJson = (p, d, tok) => req(p, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': tok },
    body: JSON.stringify(d)
  });
  return { req, post, postJson, csrf };
}

const run = async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const admin = client();

  /* ---------------------------------------------------------- login admin */
  let r = await admin.req('/login');
  let tok = admin.csrf(r.text);
  r = await admin.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');

  /* ------------------------------------------- siapkan 2 karyawan teknisi */
  r = await admin.req('/admin/pengguna/baru');
  tok = admin.csrf(r.text);
  ok(r.status === 200, 'halaman tambah pengguna 200');
  r = await admin.post('/admin/pengguna', {
    _csrf: tok, nama: 'Budi Teknisi', username: 'budi', password: 'teknisi123',
    role: 'teknisi', telepon: '081300000001', jabatan: 'Teknisi Lapangan', aktif: '1'
  });
  ok(r.status === 302, 'pengguna teknisi dibuat', loc(r).slice(0, 80));
  r = await admin.post('/admin/pengguna', {
    _csrf: tok, nama: 'Sari NOC', username: 'sari', password: 'teknisi123',
    role: 'noc', telepon: '081300000002', jabatan: 'NOC', aktif: '1'
  });
  ok(r.status === 302, 'pengguna NOC dibuat');

  const budi = db.prepare("SELECT * FROM users WHERE username='budi'").get();
  const sari = db.prepare("SELECT * FROM users WHERE username='sari'").get();
  const adm = db.prepare("SELECT * FROM users WHERE username='admin'").get();
  ok(!!budi && !!sari, 'dua akun karyawan tersimpan');

  /* Jadwal + absensi hari ini untuk KETIGA akun (supaya pembatasan terlihat) */
  const hari = new Date().toISOString().slice(0, 10);
  const shift = db.prepare('SELECT * FROM shift ORDER BY id LIMIT 1').get();
  ok(!!shift, 'shift bawaan tersedia', shift && shift.nama);
  for (const u of [adm, budi, sari]) {
    db.prepare(`INSERT INTO jadwal_kerja (tanggal, user_id, shift_id, created_at) VALUES (?,?,?,?)
      ON CONFLICT(tanggal, user_id) DO UPDATE SET shift_id=excluded.shift_id`).run(hari, u.id, shift.id, new Date().toISOString());
    db.prepare(`INSERT INTO absensi (user_id, tanggal, masuk, keluar, status, catatan, shift_id, telat_menit, keterangan, sumber)
      VALUES (?,?,?,?,?,?,?,?,?, 'manual')
      ON CONFLICT(user_id, tanggal) DO UPDATE SET masuk=excluded.masuk, keluar=excluded.keluar, status=excluded.status`).run(
      u.id, hari, '08:00', '17:00', 'hadir', '', shift.id, 0, 'uji');
  }
  /* Pengajuan izin milik admin (karyawan lain) & milik Budi */
  db.prepare(`INSERT INTO absensi_izin (user_id, jenis, tanggal_mulai, tanggal_selesai, alasan, status, oleh, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(adm.id, 'cuti', hari, hari, 'Cuti admin rahasia', 'disetujui', 'admin', new Date().toISOString());
  db.prepare(`INSERT INTO absensi_izin (user_id, jenis, tanggal_mulai, tanggal_selesai, alasan, status, oleh, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(budi.id, 'izin', hari, hari, 'Izin pribadi budi', 'menunggu', 'budi', new Date().toISOString());

  /* --------------------------------------------- role default teknisi & noc */
  const authMod = require('../src/auth');
  const grBudi = authMod.granularOf('teknisi');
  const grNoc = authMod.granularOf('noc');
  ok(grBudi.includes('sdm.absensi'), 'role teknisi bawaan punya izin “Absensi Saya”', grBudi.filter(k => k.startsWith('sdm.')).join(','));
  ok(!grBudi.includes('sdm.absensi-semua'), 'role teknisi TIDAK punya “Absensi Semua Karyawan”');
  ok(!grBudi.includes('sdm.karyawan'), 'role teknisi TIDAK punya izin Data Karyawan');
  ok(grNoc.includes('sdm.absensi') && !grNoc.includes('sdm.karyawan'), 'role NOC hanya “Absensi Saya”');

  /* =========================================== 1) halaman Absensi (teknisi) */
  console.log('\n[1] Halaman Absensi milik akun yang login');
  const budiC = client();
  r = await budiC.req('/login');
  tok = budiC.csrf(r.text);
  r = await budiC.post('/login', { _csrf: tok, username: 'budi', password: 'teknisi123' });
  ok(r.status === 302, 'login teknisi berhasil', loc(r).slice(0, 80));

  r = await budiC.req('/admin/absensi');
  ok(r.status === 200, 'teknisi bisa membuka halaman Absensi', String(r.status));
  const kartuUser = [...r.text.matchAll(/class="absen-kartu" data-user="(\d+)"/g)].map(m => Number(m[1]));
  ok(kartuUser.length === 1 && kartuUser[0] === budi.id, 'kartu absen hanya milik akun sendiri', JSON.stringify(kartuUser));
  ok(/Absensi Saya/.test(teks(r.text)), 'judul halaman “Absensi Saya”');
  ok(/hanya data akun Anda sendiri|absensi akun Anda sendiri/i.test(teks(r.text)) || /data-akun-sendiri/.test(r.text)
    || /menampilkan absensi akun Anda sendiri/i.test(teks(r.text)), 'ada keterangan “hanya data saya”');
  ok(!/Sari NOC/.test(r.text), 'nama karyawan lain (Sari) tidak tampil di halaman absensi');
  ok(!/data-user="' + adm.id + '"/.test(r.text), 'kartu admin tidak tampil');
  ok(/data-absen-pribadi="1"/.test(r.text), 'halaman ditandai mode pribadi');
  ok(!/Catat Absensi Manual/.test(r.text), 'form Catat Absensi Manual tidak tersedia untuk teknisi');
  ok(/Profil saya/.test(teks(r.text)), 'tautan “Profil saya” tersedia');
  ok(/Absensi saya/.test(teks(r.text)), 'tabel absensi hari itu diberi judul “Absensi saya”');
  // menu sidebar
  ok(!/Data Karyawan<\/span>/.test(r.text), 'menu “Data Karyawan” tidak muncul di sidebar teknisi');
  ok(!/Pengaturan Absensi<\/span>/.test(r.text), 'menu “Pengaturan Absensi” tidak muncul');
  ok(/Absensi<\/span>/.test(r.text), 'menu “Absensi” tetap muncul');

  /* API absen hanya akun sendiri */
  tok = budiC.csrf(r.text);
  let api = await budiC.postJson('/admin/absensi/api/absen', {
    jenis: 'masuk', userId: sari.id, tanggal: hari, lokasi: '-6.2,106.8', foto: ''
  }, tok);
  ok(api.status === 403 || api.status === 400, 'teknisi tidak bisa absen untuk karyawan lain', String(api.status));
  const body = JSON.parse(api.text || '{}');
  ok(body.ok === false && /sendiri/i.test(body.message || ''), 'pesan menolak “absen orang lain” jelas', body.message);
  const sariAbsen = db.prepare('SELECT masuk FROM absensi WHERE user_id=? AND tanggal=?').get(sari.id, hari);
  ok(sariAbsen && sariAbsen.masuk === '08:00', 'data absensi karyawan lain tidak berubah');

  /* POST absensi manual ditolak */
  r = await budiC.post('/admin/absensi', {
    _csrf: tok, user_id: String(sari.id), tanggal: hari, status: 'hadir', masuk: '09:00', keluar: '18:00'
  });
  ok(r.status === 403 || /err=/.test(r.loc), 'catat absensi manual ditolak untuk teknisi',
    `${r.status} ${loc(r).slice(0, 80)}`);
  const sariCek = db.prepare('SELECT masuk FROM absensi WHERE user_id=? AND tanggal=?').get(sari.id, hari);
  ok(sariCek && sariCek.masuk === '08:00', 'absensi karyawan lain tidak diubah oleh percobaan teknisi');

  /* ==================================================== 2) Jadwal Kerja */
  console.log('\n[2] Jadwal kerja — hanya shift sendiri, tidak bisa menyimpan');
  r = await budiC.req('/admin/absensi/jadwal');
  ok(r.status === 200, 'halaman Jadwal Kerja bisa dibuka teknisi', String(r.status));
  ok(new RegExp(`<td><strong>Budi Teknisi</strong>`).test(r.text), 'baris jadwal Budi tampil');
  ok(!/Sari NOC/.test(r.text), 'baris jadwal karyawan lain tidak tampil');
  ok(!new RegExp(`name="shift_${sari.id}"`).test(r.text), 'dropdown shift karyawan lain tidak dirender');
  ok(!/Simpan jadwal/.test(teks(r.text)), 'tombol simpan jadwal tidak tersedia');
  ok(!/Kirim jadwal/.test(teks(r.text)), 'tombol kirim jadwal WA tidak tersedia');
  tok = budiC.csrf(r.text);
  r = await budiC.post('/admin/absensi/jadwal', { _csrf: tok, tanggal: hari, [`shift_${budi.id}`]: String(shift.id) });
  ok(r.status === 403 || /err=/.test(r.loc), 'teknisi tidak bisa menyimpan jadwal');

  /* ============================================= 3) Cuti / Izin / Lembur */
  console.log('\n[3] Cuti / Izin / Lembur — pengajuan sendiri saja');
  r = await budiC.req('/admin/absensi/izin');
  ok(r.status === 200, 'halaman Cuti/Izin bisa dibuka teknisi', String(r.status));
  ok(/Izin pribadi budi/.test(r.text), 'pengajuan milik sendiri tampil');
  ok(!/Cuti admin rahasia/.test(r.text), 'pengajuan karyawan lain tidak tampil');
  ok(!new RegExp(`name="user_id"[^>]*>[\\s\\S]{0,400}?Sari NOC`).test(r.text), 'pilihan karyawan lain tidak ada di form');
  /* Form pengajuan (bukan filter toolbar) tidak boleh punya pilihan status
     “disetujui” — pengajuan dari akun sendiri selalu berstatus menunggu. */
  const formIzin = (r.text.split('Ajukan Cuti / Izin / Lembur')[1] || '').split('</form>')[0];
  ok(formIzin.includes('Menunggu persetujuan admin') && !/name="status"/.test(formIzin) && !/value="disetujui"/.test(formIzin),
    'status pengajuan dikunci “menunggu persetujuan admin” (tidak bisa memilih disetujui)');
  tok = budiC.csrf(r.text);
  r = await budiC.post('/admin/absensi/izin', {
    _csrf: tok, user_id: String(budi.id), jenis: 'izin', tanggal_mulai: hari, tanggal_selesai: hari,
    alasan: 'Keperluan keluarga', status: 'disetujui'
  });
  const izinBaru = db.prepare('SELECT * FROM absensi_izin WHERE user_id=? AND alasan=?').get(budi.id, 'Keperluan keluarga');
  ok(!!izinBaru && izinBaru.status === 'menunggu', 'pengajuan sendiri selalu berstatus “menunggu” (tidak bisa menyetujui sendiri)',
    izinBaru && izinBaru.status);
  // menyetujui pengajuan (milik sendiri maupun orang lain) ditolak
  r = await budiC.post(`/admin/absensi/izin/${izinBaru.id}/status`, { _csrf: tok, status: 'disetujui' });
  ok(r.status === 403 || /err=/.test(r.loc), 'teknisi tidak bisa menyetujui pengajuan', String(r.status));
  const izinCek = db.prepare('SELECT status FROM absensi_izin WHERE id=?').get(izinBaru.id);
  ok(izinCek.status === 'menunggu', 'status pengajuan tidak berubah');
  r = await budiC.post(`/admin/absensi/izin/${izinBaru.id}/hapus`, { _csrf: tok });
  ok(r.status === 403 || /err=/.test(r.loc), 'teknisi tidak bisa menghapus pengajuan', String(r.status));
  ok(!!db.prepare('SELECT id FROM absensi_izin WHERE id=?').get(izinBaru.id), 'pengajuan tetap ada (tidak terhapus)');

  /* ========================================================= 4) Laporan */
  console.log('\n[4] Laporan & dashboard dibatasi ke akun sendiri');
  r = await budiC.req('/admin/absensi/laporan');
  ok(r.status === 200, 'laporan absensi bisa dibuka teknisi', String(r.status));
  ok(/Laporan Kehadiran Saya/.test(teks(r.text)), 'judul “Laporan Kehadiran Saya”');
  ok(/Budi Teknisi/.test(r.text), 'baris rekap Budi tampil');
  ok(!/Sari NOC/.test(r.text), 'rekap karyawan lain tidak tampil di laporan');
  const csvLap = await budiC.req('/admin/absensi/laporan?export=1');
  ok(/Budi Teknisi/.test(csvLap.text), 'export CSV memuat baris sendiri');
  ok(!/Sari NOC/.test(csvLap.text), 'export CSV tidak memuat karyawan lain');

  r = await budiC.req('/admin/absensi/dashboard');
  ok(r.status === 200, 'dashboard kehadiran bisa dibuka teknisi', String(r.status));
  ok(!/Sari NOC/.test(r.text), 'nama karyawan lain tidak ada di dashboard teknisi');
  ok(/Dashboard Kehadiran Saya/.test(teks(r.text)), 'judul dashboard “Saya”');

  /* ====================================== 5) Hari libur & pengaturan absensi */
  console.log('\n[5] Hari libur (baca saja) & pengaturan (ditolak)');
  r = await budiC.req('/admin/absensi/libur');
  ok(r.status === 200, 'daftar hari libur bisa dilihat', String(r.status));
  ok(!/Tambah Hari Libur/.test(teks(r.text)), 'form tambah hari libur disembunyikan');
  tok = budiC.csrf(r.text);
  r = await budiC.post('/admin/absensi/libur', { _csrf: tok, tanggal: hari, nama: 'Libur Uji', jenis: 'nasional' });
  ok(r.status === 403 || /err=/.test(r.loc), 'teknisi tidak bisa menambah hari libur', String(r.status));
  ok(!db.prepare("SELECT id FROM hari_libur WHERE nama='Libur Uji'").get(), 'hari libur tidak tersimpan');

  r = await budiC.req('/admin/absensi/pengaturan');
  ok(r.status === 403, 'halaman Pengaturan Absensi ditolak (403)', String(r.status));

  /* ================================================ 6) Data Karyawan */
  console.log('\n[6] Data Karyawan tertutup, profil sendiri terbuka');
  r = await budiC.req('/admin/karyawan');
  ok(r.status === 403, 'daftar Data Karyawan ditolak untuk teknisi', String(r.status));
  r = await budiC.req(`/admin/karyawan/${sari.id}`);
  ok(r.status === 403 || /err=/.test(r.loc), 'detail karyawan LAIN ditolak', `${r.status} ${loc(r).slice(0, 60)}`);
  ok(!new RegExp(`Sari NOC`).test(r.text), 'data Sari tidak bocor pada penolakan');
  r = await budiC.req(`/admin/karyawan/${budi.id}`);
  ok(r.status === 200, 'profil sendiri bisa dibuka', String(r.status));
  ok(/Budi Teknisi/.test(r.text), 'profil sendiri memuat nama sendiri');
  r = await budiC.req(`/admin/karyawan/${budi.id}/edit`);
  ok(r.status === 403, 'edit profil sendiri tetap butuh izin Data Karyawan', String(r.status));
  r = await budiC.req('/admin/penggajian');
  ok(r.status === 403, 'menu Penggajian ditolak', String(r.status));
  r = await budiC.req('/admin/pengguna');
  ok(r.status === 403, 'menu Pengguna ditolak', String(r.status));
  r = await budiC.req('/admin/pengguna/role');
  ok(r.status === 403, 'halaman Role & Hak Akses ditolak', String(r.status));

  /* ============================== 7) admin tetap melihat SEMUA karyawan */
  console.log('\n[7] Admin / “Absensi Semua Karyawan” tetap melihat semua');
  r = await admin.req('/admin/absensi');
  ok(r.status === 200, 'admin membuka halaman Absensi', String(r.status));
  const semuaKartu = [...r.text.matchAll(/class="absen-kartu" data-user="(\d+)"/g)].map(m => Number(m[1]));
  ok(semuaKartu.includes(budi.id) && semuaKartu.includes(sari.id) && semuaKartu.includes(adm.id),
    'admin melihat kartu semua karyawan', `${semuaKartu.length} kartu`);
  ok(/Catat Absensi Manual/.test(r.text), 'admin punya form Catat Absensi Manual');
  ok(/data-absen-pribadi="0"/.test(r.text), 'halaman admin bukan mode pribadi');
  r = await admin.req('/admin/karyawan');
  ok(r.status === 200, 'admin tetap bisa membuka Data Karyawan');
  r = await admin.req('/admin/absensi/pengaturan');
  ok(r.status === 200, 'admin bisa membuka Pengaturan Absensi');

  /* ========================= 8) Role & Hak Akses: dua izin baru terlihat */
  console.log('\n[8] Halaman Role menampilkan izin absensi baru');
  r = await admin.req('/admin/pengguna/role/teknisi');
  ok(r.status === 200, 'editor izin role teknisi 200', String(r.status));
  ok(r.text.includes('sdm.absensi'), 'izin “Absensi Saya” (sdm.absensi) ada di editor role');
  ok(r.text.includes('sdm.absensi-semua'), 'izin “Absensi Semua Karyawan” (sdm.absensi-semua) ada di editor role');
  ok(/Absensi Saya/.test(teks(r.text)) && /Absensi Semua Karyawan/.test(teks(r.text)), 'label kedua izin tampil');

  /* Cabut izin absensi teknisi lewat halaman Role → halaman absensi ditolak */
  let editor = await admin.req('/admin/pengguna/role/teknisi');
  const tokRole = admin.csrf(editor.text);
  const izinDicentang = [...editor.text.matchAll(/<input[^>]*name="izin"[^>]*>/g)]
    .filter(m => /\bchecked\b/.test(m[0]))
    .map(m => (/value="([^"]+)"/.exec(m[0]) || [])[1])
    .filter(k => k && k !== 'sdm.absensi');
  const bodyRole = new URLSearchParams();
  bodyRole.set('_csrf', tokRole);
  for (const k of izinDicentang) bodyRole.append('izin', k);
  r = await admin.req('/admin/pengguna/role/teknisi', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: bodyRole.toString()
  });
  ok(r.status === 302, 'simpan role teknisi tanpa izin absensi', loc(r).slice(0, 80));
  const budi2 = client();
  let rr = await budi2.req('/login');
  rr = await budi2.post('/login', { _csrf: budi2.csrf(rr.text), username: 'budi', password: 'teknisi123' });
  rr = await budi2.req('/admin/absensi');
  ok(rr.status === 403, 'setelah izin dicabut, halaman Absensi ditolak (mengikuti setelan role)', String(rr.status));

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' - ' + e)); process.exitCode = 1; }
  db.close();
};

run().catch((e) => { console.error(e); process.exit(1); });

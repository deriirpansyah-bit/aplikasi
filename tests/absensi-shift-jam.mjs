// Uji perbaikan error **/admin/absensi**:
//   “Cannot read properties of null (reading 'jamPulang')”
//
// Penyebab nyata: shift tersimpan dengan jam berformat **titik** (“09.00”,
// “21.00”). Parser lama hanya menerima `HH:MM` → `hitungShift()` mengembalikan
// `null` → halaman Absensi mengakses `hitung.jamPulang` tanpa guard → 500.
//
// Yang diuji di sini:
//   1. `menitDariJam`/`normalJam` menerima 09.00 / 9.00 / 0800 / 8 / 8:0 / 21,30.
//   2. Halaman `/admin/absensi` tetap 200 (tanpa crash) untuk shift berformat
//      titik, dan kartunya benar-benar valid (batas pulang 21:00).
//   3. Shift yang jamnya benar-benar rusak (“abc”) → halaman tetap 200 dengan
//      pesan “belum valid”, tombol Masuk/Pulang dinonaktifkan; absen lewat API
//      dijawab pesan jelas (bukan 500).
//   4. `perbaikiJamShift()` merapikan data lama ke HH:MM (idempoten).
//   5. Master Data → Shift Kerja menormalkan “09.00” → “09:00” saat disimpan
//      dan MENOLAK nilai tak terbaca dengan pesan jelas.
//   6. Absen masuk & pulang berfungsi untuk shift yang tadinya bermasalah.
//   7. Halaman absensi lain (dashboard, jadwal, laporan, pengaturan) tetap 200.
//
//   BC_DATA_DIR=…/.as TEST_BASE=http://127.0.0.1:5861 TZ=Asia/Jakarta \
//     node tests/absensi-shift-jam.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5861';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(p, opts = {}) {
    const res = await fetch(BASE + p, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  const json = (p, d, extra = {}) => req(p, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(extra.headers || {}) }, body: JSON.stringify(d)
  });
  return { req, post, json, csrf };
}

const hariIniWIB = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());

(async () => {
  process.env.BC_DATA_DIR = DATA_DIR;
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const absensi = require('../src/lib/absensi.js');
  const dbm = require('../src/db.js');
  const c = client();

  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));

  /* ================================ 1) parser jam menerima format “titik” */
  console.log('\n== 1) Parser jam menerima format yang diketik admin ==');
  const kasus = [
    ['08:00', 480], ['09.00', 540], ['9.00', 540], ['0800', 480], ['8', 480],
    ['8:0', 480], ['21,30', 1290], ['21.30', 1290], ['00:00', 0], ['23:59', 1439]
  ];
  for (const [teks, menit] of kasus) {
    ok(absensi.menitDariJam(teks) === menit, `menitDariJam("${teks}") = ${menit}`, String(absensi.menitDariJam(teks)));
  }
  for (const salah of ['', 'abc', '25:00', '08:75', null, undefined, '--']) {
    ok(absensi.menitDariJam(salah) === null, `menitDariJam(${JSON.stringify(salah)}) = null`, String(absensi.menitDariJam(salah)));
  }
  ok(absensi.normalJam('09.00') === '09:00', 'normalJam("09.00") = "09:00"', absensi.normalJam('09.00'));
  ok(absensi.normalJam('8') === '08:00', 'normalJam("8") = "08:00"', absensi.normalJam('8'));
  ok(absensi.normalJam('abc') === '', 'normalJam("abc") = "" (tidak sah)', absensi.normalJam('abc'));

  /* ==================================================== 2) data & jadwal */
  console.log('\n== 2) Siapkan shift bermasalah seperti kasus nyata ==');
  const nowIso = new Date().toISOString();
  const hariIni = hariIniWIB();
  const karyawan = db.prepare("SELECT id, nama FROM users WHERE role <> 'pelanggan' AND aktif = 1 ORDER BY id LIMIT 1").get();
  ok(!!karyawan, 'karyawan uji tersedia', karyawan && karyawan.nama);

  db.prepare("DELETE FROM jadwal_kerja WHERE tanggal = ?").run(hariIni);
  db.prepare("DELETE FROM absensi WHERE tanggal = ?").run(hariIni);
  /* Shift barunya sengaja “09.00”/“21.00” (titik) — persis data live yang bikin error. */
  db.prepare("DELETE FROM shift WHERE kode = 'adm-pagi'").run();
  const shiftId = db.prepare(`INSERT INTO shift (kode, nama, jam_masuk, jam_pulang, lintas_hari, toleransi_menit, warna, urutan, aktif)
    VALUES ('adm-pagi','admin pagi','09.00','21.00',1,10,'amber',90,1)`).run().lastInsertRowid;
  db.prepare('INSERT INTO jadwal_kerja (tanggal, user_id, shift_id, created_at) VALUES (?,?,?,?)')
    .run(hariIni, karyawan.id, shiftId, nowIso);
  const shiftDb = db.prepare('SELECT * FROM shift WHERE id = ?').get(shiftId);
  ok(shiftDb.jam_masuk === '09.00' && shiftDb.jam_pulang === '21.00', 'shift tersimpan dengan format titik',
    `${shiftDb.jam_masuk}/${shiftDb.jam_pulang}`);

  /* ==================== 3) halaman Absensi TIDAK error (dulu 500) ====== */
  console.log('\n== 3) Halaman /admin/absensi tidak error lagi ==');
  r = await c.req('/admin/absensi');
  /* Token CSRF sesi BERUBAH setelah login — ambil ulang dari halaman ini
     (dipakai untuk absen lewat API di bawah). */
  tok = c.csrf(r.text) || (/data-absen-csrf="([^"]+)"/.exec(r.text) || [])[1] || tok;
  ok(r.status === 200, 'halaman Absensi 200 (bukan 500)', String(r.status));
  ok(!/jamPulang/.test(r.text), 'tidak ada pesan “Cannot read properties of null (reading \'jamPulang\')”');
  ok(!/Terjadi kesalahan/.test(r.text), 'tidak menampilkan halaman “Terjadi kesalahan”');
  ok(/data-shift-valid="1"/.test(r.text), 'kartu karyawan bertanda shift VALID (format titik dibaca benar)');
  const batas = (/data-batas-pulang="([^"]+)"/.exec(r.text) || [])[1] || '';
  ok(batas === '21:00', 'batas pulang terbaca 21:00 dari “21.00”', batas);
  ok(/admin pagi/.test(r.text), 'nama shift tampil di halaman');

  /* ==================== 4) absen masuk & pulang benar-benar bekerja ==== */
  console.log('\n== 4) Absen masuk & pulang pada shift format titik ==');
  /* Endpoint menerima JSON → token CSRF WAJIB di header `X-CSRF-Token`
     (sama seperti `public/js/absensi.js`). */
  const csrfHeader = { headers: { 'X-CSRF-Token': tok } };
  const masuk = await c.json('/admin/absensi/api/absen', {
    userId: karyawan.id, jenis: 'masuk', tanggal: hariIni,
    lokasi: '-6.9175,107.6191', foto: 'https://cdn.contoh/absen-uji.jpg'
  }, csrfHeader);
  let mj = {};
  try { mj = JSON.parse(masuk.text); } catch (e) { mj = {}; }
  ok(masuk.status === 200 && mj.ok, 'absen MASUK diterima (tidak crash)',
    `HTTP ${masuk.status} · ${masuk.text.slice(0, 160)}`);
  ok(/09:00/.test(String(mj.message || '')) && /21:00/.test(String(mj.message || '')),
    'pesan absen menyebut shift 09:00–21:00 (dinormalkan)', String(mj.message || '').slice(0, 110));
  const baris = db.prepare('SELECT * FROM absensi WHERE user_id = ? AND tanggal = ?').get(karyawan.id, hariIni);
  ok(!!baris && !!baris.masuk, 'absensi masuk tersimpan', baris && baris.masuk);

  /* Pulang ditolak karena shift 09:00–21:00 belum selesai (perilaku benar). */
  const pulang = await c.json('/admin/absensi/api/absen', {
    userId: karyawan.id, jenis: 'pulang', tanggal: hariIni,
    lokasi: '-6.9175,107.6191', foto: 'https://cdn.contoh/absen-uji2.jpg'
  }, csrfHeader);
  let pj = {};
  try { pj = JSON.parse(pulang.text); } catch (e) { pj = {}; }
  ok([200, 400].includes(pulang.status) && pj.ok === false
    && /belum selesai|lebih awal|21:00/i.test(String(pj.message || '')),
    'absen pulang ditolak dengan alasan jelas (bukan error server)', `HTTP ${pulang.status} · ${String(pj.message || '').slice(0, 120)}`);

  /* ============ 5) shift benar-benar rusak → halaman tetap 200 + pesan === */
  console.log('\n== 5) Shift dengan jam tak terbaca (“abc”) tidak mematikan halaman ==');
  db.prepare("UPDATE shift SET jam_masuk = 'abc', jam_pulang = '' WHERE id = ?").run(shiftId);
  db.prepare('DELETE FROM absensi WHERE user_id = ? AND tanggal = ?').run(karyawan.id, hariIni);
  r = await c.req('/admin/absensi');
  ok(r.status === 200, 'halaman tetap 200 walau jam shift rusak', String(r.status));
  ok(!/jamPulang/.test(r.text), 'tidak ada error jamPulang');
  ok(/data-shift-valid="0"/.test(r.text), 'kartu ditandai shift TIDAK valid');
  ok(/belum valid/i.test(r.text), 'pesan “jam shift belum valid” ditampilkan (bisa ditindaklanjuti)');
  const tombolMati = /data-absen-masuk="\d+"\s+disabled/.test(r.text);
  ok(tombolMati, 'tombol Masuk dinonaktifkan untuk shift tidak valid');
  const absenRusak = await c.json('/admin/absensi/api/absen', {
    userId: karyawan.id, jenis: 'masuk', tanggal: hariIni,
    lokasi: '-6.9175,107.6191', foto: 'https://cdn.contoh/absen-x.jpg'
  }, csrfHeader);
  let rj = {};
  try { rj = JSON.parse(absenRusak.text); } catch (e) { rj = {}; }
  ok([200, 400].includes(absenRusak.status) && rj.ok === false && /valid|Shift Kerja/i.test(String(rj.message || '')),
    'absen lewat API dijawab pesan jelas, bukan error server',
    `HTTP ${absenRusak.status} · ${String(rj.message || '').slice(0, 130)}`);

  /* ================= 6) perbaikiJamShift merapikan data lama ============ */
  console.log('\n== 6) perbaikiJamShift() merapikan jam lama ke HH:MM ==');
  db.prepare("UPDATE shift SET jam_masuk = '09.00', jam_pulang = '21.00' WHERE id = ?").run(shiftId);
  const perbaikan = dbm.perbaikiJamShift();
  const sudah = db.prepare('SELECT jam_masuk, jam_pulang FROM shift WHERE id = ?').get(shiftId);
  ok(perbaikan.diubah >= 1, 'ada shift yang dirapikan', JSON.stringify(perbaikan));
  ok(sudah.jam_masuk === '09:00' && sudah.jam_pulang === '21:00', 'jam shift menjadi 09:00 / 21:00',
    `${sudah.jam_masuk}/${sudah.jam_pulang}`);
  const ulang = dbm.perbaikiJamShift();
  ok(ulang.diubah === 0, 'idempoten: dijalankan lagi tidak mengubah apa pun', JSON.stringify(ulang));
  /* Shift bawaan (08:00/18:00) tidak berubah. */
  const pagi = db.prepare("SELECT jam_masuk, jam_pulang FROM shift WHERE kode = 'pagi'").get();
  ok(!pagi || (pagi.jam_masuk === '08:00' && pagi.jam_pulang === '18:00'),
    'shift bawaan tidak terpengaruh', pagi && `${pagi.jam_masuk}/${pagi.jam_pulang}`);

  /* ================= 7) Master Data menormalkan & menolak ============== */
  console.log('\n== 7) Master Data → Shift Kerja: normalisasi & validasi ==');
  r = await c.req('/admin/master?tabel=shift');
  tok = c.csrf(r.text);
  ok(r.status === 200, 'tab Shift Kerja terbuka', String(r.status));
  ok(/name="jam_masuk"[^>]*type="time"/.test(r.text), 'input jam masuk kini type="time"');

  r = await c.post('/admin/master/shift', {
    _csrf: tok, kode: 'uji-titik', nama: 'Uji Titik', jam_masuk: '09.00', jam_pulang: '21.00',
    lintas_hari: '1', toleransi_menit: '10', warna: 'amber', urutan: '95', aktif: '1'
  });
  ok(r.status === 302, 'simpan shift dijawab redirect', String(r.status));
  const baru = db.prepare("SELECT * FROM shift WHERE kode = 'uji-titik'").get();
  ok(!!baru, 'shift baru tersimpan');
  ok(baru && baru.jam_masuk === '09:00' && baru.jam_pulang === '21:00',
    'jam “09.00/21.00” dinormalkan menjadi “09:00/21:00” saat disimpan',
    baru && `${baru.jam_masuk}/${baru.jam_pulang}`);

  r = await c.post('/admin/master/shift', {
    _csrf: tok, kode: 'uji-rusak', nama: 'Uji Rusak', jam_masuk: 'pagi', jam_pulang: '21:00',
    aktif: '1', urutan: '96'
  });
  ok(/err=/.test(r.loc) && /tidak dikenali/i.test(loc(r)), 'jam tak terbaca DITOLAK dengan pesan jelas',
    loc(r).slice(0, 140));
  ok(!db.prepare("SELECT id FROM shift WHERE kode = 'uji-rusak'").get(), 'shift rusak tidak tersimpan');

  /* ============ 8) halaman absensi lain tetap normal =================== */
  console.log('\n== 8) Halaman absensi lain tetap 200 ==');
  for (const p of ['/admin/absensi/dashboard', '/admin/absensi/jadwal', '/admin/absensi/izin',
    '/admin/absensi/libur', '/admin/absensi/laporan', '/admin/absensi/pengaturan']) {
    const x = await c.req(p);
    ok(x.status === 200 && !/Terjadi kesalahan/.test(x.text), `halaman ${p} 200`, String(x.status));
  }
  r = await c.req('/admin');
  ok(r.status === 200, 'dashboard utama tetap 200', String(r.status));

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

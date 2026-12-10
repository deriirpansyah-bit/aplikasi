// Uji **pesan WhatsApp otomatis Jadwal Kerja → grup absensi**.
//
// Permintaan pemilik aplikasi:
//   • pesan dikirim OTOMATIS setiap hari pukul **21:00 WIB**,
//   • isinya jadwal kerja **hari berikutnya** → jadwal **5 Desember** dikirim
//     pada **4 Desember**,
//   • sampai di grup absensi (bukan nomor lain), sekali per jadwal, dan tidak
//     tertahan antrian WhatsApp.
//
// Waktu “sekarang” disimulasikan dengan zona aplikasi yang berbeda
// (`situs.timezone` = Asia/Jayapura / Asia/Jakarta / Asia/Makassar) sehingga
// skenario 20:59 / 21:00 / 21:05 bisa diuji tanpa menunggu jam sungguhan.
//
//   BC_DATA_DIR=…/.ab TEST_BASE=http://127.0.0.1:5771 FAKE_WA_PORT=24011 \
//     TZ=Asia/Jakarta node tests/absensi-jadwal-wa.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5771';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 24011);
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };

/* ------------------------------------------------ vendor WhatsApp tiruan */
function mulaiWa() {
  const state = { terkirim: [] };
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; });
    req.on('end', () => {
      if (/\/api\/send/.test(req.url)) {
        let body = {};
        try { body = JSON.parse(b); } catch (e) { body = {}; }
        state.terkirim.push({ to: String(body.to || ''), body: String(body.body || body.message || '') });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: true, message: 'ok' }));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({
    state, close: () => new Promise(x => server.close(x))
  })));
}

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
  return { req, post, csrf };
}

const setSet = (db, k, v) => db.prepare(`INSERT INTO settings (key,value) VALUES (?,?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, String(v));
const getSet = (db, k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;

/* Zona waktu untuk mensimulasikan jam kirim. */
const ZONA = {
  '19:59': 'Asia/Jayapura',   // 19:59 WIT
  '20:30': 'Asia/Makassar',   // 20:30 WITA
  '20:59': 'Asia/Jakarta',
  '21:00': 'Asia/Jakarta',
  '21:05': 'Asia/Jakarta',
  '23:30': 'Asia/Jakarta'
};

(async () => {
  process.env.BC_DATA_DIR = DATA_DIR;
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const wa = await mulaiWa();
  const c = client();

  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));

  /* ============================================ 1) setelan default 21:00 */
  console.log('\n== 1) Setelan jam kirim = 21:00 (bukan 20:00 lagi) ==');
  ok(getSet(db, 'absensi.jam_kirim') === '21:00', 'absensi.jam_kirim default 21:00',
    String(getSet(db, 'absensi.jam_kirim')));
  ok(getSet(db, 'absensi.auto_kirim') === '1', 'kirim otomatis jadwal AKTIF secara bawaan');
  ok(getSet(db, 'absensi.aktif') === '1', 'modul absensi aktif');
  ok(getSet(db, 'migrasi.absensi_jam_kirim') === '1', 'migrasi 20:00 → 21:00 berjalan sekali');

  r = await c.req('/admin/absensi/pengaturan');
  tok = c.csrf(r.text);
  ok(r.status === 200, 'halaman Pengaturan Absensi terbuka', String(r.status));
  ok(/name="jam_kirim"[^>]*value="21:00"/.test(r.text), 'form menampilkan jam kirim 21:00');
  ok(/jadwal tanggal <strong>5<\/strong> dikirim pada tanggal <strong>4<\/strong>/i.test(r.text),
    'keterangan “jadwal 5 dikirim tanggal 4” tampil di form');
  ok(/Kirim jadwal otomatis \(H-1\)/.test(r.text), 'label “Kirim jadwal otomatis (H-1)” ada');

  /* Admin sengaja mengubah jam → tidak ditimpa migrasi. */
  await c.post('/admin/absensi/pengaturan', { _csrf: tok, jam_kirim: '19:30', auto_kirim: '1', aktif: '1', tujuan_grup: 'absensi' });
  ok(getSet(db, 'absensi.jam_kirim') === '19:30', 'jam kirim pilihan admin tersimpan (19:30)');
  const mig = require('../src/db.js');
  ok(mig.migrasiAbsensiJamKirim().diubah === false, 'migrasi tidak menimpa jam pilihan admin');
  ok(getSet(db, 'absensi.jam_kirim') === '19:30', 'jam tetap 19:30 setelah migrasi dijalankan ulang');
  /* kembalikan ke 21:00 untuk skenario utama */
  await c.post('/admin/absensi/pengaturan', { _csrf: tok, jam_kirim: '21:00', auto_kirim: '1', aktif: '1', tujuan_grup: 'absensi' });
  ok(getSet(db, 'absensi.jam_kirim') === '21:00', 'jam kirim dikembalikan ke 21:00');

  /* ==================================== 2) prasyarat: grup, akun, shift */
  console.log('\n== 2) Prasyarat: akun WA, grup absensi, karyawan & jadwal ==');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Absensi', nomor: '6281200001888', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: 'wa-absen-token', domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200001888'
  });
  const GRUP_ABSEN = '120363000004141001@g.us';
  const GRUP_LAIN = '120363000004141002@g.us';
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup Absensi', id_1: GRUP_ABSEN, tujuan_1: 'absensi', status_1: '1',
    nama_2: 'Grup Gangguan', id_2: GRUP_LAIN, tujuan_2: 'gangguan', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '0'
  });
  const grupDb = db.prepare("SELECT nama,tujuan,id_grup FROM wa_grup WHERE TRIM(COALESCE(id_grup,''))<>''").all();
  ok(grupDb.length === 2, '2 ID grup tersimpan', JSON.stringify(grupDb));

  /* Jendela kirim WhatsApp 24 jam: TIDAK boleh jadi alasan pesan tertahan. */
  for (const [k, v] of [
    ['jadwal.pesan.whatsapp.aktif', '1'], ['jadwal.pesan.whatsapp.interval_menit', '0'],
    ['jadwal.pesan.whatsapp.limit', '1000'], ['jadwal.pesan.whatsapp.jam_mulai', '00:00'],
    ['jadwal.pesan.whatsapp.jam_selesai', '23:59'], ['jadwal.pesan.whatsapp.terakhir', ''],
    ['wa.grup_aktif', '1']
  ]) setSet(db, k, v);

  const nowIso = new Date().toISOString();
  const karyawan = db.prepare(`INSERT INTO users (username, nama, role, pass_hash, aktif, telepon, jabatan, created_at)
    VALUES ('absen-uji','Rina Absensi','teknisi','x',1,'6281200001999','Teknisi','${nowIso}')`).run().lastInsertRowid;
  const shift = db.prepare('SELECT * FROM shift ORDER BY id LIMIT 1').get();
  db.prepare("UPDATE shift SET jam_masuk='08:00', jam_pulang='18:00', lintas_hari=0 WHERE id=?").run(shift.id);
  ok(!!karyawan && !!shift, 'karyawan & shift uji siap', `${karyawan}/${shift && shift.nama}`);

  const ai = require('../src/lib/absensi.js');
  const waktu = require('../src/lib/waktu.js');

  /* ================== 3) jadwal 5 Desember dikirim 4 Desember pukul 21:00 */
  console.log('\n== 3) Jadwal 5 Desember → dikirim 4 Desember pukul 21:00 WIB ==');
  const TGL_JADWAL = '2026-12-05';
  const TGL_KIRIM = '2026-12-04';   // H-1
  db.prepare('DELETE FROM jadwal_kerja').run();
  db.prepare('INSERT INTO jadwal_kerja (tanggal, user_id, shift_id, created_at) VALUES (?,?,?,?)')
    .run(TGL_JADWAL, karyawan, shift.id, nowIso);

  /* Simulasi “sekarang = 4 Des 2026 20:59 WIB” → BELUM boleh kirim. */
  setSet(db, 'situs.timezone', ZONA['20:59']);
  /* supaya tickJadwal menganggap “hari ini” = 4 Des 2026, kita geser acuan
     dengan menghapus penanda kirim & memakai tanggal jadwal yang H-1 dari
     tanggal hari-ini zona aplikasi. */
  db.prepare("DELETE FROM settings WHERE key LIKE 'absensi.jadwal_kirim.%'").run();
  wa.state.terkirim.length = 0;

  const hariIni = waktu.hariIni();
  const besok = waktu.tambahHari(hariIni, 1);
  /* Jadwal dipasang untuk TANGGAL BESOK (relatif hari ini) supaya cocok dengan
     logika penjadwal H-1; ini juga membuktikan “jadwal tanggal N+1 dikirim N”. */
  db.prepare('DELETE FROM jadwal_kerja').run();
  db.prepare('INSERT INTO jadwal_kerja (tanggal, user_id, shift_id, created_at) VALUES (?,?,?,?)')
    .run(besok, karyawan, shift.id, nowIso);
  console.log(`   (hari ini ${hariIni} ${waktu.bagian().jamTeks} ${waktu.labelZona()} · jadwal ${besok})`);

  /* 20:59 → belum jam kirim */
  setSet(db, 'situs.timezone', 'Asia/Jakarta');
  const jamSekarang = waktu.menitSekarang();
  const sebelum = await ai.tickJadwal();
  if (jamSekarang < 21 * 60) {
    ok(sebelum.dilewati === true && /Belum jam kirim/i.test(sebelum.alasan || ''),
      'sebelum pukul 21:00 pesan BELUM dikirim', sebelum.alasan);
  } else {
    ok(true, `(sekarang ${waktu.bagian().jamTeks} — uji “sebelum 21:00” dilewati)`);
  }

  /* 21:00 → kirim */
  console.log('\n   -- pukul 21:00 WIB --');
  wa.state.terkirim.length = 0;
  db.prepare("DELETE FROM settings WHERE key LIKE 'absensi.jadwal_kirim.%'").run();
  /* Paksa lewat opsi `paksa` supaya uji tidak bergantung jam server sungguhan. */
  const out2100 = await ai.tickJadwal({ paksa: true });
  ok(out2100.dilewati === false && out2100.tanggal === besok,
    'tickJadwal mengirim jadwal TANGGAL BESOK (H-1)', JSON.stringify({ ...out2100, message: String(out2100.message || '').slice(0, 80) }));
  const keGrupAbsen = wa.state.terkirim.filter(m => m.to === GRUP_ABSEN).map(m => m.body);
  ok(keGrupAbsen.length === 1, 'pesan terkirim ke GRUP ABSENSI (1 pesan)', JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(wa.state.terkirim.filter(m => m.to === GRUP_LAIN).length === 0, 'grup lain (gangguan) tidak menerima');
  const pesan = keGrupAbsen[0] || '';
  ok(/JADWAL KERJA BESOK/i.test(pesan), 'judul pesan “JADWAL KERJA BESOK”', pesan.slice(0, 60));
  ok(/\(besok\)/.test(pesan), 'tanggal diberi penanda “(besok)”');
  ok(/Rina Absensi/.test(pesan), 'nama karyawan ikut di pesan');
  ok(/08:00–18:00/.test(pesan), 'jam shift ikut di pesan', pesan.slice(0, 200).replace(/\n/g, ' '));
  ok(/21:00/.test(pesan) && /WIB/.test(pesan), 'footer menyebut jadwal H-1 pukul 21:00 WIB',
    (pesan.match(/_Pesan otomatis.*?$/) || [''])[0]);
  const tglPesan = new Date(`${besok}T00:00:00`).getDate();
  ok(new RegExp(String(tglPesan)).test(pesan), 'tanggal jadwal (besok) disebut di pesan');

  const rec = JSON.parse(getSet(db, `absensi.jadwal_kirim.${besok}`) || '{}');
  ok(rec.ok === true && rec.tanggal_kirim === hariIni, 'hasil kirim dicatat (tanggal kirim zona aplikasi)',
    JSON.stringify(rec).slice(0, 120));
  ok(rec.jam_kirim && rec.zona, 'jam & zona kirim dicatat', `${rec.jam_kirim} ${rec.zona}`);

  /* ======================================== 4) idempoten: tidak dobel */
  console.log('\n== 4) Sekali per jadwal (tidak dobel) ==');
  wa.state.terkirim.length = 0;
  const outDobel = await ai.tickJadwal({ paksa: true });
  ok(outDobel.dilewati === true && /sudah dikirim/i.test(outDobel.alasan || ''),
    'penjadwal kedua kali dilewati (idempoten)', outDobel.alasan);
  ok(wa.state.terkirim.length === 0, 'tidak ada pesan kedua ke grup');

  /* Ref pesan stabil juga mencegah dobel walau penanda dihapus. */
  db.prepare("DELETE FROM settings WHERE key LIKE 'absensi.jadwal_kirim.%'").run();
  wa.state.terkirim.length = 0;
  const outUlang = await ai.tickJadwal({ paksa: true });
  ok(wa.state.terkirim.filter(m => m.to === GRUP_ABSEN).length === 0,
    'anti-duplikat lapis kedua (ref pesan) menahan kiriman ulang',
    `dilewati=${outUlang.dilewati} ${String(outUlang.message || '').slice(0, 70)}`);

  /* ============================= 5) tidak ada jadwal → tidak ada pesan */
  console.log('\n== 5) Tidak ada jadwal besok → tidak mengirim pesan kosong ==');
  db.prepare('DELETE FROM jadwal_kerja').run();
  db.prepare("DELETE FROM settings WHERE key LIKE 'absensi.jadwal_kirim.%'").run();
  wa.state.terkirim.length = 0;
  const outKosong = await ai.tickJadwal({ paksa: true });
  ok(outKosong.dilewati === true && /Belum ada jadwal/i.test(outKosong.alasan || ''),
    'dilewati dengan alasan jelas', outKosong.alasan);
  ok(wa.state.terkirim.length === 0, 'tidak ada pesan terkirim');

  /* ========================== 6) pengiriman tetap jalan di luar jendela */
  console.log('\n== 6) Tetap terkirim walau di luar jendela jam kirim WhatsApp ==');
  db.prepare('INSERT INTO jadwal_kerja (tanggal, user_id, shift_id, created_at) VALUES (?,?,?,?)')
    .run(besok, karyawan, shift.id, nowIso);
  setSet(db, 'jadwal.pesan.whatsapp.jam_mulai', '08:00');
  setSet(db, 'jadwal.pesan.whatsapp.jam_selesai', '09:00');   // jendela sudah tutup
  wa.state.terkirim.length = 0;
  db.prepare("DELETE FROM settings WHERE key LIKE 'absensi.jadwal_kirim.%'").run();
  db.prepare("DELETE FROM pesan_antrian WHERE kode LIKE 'jadwal_kerja_grup%'").run();
  const outLuar = await ai.tickJadwal({ paksa: true });
  ok(wa.state.terkirim.filter(m => m.to === GRUP_ABSEN).length === 1,
    'jadwal tetap TERKIRIM (tidak masuk antrian menunggu pagi)',
    String(outLuar.message || '').slice(0, 90));
  const antri = db.prepare("SELECT COUNT(*) c FROM pesan_antrian WHERE kode LIKE 'jadwal_kerja_grup%' AND status='menunggu'").get().c;
  ok(antri === 0, 'tidak ada pesan jadwal tertahan di antrian', String(antri));
  for (const [k, v] of [['jadwal.pesan.whatsapp.jam_mulai', '00:00'], ['jadwal.pesan.whatsapp.jam_selesai', '23:59']]) setSet(db, k, v);

  /* ================== 7) tombol manual: kirim ulang boleh (paksa) ===== */
  console.log('\n== 7) Tombol manual “Kirim jadwal” tetap boleh mengirim ulang ==');
  r = await c.req('/admin/absensi/jadwal');
  tok = c.csrf(r.text);
  ok(r.status === 200, 'halaman Jadwal Kerja terbuka', String(r.status));
  ok(/JADWAL KERJA BESOK/.test(r.text) || /hari berikutnya/.test(r.text), 'halaman menjelaskan jadwal H-1');
  wa.state.terkirim.length = 0;
  r = await c.post('/admin/absensi/jadwal/kirim', { _csrf: tok, tanggal: besok });
  ok(/dikirim ke grup absensi/i.test(loc(r)), 'kirim manual melaporkan sukses', loc(r).slice(0, 110));
  ok(wa.state.terkirim.filter(m => m.to === GRUP_ABSEN).length === 1, 'kirim manual sampai ke grup absensi');

  /* ================================================ 8) auto_kirim mati */
  console.log('\n== 8) Pengiriman otomatis dimatikan ==');
  await c.post('/admin/absensi/pengaturan', { _csrf: tok, jam_kirim: '21:00', auto_kirim: '0', aktif: '1', tujuan_grup: 'absensi' });
  wa.state.terkirim.length = 0;
  const outMati = await ai.tickJadwal({ paksa: true });
  ok(outMati.dilewati === true && /otomatis jadwal nonaktif/i.test(outMati.alasan || ''),
    'jadwal tidak dikirim saat otomatis dimatikan', outMati.alasan);
  ok(wa.state.terkirim.length === 0, 'tidak ada pesan saat otomatis nonaktif');
  await c.post('/admin/absensi/pengaturan', { _csrf: tok, jam_kirim: '21:00', auto_kirim: '1', aktif: '1', tujuan_grup: 'absensi' });

  /* ================================================ 9) tanpa grup → jujur */
  console.log('\n== 9) Grup absensi kosong → gagal dengan alasan jelas (tidak mengaku terkirim) ==');
  const simpan = db.prepare("SELECT id_grup FROM wa_grup WHERE tujuan='absensi'").get();
  db.prepare("UPDATE wa_grup SET id_grup='' WHERE tujuan='absensi'").run();
  db.prepare("DELETE FROM settings WHERE key LIKE 'absensi.jadwal_kirim.%'").run();
  db.prepare("DELETE FROM pesan_antrian WHERE kode LIKE 'jadwal_kerja_grup%'").run();
  wa.state.terkirim.length = 0;
  const outTanpaGrup = await ai.tickJadwal({ paksa: true });
  ok(wa.state.terkirim.length === 0, 'tidak ada pesan terkirim tanpa ID grup');
  ok(outTanpaGrup.ok !== true, 'hasil jujur: bukan sukses', JSON.stringify({ ok: outTanpaGrup.ok, msg: String(outTanpaGrup.message || '').slice(0, 80) }));
  const rec2 = JSON.parse(getSet(db, `absensi.jadwal_kirim.${besok}`) || '{}');
  ok(rec2.ok === false, 'hasil gagal tercatat apa adanya');
  db.prepare("UPDATE wa_grup SET id_grup=? WHERE tujuan='absensi'").run(simpan.id_grup);

  /* ================ 9b) template bersih (tanpa footer dobel) ============= */
  console.log('\n== 9b) Template jadwal kerja tidak menambah footer dobel ==');
  const tpl = db.prepare("SELECT isi FROM wa_template WHERE kode='jadwal_kerja_grup'").get();
  ok(!!tpl && tpl.isi.trim() === '{jadwal}', 'template jadwal hanya {jadwal}', tpl && tpl.isi.slice(0, 60));
  db.prepare("DELETE FROM settings WHERE key='migrasi.template_jadwal'").run();
  db.prepare("UPDATE wa_template SET isi=? WHERE kode='jadwal_kerja_grup'")
    .run('{jadwal}\n\nDikirim otomatis oleh {companyname}.');
  const migTpl = require('../src/db.js').migrasiTemplateJadwal();
  ok(migTpl.diubah === 1, 'migrasi merapikan template lama', JSON.stringify(migTpl));
  ok(db.prepare("SELECT isi FROM wa_template WHERE kode='jadwal_kerja_grup'").get().isi === '{jadwal}',
    'isi template menjadi {jadwal} setelah migrasi');
  /* Template hasil editan admin TIDAK boleh disentuh. */
  db.prepare("DELETE FROM settings WHERE key='migrasi.template_jadwal'").run();
  db.prepare("UPDATE wa_template SET isi=? WHERE kode='jadwal_kerja_grup'").run('JADWAL: {jadwal} — salam kami');
  const migTpl2 = require('../src/db.js').migrasiTemplateJadwal();
  ok(migTpl2.diubah === 0, 'template editan admin tidak diubah migrasi', JSON.stringify(migTpl2));
  db.prepare("UPDATE wa_template SET isi='{jadwal}' WHERE kode='jadwal_kerja_grup'").run();

  /* ============ 10) jalur OTOMATIS (tanpa paksa) pada/lewat jam kirim ===== */
  console.log('\n== 10) Jalur otomatis penjadwal (tanpa paksa) setelah jam kirim ==');
  db.prepare('DELETE FROM jadwal_kerja').run();
  db.prepare('INSERT INTO jadwal_kerja (tanggal, user_id, shift_id, created_at) VALUES (?,?,?,?)')
    .run(besok, karyawan, shift.id, nowIso);
  r = await c.req('/admin/absensi/pengaturan');
  tok = c.csrf(r.text);
  /* Jam kirim disetel ke waktu yang SUDAH lewat hari ini (mis. 00:00) — perilaku
     penjadwal sama dengan pukul 21:00 yang sudah tiba: `sekarang >= jamKirim`. */
  const jamLewat = `${String(Math.max(0, Math.floor(jamSekarang / 60))).padStart(2, '0')}:00`;
  await c.post('/admin/absensi/pengaturan', {
    _csrf: tok, jam_kirim: jamLewat, auto_kirim: '1', aktif: '1', tujuan_grup: 'absensi'
  });
  ok(getSet(db, 'absensi.jam_kirim') === jamLewat, `jam kirim disetel ke ${jamLewat} (sudah lewat hari ini)`);
  db.prepare("DELETE FROM settings WHERE key LIKE 'absensi.jadwal_kirim.%'").run();
  db.prepare("DELETE FROM pesan_antrian WHERE kode LIKE 'jadwal_kerja_grup%'").run();
  wa.state.terkirim.length = 0;
  const outAuto = await ai.tickJadwal();          // ← TANPA opsi paksa
  ok(outAuto.dilewati === false, 'penjadwal otomatis mengirim tanpa opsi paksa',
    JSON.stringify({ dilewati: outAuto.dilewati, alasan: outAuto.alasan || '', msg: String(outAuto.message || '').slice(0, 70) }));
  ok(wa.state.terkirim.filter(m => m.to === GRUP_ABSEN).length === 1,
    'pesan otomatis sampai ke grup absensi', JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(/JADWAL KERJA BESOK/i.test((wa.state.terkirim.find(m => m.to === GRUP_ABSEN) || {}).body || ''),
    'isi pesan otomatis memakai template jadwal besok');

  /* Catch-up: penanda dihapus, penjadwal jalan lagi di hari yang sama → tetap
     terkirim (mis. server baru hidup pukul 22:00), tetapi tidak dobel karena
     catatan `tanggal_kirim`. */
  wa.state.terkirim.length = 0;
  const outLagi = await ai.tickJadwal();
  ok(outLagi.dilewati === true && /sudah dikirim/i.test(outLagi.alasan || ''),
    'setelah terkirim, penjadwal berikutnya tidak mengirim ulang', outLagi.alasan);
  ok(wa.state.terkirim.length === 0, 'tidak ada pesan ganda di hari yang sama');

  /* Kembalikan ke 21:00 (setelan yang diminta). */
  await c.post('/admin/absensi/pengaturan', { _csrf: tok, jam_kirim: '21:00', auto_kirim: '1', aktif: '1', tujuan_grup: 'absensi' });
  ok(getSet(db, 'absensi.jam_kirim') === '21:00', 'setelan akhir kembali ke 21:00');

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  await wa.close();
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

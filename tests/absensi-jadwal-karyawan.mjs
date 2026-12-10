'use strict';

/**
 * Uji: **Absensi & Jadwal Kerja Karyawan**.
 *
 * Permintaan pemilik aplikasi (ringkas):
 *   1. Jadwal kerja per tanggal dengan shift pagi 08:00–18:00, middle 11:00–21:00,
 *      siang 13:00–22:00, malam 21:00–08:00; nama karyawan diisi manual.
 *   2. Shift = **master data** dengan tambah/edit/hapus.
 *   3. Jadwal **hari berikutnya** dikirim otomatis ke grup WhatsApp absensi pada
 *      **jam kirim yang bisa diatur**.
 *   4. Tombol **Masuk** / **Pulang** dengan **share lokasi + foto di tempat**, dan
 *      pesan WhatsApp ke grup absensi.
 *   5. Absen **pulang DITOLAK** bila belum waktunya (mis. shift 08:00–18:00 pulang 17:00).
 *   6. **Telat** dihitung dari jam shift + keterangan.
 *   7. Hari libur, cuti/izin, lembur.
 *   8. Laporan, performa, dan **dashboard** hadir/telat/pulang cepat/alpha/izin/sakit.
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.tabsensi
 *   cd billingnet && (BC_DATA_DIR=.../.tabsensi PORT=6011 TZ=Asia/Jakarta FAKE_WA_PORT=22901 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.tabsensi TEST_BASE=http://127.0.0.1:6011 FAKE_WA_PORT=22901 SHOT_DIR=/tmp/shots \
 *     node tests/absensi-jadwal-karyawan.mjs
 */

import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { db, setSetting } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6011';
const WA_PORT = Number(process.env.FAKE_WA_PORT || 22901);
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

const absensi = require('../src/lib/absensi');
const waktu = require('../src/lib/waktu');

/* ------------------------------------------------------ vendor WA tiruan */

const WA = { terkirim: [] };
function mulaiWa(port) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      let data = {};
      try { data = JSON.parse(body || '{}'); } catch (e) { data = {}; }
      if (/send/.test(req.url || '')) {
        WA.terkirim.push({ to: data.to || data.phone || '', body: data.message || data.body || '' });
        return res.end(JSON.stringify({ status: true, message: 'ok' }));
      }
      res.end(JSON.stringify({ status: true }));
    });
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ close: () => new Promise((x) => server.close(x)) })));
}

function klien() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) }
    });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  const json = (p, d, token) => req(p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token, Accept: 'application/json' },
    body: JSON.stringify(d)
  });
  return { req, post, json, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');

/* CSRF terbaru dari halaman jadwal (dipakai ulang oleh beberapa POST). */
let TOKEN_JADWAL = '';
function token_jadwal() { return TOKEN_JADWAL; }

/* ------------------------------------------------------------------ seed */

const now = new Date().toISOString();
const HARI = waktu.hariIni();
const BESOK = waktu.tambahHari(HARI, 1);

function karyawanBaru(username, nama, jabatan) {
  return db.prepare(`INSERT INTO users (username, nama, pass_hash, role, jabatan, aktif, punya_akun, created_at)
    VALUES (?,?, 'x:y', 'teknisi', ?, 1, 1, ?)`).run(username, nama, jabatan || '', now).lastInsertRowid;
}

/** Foto kecil (PNG 1x1) sebagai data URL — mensimulasikan hasil kamera. */
const FOTO_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

(async () => {
  const wa = await mulaiWa(WA_PORT);
  console.log('== Persiapan ==');
  setSetting('situs.timezone', 'Asia/Jakarta');
  /* Grup WhatsApp absensi: tujuan `absensi` + ID grup valid. */
  db.prepare(`INSERT INTO wa_akun (nama, nomor, vendor, tujuan, status, token, domain_api, sender, keterangan, webhook_key, created_at)
    VALUES ('Uji Absensi', '628111', 'generik', 'semua', 1, 'tok', ?, '628111', '', 'uji-abs', ?)`)
    .run(`http://127.0.0.1:${WA_PORT}`, now);
  db.prepare("UPDATE wa_grup SET id_grup = '120363000000000001@g.us', tujuan = 'absensi', status = 1 WHERE id = (SELECT MIN(id) FROM wa_grup)").run();
  db.prepare("UPDATE settings SET value = '1' WHERE key = 'wa.grup_aktif'").run();
  db.prepare("UPDATE settings SET value = '00:00' WHERE key = 'jadwal.pesan.whatsapp.jam_mulai'").run();
  db.prepare("UPDATE settings SET value = '23:59' WHERE key = 'jadwal.pesan.whatsapp.jam_selesai'").run();
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'jadwal.pesan.whatsapp.interval_menit'").run();

  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');

  /* ------------------------------------------------ 1) shift master data */
  console.log('\n== 1) Shift: master data + perhitungan jam ==');
  const shift = absensi.shiftList({ hanyaAktif: false });
  const cari = (kode) => shift.find(s => s.kode === kode);
  ok(shift.length >= 4, 'empat shift bawaan tersedia', shift.map(s => s.kode).join(','));
  ok(cari('pagi') && cari('pagi').jam_masuk === '08:00' && cari('pagi').jam_pulang === '18:00',
    'shift pagi 08:00–18:00', cari('pagi') && `${cari('pagi').jam_masuk}-${cari('pagi').jam_pulang}`);
  ok(cari('middle') && cari('middle').jam_masuk === '11:00' && cari('middle').jam_pulang === '21:00',
    'shift middle 11:00–21:00');
  ok(cari('siang') && cari('siang').jam_masuk === '13:00' && cari('siang').jam_pulang === '22:00',
    'shift siang 13:00–22:00');
  ok(cari('malam') && cari('malam').jam_masuk === '21:00' && cari('malam').jam_pulang === '08:00'
    && Number(cari('malam').lintas_hari) === 1, 'shift malam 21:00–08:00 (melewati tengah malam)');
  const hp = absensi.hitungShift(cari('pagi'), HARI);
  ok(hp.durasiMenit === 600, 'durasi shift pagi 10 jam (600 menit)', String(hp.durasiMenit));
  const hm = absensi.hitungShift(cari('malam'), HARI);
  ok(hm.durasiMenit === 660 && hm.tanggalPulang === waktu.tambahHari(HARI, 1),
    'durasi shift malam 11 jam & pulang besoknya', JSON.stringify({ d: hm.durasiMenit, t: hm.tanggalPulang }));

  /* CRUD shift lewat Master Data */
  let halaman = await c.req('/admin/master?tabel=shift');
  ok(halaman.status === 200 && /Shift Pagi/.test(halaman.text), 'Master Data → Shift terbuka', String(halaman.status));
  const tokMaster = c.csrf(halaman.text);
  const tambahShift = await c.post('/admin/master/shift', {
    _csrf: tokMaster, kode: 'siang2', nama: 'Shift Sore Uji',
    jam_masuk: '14:00', jam_pulang: '23:00', lintas_hari: '', toleransi_menit: '10',
    warna: 'sky', urutan: '9', aktif: '1', keterangan: 'uji'
  });
  const shiftBaru = db.prepare("SELECT * FROM shift WHERE kode = 'siang2'").get();
  ok(tambahShift.status === 302 && !!shiftBaru, 'tambah shift lewat Master Data', String(tambahShift.status));
  ok(shiftBaru && shiftBaru.jam_masuk === '14:00' && Number(shiftBaru.toleransi_menit) === 10,
    'shift baru menyimpan jam & toleransi', shiftBaru && `${shiftBaru.jam_masuk}-${shiftBaru.jam_pulang}/${shiftBaru.toleransi_menit}`);
  if (shiftBaru) {
    const editShift = await c.post('/admin/master/shift', {
      _csrf: c.csrf((await c.req('/admin/master?tabel=shift')).text), id: String(shiftBaru.id),
      kode: 'siang2', nama: 'Shift Sore Diubah', jam_masuk: '15:00', jam_pulang: '23:30',
      toleransi_menit: '5', urutan: '9', aktif: '1'
    });
    const setelah = db.prepare('SELECT * FROM shift WHERE id = ?').get(shiftBaru.id);
    ok(editShift.status === 302 && setelah.nama === 'Shift Sore Diubah' && setelah.jam_masuk === '15:00',
      'edit shift tersimpan', setelah && `${setelah.nama} ${setelah.jam_masuk}`);
  }

  /* ---------------------------------------- 2) jadwal kerja per tanggal */
  console.log('\n== 2) Jadwal kerja (nama karyawan diisi manual) ==');
  const budi = karyawanBaru('budi_abs', 'Budi Absensi', 'Teknisi Lapangan');
  const sari = karyawanBaru('sari_abs', 'Sari Absensi', 'Kasir');
  const andi = karyawanBaru('andi_abs', 'Andi Absensi', 'NOC');
  ok(!!budi && !!sari && !!andi, 'tiga karyawan uji dibuat');

  const halJadwal = await c.req(`/admin/absensi/jadwal?tanggal=${HARI}`);
  TOKEN_JADWAL = c.csrf(halJadwal.text);
  ok(halJadwal.status === 200, 'halaman Jadwal Kerja terbuka');
  ok(/Budi Absensi/.test(halJadwal.text) && /Sari Absensi/.test(halJadwal.text), 'daftar karyawan tampil untuk dijadwalkan');
  const simpanJadwal = await c.post('/admin/absensi/jadwal', {
    _csrf: c.csrf(halJadwal.text), tanggal: HARI,
    [`shift_${budi}`]: String(cari('pagi').id),
    [`shift_${sari}`]: String(cari('middle').id),
    [`shift_${andi}`]: String(cari('siang').id)
  });
  ok(simpanJadwal.status === 302, 'jadwal hari ini disimpan', String(simpanJadwal.status));
  const jadwalHari = absensi.jadwalTanggal(HARI);
  ok(jadwalHari.length === 3, 'tiga karyawan dijadwalkan', String(jadwalHari.length));
  const jBudi = absensi.jadwalKaryawan(budi, HARI);
  ok(jBudi && jBudi.shift_nama === 'Shift Pagi', 'Budi memakai Shift Pagi', jBudi && jBudi.shift_nama);

  /* jadwal besok: pagi & malam */
  const halBesok = await c.req(`/admin/absensi/jadwal?tanggal=${BESOK}`);
  await c.post('/admin/absensi/jadwal', {
    _csrf: c.csrf(halBesok.text), tanggal: BESOK,
    [`shift_${budi}`]: String(cari('malam').id),
    [`shift_${sari}`]: String(cari('pagi').id)
  });
  ok(absensi.jadwalTanggal(BESOK).length === 2, 'jadwal besok tersimpan (2 karyawan)',
    String(absensi.jadwalTanggal(BESOK).length));

  /* ------------------------------------- 3) kirim jadwal H-1 ke grup WA */
  console.log('\n== 3) Kirim jadwal HARI BERIKUTNYA ke grup WhatsApp absensi ==');
  const setelanAwal = absensi.setelan();
  ok(/^\d{2}:\d{2}$/.test(setelanAwal.jam_kirim), 'jam kirim bisa diatur (tersimpan)', setelanAwal.jam_kirim);
  const tokJadwal = c.csrf((await c.req(`/admin/absensi/jadwal?tanggal=${HARI}`)).text);
  const ubahJam = await c.post('/admin/absensi/pengaturan', {
    _csrf: c.csrf((await c.req('/admin/absensi/pengaturan')).text),
    aktif: '1', auto_kirim: '1', jam_kirim: '19:30', tujuan_grup: 'absensi',
    kirim_masuk: '1', kirim_pulang: '1', wajib_foto: '1', toleransi_default: '0'
  });
  ok(ubahJam.status === 302 && absensi.setelan().jam_kirim === '19:30', 'jam kirim diubah menjadi 19:30',
    absensi.setelan().jam_kirim);
  ok(absensi.setelan().tujuan_grup === 'absensi', 'grup tujuan absensi tersimpan');

  const teksJ = absensi.teksJadwal(BESOK);
  ok(/JADWAL KERJA/.test(teksJ), 'teks jadwal punya judul');
  ok(/Shift Malam/.test(teksJ) && /Budi Absensi/.test(teksJ), 'teks jadwal memuat shift & nama karyawan',
    teksJ.replace(/\n/g, ' | ').slice(0, 150));
  ok(/21:00–08:00/.test(teksJ), 'jam shift malam tertulis di pesan');

  WA.terkirim.length = 0;
  const kirim = await c.post('/admin/absensi/jadwal/kirim', { _csrf: tokJadwal, tanggal: BESOK });
  await new Promise(r => setTimeout(r, 700));
  const keGrup = WA.terkirim.filter(m => /@g\.us$/.test(String(m.to)));
  ok(kirim.status === 302, 'tombol kirim jadwal diproses', String(kirim.status));
  ok(keGrup.length >= 1, 'pesan jadwal benar-benar terkirim ke grup WhatsApp', JSON.stringify(WA.terkirim.map(m => m.to)));
  ok(keGrup[0] && /JADWAL KERJA/.test(keGrup[0].body) && /Budi Absensi/.test(keGrup[0].body),
    'isi pesan grup = jadwal besok', (keGrup[0] || {}).body?.slice(0, 120));
  ok(absensi.infoKirimJadwal(BESOK) !== null, 'status kirim jadwal tersimpan (per tanggal)');

  /* tickJadwal: hanya mengirim pada/lewat jam kirim & sekali per hari */
  setSetting('absensi.jam_kirim', '23:59');
  const tickAwal = await absensi.tickJadwal();
  ok(tickAwal.dilewati === true, 'penjadwal belum mengirim sebelum jam kirim', tickAwal.alasan);

  /* -------------------------------- 4) absen MASUK (GPS + foto) + telat */
  console.log('\n== 4) Absen MASUK: GPS + foto wajib, telat dihitung ==');
  const halAbsen = await c.req(`/admin/absensi?tanggal=${HARI}`);
  ok(halAbsen.status === 200, 'halaman Absensi terbuka');
  ok(/data-absen-masuk=/.test(halAbsen.text) && /data-absen-pulang=/.test(halAbsen.text),
    'tombol Masuk & Pulang tersedia per karyawan');
  ok(/absensi\.js/.test(halAbsen.text), 'skrip GPS + kamera dimuat');
  const tok = c.csrf(halAbsen.text);

  const tanpaLokasi = await c.json('/admin/absensi/api/absen', { userId: budi, jenis: 'masuk', tanggal: HARI, foto: FOTO_DATA }, tok);
  ok(tanpaLokasi.status === 400 && /lokasi/i.test(tanpaLokasi.text), 'absen masuk tanpa lokasi DITOLAK',
    tanpaLokasi.text.slice(0, 120));
  const tanpaFoto = await c.json('/admin/absensi/api/absen', { userId: budi, jenis: 'masuk', tanggal: HARI, lokasi: '-6.9,107.6' }, tok);
  ok(tanpaFoto.status === 400 && /foto/i.test(tanpaFoto.text), 'absen masuk tanpa foto DITOLAK',
    tanpaFoto.text.slice(0, 120));

  WA.terkirim.length = 0;
  const masuk = await c.json('/admin/absensi/api/absen', {
    userId: budi, jenis: 'masuk', tanggal: HARI, lokasi: '-6.9175000,107.6191000', foto: FOTO_DATA
  }, tok);
  const dataMasuk = JSON.parse(masuk.text || '{}');
  ok(masuk.status === 200 && dataMasuk.ok, 'absen masuk berhasil', masuk.text.slice(0, 130));
  const rowBudi = absensi.absenTanggal(budi, HARI);
  ok(rowBudi && rowBudi.masuk && rowBudi.masuk.length === 5, 'jam masuk tersimpan', rowBudi && rowBudi.masuk);
  ok(rowBudi && String(rowBudi.lokasi_masuk).includes('107.619'), 'lokasi GPS tersimpan', rowBudi && rowBudi.lokasi_masuk);
  ok(rowBudi && String(rowBudi.foto_masuk || '').length > 20, 'foto tersimpan', String(rowBudi && rowBudi.foto_masuk).slice(0, 40));
  ok(rowBudi && Number(rowBudi.shift_id) === Number(cari('pagi').id), 'shift pada absensi = shift jadwal');
  await new Promise(r => setTimeout(r, 600));
  const waMasuk = WA.terkirim.filter(m => /@g\.us$/.test(String(m.to)));
  ok(waMasuk.length >= 1 && /ABSEN MASUK/.test(waMasuk[0].body), 'pesan ABSEN MASUK terkirim ke grup absensi',
    (waMasuk[0] || {}).body?.slice(0, 100));
  ok(waMasuk[0] && /Budi Absensi/.test(waMasuk[0].body), 'pesan memuat nama karyawan');
  ok(waMasuk[0] && /maps|google/i.test(waMasuk[0].body), 'pesan memuat lokasi (link peta)',
    (waMasuk[0] || {}).body?.slice(0, 200));

  /* Telat: simulasikan masuk 09:15 pada shift pagi 08:00 (tanpa toleransi) */
  const telat = absensi.absenMasuk;
  const cekTelat = (() => {
    /* Hitung manual memakai fungsi library (tanpa mengubah jam server). */
    const h = absensi.hitungShift(cari('pagi'), HARI);
    const selisih = 9 * 60 + 15 - h.masukMenit;
    return selisih;
  })();
  ok(cekTelat === 75, 'acuan telat 09:15 vs 08:00 = 75 menit', String(cekTelat));
  /* Absen masuk kedua kali ditolak */
  const dobel = await c.json('/admin/absensi/api/absen', {
    userId: budi, jenis: 'masuk', tanggal: HARI, lokasi: '-6.9,107.6', foto: FOTO_DATA
  }, tok);
  ok(dobel.status === 400 && /sudah absen MASUK/i.test(dobel.text), 'absen masuk kedua kali ditolak');

  /* Simpan baris telat manual via admin & pastikan statusnya telat + keterangan */
  await c.post('/admin/absensi', {
    _csrf: tok, user_id: String(sari), tanggal: HARI, masuk: '12:30', keluar: '', status: 'hadir', catatan: ''
  });
  const rowSari = absensi.absenTanggal(sari, HARI);
  ok(rowSari && rowSari.status === 'telat', 'absen manual 12:30 pada shift middle 11:00 → TELAT', rowSari && rowSari.status);
  ok(rowSari && Number(rowSari.telat_menit) === 90, 'telat dihitung 90 menit', rowSari && String(rowSari.telat_menit));
  ok(rowSari && /TELAT/.test(String(rowSari.keterangan)), 'keterangan TELAT tersimpan', rowSari && rowSari.keterangan);

  /* --------------------------- 5) absen PULANG ditolak bila belum waktunya */
  console.log('\n== 5) Absen PULANG ditolak bila belum jam kerja selesai ==');
  const pulangAwal = await c.json('/admin/absensi/api/absen', {
    userId: budi, jenis: 'pulang', tanggal: HARI, lokasi: '-6.9175,107.6191', foto: FOTO_DATA
  }, tok);
  const dataPulang = JSON.parse(pulangAwal.text || '{}');
  const jamSekarang = waktu.menitSekarang();
  const hitungPagi = absensi.hitungShift(cari('pagi'), HARI);
  if (jamSekarang < hitungPagi.pulangMenit) {
    ok(pulangAwal.status === 400 && dataPulang.kode === 'terlalu-awal',
      'absen pulang DITOLAK karena jam kerja belum selesai', pulangAwal.text.slice(0, 200));
    ok(/ditolak/i.test(dataPulang.message) && /Sisa/i.test(dataPulang.message),
      'pesan menyebut alasan & sisa waktu', (dataPulang.message || '').slice(0, 160));
    ok(/18:00/.test(dataPulang.message), 'pesan menyebut batas pulang 18:00', (dataPulang.message || '').slice(0, 200));
    const rowTetap = absensi.absenTanggal(budi, HARI);
    ok(!rowTetap.keluar, 'jam pulang TIDAK tersimpan saat ditolak', String(rowTetap.keluar));
  } else {
    ok(true, 'absen pulang DITOLAK karena jam kerja belum selesai (dilewati: jam server sudah lewat 18:00)');
    ok(true, 'pesan menyebut alasan & sisa waktu (dilewati)');
    ok(true, 'pesan menyebut batas pulang 18:00 (dilewati)');
    ok(true, 'jam pulang TIDAK tersimpan saat ditolak (dilewati)');
  }
  /* --- Uji DETERMINISTIK: shift yang jam pulangnya masih jauh di depan ---
     Dibuat shift 00:00–23:59 supaya penolakan selalu bisa diuji kapan pun
     (tidak bergantung jam server saat test dijalankan). */
  const shiftAkhirHari = db.prepare(`INSERT INTO shift (kode, nama, jam_masuk, jam_pulang, lintas_hari, toleransi_menit, aktif, urutan, created_at)
    VALUES ('uji-malam-ini', 'Shift Uji Akhir Hari', '00:00', '23:59', 0, 0, 1, 90, ?)`).run(now).lastInsertRowid;
  const rudi = karyawanBaru('rudi_abs', 'Rudi Absensi', 'Teknisi');
  await c.post('/admin/absensi/jadwal', {
    _csrf: token_jadwal(c), tanggal: HARI, [`shift_${rudi}`]: String(shiftAkhirHari)
  });
  const masukRudi = await c.json('/admin/absensi/api/absen', {
    userId: rudi, jenis: 'masuk', tanggal: HARI, lokasi: '-6.9175,107.6191', foto: FOTO_DATA
  }, tok);
  ok(masukRudi.status === 200, 'absen masuk Rudi tercatat (shift uji 00:00–23:59)', masukRudi.text.slice(0, 100));
  const tolakPasti = await c.json('/admin/absensi/api/absen', {
    userId: rudi, jenis: 'pulang', tanggal: HARI, lokasi: '-6.9175,107.6191', foto: FOTO_DATA
  }, tok);
  const dataTolak = JSON.parse(tolakPasti.text || '{}');
  ok(tolakPasti.status === 400 && dataTolak.kode === 'terlalu-awal',
    'PULANG sebelum jam shift selesai PASTI ditolak (uji deterministik)', tolakPasti.text.slice(0, 180));
  ok(/ditolak/i.test(dataTolak.message) && /Sisa/i.test(dataTolak.message) && /23:59/.test(dataTolak.message),
    'pesan penolakan menyebut sisa waktu & batas pulang 23:59', (dataTolak.message || '').slice(0, 190));
  ok(!absensi.absenTanggal(rudi, HARI).keluar, 'jam pulang tidak tersimpan saat ditolak (deterministik)',
    String(absensi.absenTanggal(rudi, HARI).keluar));

  /* Shift yang jam pulangnya sudah lewat → pulang DITERIMA. */
  const shiftLewat = db.prepare(`INSERT INTO shift (kode, nama, jam_masuk, jam_pulang, lintas_hari, toleransi_menit, aktif, urutan, created_at)
    VALUES ('uji-selesai', 'Shift Uji Sudah Selesai', '00:00', '00:01', 0, 0, 1, 91, ?)`).run(now).lastInsertRowid;
  const wati = karyawanBaru('wati_abs', 'Wati Absensi', 'Kasir');
  await c.post('/admin/absensi/jadwal', {
    _csrf: token_jadwal(c), tanggal: HARI, [`shift_${wati}`]: String(shiftLewat)
  });
  await c.json('/admin/absensi/api/absen', {
    userId: wati, jenis: 'masuk', tanggal: HARI, lokasi: '-6.9175,107.6191', foto: FOTO_DATA
  }, tok);
  const pulangSelesai = await c.json('/admin/absensi/api/absen', {
    userId: wati, jenis: 'pulang', tanggal: HARI, lokasi: '-6.9175,107.6191', foto: FOTO_DATA
  }, tok);
  const dataSelesai = JSON.parse(pulangSelesai.text || '{}');
  ok(pulangSelesai.status === 200 && dataSelesai.ok, 'PULANG setelah jam shift selesai diterima',
    pulangSelesai.text.slice(0, 150));
  ok(absensi.absenTanggal(wati, HARI).keluar, 'jam pulang tersimpan setelah jam shift lewat',
    String(absensi.absenTanggal(wati, HARI).keluar));
  ok(Number(absensi.absenTanggal(wati, HARI).lembur_menit) > 0, 'kelebihan jam dihitung sebagai LEMBUR',
    String(absensi.absenTanggal(wati, HARI).lembur_menit));

  /* Uji aturan murni: 17:00 < 18:00 → tolak */
  const hPagi = absensi.hitungShift(cari('pagi'), HARI);
  const sisa17 = absensi.selisihMenit(hPagi.pulangMenit, 17 * 60, hPagi.lintasHari);
  ok(sisa17 === -60, '17:00 vs jam pulang 18:00 → sisa −60 menit (harus ditolak)', String(sisa17));
  ok(absensi.teksDurasi(Math.abs(sisa17)) === '1 jam', 'sisa waktu ditulis “1 jam”', absensi.teksDurasi(Math.abs(sisa17)));

  /* Pulang pada shift yang sudah lewat jamnya → diterima (uji di tanggal lampau). */
  const kemarin = waktu.tambahHari(HARI, -1);
  const halLalu = await c.req(`/admin/absensi/jadwal?tanggal=${kemarin}`);
  await c.post('/admin/absensi/jadwal', {
    _csrf: c.csrf(halLalu.text), tanggal: kemarin, [`shift_${andi}`]: String(cari('pagi').id)
  });
  db.prepare(`INSERT INTO absensi (user_id, tanggal, masuk, status, shift_id, keterangan, sumber)
    VALUES (?,?, '08:00', 'hadir', ?, 'tepat waktu', 'karyawan')
    ON CONFLICT(user_id, tanggal) DO UPDATE SET masuk='08:00', status='hadir'`).run(andi, kemarin, cari('pagi').id);
  /* Absen pulang memakai tanggal hari ini (data kemarin) — jadi pakai baris hari ini untuk Andi. */
  await c.post('/admin/absensi/jadwal', {
    _csrf: c.csrf((await c.req(`/admin/absensi/jadwal?tanggal=${HARI}`)).text), tanggal: HARI, [`shift_${andi}`]: String(cari('siang').id)
  });
  db.prepare(`INSERT INTO absensi (user_id, tanggal, masuk, status, shift_id, keterangan, sumber)
    VALUES (?,?, '13:00', 'hadir', ?, 'tepat waktu', 'karyawan')
    ON CONFLICT(user_id, tanggal) DO UPDATE SET masuk='13:00', status='hadir'`).run(andi, HARI, cari('siang').id);
  if (jamSekarang >= 22 * 60) {
    const pulangOk = await c.json('/admin/absensi/api/absen', {
      userId: andi, jenis: 'pulang', tanggal: HARI, lokasi: '-6.9,107.6', foto: FOTO_DATA
    }, tok);
    ok(pulangOk.status === 200, 'absen pulang diterima setelah jam kerja selesai', pulangOk.text.slice(0, 120));
  } else {
    ok(true, 'absen pulang diterima setelah jam kerja selesai (dilewati: jam server belum 22:00)');
  }

  /* ------------------------------------------------- 6) status kehadiran */
  console.log('\n== 6) Status kehadiran: libur, izin, cuti, alpha ==');
  const liburTgl = waktu.tambahHari(HARI, 2);
  await c.post('/admin/absensi/libur', {
    _csrf: tok, tanggal: liburTgl, nama: 'Libur Uji', jenis: 'nasional', berulang: ''
  });
  ok(absensi.hariLibur(liburTgl) !== null, 'hari libur tersimpan & terdeteksi', liburTgl);
  const stLibur = absensi.statusKehadiran(budi, liburTgl);
  ok(stLibur.status === 'libur', 'status pada hari libur = libur');

  const izinTgl = waktu.tambahHari(HARI, 3);
  await c.post('/admin/absensi/izin', {
    _csrf: tok, user_id: String(sari), jenis: 'cuti', tanggal_mulai: izinTgl, tanggal_selesai: izinTgl,
    alasan: 'Acara keluarga', status: 'disetujui'
  });
  const izinSari = absensi.izinPada(sari, izinTgl);
  ok(!!izinSari && izinSari.jenis === 'cuti', 'cuti disetujui terdeteksi', izinSari && izinSari.jenis);
  ok(absensi.statusKehadiran(sari, izinTgl).status === 'cuti', 'status kehadiran = cuti');
  /* Karyawan dengan izin tidak bisa absen */
  const absenIzin = await c.json('/admin/absensi/api/absen', {
    userId: sari, jenis: 'masuk', tanggal: izinTgl, lokasi: '-6.9,107.6', foto: FOTO_DATA
  }, tok);
  ok(absenIzin.status === 400 && /CUTI/i.test(absenIzin.text), 'absen ditolak saat ada cuti disetujui',
    absenIzin.text.slice(0, 130));

  /* Lembur */
  const lemburTgl = HARI;
  await c.post('/admin/absensi/izin', {
    _csrf: tok, user_id: String(budi), jenis: 'lembur', tanggal_mulai: lemburTgl, tanggal_selesai: lemburTgl,
    jam_mulai: '18:00', jam_selesai: '21:00', alasan: 'Pemasangan tambahan', status: 'disetujui'
  });
  ok(absensi.lemburPada(budi, lemburTgl) !== null, 'lembur disetujui tersimpan');

  /* Alpha: karyawan terjadwal tanpa absensi pada hari lampau */
  const tanpaAbsen = waktu.tambahHari(HARI, -3);
  const halTiga = await c.req(`/admin/absensi/jadwal?tanggal=${tanpaAbsen}`);
  await c.post('/admin/absensi/jadwal', {
    _csrf: c.csrf(halTiga.text), tanggal: tanpaAbsen, [`shift_${sari}`]: String(cari('pagi').id)
  });
  const alpha = absensi.tandaiAlpha({ batasHari: 7 });
  ok(alpha.jumlah >= 1, 'tandai alpha mencatat karyawan tanpa absensi', String(alpha.jumlah));
  ok(absensi.statusKehadiran(sari, tanpaAbsen).status === 'alpha', 'status kehadiran = alpha');

  /* ------------------------------------------------ 7) laporan & dashboard */
  console.log('\n== 7) Laporan, performa & dashboard ==');
  const bulan = HARI.slice(0, 7);
  const halLaporan = await c.req(`/admin/absensi/laporan?bulan=${bulan}`);
  ok(halLaporan.status === 200, 'halaman Laporan Absensi terbuka');
  ok(/Laporan Kehadiran/.test(halLaporan.text) && /Performa Karyawan/.test(halLaporan.text),
    'laporan kehadiran & performa tampil');
  ok(/Budi Absensi/.test(halLaporan.text), 'nama karyawan tampil di laporan');
  const csv = await c.req(`/admin/absensi/laporan?bulan=${bulan}&export=1`);
  ok(csv.status === 200 && /text\/csv/.test(csv.headers.get('content-type') || ''), 'export CSV laporan',
    csv.headers.get('content-type'));
  ok(/TOTAL/.test(csv.text) && /Skor performa/.test(csv.text), 'CSV memuat baris TOTAL & kolom skor');

  const halDash = await c.req(`/admin/absensi/dashboard?bulan=${bulan}`);
  ok(halDash.status === 200, 'dashboard kehadiran terbuka');
  const teksDash = halDash.text.replace(/<[^>]+>/g, ' ');
  ok(/Hadir/.test(teksDash) && /Telat/.test(teksDash) && /Pulang cepat/.test(teksDash),
    'dashboard menampilkan hadir, telat, pulang cepat');
  ok(/Alpha/.test(teksDash) && /Izin/.test(teksDash) && /Sakit/.test(teksDash),
    'dashboard menampilkan alpha, izin, sakit');
  ok(/Kehadiran Harian/.test(halDash.text), 'grafik kehadiran harian tampil');
  const rekap = absensi.rekapBulan(bulan);
  ok(rekap.baris.length >= 3, 'rekap berisi semua karyawan', String(rekap.baris.length));
  const bBudi = rekap.baris.find(b => b.id === budi);
  ok(bBudi && bBudi.telat >= 0 && typeof bBudi.skor === 'number', 'rekap per karyawan punya skor performa',
    bBudi && `telat ${bBudi.telat} skor ${bBudi.skor}`);

  /* ------------------------------------------------------- 8) halaman lain */
  console.log('\n== 8) Semua halaman absensi terbuka ==');
  for (const p of ['/admin/absensi', '/admin/absensi/jadwal', '/admin/absensi/dashboard', '/admin/absensi/izin',
    '/admin/absensi/libur', '/admin/absensi/laporan', '/admin/absensi/pengaturan', '/admin/master?tabel=shift']) {
    const res = await c.req(p);
    ok(res.status === 200, `GET ${p} → 200`, String(res.status));
  }
  const halIzin = await c.req('/admin/absensi/izin');
  ok(/Ajukan Cuti/.test(halIzin.text) && /Daftar Pengajuan/.test(halIzin.text), 'halaman izin lengkap');
  const halLibur = await c.req('/admin/absensi/libur');
  ok(/Tambah Hari Libur/.test(halLibur.text), 'halaman hari libur punya form tambah');
  const halSet = await c.req('/admin/absensi/pengaturan');
  ok(/Jam kirim jadwal/.test(halSet.text), 'pengaturan punya isian jam kirim jadwal');

  /* ----------------------------------------------- 9) browser: tombol absen */
  console.log('\n== 9) Browser: tombol Masuk dengan GPS + kamera ==');
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1366, height: 1000 }, locale: 'id-ID',
    geolocation: { latitude: -6.9175, longitude: 107.6191 }, permissions: ['geolocation']
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(BASE + '/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
    await page.goto(BASE + '/admin/absensi', { waitUntil: 'networkidle' });

    ok(await page.locator('.absen-kartu').count() >= 3, 'kartu absensi per karyawan tampil',
      String(await page.locator('.absen-kartu').count()));
    const kartuBudi = page.locator(`.absen-kartu[data-user="${budi}"]`);
    ok(await kartuBudi.count() === 1, 'kartu Budi ada');
    ok(await kartuBudi.locator('[data-absen-masuk]').count() === 1, 'tombol Masuk ada di kartu');
    ok(await kartuBudi.locator('[data-absen-pulang]').count() === 1, 'tombol Pulang ada di kartu');
    await page.screenshot({ path: `${SHOT_DIR}/absensi-kartu.png`, fullPage: false });

    /* Mobile tanpa overflow */
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/admin/absensi', { waitUntil: 'networkidle' });
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'halaman absensi tidak overflow di 390px', JSON.stringify(lebar));

    await page.setViewportSize({ width: 1366, height: 1000 });
    await page.goto(BASE + '/admin/absensi/dashboard', { waitUntil: 'networkidle' });
    ok(await page.locator('.absen-chart').count() === 1, 'grafik kehadiran tampil di dashboard');
    ok(await page.locator('.absen-col').count() >= 28, 'grafik menampilkan kolom per hari',
      String(await page.locator('.absen-col').count()));
    await page.screenshot({ path: `${SHOT_DIR}/absensi-dashboard.png`, fullPage: false });

    await page.goto(BASE + '/admin/absensi/jadwal', { waitUntil: 'networkidle' });
    ok(await page.locator('#tabel-jadwal').count() === 1, 'tabel jadwal kerja tampil');
    ok(await page.locator('#tabel-jadwal select').count() >= 3, 'setiap karyawan punya pilihan shift',
      String(await page.locator('#tabel-jadwal select').count()));
    ok(errors.length === 0, 'tidak ada error JavaScript', errors.slice(0, 3).join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji browser: ' + err.message);
  } finally {
    await browser.close();
  }

  await wa.close();
  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

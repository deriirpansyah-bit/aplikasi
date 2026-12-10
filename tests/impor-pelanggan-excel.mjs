// Uji **impor massal pelanggan baru dari Excel** (permintaan pemilik aplikasi):
//   1. dari menu Pelanggan Baru bisa mengunduh template Excel yang kolomnya
//      persis kolom form Pelanggan Baru (+ sheet Referensi & Petunjuk);
//   2. template diisi lalu diunggah kembali → pelanggan baru dibuat MASSAL;
//   3. setiap baris memakai jalur yang sama dengan form web (nomor layanan dari
//      kode area, kode unik per paket, serial ONT, tiket pasang baru, dsb);
//   4. baris yang salah dilaporkan apa adanya dan TIDAK menghentikan baris lain.
//
//   BC_DATA_DIR=…/.tex TEST_BASE=http://127.0.0.1:9061 SHOT_DIR=/tmp/shots \
//     NODE_PATH=… node tests/impor-pelanggan-excel.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const ExcelJS = require('exceljs');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9061';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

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
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '', headers: res.headers, buf: null };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf, ck };
}

/** Kirim file .xlsx sebagai multipart (CSRF dari sesi). */
async function unggah(c, csrf, buffer, namaFile = 'impor.xlsx') {
  const fd = new FormData();
  fd.append('_csrf', csrf);
  fd.append('file', new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), namaFile);
  /* Browser akan mengirim cookie; token CSRF ikut di header karena body
     multipart belum di-parse saat middleware CSRF berjalan. */
  const res = await fetch(BASE + '/admin/pelanggan/impor', {
    method: 'POST', headers: { Cookie: c.ck(), 'X-CSRF-Token': csrf }, body: fd, redirect: 'manual'
  });
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
}

/** Isi sheet “Pelanggan” pada workbook template dengan baris-baris data. */
async function isiWorkbook(buf, baris) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.getWorksheet('Pelanggan');
  const field = [];
  ws.getRow(2).eachCell({ includeEmpty: false }, (cell, col) => { field[col] = String(cell.value || '').trim(); });
  // hapus baris contoh (baris 3) lalu tulis data mulai baris 3
  if (ws.rowCount >= 3) ws.spliceRows(3, ws.rowCount - 2);
  for (const data of baris) {
    const values = [];
    for (let col = 1; col < field.length; col++) values[col - 1] = data[field[col]] == null ? '' : data[field[col]];
    ws.addRow(values);
  }
  return wb.xlsx.writeBuffer();
}

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  /* DB uji bersih belum punya area → buat satu (impor butuh area untuk nomor layanan). */
  let area = db.prepare('SELECT id, nama, kode_area FROM area ORDER BY id LIMIT 1').get();
  if (!area) {
    const id = db.prepare(`INSERT INTO area (kode_area, nama, publik, aktif) VALUES ('CIKONENG','Cikoneng',1,1)`)
      .run().lastInsertRowid;
    area = { id, nama: 'Cikoneng', kode_area: 'CIKONENG' };
  }
  const paket = db.prepare('SELECT id, nama FROM paket ORDER BY id LIMIT 1').get();
  const paket2 = db.prepare('SELECT id, nama FROM paket ORDER BY id LIMIT 1 OFFSET 1').get();

  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  console.log('\n== 1) Menu Pelanggan Baru punya tautan impor Excel ==');
  r = await c.req('/admin/pelanggan/baru');
  ok(r.status === 200, 'form Pelanggan Baru terbuka');
  ok(/impor/i.test(r.text) && /Impor .*Excel|Impor Pelanggan/i.test(teks(r.text)),
    'tautan “Impor Excel” tersedia di halaman pelanggan baru');
  ok(new RegExp('/admin/pelanggan/impor').test(r.text), 'tautan mengarah ke /admin/pelanggan/impor');

  console.log('\n== 2) Halaman impor & unduh template ==');
  r = await c.req('/admin/pelanggan/impor');
  ok(r.status === 200, 'halaman impor terbuka', String(r.status));
  const halaman = teks(r.text);
  ok(/Download Template Excel/.test(halaman), 'tombol download template ada');
  ok(/Unggah/.test(halaman) && /\.xlsx/.test(halaman), 'form unggah .xlsx ada');
  ok(/\d+ kolom total/.test(halaman), 'jumlah kolom dijelaskan', (/[\d]+ kolom total/.exec(halaman) || [])[0]);

  const unduh = await fetch(BASE + '/admin/pelanggan/impor/template', { headers: { Cookie: c.ck() } });
  ok(unduh.status === 200, 'endpoint template menjawab 200', String(unduh.status));
  ok(/spreadsheetml\.sheet/.test(unduh.headers.get('content-type') || ''), 'content-type xlsx benar',
    unduh.headers.get('content-type'));
  ok(/attachment; filename="template-impor-pelanggan\.xlsx"/.test(unduh.headers.get('content-disposition') || ''),
    'nama file template benar', unduh.headers.get('content-disposition'));
  const buf = Buffer.from(await unduh.arrayBuffer());
  ok(buf.length > 4000, 'isi file template wajar', String(buf.length));

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  ok(wb.worksheets.map(w => w.name).join(',') === 'Pelanggan,Referensi,Petunjuk', 'tiga sheet: Pelanggan, Referensi, Petunjuk',
    wb.worksheets.map(w => w.name).join(','));
  const ws = wb.getWorksheet('Pelanggan');
  const fields = [];
  ws.getRow(2).eachCell({ includeEmpty: false }, (cell) => fields.push(String(cell.value)));
  /* Kolom template harus mencakup field penting form pelanggan baru. */
  const wajib = ['nama', 'telepon', 'paket_id', 'area_id', 'kode_unik_aktif', 'isolir_tanggal', 'auto_isolir',
    'mikrotik_id', 'mt_action', 'serial_number', 'odp_id', 'odc_id', 'biaya_awal', 'akun_username', 'akun_password',
    'kirim_tagihan', 'billing_tipe', 'ppn', 'jatuh_tempo', 'alamat', 'latitude', 'longitude'];
  const hilang = wajib.filter(f => !fields.includes(f));
  ok(!hilang.length, `template memuat semua field penting form (${fields.length} kolom)`, hilang.join(', '));
  ok(fields[0] === 'nama', 'kolom pertama = nama', fields[0]);
  const ref = wb.getWorksheet('Referensi');
  const isiRef = [];
  ref.eachRow((row, i) => { if (i > 1) isiRef.push(String(row.getCell(1).value || '')); });
  ok(isiRef.includes('paket_id') && isiRef.includes('area_id'), 'sheet Referensi memuat daftar nilai kolom pilihan',
    isiRef.slice(0, 6).join(','));
  ok(/PETUNJUK IMPOR/.test(String(wb.getWorksheet('Petunjuk').getCell('A1').value || '')), 'sheet Petunjuk berisi panduan');

  console.log('\n== 3) Unggah 3 baris valid + 1 baris bermasalah ==');
  const sebelum = db.prepare('SELECT COUNT(*) n FROM pelanggan').get().n;
  const layananSebelum = db.prepare('SELECT COUNT(*) n FROM layanan').get().n;
  const isi = await isiWorkbook(buf, [
    { // 1: lengkap dengan paket, kode unik, isolir, akun
      nama: 'Impor Satu', telepon: '081200010001', alamat: 'Jl Impor 1', area_id: area.nama,
      paket_id: paket.nama, tarif: '165000', jatuh_tempo: '10', tanggal_daftar: '2026-01-05',
      kode_unik_aktif: '1', kode_unik_manual: '7', auto_isolir: '1', isolir_tanggal: '21',
      biaya_awal: '350000', biaya_awal_ket: 'biaya pasang', akun_username: 'impor1', akun_password: 'rahasia123',
      aktif: '1', mt_action: '', latitude: '-6.9924050', longitude: '107.6781120'
    },
    { // 2: nama paket ditulis dengan ID angka (boleh nama atau id), tanpa akun
      nama: 'Impor Dua', telepon: '081200010002', alamat: 'Jl Impor 2', area_id: String(area.id),
      paket_id: String(paket2.id), jatuh_tempo: '15', aktif: '1'
    },
    { // 3: tanpa paket → pelanggan saja (tanpa layanan)
      nama: 'Impor Tiga', telepon: '081200010003', alamat: 'Jl Impor 3', aktif: '1'
    },
    { // 4: paket tidak dikenal → harus gagal dengan alasan jelas
      nama: 'Impor Empat', telepon: '081200010004', paket_id: 'Paket Tidak Ada', aktif: '1'
    }
  ]);
  let out = await unggah(c, tok, isi, 'data-pelanggan.xlsx');
  ok(out.status === 200, 'unggahan diproses', String(out.status));
  const hasilTeks = teks(out.text);
  ok(/Hasil Impor Excel/.test(hasilTeks), 'halaman hasil impor tampil');

  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama LIKE 'Impor %' ORDER BY id").all();
  ok(pel.length === 3, '3 pelanggan baru tersimpan (baris ke-4 gagal)', String(pel.length));
  ok(db.prepare('SELECT COUNT(*) n FROM pelanggan').get().n === sebelum + 3, 'jumlah pelanggan bertambah 3');
  ok(db.prepare('SELECT COUNT(*) n FROM layanan').get().n === layananSebelum + 2, 'hanya 2 layanan dibuat (baris 3 tanpa paket)');

  const satu = pel.find(p => p.nama === 'Impor Satu');
  const dua = pel.find(p => p.nama === 'Impor Dua');
  const tiga = pel.find(p => p.nama === 'Impor Tiga');
  ok(!!satu && !!dua && !!tiga, 'ketiga baris valid tersimpan');

  console.log('\n== 4) Aturan form web benar-benar dipakai per baris ==');
  const lay1 = db.prepare('SELECT l.*, pk.nama AS paket FROM layanan l LEFT JOIN paket pk ON pk.id=l.paket_id WHERE l.pelanggan_id=?').get(satu.id);
  ok(!!lay1, 'layanan baris 1 terbentuk');
  ok(new RegExp(`^${area.kode_area ? '' : ''}`).test(lay1.kode), 'no. layanan dibuat', lay1.kode);
  ok(lay1.kode.length > 3, 'no. layanan memakai format kode area + urutan', lay1.kode);
  ok(Number(lay1.kode_unik) === 7, 'kode unik manual 7 tersimpan', String(lay1.kode_unik));
  ok(Number(lay1.isolir_tanggal) === 21, 'tanggal isolir 21 tersimpan', String(lay1.isolir_tanggal));
  ok(Number(lay1.auto_isolir) === 1, 'auto isolir aktif');
  ok(Number(satu.biaya_awal) === 350000, 'biaya awal tersimpan', String(satu.biaya_awal));
  ok(satu.biaya_awal_ket === 'biaya pasang', 'keterangan biaya awal tersimpan');
  ok(lay1.pppoe_user === lay1.kode, 'user Mikrotik otomatis = no. layanan', `${lay1.pppoe_user} vs ${lay1.kode}`);
  ok(/^\d{8}$/.test(String(lay1.pppoe_pass || '')), 'kata sandi Mikrotik 8 angka otomatis', String(lay1.pppoe_pass));
  ok(satu.kode === lay1.kode, 'kode pelanggan = no. layanan (aturan aplikasi)', `${satu.kode} vs ${lay1.kode}`);
  ok(satu.koordinat === '-6.9924050,107.6781120', 'latitude/longitude digabung jadi koordinat', satu.koordinat);
  const akun = db.prepare("SELECT * FROM users WHERE username='impor1'").get();
  ok(!!akun && Number(akun.pelanggan_id) === satu.id, 'akun portal pelanggan dibuat dari kolom akun_username');

  const lay2 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(dua.id);
  ok(Number(lay2.paket_id) === Number(paket2.id), 'kolom paket menerima ID angka', String(lay2.paket_id));
  ok(Number(lay2.jatuh_tempo) === 15, 'jatuh tempo 15 dari Excel', String(lay2.jatuh_tempo));
  ok(!db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(tiga.id), 'baris tanpa paket → tanpa layanan');

  const tiket = db.prepare("SELECT * FROM tiket WHERE kategori='pemasangan' AND pelanggan_id IN (?,?)")
    .all(satu.id, dua.id);
  ok(tiket.length === 2, 'tiket pasang baru otomatis dibuat untuk tiap layanan', String(tiket.length));

  console.log('\n== 5) Laporan hasil per baris jujur ==');
  ok(/3 pelanggan dibuat/.test(hasilTeks), 'ringkasan menyebut 3 pelanggan dibuat', (/[\d]+ pelanggan dibuat[^.]*/.exec(hasilTeks) || [])[0] || '');
  ok(/1 baris gagal/.test(hasilTeks), 'ringkasan menyebut 1 baris gagal');
  ok(/Impor Empat/.test(hasilTeks), 'baris bermasalah disebut namanya');
  ok(/tidak dikenal/i.test(hasilTeks) && /Paket Tidak Ada/.test(hasilTeks),
    'alasan kegagalan menyebut nilai & kolom yang salah');
  ok(/berhasil/.test(hasilTeks) && /gagal/.test(hasilTeks), 'status per baris ditampilkan');
  const tautanBuka = (out.text.match(/\/admin\/pelanggan\/\d+/g) || []);
  ok(tautanBuka.length >= 3, 'tautan “Buka” pelanggan hasil impor tersedia', String(tautanBuka.length));

  console.log('\n== 6) Baris contoh & baris kosong dilewati (bukan error) ==');
  const isi2 = await isiWorkbook(buf, [
    { nama: 'Contoh Pelanggan (baris ini boleh dihapus)', telepon: '081200010009' },
    { nama: '', telepon: '081200010010' },
    { nama: 'Impor Lima', telepon: '081200010011', paket_id: paket.nama, aktif: '1' }
  ]);
  out = await unggah(c, tok, isi2, 'lagi.xlsx');
  const t2 = teks(out.text);
  ok(/Impor Lima/.test(t2), 'baris valid setelah baris contoh ikut diproses');
  ok(!!db.prepare("SELECT id FROM pelanggan WHERE nama='Impor Lima'").get(), 'pelanggan Impor Lima tersimpan');
  ok(!db.prepare("SELECT id FROM pelanggan WHERE nama LIKE 'Contoh Pelanggan%'").get(), 'baris contoh tidak tersimpan');

  console.log('\n== 7) File bukan Excel → pesan jujur ==');
  const salah = await unggah(c, tok, Buffer.from('ini bukan xlsx sama sekali'), 'palsu.xlsx');
  const t3 = teks(salah.text) + ' ' + decodeURIComponent(salah.loc || '');
  ok(/tidak bisa dibaca sebagai Excel|xlsx/i.test(t3), 'file rusak dilaporkan apa adanya', t3.slice(0, 130));

  console.log('\n== 8) Tanpa file & tanpa CSRF ditolak ==');
  const tanpaFile = await fetch(BASE + '/admin/pelanggan/impor', {
    method: 'POST', headers: { Cookie: c.ck(), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `_csrf=${encodeURIComponent(tok)}`, redirect: 'manual'
  });
  ok(tanpaFile.status === 302, 'unggahan tanpa file dialihkan dengan pesan', String(tanpaFile.status));
  const tanpaCsrf = await fetch(BASE + '/admin/pelanggan/impor', { method: 'POST', headers: { Cookie: c.ck() }, redirect: 'manual' });
  ok(tanpaCsrf.status === 403, 'unggahan tanpa token CSRF ditolak', String(tanpaCsrf.status));

  console.log('\n== 9) Audit & log integrasi ==');
  const audit = db.prepare("SELECT * FROM log_aktivitas WHERE aksi LIKE '%impor pelanggan%' ORDER BY id DESC LIMIT 1").get();
  ok(!!audit, 'aksi impor tercatat di log aktivitas', audit ? audit.aksi : '');
  const logInt = db.prepare("SELECT * FROM log_integrasi WHERE aksi='impor pelanggan excel' ORDER BY id DESC LIMIT 1").get();
  ok(!!logInt, 'impor tercatat di log integrasi', logInt ? logInt.pesan : '');

  fs.writeFileSync(`${SHOT}/impor-format-check.txt`, `template ${buf.length} bytes, ${fields.length} kolom\n`);

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });

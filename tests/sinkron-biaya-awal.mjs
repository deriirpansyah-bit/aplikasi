// Uji 3 permintaan lanjutan:
//  1) Isolir dieksekusi **TEPAT pada Tanggal Isolir bulan berjalan** — contoh:
//     pelanggan baru daftar 20 Nov dengan Tanggal Isolir 21 → diisolir 21 Nov
//     (bukan H+1), berulang setiap tanggal 21, hanya bila tagihan belum lunas.
//  2) Menu **Billing → Invoice → Sinkronisasi**: mengeksekusi isolir untuk SEMUA
//     layanan yang lewat tanggal isolir (termasuk eksisting / layanan lama).
//  3) **Biaya Awal** pada form pelanggan baru (Data Pelanggan) + variabel pesan
//     WhatsApp {biayaawal} / {biayaawalket} yang ikut terkirim ke grup Pasang Baru.
//
//   BC_DATA_DIR=…/.tsb2 TEST_BASE=http://127.0.0.1:6870 FAKE_WA_PORT=29531 node tests/sinkron-biaya-awal.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6870';
const DATA_DIR = process.env.BC_DATA_DIR;
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 29531);
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;
const isolir = require('../src/lib/isolir.js');
const notif = require('../src/lib/notif.js');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-SB-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (String(req.headers.authorization || '') !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        if (!body.to) return kirim(406, { success: false, message: 'The to field is required.' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device SB' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [{ id: 1, name: 'Device SB', status: 'connected' }] });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ server, state, close: () => new Promise(x => server.close(x)) })));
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
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hariIni = new Date(); hariIni.setHours(0, 0, 0, 0);
const geser = (n) => { const d = new Date(hariIni); d.setDate(d.getDate() + n); return d; };
const GRUP_PASANG = '120363000000000901@g.us';

const run = async () => {
  const vendor = await mulaiVendor();
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);
  const paketId = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get().id;
  const setSet = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

  /* Akun WhatsApp + jendela kirim 24 jam disiapkan SEBELUM data uji dibuat.
     Kalau tidak, notifikasi tagihan dari blok awal bisa masuk antrian (di luar jam
     kirim) dan — karena antrian dijaga urut — memblokir kiriman grup berikutnya. */
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'CS SB', nomor: '628100000901', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`
  });
  setSet('jadwal.pesan.whatsapp.aktif', '1');
  setSet('jadwal.pesan.whatsapp.interval_menit', '0');
  setSet('jadwal.pesan.whatsapp.limit', '500');
  setSet('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet('jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSet('jadwal.pesan.whatsapp.terakhir', '');

  /* =============================== 1) eksekusi tepat tanggal isolir =============== */
  console.log('\n== 1) Isolir dieksekusi TEPAT pada tanggal isolir (bulan berjalan) ==');
  // Contoh permintaan: pelanggan baru daftar 20 Nov, tanggal isolir 21 → isolir 21 Nov.
  // Diuji dengan tanggal nyata: jatuh tempo = hari ini, tanggal isolir = hari ini juga.
  const tanggalHariIni = hariIni.getDate();
  const T = (l, due) => isolir.tanggalIsolirLayanan(l, due);
  const dueHariIni = ymd(hariIni);
  ok(T({ isolir_tanggal: tanggalHariIni, maks_hari_isolir: 0 }, dueHariIni) === dueHariIni,
    `tanggal isolir ${tanggalHariIni} = jatuh tempo hari ini → tanggal isolir HARI INI`, T({ isolir_tanggal: tanggalHariIni }, dueHariIni));

  const pelBaru = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, biaya_awal, tanggal_daftar, aktif, created_at)
    VALUES ('sb-baru', 'Pelanggan Tepat Tanggal', '081200000901', 'Jl. Tepat', 350000, ?, 1, ?)`)
    .run(dueHariIni, new Date().toISOString()).lastInsertRowid;
  const layBaru = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, alamat, tarif, tanggal_aktif, jatuh_tempo,
      status, auto_isolir, maks_hari_isolir, isolir_tanggal, aksi_isolir, pppoe_user)
    VALUES ('sb-001', ?, ?, 'Jl. Tepat', 200000, ?, ?, 'aktif', 1, 0, ?, 'change-profile', 'sb001')`)
    .run(pelBaru, paketId, dueHariIni, tanggalHariIni, tanggalHariIni).lastInsertRowid;
  const tagBaru = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin,
      diskon, denda, total, dibayar, jatuh_tempo, status, created_at, catatan)
    VALUES ('INV/SB/001', ?, ?, ?, 200000, 0, 0, 0, 0, 200000, 0, ?, 'belum', ?, 'uji tepat tanggal')`)
    .run(pelBaru, layBaru, dueHariIni.slice(0, 7), dueHariIni, new Date().toISOString()).lastInsertRowid;
  ok(!!tagBaru, 'tagihan pelanggan baru (jatuh tempo hari ini) dibuat');

  const kand = isolir.kandidat();
  const rowBaru = kand.find(x => x.kode === 'sb-001');
  ok(!!rowBaru, 'layanan masuk kandidat isolir', JSON.stringify(kand.map(x => x.kode)));
  ok(rowBaru && rowBaru.tanggal_isolir === dueHariIni, 'tanggal isolir = HARI INI', rowBaru && rowBaru.tanggal_isolir);
  ok(rowBaru && rowBaru.tiba === true, 'ditandai “tiba” (bukan menunggu H+1)');
  ok(rowBaru && rowBaru.siap === true, 'SUDAH SIAP diisolir pada tanggal isolir itu sendiri (bug lama: H+1)');

  // Sehari sebelum tanggal isolir → belum siap.
  const besok = geser(1);
  const kemarin = geser(-1);
  const layNanti = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, alamat, tarif, tanggal_aktif, jatuh_tempo,
      status, auto_isolir, maks_hari_isolir, isolir_tanggal, aksi_isolir, pppoe_user)
    VALUES ('sb-002', ?, ?, 'Jl. Tepat', 200000, ?, ?, 'aktif', 1, 0, ?, 'change-profile', 'sb002')`)
    .run(pelBaru, paketId, ymd(kemarin), kemarin.getDate(), besok.getDate()).lastInsertRowid;
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon, denda,
      total, dibayar, jatuh_tempo, status, created_at, catatan)
    VALUES ('INV/SB/002', ?, ?, '2019-11', 200000, 0, 0, 0, 0, 200000, 0, ?, 'belum', ?, 'uji besok')`)
    .run(pelBaru, layNanti, ymd(kemarin), new Date().toISOString());
  const rowNanti = isolir.kandidat().find(x => x.kode === 'sb-002');
  ok(rowNanti && rowNanti.siap === false, 'tanggal isolir besok → BELUM siap (tidak diisolir lebih awal)',
    JSON.stringify(rowNanti && { jadwal: rowNanti.tanggal_isolir, siap: rowNanti.siap }));

  r = await c.req('/admin/billing/isolir');
  tok = c.csrf(r.text);
  ok(/tanggal isolir sudah tiba/.test(teks(r.text)), 'halaman isolir menyebut “tanggal isolir sudah tiba”');
  r = await c.post('/admin/billing/isolir/jalankan', { _csrf: tok });
  ok(/layanan diisolir/.test(loc(r)), 'isolir dijalankan', loc(r).slice(0, 120));
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(layBaru).status === 'isolir',
    'layanan dengan tanggal isolir HARI INI menjadi isolir (bukan menunggu besok)');
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(layNanti).status === 'aktif',
    'layanan dengan tanggal isolir besok tetap aktif');

  /* 1b) Alur NYATA dari FORM pelanggan baru: daftar hari ini dengan Tanggal Isolir
     hari ini juga → invoice periode berjalan otomatis dibuat & layanan diisolir
     pada tanggal itu (persis contoh permintaan: daftar 20 Nov, isolir 21 Nov). */
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Form Tepat Tanggal', telepon: '081200000905', alamat: 'Jl. Form',
    paket_id: String(paketId), tarif: '175000', jatuh_tempo: String(tanggalHariIni), aktif: '1',
    tanggal_daftar: dueHariIni, auto_isolir: '1', maks_hari_isolir: '0',
    isolir_tanggal: String(tanggalHariIni), aksi_isolir: 'change-profile',
    /* “Buat Tagihan Saat Simpan” DICENTANG = pengecualian aturan bulan berikutnya:
       tagihan periode berjalan sudah dibuat saat menyimpan, jadi jadwal isolir
       tetap memakai bulan berjalan (aturan lama). */
    buat_tagihan_saat_simpan: '1',
    kirim_tagihan: '1', kode_unik_aktif: '0'
  });
  const pelForm = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(!!pelForm, 'pelanggan baru dari form tersimpan', loc(r).slice(0, 120));
  const layForm = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pelForm);
  const tagForm = db.prepare("SELECT * FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')").get(layForm.id);
  ok(!!tagForm, 'invoice periode berjalan otomatis dibuat saat pelanggan baru disimpan', String(!!tagForm));
  ok(tagForm && tagForm.jatuh_tempo === dueHariIni, 'jatuh tempo invoice = tanggal pendaftaran (hari ini)',
    tagForm && tagForm.jatuh_tempo);
  const kandidatForm = isolir.kandidat().find(x => x.id === layForm.id);
  ok(kandidatForm && kandidatForm.siap === true,
    'layanan langsung siap diisolir pada tanggal isolir (bulan berjalan)',
    JSON.stringify(kandidatForm && { jadwal: kandidatForm.tanggal_isolir, siap: kandidatForm.siap }));
  r = await c.req('/admin/billing/isolir');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/isolir/jalankan', { _csrf: tok });
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(layForm.id).status === 'isolir',
    'alur form: layanan dieksekusi isolir pada tanggal isolir yang diisi');

  // Setelah lunas, tanggal isolir lewat pun tidak mengisolir lagi.
  db.prepare("UPDATE tagihan SET status='lunas', dibayar=total WHERE id = ?").run(tagBaru);
  db.prepare("UPDATE layanan SET status='aktif' WHERE id = ?").run(layBaru);
  ok(!isolir.kandidat().find(x => x.kode === 'sb-001' && x.siap), 'tagihan lunas → tidak diisolir meski tanggal isolir lewat');

  /* =============================== 2) menu Sinkronisasi =========================== */
  console.log('\n== 2) Menu Billing → Invoice → Sinkronisasi (termasuk layanan eksisting) ==');
  r = await c.req('/admin/tagihan');
  ok(r.status === 200, 'halaman tagihan 200', String(r.status));
  ok(/tab=sinkronisasi/.test(r.text) && />Sinkronisasi</.test(r.text), 'tab “Sinkronisasi” ada di halaman Tagihan/Invoice');
  ok(/Sinkronisasi Isolir/.test(teks((await c.req('/admin')).text)), 'menu sidebar “Sinkronisasi Isolir” ada');

  // Layanan EKSISTING: dibuat sebelum fitur Tanggal Isolir (isolir_tanggal = 0, auto isolir 0),
  // tagihan lama belum lunas → harus ikut terisolir lewat sinkronisasi.
  const pelLama = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, tanggal_daftar, aktif, created_at)
    VALUES ('sb-lama', 'Pelanggan Eksisting', '081200000902', 'Jl. Lama', '2023-01-05', 1, ?)`)
    .run(new Date().toISOString()).lastInsertRowid;
  const layLama = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, alamat, tarif, tanggal_aktif, jatuh_tempo,
      status, auto_isolir, maks_hari_isolir, isolir_tanggal, aksi_isolir, pppoe_user)
    VALUES ('sb-lama-001', ?, ?, 'Jl. Lama', 150000, '2023-01-05', 10, 'aktif', 0, 0, 0, 'change-profile', 'sblama')`)
    .run(pelLama, paketId).lastInsertRowid;
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon, denda,
      total, dibayar, jatuh_tempo, status, created_at, catatan)
    VALUES ('INV/SB/003', ?, ?, '2023-01', 150000, 0, 0, 0, 0, 150000, 0, ?, 'belum', ?, 'eksisting')`)
    .run(pelLama, layLama, ymd(geser(-40)), new Date().toISOString());

  r = await c.req('/admin/tagihan?tab=sinkronisasi');
  ok(r.status === 200, 'tab sinkronisasi terbuka', String(r.status));
  const hal = teks(r.text);
  ok(/Sinkronisasi Isolir/.test(hal), 'judul halaman Sinkronisasi Isolir tampil');
  ok(/termasuk layanan eksisting/i.test(hal), 'penjelasan menyebut termasuk layanan eksisting');
  ok(/Auto Isolir = Tidak/.test(hal), 'bagian layanan Auto Isolir = Tidak ditampilkan');
  ok(/Sinkronisasi sekarang/.test(r.text), 'tombol “Sinkronisasi sekarang” tersedia');
  ok(/name="termasuk_nonaktif"/.test(r.text) && /name="buka_lunas"/.test(r.text),
    'opsi “ikutkan Auto Isolir = Tidak” & “buka isolir yang sudah lunas” tersedia');
  ok(/sb-lama-001/.test(hal), 'layanan eksisting (Auto Isolir = Tidak) tampil di daftar', 'sb-lama-001');

  // Sinkronisasi TANPA opsi → layanan Auto Isolir = Tidak tidak diproses.
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/sinkronisasi', { _csrf: tok, termasuk_nonaktif: '0', buka_lunas: '0' });
  ok(r.status === 302 && /tab=sinkronisasi/.test(loc(r)), 'sinkronisasi dijalankan & kembali ke tab-nya', loc(r).slice(0, 140));
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(layLama).status === 'aktif',
    'tanpa opsi: layanan Auto Isolir = Tidak tetap aktif');

  // Dengan opsi → layanan eksisting ikut terisolir.
  r = await c.req('/admin/tagihan?tab=sinkronisasi');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/sinkronisasi', { _csrf: tok, termasuk_nonaktif: '1', buka_lunas: '1' });
  ok(/Sinkronisasi selesai/.test(loc(r)), 'sinkronisasi melaporkan hasil nyata', loc(r).slice(0, 200));
  ok(/1 layanan diisolir/.test(loc(r)), 'pesan menyebut jumlah layanan yang diisolir', loc(r).slice(0, 160));
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(layLama).status === 'isolir',
    'layanan EKSISTING ikut diisolir lewat menu Sinkronisasi');
  ok(db.prepare('SELECT * FROM isolir_riwayat WHERE layanan_id = ? ORDER BY id DESC').get(layLama),
    'riwayat isolir layanan eksisting tercatat');
  ok(db.prepare("SELECT COUNT(*) c FROM log_aktivitas WHERE aksi='sinkronisasi isolir'").get().c >= 1,
    'sinkronisasi tercatat di audit log');

  // Sinkronisasi juga membuka isolir yang sudah lunas.
  db.prepare("UPDATE tagihan SET status='lunas', dibayar=total WHERE layanan_id = ?").run(layLama);
  r = await c.req('/admin/tagihan?tab=sinkronisasi');
  ok(/sb-lama-001/.test(teks(r.text)), 'layanan lunas tapi masih isolir tampil di bagian “perlu dibuka”');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/sinkronisasi', { _csrf: tok, termasuk_nonaktif: '1', buka_lunas: '1' });
  ok(/isolir dibuka/.test(loc(r)), 'pesan menyebut isolir dibuka', loc(r).slice(0, 200));
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(layLama).status === 'aktif',
    'layanan yang sudah lunas diaktifkan kembali oleh sinkronisasi');

  /* =============================== 3) Biaya Awal ================================= */
  console.log('\n== 3) Biaya Awal pada Data Pelanggan + variabel WhatsApp ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  ok(/name="biaya_awal"/.test(r.text) && /id="f-biaya_awal"/.test(r.text),
    'form pelanggan baru punya input biaya awal');
  ok(/name="biaya_awal_ket"/.test(r.text), 'form punya keterangan biaya awal');
  ok(/Biaya Awal/.test(teks(r.text)), 'judul blok “Biaya Awal” tampil di Data Pelanggan');
  ok(/\{biayaawal\}/.test(teks(r.text)), 'petunjuk menyebut variabel {biayaawal}');

  // akun WA + grup pasang baru agar pesan benar-benar dikirim
  // (akun & jendela kirim sudah disiapkan di awal test)
  const grup = db.prepare('SELECT id FROM wa_grup ORDER BY id LIMIT 1').get();
  db.prepare('UPDATE wa_grup SET nama = ?, id_grup = ?, tujuan = ?, status = 1 WHERE id = ?')
    .run('Grup Pasang Baru', GRUP_PASANG, 'pasang-baru', grup.id);
  setSet('wa.otomatis.pelanggan_baru_grup', '1');
  setSet('wa.tpl.pelanggan_baru_grup', 'pendaftar_baru_grup');
  setSet('wa.tujuan.pelanggan_baru_grup', 'pasang-baru');

  /* Template grup pasang baru sekarang `pendaftar_baru_grup` (template lama
     `tiket_pasang_grup` sudah dihapus sesuai permintaan pemilik aplikasi). */
  const tplPasang = db.prepare("SELECT isi FROM wa_template WHERE kode='pendaftar_baru_grup'").get().isi;
  ok(/\{biayaawal\}/.test(tplPasang), 'template grup Pasang Baru memuat variabel {biayaawal}');

  r = await c.req('/admin/integrasi/whatsapp/template?tpl=pendaftar_baru_grup');
  ok(/data-var="\{biayaawal\}"/.test(r.text), 'daftar variabel di halaman Template Pesan memuat {biayaawal}');
  ok(/data-var="\{biayaawalket\}"/.test(r.text), 'daftar variabel memuat {biayaawalket}');
  ok(/350\.000/.test(teks(r.text)), 'pratinjau template menampilkan contoh biaya awal (350.000)');

  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, wa_form: '1', kirim_wa_grup: '1', kirim_wa_pelanggan: '0',
    nama: 'Pelanggan Biaya Awal', telepon: '081200000903', alamat: 'Jl. Biaya Awal', paket_id: String(paketId),
    tarif: '250000', jatuh_tempo: '10', aktif: '1', tanggal_daftar: ymd(geser(-5)),
    auto_isolir: '1', maks_hari_isolir: '0', isolir_tanggal: '21', aksi_isolir: 'change-profile',
    biaya_awal: '350000', biaya_awal_ket: 'biaya pasang + kabel 50 m', kode_unik_aktif: '0', kirim_tagihan: '0'
  });
  const pelBiaya = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(r.status === 302 && !!pelBiaya, 'pelanggan dengan biaya awal tersimpan', loc(r).slice(0, 140));
  const rowPel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelBiaya);
  ok(Number(rowPel.biaya_awal) === 350000, 'biaya awal tersimpan di data pelanggan', String(rowPel.biaya_awal));
  ok(rowPel.biaya_awal_ket === 'biaya pasang + kabel 50 m', 'keterangan biaya awal tersimpan', rowPel.biaya_awal_ket);

  const pesan = vendor.state.terkirim.filter(m => m.to === GRUP_PASANG).map(m => m.body);
  ok(pesan.length === 1, '1 pesan terkirim ke grup Pasang Baru', String(pesan.length));
  const isi = pesan[0] || '';
  ok(/Biaya awal: Rp 350\.000/.test(isi), 'pesan grup memuat biaya awal (Rp 350.000)', isi.replace(/\n/g, ' | ').slice(0, 200));
  ok(/Pelanggan Biaya Awal/.test(isi), 'pesan grup tetap memuat data pelanggan baru');

  r = await c.req(`/admin/pelanggan/${pelBiaya}`);
  ok(/350\.000/.test(teks(r.text)), 'detail pelanggan menampilkan biaya awal');
  ok(/biaya pasang \+ kabel 50 m/.test(teks(r.text)), 'detail pelanggan menampilkan keterangan biaya awal');

  r = await c.req(`/admin/pelanggan/${pelBiaya}/edit`);
  tok = c.csrf(r.text);
  ok(/name="biaya_awal"[^>]*value="350000"/.test(r.text.replace(/\n\s*/g, ' ')) ||
    /name="biaya_awal"[^>]*value="350000"/.test(r.text), 'form edit pelanggan menampilkan biaya awal tersimpan');
  r = await c.post(`/admin/pelanggan/${pelBiaya}`, {
    _csrf: tok, nama: 'Pelanggan Biaya Awal', tanggal_daftar: ymd(geser(-5)), aktif: '1',
    biaya_awal: '425000', biaya_awal_ket: 'pasang + kabel 80 m'
  });
  const rowEdit = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelBiaya);
  ok(Number(rowEdit.biaya_awal) === 425000, 'biaya awal bisa diubah dari form edit', String(rowEdit.biaya_awal));
  ok(rowEdit.biaya_awal_ket === 'pasang + kabel 80 m', 'keterangan biaya awal ikut diperbarui', rowEdit.biaya_awal_ket);

  // Variabel & nilai jujur
  const v = notif.variabel({ pelanggan: { biaya_awal: 425000, biaya_awal_ket: 'pasang + kabel 80 m' }, layanan: {} });
  ok(v.biayaawal === '425.000', 'variabel {biayaawal} = angka terformat', v.biayaawal);
  ok(v.biayaawalket === 'pasang + kabel 80 m', 'variabel {biayaawalket} terisi', v.biayaawalket);
  ok(notif.variabel({ pelanggan: {}, layanan: {} }).biayaawal === '0', 'pelanggan tanpa biaya awal → 0 (tidak kosong)');
  ok(notif.render('Awal: Rp {biayaawal}', v) === 'Awal: Rp 425.000', 'render template dua gaya tetap bekerja');

  // Migrasi template lama: menambahkan baris tanpa merusak isi lama.
  const LAMA = '[PASANG BARU]\nNama: {nama}\nAlamat: {address}';
  db.prepare("UPDATE wa_template SET isi = ? WHERE kode = 'pendaftar_baru_grup'").run(LAMA);
  db.prepare("DELETE FROM settings WHERE key IN ('migrasi.template_biaya_awal','migrasi.template_biaya_awal_grup')").run();
  const hasil = require('../src/db.js').migrasiTemplateBiayaAwal();
  const baru = db.prepare("SELECT isi FROM wa_template WHERE kode='pendaftar_baru_grup'").get().isi;
  ok(hasil.diubah === 1, 'migrasi template melaporkan 1 template diubah', JSON.stringify(hasil));
  ok(baru.startsWith(LAMA), 'isi template lama tidak diubah', baru.slice(0, 40));
  ok(/\nBiaya awal: Rp \{biayaawal\}$/.test(baru), 'baris biaya awal ditambahkan di akhir', JSON.stringify(baru.slice(-40)));
  ok(require('../src/db.js').migrasiTemplateBiayaAwal().diubah === 0, 'migrasi idempoten (tidak dobel)');

  await vendor.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

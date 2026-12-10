// Uji penambahan pada form EDIT LAYANAN (form ringkas /admin/layanan/:id/edit):
//  1) Kode Unik aktif/nonaktif + Nomor Kode Unik terisi otomatis melanjutkan nomor terakhir.
//  2) Penyesuaian Jatuh Tempo (tetap / menyesuaikan tanggal bayar).
//  3) Bulan Jatuh Tempo (sesuai periode / bulan berikutnya).
//  4) PPN, Kirim Tagihan, Diskon.
//  5) Isolir: Auto Isolir, Maks. Hari Isolir, Aksi.
// Semua field harus BERFUNGSI sama seperti form pelanggan baru — bukan hanya tampil.
//
// Butuh DB bersih + vendor WhatsApp tiruan (untuk uji "Kirim Tagihan"):
//   BC_DATA_DIR=.../.tel TEST_BASE=http://127.0.0.1:6702 node tests/edit-layanan-billing.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = process.env.TEST_BASE || 'http://127.0.0.1:6702';
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 28961);
if (!process.env.BC_DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-EL-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (String(req.headers.authorization || '') !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device EL' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [] });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ server, state, close: () => new Promise(x => server.close(x)) })));
}

function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(B + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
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
const hariIni = new Date().toISOString().slice(0, 10);
const periode = hariIni.slice(0, 7);
const setSet = (k, v) => db.prepare("INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v));

async function run() {
  const vendor = await mulaiVendor();
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');

  setSet('jadwal.pesan.whatsapp.aktif', '1');
  setSet('jadwal.pesan.whatsapp.interval_menit', '0');
  setSet('jadwal.pesan.whatsapp.limit', '500');
  setSet('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet('jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSet('jadwal.pesan.whatsapp.terakhir', '');
  setSet('wa.otomatis.tagihan_baru', '1');
  setSet('wa.tpl.tagihan_baru', 'tagihan_baru');
  setSet('billing.pajak_persen', '11');

  let r = await c.req('/admin/integrasi/whatsapp');
  let tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'CS EL', nomor: '628100000001', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`
  });

  /* data uji: area + pelanggan + 2 layanan (kode unik terpakai 1..3) */
  const areaId = db.prepare("INSERT INTO area (kode_area, nama, publik, aktif) VALUES ('EL01','Area EL',1,1)").run().lastInsertRowid;
  const pelId = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, area_id, tanggal_daftar, aktif, created_at)
    VALUES ('el00001','Pelanggan Edit Layanan','081200000771','Jl. Edit 1',?,?,1,?)`).run(areaId, hariIni, new Date().toISOString()).lastInsertRowid;
  const buatLayanan = (kode, ekstra = {}) => db.prepare(`INSERT INTO layanan
    (kode, pelanggan_id, paket_id, area_id, tarif, diskon, tanggal_aktif, jatuh_tempo, status, kode_unik, kode_unik_aktif,
     auto_isolir, maks_hari_isolir, aksi_isolir, ppn, kirim_tagihan, bulan_jatuh_tempo, penyesuaian_jatuh_tempo)
    VALUES (?,?,1,?,?,?,?,?, 'aktif', ?,?,?,?,?,?,?,?,?)`).run(
    kode, pelId, areaId, ekstra.tarif == null ? 150000 : ekstra.tarif, ekstra.diskon || 0, hariIni,
    ekstra.jatuh_tempo || 10, ekstra.kode_unik == null ? 1 : ekstra.kode_unik, ekstra.kode_unik_aktif == null ? 1 : ekstra.kode_unik_aktif,
    ekstra.auto_isolir == null ? 1 : ekstra.auto_isolir, ekstra.maks_hari_isolir || 0, ekstra.aksi_isolir || 'change-profile',
    ekstra.ppn || 0, ekstra.kirim_tagihan == null ? 1 : ekstra.kirim_tagihan,
    ekstra.bulan_jatuh_tempo || 'sesuai-periode', ekstra.penyesuaian_jatuh_tempo || 'tetap').lastInsertRowid;
  const layId = buatLayanan('el00001', { kode_unik: 1 });
  buatLayanan('el00002', { kode_unik: 2 });
  buatLayanan('el00003', { kode_unik: 3 });

  /* ============================================ 1) FORM MENAMPILKAN FIELD */
  console.log('\n== 1) Field baru tampil di form Edit Layanan ==');
  r = await c.req(`/admin/layanan/${layId}/edit`);
  ok(r.status === 200, 'form edit layanan 200', String(r.status));
  const html = r.text;
  for (const [label, pola] of [
    ['kode unik aktif/nonaktif', /name="kode_unik_aktif"/],
    ['nomor kode unik', /name="kode_unik_manual"/],
    ['penyesuaian jatuh tempo', /name="penyesuaian_jatuh_tempo"/],
    ['bulan jatuh tempo', /name="bulan_jatuh_tempo"/],
    ['ppn', /name="ppn"/],
    ['kirim tagihan', /name="kirim_tagihan"/],
    ['diskon', /name="diskon"/],
    ['auto isolir', /name="auto_isolir"/],
    ['maks hari isolir', /name="maks_hari_isolir"/],
    ['aksi isolir', /name="aksi_isolir"/],
    ['kartu Billing & Kode Unik', /Billing &amp; Kode Unik/],
    ['kartu Isolir', /<h2>Isolir<\/h2>/]
  ]) ok(pola.test(html), 'field ' + label + ' ada');
  ok((html.match(/name="diskon"/g) || []).length === 1, 'field diskon tidak dobel');
  ok(/value="1"[^>]*selected[^>]*>Aktif/.test(html) || /<option value="1" selected>Aktif<\/option>/.test(html), 'kode unik aktif terpilih sesuai data');
  ok(/name="kode_unik_manual"[^>]*value="1"/.test(html), 'nomor kode unik terisi nomor yang tersimpan');
  ok(/melanjutkan nomor terakhir/.test(html), 'petunjuk "melanjutkan nomor terakhir" tampil');
  ok(/<option value="1" selected>Ya<\/option>/.test(html), 'Auto Isolir "Ya" terpilih');
  ok(/Menyesuaikan tanggal bayar/.test(html) && /Bulan Berikutnya/.test(html), 'pilihan jatuh tempo lengkap');
  ok(/assets\/js\/kode-unik\.js/.test(html), 'script bantu kode unik dimuat');

  /* Nomor kode unik dipisah PER PAKET: layanan uji di atas semuanya paket 1,
     jadi paket 1 melanjutkan 1,2,3 → 4 (paket lain punya urutan sendiri). */
  r = await c.req('/admin/api/kode-unik?paket_id=1');
  let kodeRes = {};
  try { kodeRes = JSON.parse(r.text); } catch (e) { /* diabaikan */ }
  ok(kodeRes.ok && Number(kodeRes.kode) === 4 && Number(kodeRes.terakhir) === 3,
    'nomor kode unik paket 1 melanjutkan nomor terakhir (1,2,3 → 4)', JSON.stringify(kodeRes));
  ok(Number(kodeRes.paket_id) === 1, 'API menyebut paket yang dipakai', JSON.stringify(kodeRes));

  /* layanan baru: nomor mengikuti paket yang dipilih; selama paket belum dipilih
     field dibiarkan kosong (tidak menebak nomor paket lain) dan JS mengisi ulang
     saat paket diganti. */
  r = await c.req('/admin/layanan/baru');
  ok(/name="kode_unik_manual"[^>]*value=""/.test(r.text),
    'form layanan baru belum memilih paket → nomor kode unik kosong (otomatis saat paket dipilih)');
  ok(/data-kode-unik-berikut/.test(r.text) && /assets\/js\/kode-unik\.js/.test(r.text),
    'form layanan baru menyiapkan pengisian ulang nomor saat paket diganti');

  /* ============================== 2) SIMPAN SEMUA FIELD & FUNGSINYA */
  console.log('\n== 2) Simpan: semua field tersimpan & berfungsi ==');
  r = await c.req(`/admin/layanan/${layId}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${layId}`, {
    _csrf: tok, billing_form: '1',
    pelanggan_id: String(pelId), kode: 'el00001', paket_id: '1', tarif: '150000',
    tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif', area_id: String(areaId),
    ppn: '1', kirim_tagihan: '0', diskon: '5000',
    bulan_jatuh_tempo: 'bulan-berikutnya', penyesuaian_jatuh_tempo: 'menyesuaikan',
    kode_unik_aktif: '1', kode_unik_manual: '7',
    auto_isolir: '1', maks_hari_isolir: '5', aksi_isolir: 'disable-pppoe',
    mt_action: ''
  });
  ok(r.status === 302, 'simpan edit layanan berhasil', String(r.status));
  const d = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layId);
  ok(Number(d.ppn) === 1, 'PPN tersimpan (Ya)', String(d.ppn));
  ok(Number(d.kirim_tagihan) === 0, 'Kirim Tagihan tersimpan (Tidak)', String(d.kirim_tagihan));
  ok(Number(d.diskon) === 5000, 'Diskon tersimpan', String(d.diskon));
  ok(d.bulan_jatuh_tempo === 'bulan-berikutnya', 'Bulan Jatuh Tempo tersimpan', d.bulan_jatuh_tempo);
  ok(d.penyesuaian_jatuh_tempo === 'menyesuaikan', 'Penyesuaian Jatuh Tempo tersimpan', d.penyesuaian_jatuh_tempo);
  ok(Number(d.kode_unik_aktif) === 1 && Number(d.kode_unik) === 7, 'Kode unik tersimpan (7, aktif)', `${d.kode_unik}/${d.kode_unik_aktif}`);
  ok(Number(d.auto_isolir) === 1 && Number(d.maks_hari_isolir) === 5 && d.aksi_isolir === 'disable-pppoe',
    'Isolir tersimpan (auto, 5 hari, disable-pppoe)', `${d.auto_isolir}/${d.maks_hari_isolir}/${d.aksi_isolir}`);

  // PPN & diskon benar-benar dipakai menghitung tagihan
  const hitung = require('../src/lib/billing.js');
  const calc = hitung.hitungTagihan(db.prepare('SELECT * FROM layanan WHERE id = ?').get(layId), {});
  ok(Number(calc.jumlah) === 145000, 'diskon dipotong dari tarif (150.000 − 5.000)', String(calc.jumlah));
  ok(Number(calc.pajak) === Math.round(145000 * 11 / 100), 'PPN 11% dihitung dari jumlah setelah diskon', String(calc.pajak));
  // Sejak kode unik masuk total invoice: total = dasar + PPN + kode unik (7).
  ok(Number(calc.kode_unik) === 7, 'kode unik ikut dihitung di tagihan (7)', String(calc.kode_unik));
  ok(Number(calc.total) === 145000 + Math.round(145000 * 11 / 100) + 7,
    'total tagihan = dasar + PPN + kode unik', String(calc.total));

  // Bulan jatuh tempo → tagihan periode ini jatuh tempo bulan berikutnya
  const buat = hitung.buatTagihan(db.prepare('SELECT * FROM layanan WHERE id = ?').get(layId), periode, {});
  ok(buat.ok, 'tagihan periode berjalan dibuat', JSON.stringify(buat));
  ok(buat.ok && String(buat.jatuh_tempo).slice(0, 7) !== periode, 'jatuh tempo berada di bulan berikutnya', buat.jatuh_tempo);
  db.prepare('DELETE FROM tagihan WHERE id = ?').run(buat.id);

  // Penyesuaian jatuh tempo "menyesuaikan": tanggal jatuh tempo ikut tanggal bayar
  const tag2 = hitung.buatTagihan(db.prepare('SELECT * FROM layanan WHERE id = ?').get(layId), periode, {});
  const tanggalBayar = `${periode}-18`;
  hitung.bayar(tag2.id, { jumlah: 1, tanggal: tanggalBayar, user_nama: 'tes' });
  const d2 = db.prepare('SELECT jatuh_tempo FROM layanan WHERE id = ?').get(layId);
  ok(Number(d2.jatuh_tempo) === 18, 'penyesuaian "menyesuaikan" mengubah tanggal jatuh tempo ke tanggal bayar', String(d2.jatuh_tempo));

  // Kode unik dipakai pada nominal tagihan
  const layKode = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layId);
  ok(Number(layKode.kode_unik) === 7 && Number(layKode.kode_unik_aktif) === 1, 'layanan memakai kode unik aktif 7');

  /* kode unik nonaktif */
  r = await c.req(`/admin/layanan/${layId}/edit`);
  tok = c.csrf(r.text);
  await c.post(`/admin/layanan/${layId}`, {
    _csrf: tok, billing_form: '1', pelanggan_id: String(pelId), kode: 'el00001', paket_id: '1',
    tarif: '150000', tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif',
    kode_unik_aktif: '0', kode_unik_manual: '7', mt_action: ''
  });
  const d3 = db.prepare('SELECT kode_unik_aktif, kode_unik FROM layanan WHERE id = ?').get(layId);
  ok(Number(d3.kode_unik_aktif) === 0, 'kode unik bisa dinonaktifkan dari form', JSON.stringify(d3));

  /* nomor kode unik duplikat ditolak */
  r = await c.req(`/admin/layanan/${layId}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${layId}`, {
    _csrf: tok, billing_form: '1', pelanggan_id: String(pelId), kode: 'el00001', paket_id: '1',
    tarif: '150000', tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif',
    kode_unik_aktif: '1', kode_unik_manual: '2', mt_action: ''
  });
  ok(/sudah dipakai/i.test(r.text), 'nomor kode unik yang sudah dipakai layanan lain ditolak');

  /* ================== 3) "KIRIM TAGIHAN = YA" benar-benar mengirim WA */
  console.log('\n== 3) Kirim Tagihan = Ya membuat & mengirim invoice ==');
  const layWa = buatLayanan('el00004', { kode_unik: 4, kirim_tagihan: 1 });
  vendor.state.terkirim.length = 0;
  r = await c.req(`/admin/layanan/${layWa}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${layWa}`, {
    _csrf: tok, billing_form: '1', pelanggan_id: String(pelId), kode: 'el00004', paket_id: '1',
    tarif: '150000', tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif',
    ppn: '0', kirim_tagihan: '1', diskon: '0',
    kode_unik_aktif: '0', kode_unik_manual: '0', auto_isolir: '1', maks_hari_isolir: '0',
    aksi_isolir: 'change-profile', mt_action: ''
  });
  ok(/Invoice .* dibuat/i.test(loc(r)), 'pesan menyebut invoice dibuat', loc(r).slice(0, 220));
  const tagihanWa = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? AND periode = ?').get(layWa, periode);
  ok(!!tagihanWa, 'invoice periode berjalan dibuat untuk layanan yang diedit');
  const pesanWa = vendor.state.terkirim.filter(m => String(m.to).replace(/[^0-9]/g, '').slice(-9) === '81200000771'.slice(-9));
  ok(pesanWa.length === 1, 'WhatsApp tagihan terkirim tepat satu kali', String(vendor.state.terkirim.length));
  ok(/Jatuh Tempo Pembayaran|tagihan/i.test((pesanWa[0] || {}).body || ''), 'isi pesan memakai template tagihan', (pesanWa[0] || {}).body?.slice(0, 80));

  // simpan ulang dengan Kirim Tagihan Ya → TIDAK dobel (invoice sudah ada & sudah dikirim)
  vendor.state.terkirim.length = 0;
  r = await c.req(`/admin/layanan/${layWa}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${layWa}`, {
    _csrf: tok, billing_form: '1', pelanggan_id: String(pelId), kode: 'el00004', paket_id: '1',
    tarif: '150000', tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif',
    ppn: '0', kirim_tagihan: '1', diskon: '0', kode_unik_aktif: '0', kode_unik_manual: '0', mt_action: ''
  });
  ok(/sudah ada/i.test(loc(r)), 'invoice tidak dibuat dua kali', loc(r).slice(0, 200));
  ok(vendor.state.terkirim.length === 0, 'pesan WhatsApp tidak dikirim ulang (anti-duplikat)', String(vendor.state.terkirim.length));

  // Kirim Tagihan = Tidak → tidak membuat invoice baru
  const layNo = buatLayanan('el00005', { kode_unik: 5, kirim_tagihan: 0 });
  r = await c.req(`/admin/layanan/${layNo}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${layNo}`, {
    _csrf: tok, billing_form: '1', pelanggan_id: String(pelId), kode: 'el00005', paket_id: '1',
    tarif: '150000', tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif',
    ppn: '0', kirim_tagihan: '0', diskon: '0', kode_unik_aktif: '0', kode_unik_manual: '0', mt_action: ''
  });
  ok(!db.prepare('SELECT id FROM tagihan WHERE layanan_id = ? AND periode = ?').get(layNo, periode),
    'Kirim Tagihan = Tidak tidak membuat invoice');

  /* ================== 4) isolir benar-benar dipakai penjadwal ===== */
  console.log('\n== 4) Isolir dari form Edit Layanan dipakai penjadwal ==');
  const layIsolir = buatLayanan('el00006', {
    kode_unik: 6, auto_isolir: 0, maks_hari_isolir: 0, aksi_isolir: 'change-profile'
  });
  // tagihan jatuh tempo 10 hari lalu → siap isolir
  const sepuluh = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, jatuh_tempo, status, created_at)
    VALUES ('INV-EL-ISO',?,?,?,150000,150000,?,'belum',?)`).run(pelId, layIsolir, sepuluh.slice(0, 7), sepuluh, new Date().toISOString());
  const isolir = require('../src/lib/isolir.js');
  const sebelum = isolir.kandidat().find(x => Number(x.id) === Number(layIsolir));
  ok(!sebelum || !sebelum.siap, 'auto_isolir = Tidak → layanan tidak masuk kandidat isolir');

  r = await c.req(`/admin/layanan/${layIsolir}/edit`);
  tok = c.csrf(r.text);
  await c.post(`/admin/layanan/${layIsolir}`, {
    _csrf: tok, billing_form: '1', pelanggan_id: String(pelId), kode: 'el00006', paket_id: '1',
    tarif: '150000', tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif',
    ppn: '0', kirim_tagihan: '0', diskon: '0', kode_unik_aktif: '0', kode_unik_manual: '0',
    auto_isolir: '1', maks_hari_isolir: '0', aksi_isolir: 'putus-sesi', mt_action: ''
  });
  const sesudah = isolir.kandidat().find(x => Number(x.id) === Number(layIsolir));
  ok(sesudah && Number(sesudah.auto_isolir) === 1, 'auto isolir aktif setelah disimpan dari form edit');
  ok(sesudah && sesudah.siap === true, 'layanan menjadi kandidat isolir (jadwal terlewati)');
  ok(sesudah && sesudah.aksi_isolir === 'putus-sesi', 'aksi isolir tersimpan (putus-sesi)', sesudah && sesudah.aksi_isolir);
  ok(sesudah && sesudah.tanggal_isolir === sesudah.tempo_terdekat, 'tanggal isolir = jatuh tempo + 0 hari', JSON.stringify({
    iso: sesudah && sesudah.tanggal_isolir, tempo: sesudah && sesudah.tempo_terdekat
  }));

  // maks hari isolir 5 → tanggal isolir = jatuh tempo + 5
  r = await c.req(`/admin/layanan/${layIsolir}/edit`);
  tok = c.csrf(r.text);
  await c.post(`/admin/layanan/${layIsolir}`, {
    _csrf: tok, billing_form: '1', pelanggan_id: String(pelId), kode: 'el00006', paket_id: '1',
    tarif: '150000', tanggal_aktif: hariIni, jatuh_tempo: '10', status: 'aktif',
    auto_isolir: '1', maks_hari_isolir: '5', aksi_isolir: 'change-profile', kode_unik_aktif: '0', mt_action: ''
  });
  const k5 = isolir.kandidat().find(x => Number(x.id) === Number(layIsolir));
  const harap = new Date(sepuluh + 'T00:00:00');
  harap.setDate(harap.getDate() + 5);
  /* Tanggal LOKAL — `toISOString()` menggeser satu hari ke belakang di zona WIB
     (aplikasi sendiri memakai tanggal lokal, lihat `isolir.tanggalIsolir()`). */
  const ymdLokal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  ok(k5 && k5.tanggal_isolir === ymdLokal(harap), 'maks hari isolir 5 → tanggal isolir = jatuh tempo + 5',
    JSON.stringify({ iso: k5 && k5.tanggal_isolir, harap: ymdLokal(harap) }));
  // Tempo 10 hari lalu + maks 5 → tanggal isolir sudah lewat (10 > 5) → siap diisolir.
  ok(k5 && k5.siap === true, 'tempo 10 hari lalu + maks 5 → siap diisolir (lewat > maks)', JSON.stringify({ lewat: k5 && k5.lewat, maks: k5 && k5.maks }));

  // tempo 2 hari lalu + maks 5 → belum waktunya isolir
  db.prepare("UPDATE tagihan SET jatuh_tempo = ? WHERE nomor = 'INV-EL-ISO'")
    .run(new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10));
  const k5b = isolir.kandidat().find(x => Number(x.id) === Number(layIsolir));
  ok(k5b && k5b.siap === false, 'tempo 2 hari lalu + maks 5 → belum diisolir', JSON.stringify({ lewat: k5b && k5b.lewat, maks: k5b && k5b.maks }));

  await vendor.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal: ' + errors.join(' | ')); process.exit(1); }
}

run().catch((err) => { console.error(err); process.exit(1); });

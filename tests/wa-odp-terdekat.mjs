// Uji variabel template WhatsApp “ODP terdekat (jarak jalan)” pada pesan ke
// **grup Pasang Baru**:
//   1) template memuat variabel baru ({odpterdekat}, {odp}, {odpjarak}, {odpdurasi},
//      {odpport}, {odpmaps}, {odpsumber}) dan halaman Template Pesan menampilkannya,
//   2) pendaftaran publik (/daftar) → pesan grup memuat ODP terdekat + JARAK JALUR JALAN
//      + data calon pelanggan,
//   3) pelanggan baru (kirim_wa_grup) → pesan grup juga memuat ODP terdekat,
//   4) tiket pasang baru → kirim ke grup memuat ODP terdekat,
//   5) routing mati → memakai garis lurus & menyebutkannya (tidak mengaku jarak jalan),
//   6) tanpa koordinat → variabel jujur “belum bisa diukur”,
//   7) migrasi template lama menambahkan baris ODP tanpa menyentuh isi lain.
//
// Butuh DB bersih + vendor WhatsApp tiruan + OSRM tiruan:
//   BC_DATA_DIR=…/.todp OSRM_BASE=http://127.0.0.1:29511 FAKE_OSRM_PORT=29511 \
//   FAKE_WA_PORT=29512 TEST_BASE=http://127.0.0.1:6830 node tests/wa-odp-terdekat.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6830';
const DATA_DIR = process.env.BC_DATA_DIR;
const OSRM_PORT = Number(process.env.FAKE_OSRM_PORT || 29511);
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 29512);
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------------- OSRM tiruan */
function mulaiOsrm() {
  const state = { panggilan: [], mati: false, jarakRute: 1520.4, durasiRute: 240 };
  const server = http.createServer((req, res) => {
    state.panggilan.push(req.url);
    const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (state.mati) return kirim(503, { code: 'NoRoute', message: 'Service Unavailable' });
    let m = /^\/route\/v1\/driving\/([^?]+)/.exec(req.url);
    if (m) {
      const titik = m[1].split(';').map(s => s.split(',').map(Number));
      return kirim(200, {
        code: 'Ok',
        routes: [{
          distance: state.jarakRute, duration: state.durasiRute,
          geometry: { type: 'LineString', coordinates: [titik[0], [titik[0][0], titik[1][1]], titik[1]] }
        }]
      });
    }
    m = /^\/table\/v1\/driving\/([^?]+)/.exec(req.url);
    if (m) {
      const jumlah = m[1].split(';').length;
      const jarak = [0];
      for (let i = 1; i < jumlah; i++) jarak.push(1500 + (i - 1) * 300);
      return kirim(200, { code: 'Ok', distances: [jarak], durations: [jarak.map(x => (x ? Math.round(x / 6.5) : 0))] });
    }
    return kirim(404, { code: 'NotFound' });
  });
  return new Promise(r => server.listen(OSRM_PORT, '127.0.0.1', () => r({
    state, close: () => new Promise(x => server.close(x))
  })));
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-ODP-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (String(req.headers.authorization || '') !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        if (!body.to) return kirim(406, { success: false, message: 'The to field is required.' });
        state.terkirim.push({ to: body.to, body: body.body || '', waktu: new Date().toISOString() });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device ODP' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [{ id: 1, name: 'Device ODP', status: 'connected' }] });
      if (req.url === '/api/check-number') return kirim(200, { success: true, data: { number: body.number || '', exists: true } });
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
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const pesanKe = (state, to) => state.terkirim.filter(m => m.to === to).map(m => m.body);

const GRUP_PASANG = '120363000000000101@g.us';
const TITIK = '-6.9210,107.6238';

async function run() {
  const osrm = await mulaiOsrm();
  const vendor = await mulaiVendor();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');

  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);

  /* --------------------------------------------- akun & jendela kirim WA */
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'CS ODP', nomor: '628100000101', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`
  });
  const setSet = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
  setSet('jadwal.pesan.whatsapp.aktif', '1');
  setSet('jadwal.pesan.whatsapp.interval_menit', '0');
  setSet('jadwal.pesan.whatsapp.limit', '500');
  setSet('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet('jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSet('jadwal.pesan.whatsapp.terakhir', '');

  /* ------------------------------------------------ area, ODC, 3 ODP */
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;
  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odc', { _csrf: tok, kode: 'ODC-ODP', nama: 'ODC ODP', area_id: String(areaId), port_total: '8' });
  const odc = db.prepare("SELECT * FROM odc WHERE kode='ODC-ODP'").get();
  for (const [kode, koord] of [['ODP-A', '-6.9175,107.6191'], ['ODP-B', '-6.9300,107.6300'], ['ODP-C', '-6.9000,107.6000']]) {
    await c.post('/admin/odp', {
      _csrf: tok, kode, nama: `ODP ${kode}`, odc_id: String(odc.id), area_id: String(areaId), kapasitas: '8', koordinat: koord
    });
  }
  ok(db.prepare("SELECT COUNT(*) c FROM odp WHERE kode LIKE 'ODP-%'").get().c === 3, '3 ODP berkoordinat disiapkan');

  /* --------------------- grup Pasang Baru + kejadian otomatis aktif */
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const OTO = {
    tagihan_baru: 'tagihan_baru', pelanggan_baru: 'pelanggan_baru', pelanggan_baru_grup: 'pendaftar_baru_grup',
    layanan_baru: 'pelanggan_baru', pembayaran_gateway: 'pembayaran_diterima', pembayaran_diterima: 'pembayaran_diterima',
    jatuh_tempo: 'jatuh_tempo', pengingat: 'pengingat', pendaftar_baru_grup: 'pendaftar_baru_grup',
    lapor_gangguan_grup: 'lapor_gangguan_grup', isolir: 'isolir', ulang_tahun: 'ulang_tahun',
    tiket_teknisi: 'tiket_baru', tiket_pelanggan: 'tiket_pelanggan', tiket_gangguan_grup: 'lapor_gangguan_grup',
    tiket_pasang_grup: 'pendaftar_baru_grup', pelanggan_baru_grupx: '', tiket_grup: 'lapor_gangguan_grup',
    tiket_pemasangan: 'tiket_pasang', tiket_update: 'tiket_update', tiket_update_pelanggan: 'tiket_update',
    tiket_selesai: 'tiket_selesai', tiket_selesai_grup: 'tiket_selesai_grup', tiket_pemasangan_selesai: 'tiket_pasang_selesai_grup'
  };
  delete OTO.pelanggan_baru_grupx;
  const grupForm = { _csrf: tok };
  for (const [k, tpl] of Object.entries(OTO)) { grupForm[`otomatis_${k}`] = '1'; grupForm[`tpl_${k}`] = tpl; }
  const g1 = db.prepare('SELECT id FROM wa_grup ORDER BY id LIMIT 1').get();
  grupForm[`gnama_${g1.id}`] = 'Grup Pasang Baru';
  grupForm[`gid_${g1.id}`] = GRUP_PASANG;
  grupForm[`gtujuan_${g1.id}`] = 'pasang-baru';
  await c.post('/admin/integrasi/whatsapp/template/otomatis', grupForm);
  ok(db.prepare('SELECT tujuan FROM wa_grup WHERE id = ?').get(g1.id).tujuan === 'pasang-baru', 'grup #1 bertujuan Pasang Baru');

  /* ============================================================ 1) template */
  console.log('\n== 1) Variabel ODP tersedia di template & halaman Template Pesan ==');
  const tplDaftar = db.prepare("SELECT isi FROM wa_template WHERE kode='pendaftar_baru_grup'").get().isi;
  /* Template grup pasang baru = `pendaftar_baru_grup` (template lama
     `tiket_pasang_grup` sudah dihapus) → variabel ODP tetap tersedia di sana. */
  ok(/\{odpterdekat\}/.test(tplDaftar), 'template “Pendaftaran Pasang Baru (Grup)” memuat {odpterdekat}');
  ok(!db.prepare("SELECT kode FROM wa_template WHERE kode='tiket_pasang_grup'").get(),
    'template lama “Tiket Pasang Baru ke Grup” sudah dihapus');

  r = await c.req('/admin/integrasi/whatsapp/template?tpl=pendaftar_baru_grup');
  const halaman = r.text;
  for (const v of ['odpterdekat', 'odp', 'odpnama', 'odpjarak', 'odpjaraklurus', 'odpdurasi', 'odpport', 'odpmaps', 'odpsumber']) {
    ok(halaman.includes(`data-var="{${v}}"`), `halaman Template Pesan menampilkan variabel {${v}}`);
  }
  const preview = unesc(halaman);
  ok(/ODP PSB-01/.test(preview) && /1,24 km jalur jalan/.test(preview), 'pratinjau template memakai contoh ODP terdekat (1,24 km jalur jalan)',
    (preview.match(/ODP terdekat: [^\n]*/) || [''])[0].slice(0, 120));

  /* =============================================== 2) pendaftaran publik */
  console.log('\n== 2) Pendaftaran publik → WA grup Pasang Baru memuat ODP + jarak jalan ==');
  const paketId = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get().id;
  vendor.state.terkirim.length = 0;
  osrm.state.panggilan.length = 0;
  let res = await c.post('/daftar', {
    nama: 'Calon Pelanggan ODP', telepon: '6281200000101', alamat: 'Jl. Uji ODP No. 7',
    paket_id: String(paketId), area_id: String(areaId), koordinat: TITIK, catatan: 'mohon dipasang pagi'
  });
  ok(res.status === 302 && /pendaftaran/i.test(loc(res)), 'pendaftaran tersimpan & diarahkan', String(res.status));
  ok(osrm.state.panggilan.some(u => u.startsWith('/table/v1/driving/')), 'mengukur memakai OSRM /table (satu asal → banyak ODP)',
    JSON.stringify(osrm.state.panggilan.slice(0, 2)));
  ok(!osrm.state.panggilan.some(u => u.startsWith('/route/v1/driving/')),
    'cukup SATU permintaan /table (tanpa /route) — kirim WA tetap cepat', JSON.stringify(osrm.state.panggilan));

  let pesan = pesanKe(vendor.state, GRUP_PASANG);
  ok(pesan.length === 1, '1 pesan terkirim ke grup Pasang Baru', String(pesan.length));
  const isi = pesan[0] || '';
  ok(/\[\s*PENDAFTARAN BARU\s*\]/.test(isi), 'pesan memakai template pendaftaran pasang baru');
  ok(/Nama: Calon Pelanggan ODP/.test(isi), 'data calon pelanggan (nama) ikut terkirim', isi.slice(0, 60));
  ok(/No\. HP: 6281200000101/.test(isi), 'no. HP calon pelanggan ikut terkirim');
  ok(/Alamat: Jl\. Uji ODP No\. 7/.test(isi), 'alamat calon pelanggan ikut terkirim');
  const barisOdp = (isi.match(/ODP terdekat: [^\n]*/) || [''])[0];
  ok(/ODP-A/.test(barisOdp), 'baris “ODP terdekat” menyebut ODP terdekat (ODP-A)', barisOdp);
  ok(/1,50 km jalur jalan/.test(barisOdp), 'jarak JALUR JALAN dari OSRM ditulis (1,50 km)', barisOdp);
  ok(!/940 m|942 m/.test(barisOdp), 'bukan jarak garis lurus yang dipakai (~940 m)');
  ok(/±4 mnt/.test(barisOdp), 'estimasi waktu tempuh ditulis', barisOdp);
  ok(/port tersedia/.test(barisOdp), 'sisa port ODP ditulis', barisOdp);
  ok(/rute: https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=-6\.921,107\.6238/.test(barisOdp)
    || /rute: https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=-6\.9210,107\.6238/.test(barisOdp),
  'link rute Google Maps ke ODP ikut disertakan', barisOdp.slice(-160));
  ok(/Lokasi peta: https:\/\/www\.google\.com\/maps\?q=-6\.921(%2C|,)107\.6238/.test(isi), 'link peta lokasi calon pelanggan tetap ada');

  const pendaftar = db.prepare("SELECT * FROM pendaftar WHERE nama='Calon Pelanggan ODP'").get();
  ok(!!pendaftar && Math.abs(Number(pendaftar.koordinat.split(',')[0]) + 6.921) < 0.001
    && Math.abs(Number(pendaftar.koordinat.split(',')[1]) - 107.6238) < 0.0005,
  'koordinat calon pelanggan tersimpan untuk pengukuran', pendaftar && pendaftar.koordinat);

  /* ================================== 3) pelanggan baru (grup) */
  console.log('\n== 3) Pelanggan baru (kirim WA grup) → ODP terdekat di pesan grup ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  vendor.state.terkirim.length = 0;
  await c.post('/admin/pelanggan', {
    _csrf: tok, wa_form: '1', kirim_wa_grup: '1', kirim_wa_pelanggan: '0',
    nama: 'Pelanggan ODP Baru', telepon: '6281200000102', alamat: 'Jl. Uji ODP No. 9',
    area_id: String(areaId), paket_id: String(paketId), koordinat: TITIK, aktif: '1',
    tanggal_daftar: new Date().toISOString().slice(0, 10), auto_isolir: '1'
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan ODP Baru'").get();
  ok(!!pel, 'pelanggan baru tersimpan');
  pesan = pesanKe(vendor.state, GRUP_PASANG);
  ok(pesan.length >= 1, 'pesan ke grup Pasang Baru terkirim', String(pesan.length));
  const isiPel = pesan[pesan.length - 1] || '';
  ok(/\[PENDAFTARAN BARU\]/.test(isiPel) && /Pelanggan ODP Baru/.test(isiPel),
    'pesan grup (template “Pendaftaran Pasang Baru”) memuat data pelanggan baru', isiPel.slice(0, 70));
  const barisOdp2 = (isiPel.match(/ODP terdekat: [^\n]*/) || [''])[0];
  ok(/ODP-A/.test(barisOdp2) && /1,50 km jalur jalan/.test(barisOdp2),
    'pesan grup pelanggan baru memuat ODP terdekat + jarak jalan', barisOdp2);

  /* =========================== 3b) tanpa grup aktif → tanpa panggilan routing */
  console.log('\n== 3b) Tidak ada grup aktif → pengukuran ODP dilewati (simpan tetap cepat) ==');
  db.prepare('UPDATE wa_grup SET status = 0').run();
  osrm.state.panggilan.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, wa_form: '1', kirim_wa_grup: '1', kirim_wa_pelanggan: '0',
    nama: 'Pelanggan Tanpa Grup', telepon: '6281200000111', alamat: 'Jl. Tanpa Grup No. 1',
    area_id: String(areaId), paket_id: String(paketId), koordinat: TITIK, aktif: '1',
    tanggal_daftar: new Date().toISOString().slice(0, 10), auto_isolir: '1'
  });
  ok(osrm.state.panggilan.length === 0, 'tidak ada permintaan ke OSRM saat grup Pasang Baru nonaktif',
    JSON.stringify(osrm.state.panggilan));
  ok(!!db.prepare("SELECT id FROM pelanggan WHERE nama='Pelanggan Tanpa Grup'").get(), 'pelanggan tetap tersimpan');
  db.prepare('UPDATE wa_grup SET status = 1').run();

  /* ================================== 4) tiket pasang baru → grup */
  console.log('\n== 4) Tiket pasang baru → kirim ke grup memuat ODP terdekat ==');
  const layanan = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pel.id);
  const now = new Date().toISOString();
  const infoTiket = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi, prioritas, status, sla_jam, created_at, updated_at)
    VALUES (?,?,?, 'pemasangan','admin', ?, ?, 'normal','baru',24, ?, ?)`)
    .run('TKT/2026/9001', pel.id, layanan ? layanan.id : null, 'Pemasangan ODP uji', 'Jadwalkan pasang', now, now);
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  await c.post('/admin/tiket/pasang-baru/kirim', { _csrf: tok, pilih: String(infoTiket.lastInsertRowid) });
  pesan = pesanKe(vendor.state, GRUP_PASANG);
  ok(pesan.length === 1, 'tiket pasang baru terkirim ke grup', String(pesan.length));
  const isiTiket = pesan[0] || '';
  const barisOdp3 = (isiTiket.match(/ODP terdekat: [^\n]*/) || [''])[0];
  ok(/ODP-A/.test(barisOdp3) && /1,50 km jalur jalan/.test(barisOdp3), 'pesan tiket pasang baru memuat ODP terdekat + jarak jalan', barisOdp3);
  ok(db.prepare('SELECT wa_grup_status FROM tiket WHERE id = ?').get(infoTiket.lastInsertRowid).wa_grup_status === 'terkirim',
    'status kirim WA grup tiket dicatat “terkirim”');

  /* ================================== 5) routing mati → jujur garis lurus */
  console.log('\n== 5) Routing jalan mati → garis lurus & disebutkan ==');
  const notif = require('../src/lib/notif.js');
  require('../src/db.js'); // DB yang sama dengan server (BC_DATA_DIR)
  osrm.state.mati = true;
  vendor.state.terkirim.length = 0;
  await c.post('/daftar', {
    nama: 'Calon Garis Lurus', telepon: '6281200000103', alamat: 'Jl. Uji Garis Lurus',
    paket_id: String(paketId), area_id: String(areaId), koordinat: '-6.9215,107.6245'
  });
  pesan = pesanKe(vendor.state, GRUP_PASANG);
  const isiLurus = pesan[0] || '';
  const barisLurus = (isiLurus.match(/ODP terdekat: [^\n]*/) || [''])[0];
  ok(/garis lurus/.test(barisLurus), 'ditandai “garis lurus” saat routing tidak tersedia', barisLurus);
  ok(!/jalur jalan/.test(barisLurus), 'tidak mengaku jarak jalur jalan', barisLurus);
  ok(/ODP-A|ODP-B|ODP-C/.test(barisLurus), 'tetap menyebut ODP terdekat (hasil garis lurus)');
  ok(/\d+ m|\d+,\d+ km/.test(barisLurus), 'tetap ada angka jarak', barisLurus);
  osrm.state.mati = false;

  /* ================================== 6) tanpa koordinat → jujur */
  console.log('\n== 6) Tanpa koordinat → variabel jujur “belum bisa diukur” ==');
  vendor.state.terkirim.length = 0;
  await c.post('/daftar', {
    nama: 'Calon Tanpa Lokasi', telepon: '6281200000104', alamat: 'Jl. Tanpa Koordinat',
    paket_id: String(paketId), area_id: String(areaId)
  });
  pesan = pesanKe(vendor.state, GRUP_PASANG);
  const isiTanpa = pesan[0] || '';
  const barisTanpa = (isiTanpa.match(/ODP terdekat: [^\n]*/) || [''])[0];
  ok(/belum bisa diukur/.test(barisTanpa) && /lokasi calon pelanggan belum diisi/.test(barisTanpa),
    'menyebut alasan lokasi belum diisi (tidak mengarang ODP)', barisTanpa);
  ok(/Nama: Calon Tanpa Lokasi/.test(isiTanpa), 'data calon pelanggan tetap terkirim walau lokasi kosong');

  /* ================================== 7) helper variabel langsung */
  console.log('\n== 7) infoOdpTerdekat(): nilai variabel & bentuk cadangan ==');
  const v = await notif.infoOdpTerdekat(TITIK, { area_id: areaId });
  ok(v.odp === 'ODP-A', 'variabel {odp} = kode ODP terdekat', v.odp);
  ok(v.odpnama === 'ODP ODP-A', 'variabel {odpnama} = nama ODP', v.odpnama);
  ok(v.odpjarak === '1,50 km', 'variabel {odpjarak} = jarak jalur jalan', v.odpjarak);
  ok(notif.variabel({ extra: v }).odpjarakjalan === '1,50 km' && notif.variabel({ extra: v }).jarakodp === '1,50 km',
    'alias {odpjarakjalan}/{jarakodp} ikut terisi', notif.variabel({ extra: v }).odpjarakjalan);
  ok(v.odpjaraklurus !== v.odpjarak && /m|km/.test(v.odpjaraklurus), 'variabel {odpjaraklurus} berbeda (garis lurus)', v.odpjaraklurus);
  ok(v.odpdurasi === '4 mnt', 'variabel {odpdurasi} = 4 mnt', v.odpdurasi);
  ok(/port tersedia/.test(v.odpport), 'variabel {odpport} = sisa port', v.odpport);
  ok(/^https:\/\/www\.google\.com\/maps\/dir\//.test(v.odpmaps), 'variabel {odpmaps} = link rute', v.odpmaps.slice(0, 60));
  ok(/jalur jalan/.test(v.odpsumber), 'variabel {odpsumber} menyebut jalur jalan', v.odpsumber);
  ok(/ODP ODP-A/.test(v.odpalasan), 'variabel {odpalasan} menjelaskan alasan rekomendasi', v.odpalasan);
  ok(/ODP-A/.test(v.odpterdekat) && /1,50 km/.test(v.odpterdekat), 'variabel {odpterdekat} = ringkasan satu baris', v.odpterdekat);
  const kosong = await notif.infoOdpTerdekat('');
  ok(kosong.odp === '' && /belum bisa diukur/.test(kosong.odpterdekat), 'koordinat kosong → nilai jujur, bukan ODP karangan');

  /* ================================== 8) migrasi template lama */
  console.log('\n== 8) Migrasi template lama menambahkan baris ODP ==');
  const { migrasiTemplateOdp } = require('../src/db.js');
  const LAMA = '[PENDAFTARAN BARU]\nNama: {nama}\nAlamat: {alamat}\n\nMohon ditindaklanjuti.';
  db.prepare("UPDATE wa_template SET isi = ? WHERE kode = 'pendaftar_baru_grup'").run(LAMA);
  db.prepare("DELETE FROM settings WHERE key = 'migrasi.template_odp'").run();
  const hasilMigrasi = migrasiTemplateOdp();
  const baru = db.prepare("SELECT isi FROM wa_template WHERE kode='pendaftar_baru_grup'").get().isi;
  ok(baru.startsWith(LAMA), 'isi template lama TIDAK dihapus/diubah', baru.slice(0, 40));
  ok(/\nODP terdekat: \{odpterdekat\}$/.test(baru), 'baris “ODP terdekat: {odpterdekat}” ditambahkan di akhir', JSON.stringify(baru.slice(-40)));
  ok(hasilMigrasi.diubah >= 1, 'migrasi melaporkan jumlah template yang diubah', JSON.stringify(hasilMigrasi));
  const ulang = migrasiTemplateOdp();
  ok(ulang.diubah === 0, 'migrasi idempoten (tidak menambah baris dua kali)', JSON.stringify(ulang));

  await osrm.close();
  await vendor.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
}

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

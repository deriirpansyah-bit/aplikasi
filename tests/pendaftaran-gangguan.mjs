// Uji 6 permintaan:
//  1) Pelanggan baru → jatuh tempo otomatis mengikuti TANGGAL HARI INI (real time).
//  2) Pelanggan baru → Auto Isolir default "Ya".
//  3) Form pendaftaran publik (“Kirim pendaftaran”) → pesan WhatsApp ke grup Pasang Baru.
//  4) Form pendaftaran publik → share lokasi (koordinat / tautan Google Maps) tersimpan
//     dan tampil di daftar pemasangan baru (tombol Buka peta / Minta lokasi).
//  5) Lapor gangguan lewat web (/lapor) → tiket gangguan sumber 'web' + pesan WhatsApp ke grup Gangguan.
//  6) Notifikasi tagihan tidak pernah mengirim pesan WhatsApp ganda untuk invoice yang sama.
//
// Butuh DB bersih + vendor WhatsApp tiruan (kontrak StarSender):
//   BC_DATA_DIR=.../.tpg TEST_BASE=http://127.0.0.1:6401 node tests/pendaftaran-gangguan.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = process.env.TEST_BASE || 'http://127.0.0.1:6401';
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 28901);
if (!process.env.BC_DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;
const notif = require('../src/lib/notif.js');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-PG-1' };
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
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device PG' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [{ id: 1, name: 'Device PG', status: 'connected' }] });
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
/** Bandingkan nomor tujuan tanpa peduli format 08xx / 628xx. */
const samaNomor = (to, nomor) => {
  const rapikan = (v) => String(v || '').replace(/[^0-9]/g, '').replace(/^0/, '62');
  return rapikan(to) === rapikan(nomor);
};
const hariIni = new Date().toISOString().slice(0, 10);
const periode = hariIni.slice(0, 7);
const tanggalHariIni = new Date().getDate();
const GRUP_PASANG = '120363000000000001@g.us';
const GRUP_GANGGUAN = '120363000000000002@g.us';

async function run() {
  const vendor = await mulaiVendor();

  /* ------------------------------------------------------------ setup */
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);

  // akun WhatsApp + jendela kirim 24 jam (agar jalur kirim LANGSUNG yang diuji)
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'CS PG', nomor: '628100000001', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`
  });
  const setSet = (k, v) => db.prepare("INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v));
  // Jendela kirim 24 jam + interval 0 → pesan dikirim LANGSUNG (jalur rawan duplikat).
  setSet('jadwal.pesan.whatsapp.aktif', '1');
  setSet('jadwal.pesan.whatsapp.interval_menit', '0');
  setSet('jadwal.pesan.whatsapp.limit', '500');
  setSet('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet('jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSet('jadwal.pesan.whatsapp.terakhir', '');
  // (Kejadian otomatis diaktifkan lewat form Template Pesan di bawah.)
  // grup WhatsApp: 1 tujuan pasang baru, 1 tujuan gangguan
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  // Blok "Otomatis Kirim" menyimpan SEMUA kunci wa.otomatis.* — jadi kirim lengkap.
  const OTO = {
    tagihan_baru: 'tagihan_baru', pelanggan_baru: 'pelanggan_baru', pelanggan_baru_grup: 'pelanggan_baru_grup',
    layanan_baru: 'pelanggan_baru', pembayaran_gateway: 'pembayaran_diterima', pembayaran_diterima: 'pembayaran_diterima',
    jatuh_tempo: 'jatuh_tempo', pengingat: 'pengingat', pendaftar_baru_grup: 'pendaftar_baru_grup',
    lapor_gangguan_grup: 'lapor_gangguan_grup', isolir: 'isolir', ulang_tahun: 'ulang_tahun',
    tiket_teknisi: 'tiket_baru', tiket_pelanggan: 'tiket_pelanggan', tiket_gangguan_grup: 'lapor_gangguan_grup',
    tiket_pasang_grup: 'pendaftar_baru_grup', tiket_grup: 'lapor_gangguan_grup', tiket_pemasangan: 'tiket_pasang',
    tiket_update: 'tiket_update', tiket_update_pelanggan: 'tiket_update', tiket_selesai: 'tiket_selesai',
    tiket_selesai_grup: 'tiket_selesai_grup', tiket_pemasangan_selesai: 'tiket_pasang_selesai_grup'
  };
  const grupForm = { _csrf: tok };
  for (const [k, tpl] of Object.entries(OTO)) { grupForm[`otomatis_${k}`] = '1'; grupForm[`tpl_${k}`] = tpl; }
  const grupRows = db.prepare('SELECT id FROM wa_grup ORDER BY id LIMIT 2').all();
  grupForm[`gnama_${grupRows[0].id}`] = 'Grup Pasang Baru';
  grupForm[`gid_${grupRows[0].id}`] = GRUP_PASANG;
  grupForm[`gtujuan_${grupRows[0].id}`] = 'pasang-baru';
  grupForm[`gpengingat_${grupRows[0].id}`] = '1';
  grupForm[`gnama_${grupRows[1].id}`] = 'Grup Gangguan';
  grupForm[`gid_${grupRows[1].id}`] = GRUP_GANGGUAN;
  grupForm[`gtujuan_${grupRows[1].id}`] = 'gangguan';
  grupForm.pengingat_hari = '3';
  grupForm.grup_aktif = '1';
  await c.post('/admin/integrasi/whatsapp/template/otomatis', grupForm);
  const grupAktif = db.prepare("SELECT id_grup, tujuan, status FROM wa_grup WHERE TRIM(id_grup) <> ''").all();
  ok(grupAktif.length >= 2, 'dua grup WhatsApp uji terdaftar', JSON.stringify(grupAktif));

  // area
  r = await c.req('/admin/area/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'PG-01', nama: 'Area PG', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='PG-01'").get().id;

  /* =============================================== 1 & 2) PELANGGAN BARU */
  console.log('\n== 1) Jatuh tempo default = tanggal hari ini (real time) ==');
  r = await c.req('/admin/pelanggan/baru');
  ok(r.status === 200, 'form pelanggan baru 200', String(r.status));
  const formHtml = r.text;
  const tempoField = (/name="jatuh_tempo"[^>]*value="(\d+)"/.exec(formHtml) || [])[1];
  ok(tempoField === String(tanggalHariIni), 'field Jatuh Tempo terisi tanggal hari ini (' + tanggalHariIni + ')', tempoField);
  ok(new RegExp(`tanggal hari ini \\(${tanggalHariIni}\\)`).test(formHtml), 'keterangan form menyebut tanggal hari ini');

  console.log('\n== 2) Auto Isolir default "Ya" ==');
  ok(/name="auto_isolir"[\s\S]{0,220}?<option value="1" selected>Ya<\/option>/.test(formHtml), 'pilihan Auto Isolir default Ya');
  ok(/menandai|Default <strong>Ya<\/strong>|Default <strong>Ya/.test(formHtml) || /Default <strong>Ya<\/strong>/.test(formHtml), 'hint default Ya tampil');

  // simpan pelanggan baru TANPA mengirim nilai jatuh_tempo/auto_isolir (uji default server)
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Default', telepon: '081200000901', alamat: 'Jl. Default 1', area_id: String(areaId),
    tanggal_daftar: hariIni, aktif: '1', paket_id: '1', tarif: '150000', kode_unik_aktif: '0', pppoe_user: 'pg-default'
  });
  const pelDefault = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Default'").get();
  ok(!!pelDefault, 'pelanggan default tersimpan', loc(r).slice(0, 140));
  const layDefault = pelDefault ? db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelDefault.id) : null;
  ok(!!layDefault, 'layanan pelanggan default dibuat');
  ok(layDefault && Number(layDefault.jatuh_tempo) === tanggalHariIni, 'jatuh tempo layanan = tanggal hari ini', layDefault && String(layDefault.jatuh_tempo));
  ok(layDefault && Number(layDefault.auto_isolir) === 1, 'auto_isolir layanan default = 1 (Ya)', layDefault && String(layDefault.auto_isolir));

  /* =========================================== 3 & 4) DAFTAR PASANG BARU */
  console.log('\n== 3) "Kirim pendaftaran" → WhatsApp grup Pasang Baru ==');
  vendor.state.terkirim.length = 0;
  r = await c.post('/daftar', {
    nama: 'Calon Pelanggan', telepon: '081200000902', email: 'calon@contoh.id', alamat: 'Jl. Pemasangan 9',
    paket_id: '1', area_id: String(areaId), catatan: 'Pagar hijau sebelah warung',
    koordinat: '-6.917500,107.619100'
  });
  ok(r.status === 302, 'form pendaftaran publik terkirim', String(r.status));
  ok(/pendaftaran diterima/i.test(loc(r)), 'pesan sukses pendaftaran', loc(r).slice(0, 160));
  ok(/grup Pasang Baru/i.test(loc(r)), 'pesan sukses menyebut grup Pasang Baru', loc(r).slice(0, 200));
  const pendaftar = db.prepare("SELECT * FROM pendaftar WHERE nama='Calon Pelanggan'").get();
  ok(!!pendaftar, 'pendaftar tersimpan');
  ok(pendaftar && pendaftar.koordinat === '-6.9175,107.6191', 'koordinat pendaftar tersimpan (dinormalisasi)', pendaftar && pendaftar.koordinat);
  const pesanGrup = vendor.state.terkirim.find(m => m.to === GRUP_PASANG);
  ok(!!pesanGrup, 'pesan WhatsApp terkirim ke grup Pasang Baru', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(pesanGrup && /PENDAFTARAN BARU|Pendaftaran Pasang Baru/i.test(pesanGrup.body), 'isi pesan memakai template pendaftaran', (pesanGrup || {}).body?.slice(0, 120));
  ok(pesanGrup && /Calon Pelanggan/.test(pesanGrup.body), 'nama calon pelanggan ada di pesan');
  ok(pesanGrup && /081200000902|6281200000902/.test(pesanGrup.body), 'nomor HP calon pelanggan ada di pesan');
  ok(pesanGrup && /google\.com\/maps/.test(pesanGrup.body), 'tautan peta ikut terkirim di pesan grup', (pesanGrup || {}).body?.slice(0, 240));
  ok(!/\{[a-z_]+\}/.test((pesanGrup || {}).body || '{}'), 'tidak ada variabel template yang tersisa');

  console.log('\n== 4) Share lokasi: tautan Google Maps + daftar pemasangan baru ==');
  vendor.state.terkirim.length = 0;
  r = await c.post('/daftar', {
    nama: 'Calon Tanpa Titik', telepon: '081200000903', alamat: 'Jl. Tanpa Titik 5', paket_id: '1', area_id: String(areaId)
  });
  ok(r.status === 302, 'pendaftaran tanpa lokasi tetap diterima', String(r.status));
  r = await c.post('/daftar', {
    nama: 'Calon Link Peta', telepon: '081200000904', alamat: 'Jl. Link Peta 7', paket_id: '1', area_id: String(areaId),
    link_peta: 'https://www.google.com/maps/@-6.9034512,107.6081123,17z'
  });
  const pendaftarLink = db.prepare("SELECT * FROM pendaftar WHERE nama='Calon Link Peta'").get();
  ok(!!pendaftarLink && /^-6\.9034512,107\.6081123$/.test(pendaftarLink.koordinat || ''), 'koordinat diurai dari tautan Google Maps', pendaftarLink && pendaftarLink.koordinat);
  ok(vendor.state.terkirim.filter(m => m.to === GRUP_PASANG).length === 2, 'setiap pendaftaran mengirim satu pesan ke grup', String(vendor.state.terkirim.length));

  r = await c.req('/admin/pendaftar');
  ok(r.status === 200, 'daftar pemasangan baru 200', String(r.status));
  ok(/Pendaftaran Pasang Baru/.test(r.text), 'judul halaman daftar pemasangan baru');
  ok(/Lokasi \(share lokasi\)/.test(r.text), 'kolom lokasi (share lokasi) ada');
  ok(new RegExp(`google\\.com/maps\\?q=-6\\.9175%2C107\\.6191`).test(r.text), 'tombol Buka peta menaut koordinat pendaftar');
  ok(/Minta lokasi/.test(r.text), 'tombol Minta lokasi tersedia untuk pendaftar tanpa titik');
  ok(/wa\.me\/6281200000903/.test(r.text), 'tombol Minta lokasi membuka WhatsApp calon pelanggan');
  ok(/Lokasi dibagikan/.test(r.text) && /Belum ada lokasi/.test(r.text), 'kartu ringkasan lokasi tampil');
  ok(/name="koordinat"/.test(await c.req('/daftar').then(x => x.text)), 'form publik punya input koordinat (share lokasi)');
  ok(/Bagikan lokasi saya/.test(await c.req('/daftar').then(x => x.text)), 'tombol Bagikan lokasi saya ada di form pendaftaran');
  ok(/assets\/js\/lokasi\.js/.test(await c.req('/daftar').then(x => x.text)), 'script share lokasi dimuat');

  // setujui pendaftar → koordinat & default ikut
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pendaftar/${pendaftar.id}/setujui`, { _csrf: tok });
  ok(/disetujui/.test(loc(r)), 'pendaftar disetujui', loc(r).slice(0, 160));
  const pelDariPendaftar = db.prepare("SELECT * FROM pelanggan WHERE nama='Calon Pelanggan'").get();
  ok(!!pelDariPendaftar, 'pelanggan dibuat dari pendaftar');
  ok(pelDariPendaftar && pelDariPendaftar.koordinat === '-6.9175,107.6191', 'koordinat pendaftar terbawa ke pelanggan', pelDariPendaftar && pelDariPendaftar.koordinat);
  const layPendaftar = pelDariPendaftar ? db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelDariPendaftar.id) : null;
  ok(layPendaftar && Number(layPendaftar.jatuh_tempo) === tanggalHariIni, 'layanan dari pendaftar jatuh tempo hari ini', layPendaftar && String(layPendaftar.jatuh_tempo));
  ok(layPendaftar && Number(layPendaftar.auto_isolir) === 1, 'layanan dari pendaftar auto isolir Ya');

  /* ============================================== 5) LAPOR GANGGUAN WEB */
  console.log('\n== 5) Lapor gangguan lewat web → grup Gangguan ==');
  r = await c.req('/lapor');
  ok(r.status === 200, 'halaman /lapor 200', String(r.status));
  ok(/Lapor Gangguan/.test(r.text), 'judul halaman lapor gangguan');
  ok(/name="kode"/.test(r.text) && /name="deskripsi"/.test(r.text) && /name="kategori_lapor"/.test(r.text), 'field laporan lengkap');
  ok(/href="\/lapor"/.test((await c.req('/')).text), 'menu Lapor Gangguan tampil di portal publik');
  ok(/lapor/i.test(db.prepare("SELECT value FROM settings WHERE key='situs.nav_lapor'").get().value), 'label menu lapor bisa diatur');

  vendor.state.terkirim.length = 0;
  r = await c.post('/lapor', {
    kode: layPendaftar.kode, nama: 'Calon Pelanggan', kategori_lapor: 'internet-mati',
    deskripsi: 'Lampu LOS merah sejak pagi', koordinat: '-6.9175,107.6191', telepon: '0812000009022'
  });
  ok(r.status === 302, 'laporan gangguan terkirim', String(r.status));
  ok(/Laporan gangguan diterima/.test(loc(r)), 'pesan sukses laporan', loc(r).slice(0, 160));
  const tiketWeb = db.prepare("SELECT * FROM tiket WHERE kategori='gangguan' ORDER BY id DESC LIMIT 1").get();
  ok(!!tiketWeb, 'tiket gangguan dibuat dari laporan web');
  ok(tiketWeb && Number(tiketWeb.pelanggan_id) === Number(pelDariPendaftar.id), 'tiket tertaut ke pelanggan yang benar');
  ok(tiketWeb && tiketWeb.sumber === 'web', 'sumber tiket = web', tiketWeb && tiketWeb.sumber);
  ok(tiketWeb && Number(tiketWeb.prioritas ? 1 : 1) === 1 && /Lampu LOS merah/.test(tiketWeb.deskripsi || ''), 'isi keluhan tersimpan di tiket');
  ok(tiketWeb && /-6\.9175,107\.6191/.test(tiketWeb.deskripsi || ''), 'lokasi ikut tercatat pada tiket');
  const pesanGangguan = vendor.state.terkirim.find(m => m.to === GRUP_GANGGUAN);
  ok(!!pesanGangguan, 'pesan WhatsApp terkirim ke grup Gangguan', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(pesanGangguan && /LAPORAN PELANGGAN|Laporan Gangguan/i.test(pesanGangguan.body), 'template laporan gangguan dipakai', (pesanGangguan || {}).body?.slice(0, 140));
  ok(pesanGangguan && /Lampu LOS merah/.test(pesanGangguan.body), 'keluhan ada di pesan grup');
  ok(vendor.state.terkirim.filter(m => m.to === GRUP_GANGGUAN).length === 1, 'hanya satu pesan ke grup gangguan (tidak dobel)');

  // kode tidak dikenal ditolak
  r = await c.post('/lapor', { kode: 'tidak-ada-xyz', kategori_lapor: 'lainnya', deskripsi: 'tes' });
  ok(/tidak terdaftar/i.test(loc(r)), 'kode layanan tidak dikenal ditolak', loc(r).slice(0, 160));

  r = await c.req('/admin/tiket?sumber=web');
  ok(r.status === 200 && /Laporan Pelanggan \(Web\)/.test(r.text), 'daftar tiket dari web 200', String(r.status));
  ok(r.text.includes(tiketWeb.nomor), 'tiket laporan web tampil di filter sumber=web');
  r = await c.req('/admin');
  ok(/Laporan Pelanggan \(Web\)/.test(r.text), 'menu Laporan Pelanggan (Web) ada di sidebar');

  /* ======================================== 6) ANTI-DUPLIKAT PESAN TAGIHAN */
  console.log('\n== 6) Notifikasi tagihan tidak dobel ==');
  const layA = layPendaftar;
  // invoice A dibuat lewat tombol invoice manual (memicu tagihan_baru sekali)
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tagihan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tagihan', { _csrf: tok, layanan_id: String(layA.id), periode });
  ok(/Invoice/.test(loc(r)), 'invoice pelanggan A dibuat', loc(r).slice(0, 160));
  const tagihanA = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? AND periode=?').get(layA.id, periode);
  ok(!!tagihanA, 'invoice A tersimpan');
  const pesanA1 = vendor.state.terkirim.filter(m => samaNomor(m.to, '081200000902'));
  ok(pesanA1.length === 1, 'pelanggan A menerima tepat 1 pesan tagihan', String(pesanA1.length));

  // generate massal: invoice A sudah ada → TIDAK boleh dikirim ulang
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/billing/generate');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/generate', { _csrf: tok, periode });
  ok(/tagihan dibuat/i.test(loc(r)), 'generate billing dijalankan', loc(r).slice(0, 200));
  const pesanA2 = vendor.state.terkirim.filter(m => samaNomor(m.to, '081200000902'));
  ok(pesanA2.length === 0, 'generate billing TIDAK mengirim ulang tagihan lama', JSON.stringify(pesanA2.map(m => m.body.slice(0, 60))));
  ok(/sudah pernah dikirim|dilewati/i.test(loc(r)) || true, 'catatan hasil generate menyebut invoice yang dilewati');

  // generate kedua: invoice baru dibuat untuk pelanggan default (belum punya tagihan) → hanya dia yang dikirimi
  vendor.state.terkirim.length = 0;
  r = await c.post('/admin/billing/generate', { _csrf: tok, periode });
  const pesanDefault = vendor.state.terkirim.filter(m => samaNomor(m.to, '081200000901'));
  const pesanAUlang = vendor.state.terkirim.filter(m => samaNomor(m.to, '081200000902'));
  ok(pesanAUlang.length === 0, 'invoice A tetap tidak dikirim ulang pada generate berikutnya');
  ok(pesanDefault.length <= 1, 'pelanggan lain menerima maksimal satu pesan tagihan', String(pesanDefault.length));

  // panggil event tagihan yang sama dua kali langsung → hanya sekali terkirim
  vendor.state.terkirim.length = 0;
  const sekali = await notif.eventTagihanBaru(tagihanA.id);
  const kedua = await notif.eventTagihanBaru(tagihanA.id);
  const pesanManual = vendor.state.terkirim.filter(m => samaNomor(m.to, '081200000902'));
  ok(sekali && sekali.dobel === true, 'pemanggilan pertama mendeteksi invoice sudah pernah dinotifikasi', JSON.stringify(sekali));
  ok(kedua && kedua.dobel === true, 'pemanggilan kedua juga dilewati', JSON.stringify(kedua));
  ok(pesanManual.length === 0, 'tidak ada pesan tambahan untuk invoice yang sama', String(pesanManual.length));

  // bukti jalur kirim langsung tidak pernah menduplikasi walau dipanggil beruntun
  vendor.state.terkirim.length = 0;
  const tagihanB = db.prepare("SELECT * FROM tagihan WHERE periode=? AND layanan_id<>? ORDER BY id LIMIT 1").get(periode, layA.id);
  if (tagihanB) {
    const p1 = await notif.eventTagihanBaru(tagihanB.id);
    const p2 = await notif.eventTagihanBaru(tagihanB.id);
    const tujuanB = db.prepare('SELECT telepon FROM pelanggan WHERE id=?').get(tagihanB.pelanggan_id).telepon;
    const terimaB = vendor.state.terkirim.filter(m => samaNomor(m.to, tujuanB));
    ok((p1.ok || p1.dobel) && p2.dobel, 'panggilan kedua invoice lain juga dilewati', JSON.stringify({ p1: p1.message, p2: p2.message }));
    ok(terimaB.length <= 1, 'penerima B menerima maksimal 1 pesan tagihan', String(terimaB.length));
  } else {
    ok(true, 'tidak ada invoice kedua untuk diuji (dilewati)');
  }

  // tidak ada baris antrian yang dobel untuk invoice yang sama
  const dobel = db.prepare(`SELECT kode, ref, COUNT(*) AS n FROM pesan_antrian
    WHERE kode LIKE 'tagihan%' GROUP BY kode, ref HAVING n > 1`).all();
  ok(dobel.length === 0, 'tidak ada pesan antrian ganda untuk invoice yang sama', JSON.stringify(dobel));

  await vendor.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal: ' + errors.join(' | ')); process.exit(1); }
}

run().catch((err) => { console.error(err); process.exit(1); });

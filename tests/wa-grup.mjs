// Uji grup WhatsApp lanjutan:
//  1) 5 ID grup default akun pada blok "Pengingat Sebelum Jatuh Tempo"
//     (tersimpan, tervalidasi, dan benar-benar menerima pesan pengingat)
//  2) Kejadian OTOMATIS KIRIM baru: Tiket Gangguan Baru (Grup) & Tiket Pasang Baru (Grup)
//  3) Tujuan grup baru "Pasang Baru" terhubung ke template pasang baru
//     (pelanggan, teknisi, tiket grup pasang baru)
//  4) Tambah pelanggan baru → kirim WA ke pelanggan DAN ke grup pasang baru
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6011';
const DATA_DIR = process.env.BC_DATA_DIR;
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 28333);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-GRUP-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const auth = String(req.headers.authorization || '');
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (auth !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        if (!body.to) return kirim(406, { success: false, message: 'The to field is required.' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device Grup' } });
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
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const GRUP = {
  1: { nama: 'Grup NOC', id: '120363025223544745@g.us', tujuan: 'gangguan' },
  2: { nama: 'Grup Pasang Baru', id: '120363025223544746@g.us', tujuan: 'pasang-baru' },
  3: { nama: 'Grup Tagihan', id: '120363025223544747@g.us', tujuan: 'tagihan' },
  4: { nama: 'Grup Umum', id: '120363025223544748@g.us', tujuan: 'semua' },
  5: { nama: 'Grup Kosong', id: '', tujuan: 'semua' }
};

const run = async () => {
  const vendor = await mulaiVendor();
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  /* Tanggal pada ZONA APLIKASI (situs.timezone): penjadwal pengingat memakai jam
     dinding aplikasi (src/lib/waktu.js), jadi tanggal server (UTC) membuat
     “H-3” meleset satu hari saat WIB sudah melewati tengah malam. */
  const waktuLib = require('../src/lib/waktu');
  const bagKini = waktuLib.bagian();
  const tahun = bagKini.tahun;
  const bulan = bagKini.bulan;
  const periode = `${tahun}-${String(bulan).padStart(2, '0')}`;
  const PLUS3 = waktuLib.tambahHari(waktuLib.hariIni(), 3);

  console.log('\n== Setup akun WhatsApp & interval kirim ==');
  let r = await c.req('/admin/integrasi/whatsapp');
  let tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'CS Grup', nomor: '628100000001', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`, sender: '628100000001'
  });
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/jadwal/pesan', { _csrf: tok, kanal: 'whatsapp', aktif: '1', interval_menit: '0', limit: '500', jam_mulai: '00:00', jam_selesai: '23:59' });
  r = await c.req('/admin/situs');
  tok = c.csrf(r.text);
  await c.post('/admin/situs', {
    _csrf: tok, nama: 'BillingNet Uji', tagline: '', website: 'https://contoh.id/billing', alamat: '', telepon: '',
    email: '', zona: 'Asia/Jakarta', portal_aktif: '1', portal_judul: 'Cek', portal_pesan: 'Isi'
  });
  ok(true, 'akun WhatsApp, jadwal kirim & website disiapkan');

  console.log('\n== 1) 10 ID grup default akun pada blok Pengingat ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(r.status === 200, 'halaman Template Pesan terbuka');
  // Sejak permintaan #11 jumlah slot menjadi 10 (judul mengikuti jumlah baris).
  ok(/10 ID Grup Default Akun/.test(r.text), 'judul "10 ID Grup Default Akun" ada di blok pengingat');
  for (let i = 1; i <= 10; i++) {
    ok(new RegExp(`name="gid_${i}"`).test(r.text), `slot ID grup #${i} tersedia`);
    ok(new RegExp(`name="gpengingat_${i}"`).test(r.text), `centang pengingat grup #${i} tersedia`);
  }
  ok(/Pasang Baru<\/option>/.test(r.text), 'pilihan tujuan "Pasang Baru" ada di tabel grup');

  tok = c.csrf(r.text);
  const dataGrup = { _csrf: tok, pengingat_hari: '3', grup_aktif: '1' };
  for (const [i, g] of Object.entries(GRUP)) {
    dataGrup[`gnama_${i}`] = g.nama;
    dataGrup[`gid_${i}`] = g.id;
    dataGrup[`gtujuan_${i}`] = g.tujuan;
    // grup #1 & #3 dijadikan default pengingat
    if (i === '1' || i === '3') dataGrup[`gpengingat_${i}`] = '1';
  }
  r = await c.post('/admin/integrasi/whatsapp/template/otomatis', dataGrup);
  ok(r.status === 302 && /disimpan/.test(loc(r)), '5 ID grup default tersimpan', loc(r).slice(0, 160));
  const barisGrup = db.prepare('SELECT * FROM wa_grup ORDER BY id').all();
  ok(barisGrup.length === 10, 'tetap 10 slot grup (slot 6–10 tidak dihapus)', String(barisGrup.length));
  ok(barisGrup[0].id_grup === GRUP[1].id && barisGrup[1].id_grup === GRUP[2].id, 'ID grup #1 & #2 tersimpan');
  ok(barisGrup[1].tujuan === 'pasang-baru', 'tujuan grup #2 = pasang-baru', barisGrup[1].tujuan);
  ok(Number(barisGrup[0].default_pengingat) === 1 && Number(barisGrup[2].default_pengingat) === 1,
    'dua grup ditandai default pengingat');
  ok(Number(barisGrup[1].default_pengingat) === 0 && Number(barisGrup[3].default_pengingat) === 0,
    'grup lain tidak menerima pengingat');
  const sDefault = db.prepare("SELECT value FROM settings WHERE key='wa.grup_default'").get();
  ok(sDefault && sDefault.value === GRUP[1].id, 'variabel {idgrup} default memakai grup pengingat pertama', sDefault && sDefault.value);

  console.log('\n== Validasi ID grup tidak valid ==');
  tok = c.csrf((await c.req('/admin/integrasi/whatsapp/template')).text);
  r = await c.post('/admin/integrasi/whatsapp/template/otomatis', { _csrf: tok, gid_4: 'bukan-id-grup', gnama_4: 'Salah' });
  ok(/tidak valid/.test(loc(r)), 'ID grup tanpa @g.us ditolak', loc(r).slice(0, 160));
  ok(db.prepare('SELECT id_grup FROM wa_grup WHERE id=4').get().id_grup === GRUP[4].id, 'data lama tidak rusak saat validasi gagal');

  console.log('\n== Pengingat benar-benar dikirim ke grup default ==');
  // pelanggan + layanan + tagihan H-3
  db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, tanggal_daftar, aktif) VALUES ('lyn07001','Budi Pengingat','081200000011','Jl Uji',?,1)`).run(`${periode}-01`);
  const pelId = db.prepare("SELECT id FROM pelanggan WHERE kode='lyn07001'").get().id;
  db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status, maks_hari_isolir)
    VALUES ('lyn07001', ?, 1, 200000, ?, 10, 'aktif', 0)`).run(pelId, `${periode}-01`);
  const layId = db.prepare("SELECT id FROM layanan WHERE kode='lyn07001'").get().id;
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, dibayar, jatuh_tempo, status, created_at)
    VALUES ('INV-INGAT-GRUP', ?, ?, ?, 200000, 200000, 0, ?, 'belum', ?)`).run(pelId, layId, `${tahun}-04`, PLUS3, new Date().toISOString());

  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const dataOtomatis = { _csrf: tok, pengingat_hari: '3', grup_aktif: '1', otomatis_pengingat: '1', tpl_pengingat: 'pengingat' };
  for (const [i, g] of Object.entries(GRUP)) {
    dataOtomatis[`gnama_${i}`] = g.nama;
    dataOtomatis[`gid_${i}`] = g.id;
    dataOtomatis[`gtujuan_${i}`] = g.tujuan;
    if (i === '1' || i === '3') dataOtomatis[`gpengingat_${i}`] = '1';
  }
  await c.post('/admin/integrasi/whatsapp/template/otomatis', dataOtomatis);

  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/pengingat', { _csrf: tok });
  ok(/pengingat/i.test(loc(r)), 'tombol kirim pengingat dijalankan', loc(r).slice(0, 140));
  const keGrupNoc = vendor.state.terkirim.filter(m => m.to === GRUP[1].id);
  const keGrupTagihan = vendor.state.terkirim.filter(m => m.to === GRUP[3].id);
  const keGrupPasang = vendor.state.terkirim.filter(m => m.to === GRUP[2].id);
  const kePelanggan = vendor.state.terkirim.filter(m => m.to === '6281200000011');
  ok(kePelanggan.length === 1, 'pengingat tetap dikirim ke pelanggan', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(keGrupNoc.length === 1, 'pengingat terkirim ke grup default #1 (NOC)', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(keGrupTagihan.length === 1, 'pengingat terkirim ke grup default #3 (Tagihan)');
  ok(keGrupPasang.length === 0, 'grup yang tidak dicentang tidak menerima pengingat');
  ok(keGrupNoc[0] && /@g\.us$/.test(keGrupNoc[0].to), 'ID grup tidak diubah menjadi nomor telepon');
  ok(keGrupNoc[0] && /Kami ingatkan tagihan|PENGINGAT TAGIHAN/i.test(keGrupNoc[0].body), 'isi pengingat memakai template pengingat', (keGrupNoc[0] || {}).body?.slice(0, 100));
  ok(keGrupNoc[0] && !/\{[a-z_]+\}/.test(keGrupNoc[0].body), 'variabel pengingat sudah diganti');

  console.log('\n== 2) Kejadian baru: Tiket Gangguan Baru (Grup) & Tiket Pasang Baru (Grup) ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(/Gangguan Baru[^<]*Grup/i.test(r.text), 'kejadian "Gangguan Baru (Grup)" ada di OTOMATIS KIRIM');
  ok(/Tiket Pasang Baru \(Grup\)/.test(r.text), 'kejadian "Tiket Pasang Baru (Grup)" ada');
  tok = c.csrf(r.text);
  const semua = {};
  for (const m of r.text.matchAll(/name="tpl_([a-z_]+)"/g)) semua[m[1]] = true;
  ok(semua.tiket_gangguan_grup && semua.tiket_pasang_grup, 'pemilihan template untuk kedua kejadian grup tersedia');
  ok(semua.pelanggan_baru_grup, 'kejadian "Pelanggan Baru (Grup Pasang Baru)" tersedia');

  // teknisi untuk tiket
  r = await c.req('/admin/pengguna/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', { _csrf: tok, nama: 'Teknisi Grup', username: 'tekgrup', password: 'tekgrup123', role: 'teknisi', telepon: '628120000002', aktif: '1' });
  const teknisi = db.prepare("SELECT * FROM users WHERE username='tekgrup'").get();

  // aktifkan kejadian grup tiket + pasang baru
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const dataTiket = {
    _csrf: tok, pengingat_hari: '3', grup_aktif: '1',
    otomatis_tiket_teknisi: '1', tpl_tiket_teknisi: 'tiket_baru',
    otomatis_tiket_pelanggan: '1', tpl_tiket_pelanggan: 'tiket_pelanggan',
    /* Template lama (tiket_grup / tiket_pasang_grup) sudah dihapus → grup Gangguan
       memakai “Laporan Gangguan dari Web”, grup Pasang Baru memakai
       “Pendaftaran Pasang Baru”. */
    otomatis_tiket_gangguan_grup: '1', tpl_tiket_gangguan_grup: 'lapor_gangguan_grup',
    otomatis_tiket_pasang_grup: '1', tpl_tiket_pasang_grup: 'pendaftar_baru_grup',
    otomatis_tiket_pemasangan: '1', tpl_tiket_pemasangan: 'tiket_pasang'
  };
  for (const [i, g] of Object.entries(GRUP)) {
    dataTiket[`gnama_${i}`] = g.nama;
    dataTiket[`gid_${i}`] = g.id;
    dataTiket[`gtujuan_${i}`] = g.tujuan;
  }
  await c.post('/admin/integrasi/whatsapp/template/otomatis', dataTiket);

  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Gangguan baru grup', deskripsi: 'Kabel putus', kategori: 'gangguan',
    pelanggan_id: String(pelId), layanan_id: String(layId), prioritas: 'tinggi', assigned_to: String(teknisi.id), sla_jam: '8'
  });
  ok(r.status === 302 && /WA:/.test(loc(r)), 'tiket gangguan baru dibuat', loc(r).slice(0, 160));
  const grupNoc = vendor.state.terkirim.filter(m => m.to === GRUP[1].id);
  ok(grupNoc.length === 1, 'tiket gangguan baru otomatis dikirim ke grup Gangguan (#1)', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(grupNoc[0] && /\[LAPORAN PELANGGAN\]/.test(grupNoc[0].body), 'isi memakai template “Laporan Gangguan dari Web”', (grupNoc[0] || {}).body?.slice(0, 90));
  ok(grupNoc[0] && /Gangguan baru grup/.test(grupNoc[0].body), 'topik tiket ikut terkirim ke grup gangguan');
  ok(vendor.state.terkirim.filter(m => m.to === GRUP[2].id).length === 0, 'grup Pasang Baru tidak menerima tiket gangguan');

  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Pasang baru grup', deskripsi: 'Pemasangan ONT', kategori: 'pemasangan',
    pelanggan_id: String(pelId), prioritas: 'normal', assigned_to: String(teknisi.id), sla_jam: '24'
  });
  ok(r.status === 302 && /WA:/.test(loc(r)), 'tiket pasang baru dibuat', loc(r).slice(0, 160));
  const grupPasang = vendor.state.terkirim.filter(m => m.to === GRUP[2].id);
  ok(grupPasang.length === 1, 'tiket pasang baru dikirim ke grup tujuan Pasang Baru (#2)', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(grupPasang[0] && /\[PENDAFTARAN BARU\]/.test(grupPasang[0].body), 'isi memakai template “Pendaftaran Pasang Baru”', (grupPasang[0] || {}).body?.slice(0, 90));
  ok(vendor.state.terkirim.filter(m => m.to === GRUP[1].id).length === 0, 'grup Gangguan tidak menerima tiket pasang baru');
  ok(vendor.state.terkirim.filter(m => m.to === '628120000002').length === 1, 'teknisi tetap menerima tiket pasang baru');

  console.log('\n== 3) Tujuan grup "Pasang Baru" terhubung template pasang baru ==');
  // matikan kejadian grup pasang → tidak ada pesan ke grup pasang
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const off = { _csrf: tok, pengingat_hari: '3', grup_aktif: '1', otomatis_tiket_pemasangan: '1', tpl_tiket_pemasangan: 'tiket_pasang' };
  for (const [i, g] of Object.entries(GRUP)) {
    off[`gnama_${i}`] = g.nama; off[`gid_${i}`] = g.id; off[`gtujuan_${i}`] = g.tujuan;
  }
  await c.post('/admin/integrasi/whatsapp/template/otomatis', off);
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Pasang grup off', kategori: 'pemasangan', pelanggan_id: String(pelId),
    prioritas: 'normal', assigned_to: String(teknisi.id), sla_jam: '24'
  });
  ok(vendor.state.terkirim.filter(m => m.to === GRUP[2].id).length === 0, 'kejadian grup pasang nonaktif → grup tidak dikirimi');
  ok(vendor.state.terkirim.filter(m => m.to === '628120000002').length === 1, 'teknisi tetap dikirimi walau grup nonaktif');

  console.log('\n== 4) Tambah pelanggan baru → WA ke pelanggan + grup Pasang Baru ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const dataPel = {
    _csrf: tok, pengingat_hari: '3', grup_aktif: '1',
    otomatis_pelanggan_baru: '1', tpl_pelanggan_baru: 'pelanggan_baru',
    otomatis_pelanggan_baru_grup: '1', tpl_pelanggan_baru_grup: 'pendaftar_baru_grup'
  };
  for (const [i, g] of Object.entries(GRUP)) {
    dataPel[`gnama_${i}`] = g.nama; dataPel[`gid_${i}`] = g.id; dataPel[`gtujuan_${i}`] = g.tujuan;
  }
  await c.post('/admin/integrasi/whatsapp/template/otomatis', dataPel);
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];

  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Baru WA', telepon: '081200000444', alamat: 'Jl Pasang Baru 1', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', tarif: '200000', jatuh_tempo: '10',
    kode_unik_aktif: '0', mt_action: ''
  });
  ok(r.status === 302 && /WA:/.test(loc(r)), 'tambah pelanggan menjalankan pesan otomatis', loc(r).slice(0, 200));
  const kePelangganBaru = vendor.state.terkirim.filter(m => m.to === '6281200000444');
  const keGrupPasangBaru = vendor.state.terkirim.filter(m => m.to === GRUP[2].id);
  ok(kePelangganBaru.length === 1, 'pesan WhatsApp terkirim ke pelanggan baru', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(kePelangganBaru[0] && /Selamat datang Pelanggan Baru WA/.test(kePelangganBaru[0].body), 'template pelanggan_baru dipakai untuk pelanggan', (kePelangganBaru[0] || {}).body?.slice(0, 90));
  ok(keGrupPasangBaru.length === 1, 'pesan juga dikirim ke grup tujuan Pasang Baru (#2)');
  ok(keGrupPasangBaru[0] && /\[PENDAFTARAN BARU\]/.test(keGrupPasangBaru[0].body),
    'template “Pendaftaran Pasang Baru” dipakai untuk grup Pasang Baru', (keGrupPasangBaru[0] || {}).body?.slice(0, 90));
  ok(keGrupPasangBaru[0] && /Pelanggan Baru WA/.test(keGrupPasangBaru[0].body), 'nama pelanggan masuk ke pesan grup');
  ok(vendor.state.terkirim.filter(m => m.to === GRUP[1].id || m.to === GRUP[3].id).length === 0,
    'grup lain (Gangguan/Tagihan) tidak menerima pesan pelanggan baru');

  // pelanggan tanpa nomor telepon: grup tetap menerima
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Tanpa Nomor', alamat: 'Jl Uji', area_id: areaId, tanggal_daftar: `${periode}-02`,
    aktif: '1', paket_id: '1', jatuh_tempo: '10', kode_unik_aktif: '0', mt_action: ''
  });
  ok(vendor.state.terkirim.filter(m => m.to === GRUP[2].id).length === 1, 'pelanggan tanpa nomor telepon → grup pasang baru tetap menerima');
  // grup bertujuan "Semua" (#4) juga menerima — semua penerima harus ID grup, bukan nomor kosong/aneh.
  ok(vendor.state.terkirim.every(m => /@g\.us$/.test(m.to)), 'tidak ada pengiriman ke nomor kosong', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(vendor.state.terkirim.some(m => m.to === GRUP[4].id), 'grup tujuan "Semua" ikut menerima pesan pelanggan baru');

  console.log('\n== Tujuan grup "Pasang Baru" bisa dipilih di ID Grup WhatsApp ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  const opsiPasang = /<option value="pasang-baru"[^>]*selected>Pasang Baru<\/option>/.test(r.text);
  ok(opsiPasang, 'grup #2 tampil terpilih dengan tujuan Pasang Baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup NOC', id_1: GRUP[1].id, tujuan_1: 'gangguan', status_1: '1',
    nama_2: 'Grup Pasang Baru', id_2: GRUP[2].id, tujuan_2: 'pasang-baru', status_2: '1',
    nama_3: 'Grup Tagihan', id_3: GRUP[3].id, tujuan_3: 'tagihan', status_3: '1',
    nama_4: 'Grup Umum', id_4: GRUP[4].id, tujuan_4: 'semua', status_4: '1',
    nama_5: 'Grup Kosong', id_5: '', tujuan_5: 'semua', status_5: '1'
  });
  ok(/ID grup WhatsApp disimpan/.test(loc(r)), 'simpan dari blok ID Grup WhatsApp tetap bekerja');
  ok(db.prepare('SELECT tujuan FROM wa_grup WHERE id=2').get().tujuan === 'pasang-baru', 'tujuan pasang-baru bertahan');

  console.log('\n== Semua pesan grup memakai ID berakhiran @g.us ==');
  const pesanGrup = vendor.state.terkirim.filter(m => /@g\.us$/.test(m.to));
  ok(pesanGrup.length > 0, 'ada pesan grup yang tercatat', String(pesanGrup.length));
  ok(pesanGrup.every(m => !/^62/.test(m.to)), 'tidak ada ID grup yang dinormalisasi menjadi nomor 62…');

  await vendor.close();
  db.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error(e); process.exit(1); });

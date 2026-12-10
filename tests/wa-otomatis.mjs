// Uji "Template Pesan WhatsApp = otomatis kirim sesuai setingan template".
//
// Vendor StarSender ditiru (kontrak nyata POST /api/send, header Authorization).
// Setiap kejadian dipicu lewat route HTTP aplikasi (bukan memanggil lib langsung)
// lalu pesan yang benar-benar diterima vendor diperiksa: tujuan, isi template,
// variabel yang sudah diganti, dan ID grup yang tidak diubah menjadi nomor.
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5811';
const DATA_DIR = process.env.BC_DATA_DIR;
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 28222);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor StarSender tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-AUTO-1' };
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
        state.terkirim.push({ to: body.to, body: body.body || '', tipe: body.messageType, waktu: new Date().toISOString() });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device Auto' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [{ id: 1, name: 'Device Auto', status: 'connected' }] });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ server, state, close: () => new Promise(x => server.close(x)) })));
}

/* ------------------------------------------------------------------- client */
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

const run = async () => {
  const vendor = await mulaiVendor();
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  /* Semua tanggal dihitung pada ZONA APLIKASI (situs.timezone). Penjadwal
     pengingat/ulang tahun memakai jam dinding aplikasi (src/lib/waktu.js), jadi
     memakai jam server (UTC) membuat “+3 hari” meleset satu hari saat WIB sudah
     melewati tengah malam. */
  const waktuLib = require('../src/lib/waktu');
  const bagianKini = waktuLib.bagian();
  const tahun = bagianKini.tahun;
  const bulan = bagianKini.bulan;
  const periode = `${tahun}-${String(bulan).padStart(2, '0')}`;
  /* Tanggal LOKAL (bukan `toISOString()` yang memakai UTC): pada dini hari WIB
     tanggal UTC masih kemarin, sehingga “jatuh tempo +3 hari” terbaca 2 hari dan
     tanggal lahir tidak cocok dengan “hari ini” versi server. */
  const ymdLokal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hariIni = waktuLib.hariIni();
  const PLUS3 = waktuLib.tambahHari(hariIni, 3);
  const tglLahirHariIni = hariIni;   // ulang tahun = tanggal hari ini (zona aplikasi)

  console.log('\n== Setup: akun WhatsApp, grup, teknisi, area ==');
  let r = await c.req('/admin/integrasi/whatsapp');
  let tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'CS Auto', nomor: '628100000001', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`, sender: '628100000001', keterangan: 'uji otomatis'
  });
  ok(r.status === 302 && /ok=|disimpan|ditambahkan/.test(loc(r)), 'akun WhatsApp tersimpan', loc(r).slice(0, 140));

  // grup
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup NOC', id_1: '120363025223544745@g.us', tujuan_1: 'gangguan', status_1: '1',
    nama_2: 'Grup Pasang Baru', id_2: '120363025223544746@g.us', tujuan_2: 'pasang-baru', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '0'
  });
  ok(/ID grup WhatsApp disimpan/.test(loc(r)), 'dua ID grup tersimpan');

  // teknisi dengan nomor HP
  r = await c.req('/admin/pengguna/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', { _csrf: tok, nama: 'Teknisi Lapangan', username: 'teknisi1', password: 'teknisi123', role: 'teknisi', telepon: '628120000002', aktif: '1' });
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const teknisi = db.prepare("SELECT * FROM users WHERE username='teknisi1'").get();
  ok(!!teknisi && teknisi.telepon === '628120000002', 'teknisi punya nomor telepon');

  // area + paket + sales
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];

  // aktifkan semua kejadian otomatis + template default
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const otomatis = {
    tagihan_baru: 'tagihan_baru', pelanggan_baru: 'pelanggan_baru', layanan_baru: 'pelanggan_baru',
    pembayaran_gateway: 'pembayaran_diterima', pembayaran_diterima: 'pembayaran_diterima', jatuh_tempo: 'jatuh_tempo',
    pengingat: 'pengingat', isolir: 'isolir', ulang_tahun: 'ulang_tahun', tiket_teknisi: 'tiket_baru',
    tiket_pelanggan: 'tiket_pelanggan', tiket_grup: 'lapor_gangguan_grup', tiket_pemasangan: 'tiket_pasang',
    tiket_update: 'tiket_update', tiket_update_pelanggan: 'tiket_update', tiket_selesai: 'tiket_selesai',
    tiket_selesai_grup: 'tiket_selesai_grup', tiket_pemasangan_selesai: 'tiket_pasang_selesai_grup',
    /* template lama dihapus → gangguan: “Laporan Gangguan dari Web”,
       pasang baru: “Pendaftaran Pasang Baru” */
    tiket_gangguan_grup: 'lapor_gangguan_grup', tiket_pasang_grup: 'pendaftar_baru_grup'
  };
  const data = { _csrf: tok, pengingat_hari: '3', grup_aktif: '1', grup_default: '120363025223544745@g.us' };
  for (const [k, tpl] of Object.entries(otomatis)) {
    data[`otomatis_${k}`] = '1';
    data[`tpl_${k}`] = tpl;
  }
  r = await c.post('/admin/integrasi/whatsapp/template/otomatis', data);
  ok(/kirim otomatis disimpan/.test(loc(r)), 'semua kejadian otomatis diaktifkan');
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(/name="tpl_tiket_grup"/.test(r.text) && /Template yang dipakai/.test(r.text), 'pemilihan template per kejadian tampil di halaman');

  // interval 0 menit: pesan transaksional tidak tertahan oleh interval broadcast
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/jadwal/pesan', { _csrf: tok, kanal: 'whatsapp', aktif: '1', interval_menit: '0', limit: '500', jam_mulai: '00:00', jam_selesai: '23:59' });

  // kunci situs agar link tagihan ada isinya
  r = await c.req('/admin/situs');
  tok = c.csrf(r.text);
  await c.post('/admin/situs', {
    _csrf: tok, nama: 'BillingNet Uji', tagline: '', website: 'https://contoh.id/billing', alamat: '', telepon: '',
    email: '', zona: 'Asia/Jakarta', portal_aktif: '1', portal_judul: 'Cek', portal_pesan: 'Isi'
  });

  console.log('\n== 1) Pelanggan baru → pesan otomatis (template pelanggan_baru) ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Budi Otomatis', telepon: '081200000111', alamat: 'Jl Otomatis 1', area_id: areaId,
    tanggal_daftar: hariIni, tanggal_lahir: tglLahirHariIni,
    aktif: '1', paket_id: '1', tarif: '200000', jatuh_tempo: '10', kode_unik_aktif: '0',
    mt_action: '', auto_isolir: '1', maks_hari_isolir: '0', aksi_isolir: 'change-profile'
  });
  ok(r.status === 302 && /WA:/.test(loc(r)), 'simpan pelanggan menjalankan pesan otomatis', loc(r).slice(0, 200));
  const pelId = (/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1];
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id=?').get(Number(pelId));
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(Number(pelId));
  ok(!!pel && !!lay, 'pelanggan & layanan dibuat');
  ok(pel.kode === lay.kode, 'kode pelanggan = no. layanan', `${pel.kode} / ${lay.kode}`);

  let kirim = vendor.state.terkirim.filter(m => m.to === '6281200000111' || m.to === '628200000111'.slice(0, 0));
  const pesanPelanggan = vendor.state.terkirim.filter(m => m.to === '6281200000111');
  ok(pesanPelanggan.length === 1, 'satu pesan terkirim ke nomor pelanggan', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  const isiPel = pesanPelanggan[0] ? pesanPelanggan[0].body : '';
  ok(/Selamat datang Budi Otomatis/.test(isiPel), 'template pelanggan_baru terkirim', isiPel.slice(0, 120));
  ok(!/\{[a-z_]+\}/.test(isiPel), 'variabel template sudah diganti (tidak ada {nama})', isiPel.slice(0, 140));
  ok(new RegExp(lay.kode).test(isiPel), 'no. layanan muncul di pesan', isiPel.slice(0, 160));
  ok(/contoh\.id\/billing/.test(isiPel), 'link pelanggan dari situs.website ikut terisi', isiPel.slice(-140));

  console.log('\n== 2) Buat tagihan → pesan tagihan_baru ==');
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tagihan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tagihan', { _csrf: tok, layanan_id: String(lay.id), periode, jumlah: '200000' });
  ok(r.status === 302 && /WA:/.test(loc(r)), 'buat invoice mengirim pesan otomatis', loc(r).slice(0, 200));
  let pesan = vendor.state.terkirim.find(m => m.to === '6281200000111');
  ok(!!pesan, 'pesan tagihan sampai ke pelanggan');
  ok(pesan && /Jatuh Tempo Pembayaran|TAGIHAN INTERNET/i.test(pesan.body), 'isi memakai template tagihan_baru', (pesan || {}).body?.slice(0, 120));
  ok(pesan && /Rp 200\.000/.test(pesan.body), 'nominal tagihan terisi');
  ok(pesan && /\{nama\}|\{nominal\}|\{periode\}/.test(pesan.body) === false, 'tidak ada variabel tersisa');

  console.log('\n== 3) Ganti template kejadian → isi pesan mengikuti setingan ==');
  r = await c.req('/admin/integrasi/whatsapp/template?tpl=tagihan_custom');
  tok = c.csrf(r.text);
  const idTpl = (/name="id" value="(\d+)"/.exec(r.text) || [])[1];
  r = await c.post('/admin/integrasi/whatsapp/template/simpan', {
    _csrf: tok, id: idTpl, kode: 'tagihan_custom', ke: 'tagihan_custom', nama: 'Notifikasi Tagihan Custom', aktif: '1',
    isi: 'KHUSUS-UJI {nama} periode {periode} nominal {nominal} invoice {invoice}'
  });
  ok(/disimpan/.test(loc(r)), 'template custom disimpan');
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const data2 = { _csrf: tok, pengingat_hari: '3', grup_aktif: '1', grup_default: '120363025223544745@g.us' };
  for (const [k, tpl] of Object.entries(otomatis)) {
    data2[`otomatis_${k}`] = '1';
    data2[`tpl_${k}`] = k === 'tagihan_baru' ? 'tagihan_custom' : tpl;
  }
  await c.post('/admin/integrasi/whatsapp/template/otomatis', data2);
  vendor.state.terkirim.length = 0;
  // invoice periode lain agar bisa dibuat lagi
  r = await c.req('/admin/tagihan/baru');
  tok = c.csrf(r.text);
  /* Periode HARUS berbeda dari `periode` (bulan berjalan) — dulu ditulis mati
     `${tahun}-12`, sehingga uji ini gagal setiap kali dijalankan pada bulan
     Desember (invoice dianggap duplikat → tidak ada WA). */
  const periodeLain = (() => {
    const d = new Date(tahun, bulan, 1); // bulan (1-12) = bulan berikutnya
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  })();
  r = await c.post('/admin/tagihan', { _csrf: tok, layanan_id: String(lay.id), periode: periodeLain, jumlah: '150000' });
  ok(/WA:/.test(loc(r)), 'invoice kedua mengirim pesan');
  pesan = vendor.state.terkirim.find(m => m.to === '6281200000111');
  ok(pesan && /^KHUSUS-UJI Budi Otomatis periode/.test(pesan.body), 'isi mengikuti template yang dipilih (tagihan_custom)', (pesan || {}).body?.slice(0, 140));
  ok(pesan && /nominal 150\.000/.test(pesan.body), 'nominal sesuai invoice kedua', (pesan || {}).body);

  console.log('\n== 4) Tiket gangguan → teknisi + pelanggan + grup ==');
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Internet mati', deskripsi: 'Lampu LOS merah', kategori: 'gangguan',
    pelanggan_id: String(pelId), layanan_id: String(lay.id), prioritas: 'tinggi', assigned_to: String(teknisi.id), sla_jam: '8'
  });
  ok(r.status === 302 && /WA:/.test(loc(r)), 'tiket gangguan mengirim pesan otomatis', loc(r).slice(0, 200));
  const keTeknisi = vendor.state.terkirim.filter(m => m.to === '628120000002');
  const kePelanggan = vendor.state.terkirim.filter(m => m.to === '6281200000111');
  const keGrup = vendor.state.terkirim.filter(m => m.to === '120363025223544745@g.us');
  ok(keTeknisi.length === 1, 'pesan ke teknisi terkirim ke nomor teknisi', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
  ok(keTeknisi[0] && /Tiket baru untuk teknisi Teknisi Lapangan/.test(keTeknisi[0].body), 'template tiket_baru untuk teknisi', (keTeknisi[0] || {}).body?.slice(0, 120));
  ok(keTeknisi[0] && /Internet mati/.test(keTeknisi[0].body), 'judul tiket masuk ke pesan teknisi');
  ok(kePelanggan.length === 1 && /laporan Anda sudah kami terima/.test(kePelanggan[0].body), 'pesan ke pelanggan memakai template tiket_pelanggan');
  ok(keGrup.length === 1, 'pesan ke grup WhatsApp terkirim');
  ok(keGrup[0] && /@g\.us$/.test(keGrup[0].to), 'ID grup tidak diubah menjadi nomor telepon', (keGrup[0] || {}).to);
  ok(keGrup[0] && /\[LAPORAN PELANGGAN\]/.test(keGrup[0].body), 'isi pesan grup memakai template “Laporan Gangguan dari Web”');
  const tiketId = (/\/admin\/tiket\/(\d+)/.exec(loc(r)) || [])[1];

  console.log('\n== 5) Tiket pemasangan baru → teknisi + grup ==');
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Pasang baru Jl Otomatis', deskripsi: 'Pemasangan ONT', kategori: 'pemasangan',
    pelanggan_id: String(pelId), prioritas: 'normal', assigned_to: String(teknisi.id), sla_jam: '24'
  });
  ok(r.status === 302 && /WA:/.test(loc(r)), 'tiket pemasangan mengirim pesan otomatis', loc(r).slice(0, 200));
  const pasangTeknisi = vendor.state.terkirim.find(m => m.to === '628120000002');
  const pasangGrup = vendor.state.terkirim.find(m => m.to === '120363025223544746@g.us');
  ok(pasangTeknisi && /TIKET PASANG BARU — TEKNISI|TIKET PEMASANGAN BARU/.test(pasangTeknisi.body), 'template tiket_pasang ke teknisi', (pasangTeknisi || {}).body?.slice(0, 120));
  ok(pasangGrup && /\[PENDAFTARAN BARU\]/.test(pasangGrup.body), 'template “Pendaftaran Pasang Baru” ke grup Pasang Baru', (pasangGrup || {}).body?.slice(0, 120));
  const tiketPasangId = (/\/admin\/tiket\/(\d+)/.exec(loc(r)) || [])[1];

  console.log('\n== 6) Update status & selesai tiket ==');
  vendor.state.terkirim.length = 0;
  r = await c.req(`/admin/tiket/${tiketId}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/${tiketId}/status`, { _csrf: tok, status: 'diproses', assigned_to: String(teknisi.id) });
  ok(/Status tiket menjadi diproses/.test(loc(r)), 'status tiket diperbarui', loc(r).slice(0, 180));
  const updatePel = vendor.state.terkirim.find(m => m.to === '6281200000111');
  ok(updatePel && /Update tiket TKT\/|UPDATE (TIKET|PENANGANAN)/i.test(updatePel.body), 'pesan update memakai template tiket_update (pelanggan)', (updatePel || {}).body?.slice(0, 120));

  vendor.state.terkirim.length = 0;
  r = await c.req(`/admin/tiket/${tiketPasangId}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/${tiketPasangId}/status`, { _csrf: tok, status: 'selesai', assigned_to: String(teknisi.id) });
  ok(/Status tiket menjadi selesai/.test(loc(r)), 'tiket pemasangan diselesaikan');
  const selesai = vendor.state.terkirim.find(m => m.to === '6281200000111');
  ok(selesai && /sudah SELESAI/.test(selesai.body), 'pesan selesai memakai template tiket_selesai', (selesai || {}).body?.slice(0, 140));

  console.log('\n== 6b) Tiket SELESAI → pesan ke ID grup WhatsApp ==');
  // pastikan grup gangguan aktif
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup NOC', id_1: '120363025223544745@g.us', tujuan_1: 'gangguan', status_1: '1',
    nama_2: 'Grup Pasang Baru', id_2: '120363025223544746@g.us', tujuan_2: 'pasang-baru', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '0'
  });

  // tiket gangguan baru lalu diselesaikan
  fact: {
    vendor.state.terkirim.length = 0;
    r = await c.req('/admin/tiket/baru');
    tok = c.csrf(r.text);
    r = await c.post('/admin/tiket', {
      _csrf: tok, judul: 'Kabel putus', deskripsi: 'Kabel drop putus', kategori: 'gangguan',
      pelanggan_id: String(pelId), layanan_id: String(lay.id), prioritas: 'normal',
      assigned_to: String(teknisi.id), sla_jam: '24'
    });
    const idGangguan = (/\/admin\/tiket\/(\d+)/.exec(loc(r)) || [])[1];
    ok(!!idGangguan, 'tiket gangguan dibuat untuk uji selesai');
    vendor.state.terkirim.length = 0;
    r = await c.req(`/admin/tiket/${idGangguan}`);
    tok = c.csrf(r.text);
    r = await c.post(`/admin/tiket/${idGangguan}/status`, { _csrf: tok, status: 'selesai', assigned_to: String(teknisi.id) });
    ok(/Status tiket menjadi selesai/.test(loc(r)), 'tiket gangguan diselesaikan');
    const keGrupSelesai = vendor.state.terkirim.filter(m => m.to === '120363025223544745@g.us');
    ok(keGrupSelesai.length === 1, 'pesan tiket selesai gangguan terkirim ke ID grup', JSON.stringify(vendor.state.terkirim.map(m => m.to)));
    const isiGrup = keGrupSelesai[0] ? keGrupSelesai[0].body : '';
    ok(/^\[SELESAI TKT\//.test(isiGrup), 'isi memakai template tiket_selesai_grup', isiGrup.slice(0, 100));
    ok(/Kabel putus/.test(isiGrup), 'topik tiket masuk ke pesan grup');
    ok(/Teknisi Lapangan/.test(isiGrup), 'nama teknisi masuk ke pesan grup');
    ok(/@g\.us$/.test(keGrupSelesai[0].to), 'ID grup tidak diubah menjadi nomor');
    ok(!/\{[a-z_]+\}/.test(isiGrup), 'tidak ada variabel tersisa pada pesan grup', isiGrup.slice(0, 160));
  }

  // tiket pemasangan baru lalu diselesaikan → template pasang selesai grup
  fact2: {
    vendor.state.terkirim.length = 0;
    r = await c.req('/admin/tiket/baru');
    tok = c.csrf(r.text);
    r = await c.post('/admin/tiket', {
      _csrf: tok, judul: 'Pasang baru Jl Selesai', deskripsi: 'Pemasangan selesai', kategori: 'pemasangan',
      pelanggan_id: String(pelId), prioritas: 'normal', assigned_to: String(teknisi.id), sla_jam: '24'
    });
    const idPasang = (/\/admin\/tiket\/(\d+)/.exec(loc(r)) || [])[1];
    vendor.state.terkirim.length = 0;
    r = await c.req(`/admin/tiket/${idPasang}`);
    tok = c.csrf(r.text);
    r = await c.post(`/admin/tiket/${idPasang}/status`, { _csrf: tok, status: 'selesai', assigned_to: String(teknisi.id) });
    ok(/Status tiket menjadi selesai/.test(loc(r)), 'tiket pemasangan diselesaikan');
    const grupPasang = vendor.state.terkirim.filter(m => m.to === '120363025223544746@g.us');
    ok(grupPasang.length === 1, 'pesan tiket pasang selesai terkirim ke ID grup Pasang Baru');
    const isiPasang = grupPasang[0] ? grupPasang[0].body : '';
    ok(/^\[PASANG SELESAI TKT\//.test(isiPasang), 'isi memakai template tiket_pasang_selesai_grup', isiPasang.slice(0, 100));
    ok(/Pemasangan selesai/.test(isiPasang), 'catatan pemasangan masuk ke pesan grup');
  }

  // bila kejadian grup dimatikan → tidak ada pesan ke grup
  fact3: {
    r = await c.req('/admin/integrasi/whatsapp/template');
    tok = c.csrf(r.text);
    const data3 = { _csrf: tok, pengingat_hari: '3', grup_aktif: '1', grup_default: '120363025223544745@g.us' };
    for (const [k, tpl] of Object.entries(otomatis)) {
      data3[`otomatis_${k}`] = (k === 'tiket_selesai_grup') ? '0' : '1';
      data3[`tpl_${k}`] = tpl;
    }
    await c.post('/admin/integrasi/whatsapp/template/otomatis', data3);
    vendor.state.terkirim.length = 0;
    r = await c.req('/admin/tiket/baru');
    tok = c.csrf(r.text);
    r = await c.post('/admin/tiket', {
      _csrf: tok, judul: 'Gangguan tanpa grup', deskripsi: 'uji', kategori: 'gangguan',
      pelanggan_id: String(pelId), prioritas: 'normal', assigned_to: String(teknisi.id), sla_jam: '24'
    });
    const idTanpa = (/\/admin\/tiket\/(\d+)/.exec(loc(r)) || [])[1];
    vendor.state.terkirim.length = 0;
    r = await c.req(`/admin/tiket/${idTanpa}`);
    tok = c.csrf(r.text);
    await c.post(`/admin/tiket/${idTanpa}/status`, { _csrf: tok, status: 'selesai', assigned_to: String(teknisi.id) });
    ok(!vendor.state.terkirim.some(m => /@g\.us$/.test(m.to)), 'kejadian grup nonaktif → tidak ada pesan ke grup');
  }

  console.log('\n== 7) Pembayaran lunas → pesan pembayaran_diterima ==');
  const tg = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? ORDER BY id LIMIT 1').get(lay.id);
  vendor.state.terkirim.length = 0;
  r = await c.req(`/admin/tagihan/${tg.id}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tagihan/${tg.id}/lunas`, { _csrf: tok });
  ok(/ditandai lunas/i.test(loc(r)), 'tagihan ditandai lunas', loc(r).slice(0, 180));
  pesan = vendor.state.terkirim.find(m => m.to === '6281200000111');
  ok(pesan && /pembayaran Rp|PEMBAYARAN DITERIMA/i.test(pesan.body) && /LUNAS/i.test(pesan.body), 'template pembayaran_diterima terkirim', (pesan || {}).body?.slice(0, 160));

  console.log('\n== 8) Isolir → pesan isolir ==');
  const db2 = new Database(DATA_DIR + '/billingnet.sqlite');
  const tempo = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  db2.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, dibayar, jatuh_tempo, status, created_at)
    VALUES ('INV-ISOLIR-1', ?, ?, '2020-03', 100000, 100000, 0, ?, 'belum', ?)`).run(Number(pelId), lay.id, tempo, new Date().toISOString());
  db2.close();
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/billing/isolir');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/isolir/jalankan', { _csrf: tok });
  ok(/layanan diisolir/.test(loc(r)) || /Tidak ada layanan/.test(loc(r)), 'isolir dijalankan', loc(r).slice(0, 160));
  pesan = vendor.state.terkirim.find(m => m.to === '6281200000111');
  ok(pesan && /diisolir sementara/.test(pesan.body), 'pesan isolir terkirim ke pelanggan', (pesan || {}).body?.slice(0, 160));

  console.log('\n== 9) Pengingat H-3 & jatuh tempo & ulang tahun ==');
  const db3 = new Database(DATA_DIR + '/billingnet.sqlite');
  db3.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, dibayar, jatuh_tempo, status, created_at)
    VALUES ('INV-INGAT-1', ?, ?, '2020-04', 120000, 120000, 0, ?, 'belum', ?)`).run(Number(pelId), lay.id, PLUS3, new Date().toISOString());
  db3.close();
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/pengingat', { _csrf: tok });
  ok(/pengingat|tidak ada/i.test(loc(r)), 'pengingat dijalankan', loc(r).slice(0, 180));
  const ingat = vendor.state.terkirim.filter(m => m.to === '6281200000111');
  ok(ingat.some(m => /Kami ingatkan tagihan|PENGINGAT TAGIHAN/i.test(m.body)), 'pesan pengingat H-3 terkirim', JSON.stringify(ingat.map(m => m.body.slice(0, 40))));
  ok(ingat.some(m => /jatuh tempo dalam 3 hari/.test(m.body)), 'jumlah hari pengingat dihitung (3 hari)');
  ok(ingat.some(m => /Selamat ulang tahun/.test(m.body)), 'ucapan ulang tahun terkirim pada tanggal lahir');

  console.log('\n== 10) Pembayaran via payment gateway (webhook) ==');
  const db4 = new Database(DATA_DIR + '/billingnet.sqlite');
  const tgPg = db4.prepare("SELECT * FROM tagihan WHERE nomor IN ('INV-INGAT-1','INV-ISOLIR-1') ORDER BY id LIMIT 1").get();
  db4.close();
  const crypto = await import('node:crypto');
  const serverKey = 'SB-Mid-server-UJI';
  // Sejak Payment Gateway menjadi DAFTAR gateway, kredensial disimpan di tabel
  // `payment_gateway` (halaman Integrasi → Payment Gateway), bukan lagi setting
  // `pg.*`. Konfigurasi lewat route aplikasi supaya sama dengan alur pengguna.
  let rp = await c.req('/admin/integrasi/payment');
  const tokPg = c.csrf(rp.text);
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tokPg, vendor: 'midtrans', mode: 'sandbox', api_key: serverKey,
    biaya_admin: '0', expired_jam: '24', status: '1', tipe: ['tagihan'], keterangan: 'uji wa-otomatis'
  });
  await c.post('/admin/integrasi/payment/aktif', { _csrf: tokPg, aktif: '1' });
  vendor.state.terkirim.length = 0;
  const gross = String(tgPg.total - tgPg.dibayar);
  const signature = crypto.createHash('sha512').update(`${tgPg.nomor}200${gross}${serverKey}`).digest('hex');
  const wh = await fetch(`${BASE}/webhook/payment/midtrans`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      order_id: tgPg.nomor, status_code: '200', gross_amount: gross, signature_key: signature,
      transaction_status: 'settlement', transaction_id: 'trx-uji'
    })
  });
  const whJson = await wh.json();
  ok(wh.status === 200 && whJson.ok, 'webhook midtrans menerima pembayaran', JSON.stringify(whJson).slice(0, 140));
  pesan = vendor.state.terkirim.find(m => m.to === '6281200000111');
  ok(pesan && /pembayaran Rp|PEMBAYARAN DITERIMA/i.test(pesan.body), 'pesan pembayaran gateway terkirim', (pesan || {}).body?.slice(0, 140));

  console.log('\n== 11) Template nonaktif = tidak dikirim (jujur) ==');
  r = await c.req('/admin/integrasi/whatsapp/template?tpl=tagihan_custom');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/template/simpan', {
    _csrf: tok, id: idTpl, kode: 'tagihan_custom', ke: 'tagihan_custom', nama: 'Notifikasi Tagihan Custom', aktif: '0',
    isi: 'TIDAK-BOLEH-TERKIRIM {nama}'
  });
  ok(/disimpan/.test(loc(r)), 'template custom dinonaktifkan');
  // arahkan kejadian "Buat Tagihan" ke template yang nonaktif itu
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const data4 = { _csrf: tok, pengingat_hari: '3', grup_aktif: '1', grup_default: '120363025223544745@g.us' };
  for (const [k, tpl] of Object.entries(otomatis)) {
    data4[`otomatis_${k}`] = '1';
    data4[`tpl_${k}`] = k === 'tagihan_baru' ? 'tagihan_custom' : tpl;
  }
  await c.post('/admin/integrasi/whatsapp/template/otomatis', data4);
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tagihan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/tagihan', { _csrf: tok, layanan_id: String(lay.id), periode: '2020-07', jumlah: '90000' });
  ok(!vendor.state.terkirim.some(m => /TIDAK-BOLEH-TERKIRIM/.test(m.body)), 'template nonaktif tidak dikirim');
  const dbLog = new Database(DATA_DIR + '/billingnet.sqlite', { readonly: true });
  const logTpl = dbLog.prepare("SELECT * FROM log_integrasi WHERE layanan='notifikasi' ORDER BY id DESC LIMIT 60").all();
  ok(logTpl.some(l => /nonaktif/i.test(String(l.pesan))), 'alasan template nonaktif dicatat di log integrasi', JSON.stringify(logTpl.map(l => String(l.pesan).slice(0, 60))));
  dbLog.close();

  console.log('\n== 12) Antrian pesan di luar jam kirim tetap dikirim penjadwal ==');
  const dbJ = new Database(DATA_DIR + '/billingnet.sqlite');
  dbJ.prepare("INSERT INTO pesan_antrian (kanal, tujuan, subjek, isi, kode, ref, status, dibuat_at) VALUES ('whatsapp','6281200000111','','PESAN-ANTRIAN','uji','antri-1','menunggu',?)").run(new Date().toISOString());
  dbJ.close();
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/pesan-proses', { _csrf: tok });
  ok(/Antrian/.test(loc(r)), 'proses antrian dijalankan', loc(r).slice(0, 160));
  ok(vendor.state.terkirim.some(m => /PESAN-ANTRIAN/.test(m.body)), 'pesan antrian benar-benar dikirim ke vendor');

  await vendor.close();
  db.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error(e); process.exit(1); });

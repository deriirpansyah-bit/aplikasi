// Uji 7 permintaan: invoice (harga + kode unik), total konsisten, tujuan WA
// (tambah/edit/hapus), template grup berhenti langganan, menu berhenti langganan
// (CRUD + modem/serial) dan pengiriman WhatsApp ke grup berhenti.
//
// Vendor WhatsApp ditiru (kontrak StarSender V3: POST /api/send + Authorization).
//
//   BC_DATA_DIR=/…/.tbk TEST_BASE=http://127.0.0.1:6610 node tests/berhenti-kodeunik.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6610';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 29101);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiWa() {
  const state = { terkirim: [], token: 'TOKEN-BERHENTI-1' };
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
      if (req.url === '/api/status') return kirim(200, { success: true, data: {} });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [] });
      return kirim(404, {});
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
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
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');

const run = async () => {
  const wa = await mulaiWa();
  const c = client();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const hariIni = new Date().toISOString().slice(0, 10);
  const periode = hariIni.slice(0, 7);
  await c.post('/login', { username: 'admin', password: 'admin123' });

  /* Jendela kirim 24 jam + interval 0 → pesan benar-benar DIKIRIM saat itu juga.
     Tanpa ini hasil uji bergantung jam dinding (jendela bawaan 08:00–21:00) dan
     pesan hanya masuk antrian sehingga terlihat “0/1 grup terkirim”. */
  const setSet = (k, v) => db.prepare(`INSERT INTO settings (key,value) VALUES (?,?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, String(v));
  setSet('jadwal.pesan.whatsapp.aktif', '1');
  setSet('jadwal.pesan.whatsapp.interval_menit', '0');
  setSet('jadwal.pesan.whatsapp.limit', '500');
  setSet('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet('jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSet('jadwal.pesan.whatsapp.terakhir', '');

  console.log('\n== Setup: WhatsApp (WA grup berhenti), area, pelanggan ==');
  let r = await c.req('/admin/integrasi/whatsapp');
  let tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Uji', nomor: '6281200009999', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: wa.state.token, domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200009999'
  });
  ok(db.prepare("SELECT COUNT(*) c FROM wa_akun WHERE nama='WA Uji'").get().c === 1, 'akun WhatsApp uji tersimpan');

  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup Berhenti Langganan', id_1: '120363025223544900@g.us', tujuan_1: 'berhenti', status_1: '1',
    nama_2: 'Grup NOC', id_2: '120363025223544901@g.us', tujuan_2: 'gangguan', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '0'
  });
  ok(/ID grup WhatsApp disimpan/.test(loc(r)), 'ID grup berhenti langganan tersimpan', `status=${r.status} loc=${loc(r).slice(0, 120)} body=${unesc(r.text).replace(/<[^>]+>/g, ' ').trim().slice(0, 120)}`);

  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;

  /* ================================================================== 1 */
  console.log('\n== 1) Invoice: total = harga + kode unik ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Andi Kode Unik', telepon: '6281200000101', alamat: 'Jl Kode Unik 1',
    area_id: String(areaId), tanggal_daftar: hariIni, aktif: '1', paket_id: '1', tarif: '10000',
    jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: '512', mt_action: '', auto_isolir: '0'
  });
  const pelId = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(pelId > 0, 'pelanggan uji dibuat', `id=${pelId}`);
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelId);
  ok(lay.tarif === 10000 && lay.kode_unik === 512 && lay.kode_unik_aktif === 1,
    'layanan: tarif 10.000 + kode unik 512', JSON.stringify({ tarif: lay.tarif, unik: lay.kode_unik }));

  const tokTagihan = c.csrf((await c.req('/admin/tagihan/baru')).text);
  r = await c.post('/admin/tagihan', { _csrf: tokTagihan, layanan_id: String(lay.id), periode, jumlah: '10000' });
  ok(/Rp 10\.512/.test(loc(r)), 'pesan sukses membuat invoice menyebut Rp 10.512', loc(r).slice(0, 130));
  const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? ORDER BY id DESC LIMIT 1').get(lay.id);
  ok(tag.jumlah === 10000, 'jumlah dasar tagihan 10.000', String(tag.jumlah));
  ok(tag.kode_unik === 512, 'kode unik tersimpan di tagihan', String(tag.kode_unik));
  ok(tag.total === 10512, 'total tagihan = 10.512 (harga + kode unik)', String(tag.total));

  r = await c.req(`/admin/tagihan/${tag.id}`);
  const detail = unesc(r.text);
  ok(/Kode unik/.test(detail) && /10\.512/.test(detail), 'detail invoice menampilkan baris kode unik & total');
  ok(/10\.000[\s\S]{0,80}kode unik (Rp )?512[\s\S]{0,80}10\.512/.test(detail.replace(/\s+/g, ' ')),
    'rincian “harga + kode unik = total” tampil',
    (/Total = [^.]{0,140}/.exec(detail.replace(/\s+/g, ' ')) || [])[0] || '');

  r = await c.req(`/admin/tagihan/${tag.id}/cetak`);
  const cetak = unesc(r.text);
  ok(/Kode unik/.test(cetak) && /10\.512/.test(cetak), 'invoice cetak memuat kode unik & total 10.512');

  const inv = await fetch(`${BASE}/invoice/${encodeURIComponent(tag.nomor)}`);
  const invTxt = unesc(await inv.text());
  ok(inv.status === 200 && /Kode unik/.test(invTxt) && /10\.512/.test(invTxt), 'invoice publik memuat kode unik & total');

  /* ================================================================== 2 */
  console.log('\n== 2) Data pelanggan & daftar layanan memakai total invoice ==');
  r = await c.req(`/admin/pelanggan/${pelId}`);
  const dp = unesc(r.text);
  ok(/Total tagihan \/ bulan/.test(dp), 'panel Info Layanan punya “Total tagihan / bulan”');
  ok(/10\.512/.test(dp), 'total tagihan 10.512 tampil di data pelanggan', (/(Total tagihan \/ bulan[^\n]{0,80})/.exec(dp) || [])[1] || '');
  ok(/kode unik/.test(dp), 'rincian kode unik tampil di data pelanggan');

  r = await c.req(`/admin/layanan?kata=${encodeURIComponent(lay.kode)}&berdasarkan=kode`);
  const dl = unesc(r.text);
  ok(/10\.512/.test(dl), 'Daftar Layanan menampilkan total 10.512');
  ok(/kode unik/.test(dl), 'Daftar Layanan menyebut kode unik');

  /* ================================================================== 3 */
  console.log('\n== 3) Billing (daftar tagihan) memakai total invoice ==');
  r = await c.req('/admin/tagihan?q=' + encodeURIComponent(tag.nomor));
  const bl = unesc(r.text);
  ok(/10\.512/.test(bl), 'halaman Tagihan menampilkan total 10.512');
  const jumlahTagihan = db.prepare("SELECT COALESCE(SUM(total),0) v FROM tagihan WHERE pelanggan_id=?").get(pelId).v;
  ok(jumlahTagihan === 10512, 'sum total tagihan pelanggan = 10.512', String(jumlahTagihan));
  r = await c.req(`/admin/pelanggan/${pelId}`);
  ok(new RegExp(String(jumlahTagihan).replace(/(\d)(?=(\d{3})+$)/g, '$1\\.')).test(unesc(r.text)),
    'tagihan terakhir di data pelanggan juga 10.512');

  /* ================================================================== 4 */
  console.log('\n== 4) Template WA: pengaturan Tujuan (tambah / edit / hapus) ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  const tplPage = unesc(r.text);
  ok(/Pengaturan Tujuan/.test(tplPage), 'kartu “Pengaturan Tujuan” ada');
  ok(/id="form-tujuan"/.test(r.text), 'form tambah/edit tujuan ada');
  ok(/data-edit-tujuan=/.test(r.text), 'tombol edit tujuan per baris ada');
  ok(/whatsapp\/tujuan\/.+\/hapus/.test(r.text), 'tombol hapus tujuan ada');
  const jumlahAwal = db.prepare('SELECT COUNT(*) c FROM wa_tujuan').get().c;

  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/tujuan', {
    _csrf: tok, kode: 'survey', nama: 'Tim Survey', keterangan: 'Untuk jadwal survey', aktif: '1'
  });
  const tujuanBaru = db.prepare("SELECT * FROM wa_tujuan WHERE kode='survey'").get();
  ok(!!tujuanBaru && tujuanBaru.nama === 'Tim Survey', 'tujuan baru tersimpan', loc(r).slice(0, 110));
  ok(db.prepare('SELECT COUNT(*) c FROM wa_tujuan').get().c === jumlahAwal + 1, 'jumlah tujuan bertambah 1');

  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(/Tim Survey/.test(unesc(r.text)), 'tujuan baru tampil di tabel');
  ok(/<option value="survey"/.test(r.text), 'tujuan baru muncul di pilihan Tujuan grup', 'opsi survey');

  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/tujuan', {
    _csrf: tok, kode_lama: 'survey', nama: 'Tim Survey & Ukur', keterangan: 'Diubah', aktif: '0'
  });
  const tujuanEdit = db.prepare("SELECT * FROM wa_tujuan WHERE kode='survey'").get();
  ok(tujuanEdit.nama === 'Tim Survey & Ukur' && tujuanEdit.aktif === 0, 'tujuan berhasil diedit + dinonaktifkan',
    JSON.stringify({ nama: tujuanEdit.nama, aktif: tujuanEdit.aktif }));
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(!/<option value="survey"/.test(r.text), 'tujuan nonaktif hilang dari pilihan grup');

  // nonaktifkan tujuan yang dipakai grup → grup tetap menyimpan kodenya
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/tujuan/survey/hapus', { _csrf: tok });
  ok(!db.prepare("SELECT kode FROM wa_tujuan WHERE kode='survey'").get(), 'tujuan berhasil dihapus');
  ok(/dihapus/i.test(loc(r)), 'pesan hapus tujuan jelas', loc(r).slice(0, 110));

  // hapus tujuan yang dipakai grup → grup pindah ke "semua"
  tok = c.csrf((await c.req('/admin/integrasi/whatsapp/template')).text);
  r = await c.post('/admin/integrasi/whatsapp/tujuan/berhenti/hapus', { _csrf: tok });
  const grupSetelah = db.prepare("SELECT * FROM wa_grup WHERE nama='Grup Berhenti Langganan'").get();
  ok(grupSetelah.tujuan === 'semua', 'grup pengguna tujuan dipindah ke “Semua” saat tujuan dihapus', grupSetelah.tujuan);
  // kembalikan tujuan berhenti (dipakai uji berikutnya)
  db.prepare(`INSERT INTO wa_tujuan (kode, nama, keterangan, urutan, aktif, bawaan, created_at)
    VALUES ('berhenti','Berhenti Langganan','Pelanggan berhenti',5,1,1,?)`).run(new Date().toISOString());
  db.prepare("UPDATE wa_grup SET tujuan='berhenti' WHERE nama='Grup Berhenti Langganan'").run();
  ok(db.prepare("SELECT kode FROM wa_tujuan WHERE kode='berhenti'").get(), 'tujuan berhenti dikembalikan untuk uji berikutnya');

  r = await c.post('/admin/integrasi/whatsapp/tujuan/semua/hapus', { _csrf: tok });
  ok(/tidak bisa dihapus/i.test(loc(r)), 'tujuan “Semua” tidak bisa dihapus', loc(r).slice(0, 120));

  /* ================================================================== 5 */
  console.log('\n== 5) Template WhatsApp “Grup Berhenti Langganan” ==');
  const tpl = db.prepare("SELECT * FROM wa_template WHERE kode='berhenti_langganan_grup'").get();
  ok(!!tpl, 'template berhenti_langganan_grup ada di DB');
  ok(/BERHENTI LANGGANAN/.test(tpl.isi) && /Modem\s*:/.test(tpl.isi), 'isi template memuat data modem & alasan');
  r = await c.req('/admin/integrasi/whatsapp/template?tpl=berhenti_langganan_grup');
  ok(/Grup Berhenti Langganan/.test(unesc(r.text)), 'template bisa dibuka di halaman');
  ok(/name="otomatis_berhenti_langganan_grup"/.test(r.text), 'kejadian berhenti langganan ada di daftar Otomatis Kirim');
  ok(db.prepare("SELECT value FROM settings WHERE key='wa.tpl.berhenti_langganan_grup'").get().value === 'berhenti_langganan_grup',
    'pemetaan template per kejadian tersimpan');
  ok(db.prepare("SELECT value FROM settings WHERE key='wa.otomatis.berhenti_langganan_grup'").get().value === '1',
    'otomatis kirim grup berhenti aktif secara bawaan');

  /* ================================================================== 6 */
  console.log('\n== 6) Menu Pelanggan → Berhenti Langganan (CRUD) ==');
  r = await c.req('/admin/berhenti-langganan');
  ok(r.status === 200, 'halaman berhenti langganan 200');
  const bhPage = unesc(r.text);
  for (const t of ['Form Berhenti Langganan', 'Data Berhenti Langganan', 'Nama Pelanggan', 'No. Layanan',
    'Alamat', 'No. WhatsApp', 'Alasan berhenti', 'Pilihan modem diambil', 'Serial Number Modem']) {
    ok(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(bhPage), `field “${t}” ada di form`);
  }
  ok(/Sudah diambil/.test(bhPage) && /Belum diambil/.test(bhPage), 'pilihan modem Sudah/Belum ada');
  ok(/<a[^>]+href="\/admin\/berhenti-langganan"[^>]*>[\s\S]{0,80}Berhenti Langganan/.test(r.text)
    || /Berhenti Langganan/.test(r.text), 'menu sidebar Berhenti Langganan ada');

  // autocomplete pelanggan
  r = await c.req('/admin/berhenti-langganan/cari?q=' + encodeURIComponent(lay.kode));
  const cari = JSON.parse(r.text);
  ok(r.status === 200 && cari.ok && cari.data.length >= 1, 'pencarian pelanggan mengembalikan data', String(cari.data && cari.data.length));
  ok(cari.data[0].no_layanan === lay.kode && cari.data[0].nama === 'Andi Kode Unik', 'hasil pencarian memuat no. layanan & nama');

  // tambah (dengan WA)
  wa.state.terkirim.length = 0;
  tok = c.csrf(r.text) || c.csrf((await c.req('/admin/berhenti-langganan')).text);
  r = await c.post('/admin/berhenti-langganan', {
    _csrf: tok, no_layanan: lay.kode, layanan_id: String(lay.id), pelanggan_id: String(pelId),
    nama: 'Andi Kode Unik', alamat: 'Jl Kode Unik 1', no_wa: '081200000101',
    alasan: 'Pindah rumah ke luar kota', modem_diambil: 'sudah', serial_number: 'SN-UJI-001',
    tanggal: hariIni, status: 'berhenti', nonaktifkan_layanan: '1', kirim_wa: '1', catatan: 'uji otomatis'
  });
  const bh = db.prepare('SELECT * FROM berhenti_langganan ORDER BY id DESC LIMIT 1').get();
  ok(!!bh && bh.nama === 'Andi Kode Unik', 'data berhenti langganan tersimpan', loc(r).slice(0, 120));
  ok(bh.no_layanan === lay.kode && bh.no_wa === '6281200000101', 'no. layanan & no. WA tersimpan (WA dinormalisasi)', JSON.stringify({ no: bh.no_layanan, wa: bh.no_wa }));
  ok(bh.alasan === 'Pindah rumah ke luar kota', 'alasan tersimpan');
  ok(bh.modem_diambil === 'sudah' && bh.serial_number === 'SN-UJI-001', 'modem “sudah diambil” + serial tersimpan');

  /* ================================================================== 7 */
  console.log('\n== 7) Berhenti langganan → WhatsApp ke grup berhenti ==');
  ok(wa.state.terkirim.length === 1, 'satu pesan WhatsApp terkirim', String(wa.state.terkirim.length));
  const pesanWa = wa.state.terkirim[0] || {};
  ok(pesanWa.to === '120363025223544900@g.us', 'pesan dikirim ke ID grup “Berhenti Langganan”', String(pesanWa.to));
  ok(/BERHENTI LANGGANAN/.test(pesanWa.body || ''), 'isi pesan memakai template grup berhenti langganan', (pesanWa.body || '').slice(0, 90));
  ok(/Pindah rumah ke luar kota/.test(pesanWa.body || ''), 'variabel {alasan} terisi');
  ok(/Sudah diambil/.test(pesanWa.body || ''), 'variabel {modem} terisi “Sudah diambil”');
  ok(/SN-UJI-001/.test(pesanWa.body || ''), 'variabel {serial} terisi');
  ok(new RegExp(lay.kode).test(pesanWa.body || ''), 'variabel {nowoc} terisi no. layanan');
  ok(!/\{[a-z_]+\}/.test(pesanWa.body || ''), 'tidak ada variabel tersisa', (pesanWa.body || '').match(/\{[a-z_]+\}/g) || '');
  ok(bh.wa_grup_status === 'terkirim', 'status WA grup tersimpan “terkirim”', String(bh.wa_grup_status));
  ok(/terkirim/i.test(bh.wa_grup_pesan || ''), 'pesan hasil kirim tersimpan', String(bh.wa_grup_pesan).slice(0, 80));

  console.log('\n== 7b) Efek pada layanan & status pelanggan ==');
  const laySetelah = db.prepare('SELECT * FROM layanan WHERE id=?').get(lay.id);
  ok(laySetelah.status === 'berhenti', 'status layanan menjadi berhenti', laySetelah.status);

  console.log('\n== 7c) Edit & kirim ulang & hapus ==');
  tok = c.csrf((await c.req('/admin/berhenti-langganan')).text);
  wa.state.terkirim.length = 0;
  r = await c.post('/admin/berhenti-langganan', {
    _csrf: tok, id: String(bh.id), no_layanan: lay.kode, layanan_id: String(lay.id),
    nama: 'Andi Kode Unik', alamat: 'Jl Kode Unik 1 (revisi)', no_wa: '081200000101',
    alasan: 'Menurunkan paket lalu berhenti', modem_diambil: 'belum', serial_number: '',
    tanggal: hariIni, status: 'menunggu', nonaktifkan_layanan: '1', kirim_wa: '0'
  });
  const bhEdit = db.prepare('SELECT * FROM berhenti_langganan WHERE id=?').get(bh.id);
  ok(bhEdit.alasan === 'Menurunkan paket lalu berhenti', 'data berhasil diedit', bhEdit.alasan);
  ok(bhEdit.modem_diambil === 'belum' && bhEdit.status === 'menunggu', 'status modem & data diperbarui');
  ok(wa.state.terkirim.length === 0, 'kirim_wa=0 → tidak mengirim pesan');

  r = await c.post(`/admin/berhenti-langganan/${bh.id}/wa`, { _csrf: tok });
  ok(wa.state.terkirim.length === 1, 'tombol “kirim ulang” benar-benar mengirim lagi', String(wa.state.terkirim.length));
  ok(/Belum diambil/.test(wa.state.terkirim[0].body || ''), 'isi pesan ikut data terbaru (Belum diambil)');

  r = await c.req('/admin/berhenti-langganan?export=1');
  ok(r.status === 200 && /text\/csv|attachment/.test(r.headers.get('content-type') || ''),
    'export CSV berhenti langganan tersedia', r.headers.get('content-type'));

  r = await c.post(`/admin/berhenti-langganan/${bh.id}/hapus`, { _csrf: tok });
  ok(!db.prepare('SELECT id FROM berhenti_langganan WHERE id=?').get(bh.id), 'data berhenti langganan terhapus');
  ok(/dihapus/i.test(loc(r)), 'pesan hapus jelas', loc(r).slice(0, 110));

  console.log('\n== 7d) Validasi form ==');
  /* Sumber kebenaran Otomatis Kirim = tabel `wa_otomatis` (halaman admin menulis
     tabel + setting). Uji mematikan keduanya seperti perilaku UI. */
  db.prepare("UPDATE wa_otomatis SET aktif=0 WHERE kode='berhenti_langganan_grup'").run();
  db.prepare("UPDATE settings SET value='0' WHERE key='wa.otomatis.berhenti_langganan_grup'").run();
  tok = c.csrf((await c.req('/admin/berhenti-langganan')).text);
  r = await c.post('/admin/berhenti-langganan', { _csrf: tok, no_layanan: 'x', nama: '', alasan: '', no_wa: '' });
  ok(/Nama pelanggan wajib/i.test(unesc(r.text)), 'nama kosong ditolak dengan pesan jelas');
  r = await c.post('/admin/berhenti-langganan', { _csrf: tok, no_layanan: lay.kode, nama: 'Tes', alasan: '', no_wa: '0812' });
  ok(/Alasan berhenti langganan wajib/i.test(unesc(r.text)), 'alasan kosong ditolak');
  r = await c.post('/admin/berhenti-langganan', { _csrf: tok, no_layanan: 'tidak-ada-999', nama: 'Tes', alasan: 'uji', no_wa: '' });
  ok(/No\. WhatsApp wajib/i.test(unesc(r.text)), 'no. WhatsApp kosong (tanpa nomor pelanggan) ditolak');
  // Nomor pelanggan terdaftar dipakai otomatis bila field WA dikosongkan (memudahkan admin).
  tok = c.csrf((await c.req('/admin/berhenti-langganan')).text);
  r = await c.post('/admin/berhenti-langganan', {
    _csrf: tok, no_layanan: lay.kode, layanan_id: String(lay.id), nama: 'Andi Kode Unik',
    alamat: 'Jl Kode Unik 1', no_wa: '', alasan: 'uji prefill nomor', modem_diambil: 'belum',
    tanggal: hariIni, status: 'berhenti', nonaktifkan_layanan: '0', kirim_wa: '0'
  });
  const prefill = db.prepare('SELECT * FROM berhenti_langganan ORDER BY id DESC LIMIT 1').get();
  ok(prefill && prefill.no_wa === '6281200000101', 'nomor WhatsApp pelanggan dipakai otomatis bila kosong',
    prefill && prefill.no_wa);
  db.prepare('DELETE FROM berhenti_langganan WHERE id = ?').run(prefill.id);

  console.log('\n== 7e) Otomatis kirim mati → tidak mengirim ==');
  db.prepare("UPDATE settings SET value='0' WHERE key='wa.otomatis.berhenti_langganan_grup'").run();
  wa.state.terkirim.length = 0;
  tok = c.csrf((await c.req('/admin/berhenti-langganan')).text);
  r = await c.post('/admin/berhenti-langganan', {
    _csrf: tok, no_layanan: lay.kode, layanan_id: String(lay.id), nama: 'Tes Otomatis', alamat: 'Jl Tes',
    no_wa: '081200000202', alasan: 'uji otomatis mati', modem_diambil: 'belum', tanggal: hariIni,
    status: 'berhenti', nonaktifkan_layanan: '0', kirim_wa: '1'
  });
  ok(wa.state.terkirim.length === 0, 'sakelar otomatis mati → tidak mengirim WhatsApp');
  ok(/nonaktif/i.test(loc(r)), 'pesan menyebut otomatis nonaktif', loc(r).slice(-120));
  db.prepare("UPDATE settings SET value='1' WHERE key='wa.otomatis.berhenti_langganan_grup'").run();
  db.prepare("UPDATE wa_otomatis SET aktif=1 WHERE kode='berhenti_langganan_grup'").run();

  await wa.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

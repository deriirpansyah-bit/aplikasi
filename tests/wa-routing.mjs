// Uji halaman Routing WhatsApp (Integrasi → WhatsApp → Routing):
//  1) Halaman memuat dua panel: Jenis Notifikasi → Akun, Area → Akun (+ legenda prioritas)
//  2) Simpan aturan per jenis notifikasi & per area benar-benar tersimpan
//  3) Prioritas pengiriman: akun area (coverage) → akun jenis notifikasi → tujuan akun → akun pertama
//  4) Kiriman NYATA memakai akun hasil routing (tagihan pelanggan di area tertentu)
//  5) Mode paksa (selalu akun aktif pertama) + reset semua aturan
import http from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6121';
const DATA_DIR = process.env.BC_DATA_DIR;
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 28555);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiVendor() {
  const state = { terkirim: [] };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const auth = String(req.headers.authorization || '');
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (!auth) return kirim(401, { success: false, message: 'Invalid API Key' });
        state.terkirim.push({ token: auth, to: body.to, body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device Routing' } });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ server, state })));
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

/** Jalankan routingUntuk() di proses terpisah (memakai DB uji yang sama). */
function resolve(tujuan, opts) {
  const script = `
    const wa = require('./src/integrations/wa');
    const r = wa.routingUntuk(${JSON.stringify(tujuan)}, ${JSON.stringify(opts || {})});
    console.log(JSON.stringify({ nama: r.akun ? r.akun.nama : null, id: r.akun ? r.akun.id : null, sumber: r.sumber }));
  `;
  const out = execFileSync(process.execPath, ['-e', script], {
    cwd: process.cwd(), env: { ...process.env, BC_DATA_DIR: DATA_DIR }, encoding: 'utf8'
  }).trim();
  return JSON.parse(out.split('\n').pop());
}

const DOMAIN = `http://127.0.0.1:${VENDOR_PORT}`;

const run = async () => {
  const vendor = await mulaiVendor();
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const hari = new Date().toISOString().slice(0, 10);
  const periode = hari.slice(0, 7);

  console.log('\n== Dua area + tiga akun ==');
  let r = await c.req('/admin/area');
  let tok = c.csrf(r.text);
  r = await c.post('/admin/area', { _csrf: tok, kode_area: 'ckn', nama: 'CIKONENG', publik: '1', aktif: '1' });
  ok(/ditambahkan/.test(loc(r)), 'area CIKONENG dibuat', loc(r));
  r = await c.post('/admin/area', { _csrf: tok, kode_area: 'cgd', nama: 'CIGADUNG', publik: '1', aktif: '1' });
  ok(/ditambahkan/.test(loc(r)), 'area CIGADUNG dibuat', loc(r));
  const areaA = db.prepare("SELECT id FROM area WHERE kode_area='ckn'").get().id;
  const areaB = db.prepare("SELECT id FROM area WHERE kode_area='cgd'").get().id;

  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  const akun = [
    ['cs', '62813100443065', 'semua', 'TOKEN-CS'],
    ['wa tagihan', '628113000813', 'tagihan', 'TOKEN-TAGIHAN'],
    ['wa area', '628119999999', 'pengumuman', 'TOKEN-AREA']
  ];
  for (const [nama, nomor, tujuan, token] of akun) {
    r = await c.post('/admin/integrasi/whatsapp/akun', {
      _csrf: tok, nama, nomor, vendor: 'starsender', tujuan, status: '1', token, domain_api: DOMAIN, keterangan: ''
    });
    ok(/ditambahkan/.test(loc(r)), `akun ${nama} dibuat`, loc(r));
  }
  const idCs = db.prepare("SELECT id FROM wa_akun WHERE nama='cs'").get().id;
  const idTagihan = db.prepare("SELECT id FROM wa_akun WHERE nama='wa tagihan'").get().id;
  const idArea = db.prepare("SELECT id FROM wa_akun WHERE nama='wa area'").get().id;

  console.log('\n== Halaman Routing WhatsApp ==');
  r = await c.req('/admin/integrasi/whatsapp/routing');
  ok(r.status === 200, 'halaman routing 200', String(r.status));
  let html = r.text;
  ok(/Routing WhatsApp/.test(html), 'judul halaman routing');
  ok(/Jenis Notifikasi/.test(html) && /Akun Whatsapp/i.test(html), 'panel kiri: Jenis Notifikasi → Akun Whatsapp');
  ok(/Area/.test(html) && /Ikuti routing template/.test(html), 'panel kanan: Area → Akun (Ikuti routing template)');
  ok(/Otomatis \/ akun aktif pertama/.test(html), 'opsi Otomatis / akun aktif pertama tersedia');
  ok(/Urutan prioritas pengiriman/.test(html), 'legenda urutan prioritas tampil');
  ok(/Akun area \(coverage\)/.test(html) && /Akun per jenis notifikasi/.test(html) && /Akun pertama yang aktif/.test(html),
    'tiga langkah prioritas disebut di legenda');
  ok(/CIKONENG/.test(html) && /CIGADUNG/.test(html), 'daftar area dari master area tampil');
  ok(/ckn/.test(html) && /cgd/.test(html), 'kode area ikut tampil');
  for (const a of akun) ok(new RegExp(`${a[0]} \\(${a[1]}\\)`).test(html), `akun ${a[0]} muncul di pilihan (nama + nomor)`);
  const keyWajib = ['tagihan_baru', 'pembayaran_diterima', 'pembayaran_sebagian', 'pengingat', 'jatuh_tempo',
    'pelanggan_baru', 'isolir', 'tiket_teknisi', 'tiket_pelanggan', 'tiket_selesai', 'tiket_update', 'tiket_grup',
    'ulang_tahun'];
  for (const k of keyWajib) ok(html.includes(`notif_${k}`), `baris notifikasi ${k} ada di form`);
  ok((html.match(/name="notif_/g) || []).length >= 20, 'jumlah baris jenis notifikasi lengkap',
    String((html.match(/name="notif_/g) || []).length));
  ok(/name="area_\d+"/.test(html), 'tiap area punya pilihan akun (name="area_<id>")');
  ok(new RegExp(`href="${'/admin/integrasi/whatsapp/routing'}"`).test(html) || /admin\/integrasi\/whatsapp\/routing/.test(html),
    'tautan routing aktif');

  console.log('\n== Simpan aturan routing ==');
  tok = c.csrf(html);
  r = await c.post('/admin/integrasi/whatsapp/routing', {
    _csrf: tok,
    notif_tagihan_baru: String(idTagihan),
    notif_pengingat: String(idCs),
    [`area_${areaA}`]: String(idArea)
  });
  ok(/aturan routing disimpan/.test(loc(r)), 'aturan routing disimpan', loc(r));
  ok(db.prepare("SELECT value FROM settings WHERE key='wa.routing.notif.tagihan_baru'").get().value === String(idTagihan),
    'setting wa.routing.notif.tagihan_baru tersimpan');
  ok(db.prepare(`SELECT value FROM settings WHERE key='wa.routing.area.${areaA}'`).get().value === String(idArea),
    'setting wa.routing.area.<id> tersimpan');
  r = await c.req('/admin/integrasi/whatsapp/routing');
  html = r.text;
  ok(new RegExp(`<option value="${idArea}" selected>wa area`).test(html), 'pilihan area tampil terpilih setelah simpan');
  ok(new RegExp(`<option value="${idTagihan}" selected>wa tagihan`).test(html), 'pilihan notifikasi tampil terpilih setelah simpan');
  ok(/→ wa area/.test(html) && /→ wa tagihan/.test(html), 'kolom keterangan menunjukkan akun hasil routing');

  console.log('\n== Prioritas routing (fungsi nyata) ==');
  let res = resolve('tagihan', { kejadian: 'tagihan_baru', areaId: areaA });
  ok(res.sumber === 'area' && res.nama === 'wa area', 'prioritas 1: akun area menang', JSON.stringify(res));
  res = resolve('tagihan', { kejadian: 'tagihan_baru', areaId: areaB });
  ok(res.sumber === 'notif' && res.nama === 'wa tagihan', 'prioritas 2: akun jenis notifikasi dipakai bila area tanpa aturan', JSON.stringify(res));
  res = resolve('tagihan', { kejadian: 'isolir', areaId: areaB });
  ok(res.sumber === 'tujuan' && res.nama === 'wa tagihan', 'prioritas 3: kembali ke akun tujuan tagihan', JSON.stringify(res));
  res = resolve('gangguan', {});
  ok(res.sumber === 'semua' && res.nama === 'cs', 'fallback akun tujuan “Semua”', JSON.stringify(res));
  res = resolve('tagihan', { kejadian: 'pengingat' });
  ok(res.nama === 'cs' && res.sumber === 'notif', 'pengingat memakai akun yang dipilih (cs)', JSON.stringify(res));

  console.log('\n== Kirim nyata memakai akun hasil routing ==');
  const paket = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get();
  const buat = (kode, nama, areaId) => {
    const p = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, area_id, tanggal_daftar, aktif)
      VALUES (?,?,?,?,?,1)`).run(kode, nama, '628123456789', areaId, hari);
    const l = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, area_id, tarif, tanggal_aktif)
      VALUES (?,?,?,?,?,?)`).run(kode, p.lastInsertRowid, paket ? paket.id : null, areaId, 150000, hari);
    const t = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, jatuh_tempo, status, created_at)
      VALUES (?,?,?,?,?,?,?, 'belum', ?)`).run(`INV-RT-${kode}`, p.lastInsertRowid, l.lastInsertRowid, periode, 150000, 150000, hari, hari);
    return { pelangganId: p.lastInsertRowid, layananId: l.lastInsertRowid, tagihanId: t.lastInsertRowid };
  };
  const cA = buat('rtarea1', 'Pelanggan Area A', areaA);
  const cB = buat('rtarea2', 'Pelanggan Area B', areaB);

  vendor.state.terkirim.length = 0;
  r = await c.post(`/admin/tagihan/${cA.tagihanId}/wa`, { _csrf: tok });
  ok(vendor.state.terkirim.length === 1, 'pesan tagihan area A benar-benar dikirim', String(vendor.state.terkirim.length));
  ok(vendor.state.terkirim[0] && vendor.state.terkirim[0].token === 'TOKEN-AREA',
    'tagihan pelanggan area A terkirim lewat akun area (TOKEN-AREA)', JSON.stringify(vendor.state.terkirim.map(x => x.token)));

  vendor.state.terkirim.length = 0;
  r = await c.post(`/admin/tagihan/${cB.tagihanId}/wa`, { _csrf: tok });
  ok(vendor.state.terkirim[0] && vendor.state.terkirim[0].token === 'TOKEN-TAGIHAN',
    'tagihan pelanggan area B terkirim lewat akun jenis notifikasi (TOKEN-TAGIHAN)',
    JSON.stringify(vendor.state.terkirim.map(x => x.token)));

  // Antrian: routing (tujuan akun, kejadian, area) harus ikut tersimpan supaya
  // pesan yang dikirim penjadwal tetap memakai akun yang benar.
  db.prepare("DELETE FROM pesan_antrian WHERE kode='uji-routing'").run();
  const skrip = `
    const { setSetting } = require('./src/db');
    setSetting('jadwal.pesan.whatsapp.aktif', '0');           // paksa masuk antrian
    const pj = require('./src/lib/pesan-jadwal');
    pj.kirim({ kanal: 'whatsapp', tujuan: '628123456789', isi: 'halo uji routing', kode: 'uji-routing',
      ref: 'uji-routing-1', tujuanAkun: 'tagihan', kejadian: 'tagihan_baru', areaId: ${areaA} })
      .then((r) => console.log(JSON.stringify(r)));
  `;
  execFileSync(process.execPath, ['-e', skrip], { cwd: process.cwd(), env: { ...process.env, BC_DATA_DIR: DATA_DIR }, encoding: 'utf8' });
  execFileSync(process.execPath, ['-e', "require('./src/db').setSetting('jadwal.pesan.whatsapp.aktif','1')"],
    { cwd: process.cwd(), env: { ...process.env, BC_DATA_DIR: DATA_DIR }, encoding: 'utf8' });
  const antri = db.prepare("SELECT * FROM pesan_antrian WHERE kode='uji-routing' ORDER BY id DESC LIMIT 1").get();
  ok(!!antri && antri.status === 'menunggu', 'pesan masuk antrian (jadwal kanal nonaktif)', antri && antri.status);
  ok(antri && antri.kejadian === 'tagihan_baru', 'antrian mencatat kejadian tagihan_baru', antri && antri.kejadian);
  ok(antri && Number(antri.area_id) === areaA, 'antrian mencatat area pelanggan', antri && String(antri.area_id));
  ok(antri && antri.tujuan_akun === 'tagihan', 'antrian mencatat tujuan akun', antri && antri.tujuan_akun);
  db.prepare("DELETE FROM pesan_antrian WHERE kode='uji-routing'").run();
  ok(!db.prepare("SELECT value FROM settings WHERE key='jadwal.pesan.whatsapp.aktif'").get().value.startsWith('0'),
    'jadwal kanal WhatsApp dikembalikan aktif');

  console.log('\n== Akun routing nonaktif dilewati ==');
  tok = c.csrf((await c.req('/admin/integrasi/whatsapp')).text);
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: idTagihan, nama: 'wa tagihan', nomor: '628113000813', vendor: 'starsender', tujuan: 'tagihan',
    status: '0', token: 'TOKEN-TAGIHAN', domain_api: DOMAIN, keterangan: ''
  });
  ok(r.status === 302, 'akun wa tagihan dinonaktifkan');
  res = resolve('tagihan', { kejadian: 'tagihan_baru', areaId: areaB });
  ok(res.nama === 'cs' && res.sumber === 'semua', 'akun notifikasi nonaktif dilewati → akun tujuan “Semua”', JSON.stringify(res));
  tok = c.csrf((await c.req('/admin/integrasi/whatsapp')).text);
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: idTagihan, nama: 'wa tagihan', nomor: '628113000813', vendor: 'starsender', tujuan: 'tagihan',
    status: '1', token: 'TOKEN-TAGIHAN', domain_api: DOMAIN, keterangan: ''
  });
  ok(r.status === 302, 'akun wa tagihan diaktifkan kembali');

  console.log('\n== Mode paksa ==');
  r = await c.req('/admin/integrasi/whatsapp/routing');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/routing/mode', { _csrf: tok, mode: 'pertama' });
  ok(/Mode paksa aktif/.test(loc(r)), 'mode paksa disimpan', loc(r));
  res = resolve('tagihan', { kejadian: 'tagihan_baru', areaId: areaA });
  ok(res.sumber === 'paksa' && res.nama === 'cs', 'mode paksa: selalu akun aktif pertama', JSON.stringify(res));
  r = await c.req('/admin/integrasi/whatsapp/routing');
  ok(/Mode paksa aktif/.test(r.text), 'halaman memberi peringatan mode paksa');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/routing/mode', { _csrf: tok, mode: 'tujuan' });
  ok(/Routing memakai aturan area/.test(loc(r)), 'mode paksa dimatikan', loc(r));
  res = resolve('tagihan', { kejadian: 'tagihan_baru', areaId: areaA });
  ok(res.sumber === 'area', 'routing halaman ini dipakai lagi setelah mode paksa dimatikan', JSON.stringify(res));

  console.log('\n== Akun tak dikenal tidak disimpan ==');
  r = await c.req('/admin/integrasi/whatsapp/routing');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/routing', { _csrf: tok, notif_isolir: '99999' });
  ok(/disimpan/.test(loc(r)) || /Tidak ada perubahan/.test(loc(r)), 'simpan dengan akun tak dikenal diabaikan', loc(r));
  ok(!db.prepare("SELECT value FROM settings WHERE key='wa.routing.notif.isolir'").get().value,
    'akun tak dikenal tidak menulis setting routing');

  console.log('\n== Reset semua aturan ==');
  r = await c.req('/admin/integrasi/whatsapp/routing');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/routing/reset', { _csrf: tok });
  ok(/aturan routing dihapus/.test(loc(r)), 'reset routing dijalankan', loc(r));
  ok(!db.prepare("SELECT value FROM settings WHERE key='wa.routing.notif.tagihan_baru'").get().value, 'aturan notifikasi dikosongkan');
  ok(!db.prepare(`SELECT value FROM settings WHERE key='wa.routing.area.${areaA}'`).get().value, 'aturan area dikosongkan');
  res = resolve('tagihan', { kejadian: 'tagihan_baru', areaId: areaA });
  ok(res.sumber === 'tujuan' && res.nama === 'wa tagihan', 'routing kembali otomatis setelah reset', JSON.stringify(res));

  console.log('\n== Tautan dari halaman WhatsApp Gateway ==');
  r = await c.req('/admin/integrasi/whatsapp');
  html = r.text;
  ok(/\/admin\/integrasi\/whatsapp\/routing/.test(html), 'chip Routing tampil di halaman WhatsApp Gateway');
  ok(/Routing per Notifikasi &amp; Area/.test(html), 'tombol Routing per Notifikasi & Area tersedia');
  ok(/akun area<\/strong>/.test(html), 'alert menghitung prioritas akun area');

  console.log(`\n${fail === 0 ? '✓' : '✗'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); for (const e of errors) console.log(' -', e); }
  vendor.server.close();
  process.exit(fail ? 1 : 0);
};

run().catch((err) => { console.error(err); process.exit(1); });

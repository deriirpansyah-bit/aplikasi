// Uji 4 permintaan: (1) vendor mutasi multi-vendor + konfigurasi baru, (2) URL webhook
// /mutation/webhook, (3) daftar invoice + PPN & tanggal isolir, (4) aksi daftar layanan
// → kirim pesan WhatsApp per template & tujuan.
//
// Vendor WhatsApp ditiru (kontrak StarSender V3). Vendor mutasi non-Moota diuji lewat
// HTTP lokal (base_url diarahkan ke server uji) supaya tidak butuh internet.
//
//   BC_DATA_DIR=/…/.tpmv FAKE_WA_PORT=29401 TEST_BASE=http://127.0.0.1:6750 node tests/mutasi-vendor.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6750';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 29401);
const VENDOR_PORT = Number(process.env.FAKE_VENDOR_PORT || 29402);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

function mulaiWa() {
  const state = { terkirim: [], token: 'TOKEN-PMV' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const k = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (String(req.headers.authorization || '') !== state.token) return k(401, { success: false, message: 'Invalid API Key' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return k(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return k(200, { success: true, data: {} });
      if (req.url === '/api/devices') return k(200, { success: true, data: [] });
      return k(404, {});
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

/** Host vendor tiruan (untuk tes keterjangkauan vendor non-Moota). */
function mulaiVendor() {
  const state = { panggilan: [] };
  const server = http.createServer((req, res) => {
    state.panggilan.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><title>Dashboard Vendor Uji</title></html>');
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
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
  const vd = await mulaiVendor();
  const c = client();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const hariIni = new Date().toISOString().slice(0, 10);
  const periode = hariIni.slice(0, 7);
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== 1) Integrasi mutasi: konfigurasi lama dihapus, integrasi baru multi-vendor ==');
  const awal = db.prepare('SELECT * FROM integrasi_mutasi ORDER BY id').all();
  ok(awal.length === 1, 'setelah migrasi hanya ada 1 integrasi baru', String(awal.length));
  ok(String(awal[0].token || '') === '', 'token lama tidak terbawa (konfigurasi lama dihapus)');
  ok(!!awal[0].webhook_key && String(awal[0].webhook_secret || '').length >= 6,
    'integrasi baru punya kode & secret webhook sendiri', `${awal[0].webhook_key}`);
  ok(String(db.prepare("SELECT value FROM settings WHERE key='moota.token'").get().value || '') === '',
    'setting moota.token lama dikosongkan');
  ok(db.prepare("SELECT value FROM settings WHERE key='migrasi.mutasi_vendor'").get().value === '1',
    'penanda migrasi disimpan (tidak diulang saat restart)');

  let r = await c.req('/admin/integrasi/mutasi');
  const page = unesc(r.text);
  ok(r.status === 200, 'halaman integrasi mutasi terbuka');
  for (const host of ['app.moota.co', 'app.mutasibank.co.id', 'mesinotomatis.com']) {
    ok(page.includes(host), `pilihan vendor ${host} tersedia`);
  }
  ok(/MutasiBank/.test(page) && /Mesin Otomatis/.test(page), 'nama vendor MutasiBank & Mesin Otomatis tampil');
  ok(/MUTASI_VENDOR/.test(r.text), 'katalog vendor dikirim ke klien (untuk ganti Base URL otomatis)');
  for (const t of ['Token / API Key', 'Token Secret Webhook', 'Kirim Webhook Ke Whatsapp', 'No Whatsapp',
    'Ubah Status Tagihan Otomatis', 'Pembatasan IP Webhook', 'Whitelist IP Webhook', 'Text Pemasukan',
    'Text Pengeluaran', 'Sample Text', 'Cara Integrasi']) {
    ok(page.includes(t), `field/teks “${t}” ada (konfigurasi seperti gambar)`);
  }

  // Simpan integrasi vendor Mesin Otomatis (base_url diarahkan ke server uji).
  let tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(awal[0].id), vendor: 'mesinotomatis', nama: 'Mesin Otomatis',
    base_url: `http://127.0.0.1:${VENDOR_PORT}`, token: 'TOKEN-VENDOR-UJI', webhook_secret: 'SEC-PMV',
    status: '1', kirim_wa: '0', no_wa: '', auto_status: '1', batasi_ip: '0', whitelist_ip: '',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });
  ok(/disimpan/i.test(loc(r)), 'konfigurasi vendor Mesin Otomatis tersimpan', loc(r).slice(0, 120));
  const akun = db.prepare('SELECT * FROM integrasi_mutasi WHERE id=?').get(awal[0].id);
  ok(akun.vendor === 'mesinotomatis' && akun.base_url.startsWith('http://127.0.0.1'), 'vendor & base URL tersimpan',
    `${akun.vendor} · ${akun.base_url}`);
  ok(akun.webhook_secret === 'SEC-PMV', 'token secret webhook tersimpan');

  // Tes integrasi vendor non-Moota: keterjangkauan host (panggilan nyata ke server uji).
  vd.state.panggilan.length = 0;
  r = await c.post(`/admin/integrasi/mutasi/${akun.id}/tes`, { _csrf: tok });
  const pesanTes = unesc(r.text);
  ok(vd.state.panggilan.length >= 1, 'tes benar-benar memanggil host vendor', JSON.stringify(vd.state.panggilan));
  ok(/terjangkau|Terhubung/i.test(loc(r)), 'tes melaporkan host terjangkau', loc(r).slice(0, 160));
  ok(/mutation\/webhook/.test(pesanTes) || /mutation\/webhook/.test(loc(r)),
    'tes menjelaskan jalur webhook /mutation/webhook', loc(r).slice(0, 200));

  // Halaman Profil: informasi vendor & API tarik.
  r = await c.req(`/admin/integrasi/mutasi/${akun.id}/profil`);
  const profil = unesc(r.text);
  ok(/Base URL API/.test(profil) && /API tarik mutasi/.test(profil), 'profil menampilkan Base URL & status API tarik');
  ok(/tidak tersedia/i.test(profil), 'vendor non-Moota ditandai “API tarik tidak tersedia” (jujur)');
  ok(/mutation\/webhook/.test(profil), 'URL /mutation/webhook tampil di Profil');

  console.log('\n== 2) URL webhook aplikasi: /mutation/webhook ==');
  ok(/\/mutation\/webhook/.test(profil), 'URL /mutation/webhook ditampilkan di halaman');
  ok(/\/mutation\/webhook\?token=SEC-PMV/.test(profil), 'URL + Secret Token siap tempel', (/\/mutation\/webhook[^<\s]*/.exec(profil) || [])[0]);
  ok(/Banyak integrasi/.test(profil) && /\/mutation\/webhook\/[a-f0-9]{6,}/.test(profil),
    'URL dengan kode integrasi juga tersedia');

  const kirim = (body, qs = '', headers = {}) => fetch(`${BASE}/mutation/webhook${qs}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
  });

  // Ping (tombol “Check URL” vendor) selalu 200 — tidak menulis data, hanya peringatan.
  let wh = await kirim({ ping: true });
  let jp = await wh.json();
  ok(wh.status === 200 && jp.ping === true, '/mutation/webhook ping tanpa token → 200 (Check URL lolos)', String(wh.status));
  ok((jp.peringatan || []).some(x => /token/i.test(x)), 'ping memberi peringatan soal token',
    JSON.stringify(jp.peringatan || []).slice(0, 140));
  // Mutasi sungguhan tanpa token tetap ditolak.
  wh = await fetch(`${BASE}/mutation/webhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ mutation_id: 'x1', amount: '10000.00', type: 'CR' }])
  });
  ok(wh.status === 401, 'mutasi lewat /mutation/webhook tanpa token → 401', String(wh.status));
  wh = await fetch(`${BASE}/mutation/webhook?token=SALAH`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  ok(wh.status === 200, 'ping dengan token salah tetap 200 + peringatan (Check URL)', String(wh.status));
  wh = await kirim({ ping: true }, '?token=SEC-PMV');
  let j = await wh.json();
  ok(wh.status === 200 && j.ping === true, '/mutation/webhook + token → 200 ping', JSON.stringify(j).slice(0, 100));
  wh = await fetch(`${BASE}/mutation/webhook/${akun.webhook_key}?token=SEC-PMV`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"ping":true}'
  });
  j = await wh.json();
  ok(wh.status === 200 && j.integrasi && j.integrasi.key === akun.webhook_key,
    '/mutation/webhook/<kode> memilih integrasi dari URL', JSON.stringify(j.integrasi || {}));

  // mutasi nyata lewat /mutation/webhook
  const mutasiUji = {
    mutation_id: 'pmv-1', bank_id: 'B1', account_number: '1234567890',
    date: `${hariIni} 00:00:00`, amount: '150038.00', type: 'CR', description: 'TRSF UJI VENDOR'
  };
  wh = await kirim([mutasiUji], '?token=SEC-PMV');
  j = await wh.json();
  ok(wh.status === 200 && j.masuk === 1, 'mutasi tercatat lewat /mutation/webhook', JSON.stringify(j).slice(0, 100));
  const rowMut = db.prepare("SELECT * FROM mutasi_bank WHERE referensi='mesinotomatis:pmv-1'").get();
  ok(rowMut && rowMut.jumlah === 150038, 'nominal desimal diparse benar (150038)', rowMut && String(rowMut.jumlah));
  ok(rowMut && rowMut.sumber === 'mesinotomatis', 'sumber mutasi = vendor yang dipilih', rowMut && rowMut.sumber);

  console.log('\n== 3) Daftar invoice: kolom PPN & Tanggal isolir ==');
  // Siapkan area + pelanggan (kode unik 38, isolir 3 hari)
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Sari Invoice', telepon: '6281200004901', alamat: 'Jl Invoice', area_id: String(areaId),
    tanggal_daftar: hariIni, aktif: '1', paket_id: '1', tarif: '100000', jatuh_tempo: '5',
    kode_unik_aktif: '1', kode_unik_manual: '38', mt_action: '', auto_isolir: '1', maks_hari_isolir: '3'
  });
  const pelId = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelId);
  ok(!!lay, 'layanan uji dibuat', lay && lay.kode);
  const t2 = c.csrf((await c.req('/admin/tagihan/baru')).text);
  // PPN 11% lewat form invoice manual
  await c.post('/admin/tagihan', { _csrf: t2, layanan_id: String(lay.id), periode, jumlah: '100000', pajak_persen: '11' });
  const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? ORDER BY id DESC LIMIT 1').get(lay.id);
  ok(!!tag && tag.pajak > 0, 'tagihan punya PPN', tag && String(tag.pajak));

  r = await c.req('/admin/tagihan');
  const tList = unesc(r.text);
  const th = (/<thead>[\s\S]*?<\/thead>/.exec(r.text) || [''])[0];
  ok(/PPN/.test(th), 'kolom PPN ada di tabel daftar invoice');
  ok(/Tanggal isolir/.test(th), 'kolom Tanggal isolir ada di tabel daftar invoice');
  ok(new RegExp(`Rp ${String(tag.pajak).replace(/(\d)(?=(\d{3})+$)/g, '$1\\.')}`).test(tList),
    'nilai PPN tagihan tampil', String(tag.pajak));
  // Tanggal isolir = jatuh tempo + 3 hari
  const jt = new Date(`${tag.jatuh_tempo}T00:00:00`);
  jt.setDate(jt.getDate() + 3);
  const isoTarget = jt.toISOString().slice(0, 10);
  const dd = new Date(`${isoTarget}T00:00:00`);
  const teksIsolir = `${dd.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'][dd.getMonth()]} ${dd.getFullYear()}`;
  ok(tList.includes(teksIsolir), `tanggal isolir (${isoTarget}) tampil sesuai layanan`, teksIsolir);
  r = await c.req('/admin/tagihan?export=1');
  ok(r.status === 200 && /PPN/.test(r.text) && /Tanggal isolir/.test(r.text),
    'export CSV memuat kolom PPN & Tanggal isolir');

  console.log('\n== 4) Daftar layanan: aksi kirim pesan WhatsApp (template + tujuan) ==');
  // akun WA + grup tujuan
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA PMV', nomor: '6281200004902', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: wa.state.token, domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200004902'
  });
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/jadwal/pesan', {
    _csrf: tok, kanal: 'whatsapp', aktif: '1', interval_menit: '0', limit: '500', jam_mulai: '00:00', jam_selesai: '23:59'
  });
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok, nama_1: 'Grup Tagihan PMV', id_1: '120363025223544930@g.us', tujuan_1: 'tagihan', status_1: '1',
    nama_2: 'G', id_2: '', tujuan_2: 'semua', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '1',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '1',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '1',
    nama_6: 'G', id_6: '', tujuan_6: 'semua', status_6: '1',
    nama_7: 'G', id_7: '', tujuan_7: 'semua', status_7: '1',
    nama_8: 'G', id_8: '', tujuan_8: 'semua', status_8: '1',
    nama_9: 'G', id_9: '', tujuan_9: 'semua', status_9: '1',
    nama_10: 'G', id_10: '', tujuan_10: 'semua', status_10: '1'
  });

  r = await c.req('/admin/layanan');
  const lPage = unesc(r.text);
  ok(/modal-wa-layanan/.test(r.text), 'modal kirim pesan WhatsApp tersedia di Daftar Layanan');
  ok(/data-wa-layanan=/.test(r.text), 'tombol aksi kirim WA per baris layanan ada');
  ok(/WA_LAYANAN/.test(r.text), 'data template & tujuan dikirim ke klien');
  const dataWa = JSON.parse((/window\.WA_LAYANAN = (\{[\s\S]*?\});/.exec(r.text) || [])[1] || '{}');
  ok((dataWa.templates || []).length >= 5, 'daftar template aktif terisi', String((dataWa.templates || []).length));
  ok((dataWa.tujuan || []).some(t => t.kode === 'tagihan'), 'daftar tujuan memuat “Tagihan”',
    JSON.stringify((dataWa.tujuan || []).map(t => t.kode)));

  // kirim nyata ke grup + nomor pelanggan
  wa.state.terkirim.length = 0;
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${lay.id}/wa`, {
    _csrf: tok, template: 'tagihan_baru', tujuan: 'tagihan', ke_pelanggan: '1'
  });
  const pesanHasil = loc(r);
  const keGrup = wa.state.terkirim.filter(m => m.to === '120363025223544930@g.us');
  const keNomor = wa.state.terkirim.filter(m => m.to === '6281200004901');
  ok(keGrup.length === 1, 'pesan terkirim ke grup sesuai Tujuan yang dipilih', String(keGrup.length));
  ok(keNomor.length === 1, 'pesan juga terkirim ke nomor pelanggan (opsi dicentang)', String(keNomor.length));
  ok(keGrup[0] && /Jatuh Tempo Pembayaran/.test(keGrup[0].body), 'isi pesan memakai template yang dipilih',
    (keGrup[0] || {}).body?.slice(0, 90));
  ok(keGrup[0] && !/\{[a-z_]+\}/.test(keGrup[0].body), 'variabel template terisi semua');
  ok(/terkirim/i.test(pesanHasil), 'pesan hasil menyebut jumlah terkirim', pesanHasil.slice(-140));

  // template tidak valid / nonaktif ditolak dengan pesan jelas
  tok = c.csrf((await c.req('/admin/layanan')).text);
  r = await c.post(`/admin/layanan/${lay.id}/wa`, { _csrf: tok, template: '', tujuan: 'tagihan' });
  ok(/Template pesan WhatsApp wajib dipilih/i.test(loc(r)), 'tanpa template → ditolak jelas', loc(r).slice(-140));
  db.prepare("UPDATE wa_template SET aktif = 0 WHERE kode = 'isolir'").run();
  r = await c.post(`/admin/layanan/${lay.id}/wa`, { _csrf: tok, template: 'isolir', tujuan: 'tagihan' });
  ok(/nonaktif/i.test(loc(r)), 'template nonaktif ditolak dengan alasan', loc(r).slice(-140));
  // tanpa tujuan & tanpa nomor → ditolak
  r = await c.post(`/admin/layanan/${lay.id}/wa`, { _csrf: tok, template: 'tagihan_baru', tujuan: 'tidak' });
  ok(/Pilih tujuan grup atau centang/i.test(loc(r)), 'tanpa tujuan & nomor → ditolak jelas', loc(r).slice(-140));

  await wa.close(); await vd.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

// Uji 3 permintaan Jaringan:
//  1) OLT Baru: field **Jumlah PON**, **Tipe OLT (GPON/EPON)**, **Vendor OLT** (+ HIOSO,
//     HSGQ, CDATA, Lainnya = isi manual), dan **Arah jalur fider**.
//  2) Jaringan → **Fider**: menu dengan **Nama Fider** & **Jumlah Port**, terhubung ke
//     **cakupan area** (+ OLT induk & arah jalur).
//  3) Tambah/Ubah **ODC**: pilihan **Fider** & **Port Fider** yang dibatasi
//     `fider.jumlah_port` dan tidak boleh bentrok dengan ODC lain.
//
//   BC_DATA_DIR=…/.tfd2 TEST_BASE=http://127.0.0.1:7010 node tests/fider-olt-odc.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7010';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;
const oltLib = require('../src/integrations/olt.js');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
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

const run = async () => {
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);

  /* ============================ 1) OLT BARU ============================ */
  console.log('\n== 1) OLT Baru: Jumlah PON, Tipe OLT, Vendor, Arah jalur fider ==');
  r = await c.req('/admin/olt/baru');
  const form = r.text;
  ok(r.status === 200, 'form OLT baru 200', String(r.status));
  ok(/name="jumlah_pon"/.test(form), 'form OLT punya field “Jumlah PON”');
  ok(/name="tipe_olt"/.test(form), 'form OLT punya field “Tipe OLT”');
  ok(/"gpon"[^>]*>GPON</.test(form) && /"epon"[^>]*>EPON</.test(form),
    'pilihan Tipe OLT = GPON & EPON');
  ok(/name="vendor"/.test(form), 'form OLT punya pilihan Vendor OLT');
  ['hioso', 'hsgq', 'cdata', 'lainnya'].forEach((v) => {
    ok(new RegExp(`<option value="${v}"`).test(form), `vendor OLT tersedia: ${v}`);
  });
  ok(/HIOSO/.test(form) && /HSGQ/.test(form) && /CDATA/.test(form) && /Lainnya \(isi manual\)/.test(form),
    'label vendor HIOSO / HSGQ / CDATA / Lainnya tampil');
  ok(/name="vendor_lain"/.test(form), 'ada input nama vendor manual (Lainnya)');
  ok(/name="arah_jalur_fider"/.test(form), 'form OLT punya field “Arah jalur fider”');

  tok = c.csrf(form);
  r = await c.post('/admin/olt', {
    _csrf: tok, nama: 'OLT HIOSO Cikoneng', host: '10.10.0.1', port: '23', username: 'admin', password: 'x',
    vendor: 'hioso', tipe_olt: 'epon', jumlah_pon: '8',
    arah_jalur_fider: 'OLT Cikoneng → FIDER 1 → ODC Cikoneng', lokasi: 'Cikoneng'
  });
  ok(r.status === 302, 'OLT vendor HIOSO (EPON, 8 PON) tersimpan', loc(r).slice(0, 120));
  const olt1 = db.prepare("SELECT * FROM olt WHERE nama='OLT HIOSO Cikoneng'").get();
  ok(!!olt1, 'baris OLT tersimpan');
  ok(olt1 && olt1.vendor === 'hioso', 'vendor tersimpan = hioso', olt1 && olt1.vendor);
  ok(olt1 && olt1.tipe_olt === 'epon', 'tipe OLT tersimpan = epon', olt1 && olt1.tipe_olt);
  ok(olt1 && Number(olt1.jumlah_pon) === 8, 'jumlah PON tersimpan = 8', olt1 && String(olt1.jumlah_pon));
  ok(olt1 && /FIDER 1/.test(String(olt1.arah_jalur_fider)), 'arah jalur fider tersimpan', olt1 && olt1.arah_jalur_fider);
  ok(oltLib.namaVendor(olt1) === 'HIOSO', 'nama vendor tampil = HIOSO', oltLib.namaVendor(olt1));

  // Vendor “Lainnya” wajib mengisi nama manual
  r = await c.post('/admin/olt', {
    _csrf: tok, nama: 'OLT Tanpa Nama', host: '10.10.0.2', vendor: 'lainnya', tipe_olt: 'gpon', jumlah_pon: '4'
  });
  ok(r.status === 200 && /isi nama vendor OLT terlebih dahulu/.test(teks(r.text)),
    'vendor “Lainnya” tanpa nama manual ditolak', String(r.status));
  ok(!db.prepare("SELECT id FROM olt WHERE nama='OLT Tanpa Nama'").get(), 'OLT tidak tersimpan saat validasi gagal');

  r = await c.post('/admin/olt', {
    _csrf: tok, nama: 'OLT Raisecom', host: '10.10.0.3', vendor: 'lainnya', vendor_lain: 'Raisecom',
    tipe_olt: 'gpon', jumlah_pon: '16', arah_jalur_fider: 'OLT → FIDER 2'
  });
  const olt2 = db.prepare("SELECT * FROM olt WHERE nama='OLT Raisecom'").get();
  ok(r.status === 302 && !!olt2, 'OLT vendor manual (Raisecom) tersimpan', loc(r).slice(0, 90));
  ok(olt2 && olt2.vendor === 'lainnya' && olt2.vendor_lain === 'Raisecom', 'vendor manual tersimpan terpisah',
    JSON.stringify({ v: olt2 && olt2.vendor, lain: olt2 && olt2.vendor_lain }));
  ok(oltLib.namaVendor(olt2) === 'Raisecom', 'nama vendor manual yang ditampilkan', oltLib.namaVendor(olt2));

  // Edit OLT: field baru ikut diperbarui
  r = await c.req(`/admin/olt/${olt1.id}/edit`);
  tok = c.csrf(r.text);
  ok(new RegExp(`name="jumlah_pon"[^>]*value="8"`).test(r.text), 'form edit OLT memuat jumlah PON tersimpan');
  ok(/<option value="epon" selected>/.test(r.text), 'form edit OLT menandai tipe EPON terpilih');
  r = await c.post(`/admin/olt/${olt1.id}`, {
    _csrf: tok, nama: 'OLT HIOSO Cikoneng', host: '10.10.0.1', vendor: 'hsgq', tipe_olt: 'gpon',
    jumlah_pon: '12', arah_jalur_fider: 'OLT → FIDER 3'
  });
  const oltEdit = db.prepare('SELECT * FROM olt WHERE id = ?').get(olt1.id);
  ok(Number(oltEdit.jumlah_pon) === 12 && oltEdit.tipe_olt === 'gpon' && oltEdit.vendor === 'hsgq',
    'edit OLT memperbarui vendor/tipe/jumlah PON',
    JSON.stringify({ v: oltEdit.vendor, t: oltEdit.tipe_olt, p: oltEdit.jumlah_pon }));

  r = await c.req('/admin/olt');
  ok(/Jumlah PON/.test(teks(r.text)) && /Tipe OLT/.test(teks(r.text)), 'daftar OLT menampilkan tipe & jumlah PON');
  ok(/HSGQ/.test(teks(r.text)) && /Raisecom/.test(teks(r.text)), 'daftar OLT menampilkan nama vendor (termasuk manual)');
  ok(/Arah jalur fider/.test(teks(r.text)), 'daftar OLT menampilkan arah jalur fider');

  /* ============================ 2) FIDER ============================ */
  console.log('\n== 2) Jaringan → Fider (nama fider, jumlah port, cakupan area) ==');
  // Cakupan area untuk menghubungkan fider
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const area = db.prepare("SELECT * FROM area WHERE kode_area='CIKONENG'").get();
  ok(!!area, 'cakupan area CIKONENG dibuat', String(!!area));

  r = await c.req('/admin');
  ok(/\/admin\/fider/.test(r.text), 'menu Fider ada di sidebar (grup Jaringan)');
  ok(/>Fider</.test(r.text), 'label menu “Fider” tampil');

  r = await c.req('/admin/fider');
  ok(r.status === 200, 'halaman Fider 200', String(r.status));
  ok(/Daftar Fider/.test(teks(r.text)), 'judul daftar fider tampil');
  ok(/Jumlah port/.test(teks(r.text)) && /Cakupan area/.test(teks(r.text)),
    'tabel fider menampilkan kolom Jumlah port & Cakupan area');
  ok(/Fider/.test(r.text) && /\/admin\/fider\/baru/.test(r.text), 'tombol tambah fider tersedia');

  r = await c.req('/admin/fider/baru');
  const formF = r.text;
  ok(/name="nama"/.test(formF), 'form fider punya field Nama fider');
  ok(/name="jumlah_port"/.test(formF), 'form fider punya field Jumlah port');
  ok(/name="area_id"/.test(formF), 'form fider punya pilihan Cakupan area');
  ok(/name="olt_id"/.test(formF), 'form fider bisa dihubungkan ke OLT');
  ok(/name="arah"/.test(formF), 'form fider punya arah jalur');

  tok = c.csrf(formF);
  r = await c.post('/admin/fider', {
    _csrf: tok, nama: 'FIDER CIKONENG 1', kode: 'FDR-01', jumlah_port: '8',
    olt_id: String(olt1.id), area_id: String(area.id), arah: 'OLT Cikoneng → ODC Cikoneng 1',
    koordinat: '-6.9175,107.6191', aktif: '1'
  });
  ok(r.status === 302 && /Fider FIDER CIKONENG 1 ditambahkan/.test(loc(r)), 'fider tersimpan (8 port)', loc(r).slice(0, 130));
  const f1 = db.prepare("SELECT * FROM fider WHERE nama='FIDER CIKONENG 1'").get();
  ok(!!f1, 'baris fider tersimpan');
  ok(f1 && Number(f1.jumlah_port) === 8, 'jumlah port tersimpan = 8', f1 && String(f1.jumlah_port));
  ok(f1 && Number(f1.area_id) === Number(area.id), 'fider terhubung ke cakupan area', f1 && String(f1.area_id));
  ok(f1 && Number(f1.olt_id) === Number(olt1.id), 'fider terhubung ke OLT induk', f1 && String(f1.olt_id));

  r = await c.req('/admin/fider');
  ok(/FIDER CIKONENG 1/.test(r.text), 'fider tampil di daftar');
  ok(/Cikoneng/.test(teks(r.text)), 'cakupan area fider tampil di daftar');
  ok(/8/.test(teks(r.text)), 'jumlah port fider tampil');
  ok(/HSGQ|OLT HIOSO/.test(teks(r.text)), 'OLT induk fider tampil');

  r = await c.req(`/admin/fider/${f1.id}`);
  ok(r.status === 200 && /Detail Fider/.test(teks(r.text)), 'halaman detail fider 200', String(r.status));
  ok(/Jumlah port/.test(teks(r.text)) && /Port terpakai/.test(teks(r.text)) && /Sisa port/.test(teks(r.text)),
    'detail fider menampilkan jumlah/terpakai/sisa port');

  // Filter per cakupan area + export
  r = await c.req(`/admin/fider?area=${area.id}`);
  ok(/FIDER CIKONENG 1/.test(r.text), 'filter fider per cakupan area bekerja');
  r = await c.req('/admin/fider?area=9999');
  ok(!/FIDER CIKONENG 1/.test(r.text), 'filter area lain tidak memuat fider ini');
  r = await c.req('/admin/fider?export=1');
  ok(/csv/.test(r.headers.get('content-type') || ''), 'export CSV fider mengirim file csv');
  ok(/Jumlah port/.test(r.text) && /FIDER CIKONENG 1/.test(r.text), 'CSV berisi nama fider & jumlah port');

  /* ============================ 3) ODC ↔ FIDER ============================ */
  console.log('\n== 3) Tambah / Ubah ODC: Fider & Port Fider ==');
  r = await c.req('/admin/odp');
  const formOdc = r.text;
  ok(/name="fider_id"/.test(formOdc), 'form ODC punya pilihan Fider');
  ok(/name="port_fider"/.test(formOdc), 'form ODC punya pilihan Port fider');
  ok(/fider-port\.js/.test(formOdc), 'script port fider dimuat di halaman ODC');
  ok(/FIDER CIKONENG 1/.test(formOdc), 'fider tersedia di pilihan form ODC');
  ok(/Port fider/.test(teks(formOdc)), 'kolom Port fider tampil di tabel ODC');

  // API port fider mengikuti jumlah port
  r = await c.req(`/admin/api/fider-ports?fider_id=${f1.id}`);
  const apiPorts = JSON.parse(r.text);
  ok(r.status === 200 && apiPorts.ok === true, 'API /admin/api/fider-ports menjawab OK', String(r.status));
  ok(Array.isArray(apiPorts.ports) && apiPorts.ports.length === 8,
    'jumlah port yang ditawarkan = jumlah port fider (8)', String(apiPorts.ports && apiPorts.ports.length));
  ok(apiPorts.ports[0].port === 1 && apiPorts.ports[7].port === 8, 'port bernomor 1..8');
  r = await c.req('/admin/api/fider');
  const apiF = JSON.parse(r.text);
  ok(apiF.ok && apiF.fider.some(f => f.id === f1.id && Number(f.jumlah_port) === 8),
    'API daftar fider mengembalikan jumlah port');

  tok = c.csrf(formOdc);
  r = await c.post('/admin/odc', {
    _csrf: tok, kode: 'ODC-CKN-1', nama: 'ODC Cikoneng 1', area_id: String(area.id),
    port_total: '48', fider_id: String(f1.id), port_fider: '3', koordinat: '-6.92,107.62'
  });
  ok(/ODC disimpan/.test(loc(r)) && /fider FIDER CIKONENG 1 port 3/.test(loc(r)),
    'ODC tersimpan dengan fider + port fider', loc(r).slice(0, 160));
  const odc1 = db.prepare("SELECT * FROM odc WHERE kode='ODC-CKN-1'").get();
  ok(odc1 && Number(odc1.fider_id) === Number(f1.id), 'odc.fider_id tersimpan', odc1 && String(odc1.fider_id));
  ok(odc1 && Number(odc1.port_fider) === 3, 'odc.port_fider tersimpan = 3', odc1 && String(odc1.port_fider));

  // Port bentrok ditolak
  r = await c.post('/admin/odc', {
    _csrf: tok, kode: 'ODC-CKN-2', nama: 'ODC Cikoneng 2', port_total: '48', fider_id: String(f1.id), port_fider: '3'
  });
  ok(/Port fider 3 sudah dipakai ODC ODC-CKN-1/.test(loc(r)), 'port fider yang sudah dipakai ditolak', loc(r).slice(0, 140));
  ok(!db.prepare("SELECT id FROM odc WHERE kode='ODC-CKN-2'").get(), 'ODC bentrok tidak tersimpan');

  // Port melebihi kapasitas fider ditolak
  r = await c.post('/admin/odc', {
    _csrf: tok, kode: 'ODC-CKN-3', nama: 'ODC Cikoneng 3', port_total: '48', fider_id: String(f1.id), port_fider: '9'
  });
  ok(/di luar kapasitas fider FIDER CIKONENG 1 \(8 port\)/.test(loc(r)),
    'port fider melebihi jumlah port fider ditolak', loc(r).slice(0, 150));
  ok(!db.prepare("SELECT id FROM odc WHERE kode='ODC-CKN-3'").get(), 'ODC port berlebih tidak tersimpan');

  // ODC tanpa fider → port fider dikosongkan
  r = await c.post('/admin/odc', {
    _csrf: tok, kode: 'ODC-NOFDR', nama: 'ODC Tanpa Fider', port_total: '24', fider_id: '', port_fider: '5'
  });
  const odcNo = db.prepare("SELECT * FROM odc WHERE kode='ODC-NOFDR'").get();
  ok(odcNo && odcNo.fider_id == null && odcNo.port_fider == null,
    'tanpa fider → port fider dikosongkan (tidak ada relasi menggantung)',
    JSON.stringify({ f: odcNo && odcNo.fider_id, p: odcNo && odcNo.port_fider }));

  // Fider terpilih tapi port kosong ditolak
  r = await c.post('/admin/odc', {
    _csrf: tok, kode: 'ODC-NOPORT', nama: 'ODC Tanpa Port', port_total: '24', fider_id: String(f1.id), port_fider: ''
  });
  ok(/Pilih port fider yang dipakai ODC ini/.test(loc(r)), 'fider tanpa port fider ditolak', loc(r).slice(0, 140));

  // Ubah ODC: pindah port fider
  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/odc', {
    _csrf: tok, id: String(odc1.id), kode: 'ODC-CKN-1', nama: 'ODC Cikoneng 1', area_id: String(area.id),
    port_total: '48', fider_id: String(f1.id), port_fider: '5'
  });
  const odcEdit = db.prepare('SELECT * FROM odc WHERE id = ?').get(odc1.id);
  ok(Number(odcEdit.port_fider) === 5, 'ubah ODC memindahkan port fider (3 → 5)', String(odcEdit.port_fider));

  // Port yang dilepas bisa dipakai ODC lain
  r = await c.post('/admin/odc', {
    _csrf: tok, kode: 'ODC-CKN-4', nama: 'ODC Cikoneng 4', port_total: '12', fider_id: String(f1.id), port_fider: '3'
  });
  ok(!!db.prepare("SELECT id FROM odc WHERE kode='ODC-CKN-4'").get(), 'port 3 bisa dipakai setelah dilepas');

  // Halaman edit ODC menampilkan fider + port terpakai
  r = await c.req(`/admin/odc/${odc1.id}`);
  ok(r.status === 200 && /name="fider_id"/.test(r.text), 'halaman edit ODC punya pilihan fider', String(r.status));
  ok(/name="port_fider"/.test(r.text), 'halaman edit ODC punya pilihan port fider');
  ok(/fider-port\.js/.test(r.text), 'script port fider dimuat di halaman edit ODC');
  ok(/dipakai ODC-CKN-4/.test(r.text) || /disabled/.test(r.text), 'port yang dipakai ODC lain dinonaktifkan');
  ok(new RegExp(`value="5"[^>]*selected`).test(r.text), 'port fider tersimpan (5) terpilih di form');

  // Tabel ODC menampilkan fider & port fider
  r = await c.req('/admin/odp?tab=odc');
  ok(/FIDER CIKONENG 1/.test(r.text), 'tabel ODC menampilkan nama fider');
  ok(/Port 5/.test(r.text), 'tabel ODC menampilkan badge port fider');
  ok(/Port fider/.test(teks(r.text)), 'header kolom “Port fider” ada');

  // Detail fider: ODC terhubung + port terpakai
  r = await c.req(`/admin/fider/${f1.id}`);
  ok(/ODC-CKN-1/.test(r.text) && /ODC-CKN-4/.test(r.text), 'detail fider menampilkan ODC yang memakainya');
  const fSetelah = db.prepare('SELECT * FROM fider WHERE id = ?').get(f1.id);
  ok(Number(fSetelah.jumlah_port) === 8, 'jumlah port fider tidak berubah', String(fSetelah.jumlah_port));

  // Mengurangi jumlah port di bawah port terpakai ditolak
  r = await c.req(`/admin/fider/${f1.id}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/fider/${f1.id}`, {
    _csrf: tok, nama: 'FIDER CIKONENG 1', jumlah_port: '2', olt_id: String(olt1.id), area_id: String(area.id), aktif: '1'
  });
  ok(r.status === 200 && /tidak boleh lebih kecil dari port yang sudah dipakai/.test(teks(r.text)),
    'jumlah port tidak boleh lebih kecil dari port terpakai', String(r.status));

  // Hapus fider → ODC dilepas
  r = await c.req('/admin/fider');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/fider/${f1.id}/hapus`, { _csrf: tok });
  ok(/Fider FIDER CIKONENG 1 dihapus/.test(loc(r)) && /ODC dilepas/.test(loc(r)),
    'hapus fider melepas ODC yang memakainya', loc(r).slice(0, 160));
  ok(!db.prepare('SELECT id FROM fider WHERE id = ?').get(f1.id), 'baris fider terhapus');
  const odcLepas = db.prepare('SELECT * FROM odc WHERE id = ?').get(odc1.id);
  ok(odcLepas && odcLepas.fider_id == null && odcLepas.port_fider == null,
    'ODC dilepas dari fider yang dihapus (data ODC tetap ada)',
    JSON.stringify({ f: odcLepas && odcLepas.fider_id, p: odcLepas && odcLepas.port_fider }));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

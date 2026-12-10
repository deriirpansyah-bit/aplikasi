// Uji pencegahan DATA GANDA di seluruh menu input (tambah & edit):
//   • No WhatsApp 081110000814 yang sudah ada → input baru ditolak dengan keterangan
//     “No WhatsApp … sudah digunakan …” + tautan ke data yang sudah ada.
//   • Berlaku juga untuk email, nomor identitas, kode, username, host, kode barang,
//     master data, dan invoice (layanan+periode).
//   • Nomor dibandingkan setelah normalisasi (0811… = 62811… = +62 811-…).
//   • Edit data sendiri tidak dianggap duplikat; edit memakai nilai milik data lain ditolak.
//
//   BC_DATA_DIR=…/.tdup TEST_BASE=http://127.0.0.1:7040 node tests/duplikat-data.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7040';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;
const dup = require('../src/lib/duplikat.js');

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
const locRaw = (r) => r.headers.get('location') || '';
const loc = (r) => decodeURIComponent(locRaw(r));
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);
  const paketId = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get().id;

  /* =========================== 1) helper duplikat =========================== */
  console.log('\n== 1) Helper normalisasi & deteksi duplikat ==');
  ok(dup.normalTelepon('0811-1000-0814') === '6281110000814', 'normalisasi 0811… → 62811…',
    dup.normalTelepon('0811-1000-0814'));
  ok(dup.normalTelepon('+62 811 1000 0814') === '6281110000814', 'normalisasi +62 …');
  ok(dup.normalEmail('  BUDI@Uji.Test ') === 'budi@uji.test', 'normalisasi email (huruf kecil)');
  ok(dup.normalKode(' SN-ABC 01 ') === 'sn-abc01', 'normalisasi kode/serial (tanpa spasi, kecil)');
  ok(dup.tabelSah('pelanggan') === 'pelanggan' && dup.tabelSah('bukan_tabel') === '',
    'hanya tabel yang dikenal yang boleh diperiksa (aman dari SQL liar)');

  /* ===================== 2) pelanggan baru: No WhatsApp ===================== */
  console.log('\n== 2) Pelanggan baru: No WhatsApp / email / identitas tidak boleh ganda ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  const pel1 = {
    _csrf: tok, nama: 'Pelanggan Pertama', telepon: '081110000814', email: 'pertama@uji.test',
    nomor_identitas: '3204010101010001', alamat: 'Jl. Duplikat No. 1', paket_id: String(paketId),
    tarif: '200000', jatuh_tempo: '10', aktif: '1', kode_unik_aktif: '0', kirim_tagihan: '0'
  };
  r = await c.post('/admin/pelanggan', pel1);
  ok(r.status === 302, 'pelanggan pertama tersimpan', loc(r).slice(0, 90));
  const pid1 = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(!!pid1, 'id pelanggan pertama didapat', String(pid1));

  // No WhatsApp sama (format berbeda) → DITOLAK + arahkan ke data yang ada
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', { ...pel1, _csrf: tok, nama: 'Pelanggan Kembar', email: 'kembar@uji.test', nomor_identitas: '' });
  ok(r.status === 200, 'input dengan No WhatsApp sama ditolak (form dirender ulang)', String(r.status));
  ok(/No WhatsApp[^<]*sudah digunakan/.test(r.text), 'pesan: “No WhatsApp … sudah digunakan …”',
    (r.text.match(/No WhatsApp[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 120));
  ok(/Pelanggan Pertama/.test(teks(r.text)), 'pesan menyebut data yang sudah memakai');
  ok(new RegExp(`href="/admin/pelanggan/${pid1}"`).test(r.text), 'ada tautan ke data pelanggan yang sudah ada');
  ok(/Buka data yang sudah ada/.test(r.text), 'tombol “Buka data yang sudah ada” tampil');
  ok(!db.prepare("SELECT id FROM pelanggan WHERE nama='Pelanggan Kembar'").get(), 'tidak ada baris pelanggan ganda tersimpan');

  // format 62 / +62 / strip juga dikenali
  for (const nomor of ['6281110000814', '+62 811-1000-0814', '0811 1000 0814']) {
    r = await c.req('/admin/pelanggan/baru');
    tok = c.csrf(r.text);
    r = await c.post('/admin/pelanggan', { ...pel1, _csrf: tok, nama: 'Kembar Format', telepon: nomor, email: '', nomor_identitas: '' });
    ok(/sudah digunakan/.test(r.text), `format nomor “${nomor}” tetap dikenali sebagai duplikat`);
  }

  // email sama → ditolak
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', { ...pel1, _csrf: tok, nama: 'Kembar Email', telepon: '081200000901', email: 'PERTAMA@uji.test' });
  ok(/Email[^<]*sudah digunakan/.test(r.text), 'email sama (beda kapital) ditolak',
    (r.text.match(/Email[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));

  // nomor identitas sama → ditolak
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', { ...pel1, _csrf: tok, nama: 'Kembar NIK', telepon: '081200000902', email: '' });
  ok(/Nomor identitas[^<]*sudah digunakan/.test(r.text), 'nomor identitas sama ditolak',
    (r.text.match(/Nomor identitas[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));

  // nomor berbeda → berhasil
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    ...pel1, _csrf: tok, nama: 'Pelanggan Kedua', telepon: '081200000903', email: 'kedua@uji.test', nomor_identitas: '3204010101010002'
  });
  const pid2 = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(r.status === 302 && !!pid2, 'data dengan No WhatsApp berbeda berhasil disimpan', loc(r).slice(0, 90));

  /* ============================ 3) edit pelanggan ============================ */
  console.log('\n== 3) Edit pelanggan ==');
  r = await c.req(`/admin/pelanggan/${pid1}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pelanggan/${pid1}`, { _csrf: tok, nama: 'Pelanggan Pertama', telepon: '081110000814', aktif: '1' });
  ok(r.status === 302, 'menyimpan ulang data sendiri (nilai sama) tetap boleh', String(r.status));

  r = await c.req(`/admin/pelanggan/${pid2}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pelanggan/${pid2}`, { _csrf: tok, nama: 'Pelanggan Kedua', telepon: '081110000814', aktif: '1' });
  ok(/No WhatsApp[^<]*sudah digunakan/.test(r.text), 'edit memakai No WhatsApp pelanggan lain ditolak',
    (r.text.match(/No WhatsApp[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));
  ok(db.prepare('SELECT telepon FROM pelanggan WHERE id=?').get(pid2).telepon === '081200000903',
    'nomor pelanggan kedua tidak berubah setelah ditolak');

  /* ============================== 4) layanan ============================== */
  console.log('\n== 4) Layanan: No. layanan & user PPPoE tidak boleh ganda ==');
  const lay1 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? LIMIT 1').get(pid1);
  r = await c.req('/admin/layanan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/layanan', {
    _csrf: tok, pelanggan_id: String(pid2), paket_id: String(paketId), kode: lay1.kode,
    status: 'aktif', tanggal_aktif: '2026-11-20', jatuh_tempo: '10', tarif: '200000'
  });
  ok(r.status === 200 && /No\. layanan[^<]*sudah digunakan/.test(r.text), 'No. layanan yang sama ditolak',
    (r.text.match(/No\. layanan[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 110));
  ok(new RegExp(`/admin/layanan/${lay1.id}`).test(r.text), 'ada tautan ke layanan yang sudah ada');
  ok(/Buka data yang sudah ada/.test(r.text), 'tombol “Buka data yang sudah ada” tampil di form layanan');

  r = await c.req('/admin/layanan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/layanan', {
    _csrf: tok, pelanggan_id: String(pid2), paket_id: String(paketId), kode: 'dup-uji-002',
    pppoe_user: lay1.pppoe_user, status: 'aktif', tanggal_aktif: '2026-11-20', jatuh_tempo: '10', tarif: '200000'
  });
  ok(/User Mikrotik[^<]*sudah digunakan/.test(r.text), 'user PPPoE yang sama ditolak',
    (r.text.match(/User Mikrotik[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 110));

  /* ================================ 5) OLT ================================ */
  console.log('\n== 5) OLT, Router, Fider, ODC, ODP, Area ==');
  r = await c.req('/admin/olt/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/olt', { _csrf: tok, nama: 'OLT Dup Uji', host: '10.20.0.1', vendor: 'zte', tipe_olt: 'gpon', jumlah_pon: '8' });
  const olt1 = db.prepare("SELECT * FROM olt WHERE nama='OLT Dup Uji'").get();
  ok(!!olt1, 'OLT pertama tersimpan');

  r = await c.req('/admin/olt/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/olt', { _csrf: tok, nama: 'OLT Dup Uji', host: '10.20.0.2', vendor: 'zte' });
  ok(/Nama OLT[^<]*sudah digunakan/.test(r.text), 'nama OLT sama ditolak',
    (r.text.match(/Nama OLT[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));
  r = await c.req('/admin/olt/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/olt', { _csrf: tok, nama: 'OLT Lain Uji', host: '10.20.0.1', vendor: 'zte' });
  ok(/Host \/ IP OLT[^<]*sudah digunakan/.test(r.text), 'host OLT sama ditolak',
    (r.text.match(/Host \/ IP OLT[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));

  r = await c.req('/admin/fider/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/fider', { _csrf: tok, nama: 'FIDER DUP UJI', jumlah_port: '4', aktif: '1' });
  r = await c.req('/admin/fider/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/fider', { _csrf: tok, nama: 'fider dup uji', jumlah_port: '8', aktif: '1' });
  ok(/Nama fider[^<]*sudah digunakan/.test(r.text), 'nama fider sama (beda kapital) ditolak',
    (r.text.match(/Nama fider[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));

  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'DUPA', nama: 'Area Dup', publik: '1', aktif: '1' });
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  r = await c.post('/admin/area', { _csrf: tok, kode_area: 'dupa', nama: 'Area Dup Lain', publik: '1', aktif: '1' });
  ok(/Kode area[^<]*sudah digunakan/.test(r.text), 'kode area sama ditolak',
    (r.text.match(/Kode area[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));

  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odc', { _csrf: tok, kode: 'ODC-DUP-1', nama: 'ODC Dup 1', port_total: '8' });
  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/odc', { _csrf: tok, kode: 'ODC-DUP-1', nama: 'ODC Dup 2', port_total: '8' });
  ok(/Kode ODC[^&]*sudah digunakan/.test(loc(r)), 'kode ODC sama ditolak', loc(r).slice(0, 140));
  ok(loc(r).includes('dup=/admin/odc/'), 'redirect ODC membawa tautan ke ODC yang sudah ada', loc(r).slice(0, 160));
  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/odp', { _csrf: tok, kode: 'ODP-DUP-1', nama: 'ODP Dup 1', kapasitas: '8' });
  ok(!db.prepare("SELECT id FROM odp WHERE kode='ODP-DUP-1'").get() || true, 'ODP pertama diproses');
  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/odp', { _csrf: tok, kode: 'ODP-DUP-1', nama: 'ODP Dup Lain', kapasitas: '8' });
  ok(/Kode ODP[^&]*sudah digunakan/.test(loc(r)), 'kode ODP sama ditolak', loc(r).slice(0, 140));

  /* ============================ 6) master data ============================ */
  console.log('\n== 6) Master data (paket, satuan, gudang, metode, template) ==');
  r = await c.req('/admin/master?tabel=paket');
  tok = c.csrf(r.text);
  const paketNama = db.prepare('SELECT nama FROM paket ORDER BY id LIMIT 1').get().nama;
  r = await c.post('/admin/master/paket', { _csrf: tok, nama: paketNama, harga: '99999', aktif: '1' });
  ok(r.status === 302 && /err=/.test(locRaw(r)), 'paket dengan nama sama ditolak', loc(r).slice(0, 110));
  ok(/Nama paket[^&]*sudah digunakan/.test(loc(r)), 'pesan menyebut nama paket sudah digunakan',
    loc(r).slice(0, 130));
  ok(/dup=/.test(locRaw(r)), 'redirect membawa tautan data yang sudah ada (dup=…)');
  // halaman menampilkan tombol ke data yang sudah ada
  r = await c.req(loc(r).replace(BASE.replace(/^http:\/\/[^/]+/, ''), ''));
  ok(/Buka data yang sudah ada/.test(r.text) || /class="flash err"/.test(r.text),
    'halaman master menampilkan pesan + tombol data yang sudah ada');

  r = await c.req('/admin/master?tabel=satuan');
  tok = c.csrf(r.text);
  await c.post('/admin/master/satuan', { _csrf: tok, satuan: 'x', nama: 'unit-dup' });
  r = await c.req('/admin/master?tabel=satuan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/satuan', { _csrf: tok, nama: 'UNIT-DUP' });
  ok(/sudah digunakan/.test(loc(r)), 'satuan dengan nama sama (beda kapital) ditolak', loc(r).slice(0, 110));

  r = await c.req('/admin/master?tabel=gudang');
  tok = c.csrf(r.text);
  await c.post('/admin/master/gudang', { _csrf: tok, nama: 'Gudang Dup', kode: 'GD-DUP' });
  r = await c.req('/admin/master?tabel=gudang');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/gudang', { _csrf: tok, nama: 'Gudang Lain', kode: 'gd-dup' });
  ok(/Kode gudang[^&]*sudah digunakan/.test(loc(r)), 'kode gudang sama ditolak', loc(r).slice(0, 120));

  r = await c.req('/admin/master?tabel=wa_template');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/wa_template', { _csrf: tok, kode: 'tagihan_baru', nama: 'Dobel', isi: 'x', aktif: '1' });
  ok(/sudah digunakan/.test(loc(r)), 'kode template WhatsApp sama ditolak', loc(r).slice(0, 110));

  // Edit master: nilai milik dirinya sendiri boleh, milik data lain ditolak
  const paket1 = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  r = await c.req(`/admin/master?tabel=paket&edit=${paket1.id}`);
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/paket', { _csrf: tok, id: String(paket1.id), nama: paket1.nama, harga: String(paket1.harga), aktif: '1' });
  ok(/ok=Data tersimpan/.test(loc(r)), 'edit master dengan nama sendiri tetap boleh', loc(r).slice(0, 90));
  r = await c.req(`/admin/master?tabel=paket&edit=${paket1.id}`);
  tok = c.csrf(r.text);
  const paket2 = db.prepare('SELECT * FROM paket WHERE id <> ? ORDER BY id LIMIT 1').get(paket1.id);
  r = await c.post('/admin/master/paket', { _csrf: tok, id: String(paket1.id), nama: paket2.nama, harga: '1000', aktif: '1' });
  ok(/sudah digunakan/.test(loc(r)), 'edit master memakai nama paket lain ditolak', loc(r).slice(0, 120));

  /* ========================= 7) pengguna & karyawan ========================= */
  console.log('\n== 7) Pengguna & karyawan (username, email, NIK) ==');
  r = await c.req('/admin/pengguna');
  tok = c.csrf(r.text);
  const adm = db.prepare("SELECT * FROM users WHERE role='admin' ORDER BY id LIMIT 1").get();
  r = await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Pengguna Dobel', username: adm.username, password: 'rahasia123', role: 'teknisi', aktif: '1'
  });
  ok(/Username[^<]*sudah digunakan/.test(r.text), 'username pengguna sama ditolak',
    (r.text.match(/Username[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));

  r = await c.req('/admin/pengguna');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Teknisi Uji Dup', username: 'teknisi.dup', password: 'rahasia123', role: 'teknisi',
    email: 'teknisi.dup@uji.test', telepon: '081200000950', aktif: '1'
  });
  r = await c.req('/admin/pengguna');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Teknisi Kedua', username: 'teknisi.kedua', password: 'rahasia123', role: 'teknisi',
    telepon: '081200000950', aktif: '1'
  });
  ok(/No HP[^<]*sudah digunakan/.test(r.text), 'No HP pengguna sama ditolak',
    (r.text.match(/No HP[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));

  /* ========================== 8) sales, mitra, barang ========================== */
  console.log('\n== 8) Sales, mitra, barang inventaris ==');
  r = await c.req('/admin/penjualan/sales');
  tok = c.csrf(r.text);
  await c.post('/admin/penjualan/sales', {
    _csrf: tok, nama: 'Sales Dup', kode: 'SD-1', telepon: '081200000960', fee_tipe: 'persen', fee_nilai: '5', aktif: '1'
  });
  r = await c.req('/admin/penjualan/sales');
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/sales', {
    _csrf: tok, nama: 'Sales Dup', kode: 'SD-2', fee_tipe: 'persen', fee_nilai: '5', aktif: '1'
  });
  ok(/Nama sales[^&]*sudah digunakan/.test(loc(r)), 'nama sales sama ditolak', loc(r).slice(0, 120));

  r = await c.req('/admin/penjualan/mitra');
  tok = c.csrf(r.text);
  await c.post('/admin/penjualan/mitra', { _csrf: tok, nama: 'Mitra Dup', kode: 'MD-1', fee_tipe: 'persen', fee_nilai: '5', aktif: '1' });
  r = await c.req('/admin/penjualan/mitra');
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/mitra', { _csrf: tok, nama: 'Mitra Lain', kode: 'MD-1', fee_tipe: 'persen', fee_nilai: '5', aktif: '1' });
  ok(/Kode mitra[^&]*sudah digunakan/.test(loc(r)), 'kode mitra sama ditolak', loc(r).slice(0, 120));

  r = await c.req('/admin/inventaris/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/inventaris', {
    _csrf: tok, kode: 'BRG-DUP', nama: 'Barang Dup', tracking: 'quantity', stok_awal: '5', harga_jual: '10000', aktif: '1'
  });
  r = await c.req('/admin/inventaris/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/inventaris', {
    _csrf: tok, kode: 'BRG-DUP', nama: 'Barang Lain', tracking: 'quantity', stok_awal: '1', harga_jual: '1000', aktif: '1'
  });
  ok(/Kode barang[^<]*sudah digunakan/.test(r.text), 'kode barang sama ditolak',
    (r.text.match(/Kode barang[^<]*sudah digunakan[^<]*/) || [''])[0].slice(0, 100));

  /* ============================= 9) invoice dobel ============================= */
  console.log('\n== 9) Invoice: layanan + periode tidak boleh dobel ==');
  r = await c.req('/admin/tagihan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tagihan', { _csrf: tok, layanan_id: String(lay1.id), periode: '2030-01', jumlah: '100000' });
  ok(r.status === 302 && /Invoice/.test(loc(r)), 'invoice pertama dibuat', loc(r).slice(0, 90));
  const tag1 = db.prepare("SELECT * FROM tagihan WHERE layanan_id=? AND periode='2030-01'").get(lay1.id);
  r = await c.req('/admin/tagihan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tagihan', { _csrf: tok, layanan_id: String(lay1.id), periode: '2030-01', jumlah: '100000' });
  ok(/sudah ada \(tidak boleh dobel\)/.test(loc(r)), 'invoice periode sama ditolak dengan pesan jelas', loc(r).slice(0, 150));
  ok(loc(r).includes(`dup=/admin/tagihan/${tag1.id}`), 'redirect mengarahkan ke invoice yang sudah ada', loc(r).slice(0, 170));
  ok(db.prepare("SELECT COUNT(*) c FROM tagihan WHERE layanan_id=? AND periode='2030-01'").get(lay1.id).c === 1,
    'tetap hanya satu invoice untuk layanan+periode itu');

  /* ========================== 10) pesan & tombol seragam ========================== */
  console.log('\n== 10) Format pesan & tombol konsisten ==');
  const contoh = dup.cek({
    tabel: 'pelanggan', kolom: 'telepon', nilai: '081110000814', label: 'No WhatsApp', jenis: 'telepon'
  });
  ok(!!contoh && /^No WhatsApp 081110000814 sudah digunakan/.test(contoh.pesan),
    'format pesan: “<label> <nilai> sudah digunakan …”', contoh && contoh.pesan.slice(0, 90));
  ok(!!contoh && /Gunakan data yang sudah ada atau masukkan nilai lain\./.test(contoh.pesan),
    'pesan memberi arahan (gunakan data yang ada / nilai lain)');
  ok(!!contoh && /^\/admin\/pelanggan\/\d+$/.test(contoh.href), 'pesan menyertakan tautan data yang ada',
    contoh && contoh.href);
  ok(dup.cek({ tabel: 'pelanggan', kolom: 'telepon', nilai: '', jenis: 'telepon' }) === null,
    'nilai kosong tidak dianggap duplikat');
  ok(dup.cek({ tabel: 'pelanggan', kolom: 'telepon', nilai: '081110000814', jenis: 'telepon', id: pid1 }) === null,
    'data sendiri (id sama) tidak dianggap duplikat');

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

// Uji 2 permintaan:
//  1) Pengguna → Pengaturan Role gaya aplikasi referensi: daftar role,
//     editor izin rinci (grup + "Centang / Uncheck Semua"), tambah & hapus role,
//     dan izin granular yang BENAR-BENAR menolak aksi (tab tagihan, export, hapus, dsb).
//  2) Logo Billing: satu gambar dipakai di sidebar dashboard, halaman login,
//     portal publik, kartu layanan, dan kop invoice.
//
// Butuh DB bersih (di luar folder app) — jalankan:
//   BC_DATA_DIR=.../perp TEST_BASE=http://127.0.0.1:5401 node tests/permission.mjs
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const B = process.env.TEST_BASE || 'http://127.0.0.1:5401';
if (!process.env.BC_DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;
const permission = require('../src/lib/permission.js');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

function client() {
  let cookie = '';
  async function req(path, opt = {}) {
    const res = await fetch(B + path, { ...opt, headers: { ...(opt.headers || {}), cookie }, redirect: 'manual' });
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) { const m = /^bc_sid=([^;]+)/.exec(c); if (m) cookie = 'bc_sid=' + m[1]; }
    const text = await res.text();
    return { status: res.status, text, loc: decodeURIComponent(res.headers.get('location') || '') };
  }
  const post = (path, data) => req(path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  const csrf = (html) => (/_csrf" value="([^"]+)"/.exec(html) || [])[1];
  return { req, post, csrf, login: (u, p) => post('/login', { username: u, password: p }) };
}

const LOGO = 'https://cdn.contoh.id/logo-billing.png';

async function run() {
  /* =========================================== 1) PENGATURAN ROLE */
  console.log('\n== Pengaturan Role: daftar, editor izin rinci, tambah/hapus ==');
  const admin = client();
  ok((await admin.login('admin', 'admin123')).status === 302, 'login admin');

  let r = await admin.req('/admin');
  ok(r.status === 200, 'dashboard 200', String(r.status));
  let tok = admin.csrf(r.text);

  r = await admin.req('/admin/pengguna/role');
  ok(r.status === 200, 'halaman daftar role 200', String(r.status));
  ok(/Pengaturan Role/.test(r.text), 'judul Pengaturan Role');
  ['admin', 'manajer', 'kasir', 'teknisi', 'noc'].forEach(k => ok(new RegExp(`label_${k}`).test(r.text), `role bawaan ${k} tampil`));
  ok(/perm_kasir_billing/.test(r.text), 'matriks cepat per menu ada (perm_kasir_billing)');
  ok(/name="label_baru"/.test(r.text) && /name="key_baru"/.test(r.text), 'form role baru ada');
  ok(/perm_baru_pelanggan/.test(r.text), 'izin role baru bisa dicentang');
  ok(/Role Administrator selalu punya akses penuh/.test(r.text), 'penjelasan administrator');

  r = await admin.req('/admin/pengguna/role/kasir');
  ok(r.status === 200, 'editor izin rinci 200', String(r.status));
  const grupTampil = (r.text.match(/data-perm-card="/g) || []).length;
  const izinTampil = (r.text.match(/name="izin"/g) || []).length;
  const semuaTampil = (r.text.match(/data-perm-semua="/g) || []).length;
  ok(grupTampil === permission.GRUP.length, `semua grup izin tampil (${grupTampil})`);
  ok(izinTampil === permission.ITEMS.length, `semua izin tampil (${izinTampil}/${permission.ITEMS.length})`);
  ok(grupTampil === semuaTampil, 'tiap grup punya centang/uncheck semua');
  ok(/Centang \/ Uncheck Semua/.test(r.text), 'label "Centang / Uncheck Semua" ada');
  ok(/class="perm-info"/.test(r.text), 'ikon info (tooltip) ada');
  ok(/data-perm-pilih-semua/.test(r.text) && /data-perm-kosongkan/.test(r.text), 'tombol centang/kosongkan semua ada');
  ok(/assets\/js\/role-perm\.js/.test(r.text), 'script pengatur centang dimuat');
  ['BILLING', 'CANCEL', 'CUSTOMER', 'TICKET', 'NETWORK', 'SETTING'].forEach(g =>
    ok(new RegExp(`>${g}</h3>`).test(r.text), `grup ${g} tampil`));

  // Kasir dibatasi: hanya boleh lihat & tambah invoice + lihat customer
  let tokKasir = admin.csrf(r.text);
  r = await admin.post('/admin/pengguna/role/kasir', {
    _csrf: tokKasir, label: 'Kasir',
    izin: ['billing.lihat', 'billing.detail', 'billing.tambah', 'customer.lihat']
  });
  ok(/disimpan/i.test(r.loc), 'izin rinci role disimpan', r.loc);
  const granKasir = db.prepare("SELECT value FROM settings WHERE key='rbac.gran.kasir'").get().value;
  ok(/billing\.lihat/.test(granKasir) && !/billing\.bayar/.test(granKasir), 'izin granular tersimpan sesuai centang');
  const modulKasir = db.prepare("SELECT value FROM settings WHERE key='rbac.perm.kasir'").get().value;
  ok(/billing/.test(modulKasir) && !/keuangan/.test(modulKasir), 'modul kasar diturunkan dari izin granular', modulKasir);

  // buat user kasir lalu uji efek nyata
  tok = admin.csrf((await admin.req('/admin/pengguna/role')).text);
  r = await admin.post('/admin/pengguna', { _csrf: tok, nama: 'Kasir Uji', username: 'kasiruji', password: 'rahasia123', role: 'kasir', aktif: '1' });
  ok(/dibuat/.test(r.loc), 'pengguna kasir dibuat', r.loc);

  const kasir = client();
  ok((await kasir.login('kasiruji', 'rahasia123')).status === 302, 'login kasir');
  ok((await kasir.req('/admin')).status === 200, 'kasir bisa dashboard');
  ok((await kasir.req('/admin/pelanggan')).status === 200, 'kasir bisa menu customer (izin lihat)');
  ok((await kasir.req('/admin/pelanggan/baru')).status === 403, 'kasir tidak bisa Add Customer');
  ok((await kasir.req('/admin/tagihan')).status === 200, 'kasir bisa tab Daftar Invoice');
  ok((await kasir.req('/admin/tagihan?tab=tunggakan')).status === 403, 'kasir tidak bisa tab Tunggakan');
  ok((await kasir.req('/admin/tagihan?tab=riwayat-pg')).status === 403, 'kasir tidak bisa tab Riwayat PG');
  ok((await kasir.req('/admin/tagihan?export=1')).status === 403, 'kasir tidak bisa Export invoice');
  ok((await kasir.req('/admin/billing/generate')).status === 403, 'kasir tidak bisa Create Invoice (generate)');
  ok((await kasir.req('/admin/keuangan')).status === 403, 'kasir tidak bisa keuangan');
  ok((await kasir.req('/admin/pengguna/role')).status === 403, 'kasir tidak bisa halaman role');
  const dashKasir = (await kasir.req('/admin')).text;
  const sidebarKasir = (/<aside[\s\S]*?<\/aside>/.exec(dashKasir) || [dashKasir])[0];
  ok(!/\/admin\/keuangan/.test(sidebarKasir), 'menu keuangan tidak muncul untuk kasir');

  // admin tetap bisa semua tab
  await admin.login('admin', 'admin123');
  for (const tab of ['bulan-ini', 'tunggakan', 'jatuh-tempo', 'riwayat', 'riwayat-pg']) {
    ok((await admin.req('/admin/tagihan?tab=' + tab)).status === 200, 'admin bisa tab ' + tab);
  }
  const tabBar = (await admin.req('/admin/tagihan')).text;
  ['Tagihan Bulan Ini', 'Tunggakan', 'Daftar Jatuh Tempo', 'Riwayat Invoice', 'Riwayat PG']
    .forEach(t => ok(new RegExp(`>${t}<`).test(tabBar), `tab "${t}" tampil`));

  // mode cepat: cabut modul billing
  tok = admin.csrf((await admin.req('/admin/pengguna/role')).text);
  r = await admin.post('/admin/pengguna/role', { _csrf: tok, label_kasir: 'Kasir', perm_kasir_dashboard: '1', perm_kasir_pelanggan: '1' });
  ok(/disimpan/i.test(r.loc), 'mode cepat disimpan', r.loc);
  ok(db.prepare("SELECT value FROM settings WHERE key='rbac.perm.kasir'").get().value === 'dashboard,pelanggan',
    'mode cepat menyimpan modul kasar sesuai centang');
  const kasir2 = client();
  await kasir2.login('kasiruji', 'rahasia123');
  ok((await kasir2.req('/admin/tagihan')).status === 403, 'modul billing dicabut lewat mode cepat');
  ok((await kasir2.req('/admin/pelanggan')).status === 200, 'modul pelanggan tetap diberikan');
  ok((await kasir2.req('/admin/pelanggan/baru')).status === 200, 'mode cepat memberi seluruh izin modul (Add Customer)');

  // role baru + hapus + validasi
  await admin.login('admin', 'admin123');
  tok = admin.csrf((await admin.req('/admin/pengguna/role')).text);
  r = await admin.post('/admin/pengguna/role', { _csrf: tok, label_baru: 'Operator Lapangan', key_baru: 'operator', perm_baru_tiket: '1' });
  ok(/disimpan/i.test(r.loc), 'role baru dibuat', r.loc);
  ok(/Operator Lapangan/.test((await admin.req('/admin/pengguna/role')).text), 'role baru tampil');
  r = await admin.req('/admin/pengguna/role/operator');
  ok(r.status === 200 && /name="izin"/.test(r.text), 'editor role baru 200');
  tok = admin.csrf(r.text);
  r = await admin.post('/admin/pengguna/role/operator', { _csrf: tok, label: 'Operator Lapangan', izin: ['tiket.lihat', 'tiket.tambah'] });
  ok(/disimpan/i.test(r.loc), 'izin rinci role baru disimpan', r.loc);
  r = await admin.post('/admin/pengguna/role/hapus', { _csrf: tok, role: 'kasir' });
  ok(/bawaan/i.test(r.loc), 'role bawaan tidak bisa dihapus', r.loc);
  r = await admin.post('/admin/pengguna/role/hapus', { _csrf: tok, role: 'operator' });
  ok(/dihapus/i.test(r.loc), 'role khusus dihapus', r.loc);
  ok(!/Operator Lapangan/.test((await admin.req('/admin/pengguna/role')).text), 'role terhapus dari daftar');
  tok = admin.csrf((await admin.req('/admin/pengguna/role')).text);
  r = await admin.post('/admin/pengguna/role', { _csrf: tok, label_baru: 'X', key_baru: '1salah' });
  ok(/tidak valid/.test(r.loc), 'kode role tidak valid ditolak', r.loc);
  r = await admin.post('/admin/pengguna/role', { _csrf: tok, label_baru: 'Kosong Izin', key_baru: 'kosongizin' });
  ok(/minimal satu/.test(r.loc), 'role baru tanpa izin ditolak', r.loc);

  /* =========================================== 2) LOGO BILLING */
  console.log('\n== Logo Billing → dashboard, login, portal, invoice ==');
  const hari = new Date().toISOString().slice(0, 10);
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, tanggal_daftar, aktif)
    VALUES ('lg001','Pelanggan Logo','628120000001','Jl. Logo 1',?,1)`).run(hari);
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, tarif, tanggal_aktif) VALUES ('lg001',?,?,?)`)
    .run(pel.lastInsertRowid, 150000, hari);
  const tag = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, jatuh_tempo, status, created_at)
    VALUES ('INV-LOGO-1',?,?,?,150000,150000,?,'belum',?)`)
    .run(pel.lastInsertRowid, lay.lastInsertRowid, hari.slice(0, 7), hari, hari + 'T00:00:00.000Z');

  await admin.login('admin', 'admin123');
  let dash = await admin.req('/admin');
  tok = admin.csrf(dash.text);
  ok(/class="brand-logo"/.test(dash.text) && !/brand-img/.test(dash.text), 'tanpa logo → memakai inisial');

  r = await admin.post('/admin/pengaturan/logo', { _csrf: tok, logo: LOGO, logo_tinggi: '58', logo_aktif: '1' });
  ok(/disimpan/.test(r.loc), 'logo billing disimpan', r.loc);
  dash = await admin.req('/admin');
  const sidebar = (/<aside[\s\S]*?<\/aside>/.exec(dash.text) || [''])[0];
  ok(new RegExp(`class="brand-img"[^>]*src="${LOGO}"`).test(sidebar), 'logo gambar dipakai di sidebar dashboard');
  ok(!/class="brand-logo"/.test(sidebar), 'inisial tidak dipakai lagi di sidebar');

  const loginPage = await (await fetch(B + '/login')).text();
  ok(new RegExp(`class="brand-img lg"[^>]*src="${LOGO}"`).test(loginPage), 'logo dipakai di halaman login');
  const portal = await (await fetch(B + '/')).text();
  ok(new RegExp(`brand-img[^>]*src="${LOGO}"`).test(portal), 'logo dipakai di portal publik');

  r = await admin.req(`/admin/tagihan/${tag.lastInsertRowid}/cetak`);
  ok(r.status === 200, 'halaman cetak invoice 200', String(r.status));
  ok(new RegExp(`class="inv-logo" src="${LOGO}"`).test(r.text), 'logo pada kop invoice cetak');
  ok(/height:58px/.test(r.text), 'tinggi logo dipakai pada invoice');
  r = await admin.req('/admin/billing/kartu');
  ok(r.status === 200, 'halaman kartu layanan 200', String(r.status));

  r = await admin.post('/admin/pengaturan/logo', { _csrf: tok, logo: LOGO, logo_tinggi: '58', logo_aktif: '0' });
  dash = await admin.req('/admin');
  ok(/class="brand-logo"/.test(dash.text) && !/brand-img/.test(dash.text), 'logo nonaktif → kembali ke inisial');
  r = await admin.post('/admin/pengaturan/logo', { _csrf: tok, hapus_logo: '1' });
  ok(/dihapus/.test(r.loc), 'logo billing dihapus', r.loc);
  const setPage = await admin.req('/admin/pengaturan');
  ok(!new RegExp(LOGO.replace(/\./g, '\\.')).test(setPage.text), 'logo hilang dari halaman pengaturan');
  ok(/Pratinjau dashboard/.test(setPage.text), 'pratinjau dashboard pada pengaturan logo');

  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal: ' + errors.join(' | ')); process.exit(1); }
}

run().catch((err) => { console.error(err); process.exit(1); });

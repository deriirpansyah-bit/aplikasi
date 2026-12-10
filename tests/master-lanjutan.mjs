// Uji **master data lanjutan**: semua daftar pilihan yang dulu di-hardcode kini
// bisa ditambah / diubah / dihapus dari Master Data dan benar-benar dipakai menu
// aslinya.
//
//  1) Kategori Kas & Transaksi (`kategori_keuangan`) — contoh dari permintaan:
//     tambah/edit/hapus dari Master Data DAN dari halaman Kas & Transaksi,
//     kategori baru muncul di form “Catat transaksi”, kategori yang masih dipakai
//     transaksi tidak bisa dihapus, kategori tak dikenal diganti kategori valid.
//  2) Topik Lapor Gangguan (`topik_lapor`) — pilihan di form publik /lapor dan
//     judul tiket memakai nama topik dari master.
//  3) Alasan Hapus Pelanggan (`alasan_hapus_pelanggan`) — pilihan di dialog hapus.
//  4) Departemen & Jabatan — datalist di form karyawan/pengguna.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8022';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) }
    });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(data || {})) {
      if (Array.isArray(v)) v.forEach(x => qs.append(k, String(x)));
      else qs.append(k, String(v));
    }
    return req(path, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: qs.toString()
    });
  };
  return { req, post, csrf };
}

const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  /* ------------------------------------------ 0) seed master lanjutan */
  console.log('\n== 0) Seed master lanjutan ==');
  ok(db.prepare('SELECT COUNT(*) c FROM kategori_keuangan').get().c >= 9, 'kategori kas ter-seed');
  ok(db.prepare('SELECT COUNT(*) c FROM topik_lapor').get().c >= 6, 'topik lapor ter-seed');
  ok(db.prepare('SELECT COUNT(*) c FROM alasan_hapus_pelanggan').get().c >= 3, 'alasan hapus pelanggan ter-seed');
  ok(db.prepare('SELECT COUNT(*) c FROM departemen').get().c >= 3, 'departemen ter-seed');
  ok(db.prepare('SELECT COUNT(*) c FROM jabatan').get().c >= 3, 'jabatan ter-seed');

  /* ---------------------------- 1) kategori kas: CRUD dari master data */
  console.log('\n== 1) Kategori Kas & Transaksi ==');
  let r = await c.req('/admin/master');
  ok(r.status === 200, 'halaman Master Data terbuka');
  ok(/Kategori Kas &amp; Transaksi|Kategori Kas & Transaksi/.test(teks(r.text)), 'tab Kategori Kas tampil');
  const daftarTab = ['Kategori Kas &amp; Transaksi', 'Topik Lapor Gangguan', 'Alasan Hapus Pelanggan', 'Departemen / Unit', 'Jabatan',
    'Tipe Mutasi Stok', 'Mutasi Stok (Transaksi)', 'Paket Layanan', 'Metode Pembayaran'];
  const hilang = daftarTab.filter(t => !new RegExp(t.replace(/[()/&;]/g, m => '\\' + m)).test(r.text));
  ok(!hilang.length, 'tab master lengkap (termasuk yang baru)', hilang.join(', '));
  ok(/ditambah \/ diubah \/ dihapus/.test(teks(r.text)) || /ditambah \/ diubah \/ dihapus/.test(r.text),
    'keterangan “bisa ditambah/diubah/dihapus” tampil');

  r = await c.req('/admin/master?tabel=kategori_keuangan');
  ok(r.status === 200 && /Operasional/.test(r.text), 'tab kategori kas memuat kategori bawaan');
  let tok = c.csrf(r.text);
  r = await c.post('/admin/master/kategori_keuangan', {
    _csrf: tok, kode: 'sewa', nama: 'Sewa Kantor', jenis: 'keluar', urutan: '20', aktif: '1', keterangan: 'uji'
  });
  ok(/Data tersimpan/.test(loc(r)), 'tambah kategori kas berhasil', loc(r).slice(0, 120));
  const sewa = db.prepare("SELECT * FROM kategori_keuangan WHERE kode='sewa'").get();
  ok(!!sewa && sewa.jenis === 'keluar' && sewa.nama === 'Sewa Kantor', 'kategori “Sewa Kantor” tersimpan',
    sewa && `${sewa.nama}/${sewa.jenis}`);

  r = await c.req('/admin/master?tabel=kategori_keuangan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/kategori_keuangan', {
    _csrf: tok, id: String(sewa.id), kode: 'sewa', nama: 'Sewa Kantor Cabang', jenis: 'keluar', urutan: '20', aktif: '1'
  });
  ok(/Data tersimpan/.test(loc(r)), 'edit kategori kas berhasil');
  ok(db.prepare('SELECT nama FROM kategori_keuangan WHERE id=?').get(sewa.id).nama === 'Sewa Kantor Cabang',
    'nama kategori berubah');

  r = await c.req('/admin/master?tabel=kategori_keuangan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/kategori_keuangan', { _csrf: tok, kode: 'sewa', nama: 'Sewa Lain', jenis: 'keluar', aktif: '1' });
  ok(/sudah digunakan/.test(loc(r)), 'kode kategori ganda ditolak', loc(r).slice(0, 140));

  console.log('\n== Kategori baru muncul di form Kas & Transaksi ==');
  r = await c.req('/admin/keuangan');
  ok(r.status === 200, 'halaman Kas & Transaksi terbuka');
  ok(/Sewa Kantor Cabang/.test(r.text), 'kategori baru jadi pilihan di form Catat transaksi');
  ok(/id="kartu-kategori-kas"/.test(r.text), 'kartu “Kategori Kas” tampil di halaman kas');
  ok(/Tambah kategori/.test(teks(r.text)), 'form cepat Tambah kategori ada');

  // tambah kategori LANGSUNG dari halaman kas
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/kategori_keuangan', {
    _csrf: tok, kode: 'listrik', nama: 'Listrik & Air', jenis: 'keluar', urutan: '21', aktif: '1'
  });
  ok(/Data tersimpan/.test(loc(r)), 'tambah kategori dari halaman Kas berhasil', loc(r).slice(0, 120));
  const listrik = db.prepare("SELECT * FROM kategori_keuangan WHERE kode='listrik'").get();
  ok(!!listrik, 'kategori “Listrik & Air” tersimpan dari halaman kas');

  console.log('\n== Catat transaksi memakai kategori dari master ==');
  r = await c.req('/admin/keuangan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/keuangan', {
    _csrf: tok, tanggal: '2026-04-01', jenis: 'keluar', kategori: 'Sewa Kantor Cabang', keterangan: 'Sewa April', nominal: '2500000'
  });
  ok(r.status === 302, 'transaksi kas tersimpan', String(r.status));
  const kas = db.prepare("SELECT * FROM keuangan WHERE keterangan='Sewa April'").get();
  ok(!!kas && kas.kategori === 'Sewa Kantor Cabang', 'transaksi memakai kategori master', kas && kas.kategori);

  r = await c.req('/admin/keuangan');
  tok = c.csrf(r.text);
  await c.post('/admin/keuangan', {
    _csrf: tok, tanggal: '2026-04-02', jenis: 'keluar', kategori: 'KATEGORI-PALSU', keterangan: 'Uji kategori palsu', nominal: '1000'
  });
  const palsu = db.prepare("SELECT * FROM keuangan WHERE keterangan='Uji kategori palsu'").get();
  ok(!!palsu && palsu.kategori !== 'KATEGORI-PALSU', 'kategori tak dikenal diganti kategori valid',
    palsu && palsu.kategori);

  console.log('\n== Kategori yang dipakai transaksi tidak bisa dihapus ==');
  r = await c.req('/admin/keuangan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/master/kategori_keuangan/${sewa.id}/hapus`, { _csrf: tok });
  ok(/masih dipakai 1 transaksi kas/.test(loc(r)), 'hapus kategori terpakai ditolak', loc(r).slice(0, 200));
  ok(!!db.prepare('SELECT id FROM kategori_keuangan WHERE id=?').get(sewa.id), 'kategori tetap ada');

  // kategori yang belum dipakai → boleh dihapus
  r = await c.req('/admin/master?tabel=kategori_keuangan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/master/kategori_keuangan/${listrik.id}/hapus`, { _csrf: tok });
  ok(/Data dihapus/.test(loc(r)), 'kategori tanpa transaksi bisa dihapus', loc(r).slice(0, 120));
  ok(!db.prepare('SELECT id FROM kategori_keuangan WHERE id=?').get(listrik.id), 'kategori benar-benar terhapus');

  /* --------------------------------------- 2) topik lapor gangguan */
  console.log('\n== 2) Topik Lapor Gangguan (form publik /lapor) ==');
  r = await c.req('/admin/master?tabel=topik_lapor');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/topik_lapor', {
    _csrf: tok, kode: 'perangkat', nama: 'Perangkat modem mati', urutan: '3', aktif: '1', keterangan: 'uji'
  });
  ok(/Data tersimpan/.test(loc(r)), 'tambah topik laporan berhasil', loc(r).slice(0, 120));

  r = await c.req('/lapor');
  ok(r.status === 200, 'form publik /lapor terbuka');
  ok(/Perangkat modem mati/.test(r.text), 'topik baru muncul di form laporan publik');
  ok(/Internet mati \/ tidak bisa konek/.test(r.text), 'topik bawaan tetap ada');

  // buat pelanggan + layanan supaya laporan bisa dikirim
  const now = new Date().toISOString();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, aktif, tanggal_daftar, created_at)
    VALUES ('MD-001','Pelanggan Master','081300000777',1,'2026-04-01',?)`).run(now).lastInsertRowid;
  db.prepare(`INSERT INTO layanan (kode, pelanggan_id, status, tarif, tanggal_aktif) VALUES ('md00001',?,'aktif',150000,'2026-04-01')`)
    .run(pel);
  r = await c.post('/lapor', {
    kode: 'md00001', nama: 'Pelanggan Master', kategori_lapor: 'perangkat',
    deskripsi: 'Modem mati total', telepon: '081300000777'
  });
  ok(r.status === 302, 'laporan gangguan terkirim', String(r.status));
  const tiket = db.prepare("SELECT * FROM tiket WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1").get(pel);
  ok(!!tiket && /Perangkat modem mati/.test(tiket.judul), 'judul tiket memakai nama topik dari master',
    tiket && tiket.judul);

  r = await c.req('/admin/master?tabel=topik_lapor');
  tok = c.csrf(r.text);
  const topik = db.prepare("SELECT * FROM topik_lapor WHERE kode='perangkat'").get();
  r = await c.post(`/admin/master/topik_lapor/${topik.id}/hapus`, { _csrf: tok });
  ok(/Data dihapus/.test(loc(r)), 'topik laporan bisa dihapus', loc(r).slice(0, 120));
  r = await c.req('/lapor');
  ok(!/Perangkat modem mati/.test(r.text), 'topik yang dihapus hilang dari form publik');

  /* ----------------------------------- 3) alasan hapus pelanggan */
  console.log('\n== 3) Alasan Hapus Pelanggan ==');
  r = await c.req('/admin/master?tabel=alasan_hapus_pelanggan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/alasan_hapus_pelanggan', { _csrf: tok, nama: 'Pindah ke kompetitor', urutan: '9', aktif: '1' });
  ok(/Data tersimpan/.test(loc(r)), 'tambah alasan hapus berhasil', loc(r).slice(0, 120));
  r = await c.req(`/admin/pelanggan/${pel}/hapus`);
  ok(r.status === 200, 'dialog hapus pelanggan terbuka');
  ok(/Pindah ke kompetitor/.test(r.text), 'alasan baru muncul di dialog hapus pelanggan');
  ok(/Pindah alamat/.test(r.text), 'alasan bawaan tetap ada');
  const alasan = db.prepare("SELECT * FROM alasan_hapus_pelanggan WHERE nama='Pindah ke kompetitor'").get();
  r = await c.req('/admin/master?tabel=alasan_hapus_pelanggan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/master/alasan_hapus_pelanggan/${alasan.id}/hapus`, { _csrf: tok });
  ok(/Data dihapus/.test(loc(r)), 'alasan hapus bisa dihapus');

  /* --------------------------------------- 4) departemen & jabatan */
  console.log('\n== 4) Departemen & Jabatan (form karyawan/pengguna) ==');
  r = await c.req('/admin/master?tabel=departemen');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/departemen', { _csrf: tok, nama: 'Gudang & Logistik', keterangan: 'uji' });
  ok(/Data tersimpan/.test(loc(r)), 'tambah departemen berhasil');
  r = await c.req('/admin/master?tabel=jabatan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/jabatan', { _csrf: tok, nama: 'Koordinator Lapangan', keterangan: 'uji' });
  ok(/Data tersimpan/.test(loc(r)), 'tambah jabatan berhasil');

  r = await c.req('/admin/karyawan/baru');
  ok(r.status === 200, 'form karyawan baru terbuka');
  ok(/dl-departemen/.test(r.text) && /Gudang &amp; Logistik|Gudang & Logistik/.test(r.text),
    'departemen master jadi pilihan di form karyawan');
  ok(/dl-jabatan/.test(r.text) && /Koordinator Lapangan/.test(r.text), 'jabatan master jadi pilihan di form karyawan');
  ok(/Master Data → Departemen/.test(teks(r.text)), 'hint form menunjuk ke Master Data');
  r = await c.req('/admin/pengguna/baru');
  ok(/dl-jabatan-user/.test(r.text) && /Koordinator Lapangan/.test(r.text), 'jabatan master jadi pilihan di form pengguna');

  const dep = db.prepare("SELECT * FROM departemen WHERE nama='Gudang & Logistik'").get();
  const jab = db.prepare("SELECT * FROM jabatan WHERE nama='Koordinator Lapangan'").get();
  r = await c.req('/admin/master?tabel=departemen');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/master/departemen/${dep.id}/hapus`, { _csrf: tok });
  ok(/Data dihapus/.test(loc(r)), 'departemen bisa dihapus');
  r = await c.req('/admin/master?tabel=jabatan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/master/jabatan/${jab.id}/hapus`, { _csrf: tok });
  ok(/Data dihapus/.test(loc(r)), 'jabatan bisa dihapus');

  console.log('\n== 5) Izin & audit ==');
  r = await c.post('/admin/master/kategori_keuangan', { kode: 'x', nama: 'X', jenis: 'masuk', aktif: '1' });
  ok(r.status === 403, 'tanpa CSRF ditolak', String(r.status));

  r = await c.req('/admin/pengguna/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Kasir Master', username: 'kasirmaster', password: 'kasir123456',
    role: 'kasir', email: '', telepon: '', jabatan: '', gaji_pokok: '0', aktif: '1'
  });
  const ck = client();
  await ck.post('/login', { username: 'kasirmaster', password: 'kasir123456' });
  r = await ck.req('/admin/master');
  ok(r.status === 403, 'role tanpa izin master ditolak', String(r.status));

  const log = db.prepare("SELECT * FROM log_aktivitas WHERE aksi='tambah master' AND entitas IN ('kategori_keuangan','topik_lapor','departemen','jabatan') ORDER BY id").all();
  ok(log.length >= 4, 'penambahan master tercatat di log aktivitas', String(log.length));

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

// Uji Master Data → **Mutasi Stok (Transaksi)**:
//  • Tipe mutasi MANUAL (master `tipe_mutasi`) punya CRUD penuh (tambah/edit/hapus)
//    dan tidak bisa dihapus selama masih dipakai transaksi.
//  • Buat transaksi stok berisi BANYAK item sekaligus → stok bertambah/berkurang
//    dan setiap baris tercatat di `stok_mutasi` (satu jalur dengan kartu stok).
//  • Edit transaksi → efek lama dibalik dulu, isi baru diterapkan (stok benar).
//  • Hapus transaksi → stok kembali seperti sebelum transaksi.
//  • Validasi: tanpa item, barang kosong, jumlah 0, tipe nonaktif, stok kurang.
//  • Halaman: tab, form header+item, daftar transaksi, jejak mutasi.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7922';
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
  /* Nilai array dikirim sebagai field berulang (seperti form dengan name="item_id"),
     bukan digabung koma — supaya server menerima array. */
  const post = (path, data) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(data || {})) {
      if (Array.isArray(v)) v.forEach(x => qs.append(k, String(x)));
      else qs.append(k, String(v));
    }
    return req(path, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: qs.toString()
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

  const stok = (kode) => Number(db.prepare('SELECT stok FROM inventaris_item WHERE kode=?').get(kode).stok);
  const itemId = (kode) => db.prepare('SELECT id FROM inventaris_item WHERE kode=?').get(kode).id;

  /* ------------------------------------------------------------ 1) tipe */
  console.log('\n== 1) Tipe mutasi MANUAL (master) ==');
  let r = await c.req('/admin/master?tabel=tipe_mutasi');
  ok(r.status === 200, 'tab Tipe Mutasi Stok terbuka', String(r.status));
  ok(/Tipe Mutasi Stok/.test(teks(r.text)), 'label tab tampil');
  ok(/Pembelian \/ Barang Masuk/.test(r.text), 'tipe bawaan (Pembelian) ter-seed');
  let tok = c.csrf(r.text);
  ok(/name="arah"/.test(r.text), 'form punya pilihan Arah stok (masuk/keluar)');

  r = await c.post('/admin/master/tipe_mutasi', {
    _csrf: tok, kode: 'hibah', nama: 'Hibah / Donasi', arah: 'masuk', aktif: '1', keterangan: 'uji'
  });
  ok(/Data tersimpan/.test(loc(r)), 'tambah tipe manual berhasil', loc(r).slice(0, 120));
  const tipeHibah = db.prepare("SELECT * FROM tipe_mutasi WHERE kode='hibah'").get();
  ok(!!tipeHibah && tipeHibah.arah === 'masuk', 'tipe “Hibah” tersimpan dengan arah masuk', tipeHibah && tipeHibah.arah);

  r = await c.post('/admin/master/tipe_mutasi', {
    _csrf: tok, id: String(tipeHibah.id), kode: 'hibah', nama: 'Hibah Barang', arah: 'masuk', aktif: '1', keterangan: 'diubah'
  });
  ok(/Data tersimpan/.test(loc(r)), 'edit tipe berhasil');
  ok(db.prepare('SELECT nama FROM tipe_mutasi WHERE id=?').get(tipeHibah.id).nama === 'Hibah Barang', 'nama tipe berubah');

  r = await c.post('/admin/master/tipe_mutasi', {
    _csrf: tok, kode: 'hibah', nama: 'Hibah Lain', arah: 'masuk', aktif: '1'
  });
  ok(/sudah digunakan/.test(loc(r)), 'kode tipe ganda ditolak', loc(r).slice(0, 160));

  // tipe lain untuk keluar + satu tipe yang nanti dihapus
  r = await c.req('/admin/master?tabel=tipe_mutasi');
  tok = c.csrf(r.text);
  await c.post('/admin/master/tipe_mutasi', { _csrf: tok, kode: 'peminjaman', nama: 'Peminjaman', arah: 'keluar', aktif: '1' });
  await c.post('/admin/master/tipe_mutasi', { _csrf: tok, kode: 'hapus-saja', nama: 'Tipe Untuk Dihapus', arah: 'masuk', aktif: '1' });
  const tipePinjam = db.prepare("SELECT * FROM tipe_mutasi WHERE kode='peminjaman'").get();
  const tipeHapus = db.prepare("SELECT * FROM tipe_mutasi WHERE kode='hapus-saja'").get();
  ok(!!tipePinjam && tipePinjam.arah === 'keluar', 'tipe “Peminjaman” (keluar) dibuat', tipePinjam && tipePinjam.arah);

  r = await c.req('/admin/master?tabel=tipe_mutasi');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/master/tipe_mutasi/${tipeHapus.id}/hapus`, { _csrf: tok });
  ok(/Data dihapus/.test(loc(r)), 'hapus tipe yang tidak dipakai berhasil', loc(r).slice(0, 120));
  ok(!db.prepare('SELECT id FROM tipe_mutasi WHERE id=?').get(tipeHapus.id), 'tipe benar-benar terhapus');

  /* ---------------------------------------------------- 2) halaman & form */
  console.log('\n== 2) Halaman Mutasi Stok (Transaksi) ==');
  r = await c.req('/admin/master/mutasi-stok');
  ok(r.status === 200, 'halaman transaksi stok terbuka', String(r.status));
  ok(/Mutasi Stok \(Transaksi\)/.test(teks(r.text)), 'tab “Mutasi Stok (Transaksi)” ada');
  ok(/Buat Transaksi Stok/.test(teks(r.text)), 'form “Buat Transaksi Stok” ada');
  ok(/Item transaksi/.test(teks(r.text)), 'blok “Item transaksi” ada');
  ok(/data-trx-tambah/.test(r.text), 'tombol tambah baris item ada');
  ok((r.text.match(/data-trx-item/g) || []).length >= 3, 'form menyiapkan beberapa baris item',
    String((r.text.match(/data-trx-item/g) || []).length));
  ok(/master-mutasi\.js/.test(r.text), 'skrip baris dinamis dimuat');
  ok(/Tipe mutasi/.test(teks(r.text)), 'pilihan Tipe mutasi ada di form');
  ok(/Tipe Mutasi Stok/.test(r.text), 'tautan ke master Tipe Mutasi ada');

  /* --------------------------------------------------- 3) buat transaksi */
  console.log('\n== 3) Buat transaksi stok (2 item, tipe masuk) ==');
  const a = db.prepare(`INSERT INTO inventaris_item (kode, nama, stok, hpp, created_at) VALUES ('TRX-A','Kabel Drop',10,2000,?)`)
    .run(new Date().toISOString()).lastInsertRowid;
  const b = db.prepare(`INSERT INTO inventaris_item (kode, nama, stok, hpp, created_at) VALUES ('TRX-B','Konektor SC',5,3000,?)`)
    .run(new Date().toISOString()).lastInsertRowid;
  ok(!!a && !!b, 'dua barang uji dibuat (Kabel Drop 10, Konektor SC 5)');

  r = await c.req('/admin/master/mutasi-stok');
  tok = c.csrf(r.text);
  const tipeBeli = db.prepare("SELECT * FROM tipe_mutasi WHERE kode='pembelian'").get();
  r = await c.post('/admin/master/mutasi-stok', {
    _csrf: tok, tanggal: '2026-02-01', tipe_id: String(tipeBeli.id), arah: '', gudang_id: '', ref: 'PO-001',
    petugas: 'Gudang', keterangan: 'Pembelian awal',
    item_id: [String(a), String(b)], jumlah: ['4', '6'], ket: ['roll', 'pcs']
  });
  ok(/disimpan/.test(loc(r)), 'transaksi tersimpan', loc(r).slice(0, 160));
  const trx = db.prepare('SELECT * FROM stok_transaksi ORDER BY id DESC LIMIT 1').get();
  ok(!!trx && /^TRX\/\d{4}\/\d{6}$/.test(trx.nomor), 'nomor transaksi otomatis (TRX/tahun/urut)', trx && trx.nomor);
  ok(trx.arah === 'masuk' && trx.tipe_nama === 'Pembelian / Barang Masuk', 'arah & nama tipe tersimpan',
    `${trx.arah} / ${trx.tipe_nama}`);
  ok(stok('TRX-A') === 14, 'stok Kabel Drop 10 → 14', String(stok('TRX-A')));
  ok(stok('TRX-B') === 11, 'stok Konektor SC 5 → 11', String(stok('TRX-B')));
  const baris = db.prepare('SELECT * FROM stok_transaksi_item WHERE transaksi_id=? ORDER BY id').all(trx.id);
  ok(baris.length === 2, 'item transaksi tersimpan 2 baris', String(baris.length));
  ok(baris[0].keterangan === 'roll' && Number(baris[0].jumlah) === 4, 'jumlah & keterangan baris tersimpan');
  const mutasi = db.prepare('SELECT * FROM stok_mutasi WHERE transaksi_id=? ORDER BY id').all(trx.id);
  ok(mutasi.length === 2, 'dua baris stok_mutasi tercatat (kartu stok ikut terisi)', String(mutasi.length));
  ok(mutasi.every(m => m.tipe === 'masuk' && m.ref === trx.nomor), 'stok_mutasi memakai tipe masuk + ref nomor transaksi');
  ok(/\[Pembelian \/ Barang Masuk\]/.test(mutasi[0].keterangan || ''), 'keterangan mutasi menyebut tipe', mutasi[0].keterangan);

  console.log('\n== Daftar transaksi menampilkan ringkasan item ==');
  r = await c.req('/admin/master/mutasi-stok');
  ok(new RegExp(trx.nomor.replace(/\//g, '\\/')).test(r.text), 'nomor transaksi tampil di daftar');
  ok(/PO-001/.test(r.text), 'referensi tampil');
  ok(/2<\/|>2</.test(r.text), 'jumlah baris item tampil', 'ok');

  /* ------------------------------------------------------- 4) edit transaksi */
  console.log('\n== 4) Edit transaksi (balik efek lama lalu terapkan baru) ==');
  r = await c.req(`/admin/master/mutasi-stok?edit=${trx.id}`);
  ok(r.status === 200 && new RegExp(`Edit ${trx.nomor}`).test(teks(r.text)), 'halaman edit transaksi tampil');
  ok(/Jejak Mutasi Transaksi/.test(teks(r.text)), 'jejak mutasi transaksi tampil saat edit');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/mutasi-stok', {
    _csrf: tok, id: String(trx.id), tanggal: '2026-02-02', tipe_id: String(tipePinjam.id), arah: '',
    ref: 'PINJAM-1', keterangan: 'Dipinjam teknisi',
    item_id: [String(a)], jumlah: ['3'], ket: ['dipakai proyek']
  });
  ok(/disimpan/.test(loc(r)), 'edit transaksi tersimpan', loc(r).slice(0, 160));
  /* efek lama (+4) dibalik dulu → 14 − 4 = 10, lalu keluar 3 → 7 */
  ok(stok('TRX-A') === 7, 'stok Kabel Drop: efek lama dibalik (14→10) lalu keluar 3 = 7', String(stok('TRX-A')));
  ok(stok('TRX-B') === 5, 'stok Konektor SC kembali ke 5 (baris lama dibalik)', String(stok('TRX-B')));
  const trx2 = db.prepare('SELECT * FROM stok_transaksi WHERE id=?').get(trx.id);
  ok(trx2.arah === 'keluar' && trx2.tipe_nama === 'Peminjaman', 'tipe & arah transaksi terbarui',
    `${trx2.arah} / ${trx2.tipe_nama}`);
  ok(trx2.nomor === trx.nomor, 'nomor transaksi tidak berubah saat edit');
  ok(db.prepare('SELECT COUNT(*) c FROM stok_transaksi_item WHERE transaksi_id=?').get(trx.id).c === 1,
    'baris item lama diganti (1 baris)');
  ok(db.prepare('SELECT COUNT(*) c FROM stok_mutasi WHERE transaksi_id=?').get(trx.id).c === 1,
    'stok_mutasi lama dihapus, hanya 1 baris baru');
  ok(!!trx2.updated_at, 'waktu update tercatat');

  /* ------------------------------------------------------- 5) validasi */
  console.log('\n== 5) Validasi ==');
  r = await c.req('/admin/master/mutasi-stok');
  tok = c.csrf(r.text);
  const tipeRusak = db.prepare("SELECT * FROM tipe_mutasi WHERE kode='rusak'").get();

  r = await c.post('/admin/master/mutasi-stok', { _csrf: tok, tanggal: '2026-02-03', tipe_id: String(tipeBeli.id) });
  ok(/minimal satu item/.test(loc(r)), 'tanpa item ditolak', loc(r).slice(0, 140));

  r = await c.post('/admin/master/mutasi-stok', {
    _csrf: tok, tanggal: '2026-02-03', tipe_id: String(tipeBeli.id), item_id: [''], jumlah: ['2']
  });
  ok(/barang belum dipilih/i.test(loc(r)), 'baris tanpa barang ditolak', loc(r).slice(0, 140));

  r = await c.post('/admin/master/mutasi-stok', {
    _csrf: tok, tanggal: '2026-02-03', tipe_id: String(tipeBeli.id), item_id: [String(a)], jumlah: ['0']
  });
  ok(/jumlah harus lebih dari 0/i.test(loc(r)), 'jumlah 0 ditolak', loc(r).slice(0, 140));

  r = await c.post('/admin/master/mutasi-stok', {
    _csrf: tok, tanggal: '2026-02-03', tipe_id: '', item_id: [String(a)], jumlah: ['1']
  });
  ok(/Tipe mutasi wajib dipilih/.test(loc(r)), 'tanpa tipe ditolak', loc(r).slice(0, 140));

  r = await c.post('/admin/master/mutasi-stok', {
    _csrf: tok, tanggal: '2026-02-03', tipe_id: String(tipeRusak.id), item_id: [String(a)], jumlah: ['999']
  });
  ok(/tidak cukup/.test(loc(r)), 'stok tidak cukup ditolak (tipe keluar)', loc(r).slice(0, 200));
  ok(stok('TRX-A') === 7, 'stok tidak berubah setelah penolakan', String(stok('TRX-A')));
  ok(db.prepare('SELECT COUNT(*) c FROM stok_transaksi').get().c === 1, 'transaksi gagal tidak tersimpan setengah jadi');

  // tipe nonaktif ditolak
  db.prepare("UPDATE tipe_mutasi SET aktif = 0 WHERE kode='retur'").run();
  const tipeRetur = db.prepare("SELECT * FROM tipe_mutasi WHERE kode='retur'").get();
  r = await c.post('/admin/master/mutasi-stok', {
    _csrf: tok, tanggal: '2026-02-03', tipe_id: String(tipeRetur.id), item_id: [String(a)], jumlah: ['1']
  });
  ok(/nonaktif/.test(loc(r)), 'tipe nonaktif ditolak', loc(r).slice(0, 160));
  db.prepare("UPDATE tipe_mutasi SET aktif = 1 WHERE kode='retur'").run();

  /* ----------------------- 6) tipe yang dipakai transaksi tidak bisa dihapus */
  console.log('\n== 6) Tipe yang dipakai transaksi tidak bisa dihapus ==');
  r = await c.req('/admin/master?tabel=tipe_mutasi');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/master/tipe_mutasi/${tipePinjam.id}/hapus`, { _csrf: tok });
  ok(/masih dipakai 1 transaksi stok/.test(loc(r)), 'hapus tipe yang dipakai ditolak', loc(r).slice(0, 200));
  ok(!!db.prepare('SELECT id FROM tipe_mutasi WHERE id=?').get(tipePinjam.id), 'tipe tetap ada');

  /* ------------------------------------------------- 7) hapus transaksi */
  console.log('\n== 7) Hapus transaksi mengembalikan stok ==');
  r = await c.req('/admin/master/mutasi-stok');
  ok(new RegExp(`/admin/master/mutasi-stok/${trx.id}/hapus`).test(r.text), 'tombol hapus transaksi ada');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/master/mutasi-stok/${trx.id}/hapus`, { _csrf: tok });
  ok(/dihapus/.test(loc(r)), 'transaksi dihapus', loc(r).slice(0, 160));
  ok(stok('TRX-A') === 10, 'stok Kabel Drop kembali ke stok sebelum transaksi (7 + 3 = 10)', String(stok('TRX-A')));
  ok(!db.prepare('SELECT id FROM stok_transaksi WHERE id=?').get(trx.id), 'header transaksi terhapus');
  ok(db.prepare('SELECT COUNT(*) c FROM stok_transaksi_item WHERE transaksi_id=?').get(trx.id).c === 0, 'item transaksi terhapus');
  ok(db.prepare('SELECT COUNT(*) c FROM stok_mutasi WHERE transaksi_id=?').get(trx.id).c === 0, 'stok_mutasi transaksi terhapus');
  ok(db.prepare('SELECT COUNT(*) c FROM stok_transaksi').get().c === 0, 'tidak ada transaksi tersisa');

  /* --------------------------------------------- 8) arah manual menimpa tipe */
  console.log('\n== 8) Arah manual bisa menimpa arah tipe ==');
  r = await c.req('/admin/master/mutasi-stok');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/mutasi-stok', {
    _csrf: tok, tanggal: '2026-02-04', tipe_id: String(tipeBeli.id), arah: 'keluar',
    item_id: [String(b)], jumlah: ['2'], ket: ['koreksi']
  });
  const trxArah = db.prepare('SELECT * FROM stok_transaksi ORDER BY id DESC LIMIT 1').get();
  ok(trxArah.arah === 'keluar', 'arah manual “keluar” dipakai walau tipe Pembelian (masuk)', trxArah.arah);
  ok(stok('TRX-B') === 3, 'stok Konektor SC 5 − 2 = 3 (stok sudah kembali setelah transaksi lama dihapus)', String(stok('TRX-B')));

  /* ------------------------------------------- 9) izin & catatan aktivitas */
  console.log('\n== 9) Izin & audit ==');
  r = await c.post('/admin/master/mutasi-stok', {
    tanggal: '2026-02-05', tipe_id: String(tipeBeli.id), item_id: [String(a)], jumlah: ['1']
  });
  ok(r.status === 403, 'POST tanpa CSRF ditolak', String(r.status));

  r = await c.req('/admin/pengguna/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Kasir Mutasi', username: 'kasirmutasi', password: 'kasir123456',
    role: 'kasir', email: '', telepon: '', jabatan: '', gaji_pokok: '0', aktif: '1'
  });
  const ck = client();
  await ck.post('/login', { username: 'kasirmutasi', password: 'kasir123456' });
  r = await ck.req('/admin/master/mutasi-stok');
  ok(r.status === 403, 'role tanpa izin master ditolak', String(r.status));

  const log = db.prepare("SELECT * FROM log_aktivitas WHERE aksi IN ('buat transaksi stok','ubah transaksi stok','hapus transaksi stok') ORDER BY id").all();
  ok(log.length >= 3, 'buat/ubah/hapus transaksi tercatat di log aktivitas', String(log.length));
  ok(log.some(l => /TRX\//.test(l.detail || '')), 'detail log memuat nomor transaksi');

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

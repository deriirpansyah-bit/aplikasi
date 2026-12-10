// Uji **export Laporan Fee** (per sales/mitra + setiap menu total fee per sales):
//  1) Export mengikuti FILTER (bulan/tahun/sales/status) — dulu tautan export
//     membuang filter `sales`, sehingga “export per sales” selalu berisi semua sales.
//  2) Klik angka “Lunas 3” pada satu sales → tab pelanggan menampilkan HANYA data
//     lunas sales itu, dan datanya bisa di-export (CSV berisi persis baris itu).
//  3) Tombol export tersedia di SEMUA tab (laporan, pelanggan, riwayat,
//     pembayaran, sinkron, statistik) + ikon export per baris sales.
//  4) Halaman Penjualan: Export Rekap & Export Detail Fee ikut filter sales.
//  5) CSV benar-benar terpisah per sales (tidak ada baris sales lain).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8122';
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
    return req(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: qs.toString() });
  };
  return { req, post, csrf };
}

const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
/** CSV → array baris (dipisah ';', BOM dibuang). */
const barisCsv = (t) => String(t).replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.split(';'));
const namaBerkas = (r) => (/filename="([^"]+)"/.exec(String(r.headers.get('content-disposition') || '')) || [])[1] || '';

const run = async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  /* -------------------------------------------------- setup: data billing */
  console.log('\n== Setup: 2 sales, 5 layanan (lunas/belum), fee diterapkan ==');
  const now = new Date().toISOString();
  const periode = '2026-05';
  const salesA = db.prepare("INSERT INTO sales (kode, nama, fee_tipe, fee_nilai, aktif, created_at) VALUES ('S-A','Sales Andi','persen',10,1,?)").run(now).lastInsertRowid;
  const salesB = db.prepare("INSERT INTO sales (kode, nama, fee_tipe, fee_nilai, aktif, created_at) VALUES ('S-B','Sales Budi','nominal',25000,1,?)").run(now).lastInsertRowid;
  const buatPelanggan = (kode, nama, salesId) => db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, sales_id, aktif, tanggal_daftar, created_at)
    VALUES (?,?,?,?,1,'2026-05-01',?)`).run(kode, nama, `0813${String(Math.floor(Math.random() * 90000000) + 10000000)}`, salesId, now).lastInsertRowid;
  const buatLayanan = (kode, pelId, tarif) => db.prepare(`INSERT INTO layanan (kode, pelanggan_id, status, tarif, tanggal_aktif, jatuh_tempo)
    VALUES (?,?,'aktif',?,'2026-05-01',10)`).run(kode, pelId, tarif).lastInsertRowid;
  const buatTagihan = (pelId, layananId, total, status, jatuh, paid) =>
    db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, paid_at, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      `INV/UJI/${layananId}`, pelId, layananId, periode, total, status === 'lunas' ? total : 0, status, jatuh,
      status === 'lunas' ? paid : null, now).lastInsertRowid;

  // Sales Andi: 3 lunas (2 tepat, 1 telat) + 1 belum lunas
  const pA1 = buatPelanggan('ANDI-01', 'Pelanggan Andi Satu', salesA);
  const lA1 = buatLayanan('andy00001', pA1, 200000);
  buatTagihan(pA1, lA1, 200000, 'lunas', '2026-05-10', '2026-05-09T03:00:00.000Z');
  const pA2 = buatPelanggan('ANDI-02', 'Pelanggan Andi Dua', salesA);
  const lA2 = buatLayanan('andy00002', pA2, 300000);
  buatTagihan(pA2, lA2, 300000, 'lunas', '2026-05-10', '2026-05-08T03:00:00.000Z');
  const pA3 = buatPelanggan('ANDI-03', 'Pelanggan Andi Tiga', salesA);
  const lA3 = buatLayanan('andy00003', pA3, 150000);
  buatTagihan(pA3, lA3, 150000, 'lunas', '2026-05-10', '2026-05-15T03:00:00.000Z');   // telat
  const pA4 = buatPelanggan('ANDI-04', 'Pelanggan Andi Empat', salesA);
  const lA4 = buatLayanan('andy00004', pA4, 250000);
  buatTagihan(pA4, lA4, 250000, 'belum', '2026-05-10', null);

  // Sales Budi: 1 lunas
  const pB1 = buatPelanggan('BUDI-01', 'Pelanggan Budi Satu', salesB);
  const lB1 = buatLayanan('budi00001', pB1, 500000);
  buatTagihan(pB1, lB1, 500000, 'lunas', '2026-05-10', '2026-05-09T03:00:00.000Z');

  let r = await c.req(`/admin/penjualan/fee?tab=laporan&bulan=5&tahun=2026`);
  ok(r.status === 200, 'halaman Laporan Fee terbuka', String(r.status));
  let tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/fee/terapkan', { _csrf: tok, bulan: '5', tahun: '2026', tab: 'laporan', sales: '' });
  ok(/diterapkan/.test(loc(r)), 'fee diterapkan ke invoice', loc(r).slice(0, 160));
  ok(db.prepare("SELECT COUNT(*) c FROM fee_sales WHERE periode=?").get(periode).c >= 4, 'baris fee_sales tersimpan');

  /* --------------------------------------------- 1) isi rekap per sales */
  r = await c.req(`/admin/penjualan/fee?tab=laporan&bulan=5&tahun=2026`);
  const h = r.text;
  ok(/Sales Andi/.test(h) && /Sales Budi/.test(h), 'rekap menampilkan dua sales');
  const kunciA = `s${salesA}`;
  const kunciB = `s${salesB}`;
  ok(new RegExp(`data-sales="${kunciA}"`).test(h), 'baris sales Andi punya penanda data-sales');
  ok(/data-n="lunas"[^>]*>3</.test(h) || />3<\/a>/.test(h), 'angka lunas sales Andi = 3', 'cek manual');

  /* ------------------- 2) export mengikuti filter sales (bug lama: filter hilang) */
  console.log('\n== 1) Export mengikuti filter sales ==');
  const tautanExportAll = (h.match(/href="([^"]*export=1)"/g) || []).map(x => x.replace(/href="|"/g, ''));
  ok(tautanExportAll.length >= 1, 'ada tautan export di toolbar', String(tautanExportAll.length));
  r = await c.req(`/admin/penjualan/fee?tab=laporan&bulan=5&tahun=2026&sales=${kunciA}`);
  ok(new RegExp(`sales=${kunciA}&export=1|sales=${kunciA}&amp;export=1`).test(r.text),
    'tautan export membawa filter sales (perbaikan)');
  r = await c.req(`/admin/penjualan/fee?tab=laporan&bulan=5&tahun=2026&sales=${kunciA}&export=1`);
  ok(r.status === 200 && /text\/csv/.test(String(r.headers.get('content-type'))), 'export rekap per sales = CSV', String(r.status));
  let csv = barisCsv(r.text);
  ok(/laporan-fee-2026-05-sales-andi\.csv/.test(namaBerkas(r)), 'nama berkas memuat sales', namaBerkas(r));
  ok(csv[0].includes('Sales / Mitra') && csv[0].includes('Total Fee'), 'header CSV berisi kolom fee',
    csv[0].slice(0, 5).join('|'));
  const isiRekap = r.text;
  ok(/Sales Andi/.test(isiRekap), 'CSV berisi sales Andi');
  ok(!/Sales Budi/.test(isiRekap), 'CSV TIDAK berisi sales lain (filter diterapkan)');
  ok(csv.some(b => b[0] === 'TOTAL'), 'CSV punya baris TOTAL');
  const totalBaris = csv.find(b => b[0] === 'TOTAL');
  ok(totalBaris && Number(totalBaris[3]) === 4, 'TOTAL total layanan sales Andi = 4', totalBaris && totalBaris[3]);
  ok(totalBaris && Number(totalBaris[4]) === 3, 'TOTAL lunas sales Andi = 3', totalBaris && totalBaris[4]);

  /* ------------ 3) klik angka “lunas 3” → hanya data lunas sales itu + export */
  console.log('\n== 2) Klik angka “Lunas 3” → data lunas sales itu bisa di-export ==');
  r = await c.req(`/admin/penjualan/fee?tab=pelanggan&bulan=5&tahun=2026&sales=${kunciA}&status=lunas`);
  ok(r.status === 200, 'halaman drill-down terbuka', String(r.status));
  const hd = r.text;
  ok(/Menampilkan/.test(teks(hd)) && /lunas/.test(teks(hd)), 'keterangan “menampilkan lunas” ada');
  ok(/Pelanggan Andi Satu/.test(hd) && /Pelanggan Andi Dua/.test(hd) && /Pelanggan Andi Tiga/.test(hd),
    'tiga pelanggan lunas sales Andi tampil');
  ok(!/Pelanggan Andi Empat/.test(hd), 'pelanggan BELUM lunas tidak ikut tampil');
  ok(!/Pelanggan Budi Satu/.test(hd), 'pelanggan sales lain tidak ikut tampil');
  ok(/Export lunas/.test(teks(hd)), 'tombol “Export lunas” ada');
  ok(/Export semua status/.test(teks(hd)), 'tombol “Export semua status” ada');
  ok(new RegExp(`sales=${kunciA}&amp;status=lunas&amp;export=1|sales=${kunciA}&status=lunas&export=1`).test(hd),
    'tautan export membawa sales + status lunas');
  ok(/Export belum lunas/.test(teks(hd)) && /Export telat bayar/.test(teks(hd)), 'tombol export per status lain juga ada');

  r = await c.req(`/admin/penjualan/fee?tab=pelanggan&bulan=5&tahun=2026&sales=${kunciA}&status=lunas&export=1`);
  ok(r.status === 200, 'export data lunas sales itu = 200', String(r.status));
  ok(/fee-sales-andi-lunas-2026-05-sales-andi\.csv/.test(namaBerkas(r)), 'nama berkas: sales + status',
    namaBerkas(r));
  csv = barisCsv(r.text);
  const dataCsv = csv.slice(1).filter(b => b[0] && b[0] !== 'TOTAL');
  ok(dataCsv.length === 3, 'CSV berisi tepat 3 baris lunas', String(dataCsv.length));
  ok(dataCsv.every(b => b[11] && Number(b[11]) > 0), 'setiap baris punya nilai fee', dataCsv.map(b => b[11]).join(','));
  ok(!/Pelanggan Andi Empat/.test(r.text) && !/Pelanggan Budi Satu/.test(r.text),
    'CSV tidak berisi baris belum lunas / sales lain');
  ok(csv[0].includes('Ketepatan') && csv[0].includes('Fee'), 'header CSV detail lengkap', csv[0].join('|'));
  const totalCsv = csv.find(b => b[0] === 'TOTAL');
  ok(totalCsv && /3 layanan/.test(totalCsv[1]), 'baris TOTAL menyebut jumlah layanan', totalCsv && totalCsv[1]);

  console.log('\n== Export “semua status” & status lain per sales ==');
  r = await c.req(`/admin/penjualan/fee?tab=pelanggan&bulan=5&tahun=2026&sales=${kunciA}&status=semua&export=1`);
  csv = barisCsv(r.text);
  ok(csv.slice(1).filter(b => b[0] && b[0] !== 'TOTAL').length === 4, 'semua status sales Andi = 4 baris',
    String(csv.slice(1).filter(b => b[0] && b[0] !== 'TOTAL').length));
  r = await c.req(`/admin/penjualan/fee?tab=pelanggan&bulan=5&tahun=2026&sales=${kunciA}&status=telat&export=1`);
  csv = barisCsv(r.text);
  const telat = csv.slice(1).filter(b => b[0] && b[0] !== 'TOTAL');
  ok(telat.length === 1 && /Pelanggan Andi Tiga/.test(telat[0][0] !== undefined ? telat[0].join(' ') : ''),
    'export status telat hanya 1 baris (Andi Tiga)', String(telat.length));
  r = await c.req(`/admin/penjualan/fee?tab=pelanggan&bulan=5&tahun=2026&sales=${kunciB}&status=semua&export=1`);
  ok(/Sales Budi|Pelanggan Budi Satu/.test(r.text) && !/Pelanggan Andi/.test(r.text),
    'export sales Budi hanya berisi data Budi');

  /* ---------------------------- 4) export per baris sales (ikon di tabel) */
  console.log('\n== 3) Ikon export di setiap baris sales ==');
  r = await c.req(`/admin/penjualan/fee?tab=laporan&bulan=5&tahun=2026`);
  ok(new RegExp(`title="Export data Sales Andi`).test(r.text), 'baris sales Andi punya ikon export');
  ok(new RegExp(`tab=pelanggan&bulan=5&tahun=2026&sales=${kunciA}&status=semua&export=1`).test(r.text),
    'ikon export menuju data sales Andi');

  /* --------------------------------- 5) export di SEMUA tab laporan fee */
  console.log('\n== 4) Export di semua tab ==');
  const tabUji = [
    ['laporan', 'laporan-fee-'],
    ['pelanggan', 'fee-'],
    ['riwayat', 'riwayat-fee-'],
    ['pembayaran', 'pembayaran-fee-'],
    ['sinkron', 'belum-sinkron-fee-'],
    ['statistik', 'statistik-fee-']
  ];
  for (const [tab, awalan] of tabUji) {
    r = await c.req(`/admin/penjualan/fee?tab=${tab}&bulan=5&tahun=2026&export=1`);
    ok(r.status === 200 && /text\/csv/.test(String(r.headers.get('content-type'))), `tab ${tab}: export CSV 200`, String(r.status));
    ok(namaBerkas(r).startsWith(awalan), `tab ${tab}: nama berkas ${awalan}…`, namaBerkas(r));
    ok(barisCsv(r.text).length >= 1 && barisCsv(r.text)[0].length >= 3, `tab ${tab}: CSV punya header`);
  }
  r = await c.req(`/admin/penjualan/fee?tab=pembayaran&bulan=5&tahun=2026&sales=${kunciA}&export=1`);
  ok(!/Sales Budi/.test(r.text), 'export pembayaran per sales tidak memuat sales lain');
  r = await c.req(`/admin/penjualan/fee?tab=statistik&bulan=5&tahun=2026&export=1`);
  ok(/Bulanan 2026/.test(r.text) && /Tahunan/.test(r.text), 'export statistik memuat bagian bulanan & tahunan');

  console.log('\n== Tautan export di toolbar membawa filter ==');
  r = await c.req(`/admin/penjualan/fee?tab=riwayat&bulan=5&tahun=2026&sales=${kunciB}&status=semua`);
  ok(new RegExp(`sales=${kunciB}.*export=1|export=1.*sales=${kunciB}`).test(r.text.replace(/&amp;/g, '&')),
    'toolbar export pada tab riwayat membawa sales');

  /* ------------------------------ 6) halaman Penjualan: rekap & detail */
  console.log('\n== 5) Halaman Penjualan: Export Rekap & Export Detail Fee ==');
  r = await c.req(`/admin/penjualan?bulan=5&tahun=2026`);
  ok(/Export Rekap/.test(teks(r.text)) && /Export Detail Fee/.test(teks(r.text)), 'dua tombol export tersedia');
  r = await c.req(`/admin/penjualan?bulan=5&tahun=2026&sales=${kunciA}`);
  ok(new RegExp(`sales=${kunciA}(&amp;|&)export=1`).test(r.text), 'Export Rekap membawa filter sales');
  ok(new RegExp(`sales=${kunciA}(&amp;|&)export=detail`).test(r.text), 'Export Detail Fee membawa filter sales');
  r = await c.req(`/admin/penjualan?bulan=5&tahun=2026&sales=${kunciA}&export=1`);
  ok(/penjualan-2026-05-sales-andi\.csv/.test(namaBerkas(r)), 'nama berkas rekap per sales', namaBerkas(r));
  ok(/Sales Andi/.test(r.text) && !/Sales Budi/.test(r.text), 'rekap per sales tidak memuat sales lain');
  r = await c.req(`/admin/penjualan?bulan=5&tahun=2026&sales=${kunciA}&export=detail`);
  ok(/detail-fee-2026-05-sales-andi\.csv/.test(namaBerkas(r)), 'nama berkas detail per sales', namaBerkas(r));
  csv = barisCsv(r.text);
  ok(csv[0].includes('Invoice') && csv[0].includes('Fee'), 'header CSV detail fee');
  ok(csv.some(b => b[0] === 'TOTAL'), 'CSV detail fee punya TOTAL');
  ok(!/Pelanggan Budi Satu/.test(r.text), 'detail fee per sales tidak memuat pelanggan sales lain');

  /* --------------------------------------------------- 7) izin & 404 */
  console.log('\n== 6) Izin ==');
  r = await c.req('/admin/pengguna/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Teknisi Fee Export', username: 'teknisfeeexp', password: 'teknisi123456',
    role: 'teknisi', email: '', telepon: '', jabatan: '', gaji_pokok: '0', aktif: '1'
  });
  const ck = client();
  await ck.post('/login', { username: 'teknisfeeexp', password: 'teknisi123456' });
  r = await ck.req('/admin/penjualan/fee?tab=laporan&export=1');
  ok(r.status === 403, 'role tanpa izin penjualan (teknisi) ditolak', String(r.status));

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

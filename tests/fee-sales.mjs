// Uji Laporan Fee & Penjualan (integrasi data billing) + kode pelanggan = no. layanan.
//  - 6 tab Laporan Fee sesuai referensi (Laporan/Setting/Data Pelanggan/Belum Sinkron/
//    Statistik/Riwayat) + filter Bulan(nama)+Tahun + Export
//  - kartu "Terapkan Fee ke Invoice" (Bulan, Tahun, Sales opsional) idempoten
//  - tabel: Sales, Total Layanan, Lunas, Belum Lunas, Tepat Waktu, Telat Bayar,
//    Tidak Ada Tagihan, Total Fee
//  - halaman Penjualan menampilkan angka yang sama + detail invoice
//  - kode pelanggan memakai nomor layanan (bukan PLG/2026/000001)
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5801';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');
const fee = require('../src/lib/fee');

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
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

/** Angka pada sel tabel (format Indonesia "Rp 1.234.000" / "1.234"). */
const angka = (s) => Number(String(s).replace(/[^\d-]/g, '')) || 0;

/** Ambil baris tabel rekap memakai atribut data-n / data-sales yang dirender server. */
function barisRekap(html) {
  const out = [];
  for (const tr of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const blok = tr[1];
    const kunci = (/data-sales="([^"]*)"/.exec(blok) || [])[1];
    if (!kunci) continue;
    const ambil = (nama) => {
      const m = new RegExp(`data-n="${nama}"[^>]*>([^<]*)<`).exec(blok);
      return m ? angka(m[1]) : null;
    };
    out.push({
      kunci,
      sales: teks(blok).trim().split(/\s{2,}/)[0],
      tipe: (/data-tipe="([^"]*)"/.exec(blok) || [])[1] || '',
      n: {
        total_layanan: ambil('total_layanan'), lunas: ambil('lunas'), belum_lunas: ambil('belum_lunas'),
        tepat_waktu: ambil('tepat_waktu'), telat_bayar: ambil('telat_bayar'),
        tidak_ada_tagihan: ambil('tidak_ada_tagihan'), total_fee: ambil('total_fee')
      }
    });
  }
  return out;
}

const run = async () => {
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const tahun = new Date().getFullYear();
  const bulan = new Date().getMonth() + 1;
  const periode = `${tahun}-${String(bulan).padStart(2, '0')}`;

  console.log('\n== Setup: sales (menu Data Sales), mitra, pelanggan, layanan, invoice ==');
  // 1) input data sales lewat menu Data Sales
  let r = await c.req('/admin/penjualan/sales');
  ok(r.status === 200 && /Input Data Sales/.test(r.text), 'menu Data Sales terbuka dengan form input');
  let tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/sales', {
    _csrf: tok, kode: 'SL-ANDI', nama: 'Andi Sales', telepon: '081200000011', email: 'andi@contoh.id',
    alamat: 'Jl Sales 1', fee_tipe: 'persen', fee_nilai: '10', aktif: '1', catatan: 'sales lapangan'
  });
  ok(r.status === 302 && /Sales Andi Sales ditambahkan/.test(loc(r)), 'data sales tersimpan dari menu Data Sales', loc(r).slice(0, 140));
  r = await c.req('/admin/penjualan/sales');
  ok(/Andi Sales/.test(r.text) && /10%/.test(r.text), 'sales tampil di daftar dengan fee 10%');

  // 2) area + mitra
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];
  r = await c.req('/admin/penjualan/mitra');
  tok = c.csrf(r.text);
  await c.post('/admin/penjualan/mitra', { _csrf: tok, nama: 'Mitra Fee', telepon: '0812', fee_tipe: 'persen', fee_nilai: '10', aktif: '1' });
  ok(r.status === 200, 'halaman mitra terbuka');

  // 3) setting fee sales (10%) melalui halaman Setting Fee
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  r = await c.req('/admin/penjualan/fee?tab=setting');
  ok(r.status === 200 && /Mode Perhitungan Fee/.test(r.text), 'tab Setting Fee terbuka');
  const salesRow = db.prepare("SELECT * FROM sales WHERE nama='Andi Sales'").get();
  ok(!!salesRow, 'baris sales terbentuk di tabel sales');
  ok(new RegExp(`name="nilai_${salesRow.id}"`).test(r.text), 'baris fee sales tampil di Setting Fee');
  tok = c.csrf(r.text);
  const salesId = String(salesRow.id);
  r = await c.post('/admin/penjualan/fee/sales', { _csrf: tok, [`tipe_${salesId}`]: 'persen', [`nilai_${salesId}`]: '10' });
  ok(/Fee per sales disimpan/.test(loc(r)), 'fee sales 10% disimpan', loc(r).slice(0, 120));
  const salesSetelah = db.prepare('SELECT * FROM sales WHERE id=?').get(salesRow.id);
  ok(salesSetelah && Number(salesSetelah.fee_nilai) === 10, 'fee sales tersimpan di tabel sales', JSON.stringify(salesSetelah && { t: salesSetelah.fee_tipe, n: salesSetelah.fee_nilai }));
  const mitraId = db.prepare("SELECT id FROM mitra WHERE nama='Mitra Fee'").get().id;

  console.log('\n== Kode pelanggan memakai nomor layanan ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  ok(/name="sales_id"/.test(r.text), 'form pelanggan punya pilihan Sales');
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Sales', telepon: '081200000021', alamat: 'Jl Sales 1', area_id: areaId,
    tanggal_daftar: `${periode}-01`, aktif: '1', paket_id: '1', tarif: '200000', jatuh_tempo: '10',
    kode_unik_aktif: '0', sales_id: String(salesRow.id), mt_action: ''
  });
  ok(r.status === 302 && /ok=/.test(loc(r)), 'pelanggan sales tersimpan', loc(r).slice(0, 160));
  const pelSales = (/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1];
  const cek = db.prepare(`SELECT p.id, p.kode, p.sales_id, l.kode AS layanan_kode FROM pelanggan p
    LEFT JOIN layanan l ON l.pelanggan_id = p.id WHERE p.id = ?`).get(Number(pelSales));
  ok(!!cek && !/^PLG/.test(String(cek.kode)), 'kode pelanggan bukan format PLG lagi', String(cek && cek.kode));
  ok(cek && cek.kode === cek.layanan_kode, 'kode pelanggan = no. layanan', JSON.stringify(cek));
  ok(new RegExp(cek.layanan_kode).test(loc(r)), 'pesan sukses menyebut no. layanan sebagai kode pelanggan', loc(r).slice(-160));

  // migrasi data lama berformat PLG/…
  db.prepare(`INSERT INTO pelanggan (kode, nama, tanggal_daftar, aktif) VALUES ('PLG/2026/000099','Pelanggan Lama PLG','2026-01-01',1)`).run();
  const lamaId = db.prepare("SELECT id FROM pelanggan WHERE kode='PLG/2026/000099'").get().id;
  db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES ('bnj00042', ?, 1, 150000, '2026-01-01', 10, 'aktif')`).run(lamaId);
  require('../src/db').samakanKodePelanggan();
  const lamaSetelah = db.prepare('SELECT kode FROM pelanggan WHERE id=?').get(lamaId);
  ok(lamaSetelah.kode === 'bnj00042', 'data lama PLG/… dimigrasikan ke no. layanan', String(lamaSetelah.kode));

  // pelanggan lama TANPA layanan juga tidak boleh tetap berformat PLG/…
  db.prepare(`INSERT INTO pelanggan (kode, nama, tanggal_daftar, aktif) VALUES ('PLG/2026/000098','Tanpa Layanan Lama','2026-01-01',1)`).run();
  const tanpaId = db.prepare("SELECT id FROM pelanggan WHERE kode='PLG/2026/000098'").get().id;
  require('../src/db').samakanKodePelanggan();
  const tanpaSetelah = db.prepare('SELECT kode FROM pelanggan WHERE id=?').get(tanpaId);
  ok(/^[a-z]{3}\d{5}$/.test(String(tanpaSetelah.kode)), 'pelanggan tanpa layanan mendapat nomor bergaya no. layanan', String(tanpaSetelah.kode));

  // bersihkan pelanggan migrasi agar tidak mengganggu hitungan
  db.prepare('DELETE FROM layanan WHERE pelanggan_id=?').run(lamaId);
  db.prepare('DELETE FROM pelanggan WHERE id=?').run(lamaId);
  db.prepare('DELETE FROM pelanggan WHERE id=?').run(tanpaId);

  console.log('\n== Siapkan layanan & invoice (lunas tepat waktu / telat / belum / tanpa tagihan) ==');
  // pelanggan sales: 4 layanan
  const layananIds = [];
  const buatLayanan = (pelangganId, kode, tarif) => {
    const info = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, area_id, tarif, tanggal_aktif, jatuh_tempo, status)
      VALUES (?,?,1,?,?,?,10,'aktif')`).run(kode, pelangganId, Number(areaId) || null, tarif, `${periode}-01`);
    return info.lastInsertRowid;
  };
  const lay1 = cek && db.prepare('SELECT id FROM layanan WHERE pelanggan_id=?').get(Number(pelSales));
  layananIds.push(lay1.id);
  layananIds.push(buatLayanan(Number(pelSales), 'ckn00090', 200000));
  layananIds.push(buatLayanan(Number(pelSales), 'ckn00091', 200000));
  layananIds.push(buatLayanan(Number(pelSales), 'ckn00092', 200000)); // tanpa tagihan

  // pelanggan mitra: 2 layanan, salah satunya punya invoice lunas
  const infoMitra = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, mitra_id)
    VALUES ('ckn00093','Pelanggan Mitra','081200000031',?,1,?)`).run(`${periode}-01`, mitraId);
  const pelMitra = infoMitra.lastInsertRowid;
  const layM1 = buatLayanan(pelMitra, 'ckn00093', 150000);
  buatLayanan(pelMitra, 'ckn00094', 150000);

  const insertTagihan = (layananId, pelangganId, nomor, total, status, jatuhTempo, paidAt, dibayar) => {
    const info = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon,
      denda, total, dibayar, jatuh_tempo, status, paid_at, created_at)
      VALUES (?,?,?,?,?,0,0,0,0,?,?,?,?,?,?)`).run(nomor, pelangganId, layananId, periode, total, total,
      dibayar == null ? (status === 'lunas' ? total : 0) : dibayar, jatuhTempo, status, paidAt, new Date().toISOString());
    return info.lastInsertRowid;
  };
  // 1 lunas tepat waktu, 1 lunas telat, 1 belum lunas untuk sales
  insertTagihan(layananIds[0], Number(pelSales), 'INV-FEE-1', 200000, 'lunas', `${periode}-10`, `${periode}-05T10:00:00.000Z`);
  insertTagihan(layananIds[1], Number(pelSales), 'INV-FEE-2', 200000, 'lunas', `${periode}-10`, `${periode}-20T10:00:00.000Z`);
  insertTagihan(layananIds[2], Number(pelSales), 'INV-FEE-3', 200000, 'belum', `${periode}-10`, null);
  // mitra: 1 lunas
  insertTagihan(layM1, pelMitra, 'INV-FEE-4', 150000, 'lunas', `${periode}-10`, `${periode}-03T10:00:00.000Z`);
  ok(true, '4 invoice + 6 layanan disiapkan');

  console.log('\n== Halaman Laporan Fee (tab & kolom sesuai gambar) ==');
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  ok(r.status === 200, 'halaman Laporan Fee terbuka');
  for (const tab of ['Laporan Fee', 'Setting Fee', 'Data Pelanggan / Layanan', 'Belum Sinkron', 'Statistik Bulanan / Tahunan', 'Riwayat Fee']) {
    ok(r.text.includes(tab), `tab "${tab}" ada`);
  }
  ok(/name="bulan"/.test(r.text) && /November|Januari/.test(r.text), 'filter Bulan memakai nama bulan');
  ok(/name="tahun"/.test(r.text), 'filter Tahun ada');
  ok(/>Tampil</.test(r.text), 'tombol Tampil ada');
  ok(/Terapkan Fee ke Invoice/.test(r.text), 'kartu Terapkan Fee ke Invoice ada');
  ok(/Terapkan Ulang Yang Fee/.test(r.text), 'tombol Terapkan Ulang Yang Fee ada');
  ok(/Sales \(opsional\)/.test(r.text), 'field Sales (opsional) ada');
  for (const kol of ['Sales', 'Total Layanan', 'Lunas', 'Belum Lunas', 'Tepat Waktu', 'Telat Bayar', 'Tidak Ada Tagihan', 'Total Fee']) {
    ok(r.text.includes(kol), `kolom "${kol}" ada`);
  }
  ok(/name="sales"/.test(r.text), 'filter sales tersedia');

  console.log('\n== Terapkan fee ke invoice ==');
  const sebelum = barisRekap(r.text).find(b => /Andi Sales/.test(b.sales));
  ok(sebelum && sebelum.n.total_layanan === 4, 'sebelum terapkan: total layanan sales = 4', JSON.stringify(sebelum && sebelum.n));
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/fee/terapkan', { _csrf: tok, bulan: String(bulan), tahun: String(tahun), sales: '' });
  ok(r.status === 302 && /Fee .* diterapkan/.test(loc(r)), 'terapkan fee berjalan', loc(r).slice(0, 200));
  ok(/3 baris baru/.test(loc(r)), 'dua invoice sales + satu invoice mitra mendapat fee', loc(r).slice(0, 200));

  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  let baris = barisRekap(r.text);
  const andi = baris.find(b => /Andi Sales/.test(b.sales));
  ok(!!andi, 'baris Andi Sales tampil', JSON.stringify(baris.map(b => b.sales)));
  ok(andi.tipe === 'Sales', 'sub-label Sales', andi.tipe);
  // angka: [total layanan, lunas, belum lunas, tepat waktu, telat bayar, tidak ada tagihan, total fee]
  ok(andi.n.total_layanan === 4, 'Total Layanan = 4', JSON.stringify(andi.n));
  ok(andi.n.lunas === 2, 'Lunas = 2', JSON.stringify(andi.n));
  ok(andi.n.belum_lunas === 1, 'Belum Lunas = 1', JSON.stringify(andi.n));
  ok(andi.n.tepat_waktu === 1, 'Tepat Waktu = 1', JSON.stringify(andi.n));
  ok(andi.n.telat_bayar === 1, 'Telat Bayar = 1', JSON.stringify(andi.n));
  ok(andi.n.tidak_ada_tagihan === 1, 'Tidak Ada Tagihan = 1', JSON.stringify(andi.n));
  ok(andi.n.total_fee === 40000, 'Total Fee = 10% x 2 invoice lunas = 40.000', JSON.stringify(andi.n));
  ok(andi.n.total_layanan === andi.n.lunas + andi.n.belum_lunas + andi.n.tidak_ada_tagihan, 'Total Layanan = Lunas + Belum Lunas + Tanpa Tagihan');

  const mitra = baris.find(b => /Mitra Fee/.test(b.sales));
  ok(mitra && mitra.tipe === 'Mitra', 'sales bertipe Mitra tampil', JSON.stringify(mitra));
  ok(mitra && mitra.n.total_fee === 15000, 'fee mitra 10% x 150.000 = 15.000', JSON.stringify(mitra && mitra.n));

  // idempoten
  const dbCek = new Database(DATA_DIR + '/billingnet.sqlite');
  const jmlSebelum = dbCek.prepare('SELECT COUNT(*) AS c FROM fee_sales').get().c;
  dbCek.close();
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/fee/terapkan', { _csrf: tok, bulan: String(bulan), tahun: String(tahun), sales: '' });
  const dbCek2 = new Database(DATA_DIR + '/billingnet.sqlite');
  const jmlSesudah = dbCek2.prepare('SELECT COUNT(*) AS c FROM fee_sales').get().c;
  ok(jmlSebelum === jmlSesudah, 'terapkan ulang tidak menggandakan baris fee', `${jmlSebelum} → ${jmlSesudah}`);
  ok(/diperbarui/.test(loc(r)), 'pesan menyebut baris diperbarui', loc(r).slice(0, 160));
  dbCek2.close();

  console.log('\n== Filter sales & export ==');
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}&sales=s${salesRow.id}`);
  baris = barisRekap(r.text);
  ok(baris.length === 1 && /Andi Sales/.test(baris[0].sales), 'filter sales hanya menampilkan sales terpilih', JSON.stringify(baris.map(b => b.sales)));
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}&export=1`);
  ok(r.status === 200 && /Total Fee/.test(r.text.split('\n')[0]), 'export CSV Laporan Fee');
  ok(/Andi Sales/.test(r.text) && /40000/.test(r.text), 'CSV memuat angka fee sales', r.text.split('\n').slice(0, 3).join(' | ').slice(0, 160));

  console.log('\n== Tab Data Pelanggan / Layanan, Belum Sinkron, Statistik, Riwayat ==');
  r = await c.req(`/admin/penjualan/fee?tab=pelanggan&bulan=${bulan}&tahun=${tahun}`);
  ok(/Data Pelanggan \/ Layanan/.test(r.text) && /ckn00090/.test(r.text), 'tab data pelanggan memuat no. layanan');
  ok(/tepat waktu/.test(r.text) && /telat bayar/.test(r.text), 'ketepatan bayar tampil per layanan');

  // buat invoice lunas baru tanpa fee untuk menguji tab Belum Sinkron
  const dbAdd = new Database(DATA_DIR + '/billingnet.sqlite');
  const layBaru = dbAdd.prepare('SELECT id FROM layanan WHERE pelanggan_id=? LIMIT 1').get(Number(pelSales));
  dbAdd.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, dibayar, jatuh_tempo, status, paid_at, created_at)
    VALUES ('INV-FEE-9', ?, ?, '2020-05', 100000, 100000, 100000, '2020-05-10', 'lunas', '2020-05-02T00:00:00.000Z', ?)`)
    .run(Number(pelSales), layBaru.id, new Date().toISOString());
  dbAdd.close();
  r = await c.req(`/admin/penjualan/fee?tab=sinkron&bulan=5&tahun=2020`);
  ok(/Belum Sinkron Fee/.test(r.text) && /INV-FEE-9/.test(r.text), 'tab Belum Sinkron menampilkan invoice lunas tanpa fee');

  r = await c.req(`/admin/penjualan/fee?tab=statistik&bulan=${bulan}&tahun=${tahun}`);
  ok(/Statistik Bulanan/.test(r.text) && /Statistik Tahunan/.test(r.text), 'tab statistik bulanan & tahunan');
  r = await c.req(`/admin/penjualan/fee?tab=riwayat&bulan=${bulan}&tahun=${tahun}`);
  ok(/Riwayat Fee/.test(r.text) && /INV-FEE-1/.test(r.text) && /40\.000|15\.000/.test(r.text), 'tab riwayat fee memuat invoice & nominal');
  r = await c.req(`/admin/penjualan/fee?tab=riwayat&bulan=${bulan}&tahun=${tahun}&export=1`);
  ok(/Sales/.test(r.text.split('\n')[0]) && /INV-FEE-1/.test(r.text), 'export CSV riwayat fee');

  console.log('\n== Setting fee memengaruhi hasil ==');
  r = await c.req('/admin/penjualan/fee?tab=setting');
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/fee/sales', { _csrf: tok, [`tipe_${salesId}`]: 'nominal', [`nilai_${salesId}`]: '5000' });
  ok(/Fee per sales disimpan/.test(loc(r)), 'fee sales diubah ke nominal 5.000');
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  tok = c.csrf(r.text);
  await c.post('/admin/penjualan/fee/terapkan', { _csrf: tok, bulan: String(bulan), tahun: String(tahun), sales: '' });
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  const andi2 = barisRekap(r.text).find(b => /Andi Sales/.test(b.sales));
  ok(andi2.n.total_fee === 10000, 'fee nominal 5.000 x 2 invoice = 10.000', JSON.stringify(andi2.n));

  // kembalikan ke persen 10% untuk uji penjualan
  tok = c.csrf((await c.req('/admin/penjualan/fee?tab=setting')).text);
  await c.post('/admin/penjualan/fee/sales', { _csrf: tok, [`tipe_${salesId}`]: 'persen', [`nilai_${salesId}`]: '10' });
  tok = c.csrf((await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`)).text);
  await c.post('/admin/penjualan/fee/terapkan', { _csrf: tok, bulan: String(bulan), tahun: String(tahun), sales: '' });

  console.log('\n== Halaman Penjualan terintegrasi billing ==');
  r = await c.req(`/admin/penjualan?bulan=${bulan}&tahun=${tahun}`);
  ok(r.status === 200, 'halaman Penjualan terbuka');
  ok(/Penjualan per Sales/.test(r.text), 'tabel penjualan per sales ada');
  const rekapPj = barisRekap(r.text).find(b => /Andi Sales/.test(b.sales));
  ok(rekapPj && rekapPj.n.total_layanan === 4 && rekapPj.n.total_fee === 40000, 'angka penjualan sama dengan Laporan Fee (4 layanan, fee 40.000)', JSON.stringify(rekapPj && rekapPj.n));
  ok(/Detail Invoice &amp; Fee/.test(r.text) || /Detail Invoice & Fee/.test(r.text), 'detail invoice (data billing) ada');
  ok(/INV-FEE-1/.test(r.text), 'invoice billing tampil di halaman penjualan');
  ok(/name="mitra_id"/.test(r.text), 'form penjualan manual tetap tersedia');
  r = await c.req(`/admin/penjualan?bulan=${bulan}&tahun=${tahun}&export=1`);
  ok(/Total Fee/.test(r.text.split('\n')[0]) && /Andi Sales/.test(r.text), 'export CSV penjualan memuat sales');

  console.log('\n== Fee penjualan manual ikut dijumlahkan ==');
  r = await c.req('/admin/penjualan');
  tok = c.csrf(r.text);
  const mitraOpt = (/name="mitra_id"[\s\S]*?<option value="(\d+)"/.exec(r.text) || [])[1];
  r = await c.post('/admin/penjualan', {
    _csrf: tok, tanggal: `${periode}-15`, jenis: 'pemasangan', mitra_id: mitraOpt, pelanggan_id: String(pelMitra),
    nilai: '500000', fee_tipe: 'persen', fee_nilai: '10', catatan: 'komisi pemasangan'
  });
  ok(r.status === 302 && /fee Rp 50\.000/.test(loc(r)), 'penjualan manual dicatat fee 50.000', loc(r).slice(0, 160));
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  const mitra2 = barisRekap(r.text).find(b => /Mitra Fee/.test(b.sales));
  ok(mitra2 && mitra2.n.total_fee === 65000, 'Total Fee mitra = fee invoice 15.000 + fee manual 50.000', JSON.stringify(mitra2 && mitra2.n));

  console.log('\n== Mode fee: hanya lunas vs semua invoice ==');
  r = await c.req('/admin/penjualan/fee?tab=setting');
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/fee/setting', { _csrf: tok, dasar: 'invoice', hanya_lunas: '0', metode_default: 'persen', persen_default: '10' });
  ok(/Setting fee disimpan/.test(loc(r)), 'mode fee diubah ke semua invoice');
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/fee/terapkan', { _csrf: tok, bulan: String(bulan), tahun: String(tahun), sales: `s${salesRow.id}` });
  ok(/3 baris baru|diperbarui/.test(loc(r)), 'terapkan untuk satu sales saja', loc(r).slice(0, 160));
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  const andi3 = barisRekap(r.text).find(b => /Andi Sales/.test(b.sales));
  ok(andi3.n.total_fee === 60000, 'semua invoice dihitung: 3 x 20.000 = 60.000', JSON.stringify(andi3.n));

  console.log('\n== Menu Data Sales: input, edit, guard hapus ==');
  r = await c.req('/admin/penjualan/sales');
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/sales', {
    _csrf: tok, nama: 'Deri', telepon: '081200000099', fee_tipe: 'nominal', fee_nilai: '100000', aktif: '1'
  });
  ok(/Sales Deri ditambahkan/.test(loc(r)), 'sales Deri (fee nominal manual Rp 100.000) ditambahkan', loc(r).slice(0, 120));
  const deri = db.prepare("SELECT * FROM sales WHERE nama='Deri'").get();
  ok(deri && deri.fee_tipe === 'nominal' && Number(deri.fee_nilai) === 100000, 'fee nominal manual tersimpan', JSON.stringify(deri && { t: deri.fee_tipe, n: deri.fee_nilai }));

  r = await c.req(`/admin/penjualan/sales?edit=${deri.id}`);
  ok(new RegExp(`name="nilai_${deri.id}"|value="Deri"`).test(r.text), 'form edit sales memuat data');
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/sales', {
    _csrf: tok, id: String(deri.id), nama: 'Deri Sales', telepon: '0812000000992', fee_tipe: 'persen', fee_nilai: '5', aktif: '1'
  });
  ok(/Sales Deri Sales diperbarui/.test(loc(r)), 'sales bisa diubah (persen 5%)', loc(r).slice(0, 120));
  r = await c.req('/admin/penjualan/sales');
  ok(/Deri Sales/.test(r.text) && /5%/.test(r.text), 'perubahan sales tampil di daftar');

  // sales yang masih dipakai pelanggan tidak bisa dihapus
  const andiSales = db.prepare("SELECT * FROM sales WHERE nama='Andi Sales'").get();
  tok = c.csrf(r.text);
  r = await c.post(`/admin/penjualan/sales/${andiSales.id}/hapus`, { _csrf: tok });
  ok(/masih dipakai/.test(loc(r)), 'sales yang dipakai pelanggan tidak bisa dihapus', loc(r).slice(0, 160));
  // sales baru tanpa pelanggan bisa dihapus
  tok = c.csrf((await c.req('/admin/penjualan/sales')).text);
  r = await c.post(`/admin/penjualan/sales/${deri.id}/hapus`, { _csrf: tok });
  ok(/Sales Deri Sales dihapus/.test(loc(r)), 'sales tanpa pelanggan bisa dihapus', loc(r).slice(0, 140));

  console.log('\n== Eksekusi "Sudah Dibayar" / "Belum" untuk fee sales ==');
  const deri2 = fee.simpanSales({ nama: 'Deri Eksekusi', fee_tipe: 'nominal', fee_nilai: 100000, aktif: '1' });
  const pelDeri = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, tanggal_daftar, aktif, sales_id)
    VALUES ('lyn09999','Pelanggan Deri','081200000077',?,1,?)`).run(`${periode}-01`, deri2.id);
  const layDeri = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status)
    VALUES ('lyn09999', ?, 1, 300000, ?, 10, 'aktif')`).run(pelDeri.lastInsertRowid, `${periode}-01`).lastInsertRowid;
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, dibayar, jatuh_tempo, status, paid_at, created_at)
    VALUES ('INV-DERI-1', ?, ?, ?, 300000, 300000, 300000, ?, 'lunas', ?, ?)`).run(
    pelDeri.lastInsertRowid, layDeri, periode, `${periode}-09`, `${periode}-05T10:00:00.000Z`, new Date().toISOString());

  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  tok = c.csrf(r.text);
  // terapkan fee untuk sales Deri saja
  await c.post('/admin/penjualan/fee/terapkan', { _csrf: tok, bulan: String(bulan), tahun: String(tahun), sales: `s${deri2.id}` });
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  const barisDeri = barisRekap(r.text).find(b => b.kunci === `s${deri2.id}`);
  ok(barisDeri && barisDeri.n.total_fee === 100000, 'fee Deri Rp 100.000 (nominal manual)', JSON.stringify(barisDeri && barisDeri.n));
  ok(/belum dibayar/.test(r.text), 'status fee awal = belum dibayar');
  ok(/Sudah Dibayar/.test(r.text), 'tombol Sudah Dibayar tersedia di tabel');

  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/fee/bayar', {
    _csrf: tok, periode, pihak: `s${deri2.id}`, nominal: '100000', tab: 'laporan'
  });
  ok(r.status === 302 && /SUDAH dibayar/.test(loc(r)), 'klik Sudah Dibayar berhasil', loc(r).slice(0, 200));
  const bayarRow = db.prepare('SELECT * FROM fee_pembayaran WHERE periode=? AND pihak_key=?').get(periode, `s${deri2.id}`);
  ok(bayarRow && bayarRow.status === 'dibayar' && Number(bayarRow.nominal) === 100000, 'pembayaran fee tersimpan', JSON.stringify(bayarRow && { s: bayarRow.status, n: bayarRow.nominal }));
  const kasFee = db.prepare("SELECT * FROM keuangan WHERE ref_tipe='fee_sales' AND sumber=?").get(`fee:${periode}:s${deri2.id}`);
  ok(kasFee && Number(kasFee.nominal) === 100000 && kasFee.jenis === 'keluar', 'kas keluar fee tercatat', JSON.stringify(kasFee && { j: kasFee.jenis, n: kasFee.nominal }));

  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  ok(/sudah dibayar/.test(r.text), 'badge sudah dibayar tampil di tabel');

  // pembayaran ulang tidak menggandakan kas
  tok = c.csrf(r.text);
  await c.post('/admin/penjualan/fee/bayar', { _csrf: tok, periode, pihak: `s${deri2.id}`, nominal: '100000', tab: 'laporan' });
  const jmlKas = db.prepare("SELECT COUNT(*) AS c FROM keuangan WHERE ref_tipe='fee_sales' AND sumber=?").get(`fee:${periode}:s${deri2.id}`).c;
  ok(jmlKas === 1, 'pembayaran ulang tidak menggandakan kas', String(jmlKas));

  // batalkan → kembali belum + kas dihapus
  tok = c.csrf((await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`)).text);
  r = await c.post('/admin/penjualan/fee/batal-bayar', { _csrf: tok, periode, pihak: `s${deri2.id}`, tab: 'laporan' });
  ok(/BELUM dibayar/.test(loc(r)), 'batalkan mengembalikan status ke belum dibayar', loc(r).slice(0, 160));
  ok(db.prepare('SELECT COUNT(*) AS c FROM fee_pembayaran WHERE periode=? AND pihak_key=?').get(periode, `s${deri2.id}`).c === 0, 'baris pembayaran terhapus');
  ok(db.prepare("SELECT COUNT(*) AS c FROM keuangan WHERE ref_tipe='fee_sales' AND sumber=?").get(`fee:${periode}:s${deri2.id}`).c === 0, 'kas keluar fee ikut dihapus');

  console.log('\n== Tab Pembayaran Fee ==');
  r = await c.req(`/admin/penjualan/fee?tab=pembayaran&bulan=${bulan}&tahun=${tahun}`);
  ok(r.status === 200 && /Eksekusi Pembayaran Fee/.test(r.text), 'tab Pembayaran Fee terbuka');
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/fee/bayar', { _csrf: tok, periode, pihak: `s${deri2.id}`, nominal: '100000', tab: 'pembayaran' });
  ok(/SUDAH dibayar/.test(loc(r)), 'eksekusi dari tab Pembayaran Fee berjalan');
  r = await c.req(`/admin/penjualan/fee?tab=pembayaran&bulan=${bulan}&tahun=${tahun}`);
  ok(/Pembayaran Fee Tercatat/.test(r.text) && /Deri Eksekusi/.test(r.text), 'riwayat pembayaran fee tercatat di tab');

  console.log('\n== Drill-down: klik angka → invoice nyata ==');
  r = await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`);
  ok(/class="num-link"/.test(r.text), 'angka pada tabel rekap berupa tautan');
  ok(new RegExp(`status=lunas[^"]*`).test(r.text), 'tautan angka lunas memakai filter status=lunas');
  // Ambil tautan pada baris sales Andi Sales (bukan baris sales lain).
  const barisHtml = (html, kunci) => {
    const tr = html.split('<tr').find(b => b.includes(`data-sales="${kunci}"`)) || '';
    return tr;
  };
  const linkUntuk = (html, kunci, status) => {
    const m = new RegExp(`href="([^"]*tab=pelanggan[^"]*sales=${kunci}[^"]*status=${status}[^"]*)"`).exec(barisHtml(html, kunci));
    return m ? m[1].replace(/&amp;/g, '&') : '';
  };
  const andiKunci = `s${andiSales.id}`;
  const linkLunas = linkUntuk(r.text, andiKunci, 'lunas');
  ok(!!linkLunas, 'tautan drill-down lunas terbentuk pada baris sales', String(linkLunas).slice(0, 120));
  if (linkLunas) {
    r = await c.req(linkLunas);
    ok(r.status === 200 && /Data Pelanggan \/ Layanan/.test(r.text), 'halaman drill-down terbuka');
    ok(/INV-FEE-1/.test(r.text) && /INV-FEE-2/.test(r.text), 'invoice asli tampil pada drill-down lunas', r.text.length + '');
    ok(!/INV-FEE-3/.test(r.text), 'invoice belum lunas tidak ikut di drill-down lunas');
  }
  const linkBelum = linkUntuk((await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`)).text, andiKunci, 'belum');
  ok(!!linkBelum, 'tautan drill-down belum lunas terbentuk');
  if (linkBelum) {
    r = await c.req(linkBelum);
    ok(/INV-FEE-3/.test(r.text), 'drill-down belum lunas menampilkan invoice yang belum lunas');
    ok(!/INV-FEE-1/.test(r.text), 'invoice lunas tidak ikut di drill-down belum lunas');
  }
  const linkTotal = linkUntuk((await c.req(`/admin/penjualan/fee?bulan=${bulan}&tahun=${tahun}`)).text, andiKunci, 'semua');
  if (linkTotal) {
    r = await c.req(linkTotal);
    ok(/INV-FEE-1/.test(r.text) && /INV-FEE-3/.test(r.text), 'drill-down total layanan memuat semua invoice sales tersebut');
  }
  r = await c.req(`/admin/tagihan?periode=${periode}&sales=s${andiSales.id}`);
  ok(r.status === 200 && /INV-FEE-1/.test(r.text), 'menu Tagihan bisa difilter per sales', r.text.slice(0, 0));

  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error(e); process.exit(1); });

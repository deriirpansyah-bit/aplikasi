// Uji dua permintaan pemilik aplikasi:
//
//  1) **Impor Excel ODC & ODP massal** — unduh template ODC & ODP (terpisah dan
//     gabungan), isi, unggah → ODC/ODP baru terisi massal, dengan validasi nyata
//     (kode ganda, port fider/port ODC bentrok & di luar kapasitas) dan laporan
//     per baris.
//  2) **Pelanggan sales ini** — tombol di Data Sales menghubungkan pelanggan yang
//     dipilih ke sales, lalu halaman menampilkan pelanggan tersebut lengkap
//     dengan status **lunas / belum lunas sesuai bulan** (+ riwayat 6 bulan dan
//     total tunggakan).
//
//   BC_DATA_DIR=…/.todp2 TEST_BASE=http://127.0.0.1:9091 node tests/odp-odc-impor-sales.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ExcelJS = require('exceljs');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9091';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(p, opts = {}) {
    const res = await fetch(BASE + p, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '', headers: res.headers };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf, ck };
}

async function unggahXlsx(c, csrf, path, buffer, nama = 'impor.xlsx') {
  const fd = new FormData();
  fd.append('_csrf', csrf);
  fd.append('file', new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), nama);
  const res = await fetch(BASE + path, {
    method: 'POST', headers: { Cookie: c.ck(), 'X-CSRF-Token': csrf }, body: fd, redirect: 'manual'
  });
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
}

/** Isi sheet tertentu pada workbook template. */
async function isiSheet(buf, namaSheet, baris) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.getWorksheet(namaSheet);
  const field = [];
  ws.getRow(2).eachCell({ includeEmpty: false }, (cell, col) => { field[col] = String(cell.value || '').trim(); });
  if (ws.rowCount >= 3) ws.spliceRows(3, ws.rowCount - 2);
  for (const data of baris) {
    const nilai = [];
    for (let col = 1; col < field.length; col++) nilai[col - 1] = data[field[col]] == null ? '' : data[field[col]];
    ws.addRow(nilai);
  }
  return wb.xlsx.writeBuffer();
}

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  /* Prasyarat: area + fider (untuk uji port fider). */
  let area = db.prepare('SELECT * FROM area ORDER BY id LIMIT 1').get();
  if (!area) {
    db.prepare("INSERT INTO area (kode_area, nama, publik, aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run();
    area = db.prepare('SELECT * FROM area ORDER BY id LIMIT 1').get();
  }
  r = await c.req('/admin/fider');
  tok = c.csrf(r.text);
  r = await c.post('/admin/fider', { _csrf: tok, nama: 'FIDER-IMP', jumlah_port: '8', area_id: String(area.id), aktif: '1' });
  const fider = db.prepare("SELECT * FROM fider WHERE nama='FIDER-IMP'").get();
  ok(!!fider, 'fider uji dibuat untuk menguji port fider', fider && String(fider.id));

  console.log('\n== 1) Menu ODC & ODP punya akses impor Excel ==');
  r = await c.req('/admin/odp');
  ok(r.status === 200, 'halaman ODC & ODP terbuka');
  ok(/\/admin\/odp\/impor/.test(r.text), 'tombol “Impor Excel” ada di halaman ODC & ODP');
  r = await c.req('/admin/odp/impor');
  ok(r.status === 200, 'halaman impor ODC & ODP terbuka', String(r.status));
  const halaman = teks(r.text);
  ok(/Template ODC/.test(halaman) && /Template ODP/.test(halaman), 'tombol unduh template ODC & ODP (terpisah) ada');
  ok(/Gabungan/.test(halaman), 'tombol unduh template gabungan ada');
  ok(/Port fider/.test(halaman) && /Port ODC induk/.test(halaman), 'kolom port fider/ODC induk dijelaskan');

  console.log('\n== 2) Unduh template: terpisah & gabungan ==');
  const tOdc = await c.req('/admin/odp/impor/template?jenis=odc');
  ok(tOdc.status === 200, 'template ODC menjawab 200', String(tOdc.status));
  ok(/template-impor-odc\.xlsx/.test(tOdc.headers.get('content-disposition') || ''), 'nama berkas template ODC benar',
    tOdc.headers.get('content-disposition'));
  const tOdp = await c.req('/admin/odp/impor/template?jenis=odp');
  ok(tOdp.status === 200, 'template ODP menjawab 200', String(tOdp.status));
  ok(/template-impor-odp\.xlsx/.test(tOdp.headers.get('content-disposition') || ''), 'nama berkas template ODP benar');
  const tDua = await fetch(BASE + '/admin/odp/impor/template', { headers: { Cookie: c.ck() } });
  const bufDua = Buffer.from(await tDua.arrayBuffer());
  const wbDua = new ExcelJS.Workbook();
  await wbDua.xlsx.load(bufDua);
  ok(wbDua.worksheets.map(w => w.name).join(',').startsWith('ODC,ODP'), 'template gabungan memuat sheet ODC & ODP',
    wbDua.worksheets.map(w => w.name).join(','));
  const fOdc = []; wbDua.getWorksheet('ODC').getRow(2).eachCell({ includeEmpty: false }, c2 => fOdc.push(String(c2.value)));
  const fOdp = []; wbDua.getWorksheet('ODP').getRow(2).eachCell({ includeEmpty: false }, c2 => fOdp.push(String(c2.value)));
  ok(fOdc.join(',') === 'kode,nama,area_id,port_total,fider_id,port_fider,koordinat,keterangan',
    'kolom sheet ODC = field form ODC', fOdc.join(','));
  ok(fOdp.join(',') === 'kode,nama,odc_id,odc_port,area_id,kapasitas,koordinat,keterangan',
    'kolom sheet ODP = field form ODP', fOdp.join(','));

  console.log('\n== 3) Impor ODC massal (termasuk port fider & kapasitas) ==');
  const odcSebelum = db.prepare('SELECT COUNT(*) n FROM odc').get().n;
  let isi = await isiSheet(bufDua, 'ODC', [
    { kode: 'ODC-IMP-01', nama: 'ODC Impor 01', area_id: area.nama, port_total: '12', fider_id: fider.nama, port_fider: '3',
      koordinat: '-7.0512,107.6234', keterangan: 'uji impor' },
    { kode: 'ODC-IMP-02', nama: 'ODC Impor 02', area_id: String(area.id), port_total: '', fider_id: '', port_fider: '' },
    { kode: 'ODC-IMP-01', nama: 'ODC Duplikat', area_id: area.nama }, // kode ganda → harus gagal
    { kode: 'ODC-IMP-03', nama: 'ODC Port Bentrok', fider_id: fider.nama, port_fider: '3' }, // port fider 3 sudah dipakai
    { kode: 'ODC-IMP-04', nama: 'ODC Port Lewat', fider_id: fider.nama, port_fider: '99' } // di luar kapasitas
  ]);
  let out = await unggahXlsx(c, tok, '/admin/odp/impor', isi, 'odc.xlsx');
  ok(out.status === 200, 'unggahan ODC diproses', String(out.status));
  const hasil = teks(out.text);
  ok(/Hasil Impor ODC/.test(hasil), 'halaman hasil impor ODC tampil');
  ok(db.prepare('SELECT COUNT(*) n FROM odc').get().n === odcSebelum + 2, '2 ODC baru tersimpan', String(db.prepare('SELECT COUNT(*) n FROM odc').get().n - odcSebelum));
  const odc1 = db.prepare("SELECT * FROM odc WHERE kode='ODC-IMP-01'").get();
  ok(!!odc1, 'ODC-IMP-01 tersimpan');
  ok(Number(odc1.port_total) === 12, 'port total 12 dari Excel dipakai', String(odc1.port_total));
  ok(Number(odc1.fider_id) === Number(fider.id) && Number(odc1.port_fider) === 3, 'fider & port fider tersimpan',
    `${odc1.fider_id}/${odc1.port_fider}`);
  ok(odc1.koordinat === '-7.0512,107.6234', 'koordinat tersimpan', odc1.koordinat);
  ok(Number(odc1.area_id) === Number(area.id), 'area dari nama cocok ke id', String(odc1.area_id));
  const odc2 = db.prepare("SELECT * FROM odc WHERE kode='ODC-IMP-02'").get();
  ok(odc2 && Number(odc2.port_total) === 8, 'port total kosong = otomatis 8', odc2 && String(odc2.port_total));
  ok(!db.prepare("SELECT id FROM odc WHERE nama='ODC Duplikat'").get(), 'baris kode ganda ditolak');
  ok(!db.prepare("SELECT id FROM odc WHERE kode='ODC-IMP-03'").get(), 'port fider bentrok ditolak');
  ok(!db.prepare("SELECT id FROM odc WHERE kode='ODC-IMP-04'").get(), 'port fider di luar kapasitas ditolak');
  ok(/sudah digunakan|duplikat|sudah dipakai/i.test(hasil), 'alasan penolakan kode ganda dijelaskan',
    (/[^.]{0,80}sudah di[^.]*\./.exec(hasil) || [])[0] || hasil.slice(0, 120));
  ok(/3 baris gagal|baris gagal/.test(hasil), 'ringkasan menyebut jumlah baris gagal');
  ok(/berhasil/.test(hasil) && /gagal/.test(hasil), 'status per baris ditampilkan');

  console.log('\n== 4) Impor ODP massal (ODC induk + port ODC) ==');
  const odpSebelum = db.prepare('SELECT COUNT(*) n FROM odp').get().n;
  isi = await isiSheet(bufDua, 'ODP', [
    { kode: 'ODP-IMP-01', nama: 'ODP Impor 01', odc_id: 'ODC-IMP-01', odc_port: '4', area_id: area.nama, kapasitas: '8',
      koordinat: '-7.0518,107.6251' },
    { kode: 'ODP-IMP-02', nama: 'ODP Impor 02', odc_id: 'ODC-IMP-01', odc_port: '5', kapasitas: '16' },
    { kode: 'ODP-IMP-03', nama: 'ODP Port Bentrok', odc_id: 'ODC-IMP-01', odc_port: '4' }, // port 4 sudah dipakai
    { kode: 'ODP-IMP-04', nama: 'ODP Port Lewat', odc_id: 'ODC-IMP-01', odc_port: '99' }, // > port total ODC
    { kode: 'ODP-IMP-05', nama: 'ODP Tanpa ODC', area_id: area.nama } // boleh tanpa ODC induk
  ]);
  out = await unggahXlsx(c, tok, '/admin/odp/impor', isi, 'odp.xlsx');
  ok(out.status === 200, 'unggahan ODP diproses', String(out.status));
  ok(/Hasil Impor ODC/.test(teks(out.text)), 'halaman hasil impor tampil');
  ok(db.prepare('SELECT COUNT(*) n FROM odp').get().n === odpSebelum + 3, '3 ODP baru tersimpan',
    String(db.prepare('SELECT COUNT(*) n FROM odp').get().n - odpSebelum));
  const odp1 = db.prepare("SELECT * FROM odp WHERE kode='ODP-IMP-01'").get();
  ok(odp1 && Number(odp1.odc_id) === Number(odc1.id) && Number(odp1.odc_port) === 4,
    'ODC induk (ditulis dengan KODE) & port ODC tersimpan', odp1 && `${odp1.odc_id}/${odp1.odc_port}`);
  ok(Number(odp1.kapasitas) === 8, 'kapasitas 8 dari Excel', String(odp1.kapasitas));
  const odp2 = db.prepare("SELECT * FROM odp WHERE kode='ODP-IMP-02'").get();
  ok(Number(odp2.kapasitas) === 16 && Number(odp2.port_total) === 16, 'kapasitas 16 juga mengisi port_total', String(odp2.port_total));
  ok(!db.prepare("SELECT id FROM odp WHERE kode='ODP-IMP-03'").get(), 'port ODC bentrok ditolak');
  ok(!db.prepare("SELECT id FROM odp WHERE kode='ODP-IMP-04'").get(), 'port ODC di luar kapasitas ditolak');
  ok(!!db.prepare("SELECT id FROM odp WHERE kode='ODP-IMP-05'").get(), 'ODP tanpa ODC induk tetap diterima');
  ok(/melebihi port total|sudah dipakai/i.test(teks(out.text)), 'alasan port ditolak dijelaskan');

  console.log('\n== 5) Laporan & audit impor ==');
  const audit = db.prepare("SELECT * FROM log_aktivitas WHERE aksi LIKE '%impor ODC%' ORDER BY id DESC LIMIT 1").get();
  ok(!!audit, 'impor tercatat di log aktivitas', audit ? audit.aksi : '');
  const logInt = db.prepare("SELECT * FROM log_integrasi WHERE aksi='impor ODC & ODP excel' ORDER BY id DESC LIMIT 1").get();
  ok(!!logInt, 'impor tercatat di log integrasi', logInt ? logInt.pesan : '');
  /* File rusak & CSRF. */
  const rusak = await unggahXlsx(c, tok, '/admin/odp/impor', Buffer.from('bukan xlsx'), 'x.xlsx');
  ok(/tidak bisa dibaca|tidak ada baris/i.test(teks(rusak.text) + decodeURIComponent(rusak.loc || '')),
    'file rusak dilaporkan apa adanya');

  console.log('\n== 6) Data Sales: hubungkan pelanggan & status per bulan ==');
  /* Buat sales + 3 pelanggan dengan status tagihan berbeda pada periode tertentu. */
  r = await c.req('/admin/penjualan/sales');
  tok = c.csrf(r.text);
  r = await c.post('/admin/penjualan/sales', { _csrf: tok, nama: 'Sales Uji', telepon: '081200030001', fee_tipe: 'nominal', fee_nilai: '5000' });
  const sales = db.prepare("SELECT * FROM sales WHERE nama='Sales Uji'").get();
  ok(!!sales, 'sales uji dibuat', sales && String(sales.id));

  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const pelangganIds = [];
  for (const [i, nama] of ['Pelanggan A', 'Pelanggan B', 'Pelanggan C'].entries()) {
    r = await c.post('/admin/pelanggan', {
      _csrf: tok, nama, telepon: `08120003010${i}`, alamat: `Jl Sales ${i}`,
      area_id: String(area.id), paket_id: String(paket.id), tarif: '165000', jatuh_tempo: '10',
      tanggal_daftar: '2026-01-05', aktif: '1', mt_action: '', auto_isolir: '1'
    });
    const p = db.prepare('SELECT * FROM pelanggan WHERE nama=?').get(nama);
    pelangganIds.push(p.id);
  }
  ok(pelangganIds.length === 3, '3 pelanggan uji dibuat');
  const layanan = pelangganIds.map(id => db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(id));

  /* Tagihan periode uji: A lunas, B belum, C tanpa tagihan. */
  const nowIso = new Date().toISOString();
  const nextDoc = require('../src/db').nextDoc;
  const buatTagihan = (lay, status, dibayar) => {
    const nomor = nextDoc('INV', 'tagihan', 'nomor');
    db.prepare(`INSERT INTO tagihan (nomor, layanan_id, pelanggan_id, periode, jumlah, pajak, biaya_admin,
        kode_unik, total, dibayar, status, jatuh_tempo, paid_at, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      nomor, lay.id, lay.pelanggan_id, '2026-03', 165000, 0, 0, 0, 165000, dibayar, status,
      '2026-03-10', status === 'lunas' ? '2026-03-09' : null, nowIso
    );
  };
  buatTagihan(layanan[0], 'lunas', 165000);
  buatTagihan(layanan[1], 'belum', 0);
  /* Riwayat bulan sebelumnya: A lunas Feb, B belum Feb. */
  const buatTagihanPeriode = (lay, periode, status, dibayar) => {
    const nomor = nextDoc('INV', 'tagihan', 'nomor');
    db.prepare(`INSERT INTO tagihan (nomor, layanan_id, pelanggan_id, periode, jumlah, pajak, biaya_admin,
        kode_unik, total, dibayar, status, jatuh_tempo, paid_at, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      nomor, lay.id, lay.pelanggan_id, periode, 165000, 0, 0, 0, 165000, dibayar, status,
      `${periode}-10`, status === 'lunas' ? `${periode}-09` : null, nowIso
    );
  };
  buatTagihanPeriode(layanan[0], '2026-02', 'lunas', 165000);
  buatTagihanPeriode(layanan[1], '2026-02', 'belum', 0);
  buatTagihanPeriode(layanan[0], '2026-01', 'belum', 0);

  /* Buka halaman dari tombol Data Sales. */
  r = await c.req('/admin/penjualan/sales');
  ok(new RegExp(`/admin/penjualan/sales/${sales.id}/pelanggan`).test(r.text),
    'tombol “Pelanggan sales ini” menuju halaman pelanggan sales', String(sales.id));
  ok(!/\/admin\/pelanggan\?sales=/.test(r.text), 'tautan lama ?sales= sudah tidak dipakai di tabel Data Sales');

  r = await c.req(`/admin/penjualan/sales/${sales.id}/pelanggan`);
  ok(r.status === 200, 'halaman pelanggan sales terbuka', String(r.status));
  let hal = teks(r.text);
  ok(/Pelanggan Sales/.test(hal) && /Sales Uji/.test(hal), 'judul menyebut nama sales');
  ok(/Hubungkan Pelanggan ke Sales Ini/.test(hal), 'form hubungkan pelanggan tersedia');
  ok(/name="pelanggan_ids"/.test(r.text), 'field pelanggan_ids (checkbox) ada');

  /* Hubungkan 2 pelanggan. */
  r = await c.req('/admin/penjualan/sales');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/penjualan/sales/${sales.id}/pelanggan`, {
    _csrf: tok, aksi: 'hubungkan', pelanggan_ids: [String(pelangganIds[0]), String(pelangganIds[1])]
  });
  ok(r.status === 302, 'hubungkan pelanggan diterima', String(r.status));
  ok(/2 pelanggan dihubungkan/.test(decodeURIComponent(r.loc || '')), 'pesan menyebut jumlah pelanggan',
    decodeURIComponent(r.loc || '').slice(0, 120));
  ok(Number(db.prepare('SELECT sales_id FROM pelanggan WHERE id=?').get(pelangganIds[0]).sales_id) === Number(sales.id),
    'pelanggan A tersambung ke sales');

  /* Halaman menampilkan status lunas/belum sesuai bulan. */
  r = await c.req(`/admin/penjualan/sales/${sales.id}/pelanggan?bulan=3&tahun=2026`);
  hal = teks(r.text);
  const html = r.text;
  ok(/Status Maret 2026/.test(hal), 'kolom status memakai bulan terpilih (Maret 2026)', (/Status [A-Za-z]+ \d{4}/.exec(hal) || [])[0]);
  ok(/Pelanggan A/.test(hal) && /Pelanggan B/.test(hal), 'kedua pelanggan sales tampil');
  /* “Pelanggan C” masih muncul di FORM hubungkan (daftar tersedia) — yang
     diperiksa adalah TABEL pelanggan sales (setelah judulnya). */
  const bagianTabel = hal.split('Pelanggan & Status Pembayaran')[1] || '';
  ok(!/Pelanggan C/.test(bagianTabel), 'pelanggan yang belum dihubungkan tidak tampil di tabel',
    bagianTabel.slice(0, 120));
  ok((hal.match(/Lunas/g) || []).length >= 1, 'status “Lunas” tampil untuk pelanggan yang sudah bayar');
  ok((hal.match(/Belum lunas/g) || []).length >= 1, 'status “Belum lunas” tampil untuk yang belum bayar');

  /* Kartu ringkasan menghitung 1 lunas & 1 belum lunas. */
  const kartuLunas = (/Lunas Maret 2026\s*(\d+)/.exec(hal) || [])[1];
  const kartuBelum = (/Belum lunas Maret 2026\s*(\d+)/.exec(hal) || [])[1];
  ok(kartuLunas === '1', 'kartu “Lunas Maret 2026” = 1', String(kartuLunas));
  ok(kartuBelum === '1', 'kartu “Belum lunas Maret 2026” = 1', String(kartuBelum));
  /* Riwayat 6 bulan: A punya L (Feb & Mar) dan B punya B. */
  ok((html.match(/--b-ink:var\(--ok\)/g) || []).length >= 2, 'riwayat bulan menampilkan badge L (lunas)');
  ok((html.match(/--b-ink:var\(--warn\)/g) || []).length >= 1, 'riwayat bulan menampilkan badge B (belum lunas)');
  /* Tunggakan nyata: B 2 bulan tertunggak (Feb + Mar) = 330.000. */
  ok(/330\.000/.test(hal), 'tunggakan dihitung dari seluruh tagihan belum/sebagian', '330.000');

  /* Ganti bulan → status ikut berbeda (April: tidak ada tagihan). */
  r = await c.req(`/admin/penjualan/sales/${sales.id}/pelanggan?bulan=4&tahun=2026`);
  const halApril = teks(r.text);
  ok(/Status April 2026/.test(halApril), 'bulan bisa diganti (April 2026)');
  ok(/tanpa tagihan/.test(halApril), 'bulan tanpa tagihan ditandai “tanpa tagihan”');

  /* Pindah pelanggan dari sales lain. */
  r = await c.req('/admin/penjualan/sales');
  tok = c.csrf(r.text);
  await c.post('/admin/penjualan/sales', { _csrf: tok, nama: 'Sales Lain', fee_tipe: 'nominal', fee_nilai: '1000' });
  const salesLain = db.prepare("SELECT * FROM sales WHERE nama='Sales Lain'").get();
  db.prepare('UPDATE pelanggan SET sales_id=? WHERE id=?').run(salesLain.id, pelangganIds[2]);
  r = await c.req('/admin/penjualan/sales');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/penjualan/sales/${sales.id}/pelanggan`, {
    _csrf: tok, aksi: 'hubungkan', pelanggan_ids: String(pelangganIds[2])
  });
  const pesanPindah = decodeURIComponent(r.loc || '');
  ok(/dipindahkan dari sales lain/i.test(pesanPindah), 'pelanggan dari sales lain dipindahkan & dilaporkan',
    pesanPindah.slice(0, 160));
  ok(Number(db.prepare('SELECT sales_id FROM pelanggan WHERE id=?').get(pelangganIds[2]).sales_id) === Number(sales.id),
    'sales_id pelanggan C kini sales uji');

  /* Lepas pelanggan. */
  r = await c.req(`/admin/penjualan/sales/${sales.id}/pelanggan`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/penjualan/sales/${sales.id}/pelanggan`, { _csrf: tok, aksi: 'lepas', pelanggan_id: String(pelangganIds[2]) });
  ok(db.prepare('SELECT sales_id FROM pelanggan WHERE id=?').get(pelangganIds[2]).sales_id == null,
    'aksi lepas mengosongkan sales_id');
  ok(/dilepas/.test(decodeURIComponent(r.loc || '')), 'pesan lepas jelas');

  /* Tanpa pilihan → ditolak. */
  r = await c.post(`/admin/penjualan/sales/${sales.id}/pelanggan`, { _csrf: tok, aksi: 'hubungkan' });
  ok(/Pilih pelanggan/.test(decodeURIComponent(r.loc || '')), 'hubungkan tanpa memilih ditolak',
    decodeURIComponent(r.loc || '').slice(0, 110));

  /* Audit tercatat. */
  const auditSales = db.prepare("SELECT * FROM log_aktivitas WHERE aksi LIKE '%hubungkan pelanggan%' ORDER BY id DESC LIMIT 1").get();
  ok(!!auditSales, 'hubungkan pelanggan tercatat di log aktivitas', auditSales ? auditSales.aksi : '');

  console.log('\n== 7) Laporan fee memakai sales hasil penghubungan ==');
  const rekap = require('../src/lib/fee').rekap('2026-03');
  const barisSales = rekap.find(x => x.nama === 'Sales Uji') || null;
  ok(!!barisSales, 'sales muncul di rekap fee periode berjalan', JSON.stringify(rekap.map(x => x.nama)));
  ok(barisSales && Number(barisSales.lunas) === 1, 'rekap menghitung 1 lunas', String(barisSales && barisSales.lunas));
  ok(barisSales && Number(barisSales.belum_lunas) === 1, 'rekap menghitung 1 belum lunas', String(barisSales && barisSales.belum_lunas));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });

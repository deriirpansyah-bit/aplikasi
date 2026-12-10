// Uji dua permintaan pada menu Jaringan → ODC & ODP:
//
//  1) FILTER PENCARIAN ODC & ODP DIPISAH
//     `q_odc` hanya memfilter tabel ODC, `q_odp` hanya memfilter tabel ODP
//     (termasuk mencari berdasarkan kode ODC induk); keduanya bisa dipakai
//     bersamaan, parameter lama `q` tetap berlaku untuk keduanya.
//
//  2) MENU **SINKRONISASI** (Sinkronisasi ODC & ODP)
//     - perbaikan otomatis benar-benar merapikan: angka cache `odp.terpakai`,
//       kapasitas kosong, tautan menggantung (ODC/fider/ODP terhapus),
//       port tanpa induk, area warisan, dan ODC layanan yang tidak cocok;
//     - bentrok port (dua ODP satu port ODC, dua layanan satu port ODP) HANYA
//       dilaporkan sebagai “perlu dicek manual”, tidak diubah otomatis;
//     - aman dijalankan berulang (putaran kedua 0 perubahan);
//     - menu muncul di sidebar, ada di tab ODC & ODP, dan izinnya dijaga.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7722';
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
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf };
}

const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  /* ---------------------------------------------------------------- setup */
  console.log('\n== Setup: 2 ODC + 2 ODP + layanan ==');
  let r = await c.req('/admin/odp');
  let tok = c.csrf(r.text);
  await c.post('/admin/odc', { _csrf: tok, kode: 'CKN-ODC', nama: 'ODC Cikoneng', port_total: '8' });
  await c.post('/admin/odc', { _csrf: tok, kode: 'CGD-ODC', nama: 'ODC Cigadung', port_total: '8' });
  const odcCkn = db.prepare("SELECT * FROM odc WHERE kode='CKN-ODC'").get();
  const odcCgd = db.prepare("SELECT * FROM odc WHERE kode='CGD-ODC'").get();
  ok(!!odcCkn && !!odcCgd, 'dua ODC uji dibuat');

  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odp', { _csrf: tok, kode: 'CKN-08', nama: 'ODP Cikoneng 08', odc_id: String(odcCkn.id), odc_port: '1', kapasitas: '8' });
  await c.post('/admin/odp', { _csrf: tok, kode: 'CGD-08', nama: 'ODP Cigadung 08', odc_id: String(odcCgd.id), odc_port: '1', kapasitas: '8' });
  const odpCkn = db.prepare("SELECT * FROM odp WHERE kode='CKN-08'").get();
  const odpCgd = db.prepare("SELECT * FROM odp WHERE kode='CGD-08'").get();
  ok(!!odpCkn && !!odpCgd, 'dua ODP uji dibuat');

  /* ------------------------------------------- 1) filter pencarian terpisah */
  console.log('\n== 1) Filter pencarian ODC & ODP dipisah ==');
  r = await c.req('/admin/odp');
  ok(r.status === 200, 'halaman ODC & ODP terbuka');
  ok(/name="q_odc"/.test(r.text), 'ada kotak pencarian khusus ODC (q_odc)');
  ok(/name="q_odp"/.test(r.text), 'ada kotak pencarian khusus ODP (q_odp)');
  ok((r.text.match(/class="input input-sm search-inp"/g) || []).length >= 2,
    'kedua kotak memakai kelas search-inp (pencarian otomatis)',
    String((r.text.match(/search-inp/g) || []).length));
  ok(!/Cari kode \/ nama ODC-ODP…/.test(r.text), 'kotak pencarian gabungan ODC-ODP sudah tidak ada');
  ok(/Pencarian ODC dan ODP dipisah/.test(teks(r.text)), 'halaman menjelaskan pencarian dipisah');

  /* Jumlah hasil dibaca dari subjudul kartu (“N ODC” / “N ODP”) — pilihan ODC/ODP
     di form tambah tetap memuat semua perangkat, jadi bukan penanda filter. */
  const jmlOdc = (h) => Number((/Optical Distribution Cabinet · (\d+) ODC/.exec(teks(h)) || [])[1]);
  const jmlOdp = (h) => Number((/Optical Distribution Point &(?:amp;)? kapasitas · (\d+) ODP/.exec(teks(h)) || [])[1]);

  // ---- q_odc hanya memfilter ODC
  r = await c.req('/admin/odp?q_odc=CKN-ODC');
  let h = r.text;
  ok(jmlOdc(h) === 1, 'q_odc=CKN-ODC menyaring tabel ODC jadi 1 baris', String(jmlOdc(h)));
  ok(/ODC cocok dengan “CKN-ODC”/.test(teks(h)), 'kartu ODC menyebut pencariannya');
  ok(jmlOdp(h) === 2 && !/ODP cocok dengan/.test(teks(h)), 'tabel ODP TIDAK terpengaruh filter ODC', String(jmlOdp(h)));

  // ---- q_odp hanya memfilter ODP
  r = await c.req('/admin/odp?q_odp=CGD');
  h = r.text;
  ok(jmlOdp(h) === 1, 'q_odp=CGD menyaring tabel ODP jadi 1 baris', String(jmlOdp(h)));
  ok(/ODP cocok dengan “CGD”/.test(teks(h)), 'kartu ODP menyebut pencariannya');
  ok(jmlOdc(h) === 2 && !/ODC cocok dengan/.test(teks(h)), 'tabel ODC TIDAK terpengaruh filter ODP', String(jmlOdc(h)));

  // ---- keduanya sekaligus
  r = await c.req('/admin/odp?q_odc=CKN&q_odp=CGD');
  h = r.text;
  ok(jmlOdc(h) === 1 && /ODC cocok dengan “CKN”/.test(teks(h)), 'gabungan: ODC tersaring CKN', String(jmlOdc(h)));
  ok(jmlOdp(h) === 1 && /ODP cocok dengan “CGD”/.test(teks(h)), 'gabungan: ODP tersaring CGD', String(jmlOdp(h)));

  // ---- pencarian ODP juga mengenali kode ODC induk
  r = await c.req('/admin/odp?q_odp=CKN-ODC');
  ok(jmlOdp(r.text) === 1, 'q_odp mencari berdasarkan kode ODC induk', String(jmlOdp(r.text)));

  // ---- parameter lama `q` tetap bekerja untuk keduanya
  r = await c.req('/admin/odp?q=CKN');
  h = r.text;
  ok(jmlOdc(h) === 1, 'parameter lama q masih menyaring ODC', String(jmlOdc(h)));
  ok(jmlOdp(h) === 1, 'parameter lama q masih menyaring ODP', String(jmlOdp(h)));

  // ---- filter area/tab tidak menghapus pencarian (hidden input)
  r = await c.req('/admin/odp?tab=odc&q_odc=CKN');
  ok(r.status === 200 && jmlOdc(r.text) === 1 && !/<h2>ODP<\/h2>/.test(r.text), 'tab=odc + q_odc bekerja', String(jmlOdc(r.text)));
  ok(/name="q_odp"/.test(r.text) === false, 'tabel ODP tidak dirender saat tab=odc');

  // ---- label jumlah hasil
  r = await c.req('/admin/odp?q_odc=CKN');
  ok(/ODC cocok dengan “CKN”/.test(teks(r.text)), 'kartu ODC menyebut kata kunci pencariannya');

  /* ------------------------------------------------ 2) menu Sinkronisasi */
  console.log('\n== 2) Menu “Sinkronisasi ODC & ODP” ==');
  r = await c.req('/admin');
  ok(/href="\/admin\/odp\/sinkron"/.test(r.text), 'menu sidebar menaut ke /admin/odp/sinkron');
  ok(/Sinkronisasi ODC &amp; ODP|Sinkronisasi ODC & ODP/.test(teks(r.text)), 'label menu “Sinkronisasi ODC & ODP” ada');
  const aktif = (r.text.match(/class="nav-link active"/g) || []).length;
  ok(aktif === 1, 'hanya satu menu sidebar ditandai aktif di dashboard', String(aktif));

  r = await c.req('/admin/odp');
  ok(/href="\/admin\/odp\/sinkron"/.test(r.text), 'tombol Sinkronisasi ada di toolbar ODC & ODP');
  ok(/class="tab[^"]*"[^>]*href="\/admin\/odp\/sinkron"/.test(r.text), 'tab Sinkronisasi ada di halaman ODC & ODP');

  r = await c.req('/admin/odp/sinkron');
  ok(r.status === 200, 'halaman sinkronisasi terbuka', String(r.status));
  ok(/Sinkronisasi ODC &amp; ODP|Sinkronisasi ODC & ODP/.test(teks(r.text)), 'judul halaman sinkronisasi');
  ok(/Jalankan Sinkronisasi/.test(teks(r.text)), 'kartu “Jalankan Sinkronisasi” ada');
  ok(/Perlu Dicek Manual/.test(teks(r.text)), 'kartu “Perlu Dicek Manual” ada');
  ok(/Sinkronkan sekarang/.test(teks(r.text)), 'tombol “Sinkronkan sekarang” ada');
  ok(/name="_csrf"/.test(r.text), 'form sinkronisasi membawa token CSRF');
  r = await c.req('/admin/odp/sinkron');
  const aktifSinkron = (r.text.match(/class="nav-link active"/g) || []).length;
  ok(aktifSinkron === 1, 'di halaman sinkronisasi hanya menu Sinkronisasi yang aktif', String(aktifSinkron));

  /* ------------------------------------------ 3) perbaikan otomatis nyata */
  console.log('\n== 3) Perbaikan otomatis benar-benar mengubah data ==');
  const periode = new Date().toISOString().slice(0, 10);
  const infoPel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, aktif, tanggal_daftar, created_at)
    VALUES ('SKR-P1', 'Pelanggan Sinkron ODC', '081300000951', 1, ?, ?)`).run(periode, new Date().toISOString());
  const pelId = infoPel.lastInsertRowid;
  const buatLayanan = (kode, odpId, port, odcId, status = 'aktif') => db.prepare(`INSERT INTO layanan
    (kode, pelanggan_id, odp_id, odc_id, port_odp, status, tarif, tanggal_aktif)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(kode, pelId, odpId, odcId, port, status, 100000, periode).lastInsertRowid;

  const layBaik = buatLayanan('SKR-L1', odpCkn.id, 2, odcCkn.id);
  const layYatim = buatLayanan('SKR-L2', 999999, 7, odcCkn.id);           // ODP tidak ada
  const layOdcSalah = buatLayanan('SKR-L3', odpCkn.id, 4, odcCgd.id);     // ODC tidak cocok

  db.prepare('UPDATE odp SET terpakai = 99 WHERE id = ?').run(odpCkn.id);  // cache salah
  const odpYatim = db.prepare(`INSERT INTO odp (kode, nama, odc_id, odc_port, kapasitas, port_total)
    VALUES ('SKR-YATIM', 'ODP Yatim', 999999, 4, 0, 0)`).run().lastInsertRowid;
  const odpPortYatim = db.prepare(`INSERT INTO odp (kode, nama, odc_id, odc_port, kapasitas, port_total)
    VALUES ('SKR-PORTYATIM', 'ODP Port Yatim', NULL, 5, 8, 8)`).run().lastInsertRowid;
  const odcYatim = db.prepare(`INSERT INTO odc (kode, nama, port_total, fider_id, port_fider)
    VALUES ('SKR-ODC-YATIM', 'ODC Yatim', 0, 999999, 3)`).run().lastInsertRowid;

  r = await c.req('/admin/api/odp/sinkron');
  ok(r.status === 200, 'API JSON pemeriksaan menjawab', String(r.status));
  let api = JSON.parse(r.text);
  ok(api.ok === true && Array.isArray(api.perbaikan) && Array.isArray(api.manual), 'API mengembalikan perbaikan & manual');
  const jml = (kode) => (api.perbaikan.find(x => x.kode === kode) || {}).jumlah || 0;
  ok(jml('terpakai') >= 1, 'terdeteksi: cache terpakai salah', String(jml('terpakai')));
  ok(jml('kapasitas-kosong') >= 1, 'terdeteksi: kapasitas ODP kosong', String(jml('kapasitas-kosong')));
  ok(jml('odc-hilang') >= 1, 'terdeteksi: ODP menunjuk ODC terhapus', String(jml('odc-hilang')));
  ok(jml('port-odc-yatim') >= 1, 'terdeteksi: port ODC tanpa induk', String(jml('port-odc-yatim')));
  ok(jml('fider-hilang') >= 1, 'terdeteksi: ODC menunjuk fider terhapus', String(jml('fider-hilang')));
  ok(jml('layanan-odp-hilang') >= 1, 'terdeteksi: layanan menunjuk ODP terhapus', String(jml('layanan-odp-hilang')));
  ok(jml('layanan-odc') >= 1, 'terdeteksi: ODC layanan tidak cocok dengan ODP', String(jml('layanan-odc')));

  r = await c.req('/admin/odp/sinkron');
  tok = c.csrf(r.text);
  ok(new RegExp(`Bisa dirapikan otomatis`).test(teks(r.text)), 'halaman menampilkan jumlah yang bisa dirapikan');
  ok(/Sinkronkan sekarang/.test(teks(r.text)), 'tombol sinkron siap diklik');

  r = await c.post('/admin/odp/sinkron', { _csrf: tok });
  ok(r.status === 302, 'POST sinkronisasi dialihkan kembali', String(r.status));
  const pesanSinkron = loc(r);
  ok(/\/admin\/odp\/sinkron/.test(pesanSinkron) && /ok=/.test(pesanSinkron), 'redirect ke halaman sinkron dengan pesan sukses', pesanSinkron.slice(0, 160));
  ok(/baris dirapikan/.test(pesanSinkron), 'pesan menyebut jumlah baris yang dirapikan', pesanSinkron.slice(0, 160));

  const cekOdp = (id) => db.prepare('SELECT * FROM odp WHERE id = ?').get(id);
  ok(Number(cekOdp(odpCkn.id).terpakai) === 2, 'odp.terpakai dihitung ulang dari layanan aktif',
    String(cekOdp(odpCkn.id).terpakai));
  ok(Number(cekOdp(odpYatim).kapasitas) === 8 && Number(cekOdp(odpYatim).port_total) === 8,
    'kapasitas ODP kosong diisi 8', JSON.stringify({ k: cekOdp(odpYatim).kapasitas, p: cekOdp(odpYatim).port_total }));
  ok(cekOdp(odpYatim).odc_id == null && cekOdp(odpYatim).odc_port == null, 'ODP dilepas dari ODC yang tidak ada');
  ok(cekOdp(odpPortYatim).odc_port == null, 'port ODC tanpa induk dikosongkan');
  const odcY = db.prepare('SELECT * FROM odc WHERE id = ?').get(odcYatim);
  ok(odcY.fider_id == null && odcY.port_fider == null, 'ODC dilepas dari fider yang tidak ada');
  ok(Number(odcY.port_total) === 8, 'port total ODC kosong diisi 8', String(odcY.port_total));
  const lay2 = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layYatim);
  ok(lay2.odp_id == null && lay2.port_odp == null, 'layanan dilepas dari ODP yang tidak ada');
  const lay3 = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layOdcSalah);
  ok(Number(lay3.odc_id) === Number(odcCkn.id), 'ODC layanan disamakan dengan ODC ODP-nya',
    `${lay3.odc_id} vs ${odcCkn.id}`);
  const lay1 = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layBaik);
  ok(Number(lay1.odc_id) === Number(odcCkn.id) && Number(lay1.port_odp) === 2, 'layanan yang sudah benar tidak berubah');

  /* --------------------------------- 4) bentrok port: laporan, bukan diubah */
  console.log('\n== 4) Bentrok port hanya dilaporkan (tidak diubah otomatis) ==');
  const dobelA = db.prepare(`INSERT INTO odp (kode, nama, odc_id, odc_port, kapasitas, port_total)
    VALUES ('SKR-DOBEL-A', 'ODP Dobel A', ?, 6, 8, 8)`).run(odcCkn.id).lastInsertRowid;
  const dobelB = db.prepare(`INSERT INTO odp (kode, nama, odc_id, odc_port, kapasitas, port_total)
    VALUES ('SKR-DOBEL-B', 'ODP Dobel B', ?, 6, 8, 8)`).run(odcCkn.id).lastInsertRowid;
  buatLayanan('SKR-L4', odpCkn.id, 2, odcCkn.id);   // port 2 sudah dipakai SKR-L1

  r = await c.req('/admin/api/odp/sinkron');
  api = JSON.parse(r.text);
  const man = (kode) => (api.manual.find(x => x.kode === kode) || {});
  ok(man('port-odc-ganda').jumlah >= 1, 'bentrok port ODC terdeteksi', String(man('port-odc-ganda').jumlah));
  ok(/SKR-DOBEL/.test(JSON.stringify(man('port-odc-ganda').items || [])), 'temuan menyebut ODP yang bentrok');
  ok(/\/admin\/odc\//.test(JSON.stringify(man('port-odc-ganda').items || [])), 'temuan menautkan ke halaman ODC');
  ok(man('port-layanan-ganda').jumlah >= 1, 'bentrok port ODP (dua layanan) terdeteksi', String(man('port-layanan-ganda').jumlah));

  r = await c.req('/admin/odp/sinkron');
  tok = c.csrf(r.text);
  ok(/Perlu Dicek Manual/.test(teks(r.text)) && /Dua ODP memakai port ODC yang sama/.test(teks(r.text)),
    'halaman menampilkan daftar perlu dicek manual');
  await c.post('/admin/odp/sinkron', { _csrf: tok });
  ok(Number(cekOdp(dobelA).odc_port) === 6 && Number(cekOdp(dobelB).odc_port) === 6,
    'port ODC yang bentrok TIDAK dipindah otomatis');
  ok(Number(cekOdp(odpCkn.id).terpakai) === 3, 'cache terpakai tetap dihitung ulang dengan benar setelah bentrok',
    String(cekOdp(odpCkn.id).terpakai));

  /* ------------------------------------------------- 5) idempoten & catatan */
  console.log('\n== 5) Aman dijalankan berulang & catatan terakhir ==');
  r = await c.req('/admin/odp/sinkron');
  tok = c.csrf(r.text);
  r = await c.post('/admin/odp/sinkron', { _csrf: tok });
  ok(/0 baris dirapikan/.test(loc(r)), 'putaran kedua tidak mengubah apa pun (idempoten)', loc(r).slice(0, 200));

  const setTerakhir = db.prepare("SELECT value FROM settings WHERE key='sinkron.odp_terakhir'").get();
  ok(setTerakhir && !!setTerakhir.value, 'waktu sinkronisasi terakhir tersimpan', setTerakhir && setTerakhir.value);
  const setPesan = db.prepare("SELECT value FROM settings WHERE key='sinkron.odp_pesan'").get();
  ok(setPesan && /baris dirapikan/.test(setPesan.value), 'ringkasan sinkronisasi tersimpan', setPesan && setPesan.value);
  r = await c.req('/admin/odp/sinkron');
  ok(/Sinkronisasi terakhir/.test(teks(r.text)), 'halaman menampilkan waktu sinkronisasi terakhir');

  /* ------------------------------------------------------ 6) izin & CSRF */
  console.log('\n== 6) Izin & keamanan ==');
  r = await c.req('/admin/pengguna/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Kasir ODC', username: 'kasirodc', password: 'kasir123456',
    role: 'kasir', email: '', telepon: '', jabatan: '', gaji_pokok: '0', aktif: '1'
  });
  const ck = client();
  await ck.post('/login', { username: 'kasirodc', password: 'kasir123456' });
  r = await ck.req('/admin/odp/sinkron');
  ok(r.status === 403, 'role tanpa izin jaringan ditolak membuka sinkronisasi', String(r.status));
  ok(/izin/i.test(teks(r.text)), 'halaman penolakan menyebut izin', teks(r.text).slice(0, 120));
  r = await ck.post('/admin/odp/sinkron', { lingkup: 'x' });
  ok(r.status === 403 || r.status === 401, 'POST tanpa izin ditolak', String(r.status));

  r = await c.post('/admin/odp/sinkron', {});
  ok(r.status === 403, 'POST tanpa CSRF ditolak', String(r.status));

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

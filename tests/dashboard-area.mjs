// Uji 2 permintaan:
//  1) Dashboard baru: kartu KPI Total Pelanggan / Total Layanan / Pelanggan Baru
//     Bulan Ini / Layanan Isolir yang SEMUA dapat diklik menuju datanya,
//     grafik pelanggan baru tahunan, donut komposisi status layanan,
//     kesehatan layanan, dan tabel pelanggan terbaru.
//  2) Cakupan area: kolom paket, alamat, layanan, total ODC, total ODP, publik,
//     operator, koordinat + aksi Kelola operator / edit / hapus, dengan setiap
//     angka menaut ke data yang dituju (layanan per area, ODC/ODP per area).
//
// Butuh DB bersih di luar folder app:
//   BC_DATA_DIR=.../.tda TEST_BASE=http://127.0.0.1:6101 node tests/dashboard-area.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = process.env.TEST_BASE || 'http://127.0.0.1:6101';
if (!process.env.BC_DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;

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
    return { status: res.status, text: await res.text(), loc: decodeURIComponent(res.headers.get('location') || '') };
  }
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  const csrf = (html) => (/_csrf" value="([^"]+)"/.exec(html) || [])[1];
  return { req, post, csrf };
}

const hari = new Date().toISOString().slice(0, 10);
const bulanIni = hari.slice(0, 7);
const tahunIni = hari.slice(0, 4);
const bulanLalu = (() => {
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
})();

async function run() {
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);

  /* -------------------------------------------------- data uji */
  const paket = db.prepare('SELECT id, nama FROM paket ORDER BY id LIMIT 1').get();
  const statusAktif = db.prepare("SELECT id FROM status_pelanggan WHERE lower(nama)='aktif'").get();
  // Area dibuat lewat form (bukan SQL langsung) supaya otomatisasi operator ikut diuji.
  let rArea = await c.req('/admin/area/baru');
  const tokArea = c.csrf(rArea.text);
  await c.post('/admin/area', {
    _csrf: tokArea, kode_area: 'UJI-01', nama: 'Area Uji', alamat: 'Jl. Uji 1',
    koordinat: '-6.9,107.6', operator: 'Tim Uji', publik: '1', aktif: '1'
  });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='UJI-01'").get().id;
  // 3 pelanggan bulan ini, 1 pelanggan bulan lalu
  const buatPel = (nama, periode) => {
    const id = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, area_id, status_id, tanggal_daftar, aktif, created_at)
      VALUES (?,?,?,?,?,?,?,1,?)`).run(nama.toLowerCase().replace(/\s/g, ''), nama, `08${Math.floor(Math.random() * 1e9)}`,
      'Jl. Uji', areaId, statusAktif ? statusAktif.id : null, `${periode}-05`, new Date().toISOString()).lastInsertRowid;
    db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, area_id, tarif, tanggal_aktif, jatuh_tempo, status)
      VALUES (?,?,?,?,150000,?,10,'aktif')`).run(`uji${id}`, id, paket.id, areaId, hari);
    return id;
  };
  buatPel('Pelanggan Baru Satu', bulanIni);
  buatPel('Pelanggan Baru Dua', bulanIni);
  const pelIsolir = buatPel('Pelanggan Isolir', bulanIni);
  buatPel('Pelanggan Lama', bulanLalu);
  db.prepare("UPDATE layanan SET status='isolir' WHERE pelanggan_id = ?").run(pelIsolir);
  require('../src/lib/isolir-riwayat.js').catat({
    pelanggan_id: pelIsolir, layanan_id: db.prepare('SELECT id FROM layanan WHERE pelanggan_id=?').get(pelIsolir).id,
    jenis: 'isolir', alasan: 'Uji dashboard', user: 'tester'
  });

  /* =========================================== 1) DASHBOARD */
  console.log('\n== Dashboard: kartu KPI yang dapat diklik ==');
  r = await c.req('/admin');
  ok(r.status === 200, 'dashboard 200', String(r.status));
  const html = r.text;
  const totalPelanggan = db.prepare('SELECT COUNT(*) AS c FROM pelanggan').get().c;
  const totalLayanan = db.prepare('SELECT COUNT(*) AS c FROM layanan').get().c;
  const baruBulanIni = db.prepare('SELECT COUNT(*) AS c FROM pelanggan WHERE substr(tanggal_daftar,1,7)=?').get(bulanIni).c;
  const jumlahIsolir = db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE status='isolir'").get().c;
  const lunasBulanIni = db.prepare(`SELECT COUNT(DISTINCT layanan_id) AS c FROM tagihan
    WHERE periode = ? AND status = 'lunas'`).get(bulanIni).c;

  /* Markup kartu KPI kini membawa atribut tambahan `data-live="…"` (angka
     diperbarui otomatis lewat WebSocket), jadi atribut setelah class harus
     diizinkan: `<strong class="kpi-value"[^>]*>`. */
  const kartu = [...html.matchAll(/<a class="stat-card kpi-card kpi-link" href="([^"]+)"[^>]*>\s*<span class="kpi-label">([^<]+)<\/span>\s*<strong class="kpi-value"[^>]*>([^<]+)<\/strong>/g)]
    .map(m => ({ href: m[1], label: m[2].trim(), nilai: m[3].trim() }));
  ok(kartu.length === 5, 'lima kartu KPI berupa tautan (' + kartu.length + ')', JSON.stringify(kartu.map(k => k.label)));
  const cari = (label) => kartu.find(k => k.label === label);
  ok(!!cari('Total Pelanggan'), 'kartu Total Pelanggan ada');
  ok(!!cari('Total Layanan'), 'kartu Total Layanan ada');
  ok(!!cari('Pelanggan Baru Bulan Ini'), 'kartu Pelanggan Baru Bulan Ini ada');
  ok(!!cari('Layanan Isolir'), 'kartu Layanan Isolir ada');
  ok(!!cari('Total Layanan Lunas'), 'kartu Total Layanan Lunas ada');
  ok(cari('Total Pelanggan').href === '/admin/pelanggan', 'Total Pelanggan → data pelanggan');
  ok(cari('Total Layanan').href === '/admin/layanan', 'Total Layanan → semua layanan');
  ok(cari('Pelanggan Baru Bulan Ini').href === `/admin/pelanggan?daftar=${bulanIni}`, 'Pelanggan Baru → data pelanggan baru bulan ini');
  ok(cari('Layanan Isolir').href === '/admin/isolir', 'Layanan Isolir → semua data isolir');
  ok(cari('Total Layanan Lunas').href === `/admin/layanan?lunas=${bulanIni}`,
    'Total Layanan Lunas → daftar layanan lunas bulan ini', cari('Total Layanan Lunas').href);
  ok(cari('Total Layanan Lunas').nilai === String(lunasBulanIni),
    'angka Total Layanan Lunas sesuai data', `${cari('Total Layanan Lunas').nilai} vs ${lunasBulanIni}`);
  ok(cari('Total Pelanggan').nilai === String(totalPelanggan), 'angka Total Pelanggan sesuai data', cari('Total Pelanggan').nilai);
  ok(cari('Total Layanan').nilai === String(totalLayanan), 'angka Total Layanan sesuai data', cari('Total Layanan').nilai);
  ok(cari('Pelanggan Baru Bulan Ini').nilai === String(baruBulanIni), 'angka Pelanggan Baru sesuai data');
  ok(cari('Layanan Isolir').nilai === String(jumlahIsolir), 'angka Layanan Isolir sesuai data');

  console.log('\n== Dashboard: grafik, donut, kesehatan, pelanggan terbaru ==');
  ok(/class="dash-tabs"/.test(html), 'tab modul tampil');
  const tab = [...html.matchAll(/class="dash-tab[^"]*" href="[^"]+">([^<]+)</g)].map(m => m[1]);
  ok(tab.length >= 6, 'tab modul lengkap (' + tab.join(', ') + ')');
  ok(/Pelanggan Baru Tahunan/.test(html) && /name="tahun"/.test(html), 'grafik pelanggan baru tahunan + pemilih tahun');
  ok((html.match(/class="dchart-col"/g) || []).length === 12, 'grafik 12 bulan');
  ok((html.match(/class="donut-seg"/g) || []).length === 4, 'donut 4 segmen status');
  ok(/Komposisi Status Layanan/.test(html), 'judul donut komposisi status');
  ['Aktif', 'Isolir', 'Menunggu', 'Non Aktif'].forEach(l => ok(new RegExp('dl-name">' + l + '<').test(html), 'legenda donut: ' + l));
  ok(/Buka Data Pelanggan/.test(html), 'tombol Buka Data Pelanggan di panel donut');
  ok(/Kesehatan Layanan/.test(html), 'panel kesehatan layanan');
  ok(/Aktif Billing/.test(html) && /Layanan Non Aktif Billing/.test(html) && /Pelanggan Baru Bulan Lalu/.test(html),
    'tiga baris kesehatan layanan lama tetap ada');
  ok((html.match(/class="kes-row"/g) || []).length === 5, 'kesehatan layanan 5 baris (termasuk lunas/belum lunas)');
  ok(/Lunas Bulan Ini/.test(html) && /Belum Lunas Bulan Ini/.test(html), 'baris status pembayaran layanan tampil');
  ok((html.match(/class="pay-row"/g) || []).length === 2, 'status pembayaran periode berjalan di kartu donut');
  ok(/Pelanggan Terbaru/.test(html), 'tabel pelanggan terbaru');
  ok((html.match(/No\. HP/g) || []).length >= 1, 'kolom No. HP pada pelanggan terbaru');
  ok(/Scan Kartu/.test(html), 'tombol Scan Kartu');

  // filter pelanggan per bulan benar-benar menyaring
  r = await c.req(`/admin/pelanggan?daftar=${bulanIni}`);
  ok(r.status === 200 && new RegExp(`${baruBulanIni} pelanggan terdaftar pada`).test(r.text), 'daftar pelanggan tersaring per bulan', String(r.status));
  ok(!/Pelanggan Lama/.test(r.text), 'pelanggan bulan lalu tidak ikut tampil');

  /* halaman data isolir */
  console.log('\n== Data isolir semua pelanggan ==');
  r = await c.req('/admin/isolir');
  ok(r.status === 200 && /Data Isolir Semua Pelanggan/.test(r.text), 'halaman /admin/isolir 200', String(r.status));
  ok(/name="jenis"/.test(r.text) && /name="periode"/.test(r.text) && /name="area"/.test(r.text), 'filter jenis/periode/area tersedia');
  ok(new RegExp(`/admin/pelanggan/${pelIsolir}/isolir`).test(r.text), 'baris isolir menaut ke semua isolir pelanggan');
  ok(/Export CSV/.test(r.text), 'export data isolir tersedia');
  r = await c.req('/admin/isolir?jenis=isolir&periode=' + bulanIni);
  ok(r.status === 200, 'filter data isolir 200', String(r.status));

  /* =========================================== 2) CAKUPAN AREA */
  console.log('\n== Cakupan area: kolom & angka yang menaut ==');
  r = await c.req('/admin/area');
  ok(r.status === 200, 'halaman cakupan area 200', String(r.status));
  const header = [...r.text.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map(m => m[1].trim());
  ['Kode Area', 'Nama', 'Paket', 'Alamat', 'Layanan', 'ODC', 'ODP', 'Publik', 'Operator', 'Koordinat']
    .forEach(l => ok(header.includes(l), 'kolom "' + l + '" tampil', JSON.stringify(header)));
  ok(/Kelola operator/.test(r.text), 'aksi Kelola operator tersedia');
  ok(/title="Edit area"/.test(r.text), 'aksi edit area tersedia');
  ok(/title="Hapus area"/.test(r.text), 'aksi hapus area tersedia');
  ok(new RegExp(`href="/admin/layanan\\?area=${areaId}"`).test(r.text), 'angka layanan menaut ke daftar layanan area');
  ok(new RegExp(`href="/admin/odp\\?area=${areaId}&(?:amp;)?tab=odc"`).test(r.text), 'angka ODC menaut ke data ODC area');
  ok(new RegExp(`href="/admin/odp\\?area=${areaId}&(?:amp;)?tab=odp"`).test(r.text), 'angka ODP menaut ke data ODP area');
  ok(/google\.com\/maps\?q=/.test(r.text), 'koordinat menaut ke peta');
  ok(new RegExp(`href="/admin/area/${areaId}/operator"`).test(r.text), 'tautan kelola operator per area');
  ok(new RegExp(`/admin/area/${areaId}/edit`).test(r.text), 'tautan edit per area');
  ok(new RegExp(`/admin/area/${areaId}/hapus`).test(r.text), 'tautan hapus per area');
  ok(new RegExp(paket.nama).test(r.text), 'nama paket tampil di kolom Paket');

  /* angka kartu ringkasan area juga menaut */
  ok(/href="\/admin\/odp\?tab=odc"/.test(r.text) && /href="\/admin\/odp\?tab=odp"/.test(r.text), 'kartu Total ODC/ODP menaut ke daftar perangkat');
  ok(/href="\/admin\/area\?publik=1"/.test(r.text), 'kartu area publik menaut ke filter publik');

  console.log('\n== ODC/ODP per area + master operator ==');
  tok = c.csrf(r.text);
  await c.post('/admin/odc', { _csrf: tok, kode: 'ODC-UJI', nama: 'ODC Uji', area_id: String(areaId), port_total: '48' });
  await c.post('/admin/odp', { _csrf: tok, kode: 'ODP-UJI', nama: 'ODP Uji', area_id: String(areaId), kapasitas: '8' });
  r = await c.req('/admin/area');
  ok(new RegExp(`href="/admin/odp\\?area=${areaId}&(?:amp;)?tab=odc"[^>]*>1<`).test(r.text), 'total ODC area menghitung data nyata');
  r = await c.req(`/admin/odp?area=${areaId}&tab=odc`);
  ok(r.status === 200 && /ODC-UJI/.test(r.text) && !/<h2>ODP<\/h2>/.test(r.text), 'tab=odc hanya menampilkan ODC', String(r.status));
  r = await c.req(`/admin/odp?area=${areaId}&tab=odp`);
  ok(r.status === 200 && /ODP-UJI/.test(r.text) && !/<h2>ODC<\/h2>/.test(r.text), 'tab=odp hanya menampilkan ODP', String(r.status));

  r = await c.req(`/admin/area/${areaId}/operator`);
  ok(r.status === 200 && /Kelola Operator Area/.test(r.text), 'halaman kelola operator area 200', String(r.status));
  ok(/Tim Uji/.test(r.text), 'operator dari form area otomatis masuk master');
  const tokOp = c.csrf(r.text);

  // operator baru lewat master, lalu ditetapkan ke area
  let rMaster = await c.req('/admin/operator');
  let tokMaster = c.csrf(rMaster.text);
  await c.post('/admin/operator', { _csrf: tokMaster, nama: 'Joko Operator', telepon: '0811', aktif: '1' });
  const joko = db.prepare("SELECT id FROM operator WHERE nama='Joko Operator'").get();
  ok(!!joko, 'operator baru tersedia di master');
  r = await c.post(`/admin/area/${areaId}/operator`, { _csrf: tokOp, operator_id: String(joko.id), peran: 'teknisi', utama: '1' });
  ok(/ditetapkan/.test(r.loc), 'operator ditetapkan ke area', r.loc);
  r = await c.req(`/admin/area/${areaId}/operator`);
  ok(/teknisi/.test(r.text), 'peran operator tersimpan');
  r = await c.post(`/admin/area/${areaId}/operator/baru`, { _csrf: tokOp, nama: 'Sari Lapangan', telepon: '0899', peran: 'operator' });
  ok(/ditambahkan/.test(r.loc), 'tambah operator baru dari halaman area', r.loc);
  r = await c.req(`/admin/area/${areaId}`);
  ok(/Sari Lapangan/.test(r.text), 'operator tampil di detail area');
  ok(/ODC di Area Ini/.test(r.text) && /Paket Terpakai/.test(r.text), 'detail area menampilkan ODC & paket');

  r = await c.req('/admin/operator');
  ok(r.status === 200 && /Kelola Operator/.test(r.text), 'halaman master operator 200', String(r.status));
  tok = c.csrf(r.text);
  r = await c.post('/admin/operator', { _csrf: tok, nama: 'Budi Teknisi', jabatan: 'Teknisi', telepon: '0812', wilayah: 'Bandung', aktif: '1' });
  ok(/ditambahkan/.test(r.loc), 'operator baru ditambahkan', r.loc);
  r = await c.req('/admin/operator');
  const opEdit = (/\<a href="\/admin\/operator\/(\d+)\/edit"/.exec(r.text) || [])[1];
  ok(!!opEdit, 'tautan edit operator ada');
  r = await c.req(`/admin/operator/${opEdit}/edit`);
  ok(r.status === 200, 'form edit operator 200', String(r.status));
  tok = c.csrf(r.text);
  r = await c.post(`/admin/operator/${opEdit}`, { _csrf: tok, nama: 'Budi Teknisi', jabatan: 'Koordinator', telepon: '0813', aktif: '1' });
  ok(/diperbarui/.test(r.loc), 'operator diperbarui', r.loc);
  r = await c.post(`/admin/operator/${opEdit}/hapus`, { _csrf: tok });
  ok(/dihapus/.test(r.loc), 'operator dihapus', r.loc);

  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal: ' + errors.join(' | ')); process.exit(1); }
}

run().catch((err) => { console.error(err); process.exit(1); });

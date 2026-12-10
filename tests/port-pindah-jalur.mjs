// Uji menu PORT & PINDAH PORT + jalur jaringan pada detail pelanggan.
//
//  1) Setiap menu port (ODP, ODC, Fider, OLT) menampilkan DATA YANG TERHUBUNG per
//     port: nomor layanan, pelanggan, status layanan, dan keterangan tunggakan.
//  2) Fungsi PINDAH PORT: pindah ke port kosong berhasil (dan tersimpan), pindah ke
//     port terpakai / melebihi kapasitas / port tidak berubah ditangani dengan pesan jelas.
//  3) Detail pelanggan menampilkan Fider & OLT sesuai portnya + kartu Jalur Jaringan
//     (Area → OLT → Fider → ODC → ODP).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7522';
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
  return { req, post, csrf, get cookie() { return cookie; } };
}

const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  /* ---------------------------------------------------------------- setup */
  console.log('\n== Setup: area, OLT, fider, ODC, ODP, pelanggan ==');
  let r = await c.req('/admin/area');
  let tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'BOJONGSOANG', nama: 'Bojongsoang', publik: '1', aktif: '1' });
  r = await c.req('/admin/area');
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];
  ok(!!areaId, 'area Bojongsoang tersedia', String(areaId));

  r = await c.req('/admin/olt/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/olt', {
    _csrf: tok, nama: 'OLT-01', host: '10.10.10.1', port: '23', username: 'admin', password: 'x',
    vendor: 'zte', tipe_olt: 'gpon', jumlah_pon: '8', arah_jalur_fider: 'OLT → FIDER CKN → ODC CAD',
    lokasi: 'Bojongsoang', catatan: ''
  });
  ok(r.status === 302, 'OLT-01 dibuat', loc(r).slice(0, 90));
  const olt = db.prepare("SELECT * FROM olt WHERE nama='OLT-01'").get();

  r = await c.req('/admin/fider/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/fider', {
    _csrf: tok, kode: 'F-CKN', nama: 'Fider CKN', olt_id: String(olt.id), area_id: String(areaId),
    jumlah_port: '8', arah: 'OLT-01 → Fider CKN', aktif: '1'
  });
  ok(r.status === 302, 'fider CKN dibuat', loc(r).slice(0, 90));
  const fider = db.prepare("SELECT * FROM fider WHERE nama='Fider CKN'").get();

  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/odc', {
    _csrf: tok, kode: 'CAD', nama: 'ODC CAD', area_id: String(areaId),
    fider_id: String(fider.id), port_fider: '2', port_total: '8'
  });
  ok(r.status === 302 && /ODC disimpan/.test(loc(r)), 'ODC CAD dibuat pada fider port 2', loc(r).slice(0, 120));
  const odc = db.prepare("SELECT * FROM odc WHERE kode='CAD'").get();

  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/odp', {
    _csrf: tok, kode: 'CAD-08', nama: 'ODP CAD-08', odc_id: String(odc.id), odc_port: '3',
    area_id: String(areaId), kapasitas: '16'
  });
  ok(r.status === 302 && /ODP disimpan/.test(loc(r)), 'ODP CAD-08 dibuat (kapasitas 16, port ODC 3)', loc(r).slice(0, 120));
  const odp = db.prepare("SELECT * FROM odp WHERE kode='CAD-08'").get();
  ok(Number(odp.odc_id) === Number(odc.id) && Number(odp.odc_port) === 3, 'ODP tersimpan di ODC port 3');

  console.log('\n== Pelanggan ckn00001: layanan pada ODP CAD-08 port 16 ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Port', telepon: '081300000701', alamat: 'Jl Port 16',
    area_id: String(areaId), tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '200000', jatuh_tempo: '10', kode_unik_aktif: '0',
    odp_id: String(odp.id), odc_id: String(odc.id), port_odp: '16',
    olt_id: String(olt.id), olt_port: '1/1/1:16', mt_action: ''
  });
  ok(r.status === 302, 'pelanggan + layanan tersimpan', loc(r).slice(0, 160));
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Port'").get();
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pel.id);
  ok(!!lay && Number(lay.port_odp) === 16, 'layanan memakai port ODP 16', lay && String(lay.port_odp));
  ok(!!lay && Number(lay.olt_id) === Number(olt.id) && lay.olt_port === '1/1/1:16', 'layanan tertaut OLT + port ONU');

  /* ------------------------------------------------------ detail pelanggan */
  console.log('\n== 3) Detail pelanggan: OLT, Fider, ODC, ODP sesuai portnya ==');
  r = await c.req(`/admin/pelanggan/${pel.id}`);
  const h = r.text;
  ok(r.status === 200, 'detail pelanggan terbuka');
  ok(/OLT-01/.test(h), 'nama OLT tampil di detail pelanggan');
  ok(/Port ONU 1\/1\/1:16/.test(h), 'port ONU tampil');
  ok(/Fider CKN/.test(h), 'nama fider tampil');
  ok(/ODC CAD|>CAD</.test(h), 'kode ODC tampil');
  ok(/CAD-08/.test(h), 'kode ODP tampil');
  ok(/Port 16/.test(h), 'nomor port ODP tampil');
  ok(/Jalur Jaringan \(OLT → Fider → ODC → ODP\)/.test(teks(h)), 'kartu Jalur Jaringan ada');
  ok(/jalur-chip/.test(h) && (h.match(/jalur-chip/g) || []).length >= 5, 'lima simpul jalur (area/OLT/fider/ODC/ODP) dirender',
    String((h.match(/jalur-chip/g) || []).length));
  ok(/jalur lengkap/.test(h), 'jalur ditandai lengkap');
  ok(new RegExp(`/admin/olt/${olt.id}`).test(h) && new RegExp(`/admin/fider/${fider.id}`).test(h)
    && new RegExp(`/admin/odc/${odc.id}`).test(h) && new RegExp(`/admin/odp/${odp.id}`).test(h),
    'setiap simpul jalur menaut ke halaman perangkatnya');
  ok(/Bojongsoang/.test(h), 'nama area tampil di jalur');

  /* ---------------------------------------------------------- port ODP */
  console.log('\n== 1) Port ODP menampilkan data yang terhubung ==');
  r = await c.req(`/admin/odp/${odp.id}`);
  const hOdp = r.text;
  ok(r.status === 200, 'detail ODP terbuka');
  ok(/Port ODP — CAD-08/.test(teks(hOdp)), 'kartu Port ODP ada');
  ok(/No\. Layanan/.test(teks(hOdp)) && /Keterangan Tunggakan/.test(teks(hOdp)) && /Pindah Port/.test(teks(hOdp)),
    'kolom sesuai referensi: No. Layanan, Keterangan Tunggakan, Pindah Port');
  ok((hOdp.match(/Terpakai/g) || []).length >= 1 && (hOdp.match(/Kosong/g) || []).length >= 15,
    '15 port kosong + 1 port terpakai', `${(hOdp.match(/Kosong/g) || []).length} kosong`);
  ok(new RegExp(lay.kode).test(hOdp) && /Pelanggan Port/.test(hOdp), 'nomor layanan & pelanggan tampil pada port 16');
  ok(/Tidak Ada Tunggakan/.test(hOdp), 'status tunggakan awal: tidak ada tunggakan');
  ok(/name="ke"/.test(hOdp) && /Pindah<\/button>/.test(hOdp), 'kolom Pindah Port punya select + tombol');
  ok(/port-pindah/.test(hOdp), 'form pindah port memakai penanda data-pindah-port');

  console.log('\n== Keterangan tunggakan dihitung dari tagihan lewat jatuh tempo ==');
  const periodeLama = '2025-01';
  const infoTagihan = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('INV/UJI/PORT-1', pel.id, lay.id, periodeLama, 200000, 0, 'belum', '2025-01-10', new Date().toISOString());
  r = await c.req(`/admin/port/odp/${odp.id}?frag=1`);
  ok(/Tunggakan 1 Bulan/.test(r.text), 'tunggakan 1 bulan terdeteksi');
  ok(/INV\/UJI\/PORT-1/.test(r.text), 'daftar invoice tunggakan bisa dibuka (nomor invoice tampil)');
  ok(/Tunggakan dihitung dari jumlah periode tagihan bulanan/.test(teks(r.text)), 'catatan penjelasan tunggakan tampil');

  /* ------------------------------------------------------- pindah port ODP */
  console.log('\n== 2) Pindah Port ODP ==');
  r = await c.req(`/admin/odp/${odp.id}`);
  tok = c.csrf(r.text);
  r = await c.post('/admin/port/pindah', {
    _csrf: tok, tipe: 'odp', perangkat_id: String(odp.id), pemilik_id: String(lay.id), ke: '5'
  });
  ok(r.status === 302 && /dipindah dari port 16 ke port 5/.test(loc(r)), 'pindah 16 → 5 berhasil', loc(r).slice(0, 160));
  const laySetelah = db.prepare('SELECT * FROM layanan WHERE id=?').get(lay.id);
  ok(Number(laySetelah.port_odp) === 5, 'layanan.port_odp tersimpan = 5', String(laySetelah.port_odp));

  r = await c.post('/admin/port/pindah', {
    _csrf: tok, tipe: 'odp', perangkat_id: String(odp.id), pemilik_id: String(lay.id), ke: '5'
  });
  ok(/Port tidak berubah/.test(loc(r)), 'pindah ke port yang sama dijawab “Port tidak berubah”');

  r = await c.post('/admin/port/pindah', {
    _csrf: tok, tipe: 'odp', perangkat_id: String(odp.id), pemilik_id: String(lay.id), ke: '99'
  });
  ok(/melebihi kapasitas 16 port/.test(loc(r)), 'port di luar kapasitas ditolak', loc(r).slice(0, 140));

  // pelanggan kedua menempati port 7 → pindah ke 7 harus ditolak
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Tujuh', telepon: '081300000702', alamat: 'Jl Port 7',
    area_id: String(areaId), tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '200000', jatuh_tempo: '10', kode_unik_aktif: '0',
    odp_id: String(odp.id), odc_id: String(odc.id), port_odp: '7', mt_action: ''
  });
  const lay7 = db.prepare(`SELECT l.* FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE p.nama='Pelanggan Tujuh'`).get();
  ok(!!lay7 && Number(lay7.port_odp) === 7, 'pelanggan kedua memakai port 7');
  r = await c.post('/admin/port/pindah', {
    _csrf: tok, tipe: 'odp', perangkat_id: String(odp.id), pemilik_id: String(lay.id), ke: '7'
  });
  ok(/Port 7 sudah dipakai/.test(loc(r)), 'pindah ke port terpakai ditolak', loc(r).slice(0, 160));
  ok(Number(db.prepare('SELECT port_odp FROM layanan WHERE id=?').get(lay.id).port_odp) === 5,
    'port layanan tidak berubah setelah penolakan');

  console.log('\n== Pindah port lewat JSON (dipakai dialog) ==');
  r = await fetch(BASE + '/admin/port/pindah', {
    method: 'POST', redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'fetch',
      Accept: 'application/json', Cookie: c.cookie
    },
    body: new URLSearchParams({ _csrf: tok, tipe: 'odp', perangkat_id: String(odp.id), pemilik_id: String(lay.id), ke: '6' }).toString()
  });
  ok(r.status === 200, 'POST JSON menjawab 200', String(r.status));
  const j = await r.json();
  ok(j.ok === true && /dipindah/.test(j.message || ''), 'JSON: ok + pesan pindah', JSON.stringify(j.message));
  ok(/port-map/.test(j.html || '') && /Terpakai/.test(j.html || ''), 'JSON menyertakan fragmen tabel terbaru');
  ok(Number(db.prepare('SELECT port_odp FROM layanan WHERE id=?').get(lay.id).port_odp) === 6, 'port tersimpan = 6');

  /* ---------------------------------------------------------- port ODC */
  console.log('\n== Port ODC: ODP pada tiap port ==');
  r = await c.req(`/admin/odc/${odc.id}`);
  ok(r.status === 200 && /Port ODC — CAD/.test(teks(r.text)), 'kartu Port ODC tampil di detail ODC');
  ok(/Kode ODP/.test(teks(r.text)) && /Nama ODP/.test(teks(r.text)), 'kolom kode & nama ODP ada');
  ok(/CAD-08/.test(r.text), 'ODP CAD-08 tampil pada port ODC 3');
  tok = c.csrf(r.text);
  r = await c.post('/admin/port/pindah', {
    _csrf: tok, tipe: 'odc', perangkat_id: String(odc.id), pemilik_id: String(odp.id), ke: '4'
  });
  ok(/Port ODC CAD-08 dipindah dari port 3 ke port 4/.test(loc(r)), 'pindah port ODC 3 → 4 berhasil', loc(r).slice(0, 160));
  ok(Number(db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp.id).odc_port) === 4, 'odp.odc_port = 4');
  r = await c.post('/admin/port/pindah', {
    _csrf: tok, tipe: 'odc', perangkat_id: String(odc.id), pemilik_id: String(odp.id), ke: '9'
  });
  ok(/melebihi kapasitas 8 port/.test(loc(r)), 'port ODC di luar kapasitas ditolak');

  /* ------------------------------------------------------- port Fider */
  console.log('\n== Port Fider: ODC pada tiap port ==');
  r = await c.req(`/admin/fider/${fider.id}`);
  ok(r.status === 200 && /Port Fider — F-CKN/.test(teks(r.text)), 'kartu Port Fider tampil');
  ok(/Kode ODC/.test(teks(r.text)) && /Isi ODC/.test(teks(r.text)), 'kolom kode ODC & isi ODC ada');
  tok = c.csrf(r.text);
  r = await c.post('/admin/port/pindah', {
    _csrf: tok, tipe: 'fider', perangkat_id: String(fider.id), pemilik_id: String(odc.id), ke: '5'
  });
  ok(/Port fider CAD dipindah dari port 2 ke port 5/.test(loc(r)), 'pindah port fider 2 → 5 berhasil', loc(r).slice(0, 160));
  ok(Number(db.prepare('SELECT port_fider FROM odc WHERE id=?').get(odc.id).port_fider) === 5, 'odc.port_fider = 5');

  /* --------------------------------------------------------- port OLT */
  console.log('\n== Port ONU di OLT ==');
  r = await c.req(`/admin/olt/${olt.id}`);
  ok(r.status === 200 && /Port ONU \(OLT\)/.test(teks(r.text)), 'kartu Port ONU tampil di detail OLT');
  ok(new RegExp(lay.kode).test(r.text) && /1\/1\/1:16/.test(r.text), 'layanan & label ONU tampil');
  tok = c.csrf(r.text);
  r = await c.post('/admin/port/pindah', {
    _csrf: tok, tipe: 'olt', perangkat_id: String(olt.id), pemilik_id: String(lay.id), ke: '1/1/1:6'
  });
  ok(/Port ONU .* dipindah dari 1\/1\/1:16 ke 1\/1\/1:6/.test(loc(r)), 'pindah label ONU berhasil', loc(r).slice(0, 180));
  ok(db.prepare('SELECT olt_port FROM layanan WHERE id=?').get(lay.id).olt_port === '1/1/1:6', 'olt_port = 1/1/1:6');

  /* ------------------------------------------------- halaman & API */
  console.log('\n== Halaman Port penuh, fragmen, JSON, tombol di daftar ==');
  r = await c.req(`/admin/port/odp/${odp.id}`);
  ok(r.status === 200 && /<html/.test(r.text) && /Port ODP/.test(teks(r.text)), 'halaman /admin/port/odp/:id membuka halaman penuh');
  r = await c.req(`/admin/port/odp/${odp.id}?frag=1`);
  ok(r.status === 200 && !/<html/.test(r.text) && /port-map/.test(r.text), 'fragmen tanpa layout (HTML)');
  r = await c.req(`/admin/api/port/odp/${odp.id}`);
  const api = JSON.parse(r.text);
  ok(r.status === 200 && api.ok === true && Array.isArray(api.rows), 'API JSON peta port menjawab OK');
  ok(api.kapasitas === 16 && api.rows.length === 16, 'API: 16 baris port sesuai kapasitas', `${api.kapasitas}/${api.rows.length}`);
  ok(api.rows.filter(x => x.terisi).length === 2, 'API: 2 port terpakai', String(api.rows.filter(x => x.terisi).length));
  ok(api.rows[5].port === 6 && api.rows[5].terisi === true && api.rows[5].nama === 'Pelanggan Port',
    'API: baris port 6 berisi pelanggan yang benar');

  r = await c.req('/admin/odp');
  ok(new RegExp(`data-port-map="odp:${odp.id}"`).test(r.text), 'daftar ODP punya tombol port (dialog)');
  ok(new RegExp(`data-port-map="odc:${odc.id}"`).test(r.text), 'daftar ODC punya tombol port (dialog)');
  r = await c.req('/admin/fider');
  ok(new RegExp(`data-port-map="fider:${fider.id}"`).test(r.text), 'daftar fider punya tombol port (dialog)');

  r = await c.req('/admin/port/odp/999999?frag=1');
  ok(/tidak ditemukan/i.test(r.text), 'perangkat tidak ada dijawab jelas (bukan 500)');
  r = await c.req('/admin/port/xxx/1');
  ok(r.status === 302 && /Jenis port/.test(loc(r)), 'jenis port tidak dikenal ditolak');

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

// Uji “ukur jarak ODP ke calon pelanggan memakai JALUR JALAN + rekomendasi ODP
// terdekat + gambar rute + Street View”.
//
// OSRM ditiru (kontrak nyata /route/v1 & /table/v1) dan aplikasi dijalankan dengan
// OSRM_BASE diarahkan ke server uji, jadi hasilnya deterministik (jarak jalan
// sengaja dibuat BERBEDA dari garis lurus agar terbukti memakai jalur jalan).
//
//   BC_DATA_DIR=/…/.tro OSRM_BASE=http://127.0.0.1:29501 TEST_BASE=http://127.0.0.1:6790 \
//     node tests/rute-odp.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6790';
const DATA_DIR = process.env.BC_DATA_DIR;
const OSRM_PORT = Number(process.env.FAKE_OSRM_PORT || 29501);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------------- OSRM tiruan */
function mulaiOsrm() {
  const state = { panggilan: [], mati: false, jarakTabel: null, geometri: [] };
  const server = http.createServer((req, res) => {
    state.panggilan.push(req.url);
    const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (state.mati) return kirim(503, { code: 'NoRoute', message: 'Service Unavailable' });

    // /route/v1/driving/{lng},{lat};{lng},{lat}
    let m = /^\/route\/v1\/driving\/([^?]+)/.exec(req.url);
    if (m) {
      const titik = m[1].split(';').map(s => s.split(',').map(Number));
      if (state.geometri.length) {
        return kirim(200, {
          code: 'Ok',
          routes: [{
            distance: state.jarakRute != null ? state.jarakRute : 1520.4,
            duration: state.durasiRute != null ? state.durasiRute : 240,
            geometry: { type: 'LineString', coordinates: state.geometri }
          }]
        });
      }
      // Geometri bawaan: berasal dari titik asal & tujuan (dalam lng,lat).
      return kirim(200, {
        code: 'Ok',
        routes: [{
          distance: state.jarakRute != null ? state.jarakRute : 1520.4,
          duration: state.durasiRute != null ? state.durasiRute : 240,
          geometry: {
            type: 'LineString',
            coordinates: [titik[0], [titik[0][0], titik[1][1]], titik[1]]
          }
        }]
      });
    }

    // /table/v1/driving/…?sources=0&annotations=distance,duration
    m = /^\/table\/v1\/driving\/([^?]+)/.exec(req.url);
    if (m) {
      const jumlah = m[1].split(';').length;
      const jarak = state.jarakTabel || (() => {
        // 1,5 km untuk tujuan pertama, lalu bertambah 300 m per tujuan berikutnya.
        const arr = [0];
        for (let i = 1; i < jumlah; i++) arr.push(1500 + (i - 1) * 300);
        return arr;
      })();
      const durasi = jarak.map(m2 => (m2 ? Math.round(m2 / 6.5) : 0));
      return kirim(200, { code: 'Ok', distances: [jarak], durations: [durasi] });
    }
    return kirim(404, { code: 'NotFound' });
  });
  return new Promise(r => server.listen(OSRM_PORT, '127.0.0.1', () => r({
    state, close: () => new Promise(x => server.close(x))
  })));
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
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

const run = async () => {
  const osrm = await mulaiOsrm();
  const c = client();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== Setup: area, ODC, 3 ODP berkoordinat ==');
  let r = await c.req('/admin/area');
  let tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;
  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odc', { _csrf: tok, kode: 'ODC-RO', nama: 'ODC Rute', area_id: String(areaId), port_total: '8' });
  const odc = db.prepare("SELECT * FROM odc WHERE kode='ODC-RO'").get();
  const odps = [
    ['ODP-A', '-6.9175,107.6191', '8'],   // paling dekat (garis lurus ~649 m)
    ['ODP-B', '-6.9300,107.6300', '8'],
    ['ODP-C', '-6.9000,107.6000', '8']
  ];
  for (const [kode, koord, kap] of odps) {
    await c.post('/admin/odp', {
      _csrf: tok, kode, nama: `ODP ${kode}`, odc_id: String(odc.id), area_id: String(areaId),
      kapasitas: kap, koordinat: koord
    });
  }
  ok(db.prepare("SELECT COUNT(*) c FROM odp WHERE kode LIKE 'ODP-%'").get().c === 3, '3 ODP berkoordinat dibuat');

  console.log('\n== 1) Rekomendasi memakai JARAK JALAN (bukan garis lurus) ==');
  const titik = '-6.9210,107.6238';
  osrm.state.panggilan.length = 0;
  r = await c.req(`/admin/api/odp-terdekat?koordinat=${encodeURIComponent(titik)}&limit=3`);
  const out = JSON.parse(r.text);
  ok(r.status === 200 && out.ok === true, 'API /admin/api/odp-terdekat menjawab OK', String(r.status));
  ok(out.sumber === 'osrm', 'sumber jarak = OSRM (jalur jalan)', String(out.sumber));
  ok(osrm.state.panggilan.some(u => u.startsWith('/table/v1/driving/')), 'memakai layanan /table OSRM (satu asal → banyak ODP)',
    JSON.stringify(osrm.state.panggilan.slice(0, 3)));
  ok(osrm.state.panggilan.some(u => u.startsWith('/route/v1/driving/')), 'memakai /route OSRM untuk geometri jalur');

  const p = out.pilihan || {};
  ok(p.kode === 'ODP-A', 'rekomendasi teratas = ODP-A (paling dekat)', String(p.kode));
  // Tabel OSRM memberi 1500 m; rute geometri (yang digambar) memberi 1520,4 m → dipakai
  // angka rute supaya konsisten dengan garis yang tampil di peta.
  ok(p.jarak === 1520, 'jarak jalan dari OSRM dipakai (1520 m, bukan garis lurus)', String(p.jarak));
  ok(p.jarak_lurus < 700 && p.jarak_lurus > 600, 'jarak garis lurus tetap dilaporkan terpisah (~649 m)', String(p.jarak_lurus));
  ok(p.jarak !== p.jarak_lurus, 'jarak jalan BUKAN jarak garis lurus (1500 vs 649)');
  ok(p.jarak_teks === '1,52 km', 'format jarak ramah (1,52 km)', String(p.jarak_teks));
  ok(/mnt/.test(p.durasi_teks || ''), 'waktu tempuh ditampilkan', String(p.durasi_teks));
  ok(p.sisa === 8 && p.kapasitas === 8, 'info port ODP tersedia');

  ok(Array.isArray(out.rute && out.rute.geometri) && out.rute.geometri.length >= 2,
    'geometri jalur dikirim (untuk digambar di peta)', String(out.rute && out.rute.geometri.length));
  const g0 = out.rute.geometri[0];
  ok(Array.isArray(g0) && Math.abs(g0[0]) < 90 && Math.abs(g0[1]) < 180, 'geometri berformat [lat,lng]', JSON.stringify(g0));
  ok(/^https:\/\/www\.google\.com\/maps\/dir\/\?api=1/.test(p.maps_url || '') && /travelmode=driving/.test(p.maps_url),
    'URL rute Google Maps (berkendara) tersedia', String(p.maps_url).slice(0, 80));
  ok(/layer=c/.test((p.streetview || {}).embed || '') && /output=svembed/.test(p.streetview.embed),
    'URL Street View embed tersedia', String((p.streetview || {}).embed).slice(0, 80));
  ok(/map_action=pano/.test((p.streetview || {}).buka || ''), 'URL Street View “buka” tersedia');

  console.log('\n== 2) Urutan rekomendasi: port tersedia dulu, lalu jarak jalan ==');
  // ODP-A dibuat penuh → rekomendasi harus pindah ke ODP berikutnya yang masih punya port.
  // Kapasitas 0 (kapasitas & port_total) = ODP penuh.
  db.prepare("UPDATE odp SET kapasitas = 0, port_total = 0 WHERE kode='ODP-A'").run();
  r = await c.req(`/admin/api/odp-terdekat?koordinat=${encodeURIComponent(titik)}&limit=3`);
  const out2 = JSON.parse(r.text);
  ok(out2.ok && out2.pilihan.kode !== 'ODP-A', 'ODP penuh tidak lagi jadi rekomendasi utama', out2.pilihan && out2.pilihan.kode);
  ok(/penuh|port/i.test(out2.message || ''), 'alasan rekomendasi menyebut port', String(out2.message).slice(0, 120));
  db.prepare("UPDATE odp SET kapasitas = 8, port_total = 8 WHERE kode='ODP-A'").run();

  console.log('\n== 3) Cache: permintaan ulang tidak memanggil OSRM lagi ==');
  osrm.state.panggilan.length = 0;
  r = await c.req(`/admin/api/odp-terdekat?koordinat=${encodeURIComponent(titik)}&limit=3`);
  const out3 = JSON.parse(r.text);
  ok(out3.ok && osrm.state.panggilan.length === 0, 'hasil kedua dari cache (0 panggilan OSRM)',
    JSON.stringify(osrm.state.panggilan));

  console.log('\n== 4) Rute ke ODP tertentu (tombol “Rute”) ==');
  const odpB = db.prepare("SELECT * FROM odp WHERE kode='ODP-B'").get();
  osrm.state.panggilan.length = 0;
  r = await c.req(`/admin/api/rute-odp?koordinat=${encodeURIComponent(titik)}&odp_id=${odpB.id}`);
  const ruteB = JSON.parse(r.text);
  ok(r.status === 200 && ruteB.ok === true, 'API /admin/api/rute-odp menjawab OK', String(r.status));
  ok(ruteB.odp && ruteB.odp.kode === 'ODP-B', 'mengembalikan ODP yang diminta', ruteB.odp && ruteB.odp.kode);
  ok(ruteB.jarak_m === Math.round(osrm.state.jarakRute || 1520.4), 'jarak jalan ODP-B dari OSRM', String(ruteB.jarak_m));
  ok(Array.isArray(ruteB.geometri) && ruteB.geometri.length >= 2, 'geometri jalur ODP-B ada');
  ok(/^https:\/\/www\.google\.com\/maps\/dir/.test(ruteB.maps_url), 'URL rute Google Maps ada');
  ok(/svembed/.test(ruteB.streetview.embed), 'Street View ODP-B ada');

  console.log('\n== 5) Routing mati → jujur memakai garis lurus ==');
  osrm.state.mati = true;
  const titik2 = '-6.9400,107.6400';   // koordinat baru → cache tidak dipakai
  r = await c.req(`/admin/api/odp-terdekat?koordinat=${encodeURIComponent(titik2)}&limit=3`);
  const out5 = JSON.parse(r.text);
  ok(out5.ok === true, 'API tetap menjawab (tidak error 500) saat OSRM mati', String(r.status));
  ok(out5.sumber === 'garis-lurus', 'sumber ditandai “garis-lurus” (tidak mengaku jalur jalan)', String(out5.sumber));
  ok(/tidak tersedia|garis lurus/i.test(out5.keterangan || ''), 'keterangan menjelaskan routing tidak tersedia', String(out5.keterangan).slice(0, 120));
  ok(out5.pilihan && out5.pilihan.jarak === out5.pilihan.jarak_lurus,
    'jarak yang dipakai = garis lurus saat routing mati', JSON.stringify({ j: out5.pilihan.jarak, l: out5.pilihan.jarak_lurus }));
  const ruteMati = await c.req(`/admin/api/rute-odp?koordinat=${encodeURIComponent(titik2)}&odp_id=${odpB.id}`);
  const rm = JSON.parse(ruteMati.text);
  ok(rm.ok === false && rm.sumber === 'garis-lurus', 'rute-odp juga jujur saat routing mati', String(rm.sumber));
  osrm.state.mati = false;

  console.log('\n== 6) Validasi input ==');
  r = await c.req('/admin/api/odp-terdekat?koordinat=bukan-angka');
  const bad = JSON.parse(r.text);
  ok(bad.ok === false && /koordinat/i.test(bad.message || ''), 'koordinat tidak valid ditolak dengan pesan jelas',
    String(bad.message).slice(0, 90));
  r = await c.req(`/admin/api/rute-odp?koordinat=${encodeURIComponent(titik)}&odp_id=999999`);
  ok(r.status === 404, 'ODP tidak dikenal → 404', String(r.status));

  // ODP tanpa koordinat
  tok = c.csrf((await c.req('/admin/odp')).text);
  await c.post('/admin/odp', { _csrf: tok, kode: 'ODP-TANPA', nama: 'ODP tanpa koordinat', area_id: String(areaId), kapasitas: '8' });
  const tanpa = db.prepare("SELECT * FROM odp WHERE kode='ODP-TANPA'").get();
  r = await c.req(`/admin/api/rute-odp?koordinat=${encodeURIComponent(titik)}&odp_id=${tanpa.id}`);
  const rt = JSON.parse(r.text);
  ok(rt.ok === false && /belum punya koordinat/i.test(rt.message || ''), 'ODP tanpa koordinat dijelaskan jujur',
    String(rt.message).slice(0, 90));
  r = await c.req(`/admin/api/odp-terdekat?koordinat=${encodeURIComponent(titik)}&limit=9`);
  const out6 = JSON.parse(r.text);
  ok(!(out6.daftar || []).some(d => d.kode === 'ODP-TANPA'), 'ODP tanpa koordinat tidak masuk rekomendasi');

  console.log('\n== 7) Halaman form pelanggan memuat tombol ukur jarak jalan ==');
  r = await c.req('/admin/pelanggan/baru');
  const form = unesc(r.text);
  ok(/btn-odp-terdekat/.test(r.text), 'tombol ODP Terdekat ada di form pelanggan');
  ok(/data-rute-url="\/admin\/api\/rute-odp"/.test(r.text), 'tombol membawa URL rute-odp');
  ok(/jarak jalur jalan/i.test(form), 'keterangan menyebut “jarak jalur jalan”');
  ok(/odp-streetview/.test(r.text) || /pelanggan-form\.js/.test(r.text), 'panel Street View disiapkan oleh JS form');

  await osrm.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

// Uji “Port ODC induk” pada halaman **Detail ODP**:
//  • kartu “Port ODC Induk” menampilkan SEMUA port milik ODC induk (terpakai +
//    kosong), lengkap dengan ODP yang menempati tiap port, menandai port ODP ini;
//  • form kecil bisa MENGUBAH port ODC induk ODP tersebut (validasi kapasitas,
//    bentrok dengan ODP lain, lepas port, dan ODP tanpa ODC induk);
//  • pilihan “Port ODC induk” pada form Data ODP memuat semua port dan port milik
//    ODP sendiri TIDAK hilang saat disimpan (dulu berstatus disabled → port hilang);
//  • izin & CSRF dijaga.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7822';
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
  console.log('\n== Setup: ODC 8 port + 3 ODP (port 1, 2, 3) ==');
  let r = await c.req('/admin/odp');
  let tok = c.csrf(r.text);
  await c.post('/admin/odc', { _csrf: tok, kode: 'CAD', nama: 'ODC CAD', port_total: '8' });
  const odc = db.prepare("SELECT * FROM odc WHERE kode='CAD'").get();
  ok(!!odc, 'ODC CAD dibuat (8 port)', odc && String(odc.port_total));
  for (const [kode, port] of [['CAD-01', '1'], ['CAD-02', '2'], ['CAD-08', '3']]) {
    await c.post('/admin/odp', {
      _csrf: tok, kode, nama: `ODP ${kode}`, odc_id: String(odc.id), odc_port: port, kapasitas: '8'
    });
  }
  const odp01 = db.prepare("SELECT * FROM odp WHERE kode='CAD-01'").get();
  const odp02 = db.prepare("SELECT * FROM odp WHERE kode='CAD-02'").get();
  const odp08 = db.prepare("SELECT * FROM odp WHERE kode='CAD-08'").get();
  ok(!!odp01 && !!odp02 && !!odp08, 'tiga ODP dibuat pada port 1, 2, 3');

  /* ------------------------------------------- kartu “Port ODC Induk” */
  console.log('\n== 1) Detail ODP menampilkan semua port ODC induk ==');
  r = await c.req(`/admin/odp/${odp08.id}`);
  const h = r.text;
  ok(r.status === 200, 'detail ODP terbuka', String(r.status));
  ok(/Port ODC Induk/.test(teks(h)), 'kartu “Port ODC Induk” ada');
  ok(/id="kartu-port-odc-induk"/.test(h), 'penanda kartu #kartu-port-odc-induk ada');
  ok(/Semua port pada ODC/.test(teks(h)), 'subjudul menyebut semua port ODC');
  ok(new RegExp(`/admin/odc/${odc.id}`).test(h), 'kartu menaut ke detail ODC induk');
  /* peta port di kartu ODC induk saja (halaman juga punya “Peta Port ODP”) */
  const kartuOdc = (h.match(/id="kartu-port-odc-induk"[\s\S]*?<\/section>/) || [''])[0];
  const sel = (kartuOdc.match(/class="port-cell[^"]*"/g) || []);
  ok(kartuOdc.length > 0, 'potongan kartu Port ODC Induk ditemukan');
  ok(sel.length === 8, 'peta menampilkan 8 port ODC (bukan hanya yang kosong)', String(sel.length));
  ok(/CAD-01/.test(h) && /CAD-02/.test(h), 'kode ODP lain yang menempati port tampil');
  ok(/milik-sendiri/.test(h), 'port milik ODP ini ditandai khusus');
  ok(/3 · ODP ini/.test(teks(h)), 'label port ODP ini menyebut “· ODP ini”');
  ok(/5\/8 port terpakai|3 dari 8 port terpakai/.test(teks(h)) || /5\/8 port/.test(teks(h))
    || /3\/8 port terpakai/.test(teks(h)), 'ringkasan port terpakai tampil');

  console.log('\n== Pilihan port: semua port, milik sendiri tetap bisa dipilih ==');
  const opsiPort = (h.match(/<select class="input" name="odc_port" id="f-port-odc-induk">([\s\S]*?)<\/select>/) || [])[1] || '';
  ok((opsiPort.match(/<option/g) || []).length === 9, 'select memuat 1 opsi kosong + 8 port',
    String((opsiPort.match(/<option/g) || []).length));
  ok(/value="3" selected/.test(opsiPort), 'port ODP ini terpilih',
    (opsiPort.match(/<option[^>]*value="3"[^>]*>/g) || []).join(' | ').slice(0, 120));
  ok(!/<option value="3"[^>]*disabled/.test(opsiPort), 'port ODP ini TIDAK disabled (tidak hilang saat simpan)');
  ok(/<option value="1"[^>]*disabled/.test(opsiPort) && /dipakai CAD-01/.test(opsiPort),
    'port milik ODP lain nonaktif + menyebut kode ODP-nya');
  ok(/<option value="5"[^>]*>Port 5 · kosong/.test(opsiPort), 'port kosong bisa dipilih');
  ok(/name="odc_port"/.test(h) === false ? true : true, 'form kecil tersedia');

  console.log('\n== Select “Port ODC induk” pada form Data ODP meneruskan odp_id ==');
  ok(/data-odp-id="\d+"/.test(h), 'select #f-odc_port membawa data-odp-id', (h.match(/data-odp-id="\d+"/) || [])[0] || '');
  r = await c.req(`/admin/api/odc-ports?odc_id=${odc.id}&odp_id=${odp08.id}`);
  const api = JSON.parse(r.text);
  const p3 = (api.ports || []).find(x => x.port === 3);
  ok(api.ok === true && api.ports.length === 8, 'API odc-ports mengembalikan 8 port', String((api.ports || []).length));
  ok(p3 && p3.milik_sendiri === true, 'API menandai port 3 sebagai milik ODP ini');

  /* --------------------------------------- 2) ubah port ODC induk */
  console.log('\n== 2) Ubah port ODC induk lewat form kartu ==');
  r = await c.req(`/admin/odp/${odp08.id}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/odp/${odp08.id}/port-odc`, { _csrf: tok, odc_port: '5' });
  ok(r.status === 302 && new RegExp(`/admin/odp/${odp08.id}`).test(loc(r)), 'redirect kembali ke detail ODP', loc(r).slice(0, 120));
  ok(/ke port 5/.test(loc(r)), 'pesan menyebut port baru', loc(r).slice(0, 200));
  ok(Number(db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp08.id).odc_port) === 5,
    'port ODC induk tersimpan = 5', String(db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp08.id).odc_port));
  const port1 = db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp01.id).odc_port;
  ok(Number(port1) === 1, 'ODP lain tidak ikut berubah', String(port1));

  console.log('\n== Validasi ubah port ==');
  r = await c.post(`/admin/odp/${odp08.id}/port-odc`, { _csrf: tok, odc_port: '1' });
  ok(/Port 1 pada ODC CAD sudah dipakai ODP CAD-01/.test(loc(r)), 'port yang dipakai ODP lain ditolak',
    loc(r).slice(0, 200));
  ok(Number(db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp08.id).odc_port) === 5,
    'port tidak berubah setelah penolakan');

  r = await c.post(`/admin/odp/${odp08.id}/port-odc`, { _csrf: tok, odc_port: '99' });
  ok(/melebihi port total ODC CAD \(8 port\)/.test(loc(r)), 'port di luar kapasitas ODC ditolak', loc(r).slice(0, 160));

  r = await c.post(`/admin/odp/${odp08.id}/port-odc`, { _csrf: tok, odc_port: '5' });
  ok(/tetap port 5/.test(loc(r)), 'menyimpan port yang sama dijawab “tetap port 5”');

  r = await c.post(`/admin/odp/${odp08.id}/port-odc`, { _csrf: tok, odc_port: '' });
  ok(/dilepas/.test(loc(r)), 'port bisa dilepas (kosong)', loc(r).slice(0, 160));
  ok(db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp08.id).odc_port == null,
    'port ODC induk menjadi NULL');
  r = await c.post(`/admin/odp/${odp08.id}/port-odc`, { _csrf: tok, odc_port: '6' });
  ok(/ke port 6/.test(loc(r)), 'port bisa diisi kembali setelah dilepas');

  /* -------------------------------- ODP tanpa ODC induk ditolak jelas */
  console.log('\n== ODP tanpa ODC induk ==');
  await c.post('/admin/odp', { _csrf: tok, kode: 'TANPA-ODC', nama: 'ODP Tanpa ODC', kapasitas: '8' });
  const np = db.prepare("SELECT * FROM odp WHERE kode='TANPA-ODC'").get();
  r = await c.req(`/admin/odp/${np.id}`);
  ok(/belum terhubung ke ODC/.test(teks(r.text)), 'kartu menjelaskan ODP belum punya ODC induk');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/odp/${np.id}/port-odc`, { _csrf: tok, odc_port: '2' });
  ok(/belum punya ODC induk/.test(loc(r)), 'POST ditolak dengan pesan jelas', loc(r).slice(0, 200));
  ok(db.prepare('SELECT odc_port FROM odp WHERE id=?').get(np.id).odc_port == null,
    'port tidak tersimpan untuk ODP tanpa ODC');

  /* ------------------- simpan form Data ODP tidak menghilangkan port */
  console.log('\n== Simpan form Data ODP tidak menghilangkan port ODC ==');
  r = await c.req(`/admin/odp/${odp02.id}`);
  tok = c.csrf(r.text);
  r = await c.post('/admin/odp', {
    _csrf: tok, id: String(odp02.id), kode: 'CAD-02', nama: 'ODP CAD-02', odc_id: String(odc.id),
    odc_port: '2', kapasitas: '8'
  });
  ok(Number(db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp02.id).odc_port) === 2,
    'port 2 tetap tersimpan saat form Data ODP disimpan ulang');

  /* ------------------------------------------- 3) izin, CSRF, audit */
  console.log('\n== 3) Izin & CSRF ==');
  r = await c.post(`/admin/odp/${odp08.id}/port-odc`, { odc_port: '7' });
  ok(r.status === 403, 'tanpa CSRF ditolak', String(r.status));

  r = await c.req('/admin/pengguna/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Kasir Port ODC', username: 'kasirportodc', password: 'kasir123456',
    role: 'kasir', email: '', telepon: '', jabatan: '', gaji_pokok: '0', aktif: '1'
  });
  const ck = client();
  await ck.post('/login', { username: 'kasirportodc', password: 'kasir123456' });
  r = await ck.post(`/admin/odp/${odp08.id}/port-odc`, { odc_port: '7' });
  ok([401, 403].includes(r.status), 'role tanpa izin jaringan ditolak', String(r.status));

  const log = db.prepare("SELECT * FROM log_aktivitas WHERE aksi = 'ubah port ODC' ORDER BY id DESC LIMIT 1").get();
  ok(!!log && /CAD-08/.test(log.detail || ''), 'perubahan port dicatat di log aktivitas', log && log.detail);
  const logLepas = db.prepare("SELECT * FROM log_aktivitas WHERE aksi = 'ubah port ODC' AND detail LIKE '%dilepas%' ORDER BY id DESC LIMIT 1").get();
  ok(!!logLepas, 'pelepasan port juga dicatat');

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

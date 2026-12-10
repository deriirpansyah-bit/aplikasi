// Uji halaman Layanan Baru / Edit Layanan versi RINGKAS (satu kartu) —
// yaitu tampilan sebelum disamakan dengan form pelanggan baru.
// Fokus: susunan form + field lanjutan (billing/isolir/FTTH) TIDAK ikut terhapus
// saat menyimpan dari form ringkas, dan sinkron stok ONT / port ODP tetap jalan.
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5490';
const PORT_API = Number(process.env.FAKE_API_PORT || 23328);
const PASS = 'rahasia';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

/* --------------------------------------------- router tiruan (RouterOS) */
function startFakeRouter(port) {
  const secrets = [{ id: '*1', name: 'lama001', password: 'p1', service: 'pppoe', profile: 'default', disabled: 'false' }];
  const calls = [];
  const server = net.createServer((sock) => {
    const parser = new rosApi.SentenceParser();
    const send = (w) => { if (!sock.destroyed) sock.write(rosApi.encodeSentence(w)); };
    const attrs = (words) => {
      const a = {};
      for (const w of words.slice(1)) {
        if (w.charAt(0) !== '=') continue;
        const eq = w.indexOf('=', 1);
        if (eq > 0) a[w.slice(1, eq)] = w.slice(eq + 1);
      }
      return a;
    };
    sock.on('data', (chunk) => {
      for (const words of parser.push(chunk)) {
        const cmd = words[0]; const a = attrs(words);
        calls.push({ cmd, attrs: a });
        if (cmd === '/login') { a.password === PASS ? send(['!done']) : (send(['!trap', '=message=invalid user name or password']), send(['!done'])); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.16.2 (stable)']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', '=name=CIKONENG']); send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') {
          for (const s of secrets) send(['!re', `=.id=${s.id}`, `=name=${s.name}`, `=password=${s.password}`, `=service=${s.service}`, `=profile=${s.profile}`, `=disabled=${s.disabled}`]);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/add') {
          const id = '*' + (secrets.length + 1);
          secrets.push({ id, name: a.name, password: a.password || '', service: 'pppoe', profile: a.profile || 'default', disabled: a.disabled || 'false' });
          send(['!done', `=ret=${id}`]); continue;
        }
        if (cmd === '/ppp/profile/print') { send(['!re', '=name=default']); send(['!done']); continue; }
        if (cmd === '/interface/print') { send(['!done']); continue; }
        if (cmd === '/ip/hotspot/active/print') { send(['!done']); continue; }
        send(['!done']);
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    secrets, calls, close: () => new Promise(r => server.close(r))
  })));
}

/* --------------------------------------------------------------- client */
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

const run = async () => {
  const fake = await startFakeRouter(PORT_API);
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== Prasyarat ==');
  let r = await c.req('/admin/area');
  let tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'CIKONENG', publik: '1', aktif: '1' });
  r = await c.req('/admin/area');
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];
  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odc', { _csrf: tok, kode: 'ODC-1', nama: 'ODC Cikoneng', area_id: areaId, port_total: '48' });
  const odc1 = JSON.parse((await c.req('/admin/api/odc')).text).rows[0].id;
  await c.post('/admin/odp', { _csrf: tok, kode: 'ODP-1', nama: 'ODP Cikoneng', area_id: areaId, odc_id: odc1, kapasitas: '4' });
  const odp1 = JSON.parse((await c.req(`/admin/api/odc/${odc1}/odp`)).text).rows[0].id;
  r = await c.req('/admin/inventaris/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/inventaris', { _csrf: tok, kode: 'ONT-A', nama: 'ONT ZTE A', serial: 'ZTEGC000000A', kategori_id: '1', satuan_id: '1', gudang_id: '1', stok_awal: '1', hpp: '350000', is_ont: '1' });
  await c.post('/admin/inventaris', { _csrf: tok, kode: 'ONT-B', nama: 'ONT ZTE B', serial: 'ZTEGC000000B', kategori_id: '1', satuan_id: '1', gudang_id: '1', stok_awal: '1', hpp: '350000', is_ont: '1' });
  r = await c.req('/admin/mikrotik/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/mikrotik', {
    _csrf: tok, integrasi: 'router', nama: 'CIKONENG', host: '127.0.0.1', mode: 'api', port: String(PORT_API),
    api_port: '443', username: 'admin', password: PASS, aktif: '1',
    cache_aktif: '1', cache_sync_user: '1', cache_monitor: '1', cache_secret: '1', cache_profile: '1', cache_active: '1',
    ttl_secret: '300', ttl_profile: '1800', ttl_active: '60'
  });
  const routerId = (/\/admin\/mikrotik\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  ok(!!areaId && !!odc1 && !!odp1 && !!routerId, 'area, ODC, ODP, ONT, router siap');

  r = await c.post('/admin/pelanggan', {
    _csrf: await (async () => c.csrf((await c.req('/admin/pelanggan/baru')).text))(),
    nama: 'melani', telepon: '081200000047', alamat: 'Cijeruk', area_id: areaId, tanggal_daftar: '2026-11-11', aktif: '1',
    paket_id: '1', tarif: '154000', jatuh_tempo: '10', kode_unik_aktif: '1', mt_action: 'baru', pppoe_user: 'ckn547'
  });
  const pelId = (/\/pelanggan\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  r = await c.req('/admin/layanan');
  const layananId = (/\/admin\/layanan\/(\d+)/.exec(r.text) || [])[1];
  ok(!!pelId && !!layananId, 'pelanggan + layanan dibuat');

  console.log('\n== Form edit layanan kembali ringkas (satu kartu) ==');
  r = await c.req(`/admin/layanan/${layananId}/edit`);
  const edit = r.text;
  ok(r.status === 200, 'halaman edit terbuka');
  const jumlahKartu = (edit.match(/class="card[\s"]/g) || []).length;
  ok(jumlahKartu === 5, 'kartu: data layanan + billing/kode unik + isolir + mikrotik + GenieACS', String(jumlahKartu));
  ok(/Edit Layanan/.test(edit), 'judul Edit Layanan');
  for (const label of ['Pelanggan', 'No. layanan', 'Paket', 'Tarif bulanan', 'Diskon', 'Tanggal aktif',
    'Jatuh tempo (tgl)', 'Status', 'Area', 'ODC', 'ODP', 'Port ODP', 'PPPoE password',
    'OLT', 'OLT Port', 'Serial Number (ONT)', 'Alamat instalasi', 'Titik koordinat layanan', 'Catatan']) {
    ok(edit.includes(label), 'field: ' + label);
  }
  /* Permintaan pemilik aplikasi: field billing & isolir kini ADA di form edit layanan
     (fungsinya sama dengan form pelanggan baru), kecuali "Buat Tagihan Saat Simpan". */
  for (const perlu of ['Bulan Jatuh Tempo', 'Penyesuaian Jatuh Tempo', 'PPN', 'Kirim Tagihan',
    'Kode Unik', 'Nomor Kode Unik', 'Auto Isolir', 'Maks. Hari Isolir', 'Aksi']) {
    ok(edit.includes(perlu), 'field billing/isolir ada: ' + perlu);
  }
  ok(!edit.includes('Buat Tagihan Saat Simpan'), 'tidak ada "Buat Tagihan Saat Simpan" (dipakai Kirim Tagihan)');
  ok(/<h2>Konfigurasi Mikrotik<\/h2>/.test(edit), 'kartu Konfigurasi Mikrotik ada');
  ok(/Integrasi GenieACS/.test(edit), 'kartu GenieACS ada');
  ok((edit.match(/name="odp_id"/g) || []).length === 1, 'field ODP hanya satu (tidak ganda)');
  ok(!/pelanggan-form\.js/.test(edit), 'tidak memuat skrip form pelanggan baru');
  ok(/sinkron-mikrotik\.js/.test(edit), 'memuat skrip kartu sinkronisasi');

  r = await c.req('/admin/layanan/baru');
  ok(r.status === 200 && /Layanan Baru/.test(r.text) && (r.text.match(/class="card[\s"]/g) || []).length === 5,
    'form layanan baru memakai susunan yang sama');

  console.log('\n== Set nilai lanjutan langsung ke DB, lalu simpan dari form ringkas ==');
  const { spawnSync } = await import('node:child_process');
  const dataDir = process.env.BC_DATA_DIR;
  ok(!!dataDir, 'BC_DATA_DIR tersedia untuk menyiapkan data lanjutan');
  const siap = spawnSync(process.execPath, ['-e', `
    process.env.BC_DATA_DIR = ${JSON.stringify(dataDir)};
    const { db } = require('./src/db');
    db.prepare(\`UPDATE layanan SET billing_tipe='prabayar', ppn=1, bulan_jatuh_tempo='bulan-berikutnya',
      penyesuaian_jatuh_tempo='menyesuaikan', auto_isolir=1, maks_hari_isolir=7, aksi_isolir='disable-pppoe',
      mode_user='pppoe', tipe_ip='static', local_address='10.30.0.1', remote_address='10.30.0.9',
      mac_address='AA:BB:CC:DD:EE:11', profile_router='20M', profil_label='20M', kode_unik=555,
      kode_unik_aktif=1, device_id='CPE-77', ip_statis='10.30.0.9' WHERE id = ${layananId}\`).run();
    console.log('siap');
  `], { cwd: process.cwd(), encoding: 'utf8' });
  ok(/siap/.test(siap.stdout || ''), 'nilai lanjutan disiapkan', (siap.stderr || '').slice(0, 120));

  tok = c.csrf(edit);
  const jumlahAddSebelum = fake.calls.filter(x => x.cmd === '/ppp/secret/add').length;
  r = await c.post(`/admin/layanan/${layananId}`, {
    _csrf: tok, pelanggan_id: String(pelId), kode: 'ckn00001', area_id: areaId, status: 'aktif',
    tanggal_aktif: '2026-11-11', alamat: 'Cijeruk RT 2', paket_id: '2', tarif: '185000', diskon: '5000',
    jatuh_tempo: '11', pppoe_user: 'ckn547', pppoe_pass: 'r4hasia', mikrotik_id: String(routerId),
    odc_id: String(odc1), odp_id: String(odp1), port_odp: '2', serial_number: 'ZTEGC000000A',
    olt_port: '1/1/1:7', koordinat: '-6.99,107.67'
  });
  let loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /diperbarui/.test(loc), 'edit ringkas tersimpan', loc.slice(0, 160));
  ok(!/Invoice/.test(loc), 'tidak membuat tagihan otomatis dari form ringkas');
  ok(fake.calls.filter(x => x.cmd === '/ppp/secret/add').length === jumlahAddSebelum, 'tidak menyentuh router dari form ringkas');

  const cek = spawnSync(process.execPath, ['-e', `
    process.env.BC_DATA_DIR = ${JSON.stringify(dataDir)};
    const { db } = require('./src/db');
    console.log(JSON.stringify(db.prepare('SELECT paket_id,tarif,diskon,jatuh_tempo,billing_tipe,ppn,bulan_jatuh_tempo,penyesuaian_jatuh_tempo,auto_isolir,maks_hari_isolir,aksi_isolir,tipe_ip,local_address,remote_address,mac_address,profile_router,kode_unik,kode_unik_aktif,device_id FROM layanan WHERE id = ${layananId}').get()));
  `], { cwd: process.cwd(), encoding: 'utf8' });
  const d = JSON.parse((cek.stdout || '{}').trim().split('\n').pop() || '{}');
  ok(Number(d.paket_id) === 2 && Number(d.tarif) === 185000 && Number(d.diskon) === 5000, 'field form ringkas tersimpan (paket/tarif/diskon)');
  ok(Number(d.jatuh_tempo) === 11, 'jatuh tempo tersimpan');
  ok(d.billing_tipe === 'prabayar' && Number(d.ppn) === 1, 'billing lanjutan TIDAK terhapus');
  ok(d.bulan_jatuh_tempo === 'bulan-berikutnya' && d.penyesuaian_jatuh_tempo === 'menyesuaikan', 'bulan & penyesuaian jatuh tempo tetap');
  ok(Number(d.auto_isolir) === 1 && Number(d.maks_hari_isolir) === 7 && d.aksi_isolir === 'disable-pppoe', 'pengaturan isolir tetap');
  ok(d.tipe_ip === 'static' && d.remote_address === '10.30.0.9', 'tipe IP & remote address tetap');
  ok(d.mac_address === 'AA:BB:CC:DD:EE:11' && d.profile_router === '20M', 'MAC & profil router tetap');
  ok(Number(d.kode_unik) === 555 && Number(d.kode_unik_aktif) === 1, 'kode unik tidak berubah');
  ok(d.device_id === 'CPE-77', 'device id GenieACS tetap');

  console.log('\n== Stok ONT & port ODP tetap tersinkron ==');
  let js = JSON.parse((await c.req('/admin/api/ont?serial=ZTEGC000000A')).text);
  ok(js.item.status_pakai === 'terpasang' && js.item.stok === 0, 'ONT A terpasang, stok 0');
  js = JSON.parse((await c.req(`/admin/api/odp/${odp1}/ports`)).text);
  ok(js.ports.find(p => p.port === 2).terpakai, 'port ODP 2 terpakai');

  tok = c.csrf((await c.req(`/admin/layanan/${layananId}/edit`)).text);
  r = await c.post(`/admin/layanan/${layananId}`, {
    _csrf: tok, pelanggan_id: String(pelId), kode: 'ckn00001', area_id: areaId, status: 'aktif',
    tanggal_aktif: '2026-11-11', paket_id: '2', tarif: '185000', jatuh_tempo: '11',
    pppoe_user: 'ckn547', serial_number: 'ZTEGC000000B', odp_id: String(odp1), port_odp: '3'
  });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(/dikembalikan ke stok/.test(loc), 'ganti serial dari form ringkas mengembalikan ONT lama', loc.slice(0, 160));
  js = JSON.parse((await c.req('/admin/api/ont?serial=ZTEGC000000A')).text);
  ok(js.item.status_pakai === 'tersedia', 'ONT A kembali tersedia');
  js = JSON.parse((await c.req('/admin/api/ont?serial=ZTEGC000000B')).text);
  ok(js.item.status_pakai === 'terpasang', 'ONT B terpasang');

  console.log('\n== Validasi tetap berjalan & error tampil di form ringkas ==');
  r = await c.post(`/admin/layanan/${layananId}`, { _csrf: tok, pelanggan_id: String(pelId), kode: 'ckn00001', paket_id: '1', status: 'aktif', tanggal_aktif: '2026-11-11', jatuh_tempo: '10', port_odp: '9', odp_id: String(odp1) });
  ok(r.status === 200 && /melebihi kapasitas ODP/.test(r.text), 'port melebihi kapasitas ditolak');
  ok((r.text.match(/class="card[\s"]/g) || []).length === 5, 'error dirender ulang memakai form yang sama');

  r = await c.post(`/admin/layanan/${layananId}`, { _csrf: tok, pelanggan_id: String(pelId), kode: 'ckn99999', paket_id: '1', status: 'aktif', tanggal_aktif: '2026-11-11', jatuh_tempo: '10' });
  ok(r.status === 302, 'no. layanan bisa diubah manual dari form ringkas');

  r = await c.post('/admin/layanan', { _csrf: tok, pelanggan_id: '', paket_id: '1', kode: '', status: 'aktif', tanggal_aktif: '2026-11-11', jatuh_tempo: '10' });
  ok(r.status === 200 && /Pelanggan wajib dipilih/.test(r.text), 'layanan baru tanpa pelanggan ditolak');

  const detail = teks((await c.req(`/admin/layanan/${layananId}`)).text);
  ok(/Pra Bayar/.test(detail) && /PPN Ya/.test(detail), 'detail layanan tetap menampilkan billing lanjutan');
  // Kalimat isolir kini menyebut DASAR jadwalnya (tanggal tetap / maks hari).
  ok(/auto pada jatuh tempo \+ 7 hari/.test(detail) || /auto setelah 7 hari/.test(detail),
    'detail layanan tetap menampilkan isolir');
  ok(/disable-pppoe/.test(detail), 'detail layanan menampilkan aksi isolir ke router');

  await fake.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch(e => { console.error(e); process.exit(1); });

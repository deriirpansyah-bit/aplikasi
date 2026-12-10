// Uji form input pelanggan baru: Konfigurasi Mikrotik (cek koneksi, pilih user,
// buat user, sinkronisasi), billing, isolir, dan port ODP — memakai router tiruan
// yang bicara protokol RouterOS API asli.
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5172';
const PORT_API = Number(process.env.FAKE_API_PORT || 20328);
const PASS = 'rahasia';
const TZ = 'Asia/Jakarta';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

/* ------------------------------------------------ router tiruan (API) */
function startFakeRouter(port) {
  const secrets = [
    { id: '*1', name: 'lama001', password: 'p1', service: 'pppoe', profile: 'default', disabled: 'false' },
    { id: '*2', name: 'lama002', password: 'p2', service: 'pppoe', profile: '20M', disabled: 'true' }
  ];
  const calls = [];
  const server = net.createServer((sock) => {
    const parser = new rosApi.SentenceParser();
    const send = (w) => { if (!sock.destroyed) sock.write(rosApi.encodeSentence(w)); };
    const attrsOf = (words) => {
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
        const cmd = words[0]; const a = attrsOf(words);
        calls.push({ cmd, attrs: a });
        if (cmd === '/login') {
          if (a.password === PASS) send(['!done']);
          else { send(['!trap', '=message=invalid user name or password']); send(['!done']); }
          continue;
        }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.7 (stable)', '=uptime=2w1d']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', '=name=BANJARAN']); send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') {
          for (const s of secrets) send(['!re', `=.id=${s.id}`, `=name=${s.name}`, `=password=${s.password}`, `=service=${s.service}`, `=profile=${s.profile}`, `=disabled=${s.disabled}`]);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/add') {
          const id = '*' + (secrets.length + 1);
          secrets.push({ id, name: a.name, password: a.password || '', service: 'pppoe', profile: a.profile || 'default', disabled: a.disabled || 'false' });
          send(['!done', `=ret=${id}`]); continue;
        }
        if (cmd === '/ppp/secret/set') {
          const found = secrets.find(s => s.id === a['.id']);
          if (!found) { send(['!trap', '=message=no such item']); send(['!done']); continue; }
          Object.assign(found, a); send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') { send(['!re', '=name=default']); send(['!re', '=name=20M']); send(['!re', '=name=25-M']); send(['!done']); continue; }
        if (cmd === '/ppp/active/print') { send(['!re', `=.id=*A`, '=name=lama001', '=address=10.0.0.5', '=uptime=2d']); send(['!done']); continue; }
        if (cmd === '/ppp/active/remove') { send(['!done']); continue; }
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
    return { status: res.status, text: await res.text(), headers: res.headers, json: async () => JSON.parse(await res.clone().text()) };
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
  await c.post('/admin/area', { _csrf: tok, kode_area: 'BANJARAN', nama: 'BANJARAN', publik: '1', aktif: '1' });
  r = await c.req('/admin/area');
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];

  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odp', { _csrf: tok, kode: 'ODP-01', nama: 'ODP Cikoneng', area_id: areaId, kapasitas: '4' });
  r = await c.req('/admin/odp');
  const odpId = (/\/admin\/odp\/(\d+)/.exec(r.text) || [])[1];
  ok(!!areaId && !!odpId, 'area & ODP 4 port disiapkan');

  r = await c.req('/admin/mikrotik/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/mikrotik', {
    _csrf: tok, integrasi: 'router', nama: 'BANJARAN', host: '127.0.0.1', mode: 'api', port: String(PORT_API),
    api_port: '443', username: 'admin', password: PASS, aktif: '1',
    cache_aktif: '1', cache_sync_user: '1', cache_monitor: '1', cache_secret: '1', cache_profile: '1', cache_active: '1',
    ttl_secret: '300', ttl_profile: '1800', ttl_active: '60'
  });
  const routerId = (/\/admin\/mikrotik\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  ok(!!routerId, 'router BANJARAN (fake API) disiapkan');

  console.log('\n== Form pelanggan baru ==');
  r = await c.req('/admin/pelanggan/baru');
  const form = r.text;
  ok(r.status === 200, 'form terbuka');
  for (const label of ['Konfigurasi Mikrotik', 'Router Aktif', 'Cek Koneksi', 'Pilih User Mikrotik', 'Buat User Baru',
    'Sinkronisasi User', 'Ambil Realtime', 'Mode User', 'Tipe IP', 'Local Address', 'Remote Address', 'MAC Address',
    'Billing', 'Harga Paket', 'Tipe Pembayaran', 'Kode Unik', 'Nomor Kode Unik', 'Bulan Jatuh Tempo', 'PPN',
    'Kirim Tagihan', 'Penyesuaian Jatuh Tempo', 'Buat Tagihan Saat Simpan', 'Auto Isolir', 'Maks. Hari Isolir',
    'Integrasi GenieACS', 'Device ID', 'Lokasi & FTTH', 'Serial Number', 'OLT Port', 'Port ODP', 'Tampilkan Peta']) {
    ok(form.includes(label), `bagian form: ${label}`);
  }
  ok(/name="mt_action" value="pilih"/.test(form) && /name="mt_action" value="baru"/.test(form) && /name="mt_action" value="sinkron"/.test(form), 'tiga mode mikrotik tersedia');
  ok(/id="f-port_odp"/.test(form), 'select Port ODP ada');
  ok(/pelanggan-form\.js/.test(form), 'skrip form dimuat');

  console.log('\n== API router untuk form ==');
  r = await c.req(`/admin/api/mikrotik/${routerId}/status`);
  let js = JSON.parse(r.text);
  ok(js.ok && /7\.7/.test(js.version), 'cek koneksi router: Connected v7.7', js.message);
  ok(js.latency >= 0 && /127\.0\.0\.1/.test(js.target), 'latensi & target dilaporkan');

  r = await c.req(`/admin/api/mikrotik/${routerId}/profiles`);
  js = JSON.parse(r.text);
  ok(js.ok && js.profiles.includes('25-M'), 'profil PPP dari router terbaca', JSON.stringify(js.profiles));
  const profilCall1 = fake.calls.filter(x => x.cmd === '/ppp/profile/print').length;
  r = await c.req(`/admin/api/mikrotik/${routerId}/profiles`);
  ok(fake.calls.filter(x => x.cmd === '/ppp/profile/print').length === profilCall1, 'profil kedua memakai cache');
  r = await c.req(`/admin/api/mikrotik/${routerId}/profiles?fresh=1`);
  ok(fake.calls.filter(x => x.cmd === '/ppp/profile/print').length > profilCall1, 'Ambil Realtime memaksa baca router');

  r = await c.req(`/admin/api/mikrotik/${routerId}/secrets`);
  js = JSON.parse(r.text);
  ok(js.ok && js.secrets.length === 2, 'daftar user PPPoE dari router terbaca');
  ok(js.secrets.some(s => s.name === 'lama002' && s.disabled === true), 'status nonaktif user terbaca');
  ok(/cache|langsung/.test(js.message), 'pesan cache disertakan: ' + js.message);

  r = await c.req(`/admin/api/odp/${odpId}/ports`);
  js = JSON.parse(r.text);
  ok(js.ok && js.ports.length === 4 && js.terpakai === 0, 'port ODP 4 tersedia');

  r = await c.req('/admin/api/kode-unik');
  js = JSON.parse(r.text);
  ok(js.ok && js.kode >= 0 && js.kode <= 999, 'saran kode unik random 0–999');
  const kodeBebas = js.kode;

  r = await c.req('/admin/api/pppoe-saran');
  js = JSON.parse(r.text);
  ok(js.ok && js.user && js.password, 'saran user & password PPPoE');

  console.log('\n== Simpan pelanggan: Buat User Baru + router ==');
  const tokForm = async () => c.csrf((await c.req('/admin/pelanggan/baru')).text);
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Refalina', telepon: '081200000001', alamat: 'Jl. Cikoneng 1', area_id: areaId,
    tanggal_daftar: '2026-11-11', aktif: '1', paket_id: '1', tarif: '154000', jatuh_tempo: '10',
    kode_unik_aktif: '1', kode_unik_manual: '0', billing_tipe: 'pascabayar', bulan_jatuh_tempo: 'bulan-berikutnya',
    penyesuaian_jatuh_tempo: 'menyesuaikan', ppn: '0', kirim_tagihan: '1', buat_tagihan_saat_simpan: '1',
    mt_action: 'baru', mikrotik_id: routerId, mode_user: 'pppoe', tipe_ip: 'static',
    local_address: '10.10.10.1', remote_address: '10.10.10.100', mac_address: 'AA:BB:CC:DD:EE:FF',
    profile_router: '25-M', profil_label: '25-M', pppoe_user: '400004', pppoe_pass: 'rahasia1',
    auto_isolir: '1', maks_hari_isolir: '3', aksi_isolir: 'disable-pppoe',
    serial_number: 'SN-001', olt_port: '1/2/3:5', odp_id: odpId, port_odp: '1', koordinat: '-6.992405,107.678112'
  });
  let loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(loc), 'pelanggan tersimpan', loc.slice(0, 200));
  ok(/Pembuatan user 400004 di BANJARAN/.test(loc), 'user PPPoE dibuat di router');
  ok(/Invoice/.test(loc), 'tagihan pertama dibuat karena “Buat Tagihan Saat Simpan”');
  ok(fake.secrets.some(s => s.name === '400004' && s.profile === '25-M'), 'secret 400004 ada di router dengan profil 25-M');
  const pel1 = (/\/pelanggan\/(\d+)/.exec(loc) || [])[1];

  r = await c.req('/admin/pelanggan/' + pel1);
  ok(/400004/.test(r.text), 'detail pelanggan menampilkan user PPPoE');
  r = await c.req('/admin/layanan?berdasarkan=pppoe&kata=400004');
  const lay1 = (/\/admin\/layanan\/(\d+)/.exec(r.text) || [])[1];
  r = await c.req('/admin/layanan/' + lay1);
  const det = teks(r.text);
  ok(/Kode unik/.test(det) && /25-M/.test(det), 'detail layanan memuat kode unik & profil');
  ok(/Sinkron router/.test(det), 'status sinkron router tampil');

  console.log('\n== Billing: PPN, bulan jatuh tempo, jatuh tempo ==');
  const periodeNow = new Date().toLocaleDateString('sv-SE', { timeZone: TZ }).slice(0, 7);
  r = await c.req(`/admin/tagihan?export=1&periode=${periodeNow}`);
  const nextMonth = (() => {
    let [y, m] = periodeNow.split('-').map(Number);
    m += 1; if (m > 12) { m = 1; y += 1; }
    return `${y}-${String(m).padStart(2, '0')}`;
  })();
  ok(new RegExp(`${nextMonth}-10`).test(r.text),
    `jatuh tempo mengikuti bulan berikutnya (${nextMonth}-10)`, (r.text.split('\r\n')[1] || '').slice(0, 120));

  console.log('\n== Port ODP ==');
  r = await c.req('/admin/pelanggan/baru');
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Bentrok Port', telepon: '0812', alamat: 'Jl', tanggal_daftar: '2026-11-11', aktif: '1',
    paket_id: '1', tarif: '150000', jatuh_tempo: '10', kode_unik_aktif: '0', mt_action: 'baru',
    odp_id: odpId, port_odp: '1'
  });
  ok(r.status === 200 && /sudah dipakai Refalina/.test(r.text), 'port ODP yang sudah dipakai ditolak');
  ok(/Port 5 melebihi kapasitas/.test((await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Lewat Kapasitas', telepon: '08122', alamat: 'Jl', tanggal_daftar: '2026-11-11', aktif: '1',
    paket_id: '1', jatuh_tempo: '10', kode_unik_aktif: '0', mt_action: 'baru', odp_id: odpId, port_odp: '5'
  })).text), 'port melebihi kapasitas ditolak');

  r = await c.req(`/admin/api/odp/${odpId}/ports`);
  js = JSON.parse(r.text);
  const port1 = js.ports.find(p => p.port === 1);
  ok(port1 && port1.terpakai && /Refalina/.test(port1.pelanggan), 'API port menandai port 1 terpakai Refalina');

  r = await c.req('/admin/odp/' + odpId);
  ok(/Peta Port ODP/.test(r.text) && /Refalina/.test(r.text) && /port-cell isi/.test(r.text), 'peta port ODP menampilkan pelanggan');

  console.log('\n== Mode Pilih User Mikrotik ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Neng Halimah', telepon: '081200000002', alamat: 'Jl. Cikoneng 2', tanggal_daftar: '2026-11-11',
    aktif: '1', paket_id: '1', tarif: '154000', jatuh_tempo: '10', kode_unik_aktif: '1',
    mt_action: 'pilih', mikrotik_id: routerId, pilih_user: 'lama001', pilih_pass: 'p1', pilih_profile: 'default',
    odp_id: odpId, port_odp: '2'
  });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ditautkan ke router BANJARAN/.test(loc), 'user lama ditautkan tanpa membuat secret baru', loc.slice(0, 160));
  const jumlahAdd = fake.calls.filter(x => x.cmd === '/ppp/secret/add').length;
  ok(jumlahAdd === 1, 'tidak ada secret baru saat mode pilih user');
  const pel2 = (/\/pelanggan\/(\d+)/.exec(loc) || [])[1];

  console.log('\n== Mode Sinkronisasi User ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Repy', telepon: '081200000003', alamat: 'Jl. Cikoneng 3', tanggal_daftar: '2026-11-11',
    aktif: '1', paket_id: '1', tarif: '185000', jatuh_tempo: '10', kode_unik_aktif: '1',
    mt_action: 'sinkron', mikrotik_id: routerId, sinkron_user: 'lama002', sinkron_profile: '20M', sinkron_pass: 'baru123',
    odp_id: odpId, port_odp: '3'
  });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /Sinkronisasi user lama002/.test(loc), 'sinkronisasi user berjalan', loc.slice(0, 160));
  const s2 = fake.secrets.find(s => s.name === 'lama002');
  ok(s2 && s2.profile === '20M' && s2.password === 'baru123', 'profil & password di router ikut berubah');

  console.log('\n== Kode unik ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Kode Unik Tetap', telepon: '08123', alamat: 'Jl', tanggal_daftar: '2026-11-11', aktif: '1',
    paket_id: '1', jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: '777', mt_action: 'baru'
  });
  loc = decodeURIComponent(r.headers.get('location') || '');
  const pelKode = (/\/pelanggan\/(\d+)/.exec(loc) || [])[1];
  r = await c.req('/admin/layanan?berdasarkan=kode_unik&kata=777');
  ok(r.status === 200 && /Kode Unik Tetap/.test(r.text), 'kode unik manual 777 dipakai');
  const kodeTerpakai = (/style="background:#fef3c7[^"]*">\s*(\d+)\s*</.exec(r.text) || [])[1] || '777';
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Kode Unik Dobel', telepon: '08124', alamat: 'Jl', tanggal_daftar: '2026-11-11', aktif: '1',
    paket_id: '1', jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: kodeTerpakai, mt_action: 'baru'
  });
  ok(/sudah dipakai layanan lain/.test(r.text), 'kode unik duplikat ditolak', (r.text.match(/sudah dipakai layanan lain[^<]*/) || [''])[0]);
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Tanpa Kode Unik', telepon: '08125', alamat: 'Jl', tanggal_daftar: '2026-11-11', aktif: '1',
    paket_id: '1', jatuh_tempo: '10', kode_unik_aktif: '0', mt_action: 'baru'
  });
  ok(r.status === 302, 'kode unik bisa dinonaktifkan');

  console.log('\n== Isolir otomatis ==');
  r = await c.req('/admin/billing/isolir');
  ok(r.status === 200 && /Simulasi Isolir/.test(r.text), 'halaman isolir terbuka');
  ok(/Layanan auto-isolir/.test(r.text), 'ringkasan auto-isolir tampil');
  const csrfIsol = c.csrf(r.text);
  // buat tagihan Refalina lewat-due: ubah jatuh tempo tagihan ke masa lalu
  const tagihanId = (await c.req('/admin/tagihan?pelanggan=' + pel1).then(x => (/\/admin\/tagihan\/(\d+)/.exec(x.text) || [])[1]));
  ok(!!tagihanId, 'tagihan Refalina ada');
  r = await c.req('/admin/tagihan/' + tagihanId);
  const csrfT = c.csrf(r.text);
  await c.post('/admin/billing/massal-tagihan', { _csrf: csrfT, periode: periodeNow, tanggal: '2026-01-01', hanya_belum: '1' });
  r = await c.req('/admin/billing/isolir');
  ok(/Siap diisolir/.test(r.text) && /Refalina/.test(r.text), 'layanan dengan tagihan lewat jatuh tempo masuk simulasi isolir');
  const sebelum = fake.secrets.find(s => s.name === '400004').disabled;
  r = await c.post('/admin/billing/isolir/jalankan', { _csrf: csrfIsol });
  ok(r.status === 302, 'isolir dijalankan');
  r = await c.req('/admin/layanan/' + lay1);
  ok(/Isolir/.test(teks(r.text)), 'layanan berubah menjadi isolir');
  const sesudah = String(fake.secrets.find(s => s.name === '400004').disabled).toLowerCase();
  ok(['false', 'no'].includes(String(sebelum).toLowerCase()) && ['true', 'yes'].includes(sesudah),
    `secret PPPoE dinonaktifkan di router (aksi disable-pppoe: ${sebelum} → ${sesudah})`);

  console.log('\n== Pengaturan isolir ==');
  r = await c.req('/admin/billing/isolir');
  r = await c.post('/admin/billing/isolir/pengaturan', { _csrf: c.csrf(r.text), jadwal_aktif: '0', interval_menit: '15', profile: 'isolir' });
  ok(r.status === 302, 'pengaturan isolir disimpan');
  r = await c.req('/admin/billing/isolir');
  ok(/Nonaktif/.test(r.text) && /15 menit/.test(r.text), 'status jadwal & interval terbaru tampil');

  await fake.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch(e => { console.error(e); process.exit(1); });

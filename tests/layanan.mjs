// Uji halaman Daftar Layanan (gaya aplikasi billing): toolbar, filter, sub-tab,
// aksi massal, sinkron profil/sync user, kode unik, export — memakai router tiruan
// yang bicara protokol RouterOS API asli.
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5160';
const PORT_API = Number(process.env.FAKE_API_PORT || 19328);
const PASS = 'rahasia';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------ router tiruan (API) */
function startFakeRouter(port) {
  const secrets = [
    { id: '*1', name: 'uji001', password: 'x', service: 'pppoe', profile: 'default', disabled: 'false' },
    { id: '*2', name: 'uji002', password: 'y', service: 'pppoe', profile: '10M', disabled: 'false' }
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
        if (cmd === '/login') { a.password === PASS ? send(['!done']) : (send(['!trap', '=message=invalid user name or password']), send(['!done'])); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.16.2 (stable)', '=uptime=1w2d', '=board-name=RB5009']); send(['!done']); continue; }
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
        if (cmd === '/ppp/secret/set') {
          const found = secrets.find(s => s.id === a['.id']);
          if (!found) { send(['!trap', '=message=no such item']); send(['!done']); continue; }
          Object.assign(found, a); send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') { send(['!re', '=name=default']); send(['!re', '=name=10M']); send(['!re', '=name=20M']); send(['!done']); continue; }
        if (cmd === '/ppp/active/print') { send(['!re', '=name=uji001', '=address=10.0.0.2', '=uptime=1d', '=bytes-in=1073741824', '=bytes-out=0']); send(['!done']); continue; }
        if (cmd === '/interface/print') { send(['!re', '=name=ether1', '=type=ether', '=running=true', '=disabled=false']); send(['!done']); continue; }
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

const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const fake = await startFakeRouter(PORT_API);
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== Prasyarat data ==');
  let r = await c.req('/admin/area');
  let tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'BOJONGSOANG', nama: 'BOJONGSOANG', alamat: 'Bojongsoang', publik: '1', aktif: '1', operator: 'NOC' });
  r = await c.req('/admin/area');
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];
  ok(!!areaId, 'area dibuat');

  r = await c.req('/admin/mikrotik/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/mikrotik', {
    _csrf: tok, integrasi: 'router', nama: 'CIKONENG', host: '127.0.0.1', mode: 'api', port: String(PORT_API),
    api_port: '443', username: 'admin', password: PASS, aktif: '1',
    cache_aktif: '1', cache_sync_user: '1', cache_monitor: '1', cache_secret: '1', cache_profile: '1', cache_active: '1',
    ttl_secret: '300', ttl_profile: '1800', ttl_active: '60'
  });
  const routerId = (/\/admin\/mikrotik\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  ok(!!routerId, 'router CIKONENG dibuat');

  // 3 pelanggan + layanan (2 punya PPPoE di router, 1 tanpa router)
  const pelangganIds = [];
  for (const [nama, user, paket, koord] of [
    ['Refalina', 'uji001', '2', '-6.9924050,107.6781120'],
    ['neng halimah', 'uji002', '2', '-6.9920280,107.6776470'],
    ['reppy', 'uji003', '3', '-6.8833210,107.6335080']
  ]) {
    r = await c.req('/admin/pelanggan/baru');
    tok = c.csrf(r.text);
    r = await c.post('/admin/pelanggan', {
      _csrf: tok, nama, telepon: '0812000' + pelangganIds.length, alamat: 'Jl. Uji', area_id: areaId, koordinat: koord,
      tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1', paket_id: paket, tarif: '154000',
      jatuh_tempo: '10', pppoe_user: user, pppoe_pass: 'pw', mikrotik_id: pelangganIds.length < 2 ? routerId : ''
    });
    const pid = (/\/admin\/pelanggan\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
    pelangganIds.push(pid);
  }
  ok(pelangganIds.filter(Boolean).length === 3, '3 pelanggan + layanan dibuat');

  console.log('\n== Halaman Daftar Layanan ==');
  r = await c.req('/admin/layanan');
  const html = r.text;
  ok(r.status === 200, 'halaman terbuka');
  for (const label of ['Daftar Layanan', 'Pelanggan', 'Kapasitas ODP', 'Analytics']) ok(html.includes(label), `tab atas: ${label}`);
  for (const label of ['Tambah', 'Scan Kartu', 'Export', 'Kolom', 'Laporkan Sinkronisasi Tertinggal', 'Update Massal', 'Update User Profile', 'Hapus Terpilih', 'Cetak Kartu Terpilih']) {
    ok(html.includes(label), `toolbar: ${label}`);
  }
  for (const label of ['Tampil', 'Area', 'Status', 'Media', 'Router', 'Cari Berdasarkan', 'Kata Kunci', 'Aksi']) ok(html.includes(label), `filter: ${label}`);
  for (const label of ['List Isolir', 'Unsync', 'Double Sinkronisasi', 'Audit IP Statis', 'Cek Sinkron Profile', 'Statistik', 'Pemakaian', 'Pengaturan Layanan']) {
    ok(html.includes(label), `sub-tab: ${label}`);
  }
  ok((html.match(/data-col="/g) || []).length >= 8, 'kolom tabel bisa dipilih');
  const baris = (html.match(/name="ids"/g) || []).length;
  ok(baris === 3, `3 baris layanan tampil (${baris})`);
  ok(/Refalina/.test(html) && /neng halimah/.test(html), 'nama pelanggan tampil');
  ok(/CIKONENG \(127\.0\.0\.1:\d+\)/.test(html), 'kolom Mikrotik menampilkan alias router + IP:port');
  ok(/uji001 \/ default/.test(html), 'kolom Mikrotik menampilkan User/Profile');
  ok(/Rute/.test(html), 'badge Rute tampil saat koordinat ada');
  ok(/tahun \d+ bulan \d+ hari/.test(html), 'register layanan menampilkan durasi');
  ok(/Rp 154\.000/.test(html), 'harga tampil terformat');
  const kodeUnik = await c.req('/admin/layanan?tampil=100');
  ok((kodeUnik.text.match(/style="background:#fef3c7/g) || []).length === 3, 'setiap layanan punya kode unik');
  ok(/data-clock/.test(html) && /Timezone/.test(html), 'jam & timezone tampil di topbar');

  console.log('\n== Filter ==');
  r = await c.req('/admin/layanan?status=aktif');
  ok((r.text.match(/name="ids"/g) || []).length === 3, 'filter status aktif');
  r = await c.req('/admin/layanan?berdasarkan=nama&kata=reppy');
  ok((r.text.match(/name="ids"/g) || []).length === 1, 'cari berdasarkan nama');
  r = await c.req('/admin/layanan?berdasarkan=pppoe&kata=uji002');
  ok(/neng halimah/.test(r.text) && (r.text.match(/name="ids"/g) || []).length === 1, 'cari berdasarkan PPPoE');
  r = await c.req(`/admin/layanan?router=${routerId}`);
  ok((r.text.match(/name="ids"/g) || []).length === 2, 'filter per router');
  r = await c.req('/admin/layanan?router=tanpa');
  ok((r.text.match(/name="ids"/g) || []).length === 1, 'filter tanpa router');
  r = await c.req(`/admin/layanan?area=${areaId}`);
  ok((r.text.match(/name="ids"/g) || []).length === 3, 'filter per area');
  r = await c.req('/admin/layanan?tampil=15');
  ok(/name="tampil"/.test(r.text), 'pilihan jumlah baris tampil');

  console.log('\n== Tab & sub-tab ==');
  for (const [url, kata] of [
    ['/admin/layanan?tab=pelanggan', 'Pelanggan'],
    ['/admin/layanan?tab=kapasitas', 'Kapasitas ODP'],
    ['/admin/layanan?tab=analytics', 'Per Router'],
    ['/admin/layanan?sub=statistik', 'Status Sinkronisasi'],
    ['/admin/layanan?sub=pengaturan', 'Pengaturan Layanan'],
    ['/admin/layanan?sub=unsync', 'Daftar Layanan'],
    ['/admin/layanan?sub=double', 'Daftar Layanan'],
    ['/admin/layanan?sub=ip', 'Daftar Layanan']
  ]) {
    r = await c.req(url);
    ok(r.status === 200 && r.text.includes(kata), `${url} → ${kata}`);
  }
  r = await c.req('/admin/layanan?sub=unsync');
  // Dua pelanggan pertama dibuat dengan router → secret langsung dibuat (status ok).
  // Hanya layanan tanpa router yang tersisa di daftar unsync.
  ok((r.text.match(/name="ids"/g) || []).length === 1,
    'layanan tanpa router tetap unsync (' + (r.text.match(/name="ids"/g) || []).length + ')');

  console.log('\n== Sinkron / update user profile (router nyata) ==');
  r = await c.req('/admin/layanan?sub=pengaturan');
  tok = c.csrf(r.text);
  r = await c.req('/admin/layanan');
  const allIds = [...r.text.matchAll(/name="ids" value="(\d+)"/g)].map(m => m[1]);
  ok(allIds.length === 3, 'id layanan terkumpul');

  const body = new URLSearchParams();
  body.set('_csrf', c.csrf(r.text));
  body.set('action', 'update-profile');
  body.set('profile', 'default');
  for (const id of allIds) body.append('ids', id);
  r = await c.req('/admin/layanan/bulk', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  const flash = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(flash), 'aksi massal Update User Profile berjalan', flash.slice(0, 160));
  ok(/disinkronkan ke router/.test(flash), 'laporan sukses sinkron');
  ok(fake.secrets.some(s => s.name === 'uji003'), 'PPPoE yang belum ada dibuat di router');
  ok(fake.calls.some(x => x.cmd === '/ppp/secret/add'), 'router benar-benar menerima perintah add');

  r = await c.req('/admin/layanan?sub=unsync');
  const sisaUnsync = (r.text.match(/name="ids"/g) || []).length;
  ok(sisaUnsync === 0, `setelah sinkron, tidak ada layanan unsync (${sisaUnsync})`);

  console.log('\n== Cek Sinkron Profile ==');
  // ubah profile di router supaya terdeteksi "beda"
  const uji002 = fake.secrets.find(s => s.name === 'uji002');
  uji002.profile = '20M';
  r = await c.req('/admin/layanan?sub=profil&cek=1');
  ok(r.status === 200, 'halaman cek profil berjalan');
  ok(/Beda profil/.test(r.text) || /beda/.test(r.text), 'perbedaan profil terdeteksi');
  ok(/Router: 20M/.test(r.text), 'nilai profil router dibandingkan dengan aplikasi');

  console.log('\n== Kode unik ==');
  r = await c.req(`/admin/layanan/${allIds[0]}`);
  const lama = (/Kode unik[^0-9]*(\d{3})/.exec(teks(r.text)) || [])[1] || '';
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${allIds[0]}/kode-unik`, { _csrf: tok });
  ok(r.status === 302, 'regenerasi kode unik satu layanan');
  r = await c.req(`/admin/layanan/${allIds[0]}`);
  const baru = (/Kode unik[^0-9]*(\d{3})/.exec(teks(r.text)) || [])[1] || '';
  ok(baru && baru !== lama, `kode unik berubah (${lama} → ${baru})`);
  r = await c.req('/admin/layanan?sub=pengaturan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/layanan/kode-unik-semua', { _csrf: tok });
  ok(r.status === 302, 'regenerasi semua kode unik');

  console.log('\n== Pengaturan layanan ==');
  r = await c.req('/admin/layanan?sub=pengaturan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/layanan/pengaturan', { _csrf: tok, profile_default: '10M', tampil_default: '25', auto_sync: '0', kode_prefix: 'LYN', jatuh_tempo: '12', timezone: 'Asia/Jakarta' });
  ok(r.status === 302, 'pengaturan layanan disimpan');
  r = await c.req('/admin/layanan?sub=pengaturan');
  ok(/value="10M"/.test(r.text), 'profile default tersimpan');
  ok(/value="25" selected/.test(r.text), 'jumlah baris default tersimpan');

  console.log('\n== Export & cetak kartu ==');
  r = await c.req('/admin/layanan?export=1&kolom=semua');
  ok(r.status === 200 && /text\/csv/.test(r.headers.get('content-type') || ''), 'export CSV semua kolom');
  ok(/No. Layanan/.test(r.text) && /Kode Unik/.test(r.text), 'header CSV lengkap');
  ok(r.text.split('\r\n').length >= 4, 'CSV berisi baris data');
  r = await c.req('/admin/layanan?export=1&format=excel');
  ok(/vnd\.ms-excel/.test(r.headers.get('content-type') || ''), 'export Excel (.xls)');
  r = await c.req(`/admin/layanan/kartu?ids=${allIds.slice(0, 2).join(',')}`);
  ok(r.status === 200 && /Cetak Kartu Layanan/.test(r.text) && /<img/.test(r.text), 'cetak kartu terpilih berisi QR');
  ok(teks(r.text).includes('Kode unik'), 'kartu memuat kode unik');

  console.log('\n== Hapus massal ==');
  r = await c.req('/admin/layanan');
  const hapusId = allIds[2];
  const body2 = new URLSearchParams();
  body2.set('_csrf', c.csrf(r.text));
  body2.set('action', 'hapus');
  body2.append('ids', hapusId);
  r = await c.req('/admin/layanan/bulk', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body2.toString() });
  ok(r.status === 302 && /ok=/.test(r.headers.get('location') || ''), 'hapus terpilih berjalan');
  r = await c.req('/admin/layanan');
  ok((r.text.match(/name="ids"/g) || []).length === 2, 'layanan berkurang menjadi 2');
  const body3 = new URLSearchParams();
  body3.set('_csrf', c.csrf(r.text));
  body3.set('action', 'hapus');
  r = await c.req('/admin/layanan/bulk', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body3.toString() });
  ok(/err=/.test(r.headers.get('location') || ''), 'hapus tanpa pilihan ditolak dengan pesan');

  await fake.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch(e => { console.error(e); process.exit(1); });

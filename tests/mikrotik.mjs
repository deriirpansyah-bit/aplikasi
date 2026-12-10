// Uji klien RouterOS API BillingNet terhadap router tiruan yang berbicara
// protokol API asli (kata berpanjang + login challenge), plus uji lewat HTTP admin.
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');
const mikrotik = require('../src/integrations/mikrotik.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5120';
const PORT_API = Number(process.env.FAKE_API_PORT || 18328);
const PORT_API_LEGACY = PORT_API + 1;
const PORT_CLOSED = PORT_API + 2;
const PASSWORD = 'rahasia123';

let pass = 0;
let fail = 0;
const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------ router tiruan (API) */

function startFakeRouter({ port, legacy = false, password = PASSWORD }) {
  const state = { calls: [], secrets: [{ id: '*1', name: 'pelanggan1', password: 'x', service: 'pppoe', profile: 'default', disabled: 'false' },
    { id: '*2', name: 'pelanggan2', password: 'y', service: 'pppoe', profile: 'default', disabled: 'true' }] };
  const server = net.createServer((socket) => {
    const parser = new rosApi.SentenceParser();
    let challenge = '9f2ab34cd50102fe';
    const send = (words) => { if (!socket.destroyed) socket.write(rosApi.encodeSentence(words)); };
    const attrsOf = (words) => {
      const attrs = {};
      for (const w of words.slice(1)) {
        if (w.charAt(0) !== '=') continue;
        const eq = w.indexOf('=', 1);
        if (eq > 0) attrs[w.slice(1, eq)] = w.slice(eq + 1);
      }
      return attrs;
    };
    socket.on('data', (chunk) => {
      for (const words of parser.push(chunk)) {
        const cmd = words[0];
        const a = attrsOf(words);
        state.calls.push({ cmd, attrs: a });
        if (cmd === '/login') {
          const md5Expected = require('node:crypto').createHash('md5')
            .update(Buffer.concat([Buffer.from([0]), Buffer.from(password), Buffer.from(challenge, 'hex')])).digest('hex');
          if (legacy) {
            if (a.password === md5Expected) send(['!done']);
            else send(['!done', `=ret=${challenge}`]);
          } else if (a.password === password) {
            send(['!done']);
          } else if (a.password === md5Expected) {
            send(['!done']);
          } else {
            send(['!trap', '=message=invalid user name or password']);
            send(['!done']);
          }
          continue;
        }
        if (cmd === '/system/resource/print') {
          send(['!re', '=version=7.16.2 (stable)', '=uptime=3w4d2h', '=board-name=CCR2004-1G-12S+2XS', '=cpu-load=7', '=architecture-name=arm64']);
          send(['!done']);
          continue;
        }
        if (cmd === '/system/identity/print') { send(['!re', '=name=RB-Fake-01']); send(['!done']); continue; }
        if (cmd === '/interface/print') {
          // hormati query ?name=… seperti RouterOS asli
          const q = (words.find(w => String(w).startsWith('?name=')) || '').slice(6);
          const semua = [
            { name: 'ether1', type: 'ether', rx: 1048576, tx: 524288 },
            { name: 'pppoe-out1', type: 'pppoe-out', rx: 2048, tx: 4096 },
            { name: '<pppoe-pelanggan1>', type: 'pppoe-in', rx: 1048576, tx: 524288 }
          ];
          const kirim = q ? semua.filter(i => i.name === q) : semua;
          for (const i of kirim) {
            send(['!re', `=name=${i.name}`, `=type=${i.type}`, '=running=true', '=disabled=false', `=rx-byte=${i.rx}`, `=tx-byte=${i.tx}`]);
          }
          send(['!done']);
          continue;
        }
        if (cmd === '/ppp/active/print') {
          send(['!re', '=name=pelanggan1', '=address=10.10.0.2', '=service=pppoe', '=uptime=1d2h', '=bytes-in=1073741824', '=bytes-out=536870912']);
          send(['!re', '=name=pelanggan2', '=address=10.10.0.3', '=service=pppoe', '=uptime=4h', '=bytes-in=268435456', '=bytes-out=134217728']);
          send(['!done']);
          continue;
        }
        if (cmd === '/ip/hotspot/active/print') {
          send(['!re', '=user=hotspot1', '=address=192.168.10.20', '=uptime=2h', '=mac-address=AA:BB:CC:DD:EE:01']);
          send(['!done']);
          continue;
        }
        if (cmd === '/ppp/secret/print') {
          for (const s of state.secrets) {
            send(['!re', `=.id=${s.id}`, `=name=${s.name}`, `=password=${s.password}`, `=service=${s.service}`, `=profile=${s.profile}`, `=disabled=${s.disabled}`]);
          }
          send(['!done']);
          continue;
        }
        if (cmd === '/ppp/secret/add') {
          const id = '*' + (state.secrets.length + 1);
          state.secrets.push({ id, name: a.name, password: a.password, service: a.service || 'pppoe', profile: a.profile || 'default', disabled: a.disabled || 'false' });
          send(['!done', `=ret=${id}`]);
          continue;
        }
        if (cmd === '/ppp/secret/set') {
          const found = state.secrets.find(s => s.id === a['.id']);
          if (!found) { send(['!trap', '=message=no such item']); send(['!done']); continue; }
          Object.assign(found, a);
          send(['!done']);
          continue;
        }
        if (cmd === '/ppp/profile/print') { send(['!re', '=name=default']); send(['!re', '=name=20M']); send(['!done']); continue; }
        if (cmd === '/system/reboot') { send(['!done']); setTimeout(() => socket.destroy(), 30); continue; }
        send(['!trap', `=message=no such command: ${cmd}`]);
        send(['!done']);
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, state, close: () => new Promise(r => server.close(r)) }));
  });
}

/* --------------------------------------------------------- klien modul */

async function modulTests() {
  console.log('\n== Protokol RouterOS API ==');
  const device = { nama: 'Fake RB', host: '127.0.0.1', port: PORT_API, username: 'admin', password: PASSWORD, mode: 'api', timeout: 5000 };

  const t = await mikrotik.test(device);
  ok(t.ok, 'tes koneksi API berhasil', t.message);
  ok(/7\.16\.2/.test(t.version || ''), 'versi RouterOS terbaca (' + t.version + ')');
  ok(/RB-Fake-01/.test(t.message), 'identity router terbaca');
  ok(t.transport === 'api', 'transport terdeteksi api');
  ok(typeof t.latency === 'number' && t.latency >= 0, 'latensi tercatat ' + t.latency + ' ms');

  const ifaces = await mikrotik.interfaces(device);
  ok(ifaces.length === 3, 'daftar interface terbaca (' + ifaces.length + ')');
  ok(ifaces[0].name === 'ether1' && ifaces[0].running === true, 'field interface dipetakan');

  const active = await mikrotik.pppActive(device);
  ok(active.length === 2 && active[0].name === 'pelanggan1', 'sesi PPPoE aktif terbaca');
  ok(active[0].bytesIn === 1073741824, 'byte in/out terbaca untuk hitung pemakaian');

  const secrets = await mikrotik.pppSecrets(device);
  ok(secrets.length === 2 && secrets[0].id === '*1', 'secret PPPoE + .id terbaca');
  ok(secrets[1].disabled === true, 'flag disabled diparse ke boolean');

  const itf = await mikrotik.interfaceTraffic(device, 'pelanggan1');
  ok(itf && itf.name === '<pppoe-pelanggan1>' && itf.rx === 1048576, 'counter interface per user terbaca (' + (itf ? itf.name : '-') + ')');
  const itfKosong = await mikrotik.interfaceTraffic(device, 'tidak-ada-user');
  ok(itfKosong === null, 'user tanpa interface → null (tidak mengarang angka)');

  const profiles = await mikrotik.pppProfiles(device);
  ok(profiles.length === 2 && profiles.includes('20M'), 'profil PPP terbaca');

  const add = await mikrotik.upsertSecret(device, { name: 'pelangganBaru', password: 'abc123', profile: 'default', disabled: false });
  ok(add.ok, 'tambah secret baru via API', add.message);
  const afterAdd = await mikrotik.pppSecrets(device);
  ok(afterAdd.some(s => s.name === 'pelangganBaru'), 'secret baru benar-benar ada di router');

  const upd = await mikrotik.upsertSecret(device, { name: 'pelanggan1', password: 'baru456', profile: '20M', disabled: false });
  ok(upd.ok && /diperbarui/.test(upd.message), 'secret lama diperbarui (set), bukan duplikat', upd.message);

  const off = await mikrotik.disableSecret(device, 'pelanggan1', true);
  ok(off.ok && /dinonaktifkan/.test(off.message), 'isolir via API (disabled=yes)', off.message);

  const on = await mikrotik.disableSecret(device, 'pelanggan1', false);
  ok(on.ok && /diaktifkan/.test(on.message), 'aktifkan kembali via API');

  const missing = await mikrotik.disableSecret(device, 'tidak-ada', true);
  ok(!missing.ok && /tidak ditemukan/.test(missing.message), 'secret tidak ada → error jelas');

  const rb = await mikrotik.reboot(device);
  ok(rb.ok, 'reboot dikirim lewat API', rb.message);

  console.log('\n== Penanganan error nyata ==');
  const salah = await mikrotik.test({ ...device, password: 'salah' });
  ok(!salah.ok, 'password salah → gagal (bukan sukses palsu)');
  ok(/login ditolak|password/i.test(salah.message), 'pesan error menuntun perbaikan: ' + salah.message);

  const tutup = await mikrotik.test({ ...device, port: PORT_CLOSED });
  ok(!tutup.ok, 'port tertutup → gagal');
  ok(/ditolak|timeout/i.test(tutup.message), 'pesan menyebut koneksi ditolak/timeout: ' + tutup.message);

  console.log('\n== Login RouterOS lama (challenge md5) ==');
  const legacy = await mikrotik.test({ ...device, port: PORT_API_LEGACY });
  ok(legacy.ok, 'login challenge md5 didukung (RouterOS < 6.43)', legacy.message);
  ok(/7\.16\.2/.test(legacy.version || ''), 'data terbaca setelah login legacy');

  console.log('\n== Diagnosa tiga port ==');
  const diag = await mikrotik.diagnose(device);
  ok(diag.length >= 3, 'menguji beberapa metode sekaligus (' + diag.length + ')');
  ok(diag[0].target.endsWith(':' + PORT_API), 'port tersimpan diuji lebih dulu (' + diag[0].target + ')');
  ok(diag[0].ok === true && diag[0].tcp === true, 'port API hidup: TCP & login ok');
  ok(diag.some(r => r.ok === false && r.tcp === false), 'port tertutup dilaporkan (TCP tertutup) sesuai kenyataan');
}

/* ----------------------------------------------------------- uji HTTP */

function makeClient() {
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

async function httpTests(fake) {
  console.log('\n== Lewat panel admin ==');
  const c = makeClient();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  let r = await c.req('/admin/mikrotik');
  ok(r.status === 200, 'halaman Mikrotik terbuka');
  const token = c.csrf(r.text);

  r = await c.post('/admin/mikrotik', {
    _csrf: token, integrasi: 'router', nama: 'CIKONENG', host: '127.0.0.1', mode: 'api',
    port: String(PORT_API), api_port: '443', username: 'admin', password: PASSWORD, aktif: '1',
    hotspot: '1', cache_aktif: '1', cache_sync_user: '1', cache_monitor: '1',
    cache_secret: '1', cache_profile: '1', cache_active: '1',
    ttl_secret: '300', ttl_profile: '1800', ttl_active: '60'
  });
  ok(r.status === 302, 'router disimpan dengan IP + port API + cache');
  const id = (/\/admin\/mikrotik\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  ok(!!id, 'id perangkat terbaca');

  r = await c.req(`/admin/mikrotik/${id}`);
  ok(/API · 127\.0\.0\.1:\d+/.test(r.text), 'detail menampilkan label API + host:port');
  ok(/Fitur hotspot/.test(r.text) && /Cache Data Mikrotik/.test(r.text), 'panel hotspot & cache tampil di detail');
  const token2 = c.csrf(r.text);

  r = await c.req(`/admin/mikrotik/${id}/edit`);
  ok(/Alias/.test(r.text) && /Fitur Router/.test(r.text), 'form edit bergaya halaman integrasi');
  ok(/name="ttl_secret"[^>]*value="300"/.test(r.text), 'TTL Secret tersimpan 300 detik');
  ok(/name="ttl_profile"[^>]*value="1800"/.test(r.text), 'TTL Profile tersimpan 1800 detik');
  ok(/name="ttl_active"[^>]*value="60"/.test(r.text), 'TTL Active tersimpan 60 detik');
  ok((r.text.match(/class="toggle"/g) || []).length === 7, 'tujuh sakelar (hotspot + 6 cache) tampil');
  const tokenEdit = c.csrf(r.text);

  r = await c.post(`/admin/mikrotik/${id}/tes`, { _csrf: token2 });
  const loc = r.headers.get('location') || '';
  ok(r.status === 302 && /ok=/.test(loc) && !/err=/.test(loc), 'tombol Tes koneksi sukses', loc);
  ok(/Terhubung via API/.test(decodeURIComponent(loc)), 'pesan tes menyebut protokol API');

  r = await c.req(`/admin/mikrotik/${id}`);
  ok(/online/.test(r.text), 'status perangkat jadi online');
  ok(/7\.16\.2/.test(r.text), 'versi RouterOS tersimpan & tampil');

  const hitung = (cmd) => fake.state.calls.filter(x => x.cmd === cmd).length;
  const callActiveAwal = hitung('/ppp/active/print');

  r = await c.req(`/admin/mikrotik/${id}?live=1`);
  const token3 = c.csrf(r.text);
  ok(/Sesi PPPoE Aktif/.test(r.text), 'data langsung: sesi PPPoE tampil');
  ok(/pelanggan1/.test(r.text), 'nama sesi dari router muncul');
  ok(/ether1/.test(r.text), 'daftar interface dari router muncul');
  ok(hitung('/ppp/active/print') > callActiveAwal, 'panggilan pertama membaca router');
  ok(/hotspot1/.test(r.text) && /User Hotspot Aktif/.test(r.text), 'fitur hotspot menampilkan user hotspot aktif dari router');
  const setelahPertama = hitung('/ppp/active/print');

  r = await c.req(`/admin/mikrotik/${id}?live=1`);
  ok(hitung('/ppp/active/print') === setelahPertama, 'panggilan kedua memakai cache (router tidak dipanggil lagi)');
  const teksHalaman = r.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const mCache = /Data dari cache lokal \(umur (\d+) detik, TTL (\d+) detik\)/.exec(teksHalaman);
  ok(!!mCache, 'UI menyebut data dari cache + umur + TTL',
    (teksHalaman.match(/Data dari[^.]{0,120}/) || teksHalaman.match(/Gagal membaca[^.]{0,160}/) || teksHalaman.match(/Data diambil[^.]{0,60}/) || ['TIDAK ADA ALERT'])[0].trim());
  ok(mCache && Number(mCache[2]) === 60, 'TTL yang ditampilkan sama dengan setting (60 detik)');

  r = await c.req(`/admin/mikrotik/${id}?live=1&fresh=1`);
  ok(hitung('/ppp/active/print') > setelahPertama, '“Ambil data terbaru” memaksa baca router');
  const setelahFresh = hitung('/ppp/active/print');

  r = await c.post(`/admin/mikrotik/${id}/cache-kosong`, { _csrf: c.csrf(r.text) });
  ok(r.status === 302, 'tombol kosongkan cache berjalan');
  r = await c.req(`/admin/mikrotik/${id}?live=1`);
  ok(hitung('/ppp/active/print') > setelahFresh, 'setelah cache dikosongkan, data dibaca ulang dari router');

  r = await c.post(`/admin/mikrotik/${id}/reboot`, { _csrf: token3 });
  ok(r.status === 302 && /ok=/.test(r.headers.get('location') || ''), 'reboot lewat aplikasi');

  r = await c.req(`/admin/mikrotik/${id}/diagnosa`);
  ok(r.status === 200 && /Hasil Uji Port/.test(r.text), 'halaman diagnosa port tampil');
  ok(/login ok/.test(r.text) && /RouterOS API/.test(r.text), 'diagnosa melaporkan port yang hidup + protokolnya');

  console.log('\n== Sinkron layanan → secret PPPoE ==');
  const token4 = c.csrf((await c.req('/admin/pelanggan')).text);
  r = await c.post('/admin/pelanggan', {
    _csrf: token4, nama: 'Pelanggan API', telepon: '0812000111', alamat: 'Jl. API 1',
    tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '150000', jatuh_tempo: '10', pppoe_user: 'pelangganBaru', pppoe_pass: 'rahasia', mikrotik_id: id
  });
  ok(r.status === 302, 'pelanggan + layanan dengan PPPoE dibuat');
  r = await c.req('/admin/layanan');
  const layananId = (/\/admin\/layanan\/(\d+)/.exec(r.text) || [])[1];
  const token5 = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${layananId}/sinkron`, { _csrf: token5, profile: 'default' });
  const loc2 = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(loc2), 'tombol Sinkron ke Mikrotik sukses', loc2);
  ok(/Secret PPPoE pelangganBaru/.test(loc2), 'pesan menyebut secret PPPoE yang dibuat/diperbarui');
}

/* -------------------------------------------------------------- runner */

const run = async () => {
  const fake = await startFakeRouter({ port: PORT_API });
  const legacy = await startFakeRouter({ port: PORT_API_LEGACY, legacy: true });
  try {
    await modulTests();
    await httpTests(fake);
  } finally {
    await fake.close();
    await legacy.close();
  }
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error(e); process.exit(1); });

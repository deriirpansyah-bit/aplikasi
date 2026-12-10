// Uji kartu "Konfigurasi Sinkronisasi Mikrotik" pada Edit Layanan:
//  - struktur & teks sama seperti gambar (Router Aktif, Cek Koneksi, checkbox sinkron,
//    Cek user di Mikrotik, Ringkasan pilihan user, Panduan, Mode User, Tipe IP,
//    User Mikrotik, Profil Mikrotik, MAC Address, Integrasi GenieACS)
//  - fungsi nyata: cek koneksi, cek user, dan checkbox yang menentukan aksi ke router
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5610';
const PORT_API = Number(process.env.FAKE_API_PORT || 24328);
const PASS = 'rahasia';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function startFakeRouter(port) {
  const secrets = [{ id: '*1', name: 'ckn16000548', password: 'lama', service: 'pppoe', profile: '35M', disabled: 'false' }];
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
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.25 (stable)', '=uptime=2w']); send(['!done']); continue; }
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
        if (cmd === '/ppp/profile/print') { send(['!re', '=name=default']); send(['!re', '=name=35M']); send(['!done']); continue; }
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
  const json = (path) => req(path).then(r => JSON.parse(r.text));
  return { req, post, csrf, json };
}

const run = async () => {
  const fake = await startFakeRouter(PORT_API);
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== Prasyarat ==');
  let r = await c.req('/admin/mikrotik/baru');
  let tok = c.csrf(r.text);
  r = await c.post('/admin/mikrotik', {
    _csrf: tok, integrasi: 'router', nama: 'CIKONENG', host: '127.0.0.1', mode: 'api', port: String(PORT_API),
    api_port: '443', username: 'admin', password: PASS, aktif: '1',
    cache_aktif: '1', cache_sync_user: '1', cache_monitor: '1', cache_secret: '1', cache_profile: '1', cache_active: '1',
    ttl_secret: '300', ttl_profile: '1800', ttl_active: '60'
  });
  const routerId = (/\/admin\/mikrotik\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  r = await c.req('/admin/mikrotik');
  const tokenM = c.csrf(r.text);
  ok(!!routerId, 'router CIKONENG (fake API) dibuat');
  // set status online supaya label "Connected" tampil seperti gambar
  await c.post(`/admin/mikrotik/${routerId}/tes`, { _csrf: tokenM });

  r = await c.post('/admin/pelanggan', {
    _csrf: await (async () => c.csrf((await c.req('/admin/pelanggan/baru')).text))(),
    nama: 'melani', telepon: '0812', alamat: 'Cijeruk', tanggal_daftar: '2026-11-11', aktif: '1',
    paket_id: '1', tarif: '154000', jatuh_tempo: '10', kode_unik_aktif: '1',
    mt_action: 'baru', pppoe_user: 'ckn16000548'
  });
  const pelId = (/\/pelanggan\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  r = await c.req('/admin/layanan');
  const layananId = (/\/admin\/layanan\/(\d+)/.exec(r.text) || [])[1];
  ok(!!pelId && !!layananId, 'pelanggan + layanan dibuat');

  console.log('\n== Struktur kartu (sesuai gambar) ==');
  // hubungkan router ke layanan agar status "Connected" tampil seperti gambar
  r = await c.req(`/admin/layanan/${layananId}/edit`);
  await c.post(`/admin/layanan/${layananId}`, {
    _csrf: c.csrf(r.text), pelanggan_id: String(pelId), kode: 'lyn00001', paket_id: '1', tarif: '154000',
    jatuh_tempo: '10', status: 'aktif', tanggal_aktif: '2026-11-11', mikrotik_id: String(routerId),
    pppoe_user: 'ckn16000548', profile_router: '35M', mode_user: 'pppoe', tipe_ip: 'dhcp', mt_action: ''
  });
  r = await c.req(`/admin/layanan/${layananId}/edit`);
  const html = r.text;
  ok(r.status === 200, 'halaman edit terbuka');
  ok(/<h2>Konfigurasi Mikrotik<\/h2>/.test(html), 'judul kartu: Konfigurasi Mikrotik');
  ok(/Router Aktif/.test(html) && /id="f-mikrotik_id"/.test(html), 'field Router Aktif');
  ok(/id="btn-cek-router"/.test(html) && /Cek Koneksi/.test(html), 'tombol Cek Koneksi');
  ok(/id="router-status"[^>]*data-state="ok"[^>]*>Terhubung \(7\.25\)/.test(html), 'status tersimpan tampil "Terhubung (7.25)"');
  ok(/name="sinkron_aktif"/.test(html) && /Ganti koneksi \/ sinkronisasi user/.test(html), 'checkbox Ganti koneksi / sinkronisasi user');
  ok(/id="btn-cek-user"/.test(html) && /Cek user di Mikrotik/.test(html), 'tombol Cek user di Mikrotik');
  ok(/Ringkasan pilihan user MikroTik/.test(html) && /id="btn-panduan"/.test(html), 'kotak ringkasan + Panduan MikroTik');
  ok(/Sync User:<\/strong> aplikasi hanya menautkan layanan ke user yang sudah ada di router dan tidak mengubah\s*password/.test(html.replace(/\n/g, ' ')), 'teks penjelasan Sync User');
  ok(/Buat User Baru:<\/strong> aplikasi akan membuat PPPoE secret, Hotspot user, simple queue Static, atau IP\s*Binding/.test(html.replace(/\n/g, ' ')), 'teks penjelasan Buat User Baru');
  ok(/id="panduan-mikrotik"/.test(html), 'panel panduan tersedia');
  ok(/name="mode_user"/.test(html) && /Mode User/.test(html), 'field Mode User');
  ok(/Pilihan User Mikrotik/.test(html) && (html.match(/name="pilihan_user"/g) || []).length === 2, 'radio Pilihan User Mikrotik (2 opsi)');
  ok(/value="sync"[^>]*checked/.test(html), 'default pilihan: Sinkronisasi User');
  ok(/<select class="input" id="daftar-user"/.test(html), 'Daftar User berupa dropdown dari router');
  ok((html.match(/size="8"/g) || []).length === 0, 'bukan listbox lagi (sesuai gambar)');
  ok(/Memilih user akan mengisi field User\/Profil/.test(html), 'hint "Memilih user akan mengisi field User/Profil"');
  ok(/id="btn-realtime"/.test(html) && /Ambil Realtime/.test(html), 'tombol Ambil Realtime ada');
  ok(/id="cache-info"/.test(html) && /mt-cache-row/.test(html), 'baris info cache router tampil');
  ok(/name="profil_label"/.test(html), 'field Profil (label) ada');
  ok(/name="profile_router"/.test(html), 'field Profil Mikrotik ada');
  ok(/name="sinkron_aktif"[^>]*value="1" checked/.test(html), 'checkbox sinkronisasi tercentang saat layanan sudah punya router');
  ok(/name="tipe_ip"/.test(html) && /<span class="fld-label">Tipe IP<\/span>/.test(html), 'field Tipe IP tampil');
  ok(/name="pppoe_user"/.test(html) && /User Mikrotik/.test(html), 'field User Mikrotik');
  ok(/name="mac_address"/.test(html), 'field MAC Address');
  ok(/name="mt_action"/.test(html), 'hidden mt_action untuk aksi sinkron');
  ok(/Integrasi GenieACS/.test(html) && /Belum aktif/.test(html), 'kartu GenieACS dengan badge jujur (belum aktif)');
  ok(/name="acs_id"/.test(html) && /Device ID/.test(html), 'field ACS & Device ID ada');
  ok((html.match(/name="mikrotik_id"/g) || []).length === 1, 'Router Aktif tidak ganda');
  ok((html.match(/name="pppoe_user"/g) || []).length === 1, 'User Mikrotik tidak ganda');
  ok(/sinkron-mikrotik\.js/.test(html), 'skrip kartu sinkronisasi dimuat');

  console.log('\n== API: cek koneksi & cek user ==');
  const st = await c.json(`/admin/api/mikrotik/${routerId}/status`);
  ok(st.ok && /7\.25/.test(st.version), 'Cek Koneksi mengembalikan versi router (v7.25)', st.message);
  const sec = await c.json(`/admin/api/mikrotik/${routerId}/secrets`);
  ok(sec.ok && sec.secrets.some(s => s.name === 'ckn16000548' && s.profile === '35M'), 'Cek user: user + profil terbaca dari router');

  console.log('\n== Checkbox TIDAK dicentang → router tidak disentuh ==');
  tok = c.csrf(html);
  const callSebelum = fake.calls.filter(x => x.cmd === '/ppp/secret/add' || x.cmd === '/ppp/secret/set').length;
  r = await c.post(`/admin/layanan/${layananId}`, {
    _csrf: tok, pelanggan_id: String(pelId), kode: 'lyn00001', paket_id: '1', tarif: '154000', jatuh_tempo: '10',
    status: 'aktif', tanggal_aktif: '2026-11-11', mikrotik_id: String(routerId),
    pppoe_user: 'ckn16000548', profile_router: '35M', mode_user: 'pppoe', tipe_ip: 'dhcp', mt_action: ''
  });
  ok(r.status === 302, 'simpan tanpa centang berhasil');
  ok(fake.calls.filter(x => x.cmd === '/ppp/secret/add' || x.cmd === '/ppp/secret/set').length === callSebelum,
    'tanpa centang: tidak ada perintah tulis ke router');

  console.log('\n== Checkbox DICENTANG → user & profil ditulis ke router ==');
  r = await c.req(`/admin/layanan/${layananId}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${layananId}`, {
    _csrf: tok, pelanggan_id: String(pelId), kode: 'lyn00001', paket_id: '1', tarif: '154000', jatuh_tempo: '10',
    status: 'aktif', tanggal_aktif: '2026-11-11', mikrotik_id: String(routerId),
    pppoe_user: 'ckn16000548', pppoe_pass: 'lama', profile_router: '35M', mode_user: 'pppoe', tipe_ip: 'dhcp',
    lt: '', sinkron_aktif: '1', mt_action: 'sinkron'
  });
  const loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /Sinkronisasi user ckn16000548/.test(loc), 'dengan centang: sinkronisasi ke router', loc.slice(0, 180));
  ok(/CIKONENG/.test(loc), 'pesan menyebut nama router');
  ok(fake.calls.filter(x => x.cmd === '/ppp/secret/set').length > callSebelum, 'router menerima perintah set (secret diperbarui)');
  const secret = fake.secrets.find(s => s.name === 'ckn16000548');
  ok(secret && secret.profile === '35M', 'profil di router sesuai isian (35M)');

  console.log('\n== User baru (belum ada di router) bisa dibuat ==');
  r = await c.req(`/admin/layanan/${layananId}/edit`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${layananId}`, {
    _csrf: tok, pelanggan_id: String(pelId), kode: 'lyn00001', paket_id: '1', tarif: '154000', jatuh_tempo: '10',
    status: 'aktif', tanggal_aktif: '2026-11-11', mikrotik_id: String(routerId),
    pppoe_user: 'ckn99999999', pppoe_pass: 'baru', profile_router: '35M', mode_user: 'pppoe', tipe_ip: 'static',
    remote_address: '10.10.10.99', mac_address: 'AA:BB:CC:DD:EE:FF', sinkron_aktif: '1', mt_action: 'sinkron'
  });
  ok(r.status === 302 && fake.secrets.some(s => s.name === 'ckn99999999'), 'user baru dibuat di router');
  const detail = teks((await c.req(`/admin/layanan/${layananId}`)).text);
  ok(/35M/.test(detail), 'profil tersimpan di layanan');
  ok(/Static/.test(detail), 'Tipe IP Static tersimpan');

  console.log('\n== Pengaturan billing/isolir lanjutan tetap aman ==');
  const d = await c.json('/admin/api/layanan/' + layananId + '/koneksi').catch(() => ({}));
  ok(d && d.ok === true, 'API koneksi layanan tetap berjalan');
  const baris = await c.req('/admin/layanan?export=1&kolom=semua');
  ok(/lyn00001/.test(baris.text), 'layanan tetap ada di daftar');

  await fake.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch(e => { console.error(e); process.exit(1); });

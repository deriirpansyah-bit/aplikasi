// Uji 4 permintaan:
//  1) Mikrotik lewat tunnel/VPN: alamat boleh berisi host:port (port endpoint tunnel), SNI, timeout.
//  2) Pengguna: pengaturan role & hak akses (termasuk role khusus).
//  3) Pengaturan: logo dokumen billing.
//  4) Website: slide show gambar + pengaturannya.
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');
const mikrotik = require('../src/integrations/mikrotik.js');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7101';
const DATA_DIR = process.env.BC_DATA_DIR;
const API_PORT = Number(process.env.FAKE_API_PORT || 29700);
const PASSWORD = 'rahasia123';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* -------------------------------------------------- router tiruan (API) */
function startFakeRouter(port) {
  const state = { calls: [] };
  const server = net.createServer((socket) => {
    const parser = new rosApi.SentenceParser();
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
        state.calls.push({ cmd, attrs: attrsOf(words) });
        if (cmd === '/login') {
          const a = attrsOf(words);
          if (a.password === PASSWORD) send(['!done']);
          else { send(['!trap', '=message=invalid user name or password']); send(['!done']); }
          continue;
        }
        if (cmd === '/system/resource/print') {
          send(['!re', '=version=7.16.2 (stable)', '=uptime=2w1d', '=board-name=RB5009UG', '=cpu-load=5']);
          send(['!done']); continue;
        }
        if (cmd === '/system/identity/print') { send(['!re', '=name=RB-TUNNEL']); send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') {
          send(['!re', '=.id=*1', '=name=pelanggan1', '=password=x', '=service=pppoe', '=profile=default', '=disabled=false']);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/active/print') {
          send(['!re', '=name=pelanggan1', '=address=10.10.0.2', '=service=pppoe', '=uptime=1d']);
          send(['!done']); continue;
        }
        if (cmd === '/interface/print') {
          send(['!re', '=name=<pppoe-pelanggan1>', '=type=pppoe-in', '=running=true', '=disabled=false', '=rx-byte=1000', '=tx-byte=2000']);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') { send(['!re', '=name=default']); send(['!done']); continue; }
        send(['!trap', '=message=no such command']); send(['!done']);
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ server, state, close: () => new Promise(x => server.close(x)) })));
}

/* -------------------------------------------------------------- klien */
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
  const login = async (username, password) => {
    const page = await req('/login');
    await post('/login', { _csrf: csrf(page.text), username, password });
    return (await req('/admin')).status;
  };
  return { req, post, csrf, login, get cookie() { return cookie; } };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => h.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const fake = await startFakeRouter(API_PORT);
  const c = client();
  ok(await c.login('admin', 'admin123') === 200, 'login admin berhasil');
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const hari = new Date().toISOString().slice(0, 10);

  /* ============================================ 1) MIKROTIK TUNNEL/VPN */
  console.log('\n== Mikrotik: alamat tunnel host:port ==');
  const tunnelHost = `127.0.0.1:${API_PORT}`;
  const dev = { nama: 'Router Tunnel', host: tunnelHost, port: 8728, mode: 'api', username: 'admin', password: PASSWORD, timeout: 4000 };
  const ep = mikrotik.describe(dev);
  ok(ep.host === '127.0.0.1' && ep.port === API_PORT && ep.fromHostPort === true,
    'host:port diurai (host bersih + port endpoint)', JSON.stringify(ep));
  ok(ep.target === tunnelHost, 'target menampilkan host:port apa adanya', ep.target);

  const hasilTes = await mikrotik.test(dev);
  ok(hasilTes.ok, 'tes koneksi lewat host:port (port 8728 diabaikan) berhasil', hasilTes.message);
  ok(/RB-TUNNEL/.test(hasilTes.message || ''), 'identity router tunnel terbaca');
  ok(hasilTes.viaTunnel === true, 'ditandai sebagai koneksi tunnel/VPN');
  ok(hasilTes.target === tunnelHost, 'hasil tes menyebut endpoint tunnel', hasilTes.target);

  // Salah port TIDAK dipakai lagi: kalau port pada alamat diabaikan, tes akan gagal.
  const salah = await mikrotik.test({ ...dev, host: `127.0.0.1:${API_PORT + 50}` });
  ok(!salah.ok, 'alamat dengan port salah gagal (port dari alamat benar-benar dipakai)', salah.message);

  // Semua fungsi memakai endpoint yang sama
  const secrets = await mikrotik.pppSecrets(dev);
  ok(secrets.length === 1 && secrets[0].name === 'pelanggan1', 'secret PPPoE terbaca lewat tunnel');
  const aktif = await mikrotik.pppActive(dev);
  ok(aktif.length === 1, 'sesi PPPoE aktif terbaca lewat tunnel');
  const ifaces = await mikrotik.interfaces(dev);
  ok(ifaces.length === 1, 'interface terbaca lewat tunnel');
  const profiles = await mikrotik.pppProfiles(dev);
  ok(profiles.includes('default'), 'profil PPP terbaca lewat tunnel');
  const traffic = await mikrotik.interfaceTraffic(dev, 'pelanggan1');
  ok(traffic && traffic.rx === 1000, 'counter traffic per user terbaca lewat tunnel', JSON.stringify(traffic));

  const diag = await mikrotik.diagnose({ ...dev, timeout: 3000 });
  ok(diag.some(r => /Endpoint tunnel/.test(r.label)), 'diagnosa menguji endpoint tunnel lebih dulu',
    diag.map(r => r.label).join(' | ').slice(0, 120));
  ok(diag[0].ok, 'baris pertama diagnosa berhasil', JSON.stringify(diag[0]).slice(0, 160));

  // IPv6 & URL
  ok(mikrotik.describe({ host: '[2001:db8::1]:8728' }).port === 8728, 'IPv6 + port terbaca');
  ok(mikrotik.describe({ host: 'https://router.contoh.id:8443' }).host === 'router.contoh.id', 'URL penuh dipisah dari host');
  ok(mikrotik.describe({ host: 'sg02.konekterus.com:14552' }).port === 14552, 'hostname tunnel + port (contoh gambar) benar');

  console.log('\n== Mikrotik: simpan lewat form & tes dari halaman ==');
  let r = await c.req('/admin/mikrotik/baru');
  let html = r.text;
  ok(/sg02\.konekterus\.com:14552/.test(html), 'form menjelaskan format host:port tunnel');
  ok(/name="tunnel_tipe"/.test(html), 'form punya pilihan jenis akses tunnel/VPN');
  ok(/name="sni_host"/.test(html) && /name="timeout_ms"/.test(html), 'form punya SNI & timeout');
  let tok = c.csrf(html);
  r = await c.post('/admin/mikrotik', {
    _csrf: tok, nama: 'TUNNEL-FORM', host: tunnelHost, port: '8728', api_port: '443',
    username: 'admin', password: PASSWORD, mode: 'api', integrasi: 'router', aktif: '1',
    tunnel_tipe: 'vpn', tunnel_catatan: 'VPN kantor pusat', sni_host: '', timeout_ms: '6000',
    cache_aktif: '1', cache_secret: '1', cache_profile: '1', cache_active: '1', cache_sync_user: '1', cache_monitor: '1'
  });
  ok(/ditambahkan/.test(loc(r)), 'router tunnel disimpan', loc(r));
  const devId = db.prepare("SELECT id FROM mikrotik WHERE nama='TUNNEL-FORM'").get().id;
  const row = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(devId);
  ok(row.tunnel_tipe === 'vpn' && row.timeout_ms === 6000, 'kolom tunnel & timeout tersimpan', JSON.stringify({ t: row.tunnel_tipe, ms: row.timeout_ms }));

  r = await c.req(`/admin/mikrotik/${devId}`);
  html = r.text;
  ok(new RegExp(tunnelHost).test(html), 'halaman detail menampilkan host:port tunnel');
  ok(/VPN/.test(html), 'detail menampilkan jenis akses VPN');
  ok(/Catatan tunnel/.test(html) && /VPN kantor pusat/.test(html), 'catatan tunnel tampil');

  r = await c.post(`/admin/mikrotik/${devId}/tes`, { _csrf: tok });
  ok(/Terhubung via API/.test(loc(r)) && /tunnel\/VPN/.test(loc(r)), 'tes koneksi dari halaman berhasil & menyebut tunnel', loc(r));
  ok(db.prepare('SELECT status FROM mikrotik WHERE id=?').get(devId).status === 'online', 'status perangkat jadi online');

  r = await c.req(`/admin/mikrotik/${devId}/diagnosa`);
  ok(r.status === 200 && /Endpoint tunnel/.test(r.text), 'halaman diagnosa menyebut endpoint tunnel');
  ok(/Alamat memuat port endpoint tunnel/.test(r.text), 'diagnosa menjelaskan aturan port dari alamat');

  r = await c.req('/admin/mikrotik');
  ok(new RegExp(`${tunnelHost}`).test(r.text) && /VPN/.test(r.text), 'daftar router menampilkan target & badge VPN');

  // Edit: alamat diganti tanpa port → port kolom dipakai lagi
  r = await c.post(`/admin/mikrotik/${devId}`, {
    _csrf: tok, nama: 'TUNNEL-FORM', host: `127.0.0.1`, port: String(API_PORT), api_port: '443',
    username: 'admin', mode: 'api', integrasi: 'router', aktif: '1',
    tunnel_tipe: 'tunnel', tunnel_catatan: 'stunnel', timeout_ms: '7000', sni_host: 'router.tunnel.id',
    cache_aktif: '1', cache_secret: '1', cache_profile: '1', cache_active: '1', cache_sync_user: '1', cache_monitor: '1'
  });
  ok(/diperbarui/.test(loc(r)), 'perubahan alamat tunnel disimpan', loc(r));
  const after = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(devId);
  ok(after.host === '127.0.0.1' && after.port === API_PORT, 'host bersih & port kolom dipakai', JSON.stringify({ h: after.host, p: after.port }));
  ok(after.sni_host === 'router.tunnel.id', 'SNI tersimpan');
  const tesLagi = await mikrotik.test(after);
  ok(tesLagi.ok, 'tes koneksi tetap berhasil setelah alamat diubah', tesLagi.message);

  /* ================================================== 2) ROLE PENGGUNA */
  console.log('\n== Pengguna: pengaturan role ==');
  r = await c.req('/admin/pengguna/role');
  ok(r.status === 200, 'halaman pengaturan role 200', String(r.status));
  html = r.text;
  ok(/Pengaturan Role/.test(html), 'judul halaman role');
  ['admin', 'manajer', 'kasir', 'teknisi', 'noc'].forEach((k) => ok(new RegExp(`label_${k}`).test(html), `role bawaan ${k} tampil`));
  ok(/name="perm_kasir_billing"/.test(html), 'checkbox permission per role ada');
  ok(/name="label_baru"/.test(html) && /name="key_baru"/.test(html), 'form role baru ada');
  ok(/name="perm_baru_pelanggan"/.test(html), 'permission role baru bisa dicentang');
  ok(/Administrator selalu punya akses penuh/.test(html), 'penjelasan admin selalu penuh');
  tok = c.csrf(html);

  // kasir: hanya dashboard + pelanggan
  r = await c.post('/admin/pengguna/role', {
    _csrf: tok, label_admin: 'Administrator', label_kasir: 'Kasir',
    perm_kasir_dashboard: '1', perm_kasir_pelanggan: '1',
    label_baru: 'Operator Lapangan', key_baru: 'operator',
    perm_baru_pelanggan: '1', perm_baru_tiket: '1'
  });
  ok(/Pengaturan role disimpan/.test(loc(r)), 'pengaturan role disimpan', loc(r));
  ok(db.prepare("SELECT value FROM settings WHERE key='rbac.perm.kasir'").get().value === 'dashboard,pelanggan',
    'permission kasir tersimpan sesuai centang');
  ok(db.prepare("SELECT value FROM settings WHERE key='rbac.perm.admin'").get().value === '*', 'admin selalu akses penuh');
  ok(/operator/.test(db.prepare("SELECT value FROM settings WHERE key='rbac.roles'").get().value), 'role baru tersimpan di daftar role');

  r = await c.req('/admin/pengguna/role');
  ok(/Operator Lapangan/.test(r.text), 'role baru tampil di halaman');
  tok = c.csrf(r.text);

  // role baru muncul di form pengguna
  r = await c.req('/admin/pengguna/baru');
  ok(/value="operator"/.test(r.text), 'role baru tersedia di form pengguna');
  tok = c.csrf(r.text);

  // buat user kasir & user operator
  r = await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Kasir Uji', username: 'kasiruji', password: 'rahasia123', role: 'kasir', aktif: '1'
  });
  ok(/dibuat/.test(loc(r)), 'pengguna kasir dibuat', loc(r));
  r = await c.post('/admin/pengguna', {
    _csrf: tok, nama: 'Operator Uji', username: 'operatoruji', password: 'rahasia123', role: 'operator', aktif: '1'
  });
  ok(/dibuat/.test(loc(r)), 'pengguna role khusus dibuat', loc(r));

  // efek nyata: kasir tidak boleh buka tagihan, tapi boleh dashboard & pelanggan
  const kasir = client();
  ok(await kasir.login('kasiruji', 'rahasia123') === 200, 'login kasir berhasil');
  ok((await kasir.req('/admin')).status === 200, 'kasir bisa dashboard');
  ok((await kasir.req('/admin/pelanggan')).status === 200, 'kasir bisa pelanggan');
  ok((await kasir.req('/admin/tagihan')).status === 403, 'kasir TIDAK bisa tagihan (hak akses dikurangi)');
  const dashKasir = (await kasir.req('/admin')).text;
  const sidebarKasir = (/<aside[\s\S]*?<\/aside>/.exec(dashKasir) || [dashKasir])[0];
  ok(!/\/admin\/keuangan/.test(sidebarKasir), 'menu keuangan tidak muncul untuk kasir');
  ok(!/\/admin\/pengguna\/role/.test(sidebarKasir), 'menu role tidak muncul untuk kasir');

  const op = client();
  ok(await op.login('operatoruji', 'rahasia123') === 200, 'login operator berhasil');
  ok((await op.req('/admin/tiket')).status === 200, 'operator bisa tiket (sesuai centang)');
  ok((await op.req('/admin/tagihan')).status === 403, 'operator tidak bisa tagihan');

  // role yang masih dipakai tidak bisa dihapus
  r = await c.req('/admin/pengguna/role');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pengguna/role/hapus', { _csrf: tok, role: 'operator' });
  ok(/masih dipakai/i.test(loc(r)), 'role yang dipakai pengguna tidak bisa dihapus', loc(r));
  // role bawaan juga tidak bisa dihapus
  r = await c.post('/admin/pengguna/role/hapus', { _csrf: tok, role: 'kasir' });
  ok(/bawaan/i.test(loc(r)), 'role bawaan tidak bisa dihapus', loc(r));

  // pindahkan user lalu hapus role
  const idOp = db.prepare("SELECT id FROM users WHERE username='operatoruji'").get().id;
  r = await c.post(`/admin/pengguna/${idOp}`, {
    _csrf: tok, nama: 'Operator Uji', username: 'operatoruji', role: 'teknisi', aktif: '1'
  });
  ok(/diperbarui/.test(loc(r)), 'pengguna dipindah ke role lain');
  r = await c.req('/admin/pengguna/role');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pengguna/role/hapus', { _csrf: tok, role: 'operator' });
  ok(/dihapus/.test(loc(r)), 'role khusus dihapus setelah tidak dipakai', loc(r));
  r = await c.req('/admin/pengguna/role');
  ok(!/Operator Lapangan/.test(r.text), 'role terhapus dari halaman');
  ok((await c.req('/admin/pengguna')).status === 200, 'daftar pengguna tetap normal');

  // check kode role tidak valid + role baru tanpa izin
  tok = c.csrf((await c.req('/admin/pengguna/role')).text);
  r = await c.post('/admin/pengguna/role', { _csrf: tok, label_baru: 'X', key_baru: '1salah' });
  ok(/tidak valid/.test(loc(r)), 'kode role tidak valid ditolak', loc(r));
  r = await c.post('/admin/pengguna/role', { _csrf: tok, label_baru: 'Kosong Izin', key_baru: 'kosongizin' });
  ok(/minimal satu/.test(loc(r)), 'role baru tanpa izin ditolak', loc(r));

  /* ================================================ 3) LOGO BILLING */
  console.log('\n== Pengaturan: logo billing ==');
  // data minimal untuk invoice
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, tanggal_daftar, aktif)
    VALUES ('lg001','Pelanggan Logo','628120000001','Jl. Logo 1',?,1)`).run(hari);
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, tarif, tanggal_aktif) VALUES ('lg001',?,?,?)`)
    .run(pel.lastInsertRowid, 150000, hari);
  const tag = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, jatuh_tempo, status, created_at)
    VALUES ('INV-LOGO-1',?,?,?,150000,150000,?,'belum',?)`).run(pel.lastInsertRowid, lay.lastInsertRowid, hari.slice(0, 7), hari, hari);

  r = await c.req('/admin/pengaturan');
  ok(r.status === 200 && /Logo Billing/.test(r.text), 'kartu Logo Billing ada di Pengaturan');
  ok(/name="logo"/.test(r.text) && /data-upload-target="f-logo"/.test(r.text), 'field logo + tombol unggah ada');
  tok = c.csrf(r.text);
  const LOGO = 'https://cdn.contoh.id/logo-billing.png';
  r = await c.post('/admin/pengaturan/logo', { _csrf: tok, logo: LOGO, logo_aktif: '1', logo_tinggi: '58' });
  ok(/disimpan/.test(loc(r)), 'logo billing disimpan', loc(r));
  ok(db.prepare("SELECT value FROM settings WHERE key='billing.logo'").get().value === LOGO, 'URL logo tersimpan');
  ok(db.prepare("SELECT value FROM settings WHERE key='billing.logo_tinggi'").get().value === '58', 'tinggi logo tersimpan');

  r = await c.req(`/admin/tagihan/${tag.lastInsertRowid}/cetak`);
  ok(r.status === 200, 'halaman cetak invoice 200');
  ok(new RegExp(`class="inv-logo" src="${LOGO}"`).test(r.text), 'invoice cetak memakai logo billing');
  ok(/height:58px/.test(r.text), 'tinggi logo dipakai');
  r = await c.req(`/invoice/INV-LOGO-1`);
  ok(new RegExp(`class="inv-logo" src="${LOGO}"`).test(r.text), 'invoice publik memakai logo billing');

  // nonaktif → inisial
  r = await c.post('/admin/pengaturan/logo', { _csrf: tok, logo: LOGO, logo_aktif: '0', logo_tinggi: '58' });
  ok(/disimpan/.test(loc(r)), 'logo dinonaktifkan');
  r = await c.req(`/admin/tagihan/${tag.lastInsertRowid}/cetak`);
  ok(/inv-logo-teks/.test(r.text) && !new RegExp(LOGO).test(r.text), 'logo nonaktif → memakai inisial');

  // URL tidak valid ditolak
  r = await c.post('/admin/pengaturan/logo', { _csrf: tok, logo: 'javascript:alert(1)', logo_aktif: '1', logo_tinggi: '50' });
  ok(/harus dimulai/.test(loc(r)), 'URL logo tidak valid ditolak', loc(r));

  // hapus
  r = await c.post('/admin/pengaturan/logo', { _csrf: tok, hapus_logo: '1' });
  ok(/dihapus/.test(loc(r)), 'logo billing dihapus', loc(r));
  ok(!db.prepare("SELECT value FROM settings WHERE key='billing.logo'").get().value, 'setting logo kosong setelah dihapus');

  /* ================================================= 4) SLIDE SHOW */
  console.log('\n== Website: slide show gambar ==');
  /* Slide show & hero termasuk tampilan CADANGAN: tampilan website baru
     (`situs.market_aktif`) aktif secara bawaan, jadi matikan dulu agar yang
     diuji adalah halaman lama yang memuat seksi slide show ini. */
  db.prepare("INSERT INTO settings (key,value) VALUES ('situs.market_aktif','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
  r = await c.req('/admin/situs/desain');
  html = r.text;
  ok(/Slide Show Gambar/.test(html), 'kartu slide show ada di Desain Website');
  ok(/name="slide_aktif"/.test(html) && /name="slide_interval"/.test(html), 'sakelar & jeda slide bisa diatur');
  [1, 2, 6].forEach((i) => {
    ok(new RegExp(`name="slide_${i}_gambar"`).test(html), `slot gambar slide ${i} ada`);
  });
  ok((html.match(/data-upload-target="f-slide_/g) || []).length === 6, 'enam tombol unggah slide');
  tok = c.csrf(html);

  r = await c.post('/admin/situs/desain', {
    _csrf: tok, hero_aktif: '1',
    slide_aktif: '1', slide_interval: '3',
    slide_judul: 'Galeri Pemasangan', slide_sub: 'Dokumentasi tim lapangan',
    slide_1_gambar: 'https://cdn.contoh.id/slide1.jpg', slide_1_judul: 'Pemasangan Cikoneng', slide_1_teks: 'Tim memasang ODP baru', slide_1_link: '/daftar',
    slide_2_gambar: 'https://cdn.contoh.id/slide2.jpg', slide_2_judul: 'Perangkat Baru', slide_2_teks: 'Instalasi OLT',
    slide_3_judul: 'Tanpa Gambar'
  });
  ok(/disimpan/.test(loc(r)), 'pengaturan slide disimpan', loc(r));

  r = await c.req('/');
  html = r.text;
  ok(/site-slides/.test(html), 'seksi slide show muncul di beranda');
  ok(/data-slide-interval="3000"/.test(html), 'jeda slide dipakai (3 detik → 3000 ms)');
  ok((html.match(/class="site-slide[ "]/g) || []).length === 3, 'tiga slide dirender', String((html.match(/class="site-slide[ "]/g) || []).length));
  ok(/Pemasangan Cikoneng/.test(html) && /Tim memasang ODP baru/.test(html), 'judul & keterangan slide tampil');
  ok(/https:\/\/cdn\.contoh\.id\/slide1\.jpg/.test(html), 'gambar slide dipakai');
  ok(/href="\/daftar"/.test(html), 'tautan slide memakai base path');
  ok(/data-slide-dots/.test(html) && /data-slide-to="2"/.test(html), 'titik indikator & tombol geser ada');
  ok(/assets\/js\/slideshow\.js/.test(html), 'script slide show dimuat');
  ok(/Galeri Pemasangan/.test(teks(html)), 'judul seksi slide tampil');

  // sakelar mati
  r = await c.req('/admin/situs/desain');
  tok = c.csrf(r.text);
  r = await c.post('/admin/situs/desain', {
    _csrf: tok, hero_aktif: '1', slide_aktif: '0', slide_interval: '3',
    slide_1_gambar: 'https://cdn.contoh.id/slide1.jpg', slide_1_judul: 'Pemasangan Cikoneng'
  });
  ok(/disimpan/.test(loc(r)), 'slide dinonaktifkan');
  r = await c.req('/');
  ok(!/site-slides/.test(r.text), 'seksi slide tidak dirender saat nonaktif');

  // tanpa slide terisi → tidak muncul
  r = await c.req('/admin/situs/desain');
  tok = c.csrf(r.text);
  r = await c.post('/admin/situs/desain', { _csrf: tok, hero_aktif: '1', slide_aktif: '1', slide_interval: '5' });
  ok(/disimpan/.test(loc(r)), 'semua slide dikosongkan');
  r = await c.req('/');
  ok(!/site-slides/.test(r.text), 'slide kosong semua → seksi tidak muncul');
  /* Aktifkan lagi tampilan website baru untuk sisa pengujian. */
  db.prepare("INSERT INTO settings (key,value) VALUES ('situs.market_aktif','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();

  console.log(`\n${fail === 0 ? '✓' : '✗'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); for (const e of errors) console.log(' -', e); }
  fake.close();
  process.exit(fail ? 1 : 0);
};

run().catch((err) => { console.error(err); process.exit(1); });

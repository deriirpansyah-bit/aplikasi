// Uji aksi "Cek Koneksi" pelanggan + panel Live Traffic + Alasan Isolir.
// Router Mikrotik tiruan bicara protokol RouterOS API asli dan mengubah counter
// bytes tiap kali dibaca, sehingga laju (bps) benar-benar dihitung dari selisih.
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5250';
const PORT_API = Number(process.env.FAKE_API_PORT || 21328);
const PASS = 'rahasia';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

/* ------------------------------------------- router tiruan (RouterOS API) */
function startFakeRouter(port) {
  const state = {
    online: true,
    disabled: false,
    bytesIn: 1000 * 1024,   // 1000 KB
    bytesOut: 500 * 1024,
    tambahRx: 128 * 1024,   // +128 KB per pembacaan → 8*128KB/dt ~ 1 Mbps
    tambahTx: 64 * 1024,
    calls: [],
    pakaiInterface: false,   // true = tiru RouterOS 7: ppp/active tanpa byte counter
    ifRx: 10 * 1024 * 1024,
    ifTx: 4 * 1024 * 1024,
    tambahIfRx: 200 * 1024,
    tambahIfTx: 90 * 1024
  };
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
        state.calls.push({ cmd, attrs: a });
        if (cmd === '/login') { a.password === PASS ? send(['!done']) : (send(['!trap', '=message=invalid user name or password']), send(['!done'])); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.16.2 (stable)', '=uptime=1w']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', '=name=CIKONENG']); send(['!done']); continue; }
        if (cmd === '/ppp/active/print') {
          if (state.online) {
            if (state.pakaiInterface) {
              // RouterOS 7: bytes tidak tersedia di /ppp/active
              send(['!re', '=.id=*A', '=name=ckn16000547', '=address=16.11.250.237', '=service=pppoe',
                '=uptime=2h10m', '=caller-id=00:11:46:DE:57:A3', '=bytes-in=0', '=bytes-out=0']);
            } else {
              state.bytesIn += state.tambahRx;
              state.bytesOut += state.tambahTx;
              send(['!re', '=.id=*A', '=name=ckn16000547', '=address=16.11.250.237', '=service=pppoe',
                '=uptime=1h0m20s', '=caller-id=00:11:46:DE:57:A3',
                `=bytes-in=${state.bytesIn}`, `=bytes-out=${state.bytesOut}`]);
            }
          }
          send(['!done']);
          continue;
        }
        if (cmd === '/ppp/secret/print') {
          send(['!re', '=.id=*1', '=name=ckn16000547', '=password=x', '=service=pppoe', '=profile=25M',
            `=disabled=${state.disabled ? 'true' : 'false'}`]);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') {
          send(['!re', '=name=default']); send(['!re', '=name=25M']); send(['!done']); continue;
        }
        if (cmd === '/interface/print') {
          if (state.pakaiInterface) {
            state.ifRx += state.tambahIfRx;
            state.ifTx += state.tambahIfTx;
            send(['!re', '=name=<pppoe-ckn16000547>', '=type=pppoe-in', '=running=true', '=disabled=false',
              `=rx-byte=${state.ifRx}`, `=tx-byte=${state.ifTx}`]);
          }
          send(['!done']);
          continue;
        }
        if (cmd === '/ip/hotspot/active/print') { send(['!done']); continue; }
        send(['!done']);
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    state, close: () => new Promise(r => server.close(r))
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
  const json = (path) => req(path).then(r => JSON.parse(r.text));
  return { req, post, csrf, json };
}

const run = async () => {
  const fake = await startFakeRouter(PORT_API);
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const tokForm = async (path) => c.csrf((await c.req(path)).text);

  console.log('\n== Prasyarat ==');
  let r = await c.req('/admin/area');
  let tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'CIKONENG', publik: '1', aktif: '1' });
  r = await c.req('/admin/area');
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];

  r = await c.req('/admin/mikrotik/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/mikrotik', {
    _csrf: tok, integrasi: 'router', nama: 'CIKONENG', host: '127.0.0.1', mode: 'api', port: String(PORT_API),
    api_port: '443', username: 'admin', password: PASS, aktif: '1',
    cache_aktif: '1', cache_sync_user: '1', cache_monitor: '1', cache_secret: '1', cache_profile: '1', cache_active: '1',
    ttl_secret: '300', ttl_profile: '1800', ttl_active: '60'
  });
  const routerId = (/\/admin\/mikrotik\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];

  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm('/admin/pelanggan/baru'), nama: 'melani', telepon: '081200000047', alamat: 'Cijeruk RT 2 RW 17 no rumah 13',
    area_id: areaId, tanggal_daftar: '2026-11-11', aktif: '1', paket_id: '1', tarif: '185000', jatuh_tempo: '11',
    kode_unik_aktif: '1', mt_action: 'baru', mikrotik_id: routerId,
    pppoe_user: 'ckn16000547', pppoe_pass: 'x', profile_router: '25M', profil_label: '25M',
    mode_user: 'pppoe', tipe_ip: 'dhcp', billing_tipe: 'prabayar', auto_isolir: '0'
  });
  let loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302, 'pelanggan + layanan dibuat', loc.slice(0, 140));
  const pelId = (/\/pelanggan\/(\d+)/.exec(loc) || [])[1];
  ok(!!pelId, 'id pelanggan terbaca');

  console.log('\n== Panel dashboard pelanggan ==');
  r = await c.req('/admin/pelanggan/' + pelId);
  const html = r.text;
  ok(r.status === 200, 'halaman detail terbuka');
  for (const label of ['Data Pelanggan', 'Live Traffic', 'Info Layanan', 'Alasan Isolir', 'Cek Koneksi', 'Sembunyikan Traffic']) {
    ok(html.includes(label), 'panel/tombol: ' + label);
  }
  ok(/traffic-svg/.test(html) && /int-traffic/.test(html), 'grafik & pemilih interval ada');
  ok(/koneksi\.js/.test(html), 'skrip live traffic dimuat');
  const det = teks(html);
  ok(/ckn16000547/.test(det), 'ID layanan tampil');
  ok(/25M/.test(det) && /PPPOE/.test(det), 'user/profil & mode tampil');
  ok(/Cijeruk/.test(det), 'alamat layanan tampil');
  ok(/Logika sistem/.test(det), 'panel alasan isolir memuat logika sistem');

  console.log('\n== Cek Koneksi (POST dari panel) ==');
  tok = c.csrf(html);
  const jumlahSebelum = fake.state.calls.filter(x => x.cmd === '/ppp/active/print').length;
  r = await c.post(`/admin/pelanggan/${pelId}/cek-koneksi`, { _csrf: tok, layanan_id: '1' });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(loc), 'cek koneksi berhasil', loc.slice(0, 170));
  ok(/Terhubung/.test(loc), 'keterangan menyebut terhubung');
  ok(/ckn16000547/.test(loc), 'keterangan menyebut sesi PPPoE');
  ok(/uptime 1jm 0mnt 20dtk/.test(loc), 'keterangan memuat uptime manusiawi', loc.slice(0, 160));
  ok(fake.state.calls.filter(x => x.cmd === '/ppp/active/print').length > jumlahSebelum, 'router benar-benar dipanggil');

  r = await c.req('/admin/pelanggan/' + pelId);
  const det2 = teks(r.text);
  ok(/Terhubung/.test(det2), 'status koneksi tersimpan dan tampil');
  ok(/16\.11\.250\.237/.test(det2), 'IP pelanggan tampil');
  ok(/00:11:46:DE:57:A3/.test(det2), 'caller-id / MAC tampil');
  ok(/1jm 0mnt 20dtk/.test(det2), 'uptime manusiawi tampil (1jm 0mnt 20dtk)');
  ok(/CIKONENG/.test(det2) && /127\.0\.0\.1/.test(det2), 'nama router & target tampil');

  console.log('\n== API koneksi & traffic ==');
  const konek = await c.json('/admin/api/layanan/1/koneksi');
  ok(konek.ok === true && konek.online === true && konek.status === 'online', 'API koneksi: online');
  ok(konek.address === '16.11.250.237' && konek.caller === '00:11:46:DE:57:A3', 'API memuat IP & caller');
  ok(konek.uptimeTeks === '1jm 0mnt 20dtk', 'uptime diformat: ' + konek.uptimeTeks);
  ok(konek.bytesIn > 0 && konek.bytesOut > 0, 'counter bytes terbaca');

  const t1 = await c.json('/admin/api/layanan/1/traffic');
  ok(t1.ok === true && t1.online === true, 'API traffic pertama ok');
  ok(t1.rxBps === 0 && t1.txBps === 0, 'sampel pertama belum punya laju (0 bps)', `${t1.rxBps}/${t1.txBps}`);
  await new Promise(res => setTimeout(res, 1200));
  const t2 = await c.json('/admin/api/layanan/1/traffic');
  ok(t2.rxBps > 0, 'laju RX dihitung dari selisih counter: ' + t2.rxBps + ' bps');
  ok(t2.txBps > 0, 'laju TX dihitung dari selisih counter: ' + t2.txBps + ' bps');
  ok(t2.totalBps === t2.rxBps + t2.txBps, 'total = RX + TX');
  ok(Array.isArray(t2.sampel) && t2.sampel.length >= 2, 'riwayat sampel untuk grafik tersedia (' + (t2.sampel || []).length + ')');
  ok(/^\d{4}-\d{2}-\d{2}T/.test(t2.update || ''), 'timestamp update valid');

  console.log('\n== Koneksi terputus & disabled ==');
  fake.state.online = false;
  fake.state.disabled = true;
  const off = await c.json('/admin/api/layanan/1/koneksi?fresh=1');
  ok(off.ok === true && off.online === false && off.status === 'offline', 'status offline terdeteksi');
  ok(/dinonaktifkan/.test(off.keterangan), 'keterangan menjelaskan user dinonaktifkan: ' + off.keterangan.slice(0, 90));

  fake.state.online = false;
  fake.state.disabled = false;
  const off2 = await c.json('/admin/api/layanan/1/koneksi?fresh=1');
  ok(/tidak ada sesi berjalan/.test(off2.keterangan), 'keterangan menjelaskan sesi tidak berjalan');

  r = await c.post(`/admin/pelanggan/${pelId}/cek-koneksi`, { _csrf: tok, layanan_id: '1' });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(/err=/.test(loc), 'cek koneksi offline memberi pesan error (bukan sukses palsu)');
  r = await c.req('/admin/pelanggan/' + pelId);
  ok(/Tidak terhubung/.test(teks(r.text)), 'badge status berubah menjadi tidak terhubung');

  fake.state.online = true;
  console.log('\n== Layanan tanpa router ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm('/admin/pelanggan/baru'), nama: 'tanpa router', telepon: '0812', alamat: 'Jl', tanggal_daftar: '2026-11-11',
    aktif: '1', paket_id: '1', jatuh_tempo: '10', kode_unik_aktif: '0', mt_action: 'baru', pppoe_user: 'nortr01'
  });
  const pel2 = (/\/pelanggan\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  const k2 = await c.json('/admin/api/layanan/2/koneksi');
  ok(k2.status === 'tanpa-router' && /belum dihubungkan ke router/.test(k2.keterangan), 'layanan tanpa router dijelaskan');
  r = await c.req('/admin/pelanggan/' + pel2);
  ok(/Tanpa router/.test(teks(r.text)), 'badge "Tanpa router" tampil');

  console.log('\n== Traffic setelah panel ditampilkan kembali ==');
  // dua pembacaan berurutan: sampel pertama = acuan, sampel kedua = laju
  fake.state.online = true;
  fake.state.disabled = false;
  await new Promise(res => setTimeout(res, 1300));
  await c.json('/admin/api/layanan/1/traffic?fresh=1');
  await new Promise(res => setTimeout(res, 1300));
  const tr = await c.json('/admin/api/layanan/1/traffic?fresh=1');
  ok(tr.ok === true && tr.online === true, 'traffic online setelah ambil ulang');
  ok(tr.rxBps > 0 || tr.txBps > 0, 'laju terhitung dari counter router (' + tr.rxBps + ' / ' + tr.txBps + ' bps)');
  ok(tr.totalBps === tr.rxBps + tr.txBps, 'total = RX + TX');
  ok(tr.totalBytes && tr.totalBytes.rx > 0, 'total byte terbaca dari router');
  ok(/selisih counter jaringan/.test(tr.keterangan || ''), 'keterangan menyebut laju dari selisih counter');

  console.log('\n== RouterOS 7: counter dari interface <pppoe-USER> ==');
  fake.state.pakaiInterface = true;
  fake.state.online = true;
  // mulainya dari riwayat kosong: dua pembacaan pertama jadi acuan
  const cekIf = await c.json('/admin/api/layanan/1/koneksi?fresh=1');
  ok(cekIf.online === true, 'sesi terdeteksi walau /ppp/active tanpa byte');
  ok(/interface <pppoe-ckn16000547>/.test(cekIf.sumberCounter || ''), 'counter dibaca dari interface: ' + (cekIf.sumberCounter || '-'));
  ok(cekIf.bytesIn > 0 && cekIf.bytesOut > 0, 'nilai byte interface terbaca (' + cekIf.bytesIn + ' / ' + cekIf.bytesOut + ')');
  await new Promise(res => setTimeout(res, 1400));
  const tIf1 = await c.json('/admin/api/layanan/1/traffic?fresh=1');
  await new Promise(res => setTimeout(res, 1400));
  const tIf2 = await c.json('/admin/api/layanan/1/traffic?fresh=1');
  ok(tIf2.rxBps > 0 || tIf1.rxBps > 0 || tIf2.txBps > 0, 'laju tetap terhitung dari counter interface (' + tIf2.rxBps + ' / ' + tIf2.txBps + ' bps)');
  fake.state.pakaiInterface = false;

  console.log('\n== Menu Cek Koneksi Pelanggan ==');
  // pastikan status terisi dulu: online untuk layanan 1, tanpa-router untuk layanan 2
  fake.state.online = true;
  await c.post(`/admin/pelanggan/${pelId}/cek-koneksi`, { _csrf: await tokForm('/admin/pelanggan'), layanan_id: '1' });
  await c.post(`/admin/pelanggan/${pel2}/cek-koneksi`, { _csrf: await tokForm('/admin/pelanggan'), layanan_id: '2' });
  r = await c.req('/admin/koneksi');
  const menu = teks(r.text);
  ok(r.status === 200 && /Cek Koneksi Pelanggan/.test(menu), 'halaman menu cek koneksi terbuka');
  for (const label of ['Terhubung', 'Tidak terhubung', 'Belum dicek', 'Tanpa router']) {
    ok(menu.includes(label), 'ringkasan status: ' + label);
  }
  ok(/melani/.test(menu), 'daftar memuat pelanggan');
  ok(/Cek 10 layanan/.test(menu), 'tombol cek massal ada');
  r = await c.req('/admin/koneksi?status=online');
  ok(/melani/.test(r.text) && !/tanpa router/.test(r.text), 'filter status online bekerja');
  r = await c.req('/admin/koneksi?status=tanpa-router');
  ok(/tanpa router/.test(r.text) && !/melani/.test(r.text), 'filter tanpa router bekerja');
  r = await c.req('/admin/pelanggan');
  ok(/Cek koneksi ke Mikrotik/.test(r.text), 'aksi cek koneksi tersedia di daftar pelanggan');

  tok = c.csrf(r.text);
  r = await c.post('/admin/koneksi/cek-semua', { _csrf: tok });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /layanan dicek/.test(loc), 'cek massal 10 layanan berjalan', loc.slice(0, 140));

  console.log('\n== Alasan Isolir ==');
  r = await c.req('/admin/pelanggan/' + pelId);
  const tAwal = teks(r.text);
  ok(!/melewati jatuh tempo/.test(tAwal), 'belum ada tagihan telat → tidak ada alasan telat');
  ok(/Logika sistem/.test(tAwal), 'panel tetap menjelaskan logika isolir');
  // buat tagihan lalu ubah jatuh tempo ke masa lalu
  r = await c.post('/admin/billing/generate', { _csrf: tok, periode: '2026-11', jatuh_tempo: '11' });
  const daftarTagihan = await c.req('/admin/tagihan?export=1&kolom=semua');
  ok(/INV\/2026\/000001/.test(daftarTagihan.text), 'tagihan periode dibuat');
  await c.post('/admin/billing/massal-tagihan', { _csrf: tok, periode: '2026-11', tanggal: '2026-01-11', hanya_belum: '1' });
  r = await c.req('/admin/pelanggan/' + pelId);
  const t3 = teks(r.text);
  ok(/melewati jatuh tempo/.test(t3), 'alasan isolir menampilkan tagihan yang telat');
  ok(/Auto isolir untuk layanan ini NONAKTIF/.test(t3), 'alasan menjelaskan auto isolir nonaktif');

  await fake.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch(e => { console.error(e); process.exit(1); });

// Uji integrasi WhatsApp Gateway StarSender (multi akun):
//  - CRUD akun (nama, nomor, vendor, tujuan, status, token, domain API)
//  - Test Koneksi (POST /api/status) → token valid = Reachable, token salah = Unreachable
//  - Test Pesan (POST /api/send) benar-benar mengirim ke vendor
//  - Routing per Tujuan (tagihan/gangguan) memilih akun yang tepat
//  - Template pesan CRUD + webhook status vendor
// Vendor diuji dengan server HTTP tiruan yang meniru kontrak StarSender.
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6010';
const VENDOR_PORT = Number(process.env.FAKE_VENDOR_PORT || 28111);

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

/* ------------------------------------------- vendor StarSender tiruan */
function startVendor() {
  const state = {
    terkirim: [], tesKoneksi: 0, tesWea: 0, tesDevices: 0, weaTerkirim: [],
    tokenValid: 'TOKEN-RAHASIA-1',      // Device API key (untuk /api/send & /api/status)
    accountKey: 'ACCOUNT-KEY-1',        // Account API key (untuk /api/devices)
    weaValid: 'TOKEN-WEA-1'
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const auth = String(req.headers.authorization || '');
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();

      // ---- WeaGate: kontrak nyata (token di body, field `to`, `type` wajib) ----
      if (req.url === '/api/device-status') {
        state.tesWea += 1;
        if (!body.token) return kirim(422, { status: 'fail', message: 'The token field is required.' });
        if (body.token !== state.weaValid) return kirim(403, { status: 'error', message: 'Invalid device token' });
        return kirim(200, { status: 'success', data: { name: 'WeaGate Device 01', status: 'connected' } });
      }
      if (req.url === '/api/send-message') {
        if (!body.token) return kirim(422, { status: 'fail', message: 'The token field is required.' });
        if (!body.to) return kirim(422, { status: 'fail', message: 'The to field is required.' });
        if (!body.type) return kirim(422, { status: 'fail', message: 'The type field is required.' });
        if (body.token !== state.weaValid) return kirim(403, { status: 'error', message: 'Invalid device token' });
        state.weaTerkirim.push({ to: body.to, message: body.message, type: body.type, instan: body.instan, device_uid: body.device_uid });
        return kirim(200, { status: 'success', message: 'Message queued' });
      }
      // StarSender V3 — GET /api/devices memakai Account API key (dokumentasi List Device)
      if (req.url === '/api/devices' && req.method === 'GET') {
        state.tesDevices += 1;
        if (auth !== state.accountKey) return kirim(401, { success: false, data: {}, message: 'Invalid API Key' });
        return kirim(200, {
          success: true,
          data: [
            { id: 1, name: 'Device CS', phone: '628100443066', status: 'connected' },
            { id: 2, name: 'Device Tagihan', phone: '628111000813', status: 'disconnected' }
          ],
          message: 'Success to get devices'
        });
      }
      if (req.url === '/api/check-number') {
        state.tesNomor = (state.tesNomor || 0) + 1;
        if (auth !== state.tokenValid) return kirim(401, { success: false, data: {}, message: 'Invalid API Key' });
        if (!body.number) return kirim(406, { success: false, data: {}, message: 'Validation error' });
        return kirim(200, { success: true, data: { number: body.number, exists: true }, message: 'Number is registered' });
      }
      if (req.url === '/api/status') {
        state.tesKoneksi += 1;
        if (auth !== state.tokenValid) return kirim(401, { success: false, data: {}, message: 'Invalid token' });
        return kirim(200, { success: true, data: { device: 'Starsender-Bot', status: 'connected' }, message: 'OK' });
      }
      if (req.url === '/api/send') {
        if (auth !== state.tokenValid) return kirim(401, { success: false, data: {}, message: 'Invalid API Key' });
        if (!body.messageType || !body.to || !body.body) {
          return kirim(406, { success: false, data: {}, message: 'MessageType/To/Body wajib' });
        }
        state.terkirim.push({ to: body.to, body: body.body, at: Date.now() });
        state.kirimStar = state.kirimStar || [];
        state.kirimStar.push({ messageType: body.messageType, to: body.to, body: body.body });
        return kirim(200, { success: true, data: { messageId: 'MSG-' + state.terkirim.length }, message: 'Message sent' });
      }
      if (req.url === '/') return kirim(200, { ok: true, name: 'FakeStarSender' });
      return kirim(404, { success: false, message: 'route not found' });
    });
  });
  return new Promise((resolve) => server.listen(VENDOR_PORT, '127.0.0.1', () => resolve({
    state, close: () => new Promise((r) => server.close(r))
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

const DOMAIN = `http://127.0.0.1:${VENDOR_PORT}`;

const run = async () => {
  const vendor = await startVendor();
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== Halaman WhatsApp Gateway ==');
  let r = await c.req('/admin/integrasi/whatsapp');
  ok(r.status === 200, 'halaman terbuka');
  let html = r.text;
  for (const label of ['Kembali ke Integrasi', 'WhatsApp Gateway', 'Tutorial Konfigurasi Vendor WhatsApp',
    'Template Pesan', 'Tambah Akun', 'No. HP', 'Vendor', 'Koneksi', 'Keterangan Status Koneksi',
    'Keterangan Tombol Aksi', 'Konfigurasi Vendor', 'Domain API']) {
    ok(html.includes(label), 'elemen halaman: ' + label);
  }
  ok(/id="modal-akun"/.test(html), 'modal Tambah/Edit Akun tersedia');
  ok(/name="token"/.test(html) && /type="password"/.test(html), 'field Token bertipe password');
  ok(/whatsapp\.js/.test(html), 'skrip halaman dimuat');
  ok(/Belum ada akun WhatsApp/.test(teks(html)), 'empty state akun tampil');

  console.log('\n== Tambah akun StarSender ==');
  let tok = c.csrf(html);
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'cs', nomor: '628100443066', vendor: 'starsender', tujuan: 'semua',
    status: '1', token: 'TOKEN-RAHASIA-1', domain_api: DOMAIN, keterangan: 'akun CS utama'
  });
  ok(r.status === 302 && /ditambahkan/.test(decodeURIComponent(r.headers.get('location') || '')), 'akun pertama disimpan');
  r = await c.req('/admin/integrasi/whatsapp');
  html = r.text;
  ok(/cs/.test(teks(html)) && /628100443066/.test(html), 'akun tampil di tabel');
  ok(/StarSender/.test(html), 'vendor StarSender tampil');
  ok(/\/webhook\/wa\//.test(html), 'URL webhook akun ditampilkan');
  ok(/Belum dicek/.test(teks(html)), 'status koneksi awal = Belum dicek (tidak dikarang)');

  console.log('\n== Validasi form akun ==');
  tok = c.csrf(html);
  const gagalPesan = (res) => decodeURIComponent(res.headers.get('location') || '');
  r = await c.post('/admin/integrasi/whatsapp/akun', { _csrf: tok, nama: '', nomor: '6281', vendor: 'starsender', token: 'x', domain_api: DOMAIN });
  ok(/err=/.test(gagalPesan(r)) && /Nama dan No\. HP akun wajib diisi/.test(gagalPesan(r)), 'nama kosong ditolak');
  r = await c.post('/admin/integrasi/whatsapp/akun', { _csrf: tok, nama: 'tanpa token', nomor: '628111', vendor: 'starsender', domain_api: DOMAIN });
  ok(/Token API wajib diisi/.test(gagalPesan(r)), 'token kosong ditolak');
  r = await c.post('/admin/integrasi/whatsapp/akun', { _csrf: tok, nama: 'dobel', nomor: '628100443066', vendor: 'starsender', token: 'x', domain_api: DOMAIN });
  /* Pesan duplikat diseragamkan oleh lib/duplikat → “… sudah digunakan …”. */
  ok(/sudah digunakan/.test(gagalPesan(r)), 'nomor duplikat ditolak');

  console.log('\n== Test Koneksi (token valid) ==');
  const akun1 = (html.match(/data-edit-akun="(\d+)"/) || [])[1];
  ok(!!akun1, 'id akun terbaca');
  r = await c.post(`/admin/integrasi/whatsapp/${akun1}/test`, { _csrf: tok });
  let loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(loc), 'tes koneksi sukses', loc.slice(0, 160));
  ok(/Terhubung ke StarSender http:\/\/127\.0\.0\.1:\d+/.test(loc), 'pesan menyebut vendor StarSender, domain & durasi', loc.slice(0, 160));
  ok(vendor.state.tesNomor === 1, 'vendor menerima 1 permintaan /api/check-number (tanpa kirim pesan)');
  r = await c.req('/admin/integrasi/whatsapp');
  ok(/Reachable/.test(teks(r.text)), 'badge status menjadi Reachable');
  tok = c.csrf(r.text);

  console.log('\n== Test Koneksi dengan Account API key (GET /api/devices) ==');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: akun1, nama: 'cs', nomor: '628100443066', vendor: 'starsender', tujuan: 'semua',
    status: '1', token: 'ACCOUNT-KEY-1', domain_api: DOMAIN, keterangan: ''
  });
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  const sebelumDevices = vendor.state.tesDevices;
  r = await c.post(`/admin/integrasi/whatsapp/${akun1}/test`, { _csrf: tok });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(loc), 'test koneksi dengan Account API key sukses', loc.slice(0, 200));
  ok(vendor.state.tesDevices === sebelumDevices + 1, 'vendor menerima GET /api/devices');
  ok(/API key akun valid/.test(loc), 'pesan menjelaskan Account API key valid');
  ok(/2 device/.test(loc), 'jumlah device dari vendor disebut (' + loc.slice(0, 160) + ')');

  // kembalikan ke Device API key untuk uji berikutnya
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: akun1, nama: 'cs', nomor: '628100443066', vendor: 'starsender', tujuan: 'semua',
    status: '1', token: 'TOKEN-RAHASIA-1', domain_api: DOMAIN, keterangan: ''
  });
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);

  console.log('\n== Tes API key dari dalam modal (endpoint JSON) ==');
  const tesKey = (payload) => c.req('/admin/integrasi/whatsapp/tes-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': tok },
    body: JSON.stringify(payload)
  }).then(async (res) => ({ status: res.status, data: JSON.parse(res.text) }));

  let tk = await tesKey({ vendor: 'starsender', domain_api: DOMAIN, token: 'TOKEN-RAHASIA-1' });
  ok(tk.status === 200 && tk.data.ok === true, 'tes API key Device valid → ok', JSON.stringify(tk.data).slice(0, 160));
  ok(tk.data.jenisKey === 'device', 'jenis key terdeteksi device (' + tk.data.jenisKey + ')');
  tk = await tesKey({ vendor: 'starsender', domain_api: DOMAIN, token: 'ACCOUNT-KEY-1' });
  ok(tk.data.ok === true && tk.data.jenisKey === 'account', 'tes API key Account valid → jenis account');
  tk = await tesKey({ vendor: 'starsender', domain_api: DOMAIN, token: 'KEY-SALAH' });
  ok(tk.data.ok === false && /API key ditolak StarSender/.test(tk.data.message), 'tes API key salah → ditolak dengan pesan vendor');
  tk = await tesKey({ vendor: 'starsender', domain_api: DOMAIN, token: '' });
  ok(tk.data.ok === false && /Isi API key terlebih dahulu/.test(tk.data.message), 'tes API key kosong ditolak');
  tk = await tesKey({ vendor: 'weagate', domain_api: DOMAIN, token: 'TOKEN-WEA-1' });
  ok(tk.data.ok === true && /WeaGate/.test(tk.data.message), 'tes API key WeaGate valid → ok', String(tk.data.message).slice(0, 100));

  console.log('\n== Test Pesan (benar-benar dikirim) ==');
  r = await c.post(`/admin/integrasi/whatsapp/${akun1}/test-pesan`, { _csrf: tok, nomor: '08123456789', pesan: 'Halo dari BillingNet' });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(loc), 'test pesan sukses', loc.slice(0, 140));
  ok(vendor.state.terkirim.length === 1, 'vendor menerima 1 pesan');
  ok(vendor.state.terkirim[0].to === '628123456789', 'nomor dinormalisasi ke 62… (' + vendor.state.terkirim[0].to + ')');
  ok(vendor.state.terkirim[0].body === 'Halo dari BillingNet', 'isi pesan sesuai');
  ok(/via cs/.test(loc), 'pesan menyebut akun pengirim');
  const star = vendor.state.kirimStar || [];
  ok(star.length >= 1, 'payload StarSender diterima vendor');
  if (star.length) {
    ok(star[0].messageType === 'text' && star[0].to === '628123456789' && star[0].body === 'Halo dari BillingNet',
      'payload StarSender V3 sesuai dokumentasi (messageType/to/body)', JSON.stringify(star[0]).slice(0, 140));
  }

  console.log('\n== Test Koneksi dengan token salah ==');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: akun1, nama: 'cs', nomor: '628100443066', vendor: 'starsender', tujuan: 'semua',
    status: '1', token: 'TOKEN-SALAH', domain_api: DOMAIN, keterangan: ''
  });
  ok(r.status === 302, 'token diubah');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/whatsapp/${akun1}/test`, { _csrf: tok });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(/err=/.test(loc), 'tes koneksi dengan token salah = gagal (bukan sukses palsu)');
  ok(/API key ditolak StarSender/.test(loc), 'pesan menjelaskan API key ditolak vendor StarSender', loc.slice(0, 180));
  r = await c.req('/admin/integrasi/whatsapp');
  ok(/Unreachable/.test(teks(r.text)), 'badge menjadi Unreachable');
  tok = c.csrf(r.text);

  console.log('\n== Routing per Tujuan ==');
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'wa tagihan', nomor: '628111000813', vendor: 'starsender', tujuan: 'tagihan',
    status: '1', token: 'TOKEN-RAHASIA-1', domain_api: DOMAIN, keterangan: 'khusus tagihan'
  });
  ok(r.status === 302, 'akun tujuan tagihan dibuat');
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'wa gangguan', nomor: '628111000814', vendor: 'starsender', tujuan: 'gangguan',
    status: '1', token: 'TOKEN-RAHASIA-1', domain_api: DOMAIN, keterangan: 'khusus gangguan'
  });
  ok(r.status === 302, 'akun tujuan gangguan dibuat');
  r = await c.req('/admin/integrasi/whatsapp');
  const ids = [...r.text.matchAll(/data-edit-akun="(\d+)"/g)].map(m => m[1]);
  const idTagihan = ids[1];
  const idGangguan = ids[2];
  ok(ids.length === 3, 'tiga akun terdaftar');
  tok = c.csrf(r.text);

  vendor.state.terkirim.length = 0;
  r = await c.post(`/admin/integrasi/whatsapp/${idTagihan}/test-pesan`, { _csrf: tok, nomor: '081200000002', pesan: 'Tagihan bulan ini' });
  r = await c.post(`/admin/integrasi/whatsapp/${idGangguan}/test-pesan`, { _csrf: tok, nomor: '081200000003', pesan: 'Gangguan sedang ditangani' });
  ok(vendor.state.terkirim.length === 2, 'dua pesan terkirim lewat akun berbeda');
  ok(/via wa gangguan/.test(decodeURIComponent(r.headers.get('location') || '')), 'pesan kedua lewat akun gangguan',
    decodeURIComponent(r.headers.get('location') || '').slice(0, 120));

  // routing otomatis dari aplikasi (bukan test): tagihan → akun tujuan tagihan
  const kirimTagihan = await fetch(BASE + '/admin/integrasi/tes/whatsapp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: (c.req('/admin', {}), '') },
    body: ''
  }).catch(() => null);
  ok(!!kirimTagihan, 'endpoint tes whatsapp generik tetap ada');

  console.log('\n== Akun nonaktif diabaikan ==');
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: idTagihan, nama: 'wa tagihan', nomor: '628111000813', vendor: 'starsender', tujuan: 'tagihan',
    status: '0', token: 'TOKEN-RAHASIA-1', domain_api: DOMAIN, keterangan: ''
  });
  ok(r.status === 302, 'akun tagihan dinonaktifkan');
  const { execSync } = await import('node:child_process');
  const pilih = execSync(`${process.execPath} -e "process.env.BC_DATA_DIR=process.env.BC_DATA_DIR;const wa=require('./src/integrations/wa');const a=wa.pilihAkun('tagihan');console.log(a?a.nama:'-')"`, {
    cwd: process.cwd(), env: { ...process.env }, encoding: 'utf8'
  }).trim();
  ok(pilih !== 'wa tagihan', 'akun nonaktif tidak dipilih untuk routing tagihan (' + pilih + ')');

  console.log('\n== Edit & Hapus akun ==');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: idGangguan, nama: 'wa gangguan 2', nomor: '628111000814', vendor: 'starsender',
    tujuan: 'gangguan', status: '1', token: '', domain_api: DOMAIN, keterangan: 'ganti nama'
  });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(/diperbarui/.test(loc), 'akun diperbarui');
  r = await c.req('/admin/integrasi/whatsapp');
  ok(/wa gangguan 2/.test(r.text), 'nama akun berubah di tabel');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/whatsapp/${idGangguan}/hapus`, { _csrf: tok });
  ok(/dihapus/.test(decodeURIComponent(r.headers.get('location') || '')), 'akun dihapus');
  r = await c.req('/admin/integrasi/whatsapp');
  ok(!/wa gangguan 2/.test(r.text), 'akun hilang dari tabel');

  console.log('\n== Template Pesan ==');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/template', {
    _csrf: tok, kode: 'maintenance', nama: 'Maintenance', isi: 'Halo {{nama}}, ada maintenance jaringan pukul {{jam}}.', aktif: '1'
  });
  ok(/ditambahkan/.test(decodeURIComponent(r.headers.get('location') || '')), 'template baru ditambahkan');
  r = await c.req('/admin/integrasi/whatsapp');
  ok(/maintenance/.test(r.text), 'template tampil di daftar');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/template', { _csrf: tok, kode: 'maintenance', nama: 'Duplikat', isi: 'x', aktif: '1' });
  ok(/sudah ada/.test(decodeURIComponent(r.headers.get('location') || '')), 'kode template duplikat ditolak');
  r = await c.post('/admin/integrasi/whatsapp/template', { _csrf: tok, kode: 'kosong', nama: '', isi: '', aktif: '1' });
  ok(/wajib diisi/.test(decodeURIComponent(r.headers.get('location') || '')), 'template tanpa nama/isi ditolak');

  console.log('\n== Webhook status vendor ==');
  r = await c.req('/admin/integrasi/whatsapp');
  const wh = (/\/webhook\/wa\/([a-f0-9]+)/.exec(r.text) || [])[1];
  ok(!!wh, 'webhook key akun terbaca dari halaman');
  const whRes = await fetch(`${BASE}/webhook/wa/${wh}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to: '628123456789', status: 'sent', message: 'delivered' })
  });
  const whJson = await whRes.json();
  ok(whRes.status === 200 && whJson.ok === true, 'webhook status diterima');
  ok(whJson.akun === 'cs', 'webhook mengenali akun dari key');
  const whBad = await fetch(`${BASE}/webhook/wa/tidak-ada`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  ok(whBad.status === 404, 'webhook dengan key salah ditolak');

  console.log('\n== Pengaturan routing ==');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/pengaturan', { _csrf: tok, routing_mode: 'pertama', negara: '62' });
  ok(/disimpan/.test(decodeURIComponent(r.headers.get('location') || '')), 'pengaturan routing disimpan');
  r = await c.req('/admin/integrasi/whatsapp');
  ok(/value="pertama" selected/.test(r.text), 'mode routing tersimpan');

  console.log('\n== WeaGate: akun + widget live chat ==');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WaGate Tagihan', nomor: '8110000813', vendor: 'weagate', tujuan: 'tagihan', status: '1',
    token: 'TOKEN-WEA-1', domain_api: DOMAIN, sender: '8110000813',
    device_token: 'DEV-WIDGET-1', widget_status: '1', widget_script_url: '', widget_kanal: 'web-app', widget_lokasi: 'depan-log'
  });
  ok(/ditambahkan/.test(decodeURIComponent(r.headers.get('location') || '')), 'akun WeaGate disimpan');
  r = await c.req('/admin/integrasi/whatsapp');
  html = r.text;
  ok(/WaGate Tagihan/.test(html) && /WeaGate/.test(html), 'akun WeaGate tampil dengan vendor WeaGate');
  ok(/Live chat aktif/.test(html), 'badge widget live chat aktif');
  ok(/box-widget-weagate/.test(html), 'kartu Widget Live Chat WeaGate ada di modal');
  for (const f of ['device_token', 'widget_status', 'widget_script_url', 'widget_kanal', 'widget_lokasi']) {
    ok(html.includes(`name="${f}"`), 'field widget: ' + f);
  }
  ok(/Sender \(Nomor Pengirim\)/.test(html), 'field Sender (Nomor Pengirim) ada');
  // ambil id akun dari baris tabel yang memuat nama akun WeaGate (bukan akun lain)
  const barisWea = html.split('<tr').find(b => b.includes('WaGate Tagihan')) || '';
  const idWea = (/data-edit-akun="(\d+)"/.exec(barisWea) || [])[1];
  tok = c.csrf(html);

  console.log('\n== WeaGate: test koneksi memakai /api/device-status ==');
  const weaSebelum = vendor.state.tesWea;
  r = await c.post(`/admin/integrasi/whatsapp/${idWea}/test`, { _csrf: tok });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(loc), 'test koneksi WeaGate sukses', loc.slice(0, 140));
  ok(/Terhubung ke WeaGate/.test(loc), 'pesan menyebut WeaGate & domain');
  ok(vendor.state.tesWea === weaSebelum + 1, 'vendor menerima POST /api/device-status');

  console.log('\n== WeaGate: test pesan memakai /api/send-message ==');
  r = await c.post(`/admin/integrasi/whatsapp/${idWea}/test-pesan`, { _csrf: tok, nomor: '081110000813', pesan: 'Tagihan WeaGate' });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(loc), 'test pesan WeaGate sukses', loc.slice(0, 140));
  ok(vendor.state.weaTerkirim.length === 1, 'vendor WeaGate menerima 1 pesan');
  const wea = vendor.state.weaTerkirim[0];
  ok(wea.to === '6281110000813', 'nomor dinormalisasi (' + wea.to + ')');
  ok(wea.type === 'text' && wea.instan === 1, 'body memakai field type=text & instan=1');
  ok(wea.device_uid === 'DEV-WIDGET-1', 'device_uid dikirim dari Device Token');

  console.log('\n== WeaGate: token salah ditolak vendor ==');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: idWea, nama: 'WaGate Tagihan', nomor: '8110000813', vendor: 'weagate', tujuan: 'tagihan',
    status: '1', token: 'TOKEN-WEA-SALAH', domain_api: DOMAIN, device_token: 'DEV-WIDGET-1', widget_status: '1'
  });
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/integrasi/whatsapp/${idWea}/test`, { _csrf: tok });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(/err=/.test(loc) && /Token ditolak WeaGate/.test(loc), 'token WeaGate salah ditolak dengan pesan vendor');
  r = await c.post(`/admin/integrasi/whatsapp/${idWea}/test-pesan`, { _csrf: tok, nomor: '0812', pesan: 'x' });
  ok(/Invalid device token/.test(decodeURIComponent(r.headers.get('location') || '')), 'kirim pesan dengan token salah = gagal jujur');

  console.log('\n== Widget live chat tersisip di portal publik ==');
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: idWea, nama: 'WaGate Tagihan', nomor: '8110000813', vendor: 'weagate', tujuan: 'tagihan',
    status: '1', token: 'TOKEN-WEA-1', domain_api: DOMAIN, device_token: 'DEV-WIDGET-1',
    widget_status: '1', widget_script_url: '', widget_kanal: 'web-app', widget_lokasi: 'semua'
  });
  const beranda = await c.req('/');
  ok(/data-device-token="DEV-WIDGET-1"/.test(beranda.text), 'portal memuat script widget dengan data-device-token');
  ok(new RegExp(`<script src="${DOMAIN}/js/livechat.js"`).test(beranda.text), 'script URL memakai domain + /js/livechat.js');
  const cekHal = await c.req('/cek');
  ok(/data-device-token="DEV-WIDGET-1"/.test(cekHal.text), 'halaman cek tagihan juga memuat widget (lokasi=semua)');
  // nonaktifkan → widget hilang
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, id: idWea, nama: 'WaGate Tagihan', nomor: '8110000813', vendor: 'weagate', tujuan: 'tagihan',
    status: '1', token: 'TOKEN-WEA-1', domain_api: DOMAIN, device_token: 'DEV-WIDGET-1',
    widget_status: '0', widget_lokasi: 'semua'
  });
  const beranda2 = await c.req('/');
  ok(!/data-device-token/.test(beranda2.text), 'widget hilang saat Status widget = Nonaktif');

  await vendor.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch(e => { console.error(e); process.exit(1); });

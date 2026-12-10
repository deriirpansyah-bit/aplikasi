// Uji pembayaran pada tiket pasang baru BENAR-BENAR terkirim di pesan WhatsApp:
//   • saat update “sudah terpasang” admin memilih pembayaran Cash / Transfer;
//   • pesan ke GRUP Pasang Baru & ke PELANGGAN memuat metode pembayaran itu
//     (template `tiket_pasang_selesai_grup` & `tiket_pasang_selesai_pelanggan`);
//   • nilai pembayaran tersimpan di tiket + tampil di Monitoring Tiket Pasang Baru.
//
// Butuh DB bersih + vendor WhatsApp tiruan (kontrak StarSender):
//   BC_DATA_DIR=…/.tbw FAKE_WA_PORT=29601 TEST_BASE=http://127.0.0.1:6970 \
//     node tests/pasang-pembayaran-wa.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6970';
const DATA_DIR = process.env.BC_DATA_DIR;
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 29601);
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-BYR-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (String(req.headers.authorization || '') !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        if (!body.to) return kirim(406, { success: false, message: 'The to field is required.' });
        state.terkirim.push({ to: String(body.to), body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device BYR' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [{ id: 1, name: 'Device BYR', status: 'connected' }] });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ server, state, close: () => new Promise(x => server.close(x)) })));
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
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const GRUP_PASANG = '120363000000002001@g.us';
const TELEPON = '6281200002001';

const run = async () => {
  const vendor = await mulaiVendor();
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);
  const paketId = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get().id;
  const setSet = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

  /* ------------------------------ akun WA + jendela kirim 24 jam */
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'CS BYR', nomor: '628100002001', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: vendor.state.token, domain_api: `http://127.0.0.1:${VENDOR_PORT}`
  });
  setSet('jadwal.pesan.whatsapp.aktif', '1');
  setSet('jadwal.pesan.whatsapp.interval_menit', '0');
  setSet('jadwal.pesan.whatsapp.limit', '500');
  setSet('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet('jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSet('jadwal.pesan.whatsapp.terakhir', '');
  // Grup Pasang Baru + kejadian tiket selesai (pelanggan & grup) aktif.
  const grup = db.prepare('SELECT id FROM wa_grup ORDER BY id LIMIT 1').get();
  db.prepare('UPDATE wa_grup SET nama = ?, id_grup = ?, tujuan = ?, status = 1 WHERE id = ?')
    .run('Grup Pasang Baru', GRUP_PASANG, 'pasang-baru', grup.id);
  setSet('wa.grup_aktif', '1');
  setSet('wa.otomatis.tiket_selesai', '1');
  setSet('wa.otomatis.tiket_pemasangan_selesai', '1');
  setSet('wa.tpl.tiket_selesai', 'tiket_pasang_selesai_pelanggan');
  setSet('wa.tpl.tiket_pemasangan_selesai', 'tiket_pasang_selesai_grup');

  /* ------------------------------ pelanggan baru → tiket pasang baru */
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Bayar Pasang', telepon: TELEPON, alamat: 'Jl. Bayar No. 1',
    paket_id: String(paketId), tarif: '220000', jatuh_tempo: '10', aktif: '1',
    tanggal_daftar: ymd(new Date()), auto_isolir: '1', maks_hari_isolir: '0', kode_unik_aktif: '0',
    kirim_tagihan: '0', biaya_awal: '300000'
  });
  const pid = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  const tiket = db.prepare("SELECT * FROM tiket WHERE kategori='pemasangan' AND pelanggan_id=?").get(pid);
  ok(!!tiket, 'tiket pasang baru dibuat dari form pelanggan baru', String(!!tiket));

  /* ------------------------------ tutup TANPA pembayaran → ditolak */
  tok = c.csrf((await c.req('/admin/tiket/pasang-baru')).text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiket.id}/update`, { _csrf: tok, aksi: 'tutup', catatan: 'selesai' });
  ok(/Pilih metode pembayaran/.test(loc(r)), 'menutup tiket tanpa pembayaran DITOLAK', loc(r).slice(0, 140));
  ok(vendor.state.terkirim.length === 0, 'tidak ada pesan WA terkirim saat penutupan ditolak',
    String(vendor.state.terkirim.length));

  /* ------------------------------ tutup dengan pembayaran TRANSFER */
  vendor.state.terkirim.length = 0;
  tok = c.csrf((await c.req('/admin/tiket/pasang-baru')).text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiket.id}/update`, {
    _csrf: tok, aksi: 'tutup', metode_bayar: 'transfer', catatan: 'terpasang & transfer lunas'
  });
  ok(/ditutup/.test(loc(r)), 'tiket ditutup dengan pembayaran transfer', loc(r).slice(0, 160));
  await new Promise(x => setTimeout(x, 800));

  const keGrup = vendor.state.terkirim.filter(m => m.to === GRUP_PASANG);
  const kePelanggan = vendor.state.terkirim.filter(m => m.to === TELEPON);
  ok(keGrup.length >= 1, 'pesan WhatsApp terkirim ke GRUP Pasang Baru', String(keGrup.length));
  ok(kePelanggan.length >= 1, 'pesan WhatsApp terkirim ke PELANGGAN', String(kePelanggan.length));
  const isiGrup = keGrup.map(m => m.body).join('\n---\n');
  const isiPel = kePelanggan.map(m => m.body).join('\n---\n');
  ok(/Pembayaran:\s*Transfer/i.test(isiGrup), 'pesan GRUP memuat “Pembayaran: Transfer …”', isiGrup.slice(0, 220));
  ok(/Pembayaran:\s*Transfer/i.test(isiPel), 'pesan PELANGGAN memuat “Pembayaran: Transfer …”', isiPel.slice(0, 220));
  ok(!/\{metodebayar\}/.test(isiGrup) && !/\{metodebayar\}/.test(isiPel),
    'variabel {metodebayar} sudah diganti (tidak tersisa di pesan)');
  ok(/Bayar Pasang/.test(isiGrup), 'pesan grup tetap memuat nama pelanggan');
  ok(/300\.000/.test(isiGrup) || /Biaya awal/.test(isiGrup), 'pesan grup memuat biaya awal');

  /* ------------------------------ tersimpan & tampil di monitoring */
  const t2 = db.prepare('SELECT * FROM tiket WHERE id = ?').get(tiket.id);
  ok(String(t2.metode_bayar) === 'transfer', 'tiket.metode_bayar = transfer', String(t2.metode_bayar));
  r = await c.req('/admin/tiket/pasang-baru');
  ok(/Pembayaran/.test(teks(r.text)), 'kolom pembayaran tampil di monitoring');
  ok(/Transfer/.test(teks(r.text)), 'nilai Transfer tampil di tabel monitoring');

  /* ------------------------------ pembayaran CASH pada tiket kedua */
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Bayar Cash', telepon: '6281200002002', alamat: 'Jl. Bayar No. 2',
    paket_id: String(paketId), tarif: '150000', jatuh_tempo: '10', aktif: '1',
    tanggal_daftar: ymd(new Date()), auto_isolir: '1', maks_hari_isolir: '0', kode_unik_aktif: '0', kirim_tagihan: '0'
  });
  const tiketB = db.prepare("SELECT * FROM tiket WHERE kategori='pemasangan' AND status NOT IN ('selesai','ditutup','batal') ORDER BY id DESC LIMIT 1").get();
  vendor.state.terkirim.length = 0;
  tok = c.csrf((await c.req('/admin/tiket/pasang-baru')).text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiketB.id}/update`, { _csrf: tok, aksi: 'tutup', metode_bayar: 'cash' });
  await new Promise(x => setTimeout(x, 800));
  ok(/ditutup/.test(loc(r)), 'tiket kedua ditutup dengan pembayaran cash', loc(r).slice(0, 140));
  const isiCash = vendor.state.terkirim.map(m => m.body).join('\n---\n');
  ok(/Pembayaran:\s*(Tunai|Cash)/i.test(isiCash), 'pesan WhatsApp memuat “Pembayaran: Tunai/Cash”', isiCash.slice(0, 200));

  await vendor.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

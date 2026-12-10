// Uji fitur **“Aksi / Update” pada Monitoring Tiket Pasang Baru**:
// tombol MANUAL **Kirim WA ke pelanggan** dan **Jangan kirim**, serta pilihan
// yang sama di dalam form Update (progress / kendala / tutup).
//
// Yang diuji (dengan vendor WhatsApp TIRUAN, jadi yang diperiksa adalah pesan
// yang benar-benar diterima vendor):
//   1. kolom “WA Pelanggan” + badge status tampil di dashboard;
//   2. tombol kirim manual → pesan benar-benar diterima nomor pelanggan
//      (walau Otomatis Kirim mati & di luar jam kirim), status “Terkirim”
//      tersimpan beserta waktu & petugas;
//   3. tombol “Jangan kirim” → TIDAK ada pesan, status “Tidak dikirim”;
//   4. pelanggan tanpa nomor telepon → ditolak jujur (status “Gagal”);
//   5. pilihan di form Update: “Ya — kirim sekarang” dan “Tidak — jangan kirim”;
//   6. export CSV memuat kolom WA Pelanggan.
//
//   BC_DATA_DIR=…/.tpbw TEST_BASE=http://127.0.0.1:9231 FAKE_WA_PORT=23951 \
//     node tests/pasang-baru-wa-pelanggan.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9231';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 23951);
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiWa() {
  const state = { terkirim: [] };
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; });
    req.on('end', () => {
      if (/\/api\/send/.test(req.url)) {
        let body = {};
        try { body = JSON.parse(b); } catch (e) { body = {}; }
        state.terkirim.push({ to: String(body.to || ''), body: String(body.body || body.message || '') });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: true, message: 'ok' }));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({
    state, close: () => new Promise(x => server.close(x))
  })));
}

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(p, opts = {}) {
    const res = await fetch(BASE + p, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '', headers: res.headers };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const wa = await mulaiWa();
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  /* ---------------------------------------------------------- data uji */
  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const NOMOR_PEL = '6281200009001';
  const NOMOR_TANPA = '';

  /* Akun WA tiruan (routing: semua). */
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Uji', nomor: '6281200001111', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: 'wa-token-uji', domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200001111'
  });
  /* Otomatis Kirim DIMATIKAN & jadwal di luar jendela → membuktikan tombol manual
     benar-benar memaksa kirim (bukan menumpang setelan otomatis). */
  const setSet = (k, v) => db.prepare(`INSERT INTO settings (key,value) VALUES (?,?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, String(v));
  setSet('wa.otomatis.tiket_selesai', '0');
  setSet('wa.otomatis.tiket_update_pelanggan', '0');
  setSet('jadwal.pesan.whatsapp.aktif', '1');
  setSet('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet('jadwal.pesan.whatsapp.jam_selesai', '00:01');
  setSet('jadwal.pesan.whatsapp.interval_menit', '60');
  ok(db.prepare("SELECT value FROM settings WHERE key='wa.otomatis.tiket_selesai'").get().value === '0',
    'Otomatis Kirim “Tiket Selesai” DIMATIKAN untuk pengujian');

  /* Dua pelanggan: satu punya nomor, satu tanpa nomor. */
  const buatPelanggan = (nama, telepon) => {
    const id = db.prepare(`INSERT INTO pelanggan (kode,nama,telepon,alamat,aktif,tanggal_daftar,created_at,area_id)
      VALUES (?,?,?,?,1,'2026-01-05',?,?)`).run(`PB-${nama.slice(-1)}`, nama, telepon, `Jl ${nama}`, new Date().toISOString(), areaId).lastInsertRowid;
    const lay = db.prepare(`INSERT INTO layanan (kode,pelanggan_id,paket_id,status,tarif,tanggal_aktif,jatuh_tempo,
        pppoe_user,area_id) VALUES (?,?,?,'pending',165000,'2026-01-05',10,?,?)`)
      .run(`pb0${id}`, id, paket.id, `pb0${id}`, areaId).lastInsertRowid;
    return { pelangganId: id, layananId: lay };
  };
  const A = buatPelanggan('Pelanggan Satu', NOMOR_PEL);
  const B = buatPelanggan('Pelanggan Dua', NOMOR_TANPA);

  /* Tiket pemasangan dibuat lewat jalur aplikasi (tombol Sinkron Pelanggan). */
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket/pasang-baru/sinkron', { _csrf: tok });
  ok(r.status === 302, 'sinkron tiket pasang baru dijalankan', loc(r).slice(0, 120));
  const tiketA = db.prepare("SELECT * FROM tiket WHERE pelanggan_id=? AND kategori='pemasangan' ORDER BY id DESC LIMIT 1").get(A.pelangganId);
  const tiketB = db.prepare("SELECT * FROM tiket WHERE pelanggan_id=? AND kategori='pemasangan' ORDER BY id DESC LIMIT 1").get(B.pelangganId);
  ok(!!tiketA && !!tiketB, 'dua tiket pasang baru tersedia', `${tiketA && tiketA.nomor} / ${tiketB && tiketB.nomor}`);

  /* ================================================================== 1 */
  console.log('\n== 1) Dashboard: kolom & tombol WA Pelanggan ==');
  r = await c.req('/admin/tiket/pasang-baru');
  const hal = r.text;
  ok(r.status === 200, 'dashboard Monitoring Tiket Pasang Baru terbuka');
  ok(/WA Pelanggan/.test(teks(hal)), 'kolom “WA Pelanggan” tampil');
  ok(new RegExp(`/admin/tiket/pasang-baru/${tiketA.id}/wa-pelanggan`).test(hal),
    'tombol kirim WA ke pelanggan tersedia per baris');
  ok(/name="wa_pelanggan"/.test(hal), 'pilihan “Kirim WhatsApp ke pelanggan” ada di form Update');
  const blokSelect = (/<select[^>]*name="wa_pelanggan"[^>]*>([\s\S]*?)<\/select>/.exec(hal) || [])[1] || '';
  ok(!!blokSelect, 'dropdown “Kirim WhatsApp ke pelanggan” dirender di form Update');
  const opsiForm = [...blokSelect.matchAll(/value="([^"]*)"[^>]*>([^<]*)</g)]
    .map(m => `${m[1]}:${m[2].trim()}`);
  ok(opsiForm.some(x => /^1:/.test(x) && /kirim sekarang/i.test(x))
    && opsiForm.some(x => /^0:/.test(x) && /jangan kirim/i.test(x)),
    'pilihan “Ya — kirim sekarang” dan “Tidak — jangan kirim” ada', opsiForm.join(' | ').slice(0, 140));
  ok(opsiForm.some(x => /^:/.test(x)), 'ada juga pilihan “Otomatis (ikuti setelan)”', opsiForm.join(' | ').slice(0, 140));

  /* ================================================================== 2 */
  console.log('\n== 2) Tombol KIRIM manual → pesan benar-benar sampai ==');
  wa.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiketA.id}/wa-pelanggan`, { _csrf: tok, aksi: 'kirim' });
  ok(r.status === 302, 'aksi kirim diproses', String(r.status));
  const pesanFlash = loc(r);
  ok(/terkirim/.test(pesanFlash), 'pesan hasil menyebut terkirim', pesanFlash.slice(0, 140));
  const kePelanggan = wa.state.terkirim.filter(m => m.to === NOMOR_PEL);
  ok(kePelanggan.length === 1, 'pesan BENAR-BENAR diterima vendor untuk nomor pelanggan',
    JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(/Pelanggan Satu/.test(kePelanggan[0].body || ''), 'isi pesan memuat nama pelanggan',
    (kePelanggan[0].body || '').slice(0, 90));
  const sesudahKirim = db.prepare('SELECT * FROM tiket WHERE id=?').get(tiketA.id);
  ok(sesudahKirim.wa_pelanggan_status === 'terkirim', 'status kiriman tersimpan “terkirim”',
    String(sesudahKirim.wa_pelanggan_status));
  ok(!!sesudahKirim.wa_pelanggan_at, 'waktu kirim tersimpan', String(sesudahKirim.wa_pelanggan_at));
  /* Kolom menyimpan NAMA pengguna (mis. “Administrator”), bukan username. */
  const namaAdmin = db.prepare("SELECT nama FROM users WHERE username='admin'").get().nama;
  ok(String(sesudahKirim.wa_pelanggan_by || '') === String(namaAdmin),
    'petugas pengirim tercatat (nama pengguna)', `${sesudahKirim.wa_pelanggan_by} vs ${namaAdmin}`);
  ok(String(sesudahKirim.wa_pelanggan_pesan || '').length > 0, 'keterangan hasil kirim tersimpan');

  /* Dashboard menampilkan status “Terkirim”. */
  r = await c.req('/admin/tiket/pasang-baru');
  ok(/Terkirim/.test(teks(r.text)), 'dashboard menampilkan badge “Terkirim”');

  /* ================================================================== 3 */
  console.log('\n== 3) Tombol JANGAN KIRIM → tidak ada pesan ==');
  wa.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiketA.id}/wa-pelanggan`, { _csrf: tok, aksi: 'lewat' });
  ok(r.status === 302, 'aksi “jangan kirim” diproses', String(r.status));
  ok(/TIDAK dikirim|tidak dikirim/i.test(loc(r)), 'pesan hasil menjelaskan tidak dikirim', loc(r).slice(0, 140));
  ok(wa.state.terkirim.length === 0, 'TIDAK ada pesan yang dikirim ke vendor', JSON.stringify(wa.state.terkirim));
  const sesudahLewat = db.prepare('SELECT * FROM tiket WHERE id=?').get(tiketA.id);
  ok(sesudahLewat.wa_pelanggan_status === 'dilewati', 'status tersimpan “dilewati”', String(sesudahLewat.wa_pelanggan_status));
  r = await c.req('/admin/tiket/pasang-baru');
  ok(/Tidak dikirim/.test(teks(r.text)), 'dashboard menampilkan badge “Tidak dikirim”');

  /* ================================================================== 4 */
  console.log('\n== 4) Pelanggan tanpa nomor telepon → ditolak jujur ==');
  wa.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiketB.id}/wa-pelanggan`, { _csrf: tok, aksi: 'kirim' });
  ok(/belum punya nomor telepon/i.test(loc(r)), 'pesan menyebut pelanggan belum punya nomor', loc(r).slice(0, 140));
  ok(wa.state.terkirim.length === 0, 'tidak ada pesan terkirim tanpa nomor');
  const sesudahTanpa = db.prepare('SELECT * FROM tiket WHERE id=?').get(tiketB.id);
  ok(sesudahTanpa.wa_pelanggan_status === 'gagal', 'status tersimpan “gagal” dengan alasan',
    `${sesudahTanpa.wa_pelanggan_status}: ${sesudahTanpa.wa_pelanggan_pesan}`);

  /* ================================================================== 5 */
  console.log('\n== 5) Pilihan di form Update (progress) ==');
  /* (a) “Ya — kirim sekarang” */
  wa.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiketA.id}/update`, {
    _csrf: tok, aksi: 'progress', catatan: 'Teknisi berangkat', wa_pelanggan: '1', metode_bayar: ''
  });
  ok(r.status === 302, 'update progress dengan “Ya — kirim sekarang” diproses', String(r.status));
  ok(wa.state.terkirim.filter(m => m.to === NOMOR_PEL).length === 1,
    'pesan ke pelanggan benar-benar dikirim dari form Update',
    JSON.stringify(wa.state.terkirim.map(m => m.to)));
  const st1 = db.prepare('SELECT * FROM tiket WHERE id=?').get(tiketA.id);
  ok(st1.wa_pelanggan_status === 'terkirim', 'status WA pelanggan diperbarui menjadi terkirim', String(st1.wa_pelanggan_status));

  /* (b) “Tidak — jangan kirim” */
  wa.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiketA.id}/update`, {
    _csrf: tok, aksi: 'progress', catatan: 'Masih di jalan', wa_pelanggan: '0', metode_bayar: ''
  });
  ok(wa.state.terkirim.length === 0, '“Tidak — jangan kirim” → tidak ada pesan apa pun',
    JSON.stringify(wa.state.terkirim));
  const st2 = db.prepare('SELECT * FROM tiket WHERE id=?').get(tiketA.id);
  ok(st2.wa_pelanggan_status === 'dilewati', 'status dicatat “dilewati”', String(st2.wa_pelanggan_status));
  ok(/tidak dikirim/i.test(loc(r)), 'pesan hasil menyebut tidak dikirim', loc(r).slice(0, 140));

  /* (c) Tutup tiket dengan “Ya — kirim sekarang” → template pasang selesai */
  wa.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiketA.id}/update`, {
    _csrf: tok, aksi: 'tutup', catatan: 'Terpasang & normal', metode_bayar: 'cash', wa_pelanggan: '1'
  });
  ok(r.status === 302, 'tutup tiket dengan kirim manual diproses', String(r.status));
  const pesanTutup = wa.state.terkirim.filter(m => m.to === NOMOR_PEL).map(m => m.body);
  ok(pesanTutup.length === 1, '1 pesan ke pelanggan saat tiket ditutup', String(pesanTutup.length));
  ok(/SELESAI|Pembayaran/i.test(pesanTutup[0] || ''), 'isi memakai template pasang baru selesai',
    (pesanTutup[0] || '').slice(0, 100));
  const st3 = db.prepare('SELECT * FROM tiket WHERE id=?').get(tiketA.id);
  ok(st3.status === 'selesai', 'tiket berstatus selesai', String(st3.status));
  ok(st3.wa_pelanggan_status === 'terkirim', 'status WA pelanggan tetap tercatat terkirim', String(st3.wa_pelanggan_status));

  /* ================================================================== 6 */
  console.log('\n== 6) Export CSV memuat kolom WA Pelanggan ==');
  r = await c.req('/admin/tiket/pasang-baru?export=1');
  const csv = r.text;
  ok(/text\/csv|attachment/.test(r.headers.get('content-type') || ''), 'CSV tersedia', r.headers.get('content-type'));
  ok(/WA Pelanggan/.test(csv), 'header CSV memuat “WA Pelanggan”');
  ok(/WA Pelanggan Terakhir/.test(csv), 'header CSV memuat waktu kirim WA pelanggan');
  ok(/terkirim|dilewati/.test(csv), 'baris CSV memuat status kiriman pelanggan');

  /* ================================================================== 7 */
  console.log('\n== 7) Izin & validasi ==');
  r = await c.post(`/admin/tiket/pasang-baru/${tiketA.id}/wa-pelanggan`, { aksi: 'kirim' });
  ok(r.status === 403, 'tanpa token CSRF ditolak', String(r.status));
  const tiketGangguan = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, kategori, judul, deskripsi, prioritas,
      status, sla_jam, created_at, updated_at) VALUES ('TKT-G-1', ?, 'gangguan', 'Gangguan', 'x', 'normal', 'baru', 24, ?, ?)`)
    .run(A.pelangganId, new Date().toISOString(), new Date().toISOString()).lastInsertRowid;
  r = await c.req('/admin/tiket/pasang-baru');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiketGangguan}/wa-pelanggan`, { _csrf: tok, aksi: 'kirim' });
  ok(/bukan tiket pasang baru/i.test(loc(r)), 'tiket gangguan ditolak (bukan tiket pasang baru)', loc(r).slice(0, 120));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  await wa.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Uji (1) desain website publik yang bisa diubah dari Setting → Desain Website
//   (2) Dashboard Monitoring Tiket Pasang Baru + integrasi WhatsApp "template pasang baru grup".
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6121';
const DATA_DIR = process.env.BC_DATA_DIR;
const VENDOR_PORT = Number(process.env.FAKE_WA_PORT || 28666);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* --------------------------------------------------- vendor WA tiruan */
function mulaiVendor() {
  const state = { terkirim: [], token: 'TOKEN-PASANG-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const auth = String(req.headers.authorization || '');
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (auth !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        if (!body.to) return kirim(406, { success: false, message: 'The to field is required.' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/devices') return kirim(200, { status: true, data: [{ name: 'Device Pasang', status: 'connected' }] });
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device Pasang' } });
      if (req.url === '/api/check-number') return kirim(200, { status: true, data: { exists: true } });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(VENDOR_PORT, '127.0.0.1', () => r({ server, state })));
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
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => h.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

const DOMAIN = `http://127.0.0.1:${VENDOR_PORT}`;
const GRUP_ID = '120363025223544745@g.us';

const run = async () => {
  const vendor = await mulaiVendor();
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const hari = new Date().toISOString().slice(0, 10);

  /* Jendela kirim WhatsApp dibuka 24 jam + interval 0 sejak awal, supaya semua
     pesan grup benar-benar dikirim saat itu juga. Tanpa ini hasil tes
     bergantung pada jam berjalan (jam kirim bawaan 08:00–21:00). */
  const setSet = (k, v) => db.prepare("INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v));
  setSet('jadwal.pesan.whatsapp.aktif', '1');
  setSet('jadwal.pesan.whatsapp.interval_menit', '0');
  setSet('jadwal.pesan.whatsapp.limit', '500');
  setSet('jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet('jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSet('jadwal.pesan.whatsapp.terakhir', '');

  /* Desain Website mengatur halaman CADANGAN (hero lama). Tampilan marketplace
     aktif secara bawaan, jadi matikan dulu agar halaman lama yang diuji. */
  const setSet0 = (k, v) => db.prepare("INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, v);
  setSet0('situs.market_aktif', '0');

  console.log('\n== Halaman Setting → Desain Website ==');
  let r = await c.req('/admin/situs/desain');
  ok(r.status === 200, 'halaman desain website 200', String(r.status));
  let html = r.text;
  ['hero_judul', 'hero_sub', 'hero_latar', 'hero_warna', 'hero_cta_teks', 'kartu_1_judul',
    'kartu_4_gambar', 'seksi_paket_judul', 'nav_beranda', 'footer_teks']
    .forEach((k) => ok(html.includes(`name="${k}"`), `field ${k} tersedia di form`));
  ok(/data-upload-target="f-hero_latar"/.test(html), 'tombol unggah gambar latar tersedia');
  ok((html.match(/data-upload-target="f-kartu_/g) || []).length === 4, 'empat kartu sorotan bisa diberi gambar');
  ok(/Pratinjau langsung/.test(html), 'pratinjau langsung tampil');

  console.log('\n== Simpan desain ==');
  const tok = c.csrf(html);
  const isian = {
    _csrf: tok,
    hero_aktif: '1',
    hero_judul: 'FIBER UNTUK SEMUA',
    hero_kicker: 'Kicker Baru',
    hero_sub: 'Deskripsi baru dari admin.',
    hero_sapaan: 'Halo, Warga Cikoneng!',
    hero_nomor: '07',
    hero_cta_teks: 'Daftar Sekarang',
    hero_cta_link: '/daftar',
    hero_cta2_teks: 'Cek Invoice',
    hero_cta2_link: '/cek',
    hero_warna: '#0ea5a4',
    hero_latar: 'https://cdn.contoh.id/latar.jpg',
    kartu_1_judul: 'Kartu Satu',
    kartu_1_sub: 'Sub satu',
    kartu_1_gambar: 'https://cdn.contoh.id/k1.jpg',
    kartu_1_link: '/daftar',
    kartu_2_judul: 'Kartu Dua',
    kartu_2_sub: 'Sub dua',
    kartu_2_gambar: '',
    kartu_2_link: '/cek',
    kartu_3_judul: '',
    kartu_4_judul: '',
    seksi_paket_judul: 'Paket Andalan',
    seksi_paket_sub: 'Sub paket baru',
    seksi_area_judul: 'Wilayah Kami',
    seksi_bantuan_judul: 'Hubungi Kami',
    seksi_bantuan_teks: 'Bantuan 24 jam',
    nav_beranda: 'Home',
    nav_cek: 'Tagihan',
    nav_daftar: 'Pasang',
    nav_status: 'Gangguan',
    nav_login: 'Masuk',
    footer_teks: 'Catatan footer baru'
  };
  r = await c.post('/admin/situs/desain', isian);
  ok(/Desain website disimpan/.test(loc(r)), 'desain website disimpan', loc(r));

  console.log('\n== Tulisan & gambar di website publik berubah ==');
  r = await c.req('/');
  ok(r.status === 200, 'beranda publik 200');
  html = r.text;
  const isi = teks(html);
  ok(/FIBER UNTUK SEMUA/.test(isi), 'judul hero memakai isi setelan');
  ok(/Deskripsi baru dari admin\./.test(isi), 'deskripsi hero memakai isi setelan');
  ok(/Kicker Baru/.test(isi), 'kicker hero tampil');
  ok(/Halo, Warga Cikoneng!/.test(isi), 'sapaan hero tampil');
  ok(/Daftar Sekarang/.test(isi) && /href="\/daftar"/.test(html), 'tombol CTA utama & tautannya benar');
  ok(/Cek Invoice/.test(isi), 'tombol CTA kedua tampil');
  ok(html.includes("url('https://cdn.contoh.id/latar.jpg')"), 'gambar latar hero dari setelan dipakai');
  ok(html.includes('https://cdn.contoh.id/k1.jpg'), 'gambar kartu sorotan dipakai');
  ok(/Kartu Satu/.test(isi) && /Kartu Dua/.test(isi), 'judul kartu sorotan tampil');
  ok(!/Kartu Tiga/.test(isi) && !/Kartu Empat/.test(isi), 'kartu yang dikosongkan tidak tampil');
  ok(/Paket Andalan/.test(isi) && /Wilayah Kami/.test(isi) && /Hubungi Kami/.test(isi), 'judul seksi bisa diubah');
  ok(/Masuk/.test(isi) && !/>Login Admin</.test(html), 'label tombol login bisa diubah');
  ok(/Catatan footer baru/.test(isi), 'catatan footer bisa diubah');
  ok(/--hero-tint:#0ea5a4/.test(html), 'warna aksen hero dipakai');

  console.log('\n== Latar bawaan & berkas statis ==');
  const svg = await fetch(BASE + '/assets/hero-default.svg');
  ok(svg.status === 200, 'gambar latar bawaan (hero-default.svg) tersedia', String(svg.status));
  r = await c.post('/admin/situs/desain', { ...isian, hero_latar: '', hero_warna: '#123456' });
  ok(/disimpan/.test(loc(r)), 'latar dikosongkan disimpan');
  r = await c.req('/');
  ok(/hero-default\.svg/.test(r.text), 'latar kosong memakai gambar bawaan');
  ok(/--hero-tint:#123456/.test(r.text), 'warna hero tersimpan apa adanya');

  console.log('\n== Unggah gambar (tanpa token media) dilaporkan jujur ==');
  const up = await fetch(BASE + '/admin/situs/desain/upload?nama=foto.jpg', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': tok, Cookie: (await c.req('/admin/situs/desain'), '') },
    body: Buffer.from('bukan-gambar-nyata')
  });
  // tanpa cookie sesi di atas permintaan bisa 403; uji ulang lewat klien (cookie tersimpan)
  const up2 = await c.req('/admin/situs/desain/upload?nama=foto.jpg', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': tok },
    body: Buffer.from('bukan-gambar-nyata')
  });
  const js = JSON.parse(up2.text || '{}');
  ok(up2.status === 400 && js.ok === false, 'unggah tanpa token media ditolak (bukan sukses palsu)', `${up2.status} ${up2.text.slice(0, 120)}`);
  ok(/dipublikasikan|token media/i.test(js.message || ''), 'pesan menjelaskan token media belum tersedia', js.message);
  ok(up.status === 403 || up.status === 400, 'unggah tanpa sesi/CSRF ditolak');

  console.log('\n== Reset desain ke bawaan ==');
  let html2 = (await c.req('/admin/situs/desain')).text;
  r = await c.post('/admin/situs/desain/reset', { _csrf: c.csrf(html2) });
  ok(/dikembalikan ke bawaan/.test(loc(r)), 'reset desain dijalankan', loc(r));
  r = await c.req('/');
  ok(/INTERNET TANPA BATAS/.test(teks(r.text)), 'judul kembali ke bawaan setelah reset');

  /* Tampilan marketplace diaktifkan lagi untuk sisa pengujian. */
  setSet0('situs.market_aktif', '1');

  console.log('\n== Dashboard Monitoring Tiket Pasang Baru ==');
  const paket = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, tanggal_daftar, aktif)
    VALUES (?,?,?,?,?,1)`).run('pb001', 'Pelanggan Pasang', '628123000001', 'Jl. Pasang 1', hari);
  const lay = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif)
    VALUES (?,?,?,?,?)`).run('pb001', pel.lastInsertRowid, paket ? paket.id : null, 200000, hari);
  const buatTiket = (nomor, judul) => db.prepare(`INSERT INTO tiket
      (nomor, pelanggan_id, layanan_id, kategori, judul, deskripsi, prioritas, status, sla_jam, created_at, updated_at)
      VALUES (?,?,?, 'pemasangan', ?, 'Pasang baru fiber', 'normal', 'baru', 24, ?, ?)`)
    .run(nomor, pel.lastInsertRowid, lay.lastInsertRowid, judul, `${hari}T01:00:00.000Z`, `${hari}T01:00:00.000Z`);
  const t1 = buatTiket('TKT-PB-1', 'Pasang baru rumah A');
  const t2 = buatTiket('TKT-PB-2', 'Pasang baru rumah B');
  // Tiket gangguan tidak boleh ikut tampil
  db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, judul, prioritas, status, sla_jam, created_at, updated_at)
    VALUES ('TKT-GG-1', ?, ?, 'gangguan', 'Internet mati', 'normal', 'baru', 24, ?, ?)`)
    .run(pel.lastInsertRowid, lay.lastInsertRowid, `${hari}T02:00:00.000Z`, `${hari}T02:00:00.000Z`);

  r = await c.req('/admin/tiket/pasang-baru');
  ok(r.status === 200, 'halaman monitoring pasang baru 200', String(r.status));
  html = r.text;
  html2 = html;
  ok(/Monitoring Tiket Pasang Baru/.test(html), 'judul dashboard');
  ok(/TKT-PB-1/.test(html) && /TKT-PB-2/.test(html), 'tiket pasang baru tampil');
  ok(!/TKT-GG-1/.test(html), 'tiket gangguan tidak ikut tampil');
  ok(/Template Pasang Baru Grup/.test(html), 'panel integrasi WhatsApp tampil');
  ok(/Belum ada ID grup aktif/.test(html), 'peringatan grup belum diisi');
  ok(/Belum dikirim/.test(html), 'status WA awal = belum dikirim');
  const menu = (await c.req('/admin')).text;
  ok(/Tiket Pasang Baru/.test(menu), 'menu sidebar Tiket Pasang Baru ada');

  console.log('\n== Kirim WA grup (template pasang baru grup) ==');
  db.prepare("UPDATE wa_grup SET nama='Grup Pasang', id_grup=?, tujuan='pasang-baru', status=1 WHERE id=(SELECT MIN(id) FROM wa_grup)")
    .run(GRUP_ID);
  db.prepare(`INSERT INTO wa_akun (nama, nomor, vendor, tujuan, status, token, domain_api, created_at)
    VALUES ('wa pasang', '628113000900', 'starsender', 'pasang-baru', 1, ?, ?, ?)`)
    .run(vendor.state.token, DOMAIN, new Date().toISOString());
  html = (await c.req('/admin/tiket/pasang-baru')).text;
  tok2 = c.csrf(html);
  ok(new RegExp(GRUP_ID.slice(0, 10)).test(html), 'ID grup pasang baru tampil di panel integrasi');

  vendor.state.terkirim.length = 0;
  r = await c.post(`/admin/tiket/${t1.lastInsertRowid}/wa-grup-pasang`, { _csrf: tok2 });
  ok(vendor.state.terkirim.length === 1, 'pesan benar-benar dikirim ke vendor', String(vendor.state.terkirim.length));
  ok(vendor.state.terkirim[0] && vendor.state.terkirim[0].to === GRUP_ID, 'pesan dikirim ke ID grup (@g.us)', JSON.stringify(vendor.state.terkirim.map(x => x.to)));
  const isiWa = vendor.state.terkirim[0] ? vendor.state.terkirim[0].body : '';
  /* Template grup yang dipakai bisa dipetakan ulang admin (Template Pesan),
     jadi yang diuji data tiketnya: nomor tiket, nama pelanggan, no. layanan. */
  ok(/TKT-PB-1/.test(isiWa) && /Pelanggan Pasang/.test(isiWa) && /pb001/.test(isiWa),
    'isi pesan memakai data tiket (nomor, pelanggan, layanan)', isiWa.replace(/\n/g, ' | ').slice(0, 160));
  const t1row = db.prepare('SELECT wa_grup_status, wa_grup_at, wa_grup_pesan FROM tiket WHERE id = ?').get(t1.lastInsertRowid);
  ok(t1row.wa_grup_status === 'terkirim' && !!t1row.wa_grup_at, 'status WA grup tersimpan di tiket', JSON.stringify(t1row));
  ok(/terkirim/.test(teks(loc(r))), 'flash melaporkan hasil kirim', loc(r));
  html = (await c.req('/admin/tiket/pasang-baru')).text;
  ok(/Terkirim/.test(html), 'badge Terkirim tampil di tabel');
  tok2 = c.csrf(html);

  console.log('\n== Kirim massal tiket terpilih ==');
  vendor.state.terkirim.length = 0;
  r = await c.req('/admin/tiket/pasang-baru/kirim', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `_csrf=${encodeURIComponent(tok2)}&pilih=${t1.lastInsertRowid}&pilih=${t2.lastInsertRowid}`
  });
  ok(vendor.state.terkirim.length === 2, 'dua tiket terkirim lewat aksi massal', String(vendor.state.terkirim.length));
  ok(/2 tiket terkirim/.test(teks(loc(r))), 'flash massal menyebut jumlah terkirim', loc(r));
  const t2row = db.prepare('SELECT wa_grup_status FROM tiket WHERE id = ?').get(t2.lastInsertRowid);
  ok(t2row.wa_grup_status === 'terkirim', 'tiket kedua juga berstatus terkirim');
  r = await c.post('/admin/tiket/pasang-baru/kirim', { _csrf: tok2 });
  ok(/Centang tiket/.test(teks(loc(r))), 'kirim massal tanpa pilihan ditolak dengan pesan jelas', loc(r));

  console.log('\n== Grup kosong → gagal jujur (bukan sukses palsu) ==');
  db.prepare('UPDATE wa_grup SET id_grup = ?').run('');
  const t3 = buatTiket('TKT-PB-3', 'Pasang baru rumah C');
  html = (await c.req('/admin/tiket/pasang-baru')).text;
  r = await c.post(`/admin/tiket/${t3.lastInsertRowid}/wa-grup-pasang`, { _csrf: c.csrf(html) });
  const t3row = db.prepare('SELECT wa_grup_status, wa_grup_pesan FROM tiket WHERE id = ?').get(t3.lastInsertRowid);
  ok(t3row.wa_grup_status === 'gagal', 'status dicatat gagal saat tidak ada grup', JSON.stringify(t3row));
  ok(/Belum ada ID grup/i.test(t3row.wa_grup_pesan || ''), 'alasan kegagalan jujur', t3row.wa_grup_pesan);
  ok(/Belum ada ID grup|gagal/i.test(teks(loc(r))), 'flash menjelaskan kegagalan', loc(r));

  console.log('\n== Filter & export ==');
  r = await c.req('/admin/tiket/pasang-baru?wa=belum');
  ok(/TKT-PB-3/.test(r.text) && !/TKT-PB-1/.test(r.text), 'filter WA belum terkirim bekerja');
  r = await c.req('/admin/tiket/pasang-baru?wa=terkirim');
  ok(/TKT-PB-1/.test(r.text) && !/TKT-PB-3/.test(r.text), 'filter WA terkirim bekerja');
  r = await c.req('/admin/tiket/pasang-baru?status=baru');
  ok(/TKT-PB-1/.test(r.text), 'filter status bekerja');
  r = await c.req('/admin/tiket/pasang-baru?q=Pasang+baru+rumah+B');
  ok(/TKT-PB-2/.test(r.text) && !/TKT-PB-1/.test(r.text), 'pencarian bekerja');
  r = await c.req('/admin/tiket/pasang-baru?export=1');
  ok(/csv/.test(r.headers.get('content-type') || ''), 'export CSV mengirim file csv', r.headers.get('content-type'));
  ok(/Nomor/.test(r.text) && /TKT-PB-1/.test(r.text) && !/TKT-GG-1/.test(r.text), 'isi CSV berisi tiket pasang baru saja');

  console.log('\n== Tiket gangguan tetap di halaman lamanya ==');
  r = await c.req('/admin/tiket');
  ok(r.status === 200 && /TKT-GG-1/.test(r.text), 'daftar tiket gangguan tetap memuat tiket gangguan');
  ok(/Monitoring Pasang Baru/.test(r.text), 'tautan ke monitoring pasang baru ada di daftar tiket');
  /* Tambah tiket pasang baru DIARAHKAN ke form Pelanggan Baru (bukan form tiket generik). */
  r = await c.req('/admin/tiket/baru?kategori=pemasangan');
  const locPasang = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /\/admin\/pelanggan\/baru\?dari=pasang-baru/.test(locPasang),
    'form tiket kategori pemasangan dialihkan ke form Pelanggan Baru', `${r.status} ${locPasang}`);
  r = await c.req('/admin/pelanggan/baru?dari=pasang-baru');
  ok(r.status === 200 && /id="form-pelanggan"/.test(r.text), 'form Pelanggan Baru terbuka dari tombol Tiket Pasang Baru');
  ok(/Tiket Pasang Baru\./.test(r.text) && /Monitoring Tiket Pasang Baru/.test(r.text),
    'form menjelaskan bahwa simpan = pelanggan + tiket pasang baru dibuat');
  ok(/name="paket_id"/.test(r.text) && /name="biaya_awal"/.test(r.text) && /name="isolir_tanggal"/.test(r.text),
    'isian form sama dengan form tambah pelanggan baru (paket, biaya awal, tanggal isolir)');
  r = await c.req('/admin/tiket/baru');
  ok(r.status === 200 && !/<option value="pemasangan"/.test(r.text),
    'form tiket gangguan tidak lagi menawarkan kategori pemasangan');

  console.log('\n== Otomatis kirim grup saat tiket pasang baru dibuat ==');
  db.prepare('UPDATE wa_grup SET id_grup = ?').run(GRUP_ID);
  db.prepare("INSERT INTO settings (key,value) VALUES ('wa.otomatis.tiket_pasang_grup','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  /* Sumber kebenaran sakelar “Otomatis Kirim” = tabel wa_otomatis (Master Data). */
  db.prepare("UPDATE wa_otomatis SET aktif = 1 WHERE kode = 'tiket_pasang_grup'").run();
  vendor.state.terkirim.length = 0;
  // POST /admin/tiket kategori pemasangan tetap didukung (integrasi/API), tapi UI memakai form pelanggan.
  html = (await c.req('/admin/tiket/baru')).text;
  r = await c.post('/admin/tiket', {
    _csrf: c.csrf(html), judul: 'Pasang baru otomatis', kategori: 'pemasangan',
    pelanggan_id: String(pel.rowid || pel.lastInsertRowid), layanan_id: String(lay.lastInsertRowid), prioritas: 'normal', sla_jam: '24'
  });
  await new Promise(x => setTimeout(x, 700));
  ok(vendor.state.terkirim.length >= 1, 'tiket baru langsung dikirim ke grup saat otomatis aktif', String(vendor.state.terkirim.length));
  const auto = db.prepare("SELECT wa_grup_status FROM tiket WHERE judul = 'Pasang baru otomatis'").get();
  ok(auto && auto.wa_grup_status === 'terkirim', 'status WA tiket otomatis tersimpan', JSON.stringify(auto));

  console.log(`\n${fail === 0 ? '✓' : '✗'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); for (const e of errors) console.log(' -', e); }
  vendor.server.close();
  process.exit(fail ? 1 : 0);
};

let tok2 = '';
run().catch((err) => { console.error(err); process.exit(1); });

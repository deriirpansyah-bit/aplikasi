// Uji dua permintaan:
//  A) Tambah pelanggan baru = dibuatkan AKUN PENGGUNA APLIKASI role "pelanggan"
//     dengan password yang diisi manual pada form pelanggan.
//     → baris tabel `users` (role pelanggan, pelanggan_id) tampil di menu Pengguna,
//       bisa login di Portal Pelanggan, TIDAK bisa membuka panel admin, tidak ikut
//       daftar karyawan/penggajian/teknisi, dan dinonaktifkan saat pelanggan dihapus.
//  B) Variabel template WhatsApp baru/alias benar-benar terisi:
//     {package} {password} {date_reminder} {isolirdate} {receiver} {companyname}
//     {slogan} {link} {otp} {payment_url} {noticket} {phone} {address} {topic}
//     {report} {remark} {maps} {dateestimation} {urlticket} {passwordticket}
//     {action} {createby} {status}.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7333';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=') || pair.startsWith('bc_portal=')) cookie = cookie ? cookie : '';
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf, get cookie() { return cookie; } };
}

/* Klien terpisah: hanya menyimpan cookie portal (bc_portal). */
function clientPortal() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_portal=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, get cookie() { return cookie; } };
}

const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== Setup: area, website, template uji ==');
  let r = await c.req('/admin/situs');
  let tok = c.csrf(r.text);
  await c.post('/admin/situs', {
    _csrf: tok, nama: 'BillingNet Uji', tagline: 'Internet Cepat Terpercaya', website: BASE,
    alamat: 'Jl Contoh', telepon: '0265', email: 'cs@contoh.id', zona: 'Asia/Jakarta',
    portal_aktif: '1', portal_judul: 'Portal Pelanggan', portal_pesan: 'Masuk'
  });
  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  r = await c.req('/admin/area');
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];
  ok(!!areaId, 'area CIKONENG tersedia', String(areaId));

  console.log('\n== A1) Form pelanggan baru punya field akun pengguna (role pelanggan) ==');
  r = await c.req('/admin/pelanggan/baru');
  ok(r.status === 200, 'form pelanggan baru terbuka');
  ok(/Akun Login Pelanggan/.test(r.text), 'blok “Akun Login Pelanggan” ada');
  ok(/name="akun_username"/.test(r.text), 'field Username akun ada');
  ok(/name="akun_password"[^>]*type="password"|type="password"[^>]*name="akun_password"/.test(r.text)
    || /name="akun_password"/.test(r.text), 'field Password akun ada');
  ok(/role <strong>Pelanggan<\/strong>/.test(r.text), 'hint menyebut role Pelanggan');
  tok = c.csrf(r.text);

  console.log('\n== A2) Validasi password manual ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Akun Pendek', telepon: '081300000101', alamat: 'Jl A', area_id: areaId,
    tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    akun_username: 'pendek01', akun_password: '123', mt_action: ''
  });
  ok(r.status === 200 && /Password akun pelanggan minimal 6 karakter/.test(teks(r.text)), 'password < 6 karakter ditolak');
  ok(!db.prepare("SELECT id FROM users WHERE username='pendek01'").get(), 'akun tidak dibuat saat password terlalu pendek');

  console.log('\n== A3) Tambah pelanggan + akun (password diisi manual) ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Budi Akun', telepon: '081300000102', email: 'budi@contoh.id', alamat: 'Jl Akun 1',
    area_id: areaId, tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '200000', jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: '',
    akun_username: 'budiakun', akun_password: 'rahasia123', mt_action: ''
  });
  ok(r.status === 302 && /ok=/.test(loc(r)), 'pelanggan + akun tersimpan', loc(r).slice(0, 200));
  ok(/role Pelanggan/.test(loc(r)) || /Akun pengguna/.test(loc(r)), 'pesan sukses menyebut akun pengguna dibuat', loc(r).slice(0, 200));
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Budi Akun'").get();
  const akun = db.prepare("SELECT * FROM users WHERE username='budiakun'").get();
  ok(!!akun, 'baris users dibuat');
  ok(akun && akun.role === 'pelanggan', 'role akun = pelanggan', akun && akun.role);
  ok(akun && Number(akun.pelanggan_id) === Number(pel.id), 'akun tertaut ke pelanggan', akun && String(akun.pelanggan_id));
  ok(akun && Number(akun.aktif) === 1 && Number(akun.punya_akun) === 1, 'akun aktif & punya akses login');

  console.log('\n== A4) Akun muncul di menu Pengguna (role Pelanggan), tidak di Data Karyawan ==');
  r = await c.req('/admin/pengguna');
  ok(r.status === 200 && /budiakun/.test(r.text), 'username tampil di daftar Pengguna');
  ok(/Pelanggan/.test(r.text), 'label role Pelanggan tampil');
  r = await c.req('/admin/karyawan');
  ok(r.status === 200 && !/budiakun/.test(r.text), 'akun pelanggan TIDAK ikut daftar karyawan');
  r = await c.req('/admin/penggajian');
  ok(r.status === 200 && !/budiakun/.test(r.text), 'akun pelanggan TIDAK ikut penggajian');
  r = await c.req(`/admin/pelanggan/${pel.id}`);
  ok(/budiakun/.test(r.text) && /role Pelanggan|Pelanggan/.test(r.text), 'detail pelanggan menampilkan akun pengguna');

  console.log('\n== A5) Login pelanggan → Portal Pelanggan (bukan panel admin) ==');
  const cp = clientPortal();
  r = await cp.req('/portal');
  ok(r.status === 200 && /Masuk portal/.test(r.text), 'halaman portal terbuka');
  r = await cp.post('/portal/masuk', { username: 'budiakun', password: 'salah-sekali' });
  ok(r.status === 200 && /salah/i.test(teks(r.text)), 'password salah ditolak di portal');
  r = await cp.post('/portal/masuk', { username: 'budiakun', password: 'rahasia123' });
  ok(r.status === 302 && /\/portal$/.test(loc(r)), 'login portal berhasil (redirect ke /portal)', loc(r));
  r = await cp.req('/portal');
  ok(r.status === 200 && /Halo, Budi Akun/.test(r.text), 'dashboard portal menampilkan nama pelanggan');
  ok(/budiakun/.test(r.text), 'dashboard portal menampilkan username akun');

  /* Login lewat /login dengan akun pelanggan → langsung sesi portal. */
  const cp2 = clientPortal();
  r = await cp2.post('/login', { username: 'budiakun', password: 'rahasia123' });
  ok(r.status === 302 && /\/portal$/.test(loc(r)), 'login di /login diarahkan ke /portal', loc(r));
  r = await cp2.req('/admin');
  ok(r.status === 302, 'akun pelanggan tidak mendapat halaman /admin', `${r.status} ${loc(r)}`);
  /* Sesi panel yang dibuat paksa untuk akun pelanggan pun tidak boleh membuka
     panel admin: `guard()` mengalihkannya ke portal. */
  const sid = 'uji-pelanggan-' + Date.now();
  db.prepare('INSERT INTO sessions (id, user_id, csrf, expires, ip, user_agent) VALUES (?,?,?,?,?,?)')
    .run(sid, akun.id, 'csrf-uji', Date.now() + 3600000, '127.0.0.1', 'uji');
  r = await fetch(BASE + '/admin', { redirect: 'manual', headers: { Cookie: 'bc_sid=' + sid } });
  ok(r.status === 302 && /\/portal$/.test(decodeURIComponent(r.headers.get('location') || '')),
    'sesi panel akun pelanggan dialihkan ke /portal', `${r.status} ${decodeURIComponent(r.headers.get('location') || '')}`);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);

  console.log('\n== A6) Username ganda ditolak ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Budi Kembar', telepon: '081300000103', alamat: 'Jl B', area_id: areaId,
    tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    akun_username: 'budiakun', akun_password: 'rahasia456', mt_action: ''
  });
  ok(r.status === 200 && /sudah digunakan/i.test(teks(r.text)), 'username ganda ditolak dengan pesan jelas');
  ok(!db.prepare("SELECT id FROM pelanggan WHERE nama='Budi Kembar'").get(), 'pelanggan ganda tidak tersimpan');

  console.log('\n== A7) Reset sandi dari Pengguna berlaku di portal ==');
  r = await c.req(`/admin/pengguna/${akun.id}/edit`);
  ok(r.status === 200 && /budiakun/.test(r.text), 'halaman edit pengguna terbuka');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pengguna/${akun.id}`, {
    _csrf: tok, nama: 'Budi Akun', username: 'budiakun', role: 'pelanggan', email: 'budi@contoh.id',
    telepon: '081300000102', jabatan: '', gaji_pokok: '0', aktif: '1', password: 'sandibaru9'
  });
  const cp3 = clientPortal();
  r = await cp3.post('/portal/masuk', { username: 'budiakun', password: 'sandibaru9' });
  ok(r.status === 302 && /\/portal$/.test(loc(r)), 'sandi baru dari menu Pengguna bisa dipakai di portal');

  console.log('\n== A8) Lupa password portal mengenali akun pengguna ==');
  r = await cp3.post('/portal/lupa', { identitas: 'budiakun' });
  ok(!/Data akun tidak ditemukan/.test(teks(r.text)), 'akun pengguna ditemukan oleh fitur lupa password');
  ok(r.status === 302 || /OTP/.test(teks(r.text)), 'permintaan OTP diproses (bukan “akun tidak ditemukan”)');

  console.log('\n== B1) Halaman Template Pesan memuat semua variabel yang diminta ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(r.status === 200, 'halaman Template Pesan terbuka');
  /* Daftar memakai NAMA BARU ({penerima}, {jatuh_tempo}, {isolir}, {sisa}, …);
     nama lama tetap diterima saat render (lihat blok berikutnya). */
  const diminta = ['paket', 'password', 'date_reminder', 'isolir', 'penerima', 'companyname', 'slogan',
    'link', 'otp', 'pembayaran_url', 'noticket', 'address', 'topik', 'keterangan', 'maps',
    'estimasi', 'urlticket', 'passwordticket', 'action', 'dibuat', 'status'];
  const hilang = diminta.filter(k => !new RegExp(`data-var="\\{${k}\\}"`).test(r.text));
  ok(!hilang.length, 'semua variabel ada di daftar Variabel', hilang.join(', '));

  console.log('\n== B1b) Nama variabel LAMA tetap diterima (kompatibilitas) ==');
  const notif = require('../src/lib/notif');
    /* Nama lama tetap menghasilkan nilai (tidak merusak template/integrasi lama). */
  const vLama = notif.variabel({ pelanggan: { nama: 'A', kode: 'K1' }, layanan: { kode: 'L1' } });
  const pasanganLama = [['package', 'paket'], ['receiver', 'penerima'], ['nowoc', 'id'], ['isolirdate', 'isolir'],
    ['phone', 'nohp'], ['topic', 'topik'], ['report', 'laporan'], ['remark', 'keterangan'],
    ['dateestimation', 'estimasi'], ['createby', 'dibuat'], ['createdby', 'dibuat'], ['remaining', 'sisa'],
    ['payment_url', 'pembayaran_url'], ['payment_method', 'metode_pembayaran'], ['duedate', 'jatuh_tempo'],
    ['isoldate', 'isolir'], ['eol', 'e']];
  const beda = pasanganLama.filter(([lama, baru]) => vLama[lama] !== vLama[baru]).map(([l]) => l);
  ok(!beda.length, 'nama variabel lama tetap bernilai sama dengan nama baru', beda.join(', '));

  console.log('\n== B2) Setiap variabel terisi nilai nyata (notif.variabel) ==');
  notif.setOrigin(BASE);
  const v = notif.variabel({
    pelanggan: {
      nama: 'Budi Akun', kode: 'ckn00001', telepon: '081300000102', email: 'budi@contoh.id',
      alamat: 'Jl Akun 1', koordinat: '-6.9175,107.6191'
    },
    layanan: { kode: 'ckn00001', paket_nama: 'Home 20 Mbps', alamat: 'Jl Akun 1', maks_hari_isolir: 3 },
    tagihan: { nomor: 'INV/2026/0001', periode: '2026-11', total: 165000, dibayar: 0, jatuh_tempo: '2026-11-20' },
    tiket: {
      nomor: 'TKT/2026/0009', judul: 'Internet lambat', deskripsi: 'Turun sejak pagi', status: 'diproses',
      created_at: '2026-11-01T02:00:00.000Z', sla_jam: 24, password: 'TK7A21', kendala: 'butuh kabel'
    },
    extra: { username: 'budiakun', password: 'sandibaru9', otp: '483920', action: 'Teknisi berangkat', createdby: 'admin' }
  });
  const cek = (k, harus) => ok(String(v[k] == null ? '' : v[k]) !== '' && (harus ? harus.test(String(v[k])) : true),
    `{${k}} terisi: ${JSON.stringify(String(v[k]).slice(0, 46))}`);
  cek('package', /Home 20 Mbps/);
  cek('password', /sandibaru9/);
  cek('date_reminder', /^\d+$/);
  cek('isolirdate', /November 2026/);
  cek('receiver', /Budi Akun/);
  cek('companyname', /BillingNet Uji/);
  cek('slogan', /Terpercaya/);
  cek('link', /^https?:\/\//);
  cek('otp', /483920/);
  cek('payment_url', /INV/);
  cek('noticket', /TKT\/2026\/0009/);
  cek('phone', /081300000102/);
  cek('address', /Jl Akun 1/);
  cek('topic', /Internet lambat/);
  cek('report', /Turun sejak pagi/);
  cek('remark', /butuh kabel/);
  cek('maps', /google\.com\/maps/);
  cek('dateestimation', /November 2026/);
  cek('urlticket', /status\?kode=ckn00001/);
  cek('passwordticket', /TK7A21/);
  cek('action', /Teknisi berangkat/);
  cek('createby', /admin/);
  cek('status', /diproses/);

  console.log('\n== B3) Render template memakai variabel baru ==');
  const isi = '{companyname} ({slogan})\nHalo {receiver}, paket {package}. HP {phone} alamat {address}\n'
    + 'Pembayaran: {payment_url}\nTiket {noticket} · {topic} · {status} · {action} · oleh {createby}\n'
    + 'Laporan: {report} · Catatan: {remark}\nMaps: {maps}\nEstimasi: {dateestimation}\nTiket: {urlticket} (sandi {passwordticket})\n'
    + 'Reminder H-{date_reminder}, isolir {isolirdate}, login {username}/{password}, OTP {otp}';
  const hasil = notif.render(isi, v);
  ok(!/\{[a-z_]+\}/i.test(hasil), 'tidak ada placeholder tersisa', (hasil.match(/\{[a-z_]+\}/gi) || []).join(','));
  ok(/BillingNet Uji \(Internet Cepat Terpercaya\)/.test(hasil), 'nama + slogan perusahaan terisi');
  ok(/sandibaru9/.test(hasil) && /483920/.test(hasil), 'password & OTP terisi');

  console.log('\n== B4) Password tiket dibuat otomatis saat tiket dibuat ==');
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket', {
    _csrf: tok, pelanggan_id: String(pel.id), judul: 'Uji password tiket', deskripsi: 'cek',
    kategori: 'gangguan', prioritas: 'normal', sla_jam: '24'
  });
  ok(r.status === 302, 'tiket dibuat', String(r.status));
  const tk = db.prepare("SELECT * FROM tiket WHERE judul='Uji password tiket'").get();
  ok(!!tk && /^[0-9A-F]{6}$/.test(String(tk.password || '')), 'password tiket 6 karakter tersimpan', tk && tk.password);
  const vTk = notif.variabel({ pelanggan: pel, layanan: { kode: 'ckn00001' }, tiket: tk });
  ok(vTk.passwordticket === tk.password, 'variabel {passwordticket} memakai password tiket');

  console.log('\n== A9) Hapus pelanggan menonaktifkan & melepas akun ==');
  r = await c.req(`/admin/pelanggan/${pel.id}/hapus`);
  ok(r.status === 200, 'dialog hapus terbuka');
  ok(/budiakun/.test(r.text), 'dialog hapus menyebut akun pengguna pelanggan');
  const alasan = (/<option value="([^"]+)"/.exec(r.text.split('name="alasan"')[1] || '') || [])[1]
    || 'Pelanggan pindah';
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pelanggan/${pel.id}/hapus`, { _csrf: tok, alasan, force: '1' });
  const sisaAkun = db.prepare('SELECT * FROM users WHERE id = ?').get(akun.id);
  ok(!!sisaAkun, 'baris akun tetap ada (tidak dihapus)');
  ok(sisaAkun && Number(sisaAkun.aktif) === 0, 'akun dinonaktifkan');
  ok(sisaAkun && sisaAkun.pelanggan_id == null, 'akun dilepas dari pelanggan');
  const cp4 = clientPortal();
  r = await cp4.post('/portal/masuk', { username: 'budiakun', password: 'sandibaru9' });
  ok(r.status === 200 && /nonaktif|tidak terhubung/i.test(teks(r.text)), 'akun nonaktif tidak bisa login portal');

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

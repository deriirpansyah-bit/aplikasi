// Uji **CMS ringan halaman publik** (`/admin/situs/cms`):
//
//   1. Halaman admin tampil: satu kartu per halaman publik (cek tagihan,
//      daftar pasang baru, lapor gangguan, status gangguan, cakupan area,
//      portal pelanggan, invoice) — tiap kartu punya form + tombol reset.
//   2. Mengubah teks → **langsung tampil** di halaman publik yang bersangkutan
//      (bukan hanya tersimpan di DB).
//   3. Mengubah gambar header → dirender di halaman publik; nilai bukan URL
//      diabaikan (tidak menyimpan sampah).
//   4. Tombol “Reset ke bawaan” mengembalikan satu halaman ke teks aslinya.
//   5. Judul + catatan invoice publik bisa diubah admin.
//   6. Izin: tanpa login ditolak, tanpa izin `setting.website` ditolak 403.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7600';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (r) => { try { return decodeURIComponent(String(r.loc || '')); } catch (e) { return String(r.loc || ''); } };
const teks = (h) => String(h || '').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) }
    });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(d).toString()
  });
  return { req, post, csrf };
}

async function masuk(c) {
  const r0 = await c.req('/login');
  await c.post('/login', { _csrf: c.csrf(r0.text), username: 'admin', password: 'admin123' });
}

const run = async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();
  const pub = client();
  await masuk(c);

  /* ================================================== 1) Halaman CMS admin */
  console.log('\n[1] Halaman Manajemen Konten (CMS)');
  let r = await c.req('/admin/situs/cms');
  ok(r.status === 200, 'GET /admin/situs/cms → 200', r.status);
  ok(/Manajemen Konten \(CMS\)/.test(r.text), 'judul halaman tampil');
  const kartu = ['cek', 'daftar', 'lapor', 'status', 'cakupan', 'portal', 'invoice']
    .filter(k => r.text.includes(`id="halaman-${k}"`));
  ok(kartu.length === 7, 'ketujuh halaman publik punya kartu (cek, daftar, lapor, status, cakupan, portal, invoice)', kartu.join(','));
  ok((r.text.match(/name="_csrf"/g) || []).length >= 7, 'setiap form kartu membawa token CSRF');
  ok(/name="cek__judul"/.test(r.text) && /name="daftar__judul"/.test(r.text), 'isian teks per halaman tersedia');
  ok(/cms\/reset/.test(r.text) || /Reset ke bawaan/.test(r.text), 'tombol “Reset ke bawaan” tersedia');
  ok(/Buka halaman/.test(r.text), 'tombol “Buka halaman” (pratinjau) tersedia');
  ok(/Manajemen Konten \(CMS\)/.test((await c.req('/admin/situs')).text), 'tombol CMS muncul di Setting Website');

  /* ====================================== 2) Teks berubah di halaman publik */
  console.log('\n[2] Ubah teks → tampil di halaman publik');
  const tok = c.csrf(r.text);

  let s = await c.post('/admin/situs/cms/simpan', {
    _csrf: tok, kode: 'cek',
    cek__judul: 'Cek Tagihan Internet Anda',
    cek__deskripsi: 'Ketik nomor layanan untuk melihat tagihan bulan ini.',
    cek__placeholder: 'ketik ckn00001',
    cek__tombol: 'Tampilkan',
    cek__kosong_judul: 'Nomor tidak ada',
    cek__kosong_pesan: 'Silakan hubungi kantor kami.'
  });
  ok(s.status === 302, 'simpan halaman cek → redirect', s.status);
  ok(/ok=/.test(loc(s)), 'flash sukses dikirim', loc(s));
  ok((db.prepare("SELECT value FROM settings WHERE key='cms.cek.judul'").get() || {}).value === 'Cek Tagihan Internet Anda',
    'nilai tersimpan di settings (cms.cek.judul)');

  let p = await pub.req('/cek');
  ok(teks(p.text).includes('Cek Tagihan Internet Anda'), 'judul baru tampil di /cek');
  ok(teks(p.text).includes('Ketik nomor layanan untuk melihat tagihan bulan ini.'), 'keterangan baru tampil di /cek');
  ok(/placeholder="ketik ckn00001"/.test(p.text), 'placeholder baru tampil di /cek');
  ok(teks(p.text).includes('Tampilkan'), 'label tombol baru tampil di /cek');
  p = await pub.req('/cek?kode=tidak-ada-xyz');
  ok(teks(p.text).includes('Nomor tidak ada'), 'judul “tidak ditemukan” versi admin tampil');
  ok(teks(p.text).includes('Silakan hubungi kantor kami.'), 'pesan “tidak ditemukan” versi admin tampil');

  /* halaman lain */
  for (const [kode, path, field, nilai, cek] of [
    ['daftar', '/daftar', 'judul', 'Daftarkan Pemasangan Baru', 'Daftarkan Pemasangan Baru'],
    ['daftar', '/daftar', 'tombol', 'Kirim data saya', 'Kirim data saya'],
    ['lapor', '/lapor', 'judul', 'Laporkan Gangguan Anda', 'Laporkan Gangguan Anda'],
    ['lapor', '/lapor', 'pesan', 'Tim teknis siap membantu.', 'Tim teknis siap membantu.'],
    ['lapor', '/lapor', 'tombol', 'Kirim keluhan', 'Kirim keluhan'],
    ['status', '/status', 'judul', 'Pantau Gangguan Jaringan', 'Pantau Gangguan Jaringan'],
    ['status', '/status', 'sub', 'Dikerjakan teknisi kami', 'Dikerjakan teknisi kami'],
    ['status', '/status', 'tombol', 'Cari tiket', 'Cari tiket'],
    ['cakupan', '/cakupan', 'judul', 'Jangkauan Layanan Kami', 'Jangkauan Layanan Kami'],
    ['cakupan', '/cakupan', 'judul_terdekat', 'Jaringan Paling Dekat', 'Jaringan Paling Dekat'],
    ['cakupan', '/cakupan', 'judul_layer', 'Tampilkan Peta', 'Tampilkan Peta'],
    ['portal', '/portal', 'judul', 'Masuk Akun Pelanggan', 'Masuk Akun Pelanggan'],
    ['portal', '/portal', 'tombol', 'Masuk sekarang', 'Masuk sekarang']
  ]) {
    const rr = await c.post('/admin/situs/cms/simpan', { _csrf: tok, kode, [`${kode}__${field}`]: nilai });
    const hal = await pub.req(path);
    ok(rr.status === 302 && teks(hal.text).includes(cek), `${kode}.${field} → tampil di ${path}`, rr.status);
  }

  /* ================================================= 3) Gambar halaman publik */
  console.log('\n[3] Gambar header halaman publik');
  const IMG = 'https://media.vibecoder.co.id/app-media/uji/banner.jpg';
  await c.post('/admin/situs/cms/simpan', { _csrf: tok, kode: 'cek', cek__gambar: IMG });
  p = await pub.req('/cek');
  ok(/class="cms-hero"/.test(p.text) && p.text.includes(IMG), 'gambar header /cek dirender (class cms-hero)');
  await c.post('/admin/situs/cms/simpan', { _csrf: tok, kode: 'portal', portal__gambar: IMG });
  ok((await pub.req('/portal')).text.includes(IMG), 'gambar header /portal dirender');

  const sebelum = (db.prepare("SELECT value FROM settings WHERE key='cms.daftar.gambar'").get() || {}).value || '';
  await c.post('/admin/situs/cms/simpan', { _csrf: tok, kode: 'daftar', daftar__gambar: 'bukan-url' });
  const sesudah = (db.prepare("SELECT value FROM settings WHERE key='cms.daftar.gambar'").get() || {}).value || '';
  ok(sesudah === sebelum, 'nilai gambar yang bukan URL diabaikan (tidak menyimpan sampah)', `${sebelum} → ${sesudah}`);
  ok(!/class="cms-hero"/.test((await pub.req('/daftar')).text), '/daftar tanpa gambar tidak menampilkan kotak kosong');

  /* ============================================== 4) Lapor gangguan nonaktif */
  console.log('\n[4] Aktif/nonaktif formulir laporan');
  await c.post('/admin/situs/cms/simpan', { _csrf: tok, kode: 'lapor', lapor__aktif: '0' });
  let lap = await pub.req('/lapor');
  ok(teks(lap.text).includes('dinonaktifkan'), 'laporan nonaktif → pesan “dinonaktifkan” tampil');
  ok(!/name="deskripsi"/.test(lap.text), 'formulir laporan disembunyikan saat nonaktif');
  await c.post('/admin/situs/cms/simpan', { _csrf: tok, kode: 'lapor', lapor__aktif: '1' });
  lap = await pub.req('/lapor');
  ok(/name="deskripsi"/.test(lap.text), 'laporan aktif kembali → formulir tampil lagi');

  /* ================================================== 5) Invoice publik */
  console.log('\n[5] Judul & catatan invoice publik');
  const now = new Date().toISOString().slice(0, 10);
  const pelId = db.prepare(`INSERT INTO pelanggan (kode, nama, alamat, telepon, tanggal_daftar, created_at)
    VALUES (?,?,?,?,?,?)`).run('cms-uji-1', 'Pelanggan CMS', 'Jl. Uji 1', '081200000001', now, now).lastInsertRowid;
  const layId = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, status, tanggal_aktif, jatuh_tempo)
    VALUES (?,?,?,?,?,?,?)`).run('cms-uji-1', pelId, null, 150000, 'aktif', now, 10).lastInsertRowid;
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon,
    denda, kode_unik, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('INV/CMS/000001', pelId, layId, now.slice(0, 7), 150000, 0, 0, 0, 0, 0, 150000, 0, 'belum', now, now);
  const inv = await pub.req('/invoice/INV%2FCMS%2F000001');
  ok(inv.status === 200, 'invoice publik bisa dibuka', inv.status);
  ok(teks(inv.text).includes('INVOICE'), 'judul invoice bawaan tampil');

  await c.post('/admin/situs/cms/simpan', {
    _csrf: tok, kode: 'invoice',
    invoice__judul: 'TAGIHAN INTERNET', invoice__catatan: 'Bukti transfer dikirim ke WhatsApp 0812-0000.'
  });
  const inv2 = await pub.req('/invoice/INV%2FCMS%2F000001');
  ok(teks(inv2.text).includes('TAGIHAN INTERNET'), 'judul invoice versi admin tampil');
  ok(teks(inv2.text).includes('Bukti transfer dikirim ke WhatsApp 0812-0000.'), 'catatan invoice tampil');
  const dbCatatan = (db.prepare("SELECT value FROM settings WHERE key='cms.invoice.catatan'").get() || {}).value;
  ok(dbCatatan === 'Bukti transfer dikirim ke WhatsApp 0812-0000.', 'catatan tersimpan di settings');

  /* =================================================== 6) Reset ke bawaan */
  console.log('\n[6] Reset ke bawaan');
  let rst = await c.post('/admin/situs/cms/reset', { _csrf: tok, kode: 'cek' });
  ok(rst.status === 302, 'reset halaman cek → redirect', rst.status);
  const vReset = (db.prepare("SELECT value FROM settings WHERE key='cms.cek.judul'").get() || {}).value;
  ok(!vReset, 'nilai CMS dikosongkan setelah reset', String(vReset));
  p = await pub.req('/cek');
  ok(teks(p.text).includes('Cek Tagihan & Status Layanan'), 'teks bawaan kembali tampil di /cek');
  ok(!/class="cms-hero"/.test(p.text), 'gambar header hilang setelah reset');
  ok(teks(p.text).includes('Masukkan kode layanan atau nomor pelanggan'),
    'keterangan kembali ke bawaan (tidak kosong)');

  /* ============================================================ 7) Izin */
  console.log('\n[7] Izin & keamanan');
  const anon = client();
  const tanpa = await anon.req('/admin/situs/cms');
  ok(tanpa.status === 302 && /login/.test(loc(tanpa)), 'tanpa login → dialihkan ke /login', `${tanpa.status} ${loc(tanpa)}`);

  /* user dengan role yang tidak punya setting.website */
  const nowIso = new Date().toISOString();
  db.prepare(`INSERT INTO users (username, nama, role, pass_hash, aktif, created_at)
    VALUES (?,?,?,?,1,?)`).run('cms.uji.teknisi', 'Uji CMS Teknisi', 'teknisi',
    db.prepare('SELECT pass_hash FROM users WHERE username = ?').get('admin').pass_hash, nowIso);
  const t = client();
  const l0 = await t.req('/login');
  await t.post('/login', { _csrf: t.csrf(l0.text), username: 'cms.uji.teknisi', password: 'admin123' });
  const terlarang = await t.req('/admin/situs/cms');
  ok(terlarang.status === 403, 'role tanpa izin setting.website → 403', terlarang.status);
  const terlarang2 = await t.post('/admin/situs/cms/simpan', { _csrf: t.csrf(terlarang.text) || 'x', kode: 'cek', cek__judul: 'dibajak' });
  ok(terlarang2.status === 403, 'menyimpan tanpa izin → 403', terlarang2.status);

  /* CSRF */
  const noCsrf = await c.post('/admin/situs/cms/simpan', { kode: 'cek', cek__judul: 'tanpa token' });
  ok(noCsrf.status === 403 || noCsrf.status === 400, 'simpan tanpa token CSRF ditolak', noCsrf.status);

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log(errors.join('\n')); process.exit(1); }
};

run().catch((e) => { console.error(e); process.exit(1); });

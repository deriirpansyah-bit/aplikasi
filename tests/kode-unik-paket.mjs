// Uji **penomoran kode unik dipisah per paket** (permintaan pemilik aplikasi):
//   “Nomor Kode Unik terisi otomatis melanjutkan nomor terakhir (terakhir 318)
//    → berikutnya 319, dipisahkan sesuai paket. Isi 0 = tetap dilanjutkan otomatis.”
//
// Yang diuji:
//  1) API /admin/api/kode-unik?paket_id=… → nomor berikutnya PER PAKET
//     (paket 318 → 319, paket lain meneruskan angkanya sendiri, paket baru → 1).
//  2) Form Pelanggan Baru: field #f-kode_unik_manual terisi nomor paket terpilih
//     + petunjuk “melanjutkan nomor terakhir paket” & atribut data-kode-unik-auto.
//  3) POST pelanggan baru dengan kode_unik_manual = 0 → TETAP otomatis
//     (melanjutkan paket itu, bukan acak), dan nomor berikutnya ikut naik.
//  4) Nomor yang sama boleh dipakai di paket BERBEDA, tetapi DITOLAK pada paket
//     yang sama (pesannya menyebut paket & nomor berikutnya).
//  5) Nomor 1000 ditolak (kode unik 3 digit).
//  6) Edit layanan: simpan dengan nomor 0 → melanjutkan paket layanan itu;
//     menyimpan ulang nomor yang sama tidak dianggap bentrok dengan dirinya.
//  7) Form Edit Layanan: petunjuk & datalist memakai nomor paket layanan itu.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:8511';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

const run = async () => {
  if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi (DB uji terpisah, jangan DB live).'); process.exit(1); }
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();

  console.log('\n== 0) Login admin ==');
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));

  console.log('\n== 1) Siapkan layanan lama dengan nomor berbeda tiap paket ==');
  const paket = db.prepare('SELECT id, nama FROM paket ORDER BY id LIMIT 5').all();
  ok(paket.length >= 4, 'master paket tersedia', String(paket.length));
  const P1 = paket[0]; const P2 = paket[1]; const P3 = paket[2]; const P4 = paket[3];
  const now = new Date().toISOString();
  const pel = db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, aktif, tanggal_daftar, created_at)
    VALUES ('KU-001','Pelanggan Kode Unik','081300000111','Jl Uji Kode Unik',1,'2026-01-01',?)`).run(now).lastInsertRowid;
  let i = 0;
  const insLayanan = (paketId, kodeUnik, kode) => db.prepare(`INSERT INTO layanan
    (kode, pelanggan_id, paket_id, status, tarif, tanggal_aktif, jatuh_tempo, kode_unik, kode_unik_aktif, kode_unik_manual)
    VALUES (?,?,?, 'aktif', 150000, '2026-01-01', 10, ?, 1, ?)`)
    .run(kode || ('ku' + String(++i).padStart(5, '0')), pel, paketId, kodeUnik, kodeUnik).lastInsertRowid;
  // Paket 1: 1, 2, 318 (nomor terakhir 318 → berikutnya 319)
  insLayanan(P1.id, 1); insLayanan(P1.id, 2); insLayanan(P1.id, 318);
  // Paket 2: 1, 2, 307
  insLayanan(P2.id, 1); insLayanan(P2.id, 2); insLayanan(P2.id, 307);
  // Paket 4: 16 ; Paket 3 kosong ; layanan tanpa paket: 5
  insLayanan(P4.id, 16);
  insLayanan(null, 5);
  ok(true, `data uji: ${P1.nama}=1,2,318 · ${P2.nama}=1,2,307 · ${P4.nama}=16 · tanpa paket=5`);

  console.log('\n== 2) API kode unik: nomor berikutnya per paket ==');
  const api = async (paketId) => JSON.parse((await c.req(`/admin/api/kode-unik${paketId ? `?paket_id=${paketId}` : ''}`)).text);
  let js = await api(P1.id);
  ok(js.ok && js.kode === 319, `${P1.nama}: terakhir 318 → berikutnya 319`, JSON.stringify(js));
  ok(js.terakhir === 318 && js.terpakai === 3, `${P1.nama}: terakhir & jumlah terpakai benar`, `${js.terakhir}/${js.terpakai}`);
  js = await api(P2.id);
  ok(js.kode === 308 && js.terakhir === 307, `${P2.nama}: berjalan sendiri (307 → 308)`, JSON.stringify(js));
  js = await api(P3.id);
  ok(js.kode === 1 && js.terakhir === 0, `${P3.nama}: paket belum punya nomor → mulai 1`, JSON.stringify(js));
  js = await api(P4.id);
  ok(js.kode === 17, `${P4.nama}: 16 → 17`, JSON.stringify(js));
  js = await api('');
  ok(js.kode === 6 && js.terakhir === 5, 'layanan tanpa paket dipisah sendiri (5 → 6)', JSON.stringify(js));

  console.log('\n== 3) Form pelanggan baru: nomor mengikuti paket ==');
  r = await c.req('/admin/pelanggan/baru');
  let html = r.text;
  tok = c.csrf(html);
  ok(r.status === 200, 'form pelanggan baru terbuka');
  const inputKode = (h) => (/<input[^>]*id="f-kode_unik_manual"[^>]*>/.exec(h) || [''])[0];
  let inp = inputKode(html);
  ok(/data-kode-unik-auto=""/.test(inp) && /value=""/.test(inp),
    'paket belum dipilih → nomor KOSONG (tidak menebak nomor paket lain)', inp);
  ok(/placeholder="otomatis mengikuti paket"/.test(inp), 'placeholder menjelaskan nomor mengikuti paket');
  ok(/melanjutkan nomor terakhir paket yang dipilih/i.test(teks(html)), 'petunjuk menyebut penomoran per paket');
  ok(/Isi 0 = tetap dilanjutkan otomatis/i.test(teks(html)), 'petunjuk: isi 0 = otomatis');
  ok(/data-kode-unik-berikut/.test(html), 'elemen “nomor berikutnya” bisa diperbarui JS');

  /* Bila paket sudah dipilih (mis. tautan ?paket=1) nomor langsung terisi. */
  r = await c.req(`/admin/pelanggan/baru?paket=${P1.id}`);
  inp = inputKode(r.text);
  ok(/value="319"/.test(inp) || /value="320"/.test(inp),
    'form dengan paket terpilih langsung menampilkan nomor paket itu', inp);
  r = await c.req(`/admin/pelanggan/baru?paket=${P3.id}`);
  inp = inputKode(r.text);
  ok(/value="1"/.test(inp), 'paket baru (belum punya nomor) → 1', inp);

  console.log('\n== 4) POST pelanggan baru: isi 0 = tetap dilanjutkan otomatis ==');
  const tokForm = async () => c.csrf((await c.req('/admin/pelanggan/baru')).text);
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Kode Paket 15', telepon: '081300000112', alamat: 'Jl A', tanggal_daftar: '2026-11-20',
    aktif: '1', paket_id: String(P1.id), jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: '0', mt_action: 'baru'
  });
  ok(r.status === 302, 'pelanggan paket 1 (isi 0) tersimpan', r.loc.slice(0, 120));
  let l = db.prepare(`SELECT kode_unik FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id
    WHERE p.nama='Kode Paket 15' AND l.paket_id=?`).get(P1.id);
  ok(l && Number(l.kode_unik) === 319, 'kode unik otomatis = 319 (melanjutkan paket)', l && String(l.kode_unik));
  js = await api(P1.id);
  ok(js.kode === 320, 'API berikutnya ikut naik ke 320', String(js.kode));

  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Kode Paket 25', telepon: '081300000113', alamat: 'Jl B', tanggal_daftar: '2026-11-20',
    aktif: '1', paket_id: String(P2.id), jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: '0', mt_action: 'baru'
  });
  l = db.prepare(`SELECT kode_unik FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id
    WHERE p.nama='Kode Paket 25' AND l.paket_id=?`).get(P2.id);
  ok(r.status === 302 && l && Number(l.kode_unik) === 308, 'paket 2 melanjutkan nomornya sendiri (308)', l && String(l.kode_unik));

  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Kode Paket 35', telepon: '081300000114', alamat: 'Jl C', tanggal_daftar: '2026-11-20',
    aktif: '1', paket_id: String(P3.id), jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: '0', mt_action: 'baru'
  });
  l = db.prepare(`SELECT kode_unik FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id
    WHERE p.nama='Kode Paket 35' AND l.paket_id=?`).get(P3.id);
  ok(r.status === 302 && l && Number(l.kode_unik) === 1, 'paket baru tanpa riwayat → mulai dari 1', l && String(l.kode_unik));

  console.log('\n== 5) Nomor sama boleh di paket berbeda, ditolak di paket yang sama ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Bentrok Paket 15', telepon: '081300000115', alamat: 'Jl D', tanggal_daftar: '2026-11-20',
    aktif: '1', paket_id: String(P1.id), jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: '318', mt_action: 'baru'
  });
  const pesanBentrok = teks(r.text);
  ok(/sudah dipakai layanan lain/.test(pesanBentrok), 'nomor 318 ditolak pada paket yang sama', pesanBentrok.slice(0, 200));
  ok(pesanBentrok.includes(P1.nama), 'pesan menyebut nama paket', pesanBentrok.slice(0, 220));
  ok(/nomor berikutnya \(320\)/.test(pesanBentrok) || /\(320\)/.test(pesanBentrok), 'pesan menyebut nomor berikutnya paket itu (320)', pesanBentrok.slice(0, 220));

  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Paket 25 Pakai 318', telepon: '081300000116', alamat: 'Jl E', tanggal_daftar: '2026-11-20',
    aktif: '1', paket_id: String(P2.id), jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: '318', mt_action: 'baru'
  });
  l = db.prepare(`SELECT kode_unik FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id
    WHERE p.nama='Paket 25 Pakai 318' AND l.paket_id=?`).get(P2.id);
  ok(r.status === 302 && l && Number(l.kode_unik) === 318,
    'nomor 318 DITERIMA di paket lain (penomoran memang dipisah)', l && String(l.kode_unik));
  ok(db.prepare('SELECT COUNT(*) c FROM layanan WHERE kode_unik=318').get().c >= 2, 'nomor 318 kini ada di dua paket');

  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Kode Kebesaran', telepon: '081300000117', alamat: 'Jl F', tanggal_daftar: '2026-11-20',
    aktif: '1', paket_id: String(P1.id), jatuh_tempo: '10', kode_unik_aktif: '1', kode_unik_manual: '1000', mt_action: 'baru'
  });
  ok(/melebihi 999/i.test(teks(r.text)), 'nomor 1000 ditolak (kode unik 3 digit)');

  console.log('\n== 6) Edit layanan: nomor 0 melanjutkan paket layanan itu ==');
  const lay1 = db.prepare(`SELECT l.* FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id
    WHERE p.nama='Kode Paket 15' AND l.paket_id=?`).get(P1.id);
  ok(!!lay1, 'layanan uji edit ditemukan');
  r = await c.req(`/admin/layanan/${lay1.id}/edit`);
  ok(r.status === 200, 'form edit layanan terbuka', String(r.status));
  html = r.text;
  tok = c.csrf(html);
  ok(/melanjutkan nomor terakhir paket yang dipilih/i.test(teks(html)), 'petunjuk edit layanan menyebut per paket');
  ok(/Isi 0 = tetap dilanjutkan otomatis/i.test(teks(html)), 'petunjuk edit layanan: isi 0 = otomatis');
  const dl = (/<datalist id="dl-kode-unik">([\s\S]*?)<\/datalist>/.exec(html) || ['', ''])[1];
  ok(/<option value="318">/.test(dl), 'datalist memakai nomor paket layanan itu (318)', dl.slice(0, 120));
  js = await api(P1.id);
  ok(js.kode === 320, 'nomor berikutnya paket 1 = 320 sebelum disimpan', String(js.kode));

  // Simpan dengan nomor 0 → otomatis melanjutkan paket (320), bukan acak.
  r = await c.post(`/admin/layanan/${lay1.id}`, {
    _csrf: tok, pelanggan_id: String(pel), paket_id: String(P1.id), tarif: '150000',
    kode_unik_aktif: '1', kode_unik_manual: '0', billing_form: '1'
  });
  const sesudah = db.prepare('SELECT kode_unik FROM layanan WHERE id=?').get(lay1.id);
  ok(r.status === 302 || r.status === 200, 'simpan edit layanan dijawab', String(r.status));
  ok(Number(sesudah.kode_unik) === 320, 'nomor 0 → otomatis 320 (melanjutkan paket)', String(sesudah.kode_unik));

  // Menyimpan ulang nomor yang sama tidak dianggap bentrok dengan dirinya sendiri.
  r = await c.req(`/admin/layanan/${lay1.id}/edit`);
  tok = c.csrf(r.text);
  const simpanSendiri = await c.post(`/admin/layanan/${lay1.id}`, {
    _csrf: tok, pelanggan_id: String(pel), paket_id: String(P1.id), tarif: '150000',
    kode_unik_aktif: '1', kode_unik_manual: '320', billing_form: '1'
  });
  const tetap = db.prepare('SELECT kode_unik FROM layanan WHERE id=?').get(lay1.id);
  ok(Number(tetap.kode_unik) === 320, 'menyimpan nomor sendiri tidak bentrok', `${simpanSendiri.status}/${tetap.kode_unik}`);

  console.log('\n== 7) Nomor unik yang dipakai invoice & total tetap konsisten ==');
  const periode = '2026-11';
  const B = require('../src/lib/billing');
  const baris1 = db.prepare('SELECT * FROM layanan WHERE id=?').get(lay1.id);
  const t1 = B.buatTagihan(baris1, periode, {});
  const lay25 = db.prepare(`SELECT l.* FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id
    WHERE p.nama='Paket 25 Pakai 318' AND l.paket_id=?`).get(P2.id);
  const t2 = B.buatTagihan(lay25, periode, {});
  ok(t1 && t1.ok !== false && t2 && t2.ok !== false, 'dua tagihan dibuat dari dua paket', JSON.stringify([t1 && t1.ok, t2 && t2.ok]));
  const row1 = db.prepare("SELECT kode_unik FROM tagihan WHERE layanan_id=? AND periode=?").get(lay1.id, periode);
  const row2 = db.prepare("SELECT kode_unik FROM tagihan WHERE layanan_id=? AND periode=?").get(lay25.id, periode);
  ok(Number(row1.kode_unik) === 320, 'invoice paket 1 memakai kode unik 320', String(row1.kode_unik));
  ok(Number(row2.kode_unik) === 318, 'invoice paket 2 memakai kode unik 318', String(row2.kode_unik));

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
};

run().catch((e) => { console.error(e); process.exit(1); });

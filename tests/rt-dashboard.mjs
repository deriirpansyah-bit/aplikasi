// Uji **dashboard real-time lewat WebSocket**:
//
//   1. Upgrade tanpa sesi / sesi palsu → **401** (angka kas & pelanggan tidak
//      boleh bocor ke pengunjung tanpa login).
//   2. Setelah login: menyambung ke `/ws`, menerima `halo` + `stat` pertama
//      berisi angka yang SAMA dengan dashboard yang dirender server.
//   3. Angka berubah di DB → pesan `stat` berikutnya berisi angka baru
//      (**tanpa refresh halaman**), baik lewat tick berkala maupun lewat
//      dorongan setelah request POST sukses.
//   4. Izin dicabut / sesi dihapus → tidak boleh menyambung lagi.
//   5. Cadangan `GET /admin/api/dashboard-live` mengembalikan bentuk data yang
//      sama dan ditolak (302) tanpa login.
//
// Catatan: jalankan server uji dengan
//   RT_INTERVAL_MS=60000   → supaya angka pada uji [3] hanya bisa datang dari
//                            dorongan setelah POST (bukan tick berkala), dan
//   RT_REVALIDATE_MS=1000  → supaya uji [4] (sesi dicabut → socket diputus)
//                            tidak perlu menunggu 60 detik.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7900';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');
const WebSocket = require('ws');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/** Klien HTTP kecil dengan cookie jar (login panel). */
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
  return { req, post, csrf, jar, ck };
}

/** Sambung WebSocket dan kumpulkan pesan (dengan batas waktu). */
function sambungWs(cookie, path = '/ws') {
  const url = BASE.replace(/^http/, 'ws') + path;
  const ws = new WebSocket(url, cookie ? { headers: { Cookie: cookie } } : {});
  const pesan = [];
  const acara = { terbuka: false, ditolak: 0, galat: '' };
  ws.on('open', () => { acara.terbuka = true; });
  ws.on('message', (raw) => {
    try { pesan.push(JSON.parse(String(raw))); } catch (e) { /* abaikan */ }
  });
  ws.on('unexpected-response', (req, res) => { acara.ditolak = res.statusCode; });
  ws.on('error', (e) => { acara.galat = String(e.message || e); });
  return { ws, pesan, acara };
}

const tunggu = (ms) => new Promise(r => setTimeout(r, ms));

/** Tunggu sampai ada pesan `stat` yang memenuhi syarat (maks waktu). */
async function tungguStat(klien, syarat, maks = 8000) {
  const mulai = Date.now();
  let terlihat = 0;
  while (Date.now() - mulai < maks) {
    const daftar = klien.pesan.filter(p => p.tipe === 'stat');
    terlihat = daftar.length;
    for (const p of daftar) if (!syarat || syarat(p.data)) return p;
    await tunggu(120);
  }
  return null;
}

const run = async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();
  const juru = [];

  /* ============================================ 1) Tolak tanpa sesi */
  console.log('\n[1] Keamanan koneksi');
  const tanpa = sambungWs('');
  await tunggu(900);
  ok(tanpa.acara.ditolak === 401, 'tanpa cookie → HTTP 401', String(tanpa.acara.ditolak));
  ok(!tanpa.acara.terbuka, 'tanpa cookie → socket tidak terbuka');

  const palsu = sambungWs('bc_sid=token-palsu-123');
  await tunggu(900);
  ok(palsu.acara.ditolak === 401, 'cookie sesi palsu → 401', String(palsu.acara.ditolak));
  juru.push(tanpa, palsu);

  /* ============================================ 2) Login & sambung */
  console.log('\n[2] Setelah login: halo + angka pertama');
  const r0 = await f0(c);
  ok(r0 === 200, 'login admin berhasil', String(r0));

  const s = sambungWs(c.ck());
  const stat1 = await tungguStat(s);
  await tunggu(200);
  juru.push(s);
  ok(s.acara.terbuka, 'socket terbuka dengan sesi admin');
  ok(!!s.pesan.find(p => p.tipe === 'halo'), 'menerima pesan “halo” (interval & jam)');
  ok(!!stat1, 'menerima pesan “stat” berisi angka dashboard');
  if (stat1) {
    ok(typeof stat1.data['kpi.pelanggan'] === 'number', 'angka kpi.pelanggan berupa angka');
    ok(typeof stat1.jam === 'string' && stat1.jam.length > 4, 'menyertakan jam zona aplikasi', stat1.jam);
  }

  /* Angka klaim WS harus sama dengan angka yang dirender server. */
  const dash = await c.req('/admin');
  ok(dash.status === 200, 'dashboard 200');
  const angkaHtml = (html, kunci) => {
    const re = new RegExp(`data-live="${kunci}"[^>]*>([\\d.]+)<`);
    const m = re.exec(html);
    return m ? Number(String(m[1]).replace(/\./g, '')) : null;
  };
  for (const kunci of ['kpi.pelanggan', 'kpi.layanan', 'kpi.isolir', 'bayar.lunas', 'tiket.gangguan.baru']) {
    const di = angkaHtml(dash.text, kunci);
    const ws = stat1 ? stat1.data[kunci] : null;
    ok(di !== null && di === ws, `angka "${kunci}" sama antara HTML & WebSocket`, `html=${di} ws=${ws}`);
  }

  /* ============================================ 3) Angka berubah → push */
  console.log('\n[3] Data berubah → angka terkirim otomatis');
  const sebelum = db.prepare('SELECT COUNT(*) AS c FROM pelanggan').get().c;
  const nowIso = new Date().toISOString();
  db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,?,1,?)`).run(`rt-uji-${Date.now()}`, 'Pelanggan Real-time', '089900001111', 'Jl. Uji RT', nowIso.slice(0, 10), nowIso);

  /* Dorongan dipicu request POST sukses (bukan tick: interval uji 60 detik). */
  const tok = c.csrf(dash.text);
  const posting = await c.post('/admin/sinkronkan', { _csrf: tok, lingkup: 'tiket', kembali: '/admin' });
  ok(posting.status === 302 || posting.status === 200, 'POST panel sukses (memicu dorongan)', String(posting.status));

  const stat2 = await tungguStat(s, d => d['kpi.pelanggan'] === sebelum + 1, 6000);
  ok(!!stat2, 'pesan “stat” baru berisi jumlah pelanggan +1 (tanpa refresh)',
    stat2 ? `pelanggan=${stat2.data['kpi.pelanggan']} (sebelum ${sebelum})` : 'tidak menerima stat baru');

  /* Angka lain ikut segar: baru bulan ini bertambah juga. */
  if (stat2 && stat1) {
    ok(stat2.data['kpi.baruBulanIni'] === stat1.data['kpi.baruBulanIni'] + 1,
      'kpi.baruBulanIni ikut bertambah', `${stat1.data['kpi.baruBulanIni']} → ${stat2.data['kpi.baruBulanIni']}`);
  }

  /* Hanya menghitung sekali untuk semua klien (bukan per-socket). */
  const s2 = sambungWs(c.ck());
  const stat3 = await tungguStat(s2);
  juru.push(s2);
  ok(!!stat3 && stat3.data['kpi.pelanggan'] === sebelum + 1, 'klien kedua langsung menerima angka terbaru',
    stat3 ? String(stat3.data['kpi.pelanggan']) : 'tidak ada');

  /* ============================================ 4) Cabut sesi */
  console.log('\n[4] Sesi dihapus → socket diputus, sambungan baru ditolak');
  /* Klien yang SUDAH tersambung harus berhenti menerima angka setelah sesinya
     dihapus (verifikasi ulang berkala RT_REVALIDATE_MS). */
  const sid = c.jar.get('bc_sid');
  const sLama = sambungWs(c.ck());
  await tungguStat(sLama);
  juru.push(sLama);
  ok(!!sLama.pesan.find(p => p.tipe === 'stat'), 'socket baru menerima angka sebelum sesi dihapus');

  let ditutup = 0;
  sLama.ws.on('close', (kode) => { ditutup = kode || 1000; });
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
  /* Tunggu pemutusan: dipicu siaran berikutnya. Siaran di sini dipancing lewat
     POST apa pun yang dijawab < 400 (POST /login dengan kredensial kosong
     dijawab 302) sehingga tidak perlu menunggu tick berkala 60 detik. */
  for (let i = 0; i < 60 && sLama.ws.readyState === 1; i++) {
    if (i % 4 === 0) {
      try {
        await fetch(BASE + '/login', {
          method: 'POST', redirect: 'manual',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'username=&password='
        });
      } catch (e) { /* ignore */ }
    }
    await tunggu(150);
  }
  ok(sLama.ws.readyState !== 1 || ditutup === 4001, 'socket lama diputus setelah sesi dihapus',
    `readyState=${sLama.ws.readyState} kode=${ditutup}`);

  const setelah = sambungWs(c.ck());
  await tunggu(900);
  juru.push(setelah);
  ok(setelah.acara.ditolak === 401, 'sesi dihapus → upgrade baru ditolak 401', String(setelah.acara.ditolak));

  /* ============================================ 5) Cadangan polling */
  console.log('\n[5] Cadangan HTTP (polling)');
  const anon = client();
  const anonRes = await anon.req('/admin/api/dashboard-live');
  ok(anonRes.status === 302, 'tanpa login → dialihkan (tidak membocorkan angka)', String(anonRes.status));

  const c2 = client();
  await f0(c2);
  const json = await c2.req('/admin/api/dashboard-live');
  ok(json.status === 200, 'GET /admin/api/dashboard-live → 200', String(json.status));
  let isi = null;
  try { isi = JSON.parse(json.text); } catch (e) { isi = null; }
  ok(!!isi && isi.tipe === 'stat', 'bentuknya sama dengan pesan socket (tipe “stat”)');
  ok(!!isi && typeof isi.data['kpi.pelanggan'] === 'number', 'berisi angka dashboard');
  ok(!!isi && isi.data['kpi.pelanggan'] === sebelum + 1, 'angkanya sama dengan data terbaru',
    isi ? String(isi.data['kpi.pelanggan']) : '-');

  /* Bersihkan data uji. */
  db.prepare('DELETE FROM pelanggan WHERE nama = ?').run('Pelanggan Real-time');
  db.close();

  for (const k of juru) { try { k.ws.close(); } catch (e) { /* ignore */ } }

  console.log(`\n${fail ? '✗' : '✓'} ${pass} lulus, ${fail} gagal`);
  if (fail) { console.log(errors.join('\n')); process.exit(1); }
};

/** Login admin, kembalikan status HTTP. */
async function f0(c) {
  const r = await c.req('/login');
  if (r.status !== 200) return r.status;
  const r2 = await c.post('/login', {
    _csrf: c.csrf(r.text), username: 'admin', password: 'admin123'
  });
  return r2.status === 302 && !/err=/.test(r2.loc) ? 200 : r2.status;
}

run().catch((e) => { console.error(e); process.exit(1); });

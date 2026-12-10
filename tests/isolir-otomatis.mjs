// Uji isolir otomatis penuh (permintaan pemilik aplikasi):
//   1) hanya layanan dengan Auto Isolir = Ya yang diproses,
//   2) eksekusi baru terjadi setelah TANGGAL ISOLIR (jatuh tempo + maks hari) terlewati,
//   3) saat dieksekusi: status layanan = isolir + status pelanggan = Isolir,
//   4) aksi `change-profile` → profil PPP secret di router benar-benar diganti ke EXPIRED
//      (dan kata sandi pelanggan TIDAK ikut terhapus),
//   5) aksi `disable-pppoe` → SELURUH secret PPPoE milik pelanggan dinonaktifkan
//      (bukan hanya layanan yang menunggak), secret pelanggan lain tidak tersentuh,
//   6) sesi PPPoE aktif diputus agar isolir berlaku seketika,
//   7) bayar lunas → profil kembali ke profil paket + secret diaktifkan lagi,
//   8) profil EXPIRED tidak ada di router → secret dinonaktifkan & pesannya jujur.
//
// Butuh DB bersih + router RouterOS API tiruan (protokol asli via routeros-api.js):
//   BC_DATA_DIR=…/.tiso TEST_BASE=http://127.0.0.1:6850 node tests/isolir-otomatis.mjs
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6850';
const DATA_DIR = process.env.BC_DATA_DIR;
const ROUTER_PORT = Number(process.env.FAKE_ROUTER_PORT || 22951);
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const Database = require('better-sqlite3');
const rosApi = require('../src/integrations/routeros-api.js');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------ RouterOS API tiruan --- */
const ROUTER = {
  calls: [],
  profiles: ['default', 'EXPIRED', '10 M', '20 M'],
  secrets: [
    { id: '*1', name: 'exp01', password: 'rahasia01', service: 'pppoe', profile: '10 M', disabled: 'false' },
    { id: '*2', name: 'exp02', password: 'rahasia02', service: 'pppoe', profile: '10 M', disabled: 'false' },
    { id: '*3', name: 'exp03', password: 'rahasia03', service: 'pppoe', profile: '10 M', disabled: 'false' },
    { id: '*4', name: 'dwi01', password: 'rahasia04', service: 'pppoe', profile: '10 M', disabled: 'false' },
    { id: '*5', name: 'dwi02', password: 'rahasia05', service: 'pppoe', profile: '20 M', disabled: 'false' },
    { id: '*6', name: 'lain01', password: 'rahasia06', service: 'pppoe', profile: '10 M', disabled: 'false' },
    { id: '*7', name: 'tanpaprofil', password: 'rahasia07', service: 'pppoe', profile: '10 M', disabled: 'false' },
    { id: '*8', name: 'gita01', password: 'rahasia08', service: 'pppoe', profile: '10 M', disabled: 'false' },
    { id: '*9', name: 'hadi01', password: 'rahasia09', service: 'pppoe', profile: '10 M', disabled: 'false' }
  ],
  // sesi PPPoE aktif: user → apakah sedang terhubung
  aktif: { exp01: true, dwi01: true, dwi02: true },
  sesiDiputus: []
};
const secret = (nama) => ROUTER.secrets.find(s => s.name === nama);
/** RouterOS menulis disabled=yes/no; data awal uji memakai 'true'/'false'. */
const nonaktif = (nama) => ['yes', 'true'].includes(String((secret(nama) || {}).disabled));
const calls = (cmd) => ROUTER.calls.filter(c => c.cmd === cmd);

function mulaiRouter(port) {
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
        const a = attrsOf(words);
        ROUTER.calls.push({ cmd, attrs: a });
        if (cmd === '/login') { send(['!done']); continue; }
        if (cmd === '/system/resource/print') {
          send(['!re', '=version=7.16.2 (stable)', '=uptime=1d', '=board-name=RB-UJI', '=cpu-load=3']);
          send(['!done']); continue;
        }
        if (cmd === '/system/identity/print') { send(['!re', '=name=RB-ISOLIR']); send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') {
          for (const s of ROUTER.secrets) {
            send(['!re', `=.id=${s.id}`, `=name=${s.name}`, `=password=${s.password}`,
              `=service=${s.service}`, `=profile=${s.profile}`, `=disabled=${s.disabled}`]);
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/set') {
          const found = ROUTER.secrets.find(s => s.id === a['.id']);
          if (!found) { send(['!trap', '=message=no such item']); send(['!done']); continue; }
          // Hanya terapkan kunci yang benar-benar dikirim (jangan hapus kata sandi).
          for (const [k, v] of Object.entries(a)) {
            if (k === '.id') continue;
            found[k] = v;
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') {
          for (const name of ROUTER.profiles) send(['!re', `=name=${name}`]);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/active/print') {
          for (const [name, on] of Object.entries(ROUTER.aktif)) {
            if (on) send(['!re', `=.id=*a${name}`, `=name=${name}`, '=address=100.64.0.2', '=uptime=1h']);
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/active/remove') {
          const sesi = ROUTER.secrets.find(s => '*a' + s.name === a['.id']);
          ROUTER.sesiDiputus.push(sesi ? sesi.name : a['.id']);
          if (sesi) ROUTER.aktif[sesi.name] = false;
          send(['!done']); continue;
        }
        send(['!trap', `=message=no such command: ${cmd}`]);
        send(['!done']);
      }
    });
    socket.on('error', () => {});
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r({ server, close: () => new Promise(x => server.close(x)) })));
}

/* ---------------------------------------------------------------- client */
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
const hariLalu = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };

const run = async () => {
  const router = await mulaiRouter(ROUTER_PORT);
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);

  /* ------------------------------------------------------------- router */
  r = await c.req('/admin/mikrotik/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/mikrotik', {
    _csrf: tok, nama: 'RB-ISOLIR', host: '127.0.0.1', port: String(ROUTER_PORT), api_port: '443',
    username: 'admin', password: 'x', mode: 'api', aktif: '1', integrasi: 'router'
  });
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const routerId = db.prepare("SELECT id FROM mikrotik WHERE nama='RB-ISOLIR'").get().id;
  ok(!!routerId, 'router tiruan terdaftar', String(routerId));

  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  db.prepare("UPDATE paket SET profil_router = '10 M' WHERE id = ?").run(paket.id);
  db.prepare("UPDATE paket SET profil_router = '20 M' WHERE id = ?").run(db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1 OFFSET 1').get().id);

  /* --------------------------------------------------- helper pembuatan */
  const buatPelanggan = async (nama, opsi = {}) => {
    const hal = await c.req('/admin/pelanggan/baru');
    const t = c.csrf(hal.text);
    const res = await c.post('/admin/pelanggan', {
      _csrf: t, nama, telepon: '0812000000' + Math.floor(Math.random() * 90 + 10),
      alamat: 'Jl. Uji Isolir', paket_id: String(opsi.paketId || paket.id),
      tarif: '250000', jatuh_tempo: '10', aktif: '1',
      tanggal_daftar: hariLalu(90), auto_isolir: opsi.auto === false ? '0' : '1',
      maks_hari_isolir: String(opsi.maks || 0), aksi_isolir: opsi.aksi || 'change-profile',
      kode_unik_aktif: '0', kirim_tagihan: '0'
    });
    const id = Number((/\/pelanggan\/(\d+)/.exec(loc(res)) || [])[1]);
    const layanan = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(id);
    db.prepare('UPDATE layanan SET mikrotik_id = ?, pppoe_user = ?, pppoe_pass = ?, profile_router = ?, status = ? WHERE id = ?')
      .run(routerId, opsi.user, 'pass-' + opsi.user, opsi.profil || '10 M', 'aktif', layanan.id);
    return { pelangganId: id, layananId: layanan.id, kode: layanan.kode };
  };
  const buatTagihan = (pelangganId, layananId, jatuhTempo, periode) => db.prepare(`INSERT INTO tagihan
    (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon, denda, total, dibayar,
     jatuh_tempo, status, created_at, catatan)
    VALUES (?,?,?,?,?,0,0,0,0,?,0,?, 'belum', ?, 'tagihan uji isolir')`).run(
    'INV/ISO/' + Math.random().toString(36).slice(2), pelangganId, layananId, periode, 250000, 250000,
    jatuhTempo, new Date().toISOString()).lastInsertRowid;

  /* ============================== setup pelanggan ============================== */
  // A: auto isolir Ya, maks 0, jatuh tempo 3 hari lalu → SIAP (aksi change-profile)
  const A = await buatPelanggan('Andi Isolir', { user: 'exp01', maks: 0, aksi: 'change-profile' });
  buatTagihan(A.pelangganId, A.layananId, hariLalu(3), '2020-01');
  // B: auto isolir Ya, maks 5, jatuh tempo 1 hari lalu → BELUM (tanggal isolir belum lewat)
  const B = await buatPelanggan('Budi Belum', { user: 'exp02', maks: 5, aksi: 'change-profile' });
  buatTagihan(B.pelangganId, B.layananId, hariLalu(1), '2020-01');
  // C: auto isolir TIDAK, jatuh tempo 10 hari lalu → TIDAK PERNAH diproses
  const C = await buatPelanggan('Cici Nonaktif', { user: 'exp03', auto: false, maks: 0 });
  buatTagihan(C.pelangganId, C.layananId, hariLalu(10), '2020-01');
  // D: pelanggan dengan 2 layanan, aksi disable-pppoe → kedua secret dinonaktifkan
  const D1 = await buatPelanggan('Dwi Dua Layanan', { user: 'dwi01', maks: 0, aksi: 'disable-pppoe' });
  buatTagihan(D1.pelangganId, D1.layananId, hariLalu(4), '2020-01');
  // layanan kedua pelanggan yang sama (tidak menunggak)
  const paket2 = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1 OFFSET 1').get();
  db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, alamat, tarif, tanggal_aktif, jatuh_tempo, status,
      pppoe_user, pppoe_pass, mikrotik_id, profile_router, auto_isolir, maks_hari_isolir, aksi_isolir)
    VALUES (?,?,?,?,?,?,?, 'aktif', ?,?,?,?,1,0,'change-profile')`).run(
    'dwi-layanan2', D1.pelangganId, paket2.id, 'Jl. Uji Isolir', 300000, hariLalu(90), 10,
    'dwi02', 'pass-dwi02', routerId, '20 M');
  const D2 = db.prepare("SELECT * FROM layanan WHERE kode='dwi-layanan2'").get();
  buatTagihan(D1.pelangganId, D2.id, hariLalu(2), '2019-12');
  db.prepare("UPDATE tagihan SET status='lunas', dibayar=total WHERE layanan_id = ?").run(D2.id); // layanan 2 lunas
  // E: pelanggan lain (tidak ada tagihan) → secret tidak boleh ikut dinonaktifkan
  const E = await buatPelanggan('Eka Aman', { user: 'lain01', maks: 0 });
  db.prepare("DELETE FROM tagihan WHERE layanan_id = ?").run(E.layananId);

  console.log('\n== 1) Kandidat isolir mengikuti Auto Isolir & tanggal isolir ==');
  const isolir = require('../src/lib/isolir.js');
  const kand = isolir.kandidat();
  const kodeSiap = kand.filter(x => x.siap).map(x => x.kode);
  ok(kodeSiap.includes(A.kode), 'layanan A siap diisolir (jatuh tempo + 0 hari sudah lewat)', JSON.stringify(kodeSiap));
  ok(!kodeSiap.includes(B.kode), 'layanan B belum siap (tanggal isolir belum lewat)');
  ok(!kand.some(x => x.kode === C.kode), 'layanan C tidak masuk kandidat (Auto Isolir = Tidak)');
  ok(kodeSiap.includes(D1.kode), 'layanan D siap diisolir');
  ok(isolir.tanggalIsolir(hariLalu(3), 0) === hariLalu(3), 'tanggal isolir = jatuh tempo saat maks hari = 0');
  ok(isolir.tanggalIsolir(hariLalu(5), 3) === hariLalu(2), 'tanggal isolir = jatuh tempo + 3 hari');

  console.log('\n== 2) Eksekusi isolir (penjadwal) ==');
  ROUTER.calls.length = 0;
  r = await c.req('/admin/billing/isolir');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/isolir/jalankan', { _csrf: tok });
  ok(/layanan diisolir/.test(loc(r)), 'isolir dijalankan dari halaman Billing → Isolir', loc(r).slice(0, 120));

  const baca = (id) => db.prepare('SELECT * FROM layanan WHERE id = ?').get(id);
  const statusPel = (id) => db.prepare(`SELECT s.nama FROM pelanggan p LEFT JOIN status_pelanggan s ON s.id = p.status_id WHERE p.id = ?`).get(id);

  const aSetelah = baca(A.layananId);
  ok(aSetelah.status === 'isolir', 'status layanan A menjadi isolir', aSetelah.status);
  ok(/isolir/i.test(String((statusPel(A.pelangganId) || {}).nama)), 'status pelanggan A menjadi Isolir',
    JSON.stringify(statusPel(A.pelangganId)));

  console.log('\n== 3) Aksi change-profile → profil router jadi EXPIRED ==');
  ok(secret('exp01').profile === 'EXPIRED', 'profil PPP exp01 di router berubah menjadi EXPIRED', secret('exp01').profile);
  const setExp = calls('/ppp/secret/set').filter(x => x.attrs.profile === 'EXPIRED');
  ok(setExp.length >= 1, 'perintah /ppp/secret/set profile=EXPIRED benar-benar dikirim', String(setExp.length));
  ok(secret('exp01').password === 'rahasia01', 'kata sandi PPPoE TIDAK ikut terhapus saat ganti profil',
    secret('exp01').password);
  ok(/EXPIRED/.test(String(aSetelah.sinkron_pesan)), 'pesan sinkron layanan menyebut EXPIRED', String(aSetelah.sinkron_pesan).slice(0, 140));
  ok(ROUTER.sesiDiputus.includes('exp01'), 'sesi PPPoE exp01 diputus agar isolir berlaku seketika',
    JSON.stringify(ROUTER.sesiDiputus));
  ok(/profil 10 M → EXPIRED|EXPIRED/.test(String(aSetelah.sinkron_pesan)), 'pesan menyebut perubahan profil nyata',
    String(aSetelah.sinkron_pesan).slice(0, 160));

  console.log('\n== 4) Layanan yang belum jatuh tempo isolir tidak disentuh ==');
  ok(baca(B.layananId).status === 'aktif', 'layanan B tetap aktif (tanggal isolir belum lewat)', baca(B.layananId).status);
  ok(secret('exp02').profile === '10 M', 'profil exp02 tidak diubah', secret('exp02').profile);
  ok(baca(C.layananId).status === 'aktif', 'layanan C tetap aktif (Auto Isolir = Tidak)');
  ok(secret('exp03').profile === '10 M', 'profil exp03 tidak diubah');

  console.log('\n== 5) Aksi disable-pppoe → SELURUH secret pelanggan dinonaktifkan ==');
  ok(nonaktif('dwi01'), 'secret dwi01 dinonaktifkan (layanan yang menunggak)', secret('dwi01').disabled);
  ok(nonaktif('dwi02'), 'secret dwi02 (layanan lain pelanggan yang sama) ikut dinonaktifkan',
    secret('dwi02').disabled);
  ok(secret('dwi01').profile !== 'EXPIRED', 'profil tidak diubah untuk aksi disable-pppoe (tetap 10 M)', secret('dwi01').profile);
  ok(baca(D1.layananId).status === 'isolir', 'status layanan D1 menjadi isolir', baca(D1.layananId).status);
  ok(Number(baca(D2.id).secret_diisolir) === 1, 'layanan D2 ditandai secret_diisolir=1 (bisa diaktifkan lagi nanti)',
    String(baca(D2.id).secret_diisolir));
  ok(/2\/2 secret PPPoE pelanggan dinonaktifkan/.test(String(baca(D1.layananId).sinkron_pesan)),
    'pesan menyebut 2/2 secret pelanggan dinonaktifkan', String(baca(D1.layananId).sinkron_pesan).slice(0, 180));
  ok(ROUTER.sesiDiputus.includes('dwi01') && ROUTER.sesiDiputus.includes('dwi02'),
    'sesi kedua user pelanggan diputus', JSON.stringify(ROUTER.sesiDiputus));
  ok(!nonaktif('lain01'), 'secret pelanggan lain (lain01) TIDAK ikut dinonaktifkan', secret('lain01').disabled);

  console.log('\n== 6) Riwayat & log mencatat isolir nyata ==');
  db.prepare('SELECT 1').get();
  const riwayatA = db.prepare("SELECT * FROM isolir_riwayat WHERE layanan_id = ? AND jenis='isolir' ORDER BY id DESC").all(A.layananId);
  ok(riwayatA.length >= 1, 'riwayat isolir layanan A tercatat (angka Jumlah isolir)', String(riwayatA.length));
  ok(/EXPIRED|profil/i.test(String(riwayatA[0] && riwayatA[0].hasil_router)), 'riwayat menyimpan hasil router nyata',
    String(riwayatA[0] && riwayatA[0].hasil_router).slice(0, 120));
  const riwayatD = db.prepare("SELECT * FROM isolir_riwayat WHERE layanan_id = ? AND jenis='isolir'").all(D1.layananId);
  ok(riwayatD.length >= 1 && /disable-pppoe/.test(String(riwayatD[0].profil)), 'riwayat mencatat aksi disable-pppoe',
    JSON.stringify(riwayatD[0] && riwayatD[0].profil));
  const logIsolir = db.prepare("SELECT COUNT(*) c FROM log_aktivitas WHERE aksi='isolir otomatis' AND entitas_id = ?").get(String(A.layananId)).c;
  ok(logIsolir >= 1, 'log aktivitas “isolir otomatis” tercatat', String(logIsolir));

  console.log('\n== 7) Lunas → profil kembali ke profil paket + secret diaktifkan ==');
  const tagihanA = db.prepare("SELECT * FROM tagihan WHERE layanan_id = ? AND status='belum' ORDER BY id DESC LIMIT 1").get(A.layananId);
  r = await c.req(`/admin/tagihan/${tagihanA.id}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tagihan/${tagihanA.id}/lunas`, { _csrf: tok });
  ok(r.status === 302, 'tagihan A ditandai lunas', loc(r).slice(0, 140));
  db.prepare('SELECT 1').get();
  const aLunas = baca(A.layananId);
  ok(aLunas.status === 'aktif', 'layanan A kembali aktif setelah lunas', aLunas.status);
  ok(/aktif/i.test(String((statusPel(A.pelangganId) || {}).nama)), 'status pelanggan A kembali Aktif');
  ok(secret('exp01').profile === '10 M', 'profil router exp01 kembali ke profil paket (10 M)', secret('exp01').profile);
  ok(!nonaktif('exp01'), 'secret exp01 aktif kembali', secret('exp01').disabled);
  ok(secret('exp01').password === 'rahasia01', 'kata sandi tetap utuh setelah buka isolir', secret('exp01').password);

  // Layanan D1 lunas → secret D2 juga diaktifkan kembali
  const tagihanD = db.prepare("SELECT * FROM tagihan WHERE layanan_id = ? AND status='belum' ORDER BY id DESC LIMIT 1").get(D1.layananId);
  r = await c.req(`/admin/tagihan/${tagihanD.id}`);
  tok = c.csrf(r.text);
  await c.post(`/admin/tagihan/${tagihanD.id}/lunas`, { _csrf: tok });
  db.prepare('SELECT 1').get();
  ok(baca(D1.layananId).status === 'aktif', 'layanan D1 aktif kembali setelah lunas');
  ok(!nonaktif('dwi01'), 'secret dwi01 diaktifkan kembali', secret('dwi01').disabled);
  ok(!nonaktif('dwi02'), 'secret dwi02 (layanan lain pelanggan) ikut diaktifkan kembali', secret('dwi02').disabled);
  ok(Number(baca(D2.id).secret_diisolir) === 0, 'tanda secret_diisolir D2 dibersihkan', String(baca(D2.id).secret_diisolir));
  ok(secret('dwi02').profile === '20 M', 'profil dwi02 kembali ke profil paketnya (20 M)', secret('dwi02').profile);

  console.log('\n== 8) Profil EXPIRED tidak ada di router → secret dinonaktifkan & pesan jujur ==');
  // Pelanggan baru menunggak, router tidak punya profil EXPIRED.
  const F = await buatPelanggan('Fajar Tanpa Profil', { user: 'tanpaprofil', maks: 0, aksi: 'change-profile' });
  buatTagihan(F.pelangganId, F.layananId, hariLalu(6), '2020-02');
  ROUTER.profiles = ['default', '10 M', '20 M'];
  r = await c.req('/admin/billing/isolir');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/isolir/jalankan', { _csrf: tok });
  db.prepare('SELECT 1').get();
  const fSetelah = baca(F.layananId);
  ok(fSetelah.status === 'isolir', 'layanan F tetap diisolir (status aplikasi)', fSetelah.status);
  ok(nonaktif('tanpaprofil'), 'secret dinonaktifkan karena profil EXPIRED tidak ada di router',
    secret('tanpaprofil').disabled);
  ok(/tidak ada di router/i.test(String(fSetelah.sinkron_pesan)), 'pesan menjelaskan profil tidak ada (jujur)',
    String(fSetelah.sinkron_pesan).slice(0, 160));
  ROUTER.profiles = ['default', 'EXPIRED', '10 M', '20 M'];

  console.log('\n== 9) Halaman isolir menampilkan aksi per layanan ==');
  const G = await buatPelanggan('Gita Siap', { user: 'gita01', maks: 0, aksi: 'putus-sesi' });
  ROUTER.aktif.gita01 = true;
  buatTagihan(G.pelangganId, G.layananId, hariLalu(8), '2020-03');
  r = await c.req('/admin/billing/isolir');
  ok(new RegExp(G.kode).test(r.text), 'layanan siap isolir tampil di simulasi', G.kode);
  ok(/change-profile|disable-pppoe|putus-sesi/.test(r.text), 'kolom Aksi (aksi isolir) tampil di tabel simulasi');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/isolir/jalankan', { _csrf: tok });
  db.prepare('SELECT 1').get();
  ok(baca(G.layananId).status === 'isolir', 'aksi putus-sesi juga mengisolir status layanan (G)');
  ok(secret('gita01').profile === '10 M', 'profil tidak diubah untuk aksi putus-sesi', secret('gita01').profile);
  ok(!nonaktif('gita01'), 'secret tidak dinonaktifkan untuk aksi putus-sesi', secret('gita01').disabled);
  ok(ROUTER.sesiDiputus.includes('gita01'), 'aksi putus-sesi memutus sesi PPPoE aktif',
    JSON.stringify(ROUTER.sesiDiputus));

  console.log('\n== 10) Tombol ubah status manual juga mengeksekusi aksi router (baris yang benar) ==');
  // id layanan sengaja BUKAN id router: dulu query `SELECT l.*, m.*` menimpa l.id/l.status
  // sehingga status berubah pada baris layanan yang salah.
  const H = await buatPelanggan('Hadi Manual', { user: 'hadi01', maks: 0, aksi: 'change-profile' });
  db.prepare("DELETE FROM tagihan WHERE layanan_id = ?").run(H.layananId);
  ok(H.layananId !== routerId, 'id layanan berbeda dari id router (kasus rawan tabrakan kolom)',
    JSON.stringify({ layananId: H.layananId, routerId }));
  const statusB = baca(B.layananId).status;
  r = await c.req('/admin/layanan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${H.layananId}/status`, { _csrf: tok, status: 'isolir' });
  ok(r.status === 302, 'status manual → isolir dijalankan', String(r.status));
  db.prepare('SELECT 1').get();
  ok(baca(H.layananId).status === 'isolir', 'layanan yang benar berubah menjadi isolir', baca(H.layananId).status);
  ok(baca(B.layananId).status === statusB, 'layanan lain TIDAK ikut berubah (bug baris salah tidak kembali)',
    `${baca(B.layananId).status} (sebelum ${statusB})`);
  ok(secret('hadi01').profile === 'EXPIRED', 'profil router hadi01 → EXPIRED lewat tombol status manual', secret('hadi01').profile);
  ok(/EXPIRED/.test(loc(r)), 'pesan flash menyebut hasil router', loc(r).slice(0, 160));
  r = await c.req('/admin/layanan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${H.layananId}/status`, { _csrf: tok, status: 'aktif' });
  db.prepare('SELECT 1').get();
  ok(baca(H.layananId).status === 'aktif', 'status manual → aktif mengembalikan layanan', baca(H.layananId).status);
  ok(secret('hadi01').profile === '10 M', 'profil router kembali ke profil paket (bukan tetap EXPIRED)',
    secret('hadi01').profile);
  ok(!nonaktif('hadi01'), 'secret diaktifkan kembali', secret('hadi01').disabled);

  console.log('\n== 11) Aksi massal Isolir / Aktifkan di Daftar Layanan juga ke router ==');
  r = await c.req('/admin/layanan');
  tok = c.csrf(r.text);
  const form = new URLSearchParams();
  form.set('_csrf', tok);
  form.set('action', 'isolir');
  form.append('ids', String(B.layananId));
  form.append('ids', String(C.layananId));
  r = await c.post('/admin/layanan/bulk', form);
  ok(r.status === 302 && /2 layanan diisolir/.test(loc(r)), 'isolir massal 2 layanan dijalankan ke router', loc(r).slice(0, 160));
  db.prepare('SELECT 1').get();
  ok(baca(B.layananId).status === 'isolir' && baca(C.layananId).status === 'isolir',
    'kedua layanan menjadi isolir', `${baca(B.layananId).status}/${baca(C.layananId).status}`);
  ok(secret('exp02').profile === 'EXPIRED' && secret('exp03').profile === 'EXPIRED',
    'profil kedua secret di router menjadi EXPIRED', `${secret('exp02').profile}/${secret('exp03').profile}`);

  r = await c.req('/admin/layanan');
  tok = c.csrf(r.text);
  const form2 = new URLSearchParams();
  form2.set('_csrf', tok);
  form2.set('action', 'aktifkan');
  form2.append('ids', String(B.layananId));
  form2.append('ids', String(C.layananId));
  r = await c.post('/admin/layanan/bulk', form2);
  ok(r.status === 302 && /2 layanan diaktifkan/.test(loc(r)), 'aktifkan massal dijalankan', loc(r).slice(0, 160));
  db.prepare('SELECT 1').get();
  ok(baca(B.layananId).status === 'aktif' && baca(C.layananId).status === 'aktif',
    'kedua layanan kembali aktif', `${baca(B.layananId).status}/${baca(C.layananId).status}`);
  ok(secret('exp02').profile === '10 M' && secret('exp03').profile === '10 M',
    'profil router dikembalikan ke profil paket (bukan tetap EXPIRED)', `${secret('exp02').profile}/${secret('exp03').profile}`);

  await router.close();
  db.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

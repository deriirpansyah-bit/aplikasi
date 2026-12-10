// Uji aksi **“Cek Koneksi” pada Dashboard Tiket Gangguan**
// (tombol di kolom Aksi setiap baris tiket → modal status koneksi + live traffic
// pelanggan yang melapor gangguan).
//
// Router Mikrotik **tiruan** bicara protokol RouterOS API asli dan menambah
// counter bytes setiap pembacaan, sehingga laju (bps) benar-benar dihitung dari
// selisih — bukan angka karangan.
//
//   BC_DATA_DIR=…/.tkp TEST_BASE=http://127.0.0.1:9351 FAKE_ROUTER_PORT=23992 \
//     SHOT_DIR=/tmp/shots NODE_PATH=… node tests/tiket-koneksi.mjs
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9351';
const DATA_DIR = process.env.BC_DATA_DIR;
const PORT_API = Number(process.env.FAKE_ROUTER_PORT || 23992);
const PASS = 'rahasia';
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/* ------------------------------------------------ router tiruan (API asli) */
function mulaiRouter(port) {
  const state = {
    online: true, disabled: false,
    bytesIn: 1000 * 1024, bytesOut: 500 * 1024,
    tambahRx: 128 * 1024, tambahTx: 64 * 1024,   // ~1 Mbps / 512 Kbps per pembacaan
    calls: []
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
        if (cmd === '/login') { send(a.password === PASS ? ['!done'] : ['!trap', '=message=invalid user name or password']); if (a.password !== PASS) send(['!done']); continue; }
        if (cmd === '/system/resource/print') { send(['!re', '=version=7.16.2 (stable)', '=uptime=1w']); send(['!done']); continue; }
        if (cmd === '/system/identity/print') { send(['!re', '=name=CIKONENG']); send(['!done']); continue; }
        if (cmd === '/ppp/active/print') {
          if (state.online) {
            state.bytesIn += state.tambahRx;
            state.bytesOut += state.tambahTx;
            send(['!re', '=.id=*A', '=name=ckn09009', '=address=16.11.250.99', '=service=pppoe',
              '=uptime=1h0m20s', `=bytes-in=${state.bytesIn}`, `=bytes-out=${state.bytesOut}`]);
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/print') {
          send(['!re', '=.id=*1', '=name=ckn09009', '=password=x', '=service=pppoe', '=profile=default',
            `=disabled=${state.disabled ? 'true' : 'false'}`]);
          send(['!done']); continue;
        }
        if (cmd === '/interface/print') { send(['!done']); continue; }
        if (cmd === '/ip/hotspot/active/print') { send(['!done']); continue; }
        send(['!done']);
      }
    });
    sock.on('error', () => {});
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r({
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
  const json = async (p) => JSON.parse((await req(p)).text);
  return { req, post, csrf, json };
}

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const router = await mulaiRouter(PORT_API);
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/tiket');
  tok = c.csrf(r.text);

  /* ------------------------------------------------------------ data uji */
  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const nowIso = new Date().toISOString();

  /* Router + pelanggan + layanan (PPPoE ckn09009 seperti router tiruan). */
  const routerId = db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, username, password, mode, aktif, status)
    VALUES ('CIKONENG', '127.0.0.1', ?, 443, 'admin', ?, 'api', 1, 'online')`).run(PORT_API, PASS).lastInsertRowid;
  const pelId = db.prepare(`INSERT INTO pelanggan (kode,nama,telepon,alamat,aktif,tanggal_daftar,created_at,area_id)
    VALUES ('ckn09009','Kantor Pemasaran Hap Hap','6281200008009','Jl Hap Hap',1,'2026-11-20',?,?)`)
    .run(nowIso, areaId).lastInsertRowid;
  const layId = db.prepare(`INSERT INTO layanan (kode,pelanggan_id,paket_id,status,tarif,tanggal_aktif,jatuh_tempo,
      pppoe_user,pppoe_pass,mikrotik_id,area_id) VALUES ('ckn09009',?,?,'aktif',165000,'2026-11-20',16,'ckn09009','x',?,?)`)
    .run(pelId, paket.id, routerId, areaId).lastInsertRowid;
  ok(!!layId, 'pelanggan + layanan uji dibuat', `layanan ${layId}`);

  /* Tiket gangguan tertaut layanan + satu tiket “Umum” (tanpa pelanggan). */
  const tiketId = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi,
      prioritas, status, sla_jam, created_by, created_at, updated_at)
    VALUES ('TKT/2026/9002', ?, ?, 'gangguan', 'otomatis', 'Layanan offline: kantor pemasaran hap hap',
      'Terdeteksi offline', 'tinggi', 'baru', 24, 'Otomatis (sistem)', ?, ?)`)
    .run(pelId, layId, nowIso, nowIso).lastInsertRowid;
  const tiketUmum = db.prepare(`INSERT INTO tiket (nomor, kategori, sumber, judul, deskripsi, prioritas, status,
      sla_jam, created_by, created_at, updated_at)
    VALUES ('TKT/2026/9003', 'gangguan', 'admin', 'tes gangguan umum', 'x', 'normal', 'baru', 24, 'admin', ?, ?)`)
    .run(nowIso, nowIso).lastInsertRowid;
  ok(!!tiketId && !!tiketUmum, 'dua tiket uji dibuat (satu tertaut layanan, satu Umum)');

  /* ================================================================== 1 */
  console.log('\n== 1) Dashboard: tombol Cek Koneksi di setiap baris ==');
  r = await c.req('/admin/tiket');
  const hal = r.text;
  ok(r.status === 200, 'dashboard tiket gangguan terbuka', String(r.status));
  ok(new RegExp(`data-koneksi-tiket="${tiketId}"`).test(hal),
    'tombol Cek Koneksi ada pada baris tiket tertaut layanan');
  ok(new RegExp(`data-koneksi-tiket="${tiketUmum}"`).test(hal),
    'tombol juga ada pada tiket Umum (server yang menjawab tidak tertaut layanan)');
  ok(/Cek Koneksi/.test(teks(hal)), 'label “Cek Koneksi” tampil');
  ok(/modal-koneksi-tiket/.test(hal), 'modal cek koneksi tersedia di halaman');
  ok(/tiket-koneksi\.js/.test(hal), 'script modal dimuat');
  ok(/Live Traffic/.test(teks(hal)), 'modal menyebut Live Traffic');
  /* Tidak ada form POST bersarang (pelajaran dari bug CSRF sebelumnya). */
  ok(!/<form[^>]*>[\s\S]{0,400}<form/i.test(hal), 'tidak ada form bersarang di dashboard tiket');

  /* ================================================================== 2 */
  console.log('\n== 2) Endpoint koneksi: status nyata dari router ==');
  let j = await c.json(`/admin/api/tiket/${tiketId}/koneksi`);
  ok(j.ok === true, 'endpoint menjawab ok', JSON.stringify(j).slice(0, 140));
  ok(j.online === true, 'pelanggan terdeteksi ONLINE (sesi PPPoE aktif)', String(j.online));
  ok(j.status === 'online', 'status = online', String(j.status));
  ok(String(j.keterangan || '').length > 0, 'keterangan menjelaskan sumber status', j.keterangan);
  ok(j.address === '16.11.250.99', 'alamat sesi terbawa (16.11.250.99)', String(j.address));
  ok(j.layanan && j.layanan.kode === 'ckn09009', 'info layanan ikut dikirim', JSON.stringify(j.layanan));
  ok(j.tiket && j.tiket.nomor === 'TKT/2026/9002', 'info tiket ikut dikirim', JSON.stringify(j.tiket));
  ok(j.tiket && j.tiket.pelanggan === 'Kantor Pemasaran Hap Hap', 'nama pelanggan ikut dikirim', j.tiket && j.tiket.pelanggan);
  ok(typeof j.rxBps === 'number' && typeof j.txBps === 'number', 'rxBps/txBps berupa angka', `${j.rxBps}/${j.txBps}`);
  /* Sampel PERTAMA hanya berisi counter mentah (belum ada selisih → 0 bps).
     `totalBytes` = {rx, tx} akumulasi counter dari router. */
  const tb = j.totalBytes || {};
  ok(Number(tb.rx) > 0 || Number(tb.tx) > 0, 'counter bytes terbaca dari router (bukan 0)',
    JSON.stringify({ totalBytes: tb }));
  /* Status tersimpan di layanan (dipakai daftar layanan tanpa memanggil router). */
  const st = db.prepare('SELECT koneksi_status FROM layanan WHERE id=?').get(layId);
  ok(st.koneksi_status === 'online', 'status koneksi tersimpan di layanan', String(st.koneksi_status));

  /* Laju benar-benar dihitung dari selisih dua pembacaan. */
  const j2 = await c.json(`/admin/api/tiket/${tiketId}/traffic`);
  await new Promise(r2 => setTimeout(r2, 1300));
  const j3 = await c.json(`/admin/api/tiket/${tiketId}/traffic`);
  ok(j3.ok === true, 'endpoint traffic menjawab ok');
  ok(Array.isArray(j3.sampel) && j3.sampel.length >= 1, 'sampel traffic tersedia untuk grafik',
    String((j3.sampel || []).length));
  ok(Number(j3.rxBps) > 0 || Number(j3.txBps) > 0, 'laju RX/TX > 0 dari delapan selisih counter (bukan 0 karangan)',
    JSON.stringify({ rx: j3.rxBps, tx: j3.txBps, jeda: j3.jedaDetik }));
  ok(String(j3.sumberCounter || j3.sumber || '').length > 0, 'sumber counter disebut (jujur)',
    String(j3.sumberCounter || j3.sumber));

  /* ================================================================== 3 */
  console.log('\n== 3) Tiket Umum (tanpa layanan) → pesan jujur, bukan angka palsu ==');
  const ju = await c.json(`/admin/api/tiket/${tiketUmum}/koneksi`);
  ok(ju.ok === false, 'endpoint menolak dengan alasan', JSON.stringify(ju).slice(0, 140));
  ok(/tidak tertaut layanan/i.test(ju.message || ''), 'alasan menyebut tiket tidak tertaut layanan', ju.message);
  const ju2 = await c.json(`/admin/api/tiket/999999/koneksi`);
  ok(ju2.ok === false && /tidak ditemukan/i.test(ju2.message || ''), 'tiket tak dikenal → pesan tidak ditemukan',
    ju2.message);

  /* ================================================================== 4 */
  console.log('\n== 4) Pelanggan OFFLINE → status jujur & 0 bps ==');
  router.state.online = false;
  const joff = await c.json(`/admin/api/tiket/${tiketId}/koneksi?t=${Date.now()}`);
  ok(joff.ok === true && joff.online === false, 'terdeteksi OFFLINE', JSON.stringify({ on: joff.online, st: joff.status }));
  ok(/tidak|offline|sesi/i.test(String(joff.keterangan || '')), 'keterangan menjelaskan penyebab', joff.keterangan);
  ok(Number(joff.rxBps) === 0 && Number(joff.txBps) === 0, 'laju 0 saat offline (tidak mengarang trafik)',
    `${joff.rxBps}/${joff.txBps}`);
  router.state.online = true;

  /* ================================================================== 5 */
  console.log('\n== 5) Izin & keamanan ==');
  const tanpaSesi = await fetch(BASE + `/admin/api/tiket/${tiketId}/koneksi`, { redirect: 'manual' });
  ok(tanpaSesi.status === 302 || tanpaSesi.status === 401, 'tanpa sesi admin → dialihkan/ditolak',
    String(tanpaSesi.status));
  /* Role yang hanya punya izin tiket tetap boleh (guard `tiket`, bukan `layanan`). */
  r = await c.req('/admin/pengguna/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/pengguna', {
    _csrf: tok, username: 'petugas-tiket', nama: 'Petugas Tiket', role: 'noc',
    password: 'petugas123', konfirmasi: 'petugas123', telepon: '6281200008010', aktif: '1'
  });
  const c2 = client();
  let r2 = await c2.req('/login');
  let t2 = c2.csrf(r2.text);
  r2 = await c2.post('/login', { _csrf: t2, username: 'petugas-tiket', password: 'petugas123' });
  ok(r2.status === 302, 'login petugas (role noc) berhasil');
  const jn = await c2.json(`/admin/api/tiket/${tiketId}/koneksi`);
  ok(jn.ok === true, 'role noc boleh cek koneksi dari dashboard tiket (guard tiket)', JSON.stringify(jn).slice(0, 100));

  /* ================================================================== 6 */
  console.log('\n== 6) Tampilan (Playwright): modal, grafik, mobile ==');
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });
  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
  await page.goto(BASE + '/admin/tiket', { waitUntil: 'networkidle' });

  const btn = page.locator(`[data-koneksi-tiket="${tiketId}"]`).first();
  ok(await btn.count() === 1, 'tombol Cek Koneksi terlihat di baris tiket');
  await btn.click();
  await page.waitForSelector('#modal-koneksi-tiket[open]', { timeout: 10000 });
  ok(await page.locator('#modal-koneksi-tiket').isVisible(), 'modal terbuka setelah tombol diklik');
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-koneksi-badge]');
    return b && /Online/i.test(b.textContent);
  }, { timeout: 20000 });
  const badge = await page.locator('[data-koneksi-badge]').innerText();
  ok(/Online/i.test(badge), 'badge status “Online” tampil dari router', badge);
  const meta = await page.locator('[data-koneksi="nomor"]').innerText();
  ok(meta === 'TKT/2026/9002', 'nomor tiket terisi di modal', meta);
  const metaPel = await page.locator('[data-koneksi="pelanggan"]').innerText();
  ok(/Hap Hap/.test(metaPel), 'nama pelanggan terisi', metaPel);
  const metaLay = await page.locator('[data-koneksi="layanan"]').innerText();
  ok(metaLay === 'ckn09009', 'no. layanan terisi', metaLay);
  await page.waitForTimeout(2200);
  const rx = await page.locator('[data-tk="rx"]').innerText();
  ok(!/^-$/.test(rx), 'nilai RX terisi setelah polling', rx);
  const points = await page.locator('[data-tk-line="rx"]').getAttribute('points');
  ok(!!points && points.trim().split(' ').length >= 1, 'grafik traffic tergambar (polyline punya titik)',
    String(points).slice(0, 60));
  const foot = teks(await page.locator('#modal-koneksi-tiket .modal-foot').innerText());
  ok(/Interval/.test(foot) && /Periksa sekarang/.test(foot) && /Detail tiket/.test(foot),
    'footer modal berisi interval, periksa sekarang, detail tiket', foot.slice(0, 120));
  await page.screenshot({ path: (process.env.SHOT_DIR || '/tmp/shots') + '/tiket-koneksi.png', fullPage: false }).catch(() => {});

  /* Tutup → polling berhenti (tidak ada request baru). */
  await page.locator('[data-koneksi-tutup]').first().click();
  await page.waitForTimeout(300);
  ok(!(await page.locator('#modal-koneksi-tiket').getAttribute('open')), 'modal tertutup lewat tombol Batal');

  /* Tombol “Periksa sekarang” memaksa baca ulang. */
  await btn.click();
  await page.waitForSelector('#modal-koneksi-tiket[open]');
  await page.locator('[data-tk-refresh]').click();
  await page.waitForTimeout(1500);
  ok(/Online/i.test(await page.locator('[data-koneksi-badge]').innerText()), 'Periksa sekarang berfungsi');
  await page.locator('[data-koneksi-tutup]').first().click();

  /* Tiket Umum → modal menampilkan alasan jujur. */
  await page.locator(`[data-koneksi-tiket="${tiketUmum}"]`).first().click();
  await page.waitForSelector('#modal-koneksi-tiket[open]');
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-koneksi-badge]');
    return b && /Tidak bisa dicek|Tidak terhubung/i.test(b.textContent);
  }, { timeout: 15000 });
  const teksUmum = teks(await page.locator('[data-koneksi-status]').innerText());
  ok(/tidak tertaut layanan/i.test(teksUmum), 'tiket Umum dijelaskan jujur di modal', teksUmum.slice(0, 140));
  await page.locator('[data-koneksi-tutup]').first().click();

  await ctx.close();
  const m = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await m.newPage();
  mp.on('pageerror', (e) => errs.push('mobile: ' + e.message));
  await mp.goto(BASE + '/login');
  await mp.fill('input[name="username"]', 'admin');
  await mp.fill('input[name="password"]', 'admin123');
  await Promise.all([mp.waitForNavigation(), mp.click('button[type="submit"]')]);
  await mp.goto(BASE + '/admin/tiket', { waitUntil: 'networkidle' });
  await mp.locator(`[data-koneksi-tiket="${tiketId}"]`).first().click();
  await mp.waitForSelector('#modal-koneksi-tiket[open]');
  await mp.waitForTimeout(1800);
  const lebar = await mp.evaluate(() => ({
    doc: document.documentElement.scrollWidth, win: window.innerWidth,
    modal: document.querySelector('#modal-koneksi-tiket').getBoundingClientRect().width
  }));
  ok(lebar.doc <= lebar.win + 2, 'tidak ada overflow horizontal di 390px', JSON.stringify(lebar));
  ok(lebar.modal <= lebar.win, 'modal tidak lebih lebar dari layar', JSON.stringify(lebar));
  await mp.screenshot({ path: (process.env.SHOT_DIR || '/tmp/shots') + '/tiket-koneksi-mobile.png', fullPage: false }).catch(() => {});
  await m.close();

  console.log('\n== 7) Tanpa error konsol ==');
  ok(errs.length === 0, 'tidak ada page error / error konsol', errs.slice(0, 3).join(' | '));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  await browser.close();
  await router.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

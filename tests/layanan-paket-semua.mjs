// Uji **Edit Layanan → pilihan “Tampilkan semua paket”**.
//
// Permintaan pemilik aplikasi: *“Edit Layanan = tambahkan pilihan ‘tampilkan
// semua paket’ agar tampil semua paket termasuk yang tidak aktif.”*
//
// Yang diuji:
//   1. Tanpa dicentang: pilihan Paket hanya menampilkan paket AKTIF (paket
//      nonaktif ada di DOM tetapi `hidden` — tidak bisa dipilih tanpa sengaja).
//   2. Dicentang (atau `?semua_paket=1`): SEMUA paket tampil, termasuk nonaktif,
//      dengan label “(nonaktif)”.
//   3. Paket nonaktif yang SEDANG dipakai layanan selalu tampil walau pilihan
//      tidak dicentang (supaya simpan tidak diam-diam mengganti paket).
//   4. Memilih paket nonaktif benar-benar tersimpan (server menerima).
//   5. Di browser: checkbox menampilkan/menyembunyikan opsi tanpa reload,
//      pilihan tersimpan di URL, dan bertahan setelah reload.
//   6. Halaman Layanan Baru tidak terpengaruh (pilihan hanya di Edit Layanan).
//
//   BC_DATA_DIR=…/.pk TEST_BASE=http://127.0.0.1:5791 TZ=Asia/Jakarta \
//     SHOT_DIR=/tmp/shots NODE_PATH=… node tests/layanan-paket-semua.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5791';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };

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
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

/** Ambil opsi paket dari HTML form Edit Layanan. */
function opsiPaket(html) {
  const blok = (/<select[^>]*name="paket_id"[\s\S]*?<\/select>/.exec(html) || [''])[0];
  return [...blok.matchAll(/<option value="(\d+)"([^>]*)>([^<]*)</g)].map(m => ({
    id: Number(m[1]),
    attrs: m[2] || '',
    label: m[3].trim(),
    nonaktif: /data-paket-nonaktif="1"/.test(m[2] || ''),
    hidden: /\bhidden\b/.test(m[2] || ''),
    selected: /\bselected\b/.test(m[2] || '')
  }));
}

(async () => {
  process.env.BC_DATA_DIR = DATA_DIR;
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));

  /* ======================================================== prasyarat data */
  const nowIso = new Date().toISOString();
  const area = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid };
  const aktif1 = db.prepare('SELECT * FROM paket WHERE aktif=1 ORDER BY urutan, id LIMIT 1').get()
    || db.prepare("INSERT INTO paket (nama,harga,aktif,urutan) VALUES ('Home 10 Mbps',150000,1,1)").run().lastInsertRowid;
  const paketAktif = typeof aktif1 === 'number'
    ? db.prepare('SELECT * FROM paket WHERE id=?').get(aktif1) : aktif1;
  /* Dua paket NONAKTIF (sengaja beda urutan & harga). */
  const nonA = db.prepare("SELECT * FROM paket WHERE aktif=0 AND nama='Paket Lama A'").get()
    || { id: db.prepare("INSERT INTO paket (nama,harga,aktif,urutan) VALUES ('Paket Lama A',99000,0,90)").run().lastInsertRowid };
  const nonB = db.prepare("SELECT * FROM paket WHERE aktif=0 AND nama='Paket Lama B'").get()
    || { id: db.prepare("INSERT INTO paket (nama,harga,aktif,urutan) VALUES ('Paket Lama B',125000,0,91)").run().lastInsertRowid };
  ok(!!paketAktif && !!nonA.id && !!nonB.id, 'paket aktif + 2 paket nonaktif siap',
    `${paketAktif.nama} / ${nonA.nama} / ${nonB.nama}`);

  /* Pelanggan + layanan (memakai paket AKTIF). */
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Paket Semua'").get();
  let pelId;
  if (!pel) {
    r = await c.req('/admin/pelanggan/baru');
    tok = c.csrf(r.text);
    await c.post('/admin/pelanggan', {
      _csrf: tok, wa_form: '0', nama: 'Pelanggan Paket Semua', telepon: '6281200007781', alamat: 'Jl Paket 1',
      area_id: String(area.id), paket_id: String(paketAktif.id), tarif: String(paketAktif.harga),
      jatuh_tempo: '10', tanggal_daftar: '2026-01-05', aktif: '1', mt_action: '', auto_isolir: '1', kode_unik_aktif: '0'
    });
    pelId = db.prepare("SELECT id FROM pelanggan WHERE nama='Pelanggan Paket Semua'").get().id;
  } else pelId = pel.id;
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pelId);
  ok(!!lay, 'layanan uji tersedia', lay && lay.kode);
  ok(Number(lay.paket_id) === Number(paketAktif.id), 'layanan memakai paket aktif');

  /* ==================================== 1) tanpa dicentang: hanya aktif */
  console.log('\n== 1) Pilihan Paket default: hanya paket AKTIF ==');
  r = await c.req(`/admin/layanan/${lay.id}/edit`);
  tok = c.csrf(r.text);
  ok(r.status === 200, 'halaman Edit Layanan terbuka', String(r.status));
  const html1 = r.text;
  ok(/data-semua-paket/.test(html1), 'kotak centang “Tampilkan semua paket” ada di form');
  ok(/name="semua_paket" value="1"/.test(html1), 'checkbox mengirim name="semua_paket"');
  ok(/Tampilkan semua paket/.test(html1), 'label “Tampilkan semua paket” tampil');
  ok(/paket-semua\.js/.test(html1), 'script paket-semua.js dimuat');
  ok(!/name="semua_paket" value="1" data-semua-paket checked/.test(html1),
    'checkbox TIDAK tercentang pada kondisi awal');

  const opsi1 = opsiPaket(html1);
  const aktif1Opt = opsi1.filter(o => !o.nonaktif);
  const non1Opt = opsi1.filter(o => o.nonaktif);
  ok(aktif1Opt.length >= 1, 'paket aktif tampil', String(aktif1Opt.length));
  ok(non1Opt.length >= 2, 'paket nonaktif tetap ADA di DOM (untuk ditampilkan)', String(non1Opt.length));
  ok(non1Opt.every(o => o.hidden), 'semua paket nonaktif tersembunyi (hidden) saat pilihan mati',
    JSON.stringify(non1Opt.map(o => [o.id, o.hidden])));
  ok(aktif1Opt.every(o => !o.hidden), 'paket aktif tidak tersembunyi');
  ok(!non1Opt.some(o => o.selected), 'tidak ada paket nonaktif yang terpilih');
  ok(/\(nonaktif\)/.test(non1Opt[0].label), 'label paket nonaktif diberi penanda “(nonaktif)”',
    non1Opt[0].label);
  ok(/termasuk \d+ paket nonaktif/.test(html1), 'jumlah paket nonaktif disebut di label');

  /* ============================ 2) `?semua_paket=1`: semua tampil ===== */
  console.log('\n== 2) ?semua_paket=1 → semua paket tampil ==');
  r = await c.req(`/admin/layanan/${lay.id}/edit?semua_paket=1`);
  const html2 = r.text;
  ok(r.status === 200, 'halaman terbuka dengan parameter', String(r.status));
  const opsi2 = opsiPaket(html2);
  ok(opsi2.length === opsi1.length, 'jumlah opsi sama (semua paket selalu dikirim)', `${opsi2.length}`);
  ok(opsi2.filter(o => o.nonaktif).every(o => !o.hidden), 'paket nonaktif TAMPIL (tidak hidden)',
    JSON.stringify(opsi2.filter(o => o.nonaktif).map(o => [o.id, o.hidden])));
  ok(/name="semua_paket" value="1" data-semua-paket checked/.test(html2), 'checkbox tercentang otomatis');
  ok(opsi2.some(o => o.nonaktif && new RegExp(String(nonA.id)).test(String(o.id))),
    'paket nonaktif A muncul', String(nonA.id));
  ok(opsi2.some(o => o.nonaktif && o.id === Number(nonB.id)), 'paket nonaktif B muncul', String(nonB.id));

  /* ============ 3) simpan dengan paket NONAKTIF (benar-benar tersimpan) == */
  console.log('\n== 3) Memilih paket nonaktif lalu menyimpan ==');
  r = await c.post(`/admin/layanan/${lay.id}`, {
    _csrf: tok, paket_id: String(nonA.id), tarif: '99000', jatuh_tempo: '10', status: 'aktif',
    tanggal_aktif: lay.tanggal_aktif || '2026-01-05', area_id: String(area.id), semua_paket: '1', mt_action: ''
  });
  ok(r.status === 302, 'simpan layanan dijawab redirect', String(r.status));
  const laySetelah = db.prepare('SELECT * FROM layanan WHERE id=?').get(lay.id);
  ok(Number(laySetelah.paket_id) === Number(nonA.id), 'paket nonaktif benar-benar tersimpan',
    `${laySetelah.paket_id} (diharapkan ${nonA.id})`);

  /* ============ 4) paket nonaktif terpakai → selalu tampil ============= */
  console.log('\n== 4) Paket nonaktif yang SEDANG dipakai selalu tampil ==');
  r = await c.req(`/admin/layanan/${lay.id}/edit`);
  const html4 = r.text;
  const opsi4 = opsiPaket(html4);
  const dipakai = opsi4.find(o => o.id === Number(nonA.id));
  ok(!!dipakai, 'paket yang dipakai ada di daftar', String(nonA.id));
  ok(dipakai && dipakai.selected, 'paket yang dipakai tetap terpilih');
  ok(dipakai && !dipakai.hidden, 'paket yang dipakai tetap TERLIHAT walau nonaktif & checkbox mati');
  ok(opsi4.filter(o => o.nonaktif && o.id !== Number(nonA.id)).every(o => o.hidden),
    'paket nonaktif LAIN tetap tersembunyi');

  /* ==================================== 5) browser: toggle tanpa reload */
  console.log('\n== 5) Browser: centang → semua paket tampil tanpa reload ==');
  if (!chromium) {
    console.log('  (playwright tidak tersedia — uji browser dilewati)');
  } else {
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 1000 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });

    await page.goto(BASE + '/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

    /* Tombol submit MILIK FORM layanan — jangan `button[type="submit"]` global
       (tombol logout di sidebar muncul lebih dulu di DOM). */
    /* Tombol simpan form layanan tidak punya atribut type (default submit),
       jadi dicari lewat kelas `.btn-primary` di dalam form-nya. */
    const tombolSimpan = `form[action$="/admin/layanan/${lay.id}"] .form-actions button.btn-primary`;

    /* Kembalikan layanan ke paket AKTIF dulu supaya kondisi awal bersih. */
    await page.goto(`${BASE}/admin/layanan/${lay.id}/edit`, { waitUntil: 'networkidle' });
    await page.selectOption('#f-paket_id', String(paketAktif.id));
    await page.fill('input[name="pelanggan_nama"]', 'Pelanggan Paket Semua');
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), page.click(tombolSimpan)]);
    await page.goto(`${BASE}/admin/layanan/${lay.id}/edit`, { waitUntil: 'networkidle' });

    const totalOpsi = await page.locator('#f-paket_id option[data-paket-nonaktif="1"]').count();
    ok(totalOpsi >= 2, 'opsi paket nonaktif ada di DOM', String(totalOpsi));
    /* `<option>` di dalam <select> (bukan multiple) tidak pernah dianggap
       “:visible” oleh Playwright, jadi status tampil diperiksa lewat atribut
       `hidden` — atribut yang sama yang dipakai UI & CSS `[hidden]`. */
    const tersembunyi = () => page.evaluate(() => Array.from(
      document.querySelectorAll('#f-paket_id option[data-paket-nonaktif="1"]')
    ).filter(o => o.hidden).length);
    const terlihatAwal = await tersembunyi();
    ok(terlihatAwal === totalOpsi, 'sebelum dicentang semua paket nonaktif tersembunyi',
      `${terlihatAwal}/${totalOpsi}`);
    ok(!(await page.locator('[data-semua-paket]').isChecked()), 'checkbox kondisi awal tidak tercentang');

    /* Centang → paket nonaktif muncul. */
    await page.check('[data-semua-paket]');
    await page.waitForTimeout(300);
    const masihTersembunyi = await tersembunyi();
    ok(masihTersembunyi === 0, 'setelah dicentang semua paket nonaktif terlihat',
      `${totalOpsi - masihTersembunyi}/${totalOpsi}`);
    const labelNonaktif = await page.evaluate(() => Array.from(
      document.querySelectorAll('#f-paket_id option[data-paket-nonaktif="1"]')
    ).map(o => o.textContent.trim()));
    ok(labelNonaktif.every(t => /\(nonaktif\)/.test(t)), 'label opsi memuat “(nonaktif)”', labelNonaktif.join(' | '));
    ok(page.url().includes('semua_paket=1'), 'pilihan tersimpan di URL (bertahan saat reload)', page.url());
    const bisaDipilih = await page.locator(`#f-paket_id option[value="${nonB.id}"]`).evaluate(el => !el.hidden && !el.disabled);
    ok(bisaDipilih, 'paket nonaktif B bisa dipilih setelah dicentang');

    /* Reload: pilihan tetap aktif karena server membaca ?semua_paket=1. */
    await page.reload({ waitUntil: 'networkidle' });
    ok(await page.locator('[data-semua-paket]').isChecked(), 'checkbox tetap tercentang setelah reload');
    ok(await page.evaluate(() => Array.from(
      document.querySelectorAll('#f-paket_id option[data-paket-nonaktif="1"]')
    ).every(o => !o.hidden)), 'semua paket tetap tampil setelah reload');

    /* Pilih paket nonaktif & simpan lewat browser. */
    await page.selectOption('#f-paket_id', String(nonB.id));
    await page.fill('input[name="pelanggan_nama"]', 'Pelanggan Paket Semua');
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), page.click(tombolSimpan)]);
    const disimpan = db.prepare('SELECT paket_id FROM layanan WHERE id=?').get(lay.id).paket_id;
    ok(Number(disimpan) === Number(nonB.id), 'pilih paket nonaktif lewat browser tersimpan', String(disimpan));

    /* Matikan lagi → paket nonaktif lain tersembunyi, tapi yang terpakai tetap tampil. */
    await page.goto(`${BASE}/admin/layanan/${lay.id}/edit`, { waitUntil: 'networkidle' });
    await page.uncheck('[data-semua-paket]');
    await page.waitForTimeout(250);
    ok(!page.url().includes('semua_paket=1'), 'URL kembali bersih saat pilihan dimatikan', page.url());
    const terpakaiTerlihat = await page.locator(`#f-paket_id option[value="${nonB.id}"]`).evaluate(el => !el.hidden);
    ok(terpakaiTerlihat, 'paket yang sedang dipakai tetap terlihat saat pilihan dimatikan');

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!overflow, 'desktop tidak overflow horizontal');
    await page.screenshot({ path: `${SHOT}/layanan-paket-semua.png`, fullPage: true }).catch(() => {});
    ok(errs.length === 0, 'tidak ada error JavaScript', errs.slice(0, 3).join(' | '));
    await browser.close();

    /* Mobile */
    const b2 = await chromium.launch();
    const p2 = await b2.newPage({ viewport: { width: 390, height: 844 } });
    await p2.goto(BASE + '/login');
    await p2.fill('input[name="username"]', 'admin');
    await p2.fill('input[name="password"]', 'admin123');
    await Promise.all([p2.waitForNavigation(), p2.click('button[type="submit"]')]);
    await p2.goto(`${BASE}/admin/layanan/${lay.id}/edit?semua_paket=1`, { waitUntil: 'networkidle' });
    ok(await p2.locator('[data-semua-paket]').isChecked(), 'mobile: checkbox tercentang dari parameter');
    const ofM = await p2.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!ofM, 'mobile 390px tanpa overflow horizontal', String(await p2.evaluate(() => document.documentElement.scrollWidth)));
    await p2.screenshot({ path: `${SHOT}/layanan-paket-semua-mobile.png`, fullPage: true }).catch(() => {});
    await b2.close();
  }

  /* ============================ 6) Layanan Baru tidak terpengaruh ===== */
  console.log('\n== 6) Halaman Layanan Baru tidak menampilkan pilihan ini ==');
  r = await c.req('/admin/layanan/baru');
  ok(r.status === 200, 'halaman Layanan Baru terbuka', String(r.status));
  ok(!/data-semua-paket/.test(r.text), 'checkbox tidak muncul di Layanan Baru (sesuai permintaan: Edit Layanan)');
  const opsiBaru = opsiPaket(r.text);
  ok(opsiBaru.filter(o => o.nonaktif).every(o => o.hidden),
    'Layanan Baru tetap hanya menampilkan paket aktif',
    JSON.stringify(opsiBaru.filter(o => o.nonaktif).map(o => o.hidden)));

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

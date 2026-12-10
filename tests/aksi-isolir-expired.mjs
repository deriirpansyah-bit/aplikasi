'use strict';

/**
 * Uji: **aksi isolir = Change Profile (PPP profile EXPIRED)** saat layanan berstatus isolir.
 *
 * Permintaan pemilik aplikasi: “Pelanggan Baru → Data Pelanggan → Isolir: jika layanan status
 * isolir maka Aksi yang dijalankan ke router MikroTik diubah Change Profile (ganti ppp profile
 * EXPIRED)”.
 *
 * Yang diperiksa:
 *  A) Label pilihan aksi menyebut profil nyata: `Change Profile (ganti ppp profile "EXPIRED")`
 *     di form Pelanggan Baru, form Layanan (baru/edit) dan Edit Pelanggan.
 *  B) Server memaksa `change-profile` walau form mengirim aksi lain, bila status layanan isolir
 *     (`POST /admin/pelanggan` dengan Status pelanggan = Isolir, form Layanan dengan Status = Isolir,
 *     Edit Pelanggan `isolir_<id>_aksi`, dan `lib/isolir.aksiUntuk()`).
 *  C) Router sungguhan (RouterOS API tiruan): PPP profile EXPIRED benar-benar dipasang saat
 *     pelanggan baru disimpan dengan status Isolir, sedangkan `layanan.profile_router` tetap
 *     menyimpan profil langganan (agar bisa dipulihkan saat tagihan lunas).
 *  D) Browser: memilih Status pelanggan “Isolir” di form Pelanggan Baru otomatis mengunci
 *     Aksi = Change Profile (opsi lain nonaktif) dan mengembalikannya saat status diubah lagi.
 *
 * Jalankan (server + test dalam SATU panggilan Bash):
 *   mkdir -p ../.taksi
 *   cd billingnet && (BC_DATA_DIR=.../.taksi PORT=5471 FAKE_ROUTER_PORT=23461 node server.js &) ; sleep 3
 *   NODE_PATH=/var/lib/vibecoderco/shared-node-modules/node_modules \
 *     BC_DATA_DIR=.../.taksi TEST_BASE=http://127.0.0.1:5471 FAKE_ROUTER_PORT=23461 SHOT_DIR=/tmp/shots \
 *     node tests/aksi-isolir-expired.mjs
 */

import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const rosApi = require('../src/integrations/routeros-api');
const { db } = require('../src/db');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5471';
const ROUTER_PORT = Number(process.env.FAKE_ROUTER_PORT || 23461);
const SHOT_DIR = process.env.SHOT_DIR || '';

let lulus = 0;
let gagal = 0;
function ok(kondisi, nama, tambahan) {
  if (kondisi) { lulus++; console.log('  ✓ ' + nama); }
  else { gagal++; console.log('  ✗ ' + nama + (tambahan ? ' → ' + tambahan : '')); }
}

/* ------------------------------------------------- RouterOS API tiruan */

const ROUTER = { secrets: [], profiles: ['default', 'EXPIRED', 'home-10mbps'], calls: [], aktif: {} };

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
          send(['!re', '=version=7.16.2 (stable)', '=uptime=1d', '=board-name=RB-AKSI', '=cpu-load=3']);
          send(['!done']); continue;
        }
        if (cmd === '/system/identity/print') { send(['!re', '=name=RB-AKSI']); send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') {
          for (const s of ROUTER.secrets) {
            send(['!re', `=.id=${s.id}`, `=name=${s.name}`, `=password=${s.password}`,
              `=service=${s.service}`, `=profile=${s.profile}`, `=disabled=${s.disabled}`]);
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/add') {
          const baru = {
            id: '*s' + (ROUTER.secrets.length + 1), name: a.name || '', password: a.password || '',
            service: a.service || 'any', profile: a.profile || 'default', disabled: a.disabled || 'false'
          };
          ROUTER.secrets.push(baru);
          send(['!done', `=ret=${baru.id}`]); continue;
        }
        if (cmd === '/ppp/secret/set') {
          const found = ROUTER.secrets.find(s => s.id === a['.id'] || s.name === a.name);
          if (!found) { send(['!trap', '=message=no such item']); send(['!done']); continue; }
          for (const [k, v] of Object.entries(a)) if (k !== '.id' && k !== 'name') found[k] = v;
          send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') {
          for (const name of ROUTER.profiles) send(['!re', `=name=${name}`]);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/active/print') { send(['!done']); continue; }
        send(['!trap', `=message=no such command: ${cmd}`]);
        send(['!done']);
      }
    });
    socket.on('error', () => {});
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r({ close: () => new Promise(x => server.close(x)) })));
}

/* ------------------------------------------------------------- klien HTTP */

function klien() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, {
      ...opts, redirect: 'manual',
      headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) }
    });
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

/* ------------------------------------------------------------------- uji */

(async () => {
  console.log('== Persiapan ==');
  const router = await mulaiRouter(ROUTER_PORT);

  const area = db.prepare("INSERT INTO area (kode_area, nama, publik, aktif) VALUES ('AKS', 'Area Aksi Isolir', 1, 1)").run().lastInsertRowid;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const statusIsolir = db.prepare("SELECT * FROM status_pelanggan WHERE nama LIKE 'Isolir%'").get();
  const statusAktif = db.prepare("SELECT * FROM status_pelanggan WHERE nama LIKE 'Aktif%'").get();
  const mikrotikId = db.prepare(`INSERT INTO mikrotik (nama, host, port, username, password, mode, aktif, status)
    VALUES ('RB-AKSI', '127.0.0.1', ?, 'admin', 'rahasia', 'api', 1, 'online')`).run(ROUTER_PORT).lastInsertRowid;
  ok(!!statusIsolir && !!paket, 'data master & paket siap');

  const c = klien();
  await c.req('/login');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  ok((await c.req('/admin')).status === 200, 'login admin berhasil');

  /* ------------------------------------------------ A) label & pemicu UI */
  console.log('\n== A) Label aksi menyebut profil EXPIRED ==');
  const formBaru = await c.req('/admin/pelanggan/baru');
  ok(/Change Profile \(ganti ppp profile &quot;EXPIRED&quot;\)|Change Profile \(ganti ppp profile "EXPIRED"\)/.test(formBaru.text),
    'form Pelanggan Baru: opsi “Change Profile (ganti ppp profile "EXPIRED")”');
  ok(/data-aksi-isolir="#f-status_id"/.test(formBaru.text),
    'select Aksi terhubung ke Status pelanggan (#f-status_id)');
  ok(/data-aksi-isolir-note/.test(formBaru.text), 'catatan penjelas kunci aksi tersedia');
  ok(/aksi-isolir\.js/.test(formBaru.text), 'skrip aksi-isolir.js dimuat');

  const formLayanan = await c.req('/admin/layanan/baru');
  ok(/data-aksi-isolir="#f-status"/.test(formLayanan.text), 'form Layanan: select Aksi terhubung ke #f-status');
  ok(/ganti ppp profile &quot;EXPIRED&quot;|ganti ppp profile "EXPIRED"/.test(formLayanan.text),
    'form Layanan memakai label profil EXPIRED');

  /* ------------------------- B) server memaksa walau form kirim aksi lain */
  console.log('\n== B) Server memaksa change-profile untuk status isolir ==');
  const tok = async () => c.csrf((await c.req('/admin/pelanggan/baru')).text);

  // Status pelanggan = Isolir, tapi form mengirim aksi disable-pppoe.
  const simpan1 = await c.post('/admin/pelanggan', {
    _csrf: await tok(), nama: 'Pelanggan Isolir Uji', telepon: '081277700001', alamat: 'Jl Aksi Isolir 1',
    area_id: String(area), status_id: String(statusIsolir.id), tanggal_daftar: '2026-11-20', aktif: '1',
    paket_id: String(paket.id), tarif: String(paket.harga), jatuh_tempo: '10', isolir_tanggal: '20',
    auto_isolir: '1', aksi_isolir: 'disable-pppoe', kode_unik_aktif: '0',
    mt_action: 'baru', mikrotik_id: String(mikrotikId), pppoe_user: 'aks00001', pppoe_pass: '12345678'
  });
  ok(simpan1.status === 302, 'pelanggan baru disimpan', simpan1.status);
  const lay1 = db.prepare(`SELECT l.* FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE p.nama = 'Pelanggan Isolir Uji'`).get();
  ok(lay1 && lay1.status === 'isolir', 'layanan dibuat berstatus isolir', lay1 && lay1.status);
  ok(lay1 && lay1.aksi_isolir === 'change-profile', 'aksi_isolir dipaksa change-profile (bukan disable-pppoe)', lay1 && lay1.aksi_isolir);
  ok(loc(simpan1).includes('Change Profile') || /Change Profile/.test(loc(simpan1)),
    'pesan simpan menyebut aksi Change Profile', loc(simpan1).slice(0, 150));

  // Pelanggan biasa (status Aktif) tetap mengikuti pilihan admin.
  const simpan2 = await c.post('/admin/pelanggan', {
    _csrf: await tok(), nama: 'Pelanggan Aktif Uji', telepon: '081277700002', alamat: 'Jl Aksi 2',
    area_id: String(area), status_id: String(statusAktif.id), tanggal_daftar: '2026-11-20', aktif: '1',
    paket_id: String(paket.id), tarif: String(paket.harga), jatuh_tempo: '10', aksi_isolir: 'disable-pppoe',
    kode_unik_aktif: '0', mt_action: 'baru', mikrotik_id: String(mikrotikId),
    pppoe_user: 'aks00002', pppoe_pass: '12345678'
  });
  const lay2 = db.prepare(`SELECT l.* FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE p.nama = 'Pelanggan Aktif Uji'`).get();
  ok(simpan2.status === 302 && lay2.aksi_isolir === 'disable-pppoe',
    'status bukan isolir → pilihan admin tetap dipakai', lay2 && lay2.aksi_isolir);

  // helper lib/isolir
  const isolirLib = require('../src/lib/isolir');
  ok(isolirLib.aksiUntuk({ status: 'isolir', aksi_isolir: 'putus-sesi' }) === 'change-profile',
    'isolir.aksiUntuk(): status isolir selalu change-profile');
  ok(isolirLib.aksiUntuk({ status: 'aktif', aksi_isolir: 'putus-sesi' }) === 'putus-sesi',
    'isolir.aksiUntuk(): status aktif memakai pilihan tersimpan');
  ok(isolirLib.labelAksi('change-profile').includes('EXPIRED'), 'label aksi menyebut EXPIRED');

  /* --------------------------- C) profil EXPIRED benar-benar ke router */
  console.log('\n== C) Router menerima PPP profile EXPIRED ==');
  const secret = ROUTER.secrets.find(s => s.name === 'aks00001');
  ok(!!secret, 'secret PPPoE pelanggan isolir dibuat di router', JSON.stringify(ROUTER.secrets.map(s => s.name)));
  ok(secret && secret.profile === 'EXPIRED', 'profil secret di router = EXPIRED', secret && secret.profile);
  ok(secret && String(secret.disabled) !== 'true' && String(secret.disabled) !== 'yes',
    'secret TIDAK dinonaktifkan (isolir lewat profil EXPIRED)', secret && secret.disabled);
  ok(lay1 && lay1.profile_router === 'default',
    'profil langganan tetap tersimpan di layanan (bisa dipulihkan saat lunas)', lay1 && lay1.profile_router);
  const diRiwayat = db.prepare('SELECT * FROM isolir_riwayat WHERE layanan_id = ?').all(lay1.id);
  ok(diRiwayat.length === 1 && diRiwayat[0].profil === 'EXPIRED', 'riwayat isolir mencatat profil EXPIRED',
    JSON.stringify(diRiwayat.map(x => x.profil)));

  /* --------------------- B2) form Layanan & Edit Pelanggan juga memaksa */
  console.log('\n== B2) Form Layanan & Edit Pelanggan ==');
  const tokLayanan = async () => c.csrf((await c.req('/admin/layanan/baru')).text);
  const d = await c.post('/admin/layanan', {
    _csrf: await tokLayanan(), pelanggan_id: String(lay2.pelanggan_id), kode: 'aks00003',
    paket_id: String(paket.id), tarif: String(paket.harga), tanggal_aktif: '2026-11-20', jatuh_tempo: '10',
    status: 'isolir', area_id: String(area), aksi_isolir: 'putus-sesi', auto_isolir: '1'
  });
  const lay3 = db.prepare("SELECT * FROM layanan WHERE kode = 'aks00003'").get();
  ok(d.status === 302 && lay3 && lay3.aksi_isolir === 'change-profile',
    'form Layanan status isolir → aksi change-profile', lay3 && lay3.aksi_isolir);

  const ubah = await c.post(`/admin/pelanggan/${lay1.pelanggan_id}`, {
    _csrf: await tok(), nama: 'Pelanggan Isolir Uji', telepon: '081277700001', alamat: 'Jl Aksi Isolir 1',
    area_id: String(area), status_id: String(statusIsolir.id), tanggal_daftar: '2026-11-20', aktif: '1',
    [`isolir_${lay1.id}_tanggal`]: '20', [`isolir_${lay1.id}_maks`]: '0',
    [`isolir_${lay1.id}_auto`]: '1', [`isolir_${lay1.id}_aksi`]: 'putus-sesi'
  });
  const lay1b = db.prepare('SELECT * FROM layanan WHERE id = ?').get(lay1.id);
  ok(ubah.status === 302 && lay1b.aksi_isolir === 'change-profile',
    'Edit Pelanggan: status isolir → aksi change-profile', lay1b.aksi_isolir);

  // Buka isolir (lunas) → profil langganan dipulihkan
  await isolirLib.aktifkanSatu(db.prepare('SELECT * FROM layanan WHERE id = ?').get(lay1.id), 'uji');
  const secretSetelah = ROUTER.secrets.find(s => s.name === 'aks00001');
  ok(secretSetelah && secretSetelah.profile === 'default',
    'saat isolir dibuka, profil kembali ke profil langganan', secretSetelah && secretSetelah.profile);

  /* --------------------------------------------- D) perilaku di browser */
  console.log('\n== D) Browser: status Isolir mengunci Aksi ==');
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 950 }, locale: 'id-ID' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(BASE + '/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);

    await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
    const aksi = page.locator('#f-aksi_isolir');
    ok(await aksi.count() === 1, 'select Aksi isolir ada di form Pelanggan Baru');
    const teksOpsi = await aksi.locator('option[value="change-profile"]').innerText();
    ok(/EXPIRED/.test(teksOpsi), 'opsi Change Profile menyebut EXPIRED', teksOpsi);

    // pilih status pelanggan Isolir
    await page.selectOption('#f-status_id', String(statusIsolir.id));
    await page.waitForTimeout(250);
    ok(await aksi.inputValue() === 'change-profile', 'Status Isolir → nilai Aksi = change-profile', await aksi.inputValue());
    /* Playwright isDisabled() tidak berlaku untuk <option>, jadi status opsi
       dibaca langsung dari DOM (properti `disabled`). */
    const opsiTerkunci = () => page.evaluate(() => {
      const s = document.getElementById('f-aksi_isolir');
      const map = {};
      for (const o of s.options) map[o.value] = o.disabled;
      return map;
    });
    const kunci = await opsiTerkunci();
    ok(kunci['disable-pppoe'] === true, 'opsi “Nonaktifkan PPPoE secret” dinonaktifkan', JSON.stringify(kunci));
    ok(kunci['putus-sesi'] === true, 'opsi “Putus sesi” dinonaktifkan', JSON.stringify(kunci));
    ok(kunci['change-profile'] === false, 'opsi “Change Profile (EXPIRED)” tetap bisa dipilih', JSON.stringify(kunci));
    ok(await page.locator('[data-aksi-isolir-note]').first().isVisible(), 'catatan “Status layanan Isolir …” tampil');

    // kembali ke status Aktif → pilihan dibuka lagi
    await page.selectOption('#f-status_id', String(statusAktif.id));
    await page.waitForTimeout(250);
    const buka = await opsiTerkunci();
    ok(buka['putus-sesi'] === false && buka['disable-pppoe'] === false,
      'status bukan isolir → opsi aksi aktif kembali', JSON.stringify(buka));
    ok(await page.locator('[data-aksi-isolir-note]').first().isHidden(), 'catatan disembunyikan saat bukan isolir');

    // admin masih bisa memilih aksi lain selama status bukan isolir
    await aksi.selectOption('putus-sesi');
    ok(await aksi.inputValue() === 'putus-sesi', 'aksi lain tetap bisa dipilih saat status bukan isolir');
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/aksi-isolir.png`, fullPage: false });

    // Form Layanan (edit) dengan status isolir juga terkunci
    await page.goto(BASE + `/admin/layanan/${lay3.id}/edit`, { waitUntil: 'networkidle' });
    const aksiL = page.locator('#f-aksi_isolir');
    ok(await aksiL.inputValue() === 'change-profile', 'form Edit Layanan status isolir → aksi change-profile', await aksiL.inputValue());
    const kunciLayanan = await page.evaluate(() => {
      const s = document.getElementById('f-aksi_isolir');
      const map = {};
      for (const o of s.options) map[o.value] = o.disabled;
      return map;
    });
    ok(kunciLayanan['disable-pppoe'] === true, 'pilihan aksi lain nonaktif di form layanan', JSON.stringify(kunciLayanan));

    // ganti status ke aktif → opsi terbuka
    await page.selectOption('#f-status', 'aktif');
    await page.waitForTimeout(250);
    const bukaLayanan = await page.evaluate(() => {
      const s = document.getElementById('f-aksi_isolir');
      const map = {};
      for (const o of s.options) map[o.value] = o.disabled;
      return map;
    });
    ok(bukaLayanan['disable-pppoe'] === false, 'ganti status ke aktif membuka pilihan aksi', JSON.stringify(bukaLayanan));

    // mobile tanpa overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/admin/pelanggan/baru', { waitUntil: 'networkidle' });
    const lebar = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    ok(lebar.doc <= lebar.win + 2, 'form tidak overflow di 390px', JSON.stringify(lebar));

    ok(errors.length === 0, 'tidak ada error JavaScript', errors.slice(0, 3).join(' | '));
  } catch (err) {
    gagal++;
    console.log('  ✗ error uji browser: ' + err.message);
  } finally {
    await browser.close();
  }

  await router.close();
  console.log(`\n== Ringkasan ==\n${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();

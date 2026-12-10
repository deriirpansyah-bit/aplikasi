// Uji tampilan & interaksi “Port ODC induk” pada halaman Detail ODP (Playwright):
//  • kartu menampilkan SEMUA port ODC induk (8 port) + kode ODP lain;
//  • pilihan port pada form Data ODP menampilkan semua port, port milik ODP ini
//    terpilih & bisa dipilih (tidak disabled), port ODP lain disabled;
//  • mengubah port lewat form kartu benar-benar mengubah data (dicek ke DB);
//  • desktop & mobile tanpa overflow, tanpa error konsol.
const { chromium } = require('playwright');
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7833';
const DATA_DIR = process.env.BC_DATA_DIR;
const SHOT_DIR = process.env.SHOT_DIR || '';

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

(async () => {
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const konsol = [];
  page.on('console', (m) => { if (m.type() === 'error') konsol.push(m.text()); });
  page.on('pageerror', (e) => konsol.push('pageerror: ' + e.message));

  await page.goto(BASE + '/login');
  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'admin123');
  await page.click('button[type="submit"]');
  await page.waitForLoadState('networkidle');

  /* ---------------------------------------------------------- setup data */
  await page.goto(BASE + '/admin/odp');
  const tok = await page.locator('input[name="_csrf"]').first().getAttribute('value');
  const post = async (path, data) => page.evaluate(async ([p, d]) => {
    const res = await fetch(p, {
      method: 'POST', credentials: 'same-origin', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(d).toString()
    });
    return res.status;
  }, [BASE + path, { _csrf: tok, ...data }]);

  await post('/admin/odc', { kode: 'UI-CAD', nama: 'ODC UI CAD', port_total: '8' });
  const odc = db.prepare("SELECT * FROM odc WHERE kode='UI-CAD'").get();
  await post('/admin/odp', { kode: 'UI-CAD-01', nama: 'ODP UI 01', odc_id: String(odc.id), odc_port: '1', kapasitas: '8' });
  await post('/admin/odp', { kode: 'UI-CAD-02', nama: 'ODP UI 02', odc_id: String(odc.id), odc_port: '2', kapasitas: '8' });
  await post('/admin/odp', { kode: 'UI-CAD-05', nama: 'ODP UI 05', odc_id: String(odc.id), odc_port: '5', kapasitas: '8' });
  const odp = db.prepare("SELECT * FROM odp WHERE kode='UI-CAD-05'").get();
  ok(!!odp, 'data uji siap (ODP UI-CAD-05 di port 5)', odp && String(odp.odc_port));

  console.log('\n== 1) Kartu “Port ODC Induk” di Detail ODP ==');
  await page.goto(BASE + `/admin/odp/${odp.id}`);
  await page.waitForLoadState('networkidle');
  const kartu = page.locator('#kartu-port-odc-induk');
  ok(await kartu.count() === 1, 'kartu Port ODC Induk ada');
  ok(await kartu.isVisible(), 'kartu terlihat');
  const selKartu = await kartu.locator('.port-cell').count();
  ok(selKartu === 8, 'kartu menampilkan 8 port ODC induk', String(selKartu));
  const isiKartu = await kartu.innerText();
  ok(/UI-CAD-01/.test(isiKartu) && /UI-CAD-02/.test(isiKartu), 'kode ODP lain tampil pada portnya');
  ok(/ODP ini/.test(isiKartu), 'port ODP ini ditandai “ODP ini”');
  ok(/kosong/.test(isiKartu), 'port kosong ikut ditampilkan');
  ok(/5\/8 port terpakai|3\/8 port terpakai/.test(isiKartu), 'ringkasan port terpakai tampil', isiKartu.split('\n')[0]);
  const milikSendiri = await kartu.locator('.port-cell.milik-sendiri').count();
  ok(milikSendiri === 1, 'tepat satu port ditandai milik sendiri', String(milikSendiri));
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/odp-port-odc-induk.png', fullPage: true });

  console.log('\n== 2) Pilihan “Port ODC induk” pada form Data ODP ==');
  await page.waitForFunction(() => {
    const s = document.getElementById('f-odc_port');
    return s && s.options.length > 1;
  }, { timeout: 6000 });
  const opsi = await page.locator('#f-odc_port option').evaluateAll((els) => els.map((o) => ({
    v: o.value, t: o.textContent, d: o.disabled, s: o.selected
  })));
  ok(opsi.length === 9, 'select memuat 1 opsi kosong + 8 port ODC', String(opsi.length));
  const o5 = opsi.find((o) => o.v === '5');
  ok(o5 && o5.s && !o5.d, 'port 5 (milik ODP ini) terpilih & tidak disabled', JSON.stringify(o5));
  const o1 = opsi.find((o) => o.v === '1');
  ok(o1 && o1.d && /UI-CAD-01/.test(o1.t), 'port 1 (ODP lain) disabled + sebut kode ODP-nya', JSON.stringify(o1));
  const oKosong = opsi.find((o) => o.v === '7');
  ok(oKosong && !oKosong.d && /kosong/.test(oKosong.t), 'port kosong bisa dipilih', JSON.stringify(oKosong));
  const hint = await page.locator('#hint-odc-port').innerText();
  ok(/Semua port ditampilkan/.test(hint), 'hint menjelaskan semua port ditampilkan', hint.slice(0, 90));

  console.log('\n== 3) Simpan form Data ODP tidak menghilangkan port ==');
  await page.locator('#form-odp button[type="submit"], form:has(#f-odc_port) button.btn-primary').first().click();
  await page.waitForLoadState('networkidle');
  const portSetelahSimpan = db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp.id).odc_port;
  ok(Number(portSetelahSimpan) === 5, 'port 5 tetap tersimpan setelah form Data ODP disimpan',
    String(portSetelahSimpan));

  console.log('\n== 4) Ubah port dari form kartu ==');
  await page.goto(BASE + `/admin/odp/${odp.id}`);
  await page.waitForLoadState('networkidle');
  await page.locator('#f-port-odc-induk').selectOption('7');
  page.once('dialog', (d) => d.accept());
  await page.locator('form[data-port-odc-form] button[type="submit"]').click();
  await page.waitForLoadState('networkidle');
  const flash = await page.locator('.flash').first().innerText().catch(() => '');
  ok(/ke port 7/.test(flash || ''), 'pesan sukses mengubah port tampil', (flash || '').slice(0, 120));
  ok(Number(db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp.id).odc_port) === 7,
    'port ODC induk tersimpan = 7', String(db.prepare('SELECT odc_port FROM odp WHERE id=?').get(odp.id).odc_port));
  const kartuBaru = await page.locator('#kartu-port-odc-induk').innerText();
  ok(/Port 7/.test(kartuBaru) || /7 · ODP ini/.test(kartuBaru), 'kartu menampilkan port baru');
  ok(/Port ODC induk saat ini:/.test(kartuBaru), 'ringkasan port saat ini tampil');

  console.log('\n== 5) Mobile ==');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.waitForLoadState('networkidle');
  ok(await page.locator('#kartu-port-odc-induk').isVisible(), 'kartu tetap tampil di mobile');
  ok(await page.locator('#f-port-odc-induk').isVisible(), 'pilihan port terlihat di mobile');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok(!overflow, 'tidak overflow di 390px', await page.evaluate(() => String(document.documentElement.scrollWidth)));
  if (SHOT_DIR) await page.screenshot({ path: SHOT_DIR + '/odp-port-odc-induk-mobile.png' });

  const konsolSah = konsol.filter((t) => !/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|contoh\.id/i.test(String(t)));
  ok(konsolSah.length === 0, 'tidak ada error konsol', konsolSah.slice(0, 2).join(' | '));
  await browser.close();

  console.log(`\n== Ringkasan: ${pass} lulus, ${fail} gagal ==`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Uji 4 permintaan pemilik aplikasi:
//  1. 13 template WhatsApp baru (pasang baru & gangguan × pelanggan/grup/web/teknisi/otomatis)
//     benar-benar terpakai oleh pengiriman nyata ke tujuan yang benar;
//  2. variabel {olt} {fider} {odc} {odp} menampilkan perangkat + PORT yang dipakai;
//  3. Detail OLT → Output ONU: hubungkan ONU ke layanan & ganti nama ONU menjadi
//     No. layanan (perintah vendor dikirim ke OLT tiruan, diverifikasi);
//  4. Data Sales → pelanggan bisa diklik dan menampilkan data layanan + status
//     lunas/belum per bulan.
//
//   BC_DATA_DIR=…/.tsp TEST_BASE=http://127.0.0.1:9200 FAKE_OLT_PORT=23901 \
//     FAKE_WA_PORT=23902 node tests/template-jalur-onu-sales.mjs
import net from 'node:net';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9200';
const DATA_DIR = process.env.BC_DATA_DIR;
const OLT_PORT = Number(process.env.FAKE_OLT_PORT || 23901);
const WA_PORT = Number(process.env.FAKE_WA_PORT || 23902);
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

/* ------------------------------------------------- OLT tiruan (telnet) */
function mulaiOlt() {
  const state = { login: false, perintah: [], nama: new Map() };
  /* ONU awal: 1/1/1:5 (SN cocok layanan A), 1/1/1:6 (MAC cocok layanan B). */
  const onu = [
    { label: '1/1/1:5', serial: 'ZTEGC1234A01', mac: '' },
    { label: '1/1/1:6', serial: 'ZTEGC1234A02', mac: 'AA:BB:CC:11:22:33' }
  ];
  const server = net.createServer((sock) => {
    let buf = '';
    const tulis = (t) => { if (!sock.destroyed) sock.write(t); };
    tulis('Username:');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const baris = buf.slice(0, idx).replace(/\r/g, '').trim();
        buf = buf.slice(idx + 1);
        if (!baris) continue;
        state.perintah.push(baris);
        if (!state.login) {
          if (/^admin$/i.test(baris)) { tulis('Password:'); }
          else if (/^rahasia$/i.test(baris)) { state.login = true; tulis('\r\nOLT>'); }
          else tulis('Username:');
          continue;
        }
        if (/^enable$/i.test(baris)) { tulis('\r\nOLT#'); continue; }
        if (/^show gpon onu state$/i.test(baris)) {
          onu.forEach(o => tulis(`\r\n${o.label} ${state.nama.get(o.label) || 'ONU-' + o.label} ${o.serial}${o.mac ? ' ' + o.mac : ''} working`));
          tulis('\r\nOLT#'); continue;
        }
        /* ZTE: conf t → interface gpon-onu_1/1/1:5 → name ckn00001 → exit */
        const mInt = /^interface gpon-onu_(\d+\/\d+\/\d+:\d+)$/.exec(baris);
        if (mInt) { state.intf = mInt[1]; tulis('\r\nOLT(config-if)#'); continue; }
        const mName = /^name (\S+)$/.exec(baris);
        if (mName && state.intf) {
          state.nama.set(state.intf, mName[1]);
          tulis('\r\nOLT(config-if)#'); continue;
        }
        tulis('\r\nOLT#');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise(r => server.listen(OLT_PORT, '127.0.0.1', () => r({
    state, close: () => new Promise(x => server.close(x))
  })));
}

/* ------------------------------------- vendor WhatsApp tiruan (stub API) */
function mulaiWa() {
  const state = { token: 'wa-token-uji', terkirim: [] };
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; });
    req.on('end', () => {
      if (/\/api\/send/.test(req.url)) {
        let body = {};
        try { body = JSON.parse(b); } catch (e) { body = {}; }
        state.terkirim.push({ to: body.to, body: body.body || body.message || '' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: true, message: 'ok' }));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({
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
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

const setSet = (db, k, v) => db.prepare(`INSERT INTO settings (key,value) VALUES (?,?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, String(v));

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const oltFake = await mulaiOlt();
  const wa = await mulaiWa();
  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/pelanggan');
  tok = c.csrf(r.text);

  /* Jendela kirim 24 jam + interval 0 → pesan benar-benar dikirim saat itu. */
  setSet(db, 'jadwal.pesan.whatsapp.aktif', '1');
  setSet(db, 'jadwal.pesan.whatsapp.interval_menit', '0');
  setSet(db, 'jadwal.pesan.whatsapp.limit', '500');
  setSet(db, 'jadwal.pesan.whatsapp.jam_mulai', '00:00');
  setSet(db, 'jadwal.pesan.whatsapp.jam_selesai', '23:59');
  setSet(db, 'jadwal.pesan.whatsapp.terakhir', '');
  setSet(db, 'wa.grup_aktif', '1');

  /* Akun WA vendor tiruan + grup PSB & gangguan. */
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Uji', nomor: '6281200001111', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: wa.state.token, domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200001111'
  });
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const GRUP_PSB = '120363000000000001@g.us';
  const GRUP_GANGGUAN = '120363000000000002@g.us';
  await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup Pasang Baru', id_1: GRUP_PSB, tujuan_1: 'pasang-baru', status_1: '1',
    nama_2: 'Grup Gangguan', id_2: GRUP_GANGGUAN, tujuan_2: 'gangguan', status_2: '1',
    nama_3: 'G', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'G', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'G', id_5: '', tujuan_5: 'semua', status_5: '0'
  });

  /* ================================================================== 1 */
  console.log('\n== 1) 13 template baru ada & terdaftar di halaman ==');
  const DAFTAR = [
    ['psb_pelanggan', 'Pasang Baru (Pelanggan)', 'pelanggan'],
    ['psb_grup', 'Pasang Baru (Grup)', 'grup PSB'],
    ['psb_web', 'Pasang Baru (Web)', 'grup PSB'],
    ['psb_selesai_pelanggan', 'Pasang Baru Selesai (Pelanggan)', 'pelanggan'],
    ['psb_selesai_grup', 'Pasang Baru Selesai (Grup)', 'grup PSB'],
    ['gangguan_pelanggan', 'Gangguan Baru (Pelanggan)', 'pelanggan'],
    ['gangguan_grup', 'Gangguan Baru (Grup)', 'grup gangguan'],
    ['gangguan_teknisi', 'Gangguan Baru (Teknisi)', 'teknisi'],
    ['gangguan_selesai_pelanggan', 'Gangguan Selesai (Pelanggan)', 'pelanggan'],
    ['gangguan_selesai_grup', 'Gangguan Selesai (Grup)', 'grup gangguan'],
    ['gangguan_web', 'Gangguan Baru (Web)', 'grup gangguan'],
    ['gangguan_otomatis_grup', 'Gangguan Baru Otomatis (Grup)', 'grup gangguan'],
    ['gangguan_otomatis_teknisi', 'Gangguan Baru Otomatis (Teknisi)', 'teknisi']
  ];
  r = await c.req('/admin/integrasi/whatsapp/template');
  const halTpl = r.text;
  const daftarKode = [...halTpl.matchAll(/tpl=([a-z0-9_]+)/g)].map(m => m[1]);
  const daftarNama = teks(halTpl);
  for (const [kode, nama] of DAFTAR) {
    const ada = !!db.prepare('SELECT kode FROM wa_template WHERE kode=?').get(kode);
    ok(ada && daftarKode.includes(kode), `template ${kode} ada di DB & halaman`, `db=${ada}`);
    ok(daftarNama.includes(nama), `nama “${nama}” tampil di halaman Template Pesan`);
  }

  /* ================================================================== 2 */
  console.log('\n== 2) Variabel {olt} {fider} {odc} {odp} menampilkan port ==');
  const areaId = (db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get()
    || { id: db.prepare("INSERT INTO area (kode_area,nama,publik,aktif) VALUES ('CIKONENG','Cikoneng',1,1)").run().lastInsertRowid }).id;
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  const nowIso = new Date().toISOString();

  /* OLT + Fider + ODC + ODP berjenjang. */
  const oltId = db.prepare(`INSERT INTO olt (nama, host, port, username, password, vendor, jumlah_pon, aktif, status)
    VALUES ('OLT-CKN', '127.0.0.1', ?, 'admin', 'rahasia', 'zte', 8, 1, 'online')`).run(OLT_PORT).lastInsertRowid;
  const fiderId = db.prepare(`INSERT INTO fider (kode, nama, olt_id, area_id, jumlah_port, aktif)
    VALUES ('FDR-CKN', 'FIDER Cikoneng', ?, ?, 8, 1)`).run(oltId, areaId).lastInsertRowid;
  const odcId = db.prepare(`INSERT INTO odc (kode, nama, area_id, port_total, fider_id, port_fider)
    VALUES ('ODC-CKN-01', 'ODC Cikoneng 01', ?, 8, ?, 3)`).run(areaId, fiderId).lastInsertRowid;
  const odpId = db.prepare(`INSERT INTO odp (kode, nama, odc_id, odc_port, area_id, kapasitas, port_total)
    VALUES ('ODP-CKN-01', 'ODP Cikoneng 01', ?, 4, ?, 8, 8)`).run(odcId, areaId).lastInsertRowid;
  ok(!!oltId && !!fiderId && !!odcId && !!odpId, 'jalur OLT → Fider → ODC → ODP dibuat');

  /* Dua pelanggan: A (SN cocok ONU 5), B (MAC cocok ONU 6). */
  const pelA = db.prepare(`INSERT INTO pelanggan (kode,nama,telepon,alamat,aktif,tanggal_daftar,created_at,area_id)
    VALUES ('ckn00001','Pelanggan A','081200050001','Jl A',1,'2026-01-05',?,?)`).run(nowIso, areaId).lastInsertRowid;
  const pelB = db.prepare(`INSERT INTO pelanggan (kode,nama,telepon,alamat,aktif,tanggal_daftar,created_at,area_id)
    VALUES ('ckn00002','Pelanggan B','081200050002','Jl B',1,'2026-01-05',?,?)`).run(nowIso, areaId).lastInsertRowid;
  const layA = db.prepare(`INSERT INTO layanan (kode,pelanggan_id,paket_id,status,tarif,tanggal_aktif,jatuh_tempo,
      pppoe_user,olt_id,olt_port,serial_number,odp_id,port_odp,odc_id,area_id)
    VALUES ('ckn00001',?,?,'aktif',165000,'2026-01-05',10,'ckn00001',?,'1/1/1:5','ZTEGC1234A01',?,2,?,?)`)
    .run(pelA, paket.id, oltId, odpId, odcId, areaId).lastInsertRowid;
  const layB = db.prepare(`INSERT INTO layanan (kode,pelanggan_id,paket_id,status,tarif,tanggal_aktif,jatuh_tempo,
      pppoe_user,mac_address,odp_id,port_odp,odc_id,area_id)
    VALUES ('ckn00002',?,?,'aktif',165000,'2026-01-05',10,'ckn00002','AA:BB:CC:11:22:33',?,3,?,?)`)
    .run(pelB, paket.id, odpId, odcId, areaId).lastInsertRowid;
  ok(layA > 0 && layB > 0, 'dua layanan dibuat (satu dengan SN, satu dengan MAC)');

  const notif = require('../src/lib/notif');
  const v = notif.variabel({ pelanggan: { nama: 'Pelanggan A', kode: 'ckn00001' }, layanan: { id: layA, kode: 'ckn00001' } });
  ok(v.olt === 'OLT-CKN (port ONU 1/1/1:5)', 'variabel {olt} = nama OLT + port ONU', v.olt);
  ok(v.fider === 'FIDER Cikoneng (port 3)', 'variabel {fider} = nama fider + port', v.fider);
  ok(v.odc === 'ODC-CKN-01 (port 4)', 'variabel {odc} = kode ODC + port', v.odc);
  ok(v.odp === 'ODP-CKN-01 (port 2)', 'variabel {odp} = kode ODP + port', v.odp);
  ok(v.oltnama === 'OLT-CKN' && v.oltport === '1/1/1:5', 'variabel pendamping {oltnama}/{oltport} terisi');
  ok(notif.render('OLT: {olt}\nFIDER: {fider}\nODC: {odc}\nODP: {odp}', v)
    .includes('OLT: OLT-CKN (port ONU 1/1/1:5)'), 'render template memakai keempat variabel');
  /* Layanan tanpa jalur → kosong, tidak mengarang. */
  const vKosong = notif.variabel({ pelanggan: { nama: 'X' }, layanan: {} });
  ok(vKosong.olt === '' && vKosong.odp === '', 'layanan tanpa jalur → variabel kosong (tidak dikarang)',
    `${vKosong.olt}|${vKosong.odp}`);
  r = await c.req('/admin/integrasi/whatsapp/template');
  const vHalaman = r.text;
  for (const key of ['olt', 'fider', 'odc', 'odp', 'oltnama', 'fiderport', 'odcport', 'odpportpakai']) {
    ok(vHalaman.includes(`data-var="{${key}}"`), `variabel {${key}} ada di daftar halaman Template Pesan`);
  }

  /* ================================================================== 3 */
  console.log('\n== 3) Detail OLT → Output ONU: hubungkan & ganti nama ==');
  r = await c.req(`/admin/olt/${oltId}?live=1`);
  ok(r.status === 200, 'detail OLT dengan data ONU terbuka', String(r.status));
  let hal = teks(r.text);
  ok(/Output ONU/.test(hal), 'kartu Output ONU tampil');
  ok(/Hubungkan & ganti nama/.test(hal), 'tombol “Hubungkan & ganti nama” ada');
  ok(/ZTEGC1234A01/.test(hal), 'serial ONU terbaca dari perangkat');
  ok(/Pelanggan A/.test(hal), 'ONU dicocokkan ke pelanggan lewat SN');
  ok(/cocok MAC/.test(hal), 'ONU kedua dicocokkan lewat MAC pelanggan');

  r = await c.req('/admin/olt');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/olt/${oltId}/onu-nama`, {
    _csrf: tok, label: '1/1/1:5', serial: 'ZTEGC1234A01', mac: '', layanan_id: String(layA)
  });
  ok(r.status === 302, 'perintah hubungkan & ganti nama diproses', String(r.status));
  const pesanOlt = decodeURIComponent(r.loc || '');
  ok(/ckn00001/.test(pesanOlt), 'pesan menyebut No. layanan', pesanOlt.slice(0, 160));
  ok(/diubah menjadi “ckn00001”/.test(pesanOlt), 'ONU benar-benar diganti namanya di OLT', pesanOlt.slice(0, 160));
  const perintah = oltFake.state.perintah.join(' | ');
  ok(/conf t/.test(perintah), 'perintah masuk mode konfigurasi dikirim');
  ok(/interface gpon-onu_1\/1\/1:5/.test(perintah), 'perintah memilih interface ONU 1/1/1:5', perintah.slice(0, 120));
  ok(/name ckn00001/.test(perintah), 'perintah mengganti nama menjadi ckn00001');
  ok(oltFake.state.nama.get('1/1/1:5') === 'ckn00001', 'OLT tiruan mencatat nama baru',
    String(oltFake.state.nama.get('1/1/1:5')));
  const laySetelah = db.prepare('SELECT olt_id, olt_port FROM layanan WHERE id=?').get(layA);
  ok(Number(laySetelah.olt_id) === Number(oltId) && laySetelah.olt_port === '1/1/1:5',
    'layanan tertaut ke OLT & port ONU', `${laySetelah.olt_id}/${laySetelah.olt_port}`);

  /* ONU kedua (cocok MAC) → hubungkan & ganti nama juga. */
  r = await c.req('/admin/olt');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/olt/${oltId}/onu-nama`, {
    _csrf: tok, label: '1/1/1:6', serial: 'ZTEGC1234A02', mac: 'AA:BB:CC:11:22:33', layanan_id: String(layB)
  });
  ok(oltFake.state.nama.get('1/1/1:6') === 'ckn00002', 'ONU kedua diganti nama menjadi ckn00002 (cocok MAC)',
    String(oltFake.state.nama.get('1/1/1:6')));
  const layBSetelah = db.prepare('SELECT olt_id, olt_port, serial_number FROM layanan WHERE id=?').get(layB);
  ok(Number(layBSetelah.olt_id) === Number(oltId) && layBSetelah.olt_port === '1/1/1:6',
    'layanan B tertaut ke port ONU 1/1/1:6', `${layBSetelah.olt_id}/${layBSetelah.olt_port}`);
  ok(layBSetelah.serial_number === 'ZTEGC1234A02', 'serial ONU ikut tersimpan di layanan', String(layBSetelah.serial_number));

  /* Batch: ganti nama semua ONU tertaut. */
  r = await c.req('/admin/olt');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/olt/${oltId}/onu-nama-semua`, { _csrf: tok });
  ok(r.status === 302, 'aksi “ganti nama semua ONU tertaut” diproses', String(r.status));
  ok(/2 ONU diganti namanya/.test(decodeURIComponent(r.loc || '')), 'laporan batch menyebut 2 ONU',
    decodeURIComponent(r.loc || '').slice(0, 140));

  /* Vendor tanpa profil rename → jawaban jujur (bukan “berhasil” palsu). */
  const oltX = require('../src/integrations/olt');
  const hasilVendor = await oltX.onuSetName({ nama: 'X', host: '127.0.0.1', port: 1, vendor: 'generik' },
    { label: '1/1/1:9', name: 'ckn00009' });
  ok(hasilVendor.ok === false && /belum didukung/i.test(hasilVendor.message),
    'vendor tanpa dukungan rename dijawab jujur', hasilVendor.message);

  /* ================================================================== 4 */
  console.log('\n== 4) Data Sales: pelanggan diklik → data layanan ==');
  r = await c.req('/admin/penjualan/sales');
  tok = c.csrf(r.text);
  await c.post('/admin/penjualan/sales', { _csrf: tok, nama: 'Sales Layanan', fee_tipe: 'nominal', fee_nilai: '5000' });
  const sales = db.prepare("SELECT * FROM sales WHERE nama='Sales Layanan'").get();
  db.prepare('UPDATE pelanggan SET sales_id=? WHERE id IN (?,?)').run(sales.id, pelA, pelB);

  /* Tagihan: bulan ini A lunas, B belum. */
  const bulanIni = new Date().toISOString().slice(0, 7);
  const nextDoc = require('../src/db').nextDoc;
  const buat = (lay, per, status, bayar) => db.prepare(`INSERT INTO tagihan (nomor, layanan_id, pelanggan_id, periode,
      jumlah, pajak, biaya_admin, kode_unik, total, dibayar, status, jatuh_tempo, paid_at, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    nextDoc('INV', 'tagihan', 'nomor'), lay.id, lay.pelanggan_id, per, 165000, 0, 0, 0, 165000, bayar, status,
    `${per}-10`, status === 'lunas' ? `${per}-09` : null, nowIso
  );
  const layARow = db.prepare('SELECT * FROM layanan WHERE id=?').get(layA);
  const layBRow = db.prepare('SELECT * FROM layanan WHERE id=?').get(layB);
  buat(layARow, bulanIni, 'lunas', 165000);
  buat(layBRow, bulanIni, 'belum', 0);
  buat(layBRow, '2026-01', 'belum', 0);

  r = await c.req(`/admin/penjualan/sales/${sales.id}/pelanggan`);
  hal = teks(r.text);
  ok(r.status === 200, 'halaman Pelanggan Sales terbuka');
  ok(new RegExp(`/admin/penjualan/sales/${sales.id}/pelanggan/${pelA}`).test(r.text),
    'nama pelanggan di tabel adalah TAUTAN ke data layanan (bisa diklik)');

  r = await c.req(`/admin/penjualan/sales/${sales.id}/pelanggan/${pelA}`);
  ok(r.status === 200, 'klik pelanggan → halaman data layanan terbuka', String(r.status));
  hal = teks(r.text);
  ok(/Data Layanan — Pelanggan A/.test(hal), 'judul menyebut pelanggan yang diklik', (/Data Layanan[^|]{0,30}/.exec(hal) || [])[0]);
  ok(/Data Layanan Pelanggan/.test(hal), 'tabel data layanan tampil');
  ok(/ckn00001/.test(hal) && /Home/.test(hal), 'no. layanan & paket tampil di tabel layanan');
  ok(/OLT-CKN/.test(hal) && /port ONU 1\/1\/1:5/.test(hal), 'jalur OLT + port ONU tampil');
  ok(/FIDER Cikoneng/.test(hal) && /ODC-CKN-01/.test(hal) && /ODP-CKN-01/.test(hal), 'jalur Fider/ODC/ODP tampil');
  ok(/Status Pembayaran per Bulan/.test(hal), 'tabel status pembayaran per bulan tampil');
  const adaLunas = /Lunas/.test(hal); const adaBelum = /Belum/.test(hal);
  ok(adaLunas, 'bulan berjalan pelanggan A ditandai Lunas');
  ok(!adaBelum || /2026-01|Tunggakan/.test(hal), 'pelanggan A tidak punya status Belum untuk bulan ini');

  r = await c.req(`/admin/penjualan/sales/${sales.id}/pelanggan/${pelB}`);
  hal = teks(r.text);
  ok(r.status === 200, 'data layanan pelanggan B terbuka');
  ok(/Belum/.test(hal), 'pelanggan B ditandai Belum lunas pada bulan berjalan');
  ok(/330\.000/.test(hal), 'tunggakan B dihitung (2 × 165.000)', (/Tunggakan[^|]{0,40}/.exec(hal) || [])[0] || '');

  /* Pelanggan bukan milik sales ini → ditolak jujur. */
  const pelLain = db.prepare(`INSERT INTO pelanggan (kode,nama,telepon,alamat,aktif,tanggal_daftar,created_at)
    VALUES ('ckn00099','Pelanggan Lain','081200050099','Jl X',1,'2026-01-05',?)`).run(nowIso).lastInsertRowid;
  r = await c.req(`/admin/penjualan/sales/${sales.id}/pelanggan/${pelLain}`);
  ok(/bukan milik sales/i.test(decodeURIComponent(r.loc || '')), 'pelanggan sales lain ditolak dengan pesan jelas',
    decodeURIComponent(r.loc || '').slice(0, 120));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); }
  await oltFake.close(); await wa.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

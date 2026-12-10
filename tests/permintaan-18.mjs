// Uji 18 permintaan (invoice PPN/isolir, tujuan & template WA, aksi kirim pesan,
// cek tagihan→invoice→bayar, serial berhenti langganan, hapus pelanggan, port ODC,
// port ODP, profil router saat lunas, status gangguan, 10 grup, monitoring server,
// payment gateway expired(hari) + topup wallet, jarak ODP, peta, favicon).
//
// Vendor WhatsApp & gateway ditiru (kontrak nyata), router Mikrotik TIDAK dipakai
// (diuji lewat status DB & pesan jujur).
//
//   BC_DATA_DIR=/…/.t18 TEST_BASE=http://127.0.0.1:6710 node tests/permintaan-18.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6710';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 29201);
const PG_PORT = Number(process.env.FAKE_PG_PORT || 29202);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------------- vendor tiruan */
function mulaiWa() {
  const state = { terkirim: [], token: 'TOKEN-18' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const k = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (String(req.headers.authorization || '') !== state.token) return k(401, { success: false, message: 'Invalid API Key' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return k(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return k(200, { success: true, data: {} });
      if (req.url === '/api/devices') return k(200, { success: true, data: [] });
      return k(404, {});
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

function mulaiPg() {
  const state = { key: 'xnd_production_UJI18', invoice: null, panggilan: [] };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const k = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const auth = String(req.headers.authorization || '');
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      state.panggilan.push({ url: req.url, body });
      if (!req.url.startsWith('/v2/invoices')) return k(404, {});
      const token = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString().replace(/:$/, '') : '';
      if (token !== state.key) return k(401, { error_code: 'INVALID_API_KEY', message: 'API key is not valid' });
      if (req.method === 'GET') return k(200, state.invoice ? [state.invoice] : []);
      state.invoice = {
        id: 'inv_' + Date.now(), external_id: body.external_id, amount: body.amount,
        invoice_duration: body.invoice_duration, status: 'PENDING',
        invoice_url: `http://127.0.0.1:${PG_PORT}/pay/${body.external_id}`
      };
      return k(200, state.invoice);
    });
  });
  return new Promise(r => server.listen(PG_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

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
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');

const run = async () => {
  const wa = await mulaiWa();
  const pgv = await mulaiPg();
  const c = client();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const hariIni = new Date().toISOString().slice(0, 10);
  const periode = hariIni.slice(0, 7);
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== Setup: WA gateway, grup (10), area, paket, pelanggan ==');
  let r = await c.req('/admin/integrasi/whatsapp');
  let tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA 18', nomor: '6281200008800', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: wa.state.token, domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200008800'
  });
  ok(db.prepare("SELECT COUNT(*) c FROM wa_akun WHERE nama='WA 18'").get().c === 1, 'akun WhatsApp uji siap');
  // Jendela kirim 24 jam + interval 0: pesan transaksional langsung dikirim (bukan masuk antrian).
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  await c.post('/admin/billing/jadwal/pesan', {
    _csrf: tok, kanal: 'whatsapp', aktif: '1', interval_menit: '0', limit: '500', jam_mulai: '00:00', jam_selesai: '23:59'
  });
  ok(db.prepare("SELECT value FROM settings WHERE key='jadwal.pesan.whatsapp.jam_selesai'").get().value === '23:59',
    'jendela kirim WhatsApp dibuka 24 jam untuk pengujian');

  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;

  /* ============================================================== 11 */
  console.log('\n== 11) 10 ID grup WhatsApp ==');
  ok(db.prepare('SELECT COUNT(*) c FROM wa_grup').get().c === 10, 'tersedia 10 slot grup',
    String(db.prepare('SELECT COUNT(*) c FROM wa_grup').get().c));
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok((await r.text.match(/name="gid_\d+"/g) || []).length === 10, 'blok pengingat menampilkan 10 slot grup',
    String((await r.text.match(/name="gid_\d+"/g) || []).length));
  ok((await r.text.match(/name="id_\d+"/g) || []).length === 10, 'blok ID Grup WhatsApp menampilkan 10 slot',
    String((await r.text.match(/name="id_\d+"/g) || []).length));

  /* ============================================================== 2 */
  console.log('\n== 2) Template “pengumuman” + sinkron otomatis kirim & tujuan ==');
  ok(!!db.prepare("SELECT id FROM wa_template WHERE kode='pengumuman'").get(), 'template pengumuman ada');
  ok(!!db.prepare("SELECT kode FROM wa_tujuan WHERE kode='monitoring-server'").get(), 'tujuan monitoring-server ada');
  const tplPage = unesc(r.text);
  ok(/name="otomatis_pengumuman"/.test(r.text), 'kejadian pengumuman ada di Otomatis Kirim');
  ok(/name="tujuan_pengumuman"/.test(r.text), 'kolom Tujuan per kejadian ada (pengumuman)');
  ok(/name="tujuan_monitoring_server_grup"/.test(r.text), 'kolom Tujuan per kejadian ada (monitoring server)');
  ok(/id="tabel-otomatis"/.test(r.text), 'tabel Otomatis Kirim punya id untuk diuji');

  /* ============================================================== 12 */
  console.log('\n== 12) Template “Grup Monitoring Server” ==');
  const tplMon = db.prepare("SELECT * FROM wa_template WHERE kode='grup_monitoring_server'").get();
  ok(!!tplMon, 'template grup_monitoring_server ada');
  ok(/MONITORING SERVER/.test(tplMon.isi) && /\{router\}/.test(tplMon.isi), 'isi template memuat router & status');

  /* ============================================================== 7 */
  console.log('\n== 7) ODP: port ODC induk + port terpakai tidak bisa dipakai lagi ==');
  tok = c.csrf((await c.req('/admin/odp')).text);
  r = await c.post('/admin/odc', { _csrf: tok, kode: 'ODC-01', nama: 'ODC Cikoneng', area_id: String(areaId), port_total: '8' });
  const odc = db.prepare("SELECT * FROM odc WHERE kode='ODC-01'").get();
  ok(!!odc && odc.port_total === 8, 'ODC dengan 8 port dibuat');

  r = await c.post('/admin/odp', {
    _csrf: tok, kode: 'ODP-01', nama: 'ODP Cikoneng', odc_id: String(odc.id), odc_port: '3',
    area_id: String(areaId), kapasitas: '8', koordinat: '-6.917500,107.619100'
  });
  const odp1 = db.prepare("SELECT * FROM odp WHERE kode='ODP-01'").get();
  ok(!!odp1 && odp1.odc_port === 3, 'ODP tersimpan dengan port ODC induk = 3', odp1 && String(odp1.odc_port));

  r = await c.post('/admin/odp', {
    _csrf: tok, kode: 'ODP-02', nama: 'ODP Bentrok', odc_id: String(odc.id), odc_port: '3',
    area_id: String(areaId), kapasitas: '8'
  });
  ok(/sudah dipakai ODP/i.test(loc(r)), 'port ODC 3 tidak bisa dipakai ODP lain', loc(r).slice(0, 140));
  ok(!db.prepare("SELECT id FROM odp WHERE kode='ODP-02'").get(), 'ODP bentrok tidak tersimpan');

  r = await c.post('/admin/odp', {
    _csrf: tok, kode: 'ODP-03', nama: 'ODP Lewat', odc_id: String(odc.id), odc_port: '9',
    area_id: String(areaId), kapasitas: '8'
  });
  ok(/melebihi port total ODC/i.test(loc(r)), 'port melebihi kapasitas ODC ditolak', loc(r).slice(0, 140));

  r = await c.req(`/admin/api/odc-ports?odc_id=${odc.id}`);
  const portOdc = JSON.parse(r.text);
  ok(portOdc.ok && portOdc.terpakai === 1, 'API port ODC melaporkan 1 port terpakai', JSON.stringify({ t: portOdc.terpakai, s: portOdc.tersedia }));
  ok(portOdc.ports.find(p => p.port === 3).terpakai === true, 'port 3 ditandai terpakai (tidak bisa dipilih)');

  /* ============================================================== 5 */
  console.log('\n== 5) Serial modem berhenti langganan terhubung stok pelanggan ==');
  r = await c.req('/admin/inventaris/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/inventaris', {
    _csrf: tok, kode: 'ONT-18', nama: 'ONT ZTE 18', tracking: 'serial', serials: 'SN18AAA,SN18BBB',
    kategori_id: '', brand_id: '', satuan_id: '', gudang_id: '', harga_beli: '250000', harga_jual: '0'
  });
  const itemOnt = db.prepare("SELECT * FROM inventaris_item WHERE kode='ONT-18'").get();
  ok(!!itemOnt && itemOnt.tracking === 'serial', 'barang ONT dengan serial dibuat', itemOnt && itemOnt.tracking);

  // pelanggan baru memakai serial SN18AAA
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Andi 18', telepon: '6281200001801', alamat: 'Jl 18', area_id: String(areaId),
    tanggal_daftar: hariIni, aktif: '1', paket_id: '1', tarif: '100000', jatuh_tempo: '1',
    kode_unik_aktif: '1', kode_unik_manual: '12', serial_number: 'SN18AAA', mt_action: '',
    odp_id: String(odp1.id), port_odp: '1', auto_isolir: '1', maks_hari_isolir: '0',
    koordinat: '-6.918000,107.619100'
  });
  const pelId = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelId);
  ok(pelId > 0 && !!lay, 'pelanggan + layanan dibuat', `pel=${pelId} lay=${lay && lay.id}`);
  ok(lay.serial_number === 'SN18AAA', 'serial ONT tercatat di layanan', lay.serial_number);
  const serialRow = db.prepare("SELECT * FROM inventaris_serial WHERE serial='SN18AAA'").get();
  ok(serialRow && serialRow.status === 'terpasang', 'serial berstatus terpasang', serialRow && serialRow.status);

  r = await c.req('/admin/berhenti-langganan');
  const bhPage = unesc(r.text);
  ok(new RegExp(`data-berhenti-form|f-serial_number`).test(r.text), 'form berhenti punya field serial');
  // serial terpasang harus muncul di halaman (datalist) untuk pelanggan tsb saat edit
  r = await c.req(`/admin/pelanggan/${pelId}`);
  ok(/SN18AAA/.test(unesc(r.text)), 'serial modem terpasang tampil di detail pelanggan');

  /* ============================================================== 1 */
  console.log('\n== 1) Invoice: PPN & tanggal isolir sesuai layanan ==');
  const tokTagihan = c.csrf((await c.req('/admin/tagihan/baru')).text);
  const tglJatuh = '1';
  await c.post('/admin/tagihan', { _csrf: tokTagihan, layanan_id: String(lay.id), periode, jumlah: '100000' });
  const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? ORDER BY id DESC LIMIT 1').get(lay.id);
  ok(!!tag, 'tagihan dibuat', tag && tag.nomor);
  ok(tag.total === 100012, 'total = 100.000 + kode unik 12', String(tag.total));
  r = await c.req(`/admin/tagihan/${tag.id}`);
  const det = unesc(r.text);
  ok(/PPN/.test(det), 'detail invoice menampilkan baris PPN');
  ok(/Tanggal isolir/.test(det), 'detail invoice menampilkan tanggal isolir');
  // Tanggal isolir = jatuh tempo + maks_hari_isolir (0) → sama dengan jatuh tempo.
  ok(/jatuh tempo \+ 0 hari/.test(det.replace(/\s+/g, ' ')), 'tanggal isolir = jatuh tempo + maks hari isolir layanan',
    (/Tanggal isolir[^<]{0,80}/.exec(det.replace(/\s+/g, ' ')) || [])[0] || '');

  /* ============================================================== 4 */
  console.log('\n== 4) Cek tagihan publik → invoice → pembayaran ==');
  r = await c.req(`/cek?kode=${encodeURIComponent(lay.kode)}`);
  const cek = unesc(r.text);
  ok(new RegExp(`/invoice/${encodeURIComponent(tag.nomor)}`).test(cek), 'cek tagihan menaut ke invoice');
  ok(/Bayar/.test(cek), 'ada tombol Bayar pada daftar tagihan');
  const invRes = await fetch(`${BASE}/invoice/${encodeURIComponent(tag.nomor)}`);
  const inv = unesc(await invRes.text());
  ok(invRes.status === 200 && /PPN/.test(inv) && /Tanggal isolir/.test(inv), 'invoice publik memuat PPN & tanggal isolir');
  ok(/kode_unik|Kode unik/.test(inv), 'invoice publik menyebut kode unik');

  /* ============================================================== 9 */
  console.log('\n== 9) Lunas → profil router mengikuti paket (bukan EXPIRED) ==');
  // Paket 1 diberi profil router “10 M”; layanan diberi router + user PPPoE (tanpa koneksi nyata).
  tok = c.csrf((await c.req('/admin/master?tabel=paket')).text);
  await c.post('/admin/master/paket', { _csrf: tok, id: '1', nama: 'tes 10 Mbps', kecepatan_down: '10', kecepatan_up: '10', harga: '100000', aktif: '1', profil_router: '10 M' });
  const paket = db.prepare('SELECT * FROM paket WHERE id=1').get();
  ok(paket.profil_router === '10 M', 'paket punya profil router “10 M”', paket.profil_router);

  r = await c.req('/admin/mikrotik/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/mikrotik', { _csrf: tok, nama: 'RB-18', host: '127.0.0.1', port: '8728', username: 'admin', password: 'x', mode: 'api', aktif: '1' });
  const routerId = Number((/\/admin\/mikrotik\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(routerId > 0, 'router uji tersimpan', String(routerId));
  db.prepare("UPDATE layanan SET mikrotik_id = ?, pppoe_user = 'ckn00001', pppoe_pass = 'uji', profile_router = 'EXPIRED', status = 'isolir' WHERE id = ?")
    .run(routerId, lay.id);
  db.prepare('UPDATE tagihan SET dibayar = total, status = ? WHERE id = ?').run('lunas', tag.id);

  // Profil router tidak bisa dibaca (router tiruan tidak ada) → pesan jujur, tidak mengarang sukses.
  const profilLunas = require('../src/lib/profil-lunas');
  const sinkron = await profilLunas.sinkronProfilLunas(lay.id, { actor: 'uji' });
  ok(sinkron.profil === '10 M', 'profil tujuan = profil paket (10 M), bukan EXPIRED', String(sinkron.profil));
  ok(sinkron.ok === false && /tidak bisa membaca secret|tidak ada di router/i.test(sinkron.message || ''),
    'router tak terjangkau → pesan jujur (tidak mengaku sukses)', String(sinkron.message).slice(0, 120));
  const laySync = db.prepare('SELECT sinkron_pesan FROM layanan WHERE id=?').get(lay.id);
  ok(/Sinkron profil gagal|tidak ada di router|tidak bisa membaca/i.test(laySync.sinkron_pesan || ''),
    'kegagalan dicatat di layanan.sinkron_pesan', String(laySync.sinkron_pesan).slice(0, 90));

  // Tagihan belum lunas → dilewati (tidak menyentuh router).
  db.prepare("UPDATE tagihan SET status='belum', dibayar=0 WHERE id=?").run(tag.id);
  const lewat = await profilLunas.sinkronProfilLunas(lay.id, {});
  ok(lewat.dilewati === true, 'masih ada tagihan belum lunas → sinkron profil dilewati');
  db.prepare('UPDATE tagihan SET status=?, dibayar=total WHERE id=?').run('lunas', tag.id);

  /* ============================================================== 10 */
  console.log('\n== 10) Website status gangguan: detail tiket per no. layanan ==');
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  await c.post('/admin/tiket', {
    _csrf: tok, pelanggan_id: String(pelId), layanan_id: String(lay.id), kategori: 'gangguan',
    judul: 'Internet lambat 18', deskripsi: 'Kecepatan turun sejak pagi', prioritas: 'tinggi'
  });
  const tiket = db.prepare("SELECT * FROM tiket WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1").get(pelId);
  ok(!!tiket, 'tiket gangguan dibuat', tiket && tiket.nomor);
  r = await c.req(`/status?kode=${encodeURIComponent(lay.kode)}`);
  const statusPage = unesc(r.text);
  ok(/Detail tiket untuk/.test(statusPage), 'halaman status menampilkan bagian detail tiket');
  ok(new RegExp(tiket.nomor).test(statusPage), 'tiket pelanggan muncul sesuai no. layanan', tiket.nomor);
  ok(/Kecepatan turun sejak pagi/.test(statusPage), 'keluhan tiket tampil di detail');
  r = await c.req('/status?kode=tidak-ada-999');
  ok(/tidak ditemukan/.test(unesc(r.text)), 'no. layanan salah → pesan jelas');

  /* ============================================================== 14 */
  console.log('\n== 14) Payment gateway: expired(hari) + topup wallet ==');
  r = await c.req('/admin/integrasi/payment');
  ok(/Expired \(hari\)/.test(unesc(r.text)), 'form gateway memakai Expired (hari)');
  ok(!/Expired \(jam\)/.test(unesc(r.text)), 'label Expired (jam) sudah tidak ada');
  const topupInput = /<input[^>]*name="tipe"[^>]*value="topup"[^>]*>/.exec(r.text) || [];
  ok(!!topupInput[0] && !/disabled/.test(topupInput[0]), 'checkbox Topup Wallet AKTIF (tidak disabled)', topupInput[0] || '-');
  const voucherInput = /<input[^>]*name="tipe"[^>]*value="voucher"[^>]*>/.exec(r.text) || [];
  ok(/disabled/.test(voucherInput[0] || ''), 'Voucher Hotspot tetap belum tersedia (jujur)', voucherInput[0] || '-');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, vendor: 'xendit', mode: 'production', api_key: pgv.state.key, callback_token: 'CB-18',
    biaya_admin: '0', expired_hari: '2', status: '1', tipe: ['tagihan', 'topup'], keterangan: 'uji 18'
  });
  const gw = db.prepare("SELECT * FROM payment_gateway WHERE vendor='xendit' ORDER BY id DESC LIMIT 1").get();
  ok(gw.expired_hari === 2, 'expired_hari tersimpan (2 hari)', String(gw.expired_hari));
  await c.post('/admin/integrasi/payment/aktif', { _csrf: tok, aktif: '1' });
  ok(db.prepare("SELECT value FROM settings WHERE key='pg.aktif'").get().value === '1', 'payment gateway diaktifkan');

  r = await c.req('/admin/topup');
  ok(r.status === 200 && /Buat Topup/.test(unesc(r.text)), 'halaman Topup Wallet tersedia');
  tok = c.csrf(r.text);
  const nominal = 20000;
  r = await c.post('/admin/topup', { _csrf: tok, pelanggan_id: String(pelId), nominal: String(nominal), catatan: 'uji' });
  const topup = db.prepare('SELECT * FROM topup_saldo ORDER BY id DESC LIMIT 1').get();
  ok(!!topup && topup.nominal === nominal, 'permintaan topup tercatat', topup && topup.nomor);
  ok(topup.status === 'menunggu', 'status topup menunggu');
  // Invoice gateway dibuat dengan expired 2 hari (172800 detik).
  const buatInv = pgv.state.panggilan.filter(p => p.body && p.body.external_id === topup.nomor).pop();
  ok(!!buatInv && buatInv.body.invoice_duration === 2 * 86400,
    'expired hari dipakai sebagai invoice_duration (2×86400)', buatInv && String(buatInv.body.invoice_duration));

  // topup lunas lewat webhook → saldo bertambah
  const crypto = await import('node:crypto');
  const whBody = { order_id: topup.nomor, status_code: '200', gross_amount: String(nominal), transaction_status: 'settlement', transaction_id: 'trx-topup' };
  const sig = crypto.createHash('sha512').update(`${whBody.order_id}200${whBody.gross_amount}${pgv.state.key}`).digest('hex');
  const kirimWebhookTopup = () => fetch(`${BASE}/webhook/payment/xendit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-callback-token': 'CB-18' },
    body: JSON.stringify({ external_id: topup.nomor, id: 'inv_topup', status: 'PAID', paid_amount: nominal })
  });
  let wh = await kirimWebhookTopup();
  ok(wh.status === 200, 'webhook topup diproses', String(wh.status));
  const topupLunas = db.prepare('SELECT * FROM topup_saldo WHERE id=?').get(topup.id);
  ok(topupLunas.status === 'lunas', 'topup menjadi lunas', topupLunas.status);
  const saldo = db.prepare('SELECT saldo FROM pelanggan WHERE id=?').get(pelId).saldo;
  ok(saldo === nominal, 'saldo pelanggan bertambah sesuai nominal', String(saldo));
  const walletRiwayat = db.prepare('SELECT * FROM wallet_mutasi WHERE pelanggan_id=?').all(pelId);
  ok(walletRiwayat.length === 1 && walletRiwayat[0].jenis === 'masuk', 'riwayat wallet tercatat (masuk)');
  // idempoten
  await kirimWebhookTopup();
  ok(db.prepare('SELECT saldo FROM pelanggan WHERE id=?').get(pelId).saldo === nominal,
    'webhook topup berulang tidak menambah saldo dua kali');

  /* ============================================================== 15 */
  console.log('\n== 15) Jarak ODP terdekat & rekomendasi ==');
  const jarak = require('../src/lib/jarak');
  const j = jarak.jarakMeter('-6.917500,107.619100', '-6.918500,107.619100');
  ok(j > 100 && j < 130, 'jarak 0,001° lintang ≈ 111 m', String(j));
  ok(jarak.formatJarak(850) === '850 m' && /km/.test(jarak.formatJarak(1240)), 'format jarak ramah');
  r = await c.req(`/admin/api/odp-terdekat?koordinat=-6.918000,107.619100&area_id=${areaId}`);
  const terdekat = JSON.parse(r.text);
  ok(terdekat.ok && terdekat.pilihan && terdekat.pilihan.kode === 'ODP-01', 'API merekomendasikan ODP-01',
    JSON.stringify(terdekat.pilihan && terdekat.pilihan.kode));
  ok(terdekat.pilihan.jarak_teks && /\d/.test(terdekat.pilihan.jarak_teks), 'jarak ditampilkan', terdekat.pilihan.jarak_teks);
  const tanpaKoordinat = await jarak.rekomendasi('', {});
  ok(tanpaKoordinat.ok === false && /koordinat/i.test(tanpaKoordinat.alasan || tanpaKoordinat.message || ''),
    'tanpa koordinat → pesan jelas');

  /* ============================================================== 16,17 */
  console.log('\n== 16-17) Peta: data lengkap + warna online/offline ==');
  db.prepare("UPDATE layanan SET koneksi_status='online', koneksi_at=? WHERE id=?").run(hariIni, lay.id);
  r = await c.req('/admin/peta');
  const peta = unesc(r.text);
  ok(r.status === 200 && /Online \(terhubung router\)/.test(peta), 'legenda menjelaskan status online');
  ok(/Tidak terhubung/.test(peta), 'legenda menjelaskan status tidak terhubung');
  const mapJson = (/window\.BILINGNET_MAP = (\{[\s\S]*?\});<\/script>/.exec(r.text) || [])[1];
  ok(!!mapJson, 'data peta dikirim ke klien');
  const mapData = JSON.parse(mapJson);
  const mk = (mapData.markers || []).find(m => m.id === pelId);
  ok(!!mk && mk.online === true && mk.warna === '#22c55e', 'pelanggan online → marker hijau', mk && `${mk.koneksi_status}/${mk.warna}`);
  ok(!!mk && mk.odp === 'ODP-01' && mk.jarak_odp_teks, 'marker memuat ODP & jarak', mk && `${mk.odp}/${mk.jarak_odp_teks}`);
  ok(!!mk && mk.odc === 'ODC-01', 'marker memuat ODC induk', mk && mk.odc);
  db.prepare("UPDATE layanan SET koneksi_status='offline' WHERE id=?").run(lay.id);
  r = await c.req('/admin/peta');
  const mapData2 = JSON.parse((/window\.BILINGNET_MAP = (\{[\s\S]*?\});<\/script>/.exec(r.text) || [])[1]);
  const mk2 = (mapData2.markers || []).find(m => m.id === pelId);
  ok(!!mk2 && mk2.warna === '#ef4444', 'pelanggan offline → marker merah', mk2 && mk2.warna);

  /* ============================================================== 13 */
  console.log('\n== 13) Monitoring server: router tidak terhubung → WA grup monitoring ==');
  // grup monitoring
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const grupRows = db.prepare('SELECT * FROM wa_grup ORDER BY id').all();
  const data = { _csrf: tok };
  grupRows.forEach((g, i) => {
    data[`nama_${g.id}`] = i === 0 ? 'Grup Monitoring Server' : (i === 1 ? 'Grup Pengumuman' : (g.nama || `Grup ${i + 1}`));
    data[`id_${g.id}`] = i === 0 ? '120363025223544990@g.us' : (i === 1 ? '120363025223544991@g.us' : (g.id_grup || ''));
    data[`tujuan_${g.id}`] = i === 0 ? 'monitoring-server' : (i === 1 ? 'pengumuman' : (g.tujuan || 'semua'));
    data[`status_${g.id}`] = '1';
  });
  await c.post('/admin/integrasi/whatsapp/grup', data);
  ok(db.prepare("SELECT tujuan FROM wa_grup ORDER BY id LIMIT 1").get().tujuan === 'monitoring-server',
    'grup pertama bertujuan monitoring-server');
  db.prepare("UPDATE settings SET value='1' WHERE key='wa.otomatis.monitoring_server_grup'").run();

  r = await c.req('/admin/monitoring-server');
  ok(r.status === 200 && /Monitoring Server/.test(unesc(r.text)), 'halaman Monitoring Server tersedia');
  tok = c.csrf(r.text);

  wa.state.terkirim.length = 0;
  const monitoring = require('../src/lib/monitoring');
  const hasil = await monitoring.periksa({ paksa: true, oleh: 'uji' });
  ok(hasil.ok === true, 'pemeriksaan router dijalankan', String(hasil.message));
  ok(hasil.hasil.length >= 1, 'ada router diperiksa', String(hasil.hasil.length));
  ok(db.prepare('SELECT status FROM mikrotik WHERE id=?').get(routerId).status === 'offline',
    'router tak terjangkau ditandai offline (hasil nyata, bukan asumsi)');
  const waMon = wa.state.terkirim.filter(m => m.to === '120363025223544990@g.us');
  ok(waMon.length >= 1, 'WhatsApp dikirim ke grup Monitoring Server', String(waMon.length));
  ok(waMon.length >= 1 && /MONITORING SERVER/.test(waMon[0].body || ''), 'isi memakai template grup monitoring server',
    (waMon[0] || {}).body?.slice(0, 90));
  ok(waMon.length >= 1 && /RB-18/.test(waMon[0].body || ''), 'nama router masuk ke pesan');
  ok(waMon.length >= 1 && !/\{[a-z_]+\}/.test(waMon[0].body || ''), 'tidak ada variabel tersisa');
  r = await c.req('/admin/monitoring-server');
  ok(/Tidak terhubung/.test(unesc(r.text)), 'halaman menampilkan status tidak terhubung');
  // sakelar monitooring off
  tok = c.csrf(r.text);
  await c.post('/admin/monitoring-server', { _csrf: tok, aktif: '0', interval_menit: '10', ulang_menit: '60', otomatis: '1' });
  const off = await monitoring.periksa({});
  ok(off.dilewati === true, 'monitoring nonaktif → pemeriksaan dilewati');
  await c.post('/admin/monitoring-server', { _csrf: tok, aktif: '1', interval_menit: '10', ulang_menit: '60', otomatis: '1' });

  /* ============================================================== 3 */
  console.log('\n== 3) Kirim pesan WhatsApp dari aksi (pengumuman) ==');
  wa.state.terkirim.length = 0;
  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  const dataAuto = { _csrf: tok, pengingat_hari: '3', grup_aktif: '1' };
  for (const key of ['pengumuman', 'monitoring_server_grup', 'tagihan_baru', 'berhenti_langganan_grup']) {
    dataAuto[`otomatis_${key}`] = '1';
    dataAuto[`tpl_${key}`] = key === 'monitoring_server_grup' ? 'grup_monitoring_server' : key;
    dataAuto[`tujuan_${key}`] = key === 'monitoring_server_grup' ? 'monitoring-server' : 'pengumuman';
  }
  await c.post('/admin/integrasi/whatsapp/template/otomatis', dataAuto);
  ok(db.prepare("SELECT value FROM settings WHERE key='wa.otomatis.pengumuman'").get().value === '1', 'otomatis pengumuman tersimpan');
  ok(db.prepare("SELECT value FROM settings WHERE key='wa.tujuan.pengumuman'").get().value === 'pengumuman',
    'tujuan per kejadian tersimpan', db.prepare("SELECT value FROM settings WHERE key='wa.tujuan.pengumuman'").get().value);
  const notif = require('../src/lib/notif');
  const peng = await notif.eventPengumuman({ pesan: 'Pemeliharaan jaringan malam ini', keGrup: true, paksa: true });
  ok(peng.ok && peng.terkirim >= 1, 'pengumuman terkirim ke grup', peng.message);
  ok(wa.state.terkirim.some(m => /Pemeliharaan jaringan malam ini/.test(m.body || '')), 'isi pengumuman masuk ke pesan');

  /* ============================================================== 6 */
  console.log('\n== 6) Hapus pelanggan ikut menghapus Berhenti Langganan ==');
  r = await c.req('/admin/berhenti-langganan');
  tok = c.csrf(r.text);
  await c.post('/admin/berhenti-langganan', {
    _csrf: tok, no_layanan: lay.kode, layanan_id: String(lay.id), pelanggan_id: String(pelId),
    nama: 'Andi 18', alamat: 'Jl 18', no_wa: '081200001801', alasan: 'Uji hapus pelanggan',
    modem_diambil: 'belum', tanggal: hariIni, status: 'berhenti', nonaktifkan_layanan: '0', kirim_wa: '0'
  });
  const bhRow = db.prepare('SELECT * FROM berhenti_langganan ORDER BY id DESC LIMIT 1').get();
  ok(!!bhRow && bhRow.pelanggan_id === pelId, 'data berhenti langganan dibuat untuk pelanggan', bhRow && String(bhRow.pelanggan_id));

  r = await c.req(`/admin/pelanggan/${pelId}/hapus`);
  const dialog = unesc(r.text);
  ok(/Data Berhenti Langganan/.test(dialog), 'dialog hapus menyebut data berhenti langganan');
  const alasan = 'Uji otomatis hapus';
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pelanggan/${pelId}/hapus`, { _csrf: tok, alasan, force: '1' });
  ok(r.status === 302, 'hapus pelanggan dijalankan', loc(r).slice(0, 120));
  ok(!db.prepare('SELECT id FROM pelanggan WHERE id=?').get(pelId), 'pelanggan terhapus');
  ok(!db.prepare('SELECT id FROM berhenti_langganan WHERE id=?').get(bhRow.id),
    'data berhenti langganan pelanggan ikut terhapus');
  ok(!db.prepare('SELECT id FROM berhenti_langganan WHERE no_layanan=?').get(lay.kode),
    'tidak ada sisa data berhenti langganan dengan no. layanan tersebut');

  /* ============================================================== 18 */
  console.log('\n== 18) Favicon memakai logo billing ==');
  let fav = await fetch(`${BASE}/assets/favicon.svg`, { redirect: 'manual' });
  ok([200, 302].includes(fav.status), 'favicon bisa diakses', String(fav.status));
  if (fav.status === 200) {
    ok(/image\/svg\+xml/.test(fav.headers.get('content-type') || ''), 'favicon berupa SVG saat logo kosong');
  }
  tok = c.csrf((await c.req('/admin/pengaturan')).text);
  await c.post('/admin/pengaturan/logo', { _csrf: tok, logo: 'https://contoh.id/logo-billing.png', logo_aktif: '1', logo_tinggi: '46' });
  fav = await fetch(`${BASE}/assets/favicon.svg`, { redirect: 'manual' });
  ok(fav.status === 302 && /logo-billing\.png/.test(fav.headers.get('location') || ''),
    'logo billing aktif → favicon mengarah ke logo tersebut', `${fav.status} ${fav.headers.get('location')}`);
  const ico = await fetch(`${BASE}/favicon.ico`, { redirect: 'manual' });
  ok(ico.status === 302, '/favicon.ico juga memakai logo billing', String(ico.status));

  await wa.close(); await pgv.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

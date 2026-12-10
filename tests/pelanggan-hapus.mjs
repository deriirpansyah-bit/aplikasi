// Uji 3 permintaan pada data pelanggan:
//  1) Hapus pelanggan menghapus layanan, invoice, tiket, pembayaran, secret di
//     router, riwayat terkait, dan menonaktifkan + melepas akun portal.
//  2) Serial number modem terpasang tampil (data dari form pasang baru) +
//     pengaturan pergantian modem yang terhubung ke aset serial number.
//  3) Jumlah isolir pelanggan, dan seluruh data isolir saat diklik.
//
// Butuh DB bersih di luar folder app + router Mikrotik tiruan (API biner):
//   BC_DATA_DIR=.../.thp TEST_BASE=http://127.0.0.1:5501 node tests/pelanggan-hapus.mjs
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rosApi = require('../src/integrations/routeros-api.js');

const B = process.env.TEST_BASE || 'http://127.0.0.1:5501';
if (!process.env.BC_DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;
const API_PORT = Number(process.env.FAKE_API_PORT || 22811);

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* --------------------------------------------- router Mikrotik tiruan */
function startFakeRouter(port) {
  const state = {
    dihapus: [],
    secrets: [{ id: '*1', name: 'bukan-milik-siapa', password: 'x', service: 'pppoe', profile: 'default', disabled: 'false' }]
  };
  const server = net.createServer((socket) => {
    const parser = new rosApi.SentenceParser();
    const send = (words) => { if (!socket.destroyed) socket.write(rosApi.encodeSentence(words)); };
    const attrsOf = (words) => {
      const at = {};
      for (const w of words.slice(1)) {
        if (w.charAt(0) !== '=') continue;
        const eq = w.indexOf('=', 1);
        if (eq > 0) at[w.slice(1, eq)] = w.slice(eq + 1);
      }
      return at;
    };
    socket.on('data', (chunk) => {
      for (const words of parser.push(chunk)) {
        const cmd = words[0];
        const a = attrsOf(words);
        if (cmd === '/login') { send(['!done']); continue; }
        if (cmd === '/system/resource/print') {
          send(['!re', '=version=7.16.2 (stable)', '=uptime=2d', '=board-name=CCR-Fake']);
          send(['!done']); continue;
        }
        if (cmd === '/system/identity/print') { send(['!re', '=name=RB-HAPUS']); send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') {
          for (const r of state.secrets) {
            send(['!re', `=.id=${r.id}`, `=name=${r.name}`, `=password=${r.password}`, `=service=${r.service}`,
              `=profile=${r.profile}`, `=disabled=${r.disabled}`]);
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/remove') {
          const idx = state.secrets.findIndex(r => r.id === a['.id']);
          if (idx < 0) { send(['!trap', '=message=no such item']); send(['!done']); continue; }
          state.dihapus.push(state.secrets[idx].name);
          state.secrets.splice(idx, 1);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/add') {
          const id = '*' + (state.secrets.length + 1);
          state.secrets.push({ id, name: a.name, password: a.password || '', service: 'pppoe', profile: a.profile || 'default', disabled: a.disabled || 'false' });
          send(['!done', `=ret=${id}`]); continue;
        }
        if (cmd === '/ppp/secret/set') {
          const found = state.secrets.find(r => r.id === a['.id']);
          if (!found) { send(['!trap', '=message=no such item']); send(['!done']); continue; }
          Object.assign(found, a);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') {
          ['default', 'EXPIRED', '15-mbps'].forEach(n => send(['!re', `=name=${n}`]));
          send(['!done']); continue;
        }
        send(['!trap', `=message=no such command: ${cmd}`]);
        send(['!done']);
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({
    server, state, close: () => new Promise((x) => server.close(x))
  })));
}

/* -------------------------------------------------------------- klien HTTP */
function client() {
  const jar = new Map();
  const cookieHeader = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(path, opt = {}) {
    const res = await fetch(B + path, { ...opt, headers: { ...(opt.headers || {}), cookie: cookieHeader() }, redirect: 'manual' });
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) {
      const m = /^([^=]+)=([^;]*)/.exec(c);
      if (!m) continue;
      if (m[2] === '' || /expires=thu, 01 jan 1970/i.test(c)) jar.delete(m[1]);
      else jar.set(m[1], m[2]);
    }
    return { status: res.status, text: await res.text(), loc: decodeURIComponent(res.headers.get('location') || '') };
  }
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  const csrf = (html) => (/_csrf" value="([^"]+)"/.exec(html) || [])[1];
  return { req, post, csrf, jar };
}

const hari = new Date().toISOString().slice(0, 10);
const periode = hari.slice(0, 7);

async function run() {
  const fake = await startFakeRouter(API_PORT);
  const admin = client();
  ok((await admin.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let dash = await admin.req('/admin');
  let tok = admin.csrf(dash.text);
  ok(!!tok, 'CSRF terbaca');

  /* data master */
  const paket = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get();
  // DB baru belum punya area → tes membuatnya sendiri (kode area = awalan no. layanan).
  let area = db.prepare('SELECT id FROM area ORDER BY id LIMIT 1').get();
  if (!area) {
    area = { id: db.prepare("INSERT INTO area (kode_area, nama, aktif) VALUES ('UJI','Area Uji',1)").run().lastInsertRowid };
  }
  const statusAktif = db.prepare("SELECT id FROM status_pelanggan WHERE lower(nama)='aktif'").get()
    || db.prepare('SELECT id FROM status_pelanggan ORDER BY id LIMIT 1').get();

  // router tiruan
  const devId = db.prepare(`INSERT INTO mikrotik (nama, host, port, api_port, username, password, mode, aktif)
    VALUES ('ROUTER-HAPUS','127.0.0.1',?,443,'admin','admin','api',1)`).run(API_PORT).lastInsertRowid;

  /* barang ONT ber-serial + 3 unit stok */
  const itemId = db.prepare(`INSERT INTO inventaris_item (kode, nama, stok, hpp, tracking, is_ont, aktif, created_at)
    VALUES ('ONT-T','ONT Test Hapus',3,300000,'serial',1,1,?)`).run(new Date().toISOString()).lastInsertRowid;
  for (const sn of ['SN-AWAL-001', 'SN-GANTI-002', 'SN-LAIN-003']) {
    db.prepare(`INSERT INTO inventaris_serial (item_id, serial, status, tanggal_masuk, created_at)
      VALUES (?,?, 'tersedia', ?, ?)`).run(itemId, sn, hari, new Date().toISOString());
  }

  /* ------------------------------- 2a) pasang baru dengan serial modem */
  console.log('\n== 2) Serial modem pada data pelanggan ==');
  let r = await admin.req('/admin/pelanggan/baru');
  ok(r.status === 200, 'form pelanggan baru 200', String(r.status));
  tok = admin.csrf(r.text);
  const pppoe = 'uji-modem-1';
  r = await admin.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Modem', telepon: '628123450001', email: 'modem@contoh.id',
    alamat: 'Jl. Uji 1', area_id: String(area.id), status_id: String(statusAktif.id), tanggal_daftar: hari,
    paket_id: String(paket.id), tarif: '150000', jatuh_tempo: '10', pppoe_user: pppoe, pppoe_pass: 'rahasia',
    mikrotik_id: String(devId), serial_number: 'SN-AWAL-001', kode_unik_aktif: '1', aktif: '1'
  });
  ok(r.status === 200 || r.status === 302, 'pelanggan baru disimpan', r.loc);
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Pelanggan Modem'").get();
  ok(!!pel, 'pelanggan tersimpan');
  if (!pel) { await fake.close(); process.exit(1); }
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ?').get(pel.id);
  ok(!!lay, 'layanan tersimpan');
  ok(lay.serial_number === 'SN-AWAL-001', 'serial modem tersimpan pada layanan', lay.serial_number);
  const ser = db.prepare("SELECT * FROM inventaris_serial WHERE serial='SN-AWAL-001'").get();
  ok(ser.status === 'terpasang' && Number(ser.layanan_id) === Number(lay.id), 'serial → aset serial number (terpasang)',
    JSON.stringify({ s: ser.status, l: ser.layanan_id }));
  ok(db.prepare('SELECT COUNT(*) AS c FROM modem_riwayat WHERE pelanggan_id = ?').get(pel.id).c === 1,
    'riwayat pemasangan modem tercatat');

  r = await admin.req(`/admin/pelanggan/${pel.id}`);
  ok(r.status === 200, 'detail pelanggan 200', String(r.status));
  ok(/Serial Number Modem/.test(r.text), 'panel Serial Number Modem ada');
  ok(/SN-AWAL-001/.test(r.text), 'serial modem tampil di data pelanggan');
  ok(/Pengaturan Pergantian Modem/.test(r.text), 'pengaturan pergantian modem ada');
  ok(/dl-serial-aset/.test(r.text) && /SN-GANTI-002/.test(r.text), 'pilihan serial dari stok aset tersedia');
  ok(/Akun User Portal/.test(r.text), 'panel akun user portal ada');
  ok(/Data Isolir/.test(r.text), 'panel data isolir ada');
  ok(/Jumlah isolir|kali isolir/.test(r.text), 'angka jumlah isolir tampil');
  tok = admin.csrf(r.text);

  /* ------------------------------- 2b) ganti modem (stok ikut bergerak) */
  const stokAwal = db.prepare('SELECT stok FROM inventaris_item WHERE id = ?').get(itemId).stok;
  r = await admin.post(`/admin/pelanggan/${pel.id}/ganti-modem`, {
    _csrf: tok, layanan_id: String(lay.id), serial_baru: 'SN-GANTI-002', alasan: 'Modem rusak'
  });
  ok(/Modem diganti/.test(r.loc), 'ganti modem berhasil', r.loc);
  const lay2 = db.prepare('SELECT * FROM layanan WHERE id = ?').get(lay.id);
  ok(lay2.serial_number === 'SN-GANTI-002', 'layanan memakai serial baru', lay2.serial_number);
  const lama = db.prepare("SELECT * FROM inventaris_serial WHERE serial='SN-AWAL-001'").get();
  ok(lama.status === 'tersedia' && !lama.layanan_id, 'serial lama kembali ke stok aset');
  const baru = db.prepare("SELECT * FROM inventaris_serial WHERE serial='SN-GANTI-002'").get();
  ok(baru.status === 'terpasang' && Number(baru.layanan_id) === Number(lay.id), 'serial baru terpasang di aset');
  ok(db.prepare('SELECT stok FROM inventaris_item WHERE id = ?').get(itemId).stok === stokAwal,
    'stok aset tetap seimbang (lepas + pasang)', String(db.prepare('SELECT stok FROM inventaris_item WHERE id = ?').get(itemId).stok));
  ok(db.prepare('SELECT COUNT(*) AS c FROM stok_mutasi WHERE item_id = ?').get(itemId).c >= 2, 'mutasi stok tercatat');
  ok(db.prepare('SELECT COUNT(*) AS c FROM modem_riwayat WHERE pelanggan_id = ?').get(pel.id).c === 2, 'riwayat ganti modem tercatat');

  // serial yang masih terpasang di layanan pelanggan LAIN harus ditolak
  const pelLain = db.prepare(`INSERT INTO pelanggan (kode, nama, tanggal_daftar, aktif) VALUES ('hps009','Pelanggan Lain',?,1)`)
    .run(hari).lastInsertRowid;
  const layLain = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, tarif, tanggal_aktif, status)
    VALUES ('uji-lain',?,150000,?,'aktif')`).run(pelLain, hari).lastInsertRowid;
  require('../src/lib/ont-stok.js').pasangSerial({ id: layLain, pelanggan_id: pelLain, kode: 'uji-lain' }, 'SN-LAIN-003', 'tester');
  r = await admin.post(`/admin/pelanggan/${pel.id}/ganti-modem`, {
    _csrf: tok, layanan_id: String(lay.id), serial_baru: 'SN-LAIN-003'
  });
  ok(/masih terpasang/i.test(r.loc), 'ganti modem dengan serial milik pelanggan lain ditolak', r.loc);
  ok(db.prepare('SELECT serial_number FROM layanan WHERE id = ?').get(lay.id).serial_number === 'SN-GANTI-002',
    'serial layanan tidak berubah setelah penolakan');

  /* ------------------------------- 3) jumlah isolir + halaman data isolir */
  console.log('\n== 3) Jumlah isolir & semua data isolir ==');
  const isolir = require('../src/lib/isolir-riwayat.js');
  isolir.catat({ layanan: lay2, jenis: 'isolir', alasan: 'Auto isolir uji', profil: 'EXPIRED', hasil: 'ok', user: 'tester' });
  isolir.catat({ layanan: lay2, jenis: 'buka', alasan: 'Lunas', profil: '15-mbps', hasil: 'ok', user: 'tester' });
  isolir.catat({ layanan: lay2, jenis: 'isolir', alasan: 'Auto isolir uji ke-2', profil: 'EXPIRED', hasil: 'ok', user: 'tester' });
  ok(db.prepare("SELECT COUNT(*) AS c FROM isolir_riwayat WHERE pelanggan_id = ? AND jenis='isolir'").get(pel.id).c === 2,
    'riwayat isolir tercatat (2 kali)');

  r = await admin.req(`/admin/pelanggan/${pel.id}`);
  ok(/2<\/strong><span>kali isolir/.test(r.text), 'angka jumlah isolir = 2 di detail pelanggan');
  ok(new RegExp(`/admin/pelanggan/${pel.id}/isolir`).test(r.text), 'tautan ke semua data isolir ada');

  r = await admin.req(`/admin/pelanggan/${pel.id}/isolir`);
  ok(r.status === 200, 'halaman semua data isolir 200', String(r.status));
  ok(/Semua Data Isolir/.test(r.text), 'judul halaman data isolir');
  ok(/Auto isolir uji/.test(r.text) && /Auto isolir uji ke-2/.test(r.text), 'kedua kejadian isolir tampil');
  ok(/Buka isolir/.test(r.text) && /Lunas/.test(r.text), 'kejadian buka isolir tampil');
  ok(/Durasi isolir/.test(r.text) && /hari/.test(r.text), 'durasi isolir dihitung');

  // isolir lewat ubah status layanan juga tercatat
  r = await admin.post(`/admin/layanan/${lay.id}/status`, { _csrf: tok, status: 'isolir' });
  ok(r.status === 302, 'ubah status layanan → isolir', String(r.status));
  ok(db.prepare("SELECT COUNT(*) AS c FROM isolir_riwayat WHERE pelanggan_id = ? AND jenis='isolir'").get(pel.id).c === 3,
    'isolir manual ikut tercatat');
  await admin.post(`/admin/layanan/${lay.id}/status`, { _csrf: tok, status: 'aktif' });

  // daftar pelanggan menampilkan serial + jumlah isolir
  r = await admin.req('/admin/pelanggan');
  ok(/SN-GANTI-002/.test(r.text), 'daftar pelanggan menampilkan serial modem');
  ok(/3×/.test(r.text) || /num-link/.test(r.text), 'daftar pelanggan menampilkan jumlah isolir');

  /* ---------------------- 1) akun portal + hapus pelanggan (cascade) */
  console.log('\n== 1) Akun portal & hapus pelanggan ==');
  r = await admin.req(`/admin/pelanggan/${pel.id}`);
  tok = admin.csrf(r.text);
  r = await admin.post(`/admin/pelanggan/${pel.id}/akun`, {
    _csrf: tok, username: 'pelangganmodem', password: 'sandiportal', judul: 'lain'
  });
  ok(/Akun portal dibuat/.test(r.loc), 'akun portal dibuat', r.loc);
  const akun = db.prepare("SELECT * FROM pelanggan_akun WHERE username='pelangganmodem'").get();
  ok(!!akun && akun.aktif === 1 && Number(akun.pelanggan_id) === Number(pel.id), 'akun terhubung ke pelanggan');

  // login portal benar-benar bekerja
  const portal = client();
  r = await portal.post('/portal/masuk', { username: 'pelangganmodem', password: 'sandiportal' });
  ok(r.status === 302 && /\/portal$/.test(r.loc), 'login portal berhasil', r.loc);
  r = await portal.req('/portal');
  ok(r.status === 200 && /Halo, Pelanggan Modem/.test(r.text), 'dashboard portal menampilkan pelanggan');
  ok(/SN-GANTI-002/.test(r.text), 'portal menampilkan serial modem');
  ok(/Jumlah isolir/.test(r.text), 'portal menampilkan jumlah isolir');

  // tagihan + pembayaran + tiket supaya cascade teruji
  const tag = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, dibayar, jatuh_tempo, status, created_at)
    VALUES ('INV-HPS-1',?,?,?,150000,150000,0,?,'belum',?)`).run(pel.id, lay.id, periode, hari, new Date().toISOString()).lastInsertRowid;
  const tag2 = db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, total, dibayar, jatuh_tempo, status, paid_at, created_at)
    VALUES ('INV-HPS-2',?,?,?,150000,150000,150000,?,'lunas',?,?)`).run(pel.id, lay.id, '2026-01', hari, hari, new Date().toISOString()).lastInsertRowid;
  const byr = db.prepare(`INSERT INTO pembayaran (tagihan_id, pelanggan_id, tanggal, jumlah, status, created_at)
    VALUES (?,?,?,150000,'lunas',?)`).run(tag2, pel.id, hari, new Date().toISOString()).lastInsertRowid;
  db.prepare(`INSERT INTO keuangan (tanggal, jenis, kategori, nominal, keterangan, ref_tipe, ref_id, sumber, created_at)
    VALUES (?, 'masuk', 'tagihan', 150000, 'Pembayaran INV-HPS-2', 'tagihan', ?, 'tagihan', ?)`).run(hari, tag2, new Date().toISOString());
  db.prepare(`INSERT INTO fee_sales (tagihan_id, layanan_id, pelanggan_id, periode, dasar, fee_tipe, fee_nilai, fee_total, created_at)
    VALUES (?,?,?,?, 150000, 'persen', 5, 7500, ?)`).run(tag2, lay.id, pel.id, '2026-01', new Date().toISOString());
  const nowIso = new Date().toISOString();
  const tiketId = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, judul, deskripsi, kategori, status, prioritas, created_at, updated_at)
    VALUES ('TKT-HPS-1',?,?,'Internet mati','uji cascade','gangguan','baru','normal',?,?)`).run(pel.id, lay.id, nowIso, nowIso).lastInsertRowid;
  db.prepare(`INSERT INTO tiket_komentar (tiket_id, user_nama, isi, created_at) VALUES (?,?,?,?)`)
    .run(tiketId, 'admin', 'komentar uji', new Date().toISOString());
  db.prepare(`INSERT INTO pemakaian (layanan_id, periode, pakai_gb, diambil_at) VALUES (?,?,?,?)`)
    .run(lay.id, periode, 12.5, nowIso);
  db.prepare(`INSERT INTO penjualan (nomor, tanggal, pelanggan_id, layanan_id, nilai, fee_total, created_at)
    VALUES ('PJ-HPS-1',?,?,?,150000,7500,?)`).run(hari, pel.id, lay.id, new Date().toISOString());
  // secret di router nyata (user PPPoE pelanggan ini)
  fake.state.secrets.push({ id: '*9', name: pppoe, password: 'rahasia', service: 'pppoe', profile: 'default', disabled: 'false' });

  const ring = require('../src/lib/hapus-pelanggan.js').rangkuman(pel.id);
  // 2 tiket = 1 tiket gangguan buatan tes + 1 tiket pasang baru otomatis
  // (dibuat saat pelanggan baru disimpan — fitur Monitoring Tiket Pasang Baru).
  ok(ring.jumlah.layanan === 1 && ring.jumlah.tagihan === 2 && ring.jumlah.tiket === 2
    && ring.jumlah.pembayaran === 1 && ring.jumlah.akun === 1, 'rangkuman data terkait benar', JSON.stringify(ring.jumlah));
  ok(db.prepare("SELECT COUNT(*) AS c FROM tiket WHERE pelanggan_id = ? AND kategori = 'pemasangan'").get(pel.id).c === 1,
    'tiket pasang baru otomatis ikut terhitung di ringkasan hapus');

  r = await admin.req(`/admin/pelanggan/${pel.id}/hapus`);
  ok(r.status === 200, 'halaman konfirmasi hapus 200', String(r.status));
  ok(/Hapus customer\?/.test(r.text), 'judul dialog “Hapus customer?”');
  ok(/Hapus customer akan menghapus layanan, invoice, tiket, pembayaran, dan riwayat terkait/.test(r.text),
    'peringatan lengkap sesuai referensi');
  ok(/dinonaktifkan dan dilepas/.test(r.text), 'peringatan akun portal dinonaktifkan & dilepas');
  ok(/Total layanan terdeteksi/.test(r.text), 'teks “Total layanan terdeteksi”');
  ok(/name="alasan"/.test(r.text) && /Pindah alamat/.test(r.text), 'pilihan alasan hapus ada');
  ok(/Ya, hapus customer/.test(r.text) && /Batal/.test(r.text), 'tombol Ya/Batal ada');
  ok(new RegExp(pppoe).test(r.text), 'user PPPoE yang akan dihapus ditampilkan');
  tok = admin.csrf(r.text);

  // tanpa alasan → ditolak
  r = await admin.post(`/admin/pelanggan/${pel.id}/hapus`, { _csrf: tok });
  ok(/alasan/i.test(r.loc), 'hapus tanpa alasan ditolak', r.loc);

  r = await admin.post(`/admin/pelanggan/${pel.id}/hapus`, { _csrf: tok, alasan: 'Berhenti berlangganan' });
  ok(/dihapus/.test(r.loc), 'hapus pelanggan berhasil', r.loc);
  ok(!db.prepare('SELECT id FROM pelanggan WHERE id = ?').get(pel.id), 'pelanggan terhapus');
  ok(!db.prepare('SELECT id FROM layanan WHERE pelanggan_id = ?').get(pel.id), 'layanan terhapus');
  ok(!db.prepare('SELECT id FROM tagihan WHERE pelanggan_id = ?').get(pel.id), 'invoice terhapus');
  ok(!db.prepare('SELECT id FROM pembayaran WHERE pelanggan_id = ?').get(pel.id), 'pembayaran terhapus');
  ok(!db.prepare('SELECT id FROM tiket WHERE pelanggan_id = ?').get(pel.id), 'tiket terhapus');
  ok(!db.prepare('SELECT id FROM tiket_komentar WHERE tiket_id = ?').get(tiketId), 'komentar tiket terhapus');
  ok(!db.prepare('SELECT id FROM pemakaian WHERE layanan_id = ?').get(lay.id), 'pemakaian terhapus');
  ok(!db.prepare('SELECT id FROM penjualan WHERE pelanggan_id = ?').get(pel.id), 'penjualan terhapus');
  ok(!db.prepare('SELECT id FROM fee_sales WHERE pelanggan_id = ?').get(pel.id), 'fee sales terhapus');
  ok(!db.prepare('SELECT id FROM isolir_riwayat WHERE pelanggan_id = ?').get(pel.id), 'riwayat isolir pelanggan dibersihkan');
  ok(!db.prepare('SELECT id FROM modem_riwayat WHERE pelanggan_id = ?').get(pel.id), 'riwayat modem pelanggan dibersihkan');
  ok(!db.prepare("SELECT id FROM keuangan WHERE ref_tipe='tagihan' AND ref_id IN (?,?)").get(tag, tag2),
    'kas hasil pembayaran dibalik');
  ok(fake.state.dihapus.includes(pppoe), 'secret PPPoE dihapus di router', fake.state.dihapus.join(','));
  ok(fake.state.secrets.some(x => x.name === 'bukan-milik-siapa'), 'secret router lain tidak tersentuh');

  const akunSetelah = db.prepare("SELECT * FROM pelanggan_akun WHERE username='pelangganmodem'").get();
  ok(!!akunSetelah, 'akun portal TETAP ada (tidak dihapus)');
  ok(akunSetelah.aktif === 0, 'akun portal dinonaktifkan');
  ok(akunSetelah.pelanggan_id == null, 'akun portal dilepas dari pelanggan');

  // baris serial sudah kembali ke stok & tidak menunjuk pelanggan
  const serAkhir = db.prepare("SELECT * FROM inventaris_serial WHERE serial='SN-GANTI-002'").get();
  ok(serAkhir.status === 'tersedia' && !serAkhir.layanan_id && !serAkhir.pelanggan_id,
    'serial modem kembali ke stok aset saat pelanggan dihapus');

  // portal tidak bisa login lagi
  const portal2 = client();
  r = await portal2.post('/portal/masuk', { username: 'pelangganmodem', password: 'sandiportal' });
  ok(/nonaktif|tidak terhubung/i.test(r.text), 'login portal ditolak setelah pelanggan dihapus');
  ok(r.status === 200, 'halaman login menampilkan alasan penolakan');

  // audit tercatat
  ok(db.prepare("SELECT COUNT(*) AS c FROM log_aktivitas WHERE aksi='hapus pelanggan'").get().c >= 1, 'audit hapus pelanggan tercatat');
  ok(db.prepare("SELECT COUNT(*) AS c FROM catatan_perubahan WHERE entitas='pelanggan' AND aksi='hapus'").get().c >= 1,
    'catatan perubahan hapus tersimpan');

  // hapus pelanggan tanpa layanan tetap aman
  const pel2 = db.prepare(`INSERT INTO pelanggan (kode, nama, tanggal_daftar, aktif) VALUES ('hps002','Tanpa Layanan',?,1)`)
    .run(hari).lastInsertRowid;
  r = await admin.req(`/admin/pelanggan/${pel2}/hapus`);
  ok(r.status === 200, 'halaman hapus pelanggan tanpa layanan 200', String(r.status));
  tok = admin.csrf(r.text);
  r = await admin.post(`/admin/pelanggan/${pel2}/hapus`, { _csrf: tok, alasan: 'Duplikat data' });
  ok(!db.prepare('SELECT id FROM pelanggan WHERE id = ?').get(pel2), 'pelanggan tanpa layanan terhapus');

  await fake.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal: ' + errors.join(' | ')); process.exit(1); }
}

run().catch((err) => { console.error(err); process.exit(1); });

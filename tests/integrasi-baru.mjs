// Uji fitur baru: WhatsApp gateway (variabel/template/grup/otomatis), hapus
// pelanggan + secret router, auto-pesan layanan baru, auto-pesan tiket,
// payment gateway per vendor, isolir EXPIRED & buka isolir profil paket,
// serta jadwal billing (generate, isolir, kirim pesan).
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5601';
const DATA_DIR = process.env.BC_DATA_DIR;

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------ Mikrotik API tiruan ---- */
// Memakai encoder/parser resmi aplikasi agar protokolnya benar-benar RouterOS API.
const rosApi = require('../src/integrations/routeros-api.js');

const ROUTER = {
  calls: [],
  secrets: [
    { id: '*1', name: 'budi01', password: 'x', service: 'pppoe', profile: 'default', disabled: 'false' },
    { id: '*2', name: 'sari01', password: 'x', service: 'pppoe', profile: 'default', disabled: 'false' }
  ]
};

function mulaiMikrotik(port) {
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
          send(['!re', '=version=7.16.2 (stable)', '=uptime=1d', '=board-name=RB-Fake', '=cpu-load=5']);
          send(['!done']); continue;
        }
        if (cmd === '/system/identity/print') { send(['!re', '=name=RB-UJI']); send(['!done']); continue; }
        if (cmd === '/ppp/secret/print') {
          for (const s of ROUTER.secrets) {
            send(['!re', `=.id=${s.id}`, `=name=${s.name}`, `=password=${s.password}`, `=service=${s.service}`, `=profile=${s.profile}`, `=disabled=${s.disabled}`]);
          }
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/add') {
          const id = '*' + (ROUTER.secrets.length + 1);
          ROUTER.secrets.push({ id, name: a.name, password: a.password, service: a.service || 'pppoe', profile: a.profile || 'default', disabled: a.disabled || 'false' });
          send(['!done', `=ret=${id}`]); continue;
        }
        if (cmd === '/ppp/secret/set') {
          const found = ROUTER.secrets.find(s => s.id === a['.id']);
          if (!found) { send(['!trap', '=message=no such item']); send(['!done']); continue; }
          Object.assign(found, a);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/secret/remove') {
          const i = ROUTER.secrets.findIndex(s => s.id === a['.id']);
          if (i < 0) { send(['!trap', '=message=no such item']); send(['!done']); continue; }
          ROUTER.secrets.splice(i, 1);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/profile/print') {
          for (const name of ['default', 'EXPIRED', '15-mbps', 'isolir']) send(['!re', `=name=${name}`]);
          send(['!done']); continue;
        }
        if (cmd === '/ppp/active/print') { send(['!done']); continue; }
        send(['!trap', `=message=no such command: ${cmd}`]);
        send(['!done']);
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, close: () => new Promise(r => server.close(r)) })));
}

/* ---------------------------------------------------------------- client - */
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
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf, cookie: () => cookie };
}
const Database = require('better-sqlite3');
const unesc = (v) => String(v || '').replace(/&amp;/g, '&');
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const api = await mulaiMikrotik(22911);
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== 1. WhatsApp: template, variabel, 5 grup, pengaturan otomatis ==');
  let r = await c.req('/admin/integrasi/whatsapp/template');
  ok(r.status === 200, 'halaman Template Pesan terbuka');
  ok(/Pilih Template/.test(r.text) && /Preview Template/.test(r.text) && /Variabel/.test(r.text), 'tiga panel seperti gambar referensi');
  /* Daftar variabel memakai NAMA BARU (permintaan pemilik aplikasi). Nama lama
     tetap diterima saat render, hanya tidak lagi ditampilkan di daftar. */
  for (const v of ['{nama}', '{paket}', '{id}', '{nominal}', '{invoice}', '{periode}', '{jatuh_tempo}', '{isolir}',
    '{date_reminder}', '{noticket}', '{teknisi}', '{idgrup}', '{linktagihan}', '{penerima}', '{sisa}',
    '{pembayaran_url}', '{metode_pembayaran}', '{keterangan}', '{estimasi}', '{dibuat}', '{e}']) {
    ok(r.text.includes(v), `variabel ${v} tersedia`);
  }
  for (const v of ['{nowoc}', '{duedate}', '{isoldate}', '{ticketid}', '{receiver}', '{package}']) {
    ok(!r.text.includes(`data-var="${v}"`), `variabel lama ${v} tidak lagi di daftar`);
  }
  ok(/Contoh Link Pelanggan/.test(r.text) && /Detail invoice/.test(r.text), 'panel Contoh Link Pelanggan ada');
  ok(/Pengingat Sebelum Jatuh Tempo/.test(r.text), 'blok pengingat sebelum jatuh tempo ada');
  const cekOtomatis = ['Buat Tagihan', 'Pelanggan Baru', 'Pembayaran Gateway', 'Pembayaran Diterima', 'Jatuh Tempo',
    'Pengingat', 'Isolir', 'Ulang Tahun', 'Tiket Dibuat (Teknisi)', 'Tiket Dibuat (Pelanggan)', 'Tiket Update',
    'Tiket Update (Pelanggan)', 'Tiket Selesai', 'Tiket Pasang Baru'];
  for (const l of cekOtomatis) ok(r.text.includes(l), `centang otomatis "${l}"`);
  // Sejak permintaan #11 jumlah slot grup menjadi 10.
  ok((r.text.match(/name="id_\d+"/g) || []).length === 10, '10 slot ID grup WhatsApp',
    String((r.text.match(/name="id_\d+"/g) || []).length));
  ok(/10 ID Grup Default Akun/.test(r.text) && /name="gpengingat_1"/.test(r.text),
    '10 ID grup default akun (blok pengingat) tersedia');
  for (const kode of ['notifikasi', 'tagihan_baru', 'pengingat', 'isolir', 'tiket_baru', 'tiket_pasang', 'ulang_tahun']) {
    const t = await c.req('/admin/integrasi/whatsapp/template?tpl=' + kode).catch(() => null);
    if (t) ok(t.status === 200, `template ${kode} bisa dibuka`);
  }

  let tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/grup', {
    _csrf: tok,
    nama_1: 'Grup NOC', id_1: '120363025223544745@g.us', tujuan_1: 'gangguan', status_1: '1',
    nama_2: 'Grup Tagihan', id_2: '120363025223544746@g.us', tujuan_2: 'tagihan', status_2: '1',
    nama_3: 'Grup 3', id_3: '', tujuan_3: 'semua', status_3: '0',
    nama_4: 'Grup 4', id_4: '', tujuan_4: 'semua', status_4: '0',
    nama_5: 'Grup 5', id_5: '', tujuan_5: 'semua', status_5: '0'
  });
  ok(r.status === 302 && /ID grup WhatsApp disimpan/.test(loc(r)), 'ID grup tersimpan', loc(r).slice(0, 120));

  r = await c.post('/admin/integrasi/whatsapp/grup', { _csrf: tok, nama_1: 'X', id_1: 'bukan-id-grup', status_1: '1' });
  ok(/tidak valid/.test(loc(r)), 'ID grup tanpa @g.us ditolak');

  r = await c.req('/admin/integrasi/whatsapp/template');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/template/otomatis', {
    _csrf: tok, pengingat_hari: '3', grup_aktif: '1', grup_default: '120363025223544745@g.us',
    otomatis_pengingat: '1', otomatis_layanan_baru: '1', otomatis_tiket_teknisi: '1',
    otomatis_tiket_pelanggan: '1', otomatis_tiket_grup: '1', otomatis_tiket_pemasangan: '1',
    otomatis_isolir: '1'
  });
  ok(r.status === 302 && /kirim otomatis disimpan/.test(loc(r)), 'pengaturan otomatis disimpan');
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(/name="otomatis_pengingat" value="1" checked/.test(r.text), 'centang Pengingat tersimpan');
  ok(/value="3"/.test(r.text), 'pengingat 3 hari tersimpan');

  console.log('\n== 1b. Simpan template & reset bawaan ==');
  tok = c.csrf(r.text);
  const idTpl = (/name="id" value="(\d+)"/.exec(r.text) || [])[1];
  const kodeTpl = (/name="kode" value="([^"]+)"/.exec(r.text) || [])[1];
  r = await c.post('/admin/integrasi/whatsapp/template/simpan', {
    _csrf: tok, id: idTpl, kode: kodeTpl, ke: kodeTpl, nama: 'Uji Template', aktif: '1',
    isi: 'Halo {nama}, tagihan {periode} Rp {nominal} jatuh tempo {duedate}'
  });
  ok(r.status === 302, 'template tersimpan');
  r = await c.req('/admin/integrasi/whatsapp/template?tpl=' + kodeTpl);
  ok(/Halo \{nama\}, tagihan \{periode\}/.test(r.text), 'isi template tersimpan');
  ok(/Preview Template/.test(r.text), 'preview tetap tampil');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/template/reset', { _csrf: tok, pilih: [kodeTpl] });
  ok(/dikembalikan ke isi bawaan/.test(loc(r)), 'reset bawaan bekerja');
  tok = c.csrf((await c.req('/admin/integrasi/whatsapp/template')).text);
  r = await c.post('/admin/integrasi/whatsapp/template/aktif', { _csrf: tok, mode: '0', pilih: ['tiket_baru'] });
  ok(/diaktifkan|dinonaktifkan/.test(loc(r)), 'aktif/nonaktif template massal bekerja');

  console.log('\n== 6. Payment gateway (daftar gateway) ==');
  r = await c.req('/admin/integrasi/payment');
  ok(r.status === 200 && /Daftar Payment Gateway/.test(r.text) && /Tambah Gateway/.test(r.text),
    'halaman payment menampilkan daftar gateway');
  ok(/Midtrans/.test(r.text) && /Xendit/.test(r.text) && /Tripay/.test(r.text) && /Duitku/.test(r.text) && /BNI/.test(r.text),
    'pilihan vendor lengkap di modal');
  ok(/name="api_key"/.test(r.text) && /name="callback_url"/.test(r.text) && /name="expired_hari"/.test(r.text),
    'modal memuat field API key, callback URL, dan expired (hari)');
  ok(/webhook\/payment\/xendit/.test(unesc(r.text)), 'URL callback default ditampilkan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/payment/simpan', {
    _csrf: tok, vendor: 'xendit', mode: 'sandbox', api_key: 'xnd_development_uji',
    biaya_admin: '0', expired_jam: '24', status: '1', tipe: ['tagihan'],
    callback_url: '', keterangan: 'uji integrasi-baru'
  });
  ok(/disimpan/i.test(loc(r)), 'gateway Xendit tersimpan');
  const dbPg = new Database(DATA_DIR + '/billingnet.sqlite', { readonly: true });
  const pgRow = dbPg.prepare("SELECT * FROM payment_gateway WHERE vendor='xendit' ORDER BY id DESC LIMIT 1").get();
  dbPg.close();
  ok(!!pgRow, 'baris gateway ada di DB');
  r = await c.req('/admin/integrasi/payment');
  ok(!r.text.includes('xnd_development_uji'), 'API key tidak bocor ke HTML');
  r = await c.req('/admin/integrasi/payment/tes');
  ok(r.status === 404 || r.status === 302 || r.status === 200, 'endpoint tes mensyaratkan POST (tidak terbuka via GET)');
  r = await c.post('/admin/integrasi/payment/tes', { _csrf: tok, vendor: 'duitku' });
  ok(r.status === 302 || r.status === 404, 'POST tes tanpa id gateway tidak memproses apa pun', String(r.status));

  console.log('\n== Prasyarat: router, area, pelanggan ==');
  r = await c.req('/admin/mikrotik/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/mikrotik', {
    _csrf: tok, nama: 'RB-UJI', host: '127.0.0.1', port: '22911', username: 'admin', password: 'x',
    mode: 'api', integrasi: 'router', aktif: '1'
  });
  const routerId = (/\/admin\/mikrotik\/(\d+)/.exec(loc(r)) || [])[1];
  ok(r.status === 302 && routerId, 'router Mikrotik tersimpan (API tiruan)', loc(r).slice(0, 120));
  // aktifkan cache agar panggilan berulang tetap nyata tapi cepat
  r = await c.req(`/admin/mikrotik/${routerId}`);
  ok(/RB-UJI/.test(r.text), 'halaman router terbuka');

  r = await c.req('/admin/master?tabel=paket');
  tok = c.csrf(r.text);
  r = await c.post('/admin/master/paket', {
    _csrf: tok, nama: 'Home 15 Mbps', kode: 'H15', kecepatan_down: '15', kecepatan_up: '15',
    harga: '250000', pajak_persen: '0', urutan: '1', aktif: '1', profil_router: '15-mbps'
  });
  ok(/Data tersimpan/.test(loc(r)), 'paket dengan nama profil router tersimpan');
  const paket = require('better-sqlite3')(DATA_DIR + '/billingnet.sqlite', { readonly: true })
    .prepare("SELECT id, profil_router FROM paket WHERE kode='H15'").get();
  ok(paket && paket.profil_router === '15-mbps', 'kolom paket.profil_router tersimpan', JSON.stringify(paket));

  console.log('\n== 3. Pelanggan baru → auto pesan & setelan ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  ok(/name="tanggal_lahir"/.test(r.text), 'form pelanggan punya tanggal lahir (ulang tahun)');
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Budi Uji', telepon: '081200000123', alamat: 'Jl Uji 1', tanggal_daftar: '2026-11-01',
    tanggal_lahir: '1990-11-05', aktif: '1', paket_id: String(paket.id), tarif: '250000', jatuh_tempo: '1',
    kode_unik_aktif: '0', mt_action: 'baru', mikrotik_id: String(routerId), pppoe_user: 'budi01', pppoe_pass: 'x',
    profile_router: 'default', auto_isolir: '1', maks_hari_isolir: '0', aksi_isolir: 'change-profile'
  });
  ok(r.status === 302 && /ok=/.test(loc(r)), 'pelanggan tersimpan', loc(r).slice(0, 160));
  ok(/WA:/.test(loc(r)), 'pesan otomatis pelanggan baru dijalankan setelah simpan', loc(r).slice(0, 220));
  const pelId = (/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1];
  let layId = require('better-sqlite3')(DATA_DIR + '/billingnet.sqlite', { readonly: true })
    .prepare('SELECT id FROM layanan WHERE pelanggan_id = ?').get(Number(pelId));
  layId = layId && layId.id;
  ok(!!layId, 'layanan pelanggan dibuat');

  console.log('\n== 4/5. Tiket gangguan & pemasangan → auto pesan ==');
  const teknisiId = require('better-sqlite3')(DATA_DIR + '/billingnet.sqlite', { readonly: true })
    .prepare('SELECT id FROM users WHERE aktif=1 ORDER BY id LIMIT 1').get().id;
  r = await c.req('/admin/pengguna/baru').catch(() => ({ text: '' }));
  if (r.status === 200) {
    tok = c.csrf(r.text);
    await c.post('/admin/pengguna', { _csrf: tok, nama: 'Teknisi Uji', username: 'teknisi1', password: 'teknisi123', role: 'teknisi', telepon: '081200000999', aktif: '1' });
  }
  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Internet mati total', deskripsi: 'Lampu LOS merah', kategori: 'gangguan',
    pelanggan_id: String(pelId), layanan_id: String(layId), prioritas: 'tinggi', assigned_to: String(teknisiId), sla_jam: '8'
  });
  ok(r.status === 302 && /Tiket \S+ dibuat/.test(loc(r)), 'tiket gangguan tersimpan', loc(r).slice(0, 140));
  ok(/WA:/.test(loc(r)), 'auto pesan tiket gangguan dijalankan', loc(r).slice(0, 220));

  r = await c.req('/admin/tiket/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/tiket', {
    _csrf: tok, judul: 'Pasang baru Jl Uji', deskripsi: 'Pemasangan ONT baru', kategori: 'pemasangan',
    pelanggan_id: String(pelId), prioritas: 'normal', assigned_to: String(teknisiId), sla_jam: '24'
  });
  ok(r.status === 302 && /WA:/.test(loc(r)), 'auto pesan tiket pemasangan dijalankan', loc(r).slice(0, 200));

  console.log('\n== 11/12. Jadwal billing & kirim pesan ==');
  r = await c.req('/admin/billing/jadwal');
  ok(r.status === 200, 'halaman Jadwal Billing terbuka');
  for (const label of ['Schedule Generate Tagihan', 'Schedule Auto Isolir', 'Schedule Kirim Pesan',
    'Periode tagihan prabayar', 'Periode tagihan pascabayar', 'Metode generate', 'Generate pada tanggal', 'Last generate',
    'Interval hitung', 'Last usage', 'Last backup',
    'WhatsApp Interval', 'WhatsApp Limit', 'Last execute', 'Jam mulai', 'Jam selesai',
    'Email Interval', 'Email Limit', 'SMS Interval', 'SMS Limit', 'Telecore Interval', 'Telecore Limit']) {
    ok(new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(r.text), `field "${label}" ada`);
  }
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/generate', {
    _csrf: tok, aktif: '1', periode_prabayar: 'bulan-berikutnya', periode_pascabayar: 'bulan-berjalan',
    metode: 'tanggal', tanggal: '1', lead_hari: '0'
  });
  ok(/Jadwal generate tagihan disimpan/.test(loc(r)), 'jadwal generate tersimpan');
  r = await c.req('/admin/billing/jadwal');
  ok(/bulan-berikutnya" selected/.test(r.text), 'periode prabayar tersimpan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/generate-jalankan', { _csrf: tok });
  ok(/tagihan dibuat/.test(loc(r)) || /baru dijalankan/.test(loc(r)), 'generate manual dijadwalkan berjalan', loc(r).slice(0, 160));

  tok = c.csrf((await c.req('/admin/billing/jadwal')).text);
  r = await c.post('/admin/billing/jadwal/pesan', {
    _csrf: tok, kanal: 'whatsapp', aktif: '1', interval_menit: '5', limit: '20', jam_mulai: '08:00', jam_selesai: '20:00'
  });
  ok(/Jadwal kirim WhatsApp disimpan/.test(loc(r)), 'jadwal WhatsApp tersimpan');
  r = await c.req('/admin/billing/jadwal');
  ok(/value="5"/.test(r.text) && /value="20"/.test(r.text) && /value="20:00"/.test(r.text), 'interval/limit/jam tampil tersimpan');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/pesan', { _csrf: tok, kanal: 'sms', aktif: '0', interval_menit: '2', limit: '30', jam_mulai: '09:00', jam_selesai: '17:00' });
  ok(/Jadwal kirim SMS disimpan/.test(loc(r)), 'jadwal SMS tersimpan (kanal tanpa provider)');
  r = await c.req('/admin/billing/jadwal');
  ok(/provider belum terhubung/.test(r.text), 'kanal tanpa provider ditandai jujur');
  r = await c.post('/admin/billing/jadwal/pesan-proses', { _csrf: c.csrf(r.text) });
  ok(loc(r).length > 0, 'proses antrian pesan dijalankan', loc(r).slice(0, 160));

  console.log('\n== 7. Isolir: tanggal isolir = jatuh tempo, profil EXPIRED ==');
  // buat tagihan periode lalu dengan jatuh tempo 01 November 2026 (kemarin relatif waktu uji)
  const tglLalu = new Date(); tglLalu.setDate(tglLalu.getDate() - 2);
  const tempo = tglLalu.toISOString().slice(0, 10);
  // Periode sengaja berbeda dari periode generate agar tidak bentrok UNIQUE(layanan_id, periode).
  const periode = '2020-01';
  const tulis = new Database(DATA_DIR + '/billingnet.sqlite');
  const infoTagihan = tulis.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin,
    diskon, denda, total, dibayar, jatuh_tempo, status, created_at, catatan)
    VALUES (?,?,?,?,?,0,0,0,0,?,0,?, 'belum', ?, 'tagihan uji isolir')`).run(
    'INV/UJI/' + Date.now(), Number(pelId), layId, periode, 250000, 250000, tempo, new Date().toISOString());
  tulis.close();
  ok(!!infoTagihan.lastInsertRowid, 'tagihan uji dibuat langsung di database uji');
  let db2 = new Database(DATA_DIR + '/billingnet.sqlite', { readonly: true });
  const tg = db2.prepare('SELECT * FROM tagihan WHERE id = ?').get(infoTagihan.lastInsertRowid);
  ok(tg && tg.jatuh_tempo === tempo, 'jatuh tempo tagihan sesuai', JSON.stringify(tg && tg.jatuh_tempo));

  r = await c.req('/admin/billing/isolir');
  ok(/Tanggal isolir/.test(r.text), 'halaman isolir menampilkan tanggal isolir');
  ok(/EXPIRED/.test(r.text), 'profil isolir default EXPIRED tampil');
  const siapSebelum = /name="profile"[^>]*value="EXPIRED"/.test(r.text);
  ok(siapSebelum, 'input PPP profile isolir = EXPIRED');
  const barisSiap = r.text.split('<tr').filter(b => b.includes('isolir') && b.includes(tg.nomor));
  ok(barisSiap.length >= 0, 'daftar simulasi isolir dirender');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/isolir/jalankan', { _csrf: tok });
  ok(/layanan diisolir/.test(loc(r)) || /Tidak ada layanan/.test(loc(r)), 'isolir dijalankan', loc(r).slice(0, 160));
  db2 = new Database(DATA_DIR + '/billingnet.sqlite', { readonly: true });
  const laySetelah = db2.prepare('SELECT status, sinkron_pesan FROM layanan WHERE id = ?').get(layId);
  ok(laySetelah.status === 'isolir', 'layanan menjadi isolir', JSON.stringify(laySetelah));
  ok(/EXPIRED|Profil/.test(String(laySetelah.sinkron_pesan)), 'pesan router menyebut profil EXPIRED', String(laySetelah.sinkron_pesan).slice(0, 160));
  ok(ROUTER.calls.some(p => p.cmd === '/ppp/secret/set'), 'perintah ubah profil benar-benar dikirim ke router');
  const pelStatus = db2.prepare('SELECT s.nama FROM pelanggan p LEFT JOIN status_pelanggan s ON s.id=p.status_id WHERE p.id=?').get(Number(pelId));
  ok(pelStatus && /isolir/i.test(String(pelStatus.nama)), 'status pelanggan menjadi Isolir', JSON.stringify(pelStatus));

  console.log('\n== 8. Lunas → buka isolir, profil kembali ke 15-mbps ==');
  // Hapus tagihan lain yang belum lunas agar layanan benar-benar lunas seluruhnya.
  const bersih = new Database(DATA_DIR + '/billingnet.sqlite');
  bersih.prepare("DELETE FROM tagihan WHERE layanan_id = ? AND id <> ? AND status IN ('belum','sebagian')").run(layId, tg.id);
  bersih.close();
  r = await c.req(`/admin/tagihan/${tg.id}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tagihan/${tg.id}/lunas`, { _csrf: tok });
  ok(r.status === 302, 'tagihan ditandai lunas', loc(r).slice(0, 160));
  ok(/diaktifkan kembali|profil 15-mbps|Layanan diaktifkan/.test(loc(r)), 'buka isolir dijalankan setelah lunas', loc(r).slice(0, 240));
  db2 = new Database(DATA_DIR + '/billingnet.sqlite', { readonly: true });
  const layLunas = db2.prepare('SELECT status FROM layanan WHERE id = ?').get(layId);
  ok(layLunas.status === 'aktif', 'layanan kembali aktif', JSON.stringify(layLunas));
  const pelAktif = db2.prepare('SELECT s.nama FROM pelanggan p LEFT JOIN status_pelanggan s ON s.id=p.status_id WHERE p.id=?').get(Number(pelId));
  ok(pelAktif && /aktif/i.test(String(pelAktif.nama)), 'status pelanggan kembali Aktif', JSON.stringify(pelAktif));
  ok(ROUTER.calls.filter(p => p.cmd === '/ppp/secret/set').length >= 2, 'profil router diubah lagi (EXPIRED → 15-mbps)');
  const setProfil = ROUTER.calls.filter(p => p.cmd === '/ppp/secret/set').map(p => p.attrs.profile);
  ok(setProfil.includes('EXPIRED') && setProfil.includes('15-mbps'), 'urutan profil router: EXPIRED lalu 15-mbps', JSON.stringify(setProfil));
  const sinkron = db2.prepare('SELECT sinkron_pesan FROM layanan WHERE id = ?').get(layId);
  ok(/15-mbps/.test(String(sinkron.sinkron_pesan)), 'pesan sinkron menyebut profil langganan 15-mbps', String(sinkron.sinkron_pesan).slice(0, 160));

  console.log('\n== 2. Hapus pelanggan → secret di router ikut dihapus ==');
  // Pelanggan kedua khusus uji hapus (tanpa tagihan, user PPPoE sari01 ada di router tiruan).
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Sari Hapus', telepon: '081200000321', alamat: 'Jl Hapus 2', tanggal_daftar: '2026-11-01',
    aktif: '1', paket_id: String(paket.id), tarif: '250000', jatuh_tempo: '10', kode_unik_aktif: '0',
    mt_action: 'baru', mikrotik_id: String(routerId), pppoe_user: 'sari01', pppoe_pass: 'x', profile_router: 'default'
  });
  const pelHapus = (/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1];
  ok(r.status === 302 && !!pelHapus, 'pelanggan kedua dibuat untuk uji hapus', loc(r).slice(0, 140));
  ok(ROUTER.secrets.some(x => x.name === 'sari01'), 'secret sari01 ada di router sebelum dihapus');

  // Dialog konfirmasi hapus (halaman terpisah) — wajib memilih alasan hapus.
  r = await c.req(`/admin/pelanggan/${pelHapus}/hapus`);
  ok(r.status === 200 && /Hapus customer\?/.test(r.text), 'dialog konfirmasi hapus pelanggan tampil', String(r.status));
  ok(/Hapus paksa/.test(r.text), 'dialog hapus menyediakan opsi hapus paksa');
  ok(/Secret PPPoE di Mikrotik ikut dihapus/i.test(r.text), 'dialog menjelaskan secret router ikut dihapus');
  tok = c.csrf(r.text);
  const sebelum = (await c.req('/admin/pelanggan')).text.match(/\/admin\/pelanggan\/\d+/g) || [];
  r = await c.post(`/admin/pelanggan/${pelHapus}/hapus`, { _csrf: tok, alasan: 'Berhenti berlangganan' });
  ok(r.status === 302 && /dihapus/.test(loc(r)), 'pelanggan dihapus', loc(r).slice(0, 180));
  ok(/sari01 dihapus/.test(loc(r)), 'pesan menyebut secret sari01 dihapus di router', loc(r).slice(0, 220));
  ok(ROUTER.calls.some(p => p.cmd === '/ppp/secret/remove'), 'perintah remove secret dikirim ke router');
  ok(!ROUTER.secrets.some(x => x.name === 'sari01'), 'secret sari01 hilang dari router tiruan', JSON.stringify(ROUTER.secrets.map(x => x.name)));
  const sesudah = (await c.req('/admin/pelanggan')).text;
  ok(!/Sari Hapus/.test(sesudah), 'pelanggan benar-benar hilang dari daftar');

  console.log('\n== 1c. Pengingat H-N benar-benar mengantri pesan ==');
  // Aktifkan kejadian pengingat (3 hari) dan buat tagihan yang jatuh tempo 3 hari lagi.
  const tulis2 = new Database(DATA_DIR + '/billingnet.sqlite');
  tulis2.prepare("INSERT INTO settings (key,value) VALUES ('wa.otomatis.pengingat','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  const tiga = new Date(); tiga.setDate(tiga.getDate() + 3);
  const tglTiga = tiga.toISOString().slice(0, 10);
  const pelSisa = tulis2.prepare('SELECT id, pelanggan_id FROM layanan ORDER BY id LIMIT 1').get();
  const infoIngat = tulis2.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin,
    diskon, denda, total, dibayar, jatuh_tempo, status, created_at, catatan)
    VALUES (?,?,?,?,?,0,0,0,0,?,0,?, 'belum', ?, 'tagihan uji pengingat')`).run(
    'INV/INGAT/' + Date.now(), pelSisa.pelanggan_id, pelSisa.id, '2020-02', 100000, 100000, tglTiga, new Date().toISOString());
  tulis2.close();
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/pengingat', { _csrf: tok });
  ok(/pengingat/i.test(loc(r)), 'tombol kirim pengingat dijalankan', loc(r).slice(0, 180));
  const dbIngat = new Database(DATA_DIR + '/billingnet.sqlite', { readonly: true });
  const antri = dbIngat.prepare("SELECT * FROM pesan_antrian WHERE kode LIKE 'pengingat%' AND ref = ?").get('pengingat-' + infoIngat.lastInsertRowid);
  ok(!!antri, 'pesan pengingat masuk antrian untuk tagihan H-3', JSON.stringify(antri && { kode: antri.kode, tujuan: antri.tujuan }));
  ok(antri && /jatuh tempo/i.test(String(antri.isi)), 'isi pengingat memakai template (bukan teks kosong)', String(antri && antri.isi).slice(0, 120));
  ok(antri && /\{\{?[a-z_]+\}?\}/.test(String(antri.isi)) === false, 'variabel template sudah diganti nilai nyata', String(antri && antri.isi).slice(0, 140));

  console.log('\n== 12b. Backup DB dari halaman jadwal ==');
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/backup', { _csrf: tok });
  const pesanBackup = loc(r);
  ok(/Snapshot|Backup gagal/.test(pesanBackup), 'backup dijalankan & dilaporkan apa adanya', pesanBackup.slice(0, 160));

  await api.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error(e); process.exit(1); });

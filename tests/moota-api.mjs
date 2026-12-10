// Uji integrasi Moota terhadap SERVER TIRUAN yang meniru kontrak API v2 asli
// (api.moota.co/api/v2/bank & /api/v2/mutation) — bukan asumsi:
//   - /api/v1/* dibalas 401 "Unauthenticated." seperti Moota sekarang
//   - respons paginasi Laravel: { current_page, data, last_page, per_page, total }
//   - amount/balance berupa STRING desimal ("210038.00") → wajib jadi 210038
//   - rate limit: 429 + header retry-after
//
// Yang diperiksa lewat HTTP (route nyata aplikasi):
//   1. halaman Integrasi → Mutasi Bank & tombol Tes koneksi (sukses + pesan rinci)
//   2. token salah → pesan jujur "token ditolak", bukan sukses palsu
//   3. endpoint v1 → tidak dipakai (server tiruan menolak v1)
//   4. "Tarik mutasi Moota": nominal benar, rekening tersinkron & tidak dobel,
//      lunas otomatis (termasuk nominal + kode unik), WA terkirim, idempoten
//   5. 429 → pesan jelas + cooldown (tidak membanjiri API)
//   6. webhook Moota memakai nominal desimal yang sama
//
// Jalankan dengan DB BERSIH di luar folder app:
//   BC_DATA_DIR=/…/.tmo TEST_BASE=http://127.0.0.1:6491 node tests/moota-api.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6491';
const DATA_DIR = process.env.BC_DATA_DIR;
const MOOTA_PORT = Number(process.env.FAKE_MOOTA_PORT || 28991);
const WA_PORT = Number(process.env.FAKE_WA_PORT || 28992);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ---------------------------------------------------- server Moota tiruan */
function mulaiMoota() {
  // Token uji berbentuk JWT yang sah (3 bagian) supaya lolos validasi bentuk token.
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const jwtUji = [
    b64({ alg: 'RS256', typ: 'JWT' }),
    b64({ aud: 'uji', sub: '1', exp: Math.floor(Date.now() / 1000) + 86400, scopes: ['bank', 'bank_read', 'mutation', 'mutation_read'] }),
    'tanda-tangan-uji'
  ].join('.');
  const state = {
    token: jwtUji,
    bank: [{
      bank_id: 'V1ajMoBakvL', label: 'BCA Bisnis', bank_type: 'bcaGiroV2',
      account_number: '1761611611', atas_nama: 'cisfo irpansah grup pt',
      balance: '12345678.90', is_active: true, username: 'cisfo02'
    }],
    mutasi: [],           // diisi di run()
    panggilan: [],        // log path yang dipanggil (memastikan v2, bukan v1)
    mode429: false,
    retryAfter: 10
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const kirim = (code, obj, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    state.panggilan.push(url.pathname);
    const auth = String(req.headers.authorization || '');
    if (!url.pathname.startsWith('/api/v2/')) {
      // v1 / path lain: Moota membalas 401 atau 404 — TIDAK boleh dipakai aplikasi.
      return kirim(401, { message: 'Unauthenticated.' });
    }
    if (auth !== 'Bearer ' + state.token) return kirim(401, { message: 'Unauthenticated.' });
    if (state.mode429) return kirim(429, { title: 'Error 1015: You are being rate limited', status: 429 }, { 'retry-after': String(state.retryAfter) });

    if (url.pathname === '/api/v2/bank') {
      return kirim(200, {
        current_page: 1, data: state.bank, per_page: 15, total: state.bank.length,
        last_page: 1, next_page_url: null
      }, { 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': '27' });
    }
    if (url.pathname === '/api/v2/mutation') {
      const per = Math.min(250, Math.max(1, Number(url.searchParams.get('per_page')) || 50));
      const hal = Math.max(1, Number(url.searchParams.get('page')) || 1);
      const mulai = (hal - 1) * per;
      const potong = state.mutasi.slice(mulai, mulai + per);
      return kirim(200, {
        current_page: hal, data: potong, per_page: per, total: state.mutasi.length,
        last_page: Math.max(1, Math.ceil(state.mutasi.length / per)), next_page_url: null
      }, { 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': String(Math.max(0, 27 - state.panggilan.length)) });
    }
    return kirim(404, { error: true, message: 'Data tidak ditemukan' });
  });
  return new Promise(r => server.listen(MOOTA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiWa() {
  const state = { terkirim: [], token: 'TOKEN-WA-MOOTA' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (String(req.headers.authorization) !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: {} });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [] });
      return kirim(404, {});
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

/* ----------------------------------------------------------------- client */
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
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const pesanFlash = (html) => {
  const m = /<div class="flash (?:ok|err)">[\s\S]*?<span>([\s\S]*?)<\/span><\/div>/.exec(html);
  return m ? unesc(m[1].replace(/<[^>]+>/g, ' ').trim()) : unesc(html).replace(/<[^>]+>/g, ' ').trim();
};

const run = async () => {
  const moota = await mulaiMoota();
  const wa = await mulaiWa();
  const c = client();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const hariIni = new Date().toISOString().slice(0, 10);
  const periode = hariIni.slice(0, 7);

  // Mutasi: nominal desimal harus jadi rupiah bulat. 200.038 = tarif 200.000 + kode unik 38.
  moota.state.mutasi = [
    { mutation_id: 'mut-A1', token: 'mut-A1', bank_id: 'V1ajMoBakvL', account_number: '1761611611',
      date: hariIni + ' 00:00:00', amount: '200038.00', type: 'CR', description: 'TRSF E-BANKING CR ANDI 200038',
      note: '', balance: '1000000.00', bank: { bank_id: 'V1ajMoBakvL', label: 'BCA Bisnis', account_number: '1761611611', atas_nama: 'cisfo' } },
    { mutation_id: 'mut-B1', token: 'mut-B1', bank_id: 'V1ajMoBakvL', account_number: '1761611611',
      date: hariIni + ' 00:00:00', amount: '150000.50', type: 'CR', description: 'TRSF BUDI',
      note: '', balance: '1000000.00', bank: { bank_id: 'V1ajMoBakvL', label: 'BCA Bisnis', account_number: '1761611611', atas_nama: 'cisfo' } },
    { mutation_id: 'mut-C1', token: 'mut-C1', bank_id: 'V1ajMoBakvL', account_number: '1761611611',
      date: hariIni + ' 00:00:00', amount: '50000.00', type: 'DB', description: 'BIAYA ADM',
      note: '', balance: '950000.00', bank: null }
  ];

  console.log('\n== Setup: login, akun WA, pelanggan + tagihan ==');
  await c.post('/login', { username: 'admin', password: 'admin123' });
  let r = await c.req('/admin/integrasi/whatsapp');
  let tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Moota', nomor: '6281200002222', vendor: 'starsender', tujuan: 'pembayaran', status: '1',
    token: wa.state.token, domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200002222'
  });
  ok(wa.state.token === 'TOKEN-WA-MOOTA', 'akun WhatsApp uji siap');

  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;

  async function buatPelanggan(nama, telepon, tarif, kodeUnik) {
    let rl = await c.req('/admin/pelanggan/baru');
    const t = c.csrf(rl.text);
    rl = await c.post('/admin/pelanggan', {
      _csrf: t, nama, telepon, alamat: 'Jl Moota', area_id: String(areaId), tanggal_daftar: hariIni,
      aktif: '1', paket_id: '1', tarif: String(tarif), jatuh_tempo: '10',
      kode_unik_aktif: '1', kode_unik_manual: String(kodeUnik), mt_action: '', auto_isolir: '0', aksi_isolir: 'change-profile'
    });
    const pelId = Number((/\/pelanggan\/(\d+)/.exec(loc(rl)) || [])[1]);
    const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=?').get(pelId);
    const t2 = c.csrf((await c.req('/admin/tagihan/baru')).text);
    await c.post('/admin/tagihan', { _csrf: t2, layanan_id: String(lay.id), periode, jumlah: String(tarif) });
    const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? ORDER BY id DESC LIMIT 1').get(lay.id);
    return { pel: db.prepare('SELECT * FROM pelanggan WHERE id=?').get(pelId), lay, tag };
  }
  const A = await buatPelanggan('Andi Moota', '6281200000011', 200000, 38);
  // Sejak kode unik masuk total invoice: total = 200.000 + 38.
  ok(!!A.tag && A.tag.total === 200038 && A.lay.kode_unik === 38,
    'tagihan A: tarif 200.000 + kode unik 38 = 200.038', JSON.stringify({ total: A.tag && A.tag.total, unik: A.lay.kode_unik }));

  console.log('\n== 1) Halaman Mutasi Bank: integrasi Moota otomatis dibuat ==');
  r = await c.req('/admin/integrasi/mutasi');
  ok(r.status === 200, 'halaman Integrasi → Mutasi Bank 200');
  const akun = db.prepare("SELECT * FROM integrasi_mutasi WHERE vendor='moota'").get();
  ok(!!akun && !!akun.webhook_key, 'baris integrasi Moota + webhook_key ada');

  console.log('\n== 2) Simpan konfigurasi mengarah ke server Moota UJI (API v2) ==');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota', token: moota.state.token,
    webhook_secret: 'SEC-MOOTA', status: '1', kirim_wa: '0', no_wa: '',
    auto_status: '1', batasi_ip: '0', base_url: `http://127.0.0.1:${MOOTA_PORT}`,
    text_masuk: 'MASUK {norek} {nominal} {remark}', text_keluar: 'KELUAR {norek} {nominal} {remark}'
  });
  ok(r.status === 302 && /disimpan/.test(loc(r)), 'konfigurasi tersimpan');

  console.log('\n== 3) Tombol "Tes koneksi & token" pakai API v2 (bukan v1) ==');
  moota.state.panggilan.length = 0;
  r = await c.post(`/admin/integrasi/mutasi/${akun.id}/tes`, { _csrf: tok });
  const pesanTes = loc(r);
  ok(r.status === 302, 'tes dijalankan');
  ok(/Terhubung ke Moota \(API v2\)/.test(pesanTes), 'pesan sukses menyebut API v2', pesanTes.slice(0, 150));
  ok(/1 rekening: BCA Bisnis \(1761611611\)/.test(pesanTes), 'rekening & nomor rekening terbaca', pesanTes.slice(0, 170));
  ok(/mutasi terbaca 3 dari 3/.test(pesanTes), 'mutasi terbaca + total dari API', pesanTes.slice(0, 200));
  ok(moota.state.panggilan.every(p => p.startsWith('/api/v2/')), 'tidak ada panggilan ke /api/v1', JSON.stringify(moota.state.panggilan));
  ok(moota.state.panggilan.includes('/api/v2/bank') && moota.state.panggilan.includes('/api/v2/mutation'), 'memanggil /api/v2/bank & /api/v2/mutation');

  console.log('\n== 4) Token salah → pesan jujur, bukan sukses palsu ==');
  tok = c.csrf((await c.req('/admin/integrasi/mutasi')).text);
  const tokenBenar = moota.state.token;
  // Token berbentuk JWT sah tetapi tanda tangannya salah → simpan lolos, API menolak 401.
  const tokenSalah = tokenBenar.split('.').slice(0, 2).concat('tanda-tangan-palsu').join('.');
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota', token: tokenSalah, status: '1',
    auto_status: '1', base_url: `http://127.0.0.1:${MOOTA_PORT}`, kirim_wa: '0', no_wa: '',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });
  r = await c.post(`/admin/integrasi/mutasi/${akun.id}/tes`, { _csrf: tok });
  ok(/Token API Moota ditolak \(HTTP 401\)/.test(loc(r)), 'token ditolak dilaporkan apa adanya', loc(r).slice(0, 140));
  // kembalikan token benar
  tok = c.csrf((await c.req('/admin/integrasi/mutasi')).text);
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota', token: tokenBenar, status: '1',
    auto_status: '1', base_url: `http://127.0.0.1:${MOOTA_PORT}`, kirim_wa: '0', no_wa: '',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });

  console.log('\n== 5) Tarik mutasi: nominal desimal → rupiah bulat, rekening tersinkron ==');
  r = await c.req('/admin/billing/rekonsiliasi');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/rekonsiliasi/moota', { _csrf: tok });
  const pesanTarik = loc(r);
  ok(r.status === 302 && /3 mutasi baru ditarik dari Moota/.test(pesanTarik), '3 mutasi ditarik', pesanTarik.slice(0, 170));
  const mutasiRows = db.prepare("SELECT * FROM mutasi_bank WHERE sumber='moota' ORDER BY id").all();
  ok(mutasiRows.length === 3, '3 baris mutasi_bank tersimpan', String(mutasiRows.length));
  ok(mutasiRows.some(m => m.jumlah === 200038), 'nominal "200038.00" → 200038 (bukan 20003800)',
    JSON.stringify(mutasiRows.map(m => m.jumlah)));
  ok(mutasiRows.some(m => m.jumlah === 150001), 'nominal "150000.50" dibulatkan ke 150001', JSON.stringify(mutasiRows.map(m => m.jumlah)));
  ok(mutasiRows.find(m => m.jumlah === 50000).tipe === 'keluar', 'tipe DB → mutasi keluar');

  const rekening = db.prepare("SELECT * FROM rekening_bank WHERE vendor='moota'").all();
  ok(rekening.length === 1 && rekening[0].nama_bank === 'BCA Bisnis' && rekening[0].kode_vendor === 'V1ajMoBakvL',
    'rekening Moota disinkronkan ke master (kode vendor disimpan)', JSON.stringify(rekening));
  ok(rekening[0].nomor === '1761611611', 'nomor rekening tersimpan');

  console.log('\n== 6) Ubah status tagihan otomatis (termasuk nominal + kode unik) ==');
  const tagA = db.prepare('SELECT * FROM tagihan WHERE id=?').get(A.tag.id);
  ok(tagA.status === 'lunas', 'tagihan 200.000 + kode unik 38 otomatis LUNAS dengan mutasi 200038', tagA.status);
  ok(tagA.dibayar === 200038, 'yang tercatat dibayar = total tagihan (200.038 termasuk kode unik)', String(tagA.dibayar));
  const mutA = db.prepare("SELECT * FROM mutasi_bank WHERE referensi='moota:mut-A1'").get();
  ok(mutA.terrekonsiliasi === 1 && mutA.tagihan_id === A.tag.id, 'mutasi tertaut ke tagihan & terrekonsiliasi');
  ok(mutA.bank_id === rekening[0].id, 'mutasi tertaut ke rekening hasil sinkronisasi', `${mutA.bank_id} vs ${rekening[0].id}`);
  const bayar = db.prepare("SELECT * FROM pembayaran WHERE referensi='moota:mut-A1'").get();
  ok(!!bayar && bayar.jumlah === 200038, 'pembayaran tercatat dengan referensi mutasi');
  const kas = db.prepare("SELECT * FROM keuangan WHERE sumber='tagihan' ORDER BY id DESC LIMIT 1").get();
  ok(!!kas && kas.nominal === 200038, 'kas masuk ikut tercatat', JSON.stringify(kas && { nominal: kas.nominal }));

  console.log('\n== 7) Tarik ulang: idempoten (tidak menggandakan) ==');
  moota.state.panggilan.length = 0;
  r = await c.post('/admin/billing/rekonsiliasi/moota', { _csrf: tok });
  ok(/0 mutasi baru ditarik dari Moota/.test(loc(r)), 'tarik kedua: 0 mutasi baru (idempoten)', loc(r).slice(0, 160));
  ok(/3 sudah pernah tercatat/.test(loc(r)), 'mutasi yang sudah ada dilaporkan dilewati', loc(r).slice(0, 190));
  ok(db.prepare("SELECT COUNT(*) c FROM mutasi_bank WHERE sumber='moota'").get().c === 3, 'jumlah baris tetap 3');
  ok(db.prepare("SELECT COUNT(*) c FROM rekening_bank WHERE vendor='moota'").get().c === 1, 'rekening tidak dobel saat tarik ulang');

  console.log('\n== 8) Rate limit Moota (429) ditangani, bukan crash ==');
  moota.state.mode429 = true;
  r = await c.post(`/admin/integrasi/mutasi/${akun.id}/tes`, { _csrf: tok });
  ok(r.status === 302 && /membatasi permintaan/i.test(loc(r)), 'tes saat 429 memberi pesan rate limit', loc(r).slice(0, 150));
  r = await c.req('/admin/integrasi/mutasi');
  ok(r.status === 200, 'halaman tetap terbuka setelah 429');
  r = await c.post('/admin/billing/rekonsiliasi/moota', { _csrf: tok });
  ok(r.status === 302 && /membatasi permintaan/i.test(loc(r)), 'tarik mutasi saat 429 dijawab jujur', loc(r).slice(0, 150));
  moota.state.mode429 = false;
  // cooldown: panggilan berikutnya tidak menembak API sampai retry-after lewat
  const sebelumCooldown = moota.state.panggilan.length;
  r = await c.post('/admin/billing/rekonsiliasi/moota', { _csrf: tok });
  ok(/membatasi permintaan/i.test(loc(r)) || moota.state.panggilan.length === sebelumCooldown,
    'permintaan berikutnya menunggu cooldown (tidak membanjiri Moota)', `panggilan +${moota.state.panggilan.length - sebelumCooldown}`);

  console.log('\n== 9) Webhook Moota: nominal desimal diperlakukan sama ==');
  wa.state.terkirim.length = 0;
  tok = c.csrf((await c.req('/admin/integrasi/mutasi')).text);
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota', token: tokenBenar, status: '1',
    auto_status: '1', base_url: `http://127.0.0.1:${MOOTA_PORT}`, webhook_secret: 'SEC-MOOTA',
    kirim_wa: '1', no_wa: '6281200003333',
    text_masuk: 'MASUK {norek} nominal {nominal} — {remark}', text_keluar: 'KELUAR {nominal}'
  });
  const keyWebhook = db.prepare('SELECT webhook_key FROM integrasi_mutasi WHERE id=?').get(akun.id).webhook_key;
  const wr = await fetch(`${BASE}/webhook/mutasi/${keyWebhook}?token=SEC-MOOTA`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{
      mutation_id: 'mut-W1', bank_id: 'V1ajMoBakvL', account_number: '1761611611',
      date: hariIni + ' 00:00:00', amount: '75025.00', type: 'CR',
      description: 'TRSF WEBHOOK', balance: '900000.00'
    }])
  });
  const bodyW = await wr.json();
  ok(wr.status === 200 && bodyW.masuk === 1, 'webhook memproses 1 mutasi', JSON.stringify(bodyW).slice(0, 120));
  const mutW = db.prepare("SELECT * FROM mutasi_bank WHERE referensi='moota:mut-W1'").get();
  ok(!!mutW && mutW.jumlah === 75025, 'webhook: "75025.00" → 75025', mutW && String(mutW.jumlah));
  const waW = wa.state.terkirim[0];
  ok(!!waW && /nominal 75025/.test(waW.body || ''), 'WhatsApp mutasi memakai nominal benar', (waW && waW.body || '').slice(0, 90));
  ok(!!waW && !/\{nominal\}|\{norek\}|\{remark\}/.test(waW.body || ''), 'placeholder pesan terisi semua');

  console.log('\n== 10) Halaman Profil menampilkan endpoint & status token ==');
  r = await c.req(`/admin/integrasi/mutasi/${akun.id}/profil`);
  ok(r.status === 200 && /Base URL API/.test(unesc(r.text)), 'Profil menyebut Base URL API');
  ok(/API tarik mutasi/.test(unesc(r.text)) && /tersedia/.test(unesc(r.text)),
    'Profil menyatakan API tarik mutasi tersedia untuk Moota',
    (/API tarik mutasi[\s\S]{0,80}/.exec(unesc(r.text)) || [])[0] || '');
  ok(/URL Webhook Aplikasi/.test(unesc(r.text)) && /\/mutation\/webhook/.test(unesc(r.text)),
    'URL webhook memakai host aktif (/mutation/webhook)');
  ok(/127\.0\.0\.1:/.test(unesc(r.text)), 'URL webhook memakai host yang diakses (bisa dicapai)', (/(http:\/\/127[^<\s]*webhook[^<\s]*)/.exec(unesc(r.text)) || [])[0]);
  ok(/Izin token \(JWT\)|Token berlaku sampai/.test(r.text), 'info token ditampilkan');

  console.log('\n== 11) Whitelist IP webhook tidak bisa ditembus header palsu ==');
  tok = c.csrf((await c.req('/admin/integrasi/mutasi')).text);
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota', token: tokenBenar, status: '1',
    auto_status: '1', base_url: `http://127.0.0.1:${MOOTA_PORT}`, webhook_secret: 'SEC-MOOTA',
    kirim_wa: '0', no_wa: '', batasi_ip: '1', whitelist_ip: '103.236.201.178',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });
  const kirimWebhook = (payload, headers = {}) => fetch(`${BASE}/webhook/mutasi/${keyWebhook}?token=SEC-MOOTA`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload)
  });
  // Payload MUTASI nyata (bukan ping): whitelist IP hanya menolak permintaan berisi data.
  // Ping “Check URL” tetap dijawab 200 + peringatan agar tombol di Moota bisa lolos.
  const mutasiUji = (id) => [{
    mutation_id: id, bank_id: 'V1ajMoBakvL', account_number: '1761611611',
    date: hariIni + ' 00:00:00', amount: '12345.00', type: 'CR', description: 'UJI WHITELIST'
  }];
  let nWh = 0;
  const mutasiBaru = () => mutasiUji('whl-' + (++nWh) + '-' + Date.now());

  // IP asli (proxy menambahkan di kanan) → dilayani
  let w = await kirimWebhook(mutasiBaru(), { 'X-Forwarded-For': '103.236.201.178' });
  ok(w.status === 200, 'IP Moota di whitelist dilayani', String(w.status));

  // Klien memalsukan XFF berisi IP whitelist; proxy menambahkan IP asli di KANAN
  w = await kirimWebhook(mutasiBaru(), { 'X-Forwarded-For': '103.236.201.178, 198.51.100.7' });
  ok(w.status === 403, 'XFF palsu (IP whitelist di kiri) DITOLAK', String(w.status));
  const isi403 = await w.text();
  ok(/198\.51\.100\.7/.test(isi403), 'penolakan menyebut IP asli (kanan), bukan yang dipalsukan', isi403.slice(0, 110));

  // Beberapa entri palsu sekaligus
  w = await kirimWebhook(mutasiBaru(), { 'X-Forwarded-For': '103.236.201.178, 103.236.201.178, 203.0.113.9' });
  ok(w.status === 403, 'beberapa entri XFF palsu tetap ditolak', String(w.status));

  // Tanpa header sama sekali (loopback dari harness) → bukan IP whitelist
  w = await kirimWebhook(mutasiBaru());
  ok(w.status === 403, 'tanpa XFF (loopback) ditolak', String(w.status));

  // --- skenario Cloudflare (diukur dari server live: xff="ip_klien, ip_edge", cf-connecting-ip="ip_klien") ---
  w = await kirimWebhook(mutasiBaru(), { 'X-Forwarded-For': '103.236.201.178, 172.69.165.38', 'CF-Connecting-IP': '103.236.201.178' });
  ok(w.status === 200, 'di balik Cloudflare: IP Moota tetap dilayani', String(w.status));

  w = await kirimWebhook(mutasiBaru(), { 'X-Forwarded-For': '103.236.201.178, 198.51.100.9, 172.69.165.38', 'CF-Connecting-IP': '198.51.100.9' });
  ok(w.status === 403, 'di balik Cloudflare: entri XFF palsu (IP whitelist di kiri) DITOLAK', String(w.status));
  const isiCf = await w.text();
  ok(/198\.51\.100\.9/.test(isiCf), 'penolakan menyebut IP asli dari CF, bukan yang dipalsukan', isiCf.slice(0, 120));

  // CF-Connecting-IP dipalsukan tanpa lewat Cloudflare (hop langsung loopback) → diabaikan
  w = await kirimWebhook(mutasiBaru(), { 'CF-Connecting-IP': '103.236.201.178' });
  ok(w.status === 403, 'CF-Connecting-IP palsu tanpa hop Cloudflare diabaikan', String(w.status));
  const isiCf2 = await w.json();
  ok(isiCf2.ip === '127.0.0.1' && !/IP 103\.236\.201\.178/.test(isiCf2.message),
    'IP palsu tidak dianggap sebagai klien (dipakai IP hop sebenarnya)', `${isiCf2.ip} · ${isiCf2.message}`);

  // IP lain → ditolak dan alasannya dicatat lengkap dengan rantai IP
  const logIp = db.prepare("SELECT pesan FROM log_integrasi WHERE layanan='moota' AND pesan LIKE '%whitelist%' ORDER BY id DESC LIMIT 1").get();
  ok(!!logIp && /xff=\[/.test(logIp.pesan) && /cf=\[/.test(logIp.pesan),
    'log menyimpan rantai header IP untuk diagnosa', logIp ? logIp.pesan.slice(0, 110) : '-');

  // Matikan lagi pembatasan IP untuk sisa pengujian
  tok = c.csrf((await c.req('/admin/integrasi/mutasi')).text);
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota', token: tokenBenar, status: '1',
    auto_status: '1', base_url: `http://127.0.0.1:${MOOTA_PORT}`, webhook_secret: 'SEC-MOOTA',
    kirim_wa: '0', no_wa: '', batasi_ip: '0', whitelist_ip: '',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });
  w = await kirimWebhook(mutasiBaru());
  ok(w.status === 200, 'tanpa pembatasan IP, webhook kembali dilayani', String(w.status));

  console.log('\n== 12) Token terpotong ditolak saat simpan (bukan 401 misterius) ==');
  tok = c.csrf((await c.req('/admin/integrasi/mutasi')).text);
  const tokenPotong = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJucWllNHN3OGx'.padEnd(259, 'A');
  r = await c.post('/admin/integrasi/mutasi/simpan', { _csrf: tok, id: String(akun.id), nama: 'Moota', token: tokenPotong, status: '1' });
  ok(/tidak lengkap/i.test(loc(r)), 'token terpotong ditolak saat simpan', loc(r).slice(0, 140));
  ok(db.prepare('SELECT token FROM integrasi_mutasi WHERE id=?').get(akun.id).token === tokenBenar, 'token lama tidak tertimpa token rusak');

  // token dengan baris baru dibersihkan (bukan ditolak)
  tok = c.csrf((await c.req('/admin/integrasi/mutasi')).text);
  await c.post('/admin/integrasi/mutasi/simpan', {
    _csrf: tok, id: String(akun.id), nama: 'Moota', token: `${tokenBenar.slice(0, 20)}\n${tokenBenar.slice(20)}`, status: '1',
    auto_status: '1', base_url: `http://127.0.0.1:${MOOTA_PORT}`, kirim_wa: '0', no_wa: '',
    text_masuk: 'MASUK {nominal}', text_keluar: 'KELUAR {nominal}'
  });
  ok(db.prepare('SELECT token FROM integrasi_mutasi WHERE id=?').get(akun.id).token === tokenBenar,
    'spasi/baris baru pada token dibuang otomatis');

  console.log('\n== 13) Log integrasi mencatat panggilan Moota ==');
  const log = db.prepare("SELECT * FROM log_integrasi WHERE layanan='moota' ORDER BY id").all();
  ok(log.length >= 4, 'panggilan Moota tercatat', String(log.length));
  ok(log.some(l => /daftar bank/.test(l.aksi) && l.status === 'ok'), 'log daftar bank ok');
  ok(log.some(l => /mutasi hal 1/.test(l.aksi) && l.status === 'ok'), 'log mutasi ok');
  ok(log.some(l => l.status === 'gagal'), 'log kegagalan (token salah/429) ikut tercatat');

  await moota.close(); await wa.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

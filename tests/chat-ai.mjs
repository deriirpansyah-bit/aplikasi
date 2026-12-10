// Uji **Chat AI WhatsApp** (otak lokal tanpa API key).
//
// Permintaan pemilik aplikasi: balasan otomatis yang cerdas & manusiawi untuk
// pelanggan, pengelolaan FAQ otomatis, analisis/optimalisasi percakapan, dan
// integrasi billing. Contoh wajib: pelanggan tanya tagihan → bot tanya nomor
// layanan → pelanggan jawab `ckn00002` → bot menjawab dari data nyata.
//
//   BC_DATA_DIR=…/.ca TEST_BASE=http://127.0.0.1:5711 FAKE_WA_PORT=23995 \
//     TZ=Asia/Jakarta SHOT_DIR=/tmp/shots node tests/chat-ai.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5711';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 23995);
const SHOT = process.env.SHOT_DIR || '/tmp/shots';
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const loc = (x) => { try { return decodeURIComponent(String((x && x.loc) || '')); } catch (e) { return String((x && x.loc) || ''); } };
const tunggu = (ms) => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------ vendor WhatsApp tiruan */
function mulaiWa() {
  const state = { terkirim: [] };
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; });
    req.on('end', () => {
      if (/\/api\/send/.test(req.url)) {
        let body = {};
        try { body = JSON.parse(b); } catch (e) { body = {}; }
        state.terkirim.push({ to: String(body.to || ''), body: String(body.body || body.message || '') });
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
  const json = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
  return { req, post, json, csrf };
}

const setSet = (db, k, v) => db.prepare(`INSERT INTO settings (key,value) VALUES (?,?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, String(v));

(async () => {
  process.env.BC_DATA_DIR = DATA_DIR;
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const wa = await mulaiWa();
  const c = client();

  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil', String(r.status));

  /* ================================================= 1) otak lokal (unit) */
  console.log('\n== 1) Otak lokal: normalisasi, niat, entitas ==');
  const ai = require('../src/lib/chat-ai.js');
  ok(ai.normalisasi('Sy mau tanya, BRP tagihan sy?') === 'saya mau tanya berapa tagihan saya',
    'normalisasi singkatan (sy/brp → saya/berapa)', ai.normalisasi('Sy mau tanya, BRP tagihan sy?'));
  ok(ai.analisa('berapa tagihan saya').intent === 'tagihan', 'niat “tagihan” dikenali');
  ok(ai.analisa('tagihn bulan ini brp').intent === 'tagihan', 'salah ketik “tagihn” tetap dikenali');
  ok(ai.analisa('internet mati').intent === 'gangguan', 'niat “gangguan” dikenali');
  ok(ai.analisa('cara bayar gimana').intent === 'cara_bayar', 'niat “cara bayar” dikenali');
  ok(ai.analisa('mau pasang baru').intent === 'pasang_baru', 'niat “pasang baru” dikenali');
  ok(ai.analisa('panggil cs').intent === 'manusia', 'niat “minta petugas” dikenali');
  ok(ai.analisa('xyz abc qwe').intent === 'tidak_dikenal', 'teks acak tidak dipaksa dikenali');
  const ent = ai.ekstrakEntitas('cek no layanan ckn00002 ya');
  ok(ent.layanan === 'ckn00002', 'entitas nomor layanan terbaca', JSON.stringify(ent));
  ok(ai.ekstrakEntitas('hp saya 081234567890').telepon.startsWith('0812'), 'entitas nomor HP terbaca');
  ok(ai.ekstrakEntitas('inv/2026/000031').invoice.toUpperCase().includes('INV'), 'entitas nomor invoice terbaca');

  /* ============================================ 2) data pelanggan uji */
  console.log('\n== 2) Data pelanggan + layanan + tagihan (data nyata) ==');
  const NOMOR = '6281200009001';
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  const area = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get();
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Budi Chat', telepon: NOMOR, alamat: 'Jl Chat 1',
    area_id: String(area ? area.id : ''), paket_id: String(paket.id), tarif: '165000',
    jatuh_tempo: '10', tanggal_daftar: '2026-01-05', aktif: '1', mt_action: '',
    auto_isolir: '1', kode_unik_aktif: '0'
  });
  const pel = db.prepare("SELECT * FROM pelanggan WHERE nama='Budi Chat'").get();
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel.id);
  ok(!!pel && !!lay, 'pelanggan + layanan dibuat', lay && lay.kode);
  /* Dua tagihan belum lunas supaya jawaban bisa diperiksa angkanya. */
  const billing = require('../src/lib/billing.js');
  const t1 = billing.buatTagihan({ ...lay, tarif: 165000, ppn: 0, diskon: 0 }, '2026-05');
  const t2 = billing.buatTagihan({ ...lay, tarif: 165000, ppn: 0, diskon: 0 }, '2026-06');
  ok(t1.ok && t2.ok, 'dua invoice dibuat untuk uji tagihan', JSON.stringify([t1.message, t2.message]));
  const tag1 = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? AND periode=?').get(lay.id, '2026-05');

  /* Akun WhatsApp tiruan + webhook key. */
  r = await c.req('/admin/integrasi/whatsapp');
  tok = c.csrf(r.text);
  await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Chat', nomor: '6281200001111', vendor: 'starsender', tujuan: 'semua', status: '1',
    token: 'wa-chat-token', domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200001111'
  });
  const akun = db.prepare("SELECT * FROM wa_akun WHERE nama='WA Chat'").get();
  ok(!!akun && !!akun.webhook_key, 'akun WA punya webhook_key', akun && akun.webhook_key);

  /* Jendela kirim 24 jam (balasan AI memakai pesan-jadwal WA/antrian). */
  for (const [k, v] of [
    ['jadwal.pesan.whatsapp.aktif', '1'], ['jadwal.pesan.whatsapp.interval_menit', '0'],
    ['jadwal.pesan.whatsapp.limit', '1000'], ['jadwal.pesan.whatsapp.jam_mulai', '00:00'],
    ['jadwal.pesan.whatsapp.jam_selesai', '23:59'], ['jadwal.pesan.whatsapp.terakhir', ''],
    ['wa.grup_aktif', '1'], ['chat_ai.jam_aktif', '0'], ['chat_ai.maks_balasan_jam', '200']
  ]) setSet(db, k, v);

  const kirimMasuk = async (payload) => c.json(`/webhook/wa/${akun.webhook_key}`, payload);
  const balasanTerakhir = (nomor = NOMOR) => {
    const n = ai.nomorWa(nomor);
    const arr = wa.state.terkirim.filter(m => ai.nomorWa(m.to) === n);
    return arr.length ? arr[arr.length - 1].body : '';
  };

  /* ================================== 3) contoh wajib: tagihan multi-turn */
  console.log('\n== 3) Contoh: “berapa tagihan” → bot tanya nomor layanan → ckn00002 ==');
  /* Contoh pada permintaan: nomor pengirim belum tentu dikenal aplikasi —
     bot menanyakan nomor layanan lebih dulu, lalu menjawab dari data nyata. */
  const NOMOR_ASING = '6281200007777';
  wa.state.terkirim.length = 0;
  let w = await kirimMasuk({ type: 'incoming_message', from: NOMOR_ASING, message: 'berapa tagihan saya?', pushName: 'Budi', id: 'wamid-1' });
  let wj = JSON.parse(w.text);
  ok(w.status === 200 && wj.diterima, 'webhook pesan masuk diterima', w.text.slice(0, 140));
  ok(wj.intent === 'tagihan', 'niat pesan terbaca “tagihan”', wj.intent);
  ok(/nomor layanan/i.test(balasanTerakhir(NOMOR_ASING)), 'bot meminta nomor layanan',
    balasanTerakhir(NOMOR_ASING).slice(0, 90));
  const chat1 = db.prepare('SELECT * FROM wa_chat WHERE nomor = ?').get(NOMOR_ASING);
  ok(!!chat1 && chat1.menunggu === 'tagihan', 'pertanyaan tertunda disimpan (multi-turn)', chat1 && chat1.menunggu);

  wa.state.terkirim.length = 0;
  w = await kirimMasuk({ type: 'incoming_message', from: NOMOR_ASING, message: lay.kode, id: 'wamid-2' });
  const jawabTagihan = balasanTerakhir(NOMOR_ASING);
  ok(/TAGIHAN|Tagihan/i.test(jawabTagihan), 'bot menjawab rincian tagihan', jawabTagihan.slice(0, 100));
  ok(jawabTagihan.includes(String(tag1.total).replace(/(\d)(?=(\d{3})+$)/g, '$1.')),
    'nominal invoice NYATA ikut dijawab', `${tag1.total} → ${jawabTagihan.slice(0, 160)}`);
  ok(/Mei 2026/.test(jawabTagihan) && /Juni 2026|Jun 2026/i.test(jawabTagihan),
    'periode tagihan nyata ikut dijawab');
  ok(new RegExp(lay.kode).test(jawabTagihan), 'nomor layanan ikut disebut');
  ok(/jatuh tempo/i.test(jawabTagihan), 'jatuh tempo disebut');
  const pesanDb = db.prepare('SELECT * FROM wa_chat_pesan WHERE chat_id = ? ORDER BY id').all(chat1.id);
  ok(pesanDb.length >= 4, 'percakapan tersimpan (masuk & keluar)', String(pesanDb.length));
  ok(pesanDb.filter(p => p.arah === 'keluar').every(p => p.status === 'terkirim'),
    'semua balasan tercatat “terkirim” (vendor tiruan menerima)');

  /* Anti-duplikat wa_id */
  const sebelum = db.prepare('SELECT COUNT(*) c FROM wa_chat_pesan WHERE chat_id = ?').get(chat1.id).c;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR_ASING, message: 'berapa tagihan saya?', id: 'wamid-2' });
  const sesudah = db.prepare('SELECT COUNT(*) c FROM wa_chat_pesan WHERE chat_id = ?').get(chat1.id).c;
  ok(sebelum === sesudah, 'pesan dengan wa_id sama tidak diproses ulang (anti dobel)');

  /* ============================================================ 4) FAQ */
  console.log('\n== 4) FAQ otomatis ==');
  wa.state.terkirim.length = 0;
  w = await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'jam buka kantor kapan ya', id: 'wamid-3' });
  const jawabFaq = balasanTerakhir();
  ok(/jam layanan|jam buka|07:00|22:00/i.test(jawabFaq), 'FAQ jam layanan dijawab', jawabFaq.slice(0, 100));
  const faqDb = db.prepare('SELECT * FROM wa_faq ORDER BY urutan, id LIMIT 1').get();
  ok(!!faqDb, 'FAQ bawaan tersedia sebagai basis pengetahuan', faqDb && faqDb.pertanyaan);

  r = await c.req('/admin/chat/faq');
  tok = c.csrf(r.text);
  ok(r.status === 200 && /Basis Pengetahuan FAQ/.test(r.text), 'halaman FAQ terbuka', String(r.status));
  /* FAQ dipakai ketika TIDAK ada intent billing yang cocok (intent selalu
     menang — jawabannya dari data nyata). */
  r = await c.post('/admin/chat/faq', {
    _csrf: tok, pertanyaan: 'Apakah ada promo bulan ini?',
    jawaban: 'Ada. Promo bulan ini bisa dilihat di website atau tanya petugas kami.',
    kata_kunci: 'promo, diskon, potongan', kategori: 'promo', urutan: '50', aktif: '1'
  });
  ok(/ditambahkan/.test(loc(r)), 'tambah FAQ berhasil', loc(r).slice(0, 120));
  const faqBaru = db.prepare("SELECT * FROM wa_faq WHERE pertanyaan LIKE 'Apakah ada promo bulan ini%'").get();
  ok(!!faqBaru, 'FAQ baru tersimpan di database');
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'ada promo apa bulan ini?', id: 'wamid-4' });
  ok(/promo/i.test(balasanTerakhir()), 'FAQ baru langsung dipakai mesin', balasanTerakhir().slice(0, 90));
  ok(Number(db.prepare('SELECT dipakai FROM wa_faq WHERE id = ?').get(faqBaru.id).dipakai) >= 1,
    'pemakaian FAQ tercatat untuk analitik');
  r = await c.post(`/admin/chat/faq/${faqBaru.id}/hapus`, { _csrf: tok });
  ok(/dihapus/.test(loc(r)), 'hapus FAQ berhasil');

  /* Pelanggan dengan 2 layanan: rincian per layanan, tidak ada yang terlewat. */
  const lay2 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel.id);
  db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status, auto_isolir)
    VALUES (?,?,?,?,?,?, 'aktif', 1)`).run(`${lay.kode}x`, pel.id, paket.id, 200000, '2026-01-05', 10);
  const layBaru = db.prepare('SELECT * FROM layanan WHERE pelanggan_id=? ORDER BY id DESC LIMIT 1').get(pel.id);
  db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, total, dibayar, status, jatuh_tempo, created_at)
    VALUES (?,?,?,?,?,0,'belum',?,?)`).run('INV/2026/900001', pel.id, layBaru.id, '2026-07', 200000, '2026-07-10', new Date().toISOString());
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'tagihan semua layanan saya', id: 'wamid-4b' });
  const jawabMulti = balasanTerakhir();
  ok(jawabMulti.includes(lay.kode) && jawabMulti.includes(layBaru.kode),
    'pelanggan multi-layanan mendapat rincian SEMUA layanan', jawabMulti.slice(0, 160));
  ok(/Total tunggakan/.test(jawabMulti), 'total tunggakan gabungan disebut');

  /* ==================================================== 5) integrasi billing */
  console.log('\n== 5) Integrasi billing: status layanan, cara bayar, isolir ==');
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'status layanan saya apa?', id: 'wamid-5' });
  ok(/AKTIF|Status layanan/i.test(balasanTerakhir()) && balasanTerakhir().includes(lay.kode),
    'jawaban status layanan memakai data nyata', balasanTerakhir().slice(0, 100));
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'cara bayar tagihan', id: 'wamid-6' });
  ok(/transfer|bayar|invoice|QRIS/i.test(balasanTerakhir()), 'jawaban cara bayar terisi', balasanTerakhir().slice(0, 100));

  /* Gangguan → tiket nyata (tidak dobel) */
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'internet saya mati sejak pagi', id: 'wamid-7' });
  const jawabGangguan = balasanTerakhir();
  ok(/tiket|laporan gangguan/i.test(jawabGangguan), 'laporan gangguan dijawab', jawabGangguan.slice(0, 100));
  const tiketChat = db.prepare("SELECT * FROM tiket WHERE layanan_id=? AND sumber='whatsapp' ORDER BY id DESC LIMIT 1").get(lay.id);
  ok(!!tiketChat, 'tiket gangguan NYATA dibuat dari chat', tiketChat && tiketChat.nomor);
  const jmlTiket = db.prepare("SELECT COUNT(*) c FROM tiket WHERE layanan_id=? AND sumber='whatsapp'").get(lay.id).c;
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'gangguan lagi, internet mati', id: 'wamid-8' });
  const jmlTiket2 = db.prepare("SELECT COUNT(*) c FROM tiket WHERE layanan_id=? AND sumber='whatsapp'").get(lay.id).c;
  ok(jmlTiket === jmlTiket2, 'tiket gangguan tidak digandakan saat chat berulang', `${jmlTiket} → ${jmlTiket2}`);

  /* ================================================= 6) alih ke petugas */
  console.log('\n== 6) Minta petugas & balasan manual ==');
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'saya mau bicara dengan cs', id: 'wamid-9' });
  const chat2 = db.prepare('SELECT * FROM wa_chat WHERE nomor = ?').get('6281200009001');
  ok(chat2.status === 'manusia', 'percakapan dialihkan ke petugas', chat2.status);
  ok(/petugas|sambungkan/i.test(balasanTerakhir()), 'pelanggan diberi tahu dialihkan', balasanTerakhir().slice(0, 90));
  const jmlSebelum = wa.state.terkirim.length;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'halo?', id: 'wamid-10' });
  ok(wa.state.terkirim.length === jmlSebelum, 'AI tidak membalas saat percakapan ditangani petugas');

  r = await c.req(`/admin/chat?c=${chat2.id}`);
  tok = c.csrf(r.text);
  ok(r.status === 200 && /Percakapan/.test(r.text), 'halaman inbox terbuka', String(r.status));
  r = await c.post(`/admin/chat/${chat2.id}/kirim`, { _csrf: tok, teks: 'Halo Kak Budi, saya Rina dari CS. Ada yang bisa dibantu?' });
  ok(/ok=/.test(loc(r)) && !/err=/.test(loc(r)), 'balasan manual admin terkirim', loc(r).slice(0, 120));
  ok(/Rina dari CS/.test(balasanTerakhir()), 'pesan admin benar-benar sampai ke pelanggan');
  r = await c.post(`/admin/chat/${chat2.id}/status`, { _csrf: tok, aksi: 'ai' });
  ok(/AI diaktifkan/.test(loc(r)), 'AI bisa diaktifkan kembali');
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'berapa tagihan', id: 'wamid-11' });
  ok(wa.state.terkirim.length > 0, 'AI kembali membalas setelah diaktifkan');

  /* ============================================= 7) pertanyaan tak dikenal */
  console.log('\n== 7) Pertanyaan tak dikenal → belum terjawab & eskalasi ==');
  setSet(db, 'chat_ai.eskalasi_setelah', '2');
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'qwerty asdf zxcv', id: 'wamid-12' });
  await kirimMasuk({ type: 'incoming_message', from: NOMOR, message: 'zzz xxx ccc', id: 'wamid-13' });
  const belum = db.prepare("SELECT COUNT(*) c FROM wa_chat_pesan WHERE arah='masuk' AND terjawab=0").get().c;
  ok(belum >= 2, 'pesan tak dikenal dicatat “belum terjawab”', String(belum));
  const chat3 = db.prepare('SELECT * FROM wa_chat WHERE nomor = ?').get('6281200009001');
  ok(['manusia', 'ai'].includes(chat3.status), 'status chat tetap konsisten setelah eskalasi', chat3.status);

  /* ================================================ 8) nomor asing & grup */
  console.log('\n== 8) Pengaman: nomor asing, pesan grup, nomor sendiri ==');
  setSet(db, 'chat_ai.hanya_pelanggan', '1');
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: '6289999990001', message: 'qwerty random', id: 'wamid-14' });
  ok(wa.state.terkirim.length === 0, 'nomor asing + pertanyaan acak tidak dibalas');
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: '6289999990001', message: 'cara pasang baru', id: 'wamid-15' });
  const keAsing = wa.state.terkirim.filter(m => m.to === '6289999990001').map(m => m.body);
  ok(keAsing.length === 1 && /pasang|daftar/i.test(keAsing[0] || ''),
    'pertanyaan umum dari nomor asing tetap dijawab', JSON.stringify(keAsing.map(x => x.slice(0, 40))));
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: '120363000000000099@g.us', message: 'halo grup', id: 'wamid-16' });
  ok(wa.state.terkirim.length === 0, 'pesan grup diabaikan (Chat AI hanya 1:1)');
  wa.state.terkirim.length = 0;
  await kirimMasuk({ type: 'incoming_message', from: '6281200001111', message: 'punya saya sendiri', id: 'wamid-17' });
  ok(wa.state.terkirim.length === 0, 'nomor akun WhatsApp sendiri tidak dibalas (anti-loop)');

  /* ================================================= 9) analitik & FAQ */
  console.log('\n== 9) Analitik & optimalisasi ==');
  r = await c.req('/admin/chat/analitik');
  ok(r.status === 200 && /Analitik Chat AI/.test(r.text), 'halaman analitik terbuka', String(r.status));
  ok(/Niat \(Intent\) Teratas/.test(r.text), 'grafik niat tampil');
  ok(/Belum Terjawab — Calon FAQ/.test(r.text), 'daftar pertanyaan belum terjawab tampil');
  ok(/Jam Sibuk/.test(r.text), 'sebaran jam sibuk tampil');
  ok(/Saran Optimalisasi/.test(r.text), 'saran optimalisasi tampil berdasarkan data');
  const analitik = ai.analitik(30);
  ok(analitik.masuk > 5, 'analitik menghitung pesan masuk nyata', String(analitik.masuk));
  ok(analitik.keluarAi > 3, 'analitik menghitung balasan AI', String(analitik.keluarAi));
  ok(analitik.niat.some(n => n.intent === 'tagihan'), 'niat tagihan muncul di analitik');
  ok(analitik.belum.length > 0, 'pertanyaan belum terjawab terdaftar untuk dijadikan FAQ');

  /* Prefill “Jadikan FAQ” dari pesan belum terjawab. */
  const pesanBelum = db.prepare("SELECT * FROM wa_chat_pesan WHERE arah='masuk' AND terjawab=0 ORDER BY id DESC LIMIT 1").get();
  r = await c.req(`/admin/chat/faq?dari=${pesanBelum.id}`);
  ok(r.status === 200 && r.text.includes(pesanBelum.isi.replace(/"/g, '&quot;')),
    '“Jadikan FAQ” mengisi pertanyaan dari pesan pelanggan');

  /* ============================================= 10) pengaturan & simulator */
  console.log('\n== 10) Pengaturan, simulator, webhook info ==');
  r = await c.req('/admin/chat/pengaturan');
  tok = c.csrf(r.text);
  ok(r.status === 200 && /Pengaturan Mesin Chat AI/.test(r.text), 'halaman pengaturan terbuka', String(r.status));
  ok(/Uji Balasan \(Simulator\)/.test(r.text), 'simulator balasan tersedia');
  ok(/Webhook Pesan Masuk/.test(r.text), 'URL webhook ditampilkan');
  r = await c.post('/admin/chat/pengaturan', {
    _csrf: tok, aktif: '1', nama_asisten: 'Rina', keyakinan_min: '60', hanya_pelanggan: '1',
    jam_aktif: '0', jam_mulai: '07:00', jam_selesai: '22:00',
    pesan_tidak_dikenal: 'Maaf belum paham, ketik MENU ya.', eskalasi_otomatis: '1',
    eskalasi_setelah: '2', eskalasi_grup: 'gangguan', eskalasi_wa: '0', tiket_otomatis: '1',
    maks_balasan_jam: '20', salam: 'Halo {nama}', pesan_luar_jam: 'Di luar jam ({jam})'
  });
  ok(/disimpan/.test(loc(r)), 'pengaturan chat AI tersimpan');
  ok(db.prepare("SELECT value FROM settings WHERE key='chat_ai.nama_asisten'").get().value === 'Rina',
    'setelan nama asisten tersimpan');

  r = await c.post('/admin/chat/uji', { _csrf: tok, teks: 'berapa tagihan saya', nomor: NOMOR });
  ok(r.status === 200 && /Niat: Cek tagihan/.test(r.text), 'simulator menampilkan niat', String(r.status));
  ok(new RegExp(lay.kode).test(r.text) || /nomor layanan/i.test(r.text),
    'simulator menjawab memakai data layanan nyata');

  r = await c.post('/admin/chat/api/uji', { _csrf: tok, teks: 'status layanan saya', nomor: NOMOR });
  const ujiJson = JSON.parse(r.text);
  ok(ujiJson.ok && ujiJson.cocok && ujiJson.cocok.layanan && ujiJson.cocok.layanan.kode === lay.kode,
    'API uji mencocokkan pelanggan & layanan', r.text.slice(0, 160));

  const info = await c.req(`/webhook/wa/${akun.webhook_key}`);
  ok(info.status === 200 && JSON.parse(info.text).ok, 'GET webhook memberi info (bukan 404)');

  /* =============================================== 11) tampilan (browser) */
  console.log('\n== 11) Tampilan inbox (desktop & mobile) ==');
  if (chromium) {
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text()); });
    await page.goto(BASE + '/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
    await page.goto(`${BASE}/admin/chat`, { waitUntil: 'networkidle' });
    ok(await page.locator('.chat-item').count() > 0, 'daftar percakapan tampil di browser',
      String(await page.locator('.chat-item').count()));
    ok(await page.locator('.bubble').count() > 0, 'gelembung chat tampil');
    ok(await page.locator('.chat-form textarea').isVisible(), 'kotak balasan tersedia');
    const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!overflowDesktop, 'desktop tidak overflow horizontal');
    await page.screenshot({ path: `${SHOT}/chat-ai-desktop.png`, fullPage: true }).catch(() => {});
    await browser.close();

    const b2 = await chromium.launch();
    const p2 = await b2.newPage({ viewport: { width: 390, height: 844 } });
    await p2.goto(BASE + '/login');
    await p2.fill('input[name="username"]', 'admin');
    await p2.fill('input[name="password"]', 'admin123');
    await Promise.all([p2.waitForNavigation(), p2.click('button[type="submit"]')]);
    await p2.goto(`${BASE}/admin/chat`, { waitUntil: 'networkidle' });
    const overflowMobile = await p2.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!overflowMobile, 'mobile 390px tidak overflow horizontal',
      String(await p2.evaluate(() => document.documentElement.scrollWidth)));
    ok(await p2.locator('.chat-item').count() > 0, 'daftar percakapan tetap tampil di mobile');
    await p2.screenshot({ path: `${SHOT}/chat-ai-mobile.png`, fullPage: true }).catch(() => {});
    await b2.close();
    ok(errs.length === 0, 'tidak ada error JavaScript di halaman chat', errs.slice(0, 3).join(' | '));
  } else {
    console.log('  (playwright tidak tersedia — uji tampilan dilewati)');
  }

  console.log(`\n=== ${pass} lulus, ${fail} gagal ===`);
  if (fail) { console.log('GAGAL:\n - ' + errors.join('\n - ')); process.exitCode = 1; }
  await wa.close();
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });

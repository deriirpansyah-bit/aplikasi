// Uji **“Tandai Lunas / Pembayaran Cepat”** dengan metode pembayaran + bukti upload:
//   • modal tersedia di Daftar Invoice, Langkah Cepat (Pembayaran Cepat), detail
//     tagihan, dan Topup Wallet; pilihan metode = cash / transfer / Payment Gateway / VA;
//   • POST tandai lunas menyimpan metode (pembayaran.metode_id & provider), nominal,
//     tanggal, no. referensi, **bukti pembayaran** (URL media) + catatan;
//   • bukti tampil (thumbnail) di riwayat pembayaran detail tagihan;
//   • unggah bukti memakai media proxy platform (diuji dengan proxy tiruan);
//   • pembayaran sebagian tetap tercatat “sebagian”;
//   • topup wallet ditandai lunas menyimpan metode & bukti.
//
//   BC_DATA_DIR=…/.tlunas APP_MEDIA_BASE=http://127.0.0.1:29701 APP_MEDIA_TOKEN=uji \
//   FAKE_MEDIA_PORT=29701 TEST_BASE=http://127.0.0.1:7210 node tests/tandai-lunas.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7210';
const DATA_DIR = process.env.BC_DATA_DIR;
const MEDIA_PORT = Number(process.env.FAKE_MEDIA_PORT || 29701);
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- media proxy tiruan */
function mulaiMedia() {
  const state = { unggahan: [], token: process.env.APP_MEDIA_TOKEN || 'uji' };
  const server = http.createServer((req, res) => {
    let isi = 0;
    req.on('data', (c) => { isi += c.length; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (!/^\/api\/app-media\/upload/.test(req.url)) return kirim(404, { ok: false, message: 'not found' });
      if (String(req.headers['x-app-media-token'] || '') !== state.token) {
        return kirim(403, { ok: false, message: 'Token media ditolak.' });
      }
      const nama = decodeURIComponent((/[?&]filename=([^&]*)/.exec(req.url) || [])[1] || 'bukti.png');
      const ext = (nama.match(/\.([a-z0-9]+)$/i) || [])[1] || '';
      if (!['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg'].includes(String(ext).toLowerCase())) {
        return kirim(400, { ok: false, message: `Ekstensi .${ext} tidak didukung` });
      }
      const url = `https://cdn.uji.test/app-media/bukti-${state.unggahan.length + 1}.${ext}`;
      state.unggahan.push({ nama, url, byte: isi });
      return kirim(200, { ok: true, url });
    });
  });
  return new Promise((r) => server.listen(MEDIA_PORT, '127.0.0.1', () => r({
    state, close: () => new Promise((x) => server.close(x))
  })));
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
  const unggah = (nama, buf, tok) => req(`/admin/tagihan/unggah-bukti?nama=${encodeURIComponent(nama)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': tok }, body: buf
  });
  return { req, post, csrf, unggah };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const run = async () => {
  const media = await mulaiMedia();
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);
  const paketId = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get().id;
  const hariIni = new Date().toISOString().slice(0, 10);

  /* -------------------------------- data uji: pelanggan + 3 tagihan */
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Lunas', telepon: '081200007001', alamat: 'Jl. Lunas No. 1',
    paket_id: String(paketId), tarif: '200000', jatuh_tempo: '10', aktif: '1',
    tanggal_daftar: hariIni, auto_isolir: '1', maks_hari_isolir: '0', kode_unik_aktif: '0', kirim_tagihan: '0'
  });
  const pelId = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  const lay = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ?').get(pelId);
  ok(!!pelId && !!lay, 'pelanggan & layanan uji dibuat');
  const buatTagihan = (periode) => db.prepare(`INSERT INTO tagihan (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak,
      biaya_admin, diskon, denda, total, dibayar, jatuh_tempo, status, created_at, catatan)
      VALUES (?,?,?,?,200000,0,0,0,0,200000,0,?, 'belum', ?, 'uji tandai lunas')`).run(
    'INV-LNS-' + periode, pelId, lay.id, periode, hariIni, new Date().toISOString()).lastInsertRowid;
  const tag1 = buatTagihan('2031-01');
  const tag2 = buatTagihan('2031-02');
  const tag3 = buatTagihan('2031-03');
  ok(!!tag1 && !!tag2 && !!tag3, 'tiga invoice belum lunas disiapkan');

  /* ------------------------------------------- 1) modal di semua menu */
  console.log('\n== 1) Modal tandai lunas tersedia di semua menu ==');
  r = await c.req('/admin/tagihan');
  ok(/id="modal-lunas"/.test(r.text), 'Daftar Invoice: modal Pembayaran Cepat ada');
  ok(/assets\/js\/lunas\.js/.test(r.text), 'Daftar Invoice: script lunas.js dimuat');
  ok((r.text.match(/data-lunas="/g) || []).length >= 3, 'Daftar Invoice: tombol tandai lunas per baris',
    String((r.text.match(/data-lunas="/g) || []).length));
  const opsi = ((r.text.match(/name="metode_kode"[\s\S]{0,600}?<\/select>/) || [''])[0].match(/value="(\w+)"/g) || []);
  ok(opsi.length === 4, 'peringkat metode: 4 pilihan', JSON.stringify(opsi));
  ['cash', 'transfer', 'pg', 'va'].forEach((k) => {
    ok(opsi.includes(`value="${k}"`), `metode tersedia: ${k}`);
  });
  ok(/Bukti Pembayaran/.test(teks(r.text)) && /data-unggah-bukti/.test(r.text),
    'modal punya unggah bukti pembayaran');
  ok(/Catatan \/ Keterangan/.test(teks(r.text)), 'modal punya kolom catatan/keterangan');

  r = await c.req('/admin/cepat');
  ok(/Pembayaran Cepat Invoice/.test(r.text), 'Langkah Cepat: kartu Pembayaran Cepat ada');
  ok(/id="modal-lunas"/.test(r.text), 'Langkah Cepat: modal tersedia');
  ok((r.text.match(/data-lunas="/g) || []).length >= 3, 'Langkah Cepat: tombol tandai lunas per invoice');

  r = await c.req(`/admin/tagihan/${tag1}`);
  ok(/id="modal-lunas"/.test(r.text), 'Detail tagihan: modal tersedia');
  ok(/name="metode_kode"/.test(r.text), 'Detail tagihan: form Catat Pembayaran memakai metode kode');
  ok(/name="bukti"/.test(r.text), 'Detail tagihan: form punya input bukti');
  ok(/name="catatan"/.test(r.text), 'Detail tagihan: form punya catatan');

  r = await c.req('/admin/topup');
  ok(/id="modal-lunas"/.test(r.text), 'Topup Wallet: modal tandai lunas tersedia');

  /* -------------------------------------------- 2) unggah bukti bayar */
  console.log('\n== 2) Unggah bukti pembayaran (media proxy) ==');
  r = await c.req('/admin/tagihan');
  tok = c.csrf(r.text);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  let up = await c.unggah('bukti-transfer.png', png, tok);
  let upJson = JSON.parse(up.text);
  ok(up.status === 200 && upJson.ok === true, 'unggah bukti berhasil', `${up.status} ${up.text.slice(0, 90)}`);
  const buktiUrl = upJson.url;
  ok(/^https:\/\/cdn\.uji\.test\//.test(String(buktiUrl)), 'URL bukti dari media proxy', String(buktiUrl));
  ok(media.state.unggahan.length === 1, 'proxy menerima satu berkas', String(media.state.unggahan.length));
  const upPdf = await c.unggah('bukti.pdf', png, tok);
  ok(upPdf.status === 400 && /tidak didukung/i.test(upPdf.text), 'ekstensi tidak didukung ditolak jujur',
    upPdf.text.slice(0, 90));

  /* --------------------------- 3) tandai lunas TRANSFER + bukti + catatan */
  console.log('\n== 3) Tandai lunas: metode Transfer + bukti + keterangan ==');
  r = await c.post(`/admin/tagihan/${tag1}/lunas`, {
    _csrf: tok, jumlah: '200000', metode_kode: 'transfer', tanggal: hariIni,
    referensi: 'TRF-778899', bukti: buktiUrl, bukti_nama: 'bukti-transfer.png',
    catatan: 'Transfer BCA a/n pelanggan, sudah dicek mutasi'
  });
  ok(r.status === 302, 'POST tandai lunas diterima', String(r.status));
  ok(/LUNAS/.test(loc(r)) && /Transfer/.test(loc(r)), 'flash menyebut LUNAS + metode Transfer', loc(r).slice(0, 170));
  const t1 = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tag1);
  ok(t1.status === 'lunas' && t1.dibayar === 200000, 'tagihan menjadi lunas', `${t1.status}/${t1.dibayar}`);
  const pay1 = db.prepare('SELECT pm.*, m.kode AS m_kode, m.nama AS m_nama FROM pembayaran pm LEFT JOIN metode_pembayaran m ON m.id = pm.metode_id WHERE pm.tagihan_id = ? ORDER BY pm.id DESC').get(tag1);
  ok(!!pay1, 'baris pembayaran tercatat');
  ok(pay1 && pay1.m_kode === 'transfer', 'metode pembayaran = transfer', pay1 && pay1.m_kode);
  ok(pay1 && pay1.bukti === buktiUrl, 'URL bukti tersimpan di pembayaran', pay1 && pay1.bukti);
  ok(pay1 && pay1.bukti_nama === 'bukti-transfer.png', 'nama berkas bukti tersimpan', pay1 && pay1.bukti_nama);
  ok(pay1 && pay1.referensi === 'TRF-778899', 'no. referensi tersimpan', pay1 && pay1.referensi);
  ok(pay1 && /sudah dicek mutasi/.test(String(pay1.catatan)), 'catatan/keterangan tersimpan', pay1 && pay1.catatan);
  ok(pay1 && pay1.tanggal === hariIni, 'tanggal bayar tersimpan', pay1 && pay1.tanggal);
  const kas1 = db.prepare("SELECT * FROM keuangan WHERE ref_tipe='tagihan' AND ref_id=? ORDER BY id DESC").get(tag1);
  ok(!!kas1 && kas1.nominal === 200000, 'kas masuk tercatat', JSON.stringify(kas1 && kas1.nominal));

  r = await c.req(`/admin/tagihan/${tag1}`);
  ok(/bukti-mini/.test(r.text), 'riwayat pembayaran menampilkan thumbnail bukti');
  ok(new RegExp(String(buktiUrl).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(r.text), 'tautan bukti tampil');
  ok(/sudah dicek mutasi/.test(teks(r.text)), 'keterangan tampil di riwayat pembayaran');

  /* ---------------------------------- 4) metode lain: cash, pg, va */
  console.log('\n== 4) Metode lain: Cash, Payment Gateway, Virtual Account ==');
  // Label metode berasal dari master `metode_pembayaran` (cash → “Tunai”).
  for (const [tag, kode, label] of [[tag2, 'cash', '(Cash|Tunai)'], [tag3, 'pg', 'Payment Gateway']]) {
    r = await c.req('/admin/tagihan');
    tok = c.csrf(r.text);
    r = await c.post(`/admin/tagihan/${tag}/lunas`, { _csrf: tok, metode_kode: kode, catatan: `bayar ${kode}` });
    ok(r.status === 302 && new RegExp(label, 'i').test(loc(r)), `metode ${kode} diterima`, loc(r).slice(0, 140));
    const p = db.prepare(`SELECT pm.*, m.kode AS m_kode FROM pembayaran pm LEFT JOIN metode_pembayaran m ON m.id = pm.metode_id
      WHERE pm.tagihan_id = ? ORDER BY pm.id DESC`).get(tag);
    ok(p && p.m_kode === kode, `pembayaran ${kode} memakai metode ${kode}`, p && p.m_kode);
    if (kode === 'pg') ok(p && p.provider === 'pg', 'provider = pg untuk Payment Gateway', p && p.provider);
    const tt = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tag);
    ok(tt.status === 'lunas' && tt.dibayar === 200000, `tagihan ${kode} lunas`, `${tt.status}/${tt.dibayar}`);
  }

  /* --------------------------------------- 5) VA + pembayaran sebagian */
  console.log('\n== 5) Virtual Account + pembayaran sebagian ==');
  const tag4 = buatTagihan('2031-04');
  r = await c.req('/admin/tagihan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tagihan/${tag4}/lunas`, { _csrf: tok, metode_kode: 'va', jumlah: '75000', referensi: 'VA-123456' });
  ok(r.status === 302 && /sebagian/i.test(loc(r)), 'nominal sebagian → status sebagian', loc(r).slice(0, 140));
  const t4 = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tag4);
  ok(t4.status === 'sebagian' && t4.dibayar === 75000, 'tagihan tercatat sebagian 75.000', `${t4.status}/${t4.dibayar}`);
  const p4 = db.prepare(`SELECT pm.*, m.kode AS m_kode FROM pembayaran pm LEFT JOIN metode_pembayaran m ON m.id = pm.metode_id
    WHERE pm.tagihan_id = ? ORDER BY pm.id DESC`).get(tag4);
  ok(p4 && p4.m_kode === 'va' && p4.provider === 'va', 'metode VA + provider va', `${p4 && p4.m_kode}/${p4 && p4.provider}`);
  ok(p4 && p4.status === 'sebagian', 'baris pembayaran berstatus sebagian', p4 && p4.status);

  /* --------------------------------------------- 6) topup wallet lunas */
  console.log('\n== 6) Topup Wallet: tandai lunas menyimpan metode & bukti ==');
  db.prepare(`INSERT INTO topup_saldo (nomor, pelanggan_id, nominal, status, provider, created_at)
    VALUES ('TU-UJI-1', ?, 100000, 'menunggu', '', ?)`).run(pelId, new Date().toISOString());
  const topup = db.prepare("SELECT * FROM topup_saldo WHERE nomor = 'TU-UJI-1'").get();
  r = await c.req('/admin/topup');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/topup/${topup.id}/lunas`, {
    _csrf: tok, metode_kode: 'transfer', bukti: buktiUrl, bukti_nama: 'bukti-transfer.png', catatan: 'transfer topup'
  });
  ok(r.status === 302, 'POST topup lunas diterima', String(r.status));
  const topup2 = db.prepare('SELECT * FROM topup_saldo WHERE id = ?').get(topup.id);
  ok(topup2.status === 'lunas', 'topup menjadi lunas', topup2.status);
  ok(topup2.metode_kode === 'transfer', 'metode topup tersimpan', topup2.metode_kode);
  ok(topup2.bukti === buktiUrl && topup2.bukti_nama === 'bukti-transfer.png', 'bukti topup tersimpan',
    `${topup2.bukti}/${topup2.bukti_nama}`);
  ok(/transfer topup/.test(String(topup2.catatan)), 'keterangan topup tersimpan', topup2.catatan);

  /* -------------------------------- 7) form Catat Pembayaran (detail) */
  console.log('\n== 7) Form Catat Pembayaran di detail tagihan ==');
  const tag5 = buatTagihan('2031-05');
  r = await c.req(`/admin/tagihan/${tag5}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tagihan/${tag5}/bayar`, {
    _csrf: tok, jumlah: '200000', metode_kode: 'transfer', tanggal: hariIni,
    referensi: 'DETAIL-1', bukti: buktiUrl, catatan: 'dari form detail'
  });
  ok(r.status === 302, 'form detail menyimpan pembayaran', String(r.status));
  const p5 = db.prepare(`SELECT pm.*, m.kode AS m_kode FROM pembayaran pm LEFT JOIN metode_pembayaran m ON m.id = pm.metode_id
    WHERE pm.tagihan_id = ? ORDER BY pm.id DESC`).get(tag5);
  ok(p5 && p5.m_kode === 'transfer', 'form detail memakai metode kode (transfer)', p5 && p5.m_kode);
  ok(p5 && p5.bukti === buktiUrl, 'form detail menyimpan bukti', p5 && p5.bukti);

  /* -------------------------------------- 8) validasi & izin unggah */
  console.log('\n== 8) Validasi & keamanan ==');
  const tag6 = buatTagihan('2031-06');
  r = await c.req('/admin/tagihan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tagihan/${tag6}/lunas`, { _csrf: tok, metode_kode: 'cash', jumlah: '0' });
  ok(/lebih dari nol/i.test(loc(r)) || r.status === 200, 'nominal 0 ditolak', loc(r).slice(0, 120));
  ok(db.prepare('SELECT status FROM tagihan WHERE id = ?').get(tag6).status === 'belum', 'tagihan tetap belum lunas');
  const tanpaToken = await fetch(`${BASE}/admin/tagihan/unggah-bukti?nama=x.png`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: png, redirect: 'manual'
  });
  ok([401, 403].includes(tanpaToken.status), 'unggah tanpa CSRF ditolak', String(tanpaToken.status));

  const totalBukti = db.prepare("SELECT COUNT(*) AS c FROM pembayaran WHERE TRIM(COALESCE(bukti,'')) <> ''").get().c;
  ok(totalBukti >= 2, 'beberapa pembayaran menyimpan bukti', String(totalBukti));

  await media.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

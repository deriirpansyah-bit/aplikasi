// Uji "Lupa password" & "Reset password" portal pelanggan (OTP lewat WhatsApp/email).
//
// Yang diuji lewat HTTP + DB nyata (bukan panggilan lib langsung):
//  - tautan Lupa password & Reset password tampil di halaman masuk portal
//  - minta OTP: kode benar-benar diterima vendor WhatsApp tiruan DAN server SMTP tiruan
//  - halaman reset menampilkan tujuan tersensor, hitung mundur, sisa percobaan
//  - kode salah → ditolak + sisa percobaan berkurang, kata sandi TIDAK berubah
//  - kode salah sampai batas → kode mati
//  - validasi kata sandi (minimal 6 karakter, konfirmasi harus sama)
//  - kode benar → kata sandi berubah, sesi portal lama dihapus, kode tidak bisa dipakai ulang
//  - jeda kirim ulang, akun nonaktif, identitas tidak dikenal, fitur dimatikan,
//    kanal WhatsApp saja / email saja (termasuk akun tanpa email → pesan jujur)
//
// Jalankan dengan DB BERSIH di luar folder app:
//   BC_DATA_DIR=/…/.tplp TEST_BASE=http://127.0.0.1:6451 node tests/portal-lupa-password.mjs
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6451';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 28661);
const SMTP_PORT = Number(process.env.FAKE_SMTP_PORT || 28662);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiWa() {
  const state = { terkirim: [], token: 'TOKEN-OTP-1' };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const kirim = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = (() => { try { return JSON.parse(raw || '{}'); } catch (e) { return {}; } })();
      if (req.url === '/api/send') {
        if (String(req.headers.authorization || '') !== state.token) return kirim(401, { success: false, message: 'Invalid API Key' });
        if (!body.to) return kirim(406, { success: false, message: 'The to field is required.' });
        state.terkirim.push({ to: body.to, body: body.body || '' });
        return kirim(200, { success: true, message: 'Message sent' });
      }
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device OTP' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [{ id: 1, name: 'Device OTP', status: 'connected' }] });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

/* -------------------------------------------------------- SMTP tiruan */
function mulaiSmtp() {
  const state = { pesan: [] };
  const server = net.createServer((sock) => {
    sock.write('220 uji-smtp siap\r\n');
    let buffer = '';
    let dataMode = false;
    let current = { to: [], data: '' };
    sock.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (dataMode) {
          if (line === '.') {
            dataMode = false;
            state.pesan.push({ to: current.to.slice(), data: current.data });
            current = { to: [], data: '' };
            sock.write('250 2.0.0 OK queued\r\n');
          } else current.data += line + '\n';
          continue;
        }
        const cmd = line.toUpperCase();
        // Sengaja TIDAK menawarkan STARTTLS supaya nodemailer tetap plain text.
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) sock.write('250-uji-smtp\r\n250-AUTH LOGIN PLAIN\r\n250 OK\r\n');
        else if (cmd.startsWith('AUTH')) sock.write('235 2.7.0 Authentication succeeded\r\n');
        else if (cmd.startsWith('MAIL FROM')) sock.write('250 2.1.0 OK\r\n');
        else if (cmd.startsWith('RCPT TO')) {
          const to = line.slice(line.indexOf(':') + 1).trim().replace(/^</, '').replace(/>$/, '');
          current.to.push(to);
          sock.write('250 2.1.5 OK\r\n');
        } else if (cmd === 'DATA') { dataMode = true; sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (cmd === 'QUIT') { sock.write('221 2.0.0 Bye\r\n'); sock.end(); }
        else if (cmd === 'RSET') sock.write('250 2.0.0 OK\r\n');
        else sock.write('250 2.0.0 OK\r\n');
      }
    });
    sock.on('error', () => { /* diabaikan */ });
  });
  return new Promise(r => server.listen(SMTP_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

/* ----------------------------------------------------------------- client */
function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=') || pair.startsWith('bc_portal=')) cookie = [cookie, pair].filter(Boolean).join('; ');
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  const setCookie = (v) => { cookie = v; };
  const getCookie = () => cookie;
  return { req, post, csrf, setCookie, getCookie };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

const run = async () => {
  const wa = await mulaiWa();
  const smtp = await mulaiSmtp();
  const c = client();
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const hariIni = new Date().toISOString().slice(0, 10);

  console.log('\n== Setup: admin, area, pelanggan + akun portal, WA & SMTP ==');
  await c.post('/login', { username: 'admin', password: 'admin123' });

  let r = await c.req('/admin/integrasi/whatsapp');
  let tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA OTP', nomor: '6281200000099', vendor: 'starsender', tujuan: 'pengumuman', status: '1',
    token: wa.state.token, domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200000099'
  });
  ok(r.status === 302, 'akun WhatsApp untuk OTP tersimpan');

  r = await c.req('/admin/integrasi/email');
  tok = c.csrf(r.text);
  r = await c.post('/admin/integrasi/email', {
    _csrf: tok, host: '127.0.0.1', port: String(SMTP_PORT), secure: '0', user: '', pass: '',
    from: 'BillingNet <no-reply@uji.test>', aktif: '1'
  });
  ok(r.status === 302 && /disimpan/.test(loc(r)), 'konfigurasi SMTP tersimpan');
  const tesEmail = await c.post('/admin/integrasi/tes/email', { _csrf: tok, tujuan: 'admin@uji.test' });
  ok(tesEmail.status === 302 && /berhasil|terkirim/i.test(loc(tesEmail)), 'SMTP tiruan menanggapi verify()', loc(tesEmail).slice(0, 120));
  smtp.state.pesan.length = 0;

  r = await c.req('/admin/area');
  tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'Cikoneng', publik: '1', aktif: '1' });
  const areaId = db.prepare("SELECT id FROM area WHERE kode_area='CIKONENG'").get().id;

  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Sari Portal', telepon: '081200000123', email: 'sari@uji.test', alamat: 'Jl Portal 1',
    area_id: String(areaId), tanggal_daftar: hariIni, aktif: '1', paket_id: '1', tarif: '200000',
    jatuh_tempo: '10', kode_unik_aktif: '0', mt_action: '', auto_isolir: '0', aksi_isolir: 'change-profile'
  });
  const pelId = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(pelId > 0, 'pelanggan uji dibuat', `id=${pelId}`);

  r = await c.req(`/admin/pelanggan/${pelId}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pelanggan/${pelId}/akun`, {
    _csrf: tok, username: 'sari', password: 'rahasia123', nama: 'Sari', telepon: '0812000001232', email: 'sari@uji.test'
  });
  ok(r.status === 302, 'akun portal dibuat admin', loc(r).slice(0, 120));
  const akun = db.prepare("SELECT * FROM pelanggan_akun WHERE username='sari'").get();
  ok(!!akun && akun.aktif === 1 && akun.pelanggan_id === pelId, 'akun portal tersimpan & terhubung pelanggan');

  // Cek login portal awal (kata sandi lama)
  const portal = client();
  let pr = await portal.post('/portal/masuk', { username: 'sari', password: 'rahasia123' });
  ok(pr.status === 302 && /\/portal$/.test(loc(pr)), 'login portal dengan kata sandi awal berhasil', loc(pr).slice(0, 100));
  const sesiAwal = db.prepare('SELECT COUNT(*) AS c FROM portal_sesi WHERE akun_id=?').get(akun.id).c;
  ok(sesiAwal >= 1, 'sesi portal tercatat', String(sesiAwal));

  console.log('\n== 1) Halaman masuk portal menampilkan Lupa password & Reset password ==');
  const tamu = client();
  r = await tamu.req('/portal');
  ok(r.status === 200, 'halaman /portal 200');
  ok(/\/portal\/lupa/.test(r.text) && /Lupa username \/ password\?/.test(r.text), 'tautan “Lupa username / password?” ada');
  ok(/\/portal\/reset/.test(r.text) && /Reset password pakai kode OTP/.test(r.text), 'tautan “Reset password pakai kode OTP” ada');

  r = await tamu.req('/portal/lupa');
  ok(r.status === 200 && /name="identitas"/.test(r.text), 'halaman /portal/lupa punya form identitas');
  ok(/Kirim kode OTP/.test(r.text), 'tombol Kirim kode OTP ada');
  r = await tamu.req('/portal/reset');
  ok(r.status === 200 && /name="identitas"/.test(r.text), 'halaman /portal/reset tanpa token meminta identitas (bukan error)');

  console.log('\n== 2) Minta OTP: kode terkirim ke WhatsApp DAN email ==');
  wa.state.terkirim.length = 0; smtp.state.pesan.length = 0;
  r = await tamu.post('/portal/lupa', { identitas: 'sari' });
  const redir = loc(r);
  ok(r.status === 302 && /\/portal\/reset\?t=/.test(redir), 'minta OTP diarahkan ke halaman reset dengan token', redir.slice(0, 140));
  const token = (new URLSearchParams((redir.split('?')[1] || ''))).get('t');
  ok(!!token && token.length >= 20, 'token reset dibuat', String(token).slice(0, 10));
  ok(wa.state.terkirim.length === 1, 'satu pesan WhatsApp terkirim', String(wa.state.terkirim.length));
  const waBody = wa.state.terkirim[0] ? wa.state.terkirim[0].body : '';
  ok(/\d{6}/.test(waBody) && /Kode OTP/i.test(waBody), 'WhatsApp berisi kode OTP 6 digit', waBody.slice(0, 90));
  ok(/menit/.test(waBody) && /[Bb]erlaku/.test(waBody), 'WhatsApp menyebut masa berlaku kode');
  ok(smtp.state.pesan.length === 1, 'satu email OTP terkirim', String(smtp.state.pesan.length));
  const emailData = smtp.state.pesan[0] ? smtp.state.pesan[0].data : '';
  ok(/sari@uji\.test/.test(smtp.state.pesan[0].to.join(',')), 'email ditujukan ke alamat akun', JSON.stringify(smtp.state.pesan[0].to));
  const kodeWa = (/(\d{6})/.exec(waBody) || [])[1];
  const kodeEmail = (/<p[^>]*>\s*(\d{6})\s*<\/p>/.exec(emailData) || [])[1] || '';
  ok(!!kodeWa && kodeWa === kodeEmail, 'kode di WhatsApp & email sama', `${kodeWa} / ${kodeEmail}`);

  const otpRow = db.prepare('SELECT * FROM portal_otp WHERE token=?').get(token);
  ok(!!otpRow && otpRow.kode_hash && otpRow.kode_hash !== kodeWa, 'kode tersimpan sebagai hash (bukan teks asli)');
  ok(otpRow.kanal === 'whatsapp+email', 'kanal tercatat whatsapp+email', otpRow.kanal);

  console.log('\n== 3) Halaman reset: tujuan tersensor + hitung mundur + sisa percobaan ==');
  r = await tamu.req(`/portal/reset?t=${encodeURIComponent(token)}`);
  ok(r.status === 200, 'halaman reset 200');
  ok(/name="kode"/.test(r.text) && /name="sandi"/.test(r.text) && /name="sandi_ulang"/.test(r.text), 'form kode + kata sandi baru + konfirmasi ada');
  ok(/data-otp-countdown="\d+"/.test(r.text), 'hitung mundur masa berlaku ditampilkan');
  ok(!/sari@uji\.test/.test(unesc(r.text)), 'alamat email lengkap TIDAK ditampilkan (disensor)', (/(sari@[^<\s]*)/.exec(unesc(r.text)) || [])[1]);
  ok(/sa\*+@uji\.test/.test(unesc(r.text)), 'email sensored tampil (sa**@uji.test)', (/(sa\*[^<\s]*)/.exec(unesc(r.text)) || [])[1]);
  ok(/0812\*+123/.test(unesc(r.text)), 'nomor WhatsApp sensored tampil (0812*****123)', (/(0812\*[^<\s]*)/.exec(unesc(r.text)) || [])[1]);
  ok(/Sisa percobaan/.test(r.text), 'sisa percobaan ditampilkan');

  console.log('\n== 4) Kode salah → ditolak, kata sandi tidak berubah ==');
  r = await tamu.post('/portal/reset', { t: token, kode: '000000', sandi: 'sandiBaru1', sandi_ulang: 'sandiBaru1' });
  ok(r.status === 200 && /Kode OTP salah/.test(r.text), 'kode salah ditolak dengan pesan jelas');
  ok(/Sisa percobaan 4/.test(r.text), 'sisa percobaan berkurang jadi 4');
  const loginLama = await (async () => { const x = client(); return x.post('/portal/masuk', { username: 'sari', password: 'rahasia123' }); })();
  ok(loginLama.status === 302 && /\/portal$/.test(loc(loginLama)), 'kata sandi lama masih berlaku (belum berubah)');
  ok(db.prepare('SELECT percobaan FROM portal_otp WHERE token=?').get(token).percobaan === 1, 'percobaan tercatat di DB');

  console.log('\n== 5) Validasi kata sandi baru ==');
  r = await tamu.post('/portal/reset', { t: token, kode: kodeWa, sandi: '123', sandi_ulang: '123' });
  ok(/minimal 6 karakter/.test(r.text), 'kata sandi < 6 karakter ditolak');
  r = await tamu.post('/portal/reset', { t: token, kode: kodeWa, sandi: 'sandiBaru1', sandi_ulang: 'sandiLain1' });
  ok(/Konfirmasi kata sandi tidak sama/.test(r.text), 'konfirmasi tidak sama ditolak');
  ok(db.prepare('SELECT terpakai FROM portal_otp WHERE token=?').get(token).terpakai === 0, 'kode masih berlaku setelah validasi gagal');

  console.log('\n== 6) Kode benar → kata sandi berubah, sesi lama dihapus ==');
  r = await tamu.post('/portal/reset', { t: token, kode: kodeWa, sandi: 'sandiBaru1', sandi_ulang: 'sandiBaru1' });
  ok(r.status === 302 && /\/portal\?ok=/.test(loc(r)), 'reset berhasil → kembali ke halaman masuk', loc(r).slice(0, 140));
  ok(/berhasil diperbarui/.test(loc(r)), 'pesan sukses menyebut kata sandi diperbarui', loc(r).slice(0, 140));
  ok(db.prepare('SELECT COUNT(*) AS c FROM portal_sesi WHERE akun_id=?').get(akun.id).c === 0, 'semua sesi portal akun dihapus');
  const loginBaru = await (async () => { const x = client(); return x.post('/portal/masuk', { username: 'sari', password: 'sandiBaru1' }); })();
  ok(loginBaru.status === 302 && /\/portal$/.test(loc(loginBaru)), 'login dengan kata sandi BARU berhasil');
  const loginLama2 = await (async () => { const x = client(); return x.post('/portal/masuk', { username: 'sari', password: 'rahasia123' }); })();
  ok(loginLama2.status === 200 && /salah/i.test(loginLama2.text), 'kata sandi lama sudah tidak berlaku');
  ok(db.prepare('SELECT terpakai FROM portal_otp WHERE token=?').get(token).terpakai === 1, 'kode OTP ditandai terpakai');

  console.log('\n== 7) Kode tidak bisa dipakai ulang ==');
  r = await tamu.post('/portal/reset', { t: token, kode: kodeWa, sandi: 'sandiLagi1', sandi_ulang: 'sandiLagi1' });
  ok(r.status === 200 && /sudah dipakai|tidak bisa dipakai/.test(unesc(r.text)), 'replay kode OTP ditolak');
  const loginCek = await (async () => { const x = client(); return x.post('/portal/masuk', { username: 'sari', password: 'sandiLagi1' }); })();
  ok(loginCek.status === 200 && /salah/i.test(loginCek.text), 'kata sandi tidak berubah oleh replay');

  console.log('\n== 8) Jeda kirim ulang & kirim ulang setelah jeda ==');
  wa.state.terkirim.length = 0;
  r = await tamu.post('/portal/lupa', { identitas: 'sari' });
  const token2 = (new URLSearchParams((loc(r).split('?')[1] || ''))).get('t');
  ok(!!token2 && wa.state.terkirim.length === 1, 'permintaan OTP kedua mengirim kode baru');
  r = await tamu.post('/portal/lupa', { identitas: 'sari' });
  ok(/Tunggu \d+ detik lagi|Tunggu \d+ detik/.test(loc(r)), 'permintaan berulang ditahan jeda', loc(r).slice(0, 160));
  ok((new URLSearchParams((loc(r).split('?')[1] || ''))).get('t') === token2, 'token lama tetap dipakai saat masih dalam jeda');
  ok(wa.state.terkirim.length === 1, 'tidak ada pesan tambahan saat ditahan jeda');
  // Persingkat jeda supaya kirim ulang bisa diuji (setelan admin benar-benar dipakai).
  r = await c.req('/admin/situs');
  tok = c.csrf(r.text);
  await c.post('/admin/situs', { _csrf: tok, portal_otp_jeda: '10' });
  ok(db.prepare("SELECT value FROM settings WHERE key='portal.otp_jeda_detik'").get().value === '10', 'jeda kirim ulang tersimpan dari halaman Setting Website');
  await new Promise(x => setTimeout(x, 11000));
  wa.state.terkirim.length = 0;
  r = await tamu.post('/portal/reset/kirim-ulang', { t: token2 });
  const token3 = (new URLSearchParams((loc(r).split('?')[1] || ''))).get('t');
  ok(r.status === 302 && !!token3 && token3 !== token2, 'kirim ulang membuat token/kode baru', String(token3).slice(0, 10));
  ok(wa.state.terkirim.length === 1, 'kirim ulang benar-benar mengirim pesan lagi');

  console.log('\n== 9) Kode salah sampai batas percobaan → kode mati ==');
  const kode2 = (/(\d{6})/.exec(wa.state.terkirim[0].body) || [])[1];
  for (let i = 0; i < 5; i++) r = await tamu.post('/portal/reset', { t: token3, kode: '999999', sandi: 'sandiBaru2', sandi_ulang: 'sandiBaru2' });
  ok(/tidak bisa dipakai lagi/.test(unesc(r.text)), 'setelah 5 kali salah kode dinyatakan mati', unesc(r.text).match(/Kode OTP[^<]{0,90}/)?.[0] || '');
  r = await tamu.post('/portal/reset', { t: token3, kode: kode2, sandi: 'sandiBaru2', sandi_ulang: 'sandiBaru2' });
  ok(/sudah dipakai|tidak bisa dipakai/.test(unesc(r.text)), 'kode benar pun ditolak setelah kode dimatikan');

  console.log('\n== 10) Kanal WhatsApp saja / Email saja ==');
  r = await c.req('/admin/situs');
  tok = c.csrf(r.text);
  await c.post('/admin/situs', { _csrf: tok, portal_otp_kanal: 'whatsapp', portal_otp_jeda: '10' });
  await new Promise(x => setTimeout(x, 11000));
  wa.state.terkirim.length = 0; smtp.state.pesan.length = 0;
  r = await tamu.post('/portal/lupa', { identitas: '081200000123' });
  ok(/\/portal\/reset\?t=/.test(loc(r)), 'minta OTP lewat nomor HP (bukan username) juga dikenali');
  ok(wa.state.terkirim.length === 1 && smtp.state.pesan.length === 0, 'kanal WhatsApp saja: email tidak dikirim');

  r = await c.req('/admin/situs');
  tok = c.csrf(r.text);
  await c.post('/admin/situs', { _csrf: tok, portal_otp_kanal: 'email', portal_otp_jeda: '10' });
  await new Promise(x => setTimeout(x, 11000));
  wa.state.terkirim.length = 0; smtp.state.pesan.length = 0;
  r = await tamu.post('/portal/lupa', { identitas: 'sari@uji.test' });
  ok(/\/portal\/reset\?t=/.test(loc(r)), 'minta OTP lewat email dikenali');
  ok(smtp.state.pesan.length === 1 && wa.state.terkirim.length === 0, 'kanal email saja: WhatsApp tidak dikirim');

  // Akun tanpa email & kanal email saja → pesan jujur (bukan diam-diam sukses).
  db.prepare("UPDATE pelanggan_akun SET email='' WHERE id=?").run(akun.id);
  db.prepare("UPDATE pelanggan SET email='' WHERE id=?").run(pelId);
  await new Promise(x => setTimeout(x, 11000));
  const otpSebelum = db.prepare('SELECT COUNT(*) AS c FROM portal_otp WHERE akun_id=?').get(akun.id).c;
  r = await tamu.post('/portal/lupa', { identitas: 'sari' });
  ok(r.status === 200 && /belum punya alamat email/.test(unesc(r.text)), 'akun tanpa email + kanal email → pesan jujur', unesc(r.text).match(/Akun ini[^<]{0,120}/)?.[0] || '');
  ok(db.prepare('SELECT COUNT(*) AS c FROM portal_otp WHERE akun_id=?').get(akun.id).c === otpSebelum, 'tidak ada kode menggantung saat gagal kirim');

  console.log('\n== 11) Penolakan yang jujur ==');
  r = await tamu.post('/portal/lupa', { identitas: 'tidak-ada-999' });
  ok(r.status === 200 && /tidak ditemukan/i.test(unesc(r.text)), 'identitas tidak dikenal → pesan jelas');
  r = await tamu.req('/portal/reset?t=token-palsu');
  ok(r.status === 200 && /tidak ditemukan|minta kode baru/i.test(unesc(r.text)), 'token palsu ditolak dengan pesan jelas');
  r = await tamu.post('/portal/reset', { t: 'token-palsu', kode: '123456', sandi: 'abcdef', sandi_ulang: 'abcdef' });
  ok(r.status === 200 && /tidak ditemukan|minta kode baru/i.test(unesc(r.text)), 'reset dengan token palsu ditolak');

  // Akun nonaktif
  r = await c.req(`/admin/pelanggan/${pelId}`);
  tok = c.csrf(r.text);
  db.prepare('UPDATE pelanggan_akun SET aktif=0 WHERE id=?').run(akun.id);
  r = await tamu.post('/portal/lupa', { identitas: 'sari' });
  ok(r.status === 200 && /nonaktif/i.test(unesc(r.text)), 'akun nonaktif → lupa password ditolak dengan alasan');
  db.prepare('UPDATE pelanggan_akun SET aktif=1 WHERE id=?').run(akun.id);

  console.log('\n== 12) Fitur lupa password bisa dimatikan admin ==');
  r = await c.req('/admin/situs');
  tok = c.csrf(r.text);
  ok(/name="portal_lupa_aktif"/.test(r.text), 'halaman Setting Website punya sakelar lupa password');
  ok(/name="portal_otp_kanal"/.test(r.text) && /name="portal_otp_menit"/.test(r.text) && /name="portal_otp_percobaan"/.test(r.text), 'setelan kanal/masa berlaku/percobaan ada');
  await c.post('/admin/situs', { _csrf: tok, portal_lupa_aktif: '0' });
  r = await tamu.req('/portal');
  ok(!/\/portal\/lupa/.test(r.text), 'tautan lupa password hilang saat fitur dimatikan');
  r = await tamu.req('/portal/lupa');
  ok(/dinonaktifkan/i.test(unesc(r.text)), 'membuka /portal/lupa saat dimatikan dijawab jujur');
  r = await tamu.post('/portal/lupa', { identitas: 'sari' });
  ok(/dinonaktifkan/i.test(unesc(r.text)), 'POST /portal/lupa saat dimatikan juga ditolak');
  await c.post('/admin/situs', { _csrf: tok, portal_lupa_aktif: '1' });

  console.log('\n== 13) Log integrasi mencatat pengiriman & pemakaian OTP ==');
  const log = db.prepare("SELECT * FROM log_integrasi WHERE layanan='portal' ORDER BY id DESC LIMIT 12").all();
  ok(log.length >= 3, 'aktivitas OTP tercatat di log integrasi', String(log.length));
  ok(log.some(l => /kirim OTP lupa password/.test(l.aksi) && l.status === 'ok'), 'log mencatat pengiriman OTP yang berhasil');
  ok(log.some(l => /reset password portal/.test(l.aksi) && l.status === 'ok'), 'log mencatat reset password yang berhasil');
  ok(log.some(l => /verifikasi OTP gagal/.test(l.aksi)), 'log mencatat percobaan kode yang gagal');
  r = await c.req('/admin/integrasi/log?layanan=portal');
  ok(r.status === 200 && /kirim OTP|reset password/.test(unesc(r.text)), 'log bisa difilter layanan “portal” di halaman admin');

  console.log('\n== 14) Portal tetap normal setelah semua perubahan ==');
  const final = client();
  r = await final.post('/portal/masuk', { username: 'sari', password: 'sandiBaru1' });
  ok(r.status === 302 && /\/portal$/.test(loc(r)), 'login portal tetap berjalan');
  r = await final.req('/portal');
  ok(r.status === 200 && /Halo, Sari Portal/.test(unesc(r.text)), 'dashboard portal tampil');

  await wa.close(); await smtp.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

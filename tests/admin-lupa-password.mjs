// Uji "Lupa password admin" (panel) lewat OTP WhatsApp/email.
//
// Semua diuji lewat HTTP + DB nyata (bukan memanggil lib langsung):
//  - halaman masuk menampilkan tautan "Lupa password admin?"; /lupa & /reset hidup
//  - OTP benar-benar diterima vendor WhatsApp tiruan DAN server SMTP tiruan
//  - tujuan OTP: kontak akun → kontak cadangan → kontak website (dengan keterangan sumber)
//  - kode salah tidak mengubah kata sandi; kode benar mengubah + SEMUA sesi akun dihapus
//  - kode sekali pakai, batas percobaan, jeda kirim ulang, batas permintaan per IP
//  - akun nonaktif / tanpa akses login / identitas tidak dikenal / fitur dimatikan
//  - kanal WhatsApp saja & Email saja; akun tanpa kontak → pesan jujur
//  - log aktivitas + log integrasi tercatat
//
// Jalankan dengan DB BERSIH di luar folder app:
//   BC_DATA_DIR=/…/.tadm TEST_BASE=http://127.0.0.1:6471 node tests/admin-lupa-password.mjs
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6471';
const DATA_DIR = process.env.BC_DATA_DIR;
const WA_PORT = Number(process.env.FAKE_WA_PORT || 28881);
const SMTP_PORT = Number(process.env.FAKE_SMTP_PORT || 28882);
const Database = require('better-sqlite3');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ------------------------------------------------- vendor WhatsApp tiruan */
function mulaiWa() {
  const state = { terkirim: [], token: 'TOKEN-ADM-1' };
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
      if (req.url === '/api/status') return kirim(200, { success: true, data: { name: 'Device Admin' } });
      if (req.url === '/api/devices') return kirim(200, { success: true, data: [{ id: 1, name: 'Device Admin', status: 'connected' }] });
      return kirim(404, { message: 'not found' });
    });
  });
  return new Promise(r => server.listen(WA_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

/* ---------------------------------------------------------- SMTP tiruan */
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
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) sock.write('250-uji-smtp\r\n250-AUTH LOGIN PLAIN\r\n250 OK\r\n');
        else if (cmd.startsWith('AUTH')) sock.write('235 2.7.0 Authentication succeeded\r\n');
        else if (cmd.startsWith('MAIL FROM')) sock.write('250 2.1.0 OK\r\n');
        else if (cmd.startsWith('RCPT TO')) {
          current.to.push(line.slice(line.indexOf(':') + 1).trim().replace(/^</, '').replace(/>$/, ''));
          sock.write('250 2.1.5 OK\r\n');
        } else if (cmd === 'DATA') { dataMode = true; sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (cmd === 'QUIT') { sock.write('221 2.0.0 Bye\r\n'); sock.end(); }
        else sock.write('250 2.0.0 OK\r\n');
      }
    });
    sock.on('error', () => { /* diabaikan */ });
  });
  return new Promise(r => server.listen(SMTP_PORT, '127.0.0.1', () => r({ state, close: () => new Promise(x => server.close(x)) })));
}

/* ----------------------------------------------------------------- client */
function client(ipAwal = '127.0.0.1') {
  let cookie = '';
  let ip = ipAwal;
  async function req(path, opts = {}) {
    const headers = { ...(opts.headers || {}), 'X-Forwarded-For': ip };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers });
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
  return { req, post, csrf, setIp: (v) => { ip = v; }, getCookie: () => cookie, setCookie: (v) => { cookie = v; } };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const tokenDari = (r) => new URLSearchParams((loc(r).split('?')[1] || '')).get('t');

const run = async () => {
  const wa = await mulaiWa();
  const smtp = await mulaiSmtp();
  const admin = client();            // sesi admin yang login (untuk setelan)
  const db = new Database(DATA_DIR + '/billingnet.sqlite');

  console.log('\n== Setup: akun panel, WA gateway, SMTP ==');
  let r = await admin.post('/login', { username: 'admin', password: 'admin123' });
  ok(r.status === 302 && /\/admin/.test(loc(r)), 'login admin awal berhasil', loc(r));

  let tok = admin.csrf((await admin.req('/admin/integrasi/whatsapp')).text);
  r = await admin.post('/admin/integrasi/whatsapp/akun', {
    _csrf: tok, nama: 'WA Admin', nomor: '6281200000101', vendor: 'starsender', tujuan: 'pengumuman', status: '1',
    token: wa.state.token, domain_api: `http://127.0.0.1:${WA_PORT}`, sender: '6281200000101'
  });
  ok(r.status === 302, 'akun WhatsApp tersimpan');

  tok = admin.csrf((await admin.req('/admin/integrasi/email')).text);
  r = await admin.post('/admin/integrasi/email', {
    _csrf: tok, host: '127.0.0.1', port: String(SMTP_PORT), secure: '0', user: '', pass: '',
    from: 'BillingNet <no-reply@uji.test>', aktif: '1'
  });
  ok(r.status === 302, 'konfigurasi SMTP tersimpan');
  await admin.post('/admin/integrasi/tes/email', { _csrf: tok, tujuan: 'admin@uji.test' });
  smtp.state.pesan.length = 0;

  // Akun staf dengan kontak lengkap (untuk alur utama).
  tok = admin.csrf((await admin.req('/admin/pengguna/baru')).text);
  r = await admin.post('/admin/pengguna', {
    _csrf: tok, nama: 'Staf NOC', username: 'stafnoc', password: 'sandiAwal1',
    role: 'teknisi', telepon: '081200000456', email: 'stafnoc@uji.test', aktif: '1'
  });
  ok(r.status === 302, 'akun panel staf dibuat', loc(r).slice(0, 100));
  const staf = db.prepare("SELECT * FROM users WHERE username='stafnoc'").get();
  ok(!!staf && staf.aktif === 1 && staf.punya_akun === 1, 'akun staf aktif & punya akses login');

  console.log('\n== 1) Halaman masuk & halaman lupa/reset ==');
  const tamu = client('198.51.100.10');
  r = await tamu.req('/login');
  ok(r.status === 200 && /Lupa password admin\?/.test(r.text), 'tautan “Lupa password admin?” ada di halaman masuk');
  ok(/href="\/lupa"/.test(r.text), 'tautan mengarah ke /lupa');
  r = await tamu.req('/lupa');
  ok(r.status === 200 && /name="identitas"/.test(r.text), 'halaman /lupa menampilkan form identitas');
  ok(/Kirim kode OTP/.test(r.text), 'tombol Kirim kode OTP ada');
  r = await tamu.req('/reset');
  ok(r.status === 200 && /name="identitas"/.test(r.text), 'halaman /reset tanpa token meminta identitas');

  console.log('\n== 2) Minta OTP: WA + email benar-benar terkirim ==');
  wa.state.terkirim.length = 0; smtp.state.pesan.length = 0;
  r = await tamu.post('/lupa', { identitas: 'stafnoc' });
  const token = tokenDari(r);
  ok(r.status === 302 && !!token, 'minta OTP diarahkan ke /reset dengan token', loc(r).slice(0, 130));
  ok(wa.state.terkirim.length === 1 && wa.state.terkirim[0].to === '6281200000456', 'WhatsApp terkirim ke no. HP akun', JSON.stringify(wa.state.terkirim.map(m => m.to)));
  const waBody = wa.state.terkirim[0] ? wa.state.terkirim[0].body : '';
  ok(/Kode OTP admin/.test(waBody) && /\d{6}/.test(waBody), 'pesan WA berisi kode OTP admin', waBody.slice(0, 80));
  ok(smtp.state.pesan.length === 1 && /stafnoc@uji\.test/.test(smtp.state.pesan[0].to.join(',')), 'email OTP terkirim ke email akun');
  const kodeWa = (/(\d{6})/.exec(waBody) || [])[1];
  const kodeEmail = (/<p[^>]*>\s*(\d{6})\s*<\/p>/.exec(smtp.state.pesan[0].data) || [])[1] || '';
  ok(!!kodeWa && kodeWa === kodeEmail, 'kode di WA & email sama', `${kodeWa}/${kodeEmail}`);

  const row = db.prepare('SELECT * FROM otp_admin WHERE token=?').get(token);
  ok(!!row && row.kode_hash !== kodeWa && row.kode_hash.length === 64, 'kode disimpan sebagai hash sha256');
  ok(row.kanal === 'whatsapp+email', 'kanal tercatat whatsapp+email', row.kanal);
  ok(/kontak akun/.test(row.tujuan), 'sumber tujuan tercatat “kontak akun”', row.tujuan);

  console.log('\n== 3) Halaman reset ==');
  r = await tamu.req('/reset?t=' + encodeURIComponent(token));
  ok(r.status === 200 && /name="kode"/.test(r.text) && /name="sandi"/.test(r.text), 'form kode + kata sandi baru tampil');
  ok(/data-otp-countdown="\d+"/.test(r.text), 'hitung mundur masa berlaku tampil');
  ok(/Sisa percobaan/.test(r.text), 'sisa percobaan tampil');
  ok(!/081200000456/.test(unesc(r.text)) && /0812\*+456/.test(unesc(r.text)), 'nomor WA disensor di halaman', (/(0812\*[^<\s]*)/.exec(unesc(r.text)) || [])[1]);
  ok(!/stafnoc@uji\.test/.test(unesc(r.text)) && /st\*+@uji\.test/.test(unesc(r.text)), 'email disensor di halaman');

  console.log('\n== 4) Kode salah tidak mengubah kata sandi ==');
  r = await tamu.post('/reset', { t: token, kode: '000000', sandi: 'sandiBaru1', sandi_ulang: 'sandiBaru1' });
  ok(r.status === 200 && /Kode OTP salah/.test(r.text), 'kode salah ditolak');
  ok(/Sisa percobaan 4/.test(r.text), 'sisa percobaan berkurang');
  const loginLama = await (async () => { const x = client('198.51.100.11'); return x.post('/login', { username: 'stafnoc', password: 'sandiAwal1' }); })();
  ok(loginLama.status === 302 && /\/admin/.test(loc(loginLama)), 'kata sandi lama masih berlaku (belum berubah)');

  console.log('\n== 5) Validasi kata sandi baru ==');
  r = await tamu.post('/reset', { t: token, kode: kodeWa, sandi: '123', sandi_ulang: '123' });
  ok(/minimal 6 karakter/.test(r.text), 'kata sandi < 6 karakter ditolak');
  r = await tamu.post('/reset', { t: token, kode: kodeWa, sandi: 'sandiBaru1', sandi_ulang: 'bedaSendiri' });
  ok(/Konfirmasi kata sandi tidak sama/.test(r.text), 'konfirmasi tidak sama ditolak');

  console.log('\n== 6) Kode benar → kata sandi berubah & semua sesi dihapus ==');
  const sesiSebelum = db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id=?').get(staf.id).c;
  ok(sesiSebelum >= 1, 'ada sesi aktif milik akun staf', String(sesiSebelum));
  r = await tamu.post('/reset', { t: token, kode: kodeWa, sandi: 'sandiBaru1', sandi_ulang: 'sandiBaru1' });
  ok(r.status === 302 && /\/login\?ok=/.test(loc(r)), 'reset berhasil → kembali ke halaman masuk', loc(r).slice(0, 130));
  ok(/berhasil diperbarui/.test(loc(r)), 'pesan sukses menyebut kata sandi diperbarui');
  ok(db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id=?').get(staf.id).c === 0, 'SEMUA sesi akun staf dihapus');
  const loginBaru = await (async () => { const x = client('198.51.100.12'); return x.post('/login', { username: 'stafnoc', password: 'sandiBaru1' }); })();
  ok(loginBaru.status === 302 && /\/admin/.test(loc(loginBaru)), 'login dengan kata sandi BARU berhasil');
  const loginLama2 = await (async () => { const x = client('198.51.100.13'); return x.post('/login', { username: 'stafnoc', password: 'sandiAwal1' }); })();
  ok(loginLama2.status === 302 && /err=/.test(loc(loginLama2)), 'kata sandi lama ditolak');
  ok(db.prepare('SELECT terpakai FROM otp_admin WHERE token=?').get(token).terpakai === 1, 'kode OTP ditandai terpakai');

  console.log('\n== 7) Kode tidak bisa dipakai ulang ==');
  r = await tamu.post('/reset', { t: token, kode: kodeWa, sandi: 'sandiLagi1', sandi_ulang: 'sandiLagi1' });
  ok(/sudah dipakai|tidak bisa dipakai/.test(unesc(r.text)), 'replay kode ditolak');

  console.log('\n== 8) Jeda kirim ulang & kirim ulang berhasil setelah jeda ==');
  tokenDariSimulasi: {
    wa.state.terkirim.length = 0;
    r = await tamu.post('/lupa', { identitas: 'stafnoc@uji.test' });
    ok(!!tokenDari(r), 'minta OTP lewat email akun dikenali');
    ok(wa.state.terkirim.length === 1, 'permintaan kedua mengirim kode baru');
    r = await tamu.post('/lupa', { identitas: 'stafnoc' });
    ok(/Tunggu \d+ detik/.test(loc(r)), 'permintaan berulang ditahan jeda', loc(r).slice(0, 150));
    ok(wa.state.terkirim.length === 1, 'tidak ada pesan tambahan saat ditahan jeda');
  }
  // Persingkat jeda lewat halaman Setting Website (setelan admin benar-benar dipakai).
  tok = admin.csrf((await admin.req('/admin/situs')).text);
  r = await admin.post('/admin/situs', { _csrf: tok, admin_otp_jeda: '10' });
  ok(db.prepare("SELECT value FROM settings WHERE key='admin.otp_jeda_detik'").get().value === '10', 'jeda kirim ulang tersimpan dari Setting Website');

  let tokenAktif = db.prepare("SELECT token FROM otp_admin WHERE user_id=? AND terpakai=0 ORDER BY id DESC LIMIT 1").get(staf.id).token;
  await new Promise(x => setTimeout(x, 11000));
  wa.state.terkirim.length = 0;
  r = await tamu.post('/reset/kirim-ulang', { t: tokenAktif });
  const tokenBaru = tokenDari(r);
  ok(r.status === 302 && !!tokenBaru && tokenBaru !== tokenAktif, 'kirim ulang membuat token/kode baru');
  ok(wa.state.terkirim.length === 1, 'kirim ulang benar-benar mengirim pesan lagi');
  const kodeBaru = (/(\d{6})/.exec(wa.state.terkirim[0].body) || [])[1];

  console.log('\n== 9) Salah sampai batas percobaan → kode mati ==');
  for (let i = 0; i < 5; i++) r = await tamu.post('/reset', { t: tokenBaru, kode: '999999', sandi: 'sandiX1', sandi_ulang: 'sandiX1' });
  ok(/tidak bisa dipakai lagi/.test(unesc(r.text)), 'setelah 5 kali salah kode dinyatakan mati');
  r = await tamu.post('/reset', { t: tokenBaru, kode: kodeBaru, sandi: 'sandiX1', sandi_ulang: 'sandiX1' });
  ok(/sudah dipakai|tidak bisa dipakai/.test(unesc(r.text)), 'kode benar pun ditolak setelah kode dimatikan');

  console.log('\n== 10) Akun tanpa kontak → kontak cadangan / website ==');
  // admin (akun bawaan) tidak punya email & no. HP di DB uji
  const adm = db.prepare("SELECT * FROM users WHERE username='admin'").get();
  ok(!adm.email && !adm.telepon, 'akun admin bawaan memang belum punya kontak');
  tok = admin.csrf((await admin.req('/admin/situs')).text);
  await admin.post('/admin/situs', { _csrf: tok, nama: 'BillingNet Uji', telepon: '085100443066', email: 'office@uji.test', admin_otp_jeda: '10' });
  const tamuAdmin = client('198.51.100.20');
  wa.state.terkirim.length = 0; smtp.state.pesan.length = 0;
  r = await tamuAdmin.post('/lupa', { identitas: 'admin' });
  ok(!!tokenDari(r), 'akun tanpa kontak tetap bisa minta OTP (kontak website)');
  ok(wa.state.terkirim.length === 1 && wa.state.terkirim[0].to === '6285100443066', 'OTP WhatsApp dikirim ke kontak website', JSON.stringify(wa.state.terkirim.map(m => m.to)));
  const rowAdmin = db.prepare('SELECT * FROM otp_admin WHERE token=?').get(tokenDari(r));
  ok(/kontak website/.test(rowAdmin.tujuan), 'sumber “kontak website” dicatat', rowAdmin.tujuan);

  console.log('\n== 11) Kontak cadangan admin dipakai lebih dulu ==');
  tok = admin.csrf((await admin.req('/admin/situs')).text);
  await admin.post('/admin/situs', { _csrf: tok, admin_otp_kontak_wa: '082299998888', admin_otp_kontak_email: 'cadangan@uji.test', admin_otp_jeda: '10' });
  await new Promise(x => setTimeout(x, 11000));
  wa.state.terkirim.length = 0;
  r = await tamuAdmin.post('/lupa', { identitas: 'admin' });
  ok(wa.state.terkirim.length === 1 && wa.state.terkirim[0].to === '6282299998888', 'kontak cadangan WhatsApp dipakai', JSON.stringify(wa.state.terkirim.map(m => m.to)));
  ok(/kontak cadangan admin/.test(db.prepare('SELECT tujuan FROM otp_admin WHERE token=?').get(tokenDari(r)).tujuan), 'sumber “kontak cadangan admin” dicatat');

  console.log('\n== 12) Kanal WhatsApp saja / Email saja ==');
  tok = admin.csrf((await admin.req('/admin/situs')).text);
  await admin.post('/admin/situs', { _csrf: tok, admin_otp_kanal: 'whatsapp', admin_otp_jeda: '10' });
  await new Promise(x => setTimeout(x, 11000));
  wa.state.terkirim.length = 0; smtp.state.pesan.length = 0;
  r = await tamu.post('/lupa', { identitas: 'stafnoc' });
  ok(/\/reset\?t=/.test(loc(r)) && wa.state.terkirim.length === 1 && smtp.state.pesan.length === 0, 'kanal WhatsApp saja: email tidak dikirim');

  tok = admin.csrf((await admin.req('/admin/situs')).text);
  await admin.post('/admin/situs', { _csrf: tok, admin_otp_kanal: 'email', admin_otp_jeda: '10' });
  await new Promise(x => setTimeout(x, 11000));
  wa.state.terkirim.length = 0; smtp.state.pesan.length = 0;
  r = await tamu.post('/lupa', { identitas: 'stafnoc' });
  ok(/\/reset\?t=/.test(loc(r)) && smtp.state.pesan.length === 1 && wa.state.terkirim.length === 0, 'kanal email saja: WhatsApp tidak dikirim');

  // Akun tanpa email + kanal email saja + tanpa cadangan/website → pesan jujur.
  db.prepare("UPDATE users SET email='', telepon='' WHERE id=?").run(staf.id);
  tok = admin.csrf((await admin.req('/admin/situs')).text);
  await admin.post('/admin/situs', { _csrf: tok, admin_otp_kontak_wa: '', admin_otp_kontak_email: '', admin_otp_pakai_situs: '0', admin_otp_jeda: '10' });
  await new Promise(x => setTimeout(x, 11000));
  r = await tamu.post('/lupa', { identitas: 'stafnoc' });
  ok(r.status === 200 && /belum punya alamat email/.test(unesc(r.text)), 'tanpa tujuan email → pesan jujur', unesc(r.text).match(/Akun [^<]{0,110}/)?.[0] || '');

  console.log('\n== 13) Penolakan yang jujur ==');
  r = await tamu.post('/lupa', { identitas: 'tidak-ada-999' });
  ok(r.status === 200 && /tidak ditemukan/i.test(unesc(r.text)), 'identitas tidak dikenal → pesan jelas');
  r = await tamu.req('/reset?t=token-palsu');
  ok(r.status === 200 && /tidak ditemukan|minta kode baru/i.test(unesc(r.text)), 'token palsu ditolak dengan pesan jelas');
  r = await tamu.post('/reset', { t: 'token-palsu', kode: '123456', sandi: 'abcdef', sandi_ulang: 'abcdef' });
  ok(r.status === 200 && /tidak ditemukan|minta kode baru/i.test(unesc(r.text)), 'reset token palsu ditolak');

  // akun nonaktif & akun tanpa akses login
  db.prepare('UPDATE users SET aktif=0 WHERE id=?').run(staf.id);
  r = await tamu.post('/lupa', { identitas: 'stafnoc' });
  ok(/nonaktif/i.test(unesc(r.text)), 'akun nonaktif ditolak dengan alasan');
  db.prepare('UPDATE users SET aktif=1, punya_akun=0 WHERE id=?').run(staf.id);
  r = await tamu.post('/lupa', { identitas: 'stafnoc' });
  ok(/tidak punya akses login/i.test(unesc(r.text)), 'akun tanpa akses login ditolak');
  db.prepare('UPDATE users SET punya_akun=1 WHERE id=?').run(staf.id);

  console.log('\n== 14) Batas permintaan per IP ==');
  const tamuIp = client('203.0.113.77');
  let terakhir = null;
  for (let i = 0; i < 12; i++) terakhir = await tamuIp.post('/lupa', { identitas: 'stafnoc' });
  const pesanIp = ipe(unesc(terakhir.text));
  ok(/Terlalu banyak permintaan kode/i.test(pesanIp), 'permintaan berlebihan dari satu IP ditahan', pesanIp.slice(0, 90));
  ok(db.prepare("SELECT value FROM settings WHERE key='admin.otp_maks_per_ip'").get().value === '10', 'batas per IP tersimpan di setting');

  console.log('\n== 15) Fitur bisa dimatikan admin ==');
  tok = admin.csrf((await admin.req('/admin/situs')).text);
  ok(/name="admin_lupa_aktif"/.test((await admin.req('/admin/situs')).text), 'sakelar lupa password admin ada di Setting Website');
  await admin.post('/admin/situs', { _csrf: tok, admin_lupa_aktif: '0' });
  r = await tamu.req('/login');
  ok(!/Lupa password admin\?/.test(r.text), 'tautan hilang saat fitur dimatikan');
  const tamuOff = client('198.51.100.31');
  r = await tamuOff.req('/lupa');
  ok(r.status === 302 && /dinonaktifkan/i.test(loc(r)), '/lupa saat dimatikan dijawab jujur', loc(r).slice(0, 110));
  r = await tamuOff.post('/lupa', { identitas: 'admin' });
  ok(r.status === 302 && /dinonaktifkan/i.test(loc(r)), 'POST /lupa saat dimatikan juga ditolak');
  r = await tamuOff.req('/reset?t=apa-saja');
  ok(r.status === 302 && /dinonaktifkan/i.test(loc(r)), '/reset saat dimatikan tidak bisa dipakai');
  await admin.post('/admin/situs', { _csrf: tok, admin_lupa_aktif: '1' });

  console.log('\n== 16) Log aktivitas & log integrasi ==');
  const semuaLog = db.prepare("SELECT * FROM log_integrasi WHERE layanan='admin' ORDER BY id").all();
  ok(semuaLog.length >= 3, 'aktivitas OTP admin tercatat di log integrasi', String(semuaLog.length));
  ok(semuaLog.some(l => l.aksi === 'kirim OTP lupa password' && l.status === 'ok'), 'log kirim OTP berhasil');
  ok(semuaLog.some(l => l.aksi === 'reset password panel' && l.status === 'ok'), 'log reset password panel berhasil');
  ok(semuaLog.some(l => l.aksi === 'verifikasi OTP admin gagal'), 'log percobaan kode gagal');
  ok(semuaLog.some(l => l.aksi === 'permintaan OTP lupa password' && l.status === 'gagal'), 'log permintaan yang ditolak');
  const logAkt = db.prepare("SELECT * FROM log_aktivitas WHERE aksi='reset password sendiri' ORDER BY id DESC LIMIT 1").get();
  ok(!!logAkt && /OTP/.test(logAkt.detail), 'log aktivitas mencatat reset lewat OTP', logAkt ? logAkt.detail : '-');
  r = await admin.req('/admin/integrasi/log?layanan=admin');
  ok(r.status === 200 && /kirim OTP|reset password/.test(unesc(r.text)), 'log bisa difilter layanan “admin”');

  console.log('\n== 17) Login normal tetap berjalan ==');
  const cek = await (async () => { const x = client('198.51.100.41'); return x.post('/login', { username: 'stafnoc', password: 'sandiBaru1' }); })();
  ok(cek.status === 302 && /\/admin/.test(loc(cek)), 'login akun staf dengan kata sandi baru tetap berjalan');
  r = await admin.req('/admin');
  ok(r.status === 200, 'sesi admin yang sudah login tidak terganggu');

  await wa.close(); await smtp.close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

/** Ambil teks pesan error dari halaman (flash) — kalau tidak ada, pakai teks penuh. */
function ipe(html) {
  const m = /<div class="flash err">[\s\S]*?<span>([\s\S]*?)<\/span><\/div>/.exec(html);
  return m ? m[1].replace(/<[^>]+>/g, ' ').trim() : html.replace(/<[^>]+>/g, ' ').trim();
}

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

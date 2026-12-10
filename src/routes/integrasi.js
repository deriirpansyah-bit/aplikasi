'use strict';

const express = require('express');
const { db, getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const qris = require('../lib/qris');
const wa = require('../integrations/wa');
const telegram = require('../integrations/telegram');
const email = require('../integrations/email');
const fcm = require('../integrations/fcm');
const pg = require('../integrations/payments');
const moota = require('../integrations/moota');

const r = express.Router();
const gatewayWa = require('./wa-gateway');
const waTemplate = require('./wa-template');
const crypto = require('crypto');

/* ------------------------------------------------- WhatsApp Gateway */

r.get('/integrasi/whatsapp', auth.guard('pengaturan'), (req, res) => {
  const akunEdit = req.query.edit ? wa.getAkun(req.query.edit) : null;
  const akunTest = req.query.test ? wa.getAkun(req.query.test) : null;
  res.send(gatewayWa.halamanWhatsapp(res, { error: req.query.err || '', akunEdit, akunTest }));
});

function akunDariBody(b, lama) {
  const vendor = ['wagateway', 'starsender', 'weagate', 'generik'].includes(b.vendor) ? b.vendor : 'starsender';
  const tujuan = Object.keys(wa.TUJUAN).includes(b.tujuan) ? b.tujuan : 'semua';
  const token = String(b.token || '').trim();
  const kanal = ['web-app', 'web', 'app'].includes(b.widget_kanal) ? b.widget_kanal : 'web-app';
  const lokasi = ['depan-log', 'semua', 'portal'].includes(b.widget_lokasi) ? b.widget_lokasi : 'depan-log';
  return {
    nama: String(b.nama || '').trim(),
    nomor: String(b.nomor || '').replace(/[^\d+]/g, ''),
    vendor, tujuan,
    status: String(b.status) === '0' ? 0 : 1,
    token: token || (lama ? lama.token : ''),
    domain_api: wa.rapikanDomain(b.domain_api
      || (lama ? lama.domain_api : (vendor === 'weagate' ? 'https://mywifi.weagate.com' : 'https://api.starsender.online'))),
    sender: String(b.sender || '').trim(),
    keterangan: String(b.keterangan || '').slice(0, 400),
    device_token: String(b.device_token || (lama ? lama.device_token : '') || '').trim(),
    widget_status: String(b.widget_status) === '1' ? 1 : 0,
    widget_script_url: String(b.widget_script_url || '').trim(),
    widget_kanal: kanal,
    widget_lokasi: lokasi
  };
}

r.post('/integrasi/whatsapp/akun', auth.guard('pengaturan'), (req, res) => {
  const lama = req.body.id ? wa.getAkun(req.body.id) : null;
  const a = akunDariBody(req.body, lama);
  if (!a.nama || !a.nomor) return auth.go(res, '/admin/integrasi/whatsapp', '', 'Nama dan No. HP akun wajib diisi.');
  if (!a.token) return auth.go(res, '/admin/integrasi/whatsapp', '', 'Token API wajib diisi agar akun bisa dipakai.');
  /* Nomor WhatsApp akun tidak boleh sama — dibandingkan setelah normalisasi
     (0811… = 62811…) memakai helper duplikat. */
  const dupWa = require('../lib/duplikat').cek({
    tabel: 'wa_akun', kolom: 'nomor', nilai: a.nomor, label: 'Nomor WhatsApp akun', jenis: 'telepon',
    id: lama ? lama.id : 0, href: '/admin/integrasi/whatsapp'
  });
  if (dupWa) return auth.go(res, '/admin/integrasi/whatsapp', '', dupWa.pesan);

  if (lama) {
    db.prepare(`UPDATE wa_akun SET nama=?, nomor=?, vendor=?, tujuan=?, status=?, token=?, domain_api=?, sender=?, keterangan=?,
        device_token=?, widget_status=?, widget_script_url=?, widget_kanal=?, widget_lokasi=? WHERE id=?`)
      .run(a.nama, a.nomor, a.vendor, a.tujuan, a.status, a.token, a.domain_api, a.sender, a.keterangan,
        a.device_token, a.widget_status, a.widget_script_url, a.widget_kanal, a.widget_lokasi, lama.id);
    auth.audit(req, 'ubah akun WA', 'wa_akun', lama.id, `${a.nama} · ${a.vendor} · ${a.tujuan}`);
    return auth.go(res, '/admin/integrasi/whatsapp', `Akun WhatsApp ${a.nama} diperbarui.`);
  }
  const info = db.prepare(`INSERT INTO wa_akun (nama, nomor, vendor, tujuan, status, token, domain_api, sender, keterangan,
      device_token, widget_status, widget_script_url, widget_kanal, widget_lokasi, webhook_key, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(a.nama, a.nomor, a.vendor, a.tujuan, a.status, a.token, a.domain_api, a.sender,
    a.keterangan, a.device_token, a.widget_status, a.widget_script_url, a.widget_kanal, a.widget_lokasi,
    crypto.randomBytes(12).toString('hex'), new Date().toISOString());
  auth.audit(req, 'tambah akun WA', 'wa_akun', info.lastInsertRowid, `${a.nama} · ${a.vendor}`);
  auth.go(res, '/admin/integrasi/whatsapp', `Akun WhatsApp ${a.nama} ditambahkan. Jalankan Tes Koneksi untuk memverifikasi token.`);
});

/**
 * Tes API key langsung dari modal (sebelum akun disimpan).
 * Body JSON: { vendor, domain_api, token, akun_id? }
 * Memakai implementasi test yang sama dengan Test Koneksi akun.
 */
r.post('/integrasi/whatsapp/tes-key', auth.guard('pengaturan'), async (req, res) => {
  const vendor = ['starsender', 'weagate', 'generik'].includes(req.body.vendor) ? req.body.vendor : 'starsender';
  const domain = wa.rapikanDomain(req.body.domain_api || (vendor === 'weagate' ? 'https://mywifi.weagate.com' : 'https://api.starsender.online'));
  let token = String(req.body.token || '').trim();
  let nomorUji = String(req.body.nomor || '').trim();
  let namaUji = 'tes-api-key';
  if (!token && req.body.akun_id) {
    const lama = wa.getAkun(req.body.akun_id);
    if (lama && lama.vendor === vendor && String(lama.domain_api || '').replace(/\/$/, '') === domain.replace(/\/$/, '')) {
      token = lama.token || '';
      nomorUji = nomorUji || lama.nomor || '';
      namaUji = lama.nama || namaUji;
    }
  }
  if (!token) {
    return res.json({ ok: false, message: 'Isi API key terlebih dahulu (atau simpan akun lalu jalankan Test Koneksi).' });
  }
  const sementara = { id: 0, nama: namaUji, nomor: nomorUji, vendor, token, domain_api: domain };
  const out = await wa.testAkun(sementara);
  res.json({
    ok: !!out.ok,
    jenisKey: out.jenisKey || '',
    message: out.message,
    domain
  });
});

r.post('/integrasi/whatsapp/:id(\\d+)/test', auth.guard('pengaturan'), async (req, res) => {
  const akun = wa.getAkun(req.params.id);
  if (!akun) return auth.go(res, '/admin/integrasi/whatsapp', '', 'Akun tidak ditemukan.');
  const out = await wa.testAkun(akun);
  auth.audit(req, 'tes koneksi WA', 'wa_akun', akun.id, `${out.jenisKey ? `[${out.jenisKey}] ` : ''}${out.message}`);
  auth.go(res, '/admin/integrasi/whatsapp', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/integrasi/whatsapp/:id(\\d+)/test-pesan', auth.guard('pengaturan'), async (req, res) => {
  const akun = wa.getAkun(req.params.id);
  if (!akun) return auth.go(res, '/admin/integrasi/whatsapp', '', 'Akun tidak ditemukan.');
  const nomor = String(req.body.nomor || '').trim();
  if (!nomor) return auth.go(res, '/admin/integrasi/whatsapp', '', 'Nomor tujuan wajib diisi.');
  const pesan = String(req.body.pesan || '').trim() || `Tes koneksi BillingNet melalui akun ${akun.nama}.`;
  const out = await wa.kirimViaAkun(akun, nomor, pesan);
  auth.audit(req, 'test pesan WA', 'wa_akun', akun.id, out.message);
  auth.go(res, '/admin/integrasi/whatsapp', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/integrasi/whatsapp/:id(\\d+)/hapus', auth.guard('pengaturan'), (req, res) => {
  const akun = wa.getAkun(req.params.id);
  if (!akun) return auth.go(res, '/admin/integrasi/whatsapp', '', 'Akun tidak ditemukan.');
  db.prepare('DELETE FROM wa_akun WHERE id = ?').run(akun.id);
  auth.audit(req, 'hapus akun WA', 'wa_akun', akun.id, akun.nama);
  auth.go(res, '/admin/integrasi/whatsapp', `Akun ${akun.nama} dihapus.`);
});

r.post('/integrasi/whatsapp/pengaturan', auth.guard('pengaturan'), (req, res) => {
  setSetting('wa.routing_mode', req.body.routing_mode === 'pertama' ? 'pertama' : 'tujuan');
  setSetting('wa.negara', String(req.body.negara || getSetting('wa.negara', '62')).replace(/[^\d]/g, '') || '62');
  auth.audit(req, 'ubah pengaturan WA', 'settings', null, req.body.routing_mode || '');
  auth.go(res, '/admin/integrasi/whatsapp', 'Pengaturan routing WhatsApp disimpan.');
});

r.post('/integrasi/whatsapp/template', auth.guard('pengaturan'), (req, res) => {
  const b = req.body;
  const kode = String(b.kode || '').trim();
  if (!kode || !String(b.nama || '').trim() || !String(b.isi || '').trim()) {
    return auth.go(res, '/admin/integrasi/whatsapp', '', 'Kode, nama, dan isi template wajib diisi.');
  }
  if (b.id) {
    db.prepare('UPDATE wa_template SET kode=?, nama=?, isi=?, aktif=? WHERE id=?')
      .run(kode, b.nama, b.isi, b.aktif ? 1 : 0, b.id);
    auth.audit(req, 'ubah template WA', 'wa_template', b.id, kode);
    return auth.go(res, '/admin/integrasi/whatsapp', `Template ${kode} diperbarui.`);
  }
  if (db.prepare('SELECT id FROM wa_template WHERE kode = ?').get(kode)) {
    return auth.go(res, '/admin/integrasi/whatsapp', '', `Kode template ${kode} sudah ada.`);
  }
  const info = db.prepare('INSERT INTO wa_template (kode, nama, isi, aktif) VALUES (?,?,?,?)')
    .run(kode, b.nama, b.isi, b.aktif ? 1 : 0);
  auth.audit(req, 'tambah template WA', 'wa_template', info.lastInsertRowid, kode);
  auth.go(res, '/admin/integrasi/whatsapp', `Template ${kode} ditambahkan.`);
});

/* Halaman Template Pesan + ID grup WhatsApp (mengikuti aplikasi referensi). */
r.use(waTemplate.r);
/* Halaman Routing WhatsApp (akun per jenis notifikasi & per area). */
r.use(require('./wa-routing').r);
/* Payment gateway per vendor — didaftarkan sebelum /integrasi/:bagian. */
r.use(require('./payment-gateway').r);
/* Integrasi → Mutasi Bank (Moota / webhook bank) — juga sebelum /integrasi/:bagian. */
r.use(require('./mutasi-bank').r);

const SECTIONS = {
  whatsapp: ['WhatsApp Gateway', 'globe'],
  telegram: ['Telegram', 'chat'],
  email: ['Email SMTP', 'mail'],
  fcm: ['Notifikasi FCM', 'bell'],
  payment: ['Payment Gateway', 'wallet'],
  moota: ['Mutasi Bank (Moota)', 'database'],
  qris: ['QRIS', 'qr']
};

function status() {
  return {
    whatsapp: wa.isConfigured(),
    telegram: !!(getSetting('telegram.bot_token') && getSetting('telegram.chat_id')),
    email: !!getSetting('email.host'),
    fcm: !!fcm.serviceAccount(),
    payment: pg.isConfigured(),
    moota: moota.isConfigured(),
    qris: qris.looksValid(getSetting('qris.payload'))
  };
}

r.get('/integrasi', auth.guard('pengaturan'), (req, res) => {
  const st = status();
  const logs = db.prepare('SELECT * FROM log_integrasi ORDER BY id DESC LIMIT 12').all();
  const card = (key, extra) => {
    const [label, ico] = SECTIONS[key];
    const ok = st[key];
    // Mutasi Bank punya halaman sendiri (daftar integrasi + modal pengaturan).
    const href = key === 'moota' ? '/admin/integrasi/mutasi' : `/admin/integrasi/${key}`;
    return `<a class="card" href="${res.locals.base}${href}" style="margin-bottom:0;text-decoration:none;color:inherit">
      <div class="card-body">
        <div class="row between"><span class="sc-ico" style="--c:${ok ? '#22c55e' : '#94a3b8'};width:38px;height:38px">${ui.icon(ico, 19)}</span>
          ${ok ? ui.badge('terkonfigurasi', 'green') : ui.badge('belum', 'amber')}</div>
        <h3 style="font-size:14px;margin-top:10px">${ui.esc(label)}</h3>
        <p class="muted small" style="margin-top:3px">${extra}</p>
      </div></a>`;
  };
  const body = `
  <div class="alert info">${ui.icon('info', 17)} Semua integrasi di bawah memakai koneksi nyata ke penyedia/ perangkat. Tidak ada respons simulasi: bila kredensial kosong atau ditolak, pesan error asli ditampilkan dan dicatat di log integrasi.</div>
  <div class="grid-4" style="margin-bottom:20px">
    ${card('whatsapp', 'StarSender · WeaGate · generik')}
    ${card('telegram', 'Bot API untuk notifikasi tim')}
    ${card('email', 'SMTP untuk invoice & laporan')}
    ${card('fcm', 'Push notification perangkat')}
    ${card('payment', pg.PROVIDERS[pg.cfg().provider] || 'Midtrans · Xendit · Tripay · Duitku · BNI VA')}
    ${card('moota', 'Tarik mutasi rekening otomatis')}
    ${card('qris', 'QRIS dinamis dari payload merchant')}
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Log Integrasi</h2><p>12 aktivitas terakhir</p></div>
      <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/integrasi/log">Semua log</a></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Waktu' }, { label: 'Layanan' }, { label: 'Aksi' }, { label: 'Status' }, { label: 'Pesan' }],
        logs.map(l => ({ cells: [{ html: ui.waktu(l.created_at) }, { html: ui.badge(l.layanan, 'sky') }, { html: ui.esc(l.aksi) },
          { html: l.status === 'ok' ? ui.badge('ok', 'green') : ui.badge('gagal', 'red') },
          { html: `<span class="small">${ui.esc(String(l.pesan || '').slice(0, 90))}</span>` }] })), { empty: 'Belum ada aktivitas integrasi.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Tes Cepat</h2><p>Koneksi langsung ke penyedia</p></div></header><div class="card-body">
      <div class="stack">
        <form method="post" action="${res.locals.base}/admin/integrasi/tes/telegram" class="row" style="gap:8px">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-ghost btn-block">${ui.icon('send', 15)} Tes bot Telegram</button></form>
        <form method="post" action="${res.locals.base}/admin/integrasi/tes/email" class="row" style="gap:8px">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-ghost btn-block">${ui.icon('mail', 15)} Tes koneksi SMTP</button></form>
        <form method="post" action="${res.locals.base}/admin/integrasi/tes/moota" class="row" style="gap:8px">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-ghost btn-block">${ui.icon('database', 15)} Tes API Moota</button></form>
        <form method="post" action="${res.locals.base}/admin/integrasi/tes/fcm" class="row" style="gap:8px">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-ghost btn-block">${ui.icon('bell', 15)} Tes kredensial FCM</button></form>
      </div>
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Integrasi', subtitle: 'WhatsApp, Telegram, Email, PG, Moota, QRIS', body }));
});

function saveSection(sec, b) {
  const map = {
    whatsapp: ['wa.provider', 'wa.api_key', 'wa.base_url', 'wa.sender', 'wa.weagate_url', 'wa.weagate_token', 'wa.negara'],
    telegram: ['telegram.bot_token', 'telegram.chat_id', 'telegram.aktif'],
    email: ['email.host', 'email.port', 'email.secure', 'email.user', 'email.pass', 'email.from', 'email.aktif'],
    fcm: ['fcm.project_id', 'fcm.service_account', 'fcm.aktif'],
    payment: ['pg.provider', 'pg.aktif', 'pg.midtrans_server_key', 'pg.midtrans_client_key', 'pg.midtrans_mode',
      'pg.xendit_secret', 'pg.xendit_callback', 'pg.tripay_merchant', 'pg.tripay_api_key', 'pg.tripay_private_key',
      'pg.tripay_mode', 'pg.duitku_merchant', 'pg.duitku_api_key', 'pg.duitku_mode',
      'pg.bni_client_id', 'pg.bni_secret', 'pg.bni_base'],
    moota: ['moota.token', 'moota.webhook_secret', 'moota.base_url', 'moota.aktif'],
    qris: ['qris.payload', 'qris.nama_merchant', 'qris.aktif']
  }[sec] || [];
  for (const key of map) {
    const short = key.split('.')[1];
    if (Object.prototype.hasOwnProperty.call(b, short)) setSetting(key, b[short]);
    else if (key.endsWith('.aktif')) setSetting(key, '0');
  }
}

r.get('/integrasi/qris/preview.png', auth.guard('pengaturan'), async (req, res) => {
  try {
    const amount = util.toInt(req.query.amount) || 1000;
    const payload = qris.dynamic(getSetting('qris.payload'), amount);
    const buf = await require('qrcode').toBuffer(payload, { type: 'png', width: 420, margin: 2 });
    res.setHeader('Content-Type', 'image/png');
    res.send(buf);
  } catch (err) {
    // Payload QRIS belum diisi / tidak valid: kirim gambar placeholder supaya tidak
    // memicu error konsol di halaman pengaturan.
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'no-store');
    res.send(`<svg xmlns="http://www.w3.org/2000/svg" width="420" height="420" viewBox="0 0 420 420">
      <rect width="420" height="420" fill="#f1f5f9"/>
      <text x="210" y="200" font-family="sans-serif" font-size="16" text-anchor="middle" fill="#64748b">QRIS belum dikonfigurasi</text>
      <text x="210" y="228" font-family="sans-serif" font-size="12" text-anchor="middle" fill="#94a3b8">Isi payload QRIS statis lalu simpan</text>
    </svg>`);
  }
});

r.get('/integrasi/log', auth.guard('pengaturan'), (req, res) => {
  const layanan = req.query.layanan || '';
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  let sql = 'SELECT * FROM log_integrasi WHERE 1=1';
  const params = [];
  if (layanan) { sql += ' AND layanan = ?'; params.push(layanan); }
  if (status) { sql += ' AND status = ?'; params.push(status); }
  if (q) { sql += ' AND (aksi LIKE ? OR pesan LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
  sql += ' ORDER BY id DESC LIMIT 300';
  const rows = db.prepare(sql).all(...params);
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <select class="input" name="layanan" data-autosubmit><option value="">Semua layanan</option>
        ${['whatsapp', 'telegram', 'email', 'fcm', 'payment', 'moota', 'portal', 'mikrotik', 'olt', 'sistem'].map(s => `<option value="${s}"${layanan === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
      <select class="input" name="status" data-autosubmit><option value="">Semua status</option>
        <option value="ok"${status === 'ok' ? ' selected' : ''}>ok</option>
        <option value="gagal"${status === 'gagal' ? ' selected' : ''}>gagal</option></select>
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari aksi / isi pesan log" style="min-width:220px" autocomplete="off">
      <button class="btn btn-ghost btn-sm" type="submit">${ui.icon('search', 15)} Cari</button>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/integrasi/log">Reset</a>
      <span class="spacer"></span><span class="small muted">${rows.length} catatan</span>
    </form>`)}
  <section class="card"><div class="card-body flush">
    ${ui.tabel([{ label: 'Waktu' }, { label: 'Layanan' }, { label: 'Aksi' }, { label: 'Status' }, { label: 'Pesan' }, { label: 'Durasi', cls: 'num' }],
      rows.map(l => ({ cells: [{ html: ui.waktu(l.created_at) }, { html: ui.badge(l.layanan, 'sky') }, { html: ui.esc(l.aksi) },
        { html: l.status === 'ok' ? ui.badge('ok', 'green') : ui.badge('gagal', 'red') },
        { html: `<span class="small">${ui.esc(String(l.pesan || '').slice(0, 160))}</span>` }, { html: l.durasi_ms ? l.durasi_ms + ' ms' : '-', cls: 'num' }] })), { empty: 'Belum ada log.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Log Integrasi', subtitle: 'Riwayat panggilan ke pihak ketiga', body }));
});

r.get('/integrasi/:bagian', auth.guard('pengaturan'), (req, res) => {
  const sec = req.params.bagian;
  if (!SECTIONS[sec]) return auth.go(res, '/admin/integrasi', '', 'Bagian integrasi tidak dikenal.');
  // Mutasi Bank punya halaman sendiri (daftar integrasi + modal pengaturan).
  if (sec === 'moota') return res.redirect(`${res.locals.base}/admin/integrasi/mutasi`);
  const v = (k) => getSetting(k, '');
  const checked = (k) => v(k) === '1';
  const base = res.locals.base;
  const logs = db.prepare('SELECT * FROM log_integrasi WHERE layanan IN (?, ?, ?, ?, ?, ?) ORDER BY id DESC LIMIT 20')
    .all(sec === 'whatsapp' ? 'whatsapp' : sec, sec, 'mikrotik', 'olt', 'fcm', 'payment');
  let form = '';

  if (sec === 'telegram') {
    form = `<div class="form-grid">
      ${ui.fld('Bot token', ui.input('bot_token', v('telegram.bot_token'), { type: 'password' }), 'Dari @BotFather')}
      ${ui.fld('Chat ID', ui.input('chat_id', v('telegram.chat_id')), 'ID grup/channel tujuan')}
      ${ui.fld('Aktifkan notifikasi', ui.select('aktif', [['1', 'Ya'], ['0', 'Tidak']], v('telegram.aktif', '0')))}
    </div>
    <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)} Tes memakai <span class="mono">getMe</span>. Pesan uji dikirim ke Chat ID yang diisi.</div>
    <form method="post" action="${base}/admin/integrasi/tes/telegram" style="margin-top:12px">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-teal">${ui.icon('send', 15)} Tes koneksi & kirim pesan</button></form>`;
  } else if (sec === 'email') {
    form = `<div class="form-grid">
      ${ui.fld('Host SMTP', ui.input('host', v('email.host'), { placeholder: 'smtp.gmail.com' }))}
      ${ui.fld('Port', ui.input('port', v('email.port', '587'), { type: 'number' }))}
      ${ui.fld('Keamanan', ui.select('secure', [['0', 'STARTTLS (587)'], ['1', 'SSL/TLS (465)']], v('email.secure', '0')))}
      ${ui.fld('Username', ui.input('user', v('email.user')))}
      ${ui.fld('Password / app password', ui.input('pass', v('email.pass'), { type: 'password' }))}
      ${ui.fld('Alamat pengirim', ui.input('from', v('email.from'), { placeholder: 'Billing <no-reply@domain>' }))}
      ${ui.fld('Aktifkan email', ui.select('aktif', [['1', 'Ya'], ['0', 'Tidak']], v('email.aktif', '0')))}
    </div>
    <form method="post" action="${base}/admin/integrasi/tes/email" style="margin-top:12px">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}">
      <div class="row" style="gap:8px"><input class="input" type="email" name="tujuan" placeholder="Kirim email uji ke…" required>
        <button class="btn btn-teal">${ui.icon('mail', 15)} Tes & kirim</button></div>
    </form>`;
  } else if (sec === 'fcm') {
    form = `<div class="form-grid">
      ${ui.fld('Project ID', ui.input('project_id', v('fcm.project_id')), '', 'full')}
      ${ui.fld('Service account JSON', ui.textarea('service_account', v('fcm.service_account'), { rows: 8, placeholder: '{ "type": "service_account", ... }' }), 'Tempel isi file JSON dari Firebase Console.', 'full')}
      ${ui.fld('Aktifkan', ui.select('aktif', [['1', 'Ya'], ['0', 'Tidak']], v('fcm.aktif', '0')))}
    </div>`;
  } else if (sec === 'payment') {
    // Payment gateway punya halaman sendiri per vendor (lihat routes/payment-gateway.js).
    return res.redirect(`${base}/admin/integrasi/payment`);
    form = `<div class="form-grid">
      ${ui.fld('Provider aktif', ui.select('provider', Object.entries(pg.PROVIDERS), v('pg.provider', 'midtrans')))}
      ${ui.fld('Aktifkan pembayaran online', ui.select('aktif', [['1', 'Ya'], ['0', 'Tidak']], v('pg.aktif', '0')))}
      ${ui.fld('Midtrans server key', ui.input('midtrans_server_key', v('pg.midtrans_server_key'), { type: 'password' }))}
      ${ui.fld('Midtrans client key', ui.input('midtrans_client_key', v('pg.midtrans_client_key')))}
      ${ui.fld('Midtrans mode', ui.select('midtrans_mode', [['sandbox', 'Sandbox'], ['production', 'Production']], v('pg.midtrans_mode', 'sandbox')))}
      ${ui.fld('Xendit secret key', ui.input('xendit_secret', v('pg.xendit_secret'), { type: 'password' }))}
      ${ui.fld('Xendit callback token', ui.input('xendit_callback', v('pg.xendit_callback'), { type: 'password' }))}
      ${ui.fld('Tripay merchant code', ui.input('tripay_merchant', v('pg.tripay_merchant')))}
      ${ui.fld('Tripay API key', ui.input('tripay_api_key', v('pg.tripay_api_key'), { type: 'password' }))}
      ${ui.fld('Tripay private key', ui.input('tripay_private_key', v('pg.tripay_private_key'), { type: 'password' }))}
      ${ui.fld('Tripay mode', ui.select('tripay_mode', [['sandbox', 'Sandbox'], ['production', 'Production']], v('pg.tripay_mode', 'sandbox')))}
      ${ui.fld('Duitku merchant code', ui.input('duitku_merchant', v('pg.duitku_merchant')))}
      ${ui.fld('Duitku API key', ui.input('duitku_api_key', v('pg.duitku_api_key'), { type: 'password' }))}
      ${ui.fld('Duitku mode', ui.select('duitku_mode', [['sandbox', 'Sandbox'], ['production', 'Production']], v('pg.duitku_mode', 'sandbox')))}
      ${ui.fld('BNI client ID', ui.input('bni_client_id', v('pg.bni_client_id')))}
      ${ui.fld('BNI secret', ui.input('bni_secret', v('pg.bni_secret'), { type: 'password' }))}
      ${ui.fld('BNI base URL', ui.input('bni_base', v('pg.bni_base')))}
    </div>
    <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)} Webhook: <span class="mono">${base}/webhook/payment/{midtrans|xendit|tripay|duitku|bniva}</span>. Daftarkan URL tersebut di dashboard gateway.</div>`;
  } else if (sec === 'moota') {
    form = `<div class="form-grid">
      ${ui.fld('Token API Moota', ui.input('token', v('moota.token'), { type: 'password' }), '', 'full')}
      ${ui.fld('Webhook secret', ui.input('webhook_secret', v('moota.webhook_secret'), { type: 'password' }), 'Dipakai untuk memverifikasi webhook.')}
      ${ui.fld('Base URL', ui.input('base_url', v('moota.base_url')))} 
      ${ui.fld('Aktifkan', ui.select('aktif', [['1', 'Ya'], ['0', 'Tidak']], v('moota.aktif', '0')))}
    </div>
    <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)} Webhook Moota: <span class="mono">${base}/webhook/moota?token=SECRET</span></div>`;
  } else {
    form = `<div class="form-grid">
      ${ui.fld('Nama merchant', ui.input('nama_merchant', v('qris.nama_merchant')))}
      ${ui.fld('Aktifkan QRIS', ui.select('aktif', [['1', 'Ya'], ['0', 'Tidak']], v('qris.aktif', '0')))}
      ${ui.fld('Payload QRIS statis', ui.textarea('payload', v('qris.payload'), { rows: 6, placeholder: '00020101021126...6304ABCD' }), 'Salin string QRIS dari aplikasi bank/e-wallet merchant Anda.', 'full')}
    </div>
    <div class="qris-box" style="margin-top:16px">
      <h4 class="small muted">Pratinjau QR nominal Rp 1.000</h4>
      <img src="${base}/admin/integrasi/qris/preview.png?amount=1000&v=${Date.now()}" alt="Pratinjau QRIS" style="width:200px;height:200px;background:#fff;padding:6px;border-radius:8px;border:1px solid var(--line)">
    </div>`;
  }

  const body = `
  <div class="row between" style="margin-bottom:16px"><h2 style="font-size:18px">${ui.esc(SECTIONS[sec][0])}</h2>
    <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi">← Semua integrasi</a></div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Konfigurasi</h2></div>
      ${status()[sec] ? ui.badge('terkonfigurasi', 'green') : ui.badge('belum lengkap', 'amber')}</header>
      <div class="card-body">
        <form method="post" action="${base}/admin/integrasi/${sec}">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          ${form}
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan konfigurasi</button></div>
        </form>
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Log</h2></div></header><div class="card-body">
      ${logs.length ? `<div class="timeline">${logs.map(l => `<div class="tl-item"><strong>${ui.esc(l.layanan)}</strong> ${ui.esc(l.aksi)}
        <small>${ui.waktu(l.created_at)} · ${l.status === 'ok' ? '✅' : '⚠️'} ${ui.esc(String(l.pesan || '').slice(0, 70))}${l.durasi_ms ? ` (${l.durasi_ms} ms)` : ''}</small></div>`).join('')}</div>`
        : '<p class="muted small">Belum ada aktivitas.</p>'}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: SECTIONS[sec][0], subtitle: 'Integrasi pihak ketiga', body }));
});

r.post('/integrasi/:bagian', auth.guard('pengaturan'), (req, res) => {
  const sec = req.params.bagian;
  if (!SECTIONS[sec]) return auth.go(res, '/admin/integrasi', '', 'Bagian tidak dikenal.');
  if (sec === 'moota') return res.redirect(`${res.locals.base}/admin/integrasi/mutasi`);
  saveSection(sec, req.body);
  auth.audit(req, 'simpan integrasi', 'settings', null, sec);
  auth.go(res, `/admin/integrasi/${sec}`, 'Konfigurasi disimpan.');
});

r.post('/integrasi/tes/:alvo', auth.guard('pengaturan'), async (req, res) => {
  const alvo = req.params.alvo;
  if (alvo === 'telegram') {
    const out = await telegram.test();
    if (!out.ok) return auth.go(res, '/admin/integrasi/telegram', '', out.message);
    const send = await telegram.send('✅ Tes koneksi BillingNet berhasil. Notifikasi Telegram siap dipakai.');
    return auth.go(res, '/admin/integrasi/telegram', send.ok ? out.message + ' Pesan uji terkirim.' : out.message, send.ok ? '' : send.message);
  }
  if (alvo === 'whatsapp') {
    const nomor = String(req.body.nomor || '').trim();
    if (!nomor) return auth.go(res, '/admin/integrasi/whatsapp', '', 'Nomor tes wajib diisi.');
    const out = await wa.send(nomor, 'Tes koneksi BillingNet: gateway WhatsApp Anda berfungsi.', { tujuan: 'pengumuman' });
    return auth.go(res, '/admin/integrasi/whatsapp', out.ok ? out.message : '', out.ok ? '' : out.message);
  }
  if (alvo === 'email') {
    const out = await email.test();
    if (!out.ok) return auth.go(res, '/admin/integrasi/email', '', out.message);
    const to = String(req.body.tujuan || '').trim();
    if (!to) return auth.go(res, '/admin/integrasi/email', out.message);
    const send = await email.send(to, 'Tes BillingNet', '<p>Koneksi SMTP BillingNet berhasil. Email ini dikirim sebagai uji konfigurasi.</p>');
    return auth.go(res, '/admin/integrasi/email', send.ok ? send.message : '', send.ok ? '' : send.message);
  }
  if (alvo === 'fcm') {
    const out = await fcm.test();
    return auth.go(res, '/admin/integrasi/fcm', out.ok ? out.message : '', out.ok ? '' : out.message);
  }
  if (alvo === 'moota') {
    const out = await moota.test();
    return auth.go(res, '/admin/integrasi/moota', out.ok ? out.message : '', out.ok ? '' : out.message);
  }
  auth.go(res, '/admin/integrasi', '', 'Jenis tes tidak dikenal.');
});

module.exports = r;

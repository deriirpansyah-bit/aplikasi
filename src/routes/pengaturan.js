'use strict';

const express = require('express');
const { db, getSetting, setSetting, allSettings } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const backup = require('../lib/backup');
const backupRouter = require('../lib/backup-router');

const r = express.Router();

r.get('/situs', auth.guard('pengaturan'), (req, res) => {
  const v = (k) => ui.esc(getSetting(k));
  const body = `
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Identitas Website</h2><p>Tampil di panel admin, invoice, dan portal publik</p></div>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <a class="btn btn-sm btn-primary" href="${res.locals.base}/admin/situs/cms">${ui.icon('edit', 15)} Manajemen Konten (CMS)</a>
        <a class="btn btn-sm btn-soft" href="${res.locals.base}/admin/situs/konten">${ui.icon('database', 15)} Konten Website</a>
        <a class="btn btn-sm btn-soft" href="${res.locals.base}/admin/situs/tampilan">${ui.icon('flash', 15)} Tampilan Website</a>
        <a class="btn btn-sm btn-soft" href="${res.locals.base}/admin/situs/halaman">${ui.icon('file', 15)} Halaman Website</a>
        <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/situs/desain">${ui.icon('globe', 15)} Desain Website</a>
        <a class="btn btn-sm btn-ghost" href="${res.locals.base}/" target="_blank">${ui.icon('eye', 15)} Lihat portal</a>
      </div></header>
      <div class="card-body"><form method="post" action="${res.locals.base}/admin/situs">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid">
          ${ui.fld('Nama aplikasi / perusahaan', ui.input('nama', v('situs.nama'), { required: true }))}
          ${ui.fld('Tagline', ui.input('tagline', v('situs.tagline')))}
          ${ui.fld('Inisial logo', ui.input('logo_teks', v('situs.logo_teks'), { maxlength: 3 }))}
          ${ui.fld('Email', ui.input('email', v('situs.email'), { type: 'email' }))}
          ${ui.fld('Telepon', ui.input('telepon', v('situs.telepon')))}
          ${ui.fld('Website (URL publik)', ui.input('website', v('situs.website'), { placeholder: 'https://domain-anda.com' }), 'Dipakai untuk link invoice & callback gateway.')}
          ${ui.fld('Alamat', ui.textarea('alamat', getSetting('situs.alamat'), { rows: 2 }), '', 'full')}
        </div>
        <h4 style="font-size:13px;margin:18px 0 10px">Portal Pelanggan</h4>
        <div class="form-grid">
          ${ui.fld('Judul portal', ui.input('portal_judul', v('portal.judul') || v('situs.portal_judul')))}
          ${ui.fld('Aktifkan portal', ui.select('portal_aktif', [['1', 'Ya'], ['0', 'Tidak']], getSetting('portal.aktif', getSetting('situs.portal_aktif', '1'))))}
          ${ui.fld('Pesan sambutan', ui.textarea('portal_pesan', getSetting('portal.pesan') || getSetting('situs.portal_pesan'), { rows: 2 }), '', 'full')}
        </div>
        <h4 style="font-size:13px;margin:18px 0 10px">Lupa Password Portal (OTP)</h4>
        <div class="form-grid">
          ${ui.fld('Fitur lupa password', ui.select('portal_lupa_aktif', [['1', 'Aktif — tampilkan “Lupa password”'], ['0', 'Nonaktif']], getSetting('portal.lupa_aktif', '1')),
            'Menampilkan tautan Lupa password &amp; Reset password pada halaman masuk portal.')}
          ${ui.fld('Kanal kirim OTP', ui.select('portal_otp_kanal', [['keduanya', 'WhatsApp + Email'], ['whatsapp', 'WhatsApp saja'], ['email', 'Email saja']], getSetting('portal.otp_kanal', 'keduanya')),
            'Nomor/email diambil dari akun portal, lalu data pelanggan.')}
          ${ui.fld('Masa berlaku OTP (menit)', ui.input('portal_otp_menit', getSetting('portal.otp_menit', '10'), { type: 'number', min: 1, max: 60 }))}
          ${ui.fld('Maks. percobaan kode', ui.input('portal_otp_percobaan', getSetting('portal.otp_percobaan', '5'), { type: 'number', min: 1, max: 20 }))}
          ${ui.fld('Jeda kirim ulang (detik)', ui.input('portal_otp_jeda', getSetting('portal.otp_jeda_detik', '60'), { type: 'number', min: 10, max: 900 }),
            'Mencegah nomor/email dibanjiri permintaan kode.')}
        </div>
        <h4 style="font-size:13px;margin:18px 0 10px">Lupa Password Admin Panel (OTP)</h4>
        <div class="form-grid">
          ${ui.fld('Fitur lupa password admin', ui.select('admin_lupa_aktif', [['1', 'Aktif — tampilkan “Lupa password admin?” di halaman masuk'], ['0', 'Nonaktif']], getSetting('admin.lupa_aktif', '1')),
            'Reset kata sandi akun panel memakai kode OTP (tanpa perlu login).')}
          ${ui.fld('Kanal kirim OTP', ui.select('admin_otp_kanal', [['keduanya', 'WhatsApp + Email'], ['whatsapp', 'WhatsApp saja'], ['email', 'Email saja']], getSetting('admin.otp_kanal', 'keduanya')),
            'Tujuan: kontak akun → kontak cadangan → kontak website.')}
          ${ui.fld('Masa berlaku OTP (menit)', ui.input('admin_otp_menit', getSetting('admin.otp_menit', '10'), { type: 'number', min: 1, max: 60 }))}
          ${ui.fld('Maks. percobaan kode', ui.input('admin_otp_percobaan', getSetting('admin.otp_percobaan', '5'), { type: 'number', min: 1, max: 20 }))}
          ${ui.fld('Jeda kirim ulang (detik)', ui.input('admin_otp_jeda', getSetting('admin.otp_jeda_detik', '60'), { type: 'number', min: 10, max: 900 }))}
          ${ui.fld('Pakai kontak website bila akun belum punya kontak',
            ui.select('admin_otp_pakai_situs', [['1', 'Ya (situs.telepon / situs.email)'], ['0', 'Tidak']], getSetting('admin.otp_pakai_kontak_situs', '1')),
            'Tanpa ini, akun yang belum punya email/no. HP tidak bisa reset sendiri.')}
          ${ui.fld('Batas permintaan per IP (10 menit)', ui.input('admin_otp_maks_ip', getSetting('admin.otp_maks_per_ip', '10'), { type: 'number', min: 1, max: 100 }),
            'Mencegah satu alamat membanjiri permintaan OTP.')}
          ${ui.fld('Kontak cadangan WhatsApp', ui.input('admin_otp_kontak_wa', getSetting('admin.otp_kontak_wa', ''), { placeholder: '08xx' }),
            'Dipakai bila akun panel yang minta OTP belum punya no. HP.')}
          ${ui.fld('Kontak cadangan email', ui.input('admin_otp_kontak_email', getSetting('admin.otp_kontak_email', ''), { type: 'email', placeholder: 'admin@domain.com' }),
            'Dipakai bila akun panel belum punya email.')}
        </div>
        <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
          <span>Status kontak akun panel (dipakai sebagai tujuan OTP):</span></div>
        ${ui.tabel([{ label: 'Akun' }, { label: 'Email' }, { label: 'No. HP' }, { label: 'Tujuan OTP' }],
    db.prepare("SELECT id, username, nama, email, telepon, aktif, punya_akun FROM users WHERE role <> 'pelanggan' ORDER BY id").all().map(u => {
      const s = { kontakWa: getSetting('admin.otp_kontak_wa', ''), kontakEmail: getSetting('admin.otp_kontak_email', ''),
        pakaiKontakSitus: getSetting('admin.otp_pakai_kontak_situs', '1') === '1' };
      const t = require('../lib/admin-otp').tujuan(u, s);
      const label = [t.wa ? `WA ${require('../lib/otp-umum').sensor(t.wa, 'wa')} (${require('../lib/admin-otp').SUMBER_LABEL[t.waSumber] || t.waSumber})` : '',
        t.email ? `Email ${require('../lib/otp-umum').sensor(t.email, 'email')} (${require('../lib/admin-otp').SUMBER_LABEL[t.emailSumber] || t.emailSumber})` : '']
        .filter(Boolean).join('<br>');
      return { cells: [
        { html: `<strong>${ui.esc(u.username)}</strong><span class="sub">${ui.esc(u.nama || '')} · ${ui.esc(u.role || '')}</span>` },
        { html: u.email ? ui.esc(u.email) : '<span class="muted small">belum diisi</span>' },
        { html: u.telepon ? `<span class="mono">${ui.esc(u.telepon)}</span>` : '<span class="muted small">belum diisi</span>' },
        { html: Number(u.punya_akun) === 0 ? ui.badge('tanpa akses login', 'slate')
          : (label ? `<span class="small">${label}</span>` : ui.badge('tidak ada tujuan OTP', 'amber')) }
      ] };
    }), { empty: 'Belum ada akun panel.' })}
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan</button></div>
      </form></div></section>
    <section class="card"><header class="card-head"><div><h2>Pratinjau</h2></div></header><div class="card-body">
      <div class="hero" style="padding:18px;margin-bottom:12px"><div class="row"><span class="brand-logo">${ui.esc(getSetting('situs.logo_teks', 'BN'))}</span>
        <div><strong style="color:#fff;display:block">${ui.esc(getSetting('situs.nama'))}</strong><small style="color:#9fb0c7">${ui.esc(getSetting('situs.tagline'))}</small></div></div></div>
      <div class="kv"><span class="k">Email</span><span class="v">${ui.esc(getSetting('situs.email') || '-')}</span></div>
      <div class="kv"><span class="k">Telepon</span><span class="v">${ui.esc(getSetting('situs.telepon') || '-')}</span></div>
      <div class="kv"><span class="k">Alamat</span><span class="v">${ui.esc(getSetting('situs.alamat') || '-')}</span></div>
      <a class="btn btn-primary btn-sm btn-block" href="${res.locals.base}/admin/situs/cms">${ui.icon('edit', 15)} Manajemen Konten — ubah teks & gambar</a>
      <a class="btn btn-soft btn-sm btn-block" style="margin-top:8px" href="${res.locals.base}/admin/situs/tampilan">${ui.icon('flash', 15)} Tampilan Website</a>
      <p class="small muted" style="margin-top:12px">Portal publik aktif di <span class="mono">${ui.esc(res.locals.base || '/')}/</span> — berisi paket, cek tagihan, pendaftaran, dan status gangguan.
        Halaman depan memakai <strong>tampilan penyedia internet</strong> (banner slide show, ikon layanan cepat, seksi paket,
        “Cara Berlangganan”): isinya diatur di <strong>Konten Website</strong> (tambah/edit/hapus banner, ikon, langkah, menu,
        tab paket, footer, halaman) dan <strong>Tampilan Website</strong> (semua teks &amp; pengaturan).
        <strong>Desain Website</strong> mengatur halaman cadangan (hero lama).</p>
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Setting Website', subtitle: 'Identitas & portal pelanggan', body }));
});

r.post('/situs', auth.guard('pengaturan'), (req, res) => {
  const keys = ['nama', 'tagline', 'logo_teks', 'email', 'telepon', 'alamat', 'website', 'portal_judul', 'portal_pesan', 'portal_aktif'];
  for (const k of keys) {
    if (k === 'portal_aktif') setSetting('situs.' + k, req.body[k] === '1' ? '1' : '0');
    else if (Object.prototype.hasOwnProperty.call(req.body, k)) setSetting('situs.' + k, req.body[k]);
  }
  // Portal membaca setting `portal.*`; simpan keduanya supaya halaman ini benar-benar berlaku.
  if (Object.prototype.hasOwnProperty.call(req.body, 'portal_judul')) setSetting('portal.judul', req.body.portal_judul);
  if (Object.prototype.hasOwnProperty.call(req.body, 'portal_pesan')) setSetting('portal.pesan', req.body.portal_pesan);
  if (Object.prototype.hasOwnProperty.call(req.body, 'portal_aktif')) setSetting('portal.aktif', req.body.portal_aktif === '1' ? '1' : '0');

  // Lupa password / reset password lewat OTP.
  if (Object.prototype.hasOwnProperty.call(req.body, 'portal_lupa_aktif')) setSetting('portal.lupa_aktif', req.body.portal_lupa_aktif === '1' ? '1' : '0');
  if (['keduanya', 'whatsapp', 'email'].includes(req.body.portal_otp_kanal)) setSetting('portal.otp_kanal', req.body.portal_otp_kanal);
  else if (Object.prototype.hasOwnProperty.call(req.body, 'portal_otp_kanal')) setSetting('portal.otp_kanal', 'keduanya');
  if (req.body.portal_otp_menit !== undefined) {
    setSetting('portal.otp_menit', String(Math.min(60, Math.max(1, parseInt(req.body.portal_otp_menit, 10) || 10))));
  }
  if (req.body.portal_otp_percobaan !== undefined) {
    setSetting('portal.otp_percobaan', String(Math.min(20, Math.max(1, parseInt(req.body.portal_otp_percobaan, 10) || 5))));
  }
  if (req.body.portal_otp_jeda !== undefined) {
    setSetting('portal.otp_jeda_detik', String(Math.min(900, Math.max(10, parseInt(req.body.portal_otp_jeda, 10) || 60))));
  }

  // Lupa password panel admin (OTP).
  if (Object.prototype.hasOwnProperty.call(req.body, 'admin_lupa_aktif')) setSetting('admin.lupa_aktif', req.body.admin_lupa_aktif === '1' ? '1' : '0');
  if (['keduanya', 'whatsapp', 'email'].includes(req.body.admin_otp_kanal)) setSetting('admin.otp_kanal', req.body.admin_otp_kanal);
  else if (Object.prototype.hasOwnProperty.call(req.body, 'admin_otp_kanal')) setSetting('admin.otp_kanal', 'keduanya');
  if (req.body.admin_otp_menit !== undefined) {
    setSetting('admin.otp_menit', String(Math.min(60, Math.max(1, parseInt(req.body.admin_otp_menit, 10) || 10))));
  }
  if (req.body.admin_otp_percobaan !== undefined) {
    setSetting('admin.otp_percobaan', String(Math.min(20, Math.max(1, parseInt(req.body.admin_otp_percobaan, 10) || 5))));
  }
  if (req.body.admin_otp_jeda !== undefined) {
    setSetting('admin.otp_jeda_detik', String(Math.min(900, Math.max(10, parseInt(req.body.admin_otp_jeda, 10) || 60))));
  }
  if (req.body.admin_otp_pakai_situs !== undefined) setSetting('admin.otp_pakai_kontak_situs', req.body.admin_otp_pakai_situs === '1' ? '1' : '0');
  if (req.body.admin_otp_kontak_wa !== undefined) setSetting('admin.otp_kontak_wa', String(req.body.admin_otp_kontak_wa).trim());
  if (req.body.admin_otp_kontak_email !== undefined) setSetting('admin.otp_kontak_email', String(req.body.admin_otp_kontak_email).trim());
  if (req.body.admin_otp_maks_ip !== undefined) {
    setSetting('admin.otp_maks_per_ip', String(Math.min(100, Math.max(1, parseInt(req.body.admin_otp_maks_ip, 10) || 10))));
  }
  auth.audit(req, 'ubah setting website', 'settings', null, 'Identitas & portal');
  auth.go(res, '/admin/situs', 'Setting website disimpan.');
});

r.get('/pengaturan', auth.guard('pengaturan'), (req, res) => {
  const v = (k) => ui.esc(getSetting(k));
  const body = `
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Logo Billing</h2>
      <p>Dipakai pada logo dashboard (sidebar), halaman login, portal publik, kartu layanan, dan kop invoice</p></div>
      <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/tagihan" target="_blank" rel="noopener">${ui.icon('eye', 15)} Lihat tagihan</a></header>
      <div class="card-body">
        <form method="post" action="${res.locals.base}/admin/pengaturan/logo">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="logo-setting">
            <div class="logo-preview-box">
              <span class="small muted">Pratinjau dokumen</span>
              <div class="logo-preview">${ui.logoBilling()}</div>
              <span class="small muted">Pratinjau dashboard</span>
              <div class="logo-preview logo-preview--merek">${ui.logoMerek(res)}</div>
            </div>
            <div style="flex:1;min-width:0">
              <div class="form-grid cols-2">
                ${ui.fldRaw('Gambar logo', `<div class="desain-img">
                    <input class="input" name="logo" id="f-logo" value="${v('billing.logo')}" placeholder="https://… atau unggah berkas">
                    <label class="desain-upload" data-upload-target="f-logo">${ui.icon('upload', 14)} Unggah
                      <input type="file" accept="image/*" hidden></label>
                  </div>
                  <span class="small" data-upload-status="f-logo"></span>`,
    'PNG/SVG transparan paling bagus. Tanpa logo, semua tempat memakai inisial logo (Setting Website) — satu logo untuk dashboard & invoice.', 'full')}
                ${ui.fld('Tinggi logo (px)', ui.input('logo_tinggi', v('billing.logo_tinggi', '46'), { type: 'number', min: 20, max: 120 }))}
                ${ui.fld('Tampilkan logo', ui.select('logo_aktif', [['1', 'Ya'], ['0', 'Tidak (pakai inisial)']], v('billing.logo_aktif', '1')))}
              </div>
            </div>
          </div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan logo</button>
            <button class="btn btn-ghost" type="submit" name="hapus_logo" value="1" data-confirm="Hapus logo billing?">${ui.icon('trash', 15)} Hapus logo</button></div>
        </form>
      </div>
    </section>

    <section class="card span-2"><header class="card-head"><div><h2>Pengaturan Billing</h2><p>Default penagihan & denda</p></div></header>
      <div class="card-body"><form method="post" action="${res.locals.base}/admin/pengaturan">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid cols-3">
          ${ui.fld('Prefix invoice', ui.input('billing_prefix', v('billing.prefix')))} 
          ${ui.fld('Jatuh tempo default', ui.input('jatuh_tempo', v('billing.jatuh_tempo_hari'), { type: 'number', min: 1, max: 28 }), 'tanggal')}
          ${ui.fld('Pajak default (%)', ui.input('pajak', v('billing.pajak_persen'), { type: 'number', step: '0.01' }))}
          ${ui.fld('Biaya admin', ui.input('biaya_admin', v('billing.biaya_admin'), { type: 'number' }))}
          ${ui.fld('Denda keterlambatan (%)', ui.input('denda', v('billing.denda_persen'), { type: 'number', step: '0.01' }))}
          ${ui.fld('Denda mulai (hari)', ui.input('denda_mulai', v('billing.denda_mulai_hari'), { type: 'number' }))}
          ${ui.fld('Masa tenggang (hari)', ui.input('grace', v('billing.grace_hari'), { type: 'number' }))}
          ${ui.fld('Isolir otomatis saat lunas', ui.select('auto_isolir', [['1', 'Ya, buka isolir'], ['0', 'Tidak']], v('billing.auto_isolir', '0')))}
          ${ui.fld('Judul kartu tagihan', ui.input('kartu_judul', v('billing.kartu_judul')))}
        </div>
        <h4 style="font-size:13px;margin:18px 0 10px">Notifikasi</h4>
        <div class="form-grid cols-3">
          ${ui.fld('Tagihan baru', ui.select('notif_tagihan', [['1', 'Aktif'], ['0', 'Mati']], v('notif.tagihan_baru', '1')))}
          ${ui.fld('Pembayaran', ui.select('notif_pembayaran', [['1', 'Aktif'], ['0', 'Mati']], v('notif.pembayaran', '1')))}
          ${ui.fld('Gangguan', ui.select('notif_gangguan', [['1', 'Aktif'], ['0', 'Mati']], v('notif.gangguan', '1')))}
        </div>
        <h4 style="font-size:13px;margin:18px 0 10px">Penerima Laporan</h4>
        <div class="form-grid">
          ${ui.fld('WhatsApp penerima', ui.input('laporan_wa', v('laporan_penerima_wa'), { placeholder: '08xx' }))}
          ${ui.fld('Email penerima', ui.input('laporan_email', v('laporan_penerima_email'), { type: 'email' }))}
        </div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan pengaturan</button></div>
      </form></div></section>
    <section class="card"><header class="card-head"><div><h2>Informasi Sistem</h2></div></header><div class="card-body">
      <div class="kv"><span class="k">Versi aplikasi</span><span class="v">${ui.esc(getSetting('app.versi', '1.0.0'))}</span></div>
      <div class="kv"><span class="k">Database</span><span class="v">SQLite (WAL)</span></div>
      <div class="kv"><span class="k">Pelanggan</span><span class="v">${ui.num(db.prepare('SELECT COUNT(*) AS c FROM pelanggan').get().c)}</span></div>
      <div class="kv"><span class="k">Tagihan</span><span class="v">${ui.num(db.prepare('SELECT COUNT(*) AS c FROM tagihan').get().c)}</span></div>
      <div class="kv"><span class="k">Transaksi kas</span><span class="v">${ui.num(db.prepare('SELECT COUNT(*) AS c FROM keuangan').get().c)}</span></div>
      <div class="kv"><span class="k">Tiket</span><span class="v">${ui.num(db.prepare('SELECT COUNT(*) AS c FROM tiket').get().c)}</span></div>
      <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
      <p class="small muted">Perubahan pengaturan langsung dipakai pada pembuatan tagihan berikutnya. Tagihan lama tidak diubah.</p>
      <div class="row" style="margin-top:12px">
        <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/master?tabel=paket">Paket layanan</a>
        <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/integrasi">Integrasi</a>
      </div>
      <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
      <div class="kv"><span class="k">Backup aplikasi terakhir</span><span class="v">${ui.esc(backup.setelan().terakhir ? ui.waktu(backup.setelan().terakhir) : 'belum pernah')}</span></div>
      <a class="btn btn-sm btn-primary btn-block" href="${res.locals.base}/admin/pengaturan/backup">${ui.icon('database', 15)} Backup aplikasi &amp; router</a>
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, {
    title: 'Pengaturan',
    subtitle: 'Billing, denda, notifikasi',
    body,
    script: `<script src="${res.locals.base}/assets/js/upload-gambar.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/** Simpan / hapus logo dokumen billing. */
r.post('/pengaturan/logo', auth.guard('pengaturan'), (req, res) => {
  const b = req.body;
  if (b.hapus_logo === '1') {
    setSetting('billing.logo', '');
    auth.audit(req, 'hapus logo billing', 'settings', null, '');
    return auth.go(res, '/admin/pengaturan', 'Logo billing dihapus.');
  }
  const logo = String(b.logo || '').trim().slice(0, 500);
  if (logo && !/^https?:\/\//i.test(logo) && !logo.startsWith('/') && !logo.startsWith('data:image/')) {
    return auth.go(res, '/admin/pengaturan', '', 'URL logo harus dimulai dengan http(s):// atau berupa path internal.');
  }
  setSetting('billing.logo', logo);
  setSetting('billing.logo_aktif', b.logo_aktif === '0' ? '0' : '1');
  setSetting('billing.logo_tinggi', String(Math.min(120, Math.max(20, parseInt(b.logo_tinggi, 10) || 46))));
  auth.audit(req, 'ubah logo billing', 'settings', null, logo || '(kosong)');
  auth.go(res, '/admin/pengaturan', 'Logo billing disimpan.');
});

r.post('/pengaturan', auth.guard('pengaturan'), (req, res) => {
  const b = req.body;
  const map = {
    'billing.prefix': b.billing_prefix, 'billing.jatuh_tempo_hari': b.jatuh_tempo, 'billing.pajak_persen': b.pajak,
    'billing.biaya_admin': b.biaya_admin, 'billing.denda_persen': b.denda, 'billing.denda_mulai_hari': b.denda_mulai,
    'billing.grace_hari': b.grace, 'billing.auto_isolir': b.auto_isolir === '1' ? '1' : '0', 'billing.kartu_judul': b.kartu_judul,
    'notif.tagihan_baru': b.notif_tagihan, 'notif.pembayaran': b.notif_pembayaran, 'notif.gangguan': b.notif_gangguan,
    'laporan_penerima_wa': b.laporan_wa, 'laporan_penerima_email': b.laporan_email
  };
  for (const [k, val] of Object.entries(map)) if (val !== undefined) setSetting(k, val);
  auth.audit(req, 'ubah pengaturan', 'settings', null, 'Billing & notifikasi');
  auth.go(res, '/admin/pengaturan', 'Pengaturan disimpan.');
});

/** ------------------------------------------------------------ BACKUP */
function kartuBackup(res, jenis) {
  const base = res.locals.base;
  const r = jenis === 'router' ? backupRouter.ringkas() : backup.ringkas();
  const app = jenis !== 'router';
  const prefix = app ? 'backup' : 'backup_router';
  const aksiManual = app ? '/admin/pengaturan/backup/jalankan' : '/admin/pengaturan/backup/router/jalankan';
  const isiDaftar = r.daftar.length
    ? ui.tabel([{ label: 'Berkas' }, { label: 'Ukuran', cls: 'num' }, { label: 'Waktu' }],
      r.daftar.slice(0, 15).map(f => ({
        cells: [
          { html: `<span class="mono small">${ui.esc(f.nama)}</span>` },
          { html: `${(f.ukuran / 1024).toFixed(0)} KB`, cls: 'num' },
          { html: ui.waktu(f.waktu) }
        ]
      }))) + (r.daftar.length > 15 ? `<p class="small muted">… dan ${r.daftar.length - 15} berkas lain (yang tertua dihapus otomatis).</p>` : '')
    : `<div class="alert">${ui.icon('info', 17)}<span>Belum ada berkas backup.</span></div>`;

  return `<section class="card">
    <header class="card-head"><div><h2>${ui.icon(app ? 'database' : 'router', 16)} Backup ${app ? 'Aplikasi' : 'Konfigurasi Router'}</h2>
      <p>${app ? 'Snapshot database SQLite aplikasi' : 'Export konfigurasi Mikrotik (.rsc)'} — otomatis &amp; manual</p></div>
      <span class="badge" style="--b-bg:${r.aktif ? '#dcfce7' : '#e2e8f0'};--b-ink:${r.aktif ? '#166534' : '#475569'}">${r.aktif ? 'Otomatis aktif' : 'Otomatis nonaktif'}</span></header>
    <div class="card-body">
      <div class="row" style="gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <div class="kv" style="flex:1;min-width:180px"><span class="k">Terakhir</span><span class="v">${ui.esc(r.terakhir ? ui.waktu(r.terakhir) : 'belum pernah')}</span></div>
        <div class="kv" style="flex:1;min-width:180px"><span class="k">Jumlah berkas</span><span class="v">${ui.num(r.jumlah)} · ${(r.totalByte / 1024 / 1024).toFixed(2)} MB</span></div>
      </div>
      ${r.pesan ? `<p class="small muted" style="margin-top:0">${ui.esc(r.pesan)}</p>` : ''}
      <form method="post" action="${base}${aksiManual}" style="margin-bottom:16px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-teal btn-sm">${ui.icon('download', 15)} Backup sekarang (manual)</button>
      </form>
      <form method="post" action="${base}/admin/pengaturan/backup/simpan">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input type="hidden" name="jenis" value="${app ? 'app' : 'router'}">
        <div class="form-grid cols-3">
          ${ui.fld('Backup otomatis', ui.select(`${prefix}_aktif`, [['1', 'Aktif'], ['0', 'Nonaktif']], r.aktif ? '1' : '0'))}
          ${ui.fld('Interval (jam)', ui.input(`${prefix}_interval`, String(r.intervalJam), { type: 'number', min: 1, max: 720 }),
    'Contoh: 24 = sekali sehari, 168 = sekali seminggu.')}
          ${ui.fld('Simpan maksimal', ui.input(`${prefix}_maks`, String(r.maks), { type: 'number', min: 1, max: 60 }),
    'Berkas tertua dihapus otomatis.')}
          ${ui.fld('Kirim ke Telegram', ui.select(`${prefix}_telegram`, [['1', 'Ya'], ['0', 'Tidak']], r.telegram ? '1' : '0'),
    app ? 'Ringkasan hasil backup dikirim ke chat Telegram (file database tetap di server).'
      : 'File .rsc dikirim sebagai dokumen ke chat Telegram (salinan di luar server).')}
          ${app ? '' : ui.fldRaw('Router yang dibackup',
      `<select class="input" name="backup_router_id">
              <option value="">Semua router aktif</option>
              ${(r.router || []).map(x => `<option value="${x.id}"${String(r.dipilih) === String(x.id) ? ' selected' : ''}>${ui.esc(x.nama || x.host)}</option>`).join('')}
            </select>`, 'Kosongkan untuk membackup semua router berstatus aktif.')}
        </div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan pengaturan</button></div>
      </form>
      <h4 style="font-size:13px;margin:18px 0 10px">Berkas backup</h4>
      ${isiDaftar}
      ${app
      ? `<p class="small muted">Snapshot disimpan di folder <span class="mono">data/backups</span>. Untuk mengunduh seluruh database sebagai file, gunakan fitur <strong>Download Source/Export Database</strong> di halaman Pro.</p>`
      : `<p class="small muted">File <span class="mono">.rsc</span> disimpan di folder <span class="mono">data/backups/router</span> dan bisa dikirim ke Telegram. `
      + 'Bila router memakai koneksi <strong>API</strong> (bukan REST), kebanyakan RouterOS tidak mengembalikan isi <span class="mono">/export</span> lewat API — aplikasi lalu membuat backup di dalam router dan melaporkannya apa adanya.</p>'}
    </div>
  </section>`;
}

r.get('/pengaturan/backup', auth.guard('pengaturan'), (req, res) => {
  const base = res.locals.base;
  const body = `<div class="grid-2">${kartuBackup(res, 'app')}${kartuBackup(res, 'router')}</div>
    <section class="card"><header class="card-head"><div><h2>Jadwal &amp; penjadwal</h2>
      <p>Backup otomatis dijalankan penjadwal aplikasi (setiap 10 menit, mengikuti interval di atas)</p></div></header>
      <div class="card-body">
        <div class="kv"><span class="k">Backup aplikasi terakhir</span><span class="v">${ui.esc(backup.setelan().terakhir ? ui.waktu(backup.setelan().terakhir) : 'belum pernah')}</span></div>
        <div class="kv"><span class="k">Backup router terakhir</span><span class="v">${ui.esc(backupRouter.setelan().terakhir ? ui.waktu(backupRouter.setelan().terakhir) : 'belum pernah')}</span></div>
        <p class="small muted">Cadangan aplikasi memakai <span class="mono">db.backup()</span> (aman saat aplikasi dipakai). Backup router menjalankan <span class="mono">/export</span> pada perangkat nyata — bila router tidak menjawab, hasilnya dicatat gagal beserta alasannya, tidak pernah dianggap berhasil.</p>
        <a class="btn btn-sm btn-ghost" href="${base}/admin/integrasi/telegram">${ui.icon('send', 15)} Pengaturan bot Telegram</a>
      </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Backup', subtitle: 'Otomatis & manual — aplikasi dan router', body }));
});

r.post('/pengaturan/backup/simpan', auth.guard('pengaturan'), (req, res) => {
  const b = req.body;
  const app = String(b.jenis || 'app') !== 'router';
  const prefix = app ? 'backup' : 'backup_router';
  /* Kunci setelan (dibaca lib/backup.js & lib/backup-router.js):
     aplikasi → backup.aktif / backup.interval_jam / backup.maks / backup.telegram
     router   → backup.router_aktif / backup.router_interval_jam / … */
  const kunci = (nama) => (app ? `backup.${nama}` : `backup.router_${nama === 'interval_jam' ? 'interval_jam' : nama}`);
  const angka = (v, min, max, cadangan) => String(Math.min(max, Math.max(min, parseInt(v, 10) || cadangan)));
  setSetting(kunci('aktif'), b[`${prefix}_aktif`] === '1' ? '1' : '0');
  setSetting(kunci('interval_jam'), angka(b[`${prefix}_interval`], 1, 720, 24));
  setSetting(kunci('maks'), angka(b[`${prefix}_maks`], 1, 60, 7));
  setSetting(kunci('telegram'), b[`${prefix}_telegram`] === '1' ? '1' : '0');
  if (!app && b.backup_router_id !== undefined) {
    const id = parseInt(b.backup_router_id, 10) || 0;
    setSetting('backup.router_id', id ? String(id) : '');
  }
  auth.audit(req, 'ubah pengaturan backup', 'settings', null, app ? 'aplikasi' : 'router');
  auth.go(res, '/admin/pengaturan/backup', 'Pengaturan backup disimpan.');
});

r.post('/pengaturan/backup/jalankan', auth.guard('pengaturan'), async (req, res) => {
  const out = await backup.snapshot('manual', req.user.nama);
  auth.audit(req, 'backup aplikasi manual', 'settings', null, out.message);
  let pesan = out.message;
  if (out.telegram) pesan += out.telegram.ok ? ' Ringkasan dikirim ke Telegram.' : ` Telegram: ${out.telegram.message}`;
  auth.go(res, '/admin/pengaturan/backup', out.ok ? pesan : '', out.ok ? '' : pesan);
});

r.post('/pengaturan/backup/router/jalankan', auth.guard('pengaturan'), async (req, res) => {
  const out = await backupRouter.jalankan({ aktor: req.user.nama });
  auth.audit(req, 'backup router manual', 'settings', null, out.message);
  const rinci = (out.hasil || []).map(h => `${h.nama || h.host}: ${h.ok ? 'ok' : 'gagal — ' + h.message}`).join(' · ');
  auth.go(res, '/admin/pengaturan/backup', out.ok ? `${out.message} ${rinci}` : '', out.ok ? '' : `${out.message} ${rinci}`);
});

module.exports = r;

'use strict';

/**
 * **Pengaturan → API & Dokumentasi** (`/admin/integrasi/api`).
 *
 * Satu halaman berisi:
 *   1. Kelola **kunci API vendor** — buat, ganti, aktif/nonaktif, hapus.
 *      Kunci asli hanya ditampilkan SEKALI (setelah dibuat / diganti).
 *   2. **Base URL** yang dipakai vendor (setting `api.base_url`,
 *      bawaan `https://internet.cisfo.co.id`) + batas permintaan per menit.
 *   3. **Dokumentasi lengkap** semua endpoint dengan contoh curl & respons
 *      (isi sama dengan halaman publik `/api/docs`).
 *   4. Ringkasan pemakaian & 20 permintaan terakhir untuk audit.
 */

const express = require('express');
const { db, getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const api = require('../lib/api');
const docs = require('../lib/api-docs');

const r = express.Router();

/* Simpan kunci yang baru dibuat agar ditampilkan sekali di halaman berikutnya.
   Disimpan di memori proses (bukan DB) — hilang saat server restart, dan bisa
   ditampilkan ulang dengan tombol “Ganti kunci”. */
const kunciSekali = new Map();

r.get('/integrasi/api', auth.guard('pengaturan'), (req, res) => {
  const base = res.locals.base;
  const url = api.baseUrl(req);
  const klien = api.daftarKlien();
  const pakai = api.ringkasPemakaian();
  const log = db.prepare(`SELECT * FROM api_log ORDER BY id DESC LIMIT 20`).all();
  /* Ditampilkan SEKALI saja: begitu halaman dirender, nilainya dihapus dari
     memori sehingga muat ulang tidak menampilkannya lagi. */
  const kunciId = String(req.user ? req.user.id : '');
  const kunciBaru = kunciSekali.get(kunciId) || '';
  if (kunciBaru) kunciSekali.delete(kunciId);

  const barisKlien = klien.map(k => ({
    cells: [
      { html: `<strong>${ui.esc(k.nama)}</strong><span class="sub">${ui.esc(k.vendor || '-')}</span>` },
      { html: k.izin === 'tulis' ? ui.badge('baca + tulis', 'amber') : ui.badge('baca', 'sky') },
      { html: Number(k.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') },
      { html: `${ui.num(k.pemakaian || 0)}<span class="sub">${k.terakhir_at ? ui.waktu(k.terakhir_at) : 'belum dipakai'}</span>` },
      {
        html: `<form method="post" action="${base}/admin/integrasi/api/${k.id}/ganti" class="inline"
            onsubmit="return confirm('Ganti kunci “${ui.esc(k.nama)}”? Kunci lama langsung tidak berlaku.')">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="btn btn-xs btn-ghost" title="Buat kunci baru untuk vendor ini">${ui.icon('refresh', 13)} Ganti kunci</button>
          </form>
          <form method="post" action="${base}/admin/integrasi/api/${k.id}/aktif" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <input type="hidden" name="aktif" value="${Number(k.aktif) ? '0' : '1'}">
            <button class="btn btn-xs btn-ghost">${Number(k.aktif) ? 'Nonaktifkan' : 'Aktifkan'}</button>
          </form>
          <form method="post" action="${base}/admin/integrasi/api/${k.id}/hapus" class="inline"
            onsubmit="return confirm('Hapus klien API “${ui.esc(k.nama)}”? Vendor akan langsung kehilangan akses.')">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="btn btn-xs btn-ghost" style="color:var(--danger)">${ui.icon('trash', 13)} Hapus</button>
          </form>`, cls: 'act-cell'
      }
    ]
  }));

  const barisLog = log.map(x => ({
    cells: [
      { html: `<span class="mono small">${ui.esc(x.metode)} ${ui.esc(String(x.path).replace(/\?.*$/, ''))}</span>` },
      { html: ui.esc(x.kunci_nama || '-') },
      { html: x.status >= 400 ? ui.badge(String(x.status), 'red') : ui.badge(String(x.status), 'green') },
      { html: `<span class="mono small">${ui.esc(x.ip || '-')}</span><span class="sub">${ui.num(x.durasi_ms)} ms</span>` },
      { html: ui.waktu(x.created_at) }
    ]
  }));

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  <div class="row between" style="margin-bottom:14px;flex-wrap:wrap;gap:10px">
    <div>
      <h2 style="font-size:19px;margin:0">${ui.icon('globe', 17)} API &amp; Dokumentasi</h2>
      <p class="muted small" style="margin:4px 0 0">Integrasi vendor: kunci API, base URL, dan kontrak endpoint.</p>
    </div>
    <div class="row" style="gap:6px">
      <a class="btn btn-sm btn-ghost" href="${base}/api/docs" target="_blank" rel="noopener">${ui.icon('file', 14)} Buka dokumentasi publik</a>
    </div>
  </div>

  ${kunciBaru ? `<div class="alert ok api-kunci-baru">${ui.icon('check', 17)}
    <div><strong>Kunci API baru — salin sekarang, tidak akan ditampilkan lagi:</strong>
      <div class="api-kunci"><span class="mono" id="kunci-baru">${ui.esc(kunciBaru)}</span>
        <button class="btn btn-xs btn-ghost" type="button" data-copy="${ui.esc(kunciBaru)}">${ui.icon('copy', 13)} Salin</button>
      </div>
      <span class="small">Simpan di tempat aman dan kirim ke vendor lewat kanal pribadi.</span>
    </div></div>` : ''}

  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Base URL &amp; Batas</h2>
      <p>Nilai ini yang dipakai contoh di dokumentasi</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/integrasi/api/setelan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid">
            ${ui.fld('Base URL server', ui.input('base_url', getSetting('api.base_url', url), { placeholder: 'https://internet.cisfo.co.id' }),
    'Alamat yang dibagikan ke vendor. Contoh endpoint dibentuk dari alamat ini.')}
            ${ui.fld('Batas permintaan (per menit)', ui.input('rate_limit', getSetting('api.rate_limit_menit', '120'), { type: 'number', min: 10, max: 10000 }),
      'Dilewati per kunci API. Kelebihan dibalas <span class="mono">429</span>.')}
          </div>
          <div class="form-actions" style="margin-bottom:0">
            <button class="btn btn-primary btn-sm">${ui.icon('check', 14)} Simpan setelan</button>
            <span class="small muted">Base URL aktif: <span class="mono">${ui.esc(url)}</span></span>
          </div>
        </form>
      </div>
    </section>

    <section class="card"><header class="card-head"><div><h2>Tambah Kunci API Vendor</h2>
      <p>Satu kunci per vendor</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/integrasi/api/buat">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid">
            ${ui.fld('Nama klien / vendor', ui.input('nama', '', { placeholder: 'cth. Vendor Pembayaran X', required: true }))}
            ${ui.fld('Izin', ui.select('izin', [['baca', 'Baca saja (read-only)'], ['tulis', 'Baca + tulis (buat tiket)']], 'baca'))}
            ${ui.fld('Keterangan', ui.input('keterangan', '', { placeholder: 'keperluan integrasi' }), '', 'full')}
          </div>
          <div class="form-actions" style="margin-bottom:0">
            <button class="btn btn-teal">${ui.icon('plus', 15)} Buat kunci</button>
            <span class="small muted">Kunci ditampilkan sekali setelah dibuat.</span>
          </div>
        </form>
        <div class="imp-master-grid" style="margin-top:14px">
          <div class="imp-master"><span>Klien aktif</span><strong>${ui.num(klien.filter(k => Number(k.aktif)).length)}</strong></div>
          <div class="imp-master"><span>Request 24 jam</span><strong>${ui.num(pakai.hari)}</strong></div>
          <div class="imp-master"><span>Gagal 24 jam</span><strong>${ui.num(pakai.gagal)}</strong></div>
          <div class="imp-master"><span>Total request</span><strong>${ui.num(pakai.total)}</strong></div>
        </div>
      </div>
    </section>
  </div>

  <section class="card"><header class="card-head"><div><h2>Kunci API Vendor</h2>
    <p>Kunci disimpan sebagai hash — tidak bisa ditampilkan ulang</p></div>
    ${ui.badge(`${klien.length} klien`, 'violet')}</header>
    <div class="card-body flush">
      ${klien.length
        ? ui.tabel([{ label: 'Vendor' }, { label: 'Izin' }, { label: 'Status' }, { label: 'Pemakaian' },
          { label: '', cls: 'act-cell' }], barisKlien, {})
        : '<p class="muted small" style="padding:16px;margin:0">Belum ada kunci API. Buat satu untuk memulai integrasi.</p>'}
    </div>
  </section>

  <h3 style="font-size:16px;margin:22px 0 12px">Dokumentasi Endpoint</h3>
  ${docs.badanDokumentasi(url, { kunci: kunciBaru || '' })}

  <section class="card"><header class="card-head"><div><h2>Log Permintaan API</h2>
    <p>20 permintaan terakhir</p></div></header>
    <div class="card-body flush">
      ${log.length
        ? ui.tabel([{ label: 'Endpoint' }, { label: 'Klien' }, { label: 'Status' }, { label: 'IP / durasi' }, { label: 'Waktu' }], barisLog, {})
        : '<p class="muted small" style="padding:16px;margin:0">Belum ada permintaan API.</p>'}
    </div>
  </section>`;

  res.send(ui.layoutAdmin(res, {
    title: 'API & Dokumentasi',
    subtitle: 'Integrasi vendor',
    body
  }));
});

/* --------------------------------------------------------------- aksi */

r.post('/integrasi/api/setelan', auth.guard('pengaturan'), (req, res) => {
  const b = req.body || {};
  const url = String(b.base_url || '').trim().replace(/\/+$/, '');
  if (url && !/^https?:\/\/[^\s]+$/i.test(url)) {
    return auth.go(res, '/admin/integrasi/api', '', 'Base URL harus diawali http:// atau https:// dan tanpa spasi.');
  }
  setSetting('api.base_url', url);
  setSetting('api.rate_limit_menit', String(Math.min(10000, Math.max(10, parseInt(b.rate_limit, 10) || 120))));
  auth.audit(req, 'simpan setelan API', 'pengaturan', null, `base ${url || '(kosong)'}`);
  auth.go(res, '/admin/integrasi/api', 'Setelan API disimpan.');
});

r.post('/integrasi/api/buat', auth.guard('pengaturan'), (req, res) => {
  const out = api.buatKlien(req.body || {});
  if (!out.ok) return auth.go(res, '/admin/integrasi/api', '', out.message);
  kunciSekali.set(String(req.user ? req.user.id : ''), out.kunci);
  auth.audit(req, 'buat kunci API', 'api_klien', out.id, (req.body || {}).nama || '');
  auth.go(res, '/admin/integrasi/api', out.message + ' Kunci ditampilkan sekali di atas — salin sekarang.');
});

r.post('/integrasi/api/:id(\\d+)/ganti', auth.guard('pengaturan'), (req, res) => {
  const out = api.gantiKunci(req.params.id);
  if (!out.ok) return auth.go(res, '/admin/integrasi/api', '', out.message);
  kunciSekali.set(String(req.user ? req.user.id : ''), out.kunci);
  auth.audit(req, 'ganti kunci API', 'api_klien', Number(req.params.id), '');
  auth.go(res, '/admin/integrasi/api', out.message);
});

r.post('/integrasi/api/:id(\\d+)/aktif', auth.guard('pengaturan'), (req, res) => {
  const aktif = String((req.body || {}).aktif) === '1';
  const out = api.setAktif(req.params.id, aktif);
  auth.audit(req, aktif ? 'aktifkan kunci API' : 'nonaktifkan kunci API', 'api_klien', Number(req.params.id), '');
  auth.go(res, '/admin/integrasi/api', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/integrasi/api/:id(\\d+)/hapus', auth.guard('pengaturan'), (req, res) => {
  const out = api.hapusKlien(req.params.id);
  auth.audit(req, 'hapus kunci API', 'api_klien', Number(req.params.id), '');
  auth.go(res, '/admin/integrasi/api', out.ok ? out.message : '', out.ok ? '' : out.message);
});

module.exports = r;

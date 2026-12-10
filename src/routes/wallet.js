'use strict';

/**
 * Wallet pelanggan & Topup saldo (menu Keuangan → Topup Wallet).
 *
 * Halaman:
 *   GET  /admin/topup            daftar permintaan topup + saldo pelanggan teratas
 *   POST /admin/topup            buat permintaan topup (opsional kirim ke gateway)
 *   POST /admin/topup/:id/lunas  tandai lunas (tambah saldo) — untuk pembayaran tunai/transfer
 *   POST /admin/topup/:id/hapus  hapus topup yang belum lunas
 *   GET  /admin/topup/cek?nomor= cek status topup (dipakai juga oleh halaman publik)
 *
 * Semua efek nyata ada di `src/lib/wallet.js`.
 */

const express = require('express');
const { db, getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const wallet = require('../lib/wallet');

const r = express.Router();

function originDari(req, res) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = req.get('host') || '';
  return host ? `${proto}://${host}${res.locals.base || ''}` : '';
}

function badgeStatus(s) {
  if (s === 'lunas') return ui.badge('Lunas', 'green');
  if (s === 'batal') return ui.badge('Dibatalkan', 'slate');
  if (s === 'gagal') return ui.badge('Gagal', 'red');
  return ui.badge('Menunggu', 'amber');
}

function halamanTopup(res, req, opts = {}) {
  const base = res.locals.base;
  const s = wallet.setelan();
  const filter = { q: String(req.query.q || '').trim(), status: req.query.status || '' };
  const rows = wallet.daftarTopup(filter);
  const totalSaldo = db.prepare('SELECT COALESCE(SUM(saldo),0) AS v FROM pelanggan').get().v;
  const totalTopup = db.prepare("SELECT COALESCE(SUM(nominal),0) AS v FROM topup_saldo WHERE status = 'lunas'").get().v;
  const menunggu = db.prepare("SELECT COUNT(*) AS c FROM topup_saldo WHERE status = 'menunggu'").get().c;
  const pelanggan = db.prepare('SELECT id, kode, nama, saldo FROM pelanggan ORDER BY nama LIMIT 500').all();

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/keuangan">← Kas & Transaksi</a>
    <span class="small muted">Topup wallet ${s.aktif ? 'aktif' : 'nonaktif'} · minimal Rp ${s.minimal.toLocaleString('id-ID')} · kelipatan Rp ${s.kelipatan.toLocaleString('id-ID')}</span>
  </div>
  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Total saldo pelanggan', ui.rp(totalSaldo), { icon: 'wallet', color: '#8b5cf6' })}
    ${ui.statCard('Topup lunas', ui.rp(totalTopup), { icon: 'download', color: '#22c55e' })}
    ${ui.statCard('Menunggu pembayaran', ui.num(menunggu), { icon: 'clock', color: '#f59e0b' })}
    ${ui.statCard('Pelanggan bersaldo', ui.num(db.prepare('SELECT COUNT(*) AS c FROM pelanggan WHERE COALESCE(saldo,0) > 0').get().c), { icon: 'users', color: '#0ea5e9' })}
  </div>

  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Daftar Topup</h2><p>Topup via payment gateway atau tunai/transfer</p></div></header>
      <div class="card-body">
        ${ui.toolbar(`<form method="get" action="${base}/admin/topup" class="row" style="gap:8px;flex-wrap:wrap">
          <input class="input search-inp" name="q" value="${ui.esc(filter.q)}" placeholder="Cari nomor topup / nama / kode pelanggan">
          <select class="input" name="status"><option value="">Semua status</option>
            ${Object.entries(wallet.STATUS).map(([k, v]) => `<option value="${k}"${filter.status === k ? ' selected' : ''}>${ui.esc(v)}</option>`).join('')}</select>
          <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
        </form>`)}
        ${ui.tabel([{ label: 'Nomor' }, { label: 'Pelanggan' }, { label: 'Nominal', cls: 'num' }, { label: 'Provider' }, { label: 'Status' }, { label: 'Dibuat' }, { label: '', cls: 'act-cell' }],
    rows.map(t => ({
      cells: [
        { html: `<span class="mono">${ui.esc(t.nomor)}</span>` },
        { html: `${ui.esc(t.pelanggan)}<span class="sub mono">${ui.esc(t.kode_pelanggan || '')}</span>` },
        { html: ui.rp(t.nominal), cls: 'num' },
        { html: t.provider ? ui.badge(t.provider, 'sky') : '<span class="muted small">manual</span>' },
        { html: badgeStatus(t.status) + (t.pg_url ? `<span class="sub"><a href="${ui.esc(t.pg_url)}" target="_blank" rel="noopener">buka invoice</a></span>` : '') + (() => {
          const m = require('../integrations/payments').parseMeta(t.pg_meta);
          return m.jenis === 'va' && m.va ? `<span class="sub mono">VA ${ui.esc(m.channel || '')} ${ui.esc(m.va)}</span>` : '';
        })() },
        { html: ui.waktu(t.created_at) },
        {
          html: `<div class="acts">
            ${t.status === 'menunggu' ? `${ui.tombolLunas({
      id: t.id, nomor: t.nomor, sisa: t.nominal, pelanggan: `Topup saldo ${ui.rp(t.nominal)}`,
      action: '/admin/topup/:id/lunas', title: 'Tandai lunas (tambah saldo)'
    })}
            <form method="post" action="${base}/admin/topup/${t.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" type="submit" title="Hapus" data-confirm="Hapus permintaan topup ${ui.esc(t.nomor)}?">${ui.icon('trash', 15)}</button></form>` : ''}
          </div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada permintaan topup.' })}
      </div></section>

    <section class="card"><header class="card-head"><div><h2>Buat Topup</h2></div></header><div class="card-body">
      <form method="post" action="${base}/admin/topup">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Pelanggan', ui.select('pelanggan_id', pelanggan.map(p => [p.id, `${p.nama} · ${p.kode} (saldo ${ui.rp(p.saldo || 0)})`]), '', { placeholder: 'Pilih pelanggan', required: true }))}
          ${ui.fld('Nominal (Rp)', ui.input('nominal', String(s.kelipatan), { type: 'number', min: s.minimal, step: s.kelipatan, required: true }),
    `Minimal Rp ${s.minimal.toLocaleString('id-ID')}, kelipatan Rp ${s.kelipatan.toLocaleString('id-ID')}.`)}
          ${ui.fld('Catatan', ui.input('catatan', '', { placeholder: 'opsional' }))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:12px">${ui.icon('plus', 16)} Buat permintaan topup</button>
      </form>
      <hr style="border:0;border-top:1px solid var(--line);margin:16px 0">
      <h4 class="small muted" style="text-transform:uppercase;margin-bottom:8px">Pengaturan Wallet</h4>
      <form method="post" action="${base}/admin/topup/pengaturan">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Topup wallet', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], s.aktif ? '1' : '0'))}
          ${ui.fld('Nominal minimal', ui.input('minimal', s.minimal, { type: 'number', min: 1000, step: 1000 }))}
          ${ui.fld('Kelipatan', ui.input('kelipatan', s.kelipatan, { type: 'number', min: 1, step: 1000 }))}
        </div>
        <button class="btn btn-ghost btn-block" style="margin-top:10px">${ui.icon('check', 15)} Simpan pengaturan</button>
      </form>
      <p class="small muted" style="margin-top:10px">Payment gateway dipakai bila tipenya mencakup
        <strong>Topup Wallet</strong> (Integrasi → Payment Gateway). Tanpa gateway aktif, topup tetap bisa
        dibuat dan ditandai lunas manual.</p>
    </div></section>
  </div>`;
  return ui.layoutAdmin(res, {
    title: 'Topup Wallet', subtitle: 'Saldo pelanggan & topup',
    body: body + ui.modalLunas(res, { judul: 'Pembayaran Topup Wallet' }),
    script: `<script src="${res.locals.base}/assets/js/lunas.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* ----------------------------------------------------------------- routes */

r.get('/topup', auth.guard('keuangan'), (req, res) => {
  res.send(halamanTopup(res, req));
});

r.get('/topup/cek', auth.guard('keuangan'), (req, res) => {
  const t = wallet.ambilNomor(req.query.nomor);
  if (!t) return res.status(404).json({ ok: false, message: 'Topup tidak ditemukan.' });
  res.json({ ok: true, topup: t, saldo: wallet.saldo(t.pelanggan_id) });
});

r.post('/topup', auth.guard('keuangan'), async (req, res) => {
  const out = await wallet.buatTopup({
    pelanggan_id: req.body.pelanggan_id, nominal: req.body.nominal,
    catatan: req.body.catatan, origin: originDari(req, res)
  });
  if (!out.ok) return auth.go(res, '/admin/topup', '', out.message);
  auth.audit(req, 'buat topup wallet', 'topup_saldo', out.id, `${out.nomor} Rp ${out.nominal}`);
  if (out.url) return res.redirect(out.url);
  auth.go(res, '/admin/topup', out.message);
});

r.post('/topup/:id(\\d+)/lunas', auth.guard('keuangan'), (req, res) => {
  /* Metode pembayaran + bukti + keterangan dari modal “Tandai Lunas”. */
  const b = req.body || {};
  /* PENTING: `tandaiLunas()` menganggap argumen STRING sebagai nomor topup, jadi
     id numerik harus dikirim sebagai Number (dulu string → “Topup tidak ditemukan”). */
  const out = wallet.tandaiLunas(Number(req.params.id), {
    provider: 'manual', metode_kode: b.metode_kode, bukti: b.bukti, bukti_nama: b.bukti_nama, catatan: b.catatan
  });
  if (!out.ok) return auth.go(res, '/admin/topup', '', out.message);
  auth.audit(req, 'topup lunas', 'topup_saldo', Number(req.params.id), out.message);
  auth.go(res, '/admin/topup', out.message);
});

r.post('/topup/:id(\\d+)/hapus', auth.guard('keuangan'), (req, res) => {
  const out = wallet.hapus(req.params.id);
  if (!out.ok) return auth.go(res, '/admin/topup', '', out.message);
  auth.audit(req, 'hapus topup', 'topup_saldo', Number(req.params.id), out.message);
  auth.go(res, '/admin/topup', out.message);
});

r.post('/topup/pengaturan', auth.guard('keuangan'), (req, res) => {
  setSetting('wallet.aktif', req.body.aktif === '0' ? '0' : '1');
  setSetting('wallet.minimal', String(Math.max(1000, util.toInt(req.body.minimal, 10000))));
  setSetting('wallet.kelipatan', String(Math.max(1, util.toInt(req.body.kelipatan, 10000))));
  auth.audit(req, 'ubah pengaturan wallet', 'settings', null, 'wallet');
  auth.go(res, '/admin/topup', 'Pengaturan wallet disimpan.');
});

module.exports = { r, halamanTopup };

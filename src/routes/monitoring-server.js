'use strict';

/**
 * Menu Jaringan → **Monitoring Server**.
 *
 * Memeriksa setiap router Mikrotik apakah benar-benar terhubung. Bila tidak,
 * WhatsApp dikirim ke grup tujuan `monitoring-server` memakai template
 * `grup_monitoring_server`. Halaman ini menampilkan status nyata tiap router,
 * hasil pemeriksaan terakhir, dan tombol periksa sekarang.
 */

const express = require('express');
const { getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const monitoring = require('../lib/monitoring');
const notif = require('../lib/notif');

const r = express.Router();

function badgeRouter(status) {
  if (status === 'online') return ui.badge('Terhubung', 'green');
  if (status === 'offline') return ui.badge('Tidak terhubung', 'red');
  return ui.badge('Belum dicek', 'slate');
}

function halamanMonitoring(res, opts = {}) {
  const base = res.locals.base;
  const ring = monitoring.ringkas();
  const s = ring.setelan;
  // Grup tujuan monitoring-server + template yang dipakai.
  const grup = require('../db').db.prepare(`SELECT * FROM wa_grup WHERE TRIM(id_grup) <> ''
    AND (tujuan IN ('monitoring-server','semua') OR LOWER(nama) LIKE '%monitor%' OR LOWER(nama) LIKE '%server%')
    ORDER BY (tujuan = 'monitoring-server') DESC, id`).all();
  const kodeTpl = notif.tplUntuk('monitoring_server_grup', 'grup_monitoring_server');
  const tpl = notif.template(kodeTpl);

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  ${opts.hasil ? `<div class="alert ${opts.hasil.error ? 'err' : 'info'}">${ui.icon('info', 17)}
    <span>${ui.esc(opts.hasil.pesan || '')}</span></div>` : ''}
  <div class="row between" style="margin-bottom:14px;flex-wrap:wrap;gap:8px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/mikrotik">← Daftar Router</a>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      ${ui.tombolSinkron(res, 'jaringan', { kembali: '/admin/monitoring-server', kecil: true })}
      <span class="small muted">Pemeriksaan terakhir: ${ring.terakhir_at ? ui.waktu(ring.terakhir_at) : 'belum pernah'}${ring.terakhir_pesan ? ` · ${ui.esc(ring.terakhir_pesan)}` : ''}</span>
    </div>
  </div>

  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Router dipantau', ui.num(ring.total), { icon: 'router', color: '#0ea5e9' })}
    ${ui.statCard('Terhubung', ui.num(ring.online), { icon: 'signal', color: '#22c55e' })}
    ${ui.statCard('Tidak terhubung', ui.num(ring.offline), { icon: 'power', color: '#ef4444' })}
    ${ui.statCard('Belum dicek', ui.num(ring.belum), { icon: 'clock', color: '#94a3b8' })}
  </div>

  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Status Router</h2><p>Hasil panggilan nyata ke perangkat</p></div>
      <form method="post" action="${base}/admin/monitoring-server/periksa" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-teal btn-sm">${ui.icon('refresh', 15)} Periksa sekarang</button>
      </form></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Router' }, { label: 'Host' }, { label: 'Status' }, { label: 'Latency' }, { label: 'Pesan terakhir' }, { label: 'WA terakhir' }, { label: '', cls: 'act-cell' }],
    ring.router.map(x => ({
      cells: [
        { html: `<strong>${ui.esc(x.nama)}</strong><span class="sub">${ui.esc(x.mode || 'api')}${Number(x.aktif) ? '' : ' · nonaktif'}</span>` },
        { html: `<span class="mono small">${ui.esc(x.host)}:${ui.esc(x.port)}</span>` },
        { html: badgeRouter(x.status) },
        { html: x.latency_ms ? `${ui.num(x.latency_ms)} ms` : '-' },
        { html: `<span class="small">${ui.esc(String(x.terakhir_pesan || '-').slice(0, 70))}</span>` },
        { html: x.terakhir_wa_at ? `<span class="small muted">${ui.waktu(x.terakhir_wa_at)}</span>` : '<span class="muted small">-</span>' },
        { html: `<a class="act" href="${base}/admin/mikrotik/${x.id}" title="Detail router">${ui.icon('eye', 15)}</a>`, cls: 'act-cell' }
      ]
    })), { empty: 'Belum ada router. Tambahkan di menu Mikrotik.' })}
      </div></section>

    <section class="card"><header class="card-head"><div><h2>Pengaturan Monitoring</h2></div></header><div class="card-body">
      <form method="post" action="${base}/admin/monitoring-server">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Monitoring server', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], s.aktif ? '1' : '0'),
    'Sakelar induk pemeriksaan router otomatis.')}
          ${ui.fld('Interval pemeriksaan (menit)', ui.input('interval_menit', s.intervalMenit, { type: 'number', min: 1, max: 1440 }))}
          ${ui.fld('Kirim ulang peringatan (menit)', ui.input('ulang_menit', s.ulangMenit, { type: 'number', min: 5, max: 1440 }),
    'Router yang tetap offline dikirimi peringatan lagi setelah jeda ini.')}
          ${ui.fld('Otomatis kirim WhatsApp', ui.select('otomatis', [['1', 'Aktif'], ['0', 'Nonaktif']],
      getSetting('wa.otomatis.monitoring_server_grup', '1') === '1' ? '1' : '0'),
    'Pesan dikirim ke grup tujuan “Monitoring Server” memakai template di bawah.')}
          ${ui.fld('Kirim saat router TIDAK terhubung', ui.select('wa_offline', [['1', 'Aktif'], ['0', 'Nonaktif']],
      getSetting('monitoring.wa_offline', '1') === '1' ? '1' : '0'),
    'Template: <span class="mono">router_offline_grup</span> (bisa diedit di Template Pesan).')}
          ${ui.fld('Kirim saat router KEMBALI terhubung', ui.select('wa_online', [['1', 'Aktif'], ['0', 'Nonaktif']],
      getSetting('monitoring.wa_online', '1') === '1' ? '1' : '0'),
    'Template: <span class="mono">router_online_grup</span> (bisa diedit di Template Pesan).')}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:12px">${ui.icon('check', 16)} Simpan pengaturan</button>
      </form>
      <hr style="border:0;border-top:1px solid var(--line);margin:16px 0">
      <h4 class="small muted" style="text-transform:uppercase;margin-bottom:8px">Grup &amp; template</h4>
      <div class="kv"><span class="k">Template offline</span><span class="v mono">${ui.esc(kodeTpl)} ${tpl ? (Number(tpl.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'amber')) : ui.badge('tidak ada', 'red')}</span></div>
      ${(() => {
    const kodeOn = notif.tplUntuk('monitoring_server_online', 'router_online_grup');
    const tplOn = notif.template(kodeOn);
    return `<div class="kv"><span class="k">Template online</span><span class="v mono">${ui.esc(kodeOn)} ${tplOn ? (Number(tplOn.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'amber')) : ui.badge('tidak ada', 'red')}</span></div>`;
  })()}
      <div class="kv"><span class="k">Grup tujuan</span><span class="v">${grup.length
      ? grup.map(g => `<strong>${ui.esc(g.nama)}</strong>${Number(g.status) ? '' : ' (nonaktif)'}`).join(', ')
      : `<span style="color:var(--danger)">belum ada grup</span>`}</span></div>
      <div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap">
        <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp/template?tpl=${encodeURIComponent(kodeTpl)}">${ui.icon('chat', 14)} Edit template</a>
        <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp/template#tujuan">${ui.icon('settings', 14)} Atur tujuan</a>
      </div>
      <p class="small muted" style="margin-top:10px">Grup diisi pada Template Pesan → ID Grup WhatsApp, dengan
        <strong>Tujuan = Monitoring Server</strong>. Tanpa grup, peringatan tidak terkirim (statusnya jujur “gagal”).</p>
    </div></section>
  </div>`;
  return ui.layoutAdmin(res, {
    title: 'Monitoring Server',
    subtitle: 'Status router & peringatan WhatsApp',
    body,
    script: `<script src="${base}/assets/js/sinkron.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* ----------------------------------------------------------------- routes */

r.get('/monitoring-server', auth.guard('jaringan'), (req, res) => {
  res.send(halamanMonitoring(res, {}));
});

/** Jalankan pemeriksaan router sekarang (dipakai URL kanonik & alias). */
async function periksaMonitoring(req, res) {
  let hasil;
  try {
    hasil = await monitoring.periksa({ paksa: true, oleh: req.user ? req.user.nama : 'admin' });
  } catch (err) {
    hasil = { ok: false, message: 'Pemeriksaan gagal: ' + err.message, error: true };
  }
  auth.audit(req, 'periksa monitoring server', 'mikrotik', null, String(hasil.message || '').slice(0, 200));
  auth.go(res, '/admin/monitoring-server', hasil.ok ? hasil.message : '', hasil.ok ? '' : hasil.message);
}
r.post('/monitoring-server/periksa', auth.guard('jaringan'), periksaMonitoring);

/** Simpan pengaturan monitoring (dipakai URL kanonik & alias). */
function simpanPengaturanMonitoring(req, res) {
  const b = req.body || {};
  setSetting('monitoring.aktif', b.aktif === '0' ? '0' : '1');
  setSetting('monitoring.interval_menit', String(Math.min(1440, Math.max(1, util.toInt(b.interval_menit, 10)))));
  setSetting('monitoring.status_ulang_menit', String(Math.min(1440, Math.max(5, util.toInt(b.ulang_menit, 60)))));
  if (b.otomatis !== undefined) setSetting('wa.otomatis.monitoring_server_grup', b.otomatis === '0' ? '0' : '1');
  if (b.wa_offline !== undefined) setSetting('monitoring.wa_offline', b.wa_offline === '0' ? '0' : '1');
  if (b.wa_online !== undefined) setSetting('monitoring.wa_online', b.wa_online === '0' ? '0' : '1');
  auth.audit(req, 'ubah pengaturan monitoring', 'settings', null, 'monitoring');
  auth.go(res, '/admin/monitoring-server', 'Pengaturan monitoring server disimpan.');
}
r.post('/monitoring-server', auth.guard('jaringan'), simpanPengaturanMonitoring);

/* ---------------------------------------------------------------- alias
 * URL lama `/admin/monitoring/periksa` & `/admin/monitoring` (dipakai tombol
 * halaman versi sebelumnya, bookmark, dan tautan luar) DIJAWAB di sini alih-alih
 * 404 “Halaman tidak ditemukan”. Keduanya memakai handler yang sama persis,
 * jadi perilakunya identik dengan URL kanonik `/admin/monitoring-server`.
 */
r.get('/monitoring', auth.guard('jaringan'), (req, res) => {
  const base = res.locals.base || '';
  res.redirect(`${base}/admin/monitoring-server`);
});
r.post('/monitoring/periksa', auth.guard('jaringan'), periksaMonitoring);
r.post('/monitoring', auth.guard('jaringan'), simpanPengaturanMonitoring);

/**
 * Alias tombol **Sinkronkan** untuk halaman ini (`/admin/monitoring/sinkron`
 * dan `/admin/monitoring-server/sinkron`). Menjalankan sinkronisasi lingkup
 * `jaringan` — logika yang sama dengan `POST /admin/sinkronkan` — lalu
 * mengalihkan kembali ke halaman Monitoring dengan ringkasan hasil nyata.
 * Tanpa alias ini, tombol versi lama dijawab 404 “Halaman tidak ditemukan”.
 */
async function sinkronMonitoring(req, res) {
  let hasil;
  try {
    hasil = await require('../lib/sinkron').jalankan('jaringan', { oleh: req.user ? req.user.nama : 'sistem' });
  } catch (err) {
    hasil = { ok: false, message: `Sinkronisasi gagal: ${err.message}`, langkah: [] };
  }
  const detail = (hasil.langkah || [])
    .map(h => `${h.status === 'ok' ? '✓' : h.status === 'lewati' ? '–' : '✕'} ${h.nama}: ${h.pesan}`)
    .join(' | ');
  const pesan = (detail ? `${String(hasil.message).split('. ')[0]}. ${detail}` : hasil.message).slice(0, 900);
  auth.audit(req, 'sinkronkan monitoring server', 'sinkron', 'jaringan', pesan.slice(0, 200));
  if (String(req.headers['x-requested-with'] || '').toLowerCase() === 'fetch'
    || String(req.headers.accept || '').includes('application/json')) {
    return res.status(hasil.ok ? 200 : 207).json({
      ok: !!hasil.ok, message: pesan, lingkup: 'jaringan', langkah: hasil.langkah || []
    });
  }
  return hasil.ok
    ? auth.go(res, '/admin/monitoring-server', pesan)
    : auth.go(res, '/admin/monitoring-server', '', pesan);
}
r.post('/monitoring/sinkron', auth.guard('jaringan'), sinkronMonitoring);
r.post('/monitoring-server/sinkron', auth.guard('jaringan'), sinkronMonitoring);

module.exports = { r, halamanMonitoring, periksaMonitoring, simpanPengaturanMonitoring, sinkronMonitoring };

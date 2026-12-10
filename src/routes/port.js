'use strict';

/**
 * Menu **Port** & fungsi **Pindah Port** (satu handler untuk semua perangkat).
 *
 *   GET  /admin/port/:tipe/:id            → halaman penuh (fallback tanpa JS)
 *   GET  /admin/port/:tipe/:id?frag=1     → fragmen HTML untuk dialog (dipakai JS)
 *   POST /admin/port/pindah               → pindahkan isi port ke port kosong
 *
 * `tipe` = `odp` | `odc` | `fider` | `olt` (lihat src/lib/port.js).
 *
 * Respons POST:
 *   • permintaan AJAX (header `X-Requested-With: fetch` / `Accept: application/json`)
 *     → `{ok, message, html}` dengan `html` = fragmen tabel terbaru, supaya dialog
 *     langsung menampilkan keadaan setelah pindah port tanpa memuat ulang halaman;
 *   • form biasa → redirect ke halaman asal dengan flash sukses/gagal.
 */

const express = require('express');
const { db } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const port = require('../lib/port');

const r = express.Router();

const JENIS = {
  odp: { tabel: 'odp', judul: 'Port ODP' },
  odc: { tabel: 'odc', judul: 'Port ODC' },
  fider: { tabel: 'fider', judul: 'Port Fider' },
  olt: { tabel: 'olt', judul: 'Port ONU (OLT)' }
};

function jsonKeinginan(req) {
  return String(req.headers['x-requested-with'] || '').toLowerCase() === 'fetch'
    || String(req.headers.accept || '').includes('application/json');
}

/** Halaman/kembali yang wajar untuk tiap tipe perangkat. */
function halamanAsal(tipe, id) {
  if (tipe === 'odp') return `/admin/odp/${id}`;
  if (tipe === 'odc') return `/admin/odc/${id}`;
  if (tipe === 'fider') return `/admin/fider/${id}`;
  return `/admin/olt/${id}`;
}

r.get('/port/:tipe/:id(\\d+)', auth.guard('jaringan'), (req, res) => {
  const tipe = String(req.params.tipe || '').toLowerCase();
  const id = Number(req.params.id);
  if (!JENIS[tipe]) return auth.go(res, '/admin/odp', '', `Jenis port "${tipe}" tidak dikenal.`);

  /* Fragmen: dipakai dialog di halaman daftar (public/js/port-map.js). */
  if (String(req.query.frag || '') === '1') {
    res.type('html');
    return res.send(port.tabel(res, tipe, id));
  }

  const p = port.peta(tipe, id);
  if (!p.ok) return auth.go(res, '/admin/odp', '', p.message);
  const body = `${ui.flashHtml(res.locals.flash)}
    <div class="row between" style="margin-bottom:14px">
      <div><h2 style="font-size:19px">${ui.esc(JENIS[tipe].judul)} — ${ui.esc(p.kode ? `${p.kode} · ${p.nama}` : p.nama)}</h2>
        <p class="muted small">${ui.esc(p.sub || '')}</p></div>
      <div class="row" style="gap:6px">
        <a class="btn btn-ghost btn-sm" href="${res.locals.base}${halamanAsal(tipe, id)}">${ui.icon('eye', 14)} Detail perangkat</a>
        <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/odp">← ODC &amp; ODP</a>
      </div>
    </div>
    ${port.kartuPort(res, tipe, id)}`;
  res.send(ui.layoutAdmin(res, {
    title: JENIS[tipe].judul, subtitle: p.kode || p.nama, body,
    script: `<script src="${res.locals.base}/assets/js/port-map.js?v=${res.locals.assetVersion}"></script>`
  }));
});

r.post('/port/pindah', auth.guard('jaringan'), (req, res) => {
  const b = req.body || {};
  const tipe = String(b.tipe || '').toLowerCase();
  const perangkatId = Number(b.perangkat_id) || 0;
  const pemilikId = Number(b.pemilik_id) || 0;
  const ke = b.ke;
  const ajax = jsonKeinginan(req);

  if (!JENIS[tipe]) {
    if (ajax) return res.status(400).json({ ok: false, message: `Jenis port "${b.tipe}" tidak dikenal.` });
    return auth.go(res, '/admin/odp', '', `Jenis port "${b.tipe}" tidak dikenal.`);
  }

  const hasil = port.pindah(tipe, perangkatId, pemilikId, ke);
  if (hasil.ok && !hasil.tetap) {
    auth.audit(req, 'pindah port', JENIS[tipe].tabel, perangkatId,
      `${port.LABEL[tipe]} · ${hasil.message}`);
  }

  if (ajax) {
    return res.status(hasil.ok ? 200 : 400).json({
      ok: !!hasil.ok, message: hasil.message || '',
      html: port.tabel(res, tipe, perangkatId), tipe, perangkat_id: perangkatId
    });
  }
  const asal = halamanAsal(tipe, perangkatId);
  return hasil.ok ? auth.go(res, asal, hasil.message) : auth.go(res, asal, '', hasil.message);
});

/** Ringkasan port satu perangkat dalam JSON (dipakai integrasi/uji). */
r.get('/api/port/:tipe/:id(\\d+)', auth.guard('jaringan'), (req, res) => {
  const p = port.peta(req.params.tipe, req.params.id);
  res.status(p.ok ? 200 : 404).json(p);
});

module.exports = { r };

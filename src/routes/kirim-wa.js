'use strict';

/**
 * Rute **kirim WhatsApp dari dashboard** (satu jalur untuk semua menu).
 *
 *   GET  /admin/api/kirim-wa/preview?entitas=&id=&template=  → JSON isi pesan
 *   POST /admin/kirim-wa                                     → kirim & redirect
 *
 * Halaman memakai `ui.modalKirimWa(res)` + `public/js/kirim-wa.js`.
 */

const express = require('express');
const auth = require('../auth');
const kirimWa = require('../lib/kirim-wa');

const r = express.Router();

/** Pratinjau isi pesan (template dirender dengan data nyata). */
r.get('/api/kirim-wa/preview', auth.guard('dashboard'), (req, res) => {
  const out = kirimWa.pratinjau(req.query.entitas, req.query.id, req.query.template);
  res.status(out.ok ? 200 : 400).json(out);
});

/** Daftar template & tujuan aktif (dipakai modal yang dimuat dinamis). */
r.get('/api/kirim-wa/opsi', auth.guard('dashboard'), (req, res) => {
  const data = kirimWa.ambil(req.query.entitas, req.query.id);
  if (!data.ok) return res.status(400).json(data);
  res.json({
    ok: true, label: data.label, nomor: data.nomor || '',
    templates: kirimWa.templateAktif(), tujuan: kirimWa.tujuanAktif()
  });
});

r.post('/kirim-wa', auth.guard('dashboard'), async (req, res) => {
  const b = req.body || {};
  const out = await kirimWa.kirim({
    entitas: b.entitas, id: b.id, template: b.template, tujuan: b.tujuan,
    ke_pelanggan: b.ke_pelanggan, nomor: b.nomor
  });
  const kembali = String(b.kembali || out.kembali || '/admin');
  const aman = kembali.startsWith('/') && !kembali.startsWith('//') ? kembali : '/admin';
  if (out.ok) {
    auth.audit(req, 'kirim WA dashboard', String(b.entitas || ''), Number(b.id) || null,
      `${out.label || ''} · template ${b.template} · ${String(out.ringkas || '').slice(0, 200)}`);
    return auth.go(res, aman, out.message);
  }
  auth.audit(req, 'gagal kirim WA dashboard', String(b.entitas || ''), Number(b.id) || null,
    String(out.message || '').slice(0, 200));
  return auth.go(res, aman, '', out.message || 'Gagal mengirim pesan WhatsApp.');
});

module.exports = { r };

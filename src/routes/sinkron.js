'use strict';

/**
 * Rute tombol **Sinkronkan** (satu untuk semua dashboard).
 *
 *   POST /admin/sinkronkan   body: { _csrf, lingkup, kembali }
 *
 * `lingkup` menentukan langkah yang dijalankan (lihat `src/lib/sinkron.js`).
 * `kembali` = path dashboard asal; hanya path internal yang diterima
 * (diawali “/”, bukan “//”) supaya tidak bisa dipakai mengalihkan ke situs lain.
 *
 * Respons:
 *   • AJAX (`X-Requested-With: fetch` / `Accept: application/json`)
 *     → `{ok, message, langkah, waktu}` agar tombol bisa menampilkan hasil tanpa
 *     memuat ulang halaman;
 *   • form biasa → redirect ke `kembali` dengan flash `ok`/`err` berisi ringkasan
 *     hasil nyata per langkah.
 */

const express = require('express');
const auth = require('../auth');
const sinkron = require('../lib/sinkron');

const r = express.Router();

function jsonKeinginan(req) {
  return String(req.headers['x-requested-with'] || '').toLowerCase() === 'fetch'
    || String(req.headers.accept || '').includes('application/json');
}

function kembaliAman(path) {
  const p = String(path || '').trim();
  if (!p.startsWith('/') || p.startsWith('//')) return '/admin';
  return p;
}

r.post('/sinkronkan', auth.guard('dashboard'), async (req, res) => {
  const b = req.body || {};
  const lingkup = String(b.lingkup || 'dashboard');
  const kembali = kembaliAman(b.kembali);
  const def = sinkron.LINGKUP[lingkup];

  if (!def) {
    const pesan = `Lingkup sinkronisasi "${lingkup}" tidak dikenal.`;
    if (jsonKeinginan(req)) return res.status(400).json({ ok: false, message: pesan, langkah: [] });
    return auth.go(res, kembali, '', pesan);
  }
  if (!auth.can(req.user, def.izin)) {
    const pesan = `Anda tidak punya izin menyinkronkan ${def.label} (butuh izin ${def.izin}).`;
    if (jsonKeinginan(req)) return res.status(403).json({ ok: false, message: pesan, langkah: [] });
    return auth.go(res, kembali, '', pesan);
  }

  let hasil;
  try {
    hasil = await sinkron.jalankan(lingkup, { oleh: req.user ? req.user.nama : 'sistem' });
  } catch (err) {
    hasil = { ok: false, message: `Sinkronisasi gagal: ${err.message}`, langkah: [] };
  }

  const detail = (hasil.langkah || [])
    .map(h => `${h.status === 'ok' ? '✓' : h.status === 'lewati' ? '–' : '✕'} ${h.nama}: ${h.pesan}`)
    .join(' | ');
  const pesan = (detail ? `${hasil.message.split('. ')[0]}. ${detail}` : hasil.message).slice(0, 900);

  auth.audit(req, 'sinkronkan dashboard', 'sinkron', lingkup,
    `lingkup ${lingkup} · ${(hasil.langkah || []).map(h => `${h.nama}=${h.status}`).join(', ')}`);

  if (jsonKeinginan(req)) {
    return res.status(hasil.ok ? 200 : 207).json({
      ok: !!hasil.ok, message: pesan, waktu: hasil.waktu, lingkup, langkah: hasil.langkah || []
    });
  }
  return hasil.ok ? auth.go(res, kembali, pesan) : auth.go(res, kembali, '', pesan);
});

/** Ringkasan JSON langkah untuk satu lingkup (dipakai uji/integrasi). */
r.get('/sinkronkan/:lingkup?', auth.guard('dashboard'), (req, res) => {
  const lingkup = String(req.params.lingkup || 'dashboard');
  if (!sinkron.lingkupValid(lingkup)) {
    return res.status(400).json({ ok: false, message: `Lingkup "${lingkup}" tidak dikenal.`, lingkup: sinkron.lingkupUntuk(auth.can.bind(null, req.user)) });
  }
  const def = sinkron.LINGKUP[lingkup];
  if (!auth.can(req.user, def.izin)) {
    return res.status(403).json({ ok: false, message: `Butuh izin ${def.izin}.` });
  }
  res.json({
    ok: true, lingkup, label: def.label, langkah: def.langkah,
    terakhir: sinkron.terakhir(lingkup), batas_koneksi: sinkron.batasKoneksi()
  });
});

module.exports = { r };

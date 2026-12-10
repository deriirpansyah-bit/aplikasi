'use strict';

/**
 * Data isolir seluruh pelanggan (`/admin/isolir`).
 *
 * Sumbernya tabel `isolir_riwayat` (lihat `src/lib/isolir-riwayat.js`), jadi
 * kartu “Layanan Isolir” di dashboard dan angka “Jumlah isolir” per pelanggan
 * selalu mengarah ke data yang sama: satu baris = satu kejadian isolir/buka
 * isolir yang benar-benar terjadi (otomatis, manual, atau lewat ubah status).
 */

const express = require('express');
const { db } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');

const r = express.Router();

/** Filter bersama untuk daftar & ringkasan (alias: ir = isolir_riwayat, p = pelanggan). */
function filterQuery(req) {
  const q = String(req.query.q || '').trim();
  const jenis = ['isolir', 'buka'].includes(String(req.query.jenis || '')) ? String(req.query.jenis) : '';
  const periode = /^\d{4}-\d{2}$/.test(String(req.query.periode || '')) ? String(req.query.periode) : '';
  const area = String(req.query.area || '').trim();
  const where = ['1=1'];
  const params = [];
  if (q) {
    where.push('(p.nama LIKE ? OR p.kode LIKE ? OR ir.layanan_kode LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (jenis) { where.push('ir.jenis = ?'); params.push(jenis); }
  if (periode) { where.push('substr(ir.tanggal,1,7) = ?'); params.push(periode); }
  if (area) { where.push('p.area_id = ?'); params.push(area); }
  return { q, jenis, periode, area, sql: where.join(' AND '), params };
}

/** Selisih hari antara dua tanggal ISO (YYYY-MM-DD). */
function selisihHari(a, b) {
  const d1 = new Date(String(a) + 'T00:00:00');
  const d2 = new Date(String(b) + 'T00:00:00');
  if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return null;
  return Math.max(0, Math.round((d2 - d1) / 86400000));
}

r.get('/isolir', auth.guard('billing'), (req, res) => {
  const f = filterQuery(req);
  const { page, size, offset } = util.pageInfo(req.query, 50);

  /* `dari(extra)` menyusun klausa FROM + WHERE filter; `extra` ditambahkan ke WHERE. */
  const dari = (extra = '') => `FROM isolir_riwayat ir
    LEFT JOIN pelanggan p ON p.id = ir.pelanggan_id
    LEFT JOIN layanan l ON l.id = ir.layanan_id
    LEFT JOIN area a ON a.id = p.area_id
    LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE ${f.sql}${extra}`;

  const total = db.prepare(`SELECT COUNT(*) AS c ${dari()}`).get(...f.params).c;
  const rows = db.prepare(`SELECT ir.*, p.nama AS pelanggan, p.kode AS kode_pelanggan, a.nama AS area_nama,
      l.status AS layanan_status, pk.nama AS paket
    ${dari()} ORDER BY ir.tanggal DESC, ir.id DESC LIMIT ? OFFSET ?`).all(...f.params, size, offset);

  /* Ringkasan dari SELURUH data yang cocok filter (bukan hanya halaman ini). */
  const ringkas = db.prepare(`SELECT
      SUM(CASE WHEN ir.jenis='isolir' THEN 1 ELSE 0 END) AS kejadian,
      SUM(CASE WHEN ir.jenis='buka' THEN 1 ELSE 0 END) AS buka,
      COUNT(DISTINCT CASE WHEN ir.jenis='isolir' THEN ir.pelanggan_id END) AS pelanggan,
      COALESCE(SUM(CASE WHEN ir.jenis='isolir' THEN ir.tunggakan ELSE 0 END),0) AS tunggakan
    ${dari()}`).get(...f.params);
  const sedangIsolir = db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE status = 'isolir'").get().c;

  /* Durasi isolir = isolir → buka isolir berikutnya pada layanan yang sama. */
  const durasi = db.prepare(`SELECT COALESCE(SUM(x.hari),0) AS hari FROM (
      SELECT CAST(julianday((
        SELECT MIN(b.tanggal) FROM isolir_riwayat b
        WHERE b.jenis = 'buka' AND b.layanan_id = ir.layanan_id AND b.tanggal >= ir.tanggal
      )) - julianday(ir.tanggal) AS INTEGER) AS hari
      ${dari(" AND ir.jenis = 'isolir' AND EXISTS (SELECT 1 FROM isolir_riwayat b2 WHERE b2.jenis = 'buka' AND b2.layanan_id = ir.layanan_id AND b2.tanggal >= ir.tanggal)")}
    ) x WHERE x.hari IS NOT NULL`).get(...f.params).hari || 0;

  /* Pasangan buka isolir untuk baris yang tampil (satu query, bukan per baris). */
  const idBaris = rows.filter(x => x.jenis === 'isolir').map(x => x.id);
  const pasangan = new Map();
  if (idBaris.length) {
    const info = db.prepare(`SELECT ir.id, ir.tanggal, ir.layanan_id,
        (SELECT MIN(b.tanggal) FROM isolir_riwayat b
          WHERE b.jenis = 'buka' AND b.layanan_id = ir.layanan_id AND b.tanggal >= ir.tanggal) AS buka
      FROM isolir_riwayat ir WHERE ir.id IN (${idBaris.map(() => '?').join(',')})`).all(...idBaris);
    for (const x of info) pasangan.set(x.id, x.buka ? selisihHari(x.tanggal, x.buka) : null);
  }

  const periodeOpts = db.prepare("SELECT DISTINCT substr(tanggal,1,7) AS p FROM isolir_riwayat ORDER BY p DESC LIMIT 24").all().map(x => x.p);
  const areaOpts = db.prepare('SELECT id, nama, kode_area FROM area ORDER BY nama').all();
  const base = res.locals.base;

  if (req.query.export === '1') {
    const semua = db.prepare(`SELECT ir.*, p.nama AS pelanggan, p.kode AS kode_pelanggan ${dari()}
      ORDER BY ir.tanggal DESC, ir.id DESC`).all(...f.params);
    return util.csv(res, 'data-isolir.csv',
      ['Tanggal', 'Pelanggan', 'Kode', 'Layanan', 'Kejadian', 'Alasan', 'Profil', 'Tunggakan', 'Hasil router', 'Oleh'],
      semua.map(x => [x.tanggal, x.pelanggan || '', x.kode_pelanggan || '', x.layanan_kode || '', x.jenis,
        x.alasan || '', x.profil || '', x.tunggakan, x.hasil_router || '', x.user_nama || '']));
  }

  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(f.q)}" placeholder="Cari pelanggan / kode layanan…">
      <select class="input" name="jenis"><option value="">Semua kejadian</option>
        <option value="isolir"${f.jenis === 'isolir' ? ' selected' : ''}>Isolir</option>
        <option value="buka"${f.jenis === 'buka' ? ' selected' : ''}>Buka isolir</option></select>
      <select class="input" name="periode"><option value="">Semua periode</option>
        ${periodeOpts.map(p => `<option value="${p}"${f.periode === p ? ' selected' : ''}>${ui.periodeLabel(p)}</option>`).join('')}</select>
      <select class="input" name="area"><option value="">Semua area</option>
        ${areaOpts.map(a => `<option value="${a.id}"${String(f.area) === String(a.id) ? ' selected' : ''}>${ui.esc(a.nama)}</option>`).join('')}</select>
      <button class="btn btn-ghost" type="submit">${ui.icon('filter', 15)} Filter</button>
      <a class="btn btn-ghost" href="${base}/admin/isolir">Reset</a>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${base}/admin/isolir?export=1&q=${encodeURIComponent(f.q)}&jenis=${encodeURIComponent(f.jenis)}&periode=${encodeURIComponent(f.periode)}&area=${encodeURIComponent(f.area)}">${ui.icon('download', 15)} Export CSV</a>
      <a class="btn btn-ghost" href="${base}/admin/billing/isolir">${ui.icon('power', 15)} Isolir Otomatis</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Kejadian isolir', ui.num(ringkas.kejadian || 0), { icon: 'power', color: '#f59e0b', foot: `${ui.num(ringkas.pelanggan || 0)} pelanggan pernah diisolir` })}
    ${ui.statCard('Layanan sedang isolir', ui.num(sedangIsolir), { icon: 'wifi', color: '#ef4444', foot: 'status layanan saat ini' })}
    ${ui.statCard('Buka isolir', ui.num(ringkas.buka || 0), { icon: 'check', color: '#22c55e', foot: 'isolir yang sudah dibuka' })}
    ${ui.statCard('Total hari terisolir', ui.num(durasi), { icon: 'clock', color: '#8b5cf6', foot: `tunggakan tercatat ${ui.rp(ringkas.tunggakan || 0)}` })}
  </div>
  <section class="card"><header class="card-head"><div><h2>Data Isolir Semua Pelanggan</h2>
    <p>${ui.num(total)} baris riwayat · klik pelanggan untuk melihat seluruh isolirnya</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([
    { label: 'Tanggal' }, { label: 'Pelanggan' }, { label: 'Layanan' }, { label: 'Kejadian' },
    { label: 'Alasan / profil' }, { label: 'Tunggakan', cls: 'num' }, { label: 'Oleh' }, { label: '', cls: 'act-cell' }
  ], rows.map(x => ({
    cells: [
      {
        html: `${ui.tgl(x.tanggal)}${x.jenis === 'isolir' && pasangan.get(x.id) != null
          ? `<span class="sub">${ui.num(pasangan.get(x.id))} hari terisolir</span>` : ''}`
      },
      {
        html: x.pelanggan
          ? `<a href="${base}/admin/pelanggan/${x.pelanggan_id}">${ui.esc(x.pelanggan)}</a>
             <span class="sub mono">${ui.esc(x.kode_pelanggan || '')}</span>`
          : '<span class="muted">(pelanggan dihapus)</span>'
      },
      {
        html: x.layanan_id
          ? `<a class="mono small" href="${base}/admin/layanan/${x.layanan_id}">${ui.esc(x.layanan_kode || '-')}</a>${x.paket ? `<span class="sub">${ui.esc(x.paket)}</span>` : ''}`
          : `<span class="mono small">${ui.esc(x.layanan_kode || '-')}</span>`
      },
      { html: x.jenis === 'isolir' ? ui.badge('Isolir', 'amber') : ui.badge('Buka isolir', 'green') },
      { html: `<span class="small">${ui.esc(x.alasan || '-')}</span>${x.profil ? `<span class="sub mono">profil ${ui.esc(x.profil)}</span>` : ''}` },
      { html: ui.rp(x.tunggakan), cls: 'num' },
      { html: `<span class="small">${ui.esc(x.user_nama || '-')}</span>` },
      {
        html: x.pelanggan_id
          ? `<div class="acts"><a class="act" href="${base}/admin/pelanggan/${x.pelanggan_id}/isolir" title="Semua isolir pelanggan">${ui.icon('eye', 15)}</a></div>`
          : '', cls: 'act-cell'
      }
    ]
  })), { empty: 'Belum ada riwayat isolir.' })}
    </div>
  </section>
  ${ui.pager(res, '/admin/isolir', page, Math.ceil(total / size), { q: f.q, jenis: f.jenis, periode: f.periode, area: f.area })}`;

  res.send(ui.layoutAdmin(res, {
    title: 'Data Isolir',
    subtitle: `${ui.num(ringkas.kejadian || 0)} kejadian isolir · ${ui.num(sedangIsolir)} layanan sedang isolir`,
    body
  }));
});

module.exports = r;

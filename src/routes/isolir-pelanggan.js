'use strict';

/**
 * **Dashboard Isolir Pelanggan (khusus)** — `/admin/isolir-pelanggan`.
 *
 * Hanya menampilkan data isolir: layanan yang berstatus `isolir` (sumber
 * kebenaran status) beserta tunggakan, tanggal/lama isolir, dan riwayat
 * isolir terakhir. Aksi per baris:
 *   • **Buka isolir** (update status → aktif, profil router dipulihkan)
 *   • **Kirim WA** (modal template — lihat `lib/kirim-wa.js`)
 *   • **Hapus riwayat isolir** (hapus data isolir; layanan tidak dihapus)
 * Riwayat isolir lengkap (semua kejadian, termasuk yang sudah dibuka) tetap ada
 * di menu Billing → Data Isolir (`/admin/isolir`).
 */

const express = require('express');
const { db, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const isolir = require('../lib/isolir');

const r = express.Router();

/** Lama isolir dalam hari (dari tanggal isolir pertama yang masih terbuka). */
function lamaHari(tanggal) {
  if (!tanggal) return 0;
  const d = new Date(String(tanggal).slice(0, 10) + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return 0;
  return Math.max(0, Math.round((Date.now() - d.getTime()) / 86400000));
}

function daftarIsolir(req) {
  const q = String(req.query.q || '').trim();
  const area = String(req.query.area || '').trim();
  const where = ["l.status = 'isolir'"];
  const params = [];
  if (q) {
    where.push('(p.nama LIKE ? OR p.kode LIKE ? OR l.kode LIKE ? OR p.telepon LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (area) { where.push('l.area_id = ?'); params.push(area); }
  return db.prepare(`SELECT l.id, l.kode, l.status, l.tarif, l.jatuh_tempo, l.isolir_tanggal,
      l.pelanggan_id, l.area_id, l.mikrotik_id, l.pppoe_user,
      p.nama AS pelanggan, p.kode AS kode_pelanggan, p.telepon, p.alamat,
      a.nama AS area_nama, pk.nama AS paket
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    LEFT JOIN area a ON a.id = l.area_id LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE ${where.join(' AND ')}
    ORDER BY p.nama`).all(...params);
}

/** Ringkasan tunggakan + kejadian isolir per layanan. */
function lengkapi(rows) {
  const stmtTagihan = db.prepare(`SELECT * FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')
    ORDER BY jatuh_tempo`);
  const stmtRiwayat = db.prepare(`SELECT * FROM isolir_riwayat WHERE layanan_id = ? AND jenis = 'isolir'
    ORDER BY tanggal DESC, id DESC LIMIT 1`);
  return rows.map((x) => {
    const tk = stmtTagihan.all(x.id);
    const tunggakan = tk.reduce((s, t) => s + Math.max(0, (Number(t.total) || 0) - (Number(t.dibayar) || 0)), 0);
    const terakhir = stmtRiwayat.get(x.id) || null;
    return {
      ...x,
      jumlah_tagihan: tk.length,
      tunggakan,
      sejak: terakhir ? terakhir.tanggal : '',
      lama: terakhir ? lamaHari(terakhir.tanggal) : 0,
      alasan: terakhir ? (terakhir.alasan || '') : '',
      profil: terakhir ? (terakhir.profil || '') : ''
    };
  });
}

/* ------------------------------------------------------------------ halaman */

r.get('/isolir-pelanggan', auth.guard('billing'), (req, res) => {
  const rows = lengkapi(daftarIsolir(req));
  const area = db.prepare('SELECT id, nama, kode_area FROM area ORDER BY nama').all();
  const totalTunggakan = rows.reduce((s, x) => s + x.tunggakan, 0);
  const base = res.locals.base;
  const q = String(req.query.q || '').trim();
  const fArea = String(req.query.area || '').trim();

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  ${ui.toolbar(`<form method="get" action="${base}/admin/isolir-pelanggan" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / no. layanan / telepon…">
      <select class="input" name="area" data-autosubmit>
        <option value="">Semua area</option>
        ${area.map(a => `<option value="${a.id}"${fArea === String(a.id) ? ' selected' : ''}>${ui.esc(a.nama)}</option>`).join('')}
      </select>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/isolir">${ui.icon('file', 14)} Riwayat isolir lengkap</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/billing/isolir">${ui.icon('power', 14)} Isolir Otomatis</a>
    </form>`)}

  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Layanan isolir', ui.num(rows.length), { icon: 'power', color: '#ef4444', foot: 'status layanan = isolir' })}
    ${ui.statCard('Total tunggakan', ui.rp(totalTunggakan), { icon: 'receipt', color: '#f59e0b', foot: `${rows.filter(x => x.jumlah_tagihan).length} layanan menunggak` })}
    ${ui.statCard('Tanpa tunggakan', ui.num(rows.filter(x => !x.tunggakan).length), { icon: 'check', color: '#22c55e', foot: 'siap dibuka isolirnya' })}
    ${ui.statCard('Area terdampak', ui.num(new Set(rows.map(x => x.area_nama).filter(Boolean)).size), { icon: 'layers', color: '#0ea5e9' })}
  </div>

  <section class="card"><header class="card-head">
    <div><h2>${ui.icon('power', 16)} Data Isolir Pelanggan</h2>
      <p>Hanya layanan berstatus <strong>isolir</strong>. Layanan <strong>aktif tidak ditampilkan</strong> di sini.</p></div>
    <span class="badge" style="--b-bg:#fee2e2;--b-ink:#b91c1c">${ui.num(rows.length)} layanan</span></header>
    <div class="card-body flush">
      ${ui.tabel([
    { label: '●' }, { label: 'Pelanggan' }, { label: 'No. layanan' }, { label: 'Paket / Area' },
    { label: 'Tunggakan' }, { label: 'Sejak isolir' }, { label: 'Lama' }, { label: '', cls: 'act-cell' }
  ], rows.map(x => ({
    cells: [
      { html: '<span class="mon-dot merah" title="Layanan diisolir"></span>' },
      { html: `<strong>${ui.esc(x.pelanggan)}</strong><span class="sub mono">${ui.esc(x.kode_pelanggan || '')}</span>
          <span class="sub">${ui.esc(x.telepon || '-')}</span>` },
      { html: `<span class="mono">${ui.esc(x.kode)}</span><span class="sub">${ui.esc(x.pppoe_user || '')}</span>` },
      { html: `<span class="small">${ui.esc(x.paket || '-')}</span><span class="sub">${ui.esc(x.area_nama || '-')}</span>` },
      { html: x.jumlah_tagihan
        ? `<strong style="color:#b91c1c">${ui.rp(x.tunggakan)}</strong><span class="sub">${x.jumlah_tagihan} tagihan</span>`
        : '<span class="badge" style="--b-bg:#dcfce7;--b-ink:#166534">Lunas</span>' },
      { html: x.sejak ? `<span class="small">${ui.tgl(x.sejak)}</span><span class="sub">${ui.esc(x.alasan || '')}</span>`
        : '<span class="small muted">tidak tercatat</span>' },
      { html: x.lama ? `${ui.num(x.lama)} hari` : '-' },
      { html: `<div class="acts">
          <form method="post" action="${base}/admin/isolir-pelanggan/${x.id}/buka" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act" type="submit" title="Buka isolir (aktifkan layanan)"
              data-confirm="Buka isolir layanan ${ui.esc(x.kode)}? Profil router dipulihkan ke paket langganan.">${ui.icon('check', 15)}</button>
          </form>
          <button class="act" type="button" title="Kirim WhatsApp" data-wa-kirim
            data-entitas="isolir" data-id="${x.id}" data-nama="${ui.esc(x.pelanggan)}" data-nomor="${ui.esc(x.telepon || '')}"
            data-label="${ui.esc(x.kode)} — ${ui.esc(x.pelanggan)}" data-kembali="/admin/isolir-pelanggan">${ui.icon('chat', 15)}</button>
          <a class="act" href="${base}/admin/layanan/${x.id}/edit" title="Update layanan">${ui.icon('edit', 15)}</a>
          <form method="post" action="${base}/admin/isolir-pelanggan/${x.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" type="submit" title="Hapus riwayat isolir"
              data-confirm="Hapus RIWAYAT isolir layanan ${ui.esc(x.kode)}? Layanan & data tagihan TIDAK dihapus.">${ui.icon('trash', 15)}</button>
          </form>
        </div>`, cls: 'act-cell' }
    ]
  })), { empty: 'Tidak ada layanan berstatus isolir. 🎉' })}
    </div>
    <div class="card-body" style="border-top:1px solid var(--line)">
      <p class="small muted" style="margin:0">Aksi <strong>Hapus</strong> menghapus <em>data riwayat isolir</em> layanan —
        status &amp; tagihan tidak berubah (gunakan <a href="${base}/admin/pelanggan">Data Pelanggan</a> untuk menghapus
        pelanggan). Membuka isolir memulihkan profil PPPoE ke paket langganan dan memutus sesi agar langsung berlaku.</p>
    </div></section>

  ${ui.modalKirimWa(res)}`;

  res.send(ui.layoutAdmin(res, {
    title: 'Isolir Pelanggan',
    subtitle: `${rows.length} layanan berstatus isolir`,
    body,
    script: `<script src="${base}/assets/js/kirim-wa.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/* ------------------------------------------------------------------- aksi */

r.post('/isolir-pelanggan/:id(\\d+)/buka', auth.guard('billing'), async (req, res) => {
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(req.params.id);
  if (!l) return auth.go(res, '/admin/isolir-pelanggan', '', 'Layanan tidak ditemukan.');
  if (String(l.status) !== 'isolir') {
    return auth.go(res, '/admin/isolir-pelanggan', '', `Layanan ${l.kode} tidak berstatus isolir.`);
  }
  const sisa = db.prepare("SELECT COUNT(*) c FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')").get(l.id).c;
  if (sisa) {
    return auth.go(res, '/admin/isolir-pelanggan', '',
      `Layanan ${l.kode} masih punya ${sisa} tagihan belum lunas. Lunasi dulu, atau gunakan tombol “Aktifkan” di Daftar Layanan.`);
  }
  let out;
  try {
    out = await isolir.aktifkanSatu(l, req.user ? req.user.nama : 'admin', 'Buka isolir dari dashboard Isolir Pelanggan');
  } catch (err) {
    out = { ok: false, message: 'Gagal membuka isolir: ' + err.message };
  }
  auth.audit(req, 'buka isolir pelanggan', 'layanan', l.id, `${l.kode} · ${String(out.message || '').slice(0, 160)}`);
  auth.go(res, '/admin/isolir-pelanggan', out.ok === false ? '' : `Isolir ${l.kode} dibuka. ${out.message || ''}`,
    out.ok === false ? (out.message || 'Gagal membuka isolir.') : '');
});

/**
 * **Hapus data isolir** — menghapus baris `isolir_riwayat` milik layanan itu
 * (riwayat kejadian isolir), TIDAK menghapus layanan/tagihan/pelanggan.
 */
r.post('/isolir-pelanggan/:id(\\d+)/hapus', auth.guard('billing'), (req, res) => {
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(req.params.id);
  if (!l) return auth.go(res, '/admin/isolir-pelanggan', '', 'Layanan tidak ditemukan.');
  const n = db.prepare('DELETE FROM isolir_riwayat WHERE layanan_id = ?').run(l.id).changes;
  util.logIntegrasi('isolir', `hapus riwayat isolir ${l.kode}`, n ? 'ok' : 'gagal',
    `${n} baris dihapus oleh ${req.user ? req.user.nama : 'admin'}`, l.kode, 0);
  auth.audit(req, 'hapus data isolir', 'isolir_riwayat', l.id, `${l.kode}: ${n} baris`);
  auth.go(res, '/admin/isolir-pelanggan',
    n ? `Data isolir ${l.kode} dihapus (${n} baris). Status layanan & tagihan tidak diubah.`
      : `Tidak ada data isolir untuk ${l.kode}.`);
});

module.exports = { r, daftarIsolir, lengkapi };

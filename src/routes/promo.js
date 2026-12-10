'use strict';

/**
 * Menu **Promo** (Billing & Tagihan).
 *
 * Studi kasus: “Promo 3 Bulan” untuk paket Home 10 Mbps (Rp 154.000/bulan) →
 * pelanggan membayar **Rp 104.000/bulan selama 3 bulan**, lalu **otomatis**
 * kembali ke harga normal paket (Rp 154.000/bulan).
 *
 * Halaman ini:
 *   • CRUD program promo (nama, paket, durasi bulan, harga promo, status);
 *   • **Terapkan Promo** ke satu layanan dengan **tanggal mulai manual**;
 *   • daftar penerapan (aktif/selesai/batal) + tombol **Hentikan**;
 *   • pratinjau harga: sebelum/selama/sesudah promo + tanggal berakhirnya.
 *
 * Promo juga bisa dipilih langsung di form Pelanggan Baru dan form Edit Layanan.
 */

const express = require('express');
const { db, getSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const promo = require('../lib/promo');

const r = express.Router();

function halamanPromo(res, opts = {}) {
  const base = res.locals.base;
  promo.sinkronStatus();
  const q = String(opts.query.q || '').trim();
  const filterAktif = ['1', '0'].includes(String(opts.query.aktif || '')) ? String(opts.query.aktif) : '';
  const daftar = promo.daftar({ q, aktif: filterAktif });
  const info = promo.ringkas();
  const paketList = db.prepare('SELECT id, nama, harga, kecepatan_down FROM paket WHERE aktif = 1 ORDER BY urutan, harga').all();
  const editId = util.toInt(opts.query.edit);
  const edit = editId ? promo.ambil(editId) : null;
  const layananList = db.prepare(`SELECT l.id, l.kode, l.tarif, l.diskon, l.status, l.paket_id,
      p.nama AS pelanggan, pk.nama AS paket_nama
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE l.status IN ('aktif','isolir','pending') ORDER BY p.nama LIMIT 500`).all();
  const penerapan = db.prepare(`SELECT pl.*, pr.nama AS promo_nama, pr.durasi_bulan,
      l.kode AS kode_layanan, l.tarif, pk.nama AS paket_nama, p.nama AS pelanggan, p.id AS pelanggan_id
    FROM promo_langganan pl JOIN promo pr ON pr.id = pl.promo_id
    LEFT JOIN layanan l ON l.id = pl.layanan_id
    LEFT JOIN pelanggan p ON p.id = pl.pelanggan_id
    LEFT JOIN paket pk ON pk.id = l.paket_id
    ${opts.query.hanya === 'aktif' ? "WHERE pl.status = 'aktif'" : ''}
    ORDER BY (pl.status = 'aktif') DESC, pl.id DESC LIMIT 200`).all();

  const statusBadge = (s) => ui.badge(s, s === 'aktif' ? 'green' : s === 'selesai' ? 'slate' : 'red');

  const body = `
  ${opts.flashErr ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.flashErr)}</span></div>` : ''}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Program promo', ui.num(info.total), { icon: 'flash', color: '#8b5cf6', foot: `${ui.num(info.aktif)} aktif` })}
    ${ui.statCard('Promo terpasang', ui.num(info.terpasang), { icon: 'users', color: '#0ea5e9', foot: 'layanan sedang berpromo' })}
    ${ui.statCard('Potensi hemat / bulan', ui.rp(info.hemat), { icon: 'wallet', color: '#22c55e', foot: 'selisih harga normal − promo' })}
    ${ui.statCard('Paket berpromo', ui.num(new Set(daftar.filter(x => x.paket_id).map(x => x.paket_id)).size), { icon: 'wifi', color: '#f59e0b' })}
  </div>
  <div class="grid-2" style="margin-bottom:20px">
    ${ui.statCard('Promo bayar langsung aktif', ui.num(info.langsung), { icon: 'flash', color: '#14b8a6',
    foot: `${ui.num(info.program_langsung)} program tahunan/bulanan` })}
    ${ui.statCard('Uang diterima di muka', ui.rp(info.uang_langsung), { icon: 'wallet', color: '#22c55e',
    foot: 'total yang sudah tercatat lunas dari paket tahunan/bulanan' })}
  </div>

  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>${ui.icon('flash', 16)} Daftar Promo</h2>
      <p>Nama promo · paket · harga promo · kembali ke harga normal otomatis setelah masa promo</p></div>
      <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${daftar.length} promo</span></header>
      <div class="card-body">
        <div class="filter-bar" style="margin-bottom:12px">
          <form method="get" action="${base}/admin/promo" class="row" style="gap:8px;flex-wrap:wrap">
            <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama promo / paket…">
            <select class="input" name="aktif"><option value="">Semua status</option>
              <option value="1"${filterAktif === '1' ? ' selected' : ''}>Aktif</option>
              <option value="0"${filterAktif === '0' ? ' selected' : ''}>Nonaktif</option></select>
          </form>
        </div>
        <div class="table-wrap"><table class="table" id="tabel-promo">
          <thead><tr><th>Nama promo</th><th>Jenis</th><th>Paket layanan</th><th class="num">Durasi</th>
            <th class="num">Harga normal</th><th class="num">Harga promo</th><th class="num">Hemat</th>
            <th class="num">Terpasang</th><th>Status</th><th></th></tr></thead>
          <tbody>
          ${daftar.map((p) => {
    const normal = Number(p.paket_harga) || 0;
    const prepaid = promo.bayarLangsung(p.jenis);
    const bagi = promo.bagiTotal(p);
    const promoHarga = prepaid ? bagi.perBulan : Number(p.harga_promo) || 0;
    const durasi = p.jenis === 'tahunan' ? 12 : Number(p.durasi_bulan) || 1;
    /* Hemat = (harga normal × durasi) − total yang dibayar (promo bayar langsung),
       atau (normal − promo) per bulan untuk promo diskon. */
    const hemat = prepaid ? Math.max(0, normal * durasi - bagi.total) : Math.max(0, normal - promoHarga);
    const badgeJenis = p.jenis === 'tahunan' ? ui.badge('Paket Tahunan', 'violet')
      : p.jenis === 'bulanan' ? ui.badge('Paket Bulanan', 'sky') : ui.badge('Diskon', 'slate');
    return `<tr>
              <td><strong>${ui.esc(p.nama)}</strong>${p.keterangan ? `<span class="sub">${ui.esc(p.keterangan)}</span>` : ''}</td>
              <td>${badgeJenis}${prepaid ? `<span class="sub">bayar langsung</span>` : ''}</td>
              <td>${p.paket_nama ? `${ui.esc(p.paket_nama)}<span class="sub">${ui.rp(normal)}/bulan</span>` : '<span class="muted small">semua paket</span>'}</td>
              <td class="num">${ui.num(durasi)} bulan</td>
              <td class="num">${ui.rp(normal)}</td>
              <td class="num"><strong>${prepaid ? ui.rp(bagi.total) : ui.rp(promoHarga)}</strong>
                <span class="sub">${prepaid ? `${ui.rp(promoHarga)}/bulan` : 'per bulan'}</span></td>
              <td class="num">${hemat ? ui.rp(hemat) : '—'}</td>
              <td class="num">${ui.num(p.jumlah_aktif)}<span class="sub">dari ${ui.num(p.jumlah_total)} penerapan</span></td>
              <td>${Number(p.aktif) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')}</td>
              <td class="act-cell"><div class="acts">
                <button class="act" type="button" title="Terapkan ke layanan" data-promo-terapkan="${p.id}"
                  data-promo-nama="${ui.esc(p.nama)}">${ui.icon('plus', 15)}</button>
                <a class="act" href="${base}/admin/promo?edit=${p.id}" title="Edit">${ui.icon('edit', 15)}</a>
                <form method="post" action="${base}/admin/promo/${p.id}/hapus" class="inline">
                  <input type="hidden" name="_csrf" value="${res.locals.csrf}">
                  <button class="act danger" type="submit" title="Hapus promo"
                    data-confirm="Hapus promo “${ui.esc(p.nama)}”? Penerapan aktifnya ikut dihentikan.">${ui.icon('trash', 15)}</button></form>
              </div></td>
            </tr>`;
  }).join('') || `<tr><td colspan="9"><span class="muted small">Belum ada promo. Tambahkan lewat form di samping.</span></td></tr>`}
          </tbody>
        </table></div>
      </div>
    </section>

    <section class="card"><header class="card-head"><div><h2>${edit ? 'Edit' : 'Tambah'} Promo</h2>
      <p>${edit ? ui.esc(edit.nama) : 'Contoh: Promo 3 Bulan'}</p></div>
      ${edit ? `<a class="btn btn-xs btn-ghost" href="${base}/admin/promo">Batal</a>` : ''}</header>
      <div class="card-body">
        <form method="post" action="${base}/admin/promo">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          ${edit ? `<input type="hidden" name="id" value="${edit.id}">` : ''}
          <div class="stack">
            ${ui.fld('Nama promo', ui.input('nama', edit ? edit.nama : '', { required: true, placeholder: 'Promo 3 Bulan' }))}
            ${ui.fldRaw('Paket layanan',
    `<select class="input" name="paket_id" id="f-paket_id">
                <option value="">— semua paket —</option>
                ${paketList.map(p => `<option value="${p.id}" data-harga="${p.harga}"${edit && Number(edit.paket_id) === Number(p.id) ? ' selected' : ''}>${ui.esc(p.nama)} — ${ui.rp(p.harga)}/bulan</option>`).join('')}
              </select>`, 'Harga normal mengikuti Paket Layanan.')}
            ${ui.fldRaw('Jenis promo',
    `<select class="input" name="jenis" id="f-jenis">
      ${Object.entries(promo.JENIS).map(([k, label]) => `<option value="${k}"${(edit ? edit.jenis : 'diskon') === k ? ' selected' : ''}>${ui.esc(label)}</option>`).join('')}
    </select>`,
    '<strong>Paket Tahunan</strong> / <strong>Paket Bulanan</strong> = pelanggan <strong>bayar langsung</strong>: '
      + 'semua invoice dalam masa promo dibuat &amp; langsung <strong>LUNAS</strong>.')}
            ${ui.fldRaw('Durasi (bulan)', ui.input('durasi_bulan', edit ? edit.durasi_bulan : 3,
    { type: 'number', min: 1, max: 60, required: true, id: 'f-durasi_bulan' }),
    '<span data-hint-durasi>Untuk <strong>Paket Tahunan</strong> selalu <strong>12 bulan</strong> (otomatis).</span> '
      + 'Setelah durasi habis, tagihan kembali ke harga paket normal.')}
            ${ui.fldRaw('Harga promo per bulan (Rp)', ui.input('harga_promo', edit ? edit.harga_promo : '',
    { type: 'number', min: 0, id: 'f-harga_promo', placeholder: '104000' }),
    '<span data-hint-bulanan>Dipakai untuk jenis <strong>Diskon</strong>: harga yang ditagih tiap bulan selama masa promo.</span>')}
            ${ui.fldRaw('Total harga paket (Rp) — bayar langsung', ui.input('harga_total', edit ? edit.harga_total : '',
    { type: 'number', min: 0, id: 'f-harga_total', placeholder: '950000' }),
    'Contoh: <strong>Paket Tahunan</strong> total <span class="mono">950000</span> → 12 bulan LUNAS '
      + `(± ${ui.rp(Math.floor(950000 / 12))}/bulan). <strong>Paket Bulanan</strong> 6 bulan total `
      + '<span class="mono">600000</span> → 6 bulan LUNAS. Setelah masa promo, tagihan memakai harga paket normal.')}
            ${ui.fld('Status', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], edit ? String(edit.aktif) : '1'))}
            ${ui.fld('Keterangan', ui.textarea('keterangan', edit ? edit.keterangan : '', { rows: 2, placeholder: 'cth. promo pasang baru 3 bulan pertama' }))}
          </div>
          <div class="sub-box" style="margin-top:12px" id="pratinjau-promo">
            <h4>${ui.icon('chart', 14)} Pratinjau harga</h4>
            <div class="kv"><span class="k">Harga normal</span><span class="v" data-preview="normal">—</span></div>
            <div class="kv"><span class="k">Harga promo</span><span class="v" data-preview="promo">—</span></div>
            <div class="kv"><span class="k">Total dibayar</span><span class="v" data-preview="total">—</span></div>
            <div class="kv"><span class="k">Hemat</span><span class="v" data-preview="hemat">—</span></div>
            <div class="kv"><span class="k">Setelah promo</span><span class="v" data-preview="kembali">kembali ke harga normal</span></div>
          </div>
          <div class="form-actions"><button class="btn btn-primary" style="width:100%">${ui.icon('check', 16)} ${edit ? 'Simpan perubahan' : 'Tambah promo'}</button></div>
        </form>
        <p class="small muted" style="margin:10px 0 0">Promo juga bisa dipilih langsung saat <a href="${base}/admin/pelanggan/baru">menambah pelanggan</a>
          atau di form <strong>Edit Layanan</strong>.</p>
      </div>
    </section>
  </div>

  <section class="card" style="margin-top:18px" id="terapkan-promo"><header class="card-head">
    <div><h2>${ui.icon('users', 16)} Terapkan Promo ke Layanan</h2>
      <p>Pilih layanan, promo, dan <strong>tanggal mulai promo</strong> (masa promo dihitung dari tanggal ini)</p></div></header>
    <div class="card-body">
      <form method="post" action="${base}/admin/promo/terapkan" data-confirm="Terapkan promo ini ke layanan terpilih?">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid cols-3">
          ${ui.fldRaw('Layanan / pelanggan', `<select class="input" name="layanan_id" id="f-terap-layanan" required>
            <option value="">— pilih layanan —</option>
            ${layananList.map(l => `<option value="${l.id}" data-paket="${l.paket_id || ''}">${ui.esc(l.kode)} — ${ui.esc(l.pelanggan)}${l.paket_nama ? ` (${ui.esc(l.paket_nama)})` : ''} · ${ui.rp(l.tarif)}</option>`).join('')}
          </select>`)}
          ${ui.fldRaw('Promo', `<select class="input" name="promo_id" id="f-terap-promo" required>
            <option value="">— pilih promo —</option>
            ${promo.pilihan().map(p => `<option value="${p.id}" data-paket="${p.paket_id || ''}">${ui.esc(p.nama)} · ${ui.rp(p.harga_promo)}/bulan · ${ui.num(p.durasi_bulan)} bln</option>`).join('')}
          </select>`)}
          ${ui.fld('Tanggal mulai promo', ui.input('mulai', ui.today(), { type: 'date', required: true }),
    'Periode tagihan mulai bulan tanggal ini dihitung sebagai bulan pertama promo.')}
          ${ui.fldRaw('Tanggal pembayaran (bayar langsung)',
    ui.input('tanggal_bayar', ui.today(), { type: 'date' }),
    'Kosongkan = sama dengan tanggal mulai. Dipakai mencatat kas &amp; tanggal lunas invoice paket tahunan/bulanan.')}
        </div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('flash', 16)} Terapkan promo</button></div>
      </form>
      <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
        <span><strong>Diskon:</strong> tagihan yang sudah terlanjur dibuat tidak diubah. Promo berlaku untuk tagihan
          periode di dalam masa promo (termasuk yang dibuat ulang setelah ini).</span></div>
      <div class="alert info" style="margin-top:10px">${ui.icon('wallet', 17)}
        <span><strong>Paket Tahunan / Bulanan (bayar langsung):</strong> saat diterapkan, invoice untuk
          <strong>seluruh bulan</strong> masa promo dibuat lalu <strong>langsung dilunasi</strong> — pelanggan
          berstatus LUNAS selama masa itu. Setelah masa promo habis, tagihan berikutnya kembali memakai
          <strong>harga paket normal</strong> sesuai paket layanannya.</span></div>
    </div>
  </section>

  <section class="card" style="margin-top:18px"><header class="card-head">
    <div><h2>${ui.icon('list', 16)} Penerapan Promo</h2><p>${penerapan.length} penerapan terakhir</p></div>
    <a class="btn btn-xs btn-ghost" href="${base}/admin/promo?hanya=aktif">Hanya yang aktif</a></header>
    <div class="card-body">
      <div class="table-wrap"><table class="table" id="tabel-penerapan">
        <thead><tr><th>Promo</th><th>Layanan / pelanggan</th><th>Mulai</th><th>Masa promo</th>
          <th class="num">Harga promo</th><th class="num">Harga normal</th><th>Status</th><th></th></tr></thead>
        <tbody>
        ${penerapan.map((p) => `<tr>
          <td><strong>${ui.esc(p.promo_nama)}</strong>
            <span class="sub">${ui.num(p.durasi_bulan)} bulan · ${ui.esc(promo.labelJenis(p.jenis))}${promo.bayarLangsung(p.jenis)
    ? ` · ${ui.num(p.jumlah_tagihan || 0)} invoice lunas (${ui.rp(p.total_dibayar || 0)})` : ''}</span></td>
          <td><a class="mono" href="${base}/admin/layanan/${p.layanan_id}">${ui.esc(p.kode_layanan || '-')}</a>
            <span class="sub">${ui.esc(p.pelanggan || '-')}${p.paket_nama ? ` · ${ui.esc(p.paket_nama)}` : ''}</span></td>
          <td>${ui.tgl(p.mulai)}</td>
          <td>${ui.esc(promo.labelPeriode(p.periode_mulai))} – ${ui.esc(promo.labelPeriode(p.periode_selesai))}</td>
          <td class="num">${ui.rp(p.harga_promo)}</td>
          <td class="num">${ui.rp(p.harga_normal)}</td>
          <td>${statusBadge(p.status)}</td>
          <td class="act-cell">${p.status === 'aktif' ? `<form method="post" action="${base}/admin/promo/penerapan/${p.id}/hentikan" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" type="submit" title="Hentikan promo"
              data-confirm="Hentikan promo untuk layanan ini? Tagihan berikutnya memakai harga normal.">${ui.icon('x', 15)}</button></form>`
    : '<span class="muted small">—</span>'}</td>
        </tr>`).join('') || `<tr><td colspan="8"><span class="muted small">Belum ada penerapan promo.</span></td></tr>`}
        </tbody>
      </table></div>
    </div>
  </section>

  <script>
  window.PROMO_PAKET = ${JSON.stringify(paketList.map(p => ({ id: p.id, nama: p.nama, harga: p.harga })))};
  window.PROMO_JENIS = ${JSON.stringify(promo.JENIS)};
  </script>`;

  return ui.layoutAdmin(res, {
    title: 'Promo',
    subtitle: 'Diskon berjangka per paket layanan',
    body,
    script: `<script src="${base}/assets/js/promo.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* ------------------------------------------------------------- halaman */

r.get('/promo', auth.guard('billing'), (req, res) => {
  res.send(halamanPromo(res, { query: req.query, flashErr: req.query.err || '' }));
});

/* -------------------------------------------------------------- simpan */

r.post('/promo', auth.guard('billing'), (req, res) => {
  const b = req.body || {};
  const nama = String(b.nama || '').trim();
  const paketId = util.toInt(b.paket_id) || null;
  const jenis = promo.jenisSah(b.jenis);
  const prepaid = promo.bayarLangsung(jenis);
  /* Paket Tahunan selalu 12 bulan. */
  const durasi = jenis === 'tahunan' ? 12 : Math.max(1, Math.min(60, util.toInt(b.durasi_bulan, 1)));
  const hargaTotal = Math.max(0, util.toInt(b.harga_total));
  /* Bayar langsung: harga per bulan DITURUNKAN dari total (dibulatkan ke bawah). */
  const hargaPromo = prepaid
    ? Math.floor(hargaTotal / Math.max(1, durasi))
    : Math.max(0, util.toInt(b.harga_promo));
  const aktif = String(b.aktif) === '0' ? 0 : 1;
  const keterangan = String(b.keterangan || '').trim().slice(0, 300);
  const gagal = (pesan) => auth.go(res, '/admin/promo', '', pesan);

  if (!nama) return gagal('Nama promo wajib diisi.');
  if (prepaid) {
    if (!hargaTotal) {
      return gagal(`Isi <em>Total harga paket</em> untuk ${promo.labelJenis(jenis)} `
        + '(mis. 950000 untuk 12 bulan atau 600000 untuk 6 bulan).');
    }
    if (jenis === 'bulanan' && tingkatDurasi(b.durasi_bulan)) {
      return gagal('Durasi Paket Bulanan wajib diisi (1–60 bulan).');
    }
  } else if (!hargaPromo) {
    return gagal('Harga promo per bulan wajib diisi (lebih dari 0).');
  }
  if (paketId) {
    const pk = db.prepare('SELECT * FROM paket WHERE id = ?').get(paketId);
    if (!pk) return gagal('Paket layanan tidak ditemukan.');
    if (!prepaid && Number(pk.harga) && hargaPromo >= Number(pk.harga)) {
      return gagal(`Harga promo (${promo.formatRp(hargaPromo)}) harus lebih kecil dari harga normal paket `
        + `${pk.nama} (${promo.formatRp(pk.harga)}).`);
    }
    /* Bayar langsung: total harus lebih murah dari harga normal × durasi. */
    if (prepaid && Number(pk.harga) && hargaTotal >= Number(pk.harga) * durasi) {
      return gagal(`Total ${promo.formatRp(hargaTotal)} untuk ${durasi} bulan tidak lebih murah dari harga normal `
        + `(${promo.formatRp(Number(pk.harga) * durasi)} = ${promo.formatRp(pk.harga)} × ${durasi}). `
        + 'Isi total yang lebih kecil agar promo masuk akal.');
    }
  }
  // Nama promo unik agar tidak ada dua program bernama sama.
  const dup = db.prepare('SELECT id FROM promo WHERE lower(nama) = lower(?) AND id <> ?').get(nama, util.toInt(b.id) || 0);
  if (dup) return gagal(`Nama promo “${nama}” sudah digunakan. Gunakan nama lain.`);

  if (b.id) {
    db.prepare(`UPDATE promo SET nama=?, paket_id=?, durasi_bulan=?, harga_promo=?, jenis=?, harga_total=?, aktif=?, keterangan=?
      WHERE id=?`).run(nama, paketId, durasi, hargaPromo, jenis, prepaid ? hargaTotal : 0, aktif, keterangan, util.toInt(b.id));
    // Harga promo yang berubah ikut memperbarui penerapan yang masih aktif.
    db.prepare("UPDATE promo_langganan SET harga_promo = ?, harga_total = ? WHERE promo_id = ? AND status = 'aktif'")
      .run(hargaPromo, prepaid ? hargaTotal : 0, util.toInt(b.id));
    auth.audit(req, 'ubah promo', 'promo', util.toInt(b.id),
      `${nama} · ${promo.labelJenis(jenis)} · ${promo.formatRp(prepaid ? hargaTotal : hargaPromo)} · ${durasi} bln`);
    return auth.go(res, '/admin/promo', `Promo “${nama}” diperbarui (${promo.labelJenis(jenis)}).`);
  }
  const info = db.prepare(`INSERT INTO promo (nama, paket_id, durasi_bulan, harga_promo, jenis, harga_total, keterangan, aktif, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(nama, paketId, durasi, hargaPromo, jenis, prepaid ? hargaTotal : 0,
    keterangan, aktif, new Date().toISOString());
  auth.audit(req, 'tambah promo', 'promo', info.lastInsertRowid,
    `${nama} · ${promo.labelJenis(jenis)} · ${promo.formatRp(prepaid ? hargaTotal : hargaPromo)} · ${durasi} bln`);
  auth.go(res, '/admin/promo',
    prepaid
      ? `Promo “${nama}” (${promo.labelJenis(jenis)}) ditambahkan: ${promo.formatRp(hargaTotal)} untuk ${durasi} bulan `
        + `(± ${promo.formatRp(hargaPromo)}/bulan, semua bulan LUNAS saat diterapkan).`
      : `Promo “${nama}” ditambahkan.`);
});

/** Durasi Paket Bulanan wajib angka 1–60 (kosong/0 dianggap tidak valid). */
function tingkatDurasi(nilai) {
  const n = util.toInt(nilai);
  return !n || n < 1 || n > 60;
}

r.post('/promo/:id(\\d+)/hapus', auth.guard('billing'), (req, res) => {
  const p = promo.ambil(req.params.id);
  if (!p) return auth.go(res, '/admin/promo', '', 'Promo tidak ditemukan.');
  db.transaction(() => {
    db.prepare("UPDATE promo_langganan SET status = 'batal' WHERE promo_id = ? AND status = 'aktif'").run(p.id);
    db.prepare('DELETE FROM promo WHERE id = ?').run(p.id);
  })();
  auth.audit(req, 'hapus promo', 'promo', p.id, p.nama);
  auth.go(res, '/admin/promo', `Promo “${p.nama}” dihapus. Penerapan aktifnya dihentikan.`);
});

/** Terapkan promo ke satu layanan (tanggal mulai manual). */
r.post('/promo/terapkan', auth.guard('billing'), (req, res) => {
  const out = promo.terapkan({
    promo_id: req.body.promo_id,
    layanan_id: req.body.layanan_id,
    mulai: req.body.mulai,
    tanggal_bayar: req.body.tanggal_bayar,
    user: req.user.nama
  });
  auth.audit(req, 'terapkan promo', 'layanan', util.toInt(req.body.layanan_id), out.message);
  return out.ok ? auth.go(res, '/admin/promo', out.message) : auth.go(res, '/admin/promo', '', out.message);
});

/** Hentikan satu penerapan promo. */
r.post('/promo/penerapan/:id(\\d+)/hentikan', auth.guard('billing'), (req, res) => {
  const out = promo.hentikan(req.params.id, req.user.nama);
  auth.audit(req, 'hentikan promo', 'promo_langganan', util.toInt(req.params.id), out.message);
  return out.ok ? auth.go(res, '/admin/promo', out.message) : auth.go(res, '/admin/promo', '', out.message);
});

module.exports = { r, halamanPromo };

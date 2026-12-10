'use strict';

/**
 * Master operator / petugas lapangan.
 *
 * Operator dipakai di Cakupan Area: satu operator bisa menangani beberapa
 * area (`area_operator`), dan salah satunya ditandai sebagai operator utama
 * (`area.operator_id`). Halaman ini mengelola datanya (tambah/ubah/hapus),
 * sedangkan penetapan ke area ada di `/admin/area/:id/operator`.
 */

const express = require('express');
const { db, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');

const r = express.Router();

function areaOperator(opId) {
  return db.prepare(`SELECT a.id, a.kode_area, a.nama, ao.peran
    FROM area_operator ao JOIN area a ON a.id = ao.area_id
    WHERE ao.operator_id = ? ORDER BY a.kode_area`).all(opId);
}

r.get('/operator', auth.guard('jaringan'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const rows = db.prepare(`SELECT o.*, (SELECT COUNT(*) FROM area_operator ao WHERE ao.operator_id = o.id) AS area
    FROM operator o ${q ? 'WHERE o.nama LIKE ? OR o.wilayah LIKE ? OR o.telepon LIKE ?' : ''}
    ORDER BY o.aktif DESC, o.nama`).all(...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : []));
  const base = res.locals.base;
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / wilayah / telepon operator…">
      <button class="btn btn-ghost">${ui.icon('search', 15)} Cari</button>
      <a class="btn btn-ghost" href="${base}/admin/operator">Reset</a>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${base}/admin/area">${ui.icon('layers', 15)} Cakupan Area</a>
      <a class="btn btn-primary" href="${base}/admin/operator/baru">${ui.icon('plus', 16)} Operator</a>
    </form>`)}
  <div class="grid-3" style="margin-bottom:20px">
    ${ui.statCard('Operator terdaftar', ui.num(rows.length), { icon: 'users', color: '#0ea5e9' })}
    ${ui.statCard('Operator aktif', ui.num(rows.filter(x => x.aktif).length), { icon: 'check', color: '#22c55e' })}
    ${ui.statCard('Area tertangani', ui.num(rows.reduce((s, x) => s + x.area, 0)), { icon: 'layers', color: '#8b5cf6', foot: 'penetapan operator → area' })}
  </div>
  <section class="card"><header class="card-head"><div><h2>Kelola Operator</h2>
    <p>Petugas / penanggung jawab cakupan area</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([
    { label: 'Nama' }, { label: 'Jabatan' }, { label: 'Kontak' }, { label: 'Wilayah' },
    { label: 'Area', cls: 'num' }, { label: 'Status' }, { label: '', cls: 'act-cell' }
  ], rows.map(o => ({
    cells: [
      { html: `<a href="${base}/admin/operator/${o.id}/edit"><strong>${ui.esc(o.nama)}</strong></a>${o.catatan ? `<span class="sub">${ui.esc(o.catatan)}</span>` : ''}` },
      { html: ui.esc(o.jabatan || '-') },
      { html: `${ui.esc(o.telepon || '-')}<span class="sub">${ui.esc(o.email || '')}</span>` },
      { html: ui.esc(o.wilayah || '-') },
      { html: `<a class="cell-num" href="${base}/admin/area?operator=${o.id}">${ui.num(o.area)}</a>`, cls: 'num' },
      { html: o.aktif ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') },
      {
        html: `<div class="acts">
          <a class="act" href="${base}/admin/operator/${o.id}/edit" title="Edit operator">${ui.icon('edit', 15)}</a>
          <form method="post" action="${base}/admin/operator/${o.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" type="submit" title="Hapus operator"
              data-confirm="Hapus operator ${ui.esc(o.nama)}? Penetapan area operator ini ikut dilepas.">${ui.icon('trash', 15)}</button>
          </form></div>`, cls: 'act-cell'
      }
    ]
  })), { empty: 'Belum ada operator. Tambahkan operator pertama Anda.' })}
    </div>
  </section>`;
  res.send(ui.layoutAdmin(res, { title: 'Kelola Operator', subtitle: `${rows.length} operator terdaftar`, body }));
});

function formOperator(res, d = {}, error = '', dupHref = '') {
  const base = res.locals.base;
  const isEdit = !!d.id;
  const v = (k, x = '') => (d[k] == null ? x : d[k]);
  const area = isEdit ? areaOperator(d.id) : [];
  const body = `
  ${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/operator">← Semua operator</a>
    ${isEdit ? `<a class="btn btn-ghost btn-sm" href="${base}/admin/area">${ui.icon('layers', 14)} Cakupan area</a>` : ''}
  </div>
  <form method="post" action="${base}/admin/operator${isEdit ? '/' + d.id : ''}">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card"><header class="card-head"><div><h2>${isEdit ? 'Edit Operator' : 'Operator Baru'}</h2>
      <p>Data ini tampil pada kolom Operator di Cakupan Area</p></div></header>
      <div class="card-body">
        <div class="form-grid cols-2">
          ${ui.fldRaw('Nama operator <span class="req">*</span>', ui.input('nama', v('nama'), { required: true }))}
          ${ui.fld('Jabatan / peran', ui.input('jabatan', v('jabatan'), { placeholder: 'cth. Teknisi Lapangan' }))}
          ${ui.fld('Telepon', ui.input('telepon', v('telepon')))}
          ${ui.fld('Email', ui.input('email', v('email'), { type: 'email' }))}
          ${ui.fld('Wilayah kerja', ui.input('wilayah', v('wilayah'), { placeholder: 'cth. Bandung Timur' }))}
          ${ui.fld('Catatan', ui.input('catatan', v('catatan')))}
          ${ui.checkbox('aktif', isEdit ? !!d.aktif : true, 'Operator aktif')}
        </div>
        <div class="form-actions">
          <button class="btn btn-primary">${ui.icon('check', 16)} Simpan operator</button>
          <a class="btn btn-ghost" href="${base}/admin/operator">Batal</a>
        </div>
      </div>
    </section>
  </form>
  ${isEdit ? `<section class="card"><header class="card-head"><div><h2>Area yang Ditangani</h2>
      <p>${area.length} area · atur penetapan di halaman Cakupan Area → Kelola operator</p></div></header>
    <div class="card-body ${area.length ? 'flush' : ''}">
      ${area.length ? ui.tabel([{ label: 'Kode' }, { label: 'Area' }, { label: 'Peran' }, { label: '', cls: 'act-cell' }],
    area.map(a => ({
      cells: [
        { html: `<span class="mono">${ui.esc(a.kode_area)}</span>` },
        { html: `<a href="${base}/admin/area/${a.id}">${ui.esc(a.nama)}</a>` },
        { html: ui.badge(a.peran || 'operator', 'sky') },
        { html: `<a class="btn btn-xs btn-ghost" href="${base}/admin/area/${a.id}/operator">Kelola</a>`, cls: 'act-cell' }
      ]
    }))) : '<p class="muted small" style="margin:0">Operator ini belum ditetapkan ke area mana pun.</p>'}
    </div></section>` : ''}`;
  return ui.layoutAdmin(res, { title: isEdit ? 'Edit Operator' : 'Operator Baru', subtitle: isEdit ? d.nama : 'Master operator', body });
}

r.get('/operator/baru', auth.guard('jaringan'), (req, res) => res.send(formOperator(res, {})));
r.get('/operator/:id(\\d+)/edit', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM operator WHERE id = ?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/operator', '', 'Operator tidak ditemukan.');
  res.send(formOperator(res, d, req.query.err || ''));
});

r.post('/operator', auth.guard('jaringan'), (req, res) => {
  const b = req.body;
  if (!String(b.nama || '').trim()) return res.send(formOperator(res, b, 'Nama operator wajib diisi.'));
  /* Tolak operator ganda: nama, No HP, atau email yang sama. */
  const dupOp = require('../lib/duplikat').periksa('operator',
    { nama: b.nama, telepon: b.telepon, email: b.email });
  if (dupOp) return res.send(formOperator(res, b, dupOp.pesan, dupOp.href));
  const info = db.prepare(`INSERT INTO operator (nama, jabatan, telepon, email, wilayah, catatan, aktif, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(String(b.nama).trim(), b.jabatan || '', b.telepon || '', b.email || '',
    b.wilayah || '', b.catatan || '', b.aktif ? 1 : 0, nowISO());
  auth.audit(req, 'tambah operator', 'operator', info.lastInsertRowid, b.nama);
  auth.go(res, '/admin/operator', `Operator ${b.nama} ditambahkan.`);
});

r.post('/operator/:id(\\d+)', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM operator WHERE id = ?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/operator', '', 'Operator tidak ditemukan.');
  const b = req.body;
  if (!String(b.nama || '').trim()) return res.send(formOperator(res, { ...b, id: d.id }, 'Nama operator wajib diisi.'));
  const dupOpEdit = require('../lib/duplikat').periksa('operator',
    { nama: b.nama, telepon: b.telepon, email: b.email }, { id: d.id });
  if (dupOpEdit) return res.send(formOperator(res, { ...b, id: d.id }, dupOpEdit.pesan, dupOpEdit.href));
  db.prepare(`UPDATE operator SET nama=?, jabatan=?, telepon=?, email=?, wilayah=?, catatan=?, aktif=? WHERE id=?`).run(
    String(b.nama).trim(), b.jabatan || '', b.telepon || '', b.email || '', b.wilayah || '', b.catatan || '',
    b.aktif ? 1 : 0, d.id);
  auth.audit(req, 'ubah operator', 'operator', d.id, b.nama);
  auth.go(res, '/admin/operator', `Operator ${b.nama} diperbarui.`);
});

r.post('/operator/:id(\\d+)/hapus', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM operator WHERE id = ?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/operator', '', 'Operator tidak ditemukan.');
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM area_operator WHERE operator_id = ?').run(d.id);
    db.prepare('UPDATE area SET operator_id = NULL WHERE operator_id = ?').run(d.id);
    db.prepare('DELETE FROM operator WHERE id = ?').run(d.id);
  });
  tx();
  auth.audit(req, 'hapus operator', 'operator', d.id, d.nama);
  auth.go(res, '/admin/operator', `Operator ${d.nama} dihapus.`);
});

module.exports = { r, areaOperator };

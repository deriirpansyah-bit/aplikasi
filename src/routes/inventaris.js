'use strict';

const express = require('express');
const { db, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const ontStok = require('../lib/ont-stok');

const r = express.Router();

function master() {
  return {
    kategori: db.prepare('SELECT id, nama FROM kategori_barang ORDER BY nama').all(),
    brand: db.prepare('SELECT id, nama FROM brand ORDER BY nama').all(),
    model: db.prepare('SELECT id, nama, brand_id FROM model_barang ORDER BY nama').all(),
    satuan: db.prepare('SELECT id, nama FROM satuan ORDER BY nama').all(),
    gudang: db.prepare('SELECT id, nama FROM gudang ORDER BY nama').all(),
    pelanggan: db.prepare('SELECT id, nama, kode FROM pelanggan ORDER BY nama').all(),
    users: db.prepare("SELECT id, nama FROM users WHERE aktif=1 AND role <> 'pelanggan' ORDER BY nama").all()
  };
}

/** Tab modul inventaris (mengikuti aplikasi billing referensi). */
function tabsBar(res, active) {
  const b = res.locals.base;
  return ui.tabs([
    { key: 'barang', label: 'Item Barang', href: `${b}/admin/inventaris` },
    { key: 'kategori', label: 'Kategori', href: `${b}/admin/master?tabel=kategori_barang` },
    { key: 'brand', label: 'Brand', href: `${b}/admin/master?tabel=brand` },
    { key: 'model', label: 'Model', href: `${b}/admin/master?tabel=model_barang` },
    { key: 'satuan', label: 'Satuan', href: `${b}/admin/master?tabel=satuan` },
    { key: 'serial', label: 'Aset Serial Number', href: `${b}/admin/inventaris/serial` },
    { key: 'gudang', label: 'Lokasi/Gudang', href: `${b}/admin/master?tabel=gudang` },
    { key: 'stok-awal', label: 'Stok Awal', href: `${b}/admin/inventaris/stok-awal` },
    { key: 'mutasi', label: 'Mutasi Stok', href: `${b}/admin/inventaris/mutasi` },
    { key: 'kartu', label: 'Kartu Stok', href: `${b}/admin/inventaris/kartu` },
    { key: 'pickup', label: 'Follow-up Pickup', href: `${b}/admin/inventaris/pickup` },
    { key: 'laporan', label: 'Laporan', href: `${b}/admin/inventaris/laporan` }
  ], active);
}

const trackingBadge = (t) => (t === 'serial' ? ui.badge('Serial Number', 'sky') : ui.badge('Quantity', 'slate'));
const tipeBadge = (t) => (t === 'serial' ? ui.badge('Aset', 'green') : ui.badge('Consumable', 'sky'));

/** Jumlah serial tersedia/terpasang per barang. */
function hitungSerial() {
  const map = {};
  for (const row of db.prepare(`SELECT item_id,
      SUM(CASE WHEN status = 'tersedia' THEN 1 ELSE 0 END) AS tersedia,
      SUM(CASE WHEN status = 'terpasang' THEN 1 ELSE 0 END) AS terpasang
    FROM inventaris_serial GROUP BY item_id`).all()) map[row.item_id] = row;
  return map;
}

/* ------------------------------------------------------------ form barang */

function formItem(res, d = {}, error = '', dupHref = '') {
  const m = master();
  const isEdit = !!d.id;
  const v = (k, x = '') => (d[k] == null ? x : d[k]);
  const tracking = String(v('tracking', Number(v('is_ont', 0)) === 1 ? 'serial' : 'quantity'));
  const serialRows = isEdit ? ontStok.serialBarang(d.id) : [];
  const body = `${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${res.locals.base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <form method="post" action="${res.locals.base}/admin/inventaris${isEdit ? '/' + d.id : ''}">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card"><header class="card-head"><div><h2>${isEdit ? 'Edit Barang' : 'Item Barang Baru'}</h2>
      <p>Master barang/aset: kabel, konektor, modem, ONT, router, dsb.</p></div></header>
      <div class="card-body"><div class="form-grid cols-3">
        ${ui.fld('Kode barang', ui.input('kode', v('kode', 'BRG-' + Date.now().toString().slice(-6)), { required: true }))}
        ${ui.fld('Nama barang', ui.input('nama', v('nama'), { required: true }))}
        ${ui.fld('Kategori', ui.select('kategori_id', m.kategori.map(x => [x.id, x.nama]), v('kategori_id'), { placeholder: '—' }))}
        ${ui.fld('Brand', ui.select('brand_id', m.brand.map(x => [x.id, x.nama]), v('brand_id'), { placeholder: '—' }))}
        ${ui.fld('Model', ui.select('model_id', m.model.map(x => [x.id, x.nama]), v('model_id'), { placeholder: '—' }))}
        ${ui.fld('Satuan', ui.select('satuan_id', m.satuan.map(x => [x.id, x.nama]), v('satuan_id'), { placeholder: '—' }))}
        ${ui.fld('Gudang / lokasi', ui.select('gudang_id', m.gudang.map(x => [x.id, x.nama]), v('gudang_id'), { placeholder: '—' }))}
        ${ui.fld('Lokasi detail', ui.input('lokasi', v('lokasi')))}
        ${ui.fld('Tracking stok', ui.select('tracking', [['quantity', 'Quantity (hitung jumlah)'], ['serial', 'Serial Number (aset per unit)']], tracking),
    'Serial Number: setiap unit punya nomor unik dan otomatis berkurang saat dipakai pelanggan baru.')}
        ${ui.fld('Serial / asset number', ui.input('serial', v('serial')), 'Untuk aset satu unit. Banyak serial sekaligus isi di kotak daftar serial.')}
        ${isEdit ? '' : ui.fld('Daftar serial number', ui.textarea('serials', '', { rows: 4, placeholder: 'SN0001\nSN0002\nSN0003' }),
    'Satu serial per baris. Stok awal otomatis mengikuti jumlah serial.', 'full')}
        ${ui.fld('Stok awal', ui.input('stok_awal', v('stok_awal', isEdit ? d.stok : 0), { type: 'number', step: '0.01', min: 0 }),
    isEdit ? 'Stok berjalan diubah lewat Mutasi Stok / tambah serial.' : 'Dipakai bila barang dihitung per quantity.')}
        ${ui.fld('Stok minimum', ui.input('stok_min', v('stok_min', 0), { type: 'number', step: '0.01', min: 0 }))}
        <div class="fld full">${ui.checkbox('is_ont', Number(v('is_ont', 0)) === 1, 'Barang ini ONT (serial unik, tersinkron ke data pelanggan)')}</div>
        ${ui.fld('Harga beli (HPP)', ui.input('hpp', v('hpp', 0), { type: 'number', min: 0 }))}
        ${ui.fld('Harga jual', ui.input('harga_jual', v('harga_jual', 0), { type: 'number', min: 0 }))}
        <div class="fld">${ui.checkbox('aktif', d.aktif == null ? true : Number(d.aktif) === 1, 'Barang aktif')}</div>
      </div>
      ${isEdit ? `<div class="alert info" style="margin-top:14px">${ui.icon('info', 17)}
        <span>${serialRows.length
    ? `${serialRows.filter(s => s.status === 'tersedia').length} serial tersedia · ${serialRows.filter(s => s.status === 'terpasang').length} terpasang.
           <a href="${res.locals.base}/admin/inventaris/serial?item=${d.id}">Kelola Aset Serial Number →</a>`
    : `Barang ini belum punya serial terdaftar. <a href="${res.locals.base}/admin/inventaris/serial?item=${d.id}">Tambah serial →</a>`}</span></div>` : ''}
      <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan</button>
        <a class="btn btn-ghost" href="${res.locals.base}/admin/inventaris">Batal</a></div></div></section>
  </form>`;
  return ui.layoutAdmin(res, { title: isEdit ? 'Edit Barang' : 'Barang Baru', body: tabsBar(res, 'barang') + body });
}

/** Daftar serial dari body form (textarea + input tunggal). */
function daftarSerialBody(b) {
  const list = String(b.serials || '').split(/[\r\n,;]+/).map(s => s.trim()).filter(Boolean);
  const tunggal = String(b.serial || '').trim();
  if (tunggal) list.unshift(tunggal);
  const unik = [];
  for (const sn of list) if (!unik.some(u => u.toLowerCase() === sn.toLowerCase())) unik.push(sn);
  return unik;
}

/* ------------------------------------------------------------ item barang */

r.get('/inventaris', auth.guard('inventaris'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const kategori = req.query.kategori || '';
  const hanyaOnt = req.query.ont === '1';
  const tracking = ['serial', 'quantity'].includes(req.query.tracking) ? req.query.tracking : '';
  const { page, size, offset } = util.pageInfo(req.query, 25);
  let where = ' WHERE 1=1';
  const params = [];
  if (hanyaOnt) where += ' AND i.is_ont = 1';
  if (tracking) { where += ' AND i.tracking = ?'; params.push(tracking); }
  if (q) { where += ' AND (i.nama LIKE ? OR i.kode LIKE ? OR i.serial LIKE ? OR EXISTS (SELECT 1 FROM inventaris_serial s WHERE s.item_id = i.id AND s.serial LIKE ?))'; params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  if (kategori) { where += ' AND i.kategori_id=?'; params.push(kategori); }
  const total = db.prepare(`SELECT COUNT(*) AS c FROM inventaris_item i${where}`).get(...params).c;
  const rows = db.prepare(`SELECT i.*, k.nama AS kategori, b.nama AS brand, m.nama AS model, s.nama AS satuan, g.nama AS gudang
    FROM inventaris_item i LEFT JOIN kategori_barang k ON k.id=i.kategori_id LEFT JOIN brand b ON b.id=i.brand_id
    LEFT JOIN model_barang m ON m.id=i.model_id LEFT JOIN satuan s ON s.id=i.satuan_id LEFT JOIN gudang g ON g.id=i.gudang_id
    ${where} ORDER BY i.nama LIMIT ? OFFSET ?`).all(...params, size, offset);
  const nilaiStok = db.prepare('SELECT COALESCE(SUM(stok*hpp),0) AS v FROM inventaris_item').get().v;
  const low = db.prepare('SELECT COUNT(*) AS c FROM inventaris_item WHERE stok <= stok_min').get().c;
  const serialMap = hitungSerial();
  const ringkas = ontStok.ringkasSerial();
  if (req.query.export === '1') return util.csv(res, 'inventaris.csv',
    ['No', 'Kode', 'Nama', 'Kategori', 'Brand', 'Model', 'Tipe', 'Tracking', 'Stok', 'Satuan', 'HPP', 'Nilai', 'Status'],
    rows.map((i, idx) => [offset + idx + 1, i.kode, i.nama, i.kategori || '', i.brand || '', i.model || '',
      i.tracking === 'serial' ? 'Aset' : 'Consumable', i.tracking === 'serial' ? 'Serial Number' : 'Quantity',
      i.stok, i.satuan || '', i.hpp, i.stok * i.hpp, Number(i.aktif) ? 'Aktif' : 'Nonaktif']));
  const body = `
  ${tabsBar(res, 'barang')}
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari kode / nama / serial…">
      <select class="input" name="kategori"><option value="">Semua kategori</option>${master().kategori.map(k => `<option value="${k.id}"${String(kategori) === String(k.id) ? ' selected' : ''}>${ui.esc(k.nama)}</option>`).join('')}</select>
      <select class="input" name="tracking"><option value="">Semua tracking</option>
        <option value="serial"${tracking === 'serial' ? ' selected' : ''}>Serial Number</option>
        <option value="quantity"${tracking === 'quantity' ? ' selected' : ''}>Quantity</option></select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="?export=1">${ui.icon('download', 15)} Export</a>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/inventaris/stok-awal">${ui.icon('wallet', 15)} Stok awal</a>
      <a class="btn btn-primary" href="${res.locals.base}/admin/inventaris/baru">${ui.icon('plus', 16)} Barang</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Jenis barang', ui.num(total), { icon: 'box', color: '#0ea5e9', foot: `${ui.num(db.prepare("SELECT COUNT(*) AS c FROM inventaris_item WHERE tracking='serial'").get().c)} aset berserial` })}
    ${ui.statCard('Nilai stok', ui.rp(nilaiStok), { icon: 'wallet', color: '#14b8a6' })}
    ${ui.statCard('Aset tersedia', ui.num(ringkas.tersedia), { icon: 'router', color: '#f59e0b', foot: `${ui.num(ringkas.terpasang)} terpasang di pelanggan` })}
    ${ui.statCard('Stok menipis', ui.num(low), { icon: 'warning', color: '#ef4444' })}
  </div>
  <section class="card"><div class="card-body flush">
    ${ui.tabel([
    { label: 'No', cls: 'num' }, { label: 'Kode' }, { label: 'Nama' }, { label: 'Kategori' }, { label: 'Brand/Model' },
    { label: 'Tipe' }, { label: 'Tracking' }, { label: 'Stok' }, { label: 'Status' }, { label: 'Aksi', cls: 'act-cell' }],
    rows.map((i, idx) => {
      const sn = serialMap[i.id] || { tersedia: 0, terpasang: 0 };
      return {
        cells: [
          { html: String(offset + idx + 1), cls: 'num' },
          { html: `<span class="mono">${ui.esc(i.kode)}</span>` },
          { html: `<a href="${res.locals.base}/admin/inventaris/${i.id}">${ui.esc(i.nama)}</a>${Number(i.is_ont) ? ' ' + ui.badge('ONT', 'sky') : ''}<span class="sub">${ui.esc(i.gudang || i.lokasi || '')}</span>` },
          { html: ui.esc(i.kategori || '-') },
          { html: ui.esc(i.brand || '-') + (i.model ? `<span class="sub">${ui.esc(i.model)}</span>` : '') },
          { html: tipeBadge(i.tracking) },
          { html: trackingBadge(i.tracking) },
          {
            html: `<strong style="color:${i.stok <= i.stok_min ? 'var(--danger)' : 'inherit'}">${ui.num(i.stok, 2)}</strong> <span class="muted small">${ui.esc(i.satuan || '')}</span>
              ${i.tracking === 'serial' ? `<span class="sub">serial: ${ui.num(sn.tersedia)} tersedia · ${ui.num(sn.terpasang)} terpasang</span>` : ''}`, cls: 'num'
          },
          { html: Number(i.aktif) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate') },
          { html: ui.actions(res, `/admin/inventaris/${i.id}`, `/admin/inventaris/${i.id}/edit`, `/admin/inventaris/${i.id}/hapus`, i.id, res.locals.csrf), cls: 'act-cell' }
        ]
      };
    }), { empty: 'Belum ada barang. Tambahkan item inventaris pertama.' })}
    ${ui.pager(res, '/admin/inventaris', page, Math.ceil(total / size), { q, kategori, tracking, ont: hanyaOnt ? '1' : '' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Inventaris', subtitle: 'Item barang & stok', body }));
});

r.get('/inventaris/baru', auth.guard('inventaris'), (req, res) => res.send(formItem(res, {})));

r.post('/inventaris', auth.guard('inventaris'), (req, res) => {
  const b = req.body;
  if (!b.kode || !b.nama) return res.send(formItem(res, b, 'Kode dan nama barang wajib diisi.'));
  /* Tolak barang ganda: kode, nama, dan serial barang tidak boleh sama. */
  const dupItem = require('../lib/duplikat').periksa('inventaris_item',
    { kode: b.kode, nama: b.nama, serial: b.serial }, { id: util.toInt(b.id) || 0 });
  if (dupItem) return res.send(formItem(res, b, dupItem.pesan, dupItem.href));
  const isOnt = b.is_ont ? 1 : 0;
  const tracking = isOnt || b.tracking === 'serial' ? 'serial' : 'quantity';
  const serials = tracking === 'serial' ? daftarSerialBody(b) : [];
  const stokAwal = tracking === 'serial' && serials.length ? serials.length : util.toNum(b.stok_awal);
  let info;
  try {
    info = db.prepare(`INSERT INTO inventaris_item (kode, nama, kategori_id, brand_id, model_id, satuan_id, gudang_id, serial,
      tracking, stok_awal, stok, stok_min, hpp, harga_jual, lokasi, is_ont, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      b.kode, b.nama, b.kategori_id || null, b.brand_id || null, b.model_id || null, b.satuan_id || null, b.gudang_id || null,
      String(b.serial || '').trim() || (serials.length === 1 ? serials[0] : ''),
      tracking, tracking === 'serial' ? 0 : stokAwal, tracking === 'serial' ? 0 : stokAwal, util.toNum(b.stok_min),
      util.toInt(b.hpp), util.toInt(b.harga_jual), b.lokasi || '', isOnt, nowISO());
  } catch (err) {
    return res.send(formItem(res, b, /UNIQUE/.test(err.message) ? `Kode barang ${b.kode} sudah dipakai.` : 'Gagal menyimpan: ' + err.message));
  }
  const itemId = info.lastInsertRowid;
  if (tracking === 'serial') {
    if (serials.length) {
      ontStok.tambahSerial(itemId, serials, req.user.nama, {
        tanggal: ui.today(), gudang_id: b.gudang_id || null, ref: 'stok-awal', keterangan: 'Stok awal barang'
      });
    }
  } else if (stokAwal) {
    db.prepare(`INSERT INTO stok_mutasi (item_id, tanggal, tipe, jumlah, gudang_id, ref, keterangan, user_nama, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(itemId, ui.today(), 'masuk', stokAwal, b.gudang_id || null,
      'stok-awal', 'Stok awal barang', req.user.nama, nowISO());
  }
  auth.audit(req, 'tambah barang', 'inventaris', itemId, `${b.kode} ${b.nama}`);
  auth.go(res, `/admin/inventaris/${itemId}`, tracking === 'serial' && serials.length
    ? `Barang ditambahkan dengan ${serials.length} serial number.`
    : 'Barang ditambahkan.');
});

r.get('/inventaris/:id(\\d+)/edit', auth.guard('inventaris'), (req, res) => {
  const d = db.prepare('SELECT * FROM inventaris_item WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/inventaris', '', 'Barang tidak ditemukan.');
  res.send(formItem(res, d));
});

r.post('/inventaris/:id(\\d+)', auth.guard('inventaris'), (req, res) => {
  const d = db.prepare('SELECT * FROM inventaris_item WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/inventaris', '', 'Barang tidak ditemukan.');
  const b = req.body;
  const isOnt = b.is_ont ? 1 : 0;
  const tracking = isOnt || b.tracking === 'serial' ? 'serial' : 'quantity';
  const kode = b.kode || d.kode;
  /* Tolak barang ganda pada edit: kode, nama, dan serial tidak boleh sama. */
  const dupItemEdit = require('../lib/duplikat').periksa('inventaris_item',
    { kode, nama: b.nama || d.nama, serial: b.serial }, { id: d.id });
  if (dupItemEdit) return res.send(formItem(res, { ...d, ...b }, dupItemEdit.pesan, dupItemEdit.href));
  db.prepare(`UPDATE inventaris_item SET kode=?, nama=?, kategori_id=?, brand_id=?, model_id=?, satuan_id=?, gudang_id=?, serial=?,
    tracking=?, stok_min=?, hpp=?, harga_jual=?, lokasi=?, is_ont=?, aktif=? WHERE id=?`).run(
    kode, b.nama || d.nama, b.kategori_id || null, b.brand_id || null, b.model_id || null, b.satuan_id || null,
    b.gudang_id || null, b.serial || d.serial || '', tracking, util.toNum(b.stok_min), util.toInt(b.hpp), util.toInt(b.harga_jual),
    b.lokasi || '', isOnt, b.aktif ? 1 : 0, d.id);
  auth.audit(req, 'ubah barang', 'inventaris', d.id, b.nama || d.nama);
  auth.go(res, `/admin/inventaris/${d.id}`, 'Barang diperbarui.');
});

r.post('/inventaris/:id(\\d+)/hapus', auth.guard('inventaris'), (req, res) => {
  const d = db.prepare('SELECT * FROM inventaris_item WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/inventaris', '', 'Barang tidak ditemukan.');
  const terpasang = db.prepare("SELECT COUNT(*) AS c FROM inventaris_serial WHERE item_id=? AND status='terpasang'").get(d.id).c;
  if (terpasang) return auth.go(res, `/admin/inventaris/${d.id}`, '', `Tidak bisa dihapus: ${terpasang} serial masih terpasang di pelanggan. Lepas dulu.`);
  db.prepare('DELETE FROM inventaris_serial WHERE item_id=?').run(d.id);
  db.prepare('DELETE FROM stok_mutasi WHERE item_id=?').run(d.id);
  db.prepare('UPDATE pickup SET item_id=NULL WHERE item_id=?').run(d.id);
  db.prepare('DELETE FROM inventaris_item WHERE id=?').run(d.id);
  auth.audit(req, 'hapus barang', 'inventaris', d.id, d.nama);
  auth.go(res, '/admin/inventaris', 'Barang dihapus.');
});

r.get('/inventaris/:id(\\d+)', auth.guard('inventaris'), (req, res) => {
  const d = db.prepare(`SELECT i.*, k.nama AS kategori, b.nama AS brand, m.nama AS model, s.nama AS satuan, g.nama AS gudang
    FROM inventaris_item i LEFT JOIN kategori_barang k ON k.id=i.kategori_id LEFT JOIN brand b ON b.id=i.brand_id
    LEFT JOIN model_barang m ON m.id=i.model_id LEFT JOIN satuan s ON s.id=i.satuan_id LEFT JOIN gudang g ON g.id=i.gudang_id
    WHERE i.id=?`).get(req.params.id);
  if (!d) return auth.go(res, '/admin/inventaris', '', 'Barang tidak ditemukan.');
  const kartu = db.prepare('SELECT * FROM stok_mutasi WHERE item_id=? ORDER BY tanggal, id').all(d.id);
  let saldo = 0;
  const baris = kartu.map(k => { saldo += k.tipe === 'masuk' ? k.jumlah : (k.tipe === 'keluar' ? -k.jumlah : 0); return { ...k, saldo }; });
  const pickups = db.prepare('SELECT p.*, c.nama AS pelanggan FROM pickup p LEFT JOIN pelanggan c ON c.id=p.pelanggan_id WHERE p.item_id=? ORDER BY p.id DESC').all(d.id);
  const serials = d.tracking === 'serial' ? ontStok.serialBarang(d.id) : [];
  const jmlTersedia = serials.filter(s => s.status === 'tersedia').length;
  const jmlTerpasang = serials.filter(s => s.status === 'terpasang').length;
  const body = `${tabsBar(res, 'barang')}
  <div class="row between" style="margin-bottom:16px"><div><h2 style="font-size:19px">${ui.esc(d.nama)}</h2>
    <p class="muted small mono">${ui.esc(d.kode)} · ${ui.esc(d.serial || 'tanpa serial')} · ${d.tracking === 'serial' ? 'Serial Number' : 'Quantity'}</p></div>
    <div class="row"><a class="btn btn-ghost" href="${res.locals.base}/admin/inventaris/${d.id}/edit">${ui.icon('edit', 15)} Edit</a>
      ${d.tracking === 'serial' ? `<a class="btn btn-ghost" href="${res.locals.base}/admin/inventaris/serial?item=${d.id}">${ui.icon('router', 15)} Serial number</a>` : ''}
      <a class="btn btn-primary" href="${res.locals.base}/admin/inventaris/mutasi?item=${d.id}">${ui.icon('refresh', 15)} Mutasi stok</a></div></div>
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Stok saat ini', ui.num(d.stok, 2) + ' ' + (d.satuan || ''), { icon: 'box', color: '#0ea5e9', foot: 'minimum ' + ui.num(d.stok_min) })}
    ${ui.statCard('Serial tersedia', ui.num(jmlTersedia), { icon: 'router', color: '#14b8a6', foot: `${ui.num(jmlTerpasang)} terpasang` })}
    ${ui.statCard('HPP', ui.rp(d.hpp), { icon: 'cart', color: '#8b5cf6' })}
    ${ui.statCard('Nilai stok', ui.rp(d.stok * d.hpp), { icon: 'wallet', color: '#f59e0b' })}
  </div>
  ${d.tracking === 'serial' ? `<section class="card" style="margin-bottom:20px"><header class="card-head"><div><h2>Aset Serial Number</h2>
      <p>${serials.length} serial terdaftar</p></div><a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/inventaris/serial?item=${d.id}">Kelola →</a></header>
    <div class="card-body flush">${ui.tabel([{ label: 'Serial' }, { label: 'Status' }, { label: 'Pelanggan / layanan' }, { label: 'Masuk' }, { label: 'Terpasang' }],
    serials.map(s => ({
      cells: [{ html: `<span class="mono">${ui.esc(s.serial)}</span>` },
      { html: s.status === 'terpasang' ? ui.badge('terpasang', 'amber') : ui.badge('tersedia', 'green') },
      { html: s.pelanggan ? `${ui.esc(s.pelanggan)}<span class="sub mono">${ui.esc(s.layanan_kode || '')}</span>` : '-' },
      { html: ui.tgl(s.tanggal_masuk) }, { html: s.tanggal_pakai ? ui.tgl(s.tanggal_pakai) : '-' }]
    })), { empty: 'Belum ada serial terdaftar untuk barang ini.' })}</div></section>` : ''}
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Kartu Stok</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Tipe' }, { label: 'Jumlah', cls: 'num' }, { label: 'Saldo', cls: 'num' },
    { label: 'Petugas' }, { label: 'Keterangan' }],
    baris.map(k => ({
      cells: [{ html: ui.tgl(k.tanggal) },
      { html: ui.badge(k.tipe, k.tipe === 'masuk' ? 'green' : k.tipe === 'keluar' ? 'red' : 'slate') },
      { html: ui.num(k.jumlah, 2), cls: 'num' }, { html: ui.num(k.saldo, 2), cls: 'num' },
      { html: k.petugas ? ui.esc(k.petugas) : '<span class="muted small">—</span>' },
      { html: `${ui.esc(k.keterangan || '-')}<span class="sub">${ui.esc(k.ref || '')} · dicatat ${ui.esc(k.user_nama || '')}</span>` }]
    })), { empty: 'Belum ada mutasi.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Info Barang</h2></div></header><div class="card-body">
      <div class="kv"><span class="k">Tipe</span><span class="v">${tipeBadge(d.tracking)}</span></div>
      <div class="kv"><span class="k">Kategori</span><span class="v">${ui.esc(d.kategori || '-')}</span></div>
      <div class="kv"><span class="k">Brand / model</span><span class="v">${ui.esc(d.brand || '-')} / ${ui.esc(d.model || '-')}</span></div>
      <div class="kv"><span class="k">Gudang</span><span class="v">${ui.esc(d.gudang || '-')}</span></div>
      <div class="kv"><span class="k">Lokasi</span><span class="v">${ui.esc(d.lokasi || '-')}</span></div>
      <div class="kv"><span class="k">Stok awal</span><span class="v">${ui.num(d.stok_awal, 2)}</span></div>
      <div class="kv"><span class="k">Harga jual</span><span class="v">${ui.rp(d.harga_jual)}</span></div>
      <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">Follow-up pickup</h4>
      ${pickups.length ? pickups.map(p => `<div class="kv"><span class="k">${ui.esc(p.pelanggan || '-')} · ${ui.num(p.jumlah)}</span><span class="v">${ui.badge(p.status, p.status === 'diambil' ? 'green' : 'amber')}</span></div>`).join('') : '<p class="muted small">Belum ada permintaan pickup.</p>'}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Detail Barang', subtitle: d.kode, body }));
});

/* ------------------------------------------------- aset serial number */

r.get('/inventaris/serial', auth.guard('inventaris'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const itemFilter = req.query.item || '';
  const status = ['tersedia', 'terpasang'].includes(req.query.status) ? req.query.status : '';
  let where = ' WHERE 1=1';
  const params = [];
  if (itemFilter) { where += ' AND s.item_id = ?'; params.push(itemFilter); }
  if (status) { where += ' AND s.status = ?'; params.push(status); }
  if (q) { where += ' AND (s.serial LIKE ? OR i.nama LIKE ? OR i.kode LIKE ? OR p.nama LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  const rows = db.prepare(`SELECT s.*, i.kode AS kode_barang, i.nama AS barang, i.hpp, i.is_ont,
      k.nama AS kategori, g.nama AS gudang, sa.nama AS satuan,
      COALESCE(p.nama, pl.nama) AS pelanggan, l.kode AS layanan_kode, l.id AS layanan_id
    FROM inventaris_serial s JOIN inventaris_item i ON i.id = s.item_id
    LEFT JOIN kategori_barang k ON k.id = i.kategori_id
    LEFT JOIN gudang g ON g.id = s.gudang_id
    LEFT JOIN satuan sa ON sa.id = i.satuan_id
    LEFT JOIN layanan l ON l.id = s.layanan_id
    LEFT JOIN pelanggan p ON p.id = s.pelanggan_id
    LEFT JOIN pelanggan pl ON pl.id = l.pelanggan_id
    ${where} ORDER BY CASE s.status WHEN 'tersedia' THEN 0 ELSE 1 END, i.nama, s.serial LIMIT 500`).all(...params);
  const ringkas = ontStok.ringkasSerial();
  const items = db.prepare("SELECT id, kode, nama, stok, satuan_id FROM inventaris_item WHERE tracking = 'serial' ORDER BY nama").all();
  const statusTersedia = db.prepare("SELECT COUNT(*) AS c FROM inventaris_serial WHERE status='tersedia'").get().c;

  if (req.query.export === '1') return util.csv(res, 'aset-serial.csv',
    ['Serial', 'Kode barang', 'Barang', 'Kategori', 'Status', 'Pelanggan', 'Layanan', 'Gudang', 'Masuk', 'Terpasang'],
    rows.map(s => [s.serial, s.kode_barang, s.barang, s.kategori || '', s.status, s.pelanggan || '', s.layanan_kode || '',
      s.gudang || '', s.tanggal_masuk || '', s.tanggal_pakai || '']));

  const body = `${tabsBar(res, 'serial')}
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari serial / barang / pelanggan…">
      <select class="input" name="item"><option value="">Semua barang</option>${items.map(i => `<option value="${i.id}"${String(itemFilter) === String(i.id) ? ' selected' : ''}>${ui.esc(i.kode)} — ${ui.esc(i.nama)}</option>`).join('')}</select>
      <select class="input" name="status"><option value="">Semua status</option>
        <option value="tersedia"${status === 'tersedia' ? ' selected' : ''}>Tersedia</option>
        <option value="terpasang"${status === 'terpasang' ? ' selected' : ''}>Terpasang</option></select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="?export=1">${ui.icon('download', 15)} Export</a>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/inventaris/baru">${ui.icon('plus', 15)} Barang baru</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Total serial', ui.num(ringkas.total), { icon: 'box', color: '#0ea5e9' })}
    ${ui.statCard('Tersedia', ui.num(ringkas.tersedia), { icon: 'router', color: '#16a34a' })}
    ${ui.statCard('Terpasang', ui.num(ringkas.terpasang), { icon: 'user', color: '#f59e0b' })}
    ${ui.statCard('Nilai terpasang', ui.rp(ringkas.nilai_terpasang), { icon: 'wallet', color: '#8b5cf6', foot: `${ui.num(statusTersedia)} unit siap pakai` })}
  </div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Aset Serial Number</h2><p>${rows.length} unit ditampilkan · setiap serial terhubung ke data pelanggan</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Serial' }, { label: 'Barang' }, { label: 'Kategori' }, { label: 'Status' }, { label: 'Pelanggan / layanan' }, { label: 'Gudang' }, { label: 'Terpasang' }, { label: 'Aksi', cls: 'act-cell' }],
    rows.map(s => ({
      cells: [
        { html: `<span class="mono">${ui.esc(s.serial)}</span>${Number(s.is_ont) ? ' ' + ui.badge('ONT', 'sky') : ''}` },
        { html: `<a href="${res.locals.base}/admin/inventaris/${s.item_id}">${ui.esc(s.barang)}</a><span class="sub mono">${ui.esc(s.kode_barang)}</span>` },
        { html: ui.esc(s.kategori || '-') },
        { html: s.status === 'terpasang' ? ui.badge('terpasang', 'amber') : ui.badge('tersedia', 'green') },
        { html: s.pelanggan ? `${ui.esc(s.pelanggan)}<span class="sub mono">${ui.esc(s.layanan_kode || '')}</span>` : '<span class="muted small">belum dipakai</span>' },
        { html: ui.esc(s.gudang || '-') },
        { html: s.tanggal_pakai ? ui.tgl(s.tanggal_pakai) : '-' },
        {
          html: `<div class="acts">${s.layanan_id ? `<a class="act" href="${res.locals.base}/admin/layanan/${s.layanan_id}" title="Buka layanan">${ui.icon('eye', 15)}</a>` : ''}
            <form method="post" action="${res.locals.base}/admin/inventaris/serial/${s.id}/${s.status === 'terpasang' ? 'lepas' : 'hapus'}" class="inline"
              ${s.status === 'terpasang' ? '' : `data-confirm="Hapus serial ${ui.esc(s.serial)} dari stok?"`}>
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act ${s.status === 'terpasang' ? '' : 'danger'}" type="submit" title="${s.status === 'terpasang' ? 'Lepas ke stok' : 'Hapus serial'}">
                ${ui.icon(s.status === 'terpasang' ? 'refresh' : 'trash', 15)}</button></form></div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada serial number terdaftar.' })}</div></section>
    <section class="card"><header class="card-head"><div><h2>Tambah Serial Number</h2><p>Stok bertambah otomatis</p></div></header><div class="card-body">
      ${items.length ? `<form method="post" action="${res.locals.base}/admin/inventaris/serial">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Barang', ui.select('item_id', items.map(i => [i.id, `${i.kode} — ${i.nama} (stok ${i.stok})`]), itemFilter, { required: true, placeholder: 'Pilih barang' }))}
          ${ui.fld('Daftar serial', ui.textarea('serials', '', { rows: 6, placeholder: 'SN0001\nSN0002\nSN0003' }), 'Satu serial per baris.')}
          ${ui.fld('Gudang', ui.select('gudang_id', master().gudang.map(g => [g.id, g.nama]), '', { placeholder: '—' }))}
          ${ui.fld('Tanggal masuk', ui.input('tanggal', ui.today(), { type: 'date' }))}
          ${ui.fld('Keterangan', ui.input('keterangan', '', { placeholder: 'pengadaan / retur / pindahan' }))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:14px">${ui.icon('plus', 16)} Tambah ke stok</button>
      </form>
      <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)}<span>Serial yang dipakai pada data pelanggan baru otomatis berstatus <strong>terpasang</strong> dan hilang dari daftar stok tersedia.</span></div>`
    : `<div class="empty-card" style="padding:16px"><p class="muted small">Belum ada barang dengan tracking Serial Number.</p>
        <a class="btn btn-primary" href="${res.locals.base}/admin/inventaris/baru">${ui.icon('plus', 15)} Buat barang aset</a></div>`}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Aset Serial Number', subtitle: 'Stok per unit aset', body }));
});

r.post('/inventaris/serial', auth.guard('inventaris'), (req, res) => {
  const b = req.body;
  const daftar = String(b.serials || '').split(/[\r\n,;]+/).map(s => s.trim()).filter(Boolean);
  if (!b.item_id) return auth.go(res, '/admin/inventaris/serial', '', 'Pilih barang terlebih dahulu.');
  if (!daftar.length) return auth.go(res, '/admin/inventaris/serial', '', 'Daftar serial masih kosong.');
  const hasil = ontStok.tambahSerial(b.item_id, daftar, req.user.nama, {
    tanggal: b.tanggal || ui.today(), gudang_id: b.gudang_id || null, keterangan: b.keterangan || ''
  });
  auth.audit(req, 'tambah serial', 'inventaris', b.item_id, daftar.join(', ').slice(0, 200));
  auth.go(res, `/admin/inventaris/serial?item=${b.item_id}`, hasil.ok ? hasil.message : '', hasil.ok ? '' : hasil.message);
});

r.post('/inventaris/serial/:id(\\d+)/lepas', auth.guard('inventaris'), (req, res) => {
  const hasil = ontStok.lepasSerialById(req.params.id, req.user.nama);
  auth.audit(req, 'lepas serial', 'inventaris', req.params.id, hasil.message);
  auth.go(res, '/admin/inventaris/serial', hasil.ok ? hasil.message : '', hasil.ok ? '' : hasil.message);
});

r.post('/inventaris/serial/:id(\\d+)/hapus', auth.guard('inventaris'), (req, res) => {
  const hasil = ontStok.hapusSerial(req.params.id, req.user.nama);
  auth.audit(req, 'hapus serial', 'inventaris', req.params.id, hasil.message);
  auth.go(res, '/admin/inventaris/serial', hasil.ok ? hasil.message : '', hasil.ok ? '' : hasil.message);
});

/* ------------------------------------------------------------ stok awal */

r.get('/inventaris/stok-awal', auth.guard('inventaris'), (req, res) => {
  const items = db.prepare(`SELECT i.*, s.nama AS satuan, g.nama AS gudang, k.nama AS kategori FROM inventaris_item i
    LEFT JOIN satuan s ON s.id = i.satuan_id LEFT JOIN gudang g ON g.id = i.gudang_id
    LEFT JOIN kategori_barang k ON k.id = i.kategori_id ORDER BY i.nama`).all();
  const masuk = db.prepare(`SELECT item_id, COALESCE(SUM(jumlah),0) AS n FROM stok_mutasi WHERE tipe='masuk' GROUP BY item_id`).all();
  const keluar = db.prepare(`SELECT item_id, COALESCE(SUM(jumlah),0) AS n FROM stok_mutasi WHERE tipe='keluar' GROUP BY item_id`).all();
  const mapMasuk = {}; masuk.forEach(x => { mapMasuk[x.item_id] = x.n; });
  const mapKeluar = {}; keluar.forEach(x => { mapKeluar[x.item_id] = x.n; });
  const totalNilai = items.reduce((s, i) => s + i.stok * i.hpp, 0);
  const body = `${tabsBar(res, 'stok-awal')}
  ${ui.toolbar(`<div class="row" style="gap:8px"><span class="small muted">Nilai stok berjalan ${ui.rp(totalNilai)}</span><span class="spacer"></span>
    <a class="btn btn-ghost" href="${res.locals.base}/admin/inventaris/mutasi">${ui.icon('refresh', 15)} Mutasi stok</a>
    <button class="btn btn-ghost" type="button" data-print>${ui.icon('printer', 15)} Cetak</button></div>`)}
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Stok Awal &amp; Stok Berjalan</h2><p>Nilai stok awal (masuk) vs terpakai</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'No', cls: 'num' }, { label: 'Kode' }, { label: 'Barang' }, { label: 'Tipe' }, { label: 'Stok awal', cls: 'num' },
    { label: 'Masuk', cls: 'num' }, { label: 'Keluar', cls: 'num' }, { label: 'Stok akhir', cls: 'num' }, { label: 'Nilai', cls: 'num' }],
    items.map((i, idx) => ({
      cells: [{ html: String(idx + 1), cls: 'num' },
      { html: `<span class="mono">${ui.esc(i.kode)}</span>` },
      { html: `<a href="${res.locals.base}/admin/inventaris/${i.id}">${ui.esc(i.nama)}</a><span class="sub">${ui.esc(i.gudang || '')}</span>` },
      { html: tipeBadge(i.tracking) },
      { html: ui.num(i.stok_awal, 2), cls: 'num' },
      { html: ui.num(mapMasuk[i.id] || 0, 2), cls: 'num' },
      { html: ui.num(mapKeluar[i.id] || 0, 2), cls: 'num' },
      { html: `<strong>${ui.num(i.stok, 2)}</strong> <span class="muted small">${ui.esc(i.satuan || '')}</span>`, cls: 'num' },
      { html: ui.rp(i.stok * i.hpp), cls: 'num' }]
    })), { empty: 'Belum ada barang.' })}</div></section>
    <section class="card"><header class="card-head"><div><h2>Catat Stok Awal</h2><p>Menambah stok masuk</p></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/inventaris/stok-awal">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Barang', ui.select('item_id', items.map(i => [i.id, `${i.kode} — ${i.nama} (stok ${i.stok})`]), '', { required: true, placeholder: 'Pilih barang' }))}
          ${ui.fld('Tanggal', ui.input('tanggal', ui.today(), { type: 'date', required: true }))}
          ${ui.fld('Jumlah', ui.input('jumlah', '', { type: 'number', step: '0.01', min: 0.01, required: true }))}
          ${ui.fld('Gudang', ui.select('gudang_id', master().gudang.map(g => [g.id, g.nama]), '', { placeholder: '—' }))}
          ${ui.fld('Keterangan', ui.input('keterangan', 'Stok awal', {}))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:14px">${ui.icon('check', 16)} Simpan stok awal</button>
      </form>
      <div class="alert info" style="margin-top:14px">${ui.icon('info', 17)}<span>Untuk barang bertracking Serial Number, gunakan halaman <a href="${res.locals.base}/admin/inventaris/serial">Aset Serial Number</a> agar tiap unit punya nomor unik.</span></div>
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Stok Awal', subtitle: 'Modal awal persediaan', body }));
});

r.post('/inventaris/stok-awal', auth.guard('inventaris'), (req, res) => {
  const b = req.body;
  const item = db.prepare('SELECT * FROM inventaris_item WHERE id=?').get(b.item_id);
  if (!item) return auth.go(res, '/admin/inventaris/stok-awal', '', 'Barang tidak ditemukan.');
  const jumlah = util.toNum(b.jumlah);
  if (!jumlah) return auth.go(res, '/admin/inventaris/stok-awal', '', 'Jumlah wajib diisi.');
  const stokBaru = Number(item.stok) + jumlah;
  db.prepare('UPDATE inventaris_item SET stok=?, stok_awal=? WHERE id=?')
    .run(stokBaru, Number(item.stok_awal || 0) + jumlah, item.id);
  db.prepare(`INSERT INTO stok_mutasi (item_id, tanggal, tipe, jumlah, gudang_id, ref, keterangan, user_nama, created_at)
    VALUES (?,?, 'masuk', ?, ?, 'stok-awal', ?, ?, ?)`).run(item.id, b.tanggal || ui.today(), jumlah,
    b.gudang_id || null, b.keterangan || 'Stok awal', req.user.nama, nowISO());
  auth.audit(req, 'stok awal', 'inventaris', item.id, `${item.nama} +${jumlah}`);
  auth.go(res, '/admin/inventaris/stok-awal', `Stok awal ${item.nama} ditambah ${jumlah} → ${stokBaru}.`);
});

/* --------------------------------------------------------- mutasi stok */

r.get('/inventaris/mutasi', auth.guard('inventaris'), (req, res) => {
  const itemFilter = req.query.item || '';
  const rows = db.prepare(`SELECT m.*, i.nama AS barang, i.kode AS kode_barang, s.nama AS satuan, g.nama AS gudang
    FROM stok_mutasi m JOIN inventaris_item i ON i.id=m.item_id LEFT JOIN satuan s ON s.id=i.satuan_id
    LEFT JOIN gudang g ON g.id=m.gudang_id ${itemFilter ? 'WHERE m.item_id=?' : ''} ORDER BY m.tanggal DESC, m.id DESC LIMIT 200`).all(...(itemFilter ? [itemFilter] : []));
  const m = master();
  const items = db.prepare('SELECT id, kode, nama, stok, satuan_id FROM inventaris_item ORDER BY nama').all();
  const body = `${tabsBar(res, 'mutasi')}
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Mutasi Stok</h2><p>${rows.length} transaksi</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Barang' }, { label: 'Tipe' }, { label: 'Jumlah', cls: 'num' }, { label: 'Gudang' },
    { label: 'Petugas pengambil' }, { label: 'Keterangan' }],
    rows.map(x => ({
      cells: [{ html: ui.tgl(x.tanggal) },
      { html: `<a href="${res.locals.base}/admin/inventaris/${x.item_id}">${ui.esc(x.barang)}</a><span class="sub mono">${ui.esc(x.kode_barang)}</span>` },
      { html: ui.badge(x.tipe, x.tipe === 'masuk' ? 'green' : x.tipe === 'keluar' ? 'red' : x.tipe === 'opname' ? 'violet' : 'sky') },
      { html: `${x.tipe === 'keluar' ? '−' : '+'}${ui.num(x.jumlah, 2)} ${ui.esc(x.satuan || '')}`, cls: 'num' },
      { html: ui.esc(x.gudang || '-') },
      // Nama petugas yang mengambil/mengeluarkan barang (diisi saat catat mutasi).
      { html: x.petugas ? `<strong>${ui.esc(x.petugas)}</strong>` : '<span class="muted small">—</span>' },
      { html: `${ui.esc(x.keterangan || '-')}<span class="sub">${ui.esc(x.ref || '')} · dicatat ${ui.esc(x.user_nama || '')}</span>` }]
    })), { empty: 'Belum ada mutasi stok.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Catat Mutasi</h2></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/inventaris/mutasi">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Barang', ui.select('item_id', items.map(i => [i.id, `${i.nama} (stok ${i.stok})`]), itemFilter, { required: true, placeholder: 'Pilih barang' }))}
          ${ui.fld('Tanggal', ui.input('tanggal', ui.today(), { type: 'date', required: true }))}
          ${ui.fld('Tipe', ui.select('tipe', [['masuk', 'Masuk'], ['keluar', 'Keluar'], ['opname', 'Opname (set stok)'], ['pindah', 'Pindah gudang']], 'masuk'))}
          ${ui.fld('Jumlah', ui.input('jumlah', '', { type: 'number', step: '0.01', min: 0.01, required: true }))}
          ${ui.fld('Gudang', ui.select('gudang_id', m.gudang.map(g => [g.id, g.nama]), '', { placeholder: '—' }))}
          ${ui.fld('Nama petugas pengambil', ui.input('petugas', '', { placeholder: 'cth. Teja (teknisi)' }),
    'Diisi saat barang <strong>keluar</strong> / diambil petugas. Ikut tercatat di mutasi & kartu stok.')}
          ${ui.fld('Referensi', ui.input('ref', '', { placeholder: 'no. surat jalan / PO' }))}
          ${ui.fld('Keterangan', ui.input('keterangan', ''))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:14px">${ui.icon('check', 16)} Simpan mutasi</button>
      </form></div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Mutasi Stok', subtitle: 'Barang masuk, keluar & opname', body }));
});

r.post('/inventaris/mutasi', auth.guard('inventaris'), (req, res) => {
  const b = req.body;
  const item = db.prepare('SELECT * FROM inventaris_item WHERE id=?').get(b.item_id);
  if (!item) return auth.go(res, '/admin/inventaris/mutasi', '', 'Barang tidak ditemukan.');
  const jumlah = util.toNum(b.jumlah);
  if (!jumlah) return auth.go(res, '/admin/inventaris/mutasi', '', 'Jumlah wajib diisi.');
  const tipe = ['masuk', 'keluar', 'opname', 'pindah'].includes(b.tipe) ? b.tipe : 'masuk';
  let stokBaru = item.stok;
  if (tipe === 'masuk') stokBaru += jumlah;
  else if (tipe === 'keluar') stokBaru -= jumlah;
  else if (tipe === 'opname') stokBaru = jumlah;
  if (stokBaru < 0) return auth.go(res, '/admin/inventaris/mutasi', '', `Stok tidak cukup. Stok ${item.nama} saat ini ${item.stok}.`);
  db.prepare('UPDATE inventaris_item SET stok=? WHERE id=?').run(stokBaru, item.id);
  /* Petugas pengambil barang dicatat terpisah dari akun yang menginput, supaya
     jelas siapa yang membawa barang keluar gudang. Bila dikosongkan pada mutasi
     keluar, dipakai nama pengguna yang mencatat (jangan kosong tanpa keterangan). */
  const petugas = String(b.petugas || '').trim().slice(0, 120)
    || (tipe === 'keluar' || tipe === 'pindah' ? String(req.user.nama || '') : '');
  db.prepare(`INSERT INTO stok_mutasi (item_id, tanggal, tipe, jumlah, gudang_id, ref, keterangan, user_nama, petugas, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(item.id, b.tanggal || ui.today(), tipe, jumlah, b.gudang_id || null, b.ref || '',
    b.keterangan || '', req.user.nama, petugas, nowISO());
  auth.audit(req, 'mutasi stok', 'inventaris', item.id,
    `${item.nama} ${tipe} ${jumlah} → ${stokBaru}${petugas ? ` · petugas ${petugas}` : ''}`);
  auth.go(res, `/admin/inventaris/${item.id}`,
    `Stok ${item.nama} diperbarui menjadi ${stokBaru}.${petugas ? ` Petugas pengambil: ${petugas}.` : ''}`);
});

r.get('/inventaris/kartu', auth.guard('inventaris'), (req, res) => {
  const items = db.prepare('SELECT id, kode, nama, stok FROM inventaris_item ORDER BY nama').all();
  const itemId = req.query.item || (items[0] ? items[0].id : '');
  const item = itemId ? db.prepare('SELECT * FROM inventaris_item WHERE id=?').get(itemId) : null;
  let baris = [];
  if (item) {
    let saldo = 0;
    baris = db.prepare('SELECT * FROM stok_mutasi WHERE item_id=? ORDER BY tanggal, id').all(item.id).map(k => {
      saldo += k.tipe === 'masuk' ? k.jumlah : (k.tipe === 'keluar' ? -k.jumlah : 0);
      return { ...k, saldo };
    });
  }
  const body = `${tabsBar(res, 'kartu')}
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <select class="input" name="item" data-autosubmit>${items.map(i => `<option value="${i.id}"${String(itemId) === String(i.id) ? ' selected' : ''}>${ui.esc(i.kode)} — ${ui.esc(i.nama)}</option>`).join('')}</select>
      <button class="btn btn-ghost">Tampilkan</button><span class="spacer"></span>
      <button class="btn btn-primary" type="button" data-print>${ui.icon('printer', 15)} Cetak kartu stok</button>
    </form>`)}
  ${item ? `<section class="card"><header class="card-head"><div><h2>Kartu Stok — ${ui.esc(item.nama)}</h2><p class="mono">${ui.esc(item.kode)} · stok ${ui.num(item.stok, 2)}</p></div></header>
    <div class="card-body flush">${ui.tabel([{ label: 'Tanggal' }, { label: 'Tipe' }, { label: 'Masuk', cls: 'num' }, { label: 'Keluar', cls: 'num' },
    { label: 'Saldo', cls: 'num' }, { label: 'Petugas pengambil' }, { label: 'Keterangan' }],
    baris.map(k => ({
      cells: [{ html: ui.tgl(k.tanggal) }, { html: ui.esc(k.tipe) },
      { html: k.tipe === 'masuk' ? ui.num(k.jumlah, 2) : '-', cls: 'num' },
      { html: k.tipe === 'keluar' ? ui.num(k.jumlah, 2) : '-', cls: 'num' },
      { html: ui.num(k.saldo, 2), cls: 'num' },
      { html: k.petugas ? ui.esc(k.petugas) : '<span class="muted small">—</span>' },
      { html: ui.esc(k.keterangan || k.ref || '-') }]
    })), { empty: 'Belum ada mutasi.' })}</div></section>`
    : `<div class="card empty-card"><h3>Belum ada barang</h3><p>Tambahkan item inventaris untuk melihat kartu stok.</p></div>`}`;
  res.send(ui.layoutAdmin(res, { title: 'Kartu Stok', subtitle: 'Riwayat per barang', body }));
});

/* --------------------------------------------------------------- pickup */

r.get('/inventaris/pickup', auth.guard('inventaris'), (req, res) => {
  const rows = db.prepare(`SELECT p.*, c.nama AS pelanggan, i.nama AS barang, u.nama AS teknisi FROM pickup p
    LEFT JOIN pelanggan c ON c.id=p.pelanggan_id LEFT JOIN inventaris_item i ON i.id=p.item_id
    LEFT JOIN users u ON u.id=p.teknisi_id ORDER BY p.id DESC LIMIT 200`).all();
  const m = master();
  const items = db.prepare('SELECT id, nama, stok FROM inventaris_item ORDER BY nama').all();
  const body = `${tabsBar(res, 'pickup')}
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Follow-up Pickup</h2><p>Pengambilan perangkat dari pelanggan</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Pelanggan' }, { label: 'Barang' }, { label: 'Jumlah', cls: 'num' }, { label: 'Teknisi' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
    rows.map(p => ({
      cells: [{ html: ui.tgl(p.tanggal) }, { html: ui.esc(p.pelanggan || '-') }, { html: ui.esc(p.barang || '-') },
      { html: ui.num(p.jumlah, 2), cls: 'num' }, { html: ui.esc(p.teknisi || '-') },
      { html: ui.badge(p.status, p.status === 'diambil' ? 'green' : p.status === 'batal' ? 'slate' : 'amber') },
      {
        html: p.status === 'diminta' ? `<form method="post" action="${res.locals.base}/admin/inventaris/pickup/${p.id}/selesai" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-xs btn-primary">Selesaikan</button></form>` : '-', cls: 'act-cell'
      }]
    })), { empty: 'Belum ada permintaan pickup.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Permintaan Pickup</h2></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/inventaris/pickup">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Pelanggan', ui.select('pelanggan_id', m.pelanggan.map(p => [p.id, `${p.kode} — ${p.nama}`]), '', { placeholder: 'Pilih pelanggan' }))}
          ${ui.fld('Barang', ui.select('item_id', items.map(i => [i.id, `${i.nama} (stok ${i.stok})`]), '', { placeholder: 'Pilih barang' }))}
          ${ui.fld('Jumlah', ui.input('jumlah', '1', { type: 'number', step: '0.01', min: 0.01 }))}
          ${ui.fld('Tanggal', ui.input('tanggal', ui.today(), { type: 'date' }))}
          ${ui.fld('Teknisi', ui.select('teknisi_id', m.users.map(u => [u.id, u.nama]), '', { placeholder: '—' }))}
          ${ui.fld('Catatan', ui.input('catatan', ''))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:14px">Simpan permintaan</button>
      </form></div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Follow-up Pickup', subtitle: 'Pengambilan perangkat', body }));
});

r.post('/inventaris/pickup', auth.guard('inventaris'), (req, res) => {
  const b = req.body;
  if (!b.pelanggan_id || !b.item_id) return auth.go(res, '/admin/inventaris/pickup', '', 'Pelanggan dan barang wajib dipilih.');
  db.prepare(`INSERT INTO pickup (pelanggan_id, item_id, jumlah, tanggal, teknisi_id, status, catatan, created_at)
    VALUES (?,?,?,?,?, 'diminta', ?, ?)`).run(b.pelanggan_id, b.item_id, util.toNum(b.jumlah) || 1, b.tanggal || ui.today(),
    b.teknisi_id || null, b.catatan || '', nowISO());
  auth.go(res, '/admin/inventaris/pickup', 'Permintaan pickup dibuat.');
});

r.post('/inventaris/pickup/:id(\\d+)/selesai', auth.guard('inventaris'), (req, res) => {
  const p = db.prepare('SELECT * FROM pickup WHERE id=?').get(req.params.id);
  if (!p || p.status !== 'diminta') return auth.go(res, '/admin/inventaris/pickup', '', 'Pickup tidak ditemukan atau sudah selesai.');
  const item = db.prepare('SELECT * FROM inventaris_item WHERE id=?').get(p.item_id);
  db.prepare("UPDATE pickup SET status='diambil' WHERE id=?").run(p.id);
  if (item) {
    const stokBaru = item.stok + p.jumlah;
    db.prepare('UPDATE inventaris_item SET stok=? WHERE id=?').run(stokBaru, item.id);
    db.prepare(`INSERT INTO stok_mutasi (item_id, tanggal, tipe, jumlah, ref, keterangan, user_nama, created_at)
      VALUES (?,?, 'masuk', ?, ?, 'Pickup dari pelanggan', ?, ?)`).run(item.id, ui.today(), p.jumlah, `PICKUP-${p.id}`, req.user.nama, nowISO());
  }
  auth.go(res, '/admin/inventaris/pickup', 'Pickup selesai, stok barang ditambah.');
});

/* -------------------------------------------------------------- laporan */

r.get('/inventaris/laporan', auth.guard('inventaris'), (req, res) => {
  const perKategori = db.prepare(`SELECT COALESCE(k.nama,'Tanpa kategori') AS kategori, COUNT(i.id) AS jenis,
      COALESCE(SUM(i.stok),0) AS stok, COALESCE(SUM(i.stok*i.hpp),0) AS nilai
    FROM inventaris_item i LEFT JOIN kategori_barang k ON k.id=i.kategori_id GROUP BY i.kategori_id ORDER BY nilai DESC`).all();
  const low = db.prepare(`SELECT i.*, s.nama AS satuan FROM inventaris_item i LEFT JOIN satuan s ON s.id=i.satuan_id
    WHERE i.stok <= i.stok_min ORDER BY (i.stok - i.stok_min)`).all();
  const mutasi = db.prepare(`SELECT tipe, COUNT(*) AS n, COALESCE(SUM(jumlah),0) AS total FROM stok_mutasi
    WHERE substr(tanggal,1,7)=? GROUP BY tipe`).all(ui.periodeSekarang());
  const totalNilai = perKategori.reduce((s, k) => s + k.nilai, 0);
  const ringkas = ontStok.ringkasSerial();
  if (req.query.export === '1') {
    return util.csv(res, 'laporan-stok.csv', ['Kategori', 'Jenis', 'Stok', 'Nilai'],
      perKategori.map(k => [k.kategori, k.jenis, k.stok, k.nilai]));
  }
  const body = `${tabsBar(res, 'laporan')}
  ${ui.toolbar(`<div class="row" style="gap:8px"><span class="small muted">Nilai total stok ${ui.rp(totalNilai)}</span><span class="spacer"></span>
    <a class="btn btn-ghost" href="?export=1">${ui.icon('download', 15)} Export</a>
    <button class="btn btn-primary" type="button" data-print>${ui.icon('printer', 15)} Cetak</button></div>`)}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Nilai stok', ui.rp(totalNilai), { icon: 'wallet', color: '#14b8a6' })}
    ${ui.statCard('Jenis barang', ui.num(db.prepare('SELECT COUNT(*) AS c FROM inventaris_item').get().c), { icon: 'box', color: '#0ea5e9' })}
    ${ui.statCard('Aset tersedia', ui.num(ringkas.tersedia), { icon: 'router', color: '#f59e0b', foot: `${ui.num(ringkas.terpasang)} terpasang` })}
    ${ui.statCard('Mutasi bulan ini', ui.num((mutasi.find(m => m.tipe === 'masuk') || {}).n), { icon: 'refresh', color: '#8b5cf6', foot: 'transaksi masuk' })}
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Nilai Stok per Kategori</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Kategori' }, { label: 'Jenis', cls: 'num' }, { label: 'Stok', cls: 'num' }, { label: 'Nilai', cls: 'num' }],
    perKategori.map(k => ({ cells: [ui.esc(k.kategori), { html: ui.num(k.jenis), cls: 'num' }, { html: ui.num(k.stok, 2), cls: 'num' }, { html: ui.rp(k.nilai), cls: 'num' }] })), { empty: 'Belum ada barang.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Stok Menipis</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Barang' }, { label: 'Stok', cls: 'num' }, { label: 'Minimum', cls: 'num' }],
    low.map(i => ({
      cells: [{ html: `<a href="${res.locals.base}/admin/inventaris/${i.id}">${ui.esc(i.nama)}</a>` },
      { html: ui.num(i.stok, 2) + ' ' + ui.esc(i.satuan || ''), cls: 'num' }, { html: ui.num(i.stok_min), cls: 'num' }]
    })), { empty: 'Semua stok di atas minimum.' })}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Laporan Stok', subtitle: 'Valuasi & peringatan stok', body }));
});

module.exports = r;

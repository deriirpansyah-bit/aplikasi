'use strict';

const express = require('express');
const { db, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const sinkronOdp = require('../lib/sinkron-odp');

const r = express.Router();

function hitungOdp() {
  db.prepare(`UPDATE odp SET terpakai = (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = odp.id AND l.status = 'aktif')`).run();
}

/** Daftar operator master (untuk pilihan di form & halaman kelola). */
function operatorList() {
  return db.prepare('SELECT * FROM operator ORDER BY aktif DESC, nama').all();
}

/** Operator yang ditetapkan ke satu area. */
function operatorArea(areaId) {
  return db.prepare(`SELECT o.*, ao.peran, ao.id AS relasi_id
    FROM area_operator ao JOIN operator o ON o.id = ao.operator_id
    WHERE ao.area_id = ? ORDER BY (ao.peran = 'koordinator') DESC, o.nama`).all(areaId);
}

/** Cari/buat operator master dari sebuah nama (dipakai form area). */
function operatorDariNama(nama) {
  const bersih = String(nama || '').trim();
  if (!bersih) return null;
  const ada = db.prepare('SELECT * FROM operator WHERE LOWER(nama) = LOWER(?)').get(bersih);
  if (ada) return ada;
  const id = db.prepare('INSERT INTO operator (nama, jabatan, aktif, created_at) VALUES (?, ?, 1, ?)')
    .run(bersih, 'Operator area', nowISO()).lastInsertRowid;
  return { id, nama: bersih };
}

/** Tetapkan operator ke area (idempoten) + simpan sebagai operator utama. */
function tetapkanOperator(areaId, operatorId, peran, utama) {
  db.prepare('INSERT OR IGNORE INTO area_operator (area_id, operator_id, peran, created_at) VALUES (?,?,?,?)')
    .run(areaId, operatorId, peran || 'operator', nowISO());
  if (peran) db.prepare('UPDATE area_operator SET peran = ? WHERE area_id = ? AND operator_id = ?').run(peran, areaId, operatorId);
  if (utama) {
    const op = db.prepare('SELECT * FROM operator WHERE id = ?').get(operatorId);
    db.prepare('UPDATE area SET operator_id = ?, operator = ? WHERE id = ?').run(operatorId, op ? op.nama : '', areaId);
  }
}

/* --------------------------------------------------------------- area */

r.get('/area', auth.guard('jaringan'), (req, res) => {
  hitungOdp();
  const base = res.locals.base;
  const q = String(req.query.q || '').trim();
  const publik = String(req.query.publik || '') === '1';
  const operatorId = String(req.query.operator || '').trim();
  const where = ['1=1'];
  const params = [];
  if (q) { where.push('(a.nama LIKE ? OR a.kode_area LIKE ? OR a.alamat LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (publik) where.push('a.publik = 1');
  if (operatorId) {
    where.push('EXISTS (SELECT 1 FROM area_operator ao WHERE ao.area_id = a.id AND ao.operator_id = ?)');
    params.push(operatorId);
  }

  const rows = db.prepare(`SELECT a.*,
      (SELECT COUNT(*) FROM odc o WHERE o.area_id = a.id) AS odc,
      (SELECT COUNT(*) FROM odp p WHERE p.area_id = a.id) AS odp,
      (SELECT COUNT(*) FROM pelanggan p WHERE p.area_id = a.id) AS pelanggan,
      (SELECT COUNT(*) FROM layanan l WHERE l.area_id = a.id AND l.status = 'aktif') AS layanan,
      (SELECT COUNT(*) FROM layanan l WHERE l.area_id = a.id) AS layanan_total,
      (SELECT GROUP_CONCAT(DISTINCT pk.nama) FROM layanan l JOIN paket pk ON pk.id = l.paket_id
        WHERE l.area_id = a.id AND l.status = 'aktif') AS paket_list,
      (SELECT GROUP_CONCAT(o2.nama, ', ') FROM area_operator ao JOIN operator o2 ON o2.id = ao.operator_id
        WHERE ao.area_id = a.id) AS operator_list,
      (SELECT COUNT(*) FROM area_operator ao WHERE ao.area_id = a.id) AS operator_jumlah,
      op.nama AS operator_utama
    FROM area a LEFT JOIN operator op ON op.id = a.operator_id
    WHERE ${where.join(' AND ')} ORDER BY a.kode_area`).all(...params);

  /* Ringkasan dari seluruh area (bukan hanya hasil filter). */
  const semua = db.prepare(`SELECT a.id, a.publik,
      (SELECT COUNT(*) FROM odc o WHERE o.area_id = a.id) AS odc,
      (SELECT COUNT(*) FROM odp p WHERE p.area_id = a.id) AS odp
    FROM area a`).all();
  const totalOdc = semua.reduce((s, a) => s + a.odc, 0);
  const totalOdp = semua.reduce((s, a) => s + a.odp, 0);
  const totalPublik = semua.filter(a => a.publik).length;
  const filterQs = `${publik ? '&publik=1' : ''}${operatorId ? `&operator=${encodeURIComponent(operatorId)}` : ''}`;

  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / kode / alamat area…">
      <select class="input" name="operator"><option value="">Semua operator</option>
        ${operatorList().map(o => `<option value="${o.id}"${String(operatorId) === String(o.id) ? ' selected' : ''}>${ui.esc(o.nama)}</option>`).join('')}</select>
      <label class="chk" style="padding:0 4px"><input type="checkbox" name="publik" value="1"${publik ? ' checked' : ''}><span>Hanya publik</span></label>
      <button class="btn btn-ghost" type="submit">${ui.icon('filter', 15)} Filter</button>
      <a class="btn btn-ghost" href="${base}/admin/area">Reset</a>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${base}/admin/operator">${ui.icon('users', 15)} Kelola Operator</a>
      <a class="btn btn-ghost" href="${base}/admin/odp">${ui.icon('box', 15)} ODC &amp; ODP</a>
      <a class="btn btn-primary" href="${base}/admin/area/baru">${ui.icon('plus', 16)} Area</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:20px">
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/area" style="--kpi:#0ea5e9">
      <span class="kpi-label">Area terdaftar</span>
      <strong class="kpi-value">${ui.num(semua.length)}</strong>
      <span class="kpi-sub">${ui.num(rows.length)} pada filter ini</span></a>
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/odp?tab=odc" style="--kpi:#8b5cf6">
      <span class="kpi-label">Total ODC</span>
      <strong class="kpi-value">${ui.num(totalOdc)}</strong>
      <span class="kpi-sub">Klik untuk data ODC</span></a>
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/odp?tab=odp" style="--kpi:#14b8a6">
      <span class="kpi-label">Total ODP</span>
      <strong class="kpi-value">${ui.num(totalOdp)}</strong>
      <span class="kpi-sub">Klik untuk data ODP</span></a>
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/area?publik=1" style="--kpi:#22c55e">
      <span class="kpi-label">Area publik</span>
      <strong class="kpi-value">${ui.num(totalPublik)}</strong>
      <span class="kpi-sub">tampil di portal pelanggan</span></a>
  </div>
  <section class="card"><header class="card-head"><div><h2>Cakupan Area</h2>
    <p>${ui.num(rows.length)} area${publik ? ' publik' : ''}${operatorId ? ' untuk operator terpilih' : ''}</p></div></header>
  <div class="card-body flush">
    ${ui.tabel([
    { label: 'Kode Area' }, { label: 'Nama' }, { label: 'Paket' }, { label: 'Alamat' },
    { label: 'Layanan', cls: 'num' }, { label: 'ODC', cls: 'num' }, { label: 'ODP', cls: 'num' },
    { label: 'Publik' }, { label: 'Operator' }, { label: 'Koordinat' }, { label: '', cls: 'act-cell' }
  ], rows.map(a => ({
    cells: [
      { html: `<a class="mono" href="${base}/admin/area/${a.id}"><strong>${ui.esc(a.kode_area)}</strong></a>` },
      { html: `<a href="${base}/admin/area/${a.id}">${ui.esc(a.nama)}</a>${a.keterangan ? `<span class="sub">${ui.esc(a.keterangan)}</span>` : ''}` },
      {
        html: a.paket_list
          ? `<div class="area-paket">${a.paket_list.split(',').map(n => `<span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${ui.esc(n)}</span>`).join('')}</div>`
          : '<span class="muted small">belum ada paket</span>'
      },
      { html: `<span class="small">${ui.esc(a.alamat || '-')}</span>` },
      {
        html: `<a class="cell-num" href="${base}/admin/layanan?area=${a.id}" title="Lihat layanan area ini">${ui.num(a.layanan)}</a>
          <span class="sub">${ui.num(a.layanan_total)} terdaftar</span>`, cls: 'num'
      },
      {
        html: `<a class="cell-num" href="${base}/admin/odp?area=${a.id}&tab=odc" title="Lihat ODC area ini">${ui.num(a.odc)}</a>`, cls: 'num'
      },
      {
        html: `<a class="cell-num" href="${base}/admin/odp?area=${a.id}&tab=odp" title="Lihat ODP area ini">${ui.num(a.odp)}</a>`, cls: 'num'
      },
      { html: a.publik ? ui.badge('publik', 'green') : ui.badge('internal', 'slate') },
      {
        html: `<a href="${base}/admin/area/${a.id}/operator" title="Kelola operator area ini">${ui.esc(a.operator_utama || a.operator_list || a.operator || '-')}</a>
          <span class="sub">${a.operator_jumlah ? ui.num(a.operator_jumlah) + ' operator' : 'belum ditetapkan'}</span>`
      },
      {
        html: a.koordinat
          ? `<a class="mono small" href="https://www.google.com/maps?q=${encodeURIComponent(a.koordinat)}" target="_blank" rel="noopener">${ui.esc(a.koordinat)}</a>`
          : '<span class="muted">-</span>'
      },
      {
        html: `<div class="area-ops">
          <a class="btn btn-xs btn-ghost" href="${base}/admin/area/${a.id}/operator">${ui.icon('users', 13)} Kelola operator</a>
          <a class="act" href="${base}/admin/area/${a.id}" title="Detail area">${ui.icon('eye', 15)}</a>
          <a class="act" href="${base}/admin/area/${a.id}/edit" title="Edit area">${ui.icon('edit', 15)}</a>
          <form method="post" action="${base}/admin/area/${a.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" type="submit" title="Hapus area"
              data-confirm="Hapus area ${ui.esc(a.nama)}?">${ui.icon('trash', 15)}</button></form>
        </div>`, cls: 'act-cell'
      }
    ]
  })), { empty: 'Belum ada cakupan area. Tambahkan area pertama Anda.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Cakupan Area', subtitle: 'Wilayah layanan, paket, perangkat & operator', body }));
});

function formArea(res, d = {}, error = '', dupHref = '') {
  const isEdit = !!d.id;
  const base = res.locals.base;
  const v = (k, x = '') => (d[k] == null ? x : d[k]);
  const body = `${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
      ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <form method="post" action="${base}/admin/area${isEdit ? '/' + d.id : ''}">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card"><header class="card-head"><div><h2>${isEdit ? 'Edit Area' : 'Area Baru'}</h2>
      <p>Kode area dipakai sebagai awalan nomor layanan pelanggan</p></div></header>
      <div class="card-body"><div class="form-grid">
        ${ui.fld('Kode area', ui.input('kode_area', v('kode_area'), { required: true, placeholder: 'cth. BDG-01' }))}
        ${ui.fld('Nama area', ui.input('nama', v('nama'), { required: true }))}
        ${ui.fld('Alamat', ui.textarea('alamat', v('alamat'), { rows: 2 }), '', 'full')}
        <div class="full">${ui.lokasi({
    name: 'koordinat', value: v('koordinat'), label: 'Titik koordinat pusat area (lat,lng)',
    hint: 'Klik <strong>Lokasi saya</strong> untuk mengambil titik area dari GPS perangkat, atau tempel tautan Google Maps.'
  })}</div>
        ${ui.fld('Operator utama', ui.select('operator_id', operatorList().map(o => [o.id, o.nama]),
    v('operator_id'), { placeholder: '— belum dipilih —' }),
    `Kelola daftar operator di <a href="${base}/admin/operator">Kelola Operator</a>.`) }
        ${ui.fld('Operator / penanggung jawab (teks bebas)', ui.input('operator', v('operator')),
    'Dipakai bila operator belum ada di master; nama baru otomatis masuk master operator.')}
        ${ui.fld('Keterangan', ui.input('keterangan', v('keterangan')))}
        ${ui.checkbox('publik', v('publik', 1) ? true : false, 'Tampilkan di portal publik')}
        ${ui.checkbox('aktif', v('aktif', 1) ? true : false, 'Area aktif')}
      </div>
      <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan</button>
        <a class="btn btn-ghost" href="${base}/admin/area">Batal</a></div></div></section>
  </form>`;
  return ui.layoutAdmin(res, { title: isEdit ? 'Edit Area' : 'Area Baru', body });
}

r.get('/area/baru', auth.guard('jaringan'), (req, res) => res.send(formArea(res, {})));
r.get('/area/:id(\\d+)/edit', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM area WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/area', '', 'Area tidak ditemukan.');
  res.send(formArea(res, d));
});

/** Simpan area: jaga konsistensi operator teks ↔ master operator. */
function simpanOperatorArea(areaId, b, lamaOperator) {
  const opId = util.toInt(b.operator_id) || null;
  if (opId) {
    const op = db.prepare('SELECT * FROM operator WHERE id = ?').get(opId);
    if (op) {
      tetapkanOperator(areaId, op.id, 'koordinator', true);
      db.prepare('UPDATE area SET operator = ? WHERE id = ?').run(op.nama, areaId);
      return op.nama;
    }
  }
  const nama = String(b.operator == null ? (lamaOperator || '') : b.operator).trim();
  if (nama) {
    const op = operatorDariNama(nama);
    if (op) {
      tetapkanOperator(areaId, op.id, 'koordinator', true);
      db.prepare('UPDATE area SET operator_id = ?, operator = ? WHERE id = ?').run(op.id, nama, areaId);
    }
  } else {
    db.prepare('UPDATE area SET operator_id = NULL WHERE id = ?').run(areaId);
  }
  return nama;
}

r.post('/area', auth.guard('jaringan'), (req, res) => {
  const b = req.body;
  if (!b.kode_area || !b.nama) return res.send(formArea(res, b, 'Kode dan nama area wajib diisi.'));
  // Kode & nama area tidak boleh sama dengan area lain.
  const dupArea = require('../lib/duplikat').periksa('area', { kode_area: b.kode_area, nama: b.nama },
    { id: util.toInt(b.id) || 0 });
  if (dupArea) return res.send(formArea(res, b, dupArea.pesan, dupArea.href));
  const info = db.prepare(`INSERT INTO area (kode_area, nama, alamat, koordinat, operator, publik, aktif, keterangan)
    VALUES (?,?,?,?,?,?,?,?)`).run(b.kode_area, b.nama, b.alamat || '', b.koordinat || '', b.operator || '',
    b.publik ? 1 : 0, b.aktif ? 1 : 0, b.keterangan || '');
  simpanOperatorArea(info.lastInsertRowid, b, '');
  auth.audit(req, 'tambah area', 'area', info.lastInsertRowid, b.kode_area);
  auth.go(res, '/admin/area', `Area ${b.nama} ditambahkan.`);
});

r.post('/area/:id(\\d+)', auth.guard('jaringan'), (req, res) => {
  const b = req.body;
  const lama = db.prepare('SELECT * FROM area WHERE id = ?').get(req.params.id);
  if (!lama) return auth.go(res, '/admin/area', '', 'Area tidak ditemukan.');
  // Kode & nama area tidak boleh sama dengan area lain.
  const dupAreaEdit = require('../lib/duplikat').periksa('area',
    { kode_area: b.kode_area, nama: b.nama }, { id: lama.id });
  if (dupAreaEdit) return res.send(formArea(res, { ...lama, ...b, id: lama.id }, dupAreaEdit.pesan, dupAreaEdit.href));
  db.prepare(`UPDATE area SET kode_area=?, nama=?, alamat=?, koordinat=?, operator=?, publik=?, aktif=?, keterangan=? WHERE id=?`).run(
    b.kode_area, b.nama, b.alamat || '', b.koordinat || '', b.operator == null ? lama.operator : b.operator,
    b.publik ? 1 : 0, b.aktif ? 1 : 0, b.keterangan || '', req.params.id);
  simpanOperatorArea(Number(req.params.id), b, lama.operator);
  auth.audit(req, 'ubah area', 'area', req.params.id, b.nama);
  auth.go(res, '/admin/area', 'Area diperbarui.');
});

r.post('/area/:id(\\d+)/hapus', auth.guard('jaringan'), (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS c FROM pelanggan WHERE area_id=?').get(req.params.id).c;
  if (n) return auth.go(res, '/admin/area', '', `Area masih dipakai ${n} pelanggan. Pindahkan pelanggan dulu.`);
  db.prepare('UPDATE odc SET area_id=NULL WHERE area_id=?').run(req.params.id);
  db.prepare('UPDATE odp SET area_id=NULL WHERE area_id=?').run(req.params.id);
  db.prepare('DELETE FROM area_operator WHERE area_id=?').run(req.params.id);
  db.prepare('DELETE FROM area WHERE id=?').run(req.params.id);
  auth.go(res, '/admin/area', 'Area dihapus.');
});

/* --------------------------------------------- kelola operator per area */

r.get('/area/:id(\\d+)/operator', auth.guard('jaringan'), (req, res) => {
  const a = db.prepare('SELECT * FROM area WHERE id=?').get(req.params.id);
  if (!a) return auth.go(res, '/admin/area', '', 'Area tidak ditemukan.');
  const base = res.locals.base;
  const terpasang = operatorArea(a.id);
  const dipakai = new Set(terpasang.map(o => Number(o.id)));
  const tersedia = operatorList().filter(o => !dipakai.has(Number(o.id)));
  const PERAN = [['koordinator', 'Koordinator'], ['operator', 'Operator'], ['teknisi', 'Teknisi'], ['sales', 'Sales']];
  const body = `
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/area/${a.id}">← Detail area</a>
    <span class="small muted">${ui.esc(a.kode_area)} · ${ui.esc(a.nama)}</span>
  </div>
  <div class="alert info">${ui.icon('info', 17)}
    <span>Operator yang ditetapkan di sini tampil pada kolom <strong>Operator</strong> di Cakupan Area.
    Operator bertanda <strong>koordinator</strong> menjadi operator utama area ini.</span></div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Operator Area ${ui.esc(a.nama)}</h2>
      <p>${terpasang.length} operator ditetapkan</p></div>
      <a class="btn btn-sm btn-ghost" href="${base}/admin/operator">${ui.icon('users', 14)} Master operator</a></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Nama' }, { label: 'Kontak' }, { label: 'Peran' }, { label: '', cls: 'act-cell' }],
    terpasang.map(o => ({
      cells: [
        { html: `<strong>${ui.esc(o.nama)}</strong><span class="sub">${ui.esc(o.jabatan || '')}</span>` },
        { html: `${ui.esc(o.telepon || '-')}<span class="sub">${ui.esc(o.email || '')}</span>` },
        { html: ui.badge(o.peran || 'operator', o.peran === 'koordinator' ? 'violet' : 'sky') },
        {
          html: `<div class="acts">
            ${o.peran === 'koordinator' ? '' : `<form method="post" action="${base}/admin/area/${a.id}/operator/${o.id}/utama" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act" type="submit" title="Jadikan operator utama">${ui.icon('check', 15)}</button></form>`}
            <form method="post" action="${base}/admin/area/${a.id}/operator/${o.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" type="submit" title="Lepas operator"
                data-confirm="Lepas ${ui.esc(o.nama)} dari area ini?">${ui.icon('trash', 15)}</button></form>
          </div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada operator di area ini.' })}
      </div>
    </section>
    <section class="card"><header class="card-head"><div><h2>Tetapkan Operator</h2>
      <p>Pilih operator dari master lalu tentukan perannya</p></div></header>
      <div class="card-body">
        ${tersedia.length ? `<form method="post" action="${base}/admin/area/${a.id}/operator">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid">
            ${ui.fld('Operator', ui.select('operator_id', tersedia.map(o => [o.id, `${o.nama}${o.wilayah ? ' — ' + o.wilayah : ''}`]), '', { required: true, placeholder: 'Pilih operator' }))}
            ${ui.fld('Peran', ui.select('peran', PERAN, 'operator'))}
            ${ui.checkbox('utama', false, 'Jadikan operator utama area ini')}
          </div>
          <div class="form-actions" style="margin-bottom:0"><button class="btn btn-primary btn-sm">${ui.icon('plus', 14)} Tetapkan</button></div>
        </form>` : `<p class="muted small" style="margin:0 0 12px">Semua operator pada master sudah ditetapkan ke area ini.</p>`}
        <hr style="border:0;border-top:1px dashed var(--line);margin:14px 0">
        <h4 class="small muted" style="text-transform:uppercase;margin-bottom:8px">Tambah operator baru</h4>
        <form method="post" action="${base}/admin/area/${a.id}/operator/baru">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid">
            ${ui.fldRaw('Nama operator <span class="req">*</span>', ui.input('nama', '', { required: true }))}
            ${ui.fld('Telepon', ui.input('telepon', ''))}
            ${ui.fld('Peran', ui.select('peran', PERAN, 'operator'))}
          </div>
          <div class="form-actions" style="margin-bottom:0"><button class="btn btn-teal btn-sm">${ui.icon('plus', 14)} Tambah &amp; tetapkan</button></div>
        </form>
      </div>
    </section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Kelola Operator Area', subtitle: `${a.kode_area} · ${a.nama}`, body }));
});

r.post('/area/:id(\\d+)/operator', auth.guard('jaringan'), (req, res) => {
  const a = db.prepare('SELECT * FROM area WHERE id=?').get(req.params.id);
  if (!a) return auth.go(res, '/admin/area', '', 'Area tidak ditemukan.');
  const opId = util.toInt(req.body.operator_id);
  const op = opId ? db.prepare('SELECT * FROM operator WHERE id = ?').get(opId) : null;
  if (!op) return auth.go(res, `/admin/area/${a.id}/operator`, '', 'Operator tidak ditemukan.');
  tetapkanOperator(a.id, op.id, req.body.peran, String(req.body.utama || '') === '1');
  auth.audit(req, 'tetapkan operator area', 'area', a.id, `${op.nama} → ${a.kode_area}`);
  auth.go(res, `/admin/area/${a.id}/operator`, `${op.nama} ditetapkan ke area ${a.nama}.`);
});

r.post('/area/:id(\\d+)/operator/baru', auth.guard('jaringan'), (req, res) => {
  const a = db.prepare('SELECT * FROM area WHERE id=?').get(req.params.id);
  if (!a) return auth.go(res, '/admin/area', '', 'Area tidak ditemukan.');
  const nama = String(req.body.nama || '').trim();
  if (!nama) return auth.go(res, `/admin/area/${a.id}/operator`, '', 'Nama operator wajib diisi.');
  const op = operatorDariNama(nama);
  db.prepare("UPDATE operator SET telepon = COALESCE(NULLIF(?, ''), telepon) WHERE id = ?").run(req.body.telepon || '', op.id);
  tetapkanOperator(a.id, op.id, req.body.peran, true);
  auth.audit(req, 'tambah operator area', 'area', a.id, `${nama} → ${a.kode_area}`);
  auth.go(res, `/admin/area/${a.id}/operator`, `Operator ${nama} ditambahkan & ditetapkan.`);
});

r.post('/area/:id(\\d+)/operator/:opId(\\d+)/utama', auth.guard('jaringan'), (req, res) => {
  const a = db.prepare('SELECT * FROM area WHERE id=?').get(req.params.id);
  if (!a) return auth.go(res, '/admin/area', '', 'Area tidak ditemukan.');
  const op = db.prepare('SELECT * FROM operator WHERE id = ?').get(req.params.opId);
  if (!op) return auth.go(res, `/admin/area/${a.id}/operator`, '', 'Operator tidak ditemukan.');
  tetapkanOperator(a.id, op.id, 'koordinator', true);
  auth.audit(req, 'operator utama area', 'area', a.id, `${op.nama} → ${a.kode_area}`);
  auth.go(res, `/admin/area/${a.id}/operator`, `${op.nama} menjadi operator utama area ${a.nama}.`);
});

r.post('/area/:id(\\d+)/operator/:opId(\\d+)/hapus', auth.guard('jaringan'), (req, res) => {
  const a = db.prepare('SELECT * FROM area WHERE id=?').get(req.params.id);
  if (!a) return auth.go(res, '/admin/area', '', 'Area tidak ditemukan.');
  const op = db.prepare('SELECT * FROM operator WHERE id = ?').get(req.params.opId);
  db.prepare('DELETE FROM area_operator WHERE area_id = ? AND operator_id = ?').run(a.id, req.params.opId);
  if (Number(a.operator_id) === Number(req.params.opId)) {
    const sisa = operatorArea(a.id)[0] || null;
    db.prepare('UPDATE area SET operator_id = ?, operator = ? WHERE id = ?')
      .run(sisa ? sisa.id : null, sisa ? sisa.nama : '', a.id);
  }
  auth.audit(req, 'lepas operator area', 'area', a.id, `${op ? op.nama : req.params.opId} ✕ ${a.kode_area}`);
  auth.go(res, `/admin/area/${a.id}/operator`, `Operator dilepas dari area ${a.nama}.`);
});

/* ------------------------------------------------------- detail area */

r.get('/area/:id(\\d+)', auth.guard('jaringan'), (req, res) => {
  const a = db.prepare(`SELECT a.*, op.nama AS operator_utama FROM area a LEFT JOIN operator op ON op.id = a.operator_id
    WHERE a.id=?`).get(req.params.id);
  if (!a) return auth.go(res, '/admin/area', '', 'Area tidak ditemukan.');
  const base = res.locals.base;
  const odp = db.prepare(`SELECT o.*, (SELECT COUNT(*) FROM layanan l WHERE l.odp_id=o.id AND l.status='aktif') AS dipakai
    FROM odp o WHERE o.area_id=? ORDER BY o.kode`).all(a.id);
  const odc = db.prepare(`SELECT o.*, (SELECT COUNT(*) FROM odp p WHERE p.odc_id=o.id) AS jumlah_odp
    FROM odc o WHERE o.area_id=? ORDER BY o.kode`).all(a.id);
  const ops = operatorArea(a.id);
  const paket = db.prepare(`SELECT pk.nama, COUNT(l.id) AS n, COALESCE(SUM(l.tarif),0) AS nilai
    FROM layanan l JOIN paket pk ON pk.id = l.paket_id WHERE l.area_id = ? GROUP BY pk.id ORDER BY n DESC`).all(a.id);
  const pelanggan = db.prepare('SELECT id, kode, nama, alamat, telepon FROM pelanggan WHERE area_id=? ORDER BY nama LIMIT 100').all(a.id);
  const layanan = db.prepare(`SELECT l.id, l.kode, l.status, p.nama AS pelanggan, pk.nama AS paket
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE l.area_id = ? ORDER BY l.kode LIMIT 100`).all(a.id);
  const jumlahLayanan = db.prepare('SELECT COUNT(*) AS c FROM layanan WHERE area_id = ?').get(a.id).c;

  const body = `
  <div class="row between" style="margin-bottom:14px">
    <div><h2 style="font-size:19px">${ui.esc(a.kode_area)} · ${ui.esc(a.nama)}</h2>
      <p class="muted small">${ui.esc(a.alamat || '')} ${a.operator_utama || a.operator ? '· ' + ui.esc(a.operator_utama || a.operator) : ''}</p></div>
    <div class="row" style="gap:6px">
      <a class="btn btn-ghost btn-sm" href="${base}/admin/area/${a.id}/operator">${ui.icon('users', 14)} Kelola operator</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/area/${a.id}/edit">${ui.icon('edit', 14)} Edit</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/area">Kembali</a>
    </div>
  </div>
  <div class="grid-4" style="margin-bottom:20px">
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/layanan?area=${a.id}" style="--kpi:#0ea5e9">
      <span class="kpi-label">Layanan</span><strong class="kpi-value">${ui.num(jumlahLayanan)}</strong>
      <span class="kpi-sub">Klik untuk semua layanan area</span></a>
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/odp?area=${a.id}&tab=odc" style="--kpi:#8b5cf6">
      <span class="kpi-label">Total ODC</span><strong class="kpi-value">${ui.num(odc.length)}</strong>
      <span class="kpi-sub">Klik untuk data ODC</span></a>
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/odp?area=${a.id}&tab=odp" style="--kpi:#14b8a6">
      <span class="kpi-label">Total ODP</span><strong class="kpi-value">${ui.num(odp.length)}</strong>
      <span class="kpi-sub">Klik untuk data ODP</span></a>
    <div class="stat-card kpi-card" style="--kpi:#22c55e">
      <span class="kpi-label">Publik</span><strong class="kpi-value">${a.publik ? 'Ya' : 'Tidak'}</strong>
      <span class="kpi-sub">${ui.esc(a.koordinat || 'koordinat belum diisi')}</span></div>
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>ODC di Area Ini</h2><p>${odc.length} ODC</p></div>
      <a class="btn btn-xs btn-ghost" href="${base}/admin/odp?area=${a.id}&tab=odc">Semua ODC</a></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Kode' }, { label: 'Nama' }, { label: 'Port', cls: 'num' }, { label: 'ODP', cls: 'num' }, { label: '', cls: 'act-cell' }],
    odc.map(o => ({
      cells: [
        { html: `<a class="mono" href="${base}/admin/odc/${o.id}">${ui.esc(o.kode)}</a>` },
        { html: ui.esc(o.nama) },
        { html: ui.num(o.port_total), cls: 'num' },
        { html: `<a class="cell-num" href="${base}/admin/odp?area=${a.id}&tab=odp">${ui.num(o.jumlah_odp)}</a>`, cls: 'num' },
        { html: `<a class="act" href="${base}/admin/odc/${o.id}/edit" title="Edit ODC">${ui.icon('edit', 15)}</a>`, cls: 'act-cell' }
      ]
    })), { empty: 'Belum ada ODC di area ini.' })}
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Operator Area</h2><p>${ops.length} operator ditetapkan</p></div>
      <a class="btn btn-xs btn-ghost" href="${base}/admin/area/${a.id}/operator">${ui.icon('users', 13)} Kelola operator</a></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Nama' }, { label: 'Kontak' }, { label: 'Peran' }],
    ops.map(o => ({
      cells: [
        { html: `<strong>${ui.esc(o.nama)}</strong><span class="sub">${ui.esc(o.jabatan || '')}</span>` },
        { html: `${ui.esc(o.telepon || '-')}<span class="sub">${ui.esc(o.email || '')}</span>` },
        { html: ui.badge(o.peran || 'operator', o.peran === 'koordinator' ? 'violet' : 'sky') }
      ]
    })), { empty: 'Belum ada operator ditetapkan.' })}
      </div></section>
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>ODP di Area Ini</h2><p>${odp.length} ODP</p></div>
      <a class="btn btn-xs btn-ghost" href="${base}/admin/odp?area=${a.id}&tab=odp">Semua ODP</a></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Kode' }, { label: 'Kapasitas', cls: 'num' }, { label: 'Terpakai', cls: 'num' }, { label: 'Sisa', cls: 'num' }],
    odp.map(o => ({
      cells: [
        { html: `<a class="mono" href="${base}/admin/odp/${o.id}">${ui.esc(o.kode)}</a>` },
        { html: ui.num(o.kapasitas || o.port_total), cls: 'num' },
        { html: ui.num(o.dipakai), cls: 'num' },
        { html: ui.num(Math.max(0, (o.kapasitas || o.port_total) - o.dipakai)), cls: 'num' }
      ]
    })), { empty: 'Belum ada ODP.' })}
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Paket Terpakai</h2><p>${paket.length} paket</p></div>
      <a class="btn btn-xs btn-ghost" href="${base}/admin/layanan?area=${a.id}">Lihat layanan</a></header>
      <div class="card-body">
        ${paket.length ? paket.map(x => `<div class="kv"><span class="k">${ui.esc(x.nama)}</span>
          <span class="v"><a class="cell-num" href="${base}/admin/layanan?area=${a.id}">${ui.num(x.n)}</a> layanan · ${ui.rp(x.nilai)}</span></div>`).join('')
    : '<p class="muted small" style="margin:0">Belum ada layanan di area ini.</p>'}
      </div></section>
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Layanan</h2><p>${layanan.length} dari ${jumlahLayanan}</p></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Kode' }, { label: 'Pelanggan' }, { label: 'Paket' }, { label: 'Status' }],
    layanan.map(l => ({
      cells: [
        { html: `<a class="mono" href="${base}/admin/layanan/${l.id}">${ui.esc(l.kode)}</a>` },
        { html: ui.esc(l.pelanggan) }, { html: ui.esc(l.paket || '-') }, { html: ui.statusLayanan(l.status) }
      ]
    })), { empty: 'Belum ada layanan.' })}
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Pelanggan</h2><p>${pelanggan.length} pelanggan</p></div>
      <a class="btn btn-xs btn-ghost" href="${base}/admin/pelanggan?area=${a.id}">Semua pelanggan</a></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Kode' }, { label: 'Nama' }, { label: 'Alamat' }],
    pelanggan.map(p => ({
      cells: [
        { html: `<span class="mono">${ui.esc(p.kode)}</span>` },
        { html: `<a href="${base}/admin/pelanggan/${p.id}">${ui.esc(p.nama)}</a>` },
        { html: ui.esc(p.alamat || '-') }
      ]
    })), { empty: 'Belum ada pelanggan.' })}
      </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Detail Area', subtitle: a.kode_area, body }));
});

/* ------------------------------------------------------------ ODC/ODP */

r.get('/odp', auth.guard('jaringan'), (req, res) => {
  hitungOdp();
  const base = res.locals.base;
  const areaId = String(req.query.area || '').trim();
  const tab = ['odc', 'odp'].includes(String(req.query.tab || '')) ? String(req.query.tab) : '';
  /* Pencarian ODC & ODP DIPISAH (permintaan pemilik aplikasi): `q_odc` hanya
     memfilter tabel ODC, `q_odp` hanya memfilter tabel ODP. Parameter lama `q`
     tetap diterima sebagai cadangan (dipakai kedua tabel) supaya tautan/bookmark
     lama tidak berhenti bekerja. */
  const adaParam = (k) => Object.prototype.hasOwnProperty.call(req.query, k);
  const q = String(req.query.q || '').trim();
  const qOdc = (adaParam('q_odc') ? String(req.query.q_odc || '') : q).trim();
  const qOdp = (adaParam('q_odp') ? String(req.query.q_odp || '') : q).trim();
  const filArea = areaId ? ' AND o.area_id = ?' : '';
  const pArea = areaId ? [areaId] : [];
  const filOdc = qOdc ? ' AND (o.kode LIKE ? OR o.nama LIKE ?)' : '';
  const pOdc = qOdc ? [`%${qOdc}%`, `%${qOdc}%`] : [];
  const filOdp = qOdp ? ' AND (o.kode LIKE ? OR o.nama LIKE ? OR c.kode LIKE ?)' : '';
  const pOdp = qOdp ? [`%${qOdp}%`, `%${qOdp}%`, `%${qOdp}%`] : [];

  const odc = db.prepare(`SELECT o.*, a.nama AS area_nama, f.nama AS fider_nama, f.jumlah_port AS fider_port,
      (SELECT COUNT(*) FROM odp p WHERE p.odc_id=o.id) AS jumlah_odp,
      (SELECT COUNT(*) FROM odp p WHERE p.odc_id=o.id AND p.odc_port IS NOT NULL) AS port_terpakai
    FROM odc o LEFT JOIN area a ON a.id=o.area_id LEFT JOIN fider f ON f.id = o.fider_id
    WHERE 1=1${filArea}${filOdc} ORDER BY o.kode`).all(...pArea, ...pOdc);
  const fiderList = db.prepare(`SELECT f.*, a.nama AS area_nama, o.nama AS olt_nama FROM fider f
    LEFT JOIN area a ON a.id = f.area_id LEFT JOIN olt o ON o.id = f.olt_id ORDER BY f.nama`).all();
  const odp = db.prepare(`SELECT o.*, a.nama AS area_nama, c.kode AS odc_kode,
      (SELECT COUNT(*) FROM layanan l WHERE l.odp_id=o.id AND l.status='aktif') AS dipakai,
      (SELECT COUNT(*) FROM layanan l WHERE l.odp_id=o.id AND l.port_odp IS NOT NULL) AS port_terisi
    FROM odp o LEFT JOIN area a ON a.id=o.area_id LEFT JOIN odc c ON c.id=o.odc_id
    WHERE 1=1${filArea}${filOdp} ORDER BY o.kode`).all(...pArea, ...pOdp);
  const areas = db.prepare('SELECT id, nama, kode_area FROM area ORDER BY nama').all();
  const areaInfo = areaId ? db.prepare('SELECT * FROM area WHERE id = ?').get(areaId) : null;
  const totalKapasitas = odp.reduce((s, o) => s + (o.kapasitas || o.port_total || 0), 0);
  const totalDipakai = odp.reduce((s, o) => s + o.dipakai, 0);
  const tampilOdc = tab !== 'odp';
  const tampilOdp = tab !== 'odc';

  /* URL halaman ini dengan kombinasi parameter tertentu (dipakai tombol tab,
     tombol reset, & form pencarian per tabel). */
  const urlOdp = (p = {}) => {
    const qs = new URLSearchParams();
    const tabN = p.tab !== undefined ? p.tab : tab;
    const areaN = p.area !== undefined ? p.area : areaId;
    const odcN = p.q_odc !== undefined ? p.q_odc : qOdc;
    const odpN = p.q_odp !== undefined ? p.q_odp : qOdp;
    if (tabN) qs.set('tab', tabN);
    if (areaN) qs.set('area', areaN);
    if (odcN) qs.set('q_odc', odcN);
    if (odpN) qs.set('q_odp', odpN);
    const s = qs.toString();
    return `${base}/admin/odp${s ? `?${s}` : ''}`;
  };

  /* Form pencarian kecil DI DALAM kartu masing-masing tabel: satu untuk ODC,
     satu untuk ODP — keduanya membawa area/tab/pencarian tabel lain supaya
     filter tidak saling menghapus. `search-inp` membuat pencarian otomatis
     (public/js/app.js) tetap berlaku. */
  const formCari = (jenis, nilai, placeholder, hintCari) => {
    const lawan = jenis === 'odc' ? 'q_odp' : 'q_odc';
    const nilaiLawan = jenis === 'odc' ? qOdp : qOdc;
    return `<form method="get" class="row" style="gap:6px;flex-wrap:wrap;margin:0">
      ${tab ? `<input type="hidden" name="tab" value="${ui.esc(tab)}">` : ''}
      ${areaId ? `<input type="hidden" name="area" value="${ui.esc(areaId)}">` : ''}
      ${nilaiLawan ? `<input type="hidden" name="${lawan}" value="${ui.esc(nilaiLawan)}">` : ''}
      <input class="input input-sm search-inp" name="${jenis === 'odc' ? 'q_odc' : 'q_odp'}" value="${ui.esc(nilai)}"
        placeholder="${ui.esc(placeholder)}" title="${ui.esc(hintCari)}" style="min-width:190px">
      <button class="btn btn-xs btn-ghost" type="submit">${ui.icon('search', 13)} Cari</button>
      ${nilai ? `<a class="btn btn-xs btn-ghost" href="${urlOdp({ [jenis === 'odc' ? 'q_odc' : 'q_odp']: '' })}">Reset</a>` : ''}
    </form>`;
  };

  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      ${tab ? `<input type="hidden" name="tab" value="${ui.esc(tab)}">` : ''}
      ${qOdc ? `<input type="hidden" name="q_odc" value="${ui.esc(qOdc)}">` : ''}
      ${qOdp ? `<input type="hidden" name="q_odp" value="${ui.esc(qOdp)}">` : ''}
      <select class="input" name="area" data-autosubmit><option value="">Semua area</option>
        ${areas.map(a => `<option value="${a.id}"${String(areaId) === String(a.id) ? ' selected' : ''}>${ui.esc(a.kode_area)} — ${ui.esc(a.nama)}</option>`).join('')}</select>
      <button class="btn btn-ghost" type="submit">${ui.icon('filter', 15)} Filter area</button>
      <a class="btn btn-ghost" href="${base}/admin/odp">Reset</a>
      <span class="spacer"></span>
      ${areaInfo ? `<a class="btn btn-ghost" href="${base}/admin/area/${areaInfo.id}">${ui.icon('layers', 15)} Detail area</a>` : ''}
      <a class="btn btn-teal" href="${base}/admin/odp/sinkron">${ui.icon('refresh', 15)} Sinkronisasi</a>
      <a class="btn btn-ghost" href="${base}/admin/odp/impor" title="Tambah ODC & ODP massal dari Excel">${ui.icon('download', 15)} Impor Excel</a>
      <a class="btn btn-primary" href="#form-odc">${ui.icon('plus', 16)} ODC</a>
      <a class="btn btn-ghost" href="#form-odp">${ui.icon('plus', 16)} ODP</a>
    </form>`)}
  <div class="dash-bar" style="margin-bottom:12px">
    ${ui.tabs([
    { key: 'semua', label: 'ODC & ODP', href: urlOdp({ tab: '' }) },
    { key: 'odc', label: 'ODC', href: urlOdp({ tab: 'odc' }) },
    { key: 'odp', label: 'ODP', href: urlOdp({ tab: 'odp' }) },
    { key: 'sinkron', label: 'Sinkronisasi', href: `${base}/admin/odp/sinkron` }
  ], tab || 'semua')}
    <span class="small muted">Pencarian ODC dan ODP dipisah — kotak cari ada di masing-masing tabel.</span>
  </div>
  ${areaInfo ? `<div class="alert info">${ui.icon('layers', 17)}<span>Menampilkan perangkat area
    <strong>${ui.esc(areaInfo.kode_area)} — ${ui.esc(areaInfo.nama)}</strong>.
    <a href="${base}/admin/odp">Tampilkan semua area</a></span></div>` : ''}
  <div class="grid-4" style="margin-bottom:20px">
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/odp?tab=odc${areaId ? `&area=${areaId}` : ''}" style="--kpi:#0ea5e9">
      <span class="kpi-label">Total ODC</span><strong class="kpi-value">${ui.num(odc.length)}</strong>
      <span class="kpi-sub">Klik untuk daftar ODC</span></a>
    <a class="stat-card kpi-card kpi-link" href="${base}/admin/odp?tab=odp${areaId ? `&area=${areaId}` : ''}" style="--kpi:#14b8a6">
      <span class="kpi-label">Total ODP</span><strong class="kpi-value">${ui.num(odp.length)}</strong>
      <span class="kpi-sub">Klik untuk daftar ODP</span></a>
    <div class="stat-card kpi-card" style="--kpi:#8b5cf6">
      <span class="kpi-label">Kapasitas port</span><strong class="kpi-value">${ui.num(totalKapasitas)}</strong>
      <span class="kpi-sub">seluruh ODP pada filter ini</span></div>
    <div class="stat-card kpi-card" style="--kpi:#f59e0b">
      <span class="kpi-label">Terpakai</span><strong class="kpi-value">${ui.num(totalDipakai)}</strong>
      <span class="kpi-sub">${totalKapasitas ? Math.round(totalDipakai / totalKapasitas * 100) + '% utilisasi' : 'belum ada kapasitas'}</span></div>
  </div>
  ${tampilOdc ? `<section class="card"><header class="card-head"><div><h2>ODC</h2>
      <p>Optical Distribution Cabinet · ${ui.num(odc.length)} ODC${qOdc ? ` cocok dengan “${ui.esc(qOdc)}”` : ''}</p></div>
    <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
      ${formCari('odc', qOdc, 'Cari kode / nama ODC…', 'Pencarian khusus tabel ODC — tidak memengaruhi tabel ODP')}
      ${tab ? `<a class="btn btn-xs btn-ghost" href="${urlOdp({ tab: '' })}">Tampilkan ODC &amp; ODP</a>` : ''}
    </div></header>
    <div class="card-body flush">
    ${ui.tabel([{ label: 'Kode' }, { label: 'Nama' }, { label: 'Area' },
    { label: 'Fider' }, { label: 'Port fider', cls: 'num' },
    { label: 'Port total', cls: 'num' }, { label: 'Port terpakai', cls: 'num' }, { label: 'ODP', cls: 'num' },
    { label: 'Koordinat' }, { label: '', cls: 'act-cell' }],
    odc.map(o => ({
      cells: [
        { html: `<strong class="mono">${ui.esc(o.kode)}</strong>` }, { html: ui.esc(o.nama) },
        { html: o.area_id ? `<a href="${base}/admin/area/${o.area_id}">${ui.esc(o.area_nama || '-')}</a>` : ui.esc(o.area_nama || '-') },
        { html: o.fider_id
          ? `<a href="${base}/admin/fider/${o.fider_id}">${ui.esc(o.fider_nama || '-')}</a><span class="sub">${ui.num(o.fider_port || 0)} port</span>`
          : '<span class="muted small">belum terhubung</span>' },
        { html: o.port_fider ? `<span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">Port ${ui.num(o.port_fider)}</span>` : '<span class="muted">—</span>', cls: 'num' },
        { html: ui.num(o.port_total), cls: 'num' },
        { html: `${ui.num(o.port_terpakai || 0)}<span class="sub">dari ${ui.num(o.port_total)}</span>`, cls: 'num' },
        { html: `<a class="cell-num" href="${base}/admin/odp?tab=odp${o.area_id ? `&area=${o.area_id}` : ''}">${ui.num(o.jumlah_odp)}</a>`, cls: 'num' },
        { html: `<span class="mono">${ui.esc(o.koordinat || '-')}</span>` },
        {
          html: `<div class="acts">${require('../lib/port').tombolPort(res, 'odc', o.id, `Port ODC ${o.kode}`)}
            ${ui.actions(res, `/admin/odc/${o.id}`, `/admin/odc/${o.id}/edit`, `/admin/odc/${o.id}/hapus`, o.id, res.locals.csrf)}</div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada ODC.' })}
  </div></section>` : ''}
  ${tampilOdp ? `<section class="card"><header class="card-head"><div><h2>ODP</h2>
      <p>Optical Distribution Point &amp; kapasitas · ${ui.num(odp.length)} ODP${qOdp ? ` cocok dengan “${ui.esc(qOdp)}”` : ''}</p></div>
    <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
      ${formCari('odp', qOdp, 'Cari kode / nama ODP atau kode ODC…', 'Pencarian khusus tabel ODP (termasuk kode ODC induk) — tidak memengaruhi tabel ODC')}
      ${tab ? `<a class="btn btn-xs btn-ghost" href="${urlOdp({ tab: '' })}">Tampilkan ODC &amp; ODP</a>` : ''}
    </div></header>
    <div class="card-body flush">
    ${ui.tabel([{ label: 'Kode' }, { label: 'Nama' }, { label: 'ODC' }, { label: 'Port ODC', cls: 'num' }, { label: 'Area' }, { label: 'Kapasitas', cls: 'num' }, { label: 'Port terisi', cls: 'num' }, { label: 'Terpakai', cls: 'num' }, { label: 'Utilisasi' }, { label: '', cls: 'act-cell' }],
    odp.map(o => {
      const kap = o.kapasitas || o.port_total || 1;
      const pct = Math.min(100, Math.round((o.dipakai / kap) * 100));
      return {
        cells: [
          { html: `<strong class="mono">${ui.esc(o.kode)}</strong>` }, { html: ui.esc(o.nama) }, { html: ui.esc(o.odc_kode || '-') },
          { html: o.odc_port ? `<span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">Port ${ui.num(o.odc_port)}</span>` : '<span class="muted">—</span>', cls: 'num' },
          { html: o.area_id ? `<a href="${base}/admin/area/${o.area_id}">${ui.esc(o.area_nama || '-')}</a>` : ui.esc(o.area_nama || '-') },
          { html: ui.num(o.kapasitas), cls: 'num' },
          { html: `${ui.num(o.port_terisi)}<span class="sub">dari ${ui.num(o.kapasitas)}</span>`, cls: 'num' },
          { html: ui.num(o.dipakai), cls: 'num' },
          { html: `<div class="progress ${pct > 85 ? 'warn' : ''}" style="min-width:80px"><i style="width:${pct}%"></i></div><span class="small muted">${pct}%</span>` },
          {
            html: `<div class="acts">${require('../lib/port').tombolPort(res, 'odp', o.id, `Port ODP ${o.kode}`)}
            <a class="act" href="${base}/admin/odp/${o.id}" title="Detail">${ui.icon('eye', 15)}</a>
            <a class="act" href="${base}/admin/odp/${o.id}/edit" title="Edit">${ui.icon('edit', 15)}</a>
            <form method="post" action="${base}/admin/odp/${o.id}/hapus" class="inline"><input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" data-confirm="Hapus ODP ${ui.esc(o.kode)}?">${ui.icon('trash', 15)}</button></form></div>`, cls: 'act-cell'
          }
        ]
      };
    }), { empty: 'Belum ada ODP.' })}
  </div></section>` : ''}
  <div class="grid-2">
    <section class="card" id="form-odc"><header class="card-head"><div><h2>Tambah / Ubah ODC</h2></div></header><div class="card-body">
      <form method="post" action="${base}/admin/odc">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="id" id="odc-id">
        <div class="form-grid">
          ${ui.fld('Kode ODC', `<input class="input" name="kode" id="f-odc-kode" required placeholder="ODC-01"
            data-salin-ke="f-odc-nama" autocomplete="off">`,
    'Nama ODC terisi otomatis mengikuti kode (boleh diubah manual).')}
          ${ui.fld('Nama', `<input class="input" name="nama" id="f-odc-nama" required autocomplete="off"
            data-salin-dari="f-odc-kode">`)}
          ${ui.fld('Area', `<select class="input" name="area_id" id="f-odc-area">
              <option value="">—</option>
              ${areas.map(a => `<option value="${a.id}"${String(areaId) === String(a.id) ? ' selected' : ''}>${ui.esc(a.kode_area)} — ${ui.esc(a.nama)}</option>`).join('')}
            </select>`, 'Fider mengikuti cakupan area yang dipilih.')}
          ${ui.fldRaw('Fider',
    `<select class="input" name="fider_id" id="f-odc-fider" data-fider-url="${base}/admin/api/fider"
              data-fider-ports="${base}/admin/api/fider-ports" data-odc-id="">
              <option value="">— belum terhubung —</option>
              ${fiderList.map(f => `<option value="${f.id}" data-area="${f.area_id || ''}" data-port="${f.jumlah_port || 0}">${ui.esc(f.nama)}${f.kode ? ` (${ui.esc(f.kode)})` : ''} — ${ui.num(f.jumlah_port)} port${f.area_nama ? ` · ${ui.esc(f.area_nama)}` : ''}</option>`).join('')}
            </select>`,
    `Fider jalur feeder OLT → ODC. Kelola di <a href="${base}/admin/fider">Jaringan → Fider</a>.`, 'full')}
          ${ui.fldRaw('Port fider',
    `<select class="input" name="port_fider" id="f-odc-port">
              <option value="">— belum ditentukan —</option>
            </select>
            <span class="fld-hint" id="hint-odc-port-fider">Pilih fider dulu untuk melihat port yang tersedia (jumlah port mengikuti fider).</span>`,
    'Port fider yang dipakai ODC. Port yang sudah dipakai ODC lain tidak bisa dipilih.', 'full')}
          ${ui.fld('Port total', `<input class="input" type="number" min="0" name="port_total" id="f-odc-port_total"
            value="8" data-default="8">`, 'Terisi otomatis <strong>8</strong> — ubah bila kapasitas ODC berbeda.')}
          <div class="full">${ui.lokasi({ name: 'koordinat', id: 'f-odc-koordinat', label: 'Titik koordinat ODC (lat,lng)' })}</div>
          ${ui.fld('Keterangan', ui.input('keterangan', ''))}
        </div>
        <div class="form-actions"><button class="btn btn-primary btn-sm">Simpan ODC</button></div>
      </form>
    </div></section>
    <section class="card" id="form-odp"><header class="card-head"><div><h2>Tambah / Ubah ODP</h2></div></header><div class="card-body">
      <form method="post" action="${base}/admin/odp">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="id" id="odp-id">
        <div class="form-grid">
          ${ui.fld('Kode ODP', `<input class="input" name="kode" id="f-odp-kode" required placeholder="ODP-01"
            data-salin-ke="f-odp-nama" autocomplete="off">`,
    'Nama ODP terisi otomatis mengikuti kode (boleh diubah manual).')}
          ${ui.fld('Nama', `<input class="input" name="nama" id="f-odp-nama" required autocomplete="off"
            data-salin-dari="f-odp-kode">`)}
          ${ui.fld('ODC induk', ui.select('odc_id', db.prepare('SELECT id, kode FROM odc ORDER BY kode').all().map(o => [o.id, o.kode]), '', { placeholder: '—' }))}
          ${ui.fld('Area', ui.select('area_id', areas.map(a => [a.id, `${a.kode_area} — ${a.nama}`]), areaId, { placeholder: '—' }))}
          ${ui.fldRaw('Port ODC induk',
    `<select class="input" name="odc_port" id="f-odc_port" data-port-odc="${base}/admin/api/odc-ports">
      <option value="">— belum ditentukan —</option>
    </select>
    <span class="fld-hint" id="hint-odc-port">Pilih ODC induk dulu untuk melihat port yang tersedia. Port yang sudah terpakai tidak bisa dipilih.</span>`,
    'Port pada ODC induk (maksimal sesuai “Port total” ODC).', 'full')}
          ${ui.fld('Kapasitas port', `<input class="input" type="number" min="1" name="kapasitas" id="f-odp-kapasitas"
            value="8" data-default="8">`, 'Terisi otomatis <strong>8</strong> — ubah bila kapasitas ODP berbeda.')}
          <div class="full">${ui.lokasi({ name: 'koordinat', id: 'f-odp-koordinat', label: 'Titik koordinat ODP (lat,lng)' })}</div>
          ${ui.fld('Keterangan', ui.input('keterangan', ''))}
        </div>
        <div class="form-actions"><button class="btn btn-teal btn-sm">Simpan ODP</button></div>
      </form>
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, {
    title: 'ODC & ODP',
    subtitle: areaInfo ? `Perangkat area ${areaInfo.kode_area}` : 'Kapasitas jaringan optik',
    body,
    script: `<script src="${base}/assets/js/odc-port.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/fider-port.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/odc-odp-sync.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/**
 * **Simpan ODC** (+ hubungan ke **Fider** & **Port fider**) — satu jalur untuk
 * form web, impor Excel massal, dan pemanggil lain.
 *
 * Validasi: fider harus ada & aktif, port fider harus 1..`fider.jumlah_port`,
 * dan port tidak boleh dipakai ODC lain. Bila fider tidak dipilih, port fider
 * otomatis dikosongkan (tidak ada relasi menggantung).
 * @param {object} b nilai form ODC (kode, nama, area_id, port_total, fider_id, port_fider, koordinat, keterangan, id)
 * @param {{req?:object}} opts `req` untuk audit (opsional)
 * @returns {{ok:boolean, message:string, id?:number|null, kode?:string}}
 */
function simpanOdc(b, opts = {}) {
  const req = opts.req || null;
  if (!b.kode || !b.nama) return { ok: false, message: 'Kode dan nama ODC wajib diisi.' };
  // Kode & nama ODC tidak boleh sama dengan ODC lain.
  const dupOdc = require('../lib/duplikat').periksa('odc', { kode: b.kode, nama: b.nama },
    { id: util.toInt(b.id) || 0 });
  if (dupOdc) return { ok: false, message: dupOdc.pesan, dupHref: dupOdc.href || '' };
  const fiderId = util.toInt(b.fider_id) || null;
  let portFider = util.toInt(b.port_fider) || null;
  if (!fiderId) {
    portFider = null;
  } else {
    const f = db.prepare('SELECT * FROM fider WHERE id = ?').get(fiderId);
    if (!f) return { ok: false, message: 'Fider tidak ditemukan — pilih fider yang tersedia.' };
    if (!portFider) return { ok: false, message: 'Pilih port fider yang dipakai ODC ini.' };
    if (portFider < 1 || portFider > Number(f.jumlah_port || 0)) {
      return { ok: false, message:
        `Port fider ${portFider} di luar kapasitas fider ${f.nama} (${f.jumlah_port} port).` };
    }
    const bentrok = db.prepare('SELECT kode FROM odc WHERE fider_id = ? AND port_fider = ? AND id <> ?')
      .get(fiderId, portFider, util.toInt(b.id) || 0);
    if (bentrok) {
      return { ok: false, message:
        `Port fider ${portFider} sudah dipakai ODC ${bentrok.kode}. Pilih port lain.` };
    }
  }
  /* “Port total” terisi otomatis 8: bila field dikosongkan/tidak dikirim, pakai 8
     (bukan 0) supaya ODC baru langsung bisa dipakai ODP. */
  const portTotal = String(b.port_total == null ? '' : b.port_total).trim() === ''
    ? 8 : Math.max(0, util.toInt(b.port_total));
  if (b.id) {
    db.prepare('UPDATE odc SET kode=?, nama=?, area_id=?, port_total=?, fider_id=?, port_fider=?, koordinat=?, keterangan=? WHERE id=?')
      .run(b.kode, b.nama, b.area_id || null, portTotal, fiderId, portFider, b.koordinat || '', b.keterangan || '', b.id);
  } else {
    db.prepare('INSERT INTO odc (kode, nama, area_id, port_total, fider_id, port_fider, koordinat, keterangan) VALUES (?,?,?,?,?,?,?,?)')
      .run(b.kode, b.nama, b.area_id || null, portTotal, fiderId, portFider, b.koordinat || '', b.keterangan || '');
  }
  const fiderTeks = fiderId
    ? ` · fider ${(db.prepare('SELECT nama FROM fider WHERE id=?').get(fiderId) || {}).nama} port ${portFider}`
    : '';
  if (req) auth.audit(req, b.id ? 'ubah ODC' : 'tambah ODC', 'odc', b.id || null, b.kode + fiderTeks);
  return { ok: true, message: `ODC disimpan${fiderTeks}.`, id: util.toInt(b.id) || null, kode: b.kode };
}

/**
 * **Simpan ODP** — satu jalur untuk form web, impor Excel massal, dan pemanggil lain.
 * @param {object} b nilai form ODP (kode, nama, odc_id, odc_port, area_id, kapasitas, koordinat, keterangan, id)
 * @param {{req?:object}} opts `req` untuk audit (opsional)
 * @returns {{ok:boolean, message:string, id?:number|null, kode?:string}}
 */
function simpanOdp(b, opts = {}) {
  const req = opts.req || null;
  if (!b.kode || !b.nama) return { ok: false, message: 'Kode dan nama ODP wajib diisi.' };
  // Kode & nama ODP tidak boleh sama dengan ODP lain.
  const dupOdp = require('../lib/duplikat').periksa('odp', { kode: b.kode, nama: b.nama },
    { id: util.toInt(b.id) || 0 });
  if (dupOdp) return { ok: false, message: dupOdp.pesan, dupHref: dupOdp.href || '' };
  const odcId = util.toInt(b.odc_id) || null;
  const odcPort = util.toInt(b.odc_port) || null;
  // Port ODC induk: harus berada dalam kapasitas & tidak dipakai ODP lain.
  if (odcId && odcPort) {
    const odc = db.prepare('SELECT * FROM odc WHERE id = ?').get(odcId);
    if (!odc) return { ok: false, message: 'ODC induk tidak ditemukan.' };
    const total = Number(odc.port_total || 0);
    if (total && odcPort > total) {
      return { ok: false, message: `Port ${odcPort} melebihi port total ODC ${odc.kode} (${total} port).` };
    }
    const bentrok = db.prepare('SELECT kode FROM odp WHERE odc_id = ? AND odc_port = ? AND id <> ?')
      .get(odcId, odcPort, util.toInt(b.id, 0));
    if (bentrok) {
      return { ok: false, message: `Port ODC ${odcPort} pada ${odc.kode} sudah dipakai ODP ${bentrok.kode}. Pilih port lain.` };
    }
  }
  if (b.id) db.prepare('UPDATE odp SET kode=?, nama=?, odc_id=?, odc_port=?, area_id=?, kapasitas=?, port_total=?, koordinat=?, keterangan=? WHERE id=?')
    .run(b.kode, b.nama, odcId, odcId ? odcPort : null, b.area_id || null, util.toInt(b.kapasitas), util.toInt(b.kapasitas), b.koordinat || '', b.keterangan || '', b.id);
  else db.prepare('INSERT INTO odp (kode, nama, odc_id, odc_port, area_id, kapasitas, port_total, koordinat, keterangan) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(b.kode, b.nama, odcId, odcId ? odcPort : null, b.area_id || null, util.toInt(b.kapasitas), util.toInt(b.kapasitas), b.koordinat || '', b.keterangan || '');
  hitungOdp();
  if (req) auth.audit(req, b.id ? 'ubah ODP' : 'tambah ODP', 'odp', b.id || null, b.kode);
  return { ok: true, message: 'ODP disimpan.', id: util.toInt(b.id) || null, kode: b.kode };
}

r.post('/odc', auth.guard('jaringan'), (req, res) => {
  const b = req.body || {};
  const out = simpanOdc(b, { req });
  /* `dupHref` = tautan ke data yang sudah ada → tombol “Buka data yang sudah ada”
     pada pesan galat (sama seperti form pelanggan/layanan). */
  if (!out.ok) return auth.go(res, '/admin/odp', '', out.message, out.dupHref || '');
  return auth.go(res, '/admin/odp' + (b.area_id ? `?area=${b.area_id}&tab=odc` : ''), out.message);
});
r.get('/odc/:id(\\d+)/edit', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM odc WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/odp', '', 'ODC tidak ditemukan.');
  res.redirect(`${res.locals.base}/admin/odc/${d.id}`);
});
r.get('/odc/:id(\\d+)', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM odc WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/odp', '', 'ODC tidak ditemukan.');
  const areas = db.prepare('SELECT id, nama, kode_area FROM area ORDER BY nama').all();
  const base = res.locals.base;
  const fiderList = db.prepare(`SELECT f.*, a.nama AS area_nama FROM fider f LEFT JOIN area a ON a.id = f.area_id
    WHERE f.aktif = 1 OR f.id = ? ORDER BY f.nama`).all(d.fider_id || 0);
  const fiderSekarang = d.fider_id ? db.prepare('SELECT * FROM fider WHERE id = ?').get(d.fider_id) : null;
  const portsFider = [];
  for (let i = 1; i <= Number((fiderSekarang && fiderSekarang.jumlah_port) || 0); i++) {
    const pakai = db.prepare('SELECT kode FROM odc WHERE fider_id = ? AND port_fider = ? AND id <> ?')
      .get(d.fider_id, i, d.id);
    portsFider.push({ port: i, terpakai: !!pakai, kode: pakai ? pakai.kode : '' });
  }
  const body = `<div class="row between" style="margin-bottom:14px"><h2 style="font-size:19px">${ui.esc(d.kode)} · ${ui.esc(d.nama)}</h2>
    <a class="btn btn-ghost" href="${base}/admin/odp">Kembali</a></div>
    <section class="card"><header class="card-head"><div><h2>Data ODC</h2>
      <p>Fider &amp; port fider yang dipakai ODC ini</p></div></header><div class="card-body">
    <form method="post" action="${base}/admin/odc"><input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="id" value="${d.id}">
      <div class="form-grid">${ui.fld('Kode', `<input class="input" name="kode" id="f-odc-kode" required
        value="${ui.esc(d.kode)}" data-salin-ke="f-odc-nama" autocomplete="off">`)}
      ${ui.fld('Nama', `<input class="input" name="nama" id="f-odc-nama" required
        value="${ui.esc(d.nama)}" data-salin-dari="f-odc-kode" autocomplete="off">`,
    'Terisi otomatis mengikuti kode; ubah bila nama ODC berbeda.')}
      ${ui.fld('Area', ui.select('area_id', areas.map(a => [a.id, a.nama]), d.area_id, { placeholder: '—' }))}
      ${ui.fldRaw('Fider',
    `<select class="input" name="fider_id" id="f-odc-fider" data-fider-ports="${base}/admin/api/fider-ports" data-odc-id="${d.id}">
        <option value="">— belum terhubung —</option>
        ${fiderList.map(f => `<option value="${f.id}"${Number(d.fider_id) === Number(f.id) ? ' selected' : ''}>${ui.esc(f.nama)} — ${ui.num(f.jumlah_port)} port</option>`).join('')}
      </select>`, `Kelola fider di <a href="${base}/admin/fider">Jaringan → Fider</a>.`)}
      ${ui.fldRaw('Port fider',
    `<select class="input" name="port_fider" id="f-odc-port">
        <option value="">— belum ditentukan —</option>
        ${portsFider.map(p => `<option value="${p.port}"${Number(d.port_fider) === p.port ? ' selected' : ''}${p.terpakai ? ' disabled' : ''}>Port ${p.port}${p.terpakai ? ` (dipakai ${ui.esc(p.kode)})` : ''}</option>`).join('')}
      </select>
      <span class="fld-hint" id="hint-odc-port-fider">${fiderSekarang
    ? `Fider ${ui.esc(fiderSekarang.nama)} punya ${ui.num(fiderSekarang.jumlah_port)} port.`
    : 'Pilih fider dulu untuk melihat port yang tersedia.'}</span>`,
    'Port fider yang dipakai ODC. Port yang sudah dipakai ODC lain tidak bisa dipilih.')}
      ${ui.fld('Port total', `<input class="input" type="number" min="0" name="port_total" id="f-odc-port_total"
        value="${ui.esc(d.port_total == null || d.port_total === '' ? 8 : d.port_total)}" data-default="8">`,
    'Terisi otomatis <strong>8</strong> bila masih kosong.')}
      <div class="full">${ui.lokasi({ name: 'koordinat', id: 'f-odc-koordinat', value: d.koordinat, label: 'Titik koordinat ODC (lat,lng)' })}</div>
      ${ui.fld('Keterangan', ui.input('keterangan', d.keterangan))}</div>
      <div class="form-actions"><button class="btn btn-primary">Simpan</button></div></form></div></section>
    ${require('../lib/port').kartuPort(res, 'odc', d.id)}`;
  res.send(ui.layoutAdmin(res, {
    title: 'Edit ODC', subtitle: d.kode, body,
    script: `<script src="${base}/assets/js/fider-port.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/odc-odp-sync.js?v=${res.locals.assetVersion}"></script>`
  }));
});
r.post('/odc/:id(\\d+)/hapus', auth.guard('jaringan'), (req, res) => {
  db.prepare('UPDATE odp SET odc_id=NULL WHERE odc_id=?').run(req.params.id);
  db.prepare('DELETE FROM odc WHERE id=?').run(req.params.id);
  auth.go(res, '/admin/odp', 'ODC dihapus.');
});

r.post('/odp', auth.guard('jaringan'), (req, res) => {
  const b = req.body || {};
  const out = simpanOdp(b, { req });
  if (!out.ok) return auth.go(res, '/admin/odp', '', out.message, out.dupHref || '');
  return auth.go(res, '/admin/odp' + (b.area_id ? `?area=${b.area_id}&tab=odp` : ''), out.message);
});
/* ------------------------------------------------- Sinkronisasi ODC & ODP */

/** Kartu ringkas angka data ODC/ODP (dipakai halaman sinkronisasi). */
function kartuRingkasOdp(ring) {
  const pct = ring.kapasitas ? Math.round((ring.portTerpakai / ring.kapasitas) * 100) : 0;
  return `<div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('ODC', ui.num(ring.odc), { icon: 'box', color: '#0ea5e9', foot: `${ui.num(ring.odcPortTerpakai)}/${ui.num(ring.odcPortTotal)} port terpakai` })}
    ${ui.statCard('ODP', ui.num(ring.odp), { icon: 'plug', color: '#14b8a6', foot: `${ui.num(ring.layananBerOdp)} layanan ber-ODP` })}
    ${ui.statCard('Port ODP terpakai', ui.num(ring.portTerpakai), { icon: 'signal', color: '#8b5cf6', foot: `dari ${ui.num(ring.kapasitas)} port (${pct}%)` })}
    ${ui.statCard('Port ODP kosong', ui.num(ring.portKosong), { icon: 'check', color: '#22c55e', foot: 'siap dipakai pelanggan baru' })}
  </div>`;
}

/** Tabel perbaikan otomatis (jumlah + keterangan + status hasil putaran ini). */
function tabelPerbaikan(perbaikan, hasil) {
  const peta = new Map((hasil || []).map(h => [h.kode, h]));
  return ui.tabel(
    [{ label: 'Perbaikan' }, { label: 'Perlu dirapikan', cls: 'num' }, { label: 'Keterangan' }, { label: 'Hasil putaran ini' }],
    perbaikan.map(p => {
      const h = peta.get(p.kode);
      const hasilTeks = !h ? '<span class="muted small">—</span>'
        : (h.error ? ui.badge('gagal', 'red') + `<span class="sub">${ui.esc(h.error)}</span>`
          : (h.jumlah ? ui.badge(`${ui.num(h.jumlah)} dirapikan`, 'green') : ui.badge('tidak ada', 'slate')));
      return {
        cells: [
          { html: `<strong>${ui.esc(p.nama)}</strong><span class="sub mono">${ui.esc(p.kode)}</span>` },
          { html: p.jumlah ? `<span class="badge" style="--b-bg:#fef3c7;--b-ink:#b45309">${ui.num(p.jumlah)}</span>` : ui.num(0), cls: 'num' },
          { html: `<span class="small muted">${ui.esc(p.keterangan)}</span>` },
          { html: hasilTeks }
        ]
      };
    }),
    { empty: 'Tidak ada langkah perbaikan.' });
}

/** Daftar temuan yang harus dicek manual (tidak diubah otomatis). */
function daftarManual(manual, base) {
  if (!manual.length) {
    return `<div class="alert ok">${ui.icon('check', 17)}<span>Tidak ada bentrok port yang perlu dicek manual.
      Semua port ODC, port fider, dan port ODP dipakai paling banyak satu perangkat/pelanggan.</span></div>`;
  }
  return manual.map(m => `<div class="sub-box" style="margin-top:10px">
    <h4>${ui.icon('warning', 14)} ${ui.esc(m.nama)}
      <span class="badge" style="--b-bg:#fee2e2;--b-ink:#b91c1c">${ui.num(m.jumlah)}</span></h4>
    <p class="small muted" style="margin:2px 0 8px">${ui.esc(m.keterangan)}</p>
    <div class="stack" style="gap:4px">
      ${(m.items || []).map(it => `<div class="kv"><span class="k mono small">${ui.esc(it.label)}</span>
        <span class="v"><a class="small" href="${base}${ui.esc(it.href)}">buka data →</a></span></div>`).join('')}
      ${m.jumlah > (m.items || []).length
        ? `<span class="small muted">… dan ${ui.num(m.jumlah - (m.items || []).length)} temuan lainnya</span>` : ''}
    </div>
  </div>`).join('');
}

r.get('/odp/sinkron', auth.guard('jaringan'), (req, res) => {
  const base = res.locals.base;
  const data = sinkronOdp.periksa();
  const terakhir = data.terakhir;
  const body = `
  ${ui.flashHtml(res.locals.flash)}
  <div class="dash-bar" style="margin-bottom:14px">
    ${ui.tabs([
    { key: 'semua', label: 'ODC & ODP', href: `${base}/admin/odp` },
    { key: 'odc', label: 'ODC', href: `${base}/admin/odp?tab=odc` },
    { key: 'odp', label: 'ODP', href: `${base}/admin/odp?tab=odp` },
    { key: 'sinkron', label: 'Sinkronisasi', href: `${base}/admin/odp/sinkron` },
    { key: 'impor', label: 'Impor Excel', href: `${base}/admin/odp/impor` }
  ], 'sinkron')}
    <span class="small muted">${terakhir.at
    ? `Sinkronisasi terakhir: ${ui.waktu(terakhir.at)}${terakhir.pesan ? ` · ${ui.esc(terakhir.pesan)}` : ''}`
    : 'Belum pernah dijalankan'}</span>
  </div>

  <div class="alert info">${ui.icon('info', 17)}
    <span>Sinkronisasi memeriksa &amp; merapikan data <strong>ODC</strong>, <strong>ODP</strong>, dan tautannya ke
      <strong>fider</strong> serta <strong>layanan</strong>. Perbaikan otomatis hanya menyentuh angka cache dan tautan
      yang menggantung; bentrok port (yang butuh keputusan admin) hanya <em>dilaporkan</em> beserta tautannya.</span></div>

  ${kartuRingkasOdp(data.ringkas)}

  <div class="grid-2" style="margin-bottom:16px">
    <div class="stat-card" style="--kpi:#f59e0b">
      <span class="kpi-label">Bisa dirapikan otomatis</span>
      <strong class="kpi-value">${ui.num(data.totalPerbaikan)}</strong>
      <span class="kpi-sub">baris data (angka cache &amp; tautan menggantung)</span>
    </div>
    <div class="stat-card" style="--kpi:${data.totalManual ? '#ef4444' : '#22c55e'}">
      <span class="kpi-label">Perlu dicek manual</span>
      <strong class="kpi-value">${ui.num(data.totalManual)}</strong>
      <span class="kpi-sub">${data.totalManual ? 'bentrok port — tidak diubah otomatis' : 'tidak ada bentrok port'}</span>
    </div>
  </div>

  <section class="card" style="margin-bottom:16px">
    <header class="card-head"><div><h2>${ui.icon('refresh', 16)} Jalankan Sinkronisasi</h2>
      <p>${ui.num(data.totalPerbaikan)} baris siap dirapikan. Aman dijalankan berulang (idempoten).</p></div>
      <div class="row" style="gap:6px">
        <a class="btn btn-ghost btn-sm" href="${base}/admin/odp">${ui.icon('eye', 14)} Lihat daftar ODC &amp; ODP</a>
        <form method="post" action="${base}/admin/odp/sinkron" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <button class="btn btn-teal btn-sm" data-confirm="Jalankan sinkronisasi data ODC &amp; ODP sekarang? Hanya angka cache &amp; tautan menggantung yang dirapikan.">
            ${ui.icon('refresh', 15)} Sinkronkan sekarang</button>
        </form>
      </div>
    </header>
    <div class="card-body">
      ${data.totalPerbaikan
    ? `<div class="alert info">${ui.icon('info', 17)}<span>Ada ${ui.num(data.totalPerbaikan)} baris yang bisa dirapikan — klik
          <strong>Sinkronkan sekarang</strong> untuk memperbaikinya.</span></div>`
    : `<div class="alert ok">${ui.icon('check', 17)}<span>Data ODC &amp; ODP sudah konsisten — tidak ada yang perlu dirapikan.</span></div>`}
      ${tabelPerbaikan(data.perbaikan, null)}
    </div>
  </section>

  <section class="card">
    <header class="card-head"><div><h2>${ui.icon('warning', 16)} Perlu Dicek Manual</h2>
      <p>Bentrok port tidak diubah otomatis agar tidak salah memindahkan perangkat/pelanggan.</p></div>
      ${data.manual.length ? ui.badge(`${ui.num(data.totalManual)} temuan`, 'red', true) : ui.badge('bersih', 'green')}</header>
    <div class="card-body">${daftarManual(data.manual, base)}</div>
  </section>`;
  res.send(ui.layoutAdmin(res, { title: 'Sinkronisasi ODC & ODP', subtitle: 'Rapikan data ODC, ODP, port & tautannya', body }));
});

r.post('/odp/sinkron', auth.guard('jaringan'), (req, res) => {
  let hasil;
  try {
    hasil = sinkronOdp.jalankan({ oleh: req.user ? req.user.nama : 'sistem' });
  } catch (err) {
    return auth.go(res, '/admin/odp/sinkron', '', `Sinkronisasi gagal: ${err.message}`);
  }
  auth.audit(req, 'sinkronisasi ODC & ODP', 'odp', null,
    `${hasil.berubah} baris dirapikan · ${hasil.sesudah.totalManual} temuan manual`);
  const pesan = hasil.message
    + (hasil.sesudah.totalManual ? ` ${hasil.sesudah.totalManual} temuan port perlu dicek manual (lihat daftar di bawah).` : '');
  auth.go(res, '/admin/odp/sinkron', pesan);
});

/** JSON untuk integrasi/uji: hasil pemeriksaan (tanpa mengubah data). */
r.get('/api/odp/sinkron', auth.guard('jaringan'), (req, res) => {
  res.json(sinkronOdp.periksa());
});

r.get('/odp/:id(\\d+)/edit', auth.guard('jaringan'), (req, res) => res.redirect(`${res.locals.base}/admin/odp/${req.params.id}`));
/**
 * Ubah **Port ODC induk** satu ODP dari halaman Detail ODP.
 *
 * Body: `{ _csrf, odc_port }` — kosong = lepas port.
 * Validasi sama dengan form ODP: port harus 1..`odc.port_total`, tidak boleh
 * dipakai ODP lain, dan ODP harus sudah punya ODC induk.
 */
r.post('/odp/:id(\\d+)/port-odc', auth.guard('jaringan'), (req, res) => {
  const kembali = `/admin/odp/${req.params.id}`;
  const d = db.prepare('SELECT * FROM odp WHERE id = ?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/odp', '', 'ODP tidak ditemukan.');
  if (!d.odc_id) {
    return auth.go(res, kembali, '',
      'ODP ini belum punya ODC induk. Pilih ODC induk pada form Data ODP lalu simpan terlebih dahulu.');
  }
  const odc = db.prepare('SELECT * FROM odc WHERE id = ?').get(d.odc_id);
  if (!odc) return auth.go(res, kembali, '', 'ODC induk tidak ditemukan.');

  const lama = Number(d.odc_port) || null;
  const baru = String(req.body.odc_port == null ? '' : req.body.odc_port).trim() === ''
    ? null : util.toInt(req.body.odc_port);

  if (baru == null) {
    db.prepare('UPDATE odp SET odc_port = NULL WHERE id = ?').run(d.id);
    auth.audit(req, 'ubah port ODC', 'odp', d.id, `${d.kode}: port ${lama || '-'} → dilepas`);
    return auth.go(res, kembali, `Port ODC induk ODP ${d.kode} dilepas (sebelumnya port ${lama || '-'}).`);
  }
  if (!(baru >= 1)) return auth.go(res, kembali, '', 'Nomor port tidak valid (minimal 1).');
  const total = Number(odc.port_total || 0);
  if (total && baru > total) {
    return auth.go(res, kembali, '',
      `Port ${baru} melebihi port total ODC ${odc.kode} (${total} port). Naikkan “Port total” ODC dulu bila perlu.`);
  }
  const bentrok = db.prepare('SELECT kode, nama FROM odp WHERE odc_id = ? AND odc_port = ? AND id <> ?')
    .get(odc.id, baru, d.id);
  if (bentrok) {
    return auth.go(res, kembali, '',
      `Port ${baru} pada ODC ${odc.kode} sudah dipakai ODP ${bentrok.kode}${bentrok.nama ? ` (${bentrok.nama})` : ''}. Pilih port lain.`);
  }
  if (lama === baru) return auth.go(res, kembali, `Port ODC induk ODP ${d.kode} tetap port ${baru}.`);

  db.prepare('UPDATE odp SET odc_port = ? WHERE id = ?').run(baru, d.id);
  auth.audit(req, 'ubah port ODC', 'odp', d.id, `${d.kode}: port ${lama || '-'} → ${baru} (ODC ${odc.kode})`);
  auth.go(res, kembali, `Port ODC induk ODP ${d.kode} diubah dari ${lama ? `port ${lama}` : 'tanpa port'} ke port ${baru} pada ODC ${odc.kode}.`);
});

r.get('/odp/:id(\\d+)', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT o.*, c.kode AS odc_kode, a.nama AS area_nama FROM odp o LEFT JOIN odc c ON c.id=o.odc_id LEFT JOIN area a ON a.id=o.area_id WHERE o.id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/odp', '', 'ODP tidak ditemukan.');
  const odcs = db.prepare('SELECT id, kode FROM odc ORDER BY kode').all();
  const areas = db.prepare('SELECT id, nama FROM area ORDER BY nama').all();
  const layanan = db.prepare(`SELECT l.*, p.nama AS pelanggan FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id WHERE l.odp_id=? ORDER BY p.nama`).all(d.id);
  const kap = d.kapasitas || d.port_total || 0;
  const perPort = new Map(layanan.filter(l => l.port_odp).map(l => [Number(l.port_odp), l]));
  const kotakPort = [];
  for (let i = 1; i <= (kap || 0); i++) {
    const l = perPort.get(i);
    kotakPort.push(`<div class="port-cell${l ? ' isi' : ''}"><span class="port-no">${i}</span>
      ${l ? `<a href="${res.locals.base}/admin/layanan/${l.id}" class="port-nama">${ui.esc(l.pelanggan)}</a><span class="port-kode mono">${ui.esc(l.kode)}</span>` : '<span class="port-kosong">kosong</span>'}</div>`);
  }
  const tanpaPort = layanan.filter(l => !l.port_odp);
  const body = `<div class="row between" style="margin-bottom:14px"><div><h2 style="font-size:19px">${ui.esc(d.kode)} · ${ui.esc(d.nama)}</h2>
    <p class="muted small">${ui.esc(d.odc_kode || '-')} · ${ui.esc(d.area_nama || '-')} · kapasitas ${kap} port</p></div>
    <a class="btn btn-ghost" href="${res.locals.base}/admin/odp">Kembali</a></div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Data ODP</h2></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/odp"><input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="id" value="${d.id}">
        <div class="form-grid">${ui.fld('Kode', `<input class="input" name="kode" id="f-odp-kode" required
          value="${ui.esc(d.kode)}" data-salin-ke="f-odp-nama" autocomplete="off">`)}
        ${ui.fld('Nama', `<input class="input" name="nama" id="f-odp-nama" required
          value="${ui.esc(d.nama)}" data-salin-dari="f-odp-kode" autocomplete="off">`,
    'Terisi otomatis mengikuti kode; ubah bila nama ODP berbeda.')}
        ${ui.fld('ODC induk', ui.select('odc_id', odcs.map(o => [o.id, o.kode]), d.odc_id, { placeholder: '—' }))}
        ${ui.fld('Area', ui.select('area_id', areas.map(a => [a.id, a.nama]), d.area_id, { placeholder: '—' }))}
        ${ui.fldRaw('Port ODC induk',
    `<select class="input" name="odc_port" id="f-odc_port" data-port-odc="${res.locals.base}/admin/api/odc-ports"
        data-odp-id="${d.id}" data-current="${d.odc_port || ''}">
      <option value="">${d.odc_port ? 'Port ' + d.odc_port : '— belum ditentukan —'}</option>
    </select><span class="fld-hint" id="hint-odc-port">Memuat semua port ODC induk…</span>`, '', 'full')}
        ${ui.fld('Kapasitas', `<input class="input" type="number" min="1" name="kapasitas" id="f-odp-kapasitas"
          value="${ui.esc(d.kapasitas == null || d.kapasitas === '' ? 8 : d.kapasitas)}" data-default="8">`)}
        <div class="full">${ui.lokasi({ name: 'koordinat', id: 'f-odp-koordinat', value: d.koordinat, label: 'Titik koordinat ODP (lat,lng)' })}</div></div>
        <div class="form-actions"><button class="btn btn-primary">Simpan</button></div></form>
    </div></section>
    ${require('../lib/port').kartuPortOdcInduk(res, d.id)}
    <section class="card"><header class="card-head"><div><h2>Peta Port ODP</h2><p>${perPort.size} dari ${kap} port terpakai</p></div></header><div class="card-body">
      <div class="port-grid">${kotakPort.join('') || '<p class="muted small">Kapasitas port belum diisi.</p>'}</div>
      ${tanpaPort.length ? `<p class="small muted" style="margin-top:10px">${tanpaPort.length} layanan belum diberi nomor port: ${tanpaPort.slice(0, 6).map(l => ui.esc(l.kode)).join(', ')}${tanpaPort.length > 6 ? '…' : ''}</p>` : ''}
    </div></section>
    ${require('../lib/port').kartuPort(res, 'odp', d.id)}
    <section class="card"><header class="card-head"><div><h2>Pelanggan Terhubung</h2><p>${layanan.length} / ${kap} port terpakai</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Port', cls: 'num' }, { label: 'Layanan' }, { label: 'Pelanggan' }, { label: 'Status' }],
    layanan.map(l => ({
      cells: [
        { html: l.port_odp ? ui.num(l.port_odp) : '<span class="muted">—</span>', cls: 'num' },
        { html: `<a class="mono" href="${res.locals.base}/admin/layanan/${l.id}">${ui.esc(l.kode)}</a>` },
        { html: ui.esc(l.pelanggan) }, { html: ui.statusLayanan(l.status) }
      ]
    })), { empty: 'Belum ada pelanggan di ODP ini.' })}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, {
    title: 'Detail ODP', subtitle: d.kode, body,
    script: `<script src="${res.locals.base}/assets/js/odc-port.js?v=${res.locals.assetVersion}"></script>
      <script src="${res.locals.base}/assets/js/odc-odp-sync.js?v=${res.locals.assetVersion}"></script>`
  }));
});
r.post('/odp/:id(\\d+)/hapus', auth.guard('jaringan'), (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS c FROM layanan WHERE odp_id=?').get(req.params.id).c;
  if (n) return auth.go(res, '/admin/odp', '', `ODP masih punya ${n} layanan. Pindahkan layanan dulu.`);
  db.prepare('UPDATE pelanggan SET odp_id=NULL WHERE odp_id=?').run(req.params.id);
  db.prepare('DELETE FROM odp WHERE id=?').run(req.params.id);
  auth.go(res, '/admin/odp', 'ODP dihapus.');
});

/* Router diekspor langsung (dipakai `server.js`); helper ditempel sebagai properti. */
module.exports = r;
module.exports.operatorArea = operatorArea;
module.exports.operatorList = operatorList;
/* Dipakai impor Excel massal ODC & ODP agar aturannya sama dengan form web. */
module.exports.simpanOdc = simpanOdc;
module.exports.simpanOdp = simpanOdp;

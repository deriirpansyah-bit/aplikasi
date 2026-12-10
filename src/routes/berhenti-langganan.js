'use strict';

/**
 * Menu **Pelanggan → Berhenti Langganan**.
 *
 * Form mencakup (sesuai kebutuhan lapangan): nama pelanggan, no. layanan, alamat,
 * no. WhatsApp, alasan, status modem (Sudah/Belum diambil) dan serial number-nya.
 * Data bisa ditambah, diedit, dan dihapus; setiap penyimpanan mengirim WhatsApp ke
 * **grup tujuan “Berhenti Langganan”** memakai template `berhenti_langganan_grup`.
 *
 * Penyimpanan & efek nyata ada di `src/lib/berhenti-langganan.js`.
 */

const express = require('express');
const { db } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const berhenti = require('../lib/berhenti-langganan');
const notif = require('../lib/notif');

const r = express.Router();

/**
 * Daftar serial modem yang benar-benar terpasang untuk pelanggan/layanan ini.
 * Sumber: `inventaris_serial` (status terpasang) + `layanan.serial_number` sebagai
 * cadangan untuk data lama yang belum tercatat di stok aset.
 */
function serialTerpasang(pelangganId, layananId) {
  const out = [];
  const dilihat = new Set();
  const tambah = (serial, item_nama, tanggal_pakai) => {
    const sn = String(serial || '').trim();
    if (!sn || dilihat.has(sn.toLowerCase())) return;
    dilihat.add(sn.toLowerCase());
    out.push({ serial: sn, item_nama: item_nama || '', tanggal_pakai: tanggal_pakai || '' });
  };
  try {
    if (pelangganId) {
      for (const r of require('../lib/modem').terpasang(pelangganId)) tambah(r.serial, r.item_nama, r.tanggal_pakai);
    }
    if (!out.length && layananId) {
      const row = db.prepare(`SELECT s.serial, i.nama AS item_nama, s.tanggal_pakai
        FROM inventaris_serial s LEFT JOIN inventaris_item i ON i.id = s.item_id
        WHERE s.layanan_id = ? AND s.status = 'terpasang'`).all(layananId);
      for (const r of row) tambah(r.serial, r.item_nama, r.tanggal_pakai);
    }
    const lay = layananId ? db.prepare('SELECT serial_number FROM layanan WHERE id = ?').get(layananId) : null;
    if (lay && lay.serial_number) tambah(lay.serial_number, 'Serial pada layanan', '');
  } catch (e) { /* opsional */ }
  return out;
}

function badgeWa(status) {
  if (status === 'terkirim') return ui.badge('WA terkirim', 'green');
  if (status === 'gagal') return ui.badge('WA gagal', 'red');
  return ui.badge('belum dikirim', 'slate');
}

function badgeModem(v) {
  return String(v) === 'sudah' ? ui.badge('Sudah diambil', 'green') : ui.badge('Belum diambil', 'amber');
}

/** Form tambah/edit (dipakai halaman utama maupun halaman edit). */
function formBerhenti(res, data = {}, opts = {}) {
  const base = res.locals.base;
  const d = data || {};
  const info = notif.infoGrupBerhenti();
  const statusGrup = info.grupAktif.length
    ? `<span class="small">${ui.num(info.grupAktif.length)} grup tujuan aktif:
        ${info.grupAktif.map(g => `<strong>${ui.esc(g.nama)}</strong>`).join(', ')}</span>`
    : `<span class="small" style="color:var(--danger)">Belum ada ID grup tujuan “Berhenti Langganan”.
        Isi di WhatsApp Gateway → Template Pesan → ID Grup WhatsApp.</span>`;
  return `<section class="card" id="form-berhenti">
    <header class="card-head"><div><h2>${opts.judul || 'Form Berhenti Langganan'}</h2>
      <p>Data ini menghentikan layanan dan mengirim notifikasi ke grup “Berhenti Langganan”.</p></div>
      ${info.otomatis ? ui.badge('WA otomatis aktif', 'green') : ui.badge('WA otomatis nonaktif', 'slate')}</header>
    <div class="card-body">
      <div class="alert info" style="margin-bottom:14px">${ui.icon('chat', 17)}
        <span>${statusGrup}<br>Template: <span class="mono">${ui.esc(info.template)}</span>
          ${info.templateAktif ? ui.badge('aktif', 'green') : ui.badge('nonaktif — tidak dikirim', 'amber')}</span></div>
      ${opts.error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.error)}</span></div>` : ''}
      <form method="post" action="${base}/admin/berhenti-langganan" data-berhenti-form>
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input type="hidden" name="id" value="${d.id || ''}">
        <input type="hidden" name="layanan_id" id="f-layanan_id" value="${d.layanan_id || ''}">
        <input type="hidden" name="pelanggan_id" id="f-pelanggan_id" value="${d.pelanggan_id || ''}">
        <div class="form-grid cols-2">
          ${ui.fldRaw('No. Layanan <span class="req">*</span>',
    `<div class="bh-cari">
      <input class="input mono" name="no_layanan" id="f-no_layanan" required
        value="${ui.esc(d.no_layanan || '')}" placeholder="mis. ckn00001" autocomplete="off"
        data-cari-pelanggan="${base}/admin/berhenti-langganan/cari">
      <span class="small muted" id="bh-cari-info">Ketik no. layanan / nama / no. HP untuk mengisi otomatis.</span>
    </div>
    <div class="bh-hasil" id="bh-hasil"></div>`, 'Layanan yang ditandai berhenti. Pilih dari daftar agar nama/alamat/WA terisi otomatis.')}
          ${ui.fldRaw('Nama Pelanggan <span class="req">*</span>', ui.input('nama', d.nama || '', { required: true, placeholder: 'Nama sesuai data pelanggan' }))}
          ${ui.fldRaw('No. WhatsApp <span class="req">*</span>',
    ui.input('no_wa', d.no_wa || '', { required: true, placeholder: '08xxxxxxxxxx' }),
    'Nomor pelanggan (dipakai bila “Kirim juga ke pelanggan” dicentang).')}
          ${ui.fld('Tanggal berhenti', ui.input('tanggal', d.tanggal || ui.today(), { type: 'date' }))}
          ${ui.fldRaw('Alamat <span class="req">*</span>', ui.textarea('alamat', d.alamat || '', { rows: 2, required: true }), '', 'full')}
          ${ui.fldRaw('Alasan berhenti <span class="req">*</span>',
    ui.textarea('alasan', d.alasan || '', { rows: 2, required: true, placeholder: 'mis. pindah rumah, tidak melanjutkan langganan' }),
    'Ikut dikirim ke grup WhatsApp.', 'full')}
          ${ui.fld('Pilihan modem diambil', ui.select('modem_diambil', berhenti.opsiModem(), d.modem_diambil || 'belum'),
    'Bila “Sudah diambil”, serial number dikembalikan ke stok aset.')}
          ${ui.fldRaw('Serial Number Modem',
    `<input class="input mono" name="serial_number" id="f-serial_number" list="daftar-serial" autocomplete="off"
        value="${ui.esc(d.serial_number || '')}" placeholder="Pilih / ketik SN modem">
      <datalist id="daftar-serial">
        ${serialTerpasang(d.pelanggan_id || d.layanan_id).map(x => `<option value="${ui.esc(x.serial)}">${ui.esc(x.item_nama || 'Modem')}${x.tanggal_pakai ? ' · dipasang ' + ui.esc(x.tanggal_pakai) : ''}</option>`).join('')}
      </datalist>`,
    'Diambil dari <strong>serial modem yang terpasang</strong> pada pelanggan (Inventaris → Aset Serial Number). '
    + 'Memilih serial otomatis menandai modem “Sudah diambil”.', 'full')}
          ${ui.fld('Status data', ui.select('status', berhenti.opsiStatus(), d.status || 'berhenti'))}
          ${ui.fld('Nonaktifkan layanan', ui.select('nonaktifkan_layanan', [['1', 'Ya — layanan jadi berhenti'], ['0', 'Tidak — hanya catat data']], String(d.nonaktifkan_layanan == null ? 1 : d.nonaktifkan_layanan)),
    'Status pelanggan juga diubah ke master “Berhenti” bila ada.')}
          ${ui.fldRaw('Kirim notifikasi', `<div class="stack" style="gap:6px">
            <label class="chk"><input type="checkbox" name="kirim_wa" value="1"${d.kirim_wa === 0 ? '' : ' checked'}><span>Kirim WhatsApp ke grup “Berhenti Langganan”</span></label>
            <label class="chk"><input type="checkbox" name="kirim_wa_pelanggan" value="1"${d.kirim_wa_pelanggan ? ' checked' : ''}><span>Kirim juga ke nomor pelanggan</span></label>
          </div>`, 'Pesan memakai template grup berhenti langganan (variabel diisi otomatis).', 'full')}
          ${ui.fld('Catatan internal', ui.textarea('catatan', d.catatan || '', { rows: 2 }), 'Tidak dikirim ke WhatsApp.', 'full')}
        </div>
        <div class="form-actions">
          <button class="btn btn-primary">${ui.icon('check', 16)} ${d.id ? 'Simpan perubahan' : 'Simpan & kirim notifikasi'}</button>
          ${d.id ? `<a class="btn btn-ghost" href="${base}/admin/berhenti-langganan">Batal</a>` : ''}
        </div>
      </form>
    </div>
  </section>`;
}

/* ------------------------------------------------------------------ halaman */

function halamanBerhenti(res, opts = {}) {
  const base = res.locals.base;
  const filter = {
    q: String(opts.q || '').trim(),
    modem: opts.modem || '',
    status: opts.status || ''
  };
  const rows = berhenti.daftar(filter);
  const s = berhenti.ringkas();
  const edit = opts.edit ? berhenti.ambil(opts.edit) : null;

  const tabel = ui.tabel([
    { label: 'No', cls: 'num' }, { label: 'Tanggal' }, { label: 'Pelanggan' }, { label: 'No. Layanan' },
    { label: 'No. WhatsApp' }, { label: 'Alasan' }, { label: 'Modem' }, { label: 'Serial' },
    { label: 'Status WA' }, { label: 'Aksi', cls: 'act-cell' }
  ], rows.map(b => ({
    cells: [
      { html: String(b.id), cls: 'num' },
      { html: ui.tgl(b.tanggal) },
      { html: `${ui.esc(b.nama)}${b.alamat ? `<span class="sub">${ui.esc(String(b.alamat).slice(0, 46))}</span>` : ''}` },
      { html: `<span class="mono">${ui.esc(b.no_layanan || '-')}</span>` },
      { html: `<span class="mono small">${ui.esc(b.no_wa || '-')}</span>` },
      { html: `<span class="small">${ui.esc(String(b.alasan || '-').slice(0, 60))}</span>` },
      { html: badgeModem(b.modem_diambil) },
      { html: b.serial_number ? `<span class="mono small">${ui.esc(b.serial_number)}</span>` : '<span class="muted">-</span>' },
      { html: `${badgeWa(b.wa_grup_status)}${b.wa_grup_pesan ? `<span class="sub">${ui.esc(String(b.wa_grup_pesan).slice(0, 70))}</span>` : ''}` },
      {
        html: `<div class="acts">
          <a class="act" href="${base}/admin/berhenti-langganan/${b.id}/edit" title="Edit">${ui.icon('edit', 15)}</a>
          <button class="act" type="button" title="Kirim WhatsApp (pilih template)"
            data-wa-kirim data-entitas="berhenti" data-id="${b.id}"
            data-nama="${ui.esc(b.nama)}" data-nomor="${ui.esc(b.no_wa || '')}"
            data-label="${ui.esc(b.no_layanan || '')} — ${ui.esc(b.nama)}"
            data-kembali="/admin/berhenti-langganan">${ui.icon('chat', 15)}</button>
          <form method="post" action="${base}/admin/berhenti-langganan/${b.id}/wa" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act" type="submit" title="Kirim ulang WhatsApp ke grup (template otomatis)">${ui.icon('send', 15)}</button></form>
          <form method="post" action="${base}/admin/berhenti-langganan/${b.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" type="submit" title="Hapus"
              data-confirm="Hapus data berhenti langganan ${ui.esc(b.nama)}? Status layanan tidak diubah kembali.">${ui.icon('trash', 15)}</button></form>
        </div>`, cls: 'act-cell'
      }
    ]
  })), { cls: 'bh-table', empty: 'Belum ada data berhenti langganan.' });

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/pelanggan">← Data Pelanggan</a>
    <span class="small muted">${ui.num(s.total)} data · ${ui.num(s.modem_sudah)} modem sudah diambil ·
      ${ui.num(s.modem_belum)} belum · ${ui.num(s.wa_terkirim)} WA terkirim</span>
  </div>
  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Total berhenti', ui.num(s.total), { icon: 'logout', color: '#ef4444' })}
    ${ui.statCard('Modem sudah diambil', ui.num(s.modem_sudah), { icon: 'box', color: '#22c55e' })}
    ${ui.statCard('Modem belum diambil', ui.num(s.modem_belum), { icon: 'box', color: '#f59e0b' })}
    ${ui.statCard('WA grup terkirim', ui.num(s.wa_terkirim), { icon: 'chat', color: '#0ea5e9' })}
  </div>

  ${formBerhenti(res, edit || {}, {
    judul: edit ? `Edit Berhenti Langganan — ${edit.nama}` : 'Form Berhenti Langganan',
    error: opts.error || ''
  })}

  <section class="card" style="margin-top:16px"><header class="card-head">
    <div><h2>Data Berhenti Langganan</h2><p>Riwayat pelanggan yang berhenti + status pengambilan modem</p></div></header>
    <div class="card-body">
      ${ui.toolbar(`<form method="get" action="${base}/admin/berhenti-langganan" class="row" style="gap:8px;flex-wrap:wrap">
        <input class="input search-inp" name="q" value="${ui.esc(filter.q)}" placeholder="Cari nama / no. layanan / WA / alasan">
        <select class="input" name="modem">
          <option value="">Semua modem</option>
          ${berhenti.opsiModem().map(([k, v]) => `<option value="${k}"${filter.modem === k ? ' selected' : ''}>${ui.esc(v)}</option>`).join('')}
        </select>
        <select class="input" name="status">
          <option value="">Semua status</option>
          ${berhenti.opsiStatus().map(([k, v]) => `<option value="${k}"${filter.status === k ? ' selected' : ''}>${ui.esc(v)}</option>`).join('')}
        </select>
        <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
        <span class="spacer"></span>
        <a class="btn btn-ghost" href="${base}/admin/berhenti-langganan?export=1&q=${encodeURIComponent(filter.q)}&modem=${encodeURIComponent(filter.modem)}">${ui.icon('download', 15)} Export</a>
      </form>`)}
      ${tabel}
      <div class="wa-legend">
        <h4>Keterangan</h4>
        <div class="wa-legend-row">${ui.icon('send', 14)} <span><strong>Kirim ulang</strong> — mengirim ulang pesan ke grup “Berhenti Langganan” memakai template terpilih.</span></div>
        <div class="wa-legend-row">${ui.icon('box', 14)} <span><strong>Modem sudah diambil</strong> — serial number otomatis dikembalikan ke stok aset (Inventaris → Aset Serial Number).</span></div>
        <div class="wa-legend-row">${ui.icon('chat', 14)} <span><strong>Ikon chat</strong> — kirim WhatsApp dengan <strong>template pilihan Anda</strong> (ada pratinjau isi pesan).</span></div>
        <div class="wa-legend-row">${ui.icon('trash', 14)} <span><strong>Hapus</strong> — hanya menghapus catatan berhenti; status layanan tidak diaktifkan kembali.</span></div>
      </div>
    </div>
  </section>
  ${ui.modalKirimWa(res)}`;

  return ui.layoutAdmin(res, {
    title: 'Berhenti Langganan',
    subtitle: 'Pelanggan berhenti + pengambilan modem + notifikasi grup',
    body,
    script: `<script src="${base}/assets/js/berhenti-langganan.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/kirim-wa.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* ------------------------------------------------------------------- routes */

r.get('/berhenti-langganan', auth.guard('pelanggan'), (req, res) => {
  if (req.query.export === '1') {
    const rows = berhenti.daftar({ q: req.query.q || '', modem: req.query.modem || '', status: req.query.status || '' });
    return util.csv(res, `berhenti-langganan-${ui.today()}.csv`,
      ['Tanggal', 'Nama', 'No. Layanan', 'Alamat', 'No. WhatsApp', 'Alasan', 'Modem diambil', 'Serial', 'Status', 'Status WA', 'Pesan WA'],
      rows.map(b => [b.tanggal, b.nama, b.no_layanan, b.alamat, b.no_wa, b.alasan,
        berhenti.MODEM[b.modem_diambil] || b.modem_diambil, b.serial_number, b.status, b.wa_grup_status || '', b.wa_grup_pesan || '']));
  }
  res.send(halamanBerhenti(res, {
    q: req.query.q || '', modem: req.query.modem || '', status: req.query.status || '',
    edit: req.query.edit ? Number(req.query.edit) : 0
  }));
});

/** Autocomplete pelanggan: no. layanan / nama / no. HP. */
r.get('/berhenti-langganan/cari', auth.guard('pelanggan'), (req, res) => {
  res.json({ ok: true, data: berhenti.cariPelanggan(req.query.q) });
});

r.get('/berhenti-langganan/:id(\\d+)/edit', auth.guard('pelanggan'), (req, res) => {
  const b = berhenti.ambil(req.params.id);
  if (!b) return auth.go(res, '/admin/berhenti-langganan', '', 'Data berhenti langganan tidak ditemukan.');
  res.send(halamanBerhenti(res, { edit: b.id }));
});

r.post('/berhenti-langganan', auth.guard('pelanggan'), async (req, res) => {
  const b = req.body || {};
  const out = await berhenti.simpan({
    ...b,
    kirim_wa: b.kirim_wa === '1' ? '1' : '0',
    kirim_wa_pelanggan: b.kirim_wa_pelanggan === '1' ? '1' : '0'
  }, { oleh: req.user ? req.user.nama : 'admin' });
  if (!out.ok) {
    return res.send(halamanBerhenti(res, { error: out.message, edit: b.id ? Number(b.id) : 0 }));
  }
  auth.audit(req, b.id ? 'ubah berhenti langganan' : 'tambah berhenti langganan', 'berhenti_langganan', out.id,
    `${b.nama || ''} · ${b.no_layanan || ''} · modem ${b.modem_diambil || 'belum'}`);
  auth.go(res, '/admin/berhenti-langganan', out.message);
});

r.post('/berhenti-langganan/:id(\\d+)/wa', auth.guard('pelanggan'), async (req, res) => {
  const b = berhenti.ambil(req.params.id);
  if (!b) return auth.go(res, '/admin/berhenti-langganan', '', 'Data tidak ditemukan.');
  let out;
  try {
    out = await notif.eventBerhentiLangganan(b.id, { paksa: true, ref: `berhenti-${b.id}-${Date.now()}` });
  } catch (err) {
    out = { ok: false, message: 'Gagal: ' + err.message };
  }
  auth.audit(req, 'kirim ulang WA berhenti langganan', 'berhenti_langganan', b.id, String(out.message || '').slice(0, 200));
  auth.go(res, '/admin/berhenti-langganan', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/berhenti-langganan/:id(\\d+)/hapus', auth.guard('pelanggan'), (req, res) => {
  const out = berhenti.hapus(req.params.id);
  if (!out.ok) return auth.go(res, '/admin/berhenti-langganan', '', out.message);
  auth.audit(req, 'hapus berhenti langganan', 'berhenti_langganan', Number(req.params.id), out.message);
  auth.go(res, '/admin/berhenti-langganan', out.message);
});

module.exports = { r, halamanBerhenti, formBerhenti };

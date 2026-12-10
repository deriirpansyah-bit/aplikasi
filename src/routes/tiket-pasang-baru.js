'use strict';

/**
 * Dashboard Monitoring “Tiket Pasang Baru” (menu Gangguan & Tiket).
 *
 * Menampilkan tiket berkategori `pemasangan` seperti daftar tiket gangguan —
 * lengkap dengan status SLA, teknisi, dan status kiriman WhatsApp ke grup
 * tujuan `pasang-baru` (template `tiket_pasang_grup`).
 *
 * Tombol “Kirim WA Grup” benar-benar memanggil gateway (bukan simulasi):
 * hasilnya dicatat di `tiket.wa_grup_at/status/pesan` dan di `log_integrasi`.
 */

const express = require('express');
const { db, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const notif = require('../lib/notif');
const tiketPasang = require('../lib/tiket-pasang');

const r = express.Router();

const KATEGORI = 'pemasangan';
// `kendala` = tidak bisa dipasang / tertunda (alasan di tiket.kendala).
const STATUS = ['baru', 'ditugaskan', 'diproses', 'kendala', 'selesai', 'ditutup', 'batal'];

function dasarQuery(query = {}) {
  const status = String(query.status || '').trim();
  const wa = String(query.wa || '').trim();
  const prioritas = String(query.prioritas || '').trim();
  const q = String(query.q || '').trim();
  let where = " WHERE t.kategori = ?";
  const params = [KATEGORI];
  if (status === 'open') where += " AND t.status IN ('baru','ditugaskan','diproses','kendala')";
  else if (STATUS.includes(status)) { where += ' AND t.status = ?'; params.push(status); }
  if (prioritas) { where += ' AND t.prioritas = ?'; params.push(prioritas); }
  const teknisi = String(query.teknisi || '').trim();
  if (teknisi === 'belum') where += ' AND t.assigned_to IS NULL';
  else if (/^\d+$/.test(teknisi)) { where += ' AND t.assigned_to = ?'; params.push(Number(teknisi)); }
  /* Filter metode pembayaran hasil pilihan saat update (“sudah terpasang”). */
  const bayar = String(query.bayar || '').trim();
  if (bayar === 'belum') where += " AND TRIM(COALESCE(t.metode_bayar,'')) = ''";
  else if (bayar) { where += ' AND lower(t.metode_bayar) = ?'; params.push(bayar.toLowerCase()); }
  if (wa === 'belum') where += " AND COALESCE(t.wa_grup_status,'') <> 'terkirim'";
  else if (wa === 'terkirim') where += " AND t.wa_grup_status = 'terkirim'";
  if (q) {
    where += ' AND (t.nomor LIKE ? OR t.judul LIKE ? OR p.nama LIKE ? OR l.kode LIKE ? OR a.nama LIKE ?)';
    for (let i = 0; i < 5; i++) params.push(`%${q}%`);
  }
  return { where, params, status, wa, prioritas, q, teknisi, bayar };
}

const SELECT = `SELECT t.*, p.nama AS pelanggan, p.telepon, p.alamat, p.kode AS kode_pelanggan,
    l.kode AS kode_layanan, pk.nama AS paket_nama, a.nama AS area, u.nama AS teknisi
  FROM tiket t
  LEFT JOIN pelanggan p ON p.id = t.pelanggan_id
  LEFT JOIN layanan l ON l.id = t.layanan_id
  LEFT JOIN paket pk ON pk.id = l.paket_id
  LEFT JOIN area a ON a.id = COALESCE(l.area_id, p.area_id)
  LEFT JOIN users u ON u.id = t.assigned_to`;

function badgeWa(t) {
  if (t.wa_grup_status === 'terkirim') return ui.badge('Terkirim', 'green', true);
  if (t.wa_grup_status === 'gagal') return ui.badge('Gagal', 'red', true);
  return ui.badge('Belum dikirim', 'slate');
}

/**
 * Badge status notifikasi WhatsApp **manual ke pelanggan**
 * (`tiket.wa_pelanggan_status`, diisi dari panel Aksi / Update).
 */
function badgeWaPelanggan(t) {
  if (t.wa_pelanggan_status === 'terkirim') return ui.badge('Terkirim', 'green', true);
  if (t.wa_pelanggan_status === 'gagal') return ui.badge('Gagal', 'red', true);
  if (t.wa_pelanggan_status === 'dilewati') return ui.badge('Tidak dikirim', 'slate', true);
  return ui.badge('Belum dikirim', 'slate');
}

function halamanMonitor(res, opts = {}) {
  const base = res.locals.base;
  const { where, params, status, wa, prioritas, q, teknisi: filterTeknisi, bayar } = dasarQuery(opts.query || {});
  const { page, size, offset } = util.pageInfo(opts.query || {}, 25);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM tiket t
    LEFT JOIN pelanggan p ON p.id = t.pelanggan_id
    LEFT JOIN layanan l ON l.id = t.layanan_id
    LEFT JOIN area a ON a.id = COALESCE(l.area_id, p.area_id)${where}`).get(...params).c;
  const rows = db.prepare(`${SELECT}${where}
    ORDER BY (t.status IN ('selesai','ditutup','batal')) ASC,
      CASE t.prioritas WHEN 'kritis' THEN 0 WHEN 'tinggi' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.id DESC
    LIMIT ? OFFSET ?`).all(...params, size, offset);

  const hitung = (sql) => db.prepare(sql).get().c;
  const stat = {
    total: hitung(`SELECT COUNT(*) AS c FROM tiket WHERE kategori = '${KATEGORI}'`),
    baru: hitung(`SELECT COUNT(*) AS c FROM tiket WHERE kategori = '${KATEGORI}' AND status = 'baru'`),
    proses: hitung(`SELECT COUNT(*) AS c FROM tiket WHERE kategori = '${KATEGORI}' AND status IN ('ditugaskan','diproses')`),
    kendala: hitung(`SELECT COUNT(*) AS c FROM tiket WHERE kategori = '${KATEGORI}' AND status = 'kendala'`),
    selesai: hitung(`SELECT COUNT(*) AS c FROM tiket WHERE kategori = '${KATEGORI}' AND status IN ('selesai','ditutup')`),
    wa: hitung(`SELECT COUNT(*) AS c FROM tiket WHERE kategori = '${KATEGORI}' AND wa_grup_status = 'terkirim'`),
    lewatSla: hitung(`SELECT COUNT(*) AS c FROM tiket WHERE kategori = '${KATEGORI}'
      AND status IN ('baru','ditugaskan','diproses','kendala') AND (julianday('now') - julianday(created_at)) * 24 > sla_jam`)
  };

  const info = notif.infoGrupPasang();
  const grupAktif = info.grupAktif;

  const filterQs = { status, wa, prioritas, q, teknisi: filterTeknisi, bayar };
  const teknisiList = tiketPasang.daftarTeknisi();
  /* Pilihan metode pembayaran saat tiket ditutup (Cash/Transfer) + label dari master. */
  const pilihanBayar = tiketPasang.METODE_BAYAR.map(k => [k, tiketPasang.labelMetode(k)]);
  const labelBayar = (kode) => tiketPasang.labelMetode(kode);
  if (opts.query && opts.query.export === '1') {
    return util.csv(res, 'tiket-pasang-baru.csv',
      ['Nomor', 'Tanggal', 'Pelanggan', 'No. Layanan', 'Paket', 'Area', 'Alamat', 'Prioritas', 'Teknisi', 'Status',
        'Pembayaran', 'Kendala', 'Selesai', 'WA Grup', 'WA Grup Terakhir',
        'WA Pelanggan', 'WA Pelanggan Terakhir', 'WA Pelanggan Keterangan'],
      rows.map(t => [t.nomor, t.created_at, t.pelanggan || '', t.kode_layanan || '', t.paket_nama || '', t.area || '',
        t.alamat || '', t.prioritas, t.teknisi || '', t.status, labelBayar(t.metode_bayar) || '', t.kendala || '',
        t.resolved_at || '', t.wa_grup_status || 'belum', t.wa_grup_at || '',
        t.wa_pelanggan_status || 'belum', t.wa_pelanggan_at || '', t.wa_pelanggan_pesan || '']));
  }

  const integrasi = `<section class="card" style="margin-bottom:16px">
    <header class="card-head"><div><h2>${ui.icon('chat', 16)} Integrasi WhatsApp — Template Pasang Baru Grup</h2>
      <p>Kiriman otomatis & manual ke ID grup tujuan “Pasang Baru”.</p></div>
      ${info.otomatis ? ui.badge('Otomatis aktif', 'green') : ui.badge('Otomatis nonaktif', 'slate')}</header>
    <div class="card-body">
      <div class="grid-3 pb-info">
        <div class="mini-box">
          <span class="mb-label">Template dipakai</span>
          <strong class="mono">${ui.esc(info.template)}</strong>
          <span class="small muted">${ui.esc(info.templateNama || 'template tidak ditemukan')}</span>
          ${info.templateAda && !info.templateAktif ? '<span class="badge" style="--b-bg:var(--warn-soft);--b-ink:#92400e">nonaktif — tidak dikirim</span>' : ''}
        </div>
        <div class="mini-box">
          <span class="mb-label">ID grup tujuan</span>
          ${grupAktif.length
    ? grupAktif.map(g => `<span class="small">${ui.icon('check', 12)} ${ui.esc(g.nama)} <span class="mono">${ui.esc(String(g.id_grup).slice(0, 22))}…</span></span>`).join('')
    : '<strong style="color:var(--danger)">Belum ada ID grup aktif</strong>'}
          <span class="small muted">${info.grup.length} grup cocok, ${grupAktif.length} aktif</span>
        </div>
        <div class="mini-box">
          <span class="mb-label">Akun pengirim</span>
          <strong>${ui.esc(info.akun || 'belum ada akun aktif')}</strong>
          <span class="small muted">${ui.esc(info.sumber ? `routing: ${info.sumber}` : 'atur di Routing WhatsApp')}</span>
          <span class="small muted">${info.waAktif ? 'Jadwal kirim WhatsApp aktif' : 'Jadwal kirim WhatsApp NONAKTIF'}</span>
        </div>
      </div>
      ${!grupAktif.length ? `<div class="alert" style="margin-top:12px">${ui.icon('warning', 17)}
        <span>Belum ada ID grup aktif bertujuan <strong>Pasang Baru</strong>. Isi di
        <a href="${base}/admin/integrasi/whatsapp/template">Template Pesan → ID Grup WhatsApp</a>
        agar tiket pasang baru bisa dikirim ke grup.</span></div>` : ''}
      <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:12px">
        <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp/template?tpl=${encodeURIComponent(info.template)}">${ui.icon('edit', 14)} Edit template</a>
        <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp/template">${ui.icon('chat', 14)} Otomatis Kirim & ID grup</a>
        <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp/routing">${ui.icon('plug', 14)} Routing akun</a>
        <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/log?layanan=whatsapp">${ui.icon('chart', 14)} Log WhatsApp</a>
      </div>
    </div>
  </section>`;

  /* Tab pemisah dua dashboard tiket — halaman ini milik grup menu Pelanggan. */
  const tabTiket = `<div class="tabs" id="tab-dashboard-tiket">
    <a class="tab" href="${base}/admin/tiket">Tiket Gangguan</a>
    <a class="tab active" href="${base}/admin/tiket/pasang-baru">Tiket Pasang Baru</a>
  </div>`;
  const body = `
  ${tabTiket}
  <p class="small muted" style="margin:-4px 0 12px">Dashboard ini berada di menu <strong>Pelanggan</strong> →
    <a href="${base}/admin/tiket/pasang-baru">Tiket Pasang Baru</a> dan juga diringkas di
    <a href="${base}/admin">dashboard pelanggan</a>. Tiket gangguan dipisah ke
    <a href="${base}/admin/tiket">Dashboard Tiket Gangguan</a>.</p>
  ${opts.flashOk ? `<div class="flash ok">${ui.icon('check', 17)}<span>${ui.esc(opts.flashOk)}</span></div>` : ''}
  ${opts.flashErr ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.flashErr)}</span></div>` : ''}
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nomor tiket / pelanggan / area…">
      <select class="input" name="status"><option value="">Semua status</option>
        <option value="open"${status === 'open' ? ' selected' : ''}>Terbuka</option>
        ${STATUS.map(s => `<option value="${s}"${status === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
      <select class="input" name="prioritas"><option value="">Semua prioritas</option>
        ${['kritis', 'tinggi', 'normal', 'rendah'].map(p => `<option value="${p}"${prioritas === p ? ' selected' : ''}>${p}</option>`).join('')}</select>
      <select class="input" name="wa"><option value="">Semua status WA</option>
        <option value="belum"${wa === 'belum' ? ' selected' : ''}>WA grup belum terkirim</option>
        <option value="terkirim"${wa === 'terkirim' ? ' selected' : ''}>WA grup terkirim</option></select>
      <select class="input" name="teknisi"><option value="">Semua teknisi</option>
        <option value="belum"${filterTeknisi === 'belum' ? ' selected' : ''}>Belum ada teknisi</option>
        ${teknisiList.map(x => `<option value="${x.id}"${String(filterTeknisi) === String(x.id) ? ' selected' : ''}>${ui.esc(x.nama)}</option>`).join('')}</select>
      <select class="input" name="bayar"><option value="">Semua pembayaran</option>
        <option value="belum"${bayar === 'belum' ? ' selected' : ''}>Belum dipilih</option>
        ${pilihanBayar.map(([k, l]) => `<option value="${k}"${bayar === k ? ' selected' : ''}>${ui.esc(l)}</option>`).join('')}</select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${base}/admin/tiket">${ui.icon('ticket', 15)} Dashboard Tiket Gangguan</a>
      <a class="btn btn-ghost" href="${base}/admin/tiket/pasang-baru?export=1&${new URLSearchParams({ status, wa, prioritas, q }).toString()}">${ui.icon('download', 15)} Export</a>
      <a class="btn btn-primary" href="${base}/admin/pelanggan/baru?dari=pasang-baru">${ui.icon('plus', 16)} Tiket Pasang Baru</a>
    </form>`)}

  ${ui.toolbar(`<div class="row" style="gap:8px;flex-wrap:wrap">
      <span class="small muted">Tiket pasang baru <strong>dibuat otomatis dari form Pelanggan Baru</strong> —
        tombol “Tiket Pasang Baru” membuka form tersebut (isian &amp; fungsinya sama dengan tambah pelanggan baru).
        Tombol <strong>Sinkron Pelanggan</strong> membuatkan tiket bagi layanan lama yang belum punya tiket terbuka.</span>
      <span class="spacer"></span>
      <form method="post" action="${base}/admin/tiket/pasang-baru/sinkron" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-ghost btn-sm" type="submit" title="Buat tiket pasang baru untuk layanan yang belum punya tiket terbuka"
          data-confirm="Buat tiket pasang baru untuk semua layanan aktif yang belum punya tiket terbuka?">${ui.icon('refresh', 15)} Sinkron Pelanggan</button>
      </form>
      ${ui.tombolSinkron(res, 'pasang-baru', { kembali: '/admin/tiket/pasang-baru', kecil: true })}
      <a class="btn btn-primary btn-sm" href="${base}/admin/pelanggan/baru?dari=pasang-baru">${ui.icon('plus', 15)} Tambah Pelanggan Baru</a>
    </div>`)}

  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Baru (belum ditangani)', ui.num(stat.baru), { icon: 'plus', color: '#8b5cf6', foot: `dari ${ui.num(stat.total)} tiket pasang baru` })}
    ${ui.statCard('Dikerjakan', ui.num(stat.proses), { icon: 'clock', color: '#f59e0b', foot: 'ditugaskan / diproses' })}
    ${ui.statCard('Kendala', ui.num(stat.kendala), { icon: 'warning', color: '#ef4444', foot: 'tidak bisa dipasang / tertunda' })}
    ${ui.statCard('Selesai terpasang', ui.num(stat.selesai), { icon: 'check', color: '#22c55e', foot: 'tiket ditutup' })}
  </div>
  ${(() => {
    /* Ringkasan metode pembayaran hasil pilihan saat update “sudah terpasang”. */
    const perBayar = db.prepare(`SELECT lower(COALESCE(metode_bayar,'')) AS kode, COUNT(*) AS n FROM tiket
      WHERE kategori = ? GROUP BY kode`).all(KATEGORI);
    const n = (k) => (perBayar.find(x => x.kode === k) || {}).n || 0;
    return `<div class="grid-3" style="margin-bottom:18px">
      ${pilihanBayar.map(([k, l]) => ui.statCard(`Pembayaran ${l}`, ui.num(n(k)),
    { icon: k === 'cash' ? 'wallet' : 'database', color: k === 'cash' ? '#22c55e' : '#0ea5e9', foot: 'tiket pasang baru' })).join('')}
      ${ui.statCard('Belum dipilih', ui.num(n('')),
    { icon: 'clock', color: '#94a3b8', foot: 'pembayaran belum diisi saat update' })}
    </div>`;
  })()}

  <div class="grid-3" style="margin-bottom:18px">
    ${ui.statCard('Lewat SLA', ui.num(stat.lewatSla), { icon: 'warning', color: '#f97316', foot: 'belum selesai melewati SLA' })}
    ${ui.statCard('WA grup terkirim', ui.num(stat.wa), { icon: 'chat', color: '#0ea5e9', foot: `dari ${ui.num(stat.total)} tiket` })}
    ${ui.statCard('Total tiket pasang baru', ui.num(stat.total), { icon: 'tools', color: '#64748b', foot: 'kategori pemasangan' })}
  </div>

  ${integrasi}

  <form method="post" action="${base}/admin/tiket/pasang-baru/kirim" id="form-pasang-baru">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
  </form>
  <section class="card">
      <header class="card-head"><div><h2>${ui.icon('tools', 16)} Monitoring Tiket Pasang Baru</h2>
        <p>${ui.num(total)} tiket sesuai filter · kirim ulang ke grup kapan saja.</p></div>
        <button class="btn btn-teal btn-sm" type="submit" form="form-pasang-baru" data-confirm="Kirim WA grup pasang baru untuk tiket terpilih?">
          ${ui.icon('send', 14)} Kirim WA Grup terpilih</button></header>
      <div class="card-body flush">
        ${ui.tabel([
    { label: '<input type="checkbox" data-cek-semua aria-label="Pilih semua">' },
    { label: 'Nomor' }, { label: 'Pelanggan' }, { label: 'Paket / Area' },
    { label: 'Prioritas' }, { label: 'Teknisi' }, { label: 'Status' },
    { label: 'Pembayaran' }, { label: 'WA Grup' }, { label: 'WA Pelanggan' }, { label: 'Aksi / Update', cls: 'act-cell' }
  ], rows.map(t => {
    const jam = (Date.now() - new Date(t.created_at).getTime()) / 3600000;
    const terbuka = !['selesai', 'ditutup', 'batal'].includes(t.status);
    const lewat = terbuka && jam > t.sla_jam;
    return {
      cells: [
        { html: `<input type="checkbox" form="form-pasang-baru" name="pilih" value="${t.id}" aria-label="Pilih tiket ${ui.esc(t.nomor)}">` },
        { html: `<a class="mono" href="${base}/admin/tiket/${t.id}">${ui.esc(t.nomor)}</a><span class="sub">${ui.waktu(t.created_at)}</span>` },
        { html: `${ui.esc(t.pelanggan || 'Umum')}<span class="sub">${ui.esc(t.kode_layanan || t.kode_pelanggan || '-')}${t.telepon ? ` · ${ui.esc(t.telepon)}` : ''}</span>` },
        { html: `${ui.esc(t.paket_nama || t.judul)}<span class="sub">${ui.esc(t.area || t.alamat || '-')}</span>` },
        { html: ui.prioritasBadge(t.prioritas) },
        { html: t.teknisi ? ui.esc(t.teknisi) : '<span class="muted">belum</span>' },
        {
          html: `${ui.statusTiket(t.status)}${lewat ? ' <span class="badge" style="--b-bg:var(--danger-soft);--b-ink:var(--danger)">SLA</span>' : ''}`
            + (t.kendala ? `<span class="sub" title="${ui.esc(t.kendala)}">${ui.icon('warning', 11)} ${ui.esc(String(t.kendala).slice(0, 70))}</span>` : '')
            + (t.resolved_at ? `<span class="sub">selesai ${ui.waktu(t.resolved_at)}</span>` : '')
        },
        {
          // Metode pembayaran yang dipilih saat update “sudah terpasang”.
          html: t.metode_bayar
            ? `${ui.badge(labelBayar(t.metode_bayar), t.metode_bayar === 'cash' ? 'green' : 'sky', true)}`
            : '<span class="muted small">belum dipilih</span>'
        },
        {
          html: `${badgeWa(t)}${t.wa_grup_at ? `<span class="sub">${ui.waktu(t.wa_grup_at)}</span>` : ''}`
            + (t.wa_grup_pesan ? `<span class="sub" title="${ui.esc(t.wa_grup_pesan)}">${ui.esc(String(t.wa_grup_pesan).slice(0, 60))}</span>` : '')
        },
        {
          html: `${badgeWaPelanggan(t)}${t.wa_pelanggan_at ? `<span class="sub">${ui.waktu(t.wa_pelanggan_at)}${t.wa_pelanggan_by ? ` · ${ui.esc(String(t.wa_pelanggan_by).slice(0, 16))}` : ''}</span>` : ''}`
            + (t.wa_pelanggan_pesan ? `<span class="sub" title="${ui.esc(t.wa_pelanggan_pesan)}">${ui.esc(String(t.wa_pelanggan_pesan).slice(0, 60))}</span>` : '')
        },
        {
          html: `<div class="acts">
            <a class="act" href="${base}/admin/tiket/${t.id}" title="Buka tiket">${ui.icon('eye', 15)}</a>
            <button class="act" type="submit" form="form-pasang-baru" formaction="${base}/admin/tiket/${t.id}/wa-grup-pasang"
              title="Kirim WA ke grup pasang baru" name="kirim" value="${t.id}">${ui.icon('send', 15)}</button>
            <form method="post" action="${base}/admin/tiket/pasang-baru/${t.id}/wa-pelanggan" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <input type="hidden" name="aksi" value="kirim">
              <button class="act" type="submit" title="Kirim WA ke pelanggan (manual)"
                data-confirm="Kirim pesan WhatsApp ke pelanggan ${ui.esc(t.pelanggan || '')} ${ui.esc(t.telepon || '(tanpa nomor)')}?">
                ${ui.icon('chat', 15)}</button>
            </form>
            ${t.wa_pelanggan_status !== 'dilewati' ? `<form method="post" action="${base}/admin/tiket/pasang-baru/${t.id}/wa-pelanggan" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <input type="hidden" name="aksi" value="lewat">
              <button class="act" type="submit" title="Jangan kirim WA ke pelanggan (tandai)">
                ${ui.icon('x', 15)}</button>
            </form>` : ''}
          </div>
          ${terbuka ? `<details class="pb-update">
            <summary class="btn btn-xs btn-ghost" style="display:inline-flex;gap:4px">${ui.icon('edit', 12)} Update</summary>
            <form method="post" action="${base}/admin/tiket/pasang-baru/${t.id}/update" class="pb-form">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <label class="fld"><span class="fld-label">Teknisi yang mengerjakan</span>
                <select class="input" name="assigned_to">
                  <option value="">— belum ditugaskan —</option>
                  ${teknisiList.map(x => `<option value="${x.id}"${Number(t.assigned_to) === Number(x.id) ? ' selected' : ''}>${ui.esc(x.nama)}</option>`).join('')}
                </select></label>
              <label class="fld"><span class="fld-label">Tindakan</span>
                <select class="input" name="aksi" data-aksi-pasang>
                  <option value="progress">Update progress (sedang dikerjakan)</option>
                  <option value="kendala">Tidak bisa dipasang → catat kendala</option>
                  <option value="tutup">Sudah terpasang → tutup tiket</option>
                </select></label>
              <label class="fld"><span class="fld-label">Metode pembayaran <span class="small muted">(wajib saat sudah terpasang)</span></span>
                <select class="input" name="metode_bayar">
                  <option value="">— pilih pembayaran —</option>
                  ${pilihanBayar.map(([k, l]) => `<option value="${k}"${String(t.metode_bayar) === k ? ' selected' : ''}>${ui.esc(l)}</option>`).join('')}
                </select></label>
              <label class="fld"><span class="fld-label">Catatan progress / kendala</span>
                <textarea class="input" name="catatan" rows="2" placeholder="cth. kabel belum sampai lokasi / tiang belum ada"></textarea></label>
              <label class="fld"><span class="fld-label">Kirim WhatsApp ke pelanggan</span>
                <select class="input" name="wa_pelanggan">
                  <option value=""${t.wa_pelanggan_status !== 'dilewati' ? ' selected' : ''}>Otomatis (mengikuti setelan Otomatis Kirim)</option>
                  <option value="1">Ya — kirim sekarang</option>
                  <option value="0"${t.wa_pelanggan_status === 'dilewati' ? ' selected' : ''}>Tidak — jangan kirim</option>
                </select></label>
              <button class="btn btn-primary btn-sm">${ui.icon('check', 13)} Simpan update</button>
              <p class="small muted" style="margin:0">Pilihan pembayaran tampil di tabel &amp; ikut terkirim ke WhatsApp
                grup dan pelanggan (variabel <span class="mono">{metodebayar}</span>).
                <strong>Ya</strong> memaksa pesan ke nomor pelanggan walau Otomatis Kirim mati;
                <strong>Tidak</strong> membatalkan pesan ke pelanggan untuk update ini.</p>
            </form>
          </details>`
    : `<span class="small muted">tiket ${ui.esc(t.status)}</span>`}`, cls: 'act-cell'
        }
      ]
    };
  }), { cls: 'wa-table', empty: 'Belum ada tiket pasang baru. Tekan “Tiket Pasang Baru” untuk membuka form Pelanggan Baru — tiketnya dibuat otomatis saat pelanggan disimpan.' })}
        ${ui.pager(res, '/admin/tiket/pasang-baru', page, Math.ceil(total / size), filterQs)}
      </div>
  </section>`;

  return ui.layoutAdmin(res, {
    title: 'Monitoring Tiket Pasang Baru',
    subtitle: 'Pelanggan → pemasangan baru & notifikasi grup WhatsApp',
    body,
    script: `<script src="${base}/assets/js/tiket-pasang-baru.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/sinkron.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* --------------------------------------------------------------- routes */

r.get('/tiket/pasang-baru', auth.guard('tiket'), (req, res) => {
  const html = halamanMonitor(res, { query: req.query, flashOk: req.query.ok || '', flashErr: req.query.err || '' });
  if (res.headersSent || res.writableEnded) return undefined;
  return res.send(html);
});

r.post('/tiket/:id(\\d+)/wa-grup-pasang', auth.guard('tiket'), async (req, res) => {
  const t = db.prepare('SELECT * FROM tiket WHERE id = ?').get(Number(req.params.id) || 0);
  if (!t) return auth.go(res, '/admin/tiket/pasang-baru', '', 'Tiket tidak ditemukan.');
  const out = await notif.eventTiketGrup(t.id, {
    tujuan: 'pasang-baru', kejadian: 'tiket_pasang_grup', oleh: req.user.nama
  });
  auth.audit(req, 'kirim WA grup pasang baru', 'tiket', t.id, out.pesan);
  if (out.terkirim) return auth.go(res, '/admin/tiket/pasang-baru', `${t.nomor}: ${out.pesan}`);
  return auth.go(res, '/admin/tiket/pasang-baru', '', `${t.nomor}: ${out.pesan}`);
});

/**
 * **Kirim / tidak kirim WhatsApp ke PELANGGAN secara manual** dari panel
 * Aksi / Update di Monitoring Tiket Pasang Baru.
 *
 * Body: `aksi` = `kirim` | `lewat`.
 *   • `kirim` → kirim pesan status tiket ke nomor pelanggan SEKARANG (tidak
 *     menunggu jam kirim / antrian), template mengikuti status tiket:
 *     pasang baru selesai → `psb_selesai_pelanggan`, belum selesai →
 *     `tiket_update_pelanggan`. Hasil nyata disimpan di `tiket.wa_pelanggan_*`.
 *   • `lewat` → tidak ada pesan dikirim; status ditandai **Tidak dikirim**
 *     beserta alasannya, sehingga jelas pesan ini sengaja dilewati.
 *
 * Gagal kirim TIDAK mengubah status tiket — hanya catatan kirimannya.
 */
r.post('/tiket/pasang-baru/:id(\\d+)/wa-pelanggan', auth.guard('tiket'), async (req, res) => {
  const t = db.prepare('SELECT * FROM tiket WHERE id = ?').get(Number(req.params.id) || 0);
  const kembali = (ok, pesan) => (ok
    ? auth.go(res, '/admin/tiket/pasang-baru', pesan)
    : auth.go(res, '/admin/tiket/pasang-baru', '', pesan));
  if (!t) return kembali(false, 'Tiket tidak ditemukan.');
  if (t.kategori !== KATEGORI) return kembali(false, `Tiket ${t.nomor} bukan tiket pasang baru.`);

  const catat = (status, pesan) => db.prepare(`UPDATE tiket SET wa_pelanggan_at = ?, wa_pelanggan_status = ?,
      wa_pelanggan_pesan = ?, wa_pelanggan_by = ? WHERE id = ?`)
    .run(nowISO(), status, String(pesan || '').slice(0, 300), req.user.nama || '', t.id);

  if (String(req.body.aksi) === 'lewat') {
    catat('dilewati', `Admin memilih TIDAK mengirim WhatsApp ke pelanggan (${req.user.nama || 'admin'}).`);
    auth.audit(req, 'pasang baru: tidak kirim WA pelanggan', 'tiket', t.id, t.nomor);
    return kembali(true, `${t.nomor}: WhatsApp ke pelanggan ditandai TIDAK dikirim (tidak ada pesan yang dikirim).`);
  }

  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(t.pelanggan_id || 0);
  const nomor = String((pel && pel.telepon) || '').trim();
  if (!nomor) {
    catat('gagal', 'Pelanggan belum punya nomor telepon.');
    return kembali(false, `${t.nomor}: pelanggan belum punya nomor telepon — pesan tidak dikirim.`);
  }

  /* Pesan memakai template status tiket; `kePelanggan: '1'` memaksa kirim. */
  let out;
  try {
    out = await notif.eventTiketStatus(t.id, t.status === 'selesai' || t.status === 'ditutup' ? 'selesai' : t.status, {
      oleh: req.user.nama, action: 'Kirim manual dari dashboard monitoring', kePelanggan: '1'
    });
  } catch (err) {
    catat('gagal', 'Gagal: ' + err.message);
    return kembali(false, `${t.nomor}: gagal kirim WhatsApp — ${err.message}`);
  }
  const hasilPelanggan = ((out && out.hasil) || []).find(h => h && h.saluran === 'pelanggan');
  const ok = !!(hasilPelanggan && hasilPelanggan.ok);
  catat(ok ? 'terkirim' : 'gagal',
    hasilPelanggan ? hasilPelanggan.message : ((out && out.message) || 'Tidak ada hasil pengiriman.'));
  auth.audit(req, 'pasang baru: kirim WA pelanggan', 'tiket', t.id,
    `${t.nomor} → ${nomor} · ${ok ? 'terkirim' : 'gagal'}`);
  const pesan = `${t.nomor}: WhatsApp ke pelanggan ${nomor} ${ok ? 'terkirim' : 'GAGAL'}`
    + (hasilPelanggan && !ok ? ` — ${hasilPelanggan.message}` : '') + '.';
  return ok ? kembali(true, pesan) : kembali(false, pesan);
});

r.post('/tiket/pasang-baru/kirim', auth.guard('tiket'), async (req, res) => {
  const pilih = [].concat(req.body.pilih || []).map(Number).filter(Boolean).slice(0, 50);
  if (!pilih.length) return auth.go(res, '/admin/tiket/pasang-baru', '', 'Centang tiket yang ingin dikirim ke grup.');
  let ok = 0;
  const gagal = [];
  for (const id of pilih) {
    const t = db.prepare('SELECT id, nomor FROM tiket WHERE id = ?').get(id);
    if (!t) continue;
    const out = await notif.eventTiketGrup(id, { tujuan: 'pasang-baru', kejadian: 'tiket_pasang_grup', oleh: req.user.nama });
    if (out.terkirim) ok++; else gagal.push(t.nomor);
  }
  auth.audit(req, 'kirim WA grup pasang baru (massal)', 'tiket', null, `${ok} terkirim, ${gagal.length} gagal`);
  const pesan = `${ok} tiket terkirim ke grup pasang baru.`
    + (gagal.length ? ` Gagal: ${gagal.slice(0, 5).join(', ')}${gagal.length > 5 ? '…' : ''}.` : '');
  return ok
    ? auth.go(res, '/admin/tiket/pasang-baru', pesan)
    : auth.go(res, '/admin/tiket/pasang-baru', '', pesan);
});

/**
 * Update tiket pasang baru dari dashboard monitoring.
 * `aksi` = progress | kendala | tutup (lihat `src/lib/tiket-pasang.js`).
 */
r.post('/tiket/pasang-baru/:id(\\d+)/update', auth.guard('tiket'), async (req, res) => {
  const t = db.prepare('SELECT * FROM tiket WHERE id = ?').get(Number(req.params.id) || 0);
  const kembali = (ok, pesan) => (ok
    ? auth.go(res, '/admin/tiket/pasang-baru', pesan)
    : auth.go(res, '/admin/tiket/pasang-baru', '', pesan));
  if (!t) return kembali(false, 'Tiket tidak ditemukan.');
  if (t.kategori !== KATEGORI) return kembali(false, `Tiket ${t.nomor} bukan tiket pasang baru.`);
  const aksi = ['progress', 'kendala', 'tutup'].includes(String(req.body.aksi)) ? String(req.body.aksi) : 'progress';
  const catatan = String(req.body.catatan || '').trim();
  const teknisiId = req.body.assigned_to ? Number(req.body.assigned_to) : null;
  /* Metode pembayaran dipilih saat menutup tiket (“sudah terpasang”). */
  const metodeBayar = tiketPasang.normalMetode(req.body.metode_bayar);

  let out;
  if (aksi === 'tutup') {
    out = tiketPasang.tutup(t.id, { catatan, teknisiId, oleh: req.user.nama, metodeBayar, paksa: req.body.paksa === '1' });
  } else if (aksi === 'kendala') {
    // Kendala wajib diisi; tanpa teks, permintaan ditolak dengan pesan jelas.
    if (!catatan) return kembali(false, 'Isi catatan kendala terlebih dahulu (alasan tidak bisa dipasang).');
    out = tiketPasang.kendala(t.id, { kendala: catatan, teknisiId, oleh: req.user.nama });
  } else {
    out = tiketPasang.progress(t.id, { catatan, teknisiId, oleh: req.user.nama });
  }
  if (!out.ok) return kembali(false, out.message);
  // Selain aksi tutup, metode pembayaran yang dipilih tetap bisa dicatat lebih dulu.
  if (aksi !== 'tutup' && metodeBayar) {
    const simpan = tiketPasang.setMetodeBayar(t.id, metodeBayar, req.user.nama);
    if (simpan.ok) out.message += ` ${simpan.message}`;
  }

  /* Notifikasi status tiket ke pelanggan/grup.
     Pilihan MANUAL dari form (`wa_pelanggan`):
       ''  → ikuti setelan Otomatis Kirim (perilaku lama)
       '1' → PAKSA kirim ke nomor pelanggan sekarang
       '0' → JANGAN kirim ke pelanggan (grup/teknisi tetap sesuai setelan)
     Kegagalan kirim tidak membatalkan perubahan tiket. */
  const waPelanggan = ['1', '0'].includes(String(req.body.wa_pelanggan)) ? String(req.body.wa_pelanggan) : '';
  let pesanWa = '';
  let hasilNotif = null;
  try {
    hasilNotif = await notif.eventTiketStatus(t.id, out.status, {
      oleh: req.user.nama, action: catatan,
      kePelanggan: waPelanggan === '' ? null : waPelanggan
    });
    if (hasilNotif && hasilNotif.message && !hasilNotif.dilewati) pesanWa = ' WA: ' + hasilNotif.message;
  } catch (err) { pesanWa = ' WA gagal: ' + err.message; }

  /* Catat status kiriman ke PELANGGAN pada tiket (dipakai kolom “WA Pelanggan”).
     Dicatat juga saat admin memilih “Tidak kirim” → status “Tidak dikirim”. */
  const catatWaPelanggan = (status, pesan) => {
    db.prepare('UPDATE tiket SET wa_pelanggan_at = ?, wa_pelanggan_status = ?, wa_pelanggan_pesan = ?, wa_pelanggan_by = ? WHERE id = ?')
      .run(nowISO(), status, String(pesan || '').slice(0, 300), req.user.nama || '', t.id);
  };
  if (waPelanggan === '0') {
    catatWaPelanggan('dilewati', 'Admin memilih tidak mengirim WhatsApp ke pelanggan untuk update ini.');
    pesanWa += ' WA pelanggan: tidak dikirim (pilihan admin).';
  } else if (waPelanggan === '1') {
    /* Ambil hasil dengan `saluran: 'pelanggan'` — penanda dari notif, bukan
       menebak dari teks pesan. */
    const hasilPelanggan = ((hasilNotif && hasilNotif.hasil) || []).find(h => h && h.saluran === 'pelanggan');
    const ok = !!(hasilPelanggan && hasilPelanggan.ok);
    catatWaPelanggan(ok ? 'terkirim' : 'gagal',
      hasilPelanggan ? hasilPelanggan.message : ((hasilNotif && hasilNotif.message) || 'Tidak ada hasil pengiriman.'));
    pesanWa += ok ? ' WA pelanggan: terkirim.' : ` WA pelanggan: gagal (${(hasilPelanggan && hasilPelanggan.message) || 'tidak diketahui'}).`;
  } else if (hasilNotif && !hasilNotif.dilewati) {
    /* Mode otomatis: catat apa yang benar-benar terjadi pada saluran pelanggan. */
    const hasilPelanggan = (hasilNotif.hasil || []).find(h => h && h.saluran === 'pelanggan');
    if (hasilPelanggan && !hasilPelanggan.dilewati) {
      catatWaPelanggan(hasilPelanggan.ok ? 'terkirim' : 'gagal', hasilPelanggan.message || '');
    }
  }
  auth.audit(req, `pasang baru: ${aksi}`, 'tiket', t.id,
    `${t.nomor} — ${out.message}${out.metode_label ? ` · pembayaran ${out.metode_label}` : ''}`);
  return kembali(true, `${out.message}${pesanWa}`);
});

/**
 * Sinkronkan data pelanggan → tiket pasang baru.
 * Membuat tiket untuk setiap layanan aktif berstatus `pending`/`aktif` yang belum
 * punya tiket pemasangan terbuka (layanan lama sebelum fitur ini ada).
 */
r.post('/tiket/pasang-baru/sinkron', auth.guard('tiket'), (req, res) => {
  const kandidat = db.prepare(`SELECT l.id AS layanan_id, l.pelanggan_id, l.kode
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE l.status IN ('aktif','pending')
      AND NOT EXISTS (SELECT 1 FROM tiket t WHERE t.layanan_id = l.id
        AND t.kategori = ? AND t.status NOT IN ('selesai','ditutup','batal'))
    ORDER BY l.id LIMIT 100`).all(KATEGORI);
  let dibuat = 0; const gagal = [];
  for (const k of kandidat) {
    try {
      const out = tiketPasang.buatOtomatis({
        pelangganId: k.pelanggan_id, layananId: k.layanan_id, oleh: req.user.nama,
        catatan: 'Dibuat dari tombol “Sinkron Pelanggan”.'
      });
      if (out && out.dibuat) dibuat++; else if (out && !out.ok) gagal.push(`${k.kode}: ${out.message}`);
    } catch (err) { gagal.push(`${k.kode}: ${err.message}`); }
  }
  auth.audit(req, 'sinkron tiket pasang baru', 'tiket', null, `${dibuat} tiket dibuat, ${gagal.length} gagal`);
  const pesan = dibuat
    ? `${dibuat} tiket pasang baru dibuat untuk layanan yang belum punya tiket terbuka.`
    : '';
  const err = dibuat ? (gagal.length ? `Gagal: ${gagal.slice(0, 4).join('; ')}` : '')
    : (gagal.length ? `Gagal: ${gagal.slice(0, 4).join('; ')}` : 'Semua layanan aktif sudah punya tiket pasang baru terbuka.');
  return dibuat ? auth.go(res, '/admin/tiket/pasang-baru', pesan) : auth.go(res, '/admin/tiket/pasang-baru', '', err);
});

module.exports = { r, halamanMonitor, SELECT };

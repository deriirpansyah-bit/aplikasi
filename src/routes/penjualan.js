'use strict';

/**
 * Penjualan, Sales & Fee.
 *
 * Semua angka penjualan diambil dari DATA BILLING (layanan + tagihan), bukan
 * tabel terpisah, sehingga selalu cocok dengan invoice yang benar-benar ada:
 *   Total Layanan · Lunas · Belum Lunas · Tepat Waktu · Telat Bayar ·
 *   Tidak Ada Tagihan · Total Fee
 *
 * Halaman:
 *   /admin/penjualan                    → ringkasan sales (integrasi billing)
 *   /admin/penjualan/sales              → master data sales (input/ubah/hapus)
 *   /admin/penjualan/fee?tab=…          → Laporan Fee (7 tab)
 *   /admin/penjualan/mitra              → mitra & setting fee
 *
 * Setiap angka pada tabel rekap bisa diklik → daftar layanan/invoice nyata
 * (drill-down) untuk pihak & status tersebut.
 */

const express = require('express');
const { db, nowISO, getSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const fee = require('../lib/fee');

const r = express.Router();

const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

const TAB_FEE = [
  ['laporan', 'Laporan Fee'],
  ['setting', 'Setting Fee'],
  ['pelanggan', 'Data Pelanggan / Layanan'],
  ['sinkron', 'Belum Sinkron'],
  ['statistik', 'Statistik Bulanan / Tahunan'],
  ['riwayat', 'Riwayat Fee'],
  ['pembayaran', 'Pembayaran Fee']
];

/** Arti kolom angka → filter drill-down. */
const STATUS_DRILL = {
  total_layanan: { label: 'semua layanan', status: 'semua' },
  lunas: { label: 'lunas', status: 'lunas' },
  belum_lunas: { label: 'belum lunas', status: 'belum' },
  tepat_waktu: { label: 'tepat waktu', status: 'tepat' },
  telat_bayar: { label: 'telat bayar', status: 'telat' },
  tidak_ada_tagihan: { label: 'tanpa tagihan', status: 'tanpa' }
};

function periodeDariQuery(q) {
  const tahun = parseInt(q.tahun, 10) || new Date().getFullYear();
  let bulan = parseInt(q.bulan, 10);
  // Filter memakai dropdown nama bulan (1-12); tetap kompatibel dengan format YYYY-MM.
  if (!bulan && /^\d{4}-\d{2}$/.test(String(q.bulan || ''))) bulan = Number(String(q.bulan).slice(5, 7));
  if (!bulan) bulan = new Date().getMonth() + 1;
  bulan = Math.min(12, Math.max(1, bulan));
  return { periode: fee.periodeDari(bulan, tahun), tahun, bulan };
}

function opsiPihak() {
  return fee.daftarPihak().map(s => ({ kunci: s.kunci, label: `${s.nama} (${s.tipe})` }));
}

function opsiSales() {
  return fee.daftarSalesAktif().map(s => ({ id: s.id, label: `${s.nama} · fee ${fee.formatFee(s.fee_tipe, s.fee_nilai)}` }));
}

function tabsPenjualan(res, aktif) {
  const b = res.locals.base;
  return ui.tabs([
    { key: 'ringkasan', label: 'Penjualan & Sales', href: `${b}/admin/penjualan` },
    { key: 'sales', label: 'Data Sales', href: `${b}/admin/penjualan/sales` },
    { key: 'fee', label: 'Laporan Fee', href: `${b}/admin/penjualan/fee` },
    { key: 'mitra', label: 'Mitra & Setting Fee', href: `${b}/admin/penjualan/mitra` }
  ], aktif);
}

/**
 * Tabel rekap (Sales, Total Layanan, Lunas, …).
 * Angka adalah tautan drill-down; kolom terakhir berisi status & aksi bayar fee.
 */
/**
 * Kumpulkan baris **detail** (layanan + invoice + fee) untuk satu pihak
 * (sales/mitra) dan satu status — sumber yang sama dipakai tabel drill-down
 * tab `pelanggan` DAN file export-nya, jadi angka di layar = angka di CSV.
 *
 * @param {string} periode `YYYY-MM`
 * @param {string} pihak kunci pihak (`s<id>` / `m<id>` / `x` / `semua`)
 * @param {string} status semua|lunas|belum|tepat|telat|tanpa
 * @returns {Array<object>}
 */
function barisDetail(periode, pihak, status = 'semua') {
  const daftar = (pihak && pihak !== 'semua') ? fee.rekap(periode, { sales: pihak }) : fee.rekap(periode);
  const hasil = [];
  for (const g of daftar) {
    for (const l of g.layanan) {
      if (!fee.cocokStatus(l, status)) continue;
      hasil.push({ ...l, sales: g.nama, tipe: g.tipe, pihak_key: g.kunci });
    }
  }
  return hasil;
}

/** Label status untuk judul/berkas export. */
const LABEL_STATUS = {
  semua: 'semua status', lunas: 'lunas', belum: 'belum lunas',
  tepat: 'tepat waktu', telat: 'telat bayar', tanpa: 'tanpa tagihan'
};

/** Nama pihak (sales/mitra) dari kuncinya, untuk nama berkas. */
function namaPihak(kunci) {
  if (!kunci || kunci === 'semua') return 'semua-sales';
  const p = fee.daftarPihak().find(x => x.kunci === kunci);
  return String(p ? p.nama : kunci).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || kunci;
}

/**
 * Export CSV untuk SEMUA tab Laporan Fee (laporan / pelanggan / riwayat /
 * pembayaran / sinkron / statistik). Dipanggil dari handler `GET /penjualan/fee`
 * bila `?export=1`, dengan filter (`sales`, `status`, `bulan`, `tahun`) ikut
 * diterapkan — jadi “klik angka 3 (lunas) pada satu sales” bisa langsung
 * di-export sesuai tampilan.
 */
function kirimExport(res, { tab, periode, bulan, tahun, salesFilter, statusFilter }) {
  const akhiran = `${periode}${salesFilter ? '-' + namaPihak(salesFilter) : ''}`;
  const labelPeriode = `${BULAN[bulan - 1]} ${tahun}`;

  if (tab === 'pelanggan') {
    const rows = barisDetail(periode, salesFilter || 'semua', statusFilter);
    const totalFee = rows.reduce((s, x) => s + Number(x.fee || 0), 0);
    const totalTagihan = rows.reduce((s, x) => s + Number(x.total || 0), 0);
    const berkas = `fee-${namaPihak(salesFilter)}-${statusFilter}-${akhiran}.csv`;
    return util.csv(res, berkas,
      ['No. Layanan', 'Pelanggan', 'Kode Pelanggan', 'Sales / Mitra', 'Tipe', 'Status Layanan', 'Invoice',
        'Jatuh Tempo', 'Total Tagihan', 'Status Tagihan', 'Ketepatan', 'Fee'],
      [...rows.map(l => [
        l.layanan_kode, l.pelanggan, l.pelanggan_kode, l.sales, l.tipe, l.status_layanan,
        l.tagihan_nomor || '', l.jatuh_tempo || '', Number(l.total || 0),
        l.status_tagihan === 'tanpa' ? 'tanpa tagihan' : l.status_tagihan,
        l.tepat_waktu === null ? '-' : (l.tepat_waktu ? 'tepat waktu' : 'telat bayar'),
        Number(l.fee || 0)
      ]),
      ['TOTAL', `${rows.length} layanan · ${LABEL_STATUS[statusFilter]} · ${labelPeriode}`, '', '', '', '', '', '', totalTagihan, '', '', totalFee]]);
  }

  if (tab === 'riwayat') {
    const rows = fee.riwayat(periode, { sales: salesFilter || 'semua' });
    const totalFee = rows.reduce((s, x) => s + Number(x.fee_total || 0), 0);
    return util.csv(res, `riwayat-fee-${akhiran}.csv`,
      ['Invoice', 'Sales / Mitra', 'Tipe', 'Pelanggan', 'Layanan', 'Dasar', 'Fee', 'Status bayar tagihan', 'Jatuh tempo', 'Dibayar'],
      [...rows.map(f => [
        f.invoice || '', f.sales, f.tipe_sales, f.pelanggan || '', f.layanan_kode || '',
        Number(f.dasar || 0), Number(f.fee_total || 0), f.status_tagihan || '', f.jatuh_tempo || '', f.paid_at || ''
      ]),
      ['TOTAL', `${rows.length} baris fee · ${labelPeriode}`, '', '', '', '', totalFee, '', '', '']]);
  }

  if (tab === 'pembayaran') {
    const rows = fee.rekap(periode, { sales: salesFilter || 'semua' });
    const total = fee.totalRekap(rows);
    const bayar = db.prepare('SELECT * FROM fee_pembayaran WHERE periode = ? ORDER BY tanggal, id').all(periode)
      .filter(b => !salesFilter || salesFilter === 'semua' || b.pihak_key === salesFilter);
    return util.csv(res, `pembayaran-fee-${akhiran}.csv`,
      ['Sales / Mitra', 'Tipe', 'Total Fee', 'Status Fee', 'Nominal Dibayar', 'Tanggal Bayar', 'Dicatat oleh', 'Catatan'],
      [...rows.map(x => [
        x.nama, x.tipe, Number(x.total_fee || 0),
        x.status_fee === 'dibayar' ? 'sudah dibayar' : 'belum dibayar',
        Number(x.fee_dibayar || 0), x.fee_dibayar_tanggal || '', '', ''
      ]),
      ['TOTAL', '', total.total_fee, '', total.fee_dibayar, '', '', `${bayar.length} pembayaran tercatat`]]);
  }

  if (tab === 'sinkron') {
    let rows = fee.belumSinkron(periode);
    if (salesFilter && salesFilter !== 'semua') rows = rows.filter(b => fee.salesPelanggan(b).kunci === salesFilter);
    const totalTagihan = rows.reduce((s, b) => s + Number(b.total || 0), 0);
    return util.csv(res, `belum-sinkron-fee-${akhiran}.csv`,
      ['Invoice', 'Pelanggan', 'Layanan', 'Sales / Mitra', 'Total', 'Status tagihan', 'Jatuh tempo', 'Dibayar'],
      [...rows.map(b => [
        b.nomor, b.pelanggan, b.layanan_kode, b.sales, Number(b.total || 0), b.status,
        b.jatuh_tempo || '', b.paid_at || ''
      ]),
      ['TOTAL', `${rows.length} invoice lunas belum ber-fee · ${labelPeriode}`, '', '', totalTagihan, '', '', '']]);
  }

  if (tab === 'statistik') {
    const bulanan = fee.statistikTahunan(tahun);
    const tahunan = db.prepare(`SELECT substr(periode,1,4) AS tahun, COUNT(*) AS transaksi,
        COALESCE(SUM(fee_total),0) AS fee, COALESCE(SUM(dasar),0) AS dasar
      FROM fee_sales GROUP BY substr(periode,1,4) ORDER BY tahun DESC`).all();
    return util.csv(res, `statistik-fee-${tahun}.csv`,
      ['Bagian', 'Periode', 'Jumlah invoice', 'Dasar', 'Fee'],
      [
        ...BULAN.map((nama, i) => {
          const r = bulanan.find(x => Number(x.bulan) === i + 1) || { transaksi: 0, fee: 0, dasar: 0 };
          return [`Bulanan ${tahun}`, nama, Number(r.transaksi || 0), Number(r.dasar || 0), Number(r.fee || 0)];
        }),
        ...tahunan.map(t => ['Tahunan', t.tahun, Number(t.transaksi || 0), Number(t.dasar || 0), Number(t.fee || 0)])
      ]);
  }

  /* default: rekap per sales (sama dengan tabel Total Fee per Sales) */
  const rows = fee.rekap(periode, { sales: salesFilter || 'semua' });
  const total = fee.totalRekap(rows);
  return util.csv(res, `laporan-fee-${akhiran}.csv`,
    ['Sales / Mitra', 'Tipe', 'Fee', 'Total Layanan', 'Lunas', 'Belum Lunas', 'Tepat Waktu', 'Telat Bayar',
      'Tidak Ada Tagihan', 'Fee Invoice', 'Fee Manual', 'Total Fee', 'Status Fee', 'Dibayar', 'Tanggal Bayar'],
    [...rows.map(x => [
      x.nama, x.tipe, fee.formatFee(x.fee_tipe, x.fee_nilai), x.total_layanan, x.lunas, x.belum_lunas,
      x.tepat_waktu, x.telat_bayar, x.tidak_ada_tagihan, Number(x.fee_invoice || 0), Number(x.fee_manual || 0),
      Number(x.total_fee || 0), x.status_fee === 'dibayar' ? 'sudah dibayar' : 'belum dibayar',
      Number(x.fee_dibayar || 0), x.fee_dibayar_tanggal || ''
    ]),
    ['TOTAL', '', '', total.total_layanan, total.lunas, total.belum_lunas, total.tepat_waktu, total.telat_bayar,
      total.tidak_ada_tagihan, '', '', total.total_fee, '', total.fee_dibayar, '']]);
}

function tabelRekap(res, rows, opts = {}) {
  const total = fee.totalRekap(rows);
  const { periode, bulan, tahun, tab } = opts;
  const href = (kunci, kolom) => {
    const st = STATUS_DRILL[kolom];
    if (!st || kunci === 'x_total') return '';
    return `${res.locals.base}/admin/penjualan/fee?tab=pelanggan&bulan=${bulan}&tahun=${tahun}`
      + `&sales=${encodeURIComponent(kunci)}&status=${st.status}`;
  };
  const selAngka = (x, kolom) => {
    const url = href(x.kunci, kolom);
    const nilai = ui.num(x[kolom]);
    if (!url) return { html: `<span data-n="${kolom}">${nilai}</span>`, cls: 'num' };
    return {
      html: `<a class="num-link" data-n="${kolom}" href="${url}" title="Lihat ${STATUS_DRILL[kolom].label} ${ui.esc(x.nama)}">${nilai}</a>`,
      cls: 'num'
    };
  };

  return ui.tabel([
    { label: 'Sales' },
    { label: 'Total Layanan', cls: 'num' }, { label: 'Lunas', cls: 'num' },
    { label: 'Belum Lunas', cls: 'num' }, { label: 'Tepat Waktu', cls: 'num' }, { label: 'Telat Bayar', cls: 'num' },
    { label: 'Tidak Ada Tagihan', cls: 'num' }, { label: 'Total Fee', cls: 'num' },
    { label: 'Status Fee' }, { label: 'Aksi', cls: 'act-cell' }
  ], [
    ...rows.map(x => ({
      cells: [
        {
          html: `<strong data-sales="${ui.esc(x.kunci)}">${ui.esc(x.nama)}</strong>
            <span class="sub" data-tipe="${ui.esc(x.tipe)}">${ui.esc(x.tipe)} · fee ${fee.formatFee(x.fee_tipe, x.fee_nilai)}${x.fee_manual ? ` · manual ${ui.rp(x.fee_manual)}` : ''}</span>`
        },
        selAngka(x, 'total_layanan'),
        { ...selAngka(x, 'lunas'), html: `<a class="num-link" data-n="lunas" href="${href(x.kunci, 'lunas')}" style="color:var(--ok)">${ui.num(x.lunas)}</a>` },
        {
          ...selAngka(x, 'belum_lunas'),
          html: `<a class="num-link" data-n="belum_lunas" href="${href(x.kunci, 'belum_lunas')}" style="color:${x.belum_lunas ? 'var(--danger)' : 'inherit'}">${ui.num(x.belum_lunas)}</a>`
        },
        selAngka(x, 'tepat_waktu'),
        selAngka(x, 'telat_bayar'),
        selAngka(x, 'tidak_ada_tagihan'),
        {
          html: `<strong data-n="total_fee" style="color:var(--accent)">${ui.rp(x.total_fee)}</strong>
            <span class="sub">${x.fee_diterapkan ? `${ui.num(x.fee_diterapkan)} invoice` : (x.fee_proyeksi ? 'belum diterapkan' : 'tidak ada fee')}</span>`, cls: 'num'
        },
        {
          html: x.status_fee === 'dibayar'
            ? `${ui.badge('sudah dibayar', 'green')}<span class="sub">${ui.rp(x.fee_dibayar)} · ${x.fee_dibayar_tanggal ? ui.tgl(x.fee_dibayar_tanggal) : ''}</span>`
            : ui.badge('belum dibayar', 'amber')
        },
        {
          html: x.kunci === 'x' ? '<span class="small muted">—</span>' : `<div class="acts">
            <a class="act" title="Export data ${ui.esc(x.nama)} (semua status) ke CSV"
              href="${res.locals.base}/admin/penjualan/fee?tab=pelanggan&bulan=${bulan}&tahun=${tahun}&sales=${encodeURIComponent(x.kunci)}&status=semua&export=1">${ui.icon('download', 15)}</a>
            ${x.status_fee === 'dibayar'
            ? `<form method="post" action="${res.locals.base}/admin/penjualan/fee/batal-bayar" class="inline">
                <input type="hidden" name="_csrf" value="${res.locals.csrf}">
                <input type="hidden" name="periode" value="${periode}"><input type="hidden" name="pihak" value="${ui.esc(x.kunci)}">
                <input type="hidden" name="tab" value="${tab || 'laporan'}">
                <button class="btn btn-xs btn-ghost" data-confirm="Batalkan status SUDAH dibayar fee ${ui.esc(x.nama)}? Kas keluar terkait akan dihapus.">${ui.icon('refresh', 13)} Batalkan</button></form>`
            : `<form method="post" action="${res.locals.base}/admin/penjualan/fee/bayar" class="inline">
                <input type="hidden" name="_csrf" value="${res.locals.csrf}">
                <input type="hidden" name="periode" value="${periode}"><input type="hidden" name="pihak" value="${ui.esc(x.kunci)}">
                <input type="hidden" name="nominal" value="${x.total_fee}"><input type="hidden" name="tab" value="${tab || 'laporan'}">
                <button class="btn btn-xs btn-teal" data-confirm="Tandai fee ${ui.esc(x.nama)} ${ui.rp(x.total_fee)} SUDAH dibayar? Kas keluar dicatat otomatis.">${ui.icon('check', 13)} Sudah Dibayar</button></form>`}</div>`,
          cls: 'act-cell'
        }
      ]
    })),
    ...(opts.footer === false ? [] : [{
      cls: 'total-row',
      cells: [
        { html: '<strong>TOTAL</strong>' },
        { html: `<strong data-n="total_layanan">${ui.num(total.total_layanan)}</strong>`, cls: 'num' },
        { html: `<strong data-n="lunas">${ui.num(total.lunas)}</strong>`, cls: 'num' },
        { html: `<strong data-n="belum_lunas">${ui.num(total.belum_lunas)}</strong>`, cls: 'num' },
        { html: `<strong data-n="tepat_waktu">${ui.num(total.tepat_waktu)}</strong>`, cls: 'num' },
        { html: `<strong data-n="telat_bayar">${ui.num(total.telat_bayar)}</strong>`, cls: 'num' },
        { html: `<strong data-n="tidak_ada_tagihan">${ui.num(total.tidak_ada_tagihan)}</strong>`, cls: 'num' },
        { html: `<strong data-n="total_fee">${ui.rp(total.total_fee)}</strong>`, cls: 'num' },
        { html: `<strong>${ui.rp(total.fee_dibayar)}</strong><span class="sub">sudah dibayar</span>` },
        { html: '' }
      ]
    }])
  ], { empty: 'Belum ada sales/layanan pada periode ini. Tambahkan data sales lebih dulu.' });
}

/* ---------------------------------------------------------- master sales */

r.get('/penjualan/sales', auth.guard('penjualan'), (req, res) => {
  const edit = req.query.edit ? fee.getSales(req.query.edit) : null;
  const rows = fee.semuaSales();
  const v = (k, d = '') => (edit && edit[k] != null ? edit[k] : d);
  const periode = ui.periodeSekarang();
  const aktif = rows.filter(x => Number(x.aktif) === 1).length;
  const body = `${tabsPenjualan(res, 'sales')}
  <div class="grid-3" style="margin-bottom:18px">
    ${ui.statCard('Total sales', ui.num(rows.length), { icon: 'users', color: '#0ea5e9', foot: `${ui.num(aktif)} aktif` })}
    ${ui.statCard('Pelanggan terhubung', ui.num(rows.reduce((s, x) => s + Number(x.pelanggan || 0), 0)), { icon: 'user', color: '#22c55e', foot: 'punya sales' })}
    ${ui.statCard('Fee terkumpul', ui.rp(rows.reduce((s, x) => s + Number(x.fee_invoice || 0), 0)), { icon: 'wallet', color: '#8b5cf6', foot: 'dari invoice' })}
  </div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Data Sales</h2>
      <p>Sales dipakai untuk mengelompokkan layanan & menghitung fee pada Laporan Fee</p></div>
        <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/penjualan/fee">${ui.icon('wallet', 14)} Laporan Fee</a></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Kode' }, { label: 'Nama sales' }, { label: 'Kontak' }, { label: 'Fee' }, { label: 'Pelanggan', cls: 'num' },
    { label: 'Fee invoice', cls: 'num' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
    rows.map(s => ({
      cells: [
        { html: `<span class="mono">${ui.esc(s.kode || '-')}</span>` },
        { html: `<strong>${ui.esc(s.nama)}</strong><span class="sub">${ui.esc(s.alamat || s.catatan || '')}</span>` },
        { html: `${ui.esc(s.telepon || '-')}<span class="sub">${ui.esc(s.email || '')}</span>` },
        { html: fee.formatFee(s.fee_tipe, s.fee_nilai) },
        { html: ui.num(s.pelanggan), cls: 'num' },
        { html: ui.rp(s.fee_invoice), cls: 'num' },
        { html: Number(s.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') },
        {
          html: `<div class="acts">
            <a class="act" href="?edit=${s.id}" title="Edit">${ui.icon('edit', 15)}</a>
            <a class="act" href="${res.locals.base}/admin/penjualan/sales/${s.id}/pelanggan" title="Pelanggan sales ini (status lunas per bulan)">${ui.icon('users', 15)}</a>
            <form method="post" action="${res.locals.base}/admin/penjualan/sales/${s.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" data-confirm="Hapus sales ${ui.esc(s.nama)}?">${ui.icon('trash', 15)}</button></form></div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada data sales. Isi form di samping untuk menambah.' })}
      </div></section>
    <section class="card"><header class="card-head"><div><h2>${edit ? 'Edit Sales' : 'Input Data Sales'}</h2>
      <p>Fee bisa persen atau nominal manual</p></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/penjualan/sales">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">${edit ? `<input type="hidden" name="id" value="${edit.id}">` : ''}
        <div class="stack">
          ${ui.fld('Kode sales', ui.input('kode', v('kode'), { placeholder: 'opsional, cth. SL-01' }))}
          ${ui.fldRaw('Nama sales <span class="req">*</span>', ui.input('nama', v('nama'), { required: true, placeholder: 'cth. deri' }))}
          ${ui.fld('Telepon / WhatsApp', ui.input('telepon', v('telepon'), { placeholder: '08xx' }))}
          ${ui.fld('Email', ui.input('email', v('email'), { type: 'email' }))}
          ${ui.fld('Alamat', ui.input('alamat', v('alamat')))}
          ${ui.fld('Tipe fee', ui.select('fee_tipe', [['nominal', 'Nominal manual (Rp)'], ['persen', 'Persen (%)']], v('fee_tipe', 'nominal')))}
          ${ui.fld('Nilai fee', ui.input('fee_nilai', v('fee_nilai', 0), { type: 'number', min: 0, step: '0.01' }),
      'Nominal manual: fee tetap per invoice. Persen: dihitung dari nilai invoice.')}
          <div class="fld">${ui.checkbox('aktif', edit ? !!edit.aktif : true, 'Sales aktif')}</div>
          ${ui.fld('Catatan', ui.textarea('catatan', v('catatan'), { rows: 2 }))}
        </div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 15)} ${edit ? 'Simpan perubahan' : 'Tambah sales'}</button>
          ${edit ? `<a class="btn btn-ghost" href="${res.locals.base}/admin/penjualan/sales">Batal</a>` : ''}</div>
      </form>
      <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
        <span>Setelah sales dibuat, pilih sales pada <a href="${res.locals.base}/admin/pelanggan/baru">form pelanggan</a> /
        edit pelanggan agar layanannya masuk ke laporan sales tersebut. Periode aktif: <strong>${ui.periodeLabel(periode)}</strong>.</span></div>
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Data Sales', subtitle: 'Master sales & setting fee', body }));
});

/* ------------------------------------- pelanggan milik satu sales (per bulan) */

/**
 * **Pelanggan sales ini** (`/admin/penjualan/sales/:id/pelanggan`).
 *
 * Permintaan pemilik aplikasi: tombol “pelanggan sales ini” pada Data Sales
 * menghubungkan ke data pelanggan yang dipilih, lalu menampilkan pelanggan itu
 * **lengkap dengan status lunas / belum lunas sesuai bulan**.
 *
 * Halaman ini melakukan tiga hal:
 *   1. **Menghubungkan** pelanggan yang dipilih (checkbox) ke sales ini —
 *      menulis `pelanggan.sales_id` sehingga layanannya masuk laporan sales;
 *   2. menampilkan daftar pelanggan sales tersebut beserta status pembayaran
 *      **bulan yang dipilih** (dan 5 bulan sebelumnya sebagai riwayat ringkas);
 *   3. menghitung tunggakan nyata dari seluruh tagihan belum/sebagian.
 */
r.get('/penjualan/sales/:id(\\d+)/pelanggan', auth.guard('penjualan'), (req, res) => {
  const sales = fee.getSales(req.params.id);
  if (!sales) return auth.go(res, '/admin/penjualan/sales', '', 'Sales tidak ditemukan.');
  const { periode, tahun, bulan } = periodeDariQuery(req.query);
  const base = res.locals.base;

  /* Daftar bulan untuk riwayat ringkas: 6 bulan sampai periode terpilih. */
  /* Format Y-M dari tanggal LOKAL. `toISOString()` menggeser satu bulan ke
     belakang pada zona waktu positif (WIB) sehingga kolom riwayat tidak pernah
     memuat bulan yang sedang dipilih (mis. Maret hilang, mulai September). */
  const bulanRiwayat = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(tahun, bulan - 1 - i, 1);
    bulanRiwayat.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }

  const pelanggan = db.prepare(`SELECT p.id, p.kode, p.nama, p.telepon, p.alamat, p.aktif, p.sales_id,
      s.nama AS sales_nama, a.nama AS area_nama,
      (SELECT COUNT(*) FROM layanan l WHERE l.pelanggan_id = p.id) AS jumlah_layanan,
      (SELECT COUNT(*) FROM layanan l WHERE l.pelanggan_id = p.id AND l.status = 'aktif') AS layanan_aktif,
      (SELECT GROUP_CONCAT(pk.nama, ', ') FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id
        WHERE l.pelanggan_id = p.id) AS paket_nama
    FROM pelanggan p LEFT JOIN sales s ON s.id = p.sales_id LEFT JOIN area a ON a.id = p.area_id
    WHERE p.sales_id = ? ORDER BY p.nama`).all(sales.id);

  /* Status per periode untuk setiap pelanggan sales ini. */
  const statusPeriode = db.prepare(`SELECT t.pelanggan_id, t.periode, t.status, t.total, t.dibayar
    FROM tagihan t JOIN pelanggan p ON p.id = t.pelanggan_id
    WHERE p.sales_id = ? AND t.periode = ?`).all(sales.id, periode);
  const petaStatus = new Map();
  for (const t of statusPeriode) {
    const rec = petaStatus.get(t.pelanggan_id) || { total: 0, dibayar: 0, status: 'tanpa', jumlah: 0 };
    rec.total += Number(t.total || 0);
    rec.dibayar += Number(t.dibayar || 0);
    rec.jumlah += 1;
    /* Satu pelanggan bisa punya >1 layanan → "belum" menang atas "lunas". */
    if (t.status === 'belum' || t.status === 'sebagian') rec.status = 'belum';
    else if (t.status === 'lunas' && rec.status !== 'belum') rec.status = 'lunas';
    petaStatus.set(t.pelanggan_id, rec);
  }

  /* Riwayat 6 bulan (jumlah tagihan lunas vs belum) per pelanggan. */
  const riwayat = db.prepare(`SELECT t.pelanggan_id, t.periode, t.status
    FROM tagihan t JOIN pelanggan p ON p.id = t.pelanggan_id
    WHERE p.sales_id = ? AND t.periode >= ? AND t.periode <= ?`).all(
    sales.id, bulanRiwayat[0], bulanRiwayat[bulanRiwayat.length - 1]);
  const petaRiwayat = new Map();
  for (const t of riwayat) {
    const key = `${t.pelanggan_id}:${t.periode}`;
    const rec = petaRiwayat.get(key) || { lunas: 0, belum: 0 };
    if (t.status === 'lunas') rec.lunas += 1;
    else if (t.status === 'belum' || t.status === 'sebagian') rec.belum += 1;
    petaRiwayat.set(key, rec);
  }

  /* Tunggakan seluruh periode (bukan hanya bulan terpilih). */
  const tunggakan = new Map();
  for (const r of db.prepare(`SELECT t.pelanggan_id, SUM(t.total - t.dibayar) AS sisa
      FROM tagihan t JOIN pelanggan p ON p.id = t.pelanggan_id
      WHERE p.sales_id = ? AND t.status IN ('belum','sebagian') GROUP BY t.pelanggan_id`).all(sales.id)) {
    tunggakan.set(r.pelanggan_id, Number(r.sisa || 0));
  }

  const ringkas = { total: pelanggan.length, lunas: 0, belum: 0, tanpa: 0, tagihan: 0, dibayar: 0, tunggakan: 0 };
  for (const p of pelanggan) {
    const st = petaStatus.get(p.id);
    if (!st || st.status === 'tanpa') ringkas.tanpa += 1;
    else if (st.status === 'lunas') ringkas.lunas += 1;
    else ringkas.belum += 1;
    if (st) { ringkas.tagihan += st.total; ringkas.dibayar += st.dibayar; }
    ringkas.tunggakan += tunggakan.get(p.id) || 0;
  }

  /* Pelanggan yang BELUM terhubung ke sales ini (untuk form hubungkan). */
  const tersedia = db.prepare(`SELECT p.id, p.kode, p.nama, p.sales_id, s.nama AS sales_nama
    FROM pelanggan p LEFT JOIN sales s ON s.id = p.sales_id
    WHERE COALESCE(p.sales_id, 0) <> ? ORDER BY p.nama LIMIT 500`).all(sales.id);

  const badgeStatus = (st) => {
    if (!st || st.status === 'tanpa') return ui.badge('tanpa tagihan', 'slate');
    if (st.status === 'lunas') return ui.badge('Lunas', 'green');
    return ui.badge('Belum lunas', 'amber');
  };

  const baris = pelanggan.map(p => {
    const st = petaStatus.get(p.id);
    const cells = [
      { html: `<a href="${base}/admin/penjualan/sales/${sales.id}/pelanggan/${p.id}" title="Lihat data layanan pelanggan ini">
          <strong>${ui.esc(p.nama)}</strong></a>
        <span class="sub mono">${ui.esc(p.kode)}</span>
        <span class="sub">${ui.icon('plug', 11)} ${ui.num(p.jumlah_layanan)} layanan · ${ui.esc(p.paket_nama || 'tanpa paket')}</span>` },
      { html: `${ui.esc(p.area_nama || '-')}<span class="sub">${ui.num(p.layanan_aktif)}/${ui.num(p.jumlah_layanan)} layanan aktif</span>` },
      { html: badgeStatus(st) + (st ? `<span class="sub">${ui.rp(st.dibayar)} / ${ui.rp(st.total)}</span>` : '') },
      ...bulanRiwayat.map(pr => {
        const r = petaRiwayat.get(`${p.id}:${pr}`) || null;
        if (!r) return { html: '<span class="muted small">—</span>' };
        if (r.belum) return { html: `<span class="badge" style="--b-bg:var(--warn-soft);--b-ink:var(--warn)">B</span>` };
        if (r.lunas) return { html: `<span class="badge" style="--b-bg:var(--ok-soft);--b-ink:var(--ok)">L</span>` };
        return { html: '<span class="muted small">—</span>' };
      }),
      { html: tunggakan.get(p.id) ? `<strong style="color:var(--danger)">${ui.rp(tunggakan.get(p.id))}</strong>` : '<span class="muted small">—</span>', cls: 'num' },
      {
        html: `<a class="btn btn-xs btn-ghost" href="${base}/admin/penjualan/sales/${sales.id}/pelanggan/${p.id}">${ui.icon('plug', 13)} Layanan</a>
          <form method="post" action="${base}/admin/penjualan/sales/${sales.id}/pelanggan" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <input type="hidden" name="aksi" value="lepas">
            <input type="hidden" name="pelanggan_id" value="${p.id}">
            <button class="btn btn-xs btn-ghost" data-confirm="Lepas ${ui.esc(p.nama)} dari sales ${ui.esc(sales.nama)}?">${ui.icon('trash', 13)} Lepas</button>
          </form>`, cls: 'act-cell'
      }
    ];
    return { cells };
  });

  const judulBulan = bulanRiwayat.map(pr => ({ label: ui.periodeLabel(pr).slice(0, 3) }));

  const body = `${tabsPenjualan(res, 'sales')}
  ${ui.flashHtml(res.locals.flash)}
  <div class="row between" style="margin-bottom:14px;flex-wrap:wrap;gap:10px">
    <div>
      <h2 style="font-size:19px;margin:0">${ui.icon('users', 17)} Pelanggan Sales — ${ui.esc(sales.nama)}</h2>
      <p class="muted small" style="margin:4px 0 0">${ui.esc(sales.kode || '')} ${sales.telepon ? '· ' + ui.esc(sales.telepon) : ''}
        · fee ${ui.esc(fee.formatFee(sales.fee_tipe, sales.fee_nilai))}
        · periode <strong>${ui.periodeLabel(periode)}</strong></p>
    </div>
    <div class="row" style="gap:6px">
      <a class="btn btn-sm btn-ghost" href="${base}/admin/penjualan/sales">${ui.icon('chevron-left', 14)} Data Sales</a>
      <a class="btn btn-sm btn-ghost" href="${base}/admin/penjualan?sales=s${sales.id}">${ui.icon('wallet', 14)} Penjualan sales ini</a>
      <a class="btn btn-sm btn-ghost" href="${base}/admin/tagihan?sales=s${sales.id}">${ui.icon('file', 14)} Tagihan sales ini</a>
    </div>
  </div>

  <div class="grid-4" style="margin-bottom:16px">
    ${ui.statCard('Pelanggan sales ini', ui.num(ringkas.total), { icon: 'users', color: '#0ea5e9', foot: `${ui.num(tersedia.length)} belum terhubung` })}
    ${ui.statCard(`Lunas ${ui.periodeLabel(periode)}`, ui.num(ringkas.lunas), { icon: 'check', color: '#22c55e', foot: ui.rp(ringkas.dibayar) })}
    ${ui.statCard(`Belum lunas ${ui.periodeLabel(periode)}`, ui.num(ringkas.belum), { icon: 'warning', color: '#e11d48', foot: ui.rp(Math.max(0, ringkas.tagihan - ringkas.dibayar)) })}
    ${ui.statCard('Total tunggakan', ui.rp(ringkas.tunggakan), { icon: 'wallet', color: '#8b5cf6', foot: 'semua periode' })}
  </div>

  <section class="card" style="margin-bottom:18px"><header class="card-head">
    <div><h2>${ui.icon('link', 16)} Hubungkan Pelanggan ke Sales Ini</h2>
      <p>Pilih pelanggan yang di-handle sales ini — data pelanggan & status pembayarannya langsung tampil di tabel bawah</p></div>
    <span class="badge" style="--b-bg:#eef2ff;--b-ink:#4338ca">${ui.num(tersedia.length)} pelanggan tersedia</span></header>
    <div class="card-body">
      ${tersedia.length ? `<form method="post" action="${base}/admin/penjualan/sales/${sales.id}/pelanggan">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input type="hidden" name="aksi" value="hubungkan">
        <label class="fld"><span class="fld-label">Cari pelanggan (otomatis)</span>
          <input class="input search-inp" type="search" id="cari-pelanggan-sales" placeholder="Ketik nama / kode pelanggan…"
            autocomplete="off"></label>
        <div class="sales-pilih" id="daftar-pelanggan-sales">
          ${tersedia.map(p => `<label class="sales-pilih-item" data-cari="${ui.esc((p.nama + ' ' + p.kode + ' ' + (p.sales_nama || '')).toLowerCase())}">
            <input type="checkbox" name="pelanggan_ids" value="${p.id}">
            <span><strong>${ui.esc(p.nama)}</strong> <span class="mono small">${ui.esc(p.kode)}</span>
              ${p.sales_nama ? `<span class="badge" style="--b-bg:var(--warn-soft);--b-ink:var(--warn)">sales: ${ui.esc(p.sales_nama)}</span>` : ''}</span>
          </label>`).join('')}
        </div>
        <div class="form-actions" style="margin-bottom:0">
          <button class="btn btn-primary">${ui.icon('link', 15)} Hubungkan pelanggan terpilih</button>
          <label class="chk small"><input type="checkbox" id="pilih-semua-sales" value="1"><span>Pilih semua yang tampil</span></label>
          <span class="small muted">Pelanggan yang sudah punya sales lain akan dipindahkan ke sales ini.</span>
        </div>
      </form>` : `<div class="alert ok">${ui.icon('check', 17)}<span>Semua pelanggan sudah terhubung ke sales ini.</span></div>`}
    </div>
  </section>

  <section class="card"><header class="card-head">
    <div><h2>Pelanggan &amp; Status Pembayaran</h2>
      <p>Status lunas/belum lunas sesuai bulan — <strong>L</strong> = lunas, <strong>B</strong> = belum lunas</p></div>
    <form method="get" class="row" style="gap:6px;margin:0">
      <select class="input input-sm" name="bulan" data-autosubmit>
        ${Array.from({ length: 12 }, (_, i) => i + 1).map(b => `<option value="${b}"${b === bulan ? ' selected' : ''}>${ui.periodeLabel(fee.periodeDari(b, tahun)).split(' ')[0]}</option>`).join('')}
      </select>
      <select class="input input-sm" name="tahun" data-autosubmit>
        ${Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - i).map(y => `<option value="${y}"${y === tahun ? ' selected' : ''}>${y}</option>`).join('')}
      </select>
    </form>
  </header>
    <div class="card-body flush">
      ${ui.tabel([
    { label: 'Pelanggan' }, { label: 'Area / layanan' }, { label: `Status ${ui.periodeLabel(periode)}` },
    ...judulBulan, { label: 'Tunggakan', cls: 'num' }, { label: '', cls: 'act-cell' }
  ], baris, { empty: 'Belum ada pelanggan yang terhubung ke sales ini. Gunakan form di atas untuk menghubungkan.' })}
    </div>
    <div class="card-body" style="padding-top:0">
      <p class="small muted" style="margin:10px 0 0">Kolom bulan (${bulanRiwayat.map(pr => ui.periodeLabel(pr).slice(0, 3)).join(' · ')})
        menunjukkan riwayat pembayaran; sel kosong = tidak ada tagihan pada bulan itu.
        Tunggakan dihitung dari seluruh tagihan berstatus <em>belum</em>/<em>sebagian</em>.</p>
    </div>
  </section>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Pelanggan Sales',
    subtitle: sales.nama,
    body,
    script: `<script src="${base}/assets/js/sales-pelanggan.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/**
 * **Data layanan satu pelanggan milik sales** — dibuka dengan mengklik nama
 * pelanggan pada halaman “Pelanggan Sales”.
 *
 * Permintaan pemilik aplikasi: *“pelanggan datanya bisa diklik dan menampilkan
 * data layanan, contoh pelanggan 1 bisa diklik dan menampilkan data layanan.”*
 *
 * Isi: identitas pelanggan, tiap layanan (paket, tarif, status, jalur
 * OLT/Fider/ODC/ODP + port, PPPoE, serial ONT, jatuh tempo), dan **status
 * pembayaran per bulan** (lunas/belum) 12 bulan terakhir + total tunggakan.
 */
r.get('/penjualan/sales/:id(\\d+)/pelanggan/:pid(\\d+)', auth.guard('penjualan'), (req, res) => {
  const sales = fee.getSales(req.params.id);
  if (!sales) return auth.go(res, '/admin/penjualan/sales', '', 'Sales tidak ditemukan.');
  const p = db.prepare(`SELECT p.*, a.nama AS area_nama, s.nama AS status_nama, sp.nama AS sales_nama
    FROM pelanggan p LEFT JOIN area a ON a.id = p.area_id
    LEFT JOIN status_pelanggan s ON s.id = p.status_id
    LEFT JOIN sales sp ON sp.id = p.sales_id WHERE p.id = ?`).get(Number(req.params.pid) || 0);
  if (!p) return auth.go(res, `/admin/penjualan/sales/${sales.id}/pelanggan`, '', 'Pelanggan tidak ditemukan.');
  if (Number(p.sales_id) !== Number(sales.id)) {
    return auth.go(res, `/admin/penjualan/sales/${sales.id}/pelanggan`, '',
      `Pelanggan ${p.nama} bukan milik sales ${sales.nama}. Hubungkan dulu dari halaman Pelanggan Sales.`);
  }
  const base = res.locals.base;
  const layanan = db.prepare(`SELECT l.*, pk.nama AS paket_nama, pk.kecepatan_down, pk.kecepatan_up,
      ar.nama AS area_nama, o.kode AS odp_kode, c.kode AS odc_kode
    FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id LEFT JOIN area ar ON ar.id = l.area_id
    LEFT JOIN odp o ON o.id = l.odp_id LEFT JOIN odc c ON c.id = l.odc_id
    WHERE l.pelanggan_id = ? ORDER BY l.id`).all(p.id);

  /* Riwayat 12 bulan terakhir (termasuk bulan berjalan). */
  const bulan = [];
  const kini = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(kini.getFullYear(), kini.getMonth() - i, 1);
    bulan.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  const tagihan = db.prepare(`SELECT t.*, l.kode AS kode_layanan FROM tagihan t
    LEFT JOIN layanan l ON l.id = t.layanan_id
    WHERE t.pelanggan_id = ? AND t.periode >= ? ORDER BY t.periode DESC, t.id DESC`)
    .all(p.id, bulan[0]);
  const petaBulan = new Map();
  for (const t of tagihan) {
    const rec = petaBulan.get(t.periode) || { total: 0, dibayar: 0, status: 'tanpa', jumlah: 0, daftar: [] };
    rec.total += Number(t.total || 0);
    rec.dibayar += Number(t.dibayar || 0);
    rec.jumlah += 1;
    if (['belum', 'sebagian'].includes(String(t.status))) rec.status = 'belum';
    else if (t.status === 'lunas' && rec.status !== 'belum') rec.status = 'lunas';
    rec.daftar.push(t);
    petaBulan.set(t.periode, rec);
  }
  const tunggakan = tagihan.filter(t => ['belum', 'sebagian'].includes(String(t.status)))
    .reduce((n, t) => n + Math.max(0, Number(t.total || 0) - Number(t.dibayar || 0)), 0);
  const totalLunas = tagihan.filter(t => t.status === 'lunas').length;

  /* Jalur jaringan per layanan (OLT → Fider → ODC → ODP + port). */
  const port = require('../lib/port');
  const jalur = new Map();
  for (const l of layanan) {
    try { jalur.set(l.id, port.jalurLayanan(l.id)); } catch (e) { jalur.set(l.id, null); }
  }

  const selLayanan = layanan.map(l => {
    const j = jalur.get(l.id) || {};
    const barisJalur = [
      j.olt ? `OLT <strong>${ui.esc(j.olt.nama)}</strong>${j.olt.port_onu ? ` · port ONU <span class="mono">${ui.esc(j.olt.port_onu)}</span>` : ''}` : '',
      j.fider ? `Fider <strong>${ui.esc(j.fider.nama)}</strong>${j.fider.port ? ` · port ${ui.num(j.fider.port)}` : ''}` : '',
      j.odc ? `ODC <strong>${ui.esc(j.odc.kode)}</strong>${j.odc.port ? ` · port ${ui.num(j.odc.port)}` : ''}` : '',
      j.odp ? `ODP <strong>${ui.esc(j.odp.kode)}</strong>${j.odp.port ? ` · port ${ui.num(j.odp.port)}` : ''}` : ''
    ].filter(Boolean);
    const status = ui.statusLayanan(l.status);
    const h = require('../lib/billing').hitungTagihan(l, { periode: ui.periodeSekarang() });
    return { cells: [
      { html: `<a class="mono" href="${base}/admin/layanan/${l.id}">${ui.esc(l.kode)}</a>
        <span class="sub">${ui.esc(l.paket_nama || '-')}${l.kecepatan_down ? ` · ${l.kecepatan_down}/${l.kecepatan_up} Mbps` : ''}</span>` },
      { html: `${ui.rp(l.tarif)}<span class="sub">total tagihan ${ui.rp(h.total)}/bln</span>` },
      { html: status + `<span class="sub">aktif ${ui.tgl(l.tanggal_aktif)}</span>` },
      { html: barisJalur.length ? barisJalur.join('<br>') : '<span class="muted small">jalur belum lengkap</span>' },
      { html: `<span class="mono small">${ui.esc(l.pppoe_user || '-')}</span><span class="sub mono">${ui.esc(l.serial_number || 'tanpa serial')}</span>` },
      { html: `tanggal ${ui.esc(l.jatuh_tempo)}${Number(l.isolir_tanggal) ? `<span class="sub">isolir tgl ${ui.num(l.isolir_tanggal)}</span>` : ''}` }
    ] };
  });

  const judulBulan = bulan.map(pr => ({ label: ui.periodeLabel(pr).slice(0, 3) }));
  const barisBulan = [{
    cells: [
      { html: '<strong>Status pembayaran</strong><span class="sub">lunas / belum lunas</span>' },
      { html: '<span class="muted small">total tagihan bulan itu</span>' },
      { html: '<span class="muted small">jumlah invoice</span>' },
      ...bulan.map(pr => {
        const r = petaBulan.get(pr);
        if (!r) return { html: '<span class="muted small">—</span>' };
        if (r.status === 'belum') return { html: `<span class="badge" style="--b-bg:var(--warn-soft);--b-ink:var(--warn)">Belum</span><span class="sub">${ui.rp(r.dibayar)}/${ui.rp(r.total)}</span>` };
        if (r.status === 'lunas') return { html: `<span class="badge" style="--b-bg:var(--ok-soft);--b-ink:var(--ok)">Lunas</span><span class="sub">${ui.rp(r.total)}</span>` };
        return { html: '<span class="muted small">—</span>' };
      }),
      { html: tunggakan ? `<strong style="color:var(--danger)">${ui.rp(tunggakan)}</strong>` : '<span class="muted small">—</span>', cls: 'num' }
    ]
  }];

  const body = `${tabsPenjualan(res, 'sales')}
  <div class="row between" style="margin-bottom:14px;flex-wrap:wrap;gap:10px">
    <div>
      <h2 style="font-size:19px;margin:0">${ui.icon('plug', 17)} Data Layanan — ${ui.esc(p.nama)}</h2>
      <p class="muted small" style="margin:4px 0 0">Sales: <strong>${ui.esc(sales.nama)}</strong> ·
        Pelanggan <span class="mono">${ui.esc(p.kode)}</span> · ${ui.esc(p.area_nama || 'tanpa area')} ·
        ${ui.esc(p.telepon || 'tanpa telepon')} · ${p.status_nama ? ui.badge(p.status_nama, Number(p.aktif) ? 'green' : 'slate') : ''}</p>
    </div>
    <div class="row" style="gap:6px">
      <a class="btn btn-sm btn-ghost" href="${base}/admin/penjualan/sales/${sales.id}/pelanggan">${ui.icon('chevron-left', 14)} Pelanggan Sales</a>
      <a class="btn btn-sm btn-ghost" href="${base}/admin/pelanggan/${p.id}">${ui.icon('eye', 14)} Detail pelanggan</a>
      <a class="btn btn-sm btn-ghost" href="${base}/admin/tagihan?sales=s${sales.id}&q=${encodeURIComponent(p.kode)}">${ui.icon('file', 14)} Tagihan</a>
    </div>
  </div>

  <div class="grid-4" style="margin-bottom:16px">
    ${ui.statCard('Jumlah layanan', ui.num(layanan.length), { icon: 'plug', color: '#0ea5e9', foot: `${ui.num(layanan.filter(l => l.status === 'aktif').length)} aktif` })}
    ${ui.statCard('Total lunas (12 bln)', ui.num(totalLunas), { icon: 'check', color: '#22c55e', foot: 'invoice lunas' })}
    ${ui.statCard('Tunggakan', ui.rp(tunggakan), { icon: 'warning', color: '#e11d48', foot: 'semua periode' })}
    ${ui.statCard('Invoice lunas', `${ui.num(totalLunas)}/${ui.num(tagihan.length)}`, { icon: 'file', color: '#8b5cf6', foot: `12 bulan · ${ui.rp(tagihan.reduce((n, t) => n + Number(t.total || 0), 0))}` })}
  </div>

  <section class="card" style="margin-bottom:16px"><header class="card-head"><div><h2>Data Layanan Pelanggan</h2>
    <p>Paket, tarif, status, jalur jaringan (OLT/Fider/ODC/ODP + port), dan perangkat</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'No. layanan' }, { label: 'Tarif' }, { label: 'Status' }, { label: 'Jalur jaringan' },
    { label: 'PPPoE / Serial' }, { label: 'Jatuh tempo' }], selLayanan, { empty: 'Pelanggan ini belum punya layanan.' })}
    </div>
  </section>

  <section class="card"><header class="card-head"><div><h2>Status Pembayaran per Bulan</h2>
    <p>12 bulan terakhir — Lunas / Belum lunas sesuai bulan</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Keterangan' }, { label: 'Total' }, { label: 'Invoice' },
    ...judulBulan, { label: 'Tunggakan', cls: 'num' }], barisBulan, {})}
    </div>
    <div class="card-body" style="padding-top:0">
      <p class="small muted" style="margin:10px 0 0">Bila satu pelanggan punya beberapa layanan, status bulan itu
        dihitung gabungan: <strong>ada satu tagihan belum lunas = Belum</strong>. Tanda “—” berarti tidak ada tagihan pada bulan itu.</p>
    </div>
  </section>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Data Layanan Pelanggan',
    subtitle: `${p.nama} · ${sales.nama}`,
    body
  }));
});

/**
 * Hubungkan / lepas pelanggan terhadap sales ini (`pelanggan.sales_id`).
 * Body: `aksi=hubungkan` + `pelanggan_ids` (bisa banyak) | `aksi=lepas` + `pelanggan_id`.
 */
r.post('/penjualan/sales/:id(\\d+)/pelanggan', auth.guard('penjualan'), (req, res) => {
  const sales = fee.getSales(req.params.id);
  if (!sales) return auth.go(res, '/admin/penjualan/sales', '', 'Sales tidak ditemukan.');
  const b = req.body || {};
  if (String(b.aksi) === 'lepas') {
    const id = util.toInt(b.pelanggan_id);
    const p = db.prepare('SELECT * FROM pelanggan WHERE id = ? AND sales_id = ?').get(id, sales.id);
    if (!p) return auth.go(res, `/admin/penjualan/sales/${sales.id}/pelanggan`, '', 'Pelanggan itu tidak terhubung ke sales ini.');
    db.prepare('UPDATE pelanggan SET sales_id = NULL WHERE id = ?').run(id);
    auth.audit(req, 'lepas pelanggan dari sales', 'pelanggan', id, `${p.nama} ← sales ${sales.nama}`);
    return auth.go(res, `/admin/penjualan/sales/${sales.id}/pelanggan`, `${p.nama} dilepas dari sales ${sales.nama}.`);
  }

  /* `pelanggan_ids` bisa array (checkbox) atau satu string berkoma. */
  let daftar = b.pelanggan_ids == null ? [] : b.pelanggan_ids;
  if (!Array.isArray(daftar)) daftar = String(daftar).split(',');
  const ids = [...new Set(daftar.map(x => util.toInt(x)).filter(n => n > 0))];
  if (!ids.length) {
    return auth.go(res, `/admin/penjualan/sales/${sales.id}/pelanggan`, '', 'Pilih pelanggan yang akan dihubungkan terlebih dahulu.');
  }
  let jumlah = 0;
  const pindah = [];
  for (const id of ids) {
    const p = db.prepare('SELECT id, nama, sales_id FROM pelanggan WHERE id = ?').get(id);
    if (!p) continue;
    if (Number(p.sales_id) && Number(p.sales_id) !== Number(sales.id)) {
      const lama = fee.getSales(p.sales_id);
      pindah.push(`${p.nama} (dari ${lama ? lama.nama : 'sales lain'})`);
    }
    db.prepare('UPDATE pelanggan SET sales_id = ? WHERE id = ?').run(sales.id, id);
    jumlah += 1;
  }
  auth.audit(req, 'hubungkan pelanggan ke sales', 'sales', sales.id,
    `${jumlah} pelanggan → ${sales.nama}${pindah.length ? ' · dipindah: ' + pindah.join(', ') : ''}`);
  const pesan = `${jumlah} pelanggan dihubungkan ke sales ${sales.nama}.`
    + (pindah.length ? ` ${pindah.length} pelanggan dipindahkan dari sales lain (${pindah.slice(0, 3).join(', ')}${pindah.length > 3 ? ', …' : ''}).` : '');
  return auth.go(res, `/admin/penjualan/sales/${sales.id}/pelanggan`, pesan);
});

r.post('/penjualan/sales', auth.guard('penjualan'), (req, res) => {
  const out = fee.simpanSales(req.body);
  if (!out.ok) return auth.go(res, '/admin/penjualan/sales', '', out.message);
  auth.audit(req, req.body.id ? 'ubah sales' : 'tambah sales', 'sales', out.id, req.body.nama);
  auth.go(res, '/admin/penjualan/sales', out.message);
});

r.post('/penjualan/sales/:id(\\d+)/hapus', auth.guard('penjualan'), (req, res) => {
  const out = fee.hapusSales(req.params.id);
  auth.audit(req, 'hapus sales', 'sales', req.params.id, out.message);
  auth.go(res, '/admin/penjualan/sales', out.ok ? out.message : '', out.ok ? '' : out.message);
});

/* ------------------------------------------------------------- penjualan */

r.get('/penjualan', auth.guard('penjualan'), (req, res) => {
  const { periode, tahun, bulan } = periodeDariQuery(req.query);
  const salesFilter = String(req.query.sales || '');
  const qCari = String(req.query.q || '').trim().toLowerCase();
  const cocokCari = (nama) => !qCari || String(nama || '').toLowerCase().indexOf(qCari) >= 0;
  const rows = fee.rekap(periode, { sales: salesFilter || 'semua' }).filter(x => cocokCari(x.nama));
  const total = fee.totalRekap(rows);
  const detail = fee.riwayat(periode, { sales: salesFilter || 'semua' })
    .filter(f => cocokCari(`${f.sales || ''} ${f.pelanggan || ''} ${f.invoice || ''} ${f.layanan_kode || ''}`));
  const semuaPihak = opsiPihak();
  const setelan = fee.setelan();

  const mitra = db.prepare('SELECT id, nama, fee_tipe, fee_nilai FROM mitra WHERE aktif=1 ORDER BY nama').all();
  const salesList = fee.daftarSalesAktif();
  const pelanggan = db.prepare('SELECT id, kode, nama FROM pelanggan ORDER BY nama').all();
  const layanan = db.prepare('SELECT id, kode FROM layanan ORDER BY kode').all();
  const manual = db.prepare(`SELECT pj.*, m.nama AS mitra, s.nama AS sales, p.nama AS pelanggan, l.kode AS kode_layanan
    FROM penjualan pj LEFT JOIN mitra m ON m.id=pj.mitra_id LEFT JOIN sales s ON s.id=pj.sales_id
    LEFT JOIN pelanggan p ON p.id=pj.pelanggan_id LEFT JOIN layanan l ON l.id=pj.layanan_id
    WHERE substr(pj.tanggal,1,7)=? ORDER BY pj.id DESC LIMIT 100`).all(periode);

  if (req.query.export) {
    /* `?export=detail` → daftar invoice & fee (sama dengan tabel “Detail Invoice & Fee”). */
    if (String(req.query.export) === 'detail') {
      const totalFee = detail.reduce((s2, f) => s2 + Number(f.fee_total || 0), 0);
      return util.csv(res, `detail-fee-${periode}${salesFilter ? '-' + namaPihak(salesFilter) : ''}.csv`,
        ['Invoice', 'Sales / Mitra', 'Tipe', 'Pelanggan', 'Layanan', 'Dasar', 'Fee', 'Status bayar tagihan', 'Jatuh tempo', 'Dibayar'],
        [...detail.map(f => [f.invoice || '', f.sales, f.tipe_sales, f.pelanggan || '', f.layanan_kode || '',
          Number(f.dasar || 0), Number(f.fee_total || 0), f.status_tagihan || '', f.jatuh_tempo || '', f.paid_at || '']),
        ['TOTAL', `${detail.length} invoice`, '', '', '', '', totalFee, '', '', '']]);
    }
    return util.csv(res, `penjualan-${periode}${salesFilter ? '-' + namaPihak(salesFilter) : ''}.csv`,
      ['Sales / Mitra', 'Tipe', 'Total Layanan', 'Lunas', 'Belum Lunas', 'Tepat Waktu', 'Telat Bayar', 'Tidak Ada Tagihan',
        'Fee Invoice', 'Fee Manual', 'Total Fee', 'Status Fee', 'Dibayar'],
      [...rows.map(x => [x.nama, x.tipe, x.total_layanan, x.lunas, x.belum_lunas, x.tepat_waktu, x.telat_bayar,
        x.tidak_ada_tagihan, Number(x.fee_invoice || 0), Number(x.fee_manual || 0), Number(x.total_fee || 0),
        x.status_fee === 'dibayar' ? 'sudah dibayar' : 'belum dibayar', Number(x.fee_dibayar || 0)]),
      ['TOTAL', '', total.total_layanan, total.lunas, total.belum_lunas, total.tepat_waktu, total.telat_bayar,
        total.tidak_ada_tagihan, '', '', total.total_fee, '', total.fee_dibayar]]);
  }

  const body = `${tabsPenjualan(res, 'ringkasan')}
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <select class="input" name="bulan">${BULAN.map((n, i) => `<option value="${i + 1}"${bulan === i + 1 ? ' selected' : ''}>${n}</option>`).join('')}</select>
      <select class="input" name="tahun">${[0, 1, 2].map(i => tahun - i).map(y => `<option value="${y}"${y === tahun ? ' selected' : ''}>${y}</option>`).join('')}</select>
      <select class="input" name="sales"><option value="">Semua Sales</option>${semuaPihak.map(s => `<option value="${s.kunci}"${salesFilter === s.kunci ? ' selected' : ''}>${ui.esc(s.label)}</option>`).join('')}</select>
      <input class="input search-inp" name="q" value="${ui.esc(req.query.q || '')}" placeholder="Cari sales / pelanggan / invoice" style="min-width:220px" autocomplete="off">
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Tampil</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="?bulan=${bulan}&tahun=${tahun}${salesFilter ? `&sales=${encodeURIComponent(salesFilter)}` : ''}&export=1"
        title="Export rekap penjualan per sales (mengikuti filter)">${ui.icon('download', 15)} Export Rekap</a>
      <a class="btn btn-ghost" href="?bulan=${bulan}&tahun=${tahun}${salesFilter ? `&sales=${encodeURIComponent(salesFilter)}` : ''}&export=detail"
        title="Export daftar invoice &amp; fee (mengikuti filter)">${ui.icon('download', 15)} Export Detail Fee</a>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/penjualan/sales">${ui.icon('users', 15)} Data Sales</a>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/penjualan/fee">${ui.icon('wallet', 15)} Laporan Fee</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Total layanan ' + BULAN[bulan - 1], ui.num(total.total_layanan), { icon: 'receipt', color: '#0ea5e9', foot: `${ui.num(rows.filter(x => x.total_layanan).length)} sales aktif` })}
    ${ui.statCard('Lunas', ui.num(total.lunas), { icon: 'check', color: '#22c55e', foot: `${ui.num(total.tepat_waktu)} tepat waktu · ${ui.num(total.telat_bayar)} telat` })}
    ${ui.statCard('Belum lunas', ui.num(total.belum_lunas), { icon: 'clock', color: '#ef4444' })}
    ${ui.statCard('Total fee', ui.rp(total.total_fee), { icon: 'wallet', color: '#8b5cf6',
    foot: `${ui.rp(total.fee_dibayar)} sudah dibayar` })}
  </div>
  <section class="card" style="margin-bottom:18px"><header class="card-head"><div><h2>Penjualan per Sales — ${BULAN[bulan - 1]} ${tahun}</h2>
    <p>Angka diambil dari data billing (layanan &amp; tagihan) · klik angka untuk melihat invoice nyata</p></div></header>
    <div class="card-body flush">${tabelRekap(res, rows, { periode, bulan, tahun, tab: 'laporan' })}</div></section>

  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Detail Invoice &amp; Fee</h2><p>${detail.length} invoice pada periode ini</p></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Invoice' }, { label: 'Pelanggan' }, { label: 'Layanan' }, { label: 'Sales' }, { label: 'Total', cls: 'num' },
    { label: 'Status' }, { label: 'Jatuh tempo' }, { label: 'Fee', cls: 'num' }],
    detail.map(f => ({
      cells: [
        { html: `<a class="mono" href="${res.locals.base}/admin/tagihan/${f.tagihan_id}">${ui.esc(f.invoice || '-')}</a>` },
        { html: `${ui.esc(f.pelanggan || '-')}<span class="sub mono">${ui.esc(f.pelanggan_kode || '')}</span>` },
        { html: `<span class="mono">${ui.esc(f.layanan_kode || '-')}</span>` },
        { html: `${ui.esc(f.sales)}<span class="sub">${ui.esc(f.tipe_sales)}</span>` },
        { html: ui.rp(f.dasar), cls: 'num' },
        { html: ui.statusTagihan(f.status_tagihan || 'belum') },
        { html: f.jatuh_tempo ? ui.tgl(f.jatuh_tempo) : '-' },
        { html: ui.rp(f.fee_total), cls: 'num' }
      ]
    })), { empty: 'Belum ada fee yang diterapkan pada periode ini. Buka Laporan Fee → “Terapkan Ulang Yang Fee”.' })}
      </div></section>

    <section class="card"><header class="card-head"><div><h2>Penjualan Manual</h2><p>Komisi pemasangan / penjualan perangkat</p></div></header>
      <div class="card-body">
        <form method="post" action="${res.locals.base}/admin/penjualan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="stack">
            ${ui.fld('Tanggal', ui.input('tanggal', ui.today(), { type: 'date', required: true }))}
            ${ui.fld('Jenis', ui.select('jenis', [['pemasangan', 'Pemasangan baru'], ['perangkat', 'Penjualan perangkat'], ['perpanjangan', 'Perpanjangan'], ['lain-lain', 'Lain-lain']], 'pemasangan'))}
            ${ui.fld('Sales', ui.select('sales_id', salesList.map(s => [s.id, `${s.nama} (${fee.formatFee(s.fee_tipe, s.fee_nilai)})`]), '', { placeholder: 'Tanpa sales' }))}
            ${ui.fld('Mitra / agen', ui.select('mitra_id', mitra.map(m => [m.id, `${m.nama} (${m.fee_tipe === 'persen' ? m.fee_nilai + '%' : ui.rp(m.fee_nilai)})`]), '', { placeholder: 'Tanpa mitra' }))}
            ${ui.fld('Pelanggan', ui.select('pelanggan_id', pelanggan.map(p => [p.id, `${p.kode} — ${p.nama}`]), '', { placeholder: '—' }))}
            ${ui.fld('Layanan', ui.select('layanan_id', layanan.map(l => [l.id, l.kode]), '', { placeholder: '—' }))}
            ${ui.fld('Nilai penjualan (Rp)', ui.input('nilai', '', { type: 'number', min: 0, required: true }))}
            ${ui.fld('Tipe fee', ui.select('fee_tipe', [['persen', 'Persen (%)'], ['nominal', 'Nominal (Rp)']], 'persen'))}
            ${ui.fld('Nilai fee', ui.input('fee_nilai', '', { type: 'number', min: 0, step: '0.01' }), 'Kosongkan = ikut setting sales/mitra')}
            ${ui.fld('Catatan', ui.input('catatan', ''))}
          </div>
          <button class="btn btn-primary btn-block" style="margin-top:14px">${ui.icon('plus', 16)} Simpan penjualan</button>
        </form>
        ${manual.length ? `<h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">Penjualan manual periode ini</h4>
          ${manual.map(m => `<div class="kv"><span class="k">${ui.esc(m.nomor)} · ${ui.esc(m.sales || m.mitra || '-')}</span>
            <span class="v">${ui.rp(m.nilai)} <span class="muted small">fee ${ui.rp(m.fee_total)}</span>
            <form method="post" action="${res.locals.base}/admin/penjualan/${m.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" data-confirm="Hapus penjualan ${ui.esc(m.nomor)}?">${ui.icon('trash', 13)}</button></form></span></div>`).join('')}` : ''}
      </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Penjualan', subtitle: 'Penjualan, sales & fee (integrasi billing)', body }));
});

r.post('/penjualan', auth.guard('penjualan'), (req, res) => {
  const b = req.body;
  const nilai = util.toInt(b.nilai);
  if (!nilai) return auth.go(res, '/admin/penjualan', '', 'Nilai penjualan wajib diisi.');
  const mitra = b.mitra_id ? db.prepare('SELECT * FROM mitra WHERE id=?').get(b.mitra_id) : null;
  const sales = b.sales_id ? fee.getSales(b.sales_id) : null;
  const acuan = sales || mitra;
  const feeTipe = b.fee_tipe || (acuan ? acuan.fee_tipe : 'persen');
  const feeNilai = b.fee_nilai !== '' && b.fee_nilai != null ? util.toNum(b.fee_nilai) : (acuan ? acuan.fee_nilai : 0);
  const feeTotal = fee.hitung(nilai, feeTipe, feeNilai);
  const nomor = `PJL/${new Date().getFullYear()}/${String(db.prepare('SELECT COUNT(*) AS c FROM penjualan').get().c + 1).padStart(6, '0')}`;
  db.prepare(`INSERT INTO penjualan (nomor, tanggal, mitra_id, sales_id, pelanggan_id, layanan_id, jenis, nilai, fee_tipe, fee_nilai, fee_total, status, catatan, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?, 'belum', ?, ?)`).run(nomor, b.tanggal || ui.today(), b.mitra_id || null, b.sales_id || null,
    b.pelanggan_id || null, b.layanan_id || null, b.jenis || 'pemasangan', nilai, feeTipe, feeNilai, feeTotal, b.catatan || '', nowISO());
  auth.audit(req, 'tambah penjualan', 'penjualan', null, `${nomor} ${ui.rp(nilai)}`);
  auth.go(res, '/admin/penjualan', `Penjualan ${nomor} dicatat (fee ${ui.rp(feeTotal)}).`);
});

r.post('/penjualan/:id(\\d+)/status', auth.guard('penjualan'), (req, res) => {
  const p = db.prepare('SELECT * FROM penjualan WHERE id=?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/penjualan', '', 'Penjualan tidak ditemukan.');
  const status = ['belum', 'dibayar', 'batal'].includes(req.body.status) ? req.body.status : 'belum';
  const sudah = db.prepare("SELECT id FROM keuangan WHERE ref_tipe='penjualan' AND ref_id=?").get(p.id);
  if (status === 'dibayar' && !sudah) {
    db.prepare(`INSERT INTO keuangan (tanggal, jenis, kategori, sumber, keterangan, nominal, ref_tipe, ref_id, user_nama, created_at)
      VALUES (?, 'masuk', 'penjualan', 'penjualan', ?, ?, 'penjualan', ?, ?, ?)`).run(
      p.tanggal, `Penjualan ${p.nomor}`, p.nilai, p.id, req.user.nama, nowISO());
    if (p.fee_total > 0) {
      db.prepare(`INSERT INTO keuangan (tanggal, jenis, kategori, sumber, keterangan, nominal, ref_tipe, ref_id, user_nama, created_at)
        VALUES (?, 'keluar', 'fee', 'fee', ?, ?, 'fee', ?, ?, ?)`).run(
        p.tanggal, `Fee sales untuk ${p.nomor}`, p.fee_total, p.id, req.user.nama, nowISO());
    }
  }
  db.prepare('UPDATE penjualan SET status=? WHERE id=?').run(status, p.id);
  auth.audit(req, 'status penjualan', 'penjualan', p.id, `${p.nomor} → ${status}`);
  auth.go(res, '/admin/penjualan', `Status penjualan ${p.nomor} menjadi ${status}.`);
});

r.post('/penjualan/:id(\\d+)/sinkron', auth.guard('penjualan'), (req, res) => {
  db.prepare('UPDATE penjualan SET sinkron=1 WHERE id=?').run(req.params.id);
  auth.go(res, '/admin/penjualan', 'Penjualan ditandai tersinkron.');
});

r.post('/penjualan/:id(\\d+)/hapus', auth.guard('penjualan'), (req, res) => {
  const p = db.prepare('SELECT * FROM penjualan WHERE id=?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/penjualan', '', 'Penjualan tidak ditemukan.');
  db.prepare("DELETE FROM keuangan WHERE ref_tipe IN ('penjualan','fee') AND ref_id=?").run(p.id);
  db.prepare('DELETE FROM penjualan WHERE id=?').run(p.id);
  auth.go(res, '/admin/penjualan', 'Penjualan dihapus.');
});

/* ------------------------------------------------------------ laporan fee */

r.get('/penjualan/fee', auth.guard('penjualan'), (req, res) => {
  const tab = TAB_FEE.some(t => t[0] === req.query.tab) ? req.query.tab : 'laporan';
  const { periode, tahun, bulan } = periodeDariQuery(req.query);
  const salesFilter = String(req.query.sales || '');
  const statusFilter = ['semua', 'lunas', 'belum', 'tepat', 'telat', 'tanpa'].includes(req.query.status) ? req.query.status : 'semua';
  const setelan = fee.setelan();
  const semuaPihak = opsiPihak();
  const base = res.locals.base;

  const tabs = ui.tabs(TAB_FEE.map(([key, label]) => ({
    key, label, href: `${base}/admin/penjualan/fee?tab=${key}&bulan=${bulan}&tahun=${tahun}${salesFilter ? `&sales=${encodeURIComponent(salesFilter)}` : ''}`
  })), tab);

  const filter = `<div class="penjualan-filter" style="margin-bottom:14px">
    <form method="get" class="row" style="gap:10px;align-items:flex-end;flex-wrap:wrap">
      <input type="hidden" name="tab" value="${tab}">
      <label class="fld" style="margin:0"><span class="fld-label">Bulan</span>
        <select class="input" name="bulan">${BULAN.map((n, i) => `<option value="${i + 1}"${bulan === i + 1 ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="fld" style="margin:0"><span class="fld-label">Tahun</span>
        <select class="input" name="tahun">${[0, 1, 2].map(i => tahun - i).map(y => `<option value="${y}"${y === tahun ? ' selected' : ''}>${y}</option>`).join('')}</select></label>
      <label class="fld" style="margin:0"><span class="fld-label">Sales</span>
        <select class="input" name="sales"><option value="">Semua Sales</option>${semuaPihak.map(s => `<option value="${s.kunci}"${salesFilter === s.kunci ? ' selected' : ''}>${ui.esc(s.label)}</option>`).join('')}</select></label>
      <button class="btn btn-teal">Tampil</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="?tab=${tab}&bulan=${bulan}&tahun=${tahun}${salesFilter ? `&sales=${encodeURIComponent(salesFilter)}` : ''}${statusFilter !== 'semua' ? `&status=${statusFilter}` : ''}&export=1"
        title="Export data tab ini ke CSV (mengikuti filter Bulan/Tahun/Sales)">${ui.icon('download', 15)} Export CSV</a>
    </form></div>`;

  const kartuTerapkan = `<section class="card" style="margin-bottom:16px">
    <header class="card-head"><div><h2>Terapkan Fee ke Invoice</h2>
      <p>Hitung fee dari data billing lalu simpan per invoice (aman diulang — invoice yang sudah punya fee diperbarui)</p></div></header>
    <div class="card-body">
      <form method="post" action="${base}/admin/penjualan/fee/terapkan" class="row" style="gap:10px;align-items:flex-end;flex-wrap:wrap">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input type="hidden" name="tab" value="${tab}">
        <label class="fld" style="margin:0;min-width:130px"><span class="fld-label">Bulan</span>
          <select class="input" name="bulan">${BULAN.map((n, i) => `<option value="${i + 1}"${bulan === i + 1 ? ' selected' : ''}>${i + 1} — ${n}</option>`).join('')}</select></label>
        <label class="fld" style="margin:0;min-width:110px"><span class="fld-label">Tahun</span>
          <select class="input" name="tahun">${[0, 1, 2].map(i => tahun - i).map(y => `<option value="${y}"${y === tahun ? ' selected' : ''}>${y}</option>`).join('')}</select></label>
        <label class="fld" style="margin:0;min-width:220px;flex:1"><span class="fld-label">Sales (opsional)</span>
          <select class="input" name="sales"><option value="">Semua Sales</option>${semuaPihak.map(s => `<option value="${s.kunci}">${ui.esc(s.label)}</option>`).join('')}</select></label>
        <button class="btn btn-teal" data-confirm="Terapkan ulang fee untuk periode ini?">${ui.icon('refresh', 15)} Terapkan Ulang Yang Fee</button>
      </form>
      <p class="small muted" style="margin-top:8px">Mode sekarang: dasar <strong>${setelan.dasar === 'tarif' ? 'tarif layanan' : 'nilai invoice'}</strong>,
        ${setelan.hanyaLunas ? 'hanya invoice <strong>lunas</strong>' : 'semua invoice (termasuk belum lunas)'}.
        Ubah di tab <a href="${base}/admin/penjualan/fee?tab=setting">Setting Fee</a>.</p>
    </div></section>`;

  let isi = '';
  let judul = 'Laporan Fee';
  let sub = `Komisi sales periode ${BULAN[bulan - 1]} ${tahun}`;

  if (tab === 'laporan') {
    const rows = fee.rekap(periode, { sales: salesFilter || 'semua' });
    const total = fee.totalRekap(rows);
    const belumBayar = rows.filter(x => x.status_fee !== 'dibayar' && x.total_fee > 0);
    isi = `<div class="grid-4" style="margin-bottom:18px">
      ${ui.statCard('Total layanan', ui.num(total.total_layanan), { icon: 'receipt', color: '#0ea5e9', foot: `${rows.length} baris sales` })}
      ${ui.statCard('Lunas', ui.num(total.lunas), { icon: 'check', color: '#22c55e', foot: `${ui.num(total.tepat_waktu)} tepat waktu` })}
      ${ui.statCard('Belum lunas / tanpa tagihan', ui.num(total.belum_lunas + total.tidak_ada_tagihan), { icon: 'clock', color: '#f59e0b', foot: `${ui.num(total.belum_lunas)} belum lunas · ${ui.num(total.tidak_ada_tagihan)} tanpa tagihan` })}
      ${ui.statCard('Total fee', ui.rp(total.total_fee), { icon: 'wallet', color: '#8b5cf6',
      foot: `${ui.rp(total.fee_dibayar)} sudah dibayar · ${ui.rp(total.total_fee - total.fee_dibayar)} belum` })}
    </div>
    <section class="card"><header class="card-head"><div><h2>Total Fee per Sales</h2>
      <p>Klik angka untuk melihat invoice nyata · tombol “Sudah Dibayar” mencatat pembayaran fee</p></div>
      ${belumBayar.length ? ui.badge(`${belumBayar.length} sales belum dibayar`, 'amber') : ui.badge('semua fee sudah dibayar', 'green')}</header>
      <div class="card-body flush">${tabelRekap(res, rows, { periode, bulan, tahun, tab: 'laporan' })}</div></section>
    <p class="small muted" style="margin-top:10px">Total Fee = fee invoice yang sudah diterapkan (tab Belum Sinkron untuk sisa) + fee penjualan manual.
      Kolom Tepat Waktu &amp; Telat Bayar hanya menghitung invoice yang lunas.</p>`;
  } else if (tab === 'setting') {
    const salesRows = fee.semuaSales();
    const mitra = db.prepare('SELECT * FROM mitra ORDER BY nama').all();
    isi = `<div class="grid-2">
      <section class="card"><header class="card-head"><div><h2>Mode Perhitungan Fee</h2><p>Dipakai saat “Terapkan Ulang Yang Fee”</p></div></header>
        <div class="card-body"><form method="post" action="${base}/admin/penjualan/fee/setting">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid cols-2">
            ${ui.fld('Dasar perhitungan', ui.select('dasar', [['invoice', 'Nilai invoice (total tagihan)'], ['tarif', 'Tarif layanan']], setelan.dasar))}
            ${ui.fld('Invoice yang dihitung', ui.select('hanya_lunas', [['1', 'Hanya invoice lunas'], ['0', 'Semua invoice']], setelan.hanyaLunas ? '1' : '0'))}
            ${ui.fld('Tipe fee default', ui.select('metode_default', [['nominal', 'Nominal manual (Rp)'], ['persen', 'Persen (%)']], setelan.metodeDefault))}
            ${ui.fld('Persen default (%)', ui.input('persen_default', setelan.persenDefault, { type: 'number', min: 0, step: '0.01' }),
      'Dipakai bila sales belum punya setting fee sendiri.')}
          </div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 15)} Simpan setting fee</button></div>
        </form></div></section>
      <section class="card"><header class="card-head"><div><h2>Fee per Sales</h2><p>Bisa persen atau nominal manual</p></div>
        <a class="btn btn-ghost btn-sm" href="${base}/admin/penjualan/sales">${ui.icon('plus', 14)} Data Sales</a></header>
        <div class="card-body"><form method="post" action="${base}/admin/penjualan/fee/sales">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          ${salesRows.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Nama sales</th><th>Tipe fee</th><th>Nilai fee</th></tr></thead>
          <tbody>${salesRows.map(s => `<tr>
            <td>${ui.esc(s.nama)}<span class="sub">${ui.esc(s.kode || '')}</span></td>
            <td><select class="input" name="tipe_${s.id}">
              <option value="nominal"${s.fee_tipe !== 'persen' ? ' selected' : ''}>Nominal (Rp)</option>
              <option value="persen"${s.fee_tipe === 'persen' ? ' selected' : ''}>Persen (%)</option></select></td>
            <td><input class="input" type="number" min="0" step="0.01" name="nilai_${s.id}" value="${s.fee_nilai || 0}" style="max-width:150px"></td>
          </tr>`).join('')}</tbody></table></div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 15)} Simpan fee sales</button></div>`
      : `<div class="empty-card" style="padding:14px"><p class="muted small">Belum ada data sales.</p>
          <a class="btn btn-primary btn-sm" href="${base}/admin/penjualan/sales">${ui.icon('plus', 14)} Input data sales</a></div>`}
        </form>
        <p class="small muted" style="margin-top:8px">Fee mitra diatur di menu <a href="${base}/admin/penjualan/mitra">Mitra &amp; Setting Fee</a>.</p>
        </div></section>
    </div>
    ${mitra.length ? `<section class="card" style="margin-top:16px"><header class="card-head"><div><h2>Fee per Mitra</h2></div></header>
      <div class="card-body flush">${ui.tabel([{ label: 'Mitra' }, { label: 'Telepon' }, { label: 'Tipe fee' }, { label: 'Nilai fee', cls: 'num' }, { label: 'Status' }],
      mitra.map(m => ({
        cells: [ui.esc(m.nama), ui.esc(m.telepon || '-'), m.fee_tipe === 'persen' ? 'Persen' : 'Nominal',
        { html: m.fee_tipe === 'persen' ? m.fee_nilai + '%' : ui.rp(m.fee_nilai), cls: 'num' },
        { html: m.aktif ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') }]
      })), { empty: 'Belum ada mitra.' })}</div></section>` : ''}`;
    judul = 'Setting Fee';
    sub = 'Mode perhitungan & fee tiap sales';
  } else if (tab === 'pelanggan') {
    // Drill-down: satu pihak + satu status (dari klik angka di tabel rekap).
    const pihak = salesFilter || 'semua';
    const sumber = pihak === 'semua'
      ? fee.rekap(periode)
      : [fee.detail(periode, pihak, statusFilter).baris].filter(Boolean);
    const rows = barisDetail(periode, pihak, statusFilter);
    const labelStatus = LABEL_STATUS[statusFilter];
    const namaP = sumber[0] ? sumber[0].nama : 'semua sales';
    const tautanExport = (st) => `${base}/admin/penjualan/fee?tab=pelanggan&bulan=${bulan}&tahun=${tahun}`
      + `${salesFilter ? `&sales=${encodeURIComponent(salesFilter)}` : ''}&status=${st}&export=1`;
    const totalFeeDetail = rows.reduce((n, l) => n + Number(l.fee || 0), 0);
    isi = `<div class="alert info">${ui.icon('info', 17)}
        <span>Menampilkan <strong>${labelStatus}</strong> untuk <strong>${ui.esc(namaP)}</strong>
        · ${ui.num(rows.length)} layanan${totalFeeDetail ? ` · fee ${ui.rp(totalFeeDetail)}` : ''} · klik invoice untuk membuka tagihan aslinya.
        ${salesFilter ? `<a href="${base}/admin/tagihan?periode=${periode}&status=${statusFilter === 'belum' ? 'belum' : (statusFilter === 'lunas' || statusFilter === 'tepat' || statusFilter === 'telat' ? 'lunas' : '')}">Buka di menu Tagihan →</a>` : ''}</span></div>
      <div class="dash-bar" style="margin-bottom:12px">
        <span class="small muted">Export data yang sedang tampil (${ui.num(rows.length)} baris, status <strong>${labelStatus}</strong>)${salesFilter ? ` · ${ui.esc(namaP)}` : ''}:</span>
        <div class="row" style="gap:6px;flex-wrap:wrap">
          <a class="btn btn-teal btn-sm" href="${tautanExport(statusFilter)}">${ui.icon('download', 15)} Export ${labelStatus}</a>
          <a class="btn btn-ghost btn-sm" href="${tautanExport('semua')}">${ui.icon('download', 14)} Export semua status</a>
          ${[['lunas', 'lunas'], ['belum', 'belum lunas'], ['tepat', 'tepat waktu'], ['telat', 'telat bayar']]
      .filter(([st]) => st !== statusFilter)
      .map(([st, lbl]) => `<a class="btn btn-ghost btn-sm" href="${tautanExport(st)}" title="Export hanya data ${lbl}">${ui.icon('download', 13)} Export ${lbl}</a>`).join('')}
        </div>
      </div>
      <section class="card"><header class="card-head"><div><h2>Data Pelanggan / Layanan</h2>
      <p>Periode ${BULAN[bulan - 1]} ${tahun} — sumber angka Laporan Fee</p></div>
        <a class="btn btn-xs btn-ghost" href="${tautanExport(statusFilter)}">${ui.icon('download', 13)} CSV</a></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'No. Layanan' }, { label: 'Pelanggan' }, { label: 'Sales' }, { label: 'Status layanan' },
      { label: 'Invoice' }, { label: 'Total', cls: 'num' }, { label: 'Status tagihan' }, { label: 'Ketepatan' }, { label: 'Fee', cls: 'num' }],
      rows.map(l => ({
        cells: [
          { html: `<a class="mono" href="${base}/admin/layanan/${l.layanan_id}">${ui.esc(l.layanan_kode)}</a>` },
          { html: `${ui.esc(l.pelanggan)}<span class="sub mono">${ui.esc(l.pelanggan_kode)}</span>` },
          { html: ui.esc(l.sales) },
          { html: ui.badge(l.status_layanan || '-', l.status_layanan === 'aktif' ? 'green' : l.status_layanan === 'isolir' ? 'amber' : 'slate') },
          {
            html: l.tagihan_id
              ? `<a class="mono small" href="${base}/admin/tagihan/${l.tagihan_id}">${ui.esc(l.tagihan_nomor || '#' + l.tagihan_id)}</a>`
              : '<span class="muted small">belum ada</span>'
          },
          { html: ui.rp(l.total), cls: 'num' },
          { html: l.status_tagihan === 'tanpa' ? ui.badge('tanpa tagihan', 'slate') : ui.statusTagihan(l.status_tagihan) },
          { html: l.tepat_waktu === null ? '-' : (l.tepat_waktu ? ui.badge('tepat waktu', 'green') : ui.badge('telat bayar', 'amber')) },
          { html: l.fee ? ui.rp(l.fee) : '<span class="muted small">—</span>', cls: 'num' }
        ]
      })), { empty: 'Tidak ada layanan pada filter ini.' })}
      </div></section>`;
    judul = 'Data Pelanggan / Layanan';
    if (sumber[0]) sub = `${sumber[0].nama} · ${labelStatus} · ${BULAN[bulan - 1]} ${tahun}`;
  } else if (tab === 'sinkron') {
    const belum = fee.belumSinkron(periode);
    isi = `<div class="alert info">${ui.icon('info', 17)} Invoice lunas yang belum punya baris fee.
      Klik “Terapkan Ulang Yang Fee” di atas untuk menghitungnya (aman diulang).</div>
      <section class="card"><header class="card-head"><div><h2>Belum Sinkron Fee</h2><p>${belum.length} invoice</p></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Invoice' }, { label: 'Pelanggan' }, { label: 'Layanan' }, { label: 'Sales' }, { label: 'Total', cls: 'num' }, { label: 'Dibayar' }],
      belum.map(b => ({
        cells: [
          { html: `<a class="mono" href="${base}/admin/tagihan/${b.id}">${ui.esc(b.nomor)}</a>` },
          { html: ui.esc(b.pelanggan) }, { html: `<span class="mono">${ui.esc(b.layanan_kode)}</span>` },
          { html: ui.esc(b.sales) }, { html: ui.rp(b.total), cls: 'num' },
          { html: b.paid_at ? ui.waktu(b.paid_at) : b.jatuh_tempo ? ui.tgl(b.jatuh_tempo) : '-' }
        ]
      })), { empty: 'Semua invoice lunas sudah punya fee.' })}
      </div></section>`;
    judul = 'Belum Sinkron';
  } else if (tab === 'statistik') {
    const bulanan = fee.statistikTahunan(tahun);
    const perBulan = BULAN.map((nama, i) => {
      const row = bulanan.find(x => Number(x.bulan) === i + 1) || { transaksi: 0, fee: 0, dasar: 0 };
      return { nama, ...row };
    });
    const maxFee = Math.max(1, ...perBulan.map(b => Number(b.fee) || 0));
    const tahunan = db.prepare(`SELECT substr(periode,1,4) AS tahun, COUNT(*) AS transaksi,
        COALESCE(SUM(fee_total),0) AS fee, COALESCE(SUM(dasar),0) AS dasar
      FROM fee_sales GROUP BY substr(periode,1,4) ORDER BY tahun DESC`).all();
    isi = `<div class="grid-2">
      <section class="card"><header class="card-head"><div><h2>Statistik Bulanan ${tahun}</h2></div></header><div class="card-body">
        <div class="bars teal">${perBulan.map(b => `<div class="bar"><b>${Math.round((Number(b.fee) || 0) / 1000)}k</b>
          <i style="height:${Math.max(2, Math.round((Number(b.fee) || 0) / maxFee * 100))}%"></i><span>${b.nama.slice(0, 3)}</span></div>`).join('')}</div>
        <div class="table-wrap" style="margin-top:12px"><table class="table"><thead><tr><th>Bulan</th><th class="num">Invoice</th><th class="num">Dasar</th><th class="num">Fee</th></tr></thead>
        <tbody>${perBulan.map(b => `<tr><td>${b.nama}</td><td class="num">${ui.num(b.transaksi)}</td>
          <td class="num">${ui.rp(b.dasar)}</td><td class="num">${ui.rp(b.fee)}</td></tr>`).join('')}</tbody></table></div>
      </div></section>
      <section class="card"><header class="card-head"><div><h2>Statistik Tahunan</h2><p>Akumulasi fee invoice per tahun</p></div></header>
        <div class="card-body flush">${ui.tabel([{ label: 'Tahun' }, { label: 'Invoice', cls: 'num' }, { label: 'Dasar', cls: 'num' }, { label: 'Total fee', cls: 'num' }],
      tahunan.map(t => ({
        cells: [ui.esc(t.tahun), { html: ui.num(t.transaksi), cls: 'num' },
        { html: ui.rp(t.dasar), cls: 'num' }, { html: ui.rp(t.fee), cls: 'num' }]
      })), { empty: 'Belum ada fee yang diterapkan.' })}</div></section>
    </div>`;
    judul = 'Statistik Bulanan / Tahunan';
  } else if (tab === 'riwayat') {
    const rows = fee.riwayat(periode, { sales: salesFilter || 'semua' });
    const totalFee = rows.reduce((s, x) => s + Number(x.fee_total || 0), 0);
    isi = `<section class="card"><header class="card-head"><div><h2>Riwayat Fee ${BULAN[bulan - 1]} ${tahun}</h2>
      <p>${rows.length} baris · total ${ui.rp(totalFee)}</p></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Invoice' }, { label: 'Sales' }, { label: 'Pelanggan' }, { label: 'Layanan' }, { label: 'Dasar', cls: 'num' },
      { label: 'Tipe fee' }, { label: 'Fee', cls: 'num' }, { label: 'Status bayar' }, { label: 'Diterapkan' }],
      rows.map(f => ({
        cells: [
          { html: f.tagihan_id ? `<a class="mono" href="${base}/admin/tagihan/${f.tagihan_id}">${ui.esc(f.invoice || f.tagihan_id)}</a>` : '-' },
          { html: `${ui.esc(f.sales)}<span class="sub">${ui.esc(f.tipe_sales)}</span>` },
          { html: ui.esc(f.pelanggan || '-') }, { html: `<span class="mono">${ui.esc(f.layanan_kode || '-')}</span>` },
          { html: ui.rp(f.dasar), cls: 'num' },
          { html: f.fee_tipe === 'persen' ? `${f.fee_nilai}%` : ui.rp(f.fee_nilai) },
          { html: `<strong>${ui.rp(f.fee_total)}</strong>`, cls: 'num' },
          { html: ui.badge(f.status_bayar || 'belum', f.status_bayar === 'lunas' ? 'green' : 'amber') },
          { html: f.created_at ? ui.waktu(f.created_at) : '-' }
        ]
      })), { empty: 'Belum ada fee diterapkan pada periode ini.' })}
      </div></section>`;
    judul = 'Riwayat Fee';
  } else {
    // tab pembayaran — eksekusi "sudah dibayar / belum"
    const rows = fee.rekap(periode, { sales: salesFilter || 'semua' });
    const total = fee.totalRekap(rows);
    const belum = rows.filter(x => x.status_fee !== 'dibayar' && x.total_fee > 0);
    isi = `<div class="grid-4" style="margin-bottom:18px">
      ${ui.statCard('Total fee periode', ui.rp(total.total_fee), { icon: 'wallet', color: '#8b5cf6' })}
      ${ui.statCard('Sudah dibayar', ui.rp(total.fee_dibayar), { icon: 'check', color: '#22c55e', foot: `${rows.filter(x => x.status_fee === 'dibayar').length} sales` })}
      ${ui.statCard('Belum dibayar', ui.rp(total.total_fee - total.fee_dibayar), { icon: 'clock', color: '#ef4444', foot: `${belum.length} sales menunggu` })}
      ${ui.statCard('Kas keluar fee', ui.num(db.prepare("SELECT COUNT(*) AS c FROM keuangan WHERE kategori='fee' AND substr(tanggal,1,7)=?").get(periode).c), { icon: 'refresh', color: '#0ea5e9', foot: 'transaksi tercatat' })}
    </div>
    <section class="card"><header class="card-head"><div><h2>Eksekusi Pembayaran Fee — ${BULAN[bulan - 1]} ${tahun}</h2>
      <p>Klik “Sudah Dibayar” pada sales yang fee-nya sudah dibayarkan; kas keluar dicatat otomatis</p></div></header>
      <div class="card-body flush">${tabelRekap(res, rows, { periode, bulan, tahun, tab: 'pembayaran' })}</div></section>
    <section class="card" style="margin-top:16px"><header class="card-head"><div><h2>Pembayaran Fee Tercatat</h2>
      <p>Riwayat eksekusi pembayaran fee</p></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Tanggal' }, { label: 'Sales / Mitra' }, { label: 'Nominal', cls: 'num' }, { label: 'Oleh' }, { label: 'Catatan' }, { label: '', cls: 'act-cell' }],
      db.prepare('SELECT * FROM fee_pembayaran WHERE periode = ? ORDER BY tanggal DESC, id DESC').all(periode).map(p => ({
        cells: [
          { html: ui.tgl(p.tanggal) },
          { html: `${ui.esc(p.nama)}<span class="sub">${p.sales_id ? 'Sales' : 'Mitra'}</span>` },
          { html: ui.rp(p.nominal), cls: 'num' },
          { html: ui.esc(p.user_nama || '-') },
          { html: ui.esc(p.catatan || '-') },
          {
            html: `<form method="post" action="${base}/admin/penjualan/fee/batal-bayar" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <input type="hidden" name="periode" value="${periode}"><input type="hidden" name="pihak" value="${ui.esc(p.pihak_key)}">
              <input type="hidden" name="tab" value="pembayaran">
              <button class="act" title="Batalkan" data-confirm="Batalkan pembayaran fee ini?">${ui.icon('refresh', 15)}</button></form>`, cls: 'act-cell'
          }
        ]
      })), { empty: 'Belum ada pembayaran fee pada periode ini.' })}
      </div></section>`;
    judul = 'Pembayaran Fee';
    sub = `Eksekusi sudah dibayar / belum · ${BULAN[bulan - 1]} ${tahun}`;
  }

  /* Export CSV untuk SEMUA tab (mengikuti filter bulan/tahun/sales/status). */
  if (req.query.export === '1') {
    return kirimExport(res, { tab, periode, bulan, tahun, salesFilter, statusFilter });
  }

  const body = `${tabsPenjualan(res, 'fee')}${tabs}${filter}${tab === 'setting' || tab === 'pembayaran' ? '' : kartuTerapkan}${isi || ''}`;
  res.send(ui.layoutAdmin(res, { title: judul, subtitle: sub, body }));
});

r.post('/penjualan/fee/terapkan', auth.guard('penjualan'), (req, res) => {
  const periode = fee.periodeDari(req.body.bulan, req.body.tahun);
  const out = fee.terapkan(periode, { sales: req.body.sales || '', actor: req.user.nama });
  auth.audit(req, 'terapkan fee invoice', 'fee_sales', null, `${periode}: ${out.dibuat} baru, ${out.diperbarui} diperbarui, ${out.dilewati} dilewati`);
  const pesan = `Fee ${periode} diterapkan: ${out.dibuat} baris baru, ${out.diperbarui} diperbarui, ${out.dilewati} dilewati`
    + ` (total ${ui.rp(out.total_fee)}).`;
  const { bulan } = fee.pecahPeriode(periode);
  const tahun = periode.slice(0, 4);
  auth.go(res, `/admin/penjualan/fee?tab=${req.body.tab || 'laporan'}&bulan=${bulan}&tahun=${tahun}`, pesan);
});

/** Eksekusi: tandai fee satu sales/mitra SUDAH dibayar. */
r.post('/penjualan/fee/bayar', auth.guard('penjualan'), (req, res) => {
  const periode = /^\d{4}-\d{2}$/.test(String(req.body.periode || '')) ? req.body.periode : fee.periodeDari();
  const out = fee.bayarFee(periode, req.body.pihak, {
    nominal: req.body.nominal, user: req.user.nama, catatan: req.body.catatan, tanggal: req.body.tanggal
  });
  const { bulan } = fee.pecahPeriode(periode);
  const tab = req.body.tab || 'laporan';
  const kembali = `/admin/penjualan/fee?tab=${tab}&bulan=${bulan}&tahun=${periode.slice(0, 4)}`;
  if (!out.ok) return auth.go(res, kembali, '', out.message);
  auth.audit(req, 'bayar fee sales', 'fee_pembayaran', null, `${periode} ${out.pihak} ${out.nominal}`);
  auth.go(res, kembali, out.message);
});

/** Eksekusi: kembalikan status fee ke BELUM dibayar. */
r.post('/penjualan/fee/batal-bayar', auth.guard('penjualan'), (req, res) => {
  const periode = /^\d{4}-\d{2}$/.test(String(req.body.periode || '')) ? req.body.periode : fee.periodeDari();
  const out = fee.batalBayarFee(periode, req.body.pihak, { user: req.user.nama });
  const { bulan } = fee.pecahPeriode(periode);
  const kembali = `/admin/penjualan/fee?tab=${req.body.tab || 'laporan'}&bulan=${bulan}&tahun=${periode.slice(0, 4)}`;
  auth.audit(req, 'batalkan bayar fee', 'fee_pembayaran', null, `${periode} ${req.body.pihak}`);
  auth.go(res, kembali, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/penjualan/fee/setting', auth.guard('penjualan'), (req, res) => {
  fee.simpanSetelan(req.body);
  auth.audit(req, 'ubah setting fee', 'settings', null, JSON.stringify(fee.setelan()));
  auth.go(res, '/admin/penjualan/fee?tab=setting', 'Setting fee disimpan.');
});

r.post('/penjualan/fee/sales', auth.guard('penjualan'), (req, res) => {
  const salesRows = db.prepare('SELECT id FROM sales').all();
  const stmt = db.prepare('UPDATE sales SET fee_tipe=?, fee_nilai=? WHERE id=?');
  const tx = db.transaction(() => {
    for (const s of salesRows) {
      const tipe = req.body[`tipe_${s.id}`];
      const nilai = req.body[`nilai_${s.id}`];
      if (tipe == null && nilai == null) continue;
      stmt.run(tipe === 'persen' ? 'persen' : 'nominal', Math.max(0, Number(nilai) || 0), s.id);
    }
  });
  tx();
  auth.audit(req, 'ubah fee sales', 'sales', null, 'fee_tipe/fee_nilai');
  auth.go(res, '/admin/penjualan/fee?tab=setting', 'Fee per sales disimpan.');
});

/* ---------------------------------------------------------------- mitra */

r.get('/penjualan/mitra', auth.guard('penjualan'), (req, res) => {
  const rows = db.prepare(`SELECT m.*, (SELECT COUNT(*) FROM pelanggan p WHERE p.mitra_id=m.id) AS pelanggan,
      (SELECT COALESCE(SUM(fee_total),0) FROM fee_sales f WHERE f.mitra_id=m.id) AS fee_invoice,
      (SELECT COALESCE(SUM(fee_total),0) FROM penjualan p WHERE p.mitra_id=m.id) AS fee_manual
    FROM mitra m ORDER BY m.nama`).all();
  const edit = req.query.edit ? db.prepare('SELECT * FROM mitra WHERE id=?').get(req.query.edit) : null;
  const v = (k, d = '') => (edit && edit[k] != null ? edit[k] : d);
  const body = `${tabsPenjualan(res, 'mitra')}
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Mitra & Reseller</h2><p>Setting fee default per mitra</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Kode' }, { label: 'Nama' }, { label: 'Telepon' }, { label: 'Fee' }, { label: 'Pelanggan', cls: 'num' },
    { label: 'Fee invoice', cls: 'num' }, { label: 'Fee manual', cls: 'num' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
    rows.map(m => ({
      cells: [
        { html: `<span class="mono">${ui.esc(m.kode || '-')}</span>` }, { html: ui.esc(m.nama) }, { html: ui.esc(m.telepon || '-') },
        { html: m.fee_tipe === 'persen' ? m.fee_nilai + '%' : ui.rp(m.fee_nilai) },
        { html: ui.num(m.pelanggan), cls: 'num' },
        { html: ui.rp(m.fee_invoice), cls: 'num' }, { html: ui.rp(m.fee_manual), cls: 'num' },
        { html: m.aktif ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') },
        {
          html: `<div class="acts"><a class="act" href="?edit=${m.id}" title="Edit">${ui.icon('edit', 15)}</a>
            <form method="post" action="${res.locals.base}/admin/penjualan/mitra/${m.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="act danger" data-confirm="Hapus mitra ${ui.esc(m.nama)}?">${ui.icon('trash', 15)}</button></form></div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada mitra.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>${edit ? 'Edit Mitra' : 'Mitra Baru'}</h2></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/penjualan/mitra">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">${edit ? `<input type="hidden" name="id" value="${edit.id}">` : ''}
        <div class="stack">
          ${ui.fld('Kode', ui.input('kode', v('kode'), { placeholder: 'opsional' }))}
          ${ui.fld('Nama mitra', ui.input('nama', v('nama'), { required: true }))}
          ${ui.fld('Telepon', ui.input('telepon', v('telepon')))}
          ${ui.fld('Alamat', ui.input('alamat', v('alamat')))}
          ${ui.fld('Tipe fee', ui.select('fee_tipe', [['nominal', 'Nominal (Rp)'], ['persen', 'Persen (%)']], v('fee_tipe', 'nominal')))}
          ${ui.fld('Nilai fee', ui.input('fee_nilai', v('fee_nilai', 0), { type: 'number', min: 0, step: '0.01' }))}
          ${ui.checkbox('aktif', edit ? !!edit.aktif : true, 'Mitra aktif')}
        </div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 15)} Simpan</button>
          ${edit ? `<a class="btn btn-ghost" href="${res.locals.base}/admin/penjualan/mitra">Batal</a>` : ''}</div>
      </form></div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Mitra & Setting Fee', subtitle: 'Reseller dan komisi', body }));
});

r.post('/penjualan/mitra', auth.guard('penjualan'), (req, res) => {
  const b = req.body;
  if (!String(b.nama || '').trim()) return auth.go(res, '/admin/penjualan/mitra', '', 'Nama mitra wajib diisi.');
  // Tolak mitra ganda: nama, kode, atau No HP yang sama dengan mitra lain.
  const dupMitra = require('../lib/duplikat').periksa('mitra',
    { nama: b.nama, kode: b.kode, telepon: b.telepon }, { id: util.toInt(b.id) || 0 });
  if (dupMitra) return auth.go(res, '/admin/penjualan/mitra', '', dupMitra.pesan, dupMitra.href);
  if (b.id) db.prepare('UPDATE mitra SET kode=?, nama=?, telepon=?, alamat=?, fee_tipe=?, fee_nilai=?, aktif=? WHERE id=?')
    .run(b.kode || '', b.nama, b.telepon || '', b.alamat || '', b.fee_tipe || 'persen', util.toNum(b.fee_nilai), b.aktif ? 1 : 0, b.id);
  else db.prepare('INSERT INTO mitra (kode, nama, telepon, alamat, fee_tipe, fee_nilai, aktif) VALUES (?,?,?,?,?,?,?)')
    .run(b.kode || '', b.nama, b.telepon || '', b.alamat || '', b.fee_tipe || 'persen', util.toNum(b.fee_nilai), b.aktif ? 1 : 0);
  auth.go(res, '/admin/penjualan/mitra', 'Mitra disimpan.');
});

r.post('/penjualan/mitra/:id(\\d+)/hapus', auth.guard('penjualan'), (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS c FROM pelanggan WHERE mitra_id=?').get(req.params.id).c
    + db.prepare('SELECT COUNT(*) AS c FROM penjualan WHERE mitra_id=?').get(req.params.id).c;
  if (n) return auth.go(res, '/admin/penjualan/mitra', '', `Mitra masih dipakai ${n} data (pelanggan/penjualan). Nonaktifkan saja.`);
  db.prepare('DELETE FROM mitra WHERE id=?').run(req.params.id);
  auth.go(res, '/admin/penjualan/mitra', 'Mitra dihapus.');
});

module.exports = r;

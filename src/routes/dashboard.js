'use strict';

const express = require('express');
const { db, getSetting, hashPassword, verifyPassword } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const { periodeSekarang, today } = require('../ui');

const r = express.Router();

function kpi() {
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const startMonth = thisMonth + '-01';
  const one = (sql, ...p) => { const row = db.prepare(sql).get(...p); return row ? (row.v || 0) : 0; };
  const pelanggan = one('SELECT COUNT(*) AS v FROM pelanggan WHERE aktif = 1');
  const layananAktif = one("SELECT COUNT(*) AS v FROM layanan WHERE status = 'aktif'");
  const isolir = one("SELECT COUNT(*) AS v FROM layanan WHERE status = 'isolir'");
  const pendapatan = one("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE jenis='masuk' AND tanggal >= ?", startMonth);
  const pengeluaran = one("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE jenis='keluar' AND tanggal >= ?", startMonth);
  const piutang = one("SELECT COALESCE(SUM(total - dibayar),0) AS v FROM tagihan WHERE status IN ('belum','sebagian')");
  const terlambat = one("SELECT COUNT(*) AS v FROM tagihan WHERE status IN ('belum','sebagian') AND jatuh_tempo < ?", today());
  const tiketBuka = one("SELECT COUNT(*) AS v FROM tiket WHERE status IN ('baru','diproses','ditugaskan')");
  const tagihanBulanIni = one('SELECT COALESCE(SUM(total),0) AS v FROM tagihan WHERE periode = ?', thisMonth);
  const terbayarBulanIni = one('SELECT COALESCE(SUM(dibayar),0) AS v FROM tagihan WHERE periode = ?', thisMonth);
  const tiketBulanIni = one('SELECT COUNT(*) AS v FROM tiket WHERE created_at >= ?', startMonth);
  return { pelanggan, layananAktif, isolir, pendapatan, pengeluaran, piutang, terlambat, tiketBuka, tagihanBulanIni, terbayarBulanIni, tiketBulanIni, thisMonth };
}

/**
 * Ringkasan **dua dashboard tiket yang terpisah** untuk dashboard pelanggan:
 *   • `pasang` = tiket kategori `pemasangan` (dashboard Pelanggan → Tiket Pasang Baru)
 *   • `gangguan` = semua tiket kategori lain (dashboard Gangguan & Tiket)
 * Angka dihitung dari data nyata; tidak ada tiket yang dihitung di dua tempat.
 */
function ringkasTiket() {
  return require('../lib/dash-stat').ringkasTiket();
}

function chartBulan(months = 6) {
  const out = [];
  const now = new Date();
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const masuk = db.prepare("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE jenis='masuk' AND substr(tanggal,1,7)=?").get(key).v;
    const keluar = db.prepare("SELECT COALESCE(SUM(nominal),0) AS v FROM keuangan WHERE jenis='keluar' AND substr(tanggal,1,7)=?").get(key).v;
    out.push({ key, label: ui.BULAN_SINGKAT[d.getMonth()], masuk, keluar });
  }
  return out;
}

/* ------------------------------------------------------------ dashboard */

/** Angka kartu KPI + komposisi status, dihitung dari data nyata. */
/**
 * Ringkasan angka dashboard.
 *
 * Sejak dashboard real-time, angkanya diambil dari **`lib/dash-stat`** — satu
 * sumber yang sama dengan yang dikirim lewat WebSocket, sehingga angka di layar
 * tidak pernah berbeda dengan angka yang di-push (dan tanggalnya memakai zona
 * aplikasi, bukan jam UTC server).
 */
function ringkasanDashboard() {
  return require('../lib/dash-stat').ringkasan();
}

/** Pelanggan baru per bulan pada satu tahun (untuk grafik batang). */
function pelangganPerBulan(tahun) {
  const rows = db.prepare(`SELECT substr(tanggal_daftar,6,2) AS bln, COUNT(*) AS n
    FROM pelanggan WHERE substr(tanggal_daftar,1,4) = ? GROUP BY bln`).all(String(tahun));
  const peta = Object.fromEntries(rows.map(r => [String(r.bln), r.n]));
  return Array.from({ length: 12 }, (_, i) => {
    const key = String(i + 1).padStart(2, '0');
    return { bulan: i + 1, label: ui.BULAN_SINGKAT[i], jumlah: peta[key] || 0 };
  });
}

/** Daftar tahun yang punya data pelanggan (untuk pemilih tahun). */
function daftarTahun() {
  const rows = db.prepare("SELECT DISTINCT substr(tanggal_daftar,1,4) AS th FROM pelanggan WHERE TRIM(COALESCE(tanggal_daftar,'')) <> '' ORDER BY th DESC").all();
  const tahun = rows.map(r => r.th).filter(t => /^\d{4}$/.test(String(t)));
  const ini = String(new Date().getFullYear());
  if (!tahun.includes(ini)) tahun.unshift(ini);
  return tahun;
}

r.get('/', (req, res) => {
  const k = ringkasanDashboard();
  const base = res.locals.base;
  const can = res.locals.can || (() => false);
  const adminUser = db.prepare("SELECT * FROM users WHERE role='admin' ORDER BY id LIMIT 1").get();
  const masihPasswordAwal = adminUser ? verifyPassword('admin123', adminUser.pass_hash) : false;

  /* ---------------------------------------------------- grafik tahunan */
  const tahunOpts = daftarTahun();
  const tahun = /^\d{4}$/.test(String(req.query.tahun || '')) ? String(req.query.tahun) : String(new Date().getFullYear());
  const perBulan = pelangganPerBulan(tahun);
  const maxBulan = Math.max(1, ...perBulan.map(b => b.jumlah));
  const totalTahun = perBulan.reduce((s, b) => s + b.jumlah, 0);
  const perBulanLalu = pelangganPerBulan(String(Number(tahun) - 1));

  /* ------------------------------------------------- donut status layanan */
  const statusRows = db.prepare('SELECT status, COUNT(*) AS n FROM layanan GROUP BY status').all();
  const nStatus = Object.fromEntries(statusRows.map(x => [x.status, x.n]));
  const segmen = [
    { key: 'aktif', label: 'Aktif', warna: '#2563eb', jumlah: nStatus.aktif || 0 },
    { key: 'isolir', label: 'Isolir', warna: '#f59e0b', jumlah: nStatus.isolir || 0 },
    { key: 'menunggu', label: 'Menunggu', warna: '#ef4444', jumlah: nStatus.pending || 0 },
    { key: 'nonaktif', label: 'Non Aktif', warna: '#8b5cf6', jumlah: (nStatus.nonaktif || 0) + (nStatus.berhenti || 0) }
  ];
  const totalSegmen = segmen.reduce((s, x) => s + x.jumlah, 0);
  const R = 62; const C = 2 * Math.PI * R;
  let offset = 0;
  const cincin = segmen.map(x => {
    const porsi = totalSegmen ? x.jumlah / totalSegmen : 0;
    const dash = porsi * C;
    const el = `<circle class="donut-seg" data-seg="${x.key}" cx="80" cy="80" r="${R}" fill="none" stroke="${x.warna}"
      stroke-width="22" stroke-dasharray="${dash.toFixed(2)} ${(C - dash).toFixed(2)}"
      stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 80 80)"></circle>`;
    offset += dash;
    return el;
  }).join('');

  /* ------------------------------------------------------ kesehatan layanan */
  const layananNonAktif = k.layanan - k.layananAktif;
  const kesehatan = [
    { label: 'Aktif Billing', nilai: k.layananAktif, warna: 'ok', live: 'kes.aktif', href: `${base}/admin/layanan?status=aktif`, boleh: can('layanan.lihat') },
    { label: 'Layanan Non Aktif Billing', nilai: layananNonAktif, warna: 'bad', live: 'kes.nonaktif', href: `${base}/admin/isolir`, boleh: can('billing.isolir') },
    { label: 'Pelanggan Baru Bulan Lalu', nilai: k.baruBulanLalu, warna: 'muted', live: 'kes.baruBulanLalu', href: `${base}/admin/pelanggan?daftar=${k.prevMonth}`, boleh: can('customer.lihat') },
    // Status layanan dari sisi pembayaran periode berjalan (angka = jumlah LAYANAN).
    { label: 'Lunas Bulan Ini', nilai: k.lunasBulanIni, warna: 'ok', live: 'bayar.lunas', href: `${base}/admin/layanan?lunas=${k.thisMonth}`, boleh: can('layanan.lihat') },
    { label: 'Belum Lunas Bulan Ini', nilai: k.belumLunasBulanIni, warna: 'bad', live: 'bayar.belum', href: `${base}/admin/layanan?lunas=${k.thisMonth}&tagihan=belum`, boleh: can('layanan.lihat') }
  ];

  /* ----------------------------------------------------- pelanggan terbaru */
  const terbaru = db.prepare(`SELECT id, nama, telepon, tanggal_daftar, created_at, kode FROM pelanggan
    ORDER BY COALESCE(created_at, tanggal_daftar || 'T00:00:00') DESC, id DESC LIMIT 6`).all();
  const waktuBaru = (p) => {
    const iso = p.created_at || (p.tanggal_daftar ? `${p.tanggal_daftar}T00:00:00.000Z` : '');
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return ui.tgl(p.tanggal_daftar);
    return `${ui.tgl(d.toISOString().slice(0, 10))} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  /* ------------------------------------------------------------- tab modul */
  const TAB = [
    { label: 'Pelanggan', href: '/admin', perm: 'dashboard', aktif: true },
    { label: 'Keuangan', href: '/admin/keuangan', perm: 'keuangan' },
    { label: 'Gangguan', href: '/admin/tiket', perm: 'tiket' },
    { label: 'Billing', href: '/admin/tagihan', perm: 'billing' },
    { label: 'Mikrotik', href: '/admin/mikrotik', perm: 'jaringan' },
    { label: 'OLT', href: '/admin/olt', perm: 'jaringan' },
    { label: 'Operasional', href: '/admin/cepat', perm: 'dashboard' }
  ].filter(t => can(t.perm));

  /* Kartu KPI: seluruh angka dapat diklik menuju data aslinya.
     `live` = kunci angka pada snapshot `lib/dash-stat` → diperbarui otomatis
     lewat WebSocket tanpa refresh. */
  const kpi = [
    {
      label: 'Total Pelanggan', nilai: ui.num(k.pelanggan), href: `${base}/admin/pelanggan`, live: 'kpi.pelanggan',
      sub: 'Klik untuk lihat data pelanggan', warna: '#2563eb', boleh: can('customer.lihat')
    },
    {
      label: 'Total Layanan', nilai: ui.num(k.layanan), href: `${base}/admin/layanan`, live: 'kpi.layanan',
      sub: 'Klik untuk lihat semua layanan', warna: '#0ea5e9', boleh: can('layanan.lihat')
    },
    {
      label: 'Pelanggan Baru Bulan Ini', nilai: ui.num(k.baruBulanIni), href: `${base}/admin/pelanggan?daftar=${k.thisMonth}`,
      live: 'kpi.baruBulanIni',
      sub: 'Klik untuk lihat pelanggan baru', warna: '#14b8a6', boleh: can('customer.lihat')
    },
    {
      label: 'Layanan Isolir', nilai: ui.num(k.isolir), href: `${base}/admin/isolir`, live: 'kpi.isolir',
      sub: 'Klik untuk buka data isolir', warna: '#ef4444', boleh: can('billing.isolir')
    },
    {
      label: 'Total Layanan Lunas', nilai: ui.num(k.lunasBulanIni), live: 'kpi.lunasBulanIni',
      href: `${base}/admin/layanan?lunas=${k.thisMonth}`,
      sub: `lunas bulan ini (${ui.periodeLabel(k.thisMonth)}) — klik untuk lihat semua`,
      warna: '#22c55e', boleh: can('layanan.lihat')
    }
  ];

  const kartuKpi = kpi.map(x => {
    const isi = `<span class="kpi-label">${ui.esc(x.label)}</span>
      <strong class="kpi-value"${x.live ? ` data-live="${x.live}"` : ''}>${x.nilai}</strong>
      <span class="kpi-sub">${ui.esc(x.sub)}</span>`;
    return x.boleh
      ? `<a class="stat-card kpi-card kpi-link" href="${x.href}" style="--kpi:${x.warna}">${isi}</a>`
      : `<div class="stat-card kpi-card" style="--kpi:${x.warna}">${isi}</div>`;
  }).join('');

  /* Dua dashboard tiket dipisah jelas di dashboard pelanggan. */
  const tiket = ringkasTiket();
  const panelTiket = `<section class="card tiket-panel" data-panel="pasang-baru">
      <header class="card-head"><div><h2>${ui.icon('tools', 16)} Dashboard Tiket Pasang Baru</h2>
        <p>Pemasangan pelanggan baru — bagian dari menu Pelanggan</p></div>
        ${tiket.pasang.buka ? ui.badge(`${ui.num(tiket.pasang.buka)} terbuka`, 'amber') : ui.badge('tidak ada tunggakan', 'green')}</header>
      <div class="card-body">
        <div class="tk-grid">
          <div class="tk-cell"><span class="tk-n" data-live="tiket.pasang.baru">${ui.num(tiket.pasang.baru)}</span><span class="tk-l">Baru</span></div>
          <div class="tk-cell"><span class="tk-n" data-live="tiket.pasang.proses">${ui.num(tiket.pasang.proses)}</span><span class="tk-l">Dikerjakan</span></div>
          <div class="tk-cell"><span class="tk-n tk-warn" data-live="tiket.pasang.kendala">${ui.num(tiket.pasang.kendala)}</span><span class="tk-l">Kendala</span></div>
          <div class="tk-cell"><span class="tk-n tk-ok" data-live="tiket.pasang.selesai">${ui.num(tiket.pasang.selesaiBulanIni)}</span><span class="tk-l">Terpasang bulan ini</span></div>
          <div class="tk-cell"><span class="tk-n tk-danger" data-live="tiket.pasang.lewatSla">${ui.num(tiket.pasang.lewatSla)}</span><span class="tk-l">Lewat SLA</span></div>
        </div>
        <div class="row" style="gap:6px;margin-top:12px;flex-wrap:wrap">
          <a class="btn btn-sm btn-primary" href="${base}/admin/tiket/pasang-baru">Monitoring Pasang Baru</a>
          <a class="btn btn-sm btn-ghost" href="${base}/admin/pelanggan/baru">Tambah Pelanggan</a>
        </div>
      </div>
    </section>
    <section class="card tiket-panel" data-panel="gangguan">
      <header class="card-head"><div><h2>${ui.icon('ticket', 16)} Dashboard Tiket Gangguan</h2>
        <p>Keluhan & gangguan pelanggan — menu Gangguan &amp; Tiket</p></div>
        ${tiket.gangguan.buka ? ui.badge(`${ui.num(tiket.gangguan.buka)} terbuka`, 'red') : ui.badge('tidak ada gangguan', 'green')}</header>
      <div class="card-body">
        <div class="tk-grid">
          <div class="tk-cell"><span class="tk-n" data-live="tiket.gangguan.baru">${ui.num(tiket.gangguan.baru)}</span><span class="tk-l">Baru</span></div>
          <div class="tk-cell"><span class="tk-n" data-live="tiket.gangguan.proses">${ui.num(tiket.gangguan.proses)}</span><span class="tk-l">Dikerjakan</span></div>
          <div class="tk-cell"><span class="tk-n tk-warn" data-live="tiket.gangguan.kendala">${ui.num(tiket.gangguan.kendala)}</span><span class="tk-l">Kendala</span></div>
          <div class="tk-cell"><span class="tk-n" data-live="tiket.gangguan.web">${ui.num(tiket.gangguan.web)}</span><span class="tk-l">Lapor dari web</span></div>
          <div class="tk-cell"><span class="tk-n tk-danger" data-live="tiket.gangguan.lewatSla">${ui.num(tiket.gangguan.lewatSla)}</span><span class="tk-l">Lewat SLA</span></div>
        </div>
        <div class="row" style="gap:6px;margin-top:12px;flex-wrap:wrap">
          <a class="btn btn-sm btn-danger" href="${base}/admin/tiket">Daftar Tiket Gangguan</a>
          <a class="btn btn-sm btn-ghost" href="${base}/admin/tiket?sumber=web">Laporan Web</a>
        </div>
      </div>
    </section>`;

  const body = `
  ${masihPasswordAwal ? `<div class="alert">${ui.icon('warning', 17)} <span>Akun admin masih memakai password awal <span class="mono">admin123</span>. Segera ganti di
    <a href="${base}/admin/profil">Profil → Ganti Password</a> agar panel tidak bisa diakses orang lain.</span></div>` : ''}

  <div class="dash-bar">
    <nav class="dash-tabs" aria-label="Modul">
      ${TAB.map(t => `<a class="dash-tab${t.aktif ? ' active' : ''}" href="${base}${t.href}">${ui.esc(t.label)}</a>`).join('')}
    </nav>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      <!-- Indikator real-time: titik berdenyut + status + jam pembaruan terakhir.
           Atribut data-ws-path memberi tahu klien ke mana harus menyambung;
           tanpa JavaScript indikator hanya menampilkan status awal. -->
      <span class="rt-live" data-rt-hub data-ws-path="${base}/ws" data-rt-status="menyambung"
        role="status" aria-live="polite" title="Angka diperbarui otomatis lewat WebSocket">
        <i class="rt-dot" aria-hidden="true"></i>
        <span class="rt-live-teks" data-rt-label>Menghubungkan…</span>
        <span class="rt-live-jam" data-rt-jam hidden></span>
      </span>
      ${ui.tombolSinkron(res, 'dashboard', { kembali: '/admin' })}
      <a class="btn btn-ghost btn-sm" href="${base}/admin/billing/scan">${ui.icon('qr', 15)} Scan Kartu</a>
    </div>
  </div>

  <div class="grid-5 dash-kpi">${kartuKpi}</div>

  <div class="dash-grid">
    <section class="card dash-chart">
      <header class="card-head">
        <div><h2>Pelanggan Baru Tahunan</h2><p>${ui.num(totalTahun)} pelanggan baru sepanjang ${ui.esc(tahun)}</p></div>
        <form method="get" class="row" style="gap:6px">
          <select class="input" name="tahun" style="min-height:32px;width:auto;padding:4px 8px">
            ${tahunOpts.map(t => `<option value="${t}"${String(t) === tahun ? ' selected' : ''}>${t}</option>`).join('')}
          </select>
          <button class="btn btn-sm btn-teal" type="submit">Terapkan</button>
        </form>
      </header>
      <div class="card-body">
        <div class="dchart" role="img" aria-label="Grafik pelanggan baru per bulan ${ui.esc(tahun)}">
          <div class="dchart-grid"><i></i><i></i><i></i><i></i></div>
          ${perBulan.map((b, i) => `<div class="dchart-col" title="${b.label} ${tahun}: ${ui.num(b.jumlah)} pelanggan (${tahun - 1}: ${ui.num(perBulanLalu[i].jumlah)})">
            <span class="dchart-val">${b.jumlah || ''}</span>
            <span class="dchart-bar" style="height:${Math.max(2, Math.round((b.jumlah / maxBulan) * 100))}%"></span>
            <span class="dchart-lbl">${b.label}</span>
          </div>`).join('')}
        </div>
        <div class="row small muted" style="margin-top:10px;justify-content:space-between">
          <span>Batang biru = pelanggan baru bulan tersebut.</span>
          <a class="num-link" href="${base}/admin/pelanggan?daftar=${tahun}-01">Lihat data ${ui.esc(tahun)}</a>
        </div>
      </div>
    </section>

    <section class="card dash-donut">
      <header class="card-head"><div><h2>Komposisi Status Layanan</h2>
        <p><span data-live="layanan.semua">${ui.num(totalSegmen)}</span> layanan terdaftar</p></div></header>
      <div class="card-body">
        <div class="donut-wrap">
          <svg class="donut" viewBox="0 0 160 160" role="img" aria-label="Komposisi status layanan">
            <circle cx="80" cy="80" r="${R}" fill="none" stroke="var(--surface-3)" stroke-width="22"></circle>
            ${cincin}
          </svg>
          <div class="donut-center"><strong data-live="layanan.semua">${ui.num(totalSegmen)}</strong><span>layanan</span></div>
        </div>
        <div class="donut-legend">
          ${segmen.map(x => {
            const pct = totalSegmen ? (x.jumlah / totalSegmen) * 100 : 0;
            return `<div class="dl-row" data-donut="${x.key}"><i style="background:${x.warna}"></i>
              <span class="dl-name">${ui.esc(x.label)}</span>
              <strong data-live-pct="${x.key}">${pct.toFixed(1)}%</strong>
              <span class="muted small" data-live="layanan.${x.key}">${ui.num(x.jumlah)}</span></div>`;
          }).join('')}
        </div>
        <div class="pay-status">
          <h4 class="small muted" style="text-transform:uppercase;margin:14px 0 6px">Status Pembayaran ${ui.periodeLabel(k.thisMonth)}</h4>
          <a class="pay-row" href="${base}/admin/layanan?lunas=${k.thisMonth}">
            <i style="background:#22c55e"></i><span>Lunas</span>
            <strong data-live="bayar.lunas">${ui.num(k.lunasBulanIni)}</strong><span class="muted small">layanan</span></a>
          <a class="pay-row" href="${base}/admin/layanan?lunas=${k.thisMonth}&tagihan=belum">
            <i style="background:#ef4444"></i><span>Belum lunas</span>
            <strong data-live="bayar.belum">${ui.num(k.belumLunasBulanIni)}</strong><span class="muted small">layanan</span></a>
        </div>
        ${can('customer.lihat')
          ? `<a class="btn btn-sm btn-ghost btn-block" href="${base}/admin/pelanggan" style="margin-top:12px">Buka Data Pelanggan</a>`
          : ''}
      </div>
    </section>
  </div>

  <div class="dash-tiket" style="margin-bottom:20px">${panelTiket}</div>

  <div class="dash-grid dash-bottom">
    <section class="card">
      <header class="card-head"><div><h2>Kesehatan Layanan</h2><p>Kondisi billing & pendaftaran</p></div></header>
      <div class="card-body">
        <div class="kesehatan">
          ${kesehatan.map(x => `<div class="kes-row">
            <span class="kes-label">${ui.esc(x.label)}</span>
            ${x.boleh
              ? `<a class="kes-val ${x.warna}" href="${x.href}" data-live="${x.live}">${ui.num(x.nilai)}</a>`
              : `<strong class="kes-val ${x.warna}" data-live="${x.live}">${ui.num(x.nilai)}</strong>`}
          </div>`).join('')}
        </div>
        ${can('layanan.lihat') ? `<a class="btn btn-sm btn-ghost" style="margin-top:14px" href="${base}/admin/layanan">Buka daftar layanan</a>` : ''}
      </div>
    </section>

    <section class="card">
      <header class="card-head"><div><h2>Pelanggan Terbaru</h2><p>6 pendaftar terakhir</p></div>
        ${can('customer.lihat') ? `<a class="btn btn-sm btn-ghost" href="${base}/admin/pelanggan">Semua pelanggan</a>` : ''}</header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Nama' }, { label: 'No. HP' }, { label: 'Dibuat' }],
    terbaru.map(p => ({
      cells: [
        { html: `<a href="${base}/admin/pelanggan/${p.id}"><strong>${ui.esc(p.nama)}</strong></a><span class="sub mono">${ui.esc(p.kode || '')}</span>` },
        { html: `<span class="mono small">${ui.esc(p.telepon || '-')}</span>` },
        { html: `<span class="small">${ui.esc(waktuBaru(p))}</span>` }
      ]
    })), { empty: 'Belum ada pelanggan.' })}
      </div>
    </section>
  </div>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Dashboard', subtitle: 'Ringkasan pelanggan, layanan & billing', body,
    script: `<script src="${base}/assets/js/sinkron.js?v=${res.locals.assetVersion}"></script>
<script src="${base}/assets/js/rt.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/**
 * **Cadangan tanpa WebSocket** — snapshot angka dashboard yang sama
 * (`lib/dash-stat.snapshot()`), dipakai klien untuk polling bila koneksi
 * WebSocket diblokir jaringan/proxy. Izin: `dashboard.lihat`.
 *
 * Bentuknya sama persis dengan isi pesan `stat` lewat socket
 * (`{tipe:'stat', data, jam, ts}`) agar klien memakai satu jalur render.
 */
r.get('/api/dashboard-live', (req, res) => {
  const dashStat = require('../lib/dash-stat');
  let jam = new Date().toISOString();
  try { jam = require('../lib/waktu').teksLengkap(); } catch (e) { /* pakai ISO */ }
  res.set('Cache-Control', 'no-store');
  res.json({ tipe: 'stat', data: dashStat.snapshot(), jam, ts: Date.now() });
});

/* -------------------------------------------------- langkah cepat */

/**
 * Kartu **Pembayaran Cepat** pada halaman Langkah Cepat (seperti aplikasi referensi):
 * daftar invoice belum lunas terbaru + tombol yang membuka modal tandai lunas
 * (metode cash/transfer/payment gateway/virtual account + bukti + keterangan).
 */
function pembayaranCepat(res) {
  const rows = db.prepare(`SELECT t.id, t.nomor, t.periode, t.total, t.dibayar, t.jatuh_tempo, t.status,
      p.id AS pelanggan_id, p.nama AS pelanggan, p.kode AS kode_pelanggan
    FROM tagihan t JOIN pelanggan p ON p.id = t.pelanggan_id
    WHERE t.status IN ('belum','sebagian') ORDER BY t.jatuh_tempo ASC, t.id DESC LIMIT 12`).all();
  const total = rows.reduce((s, t) => s + Math.max(0, t.total - t.dibayar), 0);
  return `<section class="card" id="pembayaran-cepat" style="margin-top:18px">
    <header class="card-head"><div><h2>${ui.icon('wallet', 16)} Pembayaran Cepat Invoice</h2>
      <p>Tandai lunas tanpa membuka detail — pilih metode pembayaran, unggah bukti bila ada.</p></div>
      <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/tagihan?status=belum">Semua tagihan</a></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Invoice' }, { label: 'Pelanggan' }, { label: 'Periode' }, { label: 'Sisa', cls: 'num' },
    { label: 'Jatuh tempo' }, { label: 'Status' }, { label: 'Aksi', cls: 'act-cell' }],
    rows.map(t => ({
      cells: [
        { html: `<a class="mono" href="${res.locals.base}/admin/tagihan/${t.id}">${ui.esc(t.nomor)}</a>` },
        { html: `${ui.esc(t.pelanggan)}<span class="sub mono">${ui.esc(t.kode_pelanggan || '')}</span>` },
        { html: ui.periodeLabel(t.periode) },
        { html: ui.rp(t.total - t.dibayar), cls: 'num' },
        { html: ui.tgl(t.jatuh_tempo) },
        { html: ui.statusTagihan(t.status) },
        {
          html: `<div class="acts"><a class="act" href="${res.locals.base}/admin/tagihan/${t.id}" title="Detail">${ui.icon('eye', 15)}</a>
            ${ui.tombolLunas({ id: t.id, nomor: t.nomor, sisa: t.total - t.dibayar, pelanggan: t.pelanggan })}</div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Tidak ada tagihan yang belum lunas. 🎉' })}
    </div>
    ${rows.length ? `<div class="card-body"><p class="small muted" style="margin:0">${ui.num(rows.length)} invoice belum lunas ·
      total sisa ${ui.rp(total)}. Klik tombol centang untuk mencatat pembayaran.</p></div>` : ''}
  </section>`;
}

r.get('/cepat', (req, res) => {
  const bolehBayar = res.locals.can('billing') || res.locals.can('billing.bayar');
  const langkah = [
    ['Tambah pelanggan', 'Daftarkan pelanggan baru + layanan', '/admin/pelanggan/baru', 'users', '#0ea5e9'],
    ['Generate billing', 'Buat tagihan massal satu periode', '/admin/billing/generate', 'flash', '#f59e0b'],
    ['Catat pembayaran', 'Input pembayaran / rekonsiliasi', '/admin/tagihan?status=belum', 'wallet', '#14b8a6'],
    ['Tiket gangguan', 'Buat tiket dan dispatch teknisi', '/admin/tiket/baru', 'ticket', '#ef4444'],
    ['Tambah perangkat', 'Mikrotik / OLT baru', '/admin/mikrotik/baru', 'router', '#8b5cf6'],
    ['Cek pemakaian', 'Lihat pemakaian pelanggan', '/admin/pemakaian', 'signal', '#0ea5e9'],
    ['Kartu tagihan', 'Cetak & scan kartu layanan', '/admin/billing/kartu', 'qr', '#14b8a6'],
    ['Peta pelanggan', 'Sebaran & jalur ODP', '/admin/peta', 'map', '#8b5cf6'],
    ['Master data', 'Paket, status, metode bayar', '/admin/master', 'database', '#64748b'],
    ['Integrasi', 'WA, Telegram, PG, Moota, QRIS', '/admin/integrasi', 'globe', '#0ea5e9'],
    ['Inventaris', 'Barang, stok, mutasi', '/admin/inventaris', 'box', '#f59e0b'],
    ['Pengaturan situs', 'Identitas & portal publik', '/admin/situs', 'cog', '#64748b']
  ];
  const body = `<div class="dash-bar" style="margin-bottom:16px">
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      ${ui.tombolSinkron(res, 'operasional', { kembali: '/admin/cepat' })}
      <span class="small muted">Menghitung ulang pemakaian port ODP, status promo, dan status router.</span>
    </div>
  </div>
  <div class="grid-4" style="margin-bottom:20px">
    ${langkah.map(([title, sub, href, ico, color]) => `<a class="card" href="${res.locals.base + href}" style="text-decoration:none;color:inherit;margin-bottom:0">
      <div class="card-body"><span class="sc-ico" style="--c:${color};width:38px;height:38px">${ui.icon(ico, 19)}</span>
        <h3 style="font-size:14px;margin-top:10px">${ui.esc(title)}</h3>
        <p class="muted small" style="margin-top:3px">${ui.esc(sub)}</p></div></a>`).join('')}
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Kategori Cepat</h2></div></header><div class="card-body">
      <div class="chips">
        <a class="chip" href="${res.locals.base}/admin/pelanggan">Pelanggan</a>
        <a class="chip" href="${res.locals.base}/admin/tagihan">Tagihan</a>
        <a class="chip" href="${res.locals.base}/admin/layanan">Layanan</a>
        <a class="chip" href="${res.locals.base}/admin/pemakaian">Pemakaian internet</a>
        <a class="chip" href="${res.locals.base}/admin/tiket">Ticketing</a>
        <a class="chip" href="${res.locals.base}/admin/penjualan">Penjualan</a>
        <a class="chip" href="${res.locals.base}/admin/inventaris">Inventaris</a>
        <a class="chip" href="${res.locals.base}/admin/absensi">Absensi</a>
      </div>
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Jalan Pintas Keyboard</h2></div></header><div class="card-body">
      <div class="kv"><span class="k">Pencarian global</span><span class="v"><span class="mono">/</span></span></div>
      <div class="kv"><span class="k">Tutup menu mobile</span><span class="v"><span class="mono">Esc</span></span></div>
      <div class="kv"><span class="k">Cetak invoice</span><span class="v">tombol Cetak di invoice</span></div>
      <div class="kv"><span class="k">Tandai lunas</span><span class="v">tombol centang pada invoice</span></div>
    </div></section>
  </div>
  ${bolehBayar ? `${pembayaranCepat(res)}${ui.modalLunas(res, { judul: 'Pembayaran Cepat Invoice' })}` : ''}`;
  res.send(ui.layoutAdmin(res, {
    title: 'Langkah Cepat', subtitle: 'Aksi yang paling sering dipakai', body,
    script: `<script src="${res.locals.base}/assets/js/sinkron.js?v=${res.locals.assetVersion}"></script>`
      + (bolehBayar ? `<script src="${res.locals.base}/assets/js/lunas.js?v=${res.locals.assetVersion}"></script>` : '')
  }));
});

/* ---------------------------------------------------- pencarian global */

r.get('/cari', (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  let hasil = [];
  if (q) {
    const groups = [
      ['Pelanggan', 'users', 'pelanggan', `SELECT id, nama AS judul, kode AS sub FROM pelanggan WHERE nama LIKE ? OR kode LIKE ? OR telepon LIKE ? LIMIT 8`],
      ['Tagihan', 'receipt', 'tagihan', `SELECT id, nomor AS judul, periode AS sub FROM tagihan WHERE nomor LIKE ? OR nomor LIKE ? OR nomor LIKE ? LIMIT 8`],
      ['Layanan', 'wifi', 'layanan', `SELECT id, kode AS judul, pppoe_user AS sub FROM layanan WHERE kode LIKE ? OR pppoe_user LIKE ? OR pppoe_user LIKE ? LIMIT 8`],
      ['Tiket', 'ticket', 'tiket', `SELECT id, judul, nomor AS sub FROM tiket WHERE judul LIKE ? OR nomor LIKE ? OR nomor LIKE ? LIMIT 8`],
      ['Area', 'layers', 'area', `SELECT id, nama AS judul, kode_area AS sub FROM area WHERE nama LIKE ? OR kode_area LIKE ? OR kode_area LIKE ? LIMIT 8`],
      ['Barang', 'box', 'inventaris', `SELECT id, nama AS judul, kode AS sub FROM inventaris_item WHERE nama LIKE ? OR kode LIKE ? OR serial LIKE ? LIMIT 8`],
      ['Mikrotik', 'router', 'mikrotik', `SELECT id, nama AS judul, host AS sub FROM mikrotik WHERE nama LIKE ? OR host LIKE ? OR host LIKE ? LIMIT 8`]
    ];
    const links = {
      pelanggan: '/admin/pelanggan/', tagihan: '/admin/tagihan/', layanan: '/admin/layanan/',
      tiket: '/admin/tiket/', area: '/admin/area', inventaris: '/admin/inventaris/', mikrotik: '/admin/mikrotik'
    };
    for (const [label, ico, key, sql] of groups) {
      let rows = [];
      try { rows = db.prepare(sql).all(like, like, like); } catch (e) { rows = []; }
      if (rows.length) hasil.push({ label, ico, rows: rows.map(x => ({ ...x, href: links[key] + (key === 'area' ? '' : x.id) })) });
    }
  }
  const body = `<form class="toolbar" method="get">
    <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama, kode, invoice, nomor tiket…" autofocus>
    <button class="btn btn-primary" type="submit">${ui.icon('search', 16)} Cari</button>
  </form>
  ${q ? `<p class="muted small" style="margin-bottom:16px">${hasil.reduce((s, g) => s + g.rows.length, 0)} hasil untuk “${ui.esc(q)}”</p>` : ''}
  ${hasil.length ? hasil.map(g => `<section class="card"><header class="card-head"><div><h2>${ui.icon(g.ico, 16)} ${ui.esc(g.label)}</h2></div></header>
    <div class="card-body flush">${ui.tabel([{ label: 'Nama' }, { label: 'Keterangan' }, { label: '' }],
      g.rows.map(x => ({ cells: [{ html: ui.esc(x.judul) }, { html: `<span class="mono">${ui.esc(x.sub || '-')}</span>` },
        { html: `<a class="btn btn-xs btn-ghost" href="${res.locals.base}${x.href}">Buka</a>`, cls: 'act-cell' }] })))}</div></section>`).join('')
    : `<div class="card empty-card"><div class="empty-ico">${ui.icon('search', 30)}</div><h3>${q ? 'Tidak ada hasil' : 'Pencarian global'}</h3>
       <p>${q ? 'Coba kata kunci lain, mis. nama pelanggan atau nomor invoice.' : 'Cari pelanggan, invoice, tiket, barang, perangkat, dan area sekaligus.'}</p></div>`}`;
  res.send(ui.layoutAdmin(res, { title: 'Pencarian', subtitle: q ? `Hasil untuk “${q}”` : '', body }));
});

/* --------------------------------------------------------------- profil */

r.get('/profil', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  const body = `<div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Profil Saya</h2><p>${ui.esc(u.username)} · ${ui.esc(auth.ROLE_LABEL[u.role] || u.role)}</p></div></header>
      <div class="card-body"><form method="post" action="${res.locals.base}/admin/profil">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid">
          ${ui.fld('Nama lengkap', ui.input('nama', u.nama, { required: true }))}
          ${ui.fld('Jabatan', ui.input('jabatan', u.jabatan))}
          ${ui.fld('Email', ui.input('email', u.email, { type: 'email' }))}
          ${ui.fld('Telepon', ui.input('telepon', u.telepon))}
        </div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan profil</button></div>
      </form></div></section>
    <section class="card"><header class="card-head"><div><h2>Ganti Password</h2><p>Minimal 6 karakter</p></div></header>
      <div class="card-body"><form method="post" action="${res.locals.base}/admin/profil/password">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Password lama', ui.input('lama', '', { type: 'password', required: true, autocomplete: 'current-password' }))}
          ${ui.fld('Password baru', ui.input('baru', '', { type: 'password', required: true, autocomplete: 'new-password' }))}
          ${ui.fld('Ulangi password baru', ui.input('ulang', '', { type: 'password', required: true, autocomplete: 'new-password' }))}
        </div>
        <div class="form-actions"><button class="btn btn-teal">${ui.icon('key', 16)} Ubah password</button></div>
      </form></div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Profil', subtitle: 'Akun & keamanan', body }));
});

r.post('/profil', (req, res) => {
  const { nama, jabatan, email, telepon } = req.body;
  if (!String(nama || '').trim()) return auth.go(res, '/admin/profil', '', 'Nama wajib diisi.');
  db.prepare('UPDATE users SET nama=?, jabatan=?, email=?, telepon=? WHERE id=?').run(nama, jabatan || '', email || '', telepon || '', req.user.id);
  auth.audit(req, 'ubah profil', 'users', req.user.id, 'Memperbarui profil sendiri');
  auth.go(res, '/admin/profil', 'Profil diperbarui.');
});

r.post('/profil/password', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  const { lama, baru, ulang } = req.body;
  if (!verifyPassword(String(lama || ''), u.pass_hash)) return auth.go(res, '/admin/profil', '', 'Password lama salah.');
  if (String(baru || '').length < 6) return auth.go(res, '/admin/profil', '', 'Password baru minimal 6 karakter.');
  if (baru !== ulang) return auth.go(res, '/admin/profil', '', 'Konfirmasi password tidak sama.');
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(hashPassword(baru), req.user.id);
  auth.audit(req, 'ganti password', 'users', req.user.id, 'Password diganti sendiri');
  auth.go(res, '/admin/profil', 'Password berhasil diubah.');
});

/* ---------------------------------------------------- API angka live */

r.get('/api/statistik', (req, res) => {
  if (!auth.can(req.user, 'dashboard')) return res.status(403).json({ ok: false });
  const k = kpi();
  const notif = db.prepare('SELECT COUNT(*) AS c FROM notifikasi WHERE (user_id = ? OR user_id IS NULL) AND dibaca = 0').get(req.user.id).c;
  res.json({ ok: true, data: { pelanggan: k.pelanggan, layanan_aktif: k.layananAktif, piutang: ui.rp(k.piutang), pendapatan: ui.rp(k.pendapatan), tiket_buka: k.tiketBuka, notif } });
});

r.get('/api/health', (req, res) => {
  res.json({ ok: true, app: 'BillingNet', versi: getSetting('app.versi', '1.0.0'), waktu: new Date().toISOString() });
});

module.exports = r;

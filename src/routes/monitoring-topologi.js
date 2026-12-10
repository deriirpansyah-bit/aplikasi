'use strict';

/**
 * **Dua dashboard monitoring terpisah.**
 *
 *   /admin/monitoring-pelanggan   → hanya PELANGGAN/LAYANAN (koneksi ke router,
 *                                    pemberitahuan WA ke pelanggan & grup gangguan)
 *   /admin/monitoring-topologi    → hanya ODP · ODC · FIDER · OLT (+ ROUTER)
 *                                    dengan ambang “lebih dari N”
 *
 * Keduanya membaca hasil pemeriksaan NYATA dari `lib/monitoring-topologi.js`
 * (tidak ada status karangan). Pengaturan bersama ada di
 * `/admin/monitoring-topologi/pengaturan` (ambang, interval, grup & sakelar WA).
 */

const express = require('express');
const { db, getSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const waktu = require('../lib/waktu');
const notif = require('../lib/notif');
const mn = require('../lib/monitoring-topologi');

const r = express.Router();

/* ---------------------------------------------------------------- helpers */

function titik(status) {
  const merah = mn.TIDAK_TERHUBUNG.includes(String(status));
  const kelas = merah ? 'merah' : (String(status) === 'online' ? 'hijau' : 'abu');
  const judul = merah ? 'Tidak terhubung' : (String(status) === 'online' ? 'Terhubung' : 'Belum diperiksa');
  return `<span class="mon-dot ${kelas}" title="${ui.esc(judul)}" aria-label="${ui.esc(judul)}"></span>`;
}

function kartu(label, jumlah, ikon, keterangan, warna) {
  return `<div class="mon-card${jumlah ? ' merah' : ''}">
    <span class="mon-ico" style="--c:${warna}">${ui.icon(ikon, 18)}</span>
    <div class="mon-body">
      <span class="mon-label">${ui.esc(label)}</span>
      <strong class="mon-num" data-mon-count="${ui.esc(label)}">${ui.num(jumlah)}</strong>
      <span class="mon-sub">${keterangan}</span>
    </div>
    <span class="mon-dot ${jumlah ? 'merah' : 'hijau'}" data-mon-dot="${ui.esc(label)}"></span>
  </div>`;
}

function jam(iso) {
  if (!iso) return '-';
  const b = waktu.bagian(iso);
  return `${b.ymd} ${b.jamTeks}`;
}

/** Tab penghubung antar dashboard + pengaturan. */
function tabs(aktif, base) {
  const item = [
    ['pelanggan', '/admin/monitoring-pelanggan', 'Monitoring Pelanggan', 'users'],
    ['topologi', '/admin/monitoring-topologi', 'Monitoring Topologi', 'layers'],
    ['server', '/admin/monitoring-server', 'Monitoring Server', 'traffic'],
    ['pengaturan', '/admin/monitoring-topologi/pengaturan', 'Pengaturan', 'cog']
  ];
  return `<div class="tabs" style="margin-bottom:14px">${item.map(([k, href, label, ikon]) =>
    `<a class="tab${k === aktif ? ' active' : ''}" href="${base}${href}">${ui.icon(ikon, 14)} ${ui.esc(label)}</a>`).join('')}</div>`;
}

/** Blok toolbar bersama (periksa sekarang, auto-refresh, waktu terakhir). */
function toolbarMonitor(res, d, opts = {}) {
  const base = res.locals.base;
  const s = d.setelan;
  return ui.toolbar(`<div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      <form method="post" action="${base}/admin/monitoring-topologi/periksa" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-teal btn-sm">${ui.icon('refresh', 15)} Periksa sekarang</button>
      </form>
      <label class="fb"><span>Auto-refresh</span>
        <select class="input" id="mon-interval" data-autofilter-off>
          <option value="0">Mati</option>
          <option value="10">10 detik</option>
          <option value="30" selected>30 detik</option>
          <option value="60">60 detik</option>
        </select></label>
      <span class="mon-live" id="mon-live">${ui.icon('signal', 13)} <span>memuat…</span></span>
      <span class="spacer"></span>
      <span class="small muted">Pemeriksaan terakhir: <strong id="mon-terakhir">${d.terakhir ? ui.esc(jam(d.terakhir)) : 'belum pernah'}</strong>
        · interval ${ui.num(s.intervalMenit)} menit</span>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/monitoring-topologi/pengaturan">${ui.icon('cog', 14)} Pengaturan</a>
    </div>`) + (opts.tambahan || '');
}

/* ============================================ dashboard PELANGGAN (khusus) */

function halamanPelanggan(res) {
  const d = mn.dashboard();
  const s = d.setelan;
  const base = res.locals.base;
  const st = d.statistik;
  const grupAda = (() => {
    try {
      return db.prepare(`SELECT COUNT(*) c FROM wa_grup WHERE TRIM(id_grup) <> '' AND status = 1
        AND (tujuan = ? OR tujuan = 'semua')`).get(s.grupPelanggan).c;
    } catch (e) { return 0; }
  })();

  const baris = d.merah.pelanggan.map(e => ({
    cells: [
      { html: titik(e.status_koneksi) },
      { html: `<strong>${ui.esc(e.nama || '-')}</strong><span class="sub mono">${ui.esc(e.kode || '')}</span>` },
      { html: `<span class="small">${ui.esc(e.status_koneksi || '-')}</span><span class="sub">${ui.esc(e.keterangan || '')}</span>` },
      { html: `<span class="small">${ui.esc([e.odp_kode, e.odc_kode, e.fider_kode, e.olt_nama].filter(Boolean).join(' → ') || '-')}</span>` },
      { html: `<span class="small">${ui.esc(e.area || '-')}</span>` },
      { html: `<span class="small">${e.offline_sejak ? ui.esc(jam(e.offline_sejak)) : '-'}</span>` },
      { html: `<div class="acts">
          <a class="act" href="${base}/admin/layanan/${e.id}" title="Detail layanan">${ui.icon('eye', 15)}</a>
          <button class="act" type="button" title="Kirim WhatsApp" data-wa-kirim
            data-entitas="layanan" data-id="${e.id}" data-nama="${ui.esc(e.nama || '')}"
            data-nomor="${ui.esc(e.telepon || '')}" data-kembali="/admin/monitoring-pelanggan">${ui.icon('chat', 15)}</button>
        </div>`, cls: 'act-cell' }
    ]
  }));

  const body = `${tabs('pelanggan', base)}
  ${ui.flashHtml(res.locals.flash)}
  ${toolbarMonitor(res, d)}
  ${s.waAktif && (s.waPelanggan || s.waGrupPelanggan) ? '' : `<div class="alert warn">${ui.icon('warning', 17)}
    <span>Pemberitahuan koneksi layanan sedang <strong>nonaktif</strong>. Aktifkan di
      <a href="${base}/admin/monitoring-topologi/pengaturan">Pengaturan Monitoring</a>.</span></div>`}
  ${grupAda ? '' : `<div class="alert warn">${ui.icon('warning', 17)}
    <span><strong>Grup gangguan belum terisi.</strong> Pemberitahuan ke grup tidak akan terkirim sampai
      <a href="${base}/admin/integrasi/whatsapp/template#grup">ID Grup WhatsApp</a> dengan
      <strong>Tujuan = ${ui.esc(s.grupPelanggan)}</strong> diisi.</span></div>`}

  <div class="mon-grid" style="margin-bottom:18px">
    ${kartu('Pelanggan', d.jumlah.pelanggan, 'users', 'layanan aktif tidak terhubung', '#ef4444')}
    ${kartu('Online', st.online, 'check', 'terhubung ke router', '#22c55e')}
    ${kartu('Isolir', st.isolir_dikecualikan, 'power', 'dikecualikan (memang diputus)', '#f59e0b')}
    ${kartu('Router', st.router_total, 'router', `${ui.num(st.router_online)} terhubung`, '#0ea5e9')}
  </div>

  <section class="card"><header class="card-head">
    <div><h2>${ui.icon('users', 16)} Pelanggan / Layanan Tidak Terhubung</h2>
      <p>Layanan berstatus <strong>aktif</strong> yang tidak terhubung ke router — layanan <strong>isolir dikecualikan</strong>.
        Pesan WhatsApp otomatis dikirim <strong>sekali</strong> saat layanan baru terputus (ke pelanggan &amp; grup
        <strong>${ui.esc(s.grupPelanggan)}</strong>), dan sekali lagi saat <strong>kembali terhubung</strong>.</p></div>
    <span class="badge" style="--b-bg:#fee2e2;--b-ink:#b91c1c">${ui.num(d.jumlah.pelanggan)} merah</span></header>
    <div class="card-body flush" id="tabel-pelanggan">
      ${ui.tabel([{ label: '●' }, { label: 'Pelanggan' }, { label: 'Status koneksi' }, { label: 'Jalur' }, { label: 'Area' },
    { label: 'Offline sejak' }, { label: '', cls: 'act-cell' }], baris,
    { empty: `Semua layanan aktif terhubung ke router 🎉 (${ui.num(st.online)} online).` })}
    </div></section>

  <p class="small muted" style="margin-top:14px">
    Simbol <span class="mon-dot merah"></span> = tidak terhubung, <span class="mon-dot hijau"></span> = normal,
    <span class="mon-dot abu"></span> = belum diperiksa. Template pesan otomatis:
    <span class="mono">layanan_offline_pelanggan</span>, <span class="mono">layanan_offline_grup</span>,
    <span class="mono">layanan_online_pelanggan</span>, <span class="mono">layanan_online_grup</span> —
    <a href="${base}/admin/integrasi/whatsapp/template">edit di Template Pesan</a>.</p>
  ${ui.modalKirimWa(res)}`;

  res.send(ui.layoutAdmin(res, {
    title: 'Monitoring Pelanggan',
    subtitle: 'Koneksi layanan pelanggan ke router (real-time)',
    body,
    script: `<script src="${base}/assets/js/monitoring-topologi.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/kirim-wa.js?v=${res.locals.assetVersion}"></script>`
  }));
}

/* ============================================ dashboard TOPOLOGI (khusus) */

function halamanTopologi(res) {
  const d = mn.dashboard();
  const s = d.setelan;
  const base = res.locals.base;
  const st = d.statistik;
  const adaRouter = d.router.length > 0;

  const barisOdp = d.merah.odp.map(e => ({
    cells: [
      { html: titik('offline') },
      { html: `<strong>${ui.esc(e.kode || '-')}</strong><span class="sub">${ui.esc(e.nama || '')}</span>` },
      { html: `<strong>${ui.num(e.jumlah_tidak_terhubung)}</strong> / ${ui.num(e.jumlah_layanan)} <span class="sub">layanan aktif</span>` },
      { html: `<span class="small">${ui.esc(e.odc_kode || '-')}</span>` },
      { html: `<span class="small">${ui.esc(e.area || '-')}</span>` },
      { html: `<span class="small">${ui.esc(e.keterangan || '')}</span>` },
      { html: `<a class="act" href="${base}/admin/odp/${e.id}" title="Detail ODP">${ui.icon('eye', 15)}</a>`, cls: 'act-cell' }
    ]
  }));

  const barisOdc = d.merah.odc.map(e => ({
    cells: [
      { html: titik('offline') },
      { html: `<strong>${ui.esc(e.kode || '-')}</strong><span class="sub">${ui.esc(e.nama || '')}</span>` },
      { html: `<strong>${ui.num(e.jumlah_odp_bermasalah)}</strong> <span class="sub">ODP bermasalah</span>
        <span class="sub mono">${ui.esc((e.daftar_odp || []).join(', '))}</span>` },
      { html: `<span class="small">${ui.esc(e.fider_kode || '-')}</span>` },
      { html: `<span class="small">${ui.esc(e.area || '-')}</span>` },
      { html: `<span class="small">${ui.esc(e.keterangan || '')}</span>` },
      { html: `<a class="act" href="${base}/admin/odc/${e.id}" title="Detail ODC">${ui.icon('eye', 15)}</a>`, cls: 'act-cell' }
    ]
  }));

  const barisFider = d.merah.fider.map(e => ({
    cells: [
      { html: titik('offline') },
      { html: `<strong>${ui.esc(e.kode || e.nama || '-')}</strong><span class="sub">${ui.esc(e.nama || '')}</span>` },
      { html: `<strong>${ui.num(e.jumlah_odc_bermasalah)}</strong> <span class="sub">ODC bermasalah</span>
        <span class="sub mono">${ui.esc((e.daftar_odc || []).join(', '))}</span>` },
      { html: `<span class="small">${ui.esc(e.olt_nama || '-')}</span>` },
      { html: `<span class="small">${ui.esc(e.area || '-')}</span>` },
      { html: `<span class="small">${ui.esc(e.keterangan || '')}</span>` },
      { html: `<a class="act" href="${base}/admin/fider/${e.id}" title="Detail fider">${ui.icon('eye', 15)}</a>`, cls: 'act-cell' }
    ]
  }));

  const barisOlt = d.merah.olt.map(e => ({
    cells: [
      { html: titik('offline') },
      { html: `<strong>${ui.esc(e.nama || '-')}</strong><span class="sub">${ui.esc(String(e.tipe_olt || '').toUpperCase())} · ${ui.num(e.jumlah_pon || 0)} PON</span>` },
      { html: `<strong>${ui.num(e.jumlah_fider_bermasalah)}</strong> <span class="sub">FIDER bermasalah</span>
        <span class="sub mono">${ui.esc((e.daftar_fider || []).join(', '))}</span>` },
      { html: `<span class="mono small">${ui.esc(e.host || '-')}</span>` },
      { html: `<span class="small">${ui.esc(e.keterangan || '')}</span>` },
      { html: `<a class="act" href="${base}/admin/olt/${e.id}" title="Detail OLT">${ui.icon('eye', 15)}</a>`, cls: 'act-cell' }
    ]
  }));

  const barisRouter = d.router.map(e => ({
    cells: [
      { html: titik(e.status) },
      { html: `<strong>${ui.esc(e.nama)}</strong><span class="sub">${ui.esc(e.mode || 'api')}${e.aktif ? '' : ' · nonaktif'}</span>` },
      { html: `<span class="mono small">${ui.esc(e.host)}:${ui.esc(e.port)}</span>` },
      { html: `<span class="small">${ui.esc(e.status || '-')}</span>` },
      { html: `<span class="small">${ui.esc(String(e.pesan || '-').slice(0, 90))}</span>` },
      { html: `<span class="small">${e.checked_at ? ui.esc(jam(e.checked_at)) : '-'}</span>` },
      { html: `<a class="act" href="${base}/admin/mikrotik/${e.id}" title="Detail router">${ui.icon('eye', 15)}</a>`, cls: 'act-cell' }
    ]
  }));

  const body = `${tabs('topologi', base)}
  ${ui.flashHtml(res.locals.flash)}
  ${toolbarMonitor(res, d)}
  ${adaRouter ? '' : `<div class="alert warn">${ui.icon('warning', 17)}
    <span><strong>Belum ada router terdaftar.</strong> Tambahkan di <a href="${base}/admin/mikrotik">Jaringan → Mikrotik</a>
      lalu tautkan ke layanan agar status topologi bisa dihitung.</span></div>`}

  <div class="mon-grid" style="margin-bottom:18px">
    ${kartu('ODP', d.jumlah.odp, 'box', `ambang &gt; ${s.ambangOdp} layanan`, '#f97316')}
    ${kartu('ODC', d.jumlah.odc, 'layers', `ambang &gt; ${s.ambangOdc} ODP`, '#eab308')}
    ${kartu('FIDER', d.jumlah.fider, 'signal', `ambang &gt; ${s.ambangFider} ODC`, '#0ea5e9')}
    ${kartu('OLT', d.jumlah.olt, 'router', `ambang &gt; ${s.ambangOlt} FIDER`, '#8b5cf6')}
    ${kartu('Router', d.jumlah.router, 'traffic', `${ui.num(st.router_online)}/${ui.num(st.router_total)} terhubung`, '#22c55e')}
  </div>

  <div class="grid-2" style="align-items:start;margin-bottom:16px">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('box', 16)} ODP Bermasalah</h2>
      <p>Lebih dari <strong>${ui.num(s.ambangOdp)}</strong> layanan pada ODP tidak terhubung</p></div>
      <span class="badge" style="--b-bg:#ffedd5;--b-ink:#9a3412">${ui.num(d.jumlah.odp)}</span></header>
      <div class="card-body flush">${ui.tabel([{ label: '●' }, { label: 'ODP' }, { label: 'Offline' }, { label: 'ODC' },
    { label: 'Area' }, { label: 'Keterangan' }, { label: '', cls: 'act-cell' }], barisOdp,
    { empty: 'Tidak ada ODP yang melewati ambang.' })}</div></section>

    <section class="card"><header class="card-head"><div><h2>${ui.icon('layers', 16)} ODC Bermasalah</h2>
      <p>Lebih dari <strong>${ui.num(s.ambangOdc)}</strong> ODP berbeda dengan layanan terputus</p></div>
      <span class="badge" style="--b-bg:#fef9c3;--b-ink:#854d0e">${ui.num(d.jumlah.odc)}</span></header>
      <div class="card-body flush">${ui.tabel([{ label: '●' }, { label: 'ODC' }, { label: 'ODP' }, { label: 'Fider' },
    { label: 'Area' }, { label: 'Keterangan' }, { label: '', cls: 'act-cell' }], barisOdc,
    { empty: 'Tidak ada ODC yang melewati ambang.' })}</div></section>
  </div>

  <div class="grid-2" style="align-items:start;margin-bottom:16px">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('signal', 16)} FIDER Bermasalah</h2>
      <p>Lebih dari <strong>${ui.num(s.ambangFider)}</strong> ODC berbeda dengan layanan terputus</p></div>
      <span class="badge" style="--b-bg:#e0f2fe;--b-ink:#075985">${ui.num(d.jumlah.fider)}</span></header>
      <div class="card-body flush">${ui.tabel([{ label: '●' }, { label: 'Fider' }, { label: 'ODC' }, { label: 'OLT' },
    { label: 'Area' }, { label: 'Keterangan' }, { label: '', cls: 'act-cell' }], barisFider,
    { empty: 'Tidak ada FIDER yang melewati ambang.' })}</div></section>

    <section class="card"><header class="card-head"><div><h2>${ui.icon('router', 16)} OLT Bermasalah</h2>
      <p>Lebih dari <strong>${ui.num(s.ambangOlt)}</strong> FIDER berbeda dengan layanan terputus</p></div>
      <span class="badge" style="--b-bg:#ede9fe;--b-ink:#5b21b6">${ui.num(d.jumlah.olt)}</span></header>
      <div class="card-body flush">${ui.tabel([{ label: '●' }, { label: 'OLT' }, { label: 'FIDER' }, { label: 'Host' },
    { label: 'Keterangan' }, { label: '', cls: 'act-cell' }], barisOlt,
    { empty: 'Tidak ada OLT yang melewati ambang.' })}</div></section>
  </div>

  <section class="card"><header class="card-head"><div><h2>${ui.icon('traffic', 16)} Status Router</h2>
      <p>Pemeriksaan router dilakukan di dashboard ini — pemberitahuan WA ke grup
        <strong>${ui.esc(s.grup)}</strong> diatur di <a href="${base}/admin/monitoring-server">Monitoring Server</a>.</p></div>
    <span class="badge" style="--b-bg:#dcfce7;--b-ink:#166534">${ui.num(st.router_online)}/${ui.num(st.router_total)} online</span></header>
    <div class="card-body flush">${ui.tabel([{ label: '●' }, { label: 'Router' }, { label: 'Host' }, { label: 'Status' },
    { label: 'Pesan terakhir' }, { label: 'Dicek' }, { label: '', cls: 'act-cell' }], barisRouter,
    { empty: 'Belum ada router terdaftar.' })}</div></section>

  <p class="small muted" style="margin-top:14px">
    Simbol <span class="mon-dot merah"></span> = melewati ambang / tidak terhubung,
    <span class="mon-dot hijau"></span> = normal, <span class="mon-dot abu"></span> = belum diperiksa.
    Peringatan ODP/ODC/FIDER/OLT/ROUTER dikirim ke grup <strong>${ui.esc(s.grup)}</strong> dengan jeda ulang
    ${ui.num(s.ulangMenit)} menit. Status pelanggan dipantau di
    <a href="${base}/admin/monitoring-pelanggan">Monitoring Pelanggan</a>.</p>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Monitoring Topologi',
    subtitle: 'ODP · ODC · FIDER · OLT · ROUTER (real-time)',
    body,
    script: `<script src="${base}/assets/js/monitoring-topologi.js?v=${res.locals.assetVersion}"></script>`
  }));
}

/* --------------------------------------------------------------- pengaturan */

function halamanPengaturan(res) {
  const s = mn.setelan();
  const base = res.locals.base;
  const tujuan = (() => {
    try { return db.prepare('SELECT kode, nama FROM wa_tujuan WHERE aktif = 1 ORDER BY urutan, kode').all(); } catch (e) { return []; }
  })();
  const grup = (() => {
    try {
      return db.prepare("SELECT nama, id_grup, tujuan, status FROM wa_grup WHERE TRIM(id_grup) <> '' ORDER BY id").all();
    } catch (e) { return []; }
  })();
  const ring = mn.ringkas();
  const tplAda = (kode) => {
    const t = notif.template(kode);
    return t ? (Number(t.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'amber')) : ui.badge('tidak ada', 'red');
  };
  const body = `${tabs('pengaturan', base)}
  ${ui.flashHtml(res.locals.flash)}
  <div class="grid-2" style="align-items:start">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('cog', 16)} Pengaturan Monitoring</h2>
        <p>Ambang simbol merah, jadwal pemeriksaan &amp; pemberitahuan WhatsApp</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/monitoring-topologi/pengaturan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid cols-2">
            ${ui.fld('Monitoring aktif', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], s.aktif ? '1' : '0'),
    'Nonaktif = tidak ada pemeriksaan otomatis & tidak ada pemberitahuan.')}
            ${ui.fld('Interval pemeriksaan (menit)', ui.input('interval_menit', s.intervalMenit, { type: 'number', min: 1, max: 720 }))}
            ${ui.fld('Maks. layanan per pemeriksaan', ui.input('batas_layanan', s.batasLayanan, { type: 'number', min: 1, max: 2000 }),
    'Batas agar pemeriksaan tidak terlalu lama pada jaringan besar.')}
            ${ui.fldRaw('Ambang <strong>ODP</strong> (layanan tak terhubung)', ui.input('odp_ambang', s.ambangOdp, { type: 'number', min: 1, max: 100 }),
    'ODP merah bila <strong>lebih dari</strong> nilai ini. Default 3.')}
            ${ui.fldRaw('Ambang <strong>ODC</strong> (ODP berbeda)', ui.input('odc_ambang', s.ambangOdc, { type: 'number', min: 1, max: 100 }),
    'Default 2 → merah bila <strong>lebih dari 2</strong> ODP berbeda bermasalah.')}
            ${ui.fldRaw('Ambang <strong>FIDER</strong> (ODC berbeda)', ui.input('fider_ambang', s.ambangFider, { type: 'number', min: 1, max: 100 }), 'Default 2.')}
            ${ui.fldRaw('Ambang <strong>OLT</strong> (FIDER berbeda)', ui.input('olt_ambang', s.ambangOlt, { type: 'number', min: 1, max: 100 }), 'Default 2.')}
            ${ui.fld('Periksa router sekalian', ui.select('router_aktif', [['1', 'Ya'], ['0', 'Tidak']], s.routerAktif ? '1' : '0'),
    'Router yang tidak terhubung juga ditandai merah di Monitoring Topologi.')}
          </div>

          <h4 class="small muted" style="text-transform:uppercase;margin:14px 0 8px">Pemberitahuan koneksi LAYANAN (pelanggan)</h4>
          <div class="form-grid cols-2">
            ${ui.fld('Kirim ke pelanggan', ui.select('wa_pelanggan', [['1', 'Aktif'], ['0', 'Nonaktif']], s.waPelanggan ? '1' : '0'),
    'Saat layanan terputus &amp; saat kembali terhubung (sekali per kejadian).')}
            ${ui.fld('Kirim ke grup gangguan', ui.select('wa_grup', [['1', 'Aktif'], ['0', 'Nonaktif']], s.waGrupPelanggan ? '1' : '0'))}
            ${ui.fldRaw('Grup tujuan <strong>pelanggan/layanan</strong>', `<select class="input" name="grup_pelanggan">
              ${(tujuan.length ? tujuan : [{ kode: 'gangguan', nama: 'Gangguan' }])
    .map(t => `<option value="${ui.esc(t.kode)}"${s.grupPelanggan === t.kode ? ' selected' : ''}>${ui.esc(t.nama)} (${ui.esc(t.kode)})</option>`).join('')}
            </select>`, 'Bawaan <strong>gangguan</strong>.')}
            ${ui.fld('Jeda kirim ulang peringatan topologi (menit)', ui.input('ulang_menit', s.ulangMenit, { type: 'number', min: 5, max: 1440 }),
    'Hanya untuk ODP/ODC/FIDER/OLT/ROUTER. Pesan pelanggan tidak pernah diulang selama masih terputus.')}
          </div>

          <h4 class="small muted" style="text-transform:uppercase;margin:14px 0 8px">Pemberitahuan entitas JARINGAN</h4>
          <div class="form-grid cols-2">
            ${ui.fld('Kirim peringatan otomatis', ui.select('wa_aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], s.waAktif ? '1' : '0'))}
            ${ui.fldRaw('Grup tujuan <strong>jaringan</strong>', `<select class="input" name="grup">
              ${(tujuan.length ? tujuan : [{ kode: 'monitoring-server', nama: 'Monitoring Server' }])
    .map(t => `<option value="${ui.esc(t.kode)}"${s.grup === t.kode ? ' selected' : ''}>${ui.esc(t.nama)} (${ui.esc(t.kode)})</option>`).join('')}
            </select>`, 'Peringatan ODP/ODC/FIDER/OLT/ROUTER ke grup ini.')}
          </div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan pengaturan</button></div>
        </form>
      </div></section>

    <div class="stack">
      <section class="card"><header class="card-head"><div><h2>${ui.icon('signal', 16)} Status Sekarang</h2>
          <p>${ring.terakhir ? `Pemeriksaan terakhir ${ui.waktu(ring.terakhir)}` : 'Belum pernah diperiksa'}</p></div></header>
        <div class="card-body">
          <div class="grid-3" style="gap:10px">
            ${[['Pelanggan', ring.pelanggan], ['ODP', ring.odp], ['ODC', ring.odc], ['FIDER', ring.fider], ['OLT', ring.olt], ['Router', ring.router]]
    .map(([l, n]) => `<div class="mon-mini${n ? ' merah' : ''}"><span>${ui.esc(l)}</span><strong>${ui.num(n)}</strong></div>`).join('')}
          </div>
          <p class="small muted" style="margin:10px 0 0">Total <strong>${ui.num(ring.total)}</strong> entitas merah
            ${ring.pesan ? `· ${ui.esc(ring.pesan)}` : ''}</p>
          <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
            <a class="btn btn-ghost btn-sm" href="${base}/admin/monitoring-pelanggan">${ui.icon('users', 14)} Monitoring Pelanggan</a>
            <a class="btn btn-ghost btn-sm" href="${base}/admin/monitoring-topologi">${ui.icon('layers', 14)} Monitoring Topologi</a>
            <form method="post" action="${base}/admin/monitoring-topologi/periksa" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="btn btn-teal btn-sm">${ui.icon('refresh', 14)} Periksa sekarang</button>
            </form>
          </div>
        </div></section>

      <section class="card"><header class="card-head"><div><h2>${ui.icon('chat', 16)} Template Pesan Otomatis</h2>
          <p>Bisa diedit di WhatsApp → Template Pesan</p></div>
          <a class="btn btn-ghost btn-xs" href="${base}/admin/integrasi/whatsapp/template">${ui.icon('edit', 13)} Edit</a></header>
        <div class="card-body flush">
          ${ui.tabel([{ label: 'Kejadian' }, { label: 'Template' }],
    [['Layanan terputus → pelanggan', 'layanan_offline_pelanggan'],
      ['Layanan terputus → grup gangguan', 'layanan_offline_grup'],
      ['Layanan kembali → pelanggan', 'layanan_online_pelanggan'],
      ['Layanan kembali → grup gangguan', 'layanan_online_grup'],
      ['Router putus → grup monitoring', 'router_offline_grup'],
      ['Router kembali → grup monitoring', 'router_online_grup']]
      .map(([label, kode]) => ({
        cells: [
          { html: `<span class="small">${ui.esc(label)}</span>` },
          { html: `<span class="mono small">${ui.esc(kode)}</span> ${tplAda(kode)}` }
        ]
      })))}
        </div></section>

      <section class="card"><header class="card-head"><div><h2>${ui.icon('chat', 16)} Grup WhatsApp Terdaftar</h2>
          <p>${grup.length} ID grup terisi</p></div></header>
        <div class="card-body flush">
          ${ui.tabel([{ label: 'Nama' }, { label: 'Tujuan' }, { label: 'Status' }],
    grup.map(g => ({
      cells: [
        { html: `<strong>${ui.esc(g.nama)}</strong><span class="sub mono">${ui.esc(g.id_grup)}</span>` },
        { html: `<span class="mono small">${ui.esc(g.tujuan)}</span>` },
        { html: Number(g.status) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') }
      ]
    })), { empty: 'Belum ada ID grup WhatsApp terisi.' })}
        </div>
      </section>
    </div>
  </div>`;
  res.send(ui.layoutAdmin(res, {
    title: 'Pengaturan Monitoring',
    subtitle: 'Ambang, pemberitahuan WhatsApp & jadwal pemeriksaan',
    body
  }));
}

/* ------------------------------------------------------------------ rute */

r.get('/monitoring-pelanggan', auth.guard('jaringan'), (req, res) => halamanPelanggan(res));
r.get('/monitoring-topologi', auth.guard('jaringan'), (req, res) => halamanTopologi(res));
r.get('/monitoring-topologi/pengaturan', auth.guard('jaringan'), (req, res) => halamanPengaturan(res));

/* Alias lama: dashboard gabungan → Monitoring Topologi. */
r.get('/monitoring-pelanggan/pengaturan', auth.guard('jaringan'), (req, res) => halamanPengaturan(res));

r.post('/monitoring-topologi/pengaturan', auth.guard('jaringan'), (req, res) => {
  const s = mn.simpanSetelan(req.body || {});
  auth.audit(req, 'ubah pengaturan monitoring topologi', 'settings', null,
    `interval ${s.intervalMenit}m · ambang ODP>${s.ambangOdp} ODC>${s.ambangOdc} FIDER>${s.ambangFider} OLT>${s.ambangOlt} · `
    + `pelanggan ${s.waPelanggan ? 'ke pelanggan' : ''}${s.waGrupPelanggan ? ' + grup ' + s.grupPelanggan : ''} · jaringan ${s.waAktif ? 'aktif → ' + s.grup : 'nonaktif'}`);
  auth.go(res, '/admin/monitoring-topologi/pengaturan', 'Pengaturan monitoring disimpan.');
});

r.post('/monitoring-topologi/periksa', auth.guard('jaringan'), async (req, res) => {
  const hasil = await mn.periksa({ oleh: req.user ? req.user.nama : 'admin', kirimWa: true, paksa: true });
  auth.audit(req, 'periksa monitoring topologi', 'monitoring', null, String(hasil.message || '').slice(0, 200));
  const balik = String(req.body && req.body.kembali || '').startsWith('/admin/monitoring-pelanggan')
    ? '/admin/monitoring-pelanggan' : '/admin/monitoring-topologi';
  if (!hasil.ok) return auth.go(res, balik, '', hasil.message || 'Pemeriksaan gagal.');
  auth.go(res, balik, hasil.message);
});

/** JSON realtime — dipakai kedua dashboard. */
function dataApi() {
  const d = mn.dashboard();
  return {
    ok: true,
    waktu: new Date().toISOString(),
    terakhir: d.terakhir, pesan: d.pesan, zona: d.zona, jam: d.jam,
    jumlah: d.jumlah, statistik: d.statistik, setelan: d.setelan,
    pelanggan: d.merah.pelanggan, odp: d.merah.odp, odc: d.merah.odc,
    fider: d.merah.fider, olt: d.merah.olt,
    router: d.router.filter(x => x.merah), semua_router: d.router
  };
}
r.get('/api/monitoring-topologi', auth.guard('jaringan'), (req, res) => res.json(dataApi()));
r.get('/api/monitoring-pelanggan', auth.guard('jaringan'), (req, res) => {
  const j = dataApi();
  delete j.odp; delete j.odc; delete j.fider; delete j.olt;
  res.json(j);
});

module.exports = { r, halamanPelanggan, halamanTopologi, halamanPengaturan, dataApi };

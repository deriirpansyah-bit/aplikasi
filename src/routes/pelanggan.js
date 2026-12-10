'use strict';

const express = require('express');
const { db, getSetting, nowISO, nextDoc } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const mikrotik = require('../integrations/mikrotik');
const billing = require('../lib/billing');
const formBaru = require('../lib/form-pelanggan');
const ontStok = require('../lib/ont-stok');
const kodeLib = require('../lib/kode');
const koneksi = require('../lib/koneksi');
const hapusPelanggan = require('../lib/hapus-pelanggan');
const akunPortal = require('../lib/akun-portal');
const riwayatIsolir = require('../lib/isolir-riwayat');
const modem = require('../lib/modem');
const port = require('../lib/port');

/* --------------------------------------------------- panel detail pelanggan */

function statusKoneksiBadge(status) {
  const map = {
    online: ['Terhubung', 'green'], offline: ['Tidak terhubung', 'red'],
    'tanpa-router': ['Tanpa router', 'slate'], 'tanpa-user': ['Tanpa user', 'amber'],
    gagal: ['Gagal cek', 'red'], belum: ['Belum dicek', 'slate']
  };
  const [label, warna] = map[status] || [status || '-', 'slate'];
  return ui.badge(label, warna, true);
}

/** Panel "Data Pelanggan" + tombol aksi (Cek Koneksi, Isolir, ...). */
function panelDataPelanggan(res, p, l, konek) {
  const base = res.locals.base;
  const router = l && l.router_nama
    ? `${l.router_nama}<span class="sub mono">${ui.esc(l.router_host || '')}${l.router_port ? ':' + ui.esc(l.router_port) : ''}</span>`
    : '<span class="muted">belum terhubung</span>';
  const baris = (k, v) => `<div class="dp-row"><span class="dp-k">${k}</span><span class="dp-v">${v}</span></div>`;
  return `<section class="card dp-card">
    <header class="card-head"><div><h2>Data Pelanggan</h2><p>${l ? `Layanan <span class="mono">${ui.esc(l.kode)}</span>` : 'Belum punya layanan'}</p></div>
      ${l ? ui.statusLayanan(l.status) : ''}</header>
    <div class="card-body">
      ${baris('Nama', ui.esc(p.nama))}
      ${baris('ID Pelanggan', `<span class="mono">${ui.esc(p.kode)}</span>`)}
      ${baris('Router', router)}
      ${baris('Mode', ui.esc((konek.mode || 'PPPOE')))}
      ${baris('User / Profil', l && l.pppoe_user ? `<span class="mono">${ui.esc(l.pppoe_user)}</span> / ${ui.esc(l.profile_router || 'default')}` : '-')}
      ${baris('Tipe IP', l ? `${ui.esc(String(l.tipe_ip || 'dhcp').toUpperCase())}${l.ip_statis ? ` · <span class="mono">${ui.esc(l.ip_statis)}</span>` : ''}` : '-')}
      ${baris('MAC Address', konek.caller ? `<span class="mono">${ui.esc(konek.caller)}</span>` : (l && l.mac_address ? `<span class="mono">${ui.esc(l.mac_address)}</span>` : '-'))}
      ${baris('Uptime', konek.online ? ui.esc(konek.uptimeTeks || konek.uptime || '-') : '-')}
      ${baris('IP / Caller', konek.online ? `<span class="mono">${ui.esc(konek.address || '-')}</span>${konek.caller ? ` · <span class="mono small">${ui.esc(konek.caller)}</span>` : ''}` : '-')}
      ${baris('Status', statusKoneksiBadge(konek.status))}
      ${baris('Biaya awal', `${ui.rp(p.biaya_awal || 0)}${p.biaya_awal_ket ? `<span class="sub">${ui.esc(p.biaya_awal_ket)}</span>` : ''}`)}
      ${konek.keterangan ? `<div class="dp-note ${konek.online ? 'ok' : (konek.status === 'belum' ? '' : 'warn')}">${ui.icon(konek.online ? 'check' : 'info', 14)}<span>${ui.esc(konek.keterangan)}</span></div>` : ''}
      <div class="dp-actions">
        ${l ? `<a class="btn btn-xs btn-ghost" href="${base}/admin/layanan/${l.id}/edit">${ui.icon('edit', 13)} Edit Layanan</a>` : ''}
        ${l ? `<form method="post" action="${base}/admin/pelanggan/${p.id}/cek-koneksi" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="layanan_id" value="${l.id}">
          <button class="btn btn-xs btn-teal" type="submit">${ui.icon('plug', 13)} Cek Koneksi</button></form>` : ''}
        ${l ? `<form method="post" action="${base}/admin/layanan/${l.id}/status" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <input type="hidden" name="status" value="${l.status === 'isolir' ? 'aktif' : 'isolir'}">
          <button class="btn btn-xs btn-danger" type="submit" data-confirm="${l.status === 'isolir' ? 'Aktifkan kembali layanan ini?' : 'Isolir layanan ini sekarang?'}">${ui.icon('power', 13)} ${l.status === 'isolir' ? 'Buka Isolir' : 'Isolir'}</button></form>` : ''}
        <a class="btn btn-xs btn-ghost" href="${base}/admin/pelanggan/${p.id}?fresh=1">${ui.icon('refresh', 13)} Refresh Detail</a>
        <button class="btn btn-xs btn-ghost" type="button" id="btn-toggle-traffic" data-target="panel-traffic">${ui.icon('traffic', 13)} Sembunyikan Traffic</button>
      </div>
    </div>
  </section>`;
}

/** Panel "Live Traffic" dengan pemilih interval + grafik. */
function panelTraffic(res, p, l) {
  if (!l) {
    return `<section class="card" id="panel-traffic"><header class="card-head"><div><h2>Live Traffic</h2></div></header>
      <div class="card-body">${ui.emptyState('Pelanggan belum punya layanan, traffic belum bisa dipantau.')}</div></section>`;
  }
  const base = res.locals.base;
  return `<section class="card" id="panel-traffic" data-layanan="${l.id}"
    data-endpoint="${base}/admin/api/layanan/${l.id}/traffic">
    <header class="card-head"><div><h2>Live Traffic</h2></div>
      <div class="row" style="gap:6px">
        <label class="small muted" for="int-traffic">Interval</label>
        <select class="input" id="int-traffic" style="min-height:30px;width:auto;padding:3px 8px">
          <option value="2000">2 detik</option>
          <option value="5000" selected>5 detik</option>
          <option value="10000">10 detik</option>
          <option value="30000">30 detik</option>
          <option value="60000">1 menit</option>
        </select>
        <button class="icon-btn" type="button" id="btn-traffic-refresh" title="Ambil data terbaru" aria-label="Ambil data terbaru">${ui.icon('refresh', 15)}</button>
      </div></header>
    <div class="card-body">
      <div class="dp-row"><span class="dp-k">ID Layanan</span><span class="dp-v mono">${ui.esc(l.kode)}</span></div>
      <div class="dp-row"><span class="dp-k">Nama</span><span class="dp-v">${ui.esc(p.nama)}</span></div>
      <div class="traffic-stats">
        <div class="ts-box"><span class="ts-label">RX</span><strong class="ts-val" data-ts="rx">-</strong></div>
        <div class="ts-box"><span class="ts-label">TX</span><strong class="ts-val" data-ts="tx">-</strong></div>
        <div class="ts-box"><span class="ts-label">Total</span><strong class="ts-val" data-ts="total">-</strong></div>
        <div class="ts-box"><span class="ts-label">Update</span><strong class="ts-val ts-update" data-ts="update">-</strong></div>
      </div>
      <div class="traffic-chart">
        <svg id="traffic-svg" viewBox="0 0 720 220" preserveAspectRatio="none" role="img" aria-label="Grafik traffic">
          <g class="tc-grid" data-grid></g>
          <polyline class="tc-line rx" data-line="rx" points=""></polyline>
          <polyline class="tc-line tx" data-line="tx" points=""></polyline>
        </svg>
        <div class="tc-legend"><span><i class="rx"></i> RX</span><span><i class="tx"></i> TX</span></div>
        <div class="tc-status small muted" id="traffic-status">Menunggu data…</div>
      </div>
    </div>
  </section>`;
}

/** Panel "Info Layanan" (termasuk jalur OLT → Fider → ODC → ODP sesuai portnya). */
function panelInfoLayanan(res, p, l, jalur) {
  if (!l) return '';
  const base = res.locals.base;
  const baris = (k, v) => `<div class="dp-row"><span class="dp-k">${k}</span><span class="dp-v">${v}</span></div>`;
  return `<section class="card"><header class="card-head"><div><h2>Info Layanan</h2><p>Data registrasi, paket, dan lokasi instalasi layanan.</p></div>
    ${ui.statusLayanan(l.status)}</header>
    <div class="card-body"><div class="grid-3 dp-grid">
      <div>
        ${baris('Tgl Registrasi', ui.tgl(l.tanggal_aktif || p.tanggal_daftar))}
        ${baris('Status', ui.statusLayanan(l.status))}
        ${baris('Media Koneksi', ui.esc(p.media_nama || '-'))}
        ${baris('Sales', ui.esc(p.mitra_nama || '-'))}
      </div>
      <div>
        ${baris('Area', ui.esc(p.area_nama || l.area_nama || (jalur && jalur.area ? jalur.area.nama : '-') || '-'))}
        ${baris('OLT', jalur && jalur.olt
    ? `<a href="${base}/admin/olt/${jalur.olt.id}">${ui.esc(jalur.olt.nama)}</a>${jalur.olt.port_onu
      ? ` <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">Port ONU ${ui.esc(jalur.olt.port_onu)}</span>`
      : ' <span class="small muted">port ONU belum diisi</span>'}`
    : '<span class="muted">belum terhubung</span>')}
        ${baris('Fider', jalur && jalur.fider
    ? `<a href="${base}/admin/fider/${jalur.fider.id}">${ui.esc(jalur.fider.nama)}</a>${jalur.fider.port
      ? ` <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">Port ${ui.num(jalur.fider.port)}</span>`
      : ' <span class="small muted">port belum diisi</span>'}`
    : '<span class="muted">belum terhubung</span>')}
        ${baris('ODC', jalur && jalur.odc
    ? `<a href="${base}/admin/odc/${jalur.odc.id}">${ui.esc(jalur.odc.kode)}</a>${jalur.odc.port
      ? ` <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">Port ${ui.num(jalur.odc.port)}</span>` : ''}`
    : ui.esc(l.odc_kode || '-'))}
        ${baris('ODP', jalur && jalur.odp
    ? `<a href="${base}/admin/odp/${jalur.odp.id}">${ui.esc(jalur.odp.kode)}</a>${jalur.odp.port
      ? ` <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">Port ${ui.num(jalur.odp.port)}</span>`
      : ' <span class="small muted">port belum diisi</span>'}`
    : (l.odp_kode ? ui.esc(l.odp_kode) : '-'))}
        ${baris('Alamat Layanan', ui.esc(l.alamat || p.alamat || '-'))}
      </div>
      <div>
        ${baris('Paket', `${ui.esc(l.paket_nama || '-')}${l.kecepatan_down ? ` <span class="small muted">${l.kecepatan_down} Mbps · ${ui.rp(l.tarif)}</span>` : ''}`)}
        ${baris('Total tagihan / bulan', (() => {
      const h = billing.hitungTagihan(l, { periode: ui.periodeSekarang() });
      const rinci = [
        `${h.promo ? 'harga promo' : 'harga'} ${ui.rp(h.jumlah)}`,
        h.pajak ? `pajak ${ui.rp(h.pajak)}` : '',
        h.biaya_admin ? `biaya admin ${ui.rp(h.biaya_admin)}` : '',
        h.kode_unik ? `kode unik ${ui.rp(h.kode_unik)}` : ''
      ].filter(Boolean).join(' + ');
      const badgePromo = h.promo
        ? ` <span class="badge" style="--b-bg:#ede9fe;--b-ink:#5b21b6">${ui.esc(h.promo_nama)}</span>`
          + `<span class="sub">berlaku s/d ${ui.esc(require('../lib/promo').labelPeriode(h.promo.periode_selesai))} · setelah itu ${ui.rp(l.tarif)}</span>`
        : '';
      return `<strong>${ui.rp(h.total)}</strong> <span class="sub">${rinci}</span>${badgePromo}`;
    })())}
        ${baris('Promo', (() => {
      const pr = require('../lib/promo');
      const aktif = pr.ringkasLayanan(l.id);
      if (!aktif) return '<span class="muted small">tanpa promo</span>';
      /* Paket Tahunan/Bulanan (bayar langsung): tampilkan jenis, total dibayar &
         jumlah invoice yang sudah LUNAS — bukan hanya harga per bulan. */
      return `${ui.badge(aktif.promo_nama, 'violet', true)} ${aktif.prepaid
        ? ui.badge(aktif.label_jenis, 'sky', true) : ''}
        <span class="sub">${aktif.prepaid
      ? `${ui.rp(aktif.harga_total)} dibayar untuk ${ui.esc(pr.labelPeriode(aktif.periode_mulai))} –
           ${ui.esc(pr.labelPeriode(aktif.periode_selesai))} · ${ui.num(aktif.jumlah_tagihan || 0)} invoice LUNAS
           (${ui.rp(aktif.harga_promo)}/bulan) · setelah itu ${ui.rp(aktif.harga_normal)}/bulan`
      : `${ui.rp(aktif.harga_promo)}/bulan (normal ${ui.rp(aktif.harga_normal)}) ·
           ${ui.esc(pr.labelPeriode(aktif.periode_mulai))} – ${ui.esc(pr.labelPeriode(aktif.periode_selesai))}`}</span>`;
    })())}
        ${baris('Tipe Pembayaran', ui.esc(l.billing_tipe === 'prabayar' ? 'Prabayar' : 'Pascabayar'))}
        ${baris('Jatuh Tempo', `Tanggal ${ui.esc(l.jatuh_tempo)}`)}
        ${baris('Keterangan', ui.esc(l.catatan_item || l.catatan || '-'))}
      </div>
    </div></div>
  </section>`;
}

/** Panel "Alasan Isolir". */
function panelAlasanIsolir(res, l, info) {
  if (!l) return '';
  const base = res.locals.base;
  const warna = { telat: 'red', sudah: 'amber', info: 'slate' };
  return `<section class="card"><header class="card-head">
      <div><h2>Alasan Isolir</h2><p>Penjelasan mengapa layanan ini diisolir atau tidak.</p></div>
      <form method="post" action="${base}/admin/pelanggan/${l.pelanggan_id}/cek-koneksi" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="layanan_id" value="${l.id}">
        <button class="btn btn-xs btn-ghost" type="submit">${ui.icon('refresh', 13)} Periksa ulang</button></form>
    </header>
    <div class="card-body">
      <div class="isolir-logika">
        <strong class="small">Logika sistem</strong>
        <p class="small muted">Auto isolir berjalan bila ada tagihan belum/parsial yang sudah <em>melewati tanggal isolir</em>
          (<span class="mono">${ui.esc(require('../lib/isolir').dasarIsolir(l))}</span>), layanan berstatus <span class="mono">aktif</span>,
          dan <em>Auto Isolir</em> = ${Number(l.auto_isolir) ? 'Ya' : 'Tidak'}. Aksi isolir: <span class="mono">${ui.esc(l.aksi_isolir || 'change-profile')}</span>.<br>
          Tanggal isolir berikutnya: <strong>${(() => {
    const j = require('../lib/isolir');
    const belum = db.prepare(`SELECT MIN(jatuh_tempo) AS t FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')`).get(l.id);
    const tgl = belum && belum.t ? j.tanggalIsolirLayanan(l, belum.t) : '';
    return tgl ? ui.tgl(tgl) : '—';
  })()}</strong>.</p>
      </div>
      ${info.alasan.length
        ? info.alasan.map(a => `<div class="dp-note ${a.jenis === 'telat' ? 'warn' : ''}">${ui.icon(a.jenis === 'telat' ? 'warning' : 'info', 14)}
            <span>${ui.badge(a.jenis, warna[a.jenis] || 'slate')} ${ui.esc(a.teks)}</span></div>`).join('')
        : `<div class="dp-note ok">${ui.icon('check', 14)}<span>Tidak ada tagihan yang melewati tanggal isolir, status layanan tidak menunjukan kondisi non-aktif, dan tidak ditemukan log isolir manual terbaru.</span></div>`}
      <p class="small muted" style="margin-top:12px">Tidak ada invoice yang jatuh tempo untuk periode ini.
        ${info.belumLunas ? `Masih ada ${info.belumLunas} tagihan belum lunas (total ${ui.rp(info.totalTunggakan)}).` : ''}</p>
    </div>
  </section>`;
}


/** Panel "Modem / Serial Number Terpasang" + pengaturan pergantian modem. */
function panelModem(res, p, layanan, terpasang, riwayat) {
  const base = res.locals.base;
  const opsiLayanan = layanan.map(l => [l.id, `${l.kode}${l.serial_number ? ' — ' + l.serial_number : ' — tanpa modem'}`]);
  const stok = ontStok.serialTersedia(400).filter(x => Number(x.is_ont) || true);
  const datalist = stok.map(x => `<option value="${ui.esc(x.serial)}">${ui.esc(x.nama)}${x.brand ? ' · ' + ui.esc(x.brand) : ''} (stok ${ui.num(x.stok)})</option>`).join('');
  return `<section class="card">
    <header class="card-head"><div><h2>Serial Number Modem</h2>
      <p>Data perangkat yang terpasang — terhubung langsung dengan Inventaris → Aset Serial Number</p></div>
      <a class="btn btn-xs btn-ghost" href="${base}/admin/inventaris/serial">${ui.icon('box', 13)} Data Aset Serial</a></header>
    <div class="card-body ${terpasang.length ? 'flush' : ''}">
      ${terpasang.length ? ui.tabel(
    [{ label: 'Serial' }, { label: 'Perangkat' }, { label: 'Layanan' }, { label: 'Terpasang' }],
    terpasang.map(x => ({ cells: [
      { html: `<span class="mono"><strong>${ui.esc(x.serial)}</strong></span>${x.di_luar_stok ? '<span class="sub" style="color:var(--warn)">di luar stok aset</span>' : ''}` },
      { html: `${ui.esc(x.item_nama || '-')}<span class="sub">${ui.esc([x.brand, x.model].filter(Boolean).join(' ') || x.item_kode || '')}</span>` },
      { html: x.layanan_kode ? `<a class="mono" href="${base}/admin/layanan/${x.layanan_id}">${ui.esc(x.layanan_kode)}</a>` : '-' },
      { html: x.tanggal_pakai ? ui.tgl(x.tanggal_pakai) : '-' }
    ] })), {}) : `<p class="muted small" style="margin:0 0 12px">Belum ada modem/serial yang terpasang. Serial yang diisi pada form pasang baru akan otomatis tercatat di sini dan di stok aset.</p>`}

      ${layanan.length ? `<div class="modem-ganti">
        <h4 class="modem-ganti-judul">${ui.icon('refresh', 14)} Pengaturan Pergantian Modem</h4>
        <form method="post" action="${base}/admin/pelanggan/${p.id}/ganti-modem">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid cols-3">
            ${ui.fld('Layanan', ui.select('layanan_id', opsiLayanan, layanan[0].id, { required: true }))}
            ${ui.fldRaw('Serial modem baru <span class="req">*</span>', `<input class="input" name="serial_baru" id="f-serial_baru" list="dl-serial-aset" required
              placeholder="Pilih dari stok atau ketik serial" autocomplete="off"><datalist id="dl-serial-aset">${datalist}</datalist>`,
    `Stok aset tersedia: ${ui.num(stok.length)} serial. Serial lama otomatis kembali ke stok.`)}
            ${ui.fld('Alasan / keterangan', ui.input('alasan', '', { placeholder: 'cth. modem rusak, upgrade perangkat' }))}
          </div>
          <div class="form-actions" style="margin-bottom:0">
            <button class="btn btn-primary btn-sm" data-confirm="Ganti modem layanan ini? Serial lama dikembalikan ke stok aset.">${ui.icon('refresh', 14)} Ganti modem</button>
            <span class="small muted">Perubahan stok tercatat sebagai mutasi keluar/masuk pada kartu stok.</span>
          </div>
        </form>
      </div>` : ''}

      ${riwayat.length ? `<div class="modem-riwayat">
        <h4 class="modem-ganti-judul">${ui.icon('clock', 14)} Riwayat Pemasangan &amp; Pergantian</h4>
        ${riwayat.map(r => `<div class="kv"><span class="k">${ui.tgl(r.tanggal)}${r.layanan_kode_sekarang ? ` · <span class="mono small">${ui.esc(r.layanan_kode_sekarang)}</span>` : ''}</span>
          <span class="v">${r.jenis === 'pasang' ? 'Pemasangan' : 'Ganti'} <span class="mono">${ui.esc(r.serial_lama || '—')} → ${ui.esc(r.serial_baru)}</span>
          ${r.alasan ? `<span class="sub">${ui.esc(r.alasan)}</span>` : ''}</span></div>`).join('')}
      </div>` : ''}
    </div>
  </section>`;
}

/** Panel "Akun Portal Pelanggan" (akun login portal, terhubung ke pelanggan). */
function panelAkunPortal(res, p, daftar, pengguna = []) {
  const base = res.locals.base;
  const akunApp = pengguna.length ? `<div style="margin-bottom:14px">
      <h4 class="small muted" style="text-transform:uppercase;margin:0 0 6px">Akun pengguna aplikasi (role Pelanggan)</h4>
      ${pengguna.map(u => `<div class="akun-row">
        <div class="akun-info">
          <span class="mono"><strong>${ui.esc(u.username)}</strong> ${ui.badge(auth.roleLabel(u.role), 'sky')}</span>
          <span class="small muted">${ui.esc(u.nama || '')} · akun ini dipakai masuk di Portal Pelanggan</span>
        </div>
        <div class="row" style="gap:6px;flex-wrap:wrap">
          ${Number(u.aktif) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')}
          <a class="btn btn-xs btn-ghost" href="${base}/admin/pengguna/${u.id}/edit">${ui.icon('edit', 13)} Ubah / reset sandi</a>
        </div>
      </div>`).join('')}
      <p class="small muted" style="margin:6px 0 0">Username &amp; sandi diisi admin saat pelanggan dibuat;
        sandi bisa direset dari menu <a href="${base}/admin/pengguna">Pengguna</a>.</p>
    </div>` : '';
  return `<section class="card">
    <header class="card-head"><div><h2>Akun User Portal</h2><p>Akun login pelanggan di portal publik</p></div>
      ${(daftar.some(a => a.aktif) || pengguna.some(u => Number(u.aktif))) ? ui.badge('aktif', 'green') : ui.badge('belum ada', 'slate')}</header>
    <div class="card-body">
      ${akunApp}
      ${daftar.length ? daftar.map(a => `<div class="akun-row">
        <div class="akun-info">
          <span class="mono"><strong>${ui.esc(a.username)}</strong></span>
          <span class="small muted">${ui.esc(a.nama || '')}${a.terakhir_login ? ' · login terakhir ' + ui.waktu(a.terakhir_login) : ''}</span>
        </div>
        <div class="row" style="gap:6px;flex-wrap:wrap">
          ${a.aktif ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')}
          <form method="post" action="${base}/admin/pelanggan/${p.id}/akun/${a.id}/status" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <input type="hidden" name="aktif" value="${a.aktif ? '0' : '1'}">
            <button class="btn btn-xs btn-ghost" type="submit">${a.aktif ? 'Nonaktifkan' : 'Aktifkan'}</button></form>
          <form method="post" action="${base}/admin/pelanggan/${p.id}/akun/${a.id}/reset" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="btn btn-xs btn-ghost" type="submit">Reset sandi</button></form>
          <form method="post" action="${base}/admin/pelanggan/${p.id}/akun/${a.id}/lepas" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="btn btn-xs btn-danger" type="submit" data-confirm="Lepas akun ${ui.esc(a.username)} dari pelanggan ini? Akun dinonaktifkan, tidak dihapus.">Lepas</button></form>
        </div>
      </div>`).join('') : `<p class="muted small" style="margin:0 0 12px">Pelanggan ini belum punya akun portal.</p>`}
      <form method="post" action="${base}/admin/pelanggan/${p.id}/akun" class="akun-form">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid cols-3">
          ${ui.fld('Username', ui.input('username', '', { placeholder: akunPortal.saranUsername(p), autocomplete: 'off' }), 'Kosongkan untuk memakai saran.')}
          ${ui.fld('Pemilik akun', ui.select('judul', Object.entries(akunPortal.JUDUL_LABEL), 'lain'))}
          ${ui.fld('Kata sandi', ui.input('password', '', { placeholder: 'Kosongkan = dibuat otomatis', autocomplete: 'new-password' }))}
        </div>
        <div class="form-actions" style="margin-bottom:0">
          <button class="btn btn-primary btn-sm">${ui.icon('plus', 14)} Buat akun portal</button>
          <span class="small muted">Kredensial ditampilkan setelah akun dibuat — catat/bagikan ke pelanggan.</span>
        </div>
      </form>
    </div>
  </section>`;
}

/** Panel ringkas "Isolir" — angka jumlah isolir + tautan ke seluruh data isolir. */
function panelIsolirRingkas(res, p, jumlah, daftar) {
  const base = res.locals.base;
  return `<section class="card">
    <header class="card-head"><div><h2>Data Isolir</h2><p>Riwayat isolir &amp; buka isolir pelanggan ini</p></div>
      <a class="btn btn-xs btn-ghost" href="${base}/admin/pelanggan/${p.id}/isolir">${ui.icon('power', 13)} Lihat semua data isolir</a></header>
    <div class="card-body">
      <div class="isolir-angka">
        <a class="isolir-besar" href="${base}/admin/pelanggan/${p.id}/isolir" title="Tampilkan semua data isolir">
          <strong>${ui.num(jumlah)}</strong><span>kali isolir</span></a>
        <div class="isolir-ket">
          <p class="small muted" style="margin:0">Angka ini dihitung dari riwayat isolir nyata (otomatis, manual, maupun lewat ubah status layanan).
          Klik angkanya untuk melihat seluruh data isolir beserta durasi dan alasan.</p>
          <a class="num-link" href="${base}/admin/pelanggan/${p.id}/isolir">${ui.icon('eye', 13)} Tampilkan ${ui.num(daftar.length)} baris riwayat</a>
        </div>
      </div>
      ${daftar.length ? ui.tabel([{ label: 'Tanggal' }, { label: 'Layanan' }, { label: 'Kejadian' }, { label: 'Alasan' }],
    daftar.slice(0, 5).map(x => ({ cells: [
      { html: ui.tgl(x.tanggal) },
      { html: `<span class="mono small">${ui.esc(x.layanan_kode || '-')}</span>` },
      { html: x.jenis === 'isolir' ? ui.badge('Isolir', 'amber') : ui.badge('Buka isolir', 'green') },
      { html: `<span class="small">${ui.esc(x.alasan || '-')}</span>` }
    ] })), {}) : ''}
    </div>
  </section>`;
}

const r = express.Router();

function opts() {
  const all = (sql) => db.prepare(sql).all();
  return {
    status: all('SELECT id, nama FROM status_pelanggan ORDER BY id'),
    jenis: all('SELECT id, nama FROM jenis_pelanggan ORDER BY id'),
    identitas: all('SELECT id, nama FROM jenis_identitas ORDER BY id'),
    area: all('SELECT id, nama, kode_area FROM area WHERE aktif = 1 ORDER BY nama'),
    odp: all('SELECT o.id, o.kode, o.nama, a.nama AS area FROM odp o LEFT JOIN area a ON a.id = o.area_id ORDER BY o.kode'),
    paket: all('SELECT id, nama, harga, kecepatan_down, kecepatan_up FROM paket WHERE aktif = 1 ORDER BY urutan, harga'),
    media: all('SELECT id, nama FROM media_koneksi ORDER BY id'),
    mitra: all('SELECT id, nama FROM mitra WHERE aktif = 1 ORDER BY nama'),
    mikrotik: all('SELECT id, nama, host FROM mikrotik WHERE aktif = 1 ORDER BY nama')
  };
}

/**
 * Kartu “Isolir” pada form Edit Pelanggan.
 *
 * Setelan isolir (termasuk **Tanggal Isolir**) melekat pada layanan, bukan pada
 * baris pelanggan — jadi untuk setiap layanan pelanggan ditampilkan satu blok
 * berisi: Tanggal Isolir (hari tetap 1–31 setiap bulan), Maks. Hari Isolir,
 * Auto Isolir, dan Aksi ke router. Nama field memuat id layanan
 * (`isolir_<id>_tanggal` dsb.) supaya satu pelanggan dengan beberapa layanan
 * tetap bisa diatur sekaligus dalam satu form.
 */
function kartuIsolirPelanggan(data, daftarLayanan) {
  const isolirLib = require('../lib/isolir');
  if (!daftarLayanan.length) {
    return `<section class="card"><header class="card-head"><div><h2>Isolir</h2>
        <p>Tambahkan layanan terlebih dahulu</p></div></header>
      <div class="card-body"><div class="alert info">${ui.icon('info', 17)}
        <span>Setelan isolir (termasuk <strong>Tanggal Isolir</strong>) melekat pada layanan. Pelanggan ini belum punya layanan.</span></div></div></section>`;
  }
  const blok = daftarLayanan.map((l) => {
    const hariIsolir = Number(l.isolir_tanggal) || 0;
    const maks = Number(l.maks_hari_isolir) || 0;
    const auto = Number(l.auto_isolir) ? '1' : '0';
    const aksi = String(l.aksi_isolir || 'change-profile');
    // Contoh jadwal untuk periode berjalan memakai fungsi server yang sama dengan penjadwal.
    const kini = new Date();
    const hariTempo = Math.min(31, Math.max(1, Number(l.jatuh_tempo) || 1));
    const tempoContoh = isolirLib.ymd(new Date(kini.getFullYear(), kini.getMonth(), hariTempo));
    const contoh = isolirLib.tanggalIsolirLayanan(l, tempoContoh);
    return `<div class="sub-box" style="margin-bottom:12px">
      <div class="row between" style="margin-bottom:8px">
        <strong>${ui.esc(l.kode)}</strong>
        <span class="small muted">Jatuh tempo tgl ${ui.num(l.jatuh_tempo)} · ${ui.esc(l.status || '')}</span>
      </div>
      <div class="form-grid cols-2">
        ${ui.fld(`Tanggal Isolir — ${l.kode}`,
    `<input class="input" type="number" min="0" max="31" name="isolir_${l.id}_tanggal"
            id="f-isolir_${l.id}_tanggal" value="${ui.esc(hariIsolir)}">`,
    'Isi <strong>1–31</strong> untuk hari isolir tetap setiap bulan — termasuk <strong>bulan berjalan</strong>. '
      + 'Tanggal yang <strong>tidak ada</strong> pada suatu bulan dipakai <strong>hari terakhir</strong> bulan itu '
      + '(31 → 28 di Februari, lalu kembali 31 di Maret). Kosongkan / 0 = pakai <strong>Maks. Hari Isolir</strong>.')}
        ${ui.fld(`Maks. Hari Isolir — ${l.kode}`,
    `<input class="input" type="number" min="0" name="isolir_${l.id}_maks"
            id="f-isolir_${l.id}_maks" value="${ui.esc(maks)}">`,
    'Dipakai hanya bila Tanggal Isolir = 0.')}
        ${ui.fld(`Auto Isolir — ${l.kode}`,
    `<select class="input" name="isolir_${l.id}_auto" id="f-isolir_${l.id}_auto">
              ${[['1', 'Ya'], ['0', 'Tidak']].map(([v2, t2]) => `<option value="${v2}"${auto === v2 ? ' selected' : ''}>${t2}</option>`).join('')}
            </select>`, 'Hanya layanan dengan Auto Isolir = Ya yang diproses penjadwal.')}
        <div class="full" data-aksi-isolir-wrap>
          ${ui.fld(`Aksi ke Router — ${l.kode}`,
    `<select class="input" name="isolir_${l.id}_aksi" id="f-isolir_${l.id}_aksi"
              data-aksi-isolir="#f-status_${l.id}" data-aksi-isolir-teks="isolir">
              ${isolirLib.opsiAksi()
      .map(([v2, t2]) => `<option value="${v2}"${(isolirLib.statusIsolir(l.status) ? 'change-profile' : aksi) === v2 ? ' selected' : ''}${v2 !== 'change-profile' && isolirLib.statusIsolir(l.status) ? ' disabled' : ''}>${t2}</option>`).join('')}
            </select>`, `Aksi yang dijalankan ke Mikrotik saat isolir. Status layanan saat ini
              <strong>${ui.esc(l.status || '-')}</strong>${isolirLib.statusIsolir(l.status)
      ? ' → aksi dikunci <strong>Change Profile</strong> (profil ' + ui.esc(isolirLib.profilIsolir()) + ').' : '.'}`)}
          <span id="f-status_${l.id}" data-status-layanan="${ui.esc(l.status || '')}" hidden></span>
          <div class="cache-note" data-aksi-isolir-note${isolirLib.statusIsolir(l.status) ? '' : ' hidden'}>${ui.icon('info', 15)}
            <span><strong>Status layanan Isolir</strong> — aksi ke router otomatis
              <strong>Change Profile (ganti ppp profile &quot;${ui.esc(isolirLib.profilIsolir())}&quot;)</strong>.</span></div>
        </div>
      </div>
      <p class="small muted" style="margin:6px 0 0">Jadwal isolir: <strong>${ui.esc(isolirLib.dasarIsolir(l))}</strong>
        ${contoh ? `— periode berjalan: <strong>${ui.tgl(contoh)}</strong>` : ''}.</p>
      ${hariIsolir >= 1 && hariIsolir <= 31 ? `<div class="jadwal-isolir">
        <div class="jadwal-isolir-judul small">${ui.icon('calendar', 14)} Jadwal 6 bulan ke depan</div>
        <div class="jadwal-isolir-list">${require('../lib/form-pelanggan').pratinjauIsolirHtml(
          isolirLib.jadwalBulanan(l, { bulan: 6 }))}</div>
      </div>` : ''}
    </div>`;
  }).join('');
  return `<section class="card"><header class="card-head"><div><h2>Isolir</h2>
      <p>Tanggal isolir & aturan isolir otomatis per layanan</p></div>
      ${ui.badge(`${daftarLayanan.length} layanan`, 'violet')}</header>
    <div class="card-body">
      <div class="alert info" style="margin-bottom:12px">${ui.icon('info', 17)}
        <span>Penjadwal isolir berjalan tiap 10 menit. Layanan diisolir <strong>tepat pada tanggal isolir</strong>
          yang diisi di bawah (termasuk bulan berjalan) dan diulang setiap tanggal itu selama tagihan periode tersebut
          belum lunas.</span></div>
      ${blok}
    </div></section>`;
}

/**
 * Blok **No. Layanan** pada kartu Data Pelanggan (Edit Pelanggan).
 *
 * Permintaan pemilik aplikasi: “tambahkan No Layanan yang terhubung dengan data
 * layanan, fungsinya untuk merubah no layanan dan Kode pelanggan agar tersinkron”
 * (kasus nyata: No. layanan pelanggan sudah diubah tetapi ID pelanggannya tidak).
 *
 * Satu input per layanan (`no_layanan_<id>`); **Kode pelanggan** ditampilkan
 * sebagai nilai yang mengikuti No. layanan **pertama** (layanan utama) —
 * `public/js/pelanggan-layanan.js` memperbarui pratinjaunya saat diketik.
 */
function blokNoLayanan(daftarLayanan, data) {
  const kodePelanggan = String((data && data.kode) || '');
  if (!daftarLayanan.length) {
    return `<div class="full"><div class="cache-note">${ui.icon('info', 15)}
      <span>Pelanggan ini belum punya layanan, jadi belum ada <strong>No. Layanan</strong> yang bisa diubah.
      Tambahkan layanan lewat menu <a href="?">Daftar Layanan</a> bila diperlukan.</span></div></div>`;
  }
  const utama = daftarLayanan[0];
  const baris = daftarLayanan.map((l, i) => {
    const id = `f-no_layanan_${l.id}`;
    return `<div class="full" data-no-layanan-wrap>
      <label class="fld"><span class="fld-label">No. Layanan${daftarLayanan.length > 1 ? ` — layanan ${i + 1}` : ''}</span>
        <input class="input mono" name="no_layanan_${l.id}" id="${id}" value="${ui.esc(l.kode || '')}"
          data-no-layanan="${i === 0 ? 'utama' : 'lain'}" autocomplete="off" required>
        <span class="fld-hint">Terhubung dengan layanan <strong class="mono">${ui.esc(l.kode || '-')}</strong>
          (status ${ui.esc(l.status || '-')}). Mengubah nomor ini <strong>ikut menyinkronkan kode pelanggan</strong>${i === 0 ? '' : ' hanya bila ini layanan pertama'}.</span>
      </label>
    </div>`;
  }).join('');
  return `${baris}
    <div class="full" data-kode-pelanggan-box>
      <label class="fld"><span class="fld-label">Kode pelanggan (ID)</span>
        <input class="input mono" id="f-kode_pelanggan" value="${ui.esc(kodePelanggan)}" readonly
          data-kode-pelanggan data-kode-utama="${ui.esc(utama.kode || '')}">
        <span class="fld-hint" data-kode-pelanggan-hint>Mengikuti <strong>No. layanan pertama</strong>
          (<span class="mono">${ui.esc(utama.kode || '-')}</span>) — berubah otomatis saat No. layanan disimpan.</span>
      </label>
    </div>`;
}

function formPelanggan(res, data = {}, error = '', dupHref = '') {
  const o = opts();
  const val = (k, d = '') => (data[k] == null ? d : data[k]);
  const base = res.locals.base;
  const isEdit = !!data.id;
  const daftarLayanan = isEdit
    ? db.prepare(`SELECT id, kode, status, jatuh_tempo, auto_isolir, maks_hari_isolir, isolir_tanggal, isolir_mulai, aksi_isolir
        FROM layanan WHERE pelanggan_id = ? ORDER BY id`).all(data.id)
    : [];
  const body = `
  ${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <form method="post" action="${base}/admin/pelanggan${isEdit ? '/' + data.id : ''}">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <div class="grid-3">
      <section class="card span-2">
        <header class="card-head"><div><h2>Data Pelanggan</h2><p>Identitas dan kontak</p></div></header>
        <div class="card-body">
          <div class="form-grid">
            ${ui.fld('Nama lengkap / usaha', ui.input('nama', val('nama'), { required: true }), '', 'full')}
            ${isEdit ? blokNoLayanan(daftarLayanan, data) : ''}
            ${ui.fld('Nomor identitas', ui.input('nomor_identitas', val('nomor_identitas')))}
            ${ui.fld('Jenis identitas', ui.select('jenis_identitas_id', o.identitas.map(x => [x.id, x.nama]), val('jenis_identitas_id'), { placeholder: '—' }))}
            ${ui.fld('Telepon / WhatsApp', ui.input('telepon', val('telepon'), { placeholder: '08xx' }))}
            ${ui.fld('Email', ui.input('email', val('email'), { type: 'email' }))}
            ${ui.fld('Jenis pelanggan', ui.select('jenis_pelanggan_id', o.jenis.map(x => [x.id, x.nama]), val('jenis_pelanggan_id'), { placeholder: '—' }))}
            ${ui.fld('Status pelanggan', ui.select('status_id', o.status.map(x => [x.id, x.nama]), val('status_id'), { placeholder: '—' }))}
            ${ui.fld('Mitra / reseller', ui.select('mitra_id', o.mitra.map(x => [x.id, x.nama]), val('mitra_id'), { placeholder: 'Tanpa mitra' }))}
            ${ui.fld('Tanggal daftar', ui.input('tanggal_daftar', val('tanggal_daftar', ui.today()), { type: 'date' }))}
            ${ui.fld('Alamat lengkap', ui.textarea('alamat', val('alamat'), { rows: 2 }), '', 'full')}
            <div class="full">${ui.lokasi({
    name: 'koordinat', value: val('koordinat'),
    hint: 'Klik <strong>Lokasi saya</strong> untuk mengisi dari GPS perangkat, atau tempel tautan Google Maps. Dipakai untuk peta pelanggan & jarak ODP.'
  })}</div>
            ${ui.fld('Biaya awal (Rp)', ui.input('biaya_awal', val('biaya_awal', 0), { type: 'number', min: 0 }),
    'Biaya pasang baru / biaya awal pelanggan — bisa dikirim lewat WhatsApp dengan variabel <span class="mono">{biayaawal}</span>.')}
            ${ui.fld('Keterangan biaya awal', ui.input('biaya_awal_ket', val('biaya_awal_ket'), { placeholder: 'cth. biaya pasang + kabel 50 m' }))}
            ${ui.fld('Catatan internal', ui.input('catatan', val('catatan')))} 
          </div>
        </div>
      </section>
      <section class="card">
        <header class="card-head"><div><h2>Jaringan</h2><p>Area & perangkat</p></div></header>
        <div class="card-body">
          <div class="stack">
            ${ui.fld('Area layanan', ui.select('area_id', o.area.map(a => [a.id, `${a.kode_area} — ${a.nama}`]), val('area_id'), { placeholder: 'Pilih area' }))}
            ${ui.fld('ODP', ui.select('odp_id', o.odp.map(x => [x.id, `${x.kode} · ${x.area || ''}`]), val('odp_id'), { placeholder: 'Belum ditentukan' }))}
            ${ui.fld('Media koneksi', ui.select('media_koneksi_id', o.media.map(x => [x.id, x.nama]), val('media_koneksi_id'), { placeholder: '—' }))}
            ${ui.checkbox('aktif', data.aktif == null ? true : !!data.aktif, 'Pelanggan aktif')}
          </div>
        </div>
      </section>
    </div>
    ${isEdit ? kartuIsolirPelanggan(data, daftarLayanan) : ''}
    ${!isEdit ? `<section class="card">
      <header class="card-head"><div><h2>Layanan Pertama</h2><p>Opsional — buat layanan internet sekaligus</p></div></header>
      <div class="card-body"><div class="form-grid cols-3">
        ${ui.fld('Paket', ui.select('paket_id', o.paket.map(p => [p.id, `${p.nama} — ${ui.rp(p.harga)}`]), data.paket_id, { placeholder: 'Tanpa layanan dulu' }))}
        ${ui.fld('Tarif bulanan', ui.input('tarif', data.tarif, { type: 'number', min: 0, placeholder: 'mengikuti paket' }))}
        ${ui.fld('Jatuh tempo (tanggal)', ui.input('jatuh_tempo', data.jatuh_tempo || getSetting('billing.jatuh_tempo_hari', '10'), { type: 'number', min: 1, max: 28 }))}
        ${ui.fld('PPPoE username', ui.input('pppoe_user', data.pppoe_user))}
        ${ui.fld('PPPoE password', ui.input('pppoe_pass', data.pppoe_pass))}
        ${ui.fld('Mikrotik', ui.select('mikrotik_id', o.mikrotik.map(x => [x.id, `${x.nama} (${x.host})`]), data.mikrotik_id, { placeholder: '—' }))}
      </div></div>
    </section>` : ''}
    <div class="form-actions">
      <button class="btn btn-primary" type="submit">${ui.icon('check', 16)} ${isEdit ? 'Simpan perubahan' : 'Simpan pelanggan'}</button>
      <a class="btn btn-ghost" href="${base}/admin/pelanggan">Batal</a>
    </div>
  </form>`;
  return ui.layoutAdmin(res, {
    title: isEdit ? 'Edit Pelanggan' : 'Pelanggan Baru',
    subtitle: isEdit ? data.nama : 'Daftarkan pelanggan & layanan',
    body,
    // Kunci “Aksi ke Router” = Change Profile saat status layanan isolir,
    // dan pratinjau kode pelanggan yang mengikuti No. layanan.
    script: isEdit
      ? `<script src="${base}/assets/js/aksi-isolir.js?v=${res.locals.assetVersion}"></script>
        <script src="${base}/assets/js/pelanggan-layanan.js?v=${res.locals.assetVersion}"></script>`
      : ''
  });
}

/* --------------------------------------------------------------- list */

r.get('/pelanggan', auth.guard('pelanggan'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const area = req.query.area || '';
  const status = req.query.status || '';
  const { page, size, offset } = util.pageInfo(req.query);
  // Filter periode pendaftaran (dipakai kartu “Pelanggan Baru” di dashboard).
  const daftar = String(req.query.daftar || '').trim();
  let where = ' WHERE 1=1'; const params = [];
  /* Pencarian satu kotak: nama, kode, telepon, alamat, no. layanan, dan
     **serial number (ONT)** milik pelanggan — supaya perangkat mudah dicari. */
  if (q) {
    const like = `%${q}%`;
    where += ` AND (p.nama LIKE ? OR p.kode LIKE ? OR p.telepon LIKE ? OR p.alamat LIKE ?
      OR EXISTS (SELECT 1 FROM layanan l WHERE l.pelanggan_id = p.id
        AND (l.serial_number LIKE ? OR l.kode LIKE ? OR l.pppoe_user LIKE ?)))`;
    params.push(like, like, like, like, like, like, like);
  }
  if (area) { where += ' AND p.area_id = ?'; params.push(area); }
  if (status) { where += ' AND p.status_id = ?'; params.push(status); }
  if (/^\d{4}-\d{2}$/.test(daftar)) { where += ' AND substr(p.tanggal_daftar,1,7) = ?'; params.push(daftar); }
  const total = db.prepare(`SELECT COUNT(*) AS c FROM pelanggan p${where}`).get(...params).c;
  const rows = db.prepare(`SELECT p.*, a.nama AS area_nama, a.kode_area, s.nama AS status_nama, s.warna AS status_warna,
      (SELECT COUNT(*) FROM layanan l WHERE l.pelanggan_id = p.id AND l.status = 'aktif') AS layanan_aktif,
      (SELECT COUNT(*) FROM layanan l WHERE l.pelanggan_id = p.id) AS layanan_total,
      (SELECT GROUP_CONCAT(l.serial_number, ', ') FROM layanan l WHERE l.pelanggan_id = p.id AND TRIM(COALESCE(l.serial_number,'')) <> '') AS serial_modem,
      (SELECT COUNT(*) FROM isolir_riwayat ir WHERE ir.pelanggan_id = p.id AND ir.jenis = 'isolir') AS jumlah_isolir,
      (SELECT COUNT(*) FROM pelanggan_akun pa WHERE pa.pelanggan_id = p.id AND pa.aktif = 1) AS akun_aktif,
      (SELECT COUNT(*) FROM pelanggan_akun pa WHERE pa.pelanggan_id = p.id) AS akun_total,
      (SELECT COALESCE(SUM(t.total - t.dibayar),0) FROM tagihan t WHERE t.pelanggan_id = p.id AND t.status IN ('belum','sebagian')) AS tunggakan
    FROM pelanggan p LEFT JOIN area a ON a.id = p.area_id LEFT JOIN status_pelanggan s ON s.id = p.status_id
    ${where} ORDER BY p.id DESC LIMIT ? OFFSET ?`).all(...params, size, offset);
  if (req.query.export === '1') {
    return util.csv(res, 'pelanggan.csv', ['Kode', 'Nama', 'Telepon', 'Email', 'Area', 'Status', 'Layanan aktif', 'Serial modem', 'Jumlah isolir', 'Akun portal', 'Tunggakan', 'Alamat'],
      rows.map(p => [p.kode, p.nama, p.telepon, p.email, p.area_nama || '', p.status_nama || '', p.layanan_aktif,
        p.serial_modem || '', p.jumlah_isolir, p.akun_aktif, p.tunggakan, p.alamat]));
  }
  const o = opts();
  const pages = Math.ceil(total / size);
  const body = `
  ${ui.toolbar(`
    <form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama, kode, telepon, no. layanan, serial ONT…" style="min-width:250px" autocomplete="off">
      <select class="input" name="area"><option value="">Semua area</option>${o.area.map(a => `<option value="${a.id}"${String(area) === String(a.id) ? ' selected' : ''}>${ui.esc(a.nama)}</option>`).join('')}</select>
      <select class="input" name="status"><option value="">Semua status</option>${o.status.map(s => `<option value="${s.id}"${String(status) === String(s.id) ? ' selected' : ''}>${ui.esc(s.nama)}</option>`).join('')}</select>
      <button class="btn btn-ghost" type="submit">${ui.icon('filter', 15)} Filter</button>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/pelanggan">Reset</a>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/pelanggan?export=1&q=${encodeURIComponent(q)}${daftar ? `&daftar=${encodeURIComponent(daftar)}` : ''}${area ? `&area=${encodeURIComponent(area)}` : ''}${status ? `&status=${encodeURIComponent(status)}` : ''}">${ui.icon('download', 15)} Export CSV</a>
      <a class="btn btn-primary" href="${res.locals.base}/admin/pelanggan/baru">${ui.icon('plus', 16)} Pelanggan</a>
    </form>`)}
  ${daftar ? `<div class="alert info">${ui.icon('filter', 17)}<span>Menampilkan pelanggan yang terdaftar pada
    <strong>${ui.periodeLabel(daftar)}</strong> (${ui.num(total)} pelanggan).
    <a href="${res.locals.base}/admin/pelanggan">Tampilkan semua pelanggan</a></span></div>` : ''}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Total pelanggan', ui.num(total), { icon: 'users', color: '#0ea5e9' })}
    ${ui.statCard('Aktif', ui.num(db.prepare('SELECT COUNT(*) AS c FROM pelanggan WHERE aktif=1').get().c), { icon: 'check', color: '#22c55e' })}
    ${ui.statCard('Pendaftar baru', ui.num(db.prepare("SELECT COUNT(*) AS c FROM pendaftar WHERE status='baru'").get().c), { icon: 'mail', color: '#f59e0b', foot: `<a href="${res.locals.base}/admin/pendaftar">Tinjau pendaftar →</a>` })}
    ${ui.statCard('Total tunggakan', ui.rp(db.prepare("SELECT COALESCE(SUM(total-dibayar),0) AS v FROM tagihan WHERE status IN ('belum','sebagian')").get().v), { icon: 'receipt', color: '#ef4444' })}
  </div>
  <section class="card"><div class="card-body flush">
    ${ui.tabel([
      { label: 'Pelanggan' }, { label: 'Kontak' }, { label: 'Area' }, { label: 'Serial Modem' },
      { label: 'Layanan' }, { label: 'Isolir', cls: 'num' }, { label: 'Akun Login' }, { label: 'Status' },
      { label: 'Tunggakan', cls: 'num' }, { label: '', cls: 'act-cell' }
    ], rows.map(p => ({ cells: [
      { html: `<a href="${res.locals.base}/admin/pelanggan/${p.id}"><strong>${ui.esc(p.nama)}</strong></a><span class="sub mono">${ui.esc(p.kode)}</span>` },
      { html: `${ui.esc(p.telepon || '-')}<span class="sub">${ui.esc(p.email || '')}</span>` },
      { html: p.area_nama ? `${ui.esc(p.area_nama)}<span class="sub mono">${ui.esc(p.kode_area)}</span>` : '-' },
      { html: p.serial_modem ? `<span class="mono small">${ui.esc(p.serial_modem)}</span>` : '<span class="muted small">belum ada</span>' },
      { html: `${p.layanan_aktif} aktif<span class="sub">${p.layanan_total} terdaftar</span>` },
      { html: p.jumlah_isolir
        ? `<a class="num-link" href="${res.locals.base}/admin/pelanggan/${p.id}/isolir" title="Lihat semua data isolir">${p.jumlah_isolir}×</a>`
        : '<span class="muted">0</span>', cls: 'num' },
      { html: p.akun_aktif
        ? ui.badge(`${p.akun_aktif} Aktif`, 'green')
        : (p.akun_total ? ui.badge('Nonaktif', 'slate') : ui.badge('Belum ada', 'slate')) },
      { html: p.status_nama ? ui.badge(p.status_nama, p.status_warna || 'slate') : '-' },
      { html: ui.rp(p.tunggakan), cls: 'num' },
      { html: `<div class="acts">
        <a class="act" href="${res.locals.base}/admin/pelanggan/${p.id}" title="Detail pelanggan">${ui.icon('eye', 15)}</a>
        <a class="act" href="${res.locals.base}/admin/pelanggan/${p.id}/edit" title="Edit pelanggan">${ui.icon('edit', 15)}</a>
        <form method="post" action="${res.locals.base}/admin/pelanggan/${p.id}/cek-koneksi" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <button class="act" type="submit" title="Cek koneksi ke Mikrotik">${ui.icon('plug', 15)}</button></form>
        <button class="act" type="button" title="Kirim pesan WhatsApp (pilih template)" data-wa-kirim
          data-entitas="pelanggan" data-id="${p.id}" data-nama="${ui.esc(p.nama)}" data-nomor="${ui.esc(p.telepon || '')}"
          data-label="${ui.esc(p.kode)} — ${ui.esc(p.nama)}" data-kembali="/admin/pelanggan">${ui.icon('chat', 15)}</button>
        <a class="act danger" href="${res.locals.base}/admin/pelanggan/${p.id}/hapus" title="Hapus pelanggan & data terkait">${ui.icon('trash', 15)}</a>
      </div>`, cls: 'act-cell' }
    ] })), { empty: 'Belum ada pelanggan. Tambahkan pelanggan pertama Anda.' })}
    ${ui.pager(res, '/admin/pelanggan', page, pages, { q, area, status, daftar })}
  </div></section>
  ${ui.modalKirimWa(res)}`;
  res.send(ui.layoutAdmin(res, {
    title: 'Data Pelanggan',
    subtitle: daftar ? `${ui.num(total)} pelanggan terdaftar pada ${ui.periodeLabel(daftar)}` : `${ui.num(total)} pelanggan terdaftar`,
    body,
    script: `<script src="${res.locals.base}/assets/js/kirim-wa.js?v=${res.locals.assetVersion}"></script>`
  }));
});

r.get('/pelanggan/baru', auth.guard('pelanggan'), (req, res) => {
  /* `?dari=pasang-baru` = pengguna masuk dari tombol “Tiket Pasang Baru”.
     Form-nya SAMA dengan tambah pelanggan baru; menyimpan otomatis membuat
     tiket pasang baru yang tampil di dashboard monitoring. */
  res.send(formBaru.formPelangganBaru(res, {
    tanggal_daftar: ui.today(),
    paket_id: req.query.paket,
    mikrotik_id: req.query.router,
    dari_pasang: String(req.query.dari || '') === 'pasang-baru' ? 1 : 0
  }));
});


/**
 * **Buat pelanggan baru (+ layanan pertama)** — satu jalur untuk form web,
 * impor Excel massal (`src/lib/pelanggan-impor.js`), dan pemanggil lain.
 *
 * Sebelumnya seluruh logika hidup di dalam handler `POST /admin/pelanggan`
 * sehingga hanya bisa dipakai lewat HTTP. Sekarang dipisah ke fungsi ini agar
 * impor massal memakai aturan yang **persis sama**: nomor layanan dari kode
 * area, kode unik per paket, validasi ODP/ODC, sinkron serial ONT ke stok,
 * tiket pasang baru otomatis, promo, tagihan pertama, dan aksi ke router.
 *
 * @param {object} b nilai form (nama field = name pada form pelanggan baru)
 * @param {{req?:object, aktor?:string}} opts `req` untuk audit/CSRF konteks;
 *        `aktor` nama petugas yang dicatat (dipakai impor Excel).
 * @returns {Promise<{ok:boolean, pesan:string, dupHref?:string,
 *                    pelangganId?:number, layananId?:number|null, kode?:string}>}
 */
async function buatPelangganBaru(b, opts = {}) {
  const req = opts.req || null;
  const aktor = String(opts.aktor || (req && req.user ? req.user.nama : '') || 'Sistem');
  const gagal = (pesan, dup) => ({ ok: false, pesan, dupHref: dup || '' });

  if (!String(b.nama || '').trim()) return gagal('Nama pelanggan wajib diisi.');

  /* ------------------------------- tolak data yang sudah dipakai
     No WhatsApp / email / nomor identitas / kode pelanggan tidak boleh sama dengan
     data lain. Pesannya menyebut data yang sudah ada + tautan ke datanya. */
  const duplikat = require('../lib/duplikat');
  /* Field “No. Layanan” pada form = kode layanan; periksa terhadap data layanan
     lebih dulu supaya pesannya tepat (“No. layanan … sudah digunakan”). */
  if (String(b.kode || '').trim()) {
    const dupKodeLayanan = duplikat.cek({
      tabel: 'layanan', kolom: 'kode', nilai: b.kode, label: 'No. layanan', jenis: 'kode',
      href: (r2) => `/admin/layanan/${r2.id}`
    });
    if (dupKodeLayanan) return gagal(dupKodeLayanan.pesan, dupKodeLayanan.href);
  }
  // `kode` pelanggan diturunkan dari No. layanan → tidak diperiksa terpisah.
  const bentrok = duplikat.periksa('pelanggan', b, { href: null, lewati: ['kode'] });
  if (bentrok) return gagal(bentrok.pesan, bentrok.href);
  // Nomor WA juga tidak boleh sama dengan nomor akun portal pelanggan lain.
  if (String(b.telepon || '').trim()) {
    const akunWa = duplikat.cek({
      tabel: 'users', kolom: 'telepon', nilai: b.telepon, label: 'No WhatsApp', jenis: 'telepon',
      href: (r) => `/admin/pengguna/${r.id}/edit`
    });
    if (akunWa) return gagal(`${akunWa.pesan} (dipakai akun pengguna aplikasi)`, akunWa.href);
  }

  /* ------------------------------------------------ validasi port ODP */
  const odpId = util.toInt(b.odp_id) || null;
  const portOdp = util.toInt(b.port_odp) || null;
  if (odpId && portOdp) {
    const odp = db.prepare('SELECT * FROM odp WHERE id = ?').get(odpId);
    if (!odp) return gagal('ODP tidak ditemukan.');
    const kapasitas = Number(odp.kapasitas || odp.port_total || 0);
    if (kapasitas && portOdp > kapasitas) return gagal(`Port ${portOdp} melebihi kapasitas ODP ${odp.kode} (${kapasitas} port).`);
    const bentrok = db.prepare(`SELECT l.kode, p.nama FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
      WHERE l.odp_id = ? AND l.port_odp = ?`).get(odpId, portOdp);
    if (bentrok) return gagal(`Port ODP ${portOdp} pada ${odp.kode} sudah dipakai ${bentrok.nama} (${bentrok.kode}). Pilih port lain.`);
  }

  /* ------------------------ akun login pelanggan (role `pelanggan`)
     Password diisi MANUAL di form pelanggan baru. Akun dibuat sebagai pengguna
     aplikasi dengan role `pelanggan` yang tertaut ke pelanggan ini, sehingga
     pelanggan bisa masuk ke Portal Pelanggan memakai username + password itu. */
  const akunSandi = String(b.akun_password || '');
  const akunUser = String(b.akun_username || '').trim();
  if (akunSandi || akunUser) {
    if (akunSandi.length < 6) return gagal('Password akun pelanggan minimal 6 karakter.');
    if (akunUser && !/^[A-Za-z0-9._-]{3,32}$/.test(akunUser)) {
      return gagal('Username akun pelanggan 3–32 karakter: huruf, angka, titik, garis bawah, atau tanda hubung.');
    }
    if (akunUser) {
      const dupAkun = duplikat.cek({
        tabel: 'users', kolom: 'username', nilai: akunUser, label: 'Username akun', jenis: 'kode',
        href: (r2) => `/admin/pengguna/${r2.id}/edit`
      });
      if (dupAkun) return gagal(dupAkun.pesan, dupAkun.href);
    }
  }

  const paket = b.paket_id ? db.prepare('SELECT * FROM paket WHERE id = ?').get(b.paket_id) : null;

  /* ------------------------------------------- validasi ODC ↔ ODP */
  const odcId = util.toInt(b.odc_id) || null;
  if (odcId && odpId) {
    const odp = db.prepare('SELECT * FROM odp WHERE id = ?').get(odpId);
    if (odp && odp.odc_id && String(odp.odc_id) !== String(odcId)) {
      return gagal('ODP yang dipilih bukan bagian dari ODC tersebut. Pilih ODP lain atau kosongkan ODC.');
    }
  }

  /* --------------------------------- no. layanan mengikuti kode area */
  const areaRow = b.area_id ? db.prepare('SELECT * FROM area WHERE id = ?').get(b.area_id) : null;
  const prefix = kodeLib.prefixArea(areaRow && areaRow.kode_area);
  let kodeLayanan = String(b.kode || '').trim();
  if (!kodeLayanan) {
    const saran = kodeLib.kodeBerikut(b.area_id);
    kodeLayanan = saran.ok ? saran.kode : kodeLib.kodeBerikutPrefix(prefix);
  } else if (!new RegExp(`^${prefix}`, 'i').test(kodeLayanan) && paket) {
    // nomor manual yang tidak berawalan area tetap diterima, tetapi diberi catatan
    b._kodeCatatan = `No. layanan ${kodeLayanan} tidak memakai awalan area (${prefix}).`;
  }
  if (db.prepare('SELECT id FROM layanan WHERE kode = ?').get(kodeLayanan)) {
    return gagal(`No. layanan ${kodeLayanan} sudah dipakai layanan lain. Gunakan nomor lain.`);
  }

  /* -------------------------------------------------- kode unik layanan
   *
   * Penomoran dipisah **per paket** (permintaan pemilik aplikasi): paket
   * “Home 15 Mbps” melanjutkan nomornya sendiri (mis. terakhir 318 → 319),
   * paket lain punya urutan sendiri mulai dari 1. Nomor manual hanya ditolak
   * bila bentrok dengan layanan **pada paket yang sama**; isi 0 / kosong =
   * tetap dilanjutkan otomatis.
   */
  const kodeUnikAktif = String(b.kode_unik_aktif || '0') === '1';
  const paketIdKode = paket ? paket.id : (util.toInt(b.paket_id) || 0);
  let kodeUnik = 0;
  if (kodeUnikAktif) {
    const manual = util.toInt(b.kode_unik_manual);
    const dipakai = new Set(kodeLib.kodeUnikTerpakai(paketIdKode));
    if (manual > 999) {
      return gagal(`Kode unik ${manual} melebihi 999. Gunakan 1–999 atau isi 0 untuk nomor otomatis (${kodeLib.kodeUnikBerikut(paketIdKode)}).`);
    }
    if (manual > 0) {
      if (dipakai.has(manual)) {
        return gagal(`Kode unik ${manual} sudah dipakai layanan lain pada paket ${paket ? paket.nama : 'ini'}. `
          + `Gunakan nomor berikutnya (${kodeLib.kodeUnikBerikut(paketIdKode)}) atau isi 0 untuk otomatis.`);
      }
      kodeUnik = manual;
    } else {
      // Otomatis = MELANJUTKAN nomor terakhir pada paket ini (1 → 2 → 3 …).
      kodeUnik = kodeLib.kodeUnikBerikut(paketIdKode);
    }
  }

  /* ----------------------------------------------- data konfigurasi MT */
  const action = ['pilih', 'baru', 'sinkron'].includes(b.mt_action) ? b.mt_action : 'baru';
  const routerId = util.toInt(b.mikrotik_id) || null;
  const device = routerId ? db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(routerId) : null;

  let pppoeUser = String(b.pppoe_user || '').trim();
  let pppoePass = String(b.pppoe_pass || '').trim();
  let profileRouter = String(b.profile_router || '').trim() || 'default';
  let profilLabel = String(b.profil_label || '').trim() || profileRouter;

  if (action === 'pilih') {
    pppoeUser = String(b.pilih_user || '').trim();
    pppoePass = String(b.pilih_pass || '').trim();
    /* Field “Profil” dihapus dari form (sesuai permintaan); profil mengikuti user.
       Bila API mengirim profil eksplisit tetap dihormati agar integrasi lama jalan. */
    profileRouter = String(b.pilih_profile || b.pilih_profil || '').trim() || profileRouter;
    profilLabel = profileRouter;
    if (!pppoeUser) return gagal('Pilih user Mikrotik yang akan ditautkan (tab “Pilih User Mikrotik”).');
  }
  if (action === 'sinkron') {
    pppoeUser = String(b.sinkron_user || '').trim();
    if (b.sinkron_pass) pppoePass = String(b.sinkron_pass).trim();
    if (b.sinkron_profile) { profileRouter = String(b.sinkron_profile); profilLabel = profileRouter; }
    if (!pppoeUser) return gagal('Pilih user Mikrotik yang akan disinkronkan (tab “Sinkronisasi User”).');
  }

  /* ------------------------------------------------ simpan pelanggan */
  const kode = kodeLib.kodePelangganBaru(b.area_id);
  /* Nomor identitas: bila dikosongkan, dilanjutkan otomatis sesuai urutan
     (1, 2, 3, …) supaya penomoran pelanggan tidak berlubang. */
  const nomorIdentitas = String(b.nomor_identitas || '').trim() || kodeLib.nomorIdentitasBerikut();
  const info = db.prepare(`INSERT INTO pelanggan (kode, nama, nomor_identitas, jenis_identitas_id, jenis_pelanggan_id, status_id,
    telepon, email, alamat, area_id, odp_id, koordinat, media_koneksi_id, mitra_id, sales_id, tanggal_daftar, tanggal_lahir,
    biaya_awal, biaya_awal_ket, aktif, catatan, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    kode, b.nama, nomorIdentitas, b.jenis_identitas_id || null, b.jenis_pelanggan_id || null, b.status_id || null,
    b.telepon || '', b.email || '', b.alamat || '', b.area_id || null, odpId, b.koordinat || '',
    b.media_koneksi_id || null, b.mitra_id || null, b.sales_id || null,
    b.tanggal_daftar || ui.today(), b.tanggal_lahir || '',
    // Biaya awal (biaya pasang baru) — informasi pelanggan + variabel WA {biayaawal}.
    Math.max(0, util.toInt(b.biaya_awal)), String(b.biaya_awal_ket || '').slice(0, 200),
    b.aktif ? 1 : 0, b.catatan || '', nowISO());
  const id = info.lastInsertRowid;
  let msg = `Pelanggan ${b.nama} ditambahkan (${kode}).`;

  /* Akun pengguna aplikasi (role `pelanggan`) — dibuat hanya bila password diisi.
     Username bawaan = No. Layanan. Gagal membuat akun TIDAK membatalkan data
     pelanggan; alasannya disebutkan di pesan. */
  if (akunSandi) {
    const buatAkun = akunPortal.buatAkunPengguna({
      pelangganId: id, username: akunUser || kodeLayanan, password: akunSandi,
      nama: b.nama, email: b.email, telepon: b.telepon
    });
    msg += buatAkun.ok ? ` ${buatAkun.message}` : ` Akun pelanggan tidak dibuat: ${buatAkun.message}`;
  }

  if (!paket) {
    if (req) auth.audit(req, 'tambah pelanggan', 'pelanggan', id, `${b.nama} (${kode}) tanpa layanan`);
    return { ok: true, pesan: msg, pelangganId: id, kode, layananId: null };
  }

  /* -------------------------------------------------- buat layanan */
  const layananKode = kodeLayanan;
  // User Mikrotik kosong → diisi otomatis SAMA dengan no. layanan.
  if (!pppoeUser) pppoeUser = layananKode;
  // Kata sandi router: 8 angka acak (permintaan pemilik aplikasi).
  if (!pppoePass) pppoePass = String(Math.floor(10000000 + Math.random() * 90000000));

  const modeUser = b.mode_user === 'hotspot' ? 'hotspot' : 'pppoe';
  const tipeIp = b.tipe_ip === 'static' ? 'static' : 'dhcp';
  const bulanJatuhTempo = b.bulan_jatuh_tempo === 'bulan-berikutnya' ? 'bulan-berikutnya' : 'sesuai-periode';
  const penyesuaian = b.penyesuaian_jatuh_tempo === 'menyesuaikan' ? 'menyesuaikan' : 'tetap';
  /* Status layanan: bila admin memilih **Status pelanggan = Isolir** (mis. memindahkan
     pelanggan yang sudah diisolir), layanan dibuat langsung berstatus `isolir` dan aksi
     ke router WAJIB **change-profile → profil isolir (EXPIRED)** — permintaan pemilik
     aplikasi, aturannya satu sumber di `lib/isolir.aksiUntuk()` + `profilIsolir()`. */
  const isolirLib = require('../lib/isolir');
  const statusPelangganRow = b.status_id
    ? db.prepare('SELECT * FROM status_pelanggan WHERE id = ?').get(util.toInt(b.status_id))
    : null;
  const isolirDiminta = !!statusPelangganRow && /^isolir/i.test(String(statusPelangganRow.nama || '').trim());
  const statusLayanan = isolirDiminta ? 'isolir' : (b.aktif ? 'aktif' : 'pending');
  const aksiIsolir = isolirDiminta
    ? 'change-profile'
    : (['change-profile', 'disable-pppoe', 'putus-sesi'].includes(b.aksi_isolir) ? b.aksi_isolir : 'change-profile');

  const oltId = util.toInt(b.olt_id) || null;

  /* --------------------------- BULAN PERTAMA JADWAL ISOLIR (permintaan pemilik)
     Pelanggan baru mendapat **satu bulan penuh** dulu: pasang 16 Nov dengan
     Tanggal Isolir 16 → isolir pertama **16 Des** (bukan 16 Nov).
     Pengecualian: bila **“Buat Tagihan Saat Simpan”** dicentang, tagihan periode
     berjalan sudah dibuat saat menyimpan → jadwal isolir memakai aturan lama
     (bulan berjalan), karena pelanggan memang sudah ditagih sekarang. */
  const isolirHariBaru = Math.min(31, Math.max(0, util.toInt(b.isolir_tanggal)));
  const bulanPasang = isolirLib.periodeDariTanggal(b.tanggal_daftar || ui.today());
  const isolirMulai = (isolirHariBaru >= 1 && isolirHariBaru <= 31
    && !b.buat_tagihan_saat_simpan && bulanPasang)
    ? isolirLib.bulanBerikut(bulanPasang)
    : '';

  const layananInfo = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, area_id, odp_id, odc_id, port_odp, alamat, koordinat,
      tarif, diskon, tanggal_aktif, jatuh_tempo, status, pppoe_user, pppoe_pass, mikrotik_id, profile_router, profil_label,
      kode_unik, kode_unik_aktif, kode_unik_manual, mode_user, tipe_ip, local_address, remote_address, mac_address,
      billing_tipe, bulan_jatuh_tempo, penyesuaian_jatuh_tempo, ppn, kirim_tagihan, buat_tagihan_saat_simpan, catatan_item,
      auto_isolir, maks_hari_isolir, isolir_tanggal, isolir_mulai, aksi_isolir, serial_number, olt_id, olt_port,
      device_id, acs_id, ip_statis, nama_hub, port_hub)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    layananKode, id, paket.id, b.area_id || null, odpId, odcId, portOdp, b.alamat || '', b.koordinat || '',
    util.toInt(b.tarif) || paket.harga, util.toInt(b.diskon), b.tanggal_daftar || ui.today(),
    util.toInt(b.jatuh_tempo) || ui.jatuhTempoDefault(), statusLayanan, pppoeUser, pppoePass, routerId, profileRouter, profilLabel,
    kodeUnik, kodeUnikAktif ? 1 : 0, util.toInt(b.kode_unik_manual), modeUser, tipeIp,
    b.local_address || '', b.remote_address || '', b.mac_address || '',
    b.billing_tipe === 'prabayar' ? 'prabayar' : 'pascabayar', bulanJatuhTempo, penyesuaian,
    b.ppn === '1' ? 1 : 0, b.kirim_tagihan === '0' ? 0 : 1, b.buat_tagihan_saat_simpan ? 1 : 0, b.catatan_item || '',
    (b.auto_isolir == null ? 1 : (b.auto_isolir === '1' ? 1 : 0)), util.toInt(b.maks_hari_isolir),
    // Tanggal isolir = hari tetap setiap bulan (1–31); 0 = pakai maks hari isolir.
    isolirHariBaru, isolirMulai, aksiIsolir,
    b.serial_number || '', oltId, b.olt_port || '', b.device_id || '', util.toInt(b.acs_id) || null,
    tipeIp === 'static' ? (b.remote_address || '') : '',
    String(b.nama_hub || '').trim().slice(0, 60), String(b.port_hub || '').trim().slice(0, 20));
  const layananId = layananInfo.lastInsertRowid;
  msg += ` Layanan ${layananKode} dibuat.`;
  if (isolirDiminta) {
    msg += ` Status layanan disetel ISOLIR (Status pelanggan = ${statusPelangganRow.nama});`
      + ` aksi ke router: Change Profile (profil ${isolirLib.profilIsolir()}).`;
    // Jejak isolir pertama (angka “Jumlah isolir” konsisten dengan kejadian nyata).
    try {
      require('../lib/isolir-riwayat').catat({
        layanan: db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId),
        jenis: 'isolir',
        alasan: 'Pelanggan baru dibuat dengan status Isolir',
        profil: isolirLib.profilIsolir(), hasil: device ? 'aksi ke router dijalankan saat simpan' : 'tanpa router',
        user: aktor
      });
    } catch (e) { /* riwayat opsional — jangan batalkan simpan */ }
  }

  /* ------------------------ kode pelanggan = nomor layanan (bukan PLG/…) */
  if (kodeLayanan && kodeLayanan !== kode) {
    try {
      db.prepare('UPDATE pelanggan SET kode = ? WHERE id = ?').run(kodeLayanan, id);
      msg += ` Kode pelanggan memakai No. layanan ${kodeLayanan}.`;
    } catch (err) {
      // Kode sudah dipakai pelanggan lain (data lama) → tetap pakai kode sementara.
      msg += ` Kode pelanggan tetap ${kode} karena ${kodeLayanan} sudah dipakai pelanggan lain.`;
    }
  }

  if (odpId) {
    db.prepare("UPDATE odp SET terpakai = (SELECT COUNT(*) FROM layanan WHERE odp_id = odp.id AND status = 'aktif') WHERE id = ?").run(odpId);
  }

  /* ------------------------------------------- sinkron serial ↔ stok ONT */
  if (b.serial_number) {
    const layananRow = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
    const hasil = ontStok.pasangSerial(layananRow, b.serial_number, aktor);
    if (!hasil.ok) {
      // batalkan seluruh penyimpanan agar stok & data tidak setengah jadi
      db.prepare('DELETE FROM layanan WHERE id = ?').run(layananId);
      db.prepare('DELETE FROM pelanggan WHERE id = ?').run(id);
      return gagal(hasil.message);
    }
    if (hasil.item) db.prepare('UPDATE layanan SET item_ont_id = ? WHERE id = ?').run(hasil.item.id, layananId);
    // Jejak pemasangan modem pertama (dipakai panel Serial Number Modem).
    try {
      modem.catatPasang({
        pelangganId: id, layananId, serial: b.serial_number,
        itemId: hasil.item ? hasil.item.item_id || hasil.item.id : null,
        user: aktor, alasan: 'Pemasangan baru'
      });
    } catch (e) { /* riwayat opsional */ }
    msg += ' ' + hasil.message;
  }

  /* ------------------------------------------------- promo (opsional)
     Bila admin memilih promo di form pelanggan baru, promo langsung diterapkan ke
     layanan yang baru dibuat dengan tanggal mulai manual (`promo_mulai`). */
  if (b.promo_id) {
    try {
      const outPromo = require('../lib/promo').terapkan({
        promo_id: util.toInt(b.promo_id),
        layanan_id: layananId,
        mulai: b.promo_mulai || b.tanggal_daftar || ui.today(),
        user: aktor
      });
      msg += outPromo.ok ? ` ${outPromo.message}` : ` Promo tidak diterapkan: ${outPromo.message}`;
    } catch (err) {
      msg += ` Promo gagal diterapkan: ${err.message}`;
    }
  }

  /* ------------------------- pesan otomatis setelah layanan pasang baru
     Dikendalikan centang pada kartu “Kirim WhatsApp Setelah Simpan”:
       • kirim_wa_pelanggan → template data pelanggan (ke pelanggan)
       • kirim_wa_grup      → template pasang baru grup (ke ID grup tujuan Pasang Baru)
     Kegagalan pengiriman TIDAK membatalkan data pelanggan yang sudah tersimpan. */
  try {
    const notif = require('../lib/notif');
    // `wa_form` menandai request datang dari form pelanggan baru (punya centang).
    // Tanpa penanda itu (API/pemanggil lain), pengiriman mengikuti setelan
    // Otomatis Kirim di WhatsApp → Template Pesan.
    const dariForm = String(b.wa_form || '') === '1';
    const waOpts = dariForm
      ? {
        pelanggan: String(b.kirim_wa_pelanggan || '0') === '1' ? '1' : '0',
        grup: String(b.kirim_wa_grup || '0') === '1' ? '1' : '0'
      }
      : {};
    /* Kredensial akun pelanggan yang baru dibuat ikut dikirim pada pesan ke
       PELANGGAN saja (variabel {username} / {password}) — tidak pernah ke grup. */
    if (akunSandi) { waOpts.password = akunSandi; waOpts.username = akunUser || layananKode; }
    const outWa = await notif.eventLayananBaru(id, layananId, waOpts);
    if (outWa && outWa.message && !outWa.dilewati) msg += ' WA: ' + outWa.message;
  } catch (err) {
    msg += ' WA gagal: ' + err.message;
  }

  /* ------------------------------------------------ aksi ke router */
  if (device && pppoeUser) {
    try {
      if (action === 'pilih') {
        const secrets = await mikrotik.pppSecrets(device);
        const ada = secrets.find(x => x.name === pppoeUser);
        if (ada) {
          db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ?, profile_router = ? WHERE id = ?')
            .run('ok', nowISO(), `User ${pppoeUser} ditautkan (sudah ada di router)`, ada.profile || profileRouter, layananId);
          msg += ` User ${pppoeUser} ditautkan ke router ${device.nama}.`;
        } else {
          db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?')
            .run('gagal', nowISO(), `User ${pppoeUser} tidak ditemukan di router`, layananId);
          msg += ` Catatan: user ${pppoeUser} tidak ditemukan di router.`;
        }
      } else {
        /* Mode “Sinkronisasi User” tanpa isian “Kata Sandi baru” berarti kata
           sandi TIDAK diubah. Tanpa flag `tanpaSandi`, `pppoePass` (yang berisi
           8 angka acak dari tab “Buat User Baru”) akan menimpa sandi pelanggan
           di router sehingga pelanggan tidak bisa konek. */
        const adaSandiBaru = String(b.sinkron_pass == null ? '' : b.sinkron_pass).trim() !== '';
        /* Layanan berstatus isolir → profil yang dipasang di router adalah profil
           isolir (EXPIRED). Profil langganan tetap tersimpan di `layanan.profile_router`
           sehingga saat tagihan lunas `aktifkanSatu()` mengembalikannya. */
        const profilKeRouter = isolirDiminta ? isolirLib.profilIsolir() : profileRouter;
        const out = await mikrotik.upsertSecret(device, {
          name: pppoeUser, password: pppoePass, profile: profilKeRouter,
          // isolir memakai profil EXPIRED (secret tetap aktif), pending = dinonaktifkan.
          disabled: statusLayanan === 'pending',
          tanpaSandi: action === 'sinkron' && !adaSandiBaru
        });
        db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?')
          .run(out.ok ? 'ok' : 'gagal', nowISO(), String(out.message || '').slice(0, 300), layananId);
        msg += out.ok
          ? ` ${action === 'sinkron' ? 'Sinkronisasi' : 'Pembuatan'} user ${pppoeUser} di ${device.nama}: ${out.message}`
          : ` Sinkron gagal: ${out.message}`;
      }
    } catch (err) {
      db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?')
        .run('gagal', nowISO(), String(err.message).slice(0, 300), layananId);
      msg += ` Sinkron gagal: ${err.message}`;
    }
  }

  /* ------------------------------------------------- tagihan pertama
   *
   * **“Buat Tagihan Saat Simpan” adalah SATU-SATUNYA pemicu invoice pertama**
   * (permintaan pemilik aplikasi):
   *   • DICENTANG  → invoice periode BERJALAN dibuat + jadwal isolir bulan
   *     berjalan aktif (pasang 16 Nov, Tanggal Isolir 16 → invoice 16 Nov &
   *     isolir 16 Nov bila belum lunas);
   *   • TIDAK dicentang → TIDAK ada invoice dan TIDAK ada isolir di bulan
   *     berjalan; invoice & isolir pertama jatuh di bulan berikutnya
   *     (`layanan.isolir_mulai`, lihat blok di atas).
   *
   * “Kirim Tagihan” hanya menentukan apakah invoice yang (baru) dibuat itu
   * dikirim ke WhatsApp pelanggan — ia TIDAK lagi membuat invoice sendiri
   * (dulu `kirim_tagihan=1` ikut membuat invoice sehingga pelanggan yang tidak
   * dicentang pun tetap ditagih & terisolir di bulan berjalan).
   */
  const kirimTagihan = String(b.kirim_tagihan) === '1';
  const buatTagihanSekarang = !!b.buat_tagihan_saat_simpan;
  if (buatTagihanSekarang) {
    const layananRow = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
    const periode = ui.periodeSekarang();
    const hasil = billing.buatTagihan(layananRow, periode, {});
    let tagihanId = hasil.ok ? hasil.id : null;
    if (hasil.ok) {
      msg += ` Invoice ${hasil.nomor} dibuat (${ui.rp(hasil.total)}).`;
    } else if (hasil.reason === 'sudah ada' && hasil.id) {
      tagihanId = hasil.id;
      msg += ' Invoice periode ini sudah ada.';
    } else {
      msg += ` Tagihan tidak dibuat: ${hasil.reason || 'gagal'}.`;
    }
    if (kirimTagihan && tagihanId) {
      try {
        // Tanpa `ref` tambahan: kunci dedupe = tagihan-<id> sehingga invoice yang
        // sama tidak pernah dikirimi pesan WhatsApp dua kali dari jalur mana pun.
        const out = await require('../lib/notif').eventTagihanBaru(tagihanId, { paksa: true });
        if (out && out.message) msg += ` Tagihan dikirim ke pelanggan: ${out.message}`;
      } catch (err) {
        msg += ` Tagihan gagal dikirim: ${err.message}`;
      }
    }
    /* Sebutkan jadwal isolir yang berlaku agar tidak perlu menebak. */
    const rowIso = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
    const jadwalIso = rowIso ? isolirLib.tanggalIsolirLayanan(rowIso, ui.today()) : '';
    if (jadwalIso) {
      msg += Number(rowIso.auto_isolir) === 1
        ? ` Jadwal isolir bulan berjalan aktif: ${ui.tgl(jadwalIso)} bila tagihan belum lunas.`
        : ` Auto Isolir = Tidak, jadi tidak ada isolir otomatis untuk layanan ini.`;
    }
  } else {
    msg += ' Tanpa invoice sekarang (Buat Tagihan Saat Simpan tidak dicentang) —'
      + ' invoice & isolir pertama berlaku bulan berikutnya.';
  }

  /* --------------------------------- tiket pasang baru otomatis
     Pelanggan baru yang langsung punya layanan otomatis mendapat tiket kategori
     `pemasangan` yang tertaut ke pelanggan + layanan ini, sehingga langsung
     tampil di dashboard Monitoring Tiket Pasang Baru (Gangguan & Tiket).
     Gagal membuat tiket tidak membatalkan data pelanggan yang sudah tersimpan. */
  try {
    const tiketPasang = require('../lib/tiket-pasang');
    const out = tiketPasang.buatOtomatis({
      pelangganId: id, layananId, oleh: aktor, sumber: 'admin',
      catatan: b.biaya_awal ? `Biaya awal: Rp ${util.toInt(b.biaya_awal)}` : ''
    });
    if (out && out.dibuat) msg += ` ${out.message} Pantau di Gangguan & Tiket → Tiket Pasang Baru.`;
    else if (out && out.dilewati) msg += ` Tiket pasang baru tidak dibuat: ${out.message}`;
  } catch (err) {
    msg += ` Tiket pasang baru gagal dibuat: ${err.message}`;
  }

  if (req) auth.audit(req, 'tambah pelanggan', 'pelanggan', id,
    `${b.nama} (${kode}) · layanan ${layananKode} · router ${device ? device.nama : '-'} · aksi ${action}`);
  util.logIntegrasi('sistem', 'tambah pelanggan', 'ok', `${kode} / ${layananKode}`, '', 0);
  return { ok: true, pesan: msg, pelangganId: id, kode, layananId };
}


r.post('/pelanggan', auth.guard('pelanggan'), async (req, res) => {
  const out = await buatPelangganBaru(req.body, { req });
  if (!out.ok) return res.send(formBaru.formPelangganBaru(res, req.body, out.pesan, out.dupHref || ''));
  return auth.go(res, `/admin/pelanggan/${out.pelangganId}`, out.pesan);
});

/* ------------------------------------------------------------- detail */

r.get('/pelanggan/:id', auth.guard('pelanggan'), async (req, res) => {
  const p = db.prepare(`SELECT p.*, a.nama AS area_nama, a.kode_area, s.nama AS status_nama, s.warna AS status_warna,
      jp.nama AS jenis_nama, ji.nama AS identitas_nama, m.nama AS media_nama, mi.nama AS mitra_nama, o.kode AS odp_kode
    FROM pelanggan p LEFT JOIN area a ON a.id=p.area_id LEFT JOIN status_pelanggan s ON s.id=p.status_id
    LEFT JOIN jenis_pelanggan jp ON jp.id=p.jenis_pelanggan_id LEFT JOIN jenis_identitas ji ON ji.id=p.jenis_identitas_id
    LEFT JOIN media_koneksi m ON m.id=p.media_koneksi_id LEFT JOIN mitra mi ON mi.id=p.mitra_id
    LEFT JOIN odp o ON o.id=p.odp_id WHERE p.id=?`).get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const layanan = db.prepare(`SELECT l.*, pk.nama AS paket_nama, pk.kecepatan_down, pk.kecepatan_up, o.kode AS odp_kode,
      c.kode AS odc_kode, a2.nama AS area_nama, m2.nama AS router_nama, m2.host AS router_host, m2.port AS router_port
    FROM layanan l LEFT JOIN paket pk ON pk.id=l.paket_id LEFT JOIN odp o ON o.id=l.odp_id
    LEFT JOIN odc c ON c.id = l.odc_id LEFT JOIN area a2 ON a2.id = l.area_id
    LEFT JOIN mikrotik m2 ON m2.id = l.mikrotik_id
    WHERE l.pelanggan_id=? ORDER BY l.id`).all(p.id);
  const layananUtama = layanan[0] || null;
  const konek = layananUtama
    ? await koneksi.cek(layananUtama, { force: req.query.fresh === '1' })
    : { status: 'tanpa-user', online: false, keterangan: 'Pelanggan belum punya layanan.' };
  if (layananUtama && req.query.fresh === '1') koneksi.simpanStatus(layananUtama.id, konek);
  const infoIsolir = layananUtama ? koneksi.alasanIsolir(layananUtama) : { alasan: [], belumLunas: 0, totalTunggakan: 0 };
  const tagihan = db.prepare('SELECT * FROM tagihan WHERE pelanggan_id=? ORDER BY periode DESC LIMIT 12').all(p.id);
  const tiket = db.prepare('SELECT * FROM tiket WHERE pelanggan_id=? ORDER BY id DESC LIMIT 8').all(p.id);
  const pemakaian = db.prepare(`SELECT pm.*, l.kode FROM pemakaian pm JOIN layanan l ON l.id=pm.layanan_id
    WHERE l.pelanggan_id=? ORDER BY pm.periode DESC LIMIT 8`).all(p.id);
  const tunggakan = db.prepare("SELECT COALESCE(SUM(total-dibayar),0) AS v FROM tagihan WHERE pelanggan_id=? AND status IN ('belum','sebagian')").get(p.id).v;
  // Perangkat terpasang, akun portal, dan riwayat isolir (angka nyata dari tabel).
  const modemTerpasang = modem.terpasang(p.id);
  const modemRiwayat = modem.riwayat(p.id, 8);
  const akun = akunPortal.akunPelanggan(p.id);
  /* Jalur jaringan layanan utama: Area → OLT → Fider → ODC → ODP beserta portnya. */
  const jalurUtama = layananUtama ? port.jalurLayanan(layananUtama.id) : null;
  const isolirJumlah = riwayatIsolir.jumlah(p.id);
  const isolirDaftar = riwayatIsolir.berpasangan(p.id);
  const o = opts();
  const base = res.locals.base;
  const body = `
  ${ui.flashHtml(res.locals.flash)}
  <div class="row between" style="margin-bottom:14px">
    <div class="row" style="gap:8px">
      <a class="btn btn-ghost btn-sm" href="${base}/admin/layanan">← Kembali ke Layanan</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/pelanggan/${p.id}/edit">${ui.icon('edit', 14)} Edit Pelanggan</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/tagihan?pelanggan=${p.id}">${ui.icon('receipt', 14)} Tagihan</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/tiket/baru?pelanggan=${p.id}">${ui.icon('ticket', 14)} Tiket</a>
    </div>
    <span class="small muted">Customer: ${ui.esc(p.nama)}</span>
  </div>
  <div class="grid-2 dp-top">
    ${panelDataPelanggan(res, p, layananUtama, konek)}
    ${panelTraffic(res, p, layananUtama)}
  </div>
  ${panelInfoLayanan(res, p, layananUtama, jalurUtama)}
  ${port.kartuJalur(res, layanan)}
  ${panelAlasanIsolir(res, layananUtama, infoIsolir)}
  <div class="grid-2">
    ${panelModem(res, p, layanan, modemTerpasang, modemRiwayat)}
    ${panelAkunPortal(res, p, akun, akunPortal.akunPengguna(p.id))}
  </div>
  ${panelIsolirRingkas(res, p, isolirJumlah, isolirDaftar)}
  <div class="grid-3" style="margin-top:4px">
    <section class="card span-2">
      <header class="card-head"><div><h2>Daftar Layanan</h2><p>${layanan.length} layanan terdaftar</p></div>
        <span class="badge" style="--b-bg:var(--danger-soft);--b-ink:var(--danger)">Tunggakan ${ui.rp(tunggakan)}</span></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Kode' }, { label: 'Paket' }, { label: 'Total tagihan', cls: 'num' }, { label: 'Jatuh tempo' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
          layanan.map(l => ({ cells: [
            { html: `<a class="mono" href="${base}/admin/layanan/${l.id}">${ui.esc(l.kode)}</a><span class="sub">${ui.esc(l.pppoe_user || '')}</span>` },
            { html: `${ui.esc(l.paket_nama || '-')}<span class="sub">${l.kecepatan_down || 0}/${l.kecepatan_up || 0} Mbps</span>` },
            { html: (() => {
              const h = billing.hitungTagihan(l, { periode: ui.periodeSekarang() });
              const rinci = [`${h.promo ? 'harga promo' : 'harga'} ${ui.rp(h.jumlah)}`, h.kode_unik ? `kode unik ${ui.rp(h.kode_unik)}` : '',
                h.pajak ? `pajak ${ui.rp(h.pajak)}` : ''].filter(Boolean).join(' + ');
              return `${ui.rp(h.total)}<span class="sub">${rinci}${h.promo ? ` · ${ui.esc(h.promo_nama)}` : ''}</span>`;
            })(), cls: 'num' },
            { html: `tgl ${l.jatuh_tempo}` },
            { html: ui.statusLayanan(l.status) },
            { html: `<a class="btn btn-xs btn-ghost" href="${base}/admin/layanan/${l.id}/edit">Kelola</a>`, cls: 'act-cell' }
          ] })), { empty: 'Belum ada layanan.' })}
      </div>
    </section>
    <section class="card">
      <header class="card-head"><div><h2>Kontak &amp; Alamat</h2></div>${p.status_nama ? ui.badge(p.status_nama, p.status_warna || 'slate') : ''}</header>
      <div class="card-body">
        <div class="kv"><span class="k">Telepon</span><span class="v">${ui.esc(p.telepon || '-')}</span></div>
        <div class="kv"><span class="k">Email</span><span class="v">${ui.esc(p.email || '-')}</span></div>
        <div class="kv"><span class="k">Identitas</span><span class="v">${ui.esc(p.identitas_nama || '-')} ${ui.esc(p.nomor_identitas || '')}</span></div>
        <div class="kv"><span class="k">Alamat</span><span class="v">${ui.esc(p.alamat || '-')}</span></div>
        <div class="kv"><span class="k">Terdaftar</span><span class="v">${ui.tgl(p.tanggal_daftar)}</span></div>
        <div class="kv"><span class="k">Koordinat</span><span class="v mono">${ui.esc(p.koordinat || '-')}</span></div>
        ${p.catatan ? `<p class="small muted" style="margin-top:10px">${ui.esc(p.catatan)}</p>` : ''}
      </div>
    </section>
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Tagihan Terakhir</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Invoice' }, { label: 'Periode' }, { label: 'Total', cls: 'num' }, { label: 'Status' }],
        tagihan.map(t => ({ cells: [
          { html: `<a class="mono" href="${base}/admin/tagihan/${t.id}">${ui.esc(t.nomor)}</a>` },
          { html: ui.periodeLabel(t.periode) }, { html: ui.rp(t.total), cls: 'num' }, { html: ui.statusTagihan(t.status) }
        ] })), { empty: 'Belum ada tagihan.' })}</div></section>
    <section class="card"><header class="card-head"><div><h2>Pemakaian & Gangguan</h2></div></header><div class="card-body">
      <h4 class="small muted" style="text-transform:uppercase;margin-bottom:8px">Pemakaian</h4>
      ${pemakaian.length ? pemakaian.map(x => `<div class="kv"><span class="k">${ui.periodeLabel(x.periode)}</span><span class="v">${ui.num(x.pakai_gb, 2)} GB ${x.quota_gb ? '/ ' + ui.num(x.quota_gb) + ' GB' : ''}</span></div>`).join('') : '<p class="muted small">Belum ada data pemakaian.</p>'}
      <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">Tiket</h4>
      ${tiket.length ? tiket.map(t => `<div class="kv"><span class="k"><a href="${base}/admin/tiket/${t.id}">${ui.esc(t.nomor)}</a> ${ui.esc(t.judul)}</span><span class="v">${ui.statusTiket(t.status)}</span></div>`).join('') : '<p class="muted small">Tidak ada gangguan tercatat.</p>'}
    </div></section>
  </div>
  <section class="card"><header class="card-head"><div><h2>Hapus Pelanggan</h2>
    <p>Menghapus layanan, invoice, tiket, pembayaran, riwayat, secret PPPoE di router, serta menonaktifkan &amp; melepas akun portal</p></div></header>
    <div class="card-body">
      <p class="small muted">Penghapusan memakai dialog konfirmasi berisi ringkasan data yang akan ikut terhapus dan pilihan alasan hapus.
        Tanpa “hapus paksa”, penghapusan dibatalkan bila router tidak bisa dihubungi supaya tidak tersisa user PPPoE tanpa pelanggan.</p>
      <div class="form-actions"><a class="btn btn-danger" href="${base}/admin/pelanggan/${p.id}/hapus">${ui.icon('trash', 15)} Hapus pelanggan…</a></div>
    </div></section>
  <section class="card"><header class="card-head"><div><h2>Tambah Layanan</h2><p>Layanan baru untuk pelanggan ini</p></div></header>
    <div class="card-body"><form method="post" action="${base}/admin/pelanggan/${p.id}/layanan">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}">
      <div class="form-grid cols-3">
        ${ui.fld('Paket', ui.select('paket_id', o.paket.map(x => [x.id, `${x.nama} — ${ui.rp(x.harga)}`]), '', { required: true, placeholder: 'Pilih paket' }))}
        ${ui.fld('Tarif', ui.input('tarif', '', { type: 'number', min: 0 }), 'Kosongkan = harga paket')}
        ${ui.fld('Jatuh tempo', ui.input('jatuh_tempo', '10', { type: 'number', min: 1, max: 28 }))}
        ${ui.fld('PPPoE user', ui.input('pppoe_user', ''))}
        ${ui.fld('PPPoE password', ui.input('pppoe_pass', ''))}
        ${ui.fld('ODP', ui.select('odp_id', o.odp.map(x => [x.id, x.kode]), p.odp_id, { placeholder: '—' }))}
      </div>
      <div class="form-actions"><button class="btn btn-primary">${ui.icon('plus', 16)} Tambah layanan</button></div>
    </form></div></section>`;
  res.send(ui.layoutAdmin(res, {
    title: 'Detail Pelanggan', subtitle: p.kode, body,
    script: `<script src="${base}/assets/js/koneksi.js?v=${res.locals.assetVersion}"></script>`
  }));
});


/* --------------------------------------------- data isolir per pelanggan */

/**
 * "Jumlah isolir" pada data pelanggan bila diklik → halaman ini:
 * seluruh riwayat isolir & buka isolir pelanggan tersebut, lengkap dengan
 * durasi isolir, tunggakan saat diisolir, dan hasil aksi router.
 */
r.get('/pelanggan/:id/isolir', auth.guard('pelanggan'), (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const base = res.locals.base;
  const semua = riwayatIsolir.daftar(p.id);
  const pasangan = riwayatIsolir.berpasangan(p.id);
  const jumlah = riwayatIsolir.jumlah(p.id);
  const totalDurasi = pasangan.reduce((s, x) => s + (x.durasi_hari || 0), 0);
  const sedangIsolir = db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE pelanggan_id = ? AND status = 'isolir'").get(p.id).c;
  const body = `
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/pelanggan/${p.id}">← Detail pelanggan</a>
    <span class="small muted">${ui.esc(p.nama)} · <span class="mono">${ui.esc(p.kode)}</span></span>
  </div>
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Jumlah isolir', ui.num(jumlah), { icon: 'power', color: '#f59e0b', foot: 'kejadian isolir tercatat' })}
    ${ui.statCard('Total hari terisolir', ui.num(totalDurasi), { icon: 'clock', color: '#8b5cf6', foot: 'akumulasi isolir → buka isolir' })}
    ${ui.statCard('Layanan sedang isolir', ui.num(sedangIsolir), { icon: 'wifi', color: sedangIsolir ? '#ef4444' : '#22c55e' })}
    ${ui.statCard('Baris riwayat', ui.num(semua.length), { icon: 'file', color: '#0ea5e9', foot: 'isolir + buka isolir' })}
  </div>
  <section class="card"><header class="card-head"><div><h2>Semua Data Isolir</h2>
    <p>Riwayat isolir dan pembukaan isolir pelanggan ${ui.esc(p.nama)}</p></div>
    <a class="btn btn-sm btn-ghost" href="${base}/admin/billing/isolir">${ui.icon('power', 14)} Halaman isolir</a></header>
    <div class="card-body flush">
      ${ui.tabel([
    { label: 'Tanggal' }, { label: 'Layanan' }, { label: 'Kejadian' }, { label: 'Alasan / profil' },
    { label: 'Tunggakan', cls: 'num' }, { label: 'Durasi isolir' }, { label: 'Oleh' }
  ], semua.map(x => {
    /* durasi hanya untuk baris isolir; cari pasangan buka isolir terdekat */
    const pas = pasangan.find(y => y.id === x.id);
    return {
      cells: [
        { html: ui.tgl(x.tanggal) },
        { html: x.layanan_kode ? `<span class="mono small">${ui.esc(x.layanan_kode)}</span>` : '-' },
        { html: x.jenis === 'isolir' ? ui.badge('Isolir', 'amber') : ui.badge('Buka isolir', 'green') },
        { html: `<span class="small">${ui.esc(x.alasan || '-')}</span>${x.profil ? `<span class="sub mono">profil ${ui.esc(x.profil)}</span>` : ''}
            ${x.hasil_router ? `<span class="sub">${ui.esc(String(x.hasil_router).slice(0, 120))}</span>` : ''}` },
        { html: ui.rp(x.tunggakan), cls: 'num' },
        { html: x.jenis === 'isolir'
            ? (pas && pas.durasi_hari != null ? `${ui.num(pas.durasi_hari)} hari<span class="sub">buka ${ui.tgl(pas.buka_tanggal)}</span>` : '<span class="badge" style="--b-bg:var(--warn-soft);--b-ink:var(--warn)">masih / tanpa catatan buka</span>')
            : '-' },
        { html: `<span class="small">${ui.esc(x.user_nama || '-')}</span>` }
      ]
    };
  }), { empty: 'Belum ada riwayat isolir untuk pelanggan ini.' })}
    </div>
  </section>`;
  res.send(ui.layoutAdmin(res, { title: 'Data Isolir Pelanggan', subtitle: `${jumlah} kali isolir`, body }));
});

r.post('/pelanggan/:id/ganti-modem', auth.guard('pelanggan'), (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const out = modem.gantiModem({
    pelangganId: p.id,
    layananId: util.toInt(req.body.layanan_id),
    serialBaru: req.body.serial_baru,
    alasan: req.body.alasan,
    user: req.user.nama
  });
  if (!out.ok) return auth.go(res, `/admin/pelanggan/${p.id}`, '', out.message);
  auth.audit(req, 'ganti modem', 'pelanggan', p.id,
    `${p.nama}: ${out.serial_lama || '(tanpa serial)'} → ${out.serial_baru}${out.alasan ? ' · ' + out.alasan : ''}`);
  auth.go(res, `/admin/pelanggan/${p.id}`, `Modem diganti: ${out.serial_lama || '—'} → ${out.serial_baru}. ${out.message}`);
});

/* ------------------------------------------------- akun portal pelanggan */

r.post('/pelanggan/:id/akun', auth.guard('pelanggan'), (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const out = akunPortal.buat({
    pelangganId: p.id, username: req.body.username, password: req.body.password,
    nama: p.nama, telepon: p.telepon, email: p.email, judul: req.body.judul, catatan: req.body.catatan
  });
  if (!out.ok) return auth.go(res, `/admin/pelanggan/${p.id}`, '', out.message);
  auth.audit(req, 'buat akun portal', 'pelanggan_akun', out.id, `${out.username} untuk ${p.nama}`);
  auth.go(res, `/admin/pelanggan/${p.id}`,
    `Akun portal dibuat — username: ${out.username}, kata sandi: ${out.password} (catat sekarang, sandi tidak ditampilkan lagi).`);
});

r.post('/pelanggan/:id/akun/:akunId/reset', auth.guard('pelanggan'), (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const out = akunPortal.resetPassword(util.toInt(req.params.akunId), req.body.password);
  if (!out.ok) return auth.go(res, `/admin/pelanggan/${p.id}`, '', out.message);
  auth.audit(req, 'reset sandi portal', 'pelanggan_akun', util.toInt(req.params.akunId), out.username);
  auth.go(res, `/admin/pelanggan/${p.id}`, `Kata sandi ${out.username} baru: ${out.password} (catat sekarang).`);
});

r.post('/pelanggan/:id/akun/:akunId/status', auth.guard('pelanggan'), (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const out = akunPortal.setAktif(util.toInt(req.params.akunId), String(req.body.aktif || '') === '1');
  if (!out.ok) return auth.go(res, `/admin/pelanggan/${p.id}`, '', out.message);
  auth.audit(req, 'ubah status akun portal', 'pelanggan_akun', util.toInt(req.params.akunId), out.message);
  auth.go(res, `/admin/pelanggan/${p.id}`, out.message);
});

r.post('/pelanggan/:id/akun/:akunId/lepas', auth.guard('pelanggan'), (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const out = akunPortal.lepas(util.toInt(req.params.akunId), `Dilepas admin ${req.user.nama}`);
  if (!out.ok) return auth.go(res, `/admin/pelanggan/${p.id}`, '', out.message);
  auth.audit(req, 'lepas akun portal', 'pelanggan_akun', util.toInt(req.params.akunId), out.message);
  auth.go(res, `/admin/pelanggan/${p.id}`, out.message);
});

r.post('/pelanggan/:id/cek-koneksi', auth.guard('pelanggan'), async (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const layananId = util.toInt(req.body.layanan_id);
  const l = layananId
    ? db.prepare('SELECT * FROM layanan WHERE id = ? AND pelanggan_id = ?').get(layananId, p.id)
    : db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id LIMIT 1').get(p.id);
  if (!l) return auth.go(res, `/admin/pelanggan/${p.id}`, '', 'Pelanggan belum punya layanan untuk dicek.');

  const hasil = await koneksi.cek(l, { force: true });
  koneksi.simpanStatus(l.id, hasil);
  koneksi.resetRiwayat(l.id);
  auth.audit(req, 'cek koneksi', 'layanan', l.id, `${l.kode}: ${hasil.status} — ${hasil.keterangan}`);
  util.logIntegrasi('mikrotik', `cek koneksi ${l.pppoe_user || l.kode}`, hasil.online ? 'ok' : 'gagal', hasil.keterangan, hasil.target || '', 0);
  db.prepare(`INSERT INTO notifikasi (user_id, judul, isi, jenis, link, created_at) VALUES (NULL, ?, ?, 'info', ?, ?)`)
    .run(`Cek koneksi ${l.kode}`, hasil.keterangan, `/admin/pelanggan/${p.id}`, nowISO());
  auth.go(res, `/admin/pelanggan/${p.id}`,
    hasil.online ? `Cek koneksi: ${hasil.keterangan}` : '',
    hasil.online ? '' : `Cek koneksi: ${hasil.keterangan}`);
});

r.get('/pelanggan/:id/edit', auth.guard('pelanggan'), (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id=?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  res.send(formPelanggan(res, p));
});

r.post('/pelanggan/:id', auth.guard('pelanggan'), (req, res) => {
  const b = req.body;
  const p = db.prepare('SELECT * FROM pelanggan WHERE id=?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  if (!String(b.nama || '').trim()) return res.send(formPelanggan(res, { ...b, id: p.id }, 'Nama wajib diisi.'));

  /* Tolak nilai yang sudah dipakai pelanggan LAIN (No WA, email, nomor identitas, kode). */
  const duplikat = require('../lib/duplikat');
  const bentrok = duplikat.periksa('pelanggan', b, { id: p.id });
  if (bentrok) return res.send(formPelanggan(res, { ...b, id: p.id }, bentrok.pesan, bentrok.href));

  /* ------------------- “No. Layanan” pada Data Pelanggan (permintaan pemilik)
     No. layanan bisa diubah dari sini dan **kode pelanggan ikut tersinkron**
     (kode pelanggan = No. layanan). Divalidasi LEBIH DULU untuk semua layanan
     agar tidak ada penyimpanan setengah jadi. */
  const kodePelangganLib = require('../lib/kode-pelanggan');
  const layananMilik = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id').all(p.id);
  const perubahanNomor = [];
  for (const l of layananMilik) {
    const kunci = `no_layanan_${l.id}`;
    if (!Object.prototype.hasOwnProperty.call(b, kunci)) continue;
    const baru = String(b[kunci] || '').trim();
    if (!baru) return res.send(formPelanggan(res, { ...b, id: p.id }, `No. layanan untuk layanan ${l.kode} tidak boleh dikosongkan.`));
    if (baru.toLowerCase() === String(l.kode || '').toLowerCase()) continue;
    // Nomor ganda dengan layanan lain milik pelanggan ini.
    const ganda = layananMilik.find(x => Number(x.id) !== Number(l.id) && String(x.kode || '').toLowerCase() === baru.toLowerCase());
    if (ganda) {
      return res.send(formPelanggan(res, { ...b, id: p.id },
        `No. layanan ${baru} sudah dipakai layanan lain pelanggan ini. Gunakan nomor berbeda.`));
    }
    const dipakaiLayanan = db.prepare('SELECT id, kode FROM layanan WHERE LOWER(kode) = LOWER(?) AND id <> ?').get(baru, l.id);
    if (dipakaiLayanan) {
      return res.send(formPelanggan(res, { ...b, id: p.id },
        `No. layanan ${baru} sudah dipakai layanan lain (id ${dipakaiLayanan.id}). Gunakan nomor lain.`));
    }
    const dipakaiPelanggan = db.prepare('SELECT id, nama FROM pelanggan WHERE LOWER(kode) = LOWER(?) AND id <> ?').get(baru, p.id);
    if (dipakaiPelanggan) {
      return res.send(formPelanggan(res, { ...b, id: p.id },
        `No. layanan ${baru} sudah dipakai sebagai ID pelanggan ${dipakaiPelanggan.nama}. Gunakan nomor lain.`));
    }
    perubahanNomor.push({ layanan: l, baru });
  }
  db.prepare(`UPDATE pelanggan SET nama=?, nomor_identitas=?, jenis_identitas_id=?, jenis_pelanggan_id=?, status_id=?,
    telepon=?, email=?, alamat=?, area_id=?, odp_id=?, koordinat=?, media_koneksi_id=?, mitra_id=?, sales_id=?, tanggal_daftar=?,
    tanggal_lahir=?, biaya_awal=?, biaya_awal_ket=?, aktif=?, catatan=? WHERE id=?`).run(b.nama, b.nomor_identitas || '', b.jenis_identitas_id || null,
    b.jenis_pelanggan_id || null, b.status_id || null,
    b.telepon || '', b.email || '', b.alamat || '', b.area_id || null, b.odp_id || null, b.koordinat || '',
    b.media_koneksi_id || null, b.mitra_id || null, b.sales_id || p.sales_id || null, b.tanggal_daftar || ui.today(),
    b.tanggal_lahir || p.tanggal_lahir || '',
    // Field tidak dikirim (form lain) = pertahankan nilai lama.
    b.biaya_awal === undefined ? Number(p.biaya_awal || 0) : Math.max(0, util.toInt(b.biaya_awal)),
    b.biaya_awal_ket === undefined ? String(p.biaya_awal_ket || '') : String(b.biaya_awal_ket || '').slice(0, 200),
    b.aktif ? 1 : 0, b.catatan || '', p.id);
  /* ------------------ setelan isolir per layanan dari kartu “Isolir”
     Field: isolir_<layananId>_tanggal | _maks | _auto | _aksi (lihat kartuIsolirPelanggan).
     Hanya layanan MILIK pelanggan ini yang boleh diubah. */
  const ubahIsolir = [];
  const layananPelanggan = db.prepare('SELECT id, kode FROM layanan WHERE pelanggan_id = ?').all(p.id);
  for (const l of layananPelanggan) {
    if (b[`isolir_${l.id}_tanggal`] === undefined && b[`isolir_${l.id}_maks`] === undefined
      && b[`isolir_${l.id}_auto`] === undefined && b[`isolir_${l.id}_aksi`] === undefined) continue;
    const tanggal = Math.min(31, Math.max(0, util.toInt(b[`isolir_${l.id}_tanggal`])));
    const maks = Math.max(0, util.toInt(b[`isolir_${l.id}_maks`]));
    const auto = String(b[`isolir_${l.id}_auto`]) === '0' ? 0 : 1;
    /* Layanan berstatus isolir → aksi WAJIB change-profile (EXPIRED), pilihan lain
       diabaikan (permintaan pemilik aplikasi; aturan sama dengan lib/isolir.aksiUntuk). */
    const statusRow = db.prepare('SELECT status FROM layanan WHERE id = ?').get(l.id);
    const aksi = require('../lib/isolir').statusIsolir(statusRow && statusRow.status)
      ? 'change-profile'
      : (['change-profile', 'disable-pppoe', 'putus-sesi'].includes(b[`isolir_${l.id}_aksi`])
        ? b[`isolir_${l.id}_aksi`] : 'change-profile');
    db.prepare('UPDATE layanan SET isolir_tanggal = ?, maks_hari_isolir = ?, auto_isolir = ?, aksi_isolir = ? WHERE id = ?')
      .run(tanggal, maks, auto, aksi, l.id);
    ubahIsolir.push(`${l.kode}: ${tanggal ? `tanggal ${tanggal}` : `maks ${maks} hari`}${auto ? '' : ' (auto isolir mati)'}`);
  }
  /* Terapkan perubahan No. layanan → kode pelanggan ikut tersinkron. */
  const pesanNomor = [];
  for (const ubah of perubahanNomor) {
    const out = kodePelangganLib.ubahNoLayanan({ layananId: ubah.layanan.id, kode: ubah.baru });
    pesanNomor.push(out.ok ? out.message : `No. layanan gagal diubah: ${out.message}`);
  }
  /* Pastikan kode pelanggan benar-benar sama dengan No. layanan utamanya
     (mis. data lama yang belum sinkron — kasus “Upi Sulastri”). */
  const sinkron = kodePelangganLib.sinkronPelanggan(p.id);
  if (!pesanNomor.length && sinkron.berubah) pesanNomor.push(sinkron.message);

  db.prepare('INSERT INTO catatan_perubahan (entitas, entitas_id, aksi, sebelum, sesudah, user_nama, created_at) VALUES (?,?,?,?,?,?,?)')
    .run('pelanggan', String(p.id), 'ubah', JSON.stringify({ nama: p.nama, telepon: p.telepon, area_id: p.area_id, kode: p.kode }),
      JSON.stringify({
        nama: b.nama, telepon: b.telepon, area_id: b.area_id,
        kode: (db.prepare('SELECT kode FROM pelanggan WHERE id = ?').get(p.id) || {}).kode || p.kode,
        isolir: ubahIsolir, no_layanan: pesanNomor
      }), req.user.nama, nowISO());
  auth.audit(req, 'ubah pelanggan', 'pelanggan', p.id,
    `${p.nama} → ${b.nama}${ubahIsolir.length ? ` · isolir: ${ubahIsolir.join(', ')}` : ''}`
    + `${pesanNomor.length ? ` · ${pesanNomor.join(' ')}` : ''}`);
  auth.go(res, `/admin/pelanggan/${p.id}`,
    `Data pelanggan diperbarui.${pesanNomor.length ? ` ${pesanNomor.join(' ')}` : ''}`
    + `${ubahIsolir.length ? ` Setelan isolir disimpan — ${ubahIsolir.join('; ')}.` : ''}`);
});

/* ------------------------------------------------ hapus pelanggan (cascade) */

/**
 * Halaman konfirmasi hapus pelanggan — mengikuti dialog aplikasi referensi:
 * peringatan apa saja yang ikut terhapus, "Total layanan terdeteksi", pilihan
 * "Alasan hapus", lalu tombol "Ya, hapus customer" / "Batal".
 */
r.get('/pelanggan/:id/hapus', auth.guard('pelanggan'), (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const ring = hapusPelanggan.rangkuman(p.id);
  const base = res.locals.base;
  const akun = akunPortal.akunPelanggan(p.id);
  /* Akun pengguna aplikasi (role `pelanggan`) juga dinonaktifkan & dilepas. */
  const akunApp = akunPortal.akunPengguna(p.id);
  const baris = [
    ['Layanan', ring.jumlah.layanan, 'termasuk secret PPPoE di router'],
    ['Invoice / tagihan', ring.jumlah.tagihan, ui.rp(ring.nilaiTagihan.v) + ' (dibayar ' + ui.rp(ring.nilaiTagihan.d) + ')'],
    ['Pembayaran', ring.jumlah.pembayaran, 'baris kas hasil pembayaran ikut dibalik'],
    ['Tiket & komentar', ring.jumlah.tiket, 'termasuk dispatch teknisi'],
    ['Penjualan / fee', ring.jumlah.penjualan, 'biaya pemasangan manual & fee sales'],
    ['Pemakaian', ring.jumlah.pemakaian, 'riwayat pemakaian per layanan'],
    ['Aset serial terpasang', ring.jumlah.serial, 'dikembalikan ke stok aset'],
    ['Akun portal', ring.jumlah.akun, 'dinonaktifkan & dilepas dari customer'],
    ['Riwayat isolir', ring.jumlah.isolir, 'riwayat isolir pelanggan'],
    ['Data Berhenti Langganan', ring.jumlah.berhenti, 'ikut dihapus sesuai data pelanggan'],
    ['Topup & saldo wallet', (ring.jumlah.topup || 0), 'riwayat topup & mutasi saldo ikut dihapus']
  ];
  const body = `
  <div class="hapus-wrap">
    <section class="card hapus-dialog">
      <div class="card-body">
        <div class="hapus-ico">${ui.icon('warning', 30)}</div>
        <h2 class="hapus-judul">Hapus customer?</h2>
        <p class="hapus-nama">${ui.esc(p.nama)}</p>
        <p class="hapus-ingat">${ui.icon('info', 15)}
          <span>Hapus customer akan menghapus layanan, invoice, tiket, pembayaran, dan riwayat terkait.
          Akun user portal yang terhubung juga ikut <strong>dinonaktifkan dan dilepas</strong> dari customer.
          Secret PPPoE di Mikrotik ikut dihapus.</span></p>
        <p class="hapus-total">Total layanan terdeteksi: <strong>${ui.num(ring.jumlah.layanan)}</strong></p>

        <div class="table-wrap" style="margin-bottom:14px">
          <table class="table table-compact">
            <thead><tr><th>Data terkait</th><th class="num">Jumlah</th><th>Keterangan</th></tr></thead>
            <tbody>${baris.map(([nama, n, ket]) => `<tr><td>${ui.esc(nama)}</td><td class="num">${ui.num(n)}</td><td class="small muted">${ui.esc(ket)}</td></tr>`).join('')}</tbody>
          </table>
        </div>

        ${ring.layanan.length ? `<div class="hapus-layanan">
          <span class="small muted">Layanan &amp; user PPPoE yang akan dihapus di router:</span>
          ${ring.layanan.map(l => `<div class="kv"><span class="k mono">${ui.esc(l.kode)}</span>
            <span class="v"><span class="mono">${ui.esc(l.pppoe_user || '—')}</span> ${ui.statusLayanan(l.status)}</span></div>`).join('')}
        </div>` : ''}

        ${(akun.length || akunApp.length) ? `<div class="hapus-akun">
          <span class="small muted">Akun portal yang akan dinonaktifkan &amp; dilepas:</span>
          ${akun.map(a => `<div class="kv"><span class="k mono">${ui.esc(a.username)}</span>
            <span class="v">${ui.esc(a.nama || '')} ${a.aktif ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate')}</span></div>`).join('')}
          ${akunApp.map(u => `<div class="kv"><span class="k mono">${ui.esc(u.username)}</span>
            <span class="v">${ui.esc(u.nama || '')} ${ui.badge('akun pengguna · Pelanggan', 'sky')} ${Number(u.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate')}</span></div>`).join('')}
        </div>` : ''}

        <form method="post" action="${base}/admin/pelanggan/${p.id}/hapus" id="form-hapus-pelanggan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <label class="fld"><span class="fld-label">Alasan hapus</span>
            <select class="input" name="alasan" required>
              <option value="">Pilih alasan…</option>
              ${hapusPelanggan.alasanList().map(a => `<option value="${ui.esc(a)}">${ui.esc(a)}</option>`).join('')}
            </select></label>
          <label class="chk" style="margin-top:10px"><input type="checkbox" name="force" value="1">
            <span>Hapus paksa — tetap hapus data aplikasi walaupun secret di router gagal dihapus</span></label>
          <div class="hapus-aksi">
            <button class="btn btn-danger" type="submit" data-confirm="Hapus permanen ${ui.esc(p.nama)} beserta seluruh data terkait?">
              ${ui.icon('trash', 16)} Ya, hapus customer</button>
            <a class="btn btn-primary" href="${base}/admin/pelanggan/${p.id}">Batal</a>
          </div>
        </form>
      </div>
    </section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Hapus Pelanggan', subtitle: p.kode, body }));
});

r.post('/pelanggan/:id/hapus', auth.guard('pelanggan'), async (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id=?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const alasan = String(req.body.alasan || '').trim();
  if (!alasan) return auth.go(res, `/admin/pelanggan/${p.id}/hapus`, '', 'Pilih alasan hapus terlebih dahulu.');

  /* ------------------------------------------- hapus secret di router */
  // Data pelanggan yang terintegrasi ke Mikrotik harus ikut dihapus di router
  // agar tidak tersisa secret "hantu" (user PPPoE tanpa pelanggan).
  const paksa = String(req.body.force || '') === '1';
  const layananList = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ?').all(p.id);
  const hasilRouter = [];
  for (const l of layananList) {
    if (!l.pppoe_user) continue;
    const dev = l.mikrotik_id ? db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(l.mikrotik_id) : null;
    if (!dev) {
      hasilRouter.push({ kode: l.kode, user: l.pppoe_user, ok: true, pesan: 'Tanpa router terhubung — tidak ada secret yang perlu dihapus.' });
      continue;
    }
    try {
      const out = await mikrotik.hapusSecret(dev, l.pppoe_user);
      hasilRouter.push({ kode: l.kode, user: l.pppoe_user, ok: out.ok, pesan: out.message });
    } catch (err) {
      hasilRouter.push({ kode: l.kode, user: l.pppoe_user, ok: false, pesan: err.message });
    }
  }
  const gagal = hasilRouter.filter(h => !h.ok);
  if (gagal.length && !paksa) {
    return auth.go(res, `/admin/pelanggan/${p.id}/hapus`, '',
      `Penghapusan dibatalkan: secret di router gagal dihapus (${gagal.map(g => g.user + ': ' + g.pesan).join('; ')}). `
      + 'Perbaiki koneksi router lalu ulangi, atau centang “Hapus paksa”.');
  }

  const out = hapusPelanggan.hapus({ pelangganId: p.id, actor: req.user.nama, alasan });
  if (!out.ok) return auth.go(res, `/admin/pelanggan/${p.id}`, '', out.message);

  auth.audit(req, 'hapus pelanggan', 'pelanggan', p.id,
    `${p.nama} (${p.kode}) · alasan: ${alasan} · ${JSON.stringify(out.rincian)}`
    + ` · router: ${hasilRouter.map(h => h.user + '=' + (h.ok ? 'dihapus' : 'gagal')).join(', ') || 'tanpa user PPPoE'}`);
  const pesanRouter = hasilRouter.length
    ? ' Router: ' + hasilRouter.map(h => `${h.user} ${h.ok ? 'dihapus' : 'GAGAL'}`).join(', ') + '.'
    : '';
  auth.go(res, '/admin/pelanggan',
    `${out.message}${pesanRouter}${gagal.length ? ' (hapus paksa — secret gagal dihapus)' : ''}`);
});

r.post('/pelanggan/:id/layanan', auth.guard('layanan'), async (req, res) => {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id=?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/pelanggan', '', 'Pelanggan tidak ditemukan.');
  const b = req.body;
  const paket = db.prepare('SELECT * FROM paket WHERE id=?').get(b.paket_id);
  if (!paket) return auth.go(res, `/admin/pelanggan/${p.id}`, '', 'Paket tidak ditemukan.');
  const saran = kodeLib.kodeBerikut(p.area_id);
  const kode = saran.ok ? saran.kode : kodeLib.kodeBerikutPrefix('lyn');
  // Nomor layanan & user PPPoE tidak boleh sama dengan layanan lain.
  const duplikat = require('../lib/duplikat');
  const bentrokLayanan = duplikat.periksa('layanan', {
    kode, pppoe_user: b.pppoe_user || kode, serial_number: '', ip_statis: ''
  });
  if (bentrokLayanan) {
    return auth.go(res, `/admin/pelanggan/${p.id}`, '',
      `${bentrokLayanan.pesan} Lihat data yang sudah ada: ${res.locals.base}${bentrokLayanan.href}`);
  }
  db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, area_id, odp_id, alamat, koordinat, tarif, tanggal_aktif,
    jatuh_tempo, status, pppoe_user, pppoe_pass) VALUES (?,?,?,?,?,?,?,?,?,?,'aktif',?,?)`).run(
    kode, p.id, paket.id, p.area_id || null, b.odp_id || p.odp_id || null, p.alamat || '', p.koordinat || '',
    util.toInt(b.tarif) || paket.harga, ui.today(), util.toInt(b.jatuh_tempo) || 10, b.pppoe_user || '', b.pppoe_pass || '');
  auth.audit(req, 'tambah layanan', 'layanan', kode, `Untuk ${p.nama}`);
  let pesanWa = '';
  let pesanTiket = '';
  const baru = db.prepare('SELECT id FROM layanan WHERE kode = ?').get(kode);
  try {
    const out = await require('../lib/notif').eventLayananBaru(p.id, baru ? baru.id : null);
    if (out && out.message && !out.dilewati) pesanWa = ' WA: ' + out.message;
  } catch (err) { pesanWa = ' WA gagal: ' + err.message; }
  // Layanan baru pelanggan lama juga butuh pemasangan → tiket pasang baru.
  try {
    const out = require('../lib/tiket-pasang').buatOtomatis({
      pelangganId: p.id, layananId: baru ? baru.id : null, oleh: req.user.nama,
      catatan: 'Layanan tambahan untuk pelanggan yang sudah ada.'
    });
    if (out && out.dibuat) pesanTiket = ` ${out.message}`;
  } catch (err) { pesanTiket = ` Tiket pasang baru gagal dibuat: ${err.message}`; }
  auth.go(res, `/admin/pelanggan/${p.id}`, `Layanan ${kode} ditambahkan.${pesanWa}${pesanTiket}`);
});

/* ----------------------------------------------- cek koneksi (menu) */

r.get('/koneksi', auth.guard('layanan'), async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = req.query.status || '';
  let where = " WHERE l.status IN ('aktif','isolir','pending')";
  const params = [];
  if (q) { where += ' AND (p.nama LIKE ? OR l.kode LIKE ? OR l.pppoe_user LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (['online', 'offline', 'belum', 'tanpa-router', 'gagal'].includes(status)) { where += ' AND l.koneksi_status = ?'; params.push(status); }
  const rows = db.prepare(`SELECT l.id, l.kode, l.status, l.pppoe_user, l.mode_user, l.koneksi_status, l.koneksi_at, l.koneksi_pesan,
      p.id AS pelanggan_id, p.nama AS pelanggan, m.nama AS router_nama, m.host AS router_host
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id LEFT JOIN mikrotik m ON m.id = l.mikrotik_id
    ${where} ORDER BY CASE l.koneksi_status WHEN 'offline' THEN 0 WHEN 'gagal' THEN 1 WHEN 'belum' THEN 2 ELSE 3 END, p.nama
    LIMIT 300`).all(...params);
  const rekap = db.prepare(`SELECT koneksi_status, COUNT(*) AS n FROM layanan GROUP BY koneksi_status`).all();
  const hitung = (s2) => (rekap.find(x => x.koneksi_status === s2) || {}).n || 0;
  const base = res.locals.base;
  const body = `
  ${ui.alertInfo('Cek koneksi menanyakan langsung ke router Mikrotik apakah sesi PPPoE pelanggan aktif. Hasil terakhir disimpan sehingga bisa dilihat tanpa memanggil ulang router.')}
  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Terhubung', ui.num(hitung('online')), { icon: 'plug', color: '#22c55e' })}
    ${ui.statCard('Tidak terhubung', ui.num(hitung('offline')), { icon: 'warning', color: '#ef4444' })}
    ${ui.statCard('Belum dicek', ui.num(hitung('belum')), { icon: 'clock', color: '#f59e0b' })}
    ${ui.statCard('Tanpa router', ui.num(hitung('tanpa-router')), { icon: 'router', color: '#64748b' })}
  </div>
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / no. layanan / user PPPoE…">
      <select class="input" name="status"><option value="">Semua status</option>
        ${[['online', 'Terhubung'], ['offline', 'Tidak terhubung'], ['belum', 'Belum dicek'], ['tanpa-router', 'Tanpa router'], ['gagal', 'Gagal cek']]
          .map(([v, l]) => `<option value="${v}"${status === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
      <span class="spacer"></span>
      <button class="btn btn-teal" type="submit" form="form-cek-semua" data-confirm="Cek koneksi 10 layanan sekaligus? Proses bisa memakan beberapa detik.">${ui.icon('plug', 15)} Cek 10 layanan</button>
    </form>`)}
  <form method="post" action="${base}/admin/koneksi/cek-semua" id="form-cek-semua" class="hidden-form">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
  </form>
  <section class="card"><div class="card-body flush">
    ${ui.tabel([{ label: 'Layanan' }, { label: 'Pelanggan' }, { label: 'Router' }, { label: 'User' }, { label: 'Status koneksi' }, { label: 'Keterangan' }, { label: 'Dicek' }, { label: '', cls: 'act-cell' }],
      rows.map(l => ({ cells: [
        { html: `<a class="mono" href="${base}/admin/layanan/${l.id}">${ui.esc(l.kode)}</a>${ui.statusLayanan(l.status)}` },
        { html: `<a href="${base}/admin/pelanggan/${l.pelanggan_id}">${ui.esc(l.pelanggan)}</a>` },
        { html: l.router_nama ? `${ui.esc(l.router_nama)}<span class="sub mono">${ui.esc(l.router_host || '')}</span>` : '<span class="muted small">belum terhubung</span>' },
        { html: `<span class="mono small">${ui.esc(l.pppoe_user || '-')}</span><span class="sub">${ui.esc(String(l.mode_user || 'pppoe').toUpperCase())}</span>` },
        { html: statusKoneksiBadge(l.koneksi_status) },
        { html: `<span class="small">${ui.esc(l.koneksi_pesan || '-')}</span>` },
        { html: l.koneksi_at ? ui.waktu(l.koneksi_at) : '-' },
        { html: `<form method="post" action="${base}/admin/pelanggan/${l.pelanggan_id}/cek-koneksi" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="layanan_id" value="${l.id}">
            <button class="btn btn-xs btn-ghost" type="submit">${ui.icon('plug', 13)} Cek</button></form>`, cls: 'act-cell' }
      ] })), { empty: 'Belum ada layanan aktif untuk dicek.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Cek Koneksi Pelanggan', subtitle: 'Status sesi PPPoE di router', body }));
});

r.post('/koneksi/cek-semua', auth.guard('layanan'), async (req, res) => {
  const daftar = db.prepare(`SELECT * FROM layanan WHERE mikrotik_id IS NOT NULL AND pppoe_user <> ''
    ORDER BY COALESCE(koneksi_at, '') LIMIT 10`).all();
  if (!daftar.length) return auth.go(res, '/admin/koneksi', '', 'Belum ada layanan yang terhubung ke router.');
  let online = 0;
  let offline = 0;
  for (const l of daftar) {
    const hasil = await koneksi.cek(l, { force: true });
    koneksi.simpanStatus(l.id, hasil);
    if (hasil.online) online += 1; else offline += 1;
  }
  auth.audit(req, 'cek koneksi massal', 'layanan', null, `${daftar.length} layanan: ${online} online, ${offline} offline`);
  auth.go(res, '/admin/koneksi', `${daftar.length} layanan dicek: ${online} terhubung, ${offline} tidak terhubung.`);
});

/* ------------------------------------------------------------ pendaftar */

/**
 * Daftar pemasangan baru (pendaftar dari portal publik).
 *
 * Setiap baris menampilkan lokasi peta yang dibagikan calon pelanggan
 * (share lokasi / tautan Google Maps) dan tombol “Minta lokasi” yang membuka
 * WhatsApp ke calon pelanggan dengan pesan berisi permintaan share location —
 * dipakai bila pendaftar belum mengirim titik peta.
 */
r.get('/pendaftar', auth.guard('pelanggan'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = ['baru', 'disetujui', 'ditolak'].includes(String(req.query.status || '')) ? String(req.query.status) : '';
  const where = ['1=1'];
  const params = [];
  if (q) { where.push('(d.nama LIKE ? OR d.telepon LIKE ? OR d.alamat LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (status) { where.push('d.status = ?'); params.push(status); }
  const rows = db.prepare(`SELECT d.*, p.nama AS paket_nama, a.nama AS area_nama, ji.nama AS jenis_identitas_nama
    FROM pendaftar d LEFT JOIN paket p ON p.id=d.paket_id LEFT JOIN area a ON a.id=d.area_id
    LEFT JOIN jenis_identitas ji ON ji.id = d.jenis_identitas_id
    WHERE ${where.join(' AND ')} ORDER BY d.id DESC LIMIT 200`).all(...params);
  const base = res.locals.base;
  const tanpaLokasi = rows.filter(d => d.status === 'baru' && !d.koordinat).length;
  const adaLokasi = rows.filter(d => d.koordinat).length;

  /* Pesan WhatsApp “minta share location” — tautan wa.me langsung. */
  const minta = (d) => {
    const nomor = String(d.telepon || '').replace(/[^0-9]/g, '').replace(/^0/, '62');
    const teks = `Halo ${d.nama}, terima kasih sudah mendaftar pemasangan di ${getSetting('situs.nama', 'BillingNet')}. `
      + `Mohon bagikan *lokasi peta* (share location) alamat pemasangan Anda melalui WhatsApp ini agar teknisi kami tepat menuju lokasi. Terima kasih.`;
    return `https://wa.me/${nomor}?text=${encodeURIComponent(teks)}`;
  };

  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / nomor / alamat…">
      <select class="input" name="status"><option value="">Semua status</option>
        ${['baru', 'disetujui', 'ditolak'].map(x => `<option value="${x}"${status === x ? ' selected' : ''}>${x}</option>`).join('')}</select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <a class="btn btn-ghost" href="${base}/admin/pendaftar">Reset</a>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${base}/lapor" target="_blank" rel="noopener">${ui.icon('globe', 15)} Halaman Lapor Gangguan</a>
      <a class="btn btn-ghost" href="${base}/daftar" target="_blank" rel="noopener">${ui.icon('eye', 15)} Form Pendaftaran</a>
    </form>`)}
  <div class="grid-3" style="margin-bottom:20px">
    ${ui.statCard('Pendaftar', ui.num(rows.length), { icon: 'users', color: '#0ea5e9', foot: `${ui.num(rows.filter(d => d.status === 'baru').length)} menunggu persetujuan` })}
    ${ui.statCard('Lokasi dibagikan', ui.num(adaLokasi), { icon: 'map', color: '#22c55e', foot: 'titik peta dari calon pelanggan' })}
    ${ui.statCard('Belum ada lokasi', ui.num(tanpaLokasi), { icon: 'warning', color: '#f59e0b', foot: 'kirim tombol “Minta lokasi”' })}
  </div>
  <div class="alert info">${ui.icon('info', 17)} Pendaftar dari portal publik masuk ke daftar ini.
    Calon pelanggan dapat mengirim <strong>share lokasi</strong> pada form pendaftaran; bila belum, gunakan tombol
    <strong>Minta lokasi</strong> untuk memintanya lewat WhatsApp. Setujui untuk mengubahnya menjadi pelanggan + layanan
    (titik lokasi ikut tersimpan).</div>
  <section class="card"><div class="card-body flush">
    ${ui.tabel([{ label: 'Tanggal' }, { label: 'Nama' }, { label: 'No. Identitas' }, { label: 'Kontak' }, { label: 'Paket' }, { label: 'Area' },
    { label: 'Lokasi (share lokasi)' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
    rows.map(d => ({
      cells: [
        { html: ui.waktu(d.created_at) },
        { html: `<strong>${ui.esc(d.nama)}</strong><span class="sub">${ui.esc(d.alamat || '')}</span>` },
        {
          html: d.nomor_identitas
            ? `${ui.esc(d.jenis_identitas_nama || 'Identitas')}<span class="sub mono">${ui.esc(d.nomor_identitas)}</span>`
            : '<span class="muted small">belum diisi</span>'
        },
        { html: `${ui.esc(d.telepon)}<span class="sub">${ui.esc(d.email || '')}</span>` },
        { html: ui.esc(d.paket_nama || '-') },
        { html: ui.esc(d.area_nama || '-') },
        {
          html: d.koordinat
            ? `<a class="btn btn-xs btn-teal" href="https://www.google.com/maps?q=${encodeURIComponent(d.koordinat)}" target="_blank" rel="noopener">${ui.icon('map', 13)} Buka peta</a>
               <span class="sub mono">${ui.esc(d.koordinat)}</span>`
            : `<a class="btn btn-xs btn-ghost" href="${minta(d)}" target="_blank" rel="noopener">${ui.icon('chat', 13)} Minta lokasi</a>
               <span class="sub muted">belum dibagikan</span>`
        },
        { html: ui.badge(d.status, d.status === 'baru' ? 'amber' : d.status === 'disetujui' ? 'green' : 'slate') },
        {
          html: d.status === 'baru' ? `<form method="post" action="${base}/admin/pendaftar/${d.id}/setujui" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="btn btn-xs btn-primary" type="submit">Setujui</button></form>
          <form method="post" action="${base}/admin/pendaftar/${d.id}/tolak" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="btn btn-xs btn-ghost" type="submit" data-confirm="Tolak pendaftar ini?">Tolak</button></form>`
            : `<a class="btn btn-xs btn-ghost" href="${minta(d)}" target="_blank" rel="noopener">${ui.icon('chat', 13)} WA</a>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada pendaftar dari portal publik.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Pendaftaran Pasang Baru', subtitle: 'Daftar pemasangan baru dari portal publik', body }));
});

r.post('/pendaftar/:id/setujui', auth.guard('pelanggan'), (req, res) => {
  const d = db.prepare('SELECT * FROM pendaftar WHERE id=?').get(req.params.id);
  if (!d || d.status !== 'baru') return auth.go(res, '/admin/pendaftar', '', 'Pendaftar tidak ditemukan atau sudah diproses.');
  let kode = kodeLib.kodePelangganBaru(d.area_id);
  const status = db.prepare("SELECT id FROM status_pelanggan WHERE nama LIKE 'Aktif%'").get();
  const jenisId = d.jenis_identitas_id && db.prepare('SELECT id FROM jenis_identitas WHERE id = ?').get(d.jenis_identitas_id)
    ? Number(d.jenis_identitas_id) : null;
  /* Nomor identitas pendaftar yang kosong juga dilanjutkan otomatis berurutan. */
  const nomorIdentitas = String(d.nomor_identitas || '').trim() || kodeLib.nomorIdentitasBerikut();
  const info = db.prepare(`INSERT INTO pelanggan (kode, nama, nomor_identitas, jenis_identitas_id, telepon, email, alamat, area_id,
      status_id, koordinat, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?)`).run(kode, d.nama, nomorIdentitas, jenisId, d.telepon, d.email, d.alamat,
    d.area_id, status ? status.id : null, d.koordinat || '', ui.today(), nowISO());
  const pid = info.lastInsertRowid;
  if (d.paket_id) {
    const paket = db.prepare('SELECT * FROM paket WHERE id=?').get(d.paket_id);
    const saran = kodeLib.kodeBerikut(d.area_id);
    const lk = saran.ok ? saran.kode : kodeLib.kodeBerikutPrefix('lyn');
    // Jatuh tempo mengikuti tanggal persetujuan (real time) & auto isolir default Ya.
    db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, area_id, alamat, koordinat, tarif, tanggal_aktif, jatuh_tempo, auto_isolir, status)
      VALUES (?,?,?,?,?,?,?,?,?,1, 'aktif')`).run(lk, pid, paket.id, d.area_id || null, d.alamat, d.koordinat || '',
      paket.harga, ui.today(), ui.jatuhTempoDefault());
    // Kode pelanggan memakai No. layanan.
    try { db.prepare('UPDATE pelanggan SET kode = ? WHERE id = ?').run(lk, pid); kode = lk; } catch (err) { /* kode sudah dipakai */ }
  }
  db.prepare("UPDATE pendaftar SET status='disetujui' WHERE id=?").run(d.id);
  /* Pendaftar yang disetujui = pelanggan baru yang harus dipasang → buat tiket
     pasang baru agar muncul di dashboard Monitoring Tiket Pasang Baru. */
  let pesanTiket = '';
  try {
    const layananBaru = db.prepare('SELECT id FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pid);
    const out = require('../lib/tiket-pasang').buatOtomatis({
      pelangganId: pid, layananId: layananBaru ? layananBaru.id : null,
      oleh: req.user.nama, sumber: 'web', catatan: `Dari pendaftaran web: ${d.nama}`
    });
    if (out && out.dibuat) pesanTiket = ` ${out.message}`;
  } catch (err) { pesanTiket = ` Tiket pasang baru gagal dibuat: ${err.message}`; }
  auth.audit(req, 'setujui pendaftar', 'pendaftar', d.id, `${d.nama} → ${kode}`);
  auth.go(res, `/admin/pelanggan/${pid}`, `Pendaftar ${d.nama} disetujui sebagai pelanggan ${kode}.${pesanTiket}`);
});

r.post('/pendaftar/:id/tolak', auth.guard('pelanggan'), (req, res) => {
  db.prepare("UPDATE pendaftar SET status='ditolak' WHERE id=?").run(req.params.id);
  auth.go(res, '/admin/pendaftar', 'Pendaftar ditolak.');
});

module.exports = r;
module.exports.opts = opts;
/* Dipakai impor Excel massal & pemanggil lain agar aturannya persis sama. */
module.exports.buatPelangganBaru = buatPelangganBaru;

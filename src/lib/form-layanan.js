'use strict';

/**
 * Form Layanan Baru / Edit Layanan — susunan kartu & field SAMA dengan form
 * input pelanggan baru supaya operator tidak perlu belajar dua tata letak:
 *   Data Layanan · Konfigurasi Mikrotik · Billing · Isolir · Integrasi GenieACS · Lokasi & FTTH
 *
 * Field memakai nama & id yang sama (`f-*`) sehingga `public/js/pelanggan-form.js`
 * (cek router, pilih/buat/sinkron user, port ODP, serial ONT, OLT, simulasi isolir,
 * peta) langsung bekerja tanpa duplikasi logika.
 */

const { db, getSetting } = require('../db');
const ui = require('../ui');
const formPelanggan = require('./form-pelanggan');

const { opsiMaster, defaultLayanan, PROVIDER_AKSI, v, isOn } = formPelanggan;

function ringkasOnt() {
  return require('./ont-stok').ringkasOnt();
}

/**
 * @param {object} res respons express
 * @param {object} data baris layanan (kosong untuk layanan baru)
 * @param {object} opts { daftarPelanggan, error }
 */
function formLayanan(res, data = {}, opts = {}) {
  const o = opsiMaster();
  const d = { ...defaultLayanan(), ...data };
  const base = res.locals.base;
  const isEdit = !!data.id;
  const error = opts.error || '';
  const daftarPelanggan = opts.daftarPelanggan
    || db.prepare('SELECT id, kode, nama FROM pelanggan ORDER BY nama').all();
  const ontRingkas = ringkasOnt();
  const tampilSemua = isOn(d, 'tampilkan_semua_paket', 0);
  const paketAktif = o.paket.filter(p => Number(p.aktif) === 1);
  const modeAktif = v(d, 'mt_action', 'baru');

  const kartu = (judul, sub, isi, extra = '') => `<section class="card">
    <header class="card-head"><div><h2>${judul}</h2>${sub ? `<p>${sub}</p>` : ''}</div>${extra}</header>
    <div class="card-body">${isi}</div></section>`;

  const radioMode = (key, label) => `<label class="radio-pill">
    <input type="radio" name="mt_action" value="${key}"${modeAktif === key ? ' checked' : ''}>
    <span>${ui.esc(label)}</span></label>`;

  /* ------------------------------------------- Data layanan & pelanggan */
  const dataLayanan = `<div class="form-grid cols-3">
    ${ui.fld('Pelanggan', `<select class="input" name="pelanggan_id" id="f-pelanggan_id" required>
        <option value="">Pilih pelanggan</option>
        ${daftarPelanggan.map(p => `<option value="${p.id}"${String(v(d, 'pelanggan_id')) === String(p.id) ? ' selected' : ''}>${ui.esc(p.kode)} — ${ui.esc(p.nama)}</option>`).join('')}
      </select>`, isEdit ? '' : 'Pelanggan bisa dipindah kapan saja.')}
    ${ui.fldRaw('No. Layanan',
      `<div class="row" style="gap:6px;align-items:center">
        <input class="input" name="kode" id="f-kode" value="${ui.esc(v(d, 'kode'))}" placeholder="otomatis dari kode area" autocomplete="off" style="flex:1">
        <button class="btn btn-ghost btn-sm" type="button" id="btn-kode-ulang" title="Buat ulang dari kode area">${ui.icon('refresh', 15)}</button>
      </div>`, 'Awalan mengikuti kode area yang dipilih (CIKONENG → <span class="mono">ckn00001</span>).')}
    <div class="full" id="kode-info" style="margin-top:-6px"></div>
    ${ui.fld('Area', ui.select('area_id', o.area.map(a => [a.id, `${a.kode_area} — ${a.nama}`]), v(d, 'area_id'), { placeholder: 'Pilih area' }))}
    ${ui.fld('Status layanan', ui.select('status', [['aktif', 'Aktif'], ['isolir', 'Isolir'], ['nonaktif', 'Nonaktif'], ['pending', 'Pending'], ['berhenti', 'Berhenti']], v(d, 'status', 'aktif')))}
    ${ui.fld('Tanggal aktif', ui.input('tanggal_aktif', v(d, 'tanggal_aktif', ui.today()), { type: 'date' }))}
    ${ui.fld('Alamat instalasi', ui.input('alamat', v(d, 'alamat'), { placeholder: 'Alamat pemasangan layanan' }), '', 'full')}
  </div>`;

  /* ------------------------------------------------ Konfigurasi Mikrotik */
  const konfigMikrotik = `
  <div class="mt-box">
    <div class="form-grid cols-3">
      ${ui.fldRaw('Router Aktif',
        ui.select('mikrotik_id', o.mikrotik.map(m => [m.id, `${m.nama} - ${m.host}`]), v(d, 'mikrotik_id'), { placeholder: 'Pilih router / Mikrotik' }), '', 'full')}
    </div>
    <div class="mt-status-row">
      <button class="btn btn-ghost btn-sm" type="button" id="btn-cek-router">${ui.icon('signal', 15)} Cek Koneksi</button>
      <span class="mt-status" id="router-status" data-state="idle">${ui.icon('router', 14)} Belum dicek</span>
      <span class="spacer"></span>
      <span class="mt-cache" id="cache-info">Data router belum dimuat</span>
      <button class="btn btn-ghost btn-sm" type="button" id="btn-realtime">${ui.icon('refresh', 14)} Ambil Realtime</button>
    </div>

    <div class="radio-pills" role="tablist">${radioMode('pilih', 'Pilih User Mikrotik')}${radioMode('baru', 'Buat User Baru')}${radioMode('sinkron', 'Sinkronisasi User')}</div>

    <div class="mt-panel" data-panel="pilih">
      <div class="form-grid">
        ${ui.fld('Profil', `<select class="input" name="pilih_profile" id="f-pilih_profile" data-current="${ui.esc(v(d, 'pilih_profile'))}"><option value="">Pilih profil dari router</option></select>`)}
        ${ui.fld('User Mikrotik', `<select class="input" name="pilih_user" id="f-pilih_user" data-current="${ui.esc(v(d, 'pilih_user'))}"><option value="">Pilih user PPPoE yang sudah ada</option></select>`)}
        ${ui.fld('Kata Sandi', ui.input('pilih_pass', '', { type: 'password', autocomplete: 'new-password', placeholder: 'Kata sandi user terpilih' }))}
      </div>
      <p class="small muted" style="margin-top:10px">Menautkan user yang sudah ada di router tanpa membuat secret baru.</p>
    </div>

    <div class="mt-panel" data-panel="baru">
      <div class="form-grid">
        ${ui.fld('Profil', `<select class="input" name="profil_label" id="f-profil_label" data-current="${ui.esc(v(d, 'profil_label', 'default'))}"><option value="default">default</option></select>`, 'Label profil layanan.')}
        ${ui.fld('Mode User', ui.select('mode_user', [['pppoe', 'PPPOE'], ['hotspot', 'Hotspot']], v(d, 'mode_user', 'pppoe')))}
        ${ui.fld('Tipe IP', ui.select('tipe_ip', [['dhcp', 'DHCP'], ['static', 'Static']], v(d, 'tipe_ip', 'dhcp')))}
        ${ui.fld('Profil Mikrotik', `<select class="input" name="profile_router" id="f-profile_router" data-current="${ui.esc(v(d, 'profile_router', 'default'))}"><option value="default">default</option></select>`, 'PPP profile yang dikirim ke router.')}
        ${ui.fld('User Mikrotik', ui.input('pppoe_user', v(d, 'pppoe_user'), { placeholder: 'cth. 400004', autocomplete: 'off' }), 'Wajib untuk bisa cek koneksi & sinkron.')}
        ${ui.fld('Kata Sandi', ui.input('pppoe_pass', v(d, 'pppoe_pass'), { type: 'text', autocomplete: 'off' }))}
        ${ui.fld('Local Address', ui.input('local_address', v(d, 'local_address'), { placeholder: '10.10.10.1' }), 'Khusus PPPoE. Kosongkan untuk default profile.')}
        ${ui.fld('Remote Address', ui.input('remote_address', v(d, 'remote_address'), { placeholder: '10.10.10.100' }), 'IP yang diberikan ke pelanggan (mode static).')}
        ${ui.fld('MAC Address', ui.input('mac_address', v(d, 'mac_address'), { placeholder: 'AA:BB:CC:DD:EE:FF' }), '', 'full')}
      </div>
    </div>

    <div class="mt-panel" data-panel="sinkron">
      <div class="form-grid">
        ${ui.fld('User Mikrotik yang disinkronkan', `<select class="input" name="sinkron_user" id="f-sinkron_user" data-current="${ui.esc(v(d, 'sinkron_user', v(d, 'pppoe_user')))}"><option value="">Pilih user dari router</option></select>`)}
        ${ui.fld('Profil tujuan', `<select class="input" name="sinkron_profile" id="f-sinkron_profile" data-current="${ui.esc(v(d, 'sinkron_profile', v(d, 'profile_router', 'default')))}"><option value="default">default</option></select>`)}
        ${ui.fld('Kata Sandi baru', ui.input('sinkron_pass', '', { type: 'password', autocomplete: 'new-password' }), 'Kosongkan = kata sandi tidak diubah.')}
      </div>
      <p class="small muted" style="margin-top:10px">Sinkronisasi menulis ulang PPPoE secret di router (password, profile, status aktif) sesuai data layanan ini.</p>
    </div>
  </div>`;

  /* ------------------------------------------------------------- Billing */
  const billing = `<div class="form-grid cols-3">
    <div class="fld full">
      <span class="fld-label">Paket</span>
      <div class="row" style="gap:10px;align-items:center">
        <span style="flex:1;min-width:220px"><select class="input" name="paket_id" id="f-paket_id">
          <option value="">Pilih paket</option>
          ${o.paket.map(p => `<option value="${p.id}" data-nonaktif="${Number(p.aktif) === 1 ? '0' : '1'}" data-harga="${p.harga}"${String(v(d, 'paket_id')) === String(p.id) ? ' selected' : ''}>${ui.esc(p.nama)} (${ui.rp(p.harga)})</option>`).join('')}
        </select></span>
        <label class="chk"><input type="checkbox" name="tampilkan_semua_paket" value="1"${tampilSemua ? ' checked' : ''}><span>Tampilkan semua paket</span></label>
      </div>
    </div>
    ${ui.fld('Harga Paket', ui.input('tarif', v(d, 'tarif'), { type: 'number', min: 0 }), 'Kosongkan = mengikuti harga paket.')}
    ${ui.fld('Tipe Pembayaran', ui.select('billing_tipe', [['pascabayar', 'Pasca Bayar'], ['prabayar', 'Pra Bayar']], v(d, 'billing_tipe', 'pascabayar')))}
    ${ui.fldRaw('Jatuh Tempo', ui.input('jatuh_tempo', v(d, 'jatuh_tempo', '1'), { type: 'number', min: 1, max: 31 }), 'Tanggal acuan 1–31.')}
    ${ui.fld('Kode Unik', ui.select('kode_unik_aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], String(v(d, 'kode_unik_aktif', 1))))}
    ${ui.fld('Nomor Kode Unik', ui.input('kode_unik_manual', v(d, 'kode_unik_manual', 0), { type: 'number', min: 0, max: 999 }), 'Terisi otomatis melanjutkan nomor paket yang dipilih. Isi 0 = tetap dilanjutkan otomatis.')}
    ${ui.fld('Bulan Jatuh Tempo', ui.select('bulan_jatuh_tempo', [['sesuai-periode', 'Sesuai Periode Tagihan'], ['bulan-berikutnya', 'Bulan Berikutnya']], v(d, 'bulan_jatuh_tempo', 'sesuai-periode')))}
    ${ui.fld('PPN', ui.select('ppn', [['0', 'Tidak'], ['1', 'Ya']], String(v(d, 'ppn', 0))), `Pajak ${ui.esc(getSetting('billing.pajak_persen', '0'))}% dari Pengaturan.`)}
    ${ui.fld('Kirim Tagihan', ui.select('kirim_tagihan', [['1', 'Ya'], ['0', 'Tidak']], String(v(d, 'kirim_tagihan', 1))), 'Kirim WhatsApp saat tagihan dibuat.')}
    ${ui.fld('Penyesuaian Jatuh Tempo', ui.select('penyesuaian_jatuh_tempo', [['tetap', 'Jatuh tempo tetap (default)'], ['menyesuaikan', 'Menyesuaikan tanggal bayar']], v(d, 'penyesuaian_jatuh_tempo', 'tetap')))}
    ${ui.fld('Diskon', ui.input('diskon', v(d, 'diskon', 0), { type: 'number', min: 0 }))}
    ${ui.fld('Catatan Item', ui.input('catatan_item', v(d, 'catatan_item')))}
    <div class="full">${ui.checkbox('buat_tagihan_saat_simpan', isOn(d, 'buat_tagihan_saat_simpan', 0), 'Buat Tagihan Saat Simpan')}</div>
  </div>`;

  /* -------------------------------------------------------------- Isolir */
  const isolir = `
  <div class="cache-note" id="isolir-simulasi">${ui.icon('info', 15)}
    <span>Simulasi: jatuh tempo tanggal <strong id="sim-tempo">${ui.esc(v(d, 'jatuh_tempo', '1'))}</strong>
      → tagihan berikutnya jatuh tempo <strong id="sim-tagihan">—</strong>, isolir otomatis mulai
      <strong id="sim-isolir">—</strong> (maks. <span id="sim-maks">${ui.esc(v(d, 'maks_hari_isolir', '0'))}</span> hari setelah jatuh tempo).</span>
  </div>
  <div class="form-grid cols-3">
    ${ui.fld('Auto Isolir', ui.select('auto_isolir', [['1', 'Ya'], ['0', 'Tidak']], String(v(d, 'auto_isolir', 0))))}
    ${ui.fld('Maks. Hari Isolir', ui.input('maks_hari_isolir', v(d, 'maks_hari_isolir', 0), { type: 'number', min: 0 }), '0 = isolir begitu jatuh tempo lewat.')}
    ${ui.fld('Aksi', ui.select('aksi_isolir', PROVIDER_AKSI, v(d, 'aksi_isolir', 'change-profile')))}
  </div>
  <p class="small muted" style="margin-top:10px">Penjadwal isolir berjalan tiap 10 menit. Hanya layanan dengan Auto Isolir = Ya yang diproses.</p>`;

  /* ------------------------------------------------------- Integrasi ACS */
  const acs = `<div class="form-grid">
    ${ui.fld('ACS', ui.select('acs_id', o.acs.map(a => [a.id, a.nama]), v(d, 'acs_id'), { placeholder: '— Pilih ACS —' }))}
    ${ui.fld('Device ID', ui.input('device_id', v(d, 'device_id'), { placeholder: 'Contoh: CPE-XXXX' }))}
  </div>
  <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)} Integrasi TR-069/GenieACS belum aktif — kolom ini disimpan sebagai referensi perangkat.</div>`;

  /* ---------------------------------------------------- Lokasi & FTTH */
  const lokasi = `<div class="form-grid cols-3">
    ${ui.fld('Alamat Layanan', ui.textarea('alamat', v(d, 'alamat'), { rows: 2 }), '', 'full')}
    ${ui.fld('Latitude', ui.input('latitude', v(d, 'latitude'), { placeholder: '-6.9924050' }))}
    ${ui.fld('Longitude', ui.input('longitude', v(d, 'longitude'), { placeholder: '107.6781120' }))}
    ${ui.fld('Titik Koordinat', ui.input('koordinat', v(d, 'koordinat'), { placeholder: '-6.9924050,107.6781120' }), '', 'full')}
    <div class="full"><div class="row" style="gap:8px">
      <button class="btn btn-ghost btn-sm" type="button" id="btn-peta">${ui.icon('map', 15)} Tampilkan Peta</button>
      <span class="small muted">Klik pada peta untuk mengisi Latitude/Longitude.</span>
    </div></div>
    ${ui.fldRaw('Serial Number (ONT)',
      `<div class="row" style="gap:6px;align-items:center">
        <input class="input" name="serial_number" id="f-serial_number" list="list-ont" value="${ui.esc(v(d, 'serial_number'))}" placeholder="SN ONT dari stok" autocomplete="off" style="flex:1">
        <button class="btn btn-ghost btn-sm" type="button" id="btn-cek-serial">${ui.icon('search', 15)} Cek</button>
      </div>
      <datalist id="list-ont">${o.ont.map(i => `<option value="${ui.esc(i.serial)}">${ui.esc(i.nama)} · stok ${i.stok}</option>`).join('')}</datalist>`,
      'Diganti → ONT lama kembali ke stok, ONT baru diambil dari stok.', 'full')}
    <div class="full" id="serial-info"></div>
    ${ui.fld('OLT', ui.select('olt_id', o.olt.map(x => [x.id, `${x.nama} — ${x.host}`]), v(d, 'olt_id'), { placeholder: 'Tanpa OLT' }))}
    ${ui.fldRaw('OLT Port',
      `<div class="row" style="gap:6px;align-items:center">
        <input class="input" name="olt_port" id="f-olt_port" list="list-olt-port" value="${ui.esc(v(d, 'olt_port'))}" placeholder="cth. 1/1/1:5" autocomplete="off" style="flex:1">
        <button class="btn btn-ghost btn-sm" type="button" id="btn-baca-olt">${ui.icon('signal', 15)} Baca</button>
      </div>
      <datalist id="list-olt-port"></datalist>`, 'Pilihan port berasal dari ONU yang benar-benar dibaca dari OLT.')}
    ${ui.fld('ODC', `<select class="input" name="odc_id" id="f-odc_id" data-current="${ui.esc(v(d, 'odc_id'))}">
        <option value="">Tanpa ODC</option>
        ${o.odc.map(x => `<option value="${x.id}" data-area="${x.area_id || ''}"${String(v(d, 'odc_id')) === String(x.id) ? ' selected' : ''}>${ui.esc(x.kode)} — ${ui.esc(x.nama)} (${x.jumlah_odp} ODP)</option>`).join('')}
      </select>`, 'Daftar ODC mengikuti area yang dipilih.')}
    ${ui.fld('ODP', `<select class="input" name="odp_id" id="f-odp_id" data-current="${ui.esc(v(d, 'odp_id'))}">
        <option value="">Pilih ODP</option>
        ${o.odp.map(x => `<option value="${x.id}" data-area="${x.area_id || ''}" data-odc="${x.odc_id || ''}"${String(v(d, 'odp_id')) === String(x.id) ? ' selected' : ''}>${ui.esc(x.kode)} — ${ui.esc(x.nama)} (${x.port_terpakai}/${x.kapasitas || x.port_total} port)</option>`).join('')}
      </select>`, 'ODP mengikuti ODC & area.')}
    ${ui.fld('Port ODP', `<select class="input" name="port_odp" id="f-port_odp" data-current="${ui.esc(v(d, 'port_odp'))}" disabled><option value="">Pilih ODP dulu</option></select>`, 'Port yang dipakai pelanggan pada ODP.')}
    <div class="full" id="olt-info"></div>
    ${ui.fld('Catatan', ui.textarea('catatan', v(d, 'catatan'), { rows: 2 }), '', 'full')}
  </div>
  <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)} Stok ONT: <strong>${ui.num(ontRingkas.tersedia)}</strong> tersedia ·
    <strong>${ui.num(ontRingkas.terpasang)}</strong> terpasang dari ${ui.num(ontRingkas.total)} unit.
    <a href="${base}/admin/inventaris?ont=1">Kelola stok ONT →</a></div>
  <div id="peta-picker" class="map-shell" style="display:none;margin-top:14px"><div id="map-input" style="height:320px"></div></div>`;

  const body = `
  ${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span></div>` : ''}
  <div class="row between" style="margin-bottom:14px">
    <div class="row" style="gap:8px">
      <a class="btn btn-ghost btn-sm" href="${base}/admin/layanan">← Kembali ke Layanan</a>
      ${isEdit ? `<a class="btn btn-ghost btn-sm" href="${base}/admin/layanan/${d.id}">${ui.icon('eye', 14)} Detail Layanan</a>` : ''}
      ${isEdit && d.pelanggan_id ? `<a class="btn btn-ghost btn-sm" href="${base}/admin/pelanggan/${d.pelanggan_id}">${ui.icon('user', 14)} Detail Pelanggan</a>` : ''}
    </div>
    <span class="small muted">${isEdit ? `Layanan <span class="mono">${ui.esc(d.kode || '')}</span>` : 'Layanan baru'}</span>
  </div>
  <form method="post" action="${base}/admin/layanan${isEdit ? '/' + d.id : ''}" id="form-pelanggan" data-base="${ui.esc(base)}"
    data-odp='${ui.esc(JSON.stringify(o.odp.map(x => ({ id: x.id, kode: x.kode, kapasitas: x.kapasitas || x.port_total || 8, area: x.area_id || '', odc: x.odc_id || '' }))))}'>
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    ${kartu('Data Layanan', 'Pelanggan, nomor layanan, area, dan status', dataLayanan)}
    ${kartu('Konfigurasi Mikrotik', 'Hubungkan layanan ke router lewat IP + port API', konfigMikrotik,
      '<span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">RouterOS API</span>')}
    ${kartu('Billing', 'Paket, harga, periode, kode unik, dan tagihan', billing)}
    ${kartu('Isolir', 'Aturan isolir otomatis untuk layanan ini', isolir)}
    ${kartu('Integrasi GenieACS', 'Penomoran perangkat TR-069', acs, '<span class="badge" style="--b-bg:var(--warn-soft);--b-ink:#92400e">Segera</span>')}
    ${kartu('Lokasi & FTTH', 'Alamat, koordinat, perangkat optik, dan port ODP', lokasi)}
    <div class="form-actions">
      <button class="btn btn-primary" type="submit">${ui.icon('check', 16)} ${isEdit ? 'Simpan perubahan' : 'Simpan layanan'}</button>
      <a class="btn btn-ghost" href="${base}/admin/layanan">Batal</a>
    </div>
  </form>`;

  return ui.layoutAdmin(res, {
    title: isEdit ? 'Edit Layanan' : 'Layanan Baru',
    subtitle: isEdit ? (d.kode || '') : 'Susunan sama dengan input pelanggan baru',
    body,
    script: `<script src="${base}/assets/js/pelanggan-form.js?v=${res.locals.assetVersion}"></script>`
  });
}

module.exports = { formLayanan };

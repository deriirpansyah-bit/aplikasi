'use strict';

/**
 * Form input pelanggan baru — tata letak mengikuti aplikasi billing referensi:
 * Data Pelanggan · Konfigurasi Mikrotik · Billing · Isolir · Integrasi GenieACS ·
 * Lokasi & FTTH (termasuk Port ODP).
 *
 * Bagian dinamis (profil/user dari router, peta, port ODP) diisi oleh
 * public/js/pelanggan-form.js lewat endpoint /admin/api/*.
 */

const { db, getSetting } = require('../db');
const ui = require('../ui');
const util = require('./util');

/* Pilihan aksi isolir. Nama profil isolir (`isolir.profile`, default EXPIRED)
   disebut apa adanya — permintaan pemilik aplikasi: untuk layanan berstatus
   **isolir**, aksi yang dijalankan ke router selalu
   **Change Profile (ganti ppp profile "EXPIRED")**. */
const PROVIDER_AKSI = require('./isolir').opsiAksi();

/**
 * HTML pratinjau **jadwal isolir bulanan** (chips): setiap bulan menampilkan
 * tanggal isolir yang benar-benar akan dipakai penjadwal. Bulan yang tanggalnya
 * disesuaikan (mis. 31 → 28 di Februari) diberi penanda.
 * @param {Array} jadwal hasil `isolir.jadwalBulanan()`
 */
function pratinjauIsolirHtml(jadwal) {
  if (!jadwal || !jadwal.length) {
    return '<span class="small muted">Isi Tanggal Isolir (1–31) atau Maks. Hari Isolir untuk melihat jadwal.</span>';
  }
  const singkat = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return jadwal.map(r => {
    const bl = parseInt(r.periode.slice(5, 7), 10) - 1;
    const label = `${singkat[bl]} ${r.periode.slice(0, 4)}`;
    return `<span class="jadwal-chip${r.disesuaikan ? ' disesuaikan' : ''}" title="${ui.esc(r.keterangan)}">`
      + `<span class="jc-bulan">${label}</span>`
      + `<span class="jc-tgl">${r.hari}</span>`
      + (r.disesuaikan ? `<span class="jc-tanda" aria-label="disesuaikan">hari terakhir</span>` : '')
      + '</span>';
  }).join('');
}

function opsiMaster() {
  const all = (sql) => db.prepare(sql).all();
  return {
    status: all('SELECT id, nama FROM status_pelanggan ORDER BY id'),
    jenis: all('SELECT id, nama FROM jenis_pelanggan ORDER BY id'),
    identitas: all('SELECT id, nama FROM jenis_identitas ORDER BY id'),
    area: all('SELECT id, nama, kode_area FROM area WHERE aktif = 1 ORDER BY nama'),
    odc: all(`SELECT o.id, o.kode, o.nama, o.area_id, o.port_total,
        (SELECT COUNT(*) FROM odp p WHERE p.odc_id = o.id) AS jumlah_odp FROM odc o ORDER BY o.kode`),
    olt: all('SELECT id, nama, host, port, vendor, status FROM olt WHERE aktif = 1 ORDER BY nama'),
    // stok aset berserial yang masih tersedia (ONT & perangkat lain) — dipakai datalist serial
    ont: require('./ont-stok').serialTersedia(300),
    odp: all(`SELECT o.id, o.kode, o.nama, o.kapasitas, o.port_total, o.area_id, o.odc_id, a.nama AS area,
        (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = o.id AND l.port_odp IS NOT NULL) AS port_terpakai
      FROM odp o LEFT JOIN area a ON a.id = o.area_id ORDER BY o.kode`),
    paket: all('SELECT id, nama, harga, kecepatan_down, kecepatan_up, aktif FROM paket ORDER BY urutan, harga'),
    media: all('SELECT id, nama FROM media_koneksi ORDER BY id'),
    mitra: all('SELECT id, nama FROM mitra WHERE aktif = 1 ORDER BY nama'),
    mikrotik: all('SELECT id, nama, host, port, api_port, mode, status, versi, integrasi FROM mikrotik WHERE aktif = 1 ORDER BY nama'),
    acs: all('SELECT id, nama, url, aktif FROM acs ORDER BY nama'),
    sales: require('./fee').daftarSalesAktif()
  };
}

function v(data, key, fallback = '') {
  return data[key] == null || data[key] === '' ? fallback : data[key];
}

function isOn(data, key, fallback = 1) {
  const val = data[key] == null ? fallback : data[key];
  return Number(val) === 1 || val === '1' || val === true || val === 'on';
}

/** Pengaturan default dari halaman Pengaturan Layanan. */
function defaultLayanan() {
  return {
    profil_label: getSetting('layanan.profile_default', 'default'),
    profile_router: getSetting('layanan.profile_default', 'default'),
    // Jatuh tempo mengikuti TANGGAL HARI INI (real time), bukan angka statis 10.
    jatuh_tempo: ui.jatuhTempoDefault(),
    mode_user: 'pppoe',
    tipe_ip: 'dhcp',
    billing_tipe: 'pascabayar',
    bulan_jatuh_tempo: 'sesuai-periode',
    penyesuaian_jatuh_tempo: 'tetap',
    kode_unik_aktif: 1,
    // Nomor diisi saat render mengikuti PAKET yang dipilih (penomoran per paket);
    // 0 = server tetap melanjutkan otomatis bila field ini tidak diubah.
    kode_unik_manual: 0,
    ppn: 0,
    kirim_tagihan: 1,
    kirim_wa_pelanggan: 1,
    kirim_wa_grup: 1,
    buat_tagihan_saat_simpan: 0,
    auto_isolir: 1,
    maks_hari_isolir: 0,
    isolir_tanggal: 0,
    aksi_isolir: 'change-profile'
  };
}

/**
 * Render form pelanggan baru (juga dipakai saat validasi gagal agar isian tidak hilang).
 * @param {object} res respons express (untuk base/csrf)
 * @param {object} data isian sebelumnya
 * @param {string} error pesan galat
 */
function formPelangganBaru(res, data = {}, error = '', dupHref = '') {
  const o = opsiMaster();
  o.base = res.locals.base || '';
  const d = { ...defaultLayanan(), ...data };
  const base = res.locals.base;
  const paketAktif = o.paket.filter(p => Number(p.aktif) === 1);
  const tampilSemua = isOn(d, 'tampilkan_semua_paket', 0);
  const serialRingkas = require('./ont-stok').ringkasSerial();
  /* Nomor kode unik mengikuti PAKET yang sedang dipilih (penomoran per paket).
     Selama paket belum dipilih, field dibiarkan KOSONG (bukan menampilkan nomor
     paket lain) — nomor diisi oleh JS begitu paket dipilih, dan server tetap
     melanjutkan otomatis bila field kosong/0. */
  const paketKodeUnik = util.toInt(v(d, 'paket_id')) || 0;
  const kodeUnikUsulan = paketKodeUnik ? require('./kode').kodeUnikBerikut(paketKodeUnik) : 0;
  /* “Nomor identitas” terisi otomatis berurutan (1, 2, 3, …) — urutan dihitung
     dari nomor identitas pelanggan yang sudah ada (lihat lib/kode.js). */
  const identitasBerikut = require('./kode').nomorIdentitasBerikut();

  const kartu = (judul, sub, isi, extra = '') => `<section class="card">
    <header class="card-head"><div><h2>${judul}</h2>${sub ? `<p>${sub}</p>` : ''}</div>${extra}</header>
    <div class="card-body">${isi}</div></section>`;

  /* ------------------------------------------------- Data pelanggan */
  const dataPelanggan = `<div class="form-grid">
    ${ui.fldRaw('No. Layanan',
      `<div class="row" style="gap:6px;align-items:center">
        <input class="input" name="kode" id="f-kode" value="${ui.esc(v(d, 'kode'))}" placeholder="otomatis dari kode area" autocomplete="off" style="flex:1">
        <button class="btn btn-ghost btn-sm" type="button" id="btn-kode-ulang" title="Buat ulang dari kode area">${ui.icon('refresh', 15)}</button>
      </div>`,
      'Awalan mengikuti kode area yang dipilih (mis. CIKONENG → <span class="mono">ckn00001</span>). Boleh diubah manual, harus unik.', 'full')}
    <div class="full" id="kode-info" style="margin-top:-6px"></div>
    ${ui.fld('Nama lengkap / usaha', ui.input('nama', v(d, 'nama'), { required: true }), '', 'full')}
    ${ui.fldRaw('Nomor identitas',
    ui.input('nomor_identitas', v(d, 'nomor_identitas') || identitasBerikut, { placeholder: 'otomatis: 1, 2, 3, …' }),
    `Terisi otomatis berurutan (<strong>${ui.esc(identitasBerikut)}</strong>) — boleh diganti dengan nomor KTP/SIM/paspor.`)}
    ${ui.fld('Jenis identitas', ui.select('jenis_identitas_id', o.identitas.map(x => [x.id, x.nama]), v(d, 'jenis_identitas_id'), { placeholder: '—' }))}
    ${ui.fld('Telepon / WhatsApp', ui.input('telepon', v(d, 'telepon'), { placeholder: '08xx' }))}
    ${ui.fld('Email', ui.input('email', v(d, 'email'), { type: 'email' }))}
    ${ui.fld('Jenis pelanggan', ui.select('jenis_pelanggan_id', o.jenis.map(x => [x.id, x.nama]), v(d, 'jenis_pelanggan_id'), { placeholder: '—' }))}
    ${ui.fld('Status pelanggan', ui.select('status_id', o.status.map(x => [x.id, x.nama]), v(d, 'status_id'), { placeholder: '—' }))}
    ${ui.fldRaw('Sales',
      `<div class="row" style="gap:6px;align-items:center">
        <select class="input" name="sales_id" style="flex:1">
          <option value="">Tanpa sales</option>
          ${o.sales.map(x => `<option value="${x.id}"${String(v(d, 'sales_id')) === String(x.id) ? ' selected' : ''}>${ui.esc(x.nama)} — fee ${ui.esc(x.fee_tipe === 'nominal' ? 'Rp ' + ui.num(x.fee_nilai) : x.fee_nilai + '%')}</option>`).join('')}
        </select>
        <a class="btn btn-ghost btn-sm" href="${base}/admin/penjualan/sales" title="Input data sales">${ui.icon('plus', 14)} Sales</a>
      </div>`,
      'Dipakai Laporan Fee & Penjualan untuk mengelompokkan layanan per sales.', '')}
    ${ui.fld('Mitra / reseller', ui.select('mitra_id', o.mitra.map(x => [x.id, x.nama]), v(d, 'mitra_id'), { placeholder: 'Tanpa mitra' }))}
    ${ui.fldRaw('Media koneksi',
    `<select class="input" name="media_koneksi_id" id="f-media_koneksi_id">
        <option value="">—</option>
        ${o.media.map(x => `<option value="${x.id}" data-nama="${ui.esc(x.nama)}"${String(v(d, 'media_koneksi_id')) === String(x.id) ? ' selected' : ''}>${ui.esc(x.nama)}</option>`).join('')}
      </select>`,
    'Memilih media <strong>LAN</strong> memunculkan isian <strong>Nama Hub</strong> &amp; <strong>Port Hub</strong>.')}
    <div class="fld" data-media-lan hidden>
      <span class="fld-label">Nama Hub</span>
      ${ui.input('nama_hub', v(d, 'nama_hub'), { placeholder: 'cth. HUB-CIKONENG-01', id: 'f-nama_hub' })}
      <span class="fld-hint">Hanya untuk media koneksi LAN: nama hub/switch tempat pelanggan tersambung.</span>
    </div>
    <div class="fld" data-media-lan hidden>
      <span class="fld-label">Port Hub</span>
      ${ui.input('port_hub', v(d, 'port_hub'), { placeholder: 'cth. 12', id: 'f-port_hub' })}
      <span class="fld-hint">Nomor port pada hub/switch yang dipakai pelanggan (LAN).</span>
    </div>
    ${ui.fld('Area layanan', ui.select('area_id', o.area.map(a => [a.id, `${a.kode_area} — ${a.nama}`]), v(d, 'area_id'), { placeholder: 'Pilih area' }))}
    ${ui.fld('Tanggal daftar', ui.input('tanggal_daftar', v(d, 'tanggal_daftar', ui.today()), { type: 'date' }))}
    ${ui.fld('Tanggal lahir', ui.input('tanggal_lahir', v(d, 'tanggal_lahir'), { type: 'date' }),
      'Dipakai ucapan ulang tahun otomatis (opsional).')}
    ${ui.checkbox('aktif', isOn(d, 'aktif', 1), 'Pelanggan aktif')}
  </div>
  <div class="sub-box" style="margin-top:16px">
    <h4>${ui.icon('wallet', 14)} Biaya Awal</h4>
    <div class="form-grid cols-2">
      ${ui.fld('Biaya awal (Rp)', ui.input('biaya_awal', v(d, 'biaya_awal', 0), { type: 'number', min: 0 }),
    'Biaya pasang baru / biaya awal pelanggan (informasi & bisa dikirim lewat WhatsApp dengan variabel <span class="mono">{biayaawal}</span>).')}
      ${ui.fld('Keterangan biaya awal', ui.input('biaya_awal_ket', v(d, 'biaya_awal_ket'), { placeholder: 'cth. biaya pasang + kabel 50 m' }))}
    </div>
  </div>
  <div class="sub-box" style="margin-top:16px">
    <h4>${ui.icon('key', 14)} Akun Login Pelanggan</h4>
    <div class="form-grid cols-2">
      ${ui.fld('Username akun', ui.input('akun_username', v(d, 'akun_username'), { placeholder: 'kosong = No. Layanan', autocomplete: 'off' }),
    'Kosongkan untuk memakai <strong>No. Layanan</strong> sebagai username.')}
      ${ui.fld('Password akun (diisi manual)', ui.input('akun_password', '', { type: 'password', autocomplete: 'new-password' }),
    'Diisi manual saat input pelanggan. Akun dibuat dengan role <strong>Pelanggan</strong> dan dipakai masuk di <strong>Portal Pelanggan</strong> (<span class="mono">/portal</span>). Minimal 6 karakter — kosongkan bila akun belum perlu dibuat. Sandi tidak ditampilkan kembali di form ini.')}
    </div>
  </div>`;

  /* --------------------------------------------- Konfigurasi Mikrotik */
  const routerOpsi = o.mikrotik.map(m => [m.id, `${m.nama} - ${m.host}`]);
  const modeAktif = v(d, 'mt_action', 'baru');
  const radioMode = (key, label) => `<label class="radio-pill">
    <input type="radio" name="mt_action" value="${key}"${modeAktif === key ? ' checked' : ''}>
    <span>${ui.esc(label)}</span></label>`;

  const konfigMikrotik = `
  <div class="mt-box">
    <div class="form-grid cols-3">
      ${ui.fldRaw('Router Aktif <span class="req">*</span>',
        ui.select('mikrotik_id', routerOpsi, v(d, 'mikrotik_id'), { placeholder: 'Pilih router / Mikrotik', required: false }), '', 'full')}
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
        ${ui.fld('User Mikrotik', `<select class="input" name="pilih_user" id="f-pilih_user" data-current="${ui.esc(v(d, 'pilih_user'))}"><option value="">Pilih user PPPoE yang sudah ada</option></select>`,
    'Profil mengikuti user yang dipilih (dari router) — tidak perlu diisi manual.')}
        ${ui.fld('Kata Sandi', ui.input('pilih_pass', '', { type: 'password', autocomplete: 'new-password', placeholder: 'Kata sandi user terpilih' }))}
      </div>
      <p class="small muted" style="margin-top:10px">User yang sudah ada di router akan ditautkan ke pelanggan ini tanpa membuat secret baru.</p>
    </div>

    <div class="mt-panel" data-panel="baru">
      <div class="form-grid">
        ${ui.fld('Profil', `<select class="input" name="profil_label" id="f-profil_label" data-current="${ui.esc(v(d, 'profil_label', 'default'))}"><option value="default">default</option></select>`, 'Label profil layanan pelanggan.')}
        ${ui.fld('Mode User', ui.select('mode_user', [['pppoe', 'PPPOE'], ['hotspot', 'Hotspot']], v(d, 'mode_user', 'pppoe')))}
        ${ui.fld('Tipe IP', ui.select('tipe_ip', [['dhcp', 'DHCP'], ['static', 'Static']], v(d, 'tipe_ip', 'dhcp')))}
        ${ui.fld('Profil Mikrotik', `<select class="input" name="profile_router" id="f-profile_router" data-current="${ui.esc(v(d, 'profile_router', 'default'))}"><option value="default">default</option></select>`, 'PPP profile yang dikirim ke router.')}
        ${ui.fldRaw('User Mikrotik <span class="req">*</span>', ui.input('pppoe_user', v(d, 'pppoe_user'), { placeholder: 'cth. 400004', autocomplete: 'off' }), 'Dikosongkan = dibuat otomatis dari kode layanan.')}
        ${ui.fldRaw('Kata Sandi',
    `<div class="row" style="gap:6px;align-items:center">
      <input class="input" type="text" name="pppoe_pass" id="f-pppoe_pass" value="${ui.esc(v(d, 'pppoe_pass'))}"
        data-auto-pass="8" placeholder="8 angka otomatis" autocomplete="off" style="flex:1">
      <button class="btn btn-ghost btn-sm" type="button" id="btn-pass-acak" title="Acak kata sandi 8 angka">${ui.icon('refresh', 15)}</button>
    </div>`,
    'Terisi otomatis <strong>8 angka acak</strong>; boleh diganti manual.')}
        ${ui.fld('Local Address', ui.input('local_address', v(d, 'local_address'), { placeholder: '10.10.10.1' }), 'Khusus mode PPPoE. Kosongkan untuk default profile.')}
        ${ui.fld('Remote Address', ui.input('remote_address', v(d, 'remote_address'), { placeholder: '10.10.10.100' }), 'IP yang diberikan ke pelanggan (mode static).')}
        ${ui.fld('MAC Address', ui.input('mac_address', v(d, 'mac_address'), { placeholder: 'AA:BB:CC:DD:EE:FF' }), '', 'full')}
      </div>
    </div>

    <div class="mt-panel" data-panel="sinkron">
      <div class="form-grid">
        ${ui.fldRaw('User Mikrotik yang disinkronkan',
    `<div class="cari-user" data-cari-user>
            <select class="input" name="sinkron_user" id="f-sinkron_user" data-current="${ui.esc(v(d, 'sinkron_user'))}"><option value="">Pilih user dari router</option></select>
            <div class="cari-user-kotak">
              <span class="cari-user-ikon">${ui.icon('search', 15)}</span>
              <input class="input cari-user-input" type="search" id="f-cari-sinkron_user"
                placeholder="Ketik untuk mencari user…" autocomplete="off" data-cari-input
                aria-label="Cari user Mikrotik yang disinkronkan" aria-controls="cari-hasil-sinkron_user" aria-expanded="false">
              <button class="btn btn-ghost btn-xs cari-user-bersih" type="button" data-cari-bersih hidden title="Bersihkan pencarian">×</button>
            </div>
            <div class="cari-user-info small muted" data-cari-info></div>
            <div class="cari-user-hasil" id="cari-hasil-sinkron_user" data-cari-hasil role="listbox" hidden></div>
          </div>`,
    'Daftar user diambil dari router aktif. Ketik nama (atau profil) — hasilnya tampil otomatis tanpa klik.')}
        ${ui.fld('Profil tujuan', `<select class="input" name="sinkron_profile" id="f-sinkron_profile" data-current="${ui.esc(v(d, 'sinkron_profile', 'default'))}"><option value="default">default</option></select>`,
    'Terisi otomatis mengikuti profil user yang dipilih di router.')}
        ${ui.fld('Kata Sandi baru', ui.input('sinkron_pass', '', { type: 'password', autocomplete: 'new-password' }),
    'Terisi otomatis dari router saat user dipilih. Kosongkan = kata sandi tidak diubah.')}
      </div>
      <div class="sinkron-info small" id="sinkron-info" role="status" hidden></div>
      <p class="small muted" style="margin-top:10px">Sinkronisasi menautkan user yang sudah ada di router (password tidak diubah kecuali diisi).</p>
    </div>
  </div>`;

  /* -------------------------------------------------------- Billing */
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
    ${ui.fld('Harga Paket', ui.input('tarif', v(d, 'tarif', v(d, 'harga_paket')), { type: 'number', min: 0 }), 'Kosongkan = mengikuti harga paket.')}
    ${ui.fld('Tipe Pembayaran', ui.select('billing_tipe', [['pascabayar', 'Pasca Bayar'], ['prabayar', 'Pra Bayar']], v(d, 'billing_tipe', 'pascabayar')))}
    ${ui.fldRaw('Jatuh Tempo', ui.input('jatuh_tempo', v(d, 'jatuh_tempo', ui.jatuhTempoDefault()), { type: 'number', min: 1, max: 31 }), `Otomatis mengikuti <strong>tanggal hari ini (${ui.jatuhTempoDefault()})</strong> saat form dibuka; boleh diubah (1–31).`)}
    ${ui.fld('Kode Unik', ui.select('kode_unik_aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], String(v(d, 'kode_unik_aktif', 1))))}
    ${ui.fldRaw('Nomor Kode Unik',
      `<input class="input" type="number" min="0" max="999" name="kode_unik_manual" id="f-kode_unik_manual"
        data-kode-unik-auto="${ui.esc(kodeUnikUsulan || '')}" value="${ui.esc(kodeUnikUsulan || '')}"
        placeholder="otomatis mengikuti paket">`,
      `Terisi otomatis <strong>melanjutkan nomor terakhir paket yang dipilih</strong> (penomoran dipisah per paket,
        contoh: paket 15 Mbps 1 → 2 → 3, paket lain punya urutan sendiri). Nomor berikutnya:
        <span class="mono" data-kode-unik-berikut>${kodeUnikUsulan || '—'}</span>.
        <strong>Isi 0 = tetap dilanjutkan otomatis.</strong>`)}
    ${ui.fld('Bulan Jatuh Tempo', ui.select('bulan_jatuh_tempo', [['sesuai-periode', 'Sesuai Periode Tagihan'], ['bulan-berikutnya', 'Bulan Berikutnya']], v(d, 'bulan_jatuh_tempo', 'sesuai-periode')))}
    ${ui.fld('PPN', ui.select('ppn', [['0', 'Tidak'], ['1', 'Ya']], String(v(d, 'ppn', 0))), `Pajak ${ui.esc(getSetting('billing.pajak_persen', '0'))}% dari Pengaturan.`)}
    ${ui.fld('Kirim Tagihan', ui.select('kirim_tagihan', [['1', 'Ya'], ['0', 'Tidak']], String(v(d, 'kirim_tagihan', 1))),
      'Hanya dipakai bila <strong>Buat Tagihan Saat Simpan</strong> dicentang: invoice yang dibuat lalu '
      + 'dikirim WhatsApp (template tagihan baru). Tidak membuat invoice sendiri.')}
    ${ui.fld('Penyesuaian Jatuh Tempo', ui.select('penyesuaian_jatuh_tempo', [['tetap', 'Jatuh tempo tetap (default)'], ['menyesuaikan', 'Menyesuaikan tanggal bayar']], v(d, 'penyesuaian_jatuh_tempo', 'tetap')))}
    ${ui.fld('Diskon', ui.input('diskon', v(d, 'diskon', 0), { type: 'number', min: 0 }))}
    ${ui.fld('Catatan Item', ui.input('catatan_item', v(d, 'catatan_item')))}
    <div class="full">
      ${ui.checkbox('buat_tagihan_saat_simpan', isOn(d, 'buat_tagihan_saat_simpan', 0), 'Buat Tagihan Saat Simpan')}
      <p class="small muted" style="margin:6px 0 0" id="info-buat-tagihan" data-info-buat-tagihan>
        <strong>Dicentang:</strong> invoice <strong>bulan berjalan</strong> dibuat saat menyimpan
        &amp; jadwal isolir bulan ini langsung aktif (pasang 16 Nov + Tanggal Isolir 16 → invoice &amp;
        isolir 16 Nov bila belum lunas).<br>
        <strong>Tidak dicentang:</strong> tidak ada invoice dan tidak ada isolir di bulan berjalan —
        invoice &amp; isolir pertama jatuh di <strong>bulan berikutnya</strong>.
      </p>
    </div>
  </div>
  <div class="sub-box" style="margin-top:14px">
    <h4>${ui.icon('tag', 14)} Promo</h4>
    <p class="small muted" style="margin:0 0 8px">Opsional. Promo menurunkan harga tagihan selama masa promo
      (mis. Rp 154.000 → Rp 104.000/bulan selama 3 bulan), lalu <strong>otomatis</strong> kembali ke harga normal paket.
      Program promo dibuat di menu <a href="${base}/admin/promo">Promo</a>.</p>
    <div class="form-grid cols-2">
      ${ui.fld('Promo', (() => {
    const pr = require('./promo');
    const list = pr.pilihan(v(d, 'paket_id'));
    return `<select class="input" name="promo_id" id="f-promo_id">
          <option value="">— tanpa promo —</option>
          ${list.map(p => `<option value="${p.id}"${String(v(d, 'promo_id')) === String(p.id) ? ' selected' : ''}>${ui.esc(p.nama)} — ${ui.rp(p.harga_promo)}/bulan · ${p.durasi_bulan} bln</option>`).join('')}
        </select>`;
  })(), 'Promo khusus paket akan tampil sesuai paket yang dipilih.')}
      ${ui.fld('Mulai promo', ui.input('promo_mulai', v(d, 'promo_mulai', v(d, 'tanggal_daftar', ui.today())), { type: 'date' }),
    'Tanggal mulai promo (manual). Periode tagihan di dalam masa promo memakai harga promo.')}
    </div>
  </div>
  <div class="sub-box" style="margin-top:14px">
    <input type="hidden" name="wa_form" value="1">
    <h4>${ui.icon('chat', 14)} Kirim WhatsApp Setelah Simpan</h4>
    <p class="small muted" style="margin:0 0 8px">Pilih pesan yang dikirim begitu pelanggan baru tersimpan. Template diambil dari Integrasi → WhatsApp → Template Pesan.</p>
    <div class="form-grid cols-2">
      <div class="fld">${ui.checkbox('kirim_wa_pelanggan', isOn(d, 'kirim_wa_pelanggan', 1), 'Kirim WhatsApp data pelanggan ke pelanggan (template “User & Password Sertai Tambah Pelanggan”)')}</div>
      <div class="fld">${ui.checkbox('kirim_wa_grup', isOn(d, 'kirim_wa_grup', 1), 'Kirim WhatsApp ke Grup Pasang Baru (template “Pendaftaran Pasang Baru”)')}</div>
    </div>
    <p class="small muted" style="margin:8px 0 0">ID grup tujuan diatur di Template Pesan → ID Grup WhatsApp (tujuan <strong>Pasang Baru</strong>).</p>
  </div>`;

  /* --------------------------------------------------------- Isolir */
  /* Pratinjau 12 bulan: memperlihatkan bahwa tanggal isolir tetap (mis. 31)
     dipakai apa adanya, dan pada bulan yang tanggalnya tidak ada dipakai
     HARI TERAKHIR bulan itu (Februari → 28, atau 29 pada tahun kabisat),
     lalu kembali ke 31 pada bulan berikutnya. Nilai yang disimpan TIDAK
     berubah — hanya tanggal per bulannya yang menyesuaikan. */
  const jadwalIsolir = require('./isolir').jadwalBulanan({
    isolir_tanggal: v(d, 'isolir_tanggal', 0),
    maks_hari_isolir: v(d, 'maks_hari_isolir', 0),
    jatuh_tempo: v(d, 'jatuh_tempo', ui.jatuhTempoDefault())
  }, { bulan: 12 });
  const isolir = `
  <div class="cache-note" id="isolir-simulasi" data-isolir-tanggal="${ui.esc(v(d, 'isolir_tanggal', 0))}"
    data-maks="${ui.esc(v(d, 'maks_hari_isolir', 0))}" data-tempo="${ui.esc(v(d, 'jatuh_tempo', ui.jatuhTempoDefault()))}">${ui.icon('info', 15)}
    <span>Simulasi: jatuh tempo tanggal <strong id="sim-tempo">${ui.esc(v(d, 'jatuh_tempo', ui.jatuhTempoDefault()))}</strong>
      → tagihan berikutnya jatuh tempo <strong id="sim-tagihan">—</strong>, <strong>tanggal isolir</strong>
      <strong id="sim-isolir">—</strong> <span class="sub" id="sim-dasar">(jatuh tempo + ${ui.esc(v(d, 'maks_hari_isolir', '0'))} hari)</span>.</span>
  </div>
  <div class="form-grid cols-2">
    ${ui.fld('Auto Isolir', ui.select('auto_isolir', [['1', 'Ya'], ['0', 'Tidak']], String(v(d, 'auto_isolir', 1))), 'Default <strong>Ya</strong> — layanan otomatis diisolir saat tagihan melewati tanggal isolir.')}
    ${ui.fld('Tanggal Isolir (tanggal setiap bulan)',
    ui.input('isolir_tanggal', v(d, 'isolir_tanggal', 0), { type: 'number', min: 0, max: 31 }),
    'Isi <strong>1–31</strong> untuk hari isolir tetap setiap bulan. '
      + 'Untuk <strong>pelanggan baru</strong> jadwal isolir pertama jatuh di <strong>bulan berikutnya</strong> '
      + '(pasang 16 Nov dengan tanggal isolir 16 → isolir <strong>16 Desember</strong>), supaya pelanggan '
      + 'mendapat satu bulan penuh dulu. '
      + 'Pengecualian: bila <strong>“Buat Tagihan Saat Simpan”</strong> dicentang, jadwal memakai bulan berjalan. '
      + 'Tanggal yang <strong>tidak ada</strong> pada suatu bulan dipakai <strong>hari terakhir</strong> bulan itu '
      + '(mis. <strong>31 → 28</strong> di Februari, lalu <strong>kembali 31</strong> di Maret). '
      + 'Kosongkan / 0 = pakai <strong>Maks. Hari Isolir</strong>.')}
    ${ui.fld('Maks. Hari Isolir', ui.input('maks_hari_isolir', v(d, 'maks_hari_isolir', 0), { type: 'number', min: 0 }),
    'Dipakai hanya bila <strong>Tanggal Isolir</strong> = 0. 0 = isolir begitu jatuh tempo lewat.')}
    <div class="full" data-aksi-isolir-wrap>
      ${ui.fld('Aksi', `<select class="input" name="aksi_isolir" id="f-aksi_isolir"
          data-aksi-isolir="#f-status_id" data-aksi-isolir-teks="isolir">
          ${PROVIDER_AKSI.map(([nilai, teks]) => `<option value="${ui.esc(nilai)}"${String(v(d, 'aksi_isolir', 'change-profile')) === nilai ? ' selected' : ''}>${ui.esc(teks)}</option>`).join('')}
        </select>`,
    'Aksi yang dijalankan ke router saat isolir. Bila <strong>Status pelanggan = Isolir</strong>, '
      + 'aksi otomatis menjadi <strong>Change Profile</strong> (profil <span class="mono">EXPIRED</span>) '
      + 'dan pilihan lain tidak dipakai.')}
      <div class="cache-note" data-aksi-isolir-note hidden>${ui.icon('info', 15)}<span>—</span></div>
    </div>
  </div>
  <span data-aksi-isolir-profil="${ui.esc(require('./isolir').profilIsolir())}" hidden></span>
  <div class="cache-note" id="sim-tagihan-status" data-status-tagihan>${ui.icon('info', 15)}
    <span data-teks-tagihan>—</span></div>
  <div class="jadwal-isolir" id="sim-jadwal" data-tempo="${ui.esc(v(d, 'jatuh_tempo', ui.jatuhTempoDefault()))}">
    <div class="jadwal-isolir-judul small">${ui.icon('calendar', 14)} Jadwal 12 bulan ke depan</div>
    <div class="jadwal-isolir-list" data-jadwal-list>${pratinjauIsolirHtml(jadwalIsolir)}</div>
    <p class="small muted" style="margin:8px 0 0">Tanggal yang diisi (mis. <strong>31</strong>) tetap tersimpan apa adanya.
      Pada bulan yang tidak punya tanggal itu, isolir dijalankan pada <strong>hari terakhir</strong> bulan tersebut,
      lalu kembali ke tanggal semula bulan berikutnya.</p>
  </div>
  <p class="small muted" style="margin-top:10px">Penjadwal isolir berjalan tiap 10 menit selama aplikasi hidup. Hanya layanan dengan Auto Isolir = Ya yang diproses.</p>`;

  /* -------------------------------------------------- Integrasi ACS */
  const acs = `<div class="form-grid">
    ${ui.fld('ACS', ui.select('acs_id', o.acs.map(a => [a.id, a.nama]), v(d, 'acs_id'), { placeholder: '— Pilih ACS —' }))}
    ${ui.fld('Device ID', ui.input('device_id', v(d, 'device_id'), { placeholder: 'Contoh: CPE-XXXX' }))}
  </div>
  <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)} Integrasi TR-069/GenieACS belum aktif — kolom ini disimpan sebagai referensi perangkat. Koneksi ACS akan ditambahkan setelah endpoint ACS tersedia.</div>`;

  /* ------------------------------------------------ Lokasi & FTTH */
  const lokasi = `<div class="form-grid cols-3">
    ${ui.fld('Alamat Layanan', ui.textarea('alamat', v(d, 'alamat'), { rows: 2 }), '', 'full')}
    ${ui.fld('Latitude', ui.input('latitude', v(d, 'latitude'), { placeholder: '-6.9924050' }))}
    ${ui.fld('Longitude', ui.input('longitude', v(d, 'longitude'), { placeholder: '107.6781120' }))}
    <div class="full">${ui.lokasi({
    name: 'koordinat', value: v(d, 'koordinat'),
    label: 'Titik Koordinat (lat,lng)',
    hint: 'Klik <strong>Lokasi saya</strong> untuk mengisi dari GPS perangkat saat pemasangan, atau tempel tautan Google Maps. Titik ini dipakai mengukur ODP terdekat & peta pelanggan.'
  })}</div>
    <div class="full"><div class="row" style="gap:8px;flex-wrap:wrap">
      <button class="btn btn-ghost btn-sm" type="button" id="btn-peta">${ui.icon('map', 15)} Tampilkan Peta</button>
      <button class="btn btn-teal btn-sm" type="button" id="btn-odp-terdekat"
        data-url="${o.base || ''}/admin/api/odp-terdekat"
        data-rute-url="${o.base || ''}/admin/api/rute-odp">${ui.icon('layers', 15)} ODP Terdekat (jarak jalan)</button>
      <span class="small muted">Klik pada peta untuk mengisi Latitude/Longitude, lalu ukur
        <strong>jarak jalur jalan</strong> ke ODP (dengan rute &amp; Street View).</span>
    </div></div>
    <div class="full" id="odp-terdekat-info"></div>
    ${ui.fldRaw('Serial Number (ONT)',
      `<div class="row" style="gap:6px;align-items:center">
        <input class="input" name="serial_number" id="f-serial_number" list="list-ont" value="${ui.esc(v(d, 'serial_number'))}" placeholder="SN ONT dari stok" autocomplete="off" style="flex:1">
        <button class="btn btn-ghost btn-sm" type="button" id="btn-cek-serial">${ui.icon('search', 15)} Cek</button>
      </div>
      <datalist id="list-ont">${o.ont.map(i => `<option value="${ui.esc(i.serial)}">${ui.esc(i.nama)} · stok ${i.stok}</option>`).join('')}</datalist>`,
      'Serial dicocokkan dengan stok aset — stok otomatis berkurang dan serial itu hilang dari daftar stok tersedia.', 'full')}
    <div class="full" id="serial-info"></div>
    ${ui.fld('OLT', ui.select('olt_id', o.olt.map(x => [x.id, `${x.nama} — ${x.host}`]), v(d, 'olt_id'), { placeholder: 'Tanpa OLT' }))}
    ${ui.fldRaw('OLT Port',
      `<div class="row" style="gap:6px;align-items:center">
        <input class="input" name="olt_port" id="f-olt_port" list="list-olt-port" value="${ui.esc(v(d, 'olt_port'))}" placeholder="cth. 1/1/1:5" autocomplete="off" style="flex:1">
        <button class="btn btn-ghost btn-sm" type="button" id="btn-baca-olt">${ui.icon('signal', 15)} Baca</button>
      </div>
      <datalist id="list-olt-port"></datalist>`, 'Pilihan port berasal dari ONU yang benar-benar dibaca dari OLT.')}
    ${ui.fld('ODC', ui.cariSelect({
    name: 'odc_id', id: 'f-odc_id', nilai: v(d, 'odc_id'), label: 'ODC',
    kosong: 'Tanpa ODC', placeholder: 'Ketik kode / nama ODC…',
    petunjuk: 'Belum ada data ODC — tambahkan ODC di menu ODC & ODP.',
    opsi: o.odc.map(x => ({
      value: x.id,
      text: `${x.kode} — ${x.nama} (${x.jumlah_odp} ODP)`,
      nama: `${x.kode} — ${x.nama}`,
      ket: `${x.jumlah_odp} ODP`,
      attrs: `data-area="${x.area_id || ''}"`
    }))
  }), 'Daftar ODC mengikuti area yang dipilih. <strong>Ketik</strong> untuk mencari nama/kode ODC — hasil tampil otomatis.')}
    ${ui.fld('ODP', ui.cariSelect({
    name: 'odp_id', id: 'f-odp_id', nilai: v(d, 'odp_id'), label: 'ODP',
    kosong: 'Pilih ODP', placeholder: 'Ketik kode / nama ODP…',
    petunjuk: 'Belum ada data ODP — tambahkan ODP di menu ODC & ODP.',
    opsi: o.odp.map(x => ({
      value: x.id,
      text: `${x.kode} — ${x.nama} (${x.port_terpakai}/${x.kapasitas || x.port_total} port)`,
      nama: `${x.kode} — ${x.nama}`,
      ket: `${x.port_terpakai}/${x.kapasitas || x.port_total} port`,
      attrs: `data-area="${x.area_id || ''}" data-odc="${x.odc_id || ''}"`
    }))
  }), 'ODP mengikuti ODC &amp; area. <strong>Ketik</strong> untuk mencari nama/kode ODP — hasil tampil otomatis.')}
    ${ui.fld('Port ODP', `<select class="input" name="port_odp" id="f-port_odp" data-current="${ui.esc(v(d, 'port_odp'))}" disabled><option value="">Pilih ODP dulu</option></select>`, 'Port yang dipakai pelanggan pada ODP.')}
    <div class="full" id="olt-info"></div>
    ${ui.fld('Catatan', ui.textarea('catatan', v(d, 'catatan'), { rows: 2 }), '', 'full')}
  </div>
  <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)} Stok aset berserial: <strong>${ui.num(serialRingkas.tersedia)}</strong> tersedia ·
    <strong>${ui.num(serialRingkas.terpasang)}</strong> terpasang dari ${ui.num(serialRingkas.total)} unit.
    <a href="${base}/admin/inventaris/serial">Kelola Aset Serial Number →</a></div>
  <div id="peta-picker" class="map-shell" style="display:none;margin-top:14px"><div id="map-input" style="height:320px"></div></div>`;

  /* Datang dari tombol Tiket Pasang Baru (dashboard monitoring) - form ini sama
     dengan tambah pelanggan baru, dan menyimpannya otomatis membuat tiket pasang baru. */
  const dariPasang = isOn(d, 'dari_pasang', 0);
  const body = `
  ${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  ${dariPasang ? `<div class="alert info" style="margin-bottom:16px">${ui.icon('tools', 17)}
    <span><strong>Tiket Pasang Baru.</strong> Form ini adalah <strong>form Pelanggan Baru</strong> (isian &amp; fungsi sama).
      Setelah disimpan, data pelanggan + layanan tersimpan <em>dan</em> tiket pasang baru dibuat otomatis
      (kategori pemasangan) sehingga langsung tampil di
      <a href="${base}/admin/tiket/pasang-baru">Monitoring Tiket Pasang Baru</a>.</span></div>` : ''}
  <form method="post" action="${base}/admin/pelanggan" id="form-pelanggan" data-base="${ui.esc(base)}"
    data-odp='${ui.esc(JSON.stringify(o.odp.map(x => ({ id: x.id, kode: x.kode, kapasitas: x.kapasitas || x.port_total || 8, area: x.area_id || '', odc: x.odc_id || '' }))))}'>
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    ${kartu('Data Pelanggan', 'Identitas, kontak, dan penempatan pelanggan', dataPelanggan)}
    ${kartu('Konfigurasi Mikrotik', 'Hubungkan layanan ke router lewat IP + port API', konfigMikrotik,
      '<span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">RouterOS API</span>')}
    ${kartu('Billing', 'Harga, periode, kode unik, dan tagihan pertama', billing)}
    ${kartu('Isolir', 'Aturan isolir otomatis untuk layanan ini', isolir)}
    ${kartu('Integrasi GenieACS', 'Penomoran perangkat TR-069', acs, '<span class="badge" style="--b-bg:var(--warn-soft);--b-ink:#92400e">Segera</span>')}
    ${kartu('Lokasi & FTTH', 'Alamat, koordinat, perangkat optik, dan port ODP', lokasi)}
    <div class="form-actions">
      <button class="btn btn-primary" type="submit">${ui.icon('check', 16)} Simpan pelanggan</button>
      <a class="btn btn-ghost" href="${base}/admin/pelanggan">Batal</a>
      <a class="btn btn-ghost" href="${base}/admin/pelanggan/impor" title="Tambah banyak pelanggan sekaligus dari file Excel">
        ${ui.icon('download', 15)} Impor Excel (massal)</a>
    </div>
  </form>`;

  return ui.layoutAdmin(res, {
    title: 'Pelanggan Baru',
    subtitle: 'Data pelanggan + konfigurasi router + billing',
    body,
    script: `<script src="${base}/assets/js/sandi-acak.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/cari-user.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/aksi-isolir.js?v=${res.locals.assetVersion}"></script>
      <script src="${base}/assets/js/pelanggan-form.js?v=${res.locals.assetVersion}"></script>`
  });
}

module.exports = { formPelangganBaru, opsiMaster, defaultLayanan, PROVIDER_AKSI, v, isOn, pratinjauIsolirHtml };

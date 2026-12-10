'use strict';

const express = require('express');
const { db, nowISO, getSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const mikrotik = require('../integrations/mikrotik');
const ontStok = require('../lib/ont-stok');
const simpanLayanan = require('../lib/simpan-layanan');
const kodeLib = require('../lib/kode');
const billingLib = require('../lib/billing');
const { PROVIDER_AKSI } = require('../lib/form-pelanggan');

const r = express.Router();

function optLayanan() {
  return {
    /* SEMUA paket (aktif & nonaktif) — form Edit Layanan punya pilihan
       “Tampilkan semua paket” sehingga admin bisa memilih paket lama yang sudah
       dinonaktifkan. Penyaringan tampilan dilakukan di `formLayanan()`. */
    paket: db.prepare('SELECT id, nama, harga, aktif, urutan FROM paket ORDER BY urutan, harga').all(),
    area: db.prepare('SELECT id, nama, kode_area FROM area WHERE aktif=1 ORDER BY nama').all(),
    odp: db.prepare(`SELECT o.id, o.kode, o.nama, o.odc_id, o.area_id, o.kapasitas, o.port_total,
        (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = o.id AND l.port_odp IS NOT NULL) AS port_terpakai
      FROM odp o ORDER BY o.kode`).all(),
    mikrotik: db.prepare('SELECT id, nama, host, port, mode, status, versi FROM mikrotik WHERE aktif=1 ORDER BY nama').all(),
    acs: db.prepare('SELECT id, nama, url, aktif FROM acs ORDER BY nama').all(),
    olt: db.prepare('SELECT id, nama, host FROM olt WHERE aktif=1 ORDER BY nama').all(),
    odc: db.prepare('SELECT id, kode, nama, area_id FROM odc ORDER BY kode').all(),
    ont: require('../lib/ont-stok').serialTersedia(300)
  };
}

/**
 * Kartu "Konfigurasi Sinkronisasi Mikrotik" — sama seperti menu pada gambar:
 * Router Aktif + Cek Koneksi, checkbox ganti koneksi/sinkronisasi + Cek user,
 * ringkasan pilihan user + Panduan, lalu Mode User / Tipe IP / User / Profil / MAC.
 * Aksi nyata ke router hanya dijalankan bila checkbox dicentang (mengirim mt_action).
 */
function kartuSinkronMikrotik(res, o, v, isEdit) {
  /* Router AKTIF:
     - daftar router aktif (mikrotik.aktif = 1) + router yang sudah tertaut ke
       layanan ini meskipun sedang nonaktif, supaya tautan lama tidak hilang;
     - bila layanan belum punya router, otomatis memilih router yang statusnya
       sudah terverifikasi online (fallback: router aktif pertama). */
  const routerIdData = v('mikrotik_id');
  const daftarRouter = o.mikrotik.slice();
  if (routerIdData && !daftarRouter.some(m => String(m.id) === String(routerIdData))) {
    const tertaut = db.prepare('SELECT id, nama, host, port, mode, status, versi FROM mikrotik WHERE id = ?').get(routerIdData);
    if (tertaut) daftarRouter.push({ ...tertaut, nonaktif: true });
  }
  const routerId = routerIdData
    || (daftarRouter.find(m => String(m.status) === 'online' && !m.nonaktif) || daftarRouter.find(m => !m.nonaktif) || {}).id
    || '';
  const router = daftarRouter.find(m => String(m.id) === String(routerId));
  const online = !!(router && router.status === 'online');
  const versi = router && router.versi ? String(router.versi).replace(/\s*\(.*\)/, '') : '';
  const statusTeks = online
    ? `Terhubung${versi ? ` (${versi})` : ''}`
    : (router ? 'Belum terverifikasi' : 'Belum dicek');
  const kelasStatus = online ? 'ok' : 'idle';
  const sinkronAktif = !!(router && (v('pppoe_user') || isEdit));
  const modeUser = v('mode_user', 'pppoe');
  const kodeLayanan = String(v('kode') || '');
  const profilLabelNow = v('profil_label', v('profile_router', 'default')) || 'default';
  const profilRouterNow = v('profile_router', 'default') || 'default';
  const tipeIpNow = v('tipe_ip', 'dhcp') === 'static' ? 'static' : 'dhcp';

  /* Profil Mikrotik = pilihan yang LANGSUNG berasal dari router aktif.
     Bila cache router masih berlaku, daftar profil disiapkan di server sehingga
     dropdown sudah terisi saat halaman dibuka; JS memperbaruinya lewat
     /admin/api/mikrotik/:id/profiles (dan ?fresh=1 untuk Ambil Realtime). */
  const devAktif = routerId ? db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(routerId) : null;
  let profilAwal = [profilRouterNow];
  let cacheTeks = 'Data user & profil belum dimuat.';
  if (devAktif) {
    try {
      const cache = require('../integrations/cache');
      const hit = cache.get(devAktif, 'profile');
      if (hit && !hit.expired && Array.isArray(hit.data)) {
        profilAwal = hit.data.slice();
        if (!profilAwal.includes(profilRouterNow)) profilAwal.unshift(profilRouterNow);
        cacheTeks = `Profil router dari cache (${hit.age} detik lalu) — klik Ambil Realtime untuk memuat ulang.`;
      }
    } catch (e) { /* cache opsional */ }
  }
  const opsiProfilRouter = profilAwal.map(p => `<option value="${ui.esc(p)}"${p === profilRouterNow ? ' selected' : ''}>${ui.esc(p)}</option>`).join('');

  return `<section class="card mt-card">
    <header class="card-head"><div><h2>Konfigurasi Mikrotik</h2></div></header>
    <div class="card-body">

      ${ui.fldRaw('Router Aktif',
    `<select class="input" name="mikrotik_id" id="f-mikrotik_id">
          <option value="">— Pilih router —</option>
          ${daftarRouter.map(m => `<option value="${m.id}"${String(routerId) === String(m.id) ? ' selected' : ''}>${ui.esc(m.nama)} (${ui.esc(m.host)})${m.nonaktif ? ' — nonaktif' : ''}${m.status === 'online' ? ' · online' : ''}</option>`).join('')}
        </select>`,
    routerId ? (isEdit ? 'Router yang tertaut ke layanan ini sudah terpilih otomatis.' : 'Router aktif terpilih otomatis.') : 'Belum ada router aktif — tambahkan di menu Jaringan → Mikrotik.')}

      <div class="mt-sync-row">
        <button class="btn btn-sync btn-sm" type="button" id="btn-cek-router">${ui.icon('signal', 14)} Cek Koneksi</button>
        <span class="mt-status" id="router-status" data-state="${kelasStatus}">${ui.esc(statusTeks)}</span>
      </div>

      <div class="mt-sync-row mt-sync-between">
        <label class="chk">
          <input type="checkbox" name="sinkron_aktif" id="chk-sinkron" value="1"${sinkronAktif ? ' checked' : ''}>
          <span>Ganti koneksi / sinkronisasi user</span>
        </label>
        <button class="btn btn-sync btn-sm" type="button" id="btn-cek-user">${ui.icon('search', 14)} Cek user di Mikrotik</button>
      </div>

      <div class="mt-info-box">
        <div class="mt-info-head">
          <strong>${ui.icon('info', 15)} Ringkasan pilihan user MikroTik</strong>
          <button class="btn btn-sync btn-sm" type="button" id="btn-panduan">${ui.icon('book', 15)} Panduan MikroTik</button>
        </div>
        <p><strong>Sync User:</strong> aplikasi hanya menautkan layanan ke user yang sudah ada di router dan tidak mengubah password.</p>
        <p><strong>Buat User Baru:</strong> aplikasi akan membuat PPPoE secret, Hotspot user, simple queue Static, atau IP Binding di router setelah layanan tersimpan — nama user otomatis diisi <strong>No. layanan</strong>${kodeLayanan ? ` (<span class="mono">${ui.esc(kodeLayanan)}</span>)` : ''}.</p>
      </div>
      <div class="mt-panduan" id="panduan-mikrotik" hidden>
        <h4>Panduan singkat MikroTik</h4>
        <ol>
          <li><strong>Router Aktif</strong> terisi otomatis dengan router yang tertaut ke layanan ini (atau router yang sudah terverifikasi online).</li>
          <li><strong>Cek Koneksi</strong> memanggil router lewat IP + port API di menu Jaringan → Mikrotik; “Terhubung (versi)” berarti login berhasil.</li>
          <li><strong>Cek user di Mikrotik / Ambil Realtime</strong> membaca daftar user <em>dan profil</em> langsung dari router aktif; daftar <strong>Profil Mikrotik</strong> ikut terisi dari router.</li>
          <li><strong>Buat User Baru</strong> mengisi <em>User Mikrotik</em> otomatis dengan No. layanan; ubah bila perlu sebelum menyimpan.</li>
          <li><strong>Sinkronisasi User</strong> hanya menautkan user yang sudah ada (password tidak diubah).</li>
          <li>Bila router belum bisa dijangkau, izinkan IP server ini di <span class="mono">/ip service set api address=&lt;ip-server&gt;/32</span>.</li>
        </ol>
        <button class="btn btn-ghost btn-sm" type="button" id="btn-panduan-tutup">Tutup panduan</button>
      </div>

      ${ui.fldRaw('Mode User <span class="info-dot" title="PPPOE: PPPoE secret · Hotspot: user hotspot · Static: simple queue / IP binding">i</span>',
    `<select class="input" name="mode_user" id="f-mode_user">
          ${[['pppoe', 'PPPOE'], ['hotspot', 'Hotspot'], ['static', 'Static']].map(([val, label]) =>
      `<option value="${val}"${modeUser === val ? ' selected' : ''}>${label}</option>`).join('')}
        </select>`)}

      <div class="mt-pilih-user">
        <span class="mt-pilih-label">Pilihan User Mikrotik</span>
        <label class="radio-pill">
          <input type="radio" name="pilihan_user" id="pilih-sync" value="sync"${sinkronAktif && !v('pppoe_baru') ? ' checked' : ''}>
          <span>Sinkronisasi User</span></label>
        <label class="radio-pill">
          <input type="radio" name="pilihan_user" id="pilih-baru" value="baru">
          <span>Buat User Baru</span></label>
      </div>

      <div class="form-grid cols-2 mt-user-row">
        ${ui.fldRaw('Daftar User',
      `<div class="cari-user" data-cari-user>
            <select class="input" id="daftar-user" data-current="${ui.esc(v('pppoe_user'))}">
              <option value="">— klik “Cek user di Mikrotik” —</option>
            </select>
            <div class="cari-user-kotak">
              <span class="cari-user-ikon">${ui.icon('search', 15)}</span>
              <input class="input cari-user-input" type="search" id="cari-daftar-user"
                placeholder="Ketik untuk mencari user…" autocomplete="off" data-cari-input
                aria-label="Cari user Mikrotik pada Daftar User" aria-controls="cari-hasil-daftar-user" aria-expanded="false">
              <button class="btn btn-ghost btn-xs cari-user-bersih" type="button" data-cari-bersih hidden title="Bersihkan pencarian">×</button>
            </div>
            <div class="cari-user-info small muted" data-cari-info></div>
            <div class="cari-user-hasil" id="cari-hasil-daftar-user" data-cari-hasil role="listbox" hidden></div>
          </div>`, 'Memilih user akan mengisi field User/Profil. Ketik nama untuk menyaring daftar.')}
        ${ui.fldRaw('Profil',
      `<select class="input" name="profil_label" id="f-profil_label" data-current="${ui.esc(profilLabelNow)}">
            <option value="${ui.esc(profilLabelNow)}">${ui.esc(profilLabelNow)}</option>
          </select>`, 'Profil layanan yang ditautkan ke user.')}
      </div>

      <div class="mt-cache-row">
        <span class="mt-cache-text" id="cache-info">${ui.esc(cacheTeks)}</span>
        <button class="btn btn-sync btn-sm" type="button" id="btn-realtime">${ui.icon('refresh', 14)} Ambil Realtime</button>
      </div>

      <div class="form-grid cols-2" style="margin-top:14px">
        ${ui.fld('Tipe IP', `<select class="input" name="tipe_ip" id="f-tipe_ip">
            ${[['dhcp', 'DHCP'], ['static', 'Static']].map(([val, label]) =>
      `<option value="${val}"${tipeIpNow === val ? ' selected' : ''}>${label}</option>`).join('')}
          </select>`)}
        ${ui.fldRaw('User Mikrotik',
      `<input class="input" name="pppoe_user" id="f-pppoe_user" value="${ui.esc(v('pppoe_user'))}"
            placeholder="${ui.esc(kodeLayanan || 'otomatis dari No. layanan')}" autocomplete="off">`,
      'Mode <strong>Buat User Baru</strong> mengisi otomatis dengan No. layanan' + (kodeLayanan ? ` <span class="mono">${ui.esc(kodeLayanan)}</span>` : '') + '.')}
        ${ui.fldRaw('Profil Mikrotik',
      `<select class="input" name="profile_router" id="f-profile_router" data-current="${ui.esc(profilRouterNow)}">${opsiProfilRouter}</select>`,
      'Pilihan langsung dari profil yang ada di <strong>router aktif</strong>. Klik “Ambil Realtime” untuk memuat ulang.')}
        ${ui.fld('MAC Address', ui.input('mac_address', v('mac_address'), { placeholder: 'AA:BB:CC:DD:EE:FF' }))}
      </div>

      <div class="small mt-user-result" id="user-result"></div>

      <input type="hidden" name="remote_address" id="f-remote_address" value="${ui.esc(v('remote_address'))}">
      <input type="hidden" name="local_address" id="f-local_address" value="${ui.esc(v('local_address'))}">
      <input type="hidden" name="mt_action" id="mt-action" value="${sinkronAktif ? 'sinkron' : ''}">
      <input type="hidden" id="kode-layanan-edit" value="${ui.esc(kodeLayanan)}">
      <p class="small muted mt-sync-hint" id="sinkron-hint">${sinkronAktif
      ? 'Saat disimpan: user, profil, dan status layanan ditulis ke router.'
      : 'Centang “Ganti koneksi / sinkronisasi user” agar user &amp; profil ditulis ke router saat layanan disimpan.'}</p>
    </div>
  </section>`;
}

/** Kartu Integrasi GenieACS — badge mengikuti keadaan konfigurasi sebenarnya. */
function kartuGenieAcs(res, o, v) {
  const aktif = o.acs.filter(a => Number(a.aktif) === 1 && String(a.url || '').trim());
  return `<section class="card">
    <header class="card-head"><div><h2>Integrasi GenieACS</h2><p>Penomoran perangkat TR-069 pelanggan.</p></div>
      ${aktif.length ? ui.badge('Aktif', 'green') : ui.badge('Belum aktif', 'slate')}</header>
    <div class="card-body"><div class="form-grid cols-2">
      ${ui.fld('ACS', ui.select('acs_id', o.acs.map(a => [a.id, a.nama]), v('acs_id'), { placeholder: '— Pilih ACS —' }))}
      ${ui.fld('Device ID', ui.input('device_id', v('device_id'), { placeholder: 'Contoh: CPE-XXXX' }))}
    </div>
    ${!aktif.length ? `<p class="small muted" style="margin-top:10px">Belum ada ACS aktif dengan URL. Tambahkan di Pengaturan → Integrasi agar perangkat bisa dikelola.</p>` : ''}
    </div>
  </section>`;
}

/**
 * Form layanan versi ringkas (satu kartu) — dipakai halaman Layanan Baru & Edit Layanan.
 * Versi 6 kartu (sama seperti input pelanggan) tetap tersedia di src/lib/form-layanan.js
 * bila suatu saat dibutuhkan lagi.
 */
/**
 * Kartu "Billing & Kode Unik" pada form Layanan.
 *
 * Field-nya sengaja SAMA dengan form pelanggan baru supaya perilakunya identik:
 *   • ppn              → layanan.ppn (0 = tanpa pajak, 1 = pakai pajak Pengaturan/paket)
 *   • kirim_tagihan     → dipakai saat tagihan pertama dibuat
 *   • bulan_jatuh_tempo → tagihan periode ini jatuh tempo bulan berikutnya / sesuai periode
 *   • penyesuaian_jatuh_tempo → "menyesuaikan" = tanggal jatuh tempo ikut tanggal bayar
 *   • diskon            → dipotong dari tarif saat menghitung tagihan
 *   • kode_unik_aktif / kode_unik_manual → nomor 3 digit unik, terisi otomatis
 *     MELANJUTKAN nomor terakhir **paket yang sama** (kode.kodeUnikBerikut(paketId)).
 *     Isi 0 = tetap dilanjutkan otomatis.
 */
function kartuBillingLayanan(res, v, isEdit) {
  const ppnNow = String(v('ppn', 0)) === '1' ? '1' : '0';
  const kirimNow = String(v('kirim_tagihan', 1)) === '0' ? '0' : '1';
  const bulanNow = v('bulan_jatuh_tempo', 'sesuai-periode') === 'bulan-berikutnya' ? 'bulan-berikutnya' : 'sesuai-periode';
  const sesuaikanNow = v('penyesuaian_jatuh_tempo', 'tetap') === 'menyesuaikan' ? 'menyesuaikan' : 'tetap';

  /* Nomor kode unik: layanan lama yang sudah punya nomor → tampilkan nomornya;
     layanan baru / belum punya nomor → usulkan nomor berikutnya **pada paket
     yang dipilih** (penomoran dipisah per paket). */
  const paketKode = util.toInt(v('paket_id')) || 0;
  const kodeLama = Number(v('kode_unik', 0)) || 0;
  /* Paket belum dipilih → jangan menampilkan nomor paket lain (bisa bentrok saat
     simpan); field dibiarkan kosong dan server melanjutkan otomatis. */
  const kodeUsulan = kodeLama > 0 ? kodeLama : (paketKode ? kodeLib.kodeUnikBerikut(paketKode) : 0);
  const kodeAktifNow = isEdit
    ? String(v('kode_unik_aktif', 1)) === '1' || Number(v('kode_unik_aktif', 1)) === 1
    : true;

  return `<section class="card">
    <input type="hidden" name="billing_form" value="1">
    <header class="card-head"><div><h2>Billing &amp; Kode Unik</h2>
      <p>PPN, jatuh tempo, diskon, dan nomor kode unik — sama seperti form pelanggan baru</p></div></header>
    <div class="card-body">
      <div class="form-grid cols-3">
        ${ui.fldRaw('PPN',
    `<select class="input" name="ppn" id="f-ppn">
            ${[['0', 'Tidak'], ['1', 'Ya']].map(([val, label]) =>
      `<option value="${val}"${ppnNow === val ? ' selected' : ''}>${label}</option>`).join('')}
          </select>`,
    `Pajak ${ui.esc(getSetting('billing.pajak_persen', '0'))}% dari Pengaturan (atau pajak paket).`)}
        ${ui.fldRaw('Kirim Tagihan',
    `<select class="input" name="kirim_tagihan" id="f-kirim_tagihan">
            ${[['1', 'Ya'], ['0', 'Tidak']].map(([val, label]) =>
      `<option value="${val}"${kirimNow === val ? ' selected' : ''}>${label}</option>`).join('')}
          </select>`,
    'Ya = invoice yang dibuat ikut dikirim WhatsApp memakai template tagihan baru.')}
        ${ui.fld('Diskon', ui.input('diskon', v('diskon', 0), { type: 'number', min: 0 }), 'Dipotong dari tarif saat menghitung tagihan.')}
        ${ui.fldRaw('Bulan Jatuh Tempo',
    `<select class="input" name="bulan_jatuh_tempo" id="f-bulan_jatuh_tempo">
            ${[['sesuai-periode', 'Sesuai Periode Tagihan'], ['bulan-berikutnya', 'Bulan Berikutnya']].map(([val, label]) =>
      `<option value="${val}"${bulanNow === val ? ' selected' : ''}>${label}</option>`).join('')}
          </select>`,
    'Bulan Berikutnya = tagihan periode ini jatuh tempo di bulan berikutnya.')}
        ${ui.fldRaw('Penyesuaian Jatuh Tempo',
    `<select class="input" name="penyesuaian_jatuh_tempo" id="f-penyesuaian_jatuh_tempo">
            ${[['tetap', 'Jatuh tempo tetap (default)'], ['menyesuaikan', 'Menyesuaikan tanggal bayar']].map(([val, label]) =>
      `<option value="${val}"${sesuaikanNow === val ? ' selected' : ''}>${label}</option>`).join('')}
          </select>`,
    'Menyesuaikan = tanggal jatuh tempo ikut tanggal pembayaran terakhir.')}
        ${ui.fldRaw('Kode Unik',
    `<select class="input" name="kode_unik_aktif" id="f-kode_unik_aktif">
            ${[['1', 'Aktif'], ['0', 'Nonaktif']].map(([val, label]) =>
      `<option value="${val}"${(kodeAktifNow ? '1' : '0') === val ? ' selected' : ''}>${label}</option>`).join('')}
          </select>`,
    'Kode unik 3 digit ditambahkan pada nominal tagihan (mis. Rp 150.123).')}
        ${ui.fldRaw('Promo',
    (() => {
      const pr = require('../lib/promo');
      const aktifPromo = isEdit ? pr.aktifLayanan(util.toInt(v('id', 0)) || 0) : null;
      const dipilih = aktifPromo ? aktifPromo.promo_id : v('promo_id');
      const list = pr.pilihan(v('paket_id'));
      const ket = aktifPromo
        ? `<div class="small muted" style="margin-top:6px">Promo aktif: <strong>${ui.esc(aktifPromo.promo_nama)}</strong> ·
            ${ui.rp(aktifPromo.harga_promo)}/bulan s/d ${ui.esc(pr.labelPeriode(aktifPromo.periode_selesai))}
            (normal ${ui.rp(aktifPromo.harga_normal)})</div>`
        : '';
      return `<select class="input" name="promo_id" id="f-promo_id">
            <option value="">— tanpa promo —</option>
            ${list.map(p => `<option value="${p.id}"${String(dipilih) === String(p.id) ? ' selected' : ''}>${ui.esc(p.nama)} — ${ui.rp(p.harga_promo)}/bulan · ${p.durasi_bulan} bln</option>`).join('')}
          </select>${ket}`;
    })(),
    `Promo menurunkan harga selama masa promo lalu kembali ke harga normal. Program promo diatur di
      <a href="${res.locals.base}/admin/promo">menu Promo</a>.`) }
        ${ui.fldRaw('Mulai promo',
    ui.input('promo_mulai', v('promo_mulai', ui.today()), { type: 'date' }),
    'Tanggal mulai promo (manual). Tahun-bulan tanggal ini = bulan pertama promo.')}
        ${ui.fldRaw('Nomor Kode Unik',
    `<div class="row" style="gap:6px;align-items:center">
            <input class="input" type="number" min="0" max="999" name="kode_unik_manual" id="f-kode_unik_manual"
              value="${ui.esc(kodeUsulan || '')}" style="flex:1" placeholder="otomatis mengikuti paket">
            <button class="btn btn-ghost btn-sm" type="button" id="btn-kode-unik-berikut"
              title="Isi nomor berikutnya (melanjutkan nomor terakhir)">${ui.icon('refresh', 15)}</button>
          </div>
          <datalist id="dl-kode-unik">${daftarKodeUnikTerpakai(paketKode).map(n => `<option value="${n}"></option>`).join('')}</datalist>`,
    `Terisi otomatis <strong>melanjutkan nomor terakhir paket yang dipilih</strong> (contoh: 1 → 2 → 3).
          Nomor berikutnya: <span class="mono" data-kode-unik-berikut>${paketKode ? kodeLib.kodeUnikBerikut(paketKode) : '—'}</span>.
          <strong>Isi 0 = tetap dilanjutkan otomatis.</strong>
          <div class="small muted" style="margin-top:6px">Nomor terpakai di paket ini:
            <span class="mono" data-kode-unik-terpakai>${daftarKodeUnikTerpakai(paketKode).join(', ') || '—'}</span></div>`, 'full')}
      </div>
    </div>
  </section>`;
}

/**
 * Daftar nomor kode unik yang sudah dipakai pada satu paket (petunjuk & datalist).
 * Penomoran dipisah per paket, jadi angka yang sama boleh ada di paket lain.
 */
function daftarKodeUnikTerpakai(paketId = 0, limit = 40) {
  return kodeLib.kodeUnikTerpakai(paketId).slice(0, limit);
}

/**
 * Kartu "Isolir" pada form Layanan — field & aturan SAMA dengan form pelanggan baru:
 * auto_isolir (default Ya), **isolir_tanggal** (hari isolir tetap setiap bulan,
 * 1–31; 0 = pakai maks_hari_isolir), maks_hari_isolir, dan aksi_isolir
 * (change-profile / disable-pppoe / putus-sesi).
 */
function kartuIsolirLayanan(v, statusLayanan) {
  const autoNow = String(v('auto_isolir', 1)) === '1' || Number(v('auto_isolir', 1)) === 1;
  const isolirLib = require('../lib/isolir');
  /* Layanan berstatus **isolir** selalu memakai Change Profile (EXPIRED) —
     permintaan pemilik aplikasi; nilai tersimpan ditampilkan apa adanya bila
     status bukan isolir. */
  const statusNow = String(statusLayanan == null ? v('status', 'aktif') : statusLayanan);
  const aksiTersimpan = String(v('aksi_isolir', 'change-profile'));
  const aksiNow = isolirLib.statusIsolir(statusNow) ? 'change-profile' : aksiTersimpan;
  const maks = Number(v('maks_hari_isolir', 0)) || 0;
  const hariIsolir = Number(v('isolir_tanggal', 0)) || 0;
  const jadwal = require('../lib/isolir');
  /* Contoh tanggal isolir untuk periode berjalan memakai fungsi server yang sama,
     supaya keterangan di form tidak pernah berbeda dari yang dijalankan penjadwal. */
  const hariTempo = Math.min(31, Math.max(1, Number(v('jatuh_tempo', 1)) || 1));
  const kini = new Date();
  const tempoContoh = jadwal.ymd(new Date(kini.getFullYear(), kini.getMonth(), hariTempo));
  const contoh = jadwal.tanggalIsolirLayanan({ isolir_tanggal: hariIsolir, maks_hari_isolir: maks }, tempoContoh);
  return `<section class="card">
    <header class="card-head"><div><h2>Isolir</h2>
      <p>Tanggal isolir, auto isolir, dan aksi ke router</p></div>
      ${autoNow ? ui.badge('Auto isolir aktif', 'green') : ui.badge('Auto isolir nonaktif', 'slate')}</header>
    <div class="card-body">
      <div class="cache-note" id="isolir-simulasi" data-isolir-tanggal="${ui.esc(hariIsolir)}" data-maks="${ui.esc(maks)}">${ui.icon('info', 15)}
        <span>Jadwal isolir: <strong id="sim-dasar">${ui.esc(jadwal.dasarIsolir({ isolir_tanggal: hariIsolir, maks_hari_isolir: maks }))}</strong>${contoh ? ` — contoh untuk periode berjalan: <strong id="sim-isolir">${ui.tgl(contoh)}</strong>` : ''}.
          Penjadwal isolir berjalan tiap 10 menit; hanya layanan dengan Auto Isolir = Ya yang diproses.</span>
      </div>
      <div class="form-grid cols-2">
        ${ui.fldRaw('Auto Isolir',
    `<select class="input" name="auto_isolir" id="f-auto_isolir">
            ${[['1', 'Ya'], ['0', 'Tidak']].map(([val, label]) =>
      `<option value="${val}"${(autoNow ? '1' : '0') === val ? ' selected' : ''}>${label}</option>`).join('')}
          </select>`, 'Default <strong>Ya</strong>, sama seperti form pelanggan baru.')}
        ${ui.fld('Tanggal Isolir (tanggal setiap bulan)',
    ui.input('isolir_tanggal', hariIsolir, { type: 'number', min: 0, max: 31 }),
    'Isi <strong>1–31</strong> untuk hari isolir tetap setiap bulan (mis. 20 = diisolir tgl 20). '
      + 'Tanggal yang <strong>tidak ada</strong> pada suatu bulan dipakai <strong>hari terakhir</strong> bulan itu '
      + '(31 → 28 di Februari, lalu kembali 31 di Maret). Kosongkan / 0 = pakai <strong>Maks. Hari Isolir</strong>.')}
        ${ui.fld('Maks. Hari Isolir', ui.input('maks_hari_isolir', v('maks_hari_isolir', 0), { type: 'number', min: 0 }),
    'Dipakai hanya bila <strong>Tanggal Isolir</strong> = 0. 0 = isolir begitu jatuh tempo lewat.')}
        <div class="full" data-aksi-isolir-wrap>
          ${ui.fld('Aksi', `<select class="input" name="aksi_isolir" id="f-aksi_isolir"
              data-aksi-isolir="#f-status" data-aksi-isolir-teks="isolir">
              ${PROVIDER_AKSI.map(([nilai, teks]) => `<option value="${ui.esc(nilai)}"${aksiNow === nilai ? ' selected' : ''}>${ui.esc(teks)}</option>`).join('')}
            </select>`,
    'Aksi yang dijalankan ke router saat isolir. Bila <strong>Status = Isolir</strong>, aksi otomatis '
      + 'menjadi <strong>Change Profile</strong> (profil <span class="mono">' + ui.esc(isolirLib.profilIsolir()) + '</span>) '
      + 'dan pilihan lain tidak dipakai.')}
          <div class="cache-note" data-aksi-isolir-note${isolirLib.statusIsolir(statusNow) ? '' : ' hidden'}>${ui.icon('info', 15)}
            <span><strong>Status layanan Isolir</strong> — aksi ke router otomatis
              <strong>Change Profile (ganti ppp profile &quot;${ui.esc(isolirLib.profilIsolir())}&quot;)</strong>.
              Pilihan aksi lain tidak dipakai selama status masih isolir.</span></div>
        </div>
      </div>
      ${hariIsolir >= 1 && hariIsolir <= 31 ? `<div class="jadwal-isolir">
        <div class="jadwal-isolir-judul small">${ui.icon('calendar', 14)} Jadwal 6 bulan ke depan</div>
        <div class="jadwal-isolir-list">${require('../lib/form-pelanggan').pratinjauIsolirHtml(
          jadwal.jadwalBulanan({ isolir_tanggal: hariIsolir, maks_hari_isolir: maks, jatuh_tempo: hariTempo }, { bulan: 6 }))}</div>
      </div>` : ''}
    </div>
  </section>`;
}

/**
 * Daftar pelanggan untuk pemilih pada form Layanan (dengan pencarian otomatis).
 * `kode` = ID pelanggan yang ditampilkan; bila pelanggan punya layanan, kodenya
 * sama dengan No. layanan pertama (aturan “kode pelanggan = no. layanan”).
 */
function opsiPelanggan() {
  return db.prepare(`SELECT p.id, p.kode, p.nama, p.telepon, a.nama AS area_nama
    FROM pelanggan p LEFT JOIN area a ON a.id = p.area_id ORDER BY p.nama`).all();
}

function formLayanan(res, data = {}, layananList = [], error = '', dupHref = '') {
  const o = optLayanan();
  const v = (k, d = '') => (data[k] == null ? d : data[k]);
  const isEdit = !!data.id;
  /* Pilihan “Tampilkan semua paket (termasuk nonaktif)” — hanya di Edit Layanan.
     Paket nonaktif tetap dikirim ke browser sebagai <option hidden>; checkbox
     menampilkannya tanpa perlu memuat ulang halaman (JS), dan ?semua_paket=1
     memberi hasil yang sama tanpa JS. */
  const semuaPaket = isEdit && ['1', 'on', 'true', true].includes(v('semua_paket'));
  const paketNonaktif = o.paket.filter(p => Number(p.aktif) !== 1).length;
  const paketTerpilih = String(v('paket_id') == null ? '' : v('paket_id'));
  const body = `${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${res.locals.base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <form method="post" action="${res.locals.base}/admin/layanan${isEdit ? '/' + data.id : ''}">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card"><header class="card-head"><div><h2>${isEdit ? 'Edit Layanan' : 'Layanan Baru'}</h2><p>Data langganan internet pelanggan</p></div>
      ${isEdit ? `<a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/layanan/${data.id}">${ui.icon('eye', 14)} Detail</a>` : ''}</header>
      <div class="card-body"><div class="form-grid cols-3">
        <div class="full">${ui.fld('Pelanggan', ui.cariSelect({
    name: 'pelanggan_id', id: 'f-pelanggan_id', nilai: v('pelanggan_id'), label: 'pelanggan',
    kosong: 'Pilih pelanggan', placeholder: 'Ketik nama / kode pelanggan…',
    petunjuk: 'Belum ada data pelanggan.',
    opsi: layananList.map(p => ({
      value: p.id,
      text: `${p.kode} — ${p.nama}`,
      nama: `${p.kode} — ${p.nama}`,
      ket: [p.telepon, p.area_nama].filter(Boolean).join(' · '),
      // Dipakai JS: mengganti pelanggan ikut mengganti isian “Nama lengkap / usaha”.
      attrs: `data-pelanggan-nama="${ui.esc(p.nama)}"`
    }))
  }), 'Ketik untuk mencari pelanggan — hasil menyempit otomatis. <strong>ID pelanggan</strong> (kode pelanggan) mengikuti No. layanan.')}</div>
        ${ui.fld('No. layanan', ui.input('kode', v('kode'), { required: true }),
    'Awalan mengikuti kode area. Mengubah nomor ini <strong>ikut mengganti ID pelanggan</strong> (kode pelanggan = No. layanan).')}
        ${isEdit ? ui.fldRaw('Nama lengkap / usaha',
    ui.input('pelanggan_nama', v('pelanggan_nama'), { placeholder: 'Nama pelanggan' }),
    '<strong>Tersinkron ke Data Pelanggan</strong> — mengubah isian ini juga mengubah nama pelanggan.', 'full') : ''}
        ${ui.fldRaw('Paket', `<select class="input" name="paket_id" id="f-paket_id" required>
          <option value="">Pilih paket</option>
          ${o.paket.map((p) => {
    const nonaktif = Number(p.aktif) !== 1;
    const terpilih = String(p.id) === paketTerpilih;
    /* Paket yang sedang dipakai layanan SELALU tampil (walau nonaktif) supaya
       menyimpan form tidak diam-diam mengganti paket pelanggan. */
    const sembunyi = nonaktif && !semuaPaket && !terpilih;
    return `<option value="${ui.esc(p.id)}"${terpilih ? ' selected' : ''}${sembunyi ? ' hidden' : ''}`
      + ` data-paket-nonaktif="${nonaktif ? 1 : 0}">${ui.esc(p.nama)} — ${ui.rp(p.harga)}${nonaktif ? ' (nonaktif)' : ''}</option>`;
  }).join('')}
        </select>
        ${isEdit && paketNonaktif ? `<label class="chk" style="margin-top:8px" title="Paket yang dinonaktifkan tidak tampil pada pilihan biasa">
          <input type="checkbox" name="semua_paket" value="1" data-semua-paket${semuaPaket ? ' checked' : ''}>
          <span>Tampilkan semua paket <span class="muted">(termasuk ${paketNonaktif} paket nonaktif)</span></span>
        </label>` : ''}`,
    isEdit
      ? 'Paket nonaktif disembunyikan — centang <strong>Tampilkan semua paket</strong> untuk memilihnya.'
      : '')}
        ${ui.fld('Tarif bulanan', ui.input('tarif', v('tarif'), { type: 'number', min: 0 }), 'Kosongkan = harga paket')}
        ${ui.fld('Tanggal aktif', ui.input('tanggal_aktif', v('tanggal_aktif', ui.today()), { type: 'date' }))}
        ${ui.fld('Jatuh tempo (tgl)', ui.input('jatuh_tempo', v('jatuh_tempo', 10), { type: 'number', min: 1, max: 28 }))}
        ${ui.fld('Status', ui.select('status', [['aktif', 'Aktif'], ['isolir', 'Isolir'], ['nonaktif', 'Nonaktif'], ['pending', 'Pending'], ['berhenti', 'Berhenti']], v('status', 'aktif')))}
        ${ui.fld('Area', ui.select('area_id', o.area.map(a => [a.id, `${a.kode_area} — ${a.nama}`]), v('area_id'), { placeholder: '—' }))}
        ${ui.fld('ODC', ui.cariSelect({
    name: 'odc_id', id: 'f-odc_id', nilai: v('odc_id'), label: 'ODC',
    kosong: 'Tanpa ODC', placeholder: 'Ketik kode / nama ODC…',
    petunjuk: 'Belum ada data ODC — tambahkan di menu ODC & ODP.',
    opsi: o.odc.map(x => ({
      value: x.id, text: `${x.kode} — ${x.nama}`, nama: `${x.kode} — ${x.nama}`,
      ket: 'ODC', attrs: `data-area="${x.area_id || ''}"`
    }))
  }), 'Ketik untuk mencari nama/kode ODC — hasil tampil otomatis.')}
        ${ui.fld('ODP', ui.cariSelect({
    name: 'odp_id', id: 'f-odp_id', nilai: v('odp_id'), label: 'ODP',
    kosong: 'Pilih ODP', placeholder: 'Ketik kode / nama ODP…',
    petunjuk: 'Belum ada data ODP — tambahkan di menu ODC & ODP.',
    opsi: o.odp.map(x => ({
      value: x.id, text: `${x.kode} — ${x.nama} (${x.port_terpakai}/${x.kapasitas || x.port_total} port)`,
      nama: `${x.kode} — ${x.nama}`, ket: `${x.port_terpakai}/${x.kapasitas || x.port_total} port`,
      attrs: `data-area="${x.area_id || ''}" data-odc="${x.odc_id || ''}"`
    }))
  }), 'Ketik untuk mencari nama/kode ODP — hasil tampil otomatis.')}
        ${ui.fld('Port ODP', ui.input('port_odp', v('port_odp'), { type: 'number', min: 1 }), 'Kosong = tanpa port.')}
        ${ui.fldRaw('PPPoE password',
    `<div class="row" style="gap:6px;align-items:center">
      <input class="input" type="text" name="pppoe_pass" id="f-pppoe_pass" value="${ui.esc(v('pppoe_pass'))}"
        data-auto-pass="8" placeholder="8 angka otomatis" autocomplete="off" style="flex:1">
      <button class="btn btn-ghost btn-sm" type="button" id="btn-pass-acak" title="Acak kata sandi 8 angka">${ui.icon('refresh', 15)}</button>
    </div>`,
    'Terisi otomatis <strong>8 angka acak</strong>; boleh diganti manual.')}
        ${ui.fldRaw('Nama Hub', ui.input('nama_hub', v('nama_hub'), { placeholder: 'cth. HUB-CIKONENG-01' }),
    'Hanya untuk media koneksi <strong>LAN</strong>.')}
        ${ui.fldRaw('Port Hub', ui.input('port_hub', v('port_hub'), { placeholder: 'cth. 12' }),
    'Nomor port hub/switch yang dipakai pelanggan (LAN).')}
        ${ui.fld('OLT', ui.select('olt_id', o.olt.map(x => [x.id, `${x.nama} (${x.host})`]), v('olt_id'), { placeholder: '—' }))}
        ${ui.fld('OLT Port', ui.input('olt_port', v('olt_port'), { placeholder: 'cth. 1/1/1:5' }))}
        ${ui.fldRaw('Serial Number (ONT)', `<input class="input" name="serial_number" id="f-serial_number" list="list-ont" value="${ui.esc(v('serial_number'))}" placeholder="SN ONT" autocomplete="off">
          <datalist id="list-ont">${o.ont.map(i => `<option value="${ui.esc(i.serial)}">${ui.esc(i.nama)} · stok ${i.stok}</option>`).join('')}</datalist>`,
          'Diganti → ONT lama kembali ke stok, ONT baru diambil dari stok.')}
        <div class="full" id="serial-info"></div>
        ${ui.fld('Alamat instalasi', ui.input('alamat', v('alamat')), '', 'full')}
        <div class="full">${ui.lokasi({ name: 'koordinat', value: v('koordinat'), label: 'Titik koordinat layanan (lat,lng)' })}</div>
        ${ui.fld('Catatan', ui.input('catatan', v('catatan')))}
      </div>
      ${isEdit ? `<p class="small muted" style="margin-top:12px">Pengaturan billing, kode unik, dan isolir diatur pada kartu di bawah ini — sama seperti form pelanggan baru.</p>` : ''}
      </div></section>
    ${kartuBillingLayanan(res, v, isEdit)}
    ${kartuIsolirLayanan(v, v('status', 'aktif'))}
    ${kartuSinkronMikrotik(res, o, v, isEdit)}
    ${kartuGenieAcs(res, o, v)}
    <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} ${isEdit ? 'Simpan perubahan' : 'Simpan layanan'}</button>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/layanan">Batal</a></div>
  </form>`;
  return ui.layoutAdmin(res, {
    title: isEdit ? 'Edit Layanan' : 'Layanan Baru',
    subtitle: isEdit ? (data.kode || '') : '',
    body,
    script: `<script src="${res.locals.base}/assets/js/kode-unik.js?v=${res.locals.assetVersion}"></script>
      <script src="${res.locals.base}/assets/js/aksi-isolir.js?v=${res.locals.assetVersion}"></script>
      <script src="${res.locals.base}/assets/js/sandi-acak.js?v=${res.locals.assetVersion}"></script>
      <script src="${res.locals.base}/assets/js/cari-user.js?v=${res.locals.assetVersion}"></script>
      <script src="${res.locals.base}/assets/js/layanan-pelanggan.js?v=${res.locals.assetVersion}"></script>
      <script src="${res.locals.base}/assets/js/paket-semua.js?v=${res.locals.assetVersion}"></script>
      <script src="${res.locals.base}/assets/js/sinkron-mikrotik.js?v=${res.locals.assetVersion}"></script>`
  });
}

/**
 * “Kirim Tagihan = Ya” pada form Layanan berperilaku SAMA dengan form pelanggan
 * baru: pastikan invoice periode berjalan ada, lalu kirim WhatsApp memakai
 * template tagihan baru. Idempoten — invoice yang sudah pernah dinotifikasikan
 * tidak dikirim ulang (anti-duplikat di lib/notif.js), dan invoice yang sudah
 * ada tidak dibuat dua kali (UNIQUE layanan+periode).
 */
async function pastikanTagihanDanKirim(b, layananId, aktor) {
  if (String(b.billing_form || '') !== '1') return '';
  if (String(b.kirim_tagihan || '') !== '1') return '';
  const baris = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
  if (!baris) return '';
  const periode = ui.periodeSekarang();
  const hasil = billingLib.buatTagihan(baris, periode, {});
  const tagihanId = hasil.ok ? hasil.id : (hasil.reason === 'sudah ada' ? hasil.id : null);
  let pesan = hasil.ok
    ? ` Invoice ${hasil.nomor} periode ${ui.periodeLabel(periode)} dibuat (${ui.rp(hasil.total)}).`
    : ` Invoice periode ${ui.periodeLabel(periode)} sudah ada.`;
  if (!tagihanId) return pesan;
  try {
    const out = await require('../lib/notif').eventTagihanBaru(tagihanId, { paksa: true });
    if (out && out.ok) pesan += ' Tagihan dikirim ke pelanggan via WhatsApp.';
    else if (out && out.dobel) pesan += ' WA tidak dikirim ulang (invoice ini sudah pernah dikirim).';
    else if (out && out.message) pesan += ' WA: ' + out.message;
  } catch (err) {
    pesan += ' WA gagal: ' + err.message;
  }
  return pesan;
}

r.get('/layanan/baru', auth.guard('layanan'), (req, res) => {
  const list = db.prepare(`SELECT p.id, p.kode, p.nama, p.telepon, a.nama AS area_nama
    FROM pelanggan p LEFT JOIN area a ON a.id = p.area_id WHERE p.aktif = 1 ORDER BY p.nama`).all();
  res.send(formLayanan(res, {
    pelanggan_id: req.query.pelanggan,
    mikrotik_id: req.query.router,
    tanggal_aktif: ui.today()
  }, list));
});

r.post('/layanan', auth.guard('layanan'), async (req, res) => {
  const out = await simpanLayanan.simpanLayanan(req.body, null, { user: req.user.nama, ip: req.ip });
  if (!out.ok) {
    const list = db.prepare(`SELECT p.id, p.kode, p.nama, p.telepon, a.nama AS area_nama
      FROM pelanggan p LEFT JOIN area a ON a.id = p.area_id WHERE p.aktif = 1 ORDER BY p.nama`).all();
    return res.send(formLayanan(res, req.body, list, out.message, (out.duplikat || {}).href || ''));
  }
  const pesanTagihan = await pastikanTagihanDanKirim(req.body, out.layananId, req.user.nama);
  auth.audit(req, 'tambah layanan', 'layanan', out.layananId, `${out.kode} · ${out.pesan}`);
  auth.go(res, `/admin/layanan/${out.layananId}`, out.pesan + pesanTagihan);
});

r.get('/layanan/:id', auth.guard('layanan'), async (req, res) => {
  const l = db.prepare(`SELECT l.*, p.nama AS pelanggan, p.kode AS kode_pelanggan, p.telepon, p.alamat AS alamat_pelanggan,
      pk.nama AS paket_nama, pk.kecepatan_down, pk.kecepatan_up, a.nama AS area_nama, o.kode AS odp_kode, m.nama AS mikrotik_nama,
      c.kode AS odc_kode, ol.nama AS olt_nama,
      (SELECT COUNT(*) FROM inventaris_serial s WHERE LOWER(s.serial) = LOWER(l.serial_number)) AS ont_terdaftar,
      (SELECT status FROM inventaris_serial s WHERE LOWER(s.serial) = LOWER(l.serial_number)) AS ont_status,
      (SELECT stok FROM inventaris_item i WHERE i.id = l.item_ont_id) AS ont_stok
    FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id LEFT JOIN paket pk ON pk.id=l.paket_id
    LEFT JOIN area a ON a.id=l.area_id LEFT JOIN odp o ON o.id=l.odp_id LEFT JOIN mikrotik m ON m.id=l.mikrotik_id
    LEFT JOIN odc c ON c.id=l.odc_id LEFT JOIN olt ol ON ol.id=l.olt_id
    WHERE l.id=?`).get(req.params.id);
  if (!l) return auth.go(res, '/admin/layanan', '', 'Layanan tidak ditemukan.');
  const cache = require('../integrations/cache');
  let profilRouter = null;
  if (l.mikrotik_id) {
    const dev = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(l.mikrotik_id);
    if (dev) {
      try {
        const got = await cache.fetchCached(dev, 'profile', () => mikrotik.pppProfiles(dev), {});
        profilRouter = { list: got.data, fromCache: got.fromCache, age: got.age, device: dev };
      } catch (err) {
        profilRouter = { error: err.message, device: dev };
      }
    }
  }
  const tagihan = db.prepare('SELECT * FROM tagihan WHERE layanan_id=? ORDER BY periode DESC LIMIT 18').all(l.id);
  const pemakaian = db.prepare('SELECT * FROM pemakaian WHERE layanan_id=? ORDER BY periode DESC LIMIT 12').all(l.id);
  const tiket = db.prepare('SELECT * FROM tiket WHERE layanan_id=? ORDER BY id DESC LIMIT 6').all(l.id);
  const totalBayar = db.prepare("SELECT COALESCE(SUM(dibayar),0) AS v FROM tagihan WHERE layanan_id=? AND status='lunas'").get(l.id).v;
  const body = `
  <div class="row between" style="margin-bottom:16px">
    <div><h2 style="font-size:19px">${ui.esc(l.kode)}</h2><p class="muted small">${ui.esc(l.pelanggan)} · ${ui.esc(l.paket_nama || '-')}</p></div>
    <div class="row">
      <form method="post" action="${res.locals.base}/admin/layanan/${l.id}/sinkron" class="row" style="gap:6px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input class="input" name="profile" value="default" title="PPP profile di router" style="width:120px;min-height:34px">
        <button class="btn btn-teal btn-sm" data-confirm="Buat/perbarui PPPoE ${ui.esc(l.pppoe_user || '')} di router Mikrotik?">${ui.icon('router', 15)} Sinkron ke Mikrotik</button>
      </form>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/layanan/${l.id}/edit">${ui.icon('edit', 15)} Edit</a>
      <a class="btn btn-primary" href="${res.locals.base}/admin/billing/generate?layanan=${l.id}">${ui.icon('flash', 15)} Buat tagihan</a>
    </div>
  </div>
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Tarif bulanan', ui.rp(l.tarif), { icon: 'wallet', color: '#0ea5e9' })}
    ${ui.statCard('Status', ui.statusLayanan(l.status), { icon: 'wifi', color: '#22c55e', foot: 'jatuh tempo tgl ' + l.jatuh_tempo })}
    ${ui.statCard('Total terbayar', ui.rp(totalBayar), { icon: 'check', color: '#14b8a6' })}
    ${ui.statCard('Pemakaian terakhir', pemakaian[0] ? ui.num(pemakaian[0].pakai_gb, 2) + ' GB' : '—', { icon: 'signal', color: '#8b5cf6', foot: pemakaian[0] ? ui.periodeLabel(pemakaian[0].periode) : '' })}
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Informasi Layanan</h2></div></header><div class="card-body">
      <div class="kv"><span class="k">Pelanggan</span><span class="v"><a href="${res.locals.base}/admin/pelanggan/${l.pelanggan_id}">${ui.esc(l.pelanggan)}</a></span></div>
      <div class="kv"><span class="k">Telepon</span><span class="v">${ui.esc(l.telepon || '-')}</span></div>
      <div class="kv"><span class="k">Paket</span><span class="v">${ui.esc(l.paket_nama || '-')} (${l.kecepatan_down}/${l.kecepatan_up} Mbps)</span></div>
      <div class="kv"><span class="k">Alamat</span><span class="v">${ui.esc(l.alamat || l.alamat_pelanggan || '-')}</span></div>
      <div class="kv"><span class="k">Area / ODC / ODP</span><span class="v">${ui.esc(l.area_nama || '-')} · ${ui.esc(l.odc_kode || 'tanpa ODC')} · ${ui.esc(l.odp_kode || '-')}${l.port_odp ? ` <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">port ${l.port_odp}</span>` : ''}</span></div>
      <div class="kv"><span class="k">Serial ONT</span><span class="v mono">${ui.esc(l.serial_number || '-')}${l.serial_number ? (Number(l.ont_terdaftar) > 0
        ? ` <span class="badge" style="--b-bg:var(--ok-soft);--b-ink:var(--ok)">dari stok</span>`
        : ` <span class="badge" style="--b-bg:var(--warn-soft);--b-ink:#92400e">di luar stok</span>`) : ''}</span></div>
      <div class="kv"><span class="k">OLT / port</span><span class="v">${l.olt_nama ? `<a href="${res.locals.base}/admin/olt/${l.olt_id}">${ui.esc(l.olt_nama)}</a>` : '-'} <span class="mono">${ui.esc(l.olt_port || '')}</span></span></div>
      <div class="kv"><span class="k">PPPoE</span><span class="v mono">${ui.esc(l.pppoe_user || '-')}</span></div>
      <div class="kv"><span class="k">Mikrotik</span><span class="v">${l.mikrotik_nama ? `<a href="${res.locals.base}/admin/mikrotik/${l.mikrotik_id}">${ui.esc(l.mikrotik_nama)}</a>` : '<a class="small" href="' + res.locals.base + '/admin/layanan/' + l.id + '/edit">hubungkan perangkat →</a>'}</span></div>
      ${profilRouter ? `<div class="kv"><span class="k">Profil PPP router</span><span class="v">${profilRouter.list ? `${profilRouter.list.length} profil ${profilRouter.fromCache ? `<span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">cache ${profilRouter.age}s</span>` : ui.badge('langsung', 'green')}` : `<span class="badge" style="--b-bg:var(--danger-soft);--b-ink:var(--danger)">${ui.esc(String(profilRouter.error || '').slice(0, 60))}</span>`}</span></div>` : ''}
      <div class="kv"><span class="k">Aktif sejak</span><span class="v">${ui.tgl(l.tanggal_aktif)}</span></div>
      <div class="kv"><span class="k">Diskon</span><span class="v">${ui.rp(l.diskon)}</span></div>
      <div class="kv"><span class="k">Promo</span><span class="v">${(() => {
    const pr = require('../lib/promo');
    const aktif = pr.ringkasLayanan(l.id);
    if (!aktif) return '<span class="muted small">tanpa promo</span>';
    return `${ui.badge(aktif.promo_nama, 'violet', true)} ${aktif.prepaid ? ui.badge(aktif.label_jenis, 'sky', true) : ''}
      <span class="sub">${aktif.prepaid
      ? `${ui.rp(aktif.harga_total)} dibayar untuk ${ui.esc(pr.labelPeriode(aktif.periode_mulai))} –
           ${ui.esc(pr.labelPeriode(aktif.periode_selesai))} · ${ui.num(aktif.jumlah_tagihan || 0)} invoice LUNAS
           (${ui.rp(aktif.harga_promo)}/bulan) · setelah itu ${ui.rp(aktif.harga_normal)}/bulan`
      : `${ui.rp(aktif.harga_promo)}/bulan (normal ${ui.rp(aktif.harga_normal)}) ·
           ${ui.esc(pr.labelPeriode(aktif.periode_mulai))} – ${ui.esc(pr.labelPeriode(aktif.periode_selesai))}`}</span>`;
  })()}</span></div>
      <div class="kv"><span class="k">Kode unik</span><span class="v">
        <span class="badge" style="--b-bg:#fef3c7;--b-ink:#92400e">${ui.esc(l.kode_unik || '-')}</span>
        <form method="post" action="${res.locals.base}/admin/layanan/${l.id}/kode-unik" class="inline" style="margin-left:6px">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <button class="act" type="submit" title="Buat kode unik baru">${ui.icon('refresh', 14)}</button></form>
      </span></div>
      <div class="kv"><span class="k">Profil router</span><span class="v mono">${ui.esc(l.profile_router || 'default')}</span></div>
      <div class="kv"><span class="k">Mode user / IP</span><span class="v">${ui.esc((l.mode_user || 'pppoe').toUpperCase())} · ${ui.esc((l.tipe_ip || 'dhcp') === 'static' ? 'Static' : 'DHCP')}</span></div>
      ${l.local_address ? `<div class="kv"><span class="k">Local address</span><span class="v mono">${ui.esc(l.local_address)}</span></div>` : ''}
      ${l.remote_address ? `<div class="kv"><span class="k">Remote address</span><span class="v mono">${ui.esc(l.remote_address)}</span></div>` : ''}
      ${l.mac_address ? `<div class="kv"><span class="k">MAC address</span><span class="v mono">${ui.esc(l.mac_address)}</span></div>` : ''}
      <div class="kv"><span class="k">Billing</span><span class="v">${ui.esc(l.billing_tipe === 'prabayar' ? 'Pra Bayar' : 'Pasca Bayar')} · PPN ${Number(l.ppn) ? 'Ya' : 'Tidak'} · jatuh tempo ${l.bulan_jatuh_tempo === 'bulan-berikutnya' ? 'bulan berikutnya' : 'sesuai periode'}</span></div>
      <div class="kv"><span class="k">Isolir</span><span class="v">${Number(l.auto_isolir)
    ? `auto pada ${ui.esc(require('../lib/isolir').dasarIsolir(l))} · ${ui.esc(l.aksi_isolir)}`
    : 'nonaktif'}</span></div>
      ${l.serial_number || l.olt_port ? `<div class="kv"><span class="k">FTTH</span><span class="v mono">${ui.esc(l.serial_number || '-')} ${l.olt_port ? '· OLT ' + ui.esc(l.olt_port) : ''}</span></div>` : ''}
      <div class="kv"><span class="k">Sinkron router</span><span class="v">
        ${ui.badge(l.sinkron_status || 'belum', l.sinkron_status === 'ok' ? 'green' : l.sinkron_status === 'gagal' ? 'red' : 'slate', true)}
        ${l.sinkron_at ? `<span class="sub">${ui.waktu(l.sinkron_at)}</span>` : ''}
      </span></div>
      ${l.sinkron_pesan ? `<p class="small muted">${ui.esc(l.sinkron_pesan)}</p>` : ''}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Pemakaian</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Periode' }, { label: 'Pemakaian', cls: 'num' }, { label: 'Kuota', cls: 'num' }, { label: 'Uptime', cls: 'num' }],
        pemakaian.map(pm => ({ cells: [{ html: ui.periodeLabel(pm.periode) }, { html: ui.num(pm.pakai_gb, 2) + ' GB', cls: 'num' },
          { html: pm.quota_gb ? ui.num(pm.quota_gb) + ' GB' : 'unlimited', cls: 'num' }, { html: ui.num(pm.uptime_jam, 1) + ' jam', cls: 'num' }] })),
        { empty: 'Belum ada data pemakaian. Tarik dari Mikrotik di halaman Cek Pemakaian.' })}
    </div></section>
  </div>
  ${require('../lib/port').kartuJalur(res, [l])}
  <section class="card"><header class="card-head"><div><h2>Riwayat Tagihan</h2></div>
    <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/tagihan?layanan=${l.id}">Semua</a></header><div class="card-body flush">
    ${ui.tabel([{ label: 'Invoice' }, { label: 'Periode' }, { label: 'Total', cls: 'num' }, { label: 'Dibayar', cls: 'num' }, { label: 'Jatuh tempo' }, { label: 'Status' }],
      tagihan.map(t => ({ cells: [
        { html: `<a class="mono" href="${res.locals.base}/admin/tagihan/${t.id}">${ui.esc(t.nomor)}</a>` }, { html: ui.periodeLabel(t.periode) },
        { html: ui.rp(t.total), cls: 'num' }, { html: ui.rp(t.dibayar), cls: 'num' }, { html: ui.tgl(t.jatuh_tempo) }, { html: ui.statusTagihan(t.status) }
      ] })), { empty: 'Belum ada tagihan.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Detail Layanan', subtitle: l.kode, body }));
});

r.get('/layanan/:id/edit', auth.guard('layanan'), (req, res) => {
  const l = db.prepare(`SELECT l.*, p.nama AS pelanggan_nama, p.kode AS kode_pelanggan
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.id = ?`).get(req.params.id);
  if (!l) return auth.go(res, '/admin/layanan', '', 'Layanan tidak ditemukan.');
  const list = opsiPelanggan();
  /* `?semua_paket=1` → daftar paket langsung menampilkan yang nonaktif juga
     (fallback tanpa JavaScript dari checkbox di form). */
  const kirim = String(req.query.semua_paket || '') === '1' ? { ...l, semua_paket: '1' } : l;
  res.send(formLayanan(res, kirim, list, req.query.err || ''));
});

r.post('/layanan/:id', auth.guard('layanan'), async (req, res) => {
  const l = db.prepare('SELECT * FROM layanan WHERE id=?').get(req.params.id);
  if (!l) return auth.go(res, '/admin/layanan', '', 'Layanan tidak ditemukan.');
  const out = await simpanLayanan.simpanLayanan(req.body, l, { user: req.user.nama, ip: req.ip });
  if (!out.ok) {
    const list = opsiPelanggan();
    return res.send(formLayanan(res, { ...l, ...req.body, id: l.id }, list, out.message, (out.duplikat || {}).href || ''));
  }
  const pesanTagihan = await pastikanTagihanDanKirim(req.body, l.id, req.user.nama);
  auth.audit(req, 'ubah layanan', 'layanan', l.id, `${l.kode} → ${out.kode} · ${out.pesan}`);
  auth.go(res, `/admin/layanan/${l.id}`, out.pesan + pesanTagihan);
});

r.post('/layanan/:id/sinkron', auth.guard('layanan'), async (req, res) => {
  const l = db.prepare('SELECT l.*, p.nama AS pelanggan FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id WHERE l.id=?').get(req.params.id);
  if (!l) return auth.go(res, '/admin/layanan', '', 'Layanan tidak ditemukan.');
  if (!String(l.pppoe_user || '').trim()) {
    return auth.go(res, `/admin/layanan/${l.id}/edit`, '', 'Isi PPPoE user dulu sebelum sinkron ke Mikrotik.');
  }
  const dev = l.mikrotik_id
    ? db.prepare('SELECT * FROM mikrotik WHERE id=?').get(l.mikrotik_id)
    : db.prepare('SELECT * FROM mikrotik WHERE aktif=1 ORDER BY id LIMIT 1').get();
  if (!dev) return auth.go(res, `/admin/layanan/${l.id}`, '', 'Belum ada perangkat Mikrotik terdaftar. Tambahkan di menu Jaringan → Mikrotik.');
  const out = await mikrotik.upsertSecret(dev, {
    name: l.pppoe_user, password: l.pppoe_pass, profile: req.body.profile || 'default',
    disabled: l.status !== 'aktif'
  });
  auth.audit(req, 'sinkron PPPoE', 'layanan', l.id, `${l.pppoe_user} → ${dev.nama}: ${out.message}`);
  const target = mikrotik.describe(dev).target;
  auth.go(res, `/admin/layanan/${l.id}`,
    out.ok ? `${out.message} (${dev.nama} · ${target})` : '',
    out.ok ? '' : `${dev.nama} (${target}): ${out.message}`);
});

/**
 * Ubah status layanan dari halaman daftar/detail layanan.
 *
 * Perubahan status ini **benar-benar dihubungkan ke router**:
 *   • → `isolir` : memakai `isolirSatu()` (aksi sesuai `layanan.aksi_isolir`:
 *     change-profile EXPIRED / disable-pppoe semua secret pelanggan / putus-sesi)
 *   • → `aktif`  : profil PPPoE dikembalikan ke profil paket + secret diaktifkan
 *     + sesi diputus (bukan sekadar enable, yang akan menyisakan profil EXPIRED)
 *   • → status lain (nonaktif/berhenti/pending): secret dinonaktifkan + sesi diputus
 *
 * Catatan penting: query di bawah memakai alias eksplisit. Sebelumnya
 * `SELECT l.*, m.*` membuat `l.id`/`l.status` tertimpa kolom tabel `mikrotik`
 * (id & status router), sehingga status layanan bisa berubah pada baris yang SALAH.
 */
r.post('/layanan/:id/status', auth.guard('layanan'), async (req, res) => {
  const l = db.prepare(`SELECT l.*, m.nama AS router_nama FROM layanan l
    LEFT JOIN mikrotik m ON m.id = l.mikrotik_id WHERE l.id = ?`).get(util.toInt(req.params.id));
  if (!l) return auth.go(res, '/admin/layanan', '', 'Layanan tidak ditemukan.');
  const pelanggan = db.prepare('SELECT nama FROM pelanggan WHERE id = ?').get(l.pelanggan_id);
  const data = { ...l, pelanggan: (pelanggan && pelanggan.nama) || '' };
  const isolirLib = require('../lib/isolir');
  const status = ['aktif', 'isolir', 'nonaktif', 'pending', 'berhenti'].includes(req.body.status) ? req.body.status : 'aktif';
  const statusLama = l.status;
  let note = '';

  if (status === 'isolir') {
    const out = await isolirLib.isolirSatu(data, req.user.nama);
    note = ` ${out.pesan}`;
  } else if (status === 'aktif') {
    const out = await isolirLib.aktifkanSatu(l, req.user.nama, `Status layanan ${statusLama} → aktif (manual)`);
    note = ` ${out.message}`;
  } else {
    db.prepare('UPDATE layanan SET status = ? WHERE id = ?').run(status, l.id);
    const out = await isolirLib.nonaktifkanSecret(l);
    note = ` ${out.pesan}`;
    if (statusLama === 'isolir') {
      try {
        require('../lib/isolir-riwayat').catat({
          layanan: l, jenis: 'buka', alasan: `Status layanan isolir → ${status} (manual)`,
          profil: '', hasil: out.pesan, user: req.user.nama
        });
      } catch (e) { /* diabaikan */ }
    }
  }
  auth.audit(req, 'ubah status layanan', 'layanan', l.id, `${l.kode} → ${status}`);
  auth.go(res, `/admin/layanan/${l.id}`, `Status layanan menjadi ${status}.${note}`);
});

r.post('/layanan/:id/hapus', auth.guard('layanan'), (req, res) => {
  const l = db.prepare('SELECT * FROM layanan WHERE id=?').get(req.params.id);
  if (!l) return auth.go(res, '/admin/layanan', '', 'Layanan tidak ditemukan.');
  const n = db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE layanan_id=?').get(l.id).c;
  if (n) return auth.go(res, `/admin/layanan/${l.id}`, '', `Tidak bisa dihapus: ${n} tagihan terkait. Hapus tagihannya lebih dulu.`);
  db.prepare('DELETE FROM pemakaian WHERE layanan_id=?').run(l.id);
  const kembali = ontStok.lepasSerial(l, req.user.nama);
  db.prepare('DELETE FROM layanan WHERE id=?').run(l.id);
  auth.audit(req, 'hapus layanan', 'layanan', l.id, `${l.kode} · ${kembali.message}`);
  auth.go(res, '/admin/layanan', `Layanan ${l.kode} dihapus.`);
});

/* ------------------------------------------------------------ pemakaian */

r.get('/pemakaian', auth.guard('layanan'), (req, res) => {
  const periode = req.query.periode || ui.periodeSekarang();
  const q = String(req.query.q || '').trim();
  let where = ' WHERE l.status = \'aktif\''; const params = [];
  if (q) { where += ' AND (p.nama LIKE ? OR l.kode LIKE ? OR l.pppoe_user LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const rows = db.prepare(`SELECT l.*, p.nama AS pelanggan, pk.nama AS paket_nama, pk.kecepatan_down, pk.kecepatan_up,
      pm.pakai_gb, pm.uptime_jam, pm.diambil_at, pm.sumber, o.kode AS odp_kode
    FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id LEFT JOIN paket pk ON pk.id=l.paket_id
    LEFT JOIN pemakaian pm ON pm.layanan_id=l.id AND pm.periode=?
    LEFT JOIN odp o ON o.id=l.odp_id ${where} ORDER BY pm.pakai_gb DESC NULLS LAST, p.nama LIMIT 300`).all(periode, ...params);
  const totalGB = rows.reduce((s, x) => s + (x.pakai_gb || 0), 0);
  const devices = db.prepare('SELECT id, nama, host FROM mikrotik WHERE aktif=1 ORDER BY nama').all();
  const body = `
  <div class="alert info">${ui.icon('info', 17)} Data pemakaian diambil dari sesi PPPoE aktif di Mikrotik (byte in/out) atau diinput manual. Pemakaian dihitung per periode bulanan.</div>
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari pelanggan / PPPoE…">
      <input class="input" type="month" name="periode" value="${ui.esc(periode)}" data-autosubmit>
      <span class="spacer"></span>
      ${devices.length ? `<select class="input" name="mikrotik_id" form="form-tarik-pemakaian">
        ${devices.map(d => `<option value="${d.id}">${ui.esc(d.nama)} · ${ui.esc(d.host)}</option>`).join('')}</select>
      <button class="btn btn-teal" type="submit" form="form-tarik-pemakaian">${ui.icon('refresh', 15)} Tarik dari Mikrotik</button>`
    : `<a class="btn btn-ghost" href="${res.locals.base}/admin/mikrotik/baru">${ui.icon('plus', 15)} Tambah Mikrotik</a>`}
    </form>`)}
  ${devices.length ? `<form method="post" action="${res.locals.base}/admin/pemakaian/tarik" id="form-tarik-pemakaian" class="hidden-form">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="periode" value="${ui.esc(periode)}">
  </form>` : ''}
  <div class="grid-3" style="margin-bottom:20px">
    ${ui.statCard('Total pemakaian', ui.num(totalGB, 2) + ' GB', { icon: 'signal', color: '#0ea5e9', foot: ui.periodeLabel(periode) })}
    ${ui.statCard('Layanan terpantau', ui.num(rows.filter(r => r.pakai_gb != null).length), { icon: 'wifi', color: '#14b8a6', foot: `dari ${rows.length} layanan aktif` })}
    ${ui.statCard('Rata-rata per layanan', ui.num(rows.length ? totalGB / rows.length : 0, 2) + ' GB', { icon: 'chart', color: '#8b5cf6' })}
  </div>
  <section class="card"><header class="card-head"><div><h2>Pemakaian ${ui.periodeLabel(periode)}</h2></div></header><div class="card-body flush">
    ${ui.tabel([{ label: 'Pelanggan' }, { label: 'Layanan' }, { label: 'Paket' }, { label: 'Pemakaian', cls: 'num' }, { label: 'Uptime', cls: 'num' }, { label: 'Sumber' }, { label: 'Diambil' }, { label: '', cls: 'act-cell' }],
      rows.map(x => ({ cells: [
        { html: `<a href="${res.locals.base}/admin/pelanggan/${x.pelanggan_id}">${ui.esc(x.pelanggan)}</a><span class="sub mono">${ui.esc(x.pppoe_user || '')}</span>` },
        { html: `<span class="mono">${ui.esc(x.kode)}</span><span class="sub">${ui.esc(x.odp_kode || '')}</span>` },
        { html: `${ui.esc(x.paket_nama || '-')}<span class="sub">${x.kecepatan_down || 0} Mbps</span>` },
        { html: x.pakai_gb != null ? `<strong>${ui.num(x.pakai_gb, 2)} GB</strong>` : '<span class="muted">belum ada</span>', cls: 'num' },
        { html: x.uptime_jam ? ui.num(x.uptime_jam, 1) + ' jam' : '-', cls: 'num' },
        { html: x.sumber ? ui.badge(x.sumber, 'sky') : '-' },
        { html: x.diambil_at ? ui.waktu(x.diambil_at) : '-' },
        { html: `<form method="post" action="${res.locals.base}/admin/pemakaian" class="row" style="gap:4px;justify-content:flex-end">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="layanan_id" value="${x.id}">
          <input type="hidden" name="periode" value="${ui.esc(periode)}">
          <input class="input" style="width:80px;min-height:28px;padding:3px 6px" type="number" step="0.01" min="0" name="pakai_gb" value="${x.pakai_gb || ''}" placeholder="GB">
          <button class="act" title="Simpan pemakaian">${ui.icon('check', 15)}</button></form>`, cls: 'act-cell' }
      ] })), { empty: 'Belum ada layanan aktif.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Cek Pemakaian', subtitle: 'Monitoring pemakaian internet pelanggan', body }));
});

r.post('/pemakaian', auth.guard('layanan'), (req, res) => {
  const { layanan_id, periode, pakai_gb } = req.body;
  if (!layanan_id || !/^\d{4}-\d{2}$/.test(String(periode || ''))) return auth.go(res, '/admin/pemakaian', '', 'Data pemakaian tidak valid.');
  db.prepare(`INSERT INTO pemakaian (layanan_id, periode, pakai_gb, sumber, diambil_at) VALUES (?,?,?,?,?)
    ON CONFLICT(layanan_id, periode) DO UPDATE SET pakai_gb=excluded.pakai_gb, sumber='manual', diambil_at=excluded.diambil_at`)
    .run(layanan_id, periode, util.toNum(pakai_gb), 'manual', nowISO());
  auth.go(res, `/admin/pemakaian?periode=${periode}`, 'Pemakaian disimpan.');
});

r.post('/pemakaian/tarik', auth.guard('layanan'), async (req, res) => {
  const dev = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(req.body.mikrotik_id);
  const periode = /^\d{4}-\d{2}$/.test(String(req.body.periode || '')) ? req.body.periode : ui.periodeSekarang();
  if (!dev) return auth.go(res, '/admin/pemakaian', '', 'Perangkat Mikrotik tidak ditemukan.');
  try {
    const cache = require('../integrations/cache');
    const ambilActive = await cache.fetchCached(dev, 'active', () => mikrotik.pppActive(dev), {});
    const active = ambilActive.data;
    const secrets = (await cache.fetchCached(dev, 'secret', () => mikrotik.pppSecrets(dev), {}).catch(() => ({ data: [] }))).data;
    let updated = 0;
    const upsert = db.prepare(`INSERT INTO pemakaian (layanan_id, periode, pakai_gb, uptime_jam, sumber, diambil_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(layanan_id, periode) DO UPDATE SET pakai_gb=excluded.pakai_gb, uptime_jam=excluded.uptime_jam, sumber='mikrotik', diambil_at=excluded.diambil_at`);
    for (const a of active) {
      const lay = db.prepare('SELECT id FROM layanan WHERE pppoe_user = ? AND (mikrotik_id = ? OR mikrotik_id IS NULL)').get(a.name, dev.id);
      if (!lay) continue;
      const gb = (a.bytesIn + a.bytesOut) / (1024 ** 3);
      const uptimeJam = parseUptime(a.uptime);
      upsert.run(lay.id, periode, Number(gb.toFixed(3)), uptimeJam, 'mikrotik', nowISO());
      updated++;
    }
    auth.audit(req, 'tarik pemakaian', 'mikrotik', dev.id, `${active.length} sesi aktif, ${updated} layanan diperbarui`);
    auth.go(res, `/admin/pemakaian?periode=${periode}`,
      `Ditarik dari ${dev.nama}: ${active.length} sesi PPPoE aktif, ${updated} layanan diperbarui${secrets.length ? ` (${secrets.length} secret terbaca)` : ''}${ambilActive.fromCache ? ` — dari cache ${ambilActive.age}s, tekan lagi setelah TTL ${ambilActive.ttl}s untuk baca ulang router` : ' — dibaca langsung dari router'}.`);
  } catch (err) {
    auth.go(res, '/admin/pemakaian', '', 'Gagal tarik dari Mikrotik: ' + err.message);
  }
});

function parseUptime(str) {
  const s = String(str || '');
  let total = 0;
  const re = /(\d+)(w|d|h|m|s)/g;
  let m;
  while ((m = re.exec(s))) {
    const n = parseInt(m[1], 10);
    total += n * ({ w: 168, d: 24, h: 1, m: 1 / 60, s: 1 / 3600 }[m[2]] || 0);
  }
  return Number(total.toFixed(2));
}

/* -------------------------------------------------------------- analytics */

r.get('/analytics', auth.guard('analytics'), (req, res) => {
  const arpu = db.prepare("SELECT COALESCE(AVG(tarif),0) AS v FROM layanan WHERE status='aktif'").get().v;
  const perPaket = db.prepare(`SELECT pk.nama, COUNT(l.id) AS jml, COALESCE(SUM(l.tarif),0) AS nilai FROM paket pk
    LEFT JOIN layanan l ON l.paket_id=pk.id AND l.status='aktif' GROUP BY pk.id ORDER BY jml DESC`).all();
  const perArea = db.prepare(`SELECT a.nama, COUNT(p.id) AS jml FROM area a LEFT JOIN pelanggan p ON p.area_id=a.id GROUP BY a.id ORDER BY jml DESC LIMIT 10`).all();
  const perStatus = db.prepare('SELECT status, COUNT(*) AS jml FROM layanan GROUP BY status').all();
  const growth = [];
  const now = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const baru = db.prepare('SELECT COUNT(*) AS c FROM pelanggan WHERE substr(tanggal_daftar,1,7)=?').get(key).c;
    const keluar = db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE status IN ('nonaktif','berhenti') AND substr(tanggal_aktif,1,7)=?").get(key).c;
    growth.push({ key, label: ui.BULAN_SINGKAT[d.getMonth()], baru, keluar });
  }
  const maxG = Math.max(1, ...growth.map(g => g.baru));
  const tiketKat = db.prepare('SELECT kategori, COUNT(*) AS jml FROM tiket GROUP BY kategori ORDER BY jml DESC').all();
  const selesai = db.prepare("SELECT created_at, resolved_at FROM tiket WHERE resolved_at IS NOT NULL").all();
  const avgJam = selesai.length ? selesai.reduce((s, t) => s + (new Date(t.resolved_at) - new Date(t.created_at)) / 3600000, 0) / selesai.length : 0;
  const pendapatanPaket = db.prepare(`SELECT pk.nama, COALESCE(SUM(t.dibayar),0) AS v FROM paket pk
    LEFT JOIN layanan l ON l.paket_id=pk.id LEFT JOIN tagihan t ON t.layanan_id=l.id AND t.status='lunas'
    GROUP BY pk.id ORDER BY v DESC`).all();
  const totalPendapatan = pendapatanPaket.reduce((s, x) => s + x.v, 0) || 1;
  const body = `
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('ARPU', ui.rp(arpu), { icon: 'wallet', color: '#0ea5e9', foot: 'rata-rata tarif layanan aktif' })}
    ${ui.statCard('Pelanggan aktif', ui.num(db.prepare('SELECT COUNT(*) AS c FROM pelanggan WHERE aktif=1').get().c), { icon: 'users', color: '#14b8a6' })}
    ${ui.statCard('Churn (nonaktif/berhenti)', ui.num(db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE status IN ('nonaktif','berhenti')").get().c), { icon: 'warning', color: '#f59e0b' })}
    ${ui.statCard('Rata-rata tiket selesai', ui.num(avgJam, 1) + ' jam', { icon: 'clock', color: '#8b5cf6', foot: `${selesai.length} tiket selesai` })}
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Pertumbuhan Pelanggan</h2><p>12 bulan terakhir</p></div></header><div class="card-body">
      <div class="bars">${growth.map(g => `<div class="bar" title="${g.label}: ${g.baru} baru, ${g.keluar} keluar"><b>${g.baru}</b>
        <i style="height:${Math.max(2, Math.round((g.baru / maxG) * 100))}%"></i><span>${g.label}</span></div>`).join('')}</div>
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Pendapatan per Paket</h2><p>Akumulasi tagihan lunas</p></div></header><div class="card-body">
      ${pendapatanPaket.map(p => { const pct = Math.round((p.v / totalPendapatan) * 100); return `<div style="margin-bottom:10px">
        <div class="row between small" style="margin-bottom:3px"><span>${ui.esc(p.nama)}</span><strong>${ui.rp(p.v)} · ${pct}%</strong></div>
        <div class="progress"><i style="width:${pct}%"></i></div></div>`; }).join('') || ui.emptyState('Belum ada data.')}
    </div></section>
  </div>
  <div class="grid-3">
    <section class="card"><header class="card-head"><div><h2>Layanan per Status</h2></div></header><div class="card-body">
      ${perStatus.map(s => `<div class="kv"><span class="k">${ui.statusLayanan(s.status)}</span><span class="v">${ui.num(s.jml)}</span></div>`).join('') || ui.emptyState('Belum ada data.')}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Top Area</h2></div></header><div class="card-body">
      ${perArea.map(a => `<div class="kv"><span class="k">${ui.esc(a.nama)}</span><span class="v">${ui.num(a.jml)} pelanggan</span></div>`).join('') || ui.emptyState('Belum ada area.')}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Kategori Gangguan</h2></div></header><div class="card-body">
      ${tiketKat.map(t => `<div class="kv"><span class="k">${ui.esc(t.kategori)}</span><span class="v">${ui.num(t.jml)}</span></div>`).join('') || ui.emptyState('Belum ada tiket.')}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Analytics', subtitle: 'Performa bisnis & jaringan', body }));
});

module.exports = r;

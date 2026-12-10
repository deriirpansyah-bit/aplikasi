'use strict';

/**
 * Simpan layanan dari form (baru maupun edit) — satu jalur logika.
 * Dipakai POST /admin/layanan dan POST /admin/layanan/:id supaya kedua form
 * (yang kini identik dengan form pelanggan baru) berperilaku sama.
 *
 * Urutan kerja:
 *  1. validasi pelanggan, paket, nomor layanan unik, ODC↔ODP, port ODP
 *  2. INSERT / UPDATE layanan (semua kolom billing, isolir, FTTH)
 *  3. sinkron serial ONT ke stok inventaris (pasang / ganti / lepas)
 *  4. aksi router: pilih user · buat user · sinkronisasi user (+ opsi auto sync)
 *  5. buat tagihan pertama bila diminta, opsional kirim WhatsApp
 */

const { db, getSetting, nowISO, nextDoc } = require('../db');
const ui = require('../ui');
const util = require('./util');
const mikrotik = require('../integrations/mikrotik');
const ontStok = require('./ont-stok');
const kodeLib = require('./kode');
const billing = require('./billing');

const MT_ACTIONS = ['pilih', 'baru', 'sinkron'];
const AKSI_ISOLIR = ['change-profile', 'disable-pppoe', 'putus-sesi'];

function kolomDariBody(b, lama = null) {
  // Form ringkas (Layanan Baru / Edit Layanan) tidak mengirim semua field.
  // Field yang TIDAK dikirim harus mempertahankan nilai lama, bukan direset ke default.
  const kirim = (key) => Object.prototype.hasOwnProperty.call(b, key);
  const nilai = (key, fallback = '') => (kirim(key) ? b[key] : (lama && lama[key] != null ? lama[key] : fallback));
  const angka = (key, fallback = 0) => util.toInt(kirim(key) ? b[key] : (lama && lama[key] != null ? lama[key] : fallback));

  const modeUser = nilai('mode_user', 'pppoe') === 'hotspot' ? 'hotspot' : 'pppoe';
  const tipeIp = nilai('tipe_ip', 'dhcp') === 'static' ? 'static' : 'dhcp';
  const pppoeUser = String(b.pppoe_user || (lama && lama.pppoe_user) || '').trim();
  let pppoePass = String(b.pppoe_pass || '').trim();
  if (!pppoePass && lama) pppoePass = lama.pppoe_pass || '';
  // Kata sandi router: 8 angka acak bila dikosongkan.
  if (!pppoePass) pppoePass = String(Math.floor(10000000 + Math.random() * 90000000));

  const koordinat = String(b.koordinat || '').trim()
    || (b.latitude && b.longitude ? `${b.latitude},${b.longitude}` : '');

  return {
    pelanggan_id: util.toInt(b.pelanggan_id) || (lama && lama.pelanggan_id) || null,
    paket_id: util.toInt(b.paket_id) || (lama && lama.paket_id) || null,
    area_id: util.toInt(b.area_id) || null,
    odp_id: util.toInt(b.odp_id) || null,
    odc_id: util.toInt(b.odc_id) || null,
    port_odp: util.toInt(b.port_odp) || null,
    alamat: nilai('alamat', ''),
    koordinat,
    tarif: angka('tarif', (lama && lama.tarif) || 0),
    diskon: angka('diskon'),
    tanggal_aktif: nilai('tanggal_aktif', ui.today()),
    // Default = TANGGAL HARI INI (real time) untuk layanan baru; saat edit, nilai
    // lama tetap dipakai karena `angka()` mengembalikan nilai tersimpan.
    jatuh_tempo: angka('jatuh_tempo', ui.jatuhTempoDefault()) || ui.jatuhTempoDefault(),
    status: ['aktif', 'isolir', 'nonaktif', 'pending', 'berhenti'].includes(nilai('status', 'aktif')) ? nilai('status', 'aktif') : 'aktif',
    pppoe_user: pppoeUser,
    pppoe_pass: pppoePass,
    mikrotik_id: angka('mikrotik_id') || null,
    olt_id: angka('olt_id', (lama && lama.olt_id) || 0) || null,
    olt_port: nilai('olt_port', ''),
    serial_number: String(nilai('serial_number', '')).trim(),
    profile_router: String(nilai('profile_router', 'default')).trim() || 'default',
    profil_label: String(nilai('profil_label', '')).trim() || String(nilai('profile_router', 'default')).trim() || 'default',
    // Media koneksi LAN: nama hub & port hub (field tidak dikirim = pertahankan lama).
    nama_hub: String(nilai('nama_hub', '')).trim().slice(0, 60),
    port_hub: String(nilai('port_hub', '')).trim().slice(0, 20),
    mode_user: modeUser,
    tipe_ip: tipeIp,
    local_address: nilai('local_address', ''),
    remote_address: nilai('remote_address', ''),
    mac_address: nilai('mac_address', ''),
    billing_tipe: nilai('billing_tipe', 'pascabayar') === 'prabayar' ? 'prabayar' : 'pascabayar',
    bulan_jatuh_tempo: nilai('bulan_jatuh_tempo', 'sesuai-periode') === 'bulan-berikutnya' ? 'bulan-berikutnya' : 'sesuai-periode',
    penyesuaian_jatuh_tempo: nilai('penyesuaian_jatuh_tempo', 'tetap') === 'menyesuaikan' ? 'menyesuaikan' : 'tetap',
    ppn: String(nilai('ppn', 0)) === '1' ? 1 : 0,
    kirim_tagihan: String(nilai('kirim_tagihan', 1)) === '0' ? 0 : 1,
    // Flag ini hanya dikirim oleh form 6 kartu; form ringkas tidak pernah membuat tagihan saat simpan.
    buat_tagihan_saat_simpan: b.buat_tagihan_saat_simpan ? 1 : 0,
    catatan_item: nilai('catatan_item', ''),
    auto_isolir: String(nilai('auto_isolir', 1)) === '1' ? 1 : 0,
    maks_hari_isolir: angka('maks_hari_isolir'),
    // Tanggal isolir = hari tetap setiap bulan (1–31). 0 = pakai maks_hari_isolir.
    isolir_tanggal: Math.min(31, Math.max(0, angka('isolir_tanggal'))),
    /* Layanan berstatus **isolir** selalu memakai aksi `change-profile`
       (ganti PPP profile → `isolir.profile`, default EXPIRED) — permintaan
       pemilik aplikasi; pilihan aksi lain diabaikan selama status isolir.
       Aturan ini satu sumber dengan `lib/isolir.aksiUntuk()`. */
    aksi_isolir: require('./isolir').statusIsolir(nilai('status', 'aktif'))
      ? 'change-profile'
      : (AKSI_ISOLIR.includes(nilai('aksi_isolir', '')) ? nilai('aksi_isolir', '') : 'change-profile'),
    acs_id: angka('acs_id', (lama && lama.acs_id) || 0) || null,
    device_id: nilai('device_id', ''),
    ip_statis: tipeIp === 'static' ? nilai('remote_address', '') : (lama && lama.ip_statis) || '',
    catatan: nilai('catatan', ''),
    kode_unik_dikirim: kirim('kode_unik_aktif') || kirim('kode_unik_manual')
  };
}

/** Nomor layanan: manual (unik) atau otomatis dari kode area. */
function tentukanKode(b, lama, areaId) {
  const area = areaId ? db.prepare('SELECT * FROM area WHERE id = ?').get(areaId) : null;
  const prefix = kodeLib.prefixArea(area && area.kode_area);
  let kode = String(b.kode || '').trim();
  if (!kode) {
    const saran = kodeLib.kodeBerikut(areaId);
    kode = saran.ok ? saran.kode : kodeLib.kodeBerikutPrefix(prefix);
  }
  /* Cek duplikat No. layanan memakai helper bersama (pesan seragam + tautan ke
     layanan yang sudah memakainya). */
  const dupKode = require('./duplikat').cek({
    tabel: 'layanan', kolom: 'kode', nilai: kode, label: 'No. layanan', jenis: 'kode',
    id: lama ? lama.id : 0, href: (r) => `/admin/layanan/${r.id}`
  });
  if (dupKode) return { ok: false, message: dupKode.pesan, duplikat: dupKode };
  /* Kode pelanggan = No. layanan, jadi nomor baru juga tidak boleh sama dengan
     ID pelanggan LAIN (kolom `pelanggan.kode` UNIQUE). Pelanggan layanan ini
     sendiri dikecualikan karena kodenya memang akan ikut diperbarui. */
  const pelangganLamaId = lama && lama.pelanggan_id ? Number(lama.pelanggan_id) : 0;
  const bentrokPelanggan = db.prepare('SELECT id, kode, nama FROM pelanggan WHERE LOWER(kode) = LOWER(?) AND id <> ?')
    .get(kode, pelangganLamaId);
  if (bentrokPelanggan) {
    return {
      ok: false,
      message: `No. layanan ${kode} sudah dipakai sebagai ID pelanggan ${bentrokPelanggan.nama} `
        + `(${bentrokPelanggan.kode}). Gunakan nomor lain.`,
      duplikat: { pesan: `No. layanan ${kode} sudah dipakai sebagai ID pelanggan ${bentrokPelanggan.nama}.`, href: `/admin/pelanggan/${bentrokPelanggan.id}` }
    };
  }
  return { ok: true, kode, prefix, area };
}

function validasiPortOdp(odpId, port, odcId, layananId) {
  if (!odpId || !port) return { ok: true };
  const odp = db.prepare('SELECT * FROM odp WHERE id = ?').get(odpId);
  if (!odp) return { ok: false, message: 'ODP tidak ditemukan.' };
  const kapasitas = Number(odp.kapasitas || odp.port_total || 0);
  if (kapasitas && port > kapasitas) return { ok: false, message: `Port ${port} melebihi kapasitas ODP ${odp.kode} (${kapasitas} port).` };
  if (odcId && odp.odc_id && String(odp.odc_id) !== String(odcId)) {
    return { ok: false, message: 'ODP yang dipilih bukan bagian dari ODC tersebut.' };
  }
  const bentrok = db.prepare('SELECT l.kode, p.nama FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.odp_id = ? AND l.port_odp = ? AND l.id <> ?')
    .get(odpId, port, layananId || 0);
  if (bentrok) return { ok: false, message: `Port ODP ${port} pada ${odp.kode} sudah dipakai ${bentrok.nama} (${bentrok.kode}).` };
  return { ok: true };
}

/**
 * Tentukan nomor kode unik untuk satu layanan.
 *
 * Nomor dipisah **per paket** (bukan global): paket “Home 15 Mbps” berjalan
 * 1 → 2 → 3 sendiri, paket lain punya urutan sendiri. Nomor manual hanya
 * ditolak bila bentrok dengan layanan **pada paket yang sama**. `manual` = 0
 * berarti tetap dilanjutkan otomatis (bukan acak lagi).
 *
 * @param {boolean} aktif kode unik dipakai?
 * @param {number|string} manual nomor dari form (0 = otomatis)
 * @param {number} layananId id layanan yang sedang diedit (dikecualikan)
 * @param {number|string} paketId paket layanan (penentu urutan)
 */
function kodeUnikBaru(aktif, manual, layananId, paketId) {
  if (!aktif) return { ok: true, kode: 0 };
  const kodeLib = require('./kode');
  const dipakai = new Set(kodeLib.kodeUnikTerpakai(paketId));
  if (layananId) {
    const sendiri = db.prepare('SELECT kode_unik FROM layanan WHERE id = ?').get(layananId);
    // Nomor milik layanan itu sendiri tidak dihitung sebagai bentrok.
    if (sendiri) dipakai.delete(Number(sendiri.kode_unik));
  }
  const m = util.toInt(manual);
  if (m > 999) {
    return { ok: false, message: `Kode unik ${m} melebihi 999. Gunakan 1–999 atau isi 0 untuk nomor otomatis.` };
  }
  if (m > 0) {
    if (dipakai.has(m)) {
      return {
        ok: false,
        message: `Kode unik ${m} sudah dipakai layanan lain pada paket yang sama. `
          + `Gunakan nomor berikutnya (${kodeLib.kodeUnikBerikut(paketId)}) atau isi 0 untuk otomatis.`
      };
    }
    return { ok: true, kode: m };
  }
  /* Otomatis: melanjutkan nomor terakhir paket ini. Bila nomor hasilnya masih
     terpakai (mis. nomor layanan lain lebih tinggi), cari berikutnya. */
  let kode = kodeLib.kodeUnikBerikut(paketId);
  for (let i = 0; i < 999 && dipakai.has(kode); i++) {
    kode = kode >= 999 ? 0 : kode + 1;
    if (!kode) { kode = 1; }
  }
  return { ok: true, kode };
}

/**
 * @param {object} b body form
 * @param {object|null} lama baris layanan lama (null = baru)
 * @param {{user:string, ip?:string}} aktor
 */
async function simpanLayanan(b, lama, aktor) {
  const kolom = kolomDariBody(b, lama);
  if (!kolom.pelanggan_id) {
    return { ok: false, message: lama ? 'Pelanggan tidak boleh dikosongkan.' : 'Pelanggan wajib dipilih.' };
  }
  const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(kolom.pelanggan_id);
  if (!pelanggan) return { ok: false, message: 'Pelanggan tidak ditemukan.' };
  /* “Nama lengkap / usaha” pada Edit Layanan disinkronkan ke Data Pelanggan,
     jadi divalidasi SEBELUM ada yang ditulis (tidak ada penyimpanan setengah jadi). */
  const namaPelangganDikirim = Object.prototype.hasOwnProperty.call(b, 'pelanggan_nama');
  const namaPelangganBaru = namaPelangganDikirim ? String(b.pelanggan_nama || '').trim() : '';
  // Hanya berlaku saat mengubah layanan (form Layanan Baru tidak memuat isian ini).
  if (lama && namaPelangganDikirim && !namaPelangganBaru) {
    return { ok: false, message: 'Nama lengkap / usaha pelanggan tidak boleh dikosongkan.' };
  }
  const paket = kolom.paket_id ? db.prepare('SELECT * FROM paket WHERE id = ?').get(kolom.paket_id) : null;
  if (!paket) return { ok: false, message: 'Paket wajib dipilih.' };
  if (!kolom.tarif) kolom.tarif = paket.harga;

  const kodeHasil = tentukanKode(b, lama, kolom.area_id);
  if (!kodeHasil.ok) return kodeHasil;
  const kode = kodeHasil.kode;

  /* ------------------- tolak data yang sudah dipakai layanan lain
     No. layanan, user Mikrotik/PPPoE, serial ONT, dan IP statis adalah identitas —
     tidak boleh ganda. Pesannya menyebut layanan yang sudah memakainya. */
  const duplikat = require('./duplikat');
  const bentrok = duplikat.periksa('layanan', {
    kode,
    pppoe_user: kolom.pppoe_user,
    serial_number: kolom.serial_number,
    ip_statis: kolom.ip_statis
  }, { id: lama ? lama.id : 0 });
  if (bentrok) {
    return { ok: false, message: bentrok.pesan, duplikat: bentrok };
  }

  const portHasil = validasiPortOdp(kolom.odp_id, kolom.port_odp, kolom.odc_id, lama ? lama.id : 0);
  if (!portHasil.ok) return portHasil;

  const aktifKodeUnik = String(kolom.kode_unik_dikirim
    ? (b.kode_unik_aktif != null ? b.kode_unik_aktif : '0')
    : (lama ? lama.kode_unik_aktif : '1')) === '1';
  const manualKodeUnik = kolom.kode_unik_dikirim
    ? (b.kode_unik_manual != null ? b.kode_unik_manual : 0)
    : (lama ? lama.kode_unik_manual : 0);
  // Form yang tidak mengirim blok kode unik (form ringkas) → nilai lama dipertahankan apa adanya.
  const kodeUnikHasil = !kolom.kode_unik_dikirim
    ? { ok: true, kode: lama ? lama.kode_unik : 0 }
    : (aktifKodeUnik
      ? kodeUnikBaru(true, manualKodeUnik, lama ? lama.id : 0, paket.id)
      : { ok: true, kode: lama ? lama.kode_unik : 0 });
  if (!kodeUnikHasil.ok) return kodeUnikHasil;

  /* --------------------------------------------------- aksi ke router */
  // Kosong / tidak dikenal = tidak ada aksi ke router. Form ringkas hanya mengirim
  // mt_action saat checkbox "Ganti koneksi / sinkronisasi user" dicentang.
  // Kartu "Konfigurasi Mikrotik": checkbox mengisi mt_action ('sinkron' | 'baru' | kosong).
  // Radio pilihan_user juga dihormati bila mt_action tidak dikirim.
  let mtActionMinta = String(b.mt_action || '').trim();
  if (!mtActionMinta && b.pilihan_user) {
    mtActionMinta = b.pilihan_user === 'baru' ? 'baru' : 'sinkron';
  }
  const mtDikirim = MT_ACTIONS.includes(mtActionMinta);
  const mtAction = mtDikirim ? mtActionMinta : 'baru';
  const buatBaru = mtDikirim && mtAction === 'baru';
  let userRouter = kolom.pppoe_user;
  let passRouter = kolom.pppoe_pass;
  let profilRouter = kolom.profile_router;
  if (mtDikirim && mtAction === 'pilih' && b.pilih_user) {
    userRouter = String(b.pilih_user).trim();
    if (b.pilih_pass) passRouter = String(b.pilih_pass).trim();
    /* Field “Profil” sudah dihapus dari form; profil mengikuti user yang dipilih.
       Nilai eksplisit tetap dihormati agar pemanggil API lama tidak rusak. */
    if (b.pilih_profile) profilRouter = String(b.pilih_profile);
  }
  if (mtDikirim && mtAction === 'sinkron' && b.sinkron_user) {
    userRouter = String(b.sinkron_user).trim();
    if (b.sinkron_pass) passRouter = String(b.sinkron_pass).trim();
    if (b.sinkron_profile) profilRouter = String(b.sinkron_profile);
  }
  /* User Mikrotik kosong → pakai No. layanan UTUH (tanpa dipotong), sama seperti
     form pelanggan baru. Dulu dipotong 10 karakter terakhir sehingga user di
     router berbeda dengan nomor layanan yang ditampilkan di aplikasi. */
  if (!userRouter) userRouter = String(kode || '').replace(/\s+/g, '');
  kolom.pppoe_user = userRouter;
  kolom.pppoe_pass = passRouter;
  kolom.profile_router = profilRouter || 'default';

  /* --------------------------------------------------------- simpan */
  let layananId = lama ? lama.id : null;
  let pesan = '';

  if (lama) {
    db.prepare(`UPDATE layanan SET kode=?, pelanggan_id=?, paket_id=?, area_id=?, odp_id=?, odc_id=?, port_odp=?, alamat=?, koordinat=?,
        tarif=?, diskon=?, tanggal_aktif=?, jatuh_tempo=?, status=?, pppoe_user=?, pppoe_pass=?, mikrotik_id=?, olt_id=?, olt_port=?,
        serial_number=?, profile_router=?, profil_label=?, mode_user=?, tipe_ip=?, local_address=?, remote_address=?, mac_address=?,
        billing_tipe=?, bulan_jatuh_tempo=?, penyesuaian_jatuh_tempo=?, ppn=?, kirim_tagihan=?, buat_tagihan_saat_simpan=?,
        catatan_item=?, auto_isolir=?, maks_hari_isolir=?, isolir_tanggal=?, aksi_isolir=?, acs_id=?, device_id=?, ip_statis=?, catatan=?,
        kode_unik=?, kode_unik_aktif=?, kode_unik_manual=?, nama_hub=?, port_hub=?
      WHERE id=?`).run(
      kode, kolom.pelanggan_id, kolom.paket_id, kolom.area_id, kolom.odp_id, kolom.odc_id, kolom.port_odp,
      kolom.alamat, kolom.koordinat, kolom.tarif, kolom.diskon, kolom.tanggal_aktif, kolom.jatuh_tempo, kolom.status,
      kolom.pppoe_user, kolom.pppoe_pass, kolom.mikrotik_id, kolom.olt_id, kolom.olt_port,
      kolom.serial_number, kolom.profile_router, kolom.profil_label, kolom.mode_user, kolom.tipe_ip,
      kolom.local_address, kolom.remote_address, kolom.mac_address,
      kolom.billing_tipe, kolom.bulan_jatuh_tempo, kolom.penyesuaian_jatuh_tempo, kolom.ppn, kolom.kirim_tagihan,
      kolom.buat_tagihan_saat_simpan, kolom.catatan_item, kolom.auto_isolir, kolom.maks_hari_isolir, kolom.isolir_tanggal,
      kolom.aksi_isolir, kolom.acs_id, kolom.device_id, kolom.ip_statis, kolom.catatan,
      kodeUnikHasil.kode, aktifKodeUnik ? 1 : 0, util.toInt(manualKodeUnik),
      kolom.nama_hub, kolom.port_hub, layananId);
    pesan = `Layanan ${kode} diperbarui.`;

    /* ---------------- sinkron data PELANGGAN dari Edit Layanan (permintaan pemilik)
     * 1. No. layanan diubah → **ID pelanggan (kode pelanggan) ikut berubah**.
     *    Hanya bila kode pelanggan memang berasal dari nomor ini (`pelanggan.kode`
     *    === no. layanan lama); pelanggan dengan banyak layanan memakai nomor
     *    layanan pertamanya, jadi yang lain tidak menimpa.
     * 2. Isian “Nama lengkap / usaha” → nama pelanggan ikut diperbarui. */
    const pelSekarang = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(kolom.pelanggan_id);
    if (pelSekarang) {
      const kodeLama = String((lama && lama.kode) || '').trim();
      const kodePelanggan = String(pelSekarang.kode || '').trim();
      if (kodeLama && kode !== kodeLama) {
        /* Kode pelanggan = No. layanan. Satu sumber aturan: `lib/kode-pelanggan`
           (layanan PERTAMA milik pelanggan yang menentukan kode pelanggan). */
        const syncKode = require('./kode-pelanggan').sinkronPelanggan(pelSekarang.id);
        if (syncKode.berubah) pesan += ` ${syncKode.message}`;
        else if (!syncKode.ok) pesan += ` ${syncKode.message}`;
        else pesan += ` ID pelanggan tetap ${kodePelanggan} (kode pelanggan memakai nomor layanan pertama).`;
      }
      /* Nama pelanggan dari form (field tidak dikirim = pertahankan). */
      if (Object.prototype.hasOwnProperty.call(b, 'pelanggan_nama')) {
        const namaBaru = String(b.pelanggan_nama || '').trim();
        if (namaBaru && namaBaru !== String(pelSekarang.nama || '').trim()) {
          db.prepare('UPDATE pelanggan SET nama = ? WHERE id = ?').run(namaBaru, pelSekarang.id);
          pesan += ` Nama pelanggan diperbarui menjadi ${namaBaru}.`;
        }
      }
    }
  } else {
    const info = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, area_id, odp_id, odc_id, port_odp, alamat, koordinat,
        tarif, diskon, tanggal_aktif, jatuh_tempo, status, pppoe_user, pppoe_pass, mikrotik_id, olt_id, olt_port, serial_number,
        profile_router, profil_label, kode_unik, kode_unik_aktif, kode_unik_manual, mode_user, tipe_ip, local_address, remote_address,
        mac_address, billing_tipe, bulan_jatuh_tempo, penyesuaian_jatuh_tempo, ppn, kirim_tagihan, buat_tagihan_saat_simpan,
        catatan_item, auto_isolir, maks_hari_isolir, isolir_tanggal, aksi_isolir, acs_id, device_id, ip_statis, catatan,
        nama_hub, port_hub)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      kode, kolom.pelanggan_id, kolom.paket_id, kolom.area_id, kolom.odp_id, kolom.odc_id, kolom.port_odp,
      kolom.alamat, kolom.koordinat, kolom.tarif, kolom.diskon, kolom.tanggal_aktif, kolom.jatuh_tempo, kolom.status,
      kolom.pppoe_user, kolom.pppoe_pass, kolom.mikrotik_id, kolom.olt_id, kolom.olt_port, kolom.serial_number,
      kolom.profile_router, kolom.profil_label, kodeUnikHasil.kode, aktifKodeUnik ? 1 : 0, util.toInt(manualKodeUnik),
      kolom.mode_user, kolom.tipe_ip, kolom.local_address, kolom.remote_address, kolom.mac_address,
      kolom.billing_tipe, kolom.bulan_jatuh_tempo, kolom.penyesuaian_jatuh_tempo, kolom.ppn, kolom.kirim_tagihan,
      kolom.buat_tagihan_saat_simpan, kolom.catatan_item, kolom.auto_isolir, kolom.maks_hari_isolir, kolom.isolir_tanggal,
      kolom.aksi_isolir, kolom.acs_id, kolom.device_id, kolom.ip_statis, kolom.catatan,
      kolom.nama_hub, kolom.port_hub);
    layananId = info.lastInsertRowid;
    pesan = `Layanan ${kode} dibuat.`;
  }

  /* -------------------------------------------- sinkron serial ↔ ONT */
  const barisBaru = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
  const serialLama = String((lama && lama.serial_number) || '').trim().toLowerCase();
  const serialBaru = String(kolom.serial_number || '').trim().toLowerCase();
  if (serialLama !== serialBaru) {
    const hasil = lama
      ? ontStok.gantiSerial(barisBaru, kolom.serial_number, aktor.user)
      : ontStok.pasangSerial(barisBaru, kolom.serial_number, aktor.user);
    if (!hasil.ok) {
      // batalkan seluruh penyimpanan supaya stok & data tidak setengah jadi
      if (lama) {
        db.prepare('UPDATE layanan SET serial_number = ?, item_ont_id = ? WHERE id = ?')
          .run(lama.serial_number || '', lama.item_ont_id || null, layananId);
      } else {
        db.prepare('DELETE FROM layanan WHERE id = ?').run(layananId);
      }
      return { ok: false, message: hasil.message };
    }
    const tertaut = db.prepare("SELECT item_id FROM inventaris_serial WHERE layanan_id = ? AND status = 'terpasang'").get(layananId);
    db.prepare('UPDATE layanan SET item_ont_id = ? WHERE id = ?').run(tertaut ? tertaut.item_id : null, layananId);
    if (hasil.message) pesan += ' ' + hasil.message;
  }

  /* --------------------------------------------- status port ODP/ODP */
  for (const id of new Set([kolom.odp_id, lama && lama.odp_id].filter(Boolean))) {
    db.prepare("UPDATE odp SET terpakai = (SELECT COUNT(*) FROM layanan WHERE odp_id = odp.id AND status = 'aktif') WHERE id = ?").run(id);
  }

  /* ---------------------------------------------------- aksi router */
  const device = kolom.mikrotik_id ? db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(kolom.mikrotik_id) : null;
  // Form ringkas tidak mengirim mt_action → hanya auto-sync saat membuat layanan baru.
  const autoSync = !lama && getSetting('layanan.auto_sync', '0') === '1';
  if (device && kolom.pppoe_user && (mtDikirim || autoSync)) {
    try {
      if (mtDikirim && mtAction === 'pilih' && b.pilih_user) {
        const secrets = await mikrotik.pppSecrets(device);
        const ada = secrets.find(x => x.name === userRouter);
        db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ?, profile_router = ? WHERE id = ?')
          .run(ada ? 'ok' : 'gagal', nowISO(),
            ada ? `User ${userRouter} ditautkan (sudah ada di router)` : `User ${userRouter} tidak ditemukan di router`,
            ada ? (ada.profile || profilRouter) : profilRouter, layananId);
        pesan += ada ? ` User ${userRouter} ditautkan ke ${device.nama}.` : ` Catatan: user ${userRouter} tidak ditemukan di router.`;
      } else if (mtDikirim || autoSync) {
        // Mode "Sinkronisasi User": user sudah ada → hanya perbarui profil & status (password tidak ditimpa bila kosong).
        let passwordKirim = passRouter;
        let profilKirim = profilRouter;
        if (!buatBaru) {
          const daftar = await mikrotik.pppSecrets(device).catch(() => []);
          const ada = daftar.find(x => String(x.name).toLowerCase() === userRouter.toLowerCase());
          if (ada) {
            if (!String(b.pppoe_pass || '').trim()) passwordKirim = ada.password || passRouter;
            if (!profilKirim) profilKirim = ada.profile || 'default';
          }
        }
        /* Layanan berstatus isolir → yang dipasang di router adalah profil isolir
           (EXPIRED), bukan profil paket. Profil langganan tetap tersimpan di
           `layanan.profile_router` agar bisa dipulihkan saat tagihan lunas. */
        const isolirLib = require('./isolir');
        const profilKeRouter = isolirLib.statusIsolir(kolom.status) ? isolirLib.profilIsolir() : profilKirim;
        const out = await mikrotik.upsertSecret(device, {
          name: userRouter, password: passwordKirim, profile: profilKeRouter,
          // Isolir memakai profil EXPIRED (secret TETAP aktif); status lain selain
          // aktif (pending/nonaktif/berhenti) tetap dinonaktifkan seperti sebelumnya.
          disabled: !isolirLib.statusIsolir(kolom.status) && kolom.status !== 'aktif'
        });
        db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?')
          .run(out.ok ? 'ok' : 'gagal', nowISO(), String(out.message || '').slice(0, 300), layananId);
        pesan += out.ok
          ? ` ${buatBaru ? 'Pembuatan' : 'Sinkronisasi'} user ${userRouter} di ${device.nama}: ${out.message}`
          : ` Sinkron gagal: ${out.message}`;
      }
    } catch (err) {
      db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?')
        .run('gagal', nowISO(), String(err.message).slice(0, 300), layananId);
      pesan += ` Sinkron gagal: ${err.message}`;
    }
  }

  /* ------------------------------------------------------------ promo
     Form 5 kartu mengirim `promo_id` (kosong = tanpa promo → promo aktif
     dihentikan). Form ringkas TIDAK mengirim field ini, jadi promo yang sudah
     terpasang tidak tersentuh. */
  if (Object.prototype.hasOwnProperty.call(b, 'promo_id')) {
    const promoLib = require('./promo');
    const promoId = util.toInt(b.promo_id);
    if (promoId) {
      const outPromo = promoLib.terapkan({
        promo_id: promoId, layanan_id: layananId,
        mulai: b.promo_mulai || ui.today(), user: aktor && aktor.user
      });
      pesan += outPromo.ok ? ` ${outPromo.message}` : ` Promo tidak diterapkan: ${outPromo.message}`;
    } else {
      const stop = promoLib.hentikanLayanan(layananId, aktor && aktor.user);
      if (stop.ok && !stop.dilewati) pesan += ` ${stop.message}`;
    }
  }

  /* ------------------------------------------------ tagihan pertama */
  if (kolom.buat_tagihan_saat_simpan) {
    const periode = ui.periodeSekarang();
    const hasil = billing.buatTagihan(barisBaru, periode, {});
    if (hasil.ok) {
      pesan += ` Invoice ${hasil.nomor} dibuat (${ui.rp(hasil.total)}).`;
      if (Number(kolom.kirim_tagihan) && pelanggan.telepon) {
        const wa = require('../integrations/wa');
        if (wa.isConfigured()) {
          const tpl = db.prepare("SELECT isi FROM wa_template WHERE kode = 'tagihan_baru'").get();
          const teks = util.template(tpl ? tpl.isi : 'Halo {{nama}}, tagihan {{periode}} sebesar {{total}} jatuh tempo {{jatuh_tempo}}.', {
            nama: pelanggan.nama, periode: ui.periodeLabel(periode), total: ui.rp(hasil.total),
            jatuh_tempo: ui.tgl(hasil.jatuh_tempo), nomor: hasil.nomor, kode_layanan: kode,
            link: `${getSetting('situs.website') || ''}/invoice/${hasil.nomor}`
          });
          const kirim = await wa.send(pelanggan.telepon, teks, {
            tujuan: 'tagihan', kejadian: 'tagihan_baru', areaId: wa.areaPelanggan(pelanggan.id, barisBaru.id)
          });
          pesan += kirim.ok ? ' Tagihan dikirim via WhatsApp.' : ` Tagihan gagal dikirim: ${kirim.message}`;
        }
      }
    } else if (hasil.reason) {
      pesan += ` Tagihan tidak dibuat: ${hasil.reason}.`;
    }
  }

  return { ok: true, layananId, kode, pesan };
}

module.exports = { simpanLayanan, kolomDariBody, tentukanKode, validasiPortOdp };

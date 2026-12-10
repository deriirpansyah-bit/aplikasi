'use strict';

/**
 * Penegakan izin granular per rute.
 *
 * `auth.guard('billing')` hanya memeriksa modul kasar. Tabel di bawah
 * memperinci aksi di dalam modul itu (tambah/hapus/bayar/ekspor/…) sehingga
 * centang di halaman Pengaturan Role benar-benar berpengaruh.
 *
 * Aturan ditulis sebagai daftar [metode, pola-path, izin] dan diperiksa
 * berurutan (yang pertama cocok dipakai). Rute yang tidak punya aturan tetap
 * dijaga `auth.guard()` seperti sebelumnya — jadi lupa menambah aturan hanya
 * membuat pemeriksaan turun ke level modul, bukan membuka akses.
 *
 * `izin` = satu kunci; `salahSatu` = cukup salah satu; `cek` = fungsi(req)
 * untuk kasus yang bergantung query (mis. tab/export).
 */

const auth = require('../auth');
const permission = require('./permission');

const A = (metode, pola, izin) => ({ metode, pola, izin });
const S = (metode, pola, salahSatu) => ({ metode, pola, salahSatu });

const ATURAN = [
  /* ------------------------------------------------- chat AI WhatsApp */
  A('GET', /^\/admin\/chat$/, 'chat.lihat'),
  A('GET', /^\/admin\/chat\/faq$/, 'chat.faq'),
  A('GET', /^\/admin\/chat\/analitik$/, 'chat.analitik'),
  A('GET', /^\/admin\/chat\/pengaturan$/, 'chat.pengaturan'),
  S('POST', /^\/admin\/chat\/\d+\/kirim$/, ['chat.balas']),
  S('POST', /^\/admin\/chat\/\d+\/status$/, ['chat.balas']),
  A('POST', /^\/admin\/chat\/faq(\/\d+\/hapus)?$/, 'chat.faq'),
  A('POST', /^\/admin\/chat\/pengaturan$/, 'chat.pengaturan'),
  A('POST', /^\/admin\/chat\/uji$/, 'chat.pengaturan'),
  A('POST', /^\/admin\/chat\/api\/uji$/, 'chat.pengaturan'),

  /* ---------------------------------------------------------- dashboard */
  A('GET', /^\/admin\/?$/, 'dashboard.lihat'),
  A('GET', /^\/admin\/cepat$/, 'dashboard.lihat'),
  A('GET', /^\/admin\/cari$/, 'dashboard.cari'),
  /* Info sinkronisasi (langkah & waktu terakhir). Tombol POST /admin/sinkronkan
     sengaja tanpa aturan di sini: izinnya mengikuti lingkup dashboard
     (dashboard/tiket/keuangan/jaringan) dan diperiksa di src/routes/sinkron.js. */
  A('GET', /^\/admin\/sinkronkan(\/[a-z-]+)?$/, 'dashboard.lihat'),

  /* ----------------------------------------------------------- customer */
  A('GET', /^\/admin\/pelanggan$/, 'customer.lihat'),
  A('GET', /^\/admin\/pelanggan\/baru$/, 'customer.tambah'),
  A('POST', /^\/admin\/pelanggan$/, 'customer.tambah'),
  A('GET', /^\/admin\/pelanggan\/\d+\/edit$/, 'customer.edit'),
  A('GET', /^\/admin\/pelanggan\/\d+\/hapus$/, 'customer.hapus'),
  A('GET', /^\/admin\/pelanggan\/\d+\/isolir$/, 'customer.lihat'),
  A('POST', /^\/admin\/pelanggan\/\d+\/ganti-modem$/, 'customer.edit'),
  A('POST', /^\/admin\/pelanggan\/\d+\/akun(\/\d+\/(reset|status|lepas))?$/, 'customer.edit'),
  A('POST', /^\/admin\/pelanggan\/\d+$/, 'customer.edit'),
  A('POST', /^\/admin\/pelanggan\/\d+\/hapus$/, 'customer.hapus'),
  A('POST', /^\/admin\/pelanggan\/\d+\/cek-koneksi$/, 'customer.koneksi'),
  A('GET', /^\/admin\/koneksi$/, 'customer.koneksi'),
  A('POST', /^\/admin\/koneksi\/cek-semua$/, 'customer.koneksi'),
  A('GET', /^\/admin\/pendaftar$/, 'customer.pendaftar'),
  A('POST', /^\/admin\/pendaftar\/\d+\/(setujui|tolak)$/, 'customer.pendaftar'),

  /* ------------------------------------------------------------ layanan */
  A('GET', /^\/admin\/layanan$/, 'layanan.lihat'),
  A('GET', /^\/admin\/layanan\/baru$/, 'layanan.tambah'),
  A('GET', /^\/admin\/layanan\/kartu$/, 'layanan.kartu'),
  A('POST', /^\/admin\/layanan$/, 'layanan.tambah'),
  S('POST', /^\/admin\/layanan\/bulk$/, ['layanan.hapus', 'layanan.sinkron', 'layanan.status', 'layanan.kartu', 'layanan.edit']),
  A('POST', /^\/admin\/layanan\/pengaturan$/, 'layanan.pengaturan'),
  A('POST', /^\/admin\/layanan\/kode-unik-semua$/, 'layanan.pengaturan'),
  A('POST', /^\/admin\/layanan\/\d+\/kode-unik$/, 'layanan.edit'),
  A('POST', /^\/admin\/layanan\/\d+\/sinkron$/, 'layanan.sinkron'),
  A('POST', /^\/admin\/layanan\/\d+\/status$/, 'layanan.status'),
  A('POST', /^\/admin\/layanan\/\d+\/wa$/, 'layanan.kirim-wa'),
  A('POST', /^\/admin\/layanan\/\d+\/hapus$/, 'layanan.hapus'),
  A('GET', /^\/admin\/layanan\/\d+\/edit$/, 'layanan.edit'),
  A('POST', /^\/admin\/layanan\/\d+$/, 'layanan.edit'),
  A('GET', /^\/admin\/layanan\/\d+$/, 'layanan.lihat'),
  A('POST', /^\/admin\/pelanggan\/\d+\/layanan$/, 'layanan.tambah'),
  A('GET', /^\/admin\/pemakaian$/, 'layanan.pemakaian'),
  A('POST', /^\/admin\/pemakaian(\/tarik)?$/, 'layanan.pemakaian'),

  /* ------------------------------------------------------------ billing */
  {
    metode: 'GET', pola: /^\/admin\/tagihan$/,
    cek: (req) => {
      if (String(req.query.export || '') === '1') return 'billing.export';
      const tab = String(req.query.tab || '');
      const peta = {
        'bulan-ini': 'billing.bulan-ini',
        tunggakan: 'billing.tunggakan',
        'jatuh-tempo': 'billing.jatuh-tempo',
        riwayat: 'billing.riwayat',
        'riwayat-pg': 'billing.riwayat-pg'
      };
      /* Tab Sinkronisasi menjalankan isolir, jadi role yang sudah punya izin
         Isolir Otomatis (billing.isolir) juga boleh membukanya. */
      if (tab === 'sinkronisasi') return { salahSatu: ['billing.sinkronisasi', 'billing.isolir'] };
      return peta[tab] || 'billing.lihat';
    }
  },
  A('GET', /^\/admin\/tagihan\/baru$/, 'billing.tambah'),
  A('POST', /^\/admin\/tagihan$/, 'billing.tambah'),
  A('GET', /^\/admin\/tagihan\/\d+\/cetak$/, 'billing.cetak'),
  A('POST', /^\/admin\/tagihan\/\d+\/bayar$/, 'billing.bayar'),
  A('POST', /^\/admin\/tagihan\/\d+\/lunas$/, 'billing.bayar'),
  A('POST', /^\/admin\/tagihan\/\d+\/wa$/, 'billing.kirim-wa'),
  A('POST', /^\/admin\/tagihan\/\d+\/batal$/, 'cancel.batal-invoice'),
  A('POST', /^\/admin\/tagihan\/\d+\/hapus$/, 'cancel.hapus-invoice'),
  A('POST', /^\/admin\/pembayaran\/\d+\/hapus$/, 'cancel.pembayaran'),
  A('GET', /^\/admin\/tagihan\/\d+$/, 'billing.detail'),
  A('GET', /^\/admin\/isolir$/, 'billing.isolir'),
  A('GET', /^\/admin\/promo$/, 'billing.promo'),
  A('POST', /^\/admin\/promo/, 'billing.promo'),
  A('GET', /^\/admin\/billing\/isolir$/, 'billing.isolir'),
  A('POST', /^\/admin\/billing\/isolir\/(jalankan|pengaturan)$/, 'billing.isolir'),
  S('POST', /^\/admin\/billing\/sinkronisasi$/, ['billing.sinkronisasi', 'billing.isolir']),
  A('GET', /^\/admin\/billing\/generate$/, 'billing.create'),
  A('POST', /^\/admin\/billing\/generate$/, 'billing.create'),
  A('GET', /^\/admin\/billing\/kalender$/, 'billing.kalender'),
  A('GET', /^\/admin\/billing\/rekonsiliasi$/, 'billing.rekonsiliasi'),
  A('POST', /^\/admin\/billing\/rekonsiliasi\//, 'billing.rekonsiliasi'),
  A('GET', /^\/admin\/billing\/kartu(\/\d+)?$/, 'billing.kartu'),
  A('GET', /^\/admin\/billing\/scan$/, 'billing.kartu'),
  A('GET', /^\/admin\/billing\/massal$/, 'billing.massal'),
  A('POST', /^\/admin\/billing\/massal$/, 'billing.bayar'),
  A('POST', /^\/admin\/billing\/massal-tagihan$/, 'billing.create'),
  A('GET', /^\/admin\/billing\/jadwal$/, 'billing.schedule'),
  A('POST', /^\/admin\/billing\/jadwal\/generate$/, 'billing.schedule-billing'),
  A('POST', /^\/admin\/billing\/jadwal\/generate-jalankan$/, 'billing.create'),
  A('POST', /^\/admin\/billing\/jadwal\/isolir$/, 'billing.isolir'),
  A('POST', /^\/admin\/billing\/jadwal\/pesan(-proses)?$/, 'billing.schedule-pesan'),
  A('POST', /^\/admin\/billing\/jadwal\/pengingat$/, 'billing.schedule-pesan'),
  A('POST', /^\/admin\/billing\/jadwal\/backup$/, 'billing.schedule'),

  /* ----------------------------------------------------------- keuangan */
  A('GET', /^\/admin\/keuangan$/, 'keuangan.lihat'),
  A('POST', /^\/admin\/keuangan$/, 'keuangan.tambah'),
  A('POST', /^\/admin\/keuangan\/\d+\/hapus$/, 'keuangan.hapus'),
  A('GET', /^\/admin\/keuangan\/mutasi$/, 'keuangan.mutasi'),
  A('POST', /^\/admin\/keuangan\/mutasi$/, 'keuangan.mutasi'),
  A('GET', /^\/admin\/keuangan\/laporan$/, 'keuangan.laporan'),

  /* -------------------------------------------------------------- tiket */
  A('GET', /^\/admin\/tiket$/, 'tiket.lihat'),
  A('GET', /^\/admin\/tiket\/baru$/, 'tiket.tambah'),
  A('POST', /^\/admin\/tiket$/, 'tiket.tambah'),
  A('POST', /^\/admin\/tiket\/\d+\/(komentar|status)$/, 'tiket.update'),
  A('POST', /^\/admin\/tiket\/\d+\/wa$/, 'tiket.wa'),
  A('POST', /^\/admin\/tiket\/\d+\/wa-grup-pasang$/, 'tiket.wa'),
  A('POST', /^\/admin\/tiket\/\d+\/hapus$/, 'tiket.hapus'),
  A('GET', /^\/admin\/dispatch$/, 'tiket.dispatch'),
  A('POST', /^\/admin\/dispatch(\/\d+\/status)?$/, 'tiket.dispatch'),
  A('GET', /^\/admin\/tiket\/laporan$/, 'tiket.laporan'),
  A('GET', /^\/admin\/tiket\/pasang-baru$/, 'tiket.pasang-baru'),
  A('POST', /^\/admin\/tiket\/pasang-baru\/kirim$/, 'tiket.wa'),
  A('POST', /^\/admin\/tiket\/pasang-baru\/[^/]+$/, 'tiket.update'),
  A('GET', /^\/admin\/tiket\/\d+$/, 'tiket.lihat'),

  /* ----------------------------------------------------------- jaringan */
  /* Dashboard monitoring pelanggan & topologi (jaringan). */
  A('GET', /^\/admin\/monitoring-topologi(\/pengaturan)?$/, 'network.lihat'),
  A('POST', /^\/admin\/monitoring-topologi(\/pengaturan|\/periksa)?$/, 'network.lihat'),
  A('GET', /^\/admin\/api\/monitoring-topologi$/, 'network.lihat'),
  A('GET', /^\/admin\/monitoring-pelanggan(\/pengaturan)?$/, 'network.lihat'),
  A('GET', /^\/admin\/api\/monitoring-pelanggan$/, 'network.lihat'),
  /* Website publik: tampilan marketplace + konten (CRUD). */
  A('GET', /^\/admin\/situs\/tampilan$/, 'setting.website'),
  A('POST', /^\/admin\/situs\/tampilan(\/reset)?$/, 'setting.website'),
  A('GET', /^\/admin\/situs\/konten$/, 'setting.website'),
  A('POST', /^\/admin\/situs\/konten\/(simpan|seed|\d+\/(hapus|geser))$/, 'setting.website'),
  /* Dashboard isolir pelanggan khusus. */
  A('GET', /^\/admin\/isolir-pelanggan$/, 'billing.isolir'),
  A('POST', /^\/admin\/isolir-pelanggan\/\d+\/(buka|hapus)$/, 'billing.isolir'),
  /* Kirim WhatsApp generik dari dashboard (pelanggan/layanan/berhenti/isolir). */
  A('GET', /^\/admin\/api\/kirim-wa\/(preview|opsi)$/, 'dashboard.lihat'),
  S('POST', /^\/admin\/kirim-wa$/, ['layanan.kirim-wa', 'billing.kirim-wa', 'customer.edit']),
  A('GET', /^\/admin\/mikrotik(\/baru|\/\d+(\/edit|\/diagnosa)?)?$/, 'network.lihat'),
  A('GET', /^\/admin\/olt(\/baru|\/\d+(\/edit)?)?$/, 'network.lihat'),
  A('GET', /^\/admin\/(odc|odp)(\/\d+\/edit|\/\d+)?$/, 'network.lihat'),
  /* Menu Sinkronisasi ODC & ODP: lihat = network.lihat, jalankan = network.odp. */
  A('GET', /^\/admin\/odp\/sinkron$/, 'network.lihat'),
  A('POST', /^\/admin\/odp\/sinkron$/, 'network.odp'),
  A('GET', /^\/admin\/api\/odp\/sinkron$/, 'network.lihat'),
  A('GET', /^\/admin\/area(\/baru|\/\d+(\/edit)?)?$/, 'network.lihat'),
  A('POST', /^\/admin\/mikrotik\/\d+\/(reboot|hapus)$/, 'network.router-hapus'),
  A('POST', /^\/admin\/mikrotik(\/\d+)?$/, 'network.router'),
  A('POST', /^\/admin\/mikrotik-egress$/, 'network.router'),
  A('POST', /^\/admin\/mikrotik\/\d+\/(tes|cache-kosong)$/, 'network.lihat'),
  A('POST', /^\/admin\/olt\/\d+\/hapus$/, 'network.olt-hapus'),
  A('POST', /^\/admin\/olt(\/\d+)?$/, 'network.olt'),
  A('POST', /^\/admin\/olt\/\d+\/tes$/, 'network.lihat'),
  // Jaringan → Fider (jalur feeder OLT → ODC) memakai izin ODC/ODP + lihat jaringan.
  A('GET', /^\/admin\/fider(\/baru|\/\d+(\/edit)?)?$/, 'network.lihat'),
  A('GET', /^\/admin\/api\/fider(-ports)?$/, 'network.lihat'),
  A('POST', /^\/admin\/fider(\/\d+\/hapus)?$/, 'network.odp'),
  A('POST', /^\/admin\/odc(\/\d+\/hapus)?$/, 'network.odp'),
  A('POST', /^\/admin\/odp(\/\d+\/hapus)?$/, 'network.odp'),
  /* Ubah “Port ODC induk” satu ODP dari halaman Detail ODP. */
  A('POST', /^\/admin\/odp\/\d+\/port-odc$/, 'network.odp'),
  /* Menu Port (ODP/ODC/Fider/OLT): lihat = network.lihat, pindah port = network.odp. */
  A('GET', /^\/admin\/port\/\w+\/\d+$/, 'network.lihat'),
  A('GET', /^\/admin\/api\/port\/\w+\/\d+$/, 'network.lihat'),
  A('POST', /^\/admin\/port\/pindah$/, 'network.odp'),
  A('POST', /^\/admin\/area(\/\d+\/hapus)?$/, 'network.area'),
  A('GET', /^\/admin\/area\/\d+\/operator$/, 'network.lihat'),
  A('POST', /^\/admin\/area\/\d+\/operator(\/\d+\/hapus)?$/, 'network.area'),
  A('GET', /^\/admin\/operator(\/baru|\/\d+\/edit)?$/, 'network.lihat'),
  A('POST', /^\/admin\/operator/, 'network.router'),

  /* ------------------------------------------------------- peta/analitik */
  A('GET', /^\/admin\/peta$/, 'map.lihat'),
  A('GET', /^\/admin\/analytics$/, 'analytics.lihat'),

  /* ---------------------------------------------------------- penjualan */
  A('GET', /^\/admin\/penjualan$/, 'penjualan.lihat'),
  A('POST', /^\/admin\/penjualan$/, 'penjualan.tambah'),
  A('POST', /^\/admin\/penjualan\/\d+\/(status|sinkron)$/, 'penjualan.status'),
  A('POST', /^\/admin\/penjualan\/\d+\/hapus$/, 'penjualan.hapus'),
  {
    metode: 'GET', pola: /^\/admin\/penjualan\/fee$/,
    cek: (req) => (String(req.query.export || '') === '1' ? 'penjualan.export' : 'penjualan.fee')
  },
  A('POST', /^\/admin\/penjualan\/fee\/(terapkan|setting|sales)$/, 'penjualan.fee'),
  A('POST', /^\/admin\/penjualan\/fee\/bayar$/, 'penjualan.bayar-fee'),
  A('POST', /^\/admin\/penjualan\/fee\/batal-bayar$/, 'cancel.fee'),
  A('GET', /^\/admin\/penjualan\/(sales|mitra)$/, 'penjualan.sales'),
  A('POST', /^\/admin\/penjualan\/(sales|mitra)(\/\d+\/hapus)?$/, 'penjualan.sales'),

  /* --------------------------------------------------------- inventaris */
  A('GET', /^\/admin\/inventaris$/, 'inventory.lihat'),
  A('GET', /^\/admin\/inventaris\/serial$/, 'inventory.serial'),
  A('POST', /^\/admin\/inventaris\/serial(\/\d+\/(lepas|hapus))?$/, 'inventory.serial'),
  A('GET', /^\/admin\/inventaris\/stok-awal$/, 'inventory.stok'),
  A('POST', /^\/admin\/inventaris\/stok-awal$/, 'inventory.stok'),
  A('GET', /^\/admin\/inventaris\/(mutasi|kartu)$/, 'inventory.stok'),
  A('POST', /^\/admin\/inventaris\/mutasi$/, 'inventory.stok'),
  A('GET', /^\/admin\/inventaris\/pickup$/, 'inventory.pickup'),
  A('POST', /^\/admin\/inventaris\/pickup(\/\d+\/selesai)?$/, 'inventory.pickup'),
  A('GET', /^\/admin\/inventaris\/laporan$/, 'inventory.laporan'),
  A('GET', /^\/admin\/inventaris\/baru$/, 'inventory.tambah'),
  A('GET', /^\/admin\/inventaris\/\d+\/edit$/, 'inventory.tambah'),
  A('POST', /^\/admin\/inventaris\/\d+\/hapus$/, 'inventory.hapus'),
  A('POST', /^\/admin\/inventaris(\/\d+)?$/, 'inventory.tambah'),
  A('GET', /^\/admin\/inventaris\/\d+$/, 'inventory.lihat'),

  /* ---------------------------------------------------------------- SDM */
  A('GET', /^\/admin\/pengguna\/role$/, 'sdm.role'),
  A('POST', /^\/admin\/pengguna\/role(\/hapus)?$/, 'sdm.role'),
  A('POST', /^\/admin\/pengguna\/role\/[a-z0-9_-]+$/, 'sdm.role'),
  A('GET', /^\/admin\/pengguna\/role\/[a-z0-9_-]+$/, 'sdm.role'),
  A('GET', /^\/admin\/pengguna(\/baru)?$/, 'sdm.pengguna'),
  A('GET', /^\/admin\/pengguna\/\d+\/edit$/, 'sdm.pengguna'),
  A('POST', /^\/admin\/pengguna/, 'sdm.pengguna'),

  /* ------------------------------------------------ SDM: absensi & karyawan
   * `sdm.absensi` = hanya AKUN SENDIRI (presensi, shift, riwayat, pengajuan
   * izin), `sdm.absensi-semua` = seluruh karyawan (jadwal, laporan, dashboard,
   * pengaturan, catat manual, setujui izin). Data karyawan lain hanya bisa
   * dibuka dengan sdm.karyawan. Lihat src/routes/absensi.js (karyawanTerlihat). */
  S('GET', /^\/admin\/absensi$/, ['sdm.absensi', 'sdm.absensi-semua']),
  S('GET', /^\/admin\/absensi\/(dashboard|jadwal|laporan|izin|libur)$/, ['sdm.absensi', 'sdm.absensi-semua']),
  A('GET', /^\/admin\/absensi\/pengaturan$/, 'sdm.absensi-semua'),
  S('POST', /^\/admin\/absensi\/api\/absen$/, ['sdm.absensi', 'sdm.absensi-semua']),
  S('POST', /^\/admin\/absensi\/izin$/, ['sdm.absensi', 'sdm.absensi-semua']),
  A('POST', /^\/admin\/absensi\/izin\/\d+\/(status|hapus)$/, 'sdm.absensi-semua'),
  A('POST', /^\/admin\/absensi/, 'sdm.absensi-semua'),

  A('GET', /^\/admin\/karyawan(\/baru)?$/, 'sdm.karyawan'),
  {
    /* Detail karyawan: pemilik akun boleh membuka PROFILNYA SENDIRI walau hanya
       punya izin absensi (data karyawan lain tetap tertutup). */
    metode: 'GET', pola: /^\/admin\/karyawan\/\d+$/,
    cek: (req) => {
      const path = String(req.originalUrl || req.url || '').split('?')[0];
      const id = Number(path.split('/')[3]);
      if (id && Number(req.user && req.user.id) === id) return { salahSatu: ['sdm.karyawan', 'sdm.absensi'] };
      return 'sdm.karyawan';
    }
  },
  A('GET', /^\/admin\/karyawan\/\d+\/edit$/, 'sdm.karyawan'),
  A('POST', /^\/admin\/karyawan/, 'sdm.karyawan'),

  A('GET', /^\/admin\/penggajian$/, 'sdm.penggajian'),
  A('POST', /^\/admin\/penggajian/, 'sdm.penggajian'),
  A('GET', /^\/admin\/(log|perubahan)$/, 'sdm.log'),

  /* ------------------------------------------------------------ setting */
  A('GET', /^\/admin\/integrasi\/whatsapp/, 'setting.wa'),
  A('POST', /^\/admin\/integrasi\/whatsapp/, 'setting.wa'),
  A('GET', /^\/admin\/integrasi\/payment/, 'setting.integrasi'),
  A('POST', /^\/admin\/integrasi\/payment/, 'setting.integrasi'),
  A('GET', /^\/admin\/integrasi/, 'setting.integrasi'),
  A('POST', /^\/admin\/integrasi/, 'setting.integrasi'),
  A('GET', /^\/admin\/situs/, 'setting.website'),
  A('POST', /^\/admin\/situs/, 'setting.website'),
  A('POST', /^\/admin\/unggah-gambar$/, 'setting.gambar'),
  A('GET', /^\/admin\/pengaturan$/, 'setting.billing'),
  A('POST', /^\/admin\/pengaturan/, 'setting.billing'),
  A('POST', /^\/admin\/notifikasi\/push$/, 'setting.notifikasi'),

  /* ------------------------------------------------------------- master */
  A('GET', /^\/admin\/master/, 'master.lihat'),
  A('POST', /^\/admin\/master/, 'master.ubah')
];

function cocok(aturan, metode, path) {
  if (aturan.metode !== metode) return false;
  return aturan.pola.test(path);
}

function izinUntuk(req) {
  const path = String(req.originalUrl || req.url || '').split('?')[0];
  if (!path.startsWith('/admin')) return null;
  const metode = String(req.method || 'GET').toUpperCase();
  for (const aturan of ATURAN) {
    if (!cocok(aturan, metode, path)) continue;
    if (typeof aturan.cek === 'function') {
      const hasil = aturan.cek(req);
      if (!hasil) return null;
      // `cek` boleh mengembalikan kunci izin (string) atau objek syarat ({izin}/{salahSatu}).
      return typeof hasil === 'string' ? { izin: hasil } : hasil;
    }
    if (aturan.salahSatu) return { salahSatu: aturan.salahSatu };
    return aturan.izin ? { izin: aturan.izin } : null;
  }
  return null;
}

function boleh(req, syarat) {
  if (!syarat) return true;
  if (typeof syarat === 'string') return auth.can(req.user, syarat);
  if (syarat.salahSatu) return syarat.salahSatu.some(k => auth.can(req.user, k));
  return auth.can(req.user, syarat.izin);
}

/** Middleware global: dipasang sesudah auth.attach, sebelum router /admin. */
function jaga(req, res, next) {
  if (!req.user) return next(); // guard() tiap router yang mengurus redirect login
  const syarat = izinUntuk(req);
  if (!syarat || boleh(req, syarat)) return next();
  const label = syarat.izin ? permission.labelIzin(syarat.izin) : (syarat.salahSatu || []).map(permission.labelIzin).join(' / ');
  if (String(req.headers.accept || '').includes('application/json') || req.xhr) {
    return res.status(403).json({ ok: false, message: `Izin "${label}" belum diberikan ke role Anda.` });
  }
  return res.status(403).send(require('../ui').page403(res, `Role Anda tidak memiliki izin "${label}". Minta administrator mencentangnya di Pengguna → Pengaturan Role.`));
}

module.exports = { ATURAN, jaga, izinUntuk };

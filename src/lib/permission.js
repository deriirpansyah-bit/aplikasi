'use strict';

/**
 * Katalog izin granular (RBAC).
 *
 * Setiap baris = satu izin yang bisa dicentang di halaman
 * Pengguna → Pengaturan Role (bergaya grup + "Centang / Uncheck Semua").
 *
 * - `modul` menghubungkan izin ke modul kasar yang dipakai `auth.guard()`
 *   di router (dashboard, billing, pelanggan, …). Bila SATU saja izin dalam
 *   modul dicentang, modul itu dianggap boleh dibuka — jadi pemberian izin
 *   lama (per modul) tetap bekerja.
 * - `hint` tampil sebagai tooltip ikon ⓘ seperti aplikasi referensi.
 * - Setiap izin di sini benar-benar dipakai di `src/lib/izin-rute.js`
 *   (pemetaan method + path → izin). Jangan menambah izin yang tidak dipakai.
 */

const GRUP = [
  {
    key: 'DASHBOARD', label: 'Dashboard', modul: 'dashboard', items: [
      { key: 'dashboard.lihat', label: 'Lihat Dashboard', hint: 'Membuka dashboard, langkah cepat, dan notifikasi.' },
      { key: 'dashboard.cari', label: 'Pencarian Global', hint: 'Kotak pencarian di topbar (pelanggan, invoice, tiket, dsb).' }
    ]
  },
  {
    key: 'CUSTOMER', label: 'Customer', modul: 'pelanggan', items: [
      { key: 'customer.lihat', label: 'Lihat Menu Customer', hint: 'Daftar pelanggan dan detail pelanggan.' },
      { key: 'customer.tambah', label: 'Add Customer', hint: 'Form pelanggan baru beserta layanan & perangkatnya.' },
      { key: 'customer.edit', label: 'Edit Customer', hint: 'Mengubah data pelanggan yang sudah ada.' },
      { key: 'customer.hapus', label: 'Hapus Customer', hint: 'Menghapus pelanggan (termasuk secret PPPoE di router).' },
      { key: 'customer.export', label: 'Export Customer', hint: 'Unduh daftar pelanggan dalam bentuk CSV.' },
      { key: 'customer.koneksi', label: 'Cek Koneksi & Live Traffic', hint: 'Cek sesi PPPoE dan trafik langsung dari router.' },
      { key: 'customer.pendaftar', label: 'Pendaftar & Persetujuan', hint: 'Menyetujui atau menolak pendaftaran dari portal publik.' }
    ]
  },
  {
    key: 'LAYANAN', label: 'Layanan', modul: 'layanan', items: [
      { key: 'layanan.lihat', label: 'Lihat Daftar Layanan', hint: 'Halaman Daftar Layanan dan detail layanan.' },
      { key: 'layanan.tambah', label: 'Tambah Layanan', hint: 'Membuat layanan baru untuk pelanggan.' },
      { key: 'layanan.edit', label: 'Edit / Update Layanan', hint: 'Mengubah data layanan, kode unik, dan konfigurasi PPPoE.' },
      { key: 'layanan.hapus', label: 'Hapus Layanan', hint: 'Menghapus layanan dan mengembalikan serial perangkat ke stok.' },
      { key: 'layanan.sinkron', label: 'Sinkron Mikrotik & Update Profile', hint: 'Menulis/memperbarui PPPoE secret dan profile ke router.' },
      { key: 'layanan.status', label: 'Isolir & Aktifkan Layanan', hint: 'Mengubah status layanan aktif/isolir.' },
      { key: 'layanan.kartu', label: 'Cetak Kartu Layanan', hint: 'Kartu layanan berisi QR untuk penagihan.' },
      { key: 'layanan.pengaturan', label: 'Pengaturan Layanan', hint: 'Setelan tampilan layanan dan penomoran kode unik massal.' },
      { key: 'layanan.pemakaian', label: 'Cek Pemakaian', hint: 'Menarik sesi aktif dan pemakaian dari router.' },
      { key: 'layanan.kirim-wa', label: 'Kirim Pesan WhatsApp per Layanan', hint: 'Mengirim pesan WhatsApp dari kolom Aksi pada Daftar Layanan memakai template & tujuan yang dipilih.' }
    ]
  },
  {
    key: 'BILLING', label: 'Billing', modul: 'billing', items: [
      { key: 'billing.lihat', label: 'Lihat Tab Daftar Invoice', hint: 'Daftar seluruh tagihan/invoice.' },
      { key: 'billing.bulan-ini', label: 'Lihat Tab Tagihan Bulan Ini', hint: 'Tab tagihan periode berjalan.' },
      { key: 'billing.tunggakan', label: 'Lihat Tab Tunggakan', hint: 'Tab tagihan yang sudah melewati jatuh tempo.' },
      { key: 'billing.jatuh-tempo', label: 'Lihat Tab Daftar Jatuh Tempo', hint: 'Tab tagihan yang jatuh tempo dalam 7 hari ke depan.' },
      { key: 'billing.riwayat', label: 'Lihat Tab Riwayat Invoice', hint: 'Tab invoice lunas/batal (riwayat).' },
      { key: 'billing.riwayat-pg', label: 'Lihat Tab Riwayat PG', hint: 'Tab pembayaran yang masuk lewat payment gateway.' },
      { key: 'billing.sinkronisasi', label: 'Lihat Tab Sinkronisasi', hint: 'Tab Sinkronisasi: mengeksekusi isolir semua layanan yang lewat tanggal isolir (termasuk eksisting).' },
      { key: 'billing.detail', label: 'Lihat Detail Invoice', hint: 'Membuka satu invoice beserta rincian & riwayat bayar.' },
      { key: 'billing.tambah', label: 'Tambah Invoice', hint: 'Membuat invoice manual untuk satu layanan.' },
      { key: 'billing.create', label: 'Create Invoice', hint: 'Generate tagihan massal per periode.' },
      { key: 'billing.bayar', label: 'Bayar Tagihan', hint: 'Mencatat pembayaran (tunai, transfer, massal).' },
      { key: 'billing.cetak', label: 'Cetak Invoice', hint: 'Halaman cetak invoice beserta QRIS.' },
      { key: 'billing.kirim-wa', label: 'Kirim Invoice via WhatsApp', hint: 'Mengirim invoice ke nomor pelanggan lewat WA gateway.' },
      { key: 'billing.export', label: 'Export Data Invoice', hint: 'Unduh daftar invoice dalam bentuk CSV.' },
      { key: 'billing.kalender', label: 'Kalender Jatuh Tempo', hint: 'Kalender tagihan per tanggal jatuh tempo.' },
      { key: 'billing.kartu', label: 'Kartu & Scan Layanan', hint: 'Mencetak kartu dan memindai kode QR layanan.' },
      { key: 'billing.massal', label: 'Lihat Menu Update Massal', hint: 'Halaman update massal invoice/status layanan.' },
      { key: 'billing.promo', label: 'Promo Harga', hint: 'Membuat program promo & menerapkannya ke layanan pelanggan.' },
      { key: 'billing.isolir', label: 'Isolir Otomatis', hint: 'Simulasi, pengaturan, dan eksekusi isolir otomatis.' },
      { key: 'billing.schedule', label: 'Lihat Menu Schedule (Semua Tab)', hint: 'Halaman Jadwal Billing beserta semua tabnya.' },
      { key: 'billing.schedule-billing', label: 'Lihat Tab Schedule Billing', hint: 'Setelan jadwal generate tagihan.' },
      { key: 'billing.schedule-pesan', label: 'Lihat Schedule Pesan', hint: 'Setelan jadwal kirim pesan & pengingat otomatis.' },
      { key: 'billing.rekonsiliasi', label: 'Lihat Menu Rekonsiliasi Mutasi', hint: 'Mencocokkan mutasi bank dengan invoice.' }
    ]
  },
  {
    key: 'CANCEL', label: 'Cancel', modul: 'billing', items: [
      { key: 'cancel.hapus-invoice', label: 'Hapus Invoice', hint: 'Menghapus invoice secara permanen.' },
      { key: 'cancel.batal-invoice', label: 'Batalkan Invoice', hint: 'Menandai invoice batal (tidak ditagihkan).' },
      { key: 'cancel.pembayaran', label: 'Batalkan Pembayaran', hint: 'Menghapus pembayaran dan mengoreksi kas.' },
      { key: 'cancel.fee', label: 'Batalkan Payroll Final', hint: 'Membatalkan pembayaran fee sales yang sudah dieksekusi.', modul: 'penjualan' }
    ]
  },
  {
    key: 'KEUANGAN', label: 'Keuangan', modul: 'keuangan', items: [
      { key: 'keuangan.lihat', label: 'Lihat Kas & Transaksi', hint: 'Buku kas masuk/keluar.' },
      { key: 'keuangan.tambah', label: 'Catat Kas Masuk / Keluar', hint: 'Menambah transaksi kas manual.' },
      { key: 'keuangan.hapus', label: 'Hapus Transaksi Kas', hint: 'Menghapus transaksi kas manual.' },
      { key: 'keuangan.mutasi', label: 'Mutasi Bank', hint: 'Mengunggah/menarik mutasi rekening bank.' },
      { key: 'keuangan.laporan', label: 'Laporan Keuangan', hint: 'Laporan laba-rugi dan rekap kategori.', modul: 'laporan' }
    ]
  },
  {
    key: 'TICKET', label: 'Ticket', modul: 'tiket', items: [
      { key: 'tiket.lihat', label: 'Lihat Menu Tiket', hint: 'Daftar tiket dan detail tiket gangguan.' },
      { key: 'tiket.tambah', label: 'Tambah Tiket', hint: 'Membuat tiket gangguan atau pemasangan.' },
      { key: 'tiket.update', label: 'Update Tiket & Komentar', hint: 'Mengubah status, menugaskan teknisi, dan menulis komentar.' },
      { key: 'tiket.dispatch', label: 'Dispatch Teknisi', hint: 'Papan dispatch dan perubahan status penugasan.' },
      { key: 'tiket.hapus', label: 'Hapus Tiket', hint: 'Menghapus tiket.' },
      { key: 'tiket.wa', label: 'Kirim WhatsApp Tiket', hint: 'Mengirim info tiket ke pelanggan/teknisi/grup.' },
      { key: 'tiket.pasang-baru', label: 'Monitoring Tiket Pasang Baru', hint: 'Dashboard pemantauan tiket pemasangan.' },
      { key: 'tiket.laporan', label: 'Laporan Gangguan', hint: 'Rekap tiket & SLA.' }
    ]
  },
  {
    key: 'NETWORK', label: 'Network', modul: 'jaringan', items: [
      { key: 'network.lihat', label: 'Lihat Menu Jaringan', hint: 'Daftar & detail router Mikrotik, OLT, ODC/ODP, dan area.' },
      { key: 'network.router', label: 'Tambah / Edit Router', hint: 'Menyimpan perangkat Mikrotik beserta kredensialnya.' },
      { key: 'network.router-hapus', label: 'Hapus & Reboot Router', hint: 'Menghapus perangkat atau me-reboot router.' },
      { key: 'network.olt', label: 'Tambah / Edit OLT', hint: 'Menyimpan perangkat OLT (ZTE/Huawei/dll).' },
      { key: 'network.olt-hapus', label: 'Hapus OLT', hint: 'Menghapus perangkat OLT.' },
      { key: 'network.odp', label: 'ODC & ODP', hint: 'Membuat/mengubah ODC, ODP, dan port-nya.' },
      { key: 'network.area', label: 'Cakupan Area', hint: 'Membuat/mengubah area coverage.' }
    ]
  },
  {
    key: 'MAP', label: 'Map', modul: 'map', items: [
      { key: 'map.lihat', label: 'Lihat Peta Pelanggan', hint: 'Peta sebaran pelanggan, ODP, dan jalur kabel.' }
    ]
  },
  {
    key: 'ANALYTICS', label: 'Analytics', modul: 'analytics', items: [
      { key: 'analytics.lihat', label: 'Lihat Analytics', hint: 'Statistik pertumbuhan pelanggan & pendapatan.' }
    ]
  },
  {
    key: 'PENJUALAN', label: 'Penjualan', modul: 'penjualan', items: [
      { key: 'penjualan.lihat', label: 'Lihat Menu Penjualan', hint: 'Rekap penjualan per sales/mitra.' },
      { key: 'penjualan.tambah', label: 'Tambah Penjualan Manual', hint: 'Mencatat penjualan manual (biaya pemasangan).' },
      { key: 'penjualan.status', label: 'Update Status Penjualan', hint: 'Menandai penjualan dibayar dan sinkron fee.' },
      { key: 'penjualan.hapus', label: 'Hapus Penjualan', hint: 'Menghapus baris penjualan manual.' },
      { key: 'penjualan.fee', label: 'Laporan Fee & Terapkan Fee', hint: 'Laporan fee 6 tab dan penerapan fee ke invoice.' },
      { key: 'penjualan.bayar-fee', label: 'Bayar Fee Sales', hint: 'Eksekusi pembayaran fee (menulis kas keluar).' },
      { key: 'penjualan.sales', label: 'Master Sales & Mitra', hint: 'Data sales, mitra, dan setting fee.' },
      { key: 'penjualan.export', label: 'Export Laporan Fee', hint: 'Unduh laporan fee / riwayat pembayaran fee.' }
    ]
  },
  {
    key: 'INVENTORY', label: 'Inventory', modul: 'inventaris', items: [
      { key: 'inventory.lihat', label: 'Lihat Menu Inventaris', hint: 'Daftar item barang dan detailnya.' },
      { key: 'inventory.tambah', label: 'Tambah / Edit Item Barang', hint: 'Menyimpan item inventaris beserta stok awal.' },
      { key: 'inventory.hapus', label: 'Hapus Item Barang', hint: 'Menghapus item (ditolak bila masih ada serial terpasang).' },
      { key: 'inventory.serial', label: 'Aset Serial Number', hint: 'Menambah, memasang, melepas, dan menghapus serial perangkat.' },
      { key: 'inventory.stok', label: 'Stok Awal & Mutasi Stok', hint: 'Mencatat stok awal dan mutasi keluar/masuk.' },
      { key: 'inventory.pickup', label: 'Follow-up Pickup', hint: 'Menandai penjemputan perangkat selesai.' },
      { key: 'inventory.laporan', label: 'Laporan Stok', hint: 'Laporan nilai & pergerakan stok.' }
    ]
  },
  {
    key: 'SDM', label: 'SDM & Pengguna', modul: 'sdm', items: [
      { key: 'sdm.karyawan', label: 'Data Karyawan', hint: 'Master kepegawaian beserta slip gaji. Tanpa izin ini pengguna hanya bisa membuka profilnya sendiri.' },
      { key: 'sdm.absensi', label: 'Absensi Saya', hint: 'Absen masuk/pulang untuk AKUN SENDIRI, melihat shift & riwayat kehadiran sendiri, serta mengajukan cuti/izin/lembur. Data karyawan lain tidak terlihat.' },
      { key: 'sdm.absensi-semua', label: 'Absensi Semua Karyawan', hint: 'Melihat & mencatat kehadiran SELURUH karyawan, menyusun jadwal kerja, menyetujui cuti/izin, laporan/dashboard, dan pengaturan absensi.' },
      { key: 'sdm.penggajian', label: 'Penggajian', hint: 'Generate dan membayar slip gaji.' },
      { key: 'sdm.pengguna', label: 'Pengguna Aplikasi', hint: 'Akun login, role, dan reset kata sandi.' },
      { key: 'sdm.role', label: 'Role & Hak Akses', hint: 'Halaman Pengaturan Role — termasuk yang sedang Anda buka.' },
      { key: 'sdm.log', label: 'Log Aktivitas & Catatan Perubahan', hint: 'Jejak audit dan riwayat perubahan data.' }
    ]
  },
  {
    key: 'MASTER', label: 'Master', modul: 'master', items: [
      { key: 'master.lihat', label: 'Lihat Master Data', hint: 'Paket, status, media koneksi, bank, metode bayar, dsb.' },
      { key: 'master.ubah', label: 'Tambah / Ubah Master Data', hint: 'Menyimpan dan menghapus baris master data.' }
    ]
  },
  {
    /* Chat AI WhatsApp: modulnya tetap `pengaturan` (satu tempat dengan
       Integrasi → WhatsApp) sehingga auth.guard('pengaturan') yang sudah
       dipakai router Chat AI dan WhatsApp Gateway tetap konsisten. */
    key: 'CHAT', label: 'Chat AI WhatsApp', modul: 'pengaturan', items: [
      { key: 'chat.lihat', label: 'Lihat Inbox Percakapan', hint: 'Melihat daftar chat dan isi percakapan WhatsApp pelanggan.' },
      { key: 'chat.balas', label: 'Balas & Ambil Alih Percakapan', hint: 'Mengirim balasan manual dan mengalihkan percakapan dari AI ke petugas.' },
      { key: 'chat.faq', label: 'Kelola FAQ Otomatis', hint: 'Menambah, mengubah, dan menghapus FAQ yang dipakai mesin balasan.' },
      { key: 'chat.analitik', label: 'Analitik & Optimalisasi', hint: 'Statistik percakapan, niat teratas, dan pertanyaan belum terjawab.' },
      { key: 'chat.pengaturan', label: 'Pengaturan Mesin Chat AI', hint: 'Jam layanan, keyakinan minimum, eskalasi petugas, dan tiket otomatis.' }
    ]
  },
  {
    key: 'SETTING', label: 'Setting', modul: 'pengaturan', items: [
      { key: 'setting.website', label: 'Setting Website & Desain', hint: 'Identitas perusahaan, hero, dan desain portal publik.' },
      { key: 'setting.billing', label: 'Pengaturan Billing & Logo', hint: 'Default penagihan, denda, notifikasi, dan logo dokumen.' },
      { key: 'setting.integrasi', label: 'Integrasi & Payment Gateway', hint: 'Mikrotik egress, payment gateway, QRIS, Telegram, dsb.' },
      { key: 'setting.wa', label: 'WhatsApp Gateway, Template & Routing', hint: 'Akun WA, template pesan, grup, dan routing notifikasi.' },
      { key: 'setting.notifikasi', label: 'Notifikasi & FCM', hint: 'Pusat notifikasi internal dan token push.' },
      { key: 'setting.gambar', label: 'Unggah Gambar', hint: 'Mengunggah gambar/logo ke media storage aplikasi.' }
    ]
  }
];

/** Semua izin sebagai array datar { key, label, hint, modul, grup }. */
const ITEMS = [];
for (const g of GRUP) {
  for (const it of g.items) {
    ITEMS.push({
      key: it.key,
      label: it.label,
      hint: it.hint || '',
      modul: it.modul || g.modul,
      grup: g.key
    });
  }
}

const MAP = Object.fromEntries(ITEMS.map(it => [it.key, it]));
const SEMUA_KEY = ITEMS.map(it => it.key);

/**
 * **Empat aksi dasar** yang bisa dicentang per menu di Pengaturan Role:
 * `lihat` · `tambah` · `edit` · `hapus`.
 *
 * Matriks ini adalah **pintasan** di atas izin rinci yang sudah ada: mencentang
 * “Tambah” pada sebuah menu berarti memberi SEMUA izin rinci bertipe tambah milik
 * menu itu (mis. `customer.tambah`, `layanan.tambah`). Izin rinci tetap bisa
 * dicentang satu per satu di kartu grup di bawahnya — keduanya saling sinkron di
 * browser (lihat `public/js/role-perm.js`).
 */
const AKSI = [
  { key: 'lihat', label: 'Lihat', hint: 'Membuka & membaca data pada menu ini.' },
  { key: 'tambah', label: 'Tambah', hint: 'Membuat data baru pada menu ini.' },
  { key: 'edit', label: 'Edit', hint: 'Mengubah data / menjalankan aksi lanjutan (bayar, sinkron, setujui, atur).' },
  { key: 'hapus', label: 'Hapus', hint: 'Menghapus atau membatalkan data pada menu ini.' }
];

/**
 * Pemetaan SETIAP izin rinci ke satu aksi dasar (lihat/tambah/edit/hapus).
 * Setiap kunci di `ITEMS` muncul tepat satu kali di sini — ada uji yang
 * memeriksanya supaya tidak ada izin yang “lupa” dikelompokkan.
 * Menu tanpa aksi tertentu dibiarkan array kosong (mis. Billing tanpa Hapus
 * karena penghapusan invoice memakai grup CANCEL).
 */
const AKSI_MENU = {
  dashboard: { lihat: ['dashboard.lihat', 'dashboard.cari'], tambah: [], edit: [], hapus: [] },
  pelanggan: {
    lihat: ['customer.lihat', 'customer.export', 'customer.koneksi'],
    tambah: ['customer.tambah'],
    edit: ['customer.edit', 'customer.pendaftar'],
    hapus: ['customer.hapus']
  },
  layanan: {
    lihat: ['layanan.lihat', 'layanan.kartu', 'layanan.pemakaian'],
    tambah: ['layanan.tambah'],
    edit: ['layanan.edit', 'layanan.sinkron', 'layanan.status', 'layanan.pengaturan', 'layanan.kirim-wa'],
    hapus: ['layanan.hapus']
  },
  billing: {
    lihat: ['billing.lihat', 'billing.bulan-ini', 'billing.tunggakan', 'billing.jatuh-tempo', 'billing.riwayat',
      'billing.riwayat-pg', 'billing.sinkronisasi', 'billing.detail', 'billing.cetak', 'billing.export',
      'billing.kalender', 'billing.kartu', 'billing.rekonsiliasi'],
    tambah: ['billing.tambah', 'billing.create'],
    edit: ['billing.bayar', 'billing.kirim-wa', 'billing.massal', 'billing.promo', 'billing.isolir',
      'billing.schedule', 'billing.schedule-billing', 'billing.schedule-pesan'],
    hapus: []
  },
  cancel: { lihat: [], tambah: [], edit: [], hapus: ['cancel.hapus-invoice', 'cancel.batal-invoice', 'cancel.pembayaran', 'cancel.fee'] },
  keuangan: {
    lihat: ['keuangan.lihat', 'keuangan.laporan'],
    tambah: ['keuangan.tambah'],
    edit: ['keuangan.mutasi'],
    hapus: ['keuangan.hapus']
  },
  tiket: {
    lihat: ['tiket.lihat', 'tiket.pasang-baru', 'tiket.laporan'],
    tambah: ['tiket.tambah'],
    edit: ['tiket.update', 'tiket.dispatch', 'tiket.wa'],
    hapus: ['tiket.hapus']
  },
  jaringan: {
    lihat: ['network.lihat'],
    tambah: [],
    edit: ['network.router', 'network.olt', 'network.odp', 'network.area'],
    hapus: ['network.router-hapus', 'network.olt-hapus']
  },
  map: { lihat: ['map.lihat'], tambah: [], edit: [], hapus: [] },
  analytics: { lihat: ['analytics.lihat'], tambah: [], edit: [], hapus: [] },
  penjualan: {
    lihat: ['penjualan.lihat', 'penjualan.export'],
    tambah: ['penjualan.tambah'],
    edit: ['penjualan.status', 'penjualan.fee', 'penjualan.bayar-fee', 'penjualan.sales'],
    hapus: ['penjualan.hapus']
  },
  inventaris: {
    lihat: ['inventory.lihat', 'inventory.laporan'],
    tambah: ['inventory.tambah'],
    edit: ['inventory.serial', 'inventory.stok', 'inventory.pickup'],
    hapus: ['inventory.hapus']
  },
  sdm: {
    lihat: ['sdm.absensi', 'sdm.log'],
    tambah: [],
    edit: ['sdm.karyawan', 'sdm.absensi-semua', 'sdm.penggajian', 'sdm.pengguna', 'sdm.role'],
    hapus: []
  },
  master: { lihat: ['master.lihat'], tambah: [], edit: ['master.ubah'], hapus: [] },
  pengaturan: {
    lihat: [],
    tambah: [],
    edit: ['chat.lihat', 'chat.balas', 'chat.faq', 'chat.analitik', 'chat.pengaturan',
      'setting.website', 'setting.billing', 'setting.integrasi', 'setting.wa', 'setting.notifikasi', 'setting.gambar'],
    hapus: []
  }
};

/** Label menu untuk matriks aksi dasar (urutan mengikuti sidebar). */
const MENU_AKSI = [
  ['dashboard', 'Dashboard'], ['pelanggan', 'Customer'], ['layanan', 'Layanan'], ['billing', 'Billing'],
  ['cancel', 'Cancel (Hapus/Batal)'], ['keuangan', 'Keuangan'], ['tiket', 'Ticket'], ['jaringan', 'Network'],
  ['map', 'Map'], ['analytics', 'Analytics'], ['penjualan', 'Penjualan'], ['inventaris', 'Inventaris'],
  ['sdm', 'SDM & Pengguna'], ['master', 'Master Data'], ['pengaturan', 'Pengaturan & Chat AI']
];

/** Izin milik satu (menu, aksi). */
function aksiIzin(menu, aksi) {
  const m = AKSI_MENU[String(menu || '')];
  return m && m[String(aksi || '')] ? [...m[String(aksi)]] : [];
}

/** Aksi dasar dari sebuah kunci izin ('' bila tidak dikenal). */
function aksiDari(key) {
  for (const menu of Object.keys(AKSI_MENU)) {
    for (const a of AKSI) {
      if ((AKSI_MENU[menu][a.key] || []).includes(String(key))) return a.key;
    }
  }
  return '';
}

/** Ringkasan jumlah izin per menu per aksi (dipakai label “x izin”). */
function ringkasAksi() {
  return MENU_AKSI.map(([menu, label]) => ({
    menu, label,
    aksi: AKSI.map(a => ({ key: a.key, label: a.label, total: aksiIzin(menu, a.key).length }))
  }));
}

/** Modul kasar yang dipakai auth.guard() di router. */
const MODUL = [...new Set(ITEMS.map(it => it.modul))];

/** Izin milik satu modul (dipakai untuk pemberian izin lama per modul). */
function izinModul(modul) {
  return ITEMS.filter(it => it.modul === modul).map(it => it.key);
}

/** Modul dari sebuah izin; null bila kunci tidak dikenal. */
function modulDari(key) {
  if (!key) return null;
  if (key.includes('.')) return MAP[key] ? MAP[key].modul : null;
  return MODUL.includes(key) ? key : null;
}

function labelIzin(key) {
  return MAP[key] ? MAP[key].label : key;
}

/** Total izin di satu grup + jumlah yang dipilih (untuk badge di halaman daftar role). */
function ringkasGrup(dipilih) {
  const set = new Set(dipilih || []);
  return GRUP.map(g => ({
    key: g.key,
    label: g.label,
    total: g.items.length,
    dipilih: g.items.filter(it => set.has(it.key)).length
  }));
}

module.exports = {
  GRUP, ITEMS, MAP, SEMUA_KEY, MODUL,
  AKSI, AKSI_MENU, MENU_AKSI, aksiIzin, aksiDari, ringkasAksi,
  izinModul, modulDari, labelIzin, ringkasGrup
};

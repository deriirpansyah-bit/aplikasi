'use strict';

/**
 * **Impor & ekspor Excel pelanggan baru (massal)**.
 *
 * Alur yang diminta pemilik aplikasi:
 *   1. buka menu **Pelanggan Baru** → tombol **Download Template Excel** →
 *      workbook berisi kolom persis seperti form Pelanggan Baru + sheet
 *      referensi (Area, Paket, Sales, Mitra, ODP, Router, …) supaya admin tahu
 *      nilai apa yang boleh diisi;
 *   2. admin mengisi baris per baris di Excel;
 *   3. unggah kembali → **setiap baris disimpan lewat `buatPelangganBaru()`**
 *      (fungsi yang sama dengan form web), jadi nomor layanan, kode unik per
 *      paket, sinkron serial ONT, tiket pasang baru, promo, dan aksi router
 *      berjalan identik;
 *   4. hasil per baris dilaporkan jujur: **berhasil** (dengan No. layanan &
 *      tautan) atau **gagal** beserta alasannya — baris yang gagal tidak
 *      menghentikan baris berikutnya.
 *
 * Kolom berbasis pilihan (Area, Paket, ODP, Router, …) menerima **nama/kode**
 * ATAU **id numerik**, karena admin biasanya menulis nama, bukan id.
 */

const ExcelJS = require('exceljs');
const { db } = require('../db');
const util = require('./util');
const ui = require('../ui');

const MAX_BARIS = 500;

/** Nilai pilihan yang diterima sebuah opsi (id atau nama) → id. */
function cocokId(daftar, nilai, ambil = ['nama']) {
  const teks = String(nilai == null ? '' : nilai).trim();
  if (!teks) return null;
  const angka = /^\d+$/.test(teks) ? Number(teks) : null;
  if (angka) {
    const byId = daftar.find(x => Number(x.id) === angka);
    if (byId) return byId.id;
  }
  const kecil = teks.toLowerCase();
  for (const x of daftar) {
    for (const k of ambil) {
      const v = String(x[k] == null ? '' : x[k]).trim().toLowerCase();
      if (v && v === kecil) return x.id;
    }
  }
  return null;
}

/**
 * Daftar kolom template — **nama field mengikuti `name` pada form Pelanggan Baru**
 * sehingga impor cukup menyalin nilainya apa adanya.
 *
 * `jenis`: teks | angka | tanggal | pilihan | checkbox | rahasia
 * `ref`  : fungsi pengambil daftar pilihan dari DB (untuk validasi & sheet referensi)
 */
function kolom() {
  const o = require('./form-pelanggan').opsiMaster();
  return [
    // ---- Data pelanggan
    { field: 'nama', label: 'Nama lengkap / usaha', wajib: true, lebar: 28, contoh: 'Budi Santoso' },
    { field: 'nomor_identitas', label: 'Nomor identitas', lebar: 18, contoh: '3204xxxxxxxxxxxx' },
    {
      field: 'jenis_identitas_id', label: 'Jenis identitas', jenis: 'pilihan', lebar: 18,
      daftar: o.identitas, contoh: o.identitas[0] ? o.identitas[0].nama : 'KTP'
    },
    { field: 'telepon', label: 'Telepon / WhatsApp', lebar: 18, contoh: '081234567890' },
    { field: 'email', label: 'Email', lebar: 24, contoh: 'budi@contoh.id' },
    {
      field: 'jenis_pelanggan_id', label: 'Jenis pelanggan', jenis: 'pilihan', lebar: 18,
      daftar: o.jenis, contoh: o.jenis[0] ? o.jenis[0].nama : 'Rumah'
    },
    {
      field: 'status_id', label: 'Status pelanggan', jenis: 'pilihan', lebar: 18,
      daftar: o.status, contoh: o.status[0] ? o.status[0].nama : 'Aktif'
    },
    { field: 'sales_id', label: 'Sales', jenis: 'pilihan', lebar: 18, daftar: o.sales, contoh: '' },
    { field: 'mitra_id', label: 'Mitra / reseller', jenis: 'pilihan', lebar: 18, daftar: o.mitra, contoh: '' },
    {
      field: 'media_koneksi_id', label: 'Media koneksi', jenis: 'pilihan', lebar: 18,
      daftar: o.media, contoh: o.media[0] ? o.media[0].nama : 'Fiber'
    },
    { field: 'nama_hub', label: 'Nama hub (bila media LAN)', lebar: 20, contoh: '' },
    { field: 'port_hub', label: 'Port hub (bila media LAN)', lebar: 16, contoh: '' },
    {
      field: 'area_id', label: 'Area layanan', jenis: 'pilihan', lebar: 20, daftar: o.area,
      ambil: ['nama', 'kode_area'], contoh: o.area[0] ? o.area[0].nama : 'Cikoneng'
    },
    { field: 'tanggal_daftar', label: 'Tanggal daftar', jenis: 'tanggal', lebar: 14, contoh: ui.today() },
    { field: 'tanggal_lahir', label: 'Tanggal lahir', jenis: 'tanggal', lebar: 14, contoh: '' },
    { field: 'biaya_awal', label: 'Biaya awal (Rp)', jenis: 'angka', lebar: 16, contoh: 350000 },
    { field: 'biaya_awal_ket', label: 'Keterangan biaya awal', lebar: 26, contoh: 'biaya pasang + kabel 50 m' },
    { field: 'aktif', label: 'Aktif (1/0)', jenis: 'checkbox', lebar: 12, contoh: 1 },
    { field: 'catatan', label: 'Catatan pelanggan', lebar: 24, contoh: '' },
    { field: 'alamat', label: 'Alamat layanan', lebar: 32, contoh: 'Jl. Raya Cikoneng No. 1' },
    { field: 'latitude', label: 'Latitude', lebar: 14, contoh: '-6.9924050' },
    { field: 'longitude', label: 'Longitude', lebar: 14, contoh: '107.6781120' },

    // ---- Akun pelanggan (opsional)
    { field: 'akun_username', label: 'Username akun portal', lebar: 18, contoh: 'kosong = No. layanan' },
    { field: 'akun_password', label: 'Password akun portal', lebar: 18, jenis: 'rahasia', contoh: 'minimal 6 karakter' },

    // ---- Layanan & billing
    {
      field: 'paket_id', label: 'Paket', jenis: 'pilihan', lebar: 26, daftar: o.paket,
      contoh: o.paket[0] ? o.paket[0].nama : 'Home 10 Mbps',
      catatan: 'Kosongkan bila pelanggan belum dibuatkan layanan.'
    },
    { field: 'kode', label: 'No. layanan', lebar: 16, contoh: 'otomatis dari kode area' },
    { field: 'tarif', label: 'Harga paket (Rp)', jenis: 'angka', lebar: 16, contoh: 'kosong = harga paket' },
    { field: 'diskon', label: 'Diskon (Rp)', jenis: 'angka', lebar: 14, contoh: 0 },
    { field: 'tanggal_aktif', label: 'Tanggal aktif', jenis: 'tanggal', lebar: 14, contoh: ui.today() },
    { field: 'jatuh_tempo', label: 'Jatuh tempo (tgl 1-31)', jenis: 'angka', lebar: 18, contoh: ui.jatuhTempoDefault() },
    {
      field: 'billing_tipe', label: 'Tipe pembayaran', jenis: 'pilihan', lebar: 16,
      daftar: [{ id: 'pascabayar', nama: 'Pascabayar' }, { id: 'prabayar', nama: 'Prabayar' }], contoh: 'Pascabayar'
    },
    {
      field: 'bulan_jatuh_tempo', label: 'Bulan jatuh tempo', jenis: 'pilihan', lebar: 22,
      daftar: [{ id: 'sesuai-periode', nama: 'Sesuai periode' }, { id: 'bulan-berikutnya', nama: 'Bulan berikutnya' }],
      contoh: 'Sesuai periode'
    },
    {
      field: 'penyesuaian_jatuh_tempo', label: 'Penyesuaian jatuh tempo', jenis: 'pilihan', lebar: 24,
      daftar: [{ id: 'tetap', nama: 'Tetap' }, { id: 'menyesuaikan', nama: 'Menyesuaikan tanggal bayar' }],
      contoh: 'Tetap'
    },
    { field: 'ppn', label: 'PPN (1=ya, 0=tidak)', jenis: 'checkbox', lebar: 14, contoh: 0 },
    { field: 'kode_unik_aktif', label: 'Kode unik aktif (1/0)', jenis: 'checkbox', lebar: 14, contoh: 1 },
    { field: 'kode_unik_manual', label: 'Nomor kode unik (0=otomatis)', jenis: 'angka', lebar: 20, contoh: 0 },
    { field: 'kirim_tagihan', label: 'Kirim tagihan (1=ya, 0=tidak)', jenis: 'checkbox', lebar: 18, contoh: 0 },
    {
      field: 'buat_tagihan_saat_simpan', label: 'Buat tagihan saat simpan (1/0)', jenis: 'checkbox', lebar: 20, contoh: 0
    },
    { field: 'catatan_item', label: 'Catatan item layanan', lebar: 22, contoh: '' },
    { field: 'promo_id', label: 'Promo', jenis: 'pilihan', lebar: 20, daftar: require('./promo').daftar().map(p => ({ id: p.id, nama: p.nama })), contoh: '' },
    { field: 'promo_mulai', label: 'Mulai promo', jenis: 'tanggal', lebar: 14, contoh: '' },

    // ---- Isolir
    { field: 'auto_isolir', label: 'Auto isolir (1=ya, 0=tidak)', jenis: 'checkbox', lebar: 16, contoh: 1 },
    {
      field: 'isolir_tanggal', label: 'Tanggal isolir (1-31)', jenis: 'angka', lebar: 18, contoh: 0,
      catatan: '0 = pakai Maks. Hari Isolir.'
    },
    { field: 'maks_hari_isolir', label: 'Maks. hari isolir', jenis: 'angka', lebar: 16, contoh: 0 },
    {
      field: 'aksi_isolir', label: 'Aksi isolir', jenis: 'pilihan', lebar: 22,
      daftar: [{ id: 'change-profile', nama: 'Change Profile (EXPIRED)' },
        { id: 'disable-pppoe', nama: 'Nonaktifkan PPPoE' }, { id: 'putus-sesi', nama: 'Putus sesi' }],
      contoh: 'Change Profile (EXPIRED)'
    },

    // ---- Konfigurasi Mikrotik
    {
      field: 'mt_action', label: 'Aksi Mikrotik (baru/pilih/sinkron)', jenis: 'pilihan', lebar: 22,
      daftar: [{ id: 'baru', nama: 'Buat user baru' }, { id: 'pilih', nama: 'Pilih user (tautkan)' },
        { id: 'sinkron', nama: 'Sinkronisasi user' }],
      contoh: 'buat user baru', catatan: 'Kosongkan = tidak ada aksi ke router.'
    },
    {
      field: 'mikrotik_id', label: 'Router', jenis: 'pilihan', lebar: 20, daftar: o.mikrotik,
      ambil: ['nama', 'host'], contoh: ''
    },
    { field: 'pppoe_user', label: 'User Mikrotik', lebar: 18, contoh: 'kosong = No. layanan' },
    { field: 'pppoe_pass', label: 'Kata sandi Mikrotik', lebar: 18, jenis: 'rahasia', contoh: 'kosong = 8 angka acak' },
    {
      field: 'mode_user', label: 'Mode user', jenis: 'pilihan', lebar: 14,
      daftar: [{ id: 'pppoe', nama: 'PPPoE' }, { id: 'hotspot', nama: 'Hotspot' }], contoh: 'PPPoE'
    },
    {
      field: 'tipe_ip', label: 'Tipe IP', jenis: 'pilihan', lebar: 14,
      daftar: [{ id: 'dhcp', nama: 'DHCP' }, { id: 'static', nama: 'Static' }], contoh: 'DHCP'
    },
    { field: 'profile_router', label: 'Profil Mikrotik', lebar: 18, contoh: 'default' },
    { field: 'profil_label', label: 'Label profil', lebar: 18, contoh: 'default' },
    { field: 'local_address', label: 'Local address', lebar: 16, contoh: '' },
    { field: 'remote_address', label: 'Remote address', lebar: 16, contoh: '' },
    { field: 'mac_address', label: 'MAC address', lebar: 20, contoh: 'AA:BB:CC:DD:EE:FF' },
    { field: 'ip_statis', label: 'IP statis', lebar: 16, contoh: '' },
    { field: 'pilih_user', label: 'User router (mode pilih)', lebar: 20, contoh: '' },
    { field: 'pilih_pass', label: 'Sandi user router (mode pilih)', lebar: 20, jenis: 'rahasia', contoh: '' },
    { field: 'sinkron_user', label: 'User disinkronkan', lebar: 20, contoh: '' },
    { field: 'sinkron_profile', label: 'Profil tujuan sinkron', lebar: 20, contoh: '' },
    { field: 'sinkron_pass', label: 'Sandi baru sinkron', lebar: 18, jenis: 'rahasia', contoh: '' },

    // ---- FTTH / perangkat
    { field: 'serial_number', label: 'Serial number (ONT)', lebar: 22, contoh: 'dari stok aset' },
    { field: 'olt_id', label: 'OLT', jenis: 'pilihan', lebar: 20, daftar: o.olt, contoh: '' },
    { field: 'olt_port', label: 'OLT port', lebar: 14, contoh: '1/1/1:5' },
    { field: 'odc_id', label: 'ODC', jenis: 'pilihan', lebar: 16, daftar: o.odc, ambil: ['kode', 'nama'], contoh: '' },
    { field: 'odp_id', label: 'ODP', jenis: 'pilihan', lebar: 16, daftar: o.odp, ambil: ['kode', 'nama'], contoh: '' },
    { field: 'port_odp', label: 'Port ODP', jenis: 'angka', lebar: 12, contoh: '' },
    { field: 'device_id', label: 'Device ID (ACS)', lebar: 20, contoh: '' },
    { field: 'acs_id', label: 'ACS', jenis: 'pilihan', lebar: 16, daftar: o.acs, contoh: '' }
  ];
}

/** Boolean dari nilai Excel ("1", "ya", "true", centang). */
function benar(nilai, bawaan = null) {
  if (nilai === true) return true;
  if (nilai === false) return false;
  const t = String(nilai == null ? '' : nilai).trim().toLowerCase();
  if (!t) return bawaan;
  return ['1', 'ya', 'y', 'true', 'yes', 'aktif', 'v', '✓'].includes(t);
}

/** Nilai sel → teks yang bersih (tanggal ISO, angka tanpa pemisah ribuan). */
function selTeks(nilai) {
  if (nilai == null) return '';
  if (nilai instanceof Date) return nilai.toISOString().slice(0, 10);
  if (typeof nilai === 'object') {
    if (nilai.text != null) return String(nilai.text).trim();
    if (nilai.result != null) return String(nilai.result).trim();
    if (Array.isArray(nilai.richText)) return nilai.richText.map(x => x.text).join('').trim();
    if (nilai.hyperlink) return String(nilai.hyperlink).trim();
    return '';
  }
  return String(nilai).trim();
}

/* --------------------------------------------------------------- template */

/**
 * Buat workbook template impor.
 * @param {{contoh?:boolean}} opsi `contoh` = sertakan 1 baris contoh terisi.
 * @returns {Promise<Buffer>}
 */
async function template({ contoh = true } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'BillingNet';
  wb.created = new Date();

  const daftarKolom = kolom();
  const ws = wb.addWorksheet('Pelanggan', { views: [{ state: 'frozen', ySplit: 2 }] });

  /* Baris 1 = label, baris 2 = nama field (dipakai impor) + catatan wajib. */
  ws.addRow(daftarKolom.map(k => k.label + (k.wajib ? ' *' : '')));
  ws.addRow(daftarKolom.map(k => k.field));
  const barisLabel = ws.getRow(1);
  barisLabel.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  barisLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0EA5E9' } };
  barisLabel.height = 26;
  const barisField = ws.getRow(2);
  barisField.font = { size: 9, italic: true, color: { argb: 'FF64748B' } };
  barisField.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };

  daftarKolom.forEach((k, i) => {
    const c = ws.getColumn(i + 1);
    c.width = k.lebar || 18;
    c.numFmt = '@'; // semua teks: nomor HP/No. layanan tidak berubah format
    if (k.jenis === 'angka') c.numFmt = '#,##0';
    if (k.jenis === 'tanggal') c.numFmt = 'yyyy-mm-dd';
  });
  ws.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: daftarKolom.length } };

  if (contoh) {
    /* Baris contoh memakai nilai referensi pertama yang benar-benar ada. */
    const nilai = {};
    for (const k of daftarKolom) {
      if (k.jenis === 'pilihan' && Array.isArray(k.daftar) && k.daftar.length) {
        nilai[k.field] = k.daftar[0].nama || k.daftar[0].kode || k.daftar[0].id;
      } else nilai[k.field] = k.contoh == null ? '' : k.contoh;
    }
    nilai.nama = 'Contoh Pelanggan (baris ini boleh dihapus)';
    const r = ws.addRow(daftarKolom.map(k => nilai[k.field]));
    r.font = { color: { argb: 'FF94A3B8' } };
    r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFBEB' } };
  }

  /* ------------------------------- sheet referensi nilai pilihan */
  const ref = wb.addWorksheet('Referensi');
  ref.columns = [
    { header: 'Kolom', key: 'kolom', width: 26 },
    { header: 'Boleh diisi (nama atau id)', key: 'nilai', width: 60 },
    { header: 'Catatan', key: 'catatan', width: 46 }
  ];
  ref.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ref.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0EA5E9' } };
  for (const k of daftarKolom) {
    if (k.jenis === 'pilihan' && Array.isArray(k.daftar)) {
      const nilai = k.daftar.map(x => x.nama || x.kode || x.id).filter(Boolean).join(' | ') || '(belum ada data)';
      ref.addRow({ kolom: k.field, nilai, catatan: k.catatan || 'Boleh diisi nama atau id.' });
    } else if (k.catatan) {
      ref.addRow({ kolom: k.field, nilai: '(teks bebas)', catatan: k.catatan });
    }
  }

  /* ------------------------------------------- sheet petunjuk pengisian */
  const info = wb.addWorksheet('Petunjuk');
  info.columns = [{ width: 110 }];
  const baris = [
    'PETUNJUK IMPOR PELANGGAN BARU (EXCEL)',
    '',
    '1. Isi data pada sheet “Pelanggan”. JANGAN mengubah baris ke-2 (nama field) dan jangan mengubah urutan kolom.',
    '2. Satu baris = satu pelanggan baru (plus satu layanan bila kolom Paket diisi).',
    '3. Kolom bertanda * wajib diisi (Nama). Kolom yang dikosongkan memakai nilai bawaan form.',
    '4. Kolom pilihan (Area, Paket, ODP, Router, …) boleh diisi NAMA atau ID angka — lihat sheet “Referensi”.',
    '5. Tanggal ditulis YYYY-MM-DD (mis. 2026-03-15).',
    '6. Kolom Aktif / PPN / Auto Isolir / Kode unik: 1 = ya, 0 = tidak.',
    '7. No. Layanan dikosongkan = dibuat otomatis mengikuti kode area. Nomor kode unik 0 = melanjutkan otomatis per paket.',
    '8. Hapus baris contoh sebelum mengunggah bila tidak dipakai.',
    '9. Baris yang gagal TIDAK menghentikan baris lain; hasil per baris ditampilkan setelah unggah.',
    '10. Maksimal ' + MAX_BARIS + ' baris per unggahan.'
  ];
  for (const t of baris) {
    const r = info.addRow([t]);
    if (t.startsWith('PETUNJUK')) r.font = { bold: true, size: 13 };
  }

  return wb.xlsx.writeBuffer();
}

/* ------------------------------------------------------------------ impor */

/**
 * Baca workbook lalu simpan setiap baris lewat `buatPelangganBaru()`.
 *
 * @param {Buffer} buffer isi file .xlsx
 * @param {{aktor?:string, batas?:number}} opsi
 * @returns {Promise<{ok:boolean, ringkas:object, hasil:Array}>}
 */
async function impor(buffer, opts = {}) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch (err) {
    return {
      ok: false, ringkas: { total: 0, sukses: 0, gagal: 0 },
      hasil: [], pesan: 'File tidak bisa dibaca sebagai Excel (.xlsx). Simpan ulang sebagai .xlsx lalu unggah lagi.'
    };
  }
  const ws = wb.getWorksheet('Pelanggan') || wb.worksheets[0];
  if (!ws) {
    return { ok: false, ringkas: { total: 0, sukses: 0, gagal: 0 }, hasil: [], pesan: 'Sheet “Pelanggan” tidak ditemukan.' };
  }

  /* Baris 2 = nama field. Bila admin menempel data tanpa baris field, kita
     tetap bisa memakai urutan kolom template (label baris 1). */
  const daftarKolom = kolom();
  const peta = {}; // nomor kolom → field
  const barisField = ws.getRow(2);
  barisField.eachCell({ includeEmpty: false }, (cell, col) => {
    const teks = selTeks(cell.value).toLowerCase();
    const ketemu = daftarKolom.find(k => k.field.toLowerCase() === teks);
    if (ketemu) peta[col] = ketemu;
    else if (/^[a-z0-9_]+$/.test(teks)) peta[col] = { field: teks, jenis: 'teks' };
  });
  if (!Object.keys(peta).length) {
    daftarKolom.forEach((k, i) => { peta[i + 1] = k; });
  }

  /* Tolak file yang bukan template pelanggan (kolom “nama” wajib ada). */
  const cekKolom = [];
  ws.getRow(2).eachCell({ includeEmpty: false }, c => cekKolom.push(selTeks(c.value).toLowerCase()));
  ws.getRow(1).eachCell({ includeEmpty: false }, c => cekKolom.push(selTeks(c.value).toLowerCase()));
  if (!cekKolom.some(x => x === 'nama' || x.includes('nama lengkap'))) {
    return {
      ok: false, ringkas: { total: 0, sukses: 0, gagal: 0 }, hasil: [],
      pesan: 'File ini bukan template impor pelanggan: kolom “nama” tidak ditemukan. '
        + 'Unduh template dari halaman ini lalu isi kolomnya.'
    };
  }

  const hasil = [];
  const batas = Math.min(MAX_BARIS, Math.max(1, Number(opts.batas) || MAX_BARIS));
  const jalurImpor = require('../routes/pelanggan');

  for (let r = 3; r <= ws.rowCount; r++) {
    if (hasil.length >= batas) break;
    const row = ws.getRow(r);
    const nilai = {};
    for (const [col, k] of Object.entries(peta)) {
      nilai[k.field] = selTeks(row.getCell(Number(col)).value);
    }
    const nama = String(nilai.nama || '').trim();
    if (!nama) continue; // baris kosong
    if (/^contoh pelanggan/i.test(nama)) { // baris contoh template
      hasil.push({ baris: r, nama, ok: false, dilewati: true, pesan: 'Baris contoh template dilewati.' });
      continue;
    }

    /* Body untuk `buatPelangganBaru()` — konversi tipe & pilihan → id. */
    const b = { ...nilai };
    let salah = '';
    for (const k of daftarKolom) {
      const v = nilai[k.field];
      if (k.jenis === 'pilihan' && v) {
        const id = cocokId(k.daftar || [], v, k.ambil || ['nama']);
        if (id == null) {
          salah = `Nilai “${v}” pada kolom ${k.label} tidak dikenal. Lihat sheet “Referensi”.`;
          break;
        }
        b[k.field] = id;
      } else if (k.jenis === 'checkbox') {
        b[k.field] = benar(v, null) == null ? '' : (benar(v) ? '1' : '0');
      } else if (k.jenis === 'angka') {
        b[k.field] = v === '' ? '' : String(util.toInt(v));
      }
    }
    if (salah) { hasil.push({ baris: r, nama, ok: false, pesan: salah }); continue; }

    b.nama = nama;
    /* Kolom yang tidak dikirim jangan sampai mengubah perilaku form: `aktif`
       kosong = aktif (bawaan form), dan aksi Mikrotik kosong = tanpa aksi. */
    if (b.aktif === '') b.aktif = '1';
    if (String(b.mt_action || '') === '') {
      b.mt_action = '';
    } else if (b.mt_action !== 'baru' && b.mt_action !== 'pilih' && b.mt_action !== 'sinkron') {
      b.mt_action = '';
    }
    if (b.auto_isolir === '') b.auto_isolir = '1';
    /* Koordinat: gabungkan latitude+longitude bila kolom koordinat belum diisi. */
    if (b.latitude && b.longitude) b.koordinat = `${b.latitude},${b.longitude}`;

    try {
      const out = await jalurImpor.buatPelangganBaru(b, { aktor: opts.aktor || 'Impor Excel' });
      if (out.ok) {
        hasil.push({
          baris: r, nama, ok: true, pelangganId: out.pelangganId, layananId: out.layananId,
          kode: out.kode, pesan: out.pesan
        });
      } else {
        hasil.push({ baris: r, nama, ok: false, pesan: out.pesan });
      }
    } catch (err) {
      hasil.push({ baris: r, nama, ok: false, pesan: 'Galat: ' + err.message });
    }
  }

  const sukses = hasil.filter(h => h.ok).length;
  const gagal = hasil.filter(h => !h.ok && !h.dilewati).length;
  const dilewati = hasil.filter(h => h.dilewati).length;
  const ringkas = { total: hasil.length, sukses, gagal, dilewati };
  return {
    ok: sukses > 0,
    ringkas, hasil,
    pesan: `${sukses} pelanggan dibuat` + (gagal ? `, ${gagal} baris gagal` : '')
      + (dilewati ? `, ${dilewati} dilewati` : '') + '.'
  };
}

module.exports = { kolom, template, impor, cocokId, selTeks, benar, MAX_BARIS };

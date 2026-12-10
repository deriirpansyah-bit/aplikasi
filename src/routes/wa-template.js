'use strict';

/**
 * Halaman Template Pesan WhatsApp (mengikuti tata letak aplikasi referensi):
 *   • kolom kiri  : daftar template (pilih = centang) + Simpan Semua / Reset Bawaan
 *   • kolom tengah: editor template + Preview Template
 *   • kolom kanan : daftar Variabel (klik = sisipkan) + Contoh Link Pelanggan
 * Ditambah blok "Pengingat sebelum jatuh tempo" (Otomatis Kirim per kejadian)
 * dan "ID grup default akun".
 *
 * Semua tombol di sini menyimpan setelan yang benar-benar dipakai
 * `src/lib/notif.js` saat kejadian berlangsung — tidak ada sakelar hiasan.
 */

const express = require('express');
const { db, getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const notif = require('../lib/notif');

const r = express.Router();

/** Daftar kejadian otomatis (label mengikuti gambar referensi). */
/** Template bawaan tiap kejadian (nilai default `wa.tpl.<kejadian>`). */
/* Template “Update Tiket Internal / Group Teknisi” (tiket_grup) dan “Tiket Pasang
   Baru ke Grup” (tiket_pasang_grup) sudah DIHAPUS. Pesan grup dialihkan ke
   template grup yang tersisa (keputusan pemilik aplikasi):
     • grup gangguan   → `lapor_gangguan_grup` (“Laporan Gangguan dari Web”)
     • grup pasang baru → `pendaftar_baru_grup` (“Pendaftaran Pasang Baru”) */
const TPL_BAWAAN = {
  tagihan_baru: 'tagihan_baru',
  pelanggan_baru: 'psb_pelanggan',
  layanan_baru: 'psb_pelanggan',
  pembayaran_gateway: 'pembayaran_diterima',
  pembayaran_diterima: 'pembayaran_diterima',
  jatuh_tempo: 'jatuh_tempo',
  pengingat: 'pengingat',
  pendaftar_baru_grup: 'psb_web',
  lapor_gangguan_grup: 'gangguan_web',
  berhenti_langganan_grup: 'berhenti_langganan_grup',
  pengumuman: 'pengumuman',
  monitoring_server_grup: 'grup_monitoring_server',
  isolir: 'isolir',
  tanya_isolir_2bulan: 'tanya_isolir_2bulan',
  ulang_tahun: 'ulang_tahun',
  tiket_teknisi: 'gangguan_teknisi',
  tiket_pelanggan: 'gangguan_pelanggan',
  tiket_gangguan_grup: 'gangguan_grup',
  tiket_pasang_grup: 'psb_grup',
  pelanggan_baru_grup: 'psb_grup',
  tiket_grup: 'gangguan_grup',
  tiket_pemasangan: 'tiket_pasang',
  tiket_update: 'tiket_update',
  tiket_update_pelanggan: 'tiket_update',
  tiket_selesai: 'gangguan_selesai_pelanggan',
  tiket_selesai_grup: 'gangguan_selesai_grup',
  tiket_pemasangan_selesai: 'psb_selesai_grup',
  tiket_pemasangan_selesai_pelanggan: 'psb_selesai_pelanggan',
  gangguan_otomatis_grup: 'gangguan_otomatis_grup',
  gangguan_otomatis_teknisi: 'gangguan_otomatis_teknisi'
};

/**
 * Pilihan tujuan grup WhatsApp.
 *
 * Sumber kebenaran: tabel `wa_tujuan` (bisa ditambah/diubah/dihapus admin).
 * Objek di bawah hanya cadangan bila tabel belum terisi.
 */
const TUJUAN_BAWAAN = {
  semua: 'Semua',
  tagihan: 'Tagihan',
  gangguan: 'Gangguan',
  'pasang-baru': 'Pasang Baru',
  berhenti: 'Berhenti Langganan',
  'monitoring-server': 'Monitoring Server',
  pengumuman: 'Pengumuman'
};

/** @returns {Object<string,string>} kode → nama tujuan (hanya yang aktif). */
function tujuanAktif() {
  try {
    const rows = db.prepare('SELECT kode, nama FROM wa_tujuan WHERE aktif = 1 ORDER BY urutan, kode').all();
    if (rows.length) {
      const out = {};
      for (const r of rows) out[r.kode] = r.nama;
      return out;
    }
    /* Tabel kosong karena admin MENGOSONGKAN data WhatsApp (lib/wa-data.js) →
       jangan kembalikan tujuan bawaan, halaman harus benar-benar kosong. */
    if (require('../lib/wa-data').dikosongkan()) return {};
  } catch (e) { /* tabel belum ada (skema lama) → pakai bawaan */ }
  return { ...TUJUAN_BAWAAN };
}

/** Semua tujuan (termasuk nonaktif) untuk halaman pengaturan. */
function tujuanSemua() {
  try {
    const rows = db.prepare('SELECT * FROM wa_tujuan ORDER BY urutan, kode').all();
    if (rows.length) return rows;
    /* Sama seperti `tujuanAktif()`: data sengaja dikosongkan → tetap kosong. */
    if (require('../lib/wa-data').dikosongkan()) return [];
  } catch (e) { /* diabaikan */ }
  return Object.entries(TUJUAN_BAWAAN).map(([kode, nama], i) => ({
    kode, nama, keterangan: '', urutan: i + 1, aktif: 1, bawaan: 1
  }));
}

/** Validasi kode tujuan: huruf kecil, angka, dan tanda hubung. */
function kodeTujuanValid(kode) {
  return /^[a-z0-9][a-z0-9-]{1,31}$/.test(String(kode || ''));
}

// Alias lama tetap ada supaya pemanggil lain tidak rusak.
const TUJUAN_GRUP = TUJUAN_BAWAAN;

/** Tujuan grup bawaan per kejadian (dipakai bila belum diatur admin). */
const TUJUAN_KEJADIAN = {
  tagihan_baru: 'tagihan',
  pengingat: 'tagihan',
  jatuh_tempo: 'tagihan',
  isolir: 'tagihan',
  pembayaran_gateway: 'tagihan',
  pembayaran_diterima: 'tagihan',
  pelanggan_baru_grup: 'pasang-baru',
  pendaftar_baru_grup: 'pasang-baru',
  tiket_pasang_grup: 'pasang-baru',
  tiket_pemasangan_selesai: 'pasang-baru',
  tiket_gangguan_grup: 'gangguan',
  gangguan_otomatis_grup: 'gangguan',
  lapor_gangguan_grup: 'gangguan',
  tiket_grup: 'gangguan',
  tiket_selesai_grup: 'gangguan',
  berhenti_langganan_grup: 'berhenti',
  pengumuman: 'pengumuman',
  monitoring_server_grup: 'monitoring-server'
};

const OTOMATIS = [
  ['tagihan_baru', 'Buat Tagihan'],
  ['pelanggan_baru', 'Pelanggan Baru'],
  ['pelanggan_baru_grup', 'Pelanggan Baru (Grup Pasang Baru)'],
  ['layanan_baru', 'Layanan Baru Aktif'],
  ['pembayaran_gateway', 'Pembayaran Gateway'],
  ['pembayaran_diterima', 'Pembayaran Diterima'],
  ['jatuh_tempo', 'Jatuh Tempo'],
  ['pengingat', 'Pengingat'],
  ['pendaftar_baru_grup', 'Pendaftaran Pasang Baru (Grup)'],
  ['lapor_gangguan_grup', 'Laporan Gangguan dari Web (Grup)'],
  ['berhenti_langganan_grup', 'Berhenti Langganan (Grup Berhenti Langganan)'],
  ['pengumuman', 'Pengumuman / Broadcast'],
  ['monitoring_server_grup', 'Monitoring Server (Router Tidak Terhubung)'],
  ['isolir', 'Isolir'],
  ['tanya_isolir_2bulan', 'Tanya Isolir 2 Bulan (menunggak > 2 bulan)'],
  ['ulang_tahun', 'Ulang Tahun'],
  ['tiket_teknisi', 'Tiket Dibuat (Teknisi)'],
  ['tiket_pelanggan', 'Tiket Dibuat (Pelanggan)'],
  ['tiket_gangguan_grup', 'Tiket Gangguan Baru (Grup)'],
  ['tiket_pasang_grup', 'Tiket Pasang Baru (Grup)'],
  ['tiket_grup', 'Update Tiket (Grup)'],
  ['tiket_pemasangan', 'Tiket Pasang Baru'],
  ['tiket_update', 'Tiket Update'],
  ['tiket_update_pelanggan', 'Tiket Update (Pelanggan)'],
  ['tiket_selesai', 'Tiket Selesai'],
  ['tiket_selesai_grup', 'Tiket Selesai Gangguan (Grup)'],
  ['tiket_pemasangan_selesai', 'Tiket Pasang Baru Selesai (Grup)'],
  ['gangguan_otomatis_grup', 'Gangguan Otomatis Terdeteksi (Grup Gangguan)'],
  ['gangguan_otomatis_teknisi', 'Gangguan Otomatis Terdeteksi (Teknisi)']
];

/**
 * Daftar kejadian **Otomatis Kirim** untuk halaman Template Pesan.
 *
 * Sumber: tabel **`wa_otomatis`** (Master Data → Otomatis Kirim) sehingga
 * aturan yang ditambah/diubah/dihapus admin langsung tampil di sini.
 *
 * Catatan: dulu ada cadangan konstanta `OTOMATIS` (31 kejadian bawaan) ketika
 * tabel kosong. Cadangan itu DIHAPUS karena permintaan pemilik aplikasi: setelah
 * data dikosongkan, halaman harus benar-benar kosong (bukan menampilkan daftar
 * kejadian yang sebenarnya tidak punya aturan/template). Setelah itu admin
 * menambah aturan sendiri lewat form di halaman ini / Master Data.
 */
function daftarOtomatis() {
  try {
    return require('../lib/wa-otomatis').daftar().map(r => [r.kode, r.nama || r.kode]);
  } catch (e) { return []; }
}

/** Variabel yang bisa dipakai pada template (nama seperti pada gambar). */
/**
 * Daftar variabel untuk halaman Template Pesan — kini dibaca dari **tabel
 * `wa_variabel`** (Master Data → Variabel Pesan WhatsApp) sehingga admin bisa
 * menambah / mengubah / menghapus variabel. Variabel bawaan tetap dari kode
 * (`WA_VARIABEL_BAWAAN` di `db.js`) dan di-seed otomatis.
 */
function daftarVariabel(opsi = {}) {
  const rows = require('../lib/wa-variabel').daftar(opsi);
  return rows.map(v => [v.kode, v.label || v.kode]);
}

/* Catatan: JANGAN menyimpan hasil `daftarVariabel()` di konstanta modul — daftar
   harus dibaca ulang tiap request supaya variabel yang baru ditambahkan lewat
   Master Data langsung muncul tanpa restart. */

/** Data contoh untuk pratinjau. */
function contoh() {
  /* Contoh variabel ODP memakai pemformat yang SAMA dengan pengiriman nyata
     (`notif.bentukOdp`) supaya pratinjau tidak menampilkan format karangan. */
  const odp = notif.bentukOdp({
    pilihan: {
      odp: { kode: 'PSB-01', nama: 'ODP PSB Cikoneng', koordinat: '-6.9175,107.6191' },
      jarak: 1240, jarak_teks: '1,24 km', jarak_lurus: 940, jarak_lurus_teks: '940 m',
      durasi_teks: '4 mnt', sisa: 5, kapasitas: 8, port_teks: '5 port tersedia', sumber: 'osrm'
    },
    alasan: 'ODP PSB-01 paling dekat menurut jalur jalan (1,24 km, ±4 mnt) dan masih punya 5 port.'
  }, '-6.9210,107.6238');
  return notif.variabel({
    pelanggan: {
      nama: 'Rayyad Riffatan Rahman', kode: '760002', telepon: '081200000000', email: 'pelanggan@contoh.id',
      alamat: 'Jl. Contoh No. 1', biaya_awal: 350000, biaya_awal_ket: 'biaya pasang + kabel 50 m'
    },
    layanan: { kode: 'lyn00001', alamat: 'Jl. Contoh No. 1', koordinat: '-6.9210,107.6238', maks_hari_isolir: 0 },
    tagihan: { nomor: 'INV/2026/0124', periode: '2026-11', total: 165000, dibayar: 0, jatuh_tempo: '2026-11-01', created_at: '2026-10-25T00:00:00.000Z' },
    periodeLabel: 'November 2026',
    tiket: {
      nomor: 'TKT/2026/0012', judul: 'Internet lambat', deskripsi: 'Kecepatan turun sejak pagi',
      status: 'ditugaskan', created_at: '2026-11-01T02:00:00.000Z', sla_jam: 24,
      password: 'TK7A21', kendala: 'Butuh kabel tambahan dari ODP'
    },
    teknisi: { id: 1, nama: 'Teja Pratama', telepon: '0812' },
    extra: {
      createdby: 'admin', action: 'Teknisi berangkat ke lokasi', payment_method: 'Transfer Bank', password: 'abc12345',
      username: 'lyn00001', otp: '483920', metodebayar: 'Transfer',
      tunggakan: 495000, jumlahbulan: 3, periode_tertunggak: 'September 2026, Oktober 2026, November 2026',
      paket: 'Paket Home 20 Mbps', area: 'Cikoneng', maps: 'https://www.google.com/maps?q=-6.9210,107.6238',
      ...odp
    }
  });
}

function contohLink(res) {
  const base = String(getSetting('situs.website', '') || '').replace(/\/+$/, '') || `${res.locals.base || ''}`;
  return {
    semua: `${base}/`,
    tagihan: `${base}/cek`,
    invoice: `${base}/invoice/INV-2026-0124`
  };
}

function otomatisAktif(key) {
  /* Sumber kebenaran tabel `wa_otomatis` (sama dengan `notif.aktif()`), karena
     setelah data dikosongkan setting lama tidak boleh dianggap aktif. */
  try { return require('../lib/wa-otomatis').aktif(key); } catch (e) { /* pakai setting */ }
  return getSetting(`wa.otomatis.${key}`, '0') === '1';
}

/**
 * Baris `<option>` untuk pilihan tujuan grup. Aman ketika belum ada tujuan sama
 * sekali (setelah data dikosongkan) → tampil satu opsi penjelas, bukan select
 * kosong yang membingungkan.
 */
function opsiTujuanHtml(nilaiSekarang) {
  const daftar = Object.entries(tujuanAktif());
  if (!daftar.length) return '<option value="">— belum ada tujuan —</option>';
  return daftar.map(([k, v]) => `<option value="${ui.esc(k)}"${String(nilaiSekarang == null ? '' : nilaiSekarang) === k ? ' selected' : ''}>${ui.esc(v)}</option>`).join('');
}

/* -------------------------------------------------------------- halaman */

function halamanTemplate(res, opts = {}) {
  const base = res.locals.base;
  const tpl = db.prepare('SELECT * FROM wa_template ORDER BY id').all();
  const aktifKode = String(opts.kode || '').trim();
  const dipilih = tpl.find(t => t.kode === aktifKode) || tpl[0] || null;
  const vars = contoh();
  const preview = dipilih ? notif.render(dipilih.isi, vars) : '';
  const link = contohLink(res);
  const grup = db.prepare('SELECT * FROM wa_grup ORDER BY id').all();
  const tujuan = tujuanSemua();
  const terisi = grup.filter(g => String(g.id_grup || '').trim());
  const pesanHari = parseInt(getSetting('wa.pengingat_hari', '3'), 10) || 3;
  const waData = require('../lib/wa-data');
  const ringkas = waData.hitung();
  const dikosongkan = waData.dikosongkan();
  const aturan = daftarOtomatis();
  /* Paket 30 fitur kirim otomatis (lib/wa-paket.js) — status tiap permintaan. */
  const paketLib = require('../lib/wa-paket');
  const paket = paketLib.ringkas();
  const petaAturan = new Map();
  for (const r of require('../lib/wa-otomatis').daftar()) petaAturan.set(String(r.kode), r);
  const petaTpl = new Map(tpl.map(t => [String(t.kode), t]));
  /* Setelan sumber otomatis (tiket gangguan otomatis & corporate). */
  const sumber = require('../lib/tiket-otomatis').setelan();
  const teknisi = db.prepare("SELECT id, nama, telepon FROM users WHERE aktif = 1 AND role IN ('teknisi','noc','manajer','admin') ORDER BY nama").all();

  const body = `
  ${opts.error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.error)}</span></div>` : ''}
  <div class="row between" style="margin-bottom:12px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp">← Kembali ke WhatsApp Gateway</a>
    <span class="small muted">${tpl.length} template · ${terisi.length}/${grup.length} ID grup terisi</span>
  </div>

  <section class="card" id="data-wa" style="margin-bottom:16px"><header class="card-head">
    <div><h2>${ui.icon('database', 16)} Data Template Pesan WhatsApp</h2>
      <p>Tiga kelompok data di halaman ini: template pesan, aturan Otomatis Kirim, dan tujuan grup.</p></div>
    <span class="badge" style="--b-bg:${dikosongkan ? 'var(--amber-soft,#fef3c7)' : 'var(--accent-soft)'};--b-ink:${dikosongkan ? '#92400e' : '#0369a1'}">
      ${dikosongkan ? 'data dikosongkan' : 'data aktif'}</span></header>
    <div class="card-body">
      <div class="grid-3" style="gap:12px">
        ${ui.statCard('Template pesan', ui.num(ringkas.template), { icon: 'chat', color: '#6366f1', foot: 'isi pesan WhatsApp' })}
        ${ui.statCard('Otomatis Kirim', ui.num(ringkas.otomatis), { icon: 'send', color: '#0ea5e9', foot: 'aturan pesan otomatis' })}
        ${ui.statCard('Tujuan grup', ui.num(ringkas.tujuan), { icon: 'tag', color: '#10b981', foot: `${ringkas.grup} slot ID grup` })}
      </div>

      ${dikosongkan ? `<div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
        <span><strong>Data WhatsApp sedang kosong.</strong> Semua template pesan, aturan Otomatis Kirim, dan tujuan grup sudah
          dihapus sesuai permintaan — jadi <strong>tidak ada pesan otomatis yang terkirim</strong> sampai Anda membuat
          template &amp; aturan baru di bawah. ID grup WhatsApp tetap tersimpan. Data bawaan bisa diisi kembali kapan saja.</span></div>`
    : `<p class="small muted" style="margin:12px 0 0">Menghapus di sini akan mengosongkan <strong>semua template pesan</strong>,
        <strong>semua aturan Otomatis Kirim</strong>, dan <strong>semua tujuan grup</strong>. ID grup WhatsApp, katalog
        variabel, dan akun WhatsApp tidak dihapus. Setelah dikosongkan, halaman ini tetap ada (kosong) dan siap diisi
        template/aturan/tujuan baru.</p>`}

      <div class="grid-2" style="gap:12px;margin-top:12px">
        <form method="post" action="${base}/admin/integrasi/whatsapp/template/kosongkan" id="form-kosongkan-wa">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          ${ui.fldRaw('Ketik <span class="mono">HAPUS</span> untuk mengosongkan semua data WhatsApp',
    `<input class="input mono" name="konfirmasi" id="f-konfirmasi-kosong" placeholder="HAPUS" autocomplete="off" required>`,
    `Menghapus ${ringkas.template} template, ${ringkas.otomatis} aturan Otomatis Kirim, dan ${ringkas.tujuan} tujuan grup. Tindakan ini tidak bisa dibatalkan (data bawaan bisa dipulihkan).`)}
          <button class="btn btn-danger" type="submit" id="btn-kosongkan-wa"
            data-confirm="Kosongkan SEMUA data Template Pesan, Otomatis Kirim, dan Pengaturan Tujuan?">
            ${ui.icon('trash', 16)} Kosongkan semua data</button>
        </form>
        <form method="post" action="${base}/admin/integrasi/whatsapp/template/pulihkan" id="form-pulihkan-wa">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <p class="small muted" style="margin:6px 0 8px">Pulihkan <strong>template, tujuan, &amp; aturan Otomatis Kirim bawaan</strong>
            (hanya yang belum ada — data buatan Anda tidak ditimpa).</p>
          <button class="btn btn-ghost" type="submit"
            data-confirm="Isi kembali data WhatsApp bawaan (template, tujuan, aturan Otomatis Kirim)?">
            ${ui.icon('refresh', 16)} Pulihkan data bawaan</button>
        </form>
      </div>
    </div>
  </section>

  <section class="card" id="fitur-30" style="margin-bottom:16px"><header class="card-head">
    <div><h2>${ui.icon('send', 16)} 30 Fitur Kirim Pesan WhatsApp Otomatis</h2>
      <p>Setiap baris = satu permintaan; pengaturan (aktif, template, tujuan) &amp; pratinjau ada di halaman ini.</p></div>
    <span class="badge" style="--b-bg:${paket.aturan_aktif ? 'var(--accent-soft)' : 'var(--amber-soft,#fef3c7)'};--b-ink:${paket.aturan_aktif ? '#0369a1' : '#92400e'}">
      ${paket.aturan_aktif}/${paket.aturan} aturan aktif</span></header>
    <div class="card-body">
      ${dikosongkan ? `<div class="alert info" style="margin:0 0 12px">${ui.icon('info', 17)}
        <span>Data WhatsApp sedang kosong. Klik <strong>“Pasang paket 30 fitur”</strong> untuk mengisi template,
          tujuan grup, dan aturan Otomatis Kirim bawaan — lalu sesuaikan isi pesannya di bawah.</span></div>` : ''}
      <div class="row between" style="gap:8px;flex-wrap:wrap;margin-bottom:10px">
        <span class="small muted">Paket: <span class="mono">${ui.esc(paket.versi || 'belum dipasang')}</span> ·
          ${ringkas.template} template · ${ringkas.otomatis} aturan · ${ringkas.tujuan} tujuan</span>
        <form method="post" action="${base}/admin/integrasi/whatsapp/template/pasang-paket">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <button class="btn ${paket.terpasang ? 'btn-ghost' : 'btn-primary'} btn-sm" type="submit"
            data-confirm="${paket.terpasang ? 'Pasang ulang paket? Hanya data yang belum ada yang ditambahkan — perubahan Anda tidak ditimpa.' : 'Pasang paket 30 fitur (template + tujuan + aturan Otomatis Kirim) sekarang?'}">
            ${ui.icon('refresh', 15)} ${paket.terpasang ? 'Pasang ulang paket 30 fitur' : 'Pasang paket 30 fitur'}</button>
        </form>
      </div>
      <div class="table-wrap"><table class="table" id="tabel-fitur">
        <thead><tr><th style="width:48px">#</th><th>Fitur kirim otomatis</th><th style="width:150px">Sasaran</th>
          <th style="width:200px">Aturan Otomatis Kirim</th><th style="width:210px">Template</th><th style="width:96px">Aksi</th></tr></thead>
        <tbody>${paketLib.FITUR.map(([no, nama, sasaran, kodeAturan, kodeTpl]) => {
    const r = kodeAturan ? petaAturan.get(kodeAturan) : null;
    const t2 = kodeTpl ? petaTpl.get(kodeTpl) : null;
    return `<tr data-fitur="${no}">
          <td class="mono">${no}</td>
          <td><strong>${ui.esc(nama)}</strong>${no === 22 ? '<span class="sub">satu aturan dengan #1 — tambah manual &amp; generate, tidak dobel</span>' : ''}${
  no === 30 ? '<span class="sub">atur &amp; pratinjau di kartu di bawah</span>' : ''}</td>
          <td><span class="small">${ui.esc(sasaran)}</span></td>
          <td>${no === 30 ? '<span class="badge" style="--b-bg:var(--slate-soft,#e2e8f0);--b-ink:#475569">pengaturan</span>'
    : (r ? (Number(r.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'amber'))
      : ui.badge('belum ada', 'red'))}<span class="sub mono">${ui.esc(kodeAturan)}</span></td>
          <td>${no === 30 ? '<span class="small muted">lihat pratinjau di editor template</span>'
    : (t2 ? `<a href="${base}/admin/integrasi/whatsapp/template?tpl=${encodeURIComponent(kodeTpl)}#editor">${ui.esc(t2.nama)}</a>`
      : ui.badge('template hilang', 'red'))}</td>
          <td>${kodeTpl && t2 ? `<a class="btn btn-xs btn-ghost" href="${base}/admin/integrasi/whatsapp/template?tpl=${encodeURIComponent(kodeTpl)}#editor">Pratinjau</a>`
    : '<span class="small muted">—</span>'}</td>
        </tr>`;
  }).join('')}</tbody></table></div>
      <p class="small muted" style="margin:10px 0 0">Aturan yang <strong>nonaktif</strong> tidak mengirim pesan. Pesan hanya terkirim
        bila akun WhatsApp aktif &amp; ID grup terisi (untuk pesan grup). Kegagalan kirim selalu dicatat di
        <a href="${base}/admin/integrasi/log">Log Integrasi</a> — tidak ada status “terkirim” palsu.</p>
    </div>
  </section>

  <div class="grid-2" style="margin-bottom:16px;align-items:start">
    <section class="card" id="sumber-otomatis"><header class="card-head">
      <div><h2>${ui.icon('zap', 16)} Pengaturan Sumber Otomatis</h2>
        <p>Dipakai fitur #9, #21, #23, #24, #29 (deteksi router & corporate)</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/integrasi/whatsapp/template/sumber-otomatis">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid cols-2">
            ${ui.fld('Tiket gangguan otomatis', ui.select('to_aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], sumber.aktif ? '1' : '0'),
    'Membuat tiket sendiri saat layanan aktif tidak terhubung ke router (dicek tiap beberapa menit).')}
            ${ui.fld('Ambang offline (menit)', ui.input('to_ambang', sumber.ambangMenit, { type: 'number', min: 0, max: 720 }),
    'Lama layanan harus offline sebelum tiket dibuat.')}
            ${ui.fld('Interval pemeriksaan (menit)', ui.input('to_interval', sumber.intervalMenit, { type: 'number', min: 1, max: 720 }))}
            ${ui.fld('Maks. layanan per putaran', ui.input('to_batas', sumber.batas, { type: 'number', min: 1, max: 200 }))}
            ${ui.fld('SLA gangguan umum (jam)', ui.input('to_sla', sumber.slaJam, { type: 'number', min: 1, max: 720 }))}
            ${ui.fldRaw('SLA gangguan CORPORATE (jam)', `<input class="input" type="number" min="1" max="2" name="to_sla_corporate" value="${ui.esc(sumber.slaCorporateJam)}">`,
    'Permintaan #29: pelanggan corporate <strong>tidak boleh lebih dari 2 jam</strong> — nilai di atas dibatasi 1–2 dan prioritas dipaksa darurat.')}
            ${ui.fldRaw('Teknisi penerima #9 & #24', `<select class="input" name="to_teknisi">
              <option value="0">— otomatis (petugas / teknisi pertama) —</option>
              ${teknisi.map(u => `<option value="${u.id}"${Number(sumber.teknisiId) === Number(u.id) ? ' selected' : ''}>${ui.esc(u.nama)}${u.telepon ? '' : ' (tanpa no. HP)'}</option>`).join('')}
            </select>`, 'Nomor diambil dari data pengguna; kosong = user aktif pertama ber-role teknisi/NOC.')}
            ${ui.fldRaw('Grup tujuan gangguan otomatis', `<select class="input" name="to_grup">${opsiTujuanHtml(sumber.grupTujuan)}</select>`)}
          </div>
          <div class="grid-3" style="gap:10px;margin-top:8px">
            <label class="chk"><input type="checkbox" name="to_wa_grup" value="1"${sumber.waGrup ? ' checked' : ''}><span>WA ke grup (#23)</span></label>
            <label class="chk"><input type="checkbox" name="to_wa_teknisi" value="1"${sumber.waTeknisi ? ' checked' : ''}><span>WA ke teknisi (#24)</span></label>
            <label class="chk"><input type="checkbox" name="to_wa_corporate" value="1"${sumber.waCorporate ? ' checked' : ''}><span>WA ke grup corporate (#29)</span></label>
          </div>
          <div class="grid-2" style="gap:10px;margin-top:6px">
            <label class="chk"><input type="checkbox" name="to_tanpa_router" value="1"${sumber.tanpaRouter ? ' checked' : ''}><span>Tiket untuk layanan tanpa router</span></label>
            <label class="chk"><input type="checkbox" name="to_router_gagal" value="1"${sumber.routerGagal ? ' checked' : ''}><span>Tiket saat router tidak terjangkau</span></label>
          </div>
          <div class="form-actions"><button class="btn btn-primary btn-sm" type="submit">${ui.icon('check', 15)} Simpan pengaturan</button>
            <a class="btn btn-ghost btn-sm" href="${base}/admin/tiket/otomatis">${ui.icon('ticket', 15)} Halaman Tiket Otomatis</a></div>
        </form>
      </div>
    </section>

    <section class="card" id="broadcast"><header class="card-head">
      <div><h2>${ui.icon('send', 16)} Kirim Pengumuman / Broadcast (#25)</h2>
        <p>Template “Pengumuman / Broadcast” — bisa juga dipilih di setiap tombol Kirim WA</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/integrasi/whatsapp/template/pengumuman">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          ${ui.fldRaw('Isi pengumuman', `<textarea class="input" name="pesan" rows="5" required
            placeholder="Contoh: Mohon maaf, besok 08.00–10.00 ada pemeliharaan jaringan di area Cikoneng."></textarea>`,
    'Variabel boleh dipakai: <span class="mono">{companyname}</span>, <span class="mono">{tanggal}</span>.')}
          <div class="form-grid cols-2">
            ${ui.fldRaw('Grup tujuan', `<select class="input" name="tujuan">${opsiTujuanHtml('pengumuman')}</select>`)}
            ${ui.fldRaw('Nomor tambahan (opsional)', '<input class="input" name="nomor" placeholder="0812xxx, 0813xxx">',
    'Pisahkan dengan koma. Kosongkan bila hanya ke grup.')}
          </div>
          <label class="chk"><input type="checkbox" name="ke_grup" value="1" checked><span>Kirim juga ke grup WhatsApp</span></label>
          <div class="form-actions"><button class="btn btn-primary btn-sm" type="submit"
            data-confirm="Kirim pengumuman ini sekarang?">${ui.icon('send', 15)} Kirim pengumuman</button></div>
        </form>
      </div>
    </section>
  </div>

  <div class="grid-3">
    <section class="card"><header class="card-head"><div><h2>Pilih Template</h2><p>Klik nama untuk mengedit</p></div></header>
      <div class="card-body" style="padding:10px">
        <form method="post" action="${base}/admin/integrasi/whatsapp/template/simpan" id="form-pilih">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="stack" style="gap:4px;max-height:520px;overflow:auto">
            ${tpl.length ? tpl.map(t => `<label class="chk" style="display:flex;gap:8px;align-items:center;padding:5px 6px;border-radius:8px;${t.kode === (dipilih && dipilih.kode) ? 'background:var(--accent-soft)' : ''}">
              <input type="checkbox" name="pilih" value="${t.kode}">
              <a href="${base}/admin/integrasi/whatsapp/template?tpl=${encodeURIComponent(t.kode)}" style="flex:1;color:inherit;text-decoration:none;font-size:12.5px">${ui.esc(t.nama)}</a>
              ${Number(t.aktif) ? '' : '<span class="badge" style="--b-bg:var(--slate-soft,#e2e8f0);--b-ink:#475569">off</span>'}
            </label>`).join('')
    : `<p class="small muted" id="tpl-kosong" style="margin:2px 4px">Belum ada template pesan. Tambahkan template baru di bawah
        (atau pulihkan data bawaan di kartu atas).</p>`}
          </div>
          <div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap">
            <button class="btn btn-primary btn-sm" type="submit">${ui.icon('check', 14)} Simpan Semua</button>
            <button class="btn btn-ghost btn-sm" type="submit" formaction="${base}/admin/integrasi/whatsapp/template/aktif" name="mode" value="1">Aktifkan</button>
            <button class="btn btn-ghost btn-sm" type="submit" formaction="${base}/admin/integrasi/whatsapp/template/aktif" name="mode" value="0">Nonaktifkan</button>
            <button class="btn btn-danger btn-sm" type="submit" formaction="${base}/admin/integrasi/whatsapp/template/reset"
              data-confirm="Kembalikan template terpilih ke isi bawaan?">Reset Bawaan</button>
          </div>
          <p class="small muted" style="margin-top:8px">Centang template lalu gunakan tombol di atas untuk aktif/nonaktif atau reset ke isi bawaan.</p>
        </form>

        <details class="sub-box" id="tpl-baru" style="margin-top:12px"${tpl.length ? '' : ' open'}>
          <summary style="cursor:pointer;font-weight:600">${ui.icon('plus', 14)} Tambah template pesan baru</summary>
          <form method="post" action="${base}/admin/integrasi/whatsapp/template/simpan" style="margin-top:10px">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <div class="stack">
              ${ui.fld('Kode template', ui.input('kode', '', { required: true, placeholder: 'cth. tagihan_baru', maxlength: 60 }),
    'Huruf kecil/angka/garis bawah. Dipakai kode aplikasi & pilihan template di Otomatis Kirim.')}
              ${ui.fld('Nama template', ui.input('nama', '', { required: true, placeholder: 'cth. Tagihan Baru' }))}
              <label class="fld"><span class="fld-label">Isi pesan</span>
                <textarea class="input mono" name="isi" rows="8" required
                  placeholder="Halo {nama}, tagihan periode {periode} sebesar Rp {nominal} jatuh tempo {jatuh_tempo}.&#10;Bayar: {pembayaran_url}"></textarea>
              </label>
              ${ui.fld('Status', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], '1'))}
            </div>
            <div class="form-actions"><button class="btn btn-primary btn-sm" type="submit">${ui.icon('plus', 15)} Tambah template</button></div>
          </form>
          <p class="small muted" style="margin:6px 0 0">Variabel yang bisa dipakai ada di kolom “Variabel” (klik untuk menyisipkan
            setelah template dibuat).</p>
        </details>
      </div>
    </section>

    <section class="card" id="editor"><header class="card-head"><div><h2>${dipilih ? 'Edit Template — ' + ui.esc(dipilih.nama) : 'Template'}</h2>
      <p>Gunakan variabel di kolom kanan; klik variabel untuk menyisipkan.</p></div></header>
      <div class="card-body">
        ${dipilih ? `<form method="post" action="${base}/admin/integrasi/whatsapp/template/simpan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <input type="hidden" name="id" value="${dipilih.id}">
          <input type="hidden" name="kode" value="${ui.esc(dipilih.kode)}">
          <input type="hidden" name="ke" value="${ui.esc(dipilih.kode)}">
          <div class="form-grid cols-2">
            ${ui.fld('Nama template', ui.input('nama', dipilih.nama, { required: true }))}
            ${ui.fld('Status', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], String(dipilih.aktif)))}
          </div>
          <label class="fld full" style="margin-top:8px"><span class="fld-label">Isi pesan</span>
            <textarea class="input" name="isi" id="f-isi" rows="14" style="font-family:var(--mono,monospace);font-size:12.5px">${ui.esc(dipilih.isi)}</textarea>
          </label>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 15)} Simpan template</button></div>
        </form>` : `<div class="empty" id="editor-kosong"><p class="muted small" style="margin:0">
          <strong>Belum ada template pesan.</strong><br>Data template sudah dikosongkan — buat template baru lewat
          “Tambah template pesan baru” di kolom kiri. Selama belum ada template, pesan WhatsApp otomatis tidak dikirim
          (aplikasi mencatat alasannya “template belum ada”) dan tidak ada pesan yang dikarang.</p></div>`}

        <h4 class="small muted" style="text-transform:uppercase;margin:18px 0 8px">Preview Template</h4>
        <div class="sub-box" style="white-space:pre-wrap;font-size:12.5px;line-height:1.55" id="preview">${ui.esc(preview)}</div>
      </div>
    </section>

    <section class="card"><header class="card-head"><div><h2>Variabel</h2><p>Klik untuk menyisipkan ke kotak isi pesan</p></div></header>
      <div class="card-body" style="max-height:340px;overflow:auto">
        <div class="stack" style="gap:2px">
          ${daftarVariabel({ aktifSaja: true }).map(([k, label]) => `<button type="button" class="btn btn-ghost btn-sm" data-var="{${k}}"
            style="justify-content:flex-start;text-align:left"><span class="mono" style="color:var(--accent)">{${k}}</span>
            <span class="muted small" style="margin-left:6px">${ui.esc(label)}</span></button>`).join('')}
        </div>
      </div>
      <div class="card-body" style="border-top:1px solid var(--line)">
        <h4 class="small muted" style="text-transform:uppercase;margin-bottom:8px">Contoh Link Pelanggan</h4>
        <div class="stack" style="gap:8px;font-size:12px">
          <div><strong>Semua tagihan:</strong><br><span class="mono">${ui.esc(link.semua)}</span></div>
          <div><strong>Tagihan menunggu:</strong><br><span class="mono">${ui.esc(link.tagihan)}</span></div>
          <div><strong>Detail invoice:</strong><br><span class="mono">${ui.esc(link.invoice)}</span></div>
        </div>
        <p class="small muted" style="margin-top:8px">Link diambil dari Pengaturan → Situs → Website.</p>
      </div>
    </section>
  </div>

  <section class="card" style="margin-top:16px"><header class="card-head"><div><h2>Pengingat Sebelum Jatuh Tempo</h2>
    <p>Jumlah hari sebelum jatuh tempo & kejadian yang dikirim otomatis</p></div></header>
    <div class="card-body">
      <form method="post" action="${base}/admin/integrasi/whatsapp/template/otomatis">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid cols-3">
          ${ui.fld('Pengingat sebelum jatuh tempo (hari)', ui.input('pengingat_hari', pesanHari, { type: 'number', min: 0, max: 30 }),
    'Dipakai template “Pengingat” — dikirim H-N sebelum jatuh tempo.')}
          ${ui.fld('Jadwal kirim WhatsApp aktif', ui.select('grup_aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], getSetting('wa.grup_aktif', '1')),
      'Sakelar induk untuk semua pengiriman otomatis (termasuk ke grup).')}
        </div>
        <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">${grup.length} ID Grup Default Akun</h4>
        <p class="small muted" style="margin:0 0 8px">Isi sampai ${grup.length} ID grup WhatsApp milik akun. Grup yang dicentang
          <strong>“Pengingat”</strong> akan menerima pesan pengingat &amp; info jatuh tempo otomatis (selain pesan ke pelanggan).
          Grup yang sama juga tampil di blok “ID Grup WhatsApp” di bawah — simpan di salah satu tempat, keduanya membaca data yang sama.</p>
        <div class="table-wrap"><table class="table">
          <thead><tr><th style="width:48px">#</th><th>Nama grup</th><th>ID grup (…@g.us)</th><th style="width:190px">Tujuan</th><th style="width:130px">Pengingat</th></tr></thead>
          <tbody>${grup.map((g, i) => `<tr>
            <td>${i + 1}</td>
            <td><input class="input" name="gnama_${g.id}" value="${ui.esc(g.nama)}"></td>
            <td><input class="input mono" name="gid_${g.id}" value="${ui.esc(g.id_grup)}" placeholder="120363025223544745@g.us"></td>
            <td><select class="input" name="gtujuan_${g.id}">${opsiTujuanHtml(g.tujuan)}</select></td>
            <td><label class="chk"><input type="checkbox" name="gpengingat_${g.id}" value="1"${Number(g.default_pengingat) ? ' checked' : ''}><span>Kirim pengingat</span></label></td>
          </tr>`).join('')}</tbody>
        </table></div>
        <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">Otomatis Kirim</h4>
        <p class="small muted" style="margin:0 0 10px">Centang kejadian yang ingin dikirim otomatis, lalu pilih template yang dipakai.
          Pesan dikirim memakai isi template terpilih (variabel sudah diganti data pelanggan/tiket) lewat antrian sesuai jadwal kirim.</p>
        ${aturan.length ? '' : `<div class="alert info" style="margin:0 0 10px">${ui.icon('info', 17)}
          <span><strong>Belum ada aturan Otomatis Kirim.</strong> Semua aturan sudah dikosongkan, jadi tidak ada pesan
            otomatis yang dikirim. Tambahkan aturan baru lewat form di bawah (atau lewat
            <a href="${base}/admin/master/otomatis-kirim">Master Data → Otomatis Kirim</a>) setelah template pesan dibuat.</span></div>`}
        <div class="table-wrap"><table class="table" id="tabel-otomatis"${aturan.length ? '' : ' hidden'}><thead><tr>
          <th style="width:56px">Kirim</th><th>Kejadian / Aksi</th><th>Template yang dipakai</th>
          <th style="width:210px">Tujuan</th><th>Status template</th></tr></thead>
        <tbody>${aturan.map(([key, label]) => {
    const dipilih = getSetting(`wa.tpl.${key}`, TPL_BAWAAN[key] || key);
    const tplDipilih = tpl.find(t => t.kode === dipilih);
    const tujuanDefault = TUJUAN_KEJADIAN[key] || 'semua';
    const tujuanDipakai = getSetting(`wa.tujuan.${key}`, tujuanDefault);
    const opsiTujuan = Object.entries(tujuanAktif());
    return `<tr data-kejadian="${ui.esc(key)}">
            <td><input type="checkbox" name="otomatis_${key}" value="1"${otomatisAktif(key) ? ' checked' : ''} aria-label="${ui.esc(label)}"></td>
            <td>${ui.esc(label)}<span class="sub mono">${ui.esc(key)}</span></td>
            <td><select class="input" name="tpl_${key}" style="min-width:220px">
              <option value="">— pakai template ${ui.esc(TPL_BAWAAN[key] || key)} —</option>
              ${tpl.map(t => `<option value="${ui.esc(t.kode)}"${t.kode === dipilih ? ' selected' : ''}>${ui.esc(t.nama)} (${ui.esc(t.kode)})</option>`).join('')}
            </select></td>
            <td><select class="input" name="tujuan_${key}" aria-label="Tujuan ${ui.esc(label)}">
              ${opsiTujuan.some(([k]) => k === tujuanDipakai) || !tujuanDipakai ? '' : `<option value="${ui.esc(tujuanDipakai)}" selected>${ui.esc(tujuanDipakai)} (tidak aktif)</option>`}
              ${opsiTujuanHtml(tujuanDipakai)}
            </select></td>
            <td>${tplDipilih ? (Number(tplDipilih.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif — tidak dikirim', 'amber')) : ui.badge('template tidak ada', 'red')}</td>
          </tr>`;
  }).join('')}</tbody></table></div>
        <p class="small muted" style="margin-top:8px">Kolom <strong>Tujuan</strong> menentukan grup mana yang menerima pesan untuk kejadian tersebut
          (daftar tujuan dikelola di kartu “Pengaturan Tujuan” di bawah). Nilai kosong memakai tujuan bawaan tiap kejadian.</p>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan pengaturan otomatis</button>
          <a class="btn btn-ghost" href="${base}/admin/billing/jadwal#pesan">Jadwal kirim pesan</a></div>
      </form>

      <details class="sub-box" id="otomatis-baru" style="margin-top:14px"${aturan.length ? '' : ' open'}>
        <summary style="cursor:pointer;font-weight:600">${ui.icon('plus', 14)} Tambah aturan Otomatis Kirim baru</summary>
        <form method="post" action="${base}/admin/integrasi/whatsapp/template/otomatis/tambah" style="margin-top:10px">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid cols-3">
            ${ui.fld('Kode aturan', ui.input('kode', '', { required: true, placeholder: 'cth. tagihan_baru', maxlength: 40 }),
    'Huruf kecil/angka/garis bawah. Kode ini dipakai aplikasi sebagai pemicu — samakan dengan pemicu bila ingin pesan pada kejadian itu.')}
            ${ui.fld('Nama aturan', ui.input('nama', '', { required: true, placeholder: 'cth. Tagihan Baru' }))}
            ${ui.fldRaw('Pemicu (kapan dikirim)', `<select class="input" name="pemicu">
              ${require('../lib/wa-otomatis').PEMICU.map(([k, l]) => `<option value="${k}">${ui.esc(l)}</option>`).join('')}
            </select>`, 'Hanya pemicu di daftar ini yang benar-benar terjadi di aplikasi.')}
            ${ui.fldRaw('Sasaran', `<select class="input" name="sasaran">
              ${Object.entries(require('../lib/wa-otomatis').SASARAN).map(([k, l]) => `<option value="${k}"${k === 'grup' ? ' selected' : ''}>${ui.esc(l)}</option>`).join('')}
            </select>`, 'Penerima pesan otomatis.')}
            ${ui.fldRaw('Tujuan grup', `<select class="input" name="tujuan">${opsiTujuanHtml('')}</select>`,
    'Dipakai bila sasaran menyertakan grup.')}
            ${ui.fldRaw('Template pesan', `<select class="input" name="template">
              <option value="">— pilih template —</option>
              ${tpl.map(t => `<option value="${ui.esc(t.kode)}">${ui.esc(t.nama)} (${ui.esc(t.kode)})</option>`).join('')}
            </select>`, tpl.length ? 'Isi pesan diatur di kolom editor template.' : '<strong>Belum ada template</strong> — buat template dulu agar pesan bisa dikirim.')}
          </div>
          <label class="chk" style="margin-top:8px"><input type="checkbox" name="aktif" value="1" checked><span>Kirim otomatis (aktif)</span></label>
          <div class="form-actions"><button class="btn btn-primary btn-sm" type="submit">${ui.icon('plus', 15)} Tambah aturan</button></div>
        </form>
      </details>
    </div>
  </section>

  <section class="card" style="margin-top:16px" id="tujuan"><header class="card-head"><div><h2>Pengaturan Tujuan</h2>
    <p>Tujuan dipakai pada pilihan “Tujuan” grup WhatsApp, routing akun, dan nama grup otomatis.</p></div>
    <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${tujuan.length} tujuan</span></header>
    <div class="card-body">
      ${tujuan.length ? '' : `<div class="alert info" id="tujuan-kosong" style="margin:0 0 10px">${ui.icon('info', 17)}
        <span><strong>Belum ada tujuan grup.</strong> Semua tujuan sudah dikosongkan. Buat tujuan baru lewat form
          “Tambah / Edit Tujuan” di bawah — setelah itu pilihan Tujuan pada grup &amp; aturan Otomatis Kirim akan terisi lagi.</span></div>`}
      <div class="table-wrap"><table class="table" id="tabel-tujuan"${tujuan.length ? '' : ' hidden'}>
        <thead><tr><th style="width:56px">No</th><th>Kode</th><th>Nama tujuan</th><th>Keterangan</th><th style="width:120px">Status</th><th style="width:120px">Aksi</th></tr></thead>
        <tbody>
        ${tujuan.map((t, i) => `<tr>
          <td>${i + 1}</td>
          <td><span class="mono">${ui.esc(t.kode)}</span>${Number(t.bawaan) ? ' <span class="badge" style="--b-bg:var(--slate-soft,#e2e8f0);--b-ink:#475569">bawaan</span>' : ''}</td>
          <td><strong>${ui.esc(t.nama)}</strong></td>
          <td><span class="small muted">${ui.esc(t.keterangan || '-')}</span></td>
          <td>${Number(t.aktif) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')}</td>
          <td><div class="acts">
            <button class="act" type="button" title="Edit tujuan" data-edit-tujuan="${ui.esc(t.kode)}">${ui.icon('edit', 15)}</button>
            <form method="post" action="${base}/admin/integrasi/whatsapp/tujuan/${encodeURIComponent(t.kode)}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" type="submit" title="Hapus tujuan"
                data-confirm="Hapus tujuan “${ui.esc(t.nama)}”? Grup yang memakai tujuan ini akan diubah ke “Semua”.">${ui.icon('trash', 15)}</button>
            </form>
          </div></td>
        </tr>`).join('')}
        </tbody>
      </table></div>

      <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">Tambah / Edit Tujuan</h4>
      <form method="post" action="${base}/admin/integrasi/whatsapp/tujuan" id="form-tujuan">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input type="hidden" name="kode_lama" id="f-kode_lama" value="">
        <div class="form-grid cols-3">
          ${ui.fld('Kode tujuan', ui.input('kode', '', { placeholder: 'mis. berhenti', maxlength: 32 }),
    'Huruf kecil/angka/tanda hubung. Kode tidak bisa diubah saat mengedit.')}
          ${ui.fld('Nama tujuan', ui.input('nama', '', { placeholder: 'Berhenti Langganan', required: true }))}
          ${ui.fld('Status', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], '1'))}
          ${ui.fld('Keterangan', ui.input('keterangan', '', { placeholder: 'Dipakai untuk …' }), '', 'full')}
        </div>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit">${ui.icon('check', 16)} Simpan tujuan</button>
          <button class="btn btn-ghost" type="button" id="btn-tujuan-batal" style="display:none">Batal edit</button>
        </div>
      </form>
      <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
        <span>Tujuan yang <strong>nonaktif</strong> tidak muncul di pilihan grup &amp; routing, tetapi grup yang sudah memakainya tetap tersimpan.
          Tujuan <strong>bawaan</strong> boleh diubah namanya; menghapusnya akan memindahkan grup ke “Semua”.</span></div>
    </div>
  </section>

  <section class="card" style="margin-top:16px"><header class="card-head"><div><h2>ID Grup WhatsApp</h2>
    <p>${grup.length} slot grup tujuan pengiriman otomatis</p></div>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp">Akun WhatsApp</a></header>
    <div class="card-body">
      <form method="post" action="${base}/admin/integrasi/whatsapp/grup">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="table-wrap"><table class="table">
          <thead><tr><th>#</th><th>Nama grup</th><th>ID grup (…@g.us)</th><th>Tujuan</th><th>Status</th></tr></thead>
          <tbody>${grup.map((g, i) => `<tr>
            <td>${i + 1}</td>
            <td><input class="input" name="nama_${g.id}" value="${ui.esc(g.nama)}"></td>
            <td><input class="input mono" name="id_${g.id}" value="${ui.esc(g.id_grup)}" placeholder="120363025223544745@g.us"></td>
            <td><select class="input" name="tujuan_${g.id}">${opsiTujuanHtml(g.tujuan)}</select></td>
            <td><select class="input" name="status_${g.id}">
              <option value="1"${Number(g.status) ? ' selected' : ''}>Aktif</option>
              <option value="0"${!Number(g.status) ? ' selected' : ''}>Nonaktif</option>
            </select></td>
          </tr>`).join('')}</tbody>
        </table></div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan ID grup</button></div>
      </form>
      <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
        <span>ID grup WhatsApp didapat dari grup (biasanya berakhiran <span class="mono">@g.us</span>) dan hanya bisa dikirimi pesan oleh akun yang sudah menjadi anggota grup.</span></div>
    </div>
  </section>

  <script>
  window.WA_VAR_CONTOH = ${JSON.stringify(vars)};
  window.WA_TUJUAN = ${JSON.stringify(tujuan.map(t => ({
    kode: t.kode, nama: t.nama, keterangan: t.keterangan || '', aktif: Number(t.aktif), bawaan: Number(t.bawaan)
  })))};
  </script>`;

  return ui.layoutAdmin(res, {
    title: 'Template Pesan WhatsApp',
    subtitle: 'Variabel, template, pengingat & grup',
    body,
    script: `<script src="${base}/assets/js/wa-template.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* --------------------------------------------------------------- routes */

r.get('/integrasi/whatsapp/template', auth.guard('pengaturan'), (req, res) => {
  res.send(halamanTemplate(res, { kode: req.query.tpl, error: req.query.err || '' }));
});

r.post('/integrasi/whatsapp/template/simpan', auth.guard('pengaturan'), (req, res) => {
  const b = req.body;
  const kembali = (kode, q = '') => auth.go(res, `/admin/integrasi/whatsapp/template?tpl=${encodeURIComponent(kode || '')}${q}`);
  if (b.id) {
    const kode = String(b.kode || '').trim();
    if (!kode || !String(b.nama || '').trim() || !String(b.isi || '').trim()) {
      return kembali(b.ke || kode, '&err=' + encodeURIComponent('Kode, nama, dan isi template wajib diisi.'));
    }
    db.prepare('UPDATE wa_template SET kode=?, nama=?, isi=?, aktif=? WHERE id=?')
      .run(kode, String(b.nama).trim(), String(b.isi), b.aktif === '0' ? 0 : 1, b.id);
    auth.audit(req, 'ubah template WA', 'wa_template', b.id, kode);
    return auth.go(res, `/admin/integrasi/whatsapp/template?tpl=${encodeURIComponent(kode)}`, `Template ${kode} disimpan.`);
  }
  const kode = String(b.kode || '').trim();
  if (!kode || !String(b.nama || '').trim() || !String(b.isi || '').trim()) {
    return kembali('', '&err=' + encodeURIComponent('Kode, nama, dan isi template wajib diisi.'));
  }
  if (db.prepare('SELECT id FROM wa_template WHERE kode = ?').get(kode)) {
    return kembali(kode, '&err=' + encodeURIComponent(`Kode template ${kode} sudah ada.`));
  }
  db.prepare('INSERT INTO wa_template (kode, nama, isi, aktif) VALUES (?,?,?,?)')
    .run(kode, String(b.nama).trim(), String(b.isi), b.aktif === '0' ? 0 : 1);
  auth.go(res, `/admin/integrasi/whatsapp/template?tpl=${encodeURIComponent(kode)}`, `Template ${kode} ditambahkan.`);
});

/** Aktifkan / nonaktifkan template terpilih. */
r.post('/integrasi/whatsapp/template/aktif', auth.guard('pengaturan'), (req, res) => {
  const pilih = [].concat(req.body.pilih || []);
  const mode = String(req.body.mode) === '0' ? 0 : 1;
  if (!pilih.length) return auth.go(res, '/admin/integrasi/whatsapp/template', '', 'Centang template yang ingin diubah.');
  const stmt = db.prepare('UPDATE wa_template SET aktif = ? WHERE kode = ?');
  for (const kode of pilih) stmt.run(mode, String(kode));
  auth.audit(req, 'ubah status template WA', 'wa_template', null, `${pilih.length} template → ${mode ? 'aktif' : 'nonaktif'}`);
  auth.go(res, '/admin/integrasi/whatsapp/template', `${pilih.length} template ${mode ? 'diaktifkan' : 'dinonaktifkan'}.`);
});

/** Reset template terpilih ke isi bawaan. */
r.post('/integrasi/whatsapp/template/reset', auth.guard('pengaturan'), (req, res) => {
  const pilih = [].concat(req.body.pilih || []).map(String);
  if (!pilih.length) return auth.go(res, '/admin/integrasi/whatsapp/template', '', 'Centang template yang ingin direset.');
  const bawaan = require('../db').TEMPLATE_DEFAULT || [];
  let n = 0;
  for (const kode of pilih) {
    const t = bawaan.find(x => x[0] === kode);
    if (!t) continue;
    db.prepare('UPDATE wa_template SET nama=?, isi=? WHERE kode=?').run(t[1], t[2], kode);
    n++;
  }
  auth.audit(req, 'reset template WA', 'wa_template', null, pilih.join(', ').slice(0, 200));
  auth.go(res, '/admin/integrasi/whatsapp/template', n ? `${n} template dikembalikan ke isi bawaan.` : '', n ? '' : 'Tidak ada template bawaan yang cocok.');
});

/* ------------------------------- sumber otomatis & pengumuman/broadcast */

/**
 * Pengaturan sumber deteksi otomatis (dipakai #9 #21 #23 #24 #29).
 * Menulis setelan `tiket_otomatis.*` yang benar-benar dibaca
 * `lib/tiket-otomatis.js` & `lib/monitoring.js`.
 */
r.post('/integrasi/whatsapp/template/sumber-otomatis', auth.guard('pengaturan'), (req, res) => {
  const b = req.body || {};
  const angka = (v, min, max, cadangan) => {
    const n = parseInt(v, 10);
    if (!Number.isFinite(n)) return cadangan;
    return Math.min(max, Math.max(min, n));
  };
  const tujuanSah = Object.keys(tujuanAktif());
  const grup = String(b.to_grup || '').trim();
  const teknisiId = Number(b.to_teknisi) || 0;
  const set = (k, v) => setSetting(k, String(v));
  set('tiket_otomatis.aktif', b.to_aktif === '1' ? '1' : '0');
  set('tiket_otomatis.ambang_menit', angka(b.to_ambang, 0, 720, 10));
  set('tiket_otomatis.interval_menit', angka(b.to_interval, 1, 720, 15));
  set('tiket_otomatis.batas', angka(b.to_batas, 1, 200, 25));
  set('tiket_otomatis.sla_jam', angka(b.to_sla, 1, 720, 24));
  /* Permintaan #29: SLA corporate tidak boleh lebih dari 2 jam. */
  set('tiket_otomatis.sla_corporate_jam', Math.min(2, angka(b.to_sla_corporate, 1, 2, 2)));
  set('tiket_otomatis.teknisi', teknisiId > 0 ? teknisiId : 0);
  set('tiket_otomatis.wa_grup', b.to_wa_grup === '1' ? '1' : '0');
  set('tiket_otomatis.wa_teknisi', b.to_wa_teknisi === '1' ? '1' : '0');
  set('tiket_otomatis.wa_corporate', b.to_wa_corporate === '1' ? '1' : '0');
  set('tiket_otomatis.tanpa_router', b.to_tanpa_router === '1' ? '1' : '0');
  set('tiket_otomatis.router_gagal', b.to_router_gagal === '1' ? '1' : '0');
  if (tujuanSah.includes(grup)) set('tiket_otomatis.grup', grup);
  auth.audit(req, 'ubah pengaturan sumber otomatis WA', 'settings', null,
    `aktif=${b.to_aktif === '1' ? 1 : 0} grup=${grup} teknisi=${teknisiId}`);
  auth.go(res, '/admin/integrasi/whatsapp/template#sumber-otomatis', 'Pengaturan sumber otomatis disimpan.');
});

/**
 * Kirim **pengumuman / broadcast** (#25) memakai template `pengumuman`.
 * Berlaku juga sebagai tombol “kirim WhatsApp ke pelanggan” di mana pun:
 * template ini bisa dipilih pada modal Kirim WA (Daftar Layanan, tagihan, tiket).
 */
r.post('/integrasi/whatsapp/template/pengumuman', auth.guard('pengaturan'), async (req, res) => {
  const b = req.body || {};
  const pesan = String(b.pesan || '').trim();
  if (!pesan) return auth.go(res, '/admin/integrasi/whatsapp/template#broadcast', '', 'Isi pengumuman wajib diisi.');
  const nomor = String(b.nomor || '').split(new RegExp('[,;\\n]+')).map(x => x.trim()).filter(Boolean);
  const keGrup = b.ke_grup === '1';
  if (!nomor.length && !keGrup) {
    return auth.go(res, '/admin/integrasi/whatsapp/template#broadcast', '', 'Pilih grup atau isi minimal satu nomor tujuan.');
  }
  const tujuanSah = Object.keys(tujuanAktif());
  const tujuan = tujuanSah.includes(String(b.tujuan)) ? String(b.tujuan) : 'pengumuman';
  const out = await require('../lib/notif').eventPengumuman({ pesan, keNomor: nomor, keGrup, tujuan, paksa: true });
  auth.audit(req, 'kirim pengumuman WA', 'wa_template', null,
    `${out.terkirim} penerima · ${pesan.slice(0, 120)}`);
  if (!out.ok) {
    return auth.go(res, '/admin/integrasi/whatsapp/template#broadcast', '',
      out.message || 'Pengumuman gagal dikirim — periksa akun WhatsApp & ID grup.');
  }
  auth.go(res, '/admin/integrasi/whatsapp/template#broadcast',
    `${out.message} Template: ${out.template}.`);
});

/* --------------------------------------------------- paket 30 fitur */

/**
 * Pasang / pasang ulang **paket 30 fitur** (template + tujuan + aturan Otomatis
 * Kirim). Idempoten: `INSERT OR IGNORE` sehingga isi yang sudah diubah admin
 * tidak ditimpa — hanya data yang belum ada yang ditambahkan.
 */
r.post('/integrasi/whatsapp/template/pasang-paket', auth.guard('pengaturan'), (req, res) => {
  const hasil = require('../lib/wa-paket').pasang({ paksa: true });
  auth.audit(req, 'pasang paket WhatsApp 30 fitur', 'wa_otomatis', null, hasil.message);
  auth.go(res, '/admin/integrasi/whatsapp/template#fitur-30', hasil.message);
});

/* ------------------------------------------- kosongkan / pulihkan data WA */

/**
 * **Kosongkan SEMUA data**: template pesan, aturan Otomatis Kirim, dan tujuan grup.
 *
 * Permintaan pemilik aplikasi: halaman Template Pesan WhatsApp dihapus isinya
 * (bukan halamannya) supaya bisa dibuat template/otomatis/tujuan baru. Wajib
 * mengetik `HAPUS` — tanpa itu tidak ada data yang dihapus. Lihat `lib/wa-data.js`
 * (penanda `wa.data_kosong` supaya seed tidak mengembalikan data saat restart).
 */
r.post('/integrasi/whatsapp/template/kosongkan', auth.guard('pengaturan'), (req, res) => {
  const konfirmasi = String((req.body && req.body.konfirmasi) || '').trim().toUpperCase();
  if (konfirmasi !== 'HAPUS') {
    return auth.go(res, '/admin/integrasi/whatsapp/template', '',
      'Ketik "HAPUS" pada kolom konfirmasi untuk mengosongkan data WhatsApp. Tidak ada data yang dihapus.');
  }
  const hasil = require('../lib/wa-data').kosongkan();
  auth.audit(req, 'kosongkan data template WA', 'wa_template', null,
    `template ${hasil.dihapus.template}, otomatis ${hasil.dihapus.otomatis}, tujuan ${hasil.dihapus.tujuan}, `
    + `${hasil.dihapus.grup_tujuan_dilepas} grup dilepas tujuannya, ${hasil.setting} setelan dihapus`);
  auth.go(res, '/admin/integrasi/whatsapp/template',
    `Data WhatsApp dikosongkan: ${hasil.dihapus.template} template, ${hasil.dihapus.otomatis} aturan Otomatis Kirim, `
    + `${hasil.dihapus.tujuan} tujuan dihapus. Halaman ini sekarang kosong — buat template/aturan/tujuan baru di bawah.`);
});

/** Pulihkan data bawaan (template + tujuan + aturan Otomatis Kirim) setelah dikosongkan. */
r.post('/integrasi/whatsapp/template/pulihkan', auth.guard('pengaturan'), (req, res) => {
  const hasil = require('../lib/wa-data').pulihkanBawaan();
  auth.audit(req, 'pulihkan data template WA bawaan', 'wa_template', null,
    `template ${hasil.sebelum.template} → ${hasil.sesudah.template}, otomatis ${hasil.sebelum.otomatis} → ${hasil.sesudah.otomatis}, `
    + `tujuan ${hasil.sebelum.tujuan} → ${hasil.sesudah.tujuan}`);
  auth.go(res, '/admin/integrasi/whatsapp/template',
    `Data bawaan dipulihkan: ${hasil.sesudah.template} template, ${hasil.sesudah.otomatis} aturan Otomatis Kirim, `
    + `${hasil.sesudah.tujuan} tujuan grup. Data buatan Anda tidak ditimpa.`);
});

/**
 * Tambah aturan **Otomatis Kirim** langsung dari halaman Template Pesan
 * (tanpa pindah ke Master Data). Memakai `lib/wa-otomatis.simpan()` sehingga
 * validasi kode/pemicu/sasaran sama persis dengan halaman Master Data.
 */
r.post('/integrasi/whatsapp/template/otomatis/tambah', auth.guard('pengaturan'), (req, res) => {
  const b = req.body || {};
  const hasil = require('../lib/wa-otomatis').simpan({
    kode: b.kode, nama: b.nama, pemicu: b.pemicu, sasaran: b.sasaran,
    tujuan: b.tujuan, template: b.template, aktif: b.aktif,
    keterangan: b.keterangan, dariForm: true
  });
  if (!hasil.ok) return auth.go(res, '/admin/integrasi/whatsapp/template', '', hasil.message);
  auth.audit(req, 'tambah aturan otomatis WA', 'wa_otomatis', hasil.id,
    `${String(b.kode || '')} → ${String(b.nama || '')} (pemicu ${String(b.pemicu || '')})`);
  auth.go(res, '/admin/integrasi/whatsapp/template', hasil.message);
});

/** Simpan pengaturan Otomatis Kirim + pengingat + grup default. */
r.post('/integrasi/whatsapp/template/otomatis', auth.guard('pengaturan'), (req, res) => {
  const b = req.body;
  const tujuanSah = Object.keys(tujuanAktif());
  for (const [key] of daftarOtomatis()) {
    setSetting(`wa.otomatis.${key}`, b[`otomatis_${key}`] === '1' ? '1' : '0');
    const tpl = String(b[`tpl_${key}`] || '').trim();
    setSetting(`wa.tpl.${key}`, tpl || TPL_BAWAAN[key] || key);
    /* Samakan dengan tabel wa_otomatis (sumber kebenaran `notif.aktif()`),
       supaya mencentang di halaman ini benar-benar mengaktifkan pengiriman. */
    try {
      const wo = require('../lib/wa-otomatis');
      const row = wo.perKode(key);
      if (row) {
        require('../db').db.prepare('UPDATE wa_otomatis SET aktif = ?, template = ?, tujuan = ? WHERE id = ?')
          .run(b[`otomatis_${key}`] === '1' ? 1 : 0, tpl || TPL_BAWAAN[key] || key,
            String(b[`tujuan_${key}`] || row.tujuan || 'semua'), row.id);
      }
    } catch (e) { /* tabel belum ada */ }
    // Tujuan grup per kejadian (dari kartu Pengaturan Tujuan).
    if (b[`tujuan_${key}`] !== undefined) {
      const tujuan = String(b[`tujuan_${key}`] || '').trim();
      setSetting(`wa.tujuan.${key}`, tujuanSah.includes(tujuan) ? tujuan : (TUJUAN_KEJADIAN[key] || 'semua'));
    }
  }
  setSetting('wa.pengingat_hari', String(Math.min(30, Math.max(0, parseInt(b.pengingat_hari, 10) || 0))));
  setSetting('wa.grup_aktif', b.grup_aktif === '0' ? '0' : '1');
  // 5 ID grup default akun (blok Pengingat Sebelum Jatuh Tempo)
  const grup = db.prepare('SELECT * FROM wa_grup ORDER BY id').all();
  const stmtGrup = db.prepare('UPDATE wa_grup SET nama = ?, id_grup = ?, tujuan = ?, default_pengingat = ? WHERE id = ?');
  for (const g of grup) {
    if (b[`gid_${g.id}`] == null && b[`gnama_${g.id}`] == null && b[`gpengingat_${g.id}`] == null) continue;
    const id = String(b[`gid_${g.id}`] || '').trim();
    if (id && !/^[\w.-]+@(g\.us|broadcast|newsletter)$/i.test(id)) {
      return auth.go(res, '/admin/integrasi/whatsapp/template', '',
        `ID grup tidak valid: ${id}. Contoh yang benar: 120363025223544745@g.us`);
    }
    stmtGrup.run(String(b[`gnama_${g.id}`] || g.nama).slice(0, 80), id,
      tujuanAktif()[b[`gtujuan_${g.id}`]] ? b[`gtujuan_${g.id}`] : g.tujuan,
      b[`gpengingat_${g.id}`] === '1' ? 1 : 0, g.id);
  }
  // {idgrup} default = ID grup pertama yang terisi (agar template lama tetap jalan).
  const defaultGrup = db.prepare("SELECT id_grup FROM wa_grup WHERE TRIM(id_grup) <> '' ORDER BY default_pengingat DESC, id LIMIT 1").get();
  setSetting('wa.grup_default', defaultGrup ? defaultGrup.id_grup : '');
  auth.audit(req, 'ubah pengaturan otomatis WA', 'settings', null, 'wa.otomatis');
  auth.go(res, '/admin/integrasi/whatsapp/template', 'Pengaturan kirim otomatis disimpan.');
});

/** Simpan 5 ID grup WhatsApp. */
r.post('/integrasi/whatsapp/grup', auth.guard('pengaturan'), (req, res) => {
  const b = req.body;
  const grup = db.prepare('SELECT * FROM wa_grup ORDER BY id').all();
  const stmt = db.prepare('UPDATE wa_grup SET nama=?, id_grup=?, tujuan=?, status=? WHERE id=?');
  const salah = [];
  for (const g of grup) {
    const id = String(b[`id_${g.id}`] || '').trim();
    if (id && !/^[\w.-]+@(g\.us|broadcast|newsletter)$/i.test(id)) salah.push(id);
    const pilihTujuan = b[`tujuan_${g.id}`];
    /* Setelah tujuan dikosongkan, jangan menulis kode tujuan yang tidak ada. */
    const tujuanBaru = tujuanAktif()[pilihTujuan] ? pilihTujuan : (tujuanAktif().semua ? 'semua' : '');
    stmt.run(String(b[`nama_${g.id}`] || g.nama).slice(0, 80), id, tujuanBaru,
      String(b[`status_${g.id}`]) === '0' ? 0 : 1, g.id);
  }
  auth.audit(req, 'simpan ID grup WA', 'wa_grup', null, grup.map(g => b[`id_${g.id}`] || '').join(', ').slice(0, 200));
  if (salah.length) {
    return auth.go(res, '/admin/integrasi/whatsapp/template', '', `ID grup tidak valid: ${salah.join(', ')}. Format yang benar contoh: 120363025223544745@g.us`);
  }
  auth.go(res, '/admin/integrasi/whatsapp/template', 'ID grup WhatsApp disimpan.');
});

/* ------------------------------------------------------- tujuan grup WA */

/**
 * Simpan tujuan grup (tambah atau ubah).
 * `kode_lama` diisi saat mengedit: kode TIDAK boleh berubah karena sudah dipakai
 * baris `wa_grup.tujuan`, routing akun, dan setelan `wa.tpl.*`.
 */
r.post('/integrasi/whatsapp/tujuan', auth.guard('pengaturan'), (req, res) => {
  const b = req.body || {};
  const kodeLama = String(b.kode_lama || '').trim();
  const kode = String(b.kode || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  const nama = String(b.nama || '').trim().slice(0, 60);
  const keterangan = String(b.keterangan || '').trim().slice(0, 200);
  const aktif = String(b.aktif) === '0' ? 0 : 1;
  if (!nama) return auth.go(res, '/admin/integrasi/whatsapp/template#tujuan', '', 'Nama tujuan wajib diisi.');
  if (!kodeLama && !kodeTujuanValid(kode)) {
    return auth.go(res, '/admin/integrasi/whatsapp/template#tujuan', '',
      'Kode tujuan minimal 2 karakter: huruf kecil, angka, atau tanda hubung (mis. berhenti).');
  }

  if (kodeLama) {
    const ada = db.prepare('SELECT * FROM wa_tujuan WHERE kode = ?').get(kodeLama);
    if (!ada) return auth.go(res, '/admin/integrasi/whatsapp/template#tujuan', '', `Tujuan "${kodeLama}" tidak ditemukan.`);
    const urutan = Number(ada.urutan) || 1;
    db.prepare('UPDATE wa_tujuan SET nama = ?, keterangan = ?, aktif = ?, urutan = ? WHERE kode = ?')
      .run(nama, keterangan, aktif, urutan, kodeLama);
    auth.audit(req, 'ubah tujuan grup WA', 'wa_tujuan', null, `${kodeLama} → ${nama}${aktif ? '' : ' (nonaktif)'}`);
    return auth.go(res, '/admin/integrasi/whatsapp/template#tujuan', `Tujuan “${nama}” diperbarui.`);
  }

  if (db.prepare('SELECT kode FROM wa_tujuan WHERE kode = ?').get(kode)) {
    return auth.go(res, '/admin/integrasi/whatsapp/template#tujuan', '', `Kode tujuan "${kode}" sudah dipakai.`);
  }
  const urutan = (db.prepare('SELECT COALESCE(MAX(urutan), 0) AS v FROM wa_tujuan').get().v || 0) + 1;
  db.prepare(`INSERT INTO wa_tujuan (kode, nama, keterangan, urutan, aktif, bawaan, created_at) VALUES (?,?,?,?,?,0,?)`)
    .run(kode, nama, keterangan, urutan, aktif, new Date().toISOString());
  auth.audit(req, 'tambah tujuan grup WA', 'wa_tujuan', null, `${kode} → ${nama}`);
  auth.go(res, '/admin/integrasi/whatsapp/template#tujuan', `Tujuan “${nama}” ditambahkan.`);
});

/** Hapus tujuan grup; grup yang memakainya dikembalikan ke “Semua”. */
r.post('/integrasi/whatsapp/tujuan/:kode/hapus', auth.guard('pengaturan'), (req, res) => {
  const kode = String(req.params.kode || '').trim();
  const ada = db.prepare('SELECT * FROM wa_tujuan WHERE kode = ?').get(kode);
  if (!ada) return auth.go(res, '/admin/integrasi/whatsapp/template#tujuan', '', `Tujuan "${kode}" tidak ditemukan.`);
  if (kode === 'semua') {
    return auth.go(res, '/admin/integrasi/whatsapp/template#tujuan', '',
      'Tujuan “Semua” tidak bisa dihapus karena menjadi tujuan cadangan setiap grup.');
  }
  const dipakai = db.prepare('SELECT COUNT(*) AS c FROM wa_grup WHERE tujuan = ?').get(kode).c;
  db.transaction(() => {
    db.prepare("UPDATE wa_grup SET tujuan = 'semua' WHERE tujuan = ?").run(kode);
    db.prepare('DELETE FROM wa_tujuan WHERE kode = ?').run(kode);
  })();
  auth.audit(req, 'hapus tujuan grup WA', 'wa_tujuan', null, `${kode}${dipakai ? ` (${dipakai} grup → semua)` : ''}`);
  auth.go(res, '/admin/integrasi/whatsapp/template#tujuan',
    `Tujuan “${ada.nama}” dihapus.${dipakai ? ` ${dipakai} grup dipindahkan ke “Semua”.` : ''}`);
});

module.exports = {
  r, halamanTemplate, OTOMATIS, VARIABEL: daftarVariabel({ aktifSaja: true }), daftarVariabel,
  TPL_BAWAAN, TUJUAN_GRUP, TUJUAN_BAWAAN, tujuanAktif, tujuanSemua
};

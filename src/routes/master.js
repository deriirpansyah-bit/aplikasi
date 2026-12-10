'use strict';

const express = require('express');
const { db } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const stokTrx = require('../lib/stok-transaksi');

const r = express.Router();

const WARNA = ['green', 'amber', 'red', 'sky', 'violet', 'slate', 'teal', 'pink', 'indigo', 'lime'];

const TABLES = {
  paket: {
    label: 'Paket Layanan', desc: 'Master paket internet beserta harga & kecepatan',
    order: 'urutan, harga',
    fields: [
      { name: 'nama', label: 'Nama paket', required: true },
      { name: 'kode', label: 'Kode' },
      { name: 'kecepatan_down', label: 'Download (Mbps)', type: 'number' },
      { name: 'kecepatan_up', label: 'Upload (Mbps)', type: 'number' },
      { name: 'harga', label: 'Harga', type: 'money' },
      { name: 'profil_router', label: 'Nama profil PPPoE di router', hint: 'Mis. 15-mbps — dipakai saat isolir dibuka (lunas)' },
      { name: 'pajak_persen', label: 'Pajak (%)', type: 'number', step: '0.01' },
      { name: 'urutan', label: 'Urutan', type: 'number' },
      { name: 'aktif', label: 'Aktif', type: 'checkbox' },
      { name: 'keterangan', label: 'Keterangan', span: 'full' }
    ]
  },
  status_pelanggan: {
    label: 'Status Pelanggan', desc: 'Status yang bisa dipilih pada pelanggan',
    fields: [
      { name: 'nama', label: 'Nama status', required: true },
      { name: 'warna', label: 'Warna badge', type: 'select', options: WARNA.map(w => [w, w]) },
      { name: 'keterangan', label: 'Keterangan', span: 'full' }
    ]
  },
  jenis_pelanggan: { label: 'Jenis Pelanggan', fields: [{ name: 'nama', label: 'Nama', required: true }, { name: 'keterangan', label: 'Keterangan', span: 'full' }] },
  jenis_identitas: { label: 'Jenis Identitas', fields: [{ name: 'nama', label: 'Nama', required: true }, { name: 'keterangan', label: 'Keterangan', span: 'full' }] },
  media_koneksi: { label: 'Media Koneksi', fields: [{ name: 'nama', label: 'Nama', required: true }, { name: 'keterangan', label: 'Keterangan', span: 'full' }] },
  rekening_bank: {
    label: 'Rekening Bank', desc: 'Rekening perusahaan untuk pembayaran & mutasi',
    fields: [
      { name: 'nama_bank', label: 'Nama bank', required: true },
      { name: 'nomor', label: 'Nomor rekening' },
      { name: 'atas_nama', label: 'Atas nama' },
      { name: 'aktif', label: 'Aktif', type: 'checkbox' }
    ]
  },
  metode_pembayaran: {
    label: 'Metode Pembayaran',
    fields: [
      { name: 'nama', label: 'Nama', required: true },
      { name: 'kode', label: 'Kode', hint: 'cth. cash, transfer, qris' },
      { name: 'aktif', label: 'Aktif', type: 'checkbox' },
      { name: 'keterangan', label: 'Keterangan', span: 'full' }
    ]
  },
  kategori_barang: { label: 'Kategori Barang', fields: [{ name: 'nama', label: 'Nama', required: true }, { name: 'keterangan', label: 'Keterangan', span: 'full' }] },
  brand: { label: 'Brand', fields: [{ name: 'nama', label: 'Nama brand', required: true }, { name: 'keterangan', label: 'Keterangan', span: 'full' }] },
  model_barang: {
    label: 'Model Barang',
    fields: [{ name: 'brand_id', label: 'Brand', type: 'select', source: 'SELECT id, nama FROM brand ORDER BY nama', placeholder: '—' },
      { name: 'nama', label: 'Nama model', required: true }, { name: 'keterangan', label: 'Keterangan', span: 'full' }]
  },
  satuan: { label: 'Satuan', fields: [{ name: 'nama', label: 'Nama satuan', required: true }, { name: 'keterangan', label: 'Keterangan', span: 'full' }] },
  gudang: {
    label: 'Gudang / Lokasi',
    fields: [{ name: 'kode', label: 'Kode' }, { name: 'nama', label: 'Nama gudang', required: true }, { name: 'lokasi', label: 'Lokasi', span: 'full' }]
  },
  kategori_keuangan: {
    label: 'Kategori Kas & Transaksi',
    desc: 'Pilihan kategori pada menu Keuangan → Kas & Transaksi (dipisah pemasukan & pengeluaran)',
    order: 'jenis, urutan, nama',
    fields: [
      { name: 'kode', label: 'Kode', required: true, hint: 'cth. operasional, pendapatan' },
      { name: 'nama', label: 'Nama kategori', required: true },
      {
        name: 'jenis', label: 'Jenis', type: 'select',
        options: [['masuk', 'Pemasukan (+)'], ['keluar', 'Pengeluaran (−)']]
      },
      { name: 'urutan', label: 'Urutan', type: 'number' },
      { name: 'aktif', label: 'Aktif', type: 'checkbox' },
      { name: 'keterangan', label: 'Keterangan', span: 'full' }
    ]
  },
  topik_lapor: {
    label: 'Topik Lapor Gangguan',
    desc: 'Pilihan “Kategori gangguan” pada form publik /lapor',
    order: 'urutan, nama',
    fields: [
      { name: 'kode', label: 'Kode', required: true, hint: 'cth. internet-mati, lambat' },
      { name: 'nama', label: 'Nama topik', required: true },
      { name: 'urutan', label: 'Urutan', type: 'number' },
      { name: 'aktif', label: 'Aktif', type: 'checkbox' },
      { name: 'keterangan', label: 'Keterangan', span: 'full' }
    ]
  },
  alasan_hapus_pelanggan: {
    label: 'Alasan Hapus Pelanggan',
    desc: 'Pilihan alasan pada dialog “Hapus customer”',
    order: 'urutan, nama',
    fields: [
      { name: 'nama', label: 'Alasan', required: true },
      { name: 'urutan', label: 'Urutan', type: 'number' },
      { name: 'aktif', label: 'Aktif', type: 'checkbox' }
    ]
  },
  departemen: {
    label: 'Departemen / Unit',
    desc: 'Pilihan departemen pada form Data Karyawan',
    fields: [
      { name: 'nama', label: 'Nama departemen', required: true },
      { name: 'keterangan', label: 'Keterangan', span: 'full' }
    ]
  },
  jabatan: {
    label: 'Jabatan',
    desc: 'Pilihan jabatan pada form Data Karyawan & pengguna',
    fields: [
      { name: 'nama', label: 'Nama jabatan', required: true },
      { name: 'keterangan', label: 'Keterangan', span: 'full' }
    ]
  },
  shift: {
    label: 'Shift Kerja',
    desc: 'Shift untuk jadwal & absensi karyawan (pagi/middle/siang/malam)',
    order: 'urutan, nama',
    fields: [
      { name: 'kode', label: 'Kode', required: true, hint: 'cth. pagi, middle, siang, malam' },
      { name: 'nama', label: 'Nama shift', required: true },
      { name: 'jam_masuk', label: 'Jam masuk', type: 'time', required: true, hint: 'Format 24 jam (cth. 08:00). Dipilih dari pemilih jam.' },
      { name: 'jam_pulang', label: 'Jam pulang', type: 'time', required: true, hint: 'cth. 18:00 (21:00 → 08:00 untuk shift malam)' },
      { name: 'lintas_hari', label: 'Melewati tengah malam', type: 'checkbox', hint: 'Centang untuk shift malam' },
      { name: 'toleransi_menit', label: 'Toleransi telat (menit)', type: 'number' },
      { name: 'warna', label: 'Warna badge', hint: 'sky, violet, amber, slate, green, red' },
      { name: 'urutan', label: 'Urutan', type: 'number' },
      { name: 'aktif', label: 'Aktif', type: 'checkbox' },
      { name: 'keterangan', label: 'Keterangan', span: 'full' }
    ]
  },
  tipe_mutasi: {
    label: 'Tipe Mutasi Stok',
    desc: 'Tipe MANUAL untuk transaksi stok (menentukan arah masuk / keluar)',
    order: 'aktif DESC, nama',
    fields: [
      { name: 'kode', label: 'Kode', required: true, hint: 'cth. pembelian, pemakaian' },
      { name: 'nama', label: 'Nama tipe', required: true },
      { name: 'arah', label: 'Arah stok', type: 'select', options: [['masuk', 'Masuk (+) menambah stok'], ['keluar', 'Keluar (−) mengurangi stok']] },
      { name: 'aktif', label: 'Aktif', type: 'checkbox' },
      { name: 'keterangan', label: 'Keterangan', span: 'full' }
    ]
  },
  wa_template: {
    label: 'Template Pesan WhatsApp', desc: 'Gunakan {{nama}}, {{total}}, {{periode}}, {{nomor}}, {{jatuh_tempo}}',
    fields: [{ name: 'kode', label: 'Kode', required: true }, { name: 'nama', label: 'Nama template', required: true },
      { name: 'isi', label: 'Isi pesan', type: 'textarea', span: 'full', required: true }, { name: 'aktif', label: 'Aktif', type: 'checkbox' }]
  },
  konten: {
    label: 'Konten Website', desc: 'Artikel / halaman statis untuk portal',
    fields: [{ name: 'slug', label: 'Slug URL', required: true }, { name: 'judul', label: 'Judul', required: true },
      { name: 'isi', label: 'Isi konten', type: 'textarea', span: 'full' },
      { name: 'status', label: 'Status', type: 'select', options: [['draft', 'Draft'], ['publish', 'Publish']] }]
  },
  perangkat: {
    label: 'Perangkat Peta', desc: 'Perangkat yang ditampilkan di peta pelanggan',
    fields: [{ name: 'nama', label: 'Nama perangkat', required: true },
      { name: 'tipe', label: 'Tipe', type: 'select', options: [['odp', 'ODP'], ['odc', 'ODC'], ['switch', 'Switch'], ['router', 'Router'], ['ont', 'ONT'], ['lain', 'Lainnya']] },
      { name: 'serial', label: 'Serial' }, { name: 'koordinat', label: 'Koordinat (lat,lng)' },
      { name: 'status', label: 'Status', type: 'select', options: [['aktif', 'Aktif'], ['gangguan', 'Gangguan'], ['nonaktif', 'Nonaktif']] },
      { name: 'catatan', label: 'Catatan', span: 'full' }]
  }
};

/* Penjagaan hapus master. `cust` = pemeriksa khusus (dipakai tipe_mutasi). */
const GUARD_CUST = {
  kategori_keuangan: (id) => {
    const row = db.prepare('SELECT nama FROM kategori_keuangan WHERE id=?').get(Number(id) || 0);
    if (!row) return '';
    const n = db.prepare('SELECT COUNT(*) AS c FROM keuangan WHERE kategori = ?').get(row.nama).c;
    if (n) return `Kategori “${row.nama}” masih dipakai ${n} transaksi kas. Ubah kategori transaksinya dulu.`;
    return '';
  },
  departemen: (id) => {
    const row = db.prepare('SELECT nama FROM departemen WHERE id=?').get(Number(id) || 0);
    if (!row) return '';
    const n = db.prepare('SELECT COUNT(*) AS c FROM users WHERE departemen = ?').get(row.nama).c;
    if (n) return `Departemen “${row.nama}” masih dipakai ${n} karyawan. Pindahkan dulu karyawannya.`;
    return '';
  },
  jabatan: (id) => {
    const row = db.prepare('SELECT nama FROM jabatan WHERE id=?').get(Number(id) || 0);
    if (!row) return '';
    const n = db.prepare('SELECT COUNT(*) AS c FROM users WHERE jabatan = ?').get(row.nama).c;
    if (n) return `Jabatan “${row.nama}” masih dipakai ${n} karyawan. Pindahkan dulu jabatannya.`;
    return '';
  },
  shift: (id) => {
    const n = db.prepare('SELECT COUNT(*) AS c FROM jadwal_kerja WHERE shift_id = ?').get(Number(id) || 0).c;
    if (n) return `Shift ini masih dipakai ${n} jadwal kerja. Hapus/ubah jadwalnya dulu, atau nonaktifkan shift ini.`;
    return '';
  },
  tipe_mutasi: (id) => {
    const n = stokTrx.tipeDipakai(id);
    if (n) return `Tipe mutasi ini masih dipakai ${n} transaksi stok. Hapus/ubah transaksinya dulu.`;
    return '';
  }
};

const GUARD = {
  paket: ['layanan:paket_id', 'Paket masih dipakai layanan.'],
  status_pelanggan: ['pelanggan:status_id', 'Status masih dipakai pelanggan.'],
  jenis_pelanggan: ['pelanggan:jenis_pelanggan_id', 'Jenis masih dipakai pelanggan.'],
  jenis_identitas: ['pelanggan:jenis_identitas_id', 'Jenis identitas masih dipakai pelanggan.'],
  media_koneksi: ['pelanggan:media_koneksi_id', 'Media masih dipakai pelanggan.'],
  kategori_barang: ['inventaris_item:kategori_id', 'Kategori masih dipakai barang.'],
  brand: ['model_barang:brand_id', 'Brand masih dipakai model.'],
  satuan: ['inventaris_item:satuan_id', 'Satuan masih dipakai barang.'],
  gudang: ['inventaris_item:gudang_id', 'Gudang masih dipakai barang.']
};

function optsFor(field) {
  if (field.options) return field.options;
  if (field.source) return db.prepare(field.source).all().map(x => [x.id, x.nama]);
  return [];
}

function renderField(f, row) {
  const val = row ? row[f.name] : (f.type === 'checkbox' ? 1 : '');
  /* Field koordinat memakai komponen bersama: ada tombol “Lokasi saya” (GPS). */
  if (f.name === 'koordinat') return ui.lokasi({ name: f.name, value: val, label: f.label, cls: 'full' });
  let inputHtml;
  if (f.type === 'textarea') inputHtml = ui.textarea(f.name, val, { rows: 4 });
  else if (f.type === 'select') inputHtml = ui.select(f.name, optsFor(f), val, { placeholder: f.placeholder });
  else if (f.type === 'checkbox') return `<div class="fld ${f.span || ''}">${ui.checkbox(f.name, !!val, f.label)}</div>`;
  else {
    const tipe = f.type === 'number' || f.type === 'money' ? 'number' : (f.type === 'time' ? 'time' : 'text');
    inputHtml = ui.input(f.name, val, { type: tipe, step: f.step, min: f.type === 'money' ? 0 : undefined, required: f.required });
  }
  return ui.fld(f.label, inputHtml, f.hint, f.span || '');
}

/**
 * Daftar tab halaman Master Data: semua tabel master + tab khusus
 * **Mutasi Stok (Transaksi)** yang punya halaman sendiri (header + item).
 * @param {string} active kunci tabel aktif, atau 'mutasi-stok'
 * @param {string} base path dasar aplikasi (res.locals.base)
 */
function tabsMaster(active, base) {
  const biasa = Object.entries(TABLES)
    .map(([key, c]) => `<a class="tab${key === active ? ' active' : ''}" href="${base}/admin/master?tabel=${key}">${ui.esc(c.label)}</a>`)
    .join('');
  return `<div class="tabs">${biasa}
    <a class="tab${active === 'variabel-wa' ? ' active' : ''}" href="${base}/admin/master/variabel-wa">Variabel Pesan WhatsApp</a>
    <a class="tab${active === 'mutasi-stok' ? ' active' : ''}" href="${base}/admin/master/mutasi-stok">Mutasi Stok (Transaksi)</a>
    <a class="tab${active === 'otomatis-kirim' ? ' active' : ''}" href="${base}/admin/master/otomatis-kirim">Otomatis Kirim</a></div>`;
}

/**
 * **Master Data → Variabel Pesan WhatsApp** (`/admin/master/variabel-wa`).
 *
 * Halaman ini mengelola tabel `wa_variabel` — katalog variabel yang bisa
 * disisipkan ke template WhatsApp:
 *   • **Bawaan** (`bawaan=1`): disediakan aplikasi, nilainya dihitung
 *     `lib/notif.variabel()`. Label boleh diubah, kode & keberadaannya tetap
 *     (tidak boleh dihapus) — bisa **dinonaktifkan** agar tidak tampil di daftar
 *     Template Pesan.
 *   • **Tambahan** (`bawaan=0`): dibuat admin, nilainya teks statis yang boleh
 *     memuat variabel lain (`{nama} · {paket}`). Bisa diubah & dihapus; penghapusan
 *     ditolak bila kodenya masih dipakai isi template.
 *
 * Route statis ini WAJIB didaftarkan SEBELUM `POST /master/:tabel`.
 */
r.get('/master/variabel-wa', auth.guard('master'), (req, res) => {
  const base = res.locals.base;
  const waVar = require('../lib/wa-variabel');
  const edit = req.query.edit ? waVar.ambil(req.query.edit) : null;
  const q = String(req.query.q || '').trim();
  const jenis = String(req.query.jenis || '').trim();
  const semua = waVar.daftar();
  const saring = semua.filter(v => {
    if (jenis === 'bawaan' && Number(v.bawaan) !== 1) return false;
    if (jenis === 'tambahan' && Number(v.bawaan) === 1) return false;
    if (!q) return true;
    const t = `${v.kode} ${v.label} ${v.nilai || ''} ${v.keterangan || ''}`.toLowerCase();
    return t.includes(q.toLowerCase());
  });
  const jumlah = {
    total: semua.length,
    bawaan: semua.filter(v => Number(v.bawaan) === 1).length,
    tambahan: semua.filter(v => Number(v.bawaan) !== 1).length,
    nonaktif: semua.filter(v => !Number(v.aktif)).length
  };
  const v = (k, d = '') => (edit && edit[k] != null ? edit[k] : d);
  const bawaanEdit = edit && Number(edit.bawaan) === 1;

  const baris = saring.map(x => ({
    cells: [
      { html: `<span class="mono">{${ui.esc(x.kode)}}</span>${bawaanEdit ? '' : ''}` },
      { html: ui.esc(x.label || '-') },
      {
        html: Number(x.bawaan) === 1
          ? '<span class="muted small">dihitung aplikasi</span>'
          : (x.nilai ? `<span class="mono small">${ui.esc(String(x.nilai).slice(0, 80))}</span>`
            : '<span class="muted small">(kosong)</span>')
      },
      { html: Number(x.bawaan) === 1 ? ui.badge('bawaan', 'sky') : ui.badge('tambahan', 'violet') },
      {
        html: Number(x.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate')
          + (Number(x.bawaan) === 1 && !Number(x.aktif) ? '<span class="sub">tidak tampil di Template Pesan</span>' : '')
      },
      { html: ui.num(x.urutan) },
      {
        html: `<div class="acts">
          <a class="act" href="${base}/admin/master/variabel-wa?edit=${x.id}" title="Edit label/nilai">${ui.icon('edit', 15)}</a>
          <form method="post" action="${base}/admin/master/variabel-wa/${x.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" ${Number(x.bawaan) === 1 ? 'disabled title="Variabel bawaan dipakai aplikasi — nonaktifkan saja"' : 'title="Hapus variabel"'}
              data-confirm="Hapus variabel {${ui.esc(x.kode)}}?">${ui.icon('trash', 15)}</button>
          </form>
        </div>`, cls: 'act-cell'
      }
    ]
  }));

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  ${tabsMaster('variabel-wa', base)}
  <div class="alert info" style="margin-bottom:14px">${ui.icon('info', 17)}
    <span>Semua variabel yang bisa disisipkan ke <strong>template pesan WhatsApp</strong> diatur di sini.
      Variabel <strong>bawaan</strong> nilainya dihitung aplikasi (mis. <span class="mono">{nama}</span>,
      <span class="mono">{nominal}</span>, <span class="mono">{odp}</span>) — labelnya boleh diubah dan bisa
      dinonaktifkan, tetapi tidak bisa dihapus. Variabel <strong>tambahan</strong> bebas dibuat, diubah, dan dihapus;
      nilainya teks biasa yang boleh memuat variabel lain, mis.
      <span class="mono">Paket {paket} · {nama}</span>.</span></div>

  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Total variabel', ui.num(jumlah.total), { icon: 'tag', color: '#0ea5e9', foot: `${ui.num(jumlah.bawaan)} bawaan` })}
    ${ui.statCard('Variabel tambahan', ui.num(jumlah.tambahan), { icon: 'plus', color: '#8b5cf6', foot: 'buatan admin' })}
    ${ui.statCard('Nonaktif', ui.num(jumlah.nonaktif), { icon: 'x', color: '#94a3b8', foot: 'tidak tampil di template' })}
    ${ui.statCard('Dipakai template', (() => {
    try {
      const n = db.prepare('SELECT COUNT(*) AS c FROM wa_template WHERE aktif = 1').get().c;
      return ui.num(n);
    } catch (e) { return '0'; }
  })(), { icon: 'chat', color: '#22c55e', foot: 'template aktif' })}
  </div>

  <div class="grid-3">
    <section class="card span-2"><header class="card-head">
      <div><h2>${ui.icon('tag', 16)} Variabel Pesan WhatsApp</h2>
        <p>${ui.num(saring.length)} dari ${ui.num(jumlah.total)} variabel</p></div>
      <form method="get" action="${base}/admin/master/variabel-wa" class="row" style="gap:6px;margin:0">
        <input class="input input-sm search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari kode / label…"
          aria-label="Cari variabel pesan WhatsApp" style="min-width:170px">
        <select class="input input-sm" name="jenis" data-autosubmit>
          <option value="">Semua jenis</option>
          <option value="bawaan"${jenis === 'bawaan' ? ' selected' : ''}>Bawaan</option>
          <option value="tambahan"${jenis === 'tambahan' ? ' selected' : ''}>Tambahan</option>
        </select>
        <button class="btn btn-xs btn-ghost">${ui.icon('search', 13)} Cari</button>
        ${q || jenis ? `<a class="btn btn-xs btn-ghost" href="${base}/admin/master/variabel-wa">Reset</a>` : ''}
      </form>
    </header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Kode' }, { label: 'Label / keterangan' }, { label: 'Nilai' }, { label: 'Jenis' },
    { label: 'Status' }, { label: 'Urut', cls: 'num' }, { label: '', cls: 'act-cell' }], baris,
      { empty: 'Belum ada variabel yang cocok. Tambahkan variabel baru di form samping.' })}
      </div>
      <div class="card-body" style="padding-top:0">
        <p class="small muted" style="margin:10px 0 0">Variabel tambahan dipakai dengan menulis
          <span class="mono">{kode}</span> pada isi template di
          <a href="${base}/admin/integrasi/whatsapp/template">Integrasi → WhatsApp → Template Pesan</a>.
          Isi <strong>Nilai</strong> boleh memuat variabel lain; variabel yang tidak dipakai cukup dinonaktifkan.</p>
      </div>
    </section>

    <section class="card"><header class="card-head"><div><h2>${edit ? 'Edit' : 'Tambah'} Variabel</h2>
      <p>${bawaanEdit ? 'Variabel bawaan: hanya label/nilai tampilan yang bisa diubah' : 'Variabel tambahan'}</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/master/variabel-wa">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          ${edit ? `<input type="hidden" name="id" value="${edit.id}">` : ''}
          <div class="stack">
            ${ui.fldRaw('Kode variabel <span class="req">*</span>',
    `<div class="row" style="gap:6px;align-items:center">
                <span class="mono muted">{</span>
                <input class="input mono" name="kode" value="${ui.esc(v('kode'))}"
                  placeholder="cth. promo_bulan_ini" ${bawaanEdit ? 'readonly' : ''} required style="flex:1">
                <span class="mono muted">}</span>
              </div>`,
    bawaanEdit ? 'Kode variabel bawaan tidak bisa diubah (dipakai kode aplikasi).' : 'Huruf kecil, angka, garis bawah; diawali huruf.')}
            ${ui.fldRaw('Label / keterangan <span class="req">*</span>', ui.input('label', v('label'), { placeholder: 'cth. Promo bulan ini', required: true }),
      'Teks yang tampil di daftar variabel halaman Template Pesan.')}
            ${ui.fld('Nilai', ui.textarea('nilai', v('nilai'), { rows: 3, placeholder: bawaanEdit ? 'Dihitung aplikasi' : 'cth. Paket {paket} · {nama}' }),
      bawaanEdit ? 'Variabel bawaan dihitung aplikasi — nilai tidak dipakai.'
        : 'Boleh memuat variabel lain, mis. <span class="mono">Halo {nama}, paket {paket}</span>.')}
            ${ui.fld('Keterangan', ui.input('keterangan', v('keterangan'), { placeholder: 'catatan internal (opsional)' }))}
            ${ui.fld('Urutan', ui.input('urutan', v('urutan', 900), { type: 'number', min: 0, max: 999 }), 'Semakin kecil tampil lebih atas.')}
            <div class="fld">${ui.checkbox('aktif', edit ? !!Number(edit.aktif) : true, 'Aktif (tampil di daftar variabel Template Pesan)')}</div>
          </div>
          <div class="form-actions" style="margin-bottom:0">
            <button class="btn btn-primary">${ui.icon('check', 15)} ${edit ? 'Simpan perubahan' : 'Tambah variabel'}</button>
            ${edit ? `<a class="btn btn-ghost" href="${base}/admin/master/variabel-wa">Batal</a>` : ''}
          </div>
        </form>
      </div>
    </section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Master Data', subtitle: 'Variabel Pesan WhatsApp', body }));
});

/** Simpan variabel (tambah/ubah) — divalidasi `lib/wa-variabel.simpan()`. */
r.post('/master/variabel-wa', auth.guard('master'), (req, res) => {
  const b = req.body || {};
  const out = require('../lib/wa-variabel').simpan(b);
  const balik = b.id ? `/admin/master/variabel-wa?edit=${Number(b.id) || ''}` : '/admin/master/variabel-wa';
  if (!out.ok) return auth.go(res, balik, '', out.message);
  auth.audit(req, b.id ? 'ubah variabel WA' : 'tambah variabel WA', 'wa_variabel', out.id, String(b.kode || ''));
  auth.go(res, '/admin/master/variabel-wa', out.message);
});

/** Hapus variabel tambahan (bawaan & yang masih dipakai template ditolak). */
r.post('/master/variabel-wa/:id(\\d+)/hapus', auth.guard('master'), (req, res) => {
  const out = require('../lib/wa-variabel').hapus(req.params.id);
  if (!out.ok) return auth.go(res, '/admin/master/variabel-wa', '', out.message);
  auth.audit(req, 'hapus variabel WA', 'wa_variabel', Number(req.params.id), '');
  auth.go(res, '/admin/master/variabel-wa', out.message);
});

/* ============================================================================
 * Master Data → **Otomatis Kirim**
 *
 * Permintaan pemilik aplikasi: “tambahkan pengaturan Hapus/Edit/Tambah ‘otomatis
 * kirim’ di Master Data … pastikan benar-benar mengirim otomatis sesuai
 * pengaturan”. Satu baris tabel `wa_otomatis` = satu aturan pesan otomatis:
 *   • pemicu  → kejadian nyata yang dipancarkan aplikasi (lib/wa-otomatis.PEMICU)
 *   • sasaran → pelanggan / grup (tujuan) / teknisi / keduanya
 *   • template→ template pesan yang dipakai
 *   • aktif   → menentukan dikirim atau tidak
 * Aturan BAWAAN tidak bisa dihapus (dipanggil kode); aturan TAMBAHAN bebas
 * dibuat/diubah/dihapus dan BENAR-BENAR dikirim lewat `notif.jalankanTambahan()`.
 * ========================================================================== */
function halamanOtomatisKirim(res, opts = {}) {
  const base = res.locals.base;
  const wo = require('../lib/wa-otomatis');
  const edit = opts.query.edit ? wo.ambil(opts.query.edit) : null;
  const q = String(opts.query.q || '').trim();
  const jenis = String(opts.query.jenis || '').trim();
  const fPemicu = String(opts.query.pemicu || '').trim();
  const semua = wo.daftar();
  const saring = semua.filter(r => {
    if (jenis === 'bawaan' && Number(r.bawaan) !== 1) return false;
    if (jenis === 'tambahan' && Number(r.bawaan) === 1) return false;
    if (fPemicu && String(r.pemicu) !== fPemicu) return false;
    if (!q) return true;
    const t = `${r.kode} ${r.nama} ${r.kemicu || ''} ${r.pemicu} ${r.keterangan || ''}`.toLowerCase();
    return t.includes(q.toLowerCase());
  });
  const info = wo.ringkas();
  const template = db.prepare('SELECT kode, nama, aktif FROM wa_template ORDER BY nama').all();
  const tujuanWa = db.prepare('SELECT kode, nama FROM wa_tujuan WHERE aktif = 1 ORDER BY urutan, kode').all();
  const teknisi = db.prepare("SELECT id, nama FROM users WHERE aktif = 1 AND role <> 'pelanggan' ORDER BY nama").all();
  const pelanggan = db.prepare('SELECT id, kode, nama, telepon FROM pelanggan ORDER BY nama LIMIT 400').all();
  const v = (k, d = '') => (edit && edit[k] != null ? edit[k] : d);
  const bawaanEdit = edit && Number(edit.bawaan) === 1;
  const pemicuDipakai = edit ? String(edit.pemicu) : 'manual';

  const baris = saring.map(r => ({
    cells: [
      {
        html: `<strong>${ui.esc(r.nama)}</strong><span class="sub mono">${ui.esc(r.kode)}</span>`
          + (Number(r.bawaan) === 1 ? ' ' + ui.badge('bawaan', 'sky') : ' ' + ui.badge('tambahan', 'violet'))
      },
      {
        html: `<span class="small">${ui.esc(wo.labelPemicu(r.pemicu))}</span>`
          + (String(r.pemicu) === 'manual' ? '<span class="sub">hanya lewat tombol Kirim sekarang</span>' : '')
      },
      {
        html: `${ui.esc(wo.SASARAN[r.sasaran] || r.sasaran)}`
          + ((r.sasaran === 'grup' || r.sasaran === 'keduanya')
            ? `<span class="sub">tujuan: <span class="mono">${ui.esc(r.tujuan || 'semua')}</span></span>` : '')
      },
      {
        html: r.template
          ? `<span class="mono small">${ui.esc(r.template)}</span>`
          : '<span class="badge" style="--b-bg:var(--warn-soft);--b-ink:#92400e">belum dipilih</span>'
      },
      { html: Number(r.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') },
      {
        html: `<div class="acts">
          <form method="post" action="${base}/admin/master/otomatis-kirim/${r.id}/kirim" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act" type="submit" title="Kirim sekarang (uji aturan ini)"
              data-confirm="Kirim pesan aturan “${ui.esc(r.nama)}” SEKARANG untuk menguji?">${ui.icon('send', 15)}</button>
          </form>
          <a class="act" href="${base}/admin/master/otomatis-kirim?edit=${r.id}" title="Edit">${ui.icon('edit', 15)}</a>
          ${Number(r.bawaan) === 1
            ? `<span class="act" style="cursor:not-allowed;opacity:.45" title="Aturan bawaan tidak bisa dihapus — nonaktifkan saja">${ui.icon('trash', 15)}</span>`
            : `<form method="post" action="${base}/admin/master/otomatis-kirim/${r.id}/hapus" class="inline">
                <input type="hidden" name="_csrf" value="${res.locals.csrf}">
                <button class="act danger" type="submit" title="Hapus aturan"
                  data-confirm="Hapus aturan “${ui.esc(r.nama)}”?">${ui.icon('trash', 15)}</button></form>`}
        </div>`, cls: 'act-cell'
      }
    ]
  }));

  const body = `${tabsMaster('otomatis-kirim', base)}
  ${opts.flashErr ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.flashErr)}</span></div>` : ''}
  <div class="alert info" style="margin-bottom:14px">${ui.icon('info', 17)}
    <span>Halaman ini mengatur <strong>pesan otomatis</strong> yang dikirim aplikasi ke <strong>pelanggan</strong>,
      <strong>grup WhatsApp</strong>, atau <strong>teknisi</strong>. Aturan <strong>bawaan</strong> disediakan aplikasi
      (boleh diubah pengaturannya, tidak bisa dihapus). Aturan <strong>tambahan</strong> buatan Anda <em>benar-benar
      dikirim</em> setiap kali pemicunya terjadi — pilih pemicu, sasaran, dan template, lalu centang <strong>Aktif</strong>.
      Tombol <strong>Kirim sekarang</strong> membuktikan aturan berfungsi tanpa menunggu kejadian nyata.</span></div>

  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Total aturan', ui.num(info.total), { icon: 'send', color: '#0ea5e9', foot: `${ui.num(info.bawaan)} bawaan · ${ui.num(info.tambahan)} tambahan` })}
    ${ui.statCard('Aktif', ui.num(info.aktif), { icon: 'check', color: '#22c55e', foot: 'dikirim otomatis' })}
    ${ui.statCard('Nonaktif', ui.num(info.nonaktif), { icon: 'x', color: '#94a3b8', foot: 'tidak dikirim' })}
    ${ui.statCard('Belum ada template', ui.num(info.tanpa_template), { icon: 'warning', color: '#f59e0b',
    foot: info.tanpa_template ? `<a href="${base}/admin/integrasi/whatsapp/template">atur template →</a>` : 'semua siap' })}
  </div>

  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>${ui.icon('send', 16)} Daftar Otomatis Kirim</h2>
        <p>Satu baris = satu aturan pesan otomatis</p></div>
        <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${saring.length} aturan</span></header>
      <div class="card-body">
        <form method="get" action="${base}/admin/master/otomatis-kirim" class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:12px">
          <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / kode aturan…">
          <select class="input" name="jenis" data-autosubmit>
            <option value="">Semua jenis</option>
            <option value="bawaan"${jenis === 'bawaan' ? ' selected' : ''}>Bawaan</option>
            <option value="tambahan"${jenis === 'tambahan' ? ' selected' : ''}>Tambahan</option>
          </select>
          <select class="input" name="pemicu" data-autosubmit>
            <option value="">Semua pemicu</option>
            ${wo.PEMICU.map(([k, l]) => `<option value="${k}"${fPemicu === k ? ' selected' : ''}>${ui.esc(l)}</option>`).join('')}
          </select>
        </form>
        ${ui.tabel([{ label: 'Nama aturan' }, { label: 'Pemicu' }, { label: 'Sasaran' }, { label: 'Template' },
    { label: 'Status' }, { label: '', cls: 'act-cell' }], baris, { empty: 'Belum ada aturan Otomatis Kirim.' })}
      </div></section>

    <section class="card"><header class="card-head"><div><h2>${edit ? 'Edit' : 'Tambah'} Aturan</h2>
        <p>${edit ? ui.esc(edit.nama) : 'Pesan otomatis baru'}</p></div>
        ${edit ? `<a class="btn btn-xs btn-ghost" href="${base}/admin/master/otomatis-kirim">Batal</a>` : ''}</header>
      <div class="card-body">
        <form method="post" action="${base}/admin/master/otomatis-kirim">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          ${edit ? `<input type="hidden" name="id" value="${edit.id}">` : ''}
          <div class="stack">
            ${ui.fldRaw('Kode aturan', `<input class="input mono" name="kode" id="f-ot-kode" value="${ui.esc(v('kode'))}"
              placeholder="cth. pengingat_akhir_bulan" ${bawaanEdit || edit ? 'readonly' : 'required'}>`,
    bawaanEdit ? 'Kode aturan <strong>bawaan</strong> tidak bisa diubah.' : 'Huruf kecil, angka, garis bawah.')}
            ${ui.fld('Nama aturan', ui.input('nama', v('nama'), { required: true, placeholder: 'cth. Pengingat Akhir Bulan' }))}
            ${ui.fldRaw('Pemicu (kapan dikirim)', `<select class="input" name="pemicu" id="f-ot-pemicu">
              ${wo.PEMICU.map(([k, l]) => `<option value="${k}"${pemicuDipakai === k ? ' selected' : ''}>${ui.esc(l)}</option>`).join('')}
            </select>`, 'Hanya pemicu di daftar ini yang benar-benar terjadi di aplikasi. '
      + 'Pilih <strong>manual</strong> bila pesan hanya dikirim lewat tombol “Kirim sekarang”.')}
            ${ui.fldRaw('Sasaran', `<select class="input" name="sasaran" id="f-ot-sasaran">
              ${Object.entries(wo.SASARAN).map(([k, l]) => `<option value="${k}"${String(v('sasaran', 'grup')) === k ? ' selected' : ''}>${ui.esc(l)}</option>`).join('')}
            </select>`, 'Penerima pesan. “Teknisi” memakai kolom teknisi pada tiket.')}
            ${ui.fldRaw('Tujuan grup', `<select class="input" name="tujuan" id="f-ot-tujuan">
              ${tujuanWa.map(t => `<option value="${ui.esc(t.kode)}"${String(v('tujuan', 'semua')) === t.kode ? ' selected' : ''}>${ui.esc(t.nama)} (${ui.esc(t.kode)})</option>`).join('')}
            </select>`, 'Dipakai bila sasaran menyertakan <strong>grup</strong>. Daftar tujuan dikelola di '
      + '<a href="' + base + '/admin/integrasi/whatsapp/template#tujuan">Pengaturan Tujuan</a>.')}
            ${ui.fldRaw('Template pesan', `<select class="input" name="template" id="f-ot-template">
              <option value="">— pilih template —</option>
              ${template.map(t => `<option value="${ui.esc(t.kode)}"${String(v('template')) === t.kode ? ' selected' : ''}>${ui.esc(t.nama)} (${ui.esc(t.kode)})${Number(t.aktif) ? '' : ' — nonaktif'}</option>`).join('')}
            </select>`, 'Isi pesan & variabel diatur di <a href="' + base + '/admin/integrasi/whatsapp/template">Template Pesan</a>.')}
            ${ui.fld('Urutan', ui.input('urutan', v('urutan', 900), { type: 'number', min: 0, max: 9999 }))}
            ${ui.fldRaw('Status', `<label class="chk"><input type="checkbox" name="aktif" value="1"${Number(v('aktif', 1)) ? ' checked' : ''}><span>Kirim otomatis (aktif)</span></label>`,
    'Tanpa centang ini aturan tidak pernah dikirim.')}
            ${ui.fld('Keterangan', ui.textarea('keterangan', v('keterangan'), { rows: 2 }))}
          </div>
          <div class="form-actions"><button class="btn btn-primary" style="width:100%">${ui.icon('check', 16)} ${edit ? 'Simpan perubahan' : 'Tambah aturan'}</button></div>
        </form>

        ${edit ? `<div class="sub-box" style="margin-top:14px">
          <h4>${ui.icon('send', 14)} Uji kirim aturan ini</h4>
          <p class="small muted" style="margin:-4px 0 8px">Kirim pesan sekarang memakai data pelanggan contoh.
            Gunakan untuk membuktikan aturan & template berfungsi.</p>
          <form method="post" action="${base}/admin/master/otomatis-kirim/${edit.id}/kirim">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <div class="stack">
              ${ui.fld('Pelanggan contoh', ui.select('pelanggan_id', pelanggan.map(p => [p.id, `${p.kode} — ${p.nama}`]), '', { placeholder: '— pakai pelanggan terakhir —' }))}
              ${ui.fld('Nomor tujuan tambahan (opsional)', ui.input('nomor', '', { placeholder: '08xx (kosong = nomor pelanggan)' }))}
              ${ui.fld('Teknisi (untuk sasaran teknisi)', ui.select('teknisi_id', teknisi.map(t => [t.id, t.nama]), '', { placeholder: '— pilih bila perlu —' }))}
            </div>
            <button class="btn btn-teal" style="margin-top:10px">${ui.icon('send', 15)} Kirim sekarang</button>
          </form>
        </div>` : ''}
        <p class="small muted" style="margin:10px 0 0">Pengaturan yang sama juga bisa diubah cepat di
          <a href="${base}/admin/integrasi/whatsapp/template">WhatsApp → Template Pesan → Otomatis Kirim</a>.</p>
      </div></section>
  </div>`;

  return ui.layoutAdmin(res, {
    title: 'Otomatis Kirim',
    subtitle: 'Master Data · aturan pesan otomatis ke pelanggan, grup & teknisi',
    body
  });
}

r.get('/master/otomatis-kirim', auth.guard('master'), (req, res) => {
  res.send(halamanOtomatisKirim(res, { query: req.query, flashErr: req.query.err || '' }));
});

r.post('/master/otomatis-kirim', auth.guard('master'), (req, res) => {
  const wo = require('../lib/wa-otomatis');
  const out = wo.simpan(req.body || {});
  auth.audit(req, out.ok ? (req.body.id ? 'ubah otomatis kirim' : 'tambah otomatis kirim') : 'ubah otomatis kirim gagal',
    'wa_otomatis', out.id || null, out.message);
  const kembali = req.body.id ? `/admin/master/otomatis-kirim?edit=${req.body.id}` : '/admin/master/otomatis-kirim';
  auth.go(res, out.ok ? '/admin/master/otomatis-kirim' : kembali, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/master/otomatis-kirim/:id(\\d+)/hapus', auth.guard('master'), (req, res) => {
  const wo = require('../lib/wa-otomatis');
  const out = wo.hapus(req.params.id);
  auth.audit(req, 'hapus otomatis kirim', 'wa_otomatis', req.params.id, out.message);
  auth.go(res, '/admin/master/otomatis-kirim', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/master/otomatis-kirim/:id(\\d+)/kirim', auth.guard('master'), async (req, res) => {
  const wo = require('../lib/wa-otomatis');
  let out;
  try {
    out = await wo.kirimSekarang(req.params.id, {
      pelangganId: util.toInt(req.body.pelanggan_id) || 0,
      nomor: String(req.body.nomor || '').trim(),
      teknisiId: util.toInt(req.body.teknisi_id) || 0
    });
  } catch (err) {
    out = { ok: false, message: 'Gagal mengirim: ' + err.message };
  }
  util.logIntegrasi('notifikasi', 'uji otomatis kirim', out.ok ? 'ok' : 'gagal', out.message, String(req.params.id), 0);
  auth.audit(req, 'uji otomatis kirim', 'wa_otomatis', req.params.id, out.message);
  auth.go(res, '/admin/master/otomatis-kirim', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.get('/master', auth.guard('master'), (req, res) => {
  const tabel = TABLES[req.query.tabel] ? req.query.tabel : 'paket';
  const conf = TABLES[tabel];
  const edit = req.query.edit ? db.prepare(`SELECT * FROM ${tabel} WHERE id=?`).get(req.query.edit) : null;
  let rows = [];
  try { rows = db.prepare(`SELECT * FROM ${tabel} ORDER BY ${conf.order || 'id'}`).all(); } catch (e) { rows = db.prepare(`SELECT * FROM ${tabel} ORDER BY id`).all(); }
  const body = `
  ${tabsMaster(tabel, res.locals.base)}
  <div class="alert info" style="margin-bottom:14px">${ui.icon('info', 17)}
    <span>Semua daftar pilihan pada menu dashboard diatur di sini dan bisa <strong>ditambah / diubah / dihapus</strong>:
      kategori Kas &amp; Transaksi, topik Lapor Gangguan, alasan Hapus Pelanggan, departemen &amp; jabatan karyawan,
      tipe Mutasi Stok, paket, status, media koneksi, bank, metode bayar, kategori/brand/model/satuan/gudang barang.
      Tipe transaksi stok (mutasi) punya halaman sendiri:
      <a href="${res.locals.base}/admin/master/mutasi-stok">Mutasi Stok (Transaksi)</a>.</span></div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>${ui.esc(conf.label)}</h2><p>${ui.esc(conf.desc || '')} · ${rows.length} data</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'ID', cls: 'num' }, ...conf.fields.filter(f => f.type !== 'textarea').map(f => ({ label: f.label })), { label: '', cls: 'act-cell' }],
        rows.map(row => ({ cells: [{ html: row.id, cls: 'num' },
          ...conf.fields.filter(f => f.type !== 'textarea').map(f => {
            let v = row[f.name];
            if (f.type === 'checkbox') return { html: v ? ui.badge('ya', 'green') : ui.badge('tidak', 'slate') };
            if (f.name === 'warna') return { html: ui.badge(v || '-', v || 'slate') };
            if (f.type === 'select') { const o = optsFor(f).find(x => String(x[0]) === String(v)); v = o ? o[1] : v; }
            if (f.type === 'money') return { html: ui.rp(v), cls: 'num' };
            return { html: ui.esc(v == null || v === '' ? '-' : v) };
          }),
          { html: `<div class="acts"><a class="act" href="${res.locals.base}/admin/master?tabel=${tabel}&edit=${row.id}" title="Edit">${ui.icon('edit', 15)}</a>
            <form method="post" action="${res.locals.base}/admin/master/${tabel}/${row.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="act danger" data-confirm="Hapus data ini?">${ui.icon('trash', 15)}</button></form></div>`, cls: 'act-cell' }
        ] })), { empty: `Belum ada data ${conf.label}.` })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>${edit ? 'Edit' : 'Tambah'} ${ui.esc(conf.label)}</h2></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/master/${tabel}">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">${edit ? `<input type="hidden" name="id" value="${edit.id}">` : ''}
        <div class="form-grid">${conf.fields.map(f => renderField(f, edit)).join('')}</div>
        <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 15)} Simpan</button>
          ${edit ? `<a class="btn btn-ghost" href="${res.locals.base}/admin/master?tabel=${tabel}">Batal</a>` : ''}</div>
      </form></div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Master Data', subtitle: conf.label, body }));
});

/* ================================================== TRANSAKSI STOK (header + item)
 *
 * Halaman **Master Data → Mutasi Stok (Transaksi)**: membuat satu dokumen
 * transaksi stok berisi BANYAK item, memilih **Tipe mutasi MANUAL** (master
 * `tipe_mutasi`; arah masuk/keluar), lalu mengedit & menghapusnya. Semua efek
 * stok memakai `lib/stok-transaksi.js` (stok + `stok_mutasi` dalam satu jalur).
 */

/** Satu baris item pada form (dipakai untuk baris kosong & baris lama). */
function barisItem(items, b = {}, idx = 0) {
  const pilihan = ['<option value="">— pilih barang —</option>'].concat(
    items.map(i => `<option value="${i.id}"${String(b.item_id) === String(i.id) ? ' selected' : ''}>
      ${ui.esc(i.kode)} — ${ui.esc(i.nama)} (stok ${ui.num(i.stok, 2)} ${ui.esc(i.satuan || '')})</option>`)
  ).join('');
  return `<tr class="trx-row" data-baris="${idx}">
    <td class="num kecil">${idx + 1}</td>
    <td><select class="input input-sm" name="item_id" data-trx-item>${pilihan}</select></td>
    <td><input class="input input-sm" type="number" step="0.01" min="0.01" name="jumlah"
      value="${b.jumlah == null ? '' : ui.esc(b.jumlah)}" placeholder="0" data-trx-jumlah></td>
    <td><input class="input input-sm" name="ket" value="${ui.esc(b.keterangan || '')}" placeholder="keterangan baris (opsional)"></td>
    <td class="act-cell"><button class="act danger" type="button" data-trx-hapus title="Hapus baris">${ui.icon('trash', 15)}</button></td>
  </tr>`;
}

function halamanMutasiStok(res, opts = {}) {
  const base = res.locals.base;
  const editId = util.toInt(opts.edit) || 0;
  const lama = editId ? stokTrx.ambil(editId) : null;
  const q = String(opts.q || '').trim();
  const filterTipe = String(opts.tipe || '').trim();
  const dari = String(opts.dari || '').trim();
  const sampai = String(opts.sampai || '').trim();
  const daftar = stokTrx.daftar({ q, tipe: filterTipe, dari, sampai });
  const ring = stokTrx.ringkas();
  const tipe = stokTrx.daftarTipe({ aktifSaja: false });
  const tipeAktif = tipe.filter(t => Number(t.aktif));
  const items = db.prepare(`SELECT i.id, i.kode, i.nama, i.stok, s.nama AS satuan FROM inventaris_item i
    LEFT JOIN satuan s ON s.id = i.satuan_id ORDER BY i.nama`).all();
  const gudang = db.prepare('SELECT id, nama FROM gudang ORDER BY nama').all();

  /* Baris form: dari transaksi lama, atau 3 baris kosong untuk transaksi baru. */
  const barisLama = lama && lama.items.length ? lama.items : [{}, {}, {}];
  const d = lama || {};
  const arahTerpilih = String(d.arah || '');

  const body = `
  ${ui.flashHtml(res.locals.flash)}
  ${tabsMaster('mutasi-stok', base)}
  <div class="dash-bar" style="margin-bottom:14px">
    <span class="small muted">Satu transaksi = satu dokumen berisi banyak item. Tipe transaksi bersumber dari
      <a href="${base}/admin/master?tabel=tipe_mutasi">Tipe Mutasi Stok</a> (bisa ditambah/ubah/hapus).</span>
    <div class="row" style="gap:6px;flex-wrap:wrap">
      <a class="btn btn-ghost btn-sm" href="${base}/admin/inventaris/mutasi">${ui.icon('refresh', 14)} Mutasi Stok (inventaris)</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/master?tabel=tipe_mutasi">${ui.icon('tag', 14)} Tipe Mutasi</a>
    </div>
  </div>

  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Transaksi stok', ui.num(ring.transaksi), { icon: 'refresh', color: '#0ea5e9', foot: `${ui.num(ring.baris)} baris item` })}
    ${ui.statCard('Transaksi masuk', ui.num(ring.masuk), { icon: 'arrowDown', color: '#22c55e', foot: 'menambah stok' })}
    ${ui.statCard('Transaksi keluar', ui.num(ring.keluar), { icon: 'arrowUp', color: '#ef4444', foot: 'mengurangi stok' })}
    ${ui.statCard('Total kuantitas', ui.num(ring.totalQty, 2), { icon: 'box', color: '#8b5cf6', foot: `${ui.num(ring.tipe)} tipe aktif` })}
  </div>

  <div class="grid-3">
    <section class="card span-2">
      <header class="card-head"><div><h2>Daftar Transaksi Stok</h2><p>${daftar.length} transaksi</p></div></header>
      <div class="card-body">
        <form method="get" action="${base}/admin/master/mutasi-stok" class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:12px">
          <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nomor / keterangan / ref…" style="min-width:190px">
          <select class="input" name="tipe" data-autosubmit style="min-width:150px">
            <option value="">Semua tipe</option>
            ${tipe.map(t => `<option value="${t.id}"${String(filterTipe) === String(t.id) ? ' selected' : ''}>${ui.esc(t.nama)}</option>`).join('')}
          </select>
          <input class="input" type="date" name="dari" value="${ui.esc(dari)}" title="Dari tanggal">
          <input class="input" type="date" name="sampai" value="${ui.esc(sampai)}" title="Sampai tanggal">
          <button class="btn btn-ghost btn-sm" type="submit">${ui.icon('filter', 14)} Filter</button>
          <a class="btn btn-ghost btn-sm" href="${base}/admin/master/mutasi-stok">Reset</a>
        </form>
        ${ui.tabel([
    { label: '', cls: 'num' }, { label: 'Nomor / tanggal' }, { label: 'Tipe' }, { label: 'Item', cls: 'num' },
    { label: 'Total qty', cls: 'num' }, { label: 'Gudang' }, { label: 'Keterangan' }, { label: '', cls: 'act-cell' }
  ], daftar.map(x => ({
    cells: [
      { html: `<span class="mono small">#${x.id}</span>`, cls: 'num' },
      {
        html: `<a class="mono" href="${base}/admin/master/mutasi-stok?edit=${x.id}"><strong>${ui.esc(x.nomor)}</strong></a>
          <span class="sub">${ui.tgl(x.tanggal)}</span>`
      },
      {
        html: `${ui.badge(x.arah === 'keluar' ? 'Keluar (−)' : 'Masuk (+)', x.arah === 'keluar' ? 'red' : 'green')}
          <span class="sub">${ui.esc(x.tipe_nama || '-')}</span>`
      },
      { html: ui.num(x.jumlah_baris), cls: 'num' },
      { html: `<strong>${ui.num(x.total_qty, 2)}</strong>`, cls: 'num' },
      { html: ui.esc(x.gudang_nama || '-') },
      {
        html: `${ui.esc(x.keterangan || '-')}
          <span class="sub">${x.petugas ? `petugas ${ui.esc(x.petugas)} · ` : ''}${ui.esc(x.ref || '')} · oleh ${ui.esc(x.user_nama || '-')}</span>`
      },
      {
        html: `<div class="acts">
          <a class="act" href="${base}/admin/master/mutasi-stok?edit=${x.id}" title="Edit transaksi">${ui.icon('edit', 15)}</a>
          <form method="post" action="${base}/admin/master/mutasi-stok/${x.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" type="submit" title="Hapus transaksi"
              data-confirm="Hapus transaksi ${ui.esc(x.nomor)}? Stok ${ui.num(x.jumlah_baris)} item akan dikembalikan ke kondisi sebelum transaksi.">${ui.icon('trash', 15)}</button>
          </form></div>`, cls: 'act-cell'
      }
    ]
  })), { empty: 'Belum ada transaksi stok. Buat di form sebelah.' })}
      </div>
    </section>

    <section class="card" id="form-transaksi">
      <header class="card-head"><div><h2>${lama ? `Edit ${ui.esc(lama.nomor)}` : 'Buat Transaksi Stok'}</h2>
        <p>${lama ? 'Mengubah transaksi akan menyesuaikan stok otomatis' : 'Header + item transaksi'}</p></div>
        ${lama ? ui.badge('edit', 'amber') : ui.badge('baru', 'sky')}</header>
      <div class="card-body">
        <form method="post" action="${base}/admin/master/mutasi-stok" id="form-trx">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          ${lama ? `<input type="hidden" name="id" value="${lama.id}">` : `<input type="hidden" name="nomor" value="${ui.esc(stokTrx.nomorBerikut())}">`}
          <div class="stack">
            ${ui.fldRaw('Nomor transaksi',
    `<div class="row" style="gap:6px"><input class="input" value="${ui.esc(lama ? lama.nomor : stokTrx.nomorBerikut())}" readonly style="flex:1">
      <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:var(--accent)">otomatis</span></div>`,
    'Nomor dibuat otomatis (boleh diubah dari daftar bila perlu lewat judul).')}
            ${ui.fld('Tanggal', ui.input('tanggal', lama ? lama.tanggal : ui.today(), { type: 'date', required: true }))}
            ${ui.fldRaw('Tipe mutasi <span class="req">*</span>',
    `<select class="input" name="tipe_id" id="f-trx-tipe" required>
      <option value="">— pilih tipe —</option>
      ${tipeAktif.map(t => `<option value="${t.id}" data-arah="${ui.esc(t.arah)}"
        ${String(d.tipe_id || '') === String(t.id) ? ' selected' : ''}>${ui.esc(t.nama)} · ${ui.esc(t.arah === 'keluar' ? 'keluar (−)' : 'masuk (+)')}</option>`).join('')}
    </select>`, `Tipe manual: tambah/ubah di <a href="${base}/admin/master?tabel=tipe_mutasi">Tipe Mutasi Stok</a>.`)}
            ${ui.fld('Arah stok', ui.select('arah', [['', 'Ikuti tipe'], ['masuk', 'Masuk (+) menambah stok'], ['keluar', 'Keluar (−) mengurangi stok']], arahTerpilih),
    'Kosongkan untuk mengikuti arah tipe; pilih manual bila perlu menimpa.')}
            ${ui.fld('Gudang', ui.select('gudang_id', gudang.map(g => [g.id, g.nama]), lama ? lama.gudang_id : '', { placeholder: '—' }))}
            ${ui.fld('Referensi', ui.input('ref', lama ? lama.ref : '', { placeholder: 'no. PO / surat jalan' }))}
            ${ui.fld('Petugas', ui.input('petugas', lama ? lama.petugas : '', { placeholder: 'yang menyerahkan / mengambil' }))}
            ${ui.fld('Keterangan', ui.input('keterangan', lama ? lama.keterangan : '', {}))}
          </div>

          <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 6px">Item transaksi</h4>
          <div class="table-wrap">
            <table class="table table-compact" id="tabel-trx">
              <thead><tr><th class="num">#</th><th>Barang</th><th>Jumlah</th><th>Keterangan</th><th></th></tr></thead>
              <tbody data-trx-body>
                ${barisLama.map((b, i) => barisItem(items, b, i)).join('')}
              </tbody>
            </table>
          </div>
          <div class="row between" style="margin-top:10px;gap:8px;flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm" type="button" data-trx-tambah>${ui.icon('plus', 14)} Tambah baris</button>
            <span class="small muted">Total kuantitas: <strong data-trx-total>0</strong></span>
          </div>

          <div class="form-actions" style="margin-top:14px">
            <button class="btn btn-primary">${ui.icon('check', 16)} ${lama ? 'Simpan perubahan' : 'Simpan transaksi'}</button>
            ${lama ? `<a class="btn btn-ghost" href="${base}/admin/master/mutasi-stok">Batal</a>` : ''}
          </div>
          <p class="small muted" style="margin:10px 0 0">Stok setiap barang langsung disesuaikan dan tercatat di
            <a href="${base}/admin/inventaris/mutasi">Mutasi Stok</a> &amp; Kartu Stok. Mengedit/menghapus transaksi
            otomatis mengembalikan stok lama terlebih dahulu.</p>
        </form>
      </div>
    </section>
  </div>

  ${lama ? `<section class="card" style="margin-top:16px">
    <header class="card-head"><div><h2>Jejak Mutasi Transaksi ${ui.esc(lama.nomor)}</h2>
      <p>${lama.items.length} baris item · tercatat di stok_mutasi</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Barang' }, { label: 'Jumlah', cls: 'num' }, { label: 'Tipe' }, { label: 'Tanggal' }, { label: 'Dicatat oleh' }],
    stokTrx.mutasiTransaksi(lama.id).map(m => ({
      cells: [
        { html: `${ui.esc(m.barang)}<span class="sub mono">${ui.esc(m.kode_barang || '')}</span>` },
        { html: `${m.tipe === 'keluar' ? '−' : '+'}${ui.num(m.jumlah, 2)}`, cls: 'num' },
        { html: ui.badge(m.tipe, m.tipe === 'keluar' ? 'red' : 'green') },
        { html: ui.tgl(m.tanggal) }, { html: ui.esc(m.user_nama || '-') }
      ]
    })), { empty: 'Belum ada jejak mutasi untuk transaksi ini.' })}
    </div></section>` : ''}`;

  res.send(ui.layoutAdmin(res, {
    title: 'Master Data — Mutasi Stok',
    subtitle: lama ? `Edit ${lama.nomor}` : 'Transaksi stok, item transaksi & tipe manual',
    body,
    script: `<script src="${base}/assets/js/master-mutasi.js?v=${res.locals.assetVersion}"></script>`
  }));
}

r.get('/master/mutasi-stok', auth.guard('master'), (req, res) => {
  halamanMutasiStok(res, {
    edit: req.query.edit, q: req.query.q, tipe: req.query.tipe, dari: req.query.dari, sampai: req.query.sampai
  });
});

r.post('/master/mutasi-stok', auth.guard('master'), (req, res) => {
  const b = req.body || {};
  const daftarItem = [].concat(b.item_id == null ? [] : b.item_id);
  const daftarJumlah = [].concat(b.jumlah == null ? [] : b.jumlah);
  const daftarKet = [].concat(b.ket == null ? [] : b.ket);
  const items = daftarItem.map((id, i) => ({
    item_id: id, jumlah: daftarJumlah[i], keterangan: daftarKet[i]
  }));
  const out = stokTrx.simpan({
    id: util.toInt(b.id) || 0, tanggal: b.tanggal, tipe_id: util.toInt(b.tipe_id),
    arah: b.arah, gudang_id: util.toInt(b.gudang_id), ref: b.ref,
    keterangan: b.keterangan, petugas: b.petugas, items
  }, { aktor: req.user ? req.user.nama : 'sistem' });
  const balik = out.ok && b.id ? `/admin/master/mutasi-stok?edit=${b.id}` : '/admin/master/mutasi-stok';
  if (!out.ok) {
    return auth.go(res, b.id ? `/admin/master/mutasi-stok?edit=${b.id}` : '/admin/master/mutasi-stok', '', out.message);
  }
  auth.audit(req, b.id ? 'ubah transaksi stok' : 'buat transaksi stok', 'stok_transaksi', out.id,
    `${out.nomor} · ${out.tipe} · ${out.perubahan.map(p => `${p.item} ${p.delta > 0 ? '+' : ''}${p.delta}`).join(', ')}`);
  auth.go(res, '/admin/master/mutasi-stok', out.message + (balik.includes('edit') ? '' : ''));
});

r.post('/master/mutasi-stok/:id(\\d+)/hapus', auth.guard('master'), (req, res) => {
  const out = stokTrx.hapus(req.params.id, { aktor: req.user ? req.user.nama : 'sistem' });
  if (!out.ok) return auth.go(res, '/admin/master/mutasi-stok', '', out.message);
  auth.audit(req, 'hapus transaksi stok', 'stok_transaksi', req.params.id, out.nomor);
  auth.go(res, '/admin/master/mutasi-stok', out.message);
});

r.post('/master/:tabel', auth.guard('master'), (req, res) => {
  const tabel = req.params.tabel;
  const conf = TABLES[tabel];
  if (!conf) return auth.go(res, '/admin/master', '', 'Tabel master tidak dikenal.');
  const b = req.body;
  const cols = []; const vals = [];
  for (const f of conf.fields) {
    let v = b[f.name];
    if (f.type === 'checkbox') v = v ? 1 : 0;
    else if (f.type === 'number' || f.type === 'money') v = util.toNum(v);
    else v = v == null ? '' : String(v);
    if (f.required && (v === '' || v == null)) return auth.go(res, `/admin/master?tabel=${tabel}`, '', `${f.label} wajib diisi.`);
    cols.push(f.name); vals.push(v);
  }
  /* Tolak data ganda: nama/kode yang sama pada tabel master yang sama
     (mis. dua paket bernama sama, dua metode pembayaran berkode sama). */
  /* Master SHIFT: jam WAJIB sah. Dulu nilai seperti “09.00” lolos dan membuat
     halaman Absensi error 500 (“Cannot read properties of null (reading
     'jamPulang')”). Sekarang dinormalkan ke HH:MM, dan nilai yang tidak bisa
     dibaca ditolak dengan pesan yang jelas. */
  if (tabel === 'shift') {
    for (const [nama, label] of [['jam_masuk', 'Jam masuk'], ['jam_pulang', 'Jam pulang']]) {
      const i = cols.indexOf(nama);
      if (i < 0) continue;
      const asli = vals[i];
      const normal = require('../lib/absensi').normalJam(asli);
      if (!normal) {
        return auth.go(res, `/admin/master?tabel=shift${b.id ? `&edit=${b.id}` : ''}`, '',
          `${label} “${asli}” tidak dikenali. Gunakan format 24 jam, cth. 08:00 atau 21:30.`);
      }
      vals[i] = normal;
    }
  }

  const duplikat = require('../lib/duplikat');
  const isian = {};
  for (const f of conf.fields) isian[f.name] = b[f.name];
  const bentrok = duplikat.periksa(tabel, isian, { id: util.toInt(b.id) || 0 });
  if (bentrok) {
    return auth.go(res, `/admin/master?tabel=${tabel}${b.id ? `&edit=${b.id}` : ''}`, '', bentrok.pesan, bentrok.href);
  }
  try {
    if (b.id) {
      db.prepare(`UPDATE ${tabel} SET ${cols.map(c => `${c}=?`).join(', ')} WHERE id=?`).run(...vals, b.id);
      auth.audit(req, 'ubah master', tabel, b.id, conf.label);
    } else {
      const info = db.prepare(`INSERT INTO ${tabel} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...vals);
      auth.audit(req, 'tambah master', tabel, info.lastInsertRowid, conf.label);
    }
  } catch (err) {
    return auth.go(res, `/admin/master?tabel=${tabel}`, '', 'Gagal menyimpan: ' + err.message);
  }
  auth.go(res, `/admin/master?tabel=${tabel}`, 'Data tersimpan.');
});

r.post('/master/:tabel/:id/hapus', auth.guard('master'), (req, res) => {
  const tabel = req.params.tabel;
  if (!TABLES[tabel]) return auth.go(res, '/admin/master', '', 'Tabel master tidak dikenal.');
  if (GUARD_CUST[tabel]) {
    const tolak = GUARD_CUST[tabel](req.params.id);
    if (tolak) return auth.go(res, `/admin/master?tabel=${tabel}`, '', tolak);
  }
  const guard = GUARD[tabel];
  if (guard) {
    const [ref, pesan] = guard;
    const [tbl, col] = ref.split(':');
    const n = db.prepare(`SELECT COUNT(*) AS c FROM ${tbl} WHERE ${col}=?`).get(req.params.id).c;
    if (n) return auth.go(res, `/admin/master?tabel=${tabel}`, '', pesan);
  }
  db.prepare(`DELETE FROM ${tabel} WHERE id=?`).run(req.params.id);
  auth.audit(req, 'hapus master', tabel, req.params.id, '');
  auth.go(res, `/admin/master?tabel=${tabel}`, 'Data dihapus.');
});

module.exports = r;

'use strict';

/**
 * **Otomatis Kirim** — aturan pesan otomatis ke pelanggan/grup/teknisi.
 *
 * Dulu daftar kejadiannya di-hardcode di `routes/wa-template.js` (konstanta
 * `OTOMATIS`) sehingga admin tidak bisa menambah/menghapus aturan. Sekarang
 * satu baris tabel **`wa_otomatis`** = satu aturan, dikelola di
 * **Master Data → Otomatis Kirim** (tambah / edit / hapus) dan bisa diatur
 * juga dari halaman Template Pesan (centang + template + tujuan).
 *
 * Dua jenis baris:
 *   • **bawaan** (`bawaan = 1`) — disediakan aplikasi dan dipanggil kode pada
 *     kejadian tertentu. Nama/template/tujuan/statusnya boleh diubah, tetapi
 *     **tidak boleh dihapus** (kode aplikasi masih memanggil kodenya).
 *   • **tambahan** (`bawaan = 0`) — dibuat admin. Setiap kali pemicunya terjadi,
 *     `jalankanTambahan()` mengirim pesan ini ke sasaran yang dipilih
 *     (pelanggan/grup/teknisi) memakai template yang ditentukan.
 *
 * Aturan tambahan TIDAK mengubah aturan bawaan: keduanya bisa aktif bersamaan.
 */

const { db, nowISO, getSetting, setSetting } = require('../db');

/** Kode aturan: huruf kecil, angka, garis bawah; diawali huruf. */
function kodeSah(kode) {
  return /^[a-z][a-z0-9_]{1,39}$/.test(String(kode || ''));
}

const SASARAN = {
  pelanggan: 'Nomor pelanggan',
  grup: 'Grup WhatsApp (tujuan)',
  teknisi: 'Teknisi / petugas',
  keduanya: 'Pelanggan + Grup'
};

/**
 * **Pemicu** = kejadian nyata yang benar-benar dipancarkan aplikasi. Hanya
 * pemicu di daftar ini yang bisa memicu pengiriman otomatis; `manual` khusus
 * untuk pesan yang dikirim lewat tombol “Kirim sekarang”.
 */
const PEMICU = [
  ['tagihan_baru', 'Tagihan baru dibuat (invoice terbit)'],
  ['pelanggan_baru', 'Pelanggan baru ditambahkan'],
  ['layanan_baru', 'Layanan baru aktif'],
  ['pembayaran_diterima', 'Pembayaran diterima (manual/admin)'],
  ['pembayaran_gateway', 'Pembayaran diterima dari payment gateway'],
  ['isolir', 'Layanan diisolir'],
  ['tanya_isolir_2bulan', 'Tanya isolir (menunggak > 2 bulan)'],
  ['ulang_tahun', 'Ulang tahun pelanggan'],
  ['pengingat', 'Pengingat sebelum jatuh tempo (H-N)'],
  ['jatuh_tempo', 'Pada hari jatuh tempo'],
  ['tiket_baru', 'Tiket baru dibuat'],
  ['tiket_update', 'Tiket diperbarui / diproses'],
  ['tiket_selesai', 'Tiket selesai'],
  ['pendaftar_baru', 'Pendaftaran baru dari website'],
  ['lapor_gangguan', 'Laporan gangguan dari website'],
  ['berhenti_langganan', 'Berhenti langganan'],
  ['gangguan_otomatis', 'Gangguan otomatis terdeteksi sistem'],
  ['monitoring_server', 'Monitoring server (router tidak terhubung)'],
  ['gangguan_corporate', 'Gangguan pelanggan CORPORATE (SLA ≤ 2 jam)'],
  ['reset_password', 'Reset kata sandi akun pelanggan'],
  ['absensi', 'Absensi & jadwal kerja karyawan (grup absensi)'],
  ['pengumuman', 'Pengumuman / broadcast'],
  ['manual', 'Hanya lewat tombol “Kirim sekarang” (tanpa pemicu otomatis)']
];

function labelPemicu(kode) {
  const row = PEMICU.find(p => p[0] === String(kode || ''));
  return row ? row[1] : kode;
}

function pemicuSah(kode) {
  return PEMICU.some(p => p[0] === String(kode || ''));
}

function daftar(opsi = {}) {
  let sql = 'SELECT * FROM wa_otomatis';
  const params = [];
  const where = [];
  if (opsi.aktifSaja === true) where.push('aktif = 1');
  if (opsi.pemicu) { where.push('pemicu = ?'); params.push(String(opsi.pemicu)); }
  if (opsi.bawaan === 1) where.push('bawaan = 1');
  if (opsi.bawaan === 0) where.push('bawaan = 0');
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY urutan, kode';
  try { return db.prepare(sql).all(...params); } catch (e) { return []; }
}

function ambil(id) {
  return db.prepare('SELECT * FROM wa_otomatis WHERE id = ?').get(Number(id) || 0) || null;
}

function perKode(kode) {
  return db.prepare('SELECT * FROM wa_otomatis WHERE kode = ?').get(String(kode || '')) || null;
}

/**
 * Apakah aturan ini aktif?
 *
 * Tabel `wa_otomatis` adalah **sumber kebenaran**; bila barisnya belum ada
 * (mis. kejadian dibaca kode sebelum seed), dipakai setting lama
 * `wa.otomatis.<kode>` supaya perilaku instalasi lama tidak berubah.
 */
function aktif(kode) {
  const row = perKode(kode);
  if (row) return Number(row.aktif) === 1;
  return getSetting(`wa.otomatis.${kode}`, '0') === '1';
}

/** Template yang dipakai untuk sebuah kejadian (row → setting → bawaan). */
function template(kode, bawaan = '') {
  const row = perKode(kode);
  const dariRow = row ? String(row.template || '').trim() : '';
  if (dariRow) return dariRow;
  const dariSetting = String(getSetting(`wa.tpl.${kode}`, '') || '').trim();
  if (dariSetting) return dariSetting;
  return String(bawaan || kode || '').trim();
}

/** Tujuan grup untuk sebuah kejadian (row → setting → bawaan). */
function tujuan(kode, bawaan = 'semua') {
  const row = perKode(kode);
  const dariRow = row ? String(row.tujuan || '').trim() : '';
  if (dariRow) return dariRow;
  const dariSetting = String(getSetting(`wa.tujuan.${kode}`, '') || '').trim();
  return dariSetting || String(bawaan || 'semua');
}

/** Daftar [kode, nama] untuk halaman Template Pesan (urut urutan). */
function pasangan() {
  return daftar().map(r => [r.kode, r.nama || r.kode]);
}

/**
 * Simpan aturan (tambah / ubah).
 * @param {{id?:number, kode?:string, nama?:string, pemicu?:string, sasaran?:string,
 *          tujuan?:string, template?:string, aktif?:string|number, keterangan?:string,
 *          urutan?:string|number, dariForm?:boolean}} b
 */
function simpan(b = {}) {
  const id = Number(b.id) || 0;
  const lama = id ? ambil(id) : null;
  if (id && !lama) return { ok: false, message: 'Aturan Otomatis Kirim tidak ditemukan.' };

  const kode = String(b.kode == null ? (lama ? lama.kode : '') : b.kode).trim().toLowerCase();
  const nama = String(b.nama == null ? (lama ? lama.nama : '') : b.nama).trim().slice(0, 140);

  /* Kode bawaan TETAP: dipanggil langsung oleh kode aplikasi. */
  if (lama && Number(lama.bawaan) === 1 && kode !== String(lama.kode)) {
    return { ok: false, message: `Kode aturan bawaan “${lama.kode}” tidak bisa diubah (hanya nama & pengaturannya).` };
  }
  if (!lama) {
    if (!kodeSah(kode)) {
      return {
        ok: false,
        message: 'Kode aturan 2–40 karakter: huruf kecil, angka, garis bawah; diawali huruf. Contoh: pengingat_akhir_bulan'
      };
    }
    if (perKode(kode)) return { ok: false, message: `Kode aturan “${kode}” sudah dipakai. Gunakan kode lain.` };
  }
  if (!nama) return { ok: false, message: 'Nama aturan wajib diisi (tampil di daftar Otomatis Kirim).' };

  const pemicu = String(b.pemicu == null ? (lama ? lama.pemicu : 'manual') : b.pemicu).trim();
  if (!pemicuSah(pemicu)) {
    return { ok: false, message: `Pemicu “${pemicu}” tidak dikenal. Pilih salah satu dari daftar pemicu yang tersedia.` };
  }
  const sasaran = Object.prototype.hasOwnProperty.call(SASARAN, String(b.sasaran))
    ? String(b.sasaran)
    : (lama ? lama.sasaran : 'grup');
  const tujuanKode = String(b.tujuan == null ? (lama ? lama.tujuan : 'semua') : b.tujuan).trim() || 'semua';
  const templateKode = String(b.template == null ? (lama ? lama.template : '') : b.template).trim().slice(0, 60);
  const keterangan = String(b.keterangan == null ? (lama ? lama.keterangan : '') : b.keterangan).slice(0, 400);
  const urutan = Math.max(0, Math.min(9999, parseInt(b.urutan, 10) || (lama ? Number(lama.urutan) || 900 : 900)));
  /* Checkbox yang tidak dicentang tidak dikirim browser — dari form, field yang
     tidak ada berarti admin MEMATIKAN aturannya. */
  const dariForm = b.dariForm !== false;
  const aktifBaru = b.aktif == null
    ? (dariForm ? 0 : (lama ? Number(lama.aktif) : 0))
    : (String(b.aktif) === '1' ? 1 : 0);

  if (lama) {
    db.prepare(`UPDATE wa_otomatis SET nama=?, pemicu=?, sasaran=?, tujuan=?, template=?, aktif=?, keterangan=?, urutan=?
      WHERE id=?`).run(nama, pemicu, sasaran, tujuanKode, templateKode, aktifBaru, keterangan, urutan, lama.id);
    /* Samakan setting lama supaya halaman Template Pesan & kode lama konsisten. */
    setSetting(`wa.otomatis.${lama.kode}`, aktifBaru ? '1' : '0');
    return { ok: true, id: lama.id, message: `Aturan “${nama}” diperbarui (${aktifBaru ? 'aktif' : 'nonaktif'}).` };
  }
  const info = db.prepare(`INSERT INTO wa_otomatis
    (kode, nama, pemicu, sasaran, tujuan, template, aktif, keterangan, urutan, bawaan, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,0,?)`).run(kode, nama, pemicu, sasaran, tujuanKode, templateKode,
    aktifBaru, keterangan, urutan, nowISO());
  setSetting(`wa.otomatis.${kode}`, aktifBaru ? '1' : '0');
  return { ok: true, id: Number(info.lastInsertRowid), message: `Aturan “${nama}” ditambahkan (${aktifBaru ? 'aktif' : 'nonaktif'}).` };
}

/** Hapus aturan. Aturan BAWAAN selalu ditolak (nonaktifkan saja). */
function hapus(id) {
  const row = ambil(id);
  if (!row) return { ok: false, message: 'Aturan tidak ditemukan.' };
  if (Number(row.bawaan) === 1) {
    return {
      ok: false,
      message: `“${row.nama}” adalah aturan BAWAAN yang dipanggil kode aplikasi — tidak bisa dihapus. `
        + 'Nonaktifkan saja bila tidak ingin dikirim.'
    };
  }
  db.prepare('DELETE FROM wa_otomatis WHERE id = ?').run(row.id);
  /* Setting lama ikut dibersihkan supaya tidak “hidup kembali”. */
  const { db: _d } = require('../db');
  try { _d.prepare('DELETE FROM settings WHERE key = ?').run(`wa.otomatis.${row.kode}`); } catch (e) { /* opsional */ }
  return { ok: true, message: `Aturan “${row.nama}” dihapus.` };
}

/* ------------------------------------------------------------------ kirim */

/**
 * Kirim SEMUA aturan **tambahan** yang aktif untuk sebuah pemicu.
 *
 * Dipanggil oleh fungsi event di `lib/notif.js` (setelah pesan bawaan dikirim)
 * sehingga aturan yang dibuat admin di Master Data benar-benar terkirim.
 * Kegagalan satu aturan tidak menghentikan aturan lain.
 *
 * @param {string} pemicu kunci kejadian (lihat PEMICU)
 * @param {object} ctx konteks variabel (`notif.konteksPelanggan(...)` dsb.)
 * @param {{ref?:string, kejadian?:string}} [opsi]
 * @returns {Promise<{dikirim:number, dilewati:number, hasil:Array}>}
 */
async function jalankanTambahan(pemicu, ctx = {}, opsi = {}) {
  const aturan = daftar({ aktifSaja: true, bawaan: 0 }).filter(r => String(r.pemicu) === String(pemicu));
  const hasil = [];
  if (!aturan.length) return { dikirim: 0, dilewati: 0, hasil };
  const notif = require('./notif');
  const refDasar = String(opsi.ref || `${pemicu}-${Date.now()}`);
  let dikirim = 0;
  let dilewati = 0;

  for (const r of aturan) {
    const kodeTpl = String(r.template || '').trim();
    if (!kodeTpl) { hasil.push({ kode: r.kode, ok: false, message: 'Template belum dipilih.' }); dilewati++; continue; }
    const ref = `${refDasar}-${r.kode}`;
    try {
      if (r.sasaran === 'pelanggan' || r.sasaran === 'keduanya') {
        const nomor = ctx.pelanggan && ctx.pelanggan.telepon;
        if (!nomor) {
          hasil.push({ kode: r.kode, ke: 'pelanggan', ok: false, message: 'Pelanggan tidak punya nomor telepon.' });
          dilewati++;
        } else {
          const out = await notif.keNomor(nomor, kodeTpl, ctx, {
            ref, tujuanAkun: 'pengumuman', kejadian: opsi.kejadian || pemicu
          });
          hasil.push({ kode: r.kode, ke: 'pelanggan', ok: !!out.ok, message: out.message });
          if (out.ok) dikirim++;
        }
      }
      if (r.sasaran === 'grup' || r.sasaran === 'keduanya') {
        const out = await notif.keGrup(kodeTpl, ctx, {
          ref, tujuan: r.tujuan || 'semua', kejadian: opsi.kejadian || pemicu
        });
        hasil.push({ kode: r.kode, ke: 'grup', ok: !!out.ok, message: out.message });
        if (out.ok) dikirim++;
      }
      if (r.sasaran === 'teknisi') {
        /* keTeknisi(userId, kodeTpl, ctx, opts) — urutan argumen berbeda dari
           keNomor/keGrup, jangan tertukar. */
        const teknisiId = Number(opsi.teknisiId) || (ctx.teknisi && ctx.teknisi.id) || 0;
        if (!teknisiId) {
          hasil.push({ kode: r.kode, ke: 'teknisi', ok: false, message: 'Teknisi belum ditentukan.' });
          dilewati++;
        } else {
          const out = await notif.keTeknisi(teknisiId, kodeTpl, ctx, { ref, kejadian: opsi.kejadian || pemicu });
          hasil.push({ kode: r.kode, ke: 'teknisi', ok: !!out.ok, message: out.message });
          if (out.ok) dikirim++;
        }
      }
    } catch (err) {
      hasil.push({ kode: r.kode, ok: false, message: err.message });
      dilewati++;
    }
  }
  return { dikirim, dilewati, hasil };
}

/**
 * Kirim satu aturan SEKARANG (tombol “Kirim sekarang” di Master Data /
 * Template Pesan). Dipakai untuk membuktikan aturan benar-benar berfungsi.
 *
 * @param {number|string} id id baris `wa_otomatis`
 * @param {{pelangganId?:number, layananId?:number, tagihanId?:number, nomor?:string, tujuan?:string}} opsi
 */
async function kirimSekarang(id, opsi = {}) {
  const row = ambil(id);
  if (!row) return { ok: false, message: 'Aturan tidak ditemukan.' };
  const kodeTpl = String(row.template || '').trim();
  if (!kodeTpl) {
    return { ok: false, message: 'Aturan ini belum punya template. Pilih template dulu di Master Data → Otomatis Kirim.' };
  }
  const notif = require('./notif');

  /* Konteks: pakai pelanggan/tagihan yang dipilih admin bila ada, kalau tidak
     pelanggan terakhir (agar pesan uji tetap berisi data nyata). */
  let pelangganId = Number(opsi.pelangganId) || 0;
  let layananId = Number(opsi.layananId) || 0;
  if (!pelangganId) {
    const p = db.prepare('SELECT id FROM pelanggan ORDER BY id DESC LIMIT 1').get();
    pelangganId = p ? p.id : 0;
  }
  if (!layananId && pelangganId) {
    const l = db.prepare('SELECT id FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pelangganId);
    layananId = l ? l.id : 0;
  }
  const ctx = notif.konteksPelanggan(pelangganId, layananId);
  if (opsi.tagihanId) ctx.tagihan = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(Number(opsi.tagihanId)) || ctx.tagihan;

  const ref = `uji-otomatis-${row.id}-${Date.now()}`;
  const hasil = [];
  let terkirim = 0;

  if (row.sasaran === 'pelanggan' || row.sasaran === 'keduanya' || opsi.nomor) {
    const nomor = String(opsi.nomor || (ctx.pelanggan && ctx.pelanggan.telepon) || '').trim();
    if (nomor) {
      const out = await notif.keNomor(nomor, kodeTpl, ctx, { ref, tujuanAkun: 'pengumuman', kejadian: 'uji_otomatis' });
      hasil.push({ ke: nomor, ok: !!out.ok, message: out.message });
      if (out.ok) terkirim++;
    } else {
      hasil.push({ ke: 'pelanggan', ok: false, message: 'Pelanggan contoh tidak punya nomor telepon.' });
    }
  }
  if (row.sasaran === 'grup' || row.sasaran === 'keduanya') {
    const out = await notif.keGrup(kodeTpl, ctx, { ref, tujuan: row.tujuan || 'semua', kejadian: 'uji_otomatis' });
    hasil.push({ ke: `grup ${row.tujuan || 'semua'}`, ok: !!out.ok, message: out.message });
    if (out.ok) terkirim++;
  }
  if (row.sasaran === 'teknisi') {
    const teknisiId = Number(opsi.teknisiId) || 0;
    if (!teknisiId) {
      hasil.push({ ke: 'teknisi', ok: false, message: 'Pilih teknisi dulu untuk menguji aturan ini.' });
    } else {
      const out = await notif.keTeknisi(teknisiId, kodeTpl, ctx, { ref, kejadian: 'uji_otomatis' });
      hasil.push({ ke: 'teknisi', ok: !!out.ok, message: out.message });
      if (out.ok) terkirim++;
    }
  }
  if (!hasil.length) return { ok: false, message: 'Tidak ada sasaran yang bisa dikirimi (periksa sasaran aturan).' };
  return {
    ok: terkirim > 0, terkirim, hasil,
    message: terkirim
      ? `Aturan “${row.nama}” terkirim (${hasil.map(h => `${h.ke}: ${h.ok ? 'ok' : 'gagal — ' + h.message}`).join(' · ')}).`
      : `Gagal mengirim “${row.nama}”: ${hasil.map(h => `${h.ke}: ${h.message}`).join(' · ')}`
  };
}

/** Ringkasan untuk kartu statistik Master Data. */
function ringkas() {
  const semua = daftar();
  const aktif = semua.filter(r => Number(r.aktif) === 1);
  const tanpaTemplate = semua.filter(r => !String(r.template || '').trim());
  return {
    total: semua.length,
    aktif: aktif.length,
    nonaktif: semua.length - aktif.length,
    bawaan: semua.filter(r => Number(r.bawaan) === 1).length,
    tambahan: semua.filter(r => Number(r.bawaan) !== 1).length,
    tanpa_template: tanpaTemplate.length,
    per_pemicu: PEMICU.map(([kode, label]) => ({
      kode, label,
      jumlah: semua.filter(r => r.pemicu === kode).length,
      aktif: aktif.filter(r => r.pemicu === kode).length
    })).filter(x => x.jumlah > 0)
  };
}

module.exports = {
  SASARAN, PEMICU, kodeSah, labelPemicu, pemicuSah,
  daftar, ambil, perKode, aktif, template, tujuan, pasangan,
  simpan, hapus, jalankanTambahan, kirimSekarang, ringkas
};

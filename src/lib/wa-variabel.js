'use strict';

/**
 * **Katalog variabel pesan WhatsApp** — dibaca dari tabel `wa_variabel`.
 *
 * Sebelumnya daftar variabel di-hardcode di `routes/wa-template.js`. Sekarang
 * daftarnya tinggal di database sehingga admin bisa **menambah, mengubah, dan
 * menghapus** variabel dari **Master Data → Variabel Pesan WhatsApp**, tanpa
 * menyentuh kode.
 *
 * Dua jenis baris:
 *   • **bawaan** (`bawaan = 1`) — disediakan aplikasi; nilainya dihitung
 *     `lib/notif.variabel()` (mis. `{nama}`, `{nominal}`, `{odp}`). Label boleh
 *     diubah, tetapi **tidak boleh dihapus** karena dipakai template & kode.
 *   • **tambahan** (`bawaan = 0`) — dibuat admin, nilainya teks statis yang boleh
 *     memuat variabel lain (mis. `Pelanggan {nama} · paket {paket}`). Bisa diubah
 *     dan dihapus kapan saja.
 *
 * Modul ini TIDAK boleh di-require dari `db.js` di level modul (circular):
 * `db.js` memakai `WA_VARIABEL_BAWAAN` miliknya sendiri untuk seed.
 */

const { db, nowISO } = require('../db');

/** Kode variabel harus aman ditulis dalam template `{kode}`. */
function kodeSah(kode) {
  return /^[a-z][a-z0-9_]{1,29}$/.test(String(kode || ''));
}

/** Daftar semua variabel (bawaan + tambahan), urut `urutan`, lalu kode. */
function daftar(opsi = {}) {
  const hanyaAktif = opsi.aktifSaja === true;
  const sql = `SELECT * FROM wa_variabel${hanyaAktif ? ' WHERE aktif = 1' : ''} ORDER BY urutan, kode`;
  try {
    return db.prepare(sql).all();
  } catch (e) {
    return [];
  }
}

/** Pasangan [kode, label] untuk halaman Template Pesan (hanya yang aktif). */
function pasanganAktif() {
  return daftar({ aktifSaja: true }).map(v => [v.kode, v.label || v.kode]);
}

/** Variabel tambahan yang aktif (untuk dihitung nilainya saat render). */
function tambahanAktif() {
  return daftar({ aktifSaja: true }).filter(v => Number(v.bawaan) === 0 && String(v.kode) !== 'e');
}

function ambil(id) {
  return db.prepare('SELECT * FROM wa_variabel WHERE id = ?').get(Number(id) || 0) || null;
}

function kodeDipakai(kode, kecualiId = 0) {
  const row = db.prepare('SELECT id FROM wa_variabel WHERE lower(kode) = lower(?)').get(String(kode || '').trim());
  return row && Number(row.id) !== Number(kecualiId) ? row : null;
}

/** Apakah kode dipakai template (supaya penghapusan bisa dijelaskan). */
function dipakaiTemplate(kode) {
  const pola = `%{${kode}}%`;
  const n = db.prepare('SELECT COUNT(*) AS c FROM wa_template WHERE isi LIKE ?').get(pola).c;
  return Number(n) || 0;
}

/**
 * Simpan variabel (tambah / ubah).
 * @param {{id?:number|string, kode?:string, label?:string, nilai?:string,
 *          keterangan?:string, aktif?:string|number, urutan?:string|number}} b
 * @returns {{ok:boolean, message:string, id?:number}}
 */
function simpan(b = {}) {
  const id = Number(b.id) || 0;
  const lama = id ? ambil(id) : null;
  if (id && !lama) return { ok: false, message: 'Variabel tidak ditemukan.' };

  const kode = String(b.kode == null ? (lama ? lama.kode : '') : b.kode).trim().toLowerCase();
  const label = String(b.label == null ? (lama ? lama.label : '') : b.label).trim().slice(0, 120);

  /* Kode bawaan bersifat TETAP: ia nama variabel yang dipakai kode aplikasi. */
  if (lama && Number(lama.bawaan) === 1 && kode !== String(lama.kode)) {
    return { ok: false, message: `Kode variabel bawaan “${lama.kode}” tidak bisa diubah (hanya labelnya).` };
  }
  if (!lama) {
    if (!kodeSah(kode)) {
      return {
        ok: false,
        message: 'Kode variabel 2–30 karakter: huruf kecil, angka, garis bawah; diawali huruf. Contoh: promo_bulan_ini'
      };
    }
    const bentrok = kodeDipakai(kode);
    if (bentrok) return { ok: false, message: `Kode variabel “{${kode}}” sudah ada. Gunakan kode lain.` };
  }
  if (!label) return { ok: false, message: 'Label variabel wajib diisi (keterangan yang tampil di daftar).' };

  const bawaan = lama ? Number(lama.bawaan) : 0;
  /* Nilai hanya berlaku untuk variabel tambahan — bawaan dihitung aplikasi. */
  const nilai = lama && bawaan === 1
    ? String(lama.nilai || '')
    : String(b.nilai == null ? (lama ? lama.nilai : '') : b.nilai).slice(0, 500);
  const keterangan = String(b.keterangan == null ? (lama ? lama.keterangan : '') : b.keterangan).slice(0, 300);
  const urutan = Math.max(0, Math.min(999, parseInt(b.urutan, 10) || (lama ? Number(lama.urutan) || 0 : 900)));
  /* Checkbox yang TIDAK dicentang tidak dikirim browser sama sekali. Karena form
     master selalu menampilkan checkbox “Aktif”, field yang tidak ada berarti
     admin MEMATIKANNYA (sama seperti tabel master lain). Tanpa aturan ini variabel
     tidak akan pernah bisa dinonaktifkan. */
  const aktif = b.aktif == null ? (b.dariForm === false ? (lama ? Number(lama.aktif) : 1) : 0)
    : (String(b.aktif) === '1' ? 1 : 0);

  if (lama) {
    db.prepare('UPDATE wa_variabel SET label = ?, nilai = ?, keterangan = ?, urutan = ?, aktif = ? WHERE id = ?')
      .run(label, nilai, keterangan, urutan, aktif, lama.id);
    return { ok: true, id: lama.id, message: `Variabel {${kode}} diperbarui.` };
  }
  const info = db.prepare(`INSERT INTO wa_variabel (kode, label, nilai, keterangan, urutan, aktif, bawaan, created_at)
    VALUES (?,?,?,?,?,?,0,?)`).run(kode, label, nilai, keterangan, urutan, aktif, nowISO());
  return { ok: true, id: Number(info.lastInsertRowid), message: `Variabel {${kode}} ditambahkan.` };
}

/**
 * Hapus variabel tambahan. Variabel bawaan **selalu ditolak** (dipakai kode
 * aplikasi) — admin disarankan menonaktifkannya; variabel tambahan yang masih
 * dipakai template juga ditolak agar template tidak berisi `{kode}` kosong.
 */
function hapus(id) {
  const v = ambil(id);
  if (!v) return { ok: false, message: 'Variabel tidak ditemukan.' };
  if (Number(v.bawaan) === 1) {
    return {
      ok: false,
      message: `Variabel {${v.kode}} adalah variabel BAWAAN yang dipakai aplikasi — tidak bisa dihapus. `
        + 'Nonaktifkan saja bila tidak ingin ditampilkan di halaman Template Pesan.'
    };
  }
  const n = dipakaiTemplate(v.kode);
  if (n) {
    return {
      ok: false,
      message: `Variabel {${v.kode}} masih dipakai ${n} template pesan. Hapus variabel itu dari isi template dulu `
        + '(atau nonaktifkan variabelnya).'
    };
  }
  db.prepare('DELETE FROM wa_variabel WHERE id = ?').run(v.id);
  return { ok: true, message: `Variabel {${v.kode}} dihapus.` };
}

/**
 * Nilai variabel TAMBAHAN untuk satu konteks render.
 *
 * `nilai` boleh memuat variabel lain (`{nama}`, `{paket}`, …). Penggantian
 * dilakukan terhadap `dasar` (hasil `notif.variabel()`), maksimal 3 putaran
 * supaya tidak ada loop tak berujung bila admin membuat rujukan melingkar.
 *
 * @param {object} dasar nilai variabel bawaan yang sudah dihitung
 * @returns {object} pasangan kode → nilai
 */
function nilaiTambahan(dasar = {}) {
  const hasil = {};
  for (const v of tambahanAktif()) {
    let isi = String(v.nilai == null ? '' : v.nilai);
    for (let putaran = 0; putaran < 3 && /\{[a-z0-9_]+\}/i.test(isi); putaran++) {
      isi = isi.replace(/\{([a-z0-9_]+)\}/gi, (m, k) => {
        const kunci = String(k).toLowerCase();
        if (Object.prototype.hasOwnProperty.call(hasil, kunci)) return hasil[kunci];
        return dasar[kunci] == null ? m : String(dasar[kunci]);
      });
    }
    hasil[v.kode] = isi;
  }
  return hasil;
}

/** Contoh nilai untuk pratinjau (variabel tambahan memakai `nilai` apa adanya). */
function contohTambahan() {
  const out = {};
  for (const v of tambahanAktif()) out[v.kode] = String(v.nilai || '');
  return out;
}

module.exports = {
  kodeSah, daftar, pasanganAktif, tambahanAktif, ambil, kodeDipakai, dipakaiTemplate,
  simpan, hapus, nilaiTambahan, contohTambahan
};

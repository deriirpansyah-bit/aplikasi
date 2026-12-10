'use strict';

/**
 * **Kosongkan data WhatsApp** (template pesan, aturan Otomatis Kirim, tujuan grup).
 *
 * Permintaan pemilik aplikasi: *“Template Pesan WhatsApp = hapus semua template
 * pesan, Otomatis Kirim, Pengaturan Tujuan — halaman tetap ada tapi kosong,
 * mau buat template/otomatis/tujuan baru.”*
 *
 * Yang dihapus HANYA tiga kelompok data itu. Yang TIDAK disentuh:
 *   • `wa_grup` (ID grup WhatsApp) — hanya kolom `tujuan` dikosongkan karena
 *     kode tujuannya sudah tidak ada; ID & nama grup tetap tersimpan.
 *   • `wa_variabel` (katalog variabel pesan) — bukan bagian yang diminta.
 *   • `wa_akun` + routing akun (Routing WhatsApp), template lain milik modul
 *     lain tidak terpengaruh.
 *
 * **Penting:** seed bawaan (`seedTemplateBaru`, `seedTujuanWa`, `seedWaOtomatis`
 * di `db.js`) memakai `INSERT OR IGNORE`, jadi tanpa penanda data akan muncul
 * lagi setiap restart/republish. Karena itu `kosongkan()` menulis setting
 * **`wa.data_kosong = '1'`** dan semua seed memeriksanya lebih dulu.
 * `pulihkanBawaan()` menghapus penanda itu lalu mengisi kembali data bawaan.
 */

const { db, getSetting, setSetting, logAktivitas } = require('../db');

/** Penanda: data WhatsApp pernah dikosongkan admin → jangan seed ulang. */
const FLAG = 'wa.data_kosong';

/** Setting lama yang menunjuk template/tujuan/aturan (ikut dibersihkan). */
const PREFIKS_SETTING = ['wa.tpl.', 'wa.tujuan.', 'wa.otomatis.'];

/** Apakah data WhatsApp sedang dalam keadaan “dikosongkan admin”? */
function dikosongkan() {
  try {
    return String(getSetting(FLAG, '') || '') === '1';
  } catch (e) {
    return false;
  }
}

function hitung() {
  const satu = (sql) => {
    try { return Number(db.prepare(sql).get().c) || 0; } catch (e) { return 0; }
  };
  return {
    template: satu('SELECT COUNT(*) AS c FROM wa_template'),
    otomatis: satu('SELECT COUNT(*) AS c FROM wa_otomatis'),
    tujuan: satu('SELECT COUNT(*) AS c FROM wa_tujuan'),
    grup: satu('SELECT COUNT(*) AS c FROM wa_grup'),
    grup_tujuan: satu("SELECT COUNT(*) AS c FROM wa_grup WHERE TRIM(COALESCE(tujuan,'')) <> ''")
  };
}

/**
 * Hapus SEMUA template pesan, aturan Otomatis Kirim, dan tujuan grup.
 * Dibungkus satu transaksi: tidak ada keadaan setengah terhapus.
 *
 * @returns {{ok:boolean, dihapus:object, setting:number, penanda:string}}
 */
function kosongkan() {
  const sebelum = hitung();
  let setting = 0;
  db.transaction(() => {
    db.prepare('DELETE FROM wa_template').run();
    db.prepare('DELETE FROM wa_otomatis').run();
    db.prepare('DELETE FROM wa_tujuan').run();
    /* Tujuan sudah tidak ada → grup tidak boleh menunjuk kode yang hilang.
       ID & nama grup dipertahankan (tidak perlu diisi ulang admin). */
    db.prepare("UPDATE wa_grup SET tujuan = ''").run();
    for (const prefiks of PREFIKS_SETTING) {
      setting += db.prepare('DELETE FROM settings WHERE key LIKE ?').run(prefiks + '%').changes;
    }
  })();
  setSetting(FLAG, '1');
  const dihapus = {
    template: sebelum.template, otomatis: sebelum.otomatis, tujuan: sebelum.tujuan,
    grup_tujuan_dilepas: sebelum.grup_tujuan
  };
  try {
    logAktivitas(null, 'kosongkan data template WA', 'wa_template',
      null, `template ${dihapus.template}, otomatis ${dihapus.otomatis}, tujuan ${dihapus.tujuan}, `
      + `${dihapus.grup_tujuan_dilepas} grup dilepas tujuannya, ${setting} setelan dihapus`);
  } catch (e) { /* logging opsional */ }
  return { ok: true, dihapus, setting, penanda: FLAG };
}

/**
 * Isi kembali data bawaan (template, tujuan, aturan Otomatis Kirim) setelah
 * dikosongkan. Template/tujuan yang sudah dibuat admin sendiri tidak ditimpa
 * (seed memakai `INSERT OR IGNORE`).
 */
function pulihkanBawaan() {
  const sebelum = hitung();
  /* Sejak paket **30 fitur WhatsApp otomatis** ada (`lib/wa-paket.js`), “data
     bawaan” = paket itu (template + tujuan + aturan Otomatis Kirim lengkap),
     bukan lagi daftar template lama di `TEMPLATE_DEFAULT`. Paket dipasang
     idempoten: data buatan admin tidak ditimpa, penanda `wa.data_kosong`
     dilepas oleh `wa-paket.pasang()`. */
  const hasil = require('./wa-paket').pasang({ paksa: true });
  const sesudah = hitung();
  try {
    logAktivitas(null, 'pulihkan data template WA bawaan', 'wa_template', null,
      `${hasil.message} · template ${sebelum.template} → ${sesudah.template}, `
      + `otomatis ${sebelum.otomatis} → ${sesudah.otomatis}, tujuan ${sebelum.tujuan} → ${sesudah.tujuan}`);
  } catch (e) { /* logging opsional */ }
  return { ok: true, sebelum, sesudah, paket: hasil };
}

/* ------------------------------------------------- perintah sekali jalan */

/**
 * Nama berkas penanda di folder aplikasi. Dipakai untuk **permintaan sekali
 * jalan** yang harus dieksekusi proses aplikasi sendiri (DB live tidak bisa
 * diubah dari luar): saat berkas ini ikut ter-deploy, aplikasi mengosongkan data
 * WhatsApp tepat SEKALI lalu menyimpan tokennya di settings `wa.kosongkan_token`
 * supaya deploy/restart berikutnya tidak mengulanginya.
 */
const BERKAS_SEKALI = 'kosongkan-wa.sekali';

/**
 * Jalankan perintah `kosongkan()` bila berkas penanda ada dan tokennya belum
 * pernah dipakai. Aman dipanggil setiap start (idempoten).
 * @returns {{ok?:boolean, dilewati?:boolean, token?:string, dihapus?:object}}
 */
function terapkanPenandaSekali() {
  const fs = require('fs');
  const path = require('path');
  const berkas = path.join(__dirname, '..', '..', BERKAS_SEKALI);
  let ada = false;
  try { ada = fs.existsSync(berkas); } catch (e) { ada = false; }
  if (!ada) return { dilewati: true };
  let token = 'v1';
  try { token = String(fs.readFileSync(berkas, 'utf8') || '').trim().slice(0, 200) || 'v1'; } catch (e) { /* pakai v1 */ }
  try {
    if (String(getSetting('wa.kosongkan_token', '') || '') === token) return { dilewati: true };
    const hasil = kosongkan();
    setSetting('wa.kosongkan_token', token);
    console.log(`[wa-data] perintah sekali jalan "${BERKAS_SEKALI}" (${token}): `
      + `${hasil.dihapus.template} template, ${hasil.dihapus.otomatis} aturan Otomatis Kirim, `
      + `${hasil.dihapus.tujuan} tujuan dihapus.`);
    return { ok: true, token, dihapus: hasil.dihapus };
  } catch (e) {
    console.error(`[wa-data] gagal menjalankan ${BERKAS_SEKALI}: ${e.message}`);
    return { ok: false, message: e.message };
  }
}

module.exports = { FLAG, BERKAS_SEKALI, dikosongkan, kosongkan, pulihkanBawaan, hitung, terapkanPenandaSekali };

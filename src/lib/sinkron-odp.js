'use strict';

/**
 * **Sinkronisasi data ODC & ODP** — menu Jaringan → Sinkronisasi ODC & ODP.
 *
 * Data ODC/ODP tersebar di beberapa tabel yang saling menunjuk:
 *   `fider` ← `odc.fider_id`/`port_fider` ← `odp.odc_id`/`odc_port` ← `layanan.odp_id`/`port_odp`
 * plus kolom cache `odp.terpakai`. Bila salah satu baris dihapus/diubah di luar
 * jalur form (impor data lama, hapus manual, dsb.) tautannya bisa menggantung dan
 * angka “terpakai” bisa tidak lagi cocok dengan kenyataan.
 *
 * Modul ini memisahkan dua hal dengan tegas:
 *
 *   1. **PERBAIKAN OTOMATIS** (`perbaikan`) — hanya tindakan yang aman & idempoten
 *      (tidak mengubah niat admin, hanya merapikan angka/tautan yatim).
 *   2. **PERLU DICEK MANUAL** (`manual`) — bentrok yang tidak boleh ditebak
 *      (dua ODP pada satu port ODC, port melebihi kapasitas, dua layanan pada
 *      satu port ODP). Modul ini melaporkan beserta tautan datanya, TIDAK
 *      mengubahnya sendiri.
 *
 * Tidak ada langkah yang mengarang hasil: setiap perbaikan mengembalikan jumlah
 * baris yang benar-benar diubah (`changes`) dari SQLite.
 */

const { db, getSetting, setSetting, nowISO } = require('../db');

const BATAS_ITEM = 8;

/* ------------------------------------------------------------- ringkasan */

function ringkasan() {
  const satu = (sql) => (db.prepare(sql).get() || {}).v || 0;
  const kapasitas = satu('SELECT COALESCE(SUM(kapasitas),0) AS v FROM odp');
  const portTerpakai = satu("SELECT COUNT(*) AS v FROM layanan WHERE odp_id IS NOT NULL AND port_odp IS NOT NULL");
  return {
    odc: satu('SELECT COUNT(*) AS v FROM odc'),
    odp: satu('SELECT COUNT(*) AS v FROM odp'),
    layananBerOdp: satu('SELECT COUNT(*) AS v FROM layanan WHERE odp_id IS NOT NULL'),
    kapasitas,
    portTerpakai,
    portKosong: Math.max(0, kapasitas - portTerpakai),
    odcPortTotal: satu('SELECT COALESCE(SUM(port_total),0) AS v FROM odc'),
    odcPortTerpakai: satu('SELECT COUNT(*) AS v FROM odp WHERE odc_id IS NOT NULL AND odc_port IS NOT NULL')
  };
}

/* ------------------------------------------------ daftar perbaikan otomatis */

/**
 * Setiap perbaikan: `hitung()` = jumlah baris yang AKAN dirapikan (tanpa
 * mengubah apa pun), `jalankan()` = jalankan UPDATE dan kembalikan jumlah baris
 * yang benar-benar berubah.
 */
const PERBAIKAN = [
  {
    kode: 'terpakai',
    nama: 'Hitung ulang pemakaian port ODP',
    keterangan: 'Kolom “terpakai” pada ODP disamakan dengan jumlah layanan berstatus aktif yang memakai ODP tersebut.',
    hitung: () => db.prepare(`SELECT COUNT(*) AS c FROM odp o WHERE o.terpakai <> (
      SELECT COUNT(*) FROM layanan l WHERE l.odp_id = o.id AND l.status = 'aktif')`).get().c,
    jalankan: () => db.prepare(`UPDATE odp SET terpakai = (
      SELECT COUNT(*) FROM layanan l WHERE l.odp_id = odp.id AND l.status = 'aktif')
      WHERE terpakai <> (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = odp.id AND l.status = 'aktif')`).run().changes
  },
  {
    kode: 'kapasitas-kosong',
    nama: 'Isi kapasitas ODP yang kosong',
    keterangan: 'ODP tanpa kapasitas (0) diisi dari “port total”, atau 8 (nilai bawaan form) bila keduanya kosong — supaya peta port bisa dipakai.',
    hitung: () => db.prepare('SELECT COUNT(*) AS c FROM odp WHERE kapasitas IS NULL OR kapasitas <= 0').get().c,
    jalankan: () => db.prepare(`UPDATE odp SET
        kapasitas = CASE WHEN COALESCE(port_total,0) > 0 THEN port_total ELSE 8 END,
        port_total = CASE WHEN COALESCE(port_total,0) > 0 THEN port_total ELSE 8 END
      WHERE kapasitas IS NULL OR kapasitas <= 0`).run().changes
  },
  {
    kode: 'kapasitas-selisih',
    nama: 'Samakan “port total” ODP dengan kapasitas',
    keterangan: 'Dua kolom kapasitas pada ODP (kapasitas & port total) dibuat sama supaya angka di daftar, peta port, dan validasi tidak berbeda.',
    hitung: () => db.prepare('SELECT COUNT(*) AS c FROM odp WHERE kapasitas > 0 AND COALESCE(port_total,0) <> kapasitas').get().c,
    jalankan: () => db.prepare('UPDATE odp SET port_total = kapasitas WHERE kapasitas > 0 AND COALESCE(port_total,0) <> kapasitas').run().changes
  },
  {
    kode: 'kapasitas-odc',
    nama: 'Isi port total ODC yang kosong',
    keterangan: 'ODC dengan port total 0 diisi 8 (nilai bawaan form) agar port ODC dapat dipakai ODP.',
    hitung: () => db.prepare('SELECT COUNT(*) AS c FROM odc WHERE port_total IS NULL OR port_total <= 0').get().c,
    jalankan: () => db.prepare('UPDATE odc SET port_total = 8 WHERE port_total IS NULL OR port_total <= 0').run().changes
  },
  {
    kode: 'odc-hilang',
    nama: 'Lepas ODP dari ODC yang sudah tidak ada',
    keterangan: 'ODP yang menunjuk ODC terhapus dilepas (ODC & port ODC dikosongkan) supaya tidak muncul sebagai perangkat “hantu”.',
    hitung: () => db.prepare(`SELECT COUNT(*) AS c FROM odp WHERE odc_id IS NOT NULL
      AND odc_id NOT IN (SELECT id FROM odc)`).get().c,
    jalankan: () => db.prepare(`UPDATE odp SET odc_id = NULL, odc_port = NULL WHERE odc_id IS NOT NULL
      AND odc_id NOT IN (SELECT id FROM odc)`).run().changes
  },
  {
    kode: 'port-odc-yatim',
    nama: 'Kosongkan port ODC tanpa induk',
    keterangan: 'ODP tanpa ODC induk tidak boleh menyimpan nomor port ODC (port menggantung).',
    hitung: () => db.prepare('SELECT COUNT(*) AS c FROM odp WHERE odc_id IS NULL AND odc_port IS NOT NULL').get().c,
    jalankan: () => db.prepare('UPDATE odp SET odc_port = NULL WHERE odc_id IS NULL AND odc_port IS NOT NULL').run().changes
  },
  {
    kode: 'fider-hilang',
    nama: 'Lepas ODC dari fider yang sudah tidak ada',
    keterangan: 'ODC yang menunjuk fider terhapus dilepas (fider & port fider dikosongkan).',
    hitung: () => db.prepare(`SELECT COUNT(*) AS c FROM odc WHERE fider_id IS NOT NULL
      AND fider_id NOT IN (SELECT id FROM fider)`).get().c,
    jalankan: () => db.prepare(`UPDATE odc SET fider_id = NULL, port_fider = NULL WHERE fider_id IS NOT NULL
      AND fider_id NOT IN (SELECT id FROM fider)`).run().changes
  },
  {
    kode: 'port-fider-yatim',
    nama: 'Kosongkan port fider tanpa induk',
    keterangan: 'ODC tanpa fider tidak boleh menyimpan nomor port fider.',
    hitung: () => db.prepare('SELECT COUNT(*) AS c FROM odc WHERE fider_id IS NULL AND port_fider IS NOT NULL').get().c,
    jalankan: () => db.prepare('UPDATE odc SET port_fider = NULL WHERE fider_id IS NULL AND port_fider IS NOT NULL').run().changes
  },
  {
    kode: 'area-odp',
    nama: 'Isi area ODP dari ODC induknya',
    keterangan: 'ODP tanpa area mewarisi area ODC-nya, supaya filter per area di halaman ODC & ODP tidak melewatkan perangkat ini.',
    hitung: () => db.prepare(`SELECT COUNT(*) AS c FROM odp o JOIN odc c ON c.id = o.odc_id
      WHERE o.area_id IS NULL AND c.area_id IS NOT NULL`).get().c,
    jalankan: () => db.prepare(`UPDATE odp SET area_id = (SELECT c.area_id FROM odc c WHERE c.id = odp.odc_id)
      WHERE area_id IS NULL AND odc_id IN (SELECT id FROM odc WHERE area_id IS NOT NULL)`).run().changes
  },
  {
    kode: 'area-odc',
    nama: 'Isi area ODC dari fider induknya',
    keterangan: 'ODC tanpa area mewarisi cakupan area fider yang dipakainya.',
    hitung: () => db.prepare(`SELECT COUNT(*) AS c FROM odc c JOIN fider f ON f.id = c.fider_id
      WHERE c.area_id IS NULL AND f.area_id IS NOT NULL`).get().c,
    jalankan: () => db.prepare(`UPDATE odc SET area_id = (SELECT f.area_id FROM fider f WHERE f.id = odc.fider_id)
      WHERE area_id IS NULL AND fider_id IN (SELECT id FROM fider WHERE area_id IS NOT NULL)`).run().changes
  },
  {
    kode: 'layanan-odc',
    nama: 'Samakan ODC pada layanan dengan ODC ODP-nya',
    keterangan: 'Layanan harus memakai ODC yang sama dengan ODP-nya. Ketidakcocokan (data lama/impor) diperbaiki agar jalur jaringan benar.',
    hitung: () => db.prepare(`SELECT COUNT(*) AS c FROM layanan l JOIN odp o ON o.id = l.odp_id
      WHERE o.odc_id IS NOT NULL AND (l.odc_id IS NULL OR l.odc_id <> o.odc_id)`).get().c,
    jalankan: () => db.prepare(`UPDATE layanan SET odc_id = (
        SELECT o.odc_id FROM odp o WHERE o.id = layanan.odp_id)
      WHERE odp_id IN (SELECT id FROM odp WHERE odc_id IS NOT NULL)
        AND (odc_id IS NULL OR odc_id <> (SELECT o.odc_id FROM odp o WHERE o.id = layanan.odp_id))`).run().changes
  },
  {
    kode: 'layanan-odp-hilang',
    nama: 'Lepas layanan dari ODP yang sudah tidak ada',
    keterangan: 'Layanan yang menunjuk ODP terhapus dilepas (ODP & port ODP dikosongkan) supaya tidak menempati port di perangkat lain.',
    hitung: () => db.prepare(`SELECT COUNT(*) AS c FROM layanan WHERE odp_id IS NOT NULL
      AND odp_id NOT IN (SELECT id FROM odp)`).get().c,
    jalankan: () => db.prepare(`UPDATE layanan SET odp_id = NULL, port_odp = NULL WHERE odp_id IS NOT NULL
      AND odp_id NOT IN (SELECT id FROM odp)`).run().changes
  },
  {
    kode: 'port-layanan-yatim',
    nama: 'Kosongkan port ODP pada layanan tanpa ODP',
    keterangan: 'Layanan tanpa ODP tidak boleh menyimpan nomor port ODP.',
    hitung: () => db.prepare('SELECT COUNT(*) AS c FROM layanan WHERE odp_id IS NULL AND port_odp IS NOT NULL').get().c,
    jalankan: () => db.prepare('UPDATE layanan SET port_odp = NULL WHERE odp_id IS NULL AND port_odp IS NOT NULL').run().changes
  }
];

/* ------------------------------------------------- pemeriksaan manual saja */

const titik = (baris) => (baris || []).slice(0, BATAS_ITEM);

function manualPortOdcGanda() {
  const rows = db.prepare(`SELECT o.odc_id, o.odc_port, c.kode AS odc_kode, COUNT(*) AS n,
      GROUP_CONCAT(o.kode, ', ') AS odps
    FROM odp o JOIN odc c ON c.id = o.odc_id
    WHERE o.odc_port IS NOT NULL
    GROUP BY o.odc_id, o.odc_port HAVING COUNT(*) > 1 ORDER BY c.kode, o.odc_port`).all();
  return {
    kode: 'port-odc-ganda',
    nama: 'Dua ODP memakai port ODC yang sama',
    keterangan: 'Satu port ODC hanya untuk satu ODP. Pindahkan salah satunya lewat tombol Port pada ODC.',
    jumlah: rows.length,
    items: titik(rows).map(r => ({
      label: `${r.odc_kode} port ${r.odc_port} — ${r.odps}`,
      href: `/admin/odc/${r.odc_id}`
    }))
  };
}

function manualPortFiderGanda() {
  const rows = db.prepare(`SELECT c.fider_id, c.port_fider, f.nama AS fider_nama, COUNT(*) AS n,
      GROUP_CONCAT(c.kode, ', ') AS odcs
    FROM odc c JOIN fider f ON f.id = c.fider_id
    WHERE c.port_fider IS NOT NULL
    GROUP BY c.fider_id, c.port_fider HAVING COUNT(*) > 1 ORDER BY f.nama, c.port_fider`).all();
  return {
    kode: 'port-fider-ganda',
    nama: 'Dua ODC memakai port fider yang sama',
    keterangan: 'Satu port fider hanya untuk satu ODC. Pindahkan salah satunya lewat tombol Port pada fider.',
    jumlah: rows.length,
    items: titik(rows).map(r => ({
      label: `${r.fider_nama} port ${r.port_fider} — ${r.odcs}`,
      href: `/admin/fider/${r.fider_id}`
    }))
  };
}

function manualPortLayananGanda() {
  const rows = db.prepare(`SELECT l.odp_id, l.port_odp, o.kode AS odp_kode,
      GROUP_CONCAT(l.kode, ', ') AS layanan, COUNT(*) AS n
    FROM layanan l JOIN odp o ON o.id = l.odp_id
    WHERE l.port_odp IS NOT NULL
    GROUP BY l.odp_id, l.port_odp HAVING COUNT(*) > 1 ORDER BY o.kode, l.port_odp`).all();
  return {
    kode: 'port-layanan-ganda',
    nama: 'Dua layanan memakai port ODP yang sama',
    keterangan: 'Satu port ODP hanya untuk satu pelanggan. Pindahkan salah satunya lewat tombol Port pada ODP.',
    jumlah: rows.length,
    items: titik(rows).map(r => ({
      label: `${r.odp_kode} port ${r.port_odp} — ${r.layanan}`,
      href: `/admin/odp/${r.odp_id}`
    }))
  };
}

function manualOdcMelebihi() {
  const rows = db.prepare(`SELECT c.id, c.kode, c.port_total, MAX(o.odc_port) AS port_maks
    FROM odc c JOIN odp o ON o.odc_id = c.id
    WHERE o.odc_port IS NOT NULL
    GROUP BY c.id HAVING MAX(o.odc_port) > c.port_total
    ORDER BY c.kode`).all();
  return {
    kode: 'odc-melebihi',
    nama: 'Port ODP melebihi port total ODC',
    keterangan: 'Naikkan “Port total” ODC atau pindahkan ODP tersebut ke port yang tersedia.',
    jumlah: rows.length,
    items: titik(rows).map(r => ({
      label: `${r.kode} — port ${r.port_maks} > kapasitas ${r.port_total}`,
      href: `/admin/odc/${r.id}`
    }))
  };
}

function manualFiderMelebihi() {
  const rows = db.prepare(`SELECT f.id, f.nama, f.jumlah_port, MAX(c.port_fider) AS port_maks
    FROM fider f JOIN odc c ON c.fider_id = f.id
    WHERE c.port_fider IS NOT NULL
    GROUP BY f.id HAVING MAX(c.port_fider) > f.jumlah_port
    ORDER BY f.nama`).all();
  return {
    kode: 'fider-melebihi',
    nama: 'Port ODC melebihi jumlah port fider',
    keterangan: 'Naikkan jumlah port fider atau pindahkan ODC ke port yang tersedia (Jaringan → Fider).',
    jumlah: rows.length,
    items: titik(rows).map(r => ({
      label: `${r.nama} — port ${r.port_maks} > ${r.jumlah_port} port`,
      href: `/admin/fider/${r.id}`
    }))
  };
}

function manualOdpMelebihi() {
  const rows = db.prepare(`SELECT o.id, o.kode, o.kapasitas, MAX(l.port_odp) AS port_maks
    FROM odp o JOIN layanan l ON l.odp_id = o.id
    WHERE l.port_odp IS NOT NULL
    GROUP BY o.id HAVING MAX(l.port_odp) > o.kapasitas
    ORDER BY o.kode`).all();
  return {
    kode: 'odp-melebihi',
    nama: 'Port layanan melebihi kapasitas ODP',
    keterangan: 'Naikkan kapasitas ODP atau pindahkan pelanggan ke port yang tersedia.',
    jumlah: rows.length,
    items: titik(rows).map(r => ({
      label: `${r.kode} — port ${r.port_maks} > kapasitas ${r.kapasitas}`,
      href: `/admin/odp/${r.id}`
    }))
  };
}

function manualOdpPenuh() {
  const rows = db.prepare(`SELECT o.id, o.kode, o.kapasitas, COUNT(l.id) AS n
    FROM odp o JOIN layanan l ON l.odp_id = o.id
    WHERE l.port_odp IS NOT NULL
    GROUP BY o.id HAVING COUNT(l.id) > o.kapasitas
    ORDER BY o.kode`).all();
  return {
    kode: 'odp-penuh',
    nama: 'Jumlah pelanggan lebih banyak dari kapasitas ODP',
    keterangan: 'Tambahkan kapasitas ODP atau pindahkan sebagian pelanggan ke ODP lain.',
    jumlah: rows.length,
    items: titik(rows).map(r => ({
      label: `${r.kode} — ${r.n} pelanggan, kapasitas ${r.kapasitas}`,
      href: `/admin/odp/${r.id}`
    }))
  };
}

const PEMERIKSAAN_MANUAL = [
  manualPortOdcGanda, manualPortFiderGanda, manualPortLayananGanda,
  manualOdcMelebihi, manualFiderMelebihi, manualOdpMelebihi, manualOdpPenuh
];

/* ------------------------------------------------------------------ API */

/**
 * Periksa kondisi data ODC & ODP tanpa mengubah apa pun.
 * @returns {{ok:boolean, waktu:string, ringkas:object, perbaikan:Array, manual:Array,
 *            totalPerbaikan:number, totalManual:number, terakhir:object}}
 */
function periksa() {
  const perbaikan = PERBAIKAN.map(p => {
    let jumlah = 0;
    try { jumlah = p.hitung(); } catch (e) { jumlah = 0; }
    return { kode: p.kode, nama: p.nama, keterangan: p.keterangan, jumlah };
  });
  const manual = PEMERIKSAAN_MANUAL.map(fn => {
    try { return fn(); } catch (e) { return { kode: 'gagal', nama: 'Pemeriksaan gagal', keterangan: e.message, jumlah: 0, items: [] }; }
  }).filter(m => m.jumlah > 0);

  return {
    ok: true,
    waktu: nowISO(),
    ringkas: ringkasan(),
    perbaikan,
    manual,
    totalPerbaikan: perbaikan.reduce((s, p) => s + p.jumlah, 0),
    totalManual: manual.reduce((s, m) => s + m.jumlah, 0),
    terakhir: terakhir()
  };
}

/**
 * Jalankan semua perbaikan otomatis (idempoten) lalu periksa ulang.
 * @param {{oleh?:string}} [opsi]
 */
function jalankan(opsi = {}) {
  const dijalankan = [];
  let berubah = 0;
  for (const p of PERBAIKAN) {
    let n = 0;
    try {
      n = p.jalankan() || 0;
    } catch (err) {
      dijalankan.push({ kode: p.kode, nama: p.nama, jumlah: 0, error: err.message });
      continue;
    }
    berubah += n;
    dijalankan.push({ kode: p.kode, nama: p.nama, jumlah: n, keterangan: p.keterangan });
  }
  const sesudah = periksa();
  const waktu = nowISO();
  const ringkas = `${berubah} baris dirapikan`
    + (sesudah.totalManual ? ` · ${sesudah.totalManual} temuan perlu dicek manual` : ' · tidak ada temuan manual');
  try {
    setSetting('sinkron.odp_terakhir', waktu);
    setSetting('sinkron.odp_pesan', ringkas.slice(0, 300));
  } catch (e) { /* setting opsional */ }
  return {
    ok: true,
    waktu,
    dijalankan,
    berubah,
    ringkas,
    sesudah,
    oleh: opsi.oleh || '',
    message: `Sinkronisasi ODC & ODP selesai — ${ringkas}.`
      + (dijalankan.filter(d => d.jumlah).length
        ? ` (${dijalankan.filter(d => d.jumlah).map(d => `${d.nama}: ${d.jumlah}`).join(', ')})`
        : '')
  };
}

/** Catatan sinkronisasi terakhir (kosong bila belum pernah dijalankan). */
function terakhir() {
  return {
    at: getSetting('sinkron.odp_terakhir', ''),
    pesan: getSetting('sinkron.odp_pesan', '')
  };
}

module.exports = {
  PERBAIKAN, PEMERIKSAAN_MANUAL, ringkasan, periksa, jalankan, terakhir
};

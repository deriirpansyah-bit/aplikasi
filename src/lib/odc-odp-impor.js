'use strict';

/**
 * **Impor & ekspor Excel ODC dan ODP (massal)**.
 *
 * Permintaan pemilik aplikasi: di menu ODC & ODP bisa mengunduh template Excel
 * untuk **ODC** dan **ODP** (masing-masing ada), mengisinya, lalu mengunggahnya
 * kembali agar ODC/ODP baru terisi massal sesuai form di Excel.
 *
 * Prinsip yang sama dengan impor pelanggan (`pelanggan-impor.js`):
 *   • kolom template = kolom form ODC/ODP (`name` pada form), baris ke-2 sheet
 *     berisi nama field sehingga impor tidak perlu menebak urutan;
 *   • setiap baris disimpan lewat **`simpanOdc()` / `simpanOdp()`**
 *     (`src/routes/area.js`) — fungsi yang sama dengan form web — sehingga
 *     validasi nyata berlaku: kode/nama tidak boleh ganda, port fider &
 *     port ODC induk harus dalam kapasitas dan tidak bentrok;
 *   • kolom pilihan (Area, Fider, ODC induk) menerima **nama/kode** atau **id**;
 *   • baris yang gagal dilaporkan apa adanya tanpa menghentikan baris lain.
 */

const ExcelJS = require('exceljs');
const { db } = require('../db');
const util = require('./util');
const ui = require('../ui');

const MAX_BARIS = 500;

/** Cocokkan nilai Excel (nama/kode/id) ke id pada daftar. */
function cocokId(daftar, nilai, ambil = ['nama']) {
  const teks = String(nilai == null ? '' : nilai).trim();
  if (!teks) return null;
  if (/^\d+$/.test(teks)) {
    const byId = daftar.find(x => Number(x.id) === Number(teks));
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

function opsi() {
  return {
    area: db.prepare('SELECT id, nama, kode_area FROM area ORDER BY nama').all(),
    fider: db.prepare('SELECT id, nama, kode, jumlah_port FROM fider ORDER BY nama').all(),
    odc: db.prepare('SELECT id, kode, nama, port_total FROM odc ORDER BY kode').all(),
    olt: db.prepare('SELECT id, nama, host FROM olt ORDER BY nama').all()
  };
}

/**
 * Definisi kolom template per jenis.
 * @param {'odc'|'odp'} jenis
 */
function kolom(jenis) {
  const o = opsi();
  if (jenis === 'odc') {
    return [
      { field: 'kode', label: 'Kode ODC', wajib: true, lebar: 16, contoh: 'ODC-CKN-01' },
      { field: 'nama', label: 'Nama ODC', wajib: true, lebar: 22, contoh: 'ODC Cikoneng 01' },
      {
        field: 'area_id', label: 'Area', jenis: 'pilihan', lebar: 20, daftar: o.area, ambil: ['nama', 'kode_area'],
        contoh: o.area[0] ? o.area[0].nama : 'Cikoneng'
      },
      { field: 'port_total', label: 'Port total', jenis: 'angka', lebar: 12, contoh: 8, catatan: 'Kosong = otomatis 8.' },
      {
        field: 'fider_id', label: 'Fider', jenis: 'pilihan', lebar: 22, daftar: o.fider, ambil: ['nama', 'kode'],
        contoh: '', catatan: 'Kosongkan bila ODC belum terhubung fider.'
      },
      {
        field: 'port_fider', label: 'Port fider', jenis: 'angka', lebar: 12, contoh: '',
        catatan: 'Wajib bila Fider diisi; harus 1..jumlah port fider & tidak bentrok.'
      },
      { field: 'koordinat', label: 'Koordinat (lat,lng)', lebar: 24, contoh: '-7.0512,107.6234' },
      { field: 'keterangan', label: 'Keterangan', lebar: 26, contoh: '' }
    ];
  }
  return [
    { field: 'kode', label: 'Kode ODP', wajib: true, lebar: 16, contoh: 'ODP-CKN-01' },
    { field: 'nama', label: 'Nama ODP', wajib: true, lebar: 22, contoh: 'ODP Cikoneng 01' },
    {
      field: 'odc_id', label: 'ODC induk', jenis: 'pilihan', lebar: 20, daftar: o.odc, ambil: ['kode', 'nama'],
      contoh: o.odc[0] ? o.odc[0].kode : '', catatan: 'Kosongkan bila ODP belum punya ODC induk.'
    },
    {
      field: 'odc_port', label: 'Port ODC induk', jenis: 'angka', lebar: 16, contoh: '',
      catatan: 'Wajib bila ODC induk diisi; harus 1..port total ODC & tidak bentrok.'
    },
    {
      field: 'area_id', label: 'Area', jenis: 'pilihan', lebar: 20, daftar: o.area, ambil: ['nama', 'kode_area'],
      contoh: o.area[0] ? o.area[0].nama : 'Cikoneng'
    },
    { field: 'kapasitas', label: 'Kapasitas port', jenis: 'angka', lebar: 14, contoh: 8, catatan: 'Kosong = 8.' },
    { field: 'koordinat', label: 'Koordinat (lat,lng)', lebar: 24, contoh: '-7.0518,107.6251' },
    { field: 'keterangan', label: 'Keterangan', lebar: 26, contoh: '' }
  ];
}

const JUDUL = { odc: 'ODC', odp: 'ODP' };

/* --------------------------------------------------------------- template */

/**
 * Buat workbook template.
 * @param {{jenis?:'odc'|'odp'|'keduanya', contoh?:boolean}} opsi
 * @returns {Promise<Buffer>}
 */
async function template({ jenis = 'keduanya', contoh = true } = {}) {
  const daftar = jenis === 'keduanya' ? ['odc', 'odp'] : [jenis === 'odp' ? 'odp' : 'odc'];
  const wb = new ExcelJS.Workbook();
  wb.creator = 'BillingNet';

  for (const j of daftar) {
    const cols = kolom(j);
    const ws = wb.addWorksheet(JUDUL[j], { views: [{ state: 'frozen', ySplit: 2 }] });
    ws.addRow(cols.map(k => k.label + (k.wajib ? ' *' : '')));
    ws.addRow(cols.map(k => k.field));
    const h1 = ws.getRow(1);
    h1.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: j === 'odc' ? 'FF0EA5E9' : 'FF14B8A6' } };
    h1.height = 26;
    ws.getRow(2).font = { size: 9, italic: true, color: { argb: 'FF64748B' } };
    ws.getRow(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    cols.forEach((k, i) => {
      const c = ws.getColumn(i + 1);
      c.width = k.lebar || 18;
      c.numFmt = '@';
      if (k.jenis === 'angka') c.numFmt = '#,##0';
    });
    ws.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: cols.length } };
    if (contoh) {
      const nilai = cols.map(k => {
        if (k.jenis === 'pilihan' && Array.isArray(k.daftar) && k.daftar.length) {
          return k.daftar[0].nama || k.daftar[0].kode || k.daftar[0].id;
        }
        return k.contoh == null ? '' : k.contoh;
      });
      const r = ws.addRow(nilai);
      r.font = { color: { argb: 'FF94A3B8' } };
      r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFBEB' } };
    }
  }

  /* Sheet referensi nilai pilihan (gabungan ODC & ODP). */
  const ref = wb.addWorksheet('Referensi');
  ref.columns = [
    { header: 'Sheet', key: 'sheet', width: 10 },
    { header: 'Kolom', key: 'kolom', width: 18 },
    { header: 'Boleh diisi (nama/kode atau id)', key: 'nilai', width: 62 },
    { header: 'Catatan', key: 'catatan', width: 48 }
  ];
  ref.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ref.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0EA5E9' } };
  for (const j of daftar) {
    for (const k of kolom(j)) {
      if (k.jenis === 'pilihan') {
        const nilai = (k.daftar || []).map(x => x.nama || x.kode || x.id).filter(Boolean).join(' | ') || '(belum ada data)';
        ref.addRow({ sheet: JUDUL[j], kolom: k.field, nilai, catatan: k.catatan || 'Boleh nama atau id.' });
      } else if (k.catatan) {
        ref.addRow({ sheet: JUDUL[j], kolom: k.field, nilai: '(teks bebas)', catatan: k.catatan });
      }
    }
  }

  const info = wb.addWorksheet('Petunjuk');
  info.columns = [{ width: 112 }];
  const baris = [
    'PETUNJUK IMPOR ODC & ODP (EXCEL)',
    '',
    `Sheet: ${daftar.map(j => JUDUL[j]).join(' & ')} — boleh diisi salah satu atau keduanya.`,
    '1. JANGAN mengubah baris ke-2 (nama field) dan jangan mengubah urutan kolom.',
    '2. Satu baris = satu ODC / satu ODP.',
    '3. Kolom bertanda * wajib (Kode dan Nama).',
    '4. Kolom pilihan (Area, Fider, ODC induk) boleh diisi NAMA/KODE atau ID — lihat sheet “Referensi”.',
    '5. Port total ODC & Kapasitas ODP kosong = otomatis 8.',
    '6. Port fider wajib bila Fider diisi; Port ODC induk wajib bila ODC induk diisi.',
    '7. Port yang sudah dipakai perangkat lain DITOLAK dengan alasan jelas — baris lain tetap diproses.',
    '8. Hapus baris contoh sebelum mengunggah. Maksimal ' + MAX_BARIS + ' baris per sheet.',
    '9. Urutan aman: impor ODC lebih dulu, lalu ODP (karena ODP butuh ODC induk).'
  ];
  baris.forEach(t => {
    const r = info.addRow([t]);
    if (t.startsWith('PETUNJUK')) r.font = { bold: true, size: 13 };
  });

  return wb.xlsx.writeBuffer();
}

/* ------------------------------------------------------------------ impor */

function bacaKolom(ws, cols) {
  const peta = {};
  ws.getRow(2).eachCell({ includeEmpty: false }, (cell, col) => {
    const teks = selTeks(cell.value).toLowerCase();
    const ketemu = cols.find(k => k.field.toLowerCase() === teks);
    if (ketemu) peta[col] = ketemu;
    else if (/^[a-z0-9_]+$/.test(teks)) peta[col] = { field: teks, jenis: 'teks' };
  });
  if (!Object.keys(peta).length) cols.forEach((k, i) => { peta[i + 1] = k; });
  return peta;
}

/**
 * Simpan satu sheet (ODC atau ODP).
 * @returns {Promise<Array>} hasil per baris
 */
async function simpanSheet(ws, jenis, opts) {
  const cols = kolom(jenis);
  const peta = bacaKolom(ws, cols);
  const jalur = require('../routes/area');
  const simpan = jenis === 'odc' ? jalur.simpanOdc : jalur.simpanOdp;
  const hasil = [];
  for (let r = 3; r <= ws.rowCount; r++) {
    if (hasil.length >= MAX_BARIS) break;
    const row = ws.getRow(r);
    const nilai = {};
    for (const [col, k] of Object.entries(peta)) nilai[k.field] = selTeks(row.getCell(Number(col)).value);
    const kode = String(nilai.kode || '').trim();
    const nama = String(nilai.nama || '').trim();
    if (!kode && !nama) continue; // baris kosong
    if (/^od[cp]-contoh/i.test(kode) || /contoh/i.test(kode) && /baris ini/i.test(String(nilai.keterangan || ''))) {
      hasil.push({ baris: r, kode, nama, jenis, ok: false, dilewati: true, pesan: 'Baris contoh template dilewati.' });
      continue;
    }

    const b = { ...nilai };
    let salah = '';
    for (const k of cols) {
      const v = nilai[k.field];
      if (k.jenis === 'pilihan' && v) {
        const id = cocokId(k.daftar || [], v, k.ambil || ['nama']);
        if (id == null) {
          salah = `Nilai “${v}” pada kolom ${k.label} tidak dikenal. Lihat sheet “Referensi”.`;
          break;
        }
        b[k.field] = id;
      } else if (k.jenis === 'angka') {
        b[k.field] = v === '' ? '' : String(util.toInt(v));
      }
    }
    if (salah) { hasil.push({ baris: r, kode, nama, jenis, ok: false, pesan: salah }); continue; }

    /* Kapasitas/port total kosong → biarkan bawaan (ODC 8, ODP 8). */
    if (jenis === 'odc' && String(b.port_total || '') === '') b.port_total = '';
    if (jenis === 'odp' && String(b.kapasitas || '') === '') b.kapasitas = 8;

    try {
      const out = await simpan(b, { req: null, aktor: opts.aktor });
      hasil.push(out.ok
        ? { baris: r, kode: out.kode || kode, nama, jenis, ok: true, pesan: out.message }
        : { baris: r, kode, nama, jenis, ok: false, pesan: out.message });
    } catch (err) {
      hasil.push({ baris: r, kode, nama, jenis, ok: false, pesan: 'Galat: ' + err.message });
    }
  }
  return hasil;
}

/**
 * Baca workbook lalu simpan semua baris ODC dan ODP.
 * @param {Buffer} buffer
 * @param {{aktor?:string}} opts
 */
async function impor(buffer, opts = {}) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch (err) {
    return {
      ok: false, ringkas: { total: 0, sukses: 0, gagal: 0, odc: 0, odp: 0 }, hasil: [],
      pesan: 'File tidak bisa dibaca sebagai Excel (.xlsx). Simpan ulang sebagai .xlsx lalu unggah lagi.'
    };
  }

  /* Cari sheet ODC & ODP (nama persis, atau sheet pertama bila hanya satu). */
  const cariSheet = (nama) => wb.worksheets.find(w => w.name.trim().toLowerCase() === nama.toLowerCase());
  let wsOdc = cariSheet('ODC');
  let wsOdp = cariSheet('ODP');
  if (!wsOdc && !wsOdp) {
    /* Satu sheet saja: tentukan dari nama field (ada kolom odc_id → ODP). */
    const ws = wb.worksheets[0];
    if (!ws) {
      return { ok: false, ringkas: { total: 0, sukses: 0, gagal: 0, odc: 0, odp: 0 }, hasil: [], pesan: 'File tidak punya sheet data.' };
    }
    const fields = [];
    ws.getRow(2).eachCell({ includeEmpty: false }, c => fields.push(selTeks(c.value).toLowerCase()));
    if (fields.includes('odc_id') || fields.includes('kapasitas')) wsOdp = ws;
    else wsOdc = ws;
  }

  /* Tolak file yang bukan template ODC/ODP (mis. template pelanggan diunggah
     ke halaman ini) supaya tidak membuat baris perangkat asal-asalan. */
  const punyaKolom = (ws) => {
    if (!ws) return false;
    const isi = [];
    ws.getRow(2).eachCell({ includeEmpty: false }, c => isi.push(selTeks(c.value).toLowerCase()));
    ws.getRow(1).eachCell({ includeEmpty: false }, c => isi.push(selTeks(c.value).toLowerCase()));
    return isi.includes('kode') && isi.includes('nama');
  };
  if ((wsOdc && !punyaKolom(wsOdc)) || (wsOdp && !punyaKolom(wsOdp))) {
    return {
      ok: false, ringkas: { total: 0, sukses: 0, gagal: 0, odc: 0, odp: 0 }, hasil: [],
      pesan: 'File ini bukan template ODC/ODP: kolom “kode” dan “nama” tidak ditemukan pada sheet ODC/ODP. '
        + 'Unduh template dari halaman ini lalu isi kolomnya.'
    };
  }

  const hasil = [];
  if (wsOdc) hasil.push(...await simpanSheet(wsOdc, 'odc', opts));
  if (wsOdp) hasil.push(...await simpanSheet(wsOdp, 'odp', opts));

  const sukses = hasil.filter(h => h.ok).length;
  const gagal = hasil.filter(h => !h.ok && !h.dilewati).length;
  const dilewati = hasil.filter(h => h.dilewati).length;
  const odc = hasil.filter(h => h.jenis === 'odc' && h.ok).length;
  const odp = hasil.filter(h => h.jenis === 'odp' && h.ok).length;
  const ringkas = { total: hasil.length, sukses, gagal, dilewati, odc, odp };
  return {
    ok: sukses > 0, ringkas, hasil,
    pesan: `${odc} ODC & ${odp} ODP disimpan` + (gagal ? `, ${gagal} baris gagal` : '')
      + (dilewati ? `, ${dilewati} dilewati` : '') + '.'
  };
}

module.exports = { kolom, template, impor, cocokId, selTeks, MAX_BARIS };

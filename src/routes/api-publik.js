'use strict';

/**
 * **API publik v1** untuk integrasi vendor.
 *
 * Semua endpoint di bawah `/api/v1/...` memakai autentikasi kunci API
 * (`src/lib/api.js`) dan mengembalikan JSON dengan bentuk seragam:
 *
 *   { ok: true, data: …, meta?: { … } }
 *   { ok: false, error: "<kode>", message: "<penjelasan>" }
 *
 * Endpoint BACA membutuhkan izin `baca`; endpoint TULIS membutuhkan `tulis`.
 * Dokumentasi lengkap (dengan contoh curl) ada di **`/admin/integrasi/api`**
 * dan versi publiknya di **`/api/docs`**.
 */

const express = require('express');
const { db, nextDoc } = require('../db');
const api = require('../lib/api');
const util = require('../lib/util');
const ui = require('../ui');

const r = express.Router();

/* Semua respons API: JSON + tidak di-cache. */
r.use((req, res, next) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'X-API-Key, Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

const gagal = (res, kode, pesan) => res.status(kode).json({ ok: false, error: kode === 404 ? 'not_found' : 'invalid', message: pesan });
const angka = (v, bawaan, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return bawaan;
  return Math.min(max == null ? n : max, Math.max(min == null ? n : min, n));
};

/* ------------------------------------------------------------------ data */

function pelangganRingkas(p) {
  return {
    kode: p.kode,
    nama: p.nama,
    telepon: p.telepon || '',
    email: p.email || '',
    alamat: p.alamat || '',
    area: p.area_nama || '',
    status: p.status_nama || '',
    aktif: !!Number(p.aktif),
    tanggal_daftar: p.tanggal_daftar || '',
    jumlah_layanan: Number(p.jumlah_layanan || 0)
  };
}

function layananRingkas(l) {
  return {
    no_layanan: l.kode,
    pelanggan_kode: l.pelanggan_kode || '',
    pelanggan: l.pelanggan || '',
    paket: l.paket_nama || '',
    kecepatan: l.kecepatan_down ? `${l.kecepatan_down}/${l.kecepatan_up} Mbps` : '',
    tarif: Number(l.tarif || 0),
    status: l.status || '',
    auto_isolir: !!Number(l.auto_isolir),
    tanggal_isolir_berikutnya: l.status === 'aktif' || l.status === 'isolir'
      ? (() => {
        try {
          const iso = require('../lib/isolir');
          const belum = db.prepare(`SELECT MIN(jatuh_tempo) AS t FROM tagihan
            WHERE layanan_id = ? AND status IN ('belum','sebagian')`).get(l.id);
          return belum && belum.t ? iso.tanggalIsolirLayanan(l, belum.t) : '';
        } catch (e) { return ''; }
      })() : '',
    area: l.area_nama || '',
    pppoe_user: l.pppoe_user || '',
    odp: l.odp_kode || '',
    port_odp: l.port_odp == null ? '' : l.port_odp,
    alamat: l.alamat || '',
    koordinat: l.koordinat || '',
    jatuh_tempo: l.jatuh_tempo == null ? '' : l.jatuh_tempo,
    koneksi_status: l.koneksi_status || 'belum',
    koneksi_at: l.koneksi_at || ''
  };
}

function tagihanRingkas(t) {
  return {
    nomor: t.nomor,
    no_layanan: t.kode_layanan || '',
    pelanggan: t.pelanggan || '',
    periode: t.periode,
    jumlah: Number(t.jumlah || 0),
    pajak: Number(t.pajak || 0),
    biaya_admin: Number(t.biaya_admin || 0),
    kode_unik: Number(t.kode_unik || 0),
    total: Number(t.total || 0),
    dibayar: Number(t.dibayar || 0),
    sisa: Math.max(0, Number(t.total || 0) - Number(t.dibayar || 0)),
    status: t.status,
    jatuh_tempo: t.jatuh_tempo || '',
    dibayar_at: t.paid_at || '',
    url_invoice: `/invoice/${encodeURIComponent(t.nomor)}`
  };
}

/* --------------------------------------------------------------- ping */

r.get('/ping', api.auth(), api.catatAkhir, (req, res) => {
  res.json({
    ok: true,
    data: {
      aplikasi: 'BillingNet',
      versi_api: 'v1',
      waktu_server: new Date().toISOString(),
      klien: { nama: req.apiKlien.nama, izin: req.apiKlien.izin },
      perusahaan: require('../db').getSetting('situs.nama', '')
    }
  });
});

/* ----------------------------------------------------------- pelanggan */

r.get('/pelanggan', api.auth(), api.catatAkhir, (req, res) => {
  const q = String(req.query.q || '').trim();
  const limit = angka(req.query.limit, 50, 1, 200);
  const offset = angka(req.query.offset, 0, 0, 1000000);
  const where = [];
  const nilai = [];
  if (q) {
    where.push('(p.nama LIKE ? OR p.kode LIKE ? OR p.telepon LIKE ?)');
    nilai.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (req.query.aktif === '1' || req.query.aktif === '0') {
    where.push('p.aktif = ?');
    nilai.push(req.query.aktif === '1' ? 1 : 0);
  }
  const sql = `SELECT p.*, a.nama AS area_nama, s.nama AS status_nama,
      (SELECT COUNT(*) FROM layanan l WHERE l.pelanggan_id = p.id) AS jumlah_layanan
    FROM pelanggan p LEFT JOIN area a ON a.id = p.area_id LEFT JOIN status_pelanggan s ON s.id = p.status_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY p.id DESC LIMIT ? OFFSET ?`;
  const rows = db.prepare(sql).all(...nilai, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) n FROM pelanggan p ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`)
    .get(...nilai).n;
  res.json({ ok: true, data: rows.map(pelangganRingkas), meta: { total, limit, offset } });
});

r.get('/pelanggan/:kode', api.auth(), api.catatAkhir, (req, res) => {
  const kode = String(req.params.kode || '').trim();
  const p = db.prepare(`SELECT p.*, a.nama AS area_nama, s.nama AS status_nama
    FROM pelanggan p LEFT JOIN area a ON a.id = p.area_id LEFT JOIN status_pelanggan s ON s.id = p.status_id
    WHERE p.kode = ? OR p.id = ?`).get(kode, Number(kode) || 0);
  if (!p) return gagal(res, 404, `Pelanggan “${kode}” tidak ditemukan.`);
  const layanan = db.prepare(`SELECT l.*, pk.nama AS paket_nama, pk.kecepatan_down, pk.kecepatan_up,
      ar.nama AS area_nama, o.kode AS odp_kode, p2.kode AS pelanggan_kode, p2.nama AS pelanggan
    FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id LEFT JOIN area ar ON ar.id = l.area_id
    LEFT JOIN odp o ON o.id = l.odp_id LEFT JOIN pelanggan p2 ON p2.id = l.pelanggan_id
    WHERE l.pelanggan_id = ? ORDER BY l.id`).all(p.id);
  const tagihan = db.prepare(`SELECT t.*, l.kode AS kode_layanan, p2.nama AS pelanggan
    FROM tagihan t LEFT JOIN layanan l ON l.id = t.layanan_id LEFT JOIN pelanggan p2 ON p2.id = t.pelanggan_id
    WHERE t.pelanggan_id = ? ORDER BY t.periode DESC LIMIT 12`).all(p.id);
  res.json({
    ok: true,
    data: {
      ...pelangganRingkas(p),
      nomor_identitas: p.nomor_identitas || '',
      koordinat: p.koordinat || '',
      layanan: layanan.map(layananRingkas),
      tagihan: tagihan.map(tagihanRingkas),
      tunggakan: tagihan
        .filter(t => ['belum', 'sebagian'].includes(String(t.status)))
        .reduce((n, t) => n + Math.max(0, Number(t.total || 0) - Number(t.dibayar || 0)), 0)
    }
  });
});

/* -------------------------------------------------------------- layanan */

r.get('/layanan', api.auth(), api.catatAkhir, (req, res) => {
  const status = String(req.query.status || '').trim();
  const limit = angka(req.query.limit, 50, 1, 200);
  const offset = angka(req.query.offset, 0, 0, 1000000);
  const where = [];
  const nilai = [];
  if (status) { where.push('l.status = ?'); nilai.push(status); }
  if (String(req.query.q || '').trim()) {
    where.push('(l.kode LIKE ? OR p.nama LIKE ? OR l.pppoe_user LIKE ?)');
    const q = `%${String(req.query.q).trim()}%`;
    nilai.push(q, q, q);
  }
  const rows = db.prepare(`SELECT l.*, pk.nama AS paket_nama, pk.kecepatan_down, pk.kecepatan_up,
      ar.nama AS area_nama, o.kode AS odp_kode, p.kode AS pelanggan_kode, p.nama AS pelanggan
    FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id LEFT JOIN area ar ON ar.id = l.area_id
    LEFT JOIN odp o ON o.id = l.odp_id LEFT JOIN pelanggan p ON p.id = l.pelanggan_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.id DESC LIMIT ? OFFSET ?`)
    .all(...nilai, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) n FROM layanan l LEFT JOIN pelanggan p ON p.id = l.pelanggan_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).get(...nilai).n;
  res.json({ ok: true, data: rows.map(layananRingkas), meta: { total, limit, offset } });
});

r.get('/layanan/:kode', api.auth(), api.catatAkhir, async (req, res) => {
  const kode = String(req.params.kode || '').trim();
  const l = db.prepare(`SELECT l.*, pk.nama AS paket_nama, pk.kecepatan_down, pk.kecepatan_up,
      ar.nama AS area_nama, o.kode AS odp_kode, p.kode AS pelanggan_kode, p.nama AS pelanggan
    FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id LEFT JOIN area ar ON ar.id = l.area_id
    LEFT JOIN odp o ON o.id = l.odp_id LEFT JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE l.kode = ? OR l.id = ?`).get(kode, Number(kode) || 0);
  if (!l) return gagal(res, 404, `Layanan “${kode}” tidak ditemukan.`);
  const tagihan = db.prepare(`SELECT t.*, l2.kode AS kode_layanan, p2.nama AS pelanggan
    FROM tagihan t LEFT JOIN layanan l2 ON l2.id = t.layanan_id LEFT JOIN pelanggan p2 ON p2.id = t.pelanggan_id
    WHERE t.layanan_id = ? ORDER BY t.periode DESC LIMIT 12`).all(l.id);
  let koneksi = null;
  if (req.query.cek_koneksi === '1') {
    try {
      const k = require('../lib/koneksi');
      const out = k.cek(l, { force: true });
      koneksi = out && typeof out.then === 'function' ? await out : out;
    } catch (e) { koneksi = { status: 'gagal', keterangan: e.message }; }
  }
  res.json({
    ok: true,
    data: {
      ...layananRingkas(l),
      tagihan: tagihan.map(tagihanRingkas),
      tunggakan: tagihan.filter(t => ['belum', 'sebagian'].includes(String(t.status)))
        .reduce((n, t) => n + Math.max(0, Number(t.total || 0) - Number(t.dibayar || 0)), 0),
      koneksi
    }
  });
});

/* -------------------------------------------------------------- tagihan */

r.get('/tagihan', api.auth(), api.catatAkhir, (req, res) => {
  const where = [];
  const nilai = [];
  const status = String(req.query.status || '').trim();
  if (status) { where.push('t.status = ?'); nilai.push(status); }
  if (String(req.query.periode || '').trim()) { where.push('t.periode = ?'); nilai.push(String(req.query.periode).trim()); }
  if (String(req.query.no_layanan || '').trim()) { where.push('l.kode = ?'); nilai.push(String(req.query.no_layanan).trim()); }
  const limit = angka(req.query.limit, 50, 1, 200);
  const offset = angka(req.query.offset, 0, 0, 1000000);
  const rows = db.prepare(`SELECT t.*, l.kode AS kode_layanan, p.nama AS pelanggan
    FROM tagihan t LEFT JOIN layanan l ON l.id = t.layanan_id LEFT JOIN pelanggan p ON p.id = t.pelanggan_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.periode DESC, t.id DESC LIMIT ? OFFSET ?`)
    .all(...nilai, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) n FROM tagihan t LEFT JOIN layanan l ON l.id = t.layanan_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).get(...nilai).n;
  res.json({ ok: true, data: rows.map(tagihanRingkas), meta: { total, limit, offset } });
});

r.get('/tagihan/:nomor', api.auth(), api.catatAkhir, (req, res) => {
  const nomor = String(req.params.nomor || '').trim();
  const t = db.prepare(`SELECT t.*, l.kode AS kode_layanan, l.id AS layanan_id, p.nama AS pelanggan, p.kode AS pelanggan_kode,
      p.telepon, pk.nama AS paket_nama
    FROM tagihan t LEFT JOIN layanan l ON l.id = t.layanan_id LEFT JOIN pelanggan p ON p.id = t.pelanggan_id
    LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE t.nomor = ? OR t.id = ?`).get(nomor, Number(nomor) || 0);
  if (!t) return gagal(res, 404, `Tagihan “${nomor}” tidak ditemukan.`);
  /* Nama metode diambil dari master `metode_pembayaran` (kolom tabel pembayaran
     bernama `metode_id`, bukan `metode`). */
  const pembayaran = db.prepare(`SELECT pb.jumlah, mp.nama AS metode_nama, pb.tanggal, pb.referensi, pb.provider
    FROM pembayaran pb LEFT JOIN metode_pembayaran mp ON mp.id = pb.metode_id
    WHERE pb.tagihan_id = ? ORDER BY pb.id`).all(t.id);
  res.json({
    ok: true,
    data: {
      ...tagihanRingkas(t),
      paket: t.paket_nama || '',
      pelanggan_telepon: t.telepon || '',
      pembayaran: pembayaran.map(x => ({
        jumlah: Number(x.jumlah || 0), metode: x.metode_nama || '', tanggal: x.tanggal || '',
        referensi: x.referensi || '', provider: x.provider || ''
      }))
    }
  });
});

/* ---------------------------------------------------------------- tiket */

r.post('/tiket', api.auth({ izin: 'tulis' }), api.catatAkhir, async (req, res) => {
  const b = req.body || {};
  const judul = String(b.judul || b.topik || '').trim();
  const keluhan = String(b.keluhan || b.deskripsi || '').trim();
  if (!judul) return gagal(res, 400, 'Kolom “judul” wajib diisi.');
  /* Pelanggan: dicari dari no. layanan / kode pelanggan / no. HP. */
  const cari = String(b.no_layanan || b.pelanggan || b.telepon || '').trim();
  let layanan = null;
  let pelanggan = null;
  if (cari) {
    layanan = db.prepare('SELECT * FROM layanan WHERE kode = ?').get(cari) || null;
    if (layanan) pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(layanan.pelanggan_id) || null;
    if (!pelanggan) pelanggan = db.prepare('SELECT * FROM pelanggan WHERE kode = ? OR telepon = ?').get(cari, cari) || null;
    if (pelanggan && !layanan) {
      layanan = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pelanggan.id) || null;
    }
  }
  if (!pelanggan) return gagal(res, 400, `Pelanggan untuk “${cari}” tidak ditemukan. Kirim no_layanan, kode pelanggan, atau telepon yang benar.`);
  const kategori = String(b.kategori || 'gangguan') === 'pemasangan' ? 'pemasangan' : 'gangguan';
  const prioritas = ['rendah', 'normal', 'tinggi'].includes(String(b.prioritas || '')) ? String(b.prioritas) : 'tinggi';
  const sla = angka(b.sla_jam, 24, 1, 720);
  const nomor = nextDoc('TKT', 'tiket', 'nomor');
  /* `created_by` bukan kolom tabel tiket; pembuat dicatat di komentar pertama
     dan di log integrasi (nama klien API), seperti tiket otomatis sistem. */
  const info = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, judul, deskripsi, kategori, prioritas,
      status, sla_jam, sumber, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    nomor, pelanggan.id, layanan ? layanan.id : null, judul, keluhan, kategori, prioritas,
    'baru', sla, 'api', new Date().toISOString(), new Date().toISOString()
  );
  const tiketId = info.lastInsertRowid;
  db.prepare(`INSERT INTO tiket_komentar (tiket_id, user_nama, isi, created_at) VALUES (?,?,?,?)`)
    .run(tiketId, `API: ${req.apiKlien.nama}`, keluhan || judul, new Date().toISOString());
  util.logIntegrasi('api', 'buat tiket', 'ok', `${nomor} · ${judul}`, `klien-${req.apiKlien.id}`, 0);
  /* Notifikasi mengikuti setelan Otomatis Kirim (kegagalan tidak membatalkan tiket). */
  let wa = '';
  try {
    const out = require('../lib/notif');
    const hasilWa = await out.eventTiketBaru(tiketId);
    wa = hasilWa && hasilWa.message ? hasilWa.message : 'notifikasi diproses';
  } catch (e) { wa = 'notifikasi gagal: ' + e.message; }
  res.status(201).json({
    ok: true,
    data: {
      nomor, tiket_id: tiketId, judul, keluhan, kategori, prioritas, status: 'baru', sla_jam: sla,
      pelanggan: pelanggan.nama, no_layanan: layanan ? layanan.kode : '', dibuat: new Date().toISOString(),
      notifikasi: wa
    }
  });
});

/* --------------------------------------------------------- dokumentasi */

/**
 * Dokumentasi **publik** (tanpa kunci API) — dipasang di `/api/docs` dan
 * `/api/endpoints` lewat router terpisah agar tidak berada di bawah `/api/v1`
 * (yang seluruhnya butuh kunci). Vendor memakai ini untuk membaca kontrak.
 */
const publik = express.Router();
publik.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
});

publik.get('/docs', (req, res) => {
  const docs = require('../lib/api-docs');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(docs.halamanPublik(req));
});

/** Daftar endpoint dalam bentuk JSON (untuk Postman / klien otomatis). */
publik.get('/endpoints', (req, res) => {
  const docs = require('../lib/api-docs');
  const base = api.baseUrl(req);
  res.json({
    ok: true,
    data: docs.endpoint().map(e => ({ ...e, url: base + e.path })),
    meta: { base_url: base, versi: 'v1' }
  });
});

/* Alias di dalam v1: /api/v1/docs & /api/v1/endpoints tetap dilayani. */
r.get('/docs', (req, res) => {
  const docs = require('../lib/api-docs');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(docs.halamanPublik(req));
});
r.get('/endpoints', (req, res) => {
  const docs = require('../lib/api-docs');
  const base = api.baseUrl(req);
  res.json({ ok: true, data: docs.endpoint().map(e => ({ ...e, url: base + e.path })), meta: { base_url: base, versi: 'v1' } });
});

module.exports = r;
module.exports.dokumentasi = publik;

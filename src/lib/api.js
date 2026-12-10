'use strict';

/**
 * **API publik untuk vendor** — autentikasi kunci, pembatasan laju, dan pencatatan.
 *
 * Base URL produksi: **https://internet.cisfo.co.id** (bisa diubah di
 * Pengaturan → API & Dokumentasi, setting `api.base_url`).
 *
 * Kunci API disimpan sebagai **hash SHA-256** (`api_klien.kunci_hash`); nilai
 * aslinya hanya ditampilkan satu kali saat dibuat, karena itu tidak ada endpoint
 * yang bisa membacanya kembali. Setiap permintaan dicatat di `api_log`
 * (kunci, endpoint, status, IP, durasi) sehingga vendor bisa diaudit.
 *
 * Autentikasi diterima dari header:
 *   • `X-API-Key: <kunci>`
 *   • `Authorization: Bearer <kunci>`
 * atau query `?api_key=` (untuk uji cepat; tetap dicatat).
 */

const crypto = require('crypto');
const { db, nowISO, getSetting } = require('../db');
const util = require('./util');

/** Base URL yang dipakai dokumentasi & contoh (bisa diubah admin). */
function baseUrl(req) {
  const set = String(getSetting('api.base_url', '') || '').trim().replace(/\/+$/, '');
  if (set) return set;
  /* Cadangan: origin publik request (dipakai saat pengujian / instalasi baru). */
  const website = String(getSetting('situs.website', '') || '').trim().replace(/\/+$/, '');
  if (website) return website;
  if (req) {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
    const base = String(req.headers['x-public-base-path'] || '');
    if (host) return `${proto}://${host}${base}`.replace(/\/+$/, '');
  }
  return 'https://internet.cisfo.co.id';
}

function hash(kunci) {
  return crypto.createHash('sha256').update(String(kunci || '')).digest('hex');
}

/** Buat kunci baru: `bn_` + 40 karakter acak. Nilai asli hanya dikembalikan sekali. */
function buatKunci() {
  return 'bn_' + crypto.randomBytes(20).toString('hex');
}

/**
 * Daftar klien API. `kunci` sengaja TIDAK pernah dikirim ke browser.
 */
function daftarKlien() {
  return db.prepare(`SELECT id, nama, vendor, keterangan, aktif, izin, terakhir_at, terakhir_ip,
      pemakaian, created_at FROM api_klien ORDER BY id`).all();
}

/**
 * Simpan klien baru; mengembalikan `{ok, kunci, id, message}`.
 * `kunci` hanya ada pada hasil pemanggilan ini.
 */
function buatKlien(data = {}) {
  const nama = String(data.nama || '').trim();
  if (!nama) return { ok: false, message: 'Nama klien/vendor wajib diisi.' };
  const kunci = buatKunci();
  const izin = String(data.izin || 'baca').trim() || 'baca';
  const info = db.prepare(`INSERT INTO api_klien (nama, vendor, keterangan, kunci_hash, izin, aktif, created_at)
    VALUES (?,?,?,?,?,?,?)`).run(
    nama, String(data.vendor || '').trim(), String(data.keterangan || '').trim(),
    hash(kunci), izin, data.aktif == null ? 1 : (data.aktif ? 1 : 0), nowISO()
  );
  util.logIntegrasi('api', 'buat kunci API', 'ok', `klien “${nama}” (izin ${izin})`, `klien-${info.lastInsertRowid}`, 0);
  return { ok: true, id: info.lastInsertRowid, kunci, izin, message: `Kunci API untuk “${nama}” dibuat.` };
}

/** Ganti kunci klien (kunci lama langsung tidak berlaku). */
function gantiKunci(id) {
  const klien = db.prepare('SELECT * FROM api_klien WHERE id = ?').get(Number(id) || 0);
  if (!klien) return { ok: false, message: 'Klien API tidak ditemukan.' };
  const kunci = buatKunci();
  db.prepare('UPDATE api_klien SET kunci_hash = ?, terakhir_at = NULL, terakhir_ip = NULL WHERE id = ?').run(hash(kunci), klien.id);
  util.logIntegrasi('api', 'ganti kunci API', 'ok', `klien “${klien.nama}”`, `klien-${klien.id}`, 0);
  return { ok: true, kunci, message: `Kunci API “${klien.nama}” diganti. Kunci lama tidak berlaku lagi.` };
}

function setAktif(id, aktif) {
  const n = db.prepare('UPDATE api_klien SET aktif = ? WHERE id = ?').run(aktif ? 1 : 0, Number(id) || 0).changes;
  return { ok: n > 0, message: n ? `Klien API ${aktif ? 'diaktifkan' : 'dinonaktifkan'}.` : 'Klien API tidak ditemukan.' };
}

function hapusKlien(id) {
  const klien = db.prepare('SELECT * FROM api_klien WHERE id = ?').get(Number(id) || 0);
  if (!klien) return { ok: false, message: 'Klien API tidak ditemukan.' };
  db.prepare('DELETE FROM api_klien WHERE id = ?').run(klien.id);
  return { ok: true, message: `Klien API “${klien.nama}” dihapus.` };
}

/** Ambil kunci dari header/query. */
function kunciDariReq(req) {
  const h = req.headers || {};
  const dariHeader = String(h['x-api-key'] || '').trim()
    || (String(h.authorization || '').replace(/^Bearer\s+/i, '').trim());
  if (dariHeader) return dariHeader;
  const q = req.query ? req.query.api_key : '';
  return String(q || '').trim();
}

/* Pembatasan laju sederhana di memori proses (per klien): 120 permintaan/menit. */
const hitung = new Map();
function batasTerlewati(id) {
  const batas = Math.max(10, Number(getSetting('api.rate_limit_menit', '120')) || 120);
  const sekarang = Date.now();
  const rec = hitung.get(id) || { mulai: sekarang, n: 0 };
  if (sekarang - rec.mulai > 60000) { rec.mulai = sekarang; rec.n = 0; }
  rec.n += 1;
  hitung.set(id, rec);
  return { lewat: rec.n > batas, batas, n: rec.n };
}

function catat(clien, req, status, mulai) {
  try {
    db.prepare(`INSERT INTO api_log (klien_id, kunci_nama, metode, path, status, ip, durasi_ms, created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      clien ? clien.id : null, clien ? clien.nama : '-', req.method,
      String(req.originalUrl || req.url || '').slice(0, 300), status,
      String(req.ip || ''), Date.now() - mulai, nowISO()
    );
    if (clien) {
      db.prepare('UPDATE api_klien SET terakhir_at = ?, terakhir_ip = ?, pemakaian = COALESCE(pemakaian,0)+1 WHERE id = ?')
        .run(nowISO(), String(req.ip || ''), clien.id);
    }
  } catch (e) { /* pencatatan tidak boleh menggagalkan permintaan */ }
}

/**
 * Middleware autentikasi API.
 * @param {{izin?:'baca'|'tulis'}} opsi
 */
function auth(opsi = {}) {
  return (req, res, next) => {
    const mulai = Date.now();
    res.setHeader('X-Api-Version', 'v1');
    const kunci = kunciDariReq(req);
    if (!kunci) {
      catat(null, req, 401, mulai);
      return res.status(401).json({
        ok: false, error: 'unauthorized',
        message: 'Kunci API belum dikirim. Sertakan header X-API-Key atau Authorization: Bearer <kunci>.'
      });
    }
    const clien = db.prepare('SELECT * FROM api_klien WHERE kunci_hash = ?').get(hash(kunci));
    if (!clien) {
      catat(null, req, 401, mulai);
      return res.status(401).json({ ok: false, error: 'invalid_key', message: 'Kunci API tidak dikenal.' });
    }
    if (!Number(clien.aktif)) {
      catat(clien, req, 403, mulai);
      return res.status(403).json({ ok: false, error: 'inactive', message: `Kunci API “${clien.nama}” nonaktif.` });
    }
    const izin = String(clien.izin || 'baca');
    if (opsi.izin === 'tulis' && izin !== 'tulis') {
      catat(clien, req, 403, mulai);
      return res.status(403).json({
        ok: false, error: 'forbidden',
        message: `Kunci API “${clien.nama}” hanya berizin baca (read-only). Minta admin menaikkan izin menjadi “tulis”.`
      });
    }
    const laju = batasTerlewati(clien.id);
    if (laju.lewat) {
      catat(clien, req, 429, mulai);
      res.setHeader('Retry-After', '60');
      return res.status(429).json({
        ok: false, error: 'rate_limited',
        message: `Terlalu banyak permintaan (batas ${laju.batas}/menit). Coba lagi setelah 60 detik.`
      });
    }
    req.apiKlien = clien;
    res.locals.apiMulai = mulai;
    next();
  };
}

/**
 * Catat respons akhir (status sebenarnya).
 * WAJIB memanggil `next()` — tanpa itu permintaan berhenti di middleware ini
 * dan klien menunggu selamanya (bug yang sempat terjadi).
 */
function catatAkhir(req, res, next) {
  res.on('finish', () => catat(req.apiKlien || null, req, res.statusCode, res.locals.apiMulai || Date.now()));
  next();
}

/** Ringkasan pemakaian untuk halaman dokumentasi. */
function ringkasPemakaian() {
  const total = db.prepare('SELECT COUNT(*) n FROM api_log').get().n;
  const hari = db.prepare("SELECT COUNT(*) n FROM api_log WHERE created_at >= ?").get(
    new Date(Date.now() - 86400000).toISOString()).n;
  const gagal = db.prepare("SELECT COUNT(*) n FROM api_log WHERE status >= 400 AND created_at >= ?").get(
    new Date(Date.now() - 86400000).toISOString()).n;
  return { total, hari, gagal };
}

module.exports = {
  baseUrl, hash, buatKunci, daftarKlien, buatKlien, gantiKunci, setAktif, hapusKlien,
  kunciDariReq, auth, catatAkhir, ringkasPemakaian
};

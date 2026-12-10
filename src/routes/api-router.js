'use strict';

/**
 * Endpoint JSON untuk form input pelanggan (bagian Konfigurasi Mikrotik,
 * port ODP, dan peta). Semua data router diambil nyata lewat cache/TTL router.
 */

const express = require('express');
const { db, getSetting } = require('../db');
const auth = require('../auth');
const mikrotik = require('../integrations/mikrotik');
const cache = require('../integrations/cache');
const olt = require('../integrations/olt');
const ontStok = require('../lib/ont-stok');
const kode = require('../lib/kode');
const koneksi = require('../lib/koneksi');
const kodeLayananBerikut = kode.kodeBerikut;

const r = express.Router();

function deviceOf(req) {
  const id = Number(req.params.id) || 0;
  return db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(id);
}

/* ------------------------------------------------------- status koneksi */

r.get('/api/mikrotik/:id/status', auth.guard('layanan'), async (req, res) => {
  const dev = deviceOf(req);
  if (!dev) return res.status(404).json({ ok: false, message: 'Router tidak ditemukan.' });
  const out = await mikrotik.test(dev);
  db.prepare('UPDATE mikrotik SET status=?, latency_ms=?, versi=?, uptime=?, checked_at=? WHERE id=?')
    .run(out.ok ? 'online' : 'offline', out.latency || null, out.version || '', out.uptime || '', new Date().toISOString(), dev.id);
  res.json({
    ok: out.ok, message: out.message, version: out.version || '', latency: out.latency || 0,
    target: mikrotik.describe(dev).target, transport: mikrotik.transportOf(dev)
  });
});

/* ------------------------------------------------- profil PPP di router */

r.get('/api/mikrotik/:id/profiles', auth.guard('layanan'), async (req, res) => {
  const dev = deviceOf(req);
  if (!dev) return res.status(404).json({ ok: false, message: 'Router tidak ditemukan.' });
  try {
    const got = await cache.fetchCached(dev, 'profile', () => mikrotik.pppProfiles(dev), { force: req.query.fresh === '1' });
    res.json({ ok: true, profiles: got.data, fromCache: got.fromCache, age: got.age, ttl: got.ttl, message: got.fromCache ? `Data diambil dari cache router update ${Math.round(got.age / 60)} menit yang lalu.` : 'Data diambil langsung dari router.' });
  } catch (err) {
    res.json({ ok: false, profiles: [], message: err.message });
  }
});

/* ------------------------------------------------- secret PPP di router */

r.get('/api/mikrotik/:id/secrets', auth.guard('layanan'), async (req, res) => {
  const dev = deviceOf(req);
  if (!dev) return res.status(404).json({ ok: false, message: 'Router tidak ditemukan.' });
  try {
    const got = await cache.fetchCached(dev, 'secret', () => mikrotik.pppSecrets(dev), { force: req.query.fresh === '1' });
    const terpakai = new Set(db.prepare("SELECT pppoe_user FROM layanan WHERE pppoe_user <> ''").all().map(x => x.pppoe_user));
    res.json({
      ok: true, fromCache: got.fromCache, age: got.age, ttl: got.ttl,
      message: got.fromCache ? `Data diambil dari cache router update ${Math.round(got.age / 60)} menit yang lalu.` : 'Data diambil langsung dari router.',
      secrets: got.data.map(s => ({
        name: s.name, profile: s.profile || 'default', service: s.service || 'pppoe',
        disabled: !!s.disabled, terpakai: terpakai.has(s.name)
      }))
    });
  } catch (err) {
    res.json({ ok: false, secrets: [], message: err.message });
  }
});

/**
 * **Satu** PPPoE secret lengkap dengan **kata sandinya**, dipakai form
 * Pelanggan Baru → Konfigurasi Mikrotik → Sinkronisasi User agar field
 * “Profil tujuan” & “Kata Sandi baru” terisi otomatis sesuai data router
 * milik user yang dipilih.
 *
 * Kenapa endpoint terpisah: `/secrets` sengaja **tidak** memuat password
 * (daftar bisa berisi ratusan user). Di sini password hanya dikirim untuk
 * SATU user yang benar-benar dipilih admin, memakai cache router yang sama
 * sehingga tidak menambah beban perangkat. Setiap pembacaan dicatat di
 * `log_integrasi` sebagai jejak audit.
 *
 * GET /admin/api/mikrotik/:id/secret?name=ckn00004
 */
r.get('/api/mikrotik/:id/secret', auth.guard('layanan'), async (req, res) => {
  const dev = deviceOf(req);
  if (!dev) return res.status(404).json({ ok: false, message: 'Router tidak ditemukan.' });
  const nama = String(req.query.name == null ? '' : req.query.name).trim();
  if (!nama) return res.status(400).json({ ok: false, message: 'Nama user router belum dipilih.' });
  try {
    const got = await cache.fetchCached(dev, 'secret', () => mikrotik.pppSecrets(dev), { force: req.query.fresh === '1' });
    const daftar = Array.isArray(got.data) ? got.data : [];
    const s = daftar.find(x => String(x.name) === nama) || null;
    if (!s) {
      return res.json({ ok: false, message: `User “${nama}” tidak ada di router ${dev.nama}.` });
    }
    require('../lib/util').logIntegrasi('mikrotik', `baca secret ${nama}`, 'ok',
      `Profil & kata sandi dibaca untuk mode Sinkronisasi User oleh ${req.user ? req.user.nama : 'admin'}`,
      dev.nama, 0);
    res.json({
      ok: true, fromCache: got.fromCache, age: got.age,
      message: got.fromCache
        ? `Data user diambil dari cache router update ${Math.round(got.age / 60)} menit yang lalu.`
        : 'Data user diambil langsung dari router.',
      secret: {
        name: s.name,
        profile: s.profile || 'default',
        password: s.password == null ? '' : String(s.password),
        service: s.service || 'pppoe',
        disabled: !!s.disabled
      }
    });
  } catch (err) {
    res.json({ ok: false, message: err.message });
  }
});

/* --------------------------------------------------------- port ODP */

/**
 * Daftar port ODC induk beserta status terpakai (untuk form ODP).
 * Port yang sudah dipakai ODP lain ditandai `terpakai` sehingga tidak bisa dipilih.
 */
/**
 * Rekomendasi ODP terdekat dari koordinat calon pelanggan — memakai **jarak jalur
 * jalan** (OSRM), bukan garis lurus. Balasan memuat jalur (geometry) ODP terpilih
 * supaya bisa digambar di peta, plus URL Google Maps (rute berkendara) & Street View.
 *
 * GET /admin/api/odp-terdekat?koordinat=-6.9,107.6&area_id=1&limit=5&rute=1
 */
r.get('/api/odp-terdekat', auth.guard('layanan'), async (req, res) => {
  const koordinat = req.query.koordinat || req.query.latlng || '';
  const jarak = require('../lib/jarak');
  const ruteLib = require('../lib/rute');
  let out;
  try {
    out = await ruteLib.rekomendasiJalan(koordinat, {
      area_id: req.query.area_id, limit: Number(req.query.limit) || 5
    });
  } catch (err) {
    return res.json({ ok: false, message: 'Gagal menghitung jarak: ' + err.message, daftar: [], pilihan: null });
  }
  if (!out.ok) {
    return res.json({ ok: false, message: out.alasan || 'Koordinat belum diisi / tidak valid.', daftar: [], pilihan: null });
  }

  const p = out.pilihan;
  res.json({
    ok: true,
    message: out.alasan,
    sumber: out.sumber,
    keterangan: out.keterangan,
    titik: out.titik || null,
    pilihan: p ? {
      id: p.odp.id, kode: p.odp.kode, nama: p.odp.nama, odc: p.odp.odc_kode || '',
      koordinat: p.odp.koordinat,
      jarak: p.jarak,
      jarak_teks: p.jarak_teks,
      jarak_lurus: p.jarak_lurus,
      jarak_lurus_teks: p.jarak_lurus_teks,
      durasi_detik: p.durasi_detik,
      durasi_teks: p.durasi_teks,
      sumber: p.sumber,
      kapasitas: p.kapasitas, terpakai: p.terpakai, sisa: p.sisa,
      maps_url: ruteLib.urlMapsRute(out.titik, p.odp.koordinat),
      streetview: ruteLib.urlStreetView(p.odp.koordinat)
    } : null,
    rute: out.rute ? {
      sumber: out.rute.sumber, jarak_m: out.rute.jarak_m, durasi_detik: out.rute.durasi_detik,
      geometri: out.rute.geometri, keterangan: out.rute.keterangan
    } : null,
    daftar: (out.daftar || []).map(h => ({
      id: h.odp.id, kode: h.odp.kode, nama: h.odp.nama, koordinat: h.odp.koordinat,
      jarak: h.jarak, jarak_teks: h.jarak_teks,
      jarak_lurus: h.jarak_lurus, jarak_lurus_teks: h.jarak_lurus_teks,
      durasi_detik: h.durasi_detik, durasi_teks: h.durasi_teks,
      sisa: h.sisa, kapasitas: h.kapasitas, keterangan: h.port_teks, sumber: h.sumber,
      maps_url: ruteLib.urlMapsRute(out.titik, h.odp.koordinat),
      streetview: ruteLib.urlStreetView(h.odp.koordinat)
    }))
  });
});

/**
 * Jalur jalan ke satu ODP tertentu (dipakai tombol “Rute” pada tabel rekomendasi).
 * GET /admin/api/rute-odp?koordinat=-6.9,107.6&odp_id=3
 */
r.get('/api/rute-odp', auth.guard('layanan'), async (req, res) => {
  const { db } = require('../db');
  const ruteLib = require('../lib/rute');
  const jarak = require('../lib/jarak');
  const odp = db.prepare('SELECT * FROM odp WHERE id = ?').get(Number(req.query.odp_id) || 0);
  if (!odp) return res.status(404).json({ ok: false, message: 'ODP tidak ditemukan.' });
  const titik = jarak.titik(req.query.koordinat || req.query.latlng || '');
  if (!titik) return res.json({ ok: false, message: 'Koordinat calon pelanggan belum diisi.' });
  if (!jarak.titik(odp.koordinat)) {
    return res.json({ ok: false, message: `ODP ${odp.kode} belum punya koordinat sehingga rute tidak bisa dihitung.` });
  }
  const out = await ruteLib.ruteJalan(titik, odp.koordinat);
  res.json({
    ok: !!out.ok,
    message: out.keterangan,
    sumber: out.sumber,
    jarak_m: out.jarak_m,
    jarak_teks: jarak.formatJarak(out.jarak_m),
    jarak_lurus_teks: jarak.formatJarak(jarak.jarakMeter(titik, odp.koordinat)),
    durasi_detik: out.durasi_detik,
    durasi_teks: out.durasi_detik ? ruteLib.formatDurasi(out.durasi_detik) : '',
    geometri: out.geometri || [],
    maps_url: ruteLib.urlMapsRute(titik, odp.koordinat),
    streetview: ruteLib.urlStreetView(odp.koordinat),
    odp: { id: odp.id, kode: odp.kode, nama: odp.nama, koordinat: odp.koordinat }
  });
});

r.get('/api/odc-ports', auth.guard('jaringan'), (req, res) => {
  const odc = db.prepare('SELECT * FROM odc WHERE id = ?').get(Number(req.query.odc_id) || 0);
  if (!odc) return res.status(404).json({ ok: false, message: 'ODC tidak ditemukan.' });
  const total = Number(odc.port_total || 0);
  const dipakai = db.prepare('SELECT id, kode, nama, odc_port FROM odp WHERE odc_id = ? AND odc_port IS NOT NULL').all(odc.id);
  const map = new Map(dipakai.map(x => [Number(x.odc_port), x]));
  const ports = [];
  for (let i = 1; i <= Math.max(total, ...dipakai.map(x => Number(x.odc_port) || 0)); i++) {
    const isi = map.get(i);
    ports.push({
      port: i, terpakai: !!isi, kode: isi ? isi.kode : '', nama: isi ? isi.nama : '',
      milik_sendiri: isi && String(isi.id) === String(req.query.odp_id || ''),
      di_luar_kapasitas: total > 0 && i > total
    });
  }
  res.json({
    ok: true, odc: { id: odc.id, kode: odc.kode, nama: odc.nama, port_total: total },
    terpakai: dipakai.length, tersedia: Math.max(0, total - dipakai.length), ports
  });
});

r.get('/api/odp/:id/ports', auth.guard('layanan'), (req, res) => {
  const odp = db.prepare('SELECT * FROM odp WHERE id = ?').get(Number(req.params.id) || 0);
  if (!odp) return res.status(404).json({ ok: false, message: 'ODP tidak ditemukan.' });
  const kapasitas = Number(odp.kapasitas || odp.port_total || 8);
  const dipakai = db.prepare(`SELECT l.port_odp, l.kode, p.nama AS pelanggan, l.status
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE l.odp_id = ? AND l.port_odp IS NOT NULL ORDER BY l.port_odp`).all(odp.id);
  const map = new Map(dipakai.map(x => [Number(x.port_odp), x]));
  const ports = [];
  for (let i = 1; i <= kapasitas; i++) {
    const isi = map.get(i);
    ports.push({
      port: i, terpakai: !!isi,
      kode: isi ? isi.kode : '', pelanggan: isi ? isi.pelanggan : '', status: isi ? isi.status : '',
      milik_sendiri: isi && String(isi.kode) === String(req.query.kode || '')
    });
  }
  // port di luar kapasitas (mis. ODP diperkecil) tetap ditampilkan agar tidak hilang
  for (const [nomor, isi] of map.entries()) {
    if (nomor > kapasitas) ports.push({ port: nomor, terpakai: true, kode: isi.kode, pelanggan: isi.pelanggan, status: isi.status, di_luar_kapasitas: true });
  }
  res.json({ ok: true, odp: { id: odp.id, kode: odp.kode, nama: odp.nama, kapasitas }, ports,
    terpakai: ports.filter(p => p.terpakai).length });
});

/* ------------------------------------------------ simulasi kode unik */

/**
 * Nomor kode unik berikutnya — MELANJUTKAN angka terakhir **paket** itu
 * (kode unik terakhir paket 318 → berikutnya 319; paket lain mulai dari 1).
 * Dipakai tombol ⟳ pada form layanan/pelanggan dan saat paket diganti.
 *
 * Query: `?paket_id=<id>` (kosong/0 = layanan tanpa paket).
 */
r.get('/api/kode-unik', auth.guard('layanan'), (req, res) => {
  const paketId = Number(req.query.paket_id) || 0;
  const terpakai = kode.kodeUnikTerpakai(paketId);
  const terakhir = terpakai.length ? Math.max(...terpakai) : 0;
  const paket = paketId ? db.prepare('SELECT id, nama FROM paket WHERE id = ?').get(paketId) : null;
  res.json({
    ok: true,
    paket_id: paketId,
    paket: paket ? paket.nama : '',
    kode: kode.kodeUnikBerikut(paketId),
    terakhir,
    terpakai: terpakai.length
  });
});

/* ------------------------------------------- pratinjau user PPPoE */

r.get('/api/pppoe-saran', auth.guard('layanan'), (req, res) => {
  const prefix = getSetting('layanan.pppoe_prefix', '');
  const pelangganId = Number(req.query.pelanggan) || 0;
  const dipakai = new Set(db.prepare("SELECT pppoe_user FROM layanan WHERE pppoe_user <> ''").all().map(x => x.pppoe_user));
  const pel = pelangganId ? db.prepare('SELECT kode FROM pelanggan WHERE id = ?').get(pelangganId) : null;
  const dasar = pel ? String(pel.kode).replace(/[^\d]/g, '') : String(Date.now()).slice(-6);
  let kandidat = `${prefix}${dasar}`;
  let n = 1;
  while (dipakai.has(kandidat)) { kandidat = `${prefix}${dasar}${String(n).padStart(2, '0')}`; n += 1; }
  res.json({ ok: true, user: kandidat, password: Math.random().toString(36).slice(2, 10) });
});

/* ------------------------------------------------ no. layanan per area */

r.get('/api/area/:id/kode-layanan', auth.guard('layanan'), (req, res) => {
  const out = kodeLayananBerikut(req.params.id);
  if (!out.ok) return res.status(404).json(out);
  res.json(out);
});

r.get('/api/kode-layanan/cek', auth.guard('layanan'), (req, res) => {
  const kode = String(req.query.kode || '').trim();
  if (!kode) return res.json({ ok: false, message: 'Kode kosong.' });
  const ada = db.prepare('SELECT l.id, l.kode, p.nama FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.kode = ?').get(kode);
  res.json({ ok: !ada, tersedia: !ada, message: ada ? `Sudah dipakai ${ada.nama}` : 'Tersedia' });
});

/* ------------------------------------------------------------ ODC & ODP */

r.get('/api/odc', auth.guard('layanan'), (req, res) => {
  const areaId = Number(req.query.area) || 0;
  const rows = db.prepare(`SELECT o.id, o.kode, o.nama, o.area_id, o.port_total,
      (SELECT COUNT(*) FROM odp p WHERE p.odc_id = o.id) AS jumlah_odp
    FROM odc o ${areaId ? 'WHERE o.area_id = ?' : ''} ORDER BY o.kode`).all(...(areaId ? [areaId] : []));
  res.json({ ok: true, rows });
});

r.get('/api/odc/:id/odp', auth.guard('layanan'), (req, res) => {
  const odcId = Number(req.params.id) || 0;
  const rows = db.prepare(`SELECT o.id, o.kode, o.nama, o.kapasitas, o.port_total, o.area_id, o.odc_id,
      (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = o.id AND l.port_odp IS NOT NULL) AS port_terpakai
    FROM odp o WHERE o.odc_id = ? ORDER BY o.kode`).all(odcId);
  res.json({ ok: true, rows });
});

/* ------------------------------------------------------- stok ONT */

r.get('/api/ont', auth.guard('layanan'), (req, res) => {
  const serial = String(req.query.serial || '').trim();
  if (serial) {
    const item = ontStok.cariOntSerial(serial);
    if (!item) return res.json({ ok: false, ditemukan: false, message: `Serial ${serial} tidak ada pada stok ONT.` });
    const layanan = item.layanan_id ? db.prepare('SELECT l.kode, p.nama FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.id = ?').get(item.layanan_id) : null;
    return res.json({
      ok: true, ditemukan: true,
      item: {
        id: item.id, serial_id: item.serial_id, kode: item.kode, nama: item.nama, serial: item.serial,
        stok: item.stok, status_pakai: item.status_pakai, hpp: item.hpp, is_ont: item.is_ont, tracking: item.tracking
      },
      layanan: layanan || null,
      message: item.status_pakai === 'terpasang'
        ? `Serial ${item.serial} sudah terpasang${layanan ? ` pada ${layanan.nama} (${layanan.kode})` : ''}.`
        : `Serial ${item.serial} tersedia di stok (${item.nama}, sisa ${item.stok}).`
    });
  }
  res.json({ ok: true, items: ontStok.serialTersedia(300), ringkas: ontStok.ringkasSerial() });
});

/* ------------------------------------------ cek koneksi & live traffic */

r.get('/api/layanan/:id/koneksi', auth.guard('layanan'), async (req, res) => {
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(Number(req.params.id) || 0);
  if (!l) return res.status(404).json({ ok: false, message: 'Layanan tidak ditemukan.' });
  const hasil = await koneksi.cek(l, { force: req.query.fresh === '1' });
  if (req.query.fresh === '1') koneksi.simpanStatus(l.id, hasil);
  // ok = permintaan berhasil; status koneksi ada di `online` / `status`.
  res.json({ ...hasil, ok: true, online: !!hasil.online });
});

r.get('/api/layanan/:id/traffic', auth.guard('layanan'), async (req, res) => {
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(Number(req.params.id) || 0);
  if (!l) return res.status(404).json({ ok: false, message: 'Layanan tidak ditemukan.' });
  const data = await koneksi.traffic(l, { force: req.query.fresh === '1' });
  if (req.query.fresh === '1') koneksi.simpanStatus(l.id, data);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ...data, ok: true, online: !!data.online });
});

/* ------------------------------------------------------- OLT (ONU nyata) */

r.get('/api/olt/:id/onus', auth.guard('layanan'), async (req, res) => {
  const dev = db.prepare('SELECT * FROM olt WHERE id = ?').get(Number(req.params.id) || 0);
  if (!dev) return res.status(404).json({ ok: false, message: 'OLT tidak ditemukan.' });
  const out = await olt.onuList(dev);
  if (!out.ok) return res.json({ ok: false, rows: [], ports: [], message: out.message });
  const terpakai = db.prepare("SELECT olt_port, kode FROM layanan WHERE olt_id = ? AND olt_port <> ''").all(dev.id);
  const mapPort = new Map(terpakai.map(x => [String(x.olt_port), x.kode]));
  const dipakaiSn = new Map(db.prepare("SELECT serial_number, kode FROM layanan WHERE serial_number <> ''").all().map(x => [String(x.serial_number).toUpperCase(), x.kode]));
  res.json({
    ok: true, message: out.message, raw: out.raw,
    ports: out.ports,
    rows: out.rows.map(r => ({
      ...r,
      terpakai: mapPort.has(r.label) || mapPort.has(r.port),
      kode_layanan: mapPort.get(r.label) || mapPort.get(r.port) || '',
      serial_terdaftar: r.serial ? dipakaiSn.get(r.serial.toUpperCase()) || '' : ''
    }))
  });
});

r.get('/api/olt', auth.guard('layanan'), (req, res) => {
  res.json({
    ok: true,
    rows: db.prepare('SELECT id, nama, host, port, vendor, status, checked_at FROM olt WHERE aktif = 1 ORDER BY nama').all()
  });
});

module.exports = r;

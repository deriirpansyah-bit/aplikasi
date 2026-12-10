'use strict';

/**
 * Pengukuran **jarak jalur jalan** (bukan garis lurus) dari lokasi calon pelanggan
 * ke ODP, dipakai untuk rekomendasi ODP terdekat.
 *
 * Sumber rute: **OSRM** (Open Source Routing Machine) — server publik
 * `router.project-osrm.org` secara bawaan, dapat diarahkan ke instance sendiri lewat
 * env `OSRM_BASE` (mis. `http://127.0.0.1:5000`). Dua endpoint yang dipakai:
 *
 *   GET {base}/route/v1/driving/{lng},{lat};{lng},{lat}?overview=simplified&geometries=geojson
 *   GET {base}/table/v1/driving/{lng},{lat};…?sources=0&annotations=distance,duration
 *
 * `table` dipakai menghitung jarak **satu asal ke banyak ODP** dalam satu permintaan
 * (hemat kuota & cepat), lalu `route` dipanggil sekali untuk geometri jalur ODP terpilih
 * supaya bisa digambar di peta.
 *
 * Bila routing tidak tersedia (offline/kuota habis), fungsi mengembalikan jarak
 * **garis lurus** (Haversine) dengan penanda `sumber: 'garis-lurus'` dan `keterangan`
 * yang jujur — tidak pernah mengaku sebagai jarak jalan.
 */

const jarak = require('./jarak');

const BASE_BAWAAN = 'https://router.project-osrm.org';
const TTL_MS = 10 * 60 * 1000;          // cache 10 menit (koordinat jarang berubah)
const TIMEOUT_MS = 9000;
const cache = new Map();                // kunci → { at, nilai }

function base() {
  return String(process.env.OSRM_BASE || BASE_BAWAAN).replace(/\/+$/, '');
}

/** Format durasi tempuh: 90 detik → “2 mnt”, 3700 → “1 j 2 mnt”. */
function formatDurasi(detik) {
  const d = Math.round(Number(detik));
  if (!Number.isFinite(d) || d < 0) return '-';
  if (d < 60) return `${d} dtk`;
  const menit = Math.round(d / 60);
  if (menit < 60) return `${menit} mnt`;
  const jam = Math.floor(menit / 60);
  const sisa = menit % 60;
  return sisa ? `${jam} j ${sisa} mnt` : `${jam} j`;
}

/** URL Google Maps untuk **rute berkendara** (jalur jalan yang bisa dilewati). */
function urlMapsRute(asal, tujuan) {
  const a = jarak.titik(asal);
  const t = jarak.titik(tujuan);
  if (!a || !t) return '';
  return 'https://www.google.com/maps/dir/?api=1'
    + `&origin=${a[0]},${a[1]}&destination=${t[0]},${t[1]}&travelmode=driving`;
}

/**
 * URL **Street View** pada satu titik (tanpa API key — memakai embed legacy Google).
 * `embed` dipakai untuk `<iframe>`, `buka` untuk tab baru.
 */
function urlStreetView(titik) {
  const t = jarak.titik(titik);
  if (!t) return { embed: '', buka: '' };
  const cbll = `${t[0]},${t[1]}`;
  return {
    embed: `https://maps.google.com/maps?q=&layer=c&cbll=${cbll}&cbp=11,0,0,0,0&output=svembed`,
    buka: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${cbll}`
  };
}

function urlStreetViewStr(titik) {
  return urlStreetView(titik).buka;
}

/* ------------------------------------------------------------------ OSRM */

function kunciCache(nama, koordinat) {
  return `${nama}|${koordinat.map(t => t.join(',')).join(';')}`;
}

function dariCache(kunci) {
  const isi = cache.get(kunci);
  if (isi && Date.now() - isi.at < TTL_MS) return isi.nilai;
  if (isi) cache.delete(kunci);
  return null;
}

function simpanCache(kunci, nilai) {
  cache.set(kunci, { at: Date.now(), nilai });
  // Jaga ukuran cache agar tidak tumbuh tanpa batas.
  if (cache.size > 500) {
    const tertua = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 100);
    for (const [k] of tertua) cache.delete(k);
  }
}

async function ambil(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    const teks = await res.text();
    let data = null;
    try { data = JSON.parse(teks); } catch (e) { data = null; }
    return { ok: res.ok, status: res.status, data, teks };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: err.name === 'AbortError' ? `Timeout ${TIMEOUT_MS} ms` : err.message };
  } finally {
    clearTimeout(timer);
  }
}

/** "lng,lat" sesuai urutan OSRM. */
function lngLat(t) { return `${t[1]},${t[0]}`; }

/**
 * Jarak & waktu tempuh **jalur jalan** untuk satu pasangan koordinat.
 * @returns {Promise<{ok:boolean, jarak_m:number, durasi_detik:number, geometri:Array<[number,number]>,
 *                    sumber:string, keterangan:string}>}
 */
async function ruteJalan(asal, tujuan) {
  const a = jarak.titik(asal);
  const t = jarak.titik(tujuan);
  const lurus = jarak.jarakMeter(a, t);
  if (!a || !t) {
    return { ok: false, jarak_m: null, durasi_detik: null, geometri: [], sumber: 'tidak-diketahui', keterangan: 'Koordinat tidak valid.' };
  }
  const kunci = kunciCache('rute', [a, t]);
  const cached = dariCache(kunci);
  if (cached) return { ...cached, cached: true };

  const url = `${base()}/route/v1/driving/${lngLat(a)};${lngLat(t)}?overview=simplified&geometries=geojson`;
  const res = await ambil(url);
  const rute = res.data && Array.isArray(res.data.routes) ? res.data.routes[0] : null;
  if (!res.ok || !rute) {
    const nilai = {
      ok: false, jarak_m: lurus, durasi_detik: null, geometri: [],
      sumber: 'garis-lurus',
      keterangan: `Jalur jalan tidak tersedia (${res.error || `HTTP ${res.status}`}) — angka memakai garis lurus.`,
      lurus_m: lurus
    };
    return nilai;
  }
  const koord = rute.geometry && Array.isArray(rute.geometry.coordinates) ? rute.geometry.coordinates : [];
  const nilai = {
    ok: true,
    jarak_m: Math.round(Number(rute.distance) || 0),
    durasi_detik: Math.round(Number(rute.duration) || 0),
    geometri: koord.map(([lng, lat]) => [lat, lng]),
    sumber: 'osrm',
    keterangan: 'Jarak & jalur mengikuti rute berkendara (OSRM).',
    lurus_m: lurus
  };
  if (nilai.ok) simpanCache(kunci, nilai);
  return nilai;
}

/**
 * Jarak jalur jalan dari **satu asal ke banyak tujuan** dalam satu permintaan
 * (`/table`). Bila gagal, semua tujuan memakai garis lurus.
 *
 * @param {string|number[]} asal
 * @param {Array<{id?:any, koordinat:string|number[]}>} daftar
 * @returns {Promise<{ok:boolean, sumber:string, keterangan:string, hasil:Map<any, object>}>}
 */
async function ruteBanyak(asal, daftar) {
  const a = jarak.titik(asal);
  const hasil = new Map();
  const tujuan = [];
  for (const d of daftar || []) {
    const t = jarak.titik(d.koordinat);
    if (!t) {
      hasil.set(d.id, { ok: false, jarak_m: null, durasi_detik: null, sumber: 'tidak-diketahui', keterangan: 'ODP belum punya koordinat.' });
      continue;
    }
    tujuan.push({ kunci: d.id, titik: t });
  }
  if (!a || !tujuan.length) {
    return { ok: false, sumber: 'tidak-diketahui', keterangan: 'Tidak ada tujuan berkoordinat.', hasil };
  }

  const kunci = kunciCache('tabel', [a, ...tujuan.map(x => x.titik)]);
  const cached = dariCache(kunci);
  if (cached) {
    for (const [k, v] of cached) hasil.set(k, v);
    return { ok: true, sumber: 'osrm', keterangan: 'Dari cache (10 menit).', hasil, cached: true };
  }

  const coords = [lngLat(a), ...tujuan.map(x => lngLat(x.titik))].join(';');
  const url = `${base()}/table/v1/driving/${coords}?sources=0&annotations=distance,duration`;
  const res = await ambil(url);
  const jarakBaris = res.data && Array.isArray(res.data.distances) ? res.data.distances[0] : null;
  const durasiBaris = res.data && Array.isArray(res.data.durations) ? res.data.durations[0] : null;

  if (!res.ok || !jarakBaris) {
    for (const t of tujuan) {
      const lurus = jarak.jarakMeter(a, t.titik);
      hasil.set(t.kunci, {
        ok: false, jarak_m: lurus, durasi_detik: null, sumber: 'garis-lurus', lurus_m: lurus,
        keterangan: `Jalur jalan tidak tersedia (${res.error || `HTTP ${res.status}`}) — memakai garis lurus.`
      });
    }
    return { ok: false, sumber: 'garis-lurus', keterangan: 'Routing jalan tidak tersedia; jarak memakai garis lurus.', hasil };
  }

  tujuan.forEach((t, i) => {
    const m = jarakBaris[i + 1];
    const detik = durasiBaris ? durasiBaris[i + 1] : null;
    const lurus = jarak.jarakMeter(a, t.titik);
    hasil.set(t.kunci, {
      ok: m != null && Number.isFinite(Number(m)),
      jarak_m: m != null ? Math.round(Number(m)) : lurus,
      durasi_detik: detik != null ? Math.round(Number(detik)) : null,
      sumber: m != null ? 'osrm' : 'garis-lurus',
      lurus_m: lurus,
      keterangan: m != null ? 'Jarak jalur berkendara (OSRM).' : 'Rute tidak ditemukan — memakai garis lurus.'
    });
  });
  const nilai = new Map(hasil);
  simpanCache(kunci, nilai);
  return { ok: true, sumber: 'osrm', keterangan: 'Jarak jalur berkendara dari OSRM.', hasil };
}

/**
 * Rekomendasi ODP terdekat menurut **jarak jalur jalan** (urutan: port tersedia dulu,
 * lalu jarak jalan terdekat). Mengembalikan geometri jalur untuk ODP terpilih.
 *
 * @param {string|number[]} koordinat titik calon pelanggan
 * @param {{area_id?:any, limit?:number, abaikanOdpId?:number, geometri?:boolean}} [opsi]
 *   `geometri: false` → cukup satu permintaan `/table` (jarak & durasi saja), tanpa
 *   `/route`. Dipakai penyusun pesan WhatsApp yang tidak butuh gambar jalur sehingga
 *   lebih cepat (satu panggilan OSRM, bukan dua).
 */
async function rekomendasiJalan(koordinat, opsi = {}) {
  const lurus = jarak.odpTerdekat(koordinat, { area_id: opsi.area_id, abaikanOdpId: opsi.abaikanOdpId, limit: 50 });
  if (!lurus.ok) return { ok: false, alasan: lurus.message, daftar: [], pilihan: null, sumber: 'tidak-diketahui' };

  const kandidat = lurus.hasil.slice(0, Math.max(1, Math.min(12, Number(opsi.limit) || 5)));
  const tabel = await ruteBanyak(koordinat, kandidat.map(h => ({ id: h.odp.id, koordinat: h.odp.koordinat })));

  const daftar = kandidat.map(h => {
    const j = tabel.hasil.get(h.odp.id) || {};
    const meter = j.jarak_m != null ? j.jarak_m : h.jarak;
    return {
      odp: h.odp,
      kapasitas: h.kapasitas,
      terpakai: h.terpakai,
      sisa: h.sisa,
      port_teks: h.keterangan,
      jarak: meter,                                   // jarak yang dipakai (jalan bila tersedia)
      jarak_teks: jarak.formatJarak(meter),
      jarak_lurus: h.jarak,
      jarak_lurus_teks: jarak.formatJarak(h.jarak),
      durasi_detik: j.durasi_detik || null,
      durasi_teks: j.durasi_detik ? formatDurasi(j.durasi_detik) : '',
      sumber: j.sumber || tabel.sumber,
      keterangan: j.keterangan || tabel.keterangan
    };
  });

  // Urutan rekomendasi: yang masih punya port lebih dulu, lalu jarak jalan terdekat.
  daftar.sort((x, y) => {
    const px = x.sisa > 0 ? 0 : 1;
    const py = y.sisa > 0 ? 0 : 1;
    if (px !== py) return px - py;
    return (x.jarak || 0) - (y.jarak || 0);
  });

  const pilihan = daftar[0] || null;
  let rute = null;
  if (pilihan && opsi.geometri !== false) {
    const r = await ruteJalan(koordinat, pilihan.odp.koordinat);
    rute = r;
    pilihan.jarakk_m = r.jarak_m;
    pilihan.durasi_detik = r.durasi_detik || pilihan.durasi_detik;
    pilihan.durasi_teks = pilihan.durasi_detik ? formatDurasi(pilihan.durasi_detik) : '';
    pilihan.jarak_teks = jarak.formatJarak(r.jarak_m != null ? r.jarak_m : pilihan.jarak);
    pilihan.jarak = r.jarak_m != null ? r.jarak_m : pilihan.jarak;
    pilihan.sumber = r.sumber;
  }

  const alasan = pilihan
    ? (pilihan.sisa > 0
      ? `ODP ${pilihan.odp.kode} paling dekat menurut jalur jalan (${pilihan.jarak_teks}`
        + `${pilihan.durasi_teks ? `, ±${pilihan.durasi_teks}` : ''}) dan masih punya ${pilihan.sisa} port.`
      : `Semua kandidat ODP penuh — ${pilihan.odp.kode} paling dekat (${pilihan.jarak_teks}) tetapi port habis.`)
    : 'Belum ada ODP dengan koordinat.';

  return {
    ok: true,
    titik: jarak.titik(koordinat),
    daftar,
    pilihan,
    rute,
    sumber: tabel.sumber || 'jarak',
    keterangan: tabel.keterangan || '',
    alasan
  };
}

module.exports = {
  BASE_BAWAAN, base, formatDurasi, urlMapsRute, urlStreetView, urlStreetViewStr,
  ruteJalan, ruteBanyak, rekomendasiJalan, lngLat
};

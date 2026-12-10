'use strict';

/**
 * Cache data Mikrotik per router (sesuai halaman Edit Router).
 *
 * Cache disimpan di memori proses, dipisah per perangkat dan per jenis data,
 * dengan TTL masing-masing (secret / profile / active). Tujuannya mempercepat
 * halaman Monitor dan form Sync User: data dibaca dari cache lebih dulu, dan
 * pengguna tetap bisa memaksa ambil realtime dari router ("Ambil data terbaru").
 *
 * Tidak ada data karangan: bila cache kosong atau kedaluwarsa, fungsi tetap
 * memanggil router. Bila panggilan router gagal, error asli dikembalikan.
 */

const TTL_KEY = { secret: 'ttl_secret', profile: 'ttl_profile', active: 'ttl_active' };
const FLAG_KEY = { secret: 'cache_secret', profile: 'cache_profile', active: 'cache_active' };

const store = new Map(); // key: `${deviceId}:${kind}` -> { data, at, ms }

function ttlOf(device, kind) {
  const val = Number(device[TTL_KEY[kind]]);
  return Number.isFinite(val) && val > 0 ? val : 0;
}

function enabledOf(device, kind) {
  if (!device || !Number(device.cache_aktif)) return false;
  const flag = FLAG_KEY[kind];
  if (!flag) return true;
  return Number(device[flag]) === 1;
}

function get(device, kind) {
  const rec = store.get(`${device.id}:${kind}`);
  if (!rec) return null;
  const ttl = ttlOf(device, kind);
  const age = Math.round((Date.now() - rec.at) / 1000);
  if (ttl > 0 && age >= ttl) return { ...rec, age, expired: true };
  return { ...rec, age, expired: false };
}

function put(device, kind, data) {
  const rec = { data, at: Date.now(), ms: 0 };
  store.set(`${device.id}:${kind}`, rec);
  return rec;
}

function clear(deviceId, kind) {
  if (kind) return store.delete(`${deviceId}:${kind}`);
  let n = 0;
  for (const key of [...store.keys()]) {
    if (key.startsWith(`${deviceId}:`)) { store.delete(key); n++; }
  }
  return n;
}

function clearAll() { const n = store.size; store.clear(); return n; }

/**
 * Ambil data dengan cache.
 * @param {object} device baris tabel mikrotik
 * @param {'secret'|'profile'|'active'} kind jenis data
 * @param {() => Promise<any>} fetcher pemanggil router (dipanggil hanya bila perlu)
 * @param {{force?:boolean}} opts force=true → selalu ambil dari router
 */
async function fetchCached(device, kind, fetcher, opts = {}) {
  const usable = enabledOf(device, kind);
  if (usable && !opts.force) {
    const hit = get(device, kind);
    if (hit && !hit.expired) {
      return { ok: true, data: hit.data, fromCache: true, age: hit.age, at: hit.at, ttl: ttlOf(device, kind) };
    }
  }
  const started = Date.now();
  const data = await fetcher();
  put(device, kind, data);
  const rec = store.get(`${device.id}:${kind}`);
  if (rec) rec.ms = Date.now() - started;
  return { ok: true, data, fromCache: false, age: 0, at: Date.now(), ms: Date.now() - started, ttl: ttlOf(device, kind) };
}

/** Ringkasan keadaan cache sebuah perangkat (untuk ditampilkan di UI). */
function status(device) {
  const out = {};
  for (const kind of ['secret', 'profile', 'active']) {
    const rec = store.get(`${device.id}:${kind}`);
    const ttl = ttlOf(device, kind);
    const age = rec ? Math.round((Date.now() - rec.at) / 1000) : null;
    out[kind] = {
      enabled: enabledOf(device, kind),
      filled: !!rec,
      age,
      ttl,
      expired: rec ? (ttl > 0 && age >= ttl) : true,
      count: rec && Array.isArray(rec.data) ? rec.data.length : 0,
      ms: rec ? rec.ms : 0
    };
  }
  return out;
}

module.exports = { fetchCached, status, clear, clearAll, get, put, ttlOf, enabledOf, store };

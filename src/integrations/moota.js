'use strict';

/**
 * Integrasi mutasi rekening Moota.
 *
 * Kontrak yang diverifikasi langsung ke api.moota.co (bukan asumsi):
 *   GET {base}/api/v2/bank      header `Authorization: Bearer <token>`
 *   GET {base}/api/v2/mutation?page=1&per_page=N   header sama
 *
 * Keduanya membalas format paginasi Laravel:
 *   { current_page, data: [...], last_page, per_page, total, next_page_url }
 *
 *   bank     : { bank_id, label, account_number, atas_nama, balance, is_active, bank_type }
 *   mutation : { mutation_id, bank_id, account_number, date, amount, type, description,
 *                note, balance }  → `amount`/`balance` berupa STRING desimal ("210038.00")
 *
 * Catatan penting (jangan diulang):
 *  - `/api/v1/...` sudah **tidak berlaku** (401 Unauthenticated / 404) — pakai v2.
 *  - Nominal harus diparse sebagai desimal (`util.toRupiah`), bukan `toInt`
 *    (`toInt('210038.00')` = 21003800 → 100× terlalu besar, tagihan tidak pernah cocok).
 *  - Rate limit Moota: 30 permintaan/menit (header `x-ratelimit-*`); kelebihan dibalas
 *    429 + `retry-after`. Karena itu daftar bank di-cache sebentar dan pesan 429
 *    ditampilkan apa adanya beserta detik tunggu.
 *
 * Konfigurasi dibaca dari baris tabel `integrasi_mutasi` (Integrasi → Mutasi Bank),
 * dengan fallback setting lama `moota.*`.
 */

const { getSetting } = require('../db');
const { tracked, errorMessage } = require('../lib/http');
const mutasi = require('../lib/mutasi');
const util = require('../lib/util');

const VERSI = 'v2';
const TTL_BANK_MS = 5 * 60 * 1000;  // cache daftar bank (hemat kuota rate limit)
const JEDA_MIN_MS = 2000;           // jarak minimum antar panggilan (Cloudflare 1015)
const bankCache = new Map();        // token → { at, hasil }

/* Antrian panggilan: Moota (di balik Cloudflare) membalas 429/1015 bila beberapa
   permintaan datang hampir bersamaan. Semua panggilan ke Moota lewat antrian ini
   supaya berurutan dengan jeda minimum. */
let giliran = Promise.resolve();
let terakhirPanggil = 0;

/* Cooldown setelah 429: Moota/Cloudflare mengirim `retry-after`. Selama masa itu
   kita TIDAK memanggil API lagi (memanggil ulang hanya memperpanjang blokir),
   dan halaman tetap mendapat data cache bila ada. */
let jedaSampai = 0;
function sisaJeda() {
  const s = Math.ceil((jedaSampai - Date.now()) / 1000);
  return s > 0 ? s : 0;
}
function tandaiJeda(res) {
  if (res && res.status === 429) {
    const detik = Number((res.headers || {})['retry-after']) || 10;
    jedaSampai = Math.max(jedaSampai, Date.now() + detik * 1000);
  }
}
function tungguGiliran() {
  giliran = giliran.then(async () => {
    const jeda = JEDA_MIN_MS - (Date.now() - terakhirPanggil);
    if (jeda > 0) await new Promise(r => setTimeout(r, jeda));
    terakhirPanggil = Date.now();
  }).catch(() => { terakhirPanggil = Date.now(); });
  return giliran;
}

/** Integrasi yang dipakai (aktif lebih dulu). Bisa vendor Moota/MutasiBank/Mesin Otomatis. */
function akun(vendor) {
  try { return vendor ? mutasi.akunAktif(vendor) : mutasi.akunAktif(); } catch (e) { return null; }
}

/** Base URL API efektif: kolom integrasi → default vendor → setting lama. */
function base(a) {
  return mutasi.baseAkun(a || akun());
}

/** Vendor ini punya API tarik mutasi terverifikasi? (hanya Moota) */
function dukungTarik(a) {
  return mutasi.dukungTarik(a || akun());
}

function cfg() {
  const a = akun();
  return {
    akun: a,
    token: mutasi.tokenAkun(a),
    base: base(),
    versi: VERSI,
    secret: mutasi.secretAkun(a)
  };
}

function isConfigured(a) {
  const akunDipakai = a || akun();
  if (akunDipakai && !Number(akunDipakai.status)) return false;
  return !!mutasi.tokenAkun(akunDipakai);
}

/* --------------------------------------------------------------- token info */

/** Baca payload JWT tanpa verifikasi: hanya untuk informasi scope & kedaluwarsa. */
function infoToken(token) {
  const t = String(token || '');
  const bagian = t.split('.');
  if (bagian.length !== 3) return { jwt: false, kedaluwarsa: null, scope: [], aud: '' };
  try {
    const payload = JSON.parse(Buffer.from(bagian[1], 'base64url').toString('utf8'));
    const scope = Array.isArray(payload.scopes) ? payload.scopes : String(payload.scope || '').split(/[\s,]+/).filter(Boolean);
    return {
      jwt: true,
      aud: payload.aud || '',
      sub: payload.sub || '',
      scope,
      kedaluwarsa: payload.exp ? new Date(payload.exp * 1000) : null,
      kedaluwarsaDetik: payload.exp ? Math.round(payload.exp - Date.now() / 1000) : null
    };
  } catch (e) {
    return { jwt: false, kedaluwarsa: null, scope: [], aud: '', error: e.message };
  }
}

/**
 * Periksa bentuk token SEBELUM dipakai (mencegah "401 misterius" karena paste
 * terpotong — kasus nyata: token 1092 karakter tersimpan hanya 259 karakter
 * sehingga API membalas Unauthenticated dan pesannya tidak menjelaskan apa pun).
 *
 * @returns {{ok:boolean, pesan:string, jwt:boolean, bagian:number, panjang:number, info:object}}
 */
function validasiToken(token) {
  const t = String(token == null ? '' : token).replace(/\s+/g, '');   // buang spasi/baris baru hasil copy-paste
  // Token Moota selalu JWT yang diawali "ey" — apa pun bentuk potongannya tetap dianggap JWT
  // supaya paste terpotong tidak lolos sebagai "token pendek yang sah".
  const dasar = { panjang: t.length, bagian: t.split('.').length, jwt: /^ey[A-Za-z0-9_-]{8,}/.test(t) };
  if (!t) return { ok: false, pesan: 'Token API Moota kosong.', ...dasar, info: {} };
  const info = infoToken(t);
  if (dasar.jwt || info.jwt) {
    if (dasar.bagian !== 3) {
      return {
        ok: false, ...dasar, info,
        pesan: `Token API Moota tidak lengkap — ${dasar.panjang} karakter, hanya ${dasar.bagian} bagian dari JWT (harus 3 bagian seperti xxx.yyy.zzz). `
          + 'Salin ulang token secara UTUH dari dashboard Moota → Integrasi → Token.'
      };
    }
    if (info.kedaluwarsaDetik != null && info.kedaluwarsaDetik <= 0) {
      return {
        ok: false, ...dasar, info,
        pesan: `Token API Moota sudah kedaluwarsa sejak ${info.kedaluwarsa.toISOString().slice(0, 10)}. Buat token baru di dashboard Moota.`
      };
    }
    if (info.scope.length && !info.scope.includes('bank_read') && !info.scope.includes('bank')) {
      return { ok: false, ...dasar, info, pesan: `Token Moota tidak punya izin baca bank (scope: ${info.scope.join(', ')}).` };
    }
  }
  // Token non-JWT tidak ditolak di sini: Moota bisa mengubah format token, dan
  // kegagalan aslinya akan tampil dari API. Yang WAJIB dicegat adalah JWT terpotong.
  return { ok: true, pesan: 'Token berbentuk benar.', ...dasar, info };
}

/* ------------------------------------------------------------ pesan error */

/** Terjemahkan respons gagal jadi pesan yang berguna (tanpa menambah klaim sukses). */
function pesanGagal(res, aksi) {
  const h = res.headers || {};
  if (res.status === 429) {
    const tunggu = Number(h['retry-after']) || 0;
    return `Moota membatasi permintaan (HTTP 429).${tunggu ? ` Coba lagi dalam ${tunggu} detik.` : ' Coba lagi beberapa saat lagi.'}`;
  }
  if (res.status === 401 || res.status === 403) {
    return `Token API Moota ditolak (HTTP ${res.status}) — ${errorMessage(res, 'periksa Token API di Integrasi → Mutasi Bank')}`;
  }
  if (res.status === 404) {
    return `Endpoint Moota tidak ditemukan (HTTP 404) — periksa Base URL (${base()}) dan versi API.`;
  }
  if (res.status === 0) return `Tidak bisa menghubungi ${base()}: ${res.error || res.text || 'jaringan gagal'}`;
  return errorMessage(res, `Gagal ${aksi}`);
}

function header(token) {
  return { Authorization: `Bearer ${token}`, Accept: 'application/json' };
}

/**
 * Panggil API Moota lewat antrian, dengan **satu** percobaan ulang bila kena 429
 * (Cloudflare 1015). Waktu tunggu mengikuti header `retry-after`, dibatasi
 * `maksTungguMs` supaya request admin tidak menggantung terlalu lama.
 */
async function panggil(layanan, aksi, url, opts = {}, maksTungguMs = 12000) {
  await tungguGiliran();
  let res = await tracked(layanan, aksi, url, opts);
  tandaiJeda(res);
  if (res.status === 429 && opts.retry !== false) {
    const tungguDetik = Number((res.headers || {})['retry-after']) || 10;
    if (tungguDetik * 1000 <= maksTungguMs) {
      await new Promise(r => setTimeout(r, tungguDetik * 1000 + 500));
      jedaSampai = 0;                       // cooldown sudah dijalani
      await tungguGiliran();
      res = await tracked(layanan, aksi + ' (ulang)', url, opts);
      tandaiJeda(res);
    }
  }
  return res;
}

/* ------------------------------------------------------------------ daftar bank */

/** Normalisasi satu baris bank Moota (v2) ke bentuk internal. */
function normalBank(b) {
  const r = b || {};
  return {
    bank_id: String(r.bank_id || r.token || r.id || ''),
    label: String(r.label || r.bank_name || r.name || r.bank_type || 'Rekening Moota'),
    bank_type: String(r.bank_type || ''),
    nomor: String(r.account_number || r.nomor || ''),
    atas_nama: String(r.atas_nama || r.username || ''),
    saldo: util.toRupiah(r.balance),
    aktif: r.is_active === undefined ? true : !!r.is_active,
    username: String(r.username || ''),
    mentah: r
  };
}

/**
 * Daftar rekening bank di akun Moota.
 * @param {object} [a] baris integrasi (opsional; default integrasi Moota aktif)
 * @param {{force?:boolean}} [opts] force=true mengabaikan cache 60 detik
 */
async function banks(a, opts = {}) {
  const akunDipakai = a || akun();
  const token = mutasi.tokenAkun(akunDipakai);
  if (!token) return { ok: false, message: 'Token API belum diisi.', rows: [], bank: [] };
  if (!dukungTarik(akunDipakai)) {
    const info = mutasi.infoVendor(akunDipakai.vendor);
    return {
      ok: false, tarik: false, rows: [], bank: [],
      message: `Vendor ${info.nama} tidak menyediakan API tarik mutasi yang terverifikasi. `
        + 'Gunakan Webhook + Token Secret (mutasi masuk otomatis dari vendor).'
    };
  }

  const kunci = token.slice(-12) + '|' + base(akunDipakai);
  const cache = bankCache.get(kunci);
  if (!opts.force && cache && Date.now() - cache.at < TTL_BANK_MS) {
    return { ...cache.hasil, cached: true };
  }

  const jeda = sisaJeda();
  if (jeda > 0) {
    if (cache) {
      return { ...cache.hasil, cached: true, jeda, message: `${cache.hasil.message} (data cache — Moota membatasi permintaan, ${jeda} detik lagi)` };
    }
    return { ok: false, message: `Moota membatasi permintaan — coba lagi dalam ${jeda} detik.`, rows: [], bank: [], jeda };
  }

  const res = await panggil('moota', 'daftar bank', `${base(akunDipakai)}/api/${VERSI}/bank`, {
    headers: header(token), timeout: 15000, silent: !!opts.silent
  });
  if (!res.ok) {
    return { ok: false, message: pesanGagal(res, 'mengambil daftar bank'), rows: [], bank: [], status: res.status, jeda: sisaJeda() };
  }

  const data = (res.data && res.data.data) || (Array.isArray(res.data) ? res.data : []);
  const bank = (Array.isArray(data) ? data : []).map(normalBank);
  const hasil = {
    ok: true,
    rows: bank,          // bentuk baru (label/nomor/saldo)
    bank,                // alias eksplisit
    meta: {
      total: Number((res.data && res.data.total) || bank.length),
      halaman: Number((res.data && res.data.last_page) || 1),
      kuotaSisa: Number((res.headers || {})['x-ratelimit-remaining'] || -1),
      kuotaMaks: Number((res.headers || {})['x-ratelimit-limit'] || -1)
    },
    message: `OK — ${bank.length} rekening bank.`
  };
  bankCache.set(kunci, { at: Date.now(), hasil });
  return hasil;
}

/* -------------------------------------------------------------------- mutasi */

/** Normalisasi satu baris mutasi Moota (v2) ke bentuk internal. */
function normalMutasi(m) {
  const r = m || {};
  const tipeRaw = String(r.type || r.tipe || '').toUpperCase();
  return {
    mutasi_id: String(r.mutation_id || r.token || r.id || ''),
    bank_id: String(r.bank_id || ''),
    norek: String(r.account_number || r.norek || ''),
    tanggal: String(r.date || r.created_at || '').slice(0, 10),
    nominal: util.toRupiah(r.amount != null ? r.amount : r.nominal),
    saldo: r.balance != null ? util.toRupiah(r.balance) : '',
    tipe: /^(DB|DR|KELUAR|OUT|DEBIT)$/.test(tipeRaw) ? 'keluar' : 'masuk',
    remark: String(r.description || r.note || r.keterangan || ''),
    mentah: r
  };
}

/**
 * Ambil mutasi terbaru (urut terbaru → lama dari Moota).
 * @param {number} page
 * @param {number} perPage 1–250 (Moota membatasi `per_page`)
 * @param {object} [a] baris integrasi
 * @param {{bankId?:string}} [opts]
 */
async function mutations(page = 1, perPage = 50, a, opts = {}) {
  const akunDipakai = a || akun();
  const token = mutasi.tokenAkun(akunDipakai);
  if (!token) return { ok: false, message: 'Token API belum diisi.', rows: [], baris: [] };
  if (!dukungTarik(akunDipakai)) {
    const info = mutasi.infoVendor(akunDipakai.vendor);
    return {
      ok: false, tarik: false, rows: [], baris: [],
      message: `Vendor ${info.nama} memakai webhook, bukan API tarik. Mutasi akan masuk otomatis ke `
        + 'POST /mutation/webhook setelah URL webhook dipasang di dashboard vendor.'
    };
  }

  const hal = Math.max(1, Number(page) || 1);
  const per = Math.min(250, Math.max(1, Number(perPage) || 50));
  const qs = new URLSearchParams({ page: String(hal), per_page: String(per) });
  if (opts.bankId) qs.set('bank_id', String(opts.bankId));

  const jeda = sisaJeda();
  if (jeda > 0) {
    return {
      ok: false, cooldown: true, jeda, rows: [], baris: [],
      message: `Moota membatasi permintaan — coba lagi dalam ${jeda} detik.`
    };
  }

  const res = await panggil('moota', `mutasi hal ${hal}`, `${base(akunDipakai)}/api/${VERSI}/mutation?${qs}`, {
    headers: header(token), timeout: 20000, silent: !!opts.silent
  });
  if (!res.ok) {
    return { ok: false, message: pesanGagal(res, 'mengambil mutasi'), rows: [], baris: [], status: res.status, jeda: sisaJeda() };
  }

  const data = (res.data && res.data.data) || [];
  const baris = (Array.isArray(data) ? data : []).map(normalMutasi);
  return {
    ok: true,
    rows: baris,          // dipakai penarik mutasi
    baris,
    meta: {
      total: Number((res.data && res.data.total) || baris.length),
      halaman: Number((res.data && res.data.current_page) || hal),
      halamanTerakhir: Number((res.data && res.data.last_page) || 1),
      perHalaman: per,
      kuotaSisa: Number((res.headers || {})['x-ratelimit-remaining'] || -1)
    },
    message: `OK — ${baris.length} mutasi (total ${(res.data && res.data.total) || baris.length}).`
  };
}

/* ---------------------------------------------------------------------- tes */

/**
 * Tes koneksi nyata: daftar bank + satu halaman mutasi terakhir.
 * Tidak mengubah data apa pun. Kegagalan dilaporkan apa adanya.
 */
async function test(a) {
  const akunDipakai = a || akun();
  const token = mutasi.tokenAkun(akunDipakai);
  const info = mutasi.infoVendor(akunDipakai && akunDipakai.vendor);

  // Vendor tanpa API tarik: uji keterjangkauan host dashboard-nya (panggilan nyata),
  // lalu jelaskan bahwa jalur datanya adalah webhook. Tidak ada klaim API.
  if (akunDipakai && !dukungTarik(akunDipakai)) {
    // Base URL baris integrasi diutamakan (bisa proxy/sandbox), lalu host vendor.
    const alamat = base(akunDipakai) || (info.host ? `https://${info.host}` : '');
    if (!alamat) return { ok: false, message: `Vendor ${info.nama} tidak punya host API untuk diuji.` };
    const out = await tracked(info.nama.toLowerCase().replace(/[^a-z]/g, ''), `tes host ${info.host || alamat}`,
      alamat, { method: 'GET', timeout: 12000, headers: { Accept: 'text/html,application/json' }, silent: true });
    if (out.status === 0) {
      return { ok: false, message: `Tidak bisa menghubungi ${alamat}: ${out.error || 'jaringan gagal'}` };
    }
    const urlWebhook = String(getSetting('situs.website', '') || '').replace(/\/+$/, '');
    return {
      ok: true, tarik: false,
      message: `Host ${info.nama} (${info.host || alamat}) terjangkau dalam ${out.ms} ms (HTTP ${out.status}). `
        + 'Vendor ini memakai Webhook untuk mengirim mutasi — pasang URL '
        + `${urlWebhook ? urlWebhook : '(domain Anda)'}/mutation/webhook beserta Token Secret di dashboard vendor. `
        + 'Token API tetap disimpan untuk verifikasi/keperluan vendor.'
    };
  }

  if (!token) return { ok: false, message: 'Token API Moota belum diisi.' };
  if (akunDipakai && !Number(akunDipakai.status)) {
    return { ok: false, message: `Integrasi ${akunDipakai.nama} sedang Nonaktif — aktifkan dulu sebelum dites.` };
  }

  const cek = validasiToken(token);
  const infoTokenCek = cek.info || infoToken(token);
  if (!cek.ok) return { ok: false, message: cek.pesan, token: cek };

  // Cache 60 detik dipakai bila ada: klik "Tes" berulang tidak menghabiskan kuota.
  const daftar = await banks(akunDipakai);
  if (!daftar.ok) return { ok: false, message: daftar.message, status: daftar.status };

  const namaBank = daftar.bank.map(b => `${b.label}${b.nomor ? ` (${b.nomor})` : ''}`).join(', ') || '-';
  const rincian = [`${daftar.bank.length} rekening: ${namaBank}`];
  const sisa = daftar.meta && daftar.meta.kuotaSisa >= 0 ? daftar.meta.kuotaSisa : -1;

  let m = { ok: true, dilewati: true, rows: [], meta: {} };
  if (sisa !== 0) {
    m = await mutations(1, 5, akunDipakai, { silent: true });
  }
  if (m.dilewati) rincian.push('uji mutasi dilewati (kuota API Moota habis untuk menit ini)');
  else if (m.ok) rincian.push(`mutasi terbaca ${m.rows.length} dari ${m.meta.total} (terbaru ${m.rows[0] ? m.rows[0].tanggal : '-'})`);
  else if (m.cooldown || m.status === 429) {
    rincian.push(`uji mutasi ditunda ${m.jeda || 10} detik (Moota membatasi permintaan) — token sudah terbukti dari daftar rekening`);
  } else rincian.push(`mutasi gagal: ${m.message}`);

  if (sisa >= 0) rincian.push(`kuota API tersisa ${sisa}/${daftar.meta.kuotaMaks} per menit`);
  if (infoTokenCek.kedaluwarsa) rincian.push(`token berlaku sampai ${infoTokenCek.kedaluwarsa.toISOString().slice(0, 10)}`);
  if (daftar.cached) rincian.push('daftar bank dari cache 60 detik');

  // 429 pada uji mutasi bukan kegagalan kredensial: token sudah terbukti dari daftar bank.
  const gagalMutasi = !m.ok && !m.dilewati && !m.cooldown;
  const hanyaRateLimit = gagalMutasi && /429/.test(m.message);
  if (gagalMutasi && !hanyaRateLimit) {
    return { ok: false, message: `Rekening terbaca tetapi mutasi gagal — ${m.message}`, bank: daftar.bank, info: infoTokenCek };
  }
  return { ok: true, message: `Terhubung ke Moota (API ${VERSI}) — ${rincian.join(' · ')}`, bank: daftar.bank, info: infoTokenCek, cached: !!daftar.cached };
}

/** Validasi webhook Moota: token rahasia dikirim pada query `?token=` atau header. */
function verifyWebhook(req) {
  const c = cfg();
  const secret = c.secret || c.token;
  if (!secret) return false;
  return String(mutasi.tokenDariReq(req)) === String(secret);
}

module.exports = {
  banks, mutations, test, verifyWebhook, isConfigured, cfg, akun, base, dukungTarik, infoToken, validasiToken,
  normalBank, normalMutasi, pesanGagal, VERSI, base
};

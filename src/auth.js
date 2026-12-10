'use strict';

const crypto = require('crypto');
const { db, logAktivitas } = require('./db');
const permission = require('./lib/permission');

const COOKIE = 'bc_sid';
const SESSION_MS = 1000 * 60 * 60 * 12;

/**
 * Daftar permission yang bisa diberikan ke sebuah role.
 * Dipakai halaman Pengguna → Pengaturan Role dan guard() pada setiap router.
 */
const PERMS = [
  ['dashboard', 'Dashboard'],
  ['pelanggan', 'Pelanggan'],
  ['layanan', 'Daftar Layanan'],
  ['billing', 'Tagihan / Billing'],
  ['keuangan', 'Keuangan & Kas'],
  ['tiket', 'Gangguan & Tiket'],
  ['jaringan', 'Jaringan (Mikrotik / OLT)'],
  ['map', 'Peta Pelanggan'],
  ['analytics', 'Analytics'],
  ['penjualan', 'Penjualan & Fee'],
  ['inventaris', 'Inventaris'],
  ['sdm', 'SDM & Pengguna'],
  ['laporan', 'Laporan'],
  ['master', 'Master Data'],
  ['pengaturan', 'Pengaturan & Integrasi']
];

const PERM_LABEL = Object.fromEntries(PERMS);

/** Default bawaan (dipakai bila admin belum pernah mengubah di halaman Role). */
const ROLE_PERMS = {
  admin: ['*'],
  manajer: ['dashboard', 'pelanggan', 'layanan', 'billing', 'keuangan', 'tiket', 'jaringan', 'laporan',
    'penjualan', 'inventaris', 'sdm', 'pengaturan', 'map', 'analytics', 'master'],
  kasir: ['dashboard', 'pelanggan', 'layanan', 'billing', 'keuangan', 'laporan', 'penjualan', 'map', 'analytics'],
  teknisi: ['dashboard', 'pelanggan', 'layanan', 'tiket', 'jaringan', 'inventaris', 'map'],
  noc: ['dashboard', 'pelanggan', 'layanan', 'tiket', 'jaringan', 'map', 'analytics', 'laporan'],
  /* Akun milik PELANGGAN (dibuat otomatis dari form Pelanggan Baru).
     Tidak punya akses panel admin sama sekali — akun ini hanya dipakai untuk
     masuk ke Portal Pelanggan (`/portal`). Lihat PORTAL_ONLY di bawah. */
  pelanggan: []
};

const ROLE_LABEL = {
  admin: 'Administrator', manajer: 'Manajer', kasir: 'Kasir', teknisi: 'Teknisi', noc: 'NOC',
  pelanggan: 'Pelanggan'
};

/**
 * Izin granular TAMBAHAN untuk role bawaan yang modulnya tidak mencakup `sdm`.
 *
 * Teknisi & NOC perlu membuka **Absensi** — tetapi cuma untuk **akunnya sendiri**
 * (presensi masuk/pulang, shift, riwayat, pengajuan izin). Karena itu yang
 * diberikan hanya `sdm.absensi`, BUKAN `sdm.absensi-semua`, `sdm.karyawan`,
 * `sdm.penggajian`, dan sebagainya — jadi data karyawan lain tetap tertutup.
 * Modul kasar `sdm` diturunkan otomatis dari izin ini (lihat `bacaSatu`).
 */
const ROLE_GRAN_TAMBAHAN = {
  teknisi: ['sdm.absensi'],
  noc: ['sdm.absensi']
};

/* Role yang TIDAK boleh memakai panel admin: sesinya hanya berlaku di portal
   pelanggan. `guard()` mengalihkan mereka ke /portal. */
const PORTAL_ONLY = ['pelanggan'];

function portalOnly(role) {
  return PORTAL_ONLY.includes(String(role || ''));
}

/* ------------------------------------------------- pengaturan role (RBAC) */

/**
 * Role & permission dinamis.
 *
 * Disimpan di tabel settings supaya tidak butuh migrasi tabel baru:
 *   rbac.roles        → JSON [{ key, label }]  (urutan tampil)
 *   rbac.perm.<key>   → "dashboard,pelanggan,…"  atau "*" untuk akses penuh
 *   rbac.gran.<key>   → "customer.lihat,billing.bayar,…" (izin per aksi)
 *
 * `rbac.perm` adalah modul kasar (dipakai auth.guard() di router).
 * `rbac.gran` adalah izin granular (dipakai src/lib/izin-rute.js). Keduanya
 * dijaga konsisten: menyimpan izin granular otomatis menurunkan modul kasarnya,
 * dan role lama yang hanya punya modul kasar otomatis memperoleh SEMUA izin
 * granular modul tersebut (supaya tidak ada akses yang hilang setelah upgrade).
 *
 * Role bawaan (ROLE_PERMS) tetap ada; bila admin menyimpan daftar role di
 * halaman Pengaturan Role, daftar itulah yang dipakai. Perubahan langsung
 * terpakai karena cache di bawah di-invalidate lewat `reloadRoles()`.
 */
let roleCache = null;
let roleCacheAt = 0;
const ROLE_CACHE_MS = 5000;

function bacaSatu(roleKey) {
  let nilai = '';
  let granNilai = '';
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(`rbac.perm.${roleKey}`);
    nilai = row ? String(row.value || '') : '';
  } catch (e) { nilai = ''; }
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(`rbac.gran.${roleKey}`);
    granNilai = row ? String(row.value || '') : '';
  } catch (e) { granNilai = ''; }

  let modul;
  if (!nilai) modul = ROLE_PERMS[roleKey] ? [...ROLE_PERMS[roleKey]] : [];
  else if (nilai.trim() === '*') modul = ['*'];
  else modul = nilai.split(',').map(x => x.trim()).filter(Boolean);

  if (modul.includes('*')) return { modul, gran: [...permission.SEMUA_KEY] };

  let gran = granNilai.split(',').map(x => x.trim()).filter(Boolean);
  if (!gran.length) {
    // Role lama / role baru tanpa izin granular → semua izin modul yang diberikan
    // + izin tambahan khusus role (mis. teknisi & noc hanya `sdm.absensi`).
    const set = new Set();
    for (const m of modul) for (const k of permission.izinModul(m)) set.add(k);
    for (const k of (ROLE_GRAN_TAMBAHAN[roleKey] || [])) set.add(k);
    gran = [...set];
  }
  /* Modul kasar selalu mengikuti izin granular yang diberikan (termasuk izin
     tambahan role di atas), supaya auth.guard() tidak menolak halaman yang
     izinnya sudah diberikan. */
  for (const k of gran) {
    const m = permission.modulDari(k);
    if (m && !modul.includes(m)) modul.push(m);
  }

  // Administrator tidak boleh kehilangan akses penuh (mencegah terkunci).
  if (roleKey === 'admin' && !gran.includes('*')) gran = [...permission.SEMUA_KEY];
  // Dashboard selalu boleh dibuka: tanpa ini pengguna bisa terkunci total
  // (halaman tujuan setelah login menolak dengan 403). Role `pelanggan` dikecualikan:
  // akun pelanggan tidak punya akses panel admin sama sekali.
  if (roleKey !== 'pelanggan' && !modul.includes('dashboard')) modul.push('dashboard');
  return { modul, gran };
}

function bacaRoles() {
  if (roleCache && Date.now() - roleCacheAt < ROLE_CACHE_MS) return roleCache;
  const roles = [];
  try {
    const baris = db.prepare("SELECT key, value FROM settings WHERE key = 'rbac.roles'").get();
    const tersimpan = baris && baris.value ? JSON.parse(baris.value) : null;
    if (Array.isArray(tersimpan) && tersimpan.length) {
      for (const r of tersimpan) {
        const key = String(r && r.key ? r.key : '').trim();
        if (!key) continue;
        roles.push({ key, label: String(r.label || ROLE_LABEL[key] || key) });
      }
    }
  } catch (e) { /* data rusak → pakai bawaan */ }
  if (!roles.length) {
    for (const key of Object.keys(ROLE_LABEL)) roles.push({ key, label: ROLE_LABEL[key] });
  } else {
    /* Role bawaan yang belum ada di daftar tersimpan tetap ditambahkan
       (contoh: role `pelanggan` yang baru ditambahkan setelah daftar role
       disimpan admin). Role bawaan memang tidak bisa dihapus. */
    for (const key of Object.keys(ROLE_PERMS)) {
      if (!roles.some(r => r.key === key)) roles.push({ key, label: ROLE_LABEL[key] || key });
    }
  }
  const perms = {};
  const gran = {};
  for (const r of roles) {
    const satu = bacaSatu(r.key);
    perms[r.key] = satu.modul;
    gran[r.key] = satu.gran;
  }
  roleCache = { roles, perms, gran };
  roleCacheAt = Date.now();
  return roleCache;
}

/** Paksa baca ulang dari DB (dipanggil setelah halaman Role menyimpan). */
function reloadRoles() {
  roleCache = null;
  roleCacheAt = 0;
  return bacaRoles();
}

/** [{ key, label }] termasuk role buatan admin. */
function roles() { return bacaRoles().roles; }

/** Peta key → label (untuk select & badge). */
function roleLabels() {
  return Object.fromEntries(bacaRoles().roles.map(r => [r.key, r.label]));
}

function roleLabel(role) {
  return roleLabels()[role] || ROLE_LABEL[role] || role || '-';
}

/** Daftar permission efektif untuk satu role (modul kasar). */
function permissionsOf(role) {
  return bacaRoles().perms[role] || [];
}

/** Daftar izin granular efektif untuk satu role (dipakai src/lib/izin-rute.js). */
function granularOf(role) {
  return bacaRoles().gran[role] || [];
}

/** Modul kasar hasil turunan izin granular (dipakai saat menyimpan role). */
function modulDariGran(gran) {
  const set = new Set();
  for (const k of gran || []) {
    const m = permission.modulDari(k);
    if (m) set.add(m);
  }
  if (!set.has('dashboard')) set.add('dashboard');
  return [...set];
}

/** Simpan izin granular sebuah role + turunkan modul kasarnya. */
function simpanGran(roleKey, gran, setSetting) {
  const bersih = [...new Set((gran || []).filter(k => permission.MAP[k]))];
  if (!bersih.includes('dashboard.lihat')) bersih.unshift('dashboard.lihat');
  const modul = modulDariGran(bersih);
  setSetting(`rbac.gran.${roleKey}`, bersih.join(','));
  setSetting(`rbac.perm.${roleKey}`, modul.join(','));
  roleCache = null;
  roleCacheAt = 0;
  return { gran: bersih, modul };
}

/** Daftar role yang boleh dipakai user (selalu minimal role bawaan). */
function roleKeys() { return bacaRoles().roles.map(r => r.key); }

const RBAC_SETTINGS_PREFIX = 'rbac.';

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch (err) { out[k] = v; }
    }
  });
  return out;
}

function createSession(res, userId, req) {
  const id = crypto.randomBytes(24).toString('hex');
  const csrf = crypto.randomBytes(24).toString('hex');
  const expires = Date.now() + SESSION_MS;
  db.prepare('INSERT INTO sessions (id, user_id, csrf, expires, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, userId, csrf, expires, req.ip || '', String(req.headers['user-agent'] || '').slice(0, 200));
  const secure = process.env.NODE_ENV === 'production' && String(req.headers['x-forwarded-proto'] || '').includes('https');
  res.cookie(COOKIE, id, { httpOnly: true, sameSite: 'lax', maxAge: SESSION_MS, path: '/', secure });
  return { id, csrf };
}

function destroySession(req, res) {
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  if (sid) db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
  res.clearCookie(COOKIE, { path: '/' });
}

/** Middleware: muat sesi + base path + csrf ke res.locals. */
function attach(req, res, next) {
  res.locals.base = String(req.headers['x-public-base-path'] || '').replace(/\/$/, '');
  res.locals.currentPath = req.path;
  /* `dup` = path data yang sudah ada (dari lib/duplikat) → ditampilkan sebagai
     tombol “Buka data yang sudah ada” di kotak pesan, jadi admin benar-benar
     diarahkan ke datanya, bukan hanya membaca teks. */
  res.locals.flash = { ok: req.query.ok || '', err: req.query.err || '', dup: req.query.dup || '' };
  res.locals.query = req.query;
  res.locals.user = null;
  res.locals.csrf = '';
  if (Math.random() < 0.01) {
    try { db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now()); } catch (e) { /* diabaikan */ }
  }
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  if (sid) {
    // `s.user_id` WAJIB ikut di-SELECT: dipakai sebagai req.user.id (cek "hapus akun
    // sendiri", audit, dsb). Sebelumnya u.* saja membuat req.user.id undefined.
    const row = db.prepare(`SELECT s.id AS sid, s.csrf, s.expires, s.user_id AS user_id, u.* FROM sessions s
      JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(sid);
    if (row && row.expires > Date.now() && row.aktif && Number(row.punya_akun) !== 0) {
      const user = {
        id: row.user_id, nama: row.nama, username: row.username, role: row.role,
        email: row.email, telepon: row.telepon, jabatan: row.jabatan
      };
      req.user = user;
      req.csrf = row.csrf;
      res.locals.user = user;
      res.locals.csrf = row.csrf;
      res.locals.roleLabel = roleLabel(user.role);
      res.locals.can = (perm) => can(user, perm);
    } else if (row) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
    }
  }
  next();
}

function can(user, perm) {
  if (!user) return false;
  const data = bacaRoles();
  const modul = data.perms[user.role] || [];
  if (modul.includes('*')) return true;
  if (!perm) return true;
  if (perm.includes('.')) {
    const gran = data.gran[user.role] || [];
    if (gran.includes(perm)) return true;
    /* “Absensi Semua Karyawan” otomatis mencakup “Absensi Saya” — pengelola
       absensi pasti boleh membuka halaman absensi akunnya sendiri. */
    if (perm === 'sdm.absensi' && gran.includes('sdm.absensi-semua')) return true;
    return permission.modulDari(perm) === 'dashboard';
  }
  return modul.includes(perm);
}

function guard(perm) {
  return (req, res, next) => {
    if (!req.user) {
      const target = encodeURIComponent(req.originalUrl || '/admin');
      return res.redirect(`${res.locals.base}/login?next=${target}`);
    }
    /* Akun pelanggan (role `pelanggan`) tidak boleh membuka panel admin sama
       sekali — diarahkan ke Portal Pelanggan. */
    if (portalOnly(req.user.role)) {
      return res.redirect(`${res.locals.base}/portal`);
    }
    if (perm && !can(req.user, perm)) {
      return res.status(403).send(require('./ui').page403(res, perm));
    }
    next();
  };
}

/**
 * Ambil token CSRF dari nilai yang mungkin **array** atau string berkoma.
 *
 * Kenapa perlu: banyak halaman punya `<form>` pembungkus (mis. tabel Daftar
 * Layanan) yang berisi `<form>` per baris. Browser membuang tag `<form>` di
 * dalam form, sehingga **semua** input `_csrf` milik form baris menjadi anak
 * form pembungkus → saat dikirim, `_csrf` muncul berkali-kali dan
 * `express.urlencoded` mengubahnya menjadi ARRAY. Perbandingan langsung
 * `token !== req.csrf` selalu gagal dan pengguna melihat
 * “CSRF token tidak valid” padahal tokennya benar. Nilai array/berkoma
 * sekarang dinormalkan (ambil yang pertama tidak kosong).
 */
function tokenCsrf(nilai) {
  const daftar = Array.isArray(nilai) ? nilai : String(nilai == null ? '' : nilai).split(',');
  for (const x of daftar) {
    const t = String(x == null ? '' : x).trim();
    if (t) return t;
  }
  return '';
}

function verifyCsrf(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const token = tokenCsrf((req.body && req.body._csrf) || req.headers['x-csrf-token'] || '');
  if (!req.csrf || token !== req.csrf) {
    return res.status(403).send(require('./ui').page403(res, 'CSRF token tidak valid. Muat ulang halaman lalu coba lagi.'));
  }
  next();
}

/**
 * Redirect + pesan flash.
 * @param {string} [dup] path data yang sudah ada (bila input ditolak karena duplikat)
 */
function go(res, path, ok, err, dup) {
  const base = res.locals.base || '';
  const sep = path.includes('?') ? '&' : '?';
  let url = base + (path.startsWith('/') ? path : '/' + path);
  if (ok) url += `${sep}ok=${encodeURIComponent(ok)}`;
  if (err) url += `${sep}err=${encodeURIComponent(err)}`;
  if (dup) url += `&dup=${encodeURIComponent(dup)}`;
  return res.redirect(url);
}

function audit(req, aksi, entitas, id, detail) {
  logAktivitas(req.user, aksi, entitas, id, detail, req.ip);
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).send(require('./ui').page403(res, 'Halaman ini hanya untuk ' + roles.map(r => ROLE_LABEL[r] || r).join(', ')));
    }
    next();
  };
}

module.exports = {
  attach, guard, verifyCsrf, tokenCsrf, go, can, audit, createSession, destroySession,
  ROLE_PERMS, ROLE_GRAN_TAMBAHAN, ROLE_LABEL, PERMS, PERM_LABEL, requireRole, parseCookies,
  portalOnly, PORTAL_ONLY,
  roles, roleLabels, roleLabel, roleKeys, permissionsOf, granularOf, modulDariGran, simpanGran,
  reloadRoles, RBAC_SETTINGS_PREFIX, permission
};

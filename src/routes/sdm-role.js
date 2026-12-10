'use strict';

const express = require('express');
const { db, nowISO, hashPassword, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const permission = require('../lib/permission');

const r = express.Router();

/** Hitungan pengguna per role (dipakai halaman role). */
function jumlahPengguna() {
  const rows = db.prepare('SELECT role, COUNT(*) AS n FROM users GROUP BY role').all();
  return Object.fromEntries(rows.map(x => [x.role, x.n]));
}

/* ------------------------------------------------- pengaturan role (RBAC) */

/**
 * Satu blok izin bergaya aplikasi referensi:
 * judul grup, "Centang / Uncheck Semua", lalu izin dalam 3 kolom + ikon info.
 */
function blokGrup(grup, terpilih, opts = {}) {
  const nama = opts.prefix === 'baru' ? 'izin_baru' : 'izin';
  const set = new Set(terpilih || []);
  const kunciRole = opts.roleKey || '';
  const jumlah = grup.items.filter(it => set.has(it.key)).length;
  const itemHtml = grup.items.map(it => {
    const selalu = it.key === 'dashboard.lihat';
    const dicentang = selalu || set.has(it.key);
    return `<label class="perm-item${dicentang ? ' on' : ''}">
      <input type="checkbox" name="${nama}" value="${ui.esc(it.key)}" data-perm="${ui.esc(it.key)}"
        data-grup="${ui.esc(grup.key)}"${dicentang ? ' checked' : ''}${selalu ? ' disabled' : ''}>
      <span class="perm-label">${ui.esc(it.label)}</span>
      <span class="perm-info" title="${ui.esc(it.hint || it.label)}" aria-label="${ui.esc(it.hint || it.label)}">i</span>
    </label>`;
  }).join('');
  return `<section class="perm-card" data-perm-card="${ui.esc(grup.key)}" data-role="${ui.esc(kunciRole)}">
    <header class="perm-card-head">
      <h3>${ui.esc(grup.key)}</h3>
      <span class="perm-count"><span data-perm-jumlah>${jumlah}</span>/${grup.items.length} izin</span>
    </header>
    <div class="perm-card-body">
      <label class="perm-all">
        <input type="checkbox" data-perm-semua="${ui.esc(grup.key)}"${jumlah === grup.items.length ? ' checked' : ''}>
        <span>Centang / Uncheck Semua</span>
      </label>
      <div class="perm-items">${itemHtml}</div>
    </div>
  </section>`;
}

/** Halaman daftar role + matriks cepat per menu + tambah role baru. */
function halamanDaftarRole(res, opts = {}) {
  const base = res.locals.base;
  const daftar = auth.roles();
  const jumlah = jumlahPengguna();
  const totalPengguna = Object.values(jumlah).reduce((s, n) => s + n, 0);

  const barisCepat = daftar.map(rl => {
    const modul = auth.permissionsOf(rl.key);
    const penuh = modul.includes('*');
    const gran = auth.granularOf(rl.key);
    const bawaan = Object.prototype.hasOwnProperty.call(auth.ROLE_PERMS, rl.key);
    const sel = auth.PERMS.map(([key]) => `<td class="num">${penuh
      ? '<span class="perm-dot on" title="Akses penuh">✓</span>'
      : `<input type="checkbox" name="perm_${ui.esc(rl.key)}_${key}" value="1"${modul.includes(key) ? ' checked' : ''}${rl.key === 'admin' || key === 'dashboard' ? ' disabled' : ''}>`}</td>`).join('');
    return {
      cells: [
        {
          html: `<strong>${ui.esc(rl.label)}</strong><span class="sub mono">${ui.esc(rl.key)}</span>
            ${rl.key === 'admin' ? ui.badge('selalu penuh', 'green') : (bawaan ? ui.badge('bawaan', 'slate') : ui.badge('khusus', 'sky'))}`
        },
        { html: `<input class="input input-sm" name="label_${ui.esc(rl.key)}" value="${ui.esc(rl.label)}" maxlength="40"${rl.key === 'admin' ? ' disabled' : ''}>` },
        { html: `${ui.num(jumlah[rl.key] || 0)} pengguna<span class="sub">${penuh ? 'akses penuh' : `${gran.length} izin rinci`}</span>` },
        sel ? { html: sel, cls: 'perm-cell' } : { html: '' },
        {
          html: `<div class="row" style="gap:6px;flex-wrap:nowrap">
            <a class="btn btn-sm btn-ghost" href="${base}/admin/pengguna/role/${encodeURIComponent(rl.key)}" title="Atur izin rinci">${ui.icon('shield', 14)} Izin rinci</a>
            ${rl.key === 'admin' || bawaan ? '' : `<button class="btn btn-sm btn-danger" type="submit" name="hapus_role" value="${ui.esc(rl.key)}"
              data-confirm="Hapus role ${ui.esc(rl.label)}?"${(jumlah[rl.key] || 0) > 0 ? ' disabled title="Masih dipakai pengguna"' : ''}>${ui.icon('trash', 14)}</button>`}
          </div>`, cls: 'act-cell'
        }
      ]
    };
  });

  const kepala = [{ label: 'Role' }, { label: 'Nama tampilan' }, { label: 'Pengguna' }]
    .concat(auth.PERMS.map(([, label]) => ({ label, cls: 'num' })))
    .concat([{ label: '', cls: 'act-cell' }]);

  const body = `
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/pengguna">← Kembali ke Pengguna</a>
    <span class="small muted">${daftar.length} role · ${ui.num(totalPengguna)} pengguna · ${permission.ITEMS.length} izin rinci</span>
  </div>
  <div class="alert info">${ui.icon('info', 17)}
    <span>Role menentukan menu yang muncul di sidebar dan aksi yang boleh dijalankan.
    Matriks di bawah adalah <strong>mode cepat</strong> per menu (satu centang = seluruh izin menu itu).
    Untuk memilih aksi satu per satu (mis. boleh lihat invoice tapi tidak boleh menghapus), klik <strong>Izin rinci</strong>.
    <strong>Role Administrator selalu punya akses penuh</strong> agar tidak ada kemungkinan terkunci dari sistem.</span></div>

  <form method="post" action="${base}/admin/pengguna/role" id="form-role">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card">
      <header class="card-head"><div><h2>${ui.icon('shield', 16)} Mode Cepat — Izin per Menu</h2>
        <p>Satu centang memberi seluruh izin rinci di menu tersebut.</p></div></header>
      <div class="card-body flush">
        ${ui.tabel(kepala, barisCepat, { cls: 'perm-matrix' })}
      </div>
      <div class="card-body" style="padding-top:0">
        <div class="form-actions" style="margin:0">
          <button class="btn btn-primary">${ui.icon('check', 16)} Simpan mode cepat</button>
        </div>
      </div>
    </section>
  </form>

  <section class="card" style="margin-top:16px">
    <header class="card-head"><div><h2>${ui.icon('plus', 16)} Tambah Role Baru</h2>
      <p>Buat role khusus, mis. “Operator Kasir” atau “Sales Lapangan”, lalu atur izin rincinya.</p></div></header>
    <div class="card-body">
      <form method="post" action="${base}/admin/pengguna/role">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid cols-2">
          ${ui.fldRaw('Nama role <span class="req">*</span>', ui.input('label_baru', '', { placeholder: 'cth. Operator Kasir' }))}
          ${ui.fld('Kode role', ui.input('key_baru', '', { placeholder: 'operator-kasir', autocomplete: 'off' }),
    'Huruf kecil, angka, tanda hubung. Kosongkan untuk dibuat otomatis dari nama.')}
        </div>
        <span class="fld-label" style="display:block;margin:14px 0 6px">Izin per menu</span>
        <div class="perm-modul-grid">
          ${auth.PERMS.map(([key, label]) => `<label class="chk perm-chk">
            <input type="checkbox" name="perm_baru_${key}" value="1">
            <span>${ui.esc(label)}<span class="mono sub">${key}</span></span></label>`).join('')}
        </div>
        <div class="form-actions" style="margin-bottom:0">
          <button class="btn btn-primary">${ui.icon('plus', 16)} Tambah role</button>
        </div>
      </form>
    </div>
  </section>`;
  return body;
}

/**
 * Kartu **Aksi Dasar per Menu** — empat centang (Lihat · Tambah · Edit · Hapus)
 * untuk tiap menu. Ini pintasan di atas izin rinci: mencentang “Tambah” pada
 * Customer berarti memberi semua izin rinci bertipe tambah milik menu itu.
 * Browser menyinkronkan keduanya (`public/js/role-perm.js`), dan server juga
 * menerima centang ini bila JavaScript mati.
 */
function kartuAksiMenu(terpilih, penuh) {
  const set = new Set(penuh ? permission.SEMUA_KEY : (terpilih || []));
  const baris = permission.MENU_AKSI.map(([menu, label]) => {
    const sel = permission.AKSI.map((a) => {
      const keys = permission.aksiIzin(menu, a.key);
      if (!keys.length) return `<td class="cell-aksi"><span class="muted small">—</span></td>`;
      const dipilih = keys.filter(k => set.has(k)).length;
      const semua = dipilih === keys.length;
      return `<td class="cell-aksi">
        <label class="chk chk-aksi" title="${ui.esc(a.hint)}">
          <input type="checkbox" name="aksi_${ui.esc(menu)}_${ui.esc(a.key)}" value="1"
            data-aksi-matrix="${ui.esc(menu)}:${ui.esc(a.key)}" data-aksi-izin="${ui.esc(keys.join(','))}"
            ${semua ? ' checked' : ''}>
          <span class="small">${dipilih}/${keys.length}</span>
        </label>
      </td>`;
    }).join('');
    return `<tr data-aksi-baris="${ui.esc(menu)}"><td><strong>${ui.esc(label)}</strong>
      <span class="sub mono">${ui.esc(menu)}</span></td>${sel}</tr>`;
  }).join('');

  return `<section class="card perm-aksi-card" style="margin-top:16px">
    <header class="card-head"><div>
      <h2>${ui.icon('shield', 16)} Aksi Dasar per Menu: Lihat · Tambah · Edit · Hapus</h2>
      <p>Centang aksi yang boleh dijalankan role ini pada tiap menu. Centang di sini otomatis
        menyalakan izin rinci yang sesuai di bawah (dan sebaliknya) — angka kecil menunjukkan
        berapa izin rinci yang menyala.</p></div>
      <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">4 aksi</span></header>
    <div class="card-body flush">
      <div class="table-wrap"><table class="table perm-matrix-aksi">
        <thead><tr><th>Menu</th>
          ${permission.AKSI.map(a => `<th class="cell-aksi" title="${ui.esc(a.hint)}">${ui.esc(a.label)}</th>`).join('')}
        </tr></thead>
        <tbody>${baris}</tbody>
      </table></div>
    </div>
  </section>`;
}

/** Editor izin rinci satu role (gaya grup + centang semua, seperti referensi). */
function halamanEditorRole(res, role, opts = {}) {
  const base = res.locals.base;
  const jumlah = jumlahPengguna();
  const terpilih = auth.granularOf(role.key);
  const penuh = auth.permissionsOf(role.key).includes('*');
  const bawaan = Object.prototype.hasOwnProperty.call(auth.ROLE_PERMS, role.key);
  const grupHtml = permission.GRUP.map(g => blokGrup(g, penuh ? permission.SEMUA_KEY : terpilih, { roleKey: role.key })).join('');

  const body = `
  ${opts.error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.error)}</span></div>` : ''}
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/pengguna/role">← Semua role</a>
    <span class="small muted">${ui.num(jumlah[role.key] || 0)} pengguna memakai role ini</span>
  </div>

  <form method="post" action="${base}/admin/pengguna/role/${encodeURIComponent(role.key)}" id="form-izin">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card">
      <header class="card-head"><div>
        <h2>${ui.esc(role.label)} <span class="mono small muted">${ui.esc(role.key)}</span></h2>
        <p>${bawaan ? 'Role bawaan — izinnya boleh diubah, role tidak bisa dihapus.' : 'Role khusus buatan administrator.'}
          ${role.key === 'admin' ? 'Administrator selalu punya akses penuh.' : ''}</p></div>
        ${role.key === 'admin' ? ui.badge('selalu penuh', 'green') : ui.badge(`${terpilih.length} izin`, 'sky')}
      </header>
      <div class="card-body" style="padding-bottom:0">
        <div class="form-grid cols-2">
          ${ui.fld('Nama tampilan role', ui.input('label', role.label, { maxlength: 40 }))}
          <div class="fld"><span class="fld-label">Keterangan</span>
            <span class="small muted">Centang izin yang boleh dijalankan role ini. Izin <strong>Lihat Dashboard</strong> selalu aktif
            supaya pengguna tidak terkunci setelah login.</span></div>
        </div>
      </div>
    </section>

    <div class="perm-toolbar">
      <span class="small muted"><strong data-perm-total>${terpilih.length}</strong> dari ${permission.ITEMS.length} izin dipilih</span>
      <span class="spacer"></span>
      <button class="btn btn-ghost btn-sm" type="button" data-perm-pilih-semua>${ui.icon('check', 14)} Centang semua</button>
      <button class="btn btn-ghost btn-sm" type="button" data-perm-kosongkan>${ui.icon('x', 14)} Kosongkan semua</button>
    </div>

    ${kartuAksiMenu(penuh ? permission.SEMUA_KEY : terpilih, penuh)}

    <div class="perm-groups">${grupHtml}</div>

    <div class="form-actions" style="margin-top:16px">
      <button class="btn btn-primary">${ui.icon('check', 16)} Simpan pengaturan role</button>
      <a class="btn btn-ghost" href="${base}/admin/pengguna/role">Batal</a>
    </div>
  </form>`;

  return ui.layoutAdmin(res, {
    title: 'Izin Role',
    subtitle: role.label,
    body,
    script: `<script src="${base}/assets/js/role-perm.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* --- daftar role ------------------------------------------------------- */

r.get('/pengguna/role', auth.guard('sdm'), (req, res) => {
  res.send(ui.layoutAdmin(res, {
    title: 'Pengaturan Role',
    subtitle: 'Hak akses tiap role pengguna',
    body: halamanDaftarRole(res)
  }));
});

/* Hapus role — didaftarkan SEBELUM '/pengguna/role/:key' supaya kata "hapus"
   tidak dianggap kode role. */
r.post('/pengguna/role/hapus', auth.guard('sdm'), (req, res) => hapusRole(req, res, req.body.role));

/* --- editor izin rinci satu role -------------------------------------- */

r.get('/pengguna/role/:key', auth.guard('sdm'), (req, res) => {
  const role = auth.roles().find(x => x.key === req.params.key);
  if (!role) return auth.go(res, '/admin/pengguna/role', '', 'Role tidak ditemukan.');
  res.send(halamanEditorRole(res, role, { error: req.query.err || '' }));
});

r.post('/pengguna/role/:key', auth.guard('sdm'), (req, res) => {
  const role = auth.roles().find(x => x.key === req.params.key);
  if (!role) return auth.go(res, '/admin/pengguna/role', '', 'Role tidak ditemukan.');
  const b = req.body;
  const tujuan = `/admin/pengguna/role/${encodeURIComponent(role.key)}`;

  // Nilai bisa datang sebagai array (checkbox) atau satu string berisi koma.
  let izin = b.izin;
  if (izin == null) izin = [];
  if (!Array.isArray(izin)) izin = [izin];
  izin = izin.flatMap(x => String(x).split(','))
    .map(x => x.trim())
    .filter(k => permission.MAP[k]);

  /* Matriks “Aksi Dasar per Menu” (Lihat · Tambah · Edit · Hapus). Centangnya
     mengirim `aksi_<menu>_<aksi>=1` → seluruh izin rinci milik aksi itu ikut
     diberikan. Jadi form tetap berfungsi walau JavaScript mati. */
  for (const [menu] of permission.MENU_AKSI) {
    for (const a of permission.AKSI) {
      if (b[`aksi_${menu}_${a.key}`] !== '1') continue;
      for (const k of permission.aksiIzin(menu, a.key)) izin.push(k);
    }
  }
  izin = [...new Set(izin)];

  if (role.key === 'admin') {
    setSetting('rbac.perm.admin', '*');
    setSetting('rbac.gran.admin', permission.SEMUA_KEY.join(','));
    auth.reloadRoles();
    auth.audit(req, 'ubah pengaturan role', 'settings', null, 'admin (akses penuh)');
    return auth.go(res, tujuan, 'Administrator selalu punya akses penuh.');
  }

  const label = String(b.label == null ? role.label : b.label).trim().slice(0, 40) || role.label;
  const daftar = auth.roles().map(x => ({ key: x.key, label: x.key === role.key ? label : x.label }));
  setSetting('rbac.roles', JSON.stringify(daftar));
  const hasil = auth.simpanGran(role.key, izin, setSetting);
  auth.reloadRoles();
  auth.audit(req, 'ubah pengaturan role', 'settings', null, `${role.key}: ${hasil.gran.length} izin`);
  auth.go(res, tujuan, `Izin role ${label} disimpan (${hasil.gran.length} izin, ${hasil.modul.length} menu).`);
});

/* --- simpan mode cepat (matriks per menu) + tambah role ---------------- */

r.post('/pengguna/role', auth.guard('sdm'), (req, res) => {
  const b = req.body;
  const salah = (pesan) => auth.go(res, '/admin/pengguna/role', '', pesan);

  // hapus role (tombol di baris tabel mode cepat)
  if (b.hapus_role) return hapusRole(req, res, String(b.hapus_role));

  // role yang sudah ada: label + modul kasar (mode cepat)
  const roles = auth.roles().map(x => ({ key: x.key, label: x.label }));
  for (const rl of roles) {
    const label = String(b[`label_${rl.key}`] == null ? rl.label : b[`label_${rl.key}`]).trim().slice(0, 40);
    if (label && rl.key !== 'admin') rl.label = label;
    if (rl.key === 'admin') {
      setSetting('rbac.perm.admin', '*');
      setSetting('rbac.gran.admin', permission.SEMUA_KEY.join(','));
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(b, `perm_${rl.key}_dashboard`) &&
      !auth.PERMS.some(([key]) => Object.prototype.hasOwnProperty.call(b, `perm_${rl.key}_${key}`))) {
      continue; // role tidak ikut dikirim di form ini → jangan diubah
    }
    const modul = auth.PERMS
      .filter(([key]) => b[`perm_${rl.key}_${key}`] === '1')
      .map(([key]) => key);
    simpanModul(rl.key, modul);
  }

  // role baru (opsional)
  let kodeBaru = String(b.key_baru || '').trim().toLowerCase();
  const labelBaru = String(b.label_baru || '').trim();
  if (labelBaru || kodeBaru) {
    if (!kodeBaru) {
      kodeBaru = labelBaru.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
    }
    if (!/^[a-z][a-z0-9_-]{1,24}$/.test(kodeBaru)) {
      return salah('Kode role tidak valid. Gunakan huruf kecil/angka, cth. operator-kasir.');
    }
    if (!labelBaru) return salah('Nama role baru wajib diisi.');
    if (roles.some(x => x.key === kodeBaru)) return salah(`Kode role "${kodeBaru}" sudah dipakai.`);
    const dipilih = auth.PERMS.filter(([key]) => b[`perm_baru_${key}`] === '1').map(([key]) => key);
    const granBaru = (b.izin_baru == null ? [] : (Array.isArray(b.izin_baru) ? b.izin_baru : [b.izin_baru]))
      .flatMap(x => String(x).split(',')).map(x => x.trim()).filter(Boolean);
    if (!dipilih.length && !granBaru.length) return salah('Pilih minimal satu hak akses untuk role baru.');
    roles.push({ key: kodeBaru, label: labelBaru.slice(0, 40) });
    const gran = dipilih.length
      ? [...new Set(dipilih.flatMap(m => permission.izinModul(m)).concat(granBaru.filter(k => permission.MAP[k])))]
      : granBaru.filter(k => permission.MAP[k]);
    auth.simpanGran(kodeBaru, gran, setSetting);
  }

  setSetting('rbac.roles', JSON.stringify(roles));
  auth.reloadRoles();
  auth.audit(req, 'ubah pengaturan role', 'settings', null, `${roles.length} role`);
  auth.go(res, '/admin/pengguna/role', `Pengaturan role disimpan (${roles.length} role).`);
});

/**
 * Mode cepat: role diberi/ganti daftar MODUL. Izin rinci disesuaikan —
 * modul yang masih diberikan mempertahankan centang lama, modul yang baru
 * diberikan memperoleh seluruh izinnya, modul yang dicabut membuang izinnya.
 */
function simpanModul(roleKey, modul) {
  const lama = auth.granularOf(roleKey);
  const tetap = new Set(modul);
  const hasil = new Set();
  for (const k of lama) {
    const m = permission.modulDari(k);
    if (m && tetap.has(m)) hasil.add(k);
  }
  for (const m of modul) for (const k of permission.izinModul(m)) hasil.add(k);
  auth.simpanGran(roleKey, [...hasil], setSetting);
}

function hapusRole(req, res, kode) {
  const roles = auth.roles();
  const role = roles.find(x => x.key === String(kode).trim().toLowerCase());
  if (!role) return auth.go(res, '/admin/pengguna/role', '', 'Role tidak ditemukan.');
  if (Object.prototype.hasOwnProperty.call(auth.ROLE_PERMS, role.key) || role.key === 'admin') {
    return auth.go(res, '/admin/pengguna/role', '', `Role bawaan "${role.label}" tidak bisa dihapus (boleh diubah hak aksesnya).`);
  }
  const dipakai = db.prepare('SELECT COUNT(*) AS c FROM users WHERE role = ?').get(role.key).c;
  if (dipakai) return auth.go(res, '/admin/pengguna/role', '', `Role masih dipakai ${dipakai} pengguna. Pindahkan ke role lain dulu.`);
  const sisa = roles.filter(x => x.key !== role.key);
  setSetting('rbac.roles', JSON.stringify(sisa));
  setSetting(`rbac.perm.${role.key}`, '');
  setSetting(`rbac.gran.${role.key}`, '');
  auth.reloadRoles();
  auth.audit(req, 'hapus role', 'settings', null, role.key);
  return auth.go(res, '/admin/pengguna/role', `Role ${role.label} dihapus.`);
}

module.exports = { r, blokGrup, halamanDaftarRole, halamanEditorRole, jumlahPengguna };

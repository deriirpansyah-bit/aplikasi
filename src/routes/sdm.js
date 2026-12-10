'use strict';

const express = require('express');
const { db, nowISO, hashPassword } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');

const r = express.Router();

/* -------------------------------------------------------------- pengguna */

r.get('/pengguna', auth.guard('sdm'), (req, res) => {
  /* Akun pelanggan (role `pelanggan`) SENGAJA ikut tampil di menu Pengguna
     (dibuat dari form Pelanggan Baru) supaya admin bisa mengatur sandinya.
     Yang dikecualikan hanyalah daftar karyawan/absensi/penggajian. */
  const rows = db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM absensi a WHERE a.user_id=u.id AND substr(a.tanggal,1,7)=?) AS hadir
    FROM users u ORDER BY u.nama`).all(ui.periodeSekarang());
  const body = `
  ${ui.toolbar(`<div class="row" style="gap:8px"><span class="small muted">${rows.length} pengguna</span><span class="spacer"></span>
    <a class="btn btn-sync" href="${res.locals.base}/admin/pengguna/role">${ui.icon('shield', 15)} Pengaturan Role</a>
    <a class="btn btn-ghost" href="${res.locals.base}/admin/karyawan">${ui.icon('users', 15)} Data Karyawan</a>
    <a class="btn btn-ghost" href="${res.locals.base}/admin/absensi">${ui.icon('clock', 15)} Absensi</a>
    <a class="btn btn-ghost" href="${res.locals.base}/admin/penggajian">${ui.icon('briefcase', 15)} Penggajian</a>
    <a class="btn btn-primary" href="${res.locals.base}/admin/pengguna/baru">${ui.icon('plus', 16)} Pengguna</a></div>`)}
  <section class="card"><div class="card-body flush">
    ${ui.tabel([{ label: 'Nama' }, { label: 'Username' }, { label: 'Role' }, { label: 'Kontak' }, { label: 'Absensi bulan ini', cls: 'num' }, { label: 'Gaji pokok', cls: 'num' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
      rows.map(u => ({ cells: [
        { html: `<strong>${ui.esc(u.nama)}</strong><span class="sub">${ui.esc(u.jabatan || '')}</span>` },
        { html: `<span class="mono">${ui.esc(u.username)}</span>` },
        { html: ui.badge(auth.roleLabel(u.role), u.role === 'admin' ? 'violet' : 'sky') },
        { html: `${ui.esc(u.telepon || '-')}<span class="sub">${ui.esc(u.email || '')}</span>` },
        { html: ui.num(u.hadir), cls: 'num' }, { html: ui.rp(u.gaji_pokok), cls: 'num' },
        { html: u.aktif ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') },
        { html: ui.actions(res, null, `/admin/pengguna/${u.id}/edit`, u.id === req.user.id ? null : `/admin/pengguna/${u.id}/hapus`, u.id, res.locals.csrf), cls: 'act-cell' }
      ] })), { empty: 'Belum ada pengguna.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Manajemen Pengguna', subtitle: 'Akun & hak akses', body }));
});

function formUser(res, d = {}, error = '', dupHref = '') {
  const isEdit = !!d.id;
  const v = (k, x = '') => (d[k] == null ? x : d[k]);
  const body = `${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${res.locals.base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <form method="post" action="${res.locals.base}/admin/pengguna${isEdit ? '/' + d.id : ''}">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card"><header class="card-head"><div><h2>${isEdit ? 'Edit Pengguna' : 'Pengguna Baru'}</h2></div></header>
      <div class="card-body"><div class="form-grid">
        ${ui.fld('Nama lengkap', ui.input('nama', v('nama'), { required: true }))}
        ${ui.fldRaw('Jabatan',
    `<input class="input" name="jabatan" list="dl-jabatan-user" value="${ui.esc(v('jabatan'))}" autocomplete="off">
      <datalist id="dl-jabatan-user">${(() => {
    try {
      return db.prepare('SELECT nama FROM jabatan ORDER BY nama').all()
        .map(x => `<option value="${ui.esc(x.nama)}"></option>`).join('');
    } catch (e) { return ''; }
  })()}</datalist>`,
    `Pilihan dari <a href="${res.locals.base}/admin/master?tabel=jabatan">Master Data → Jabatan</a>.`)}
        ${ui.fld('Username', ui.input('username', v('username'), { required: true, autocomplete: 'off' }))}
        ${ui.fld('Role', ui.select('role', auth.roles().map(r => [r.key, r.label]), v('role', 'teknisi')), 'Hak akses role diatur di <a href="' + res.locals.base + '/admin/pengguna/role">Pengaturan Role</a>.')}
        ${ui.fld('Email', ui.input('email', v('email'), { type: 'email' }))}
        ${ui.fld('Telepon', ui.input('telepon', v('telepon')))}
        ${ui.fld('Password baru', ui.input('password', '', { type: 'password', autocomplete: 'new-password' }), isEdit ? 'Kosongkan bila tidak diganti' : 'Minimal 6 karakter')}
        ${ui.fld('Gaji pokok', ui.input('gaji_pokok', v('gaji_pokok', 0), { type: 'number', min: 0 }))}
        ${ui.checkbox('aktif', isEdit ? !!d.aktif : true, 'Akun aktif')}
      </div>
      <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan</button>
        <a class="btn btn-ghost" href="${res.locals.base}/admin/pengguna">Batal</a></div></div></section>
  </form>`;
  return ui.layoutAdmin(res, { title: isEdit ? 'Edit Pengguna' : 'Pengguna Baru', body });
}

r.get('/pengguna/baru', auth.guard('sdm'), (req, res) => res.send(formUser(res, {})));
r.get('/pengguna/:id/edit', auth.guard('sdm'), (req, res) => {
  const d = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/pengguna', '', 'Pengguna tidak ditemukan.');
  res.send(formUser(res, d));
});
r.post('/pengguna', auth.guard('sdm'), (req, res) => {
  const b = req.body;
  if (!b.nama || !b.username) return res.send(formUser(res, b, 'Nama dan username wajib diisi.'));
  if (String(b.password || '').length < 6) return res.send(formUser(res, b, 'Password minimal 6 karakter.'));
  /* Tolak data ganda: username, email, No HP, dan NIK tidak boleh dipakai akun lain. */
  const dupUser = require('../lib/duplikat').periksa('users',
    { username: b.username, email: b.email, telepon: b.telepon, nik: b.nik });
  if (dupUser) return res.send(formUser(res, b, dupUser.pesan, dupUser.href));
  const roleBaru = auth.roleKeys().includes(b.role) ? b.role : 'teknisi';
  const info = db.prepare(`INSERT INTO users (nama, username, pass_hash, role, email, telepon, jabatan, gaji_pokok, aktif, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(b.nama, b.username, hashPassword(b.password), roleBaru, b.email || '',
    b.telepon || '', b.jabatan || '', util.toInt(b.gaji_pokok), b.aktif ? 1 : 0, nowISO());
  auth.audit(req, 'tambah pengguna', 'users', info.lastInsertRowid, `${b.nama} (${b.role})`);
  auth.go(res, '/admin/pengguna', `Pengguna ${b.nama} dibuat.`);
});
r.post('/pengguna/:id', auth.guard('sdm'), (req, res) => {
  const d = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/pengguna', '', 'Pengguna tidak ditemukan.');
  const b = req.body;
  const pass = String(b.password || '');
  if (pass && pass.length < 6) return res.send(formUser(res, { ...d, ...b }, 'Password minimal 6 karakter.'));
  const dupUserEdit = require('../lib/duplikat').periksa('users',
    { username: b.username || d.username, email: b.email, telepon: b.telepon, nik: b.nik }, { id: d.id });
  if (dupUserEdit) return res.send(formUser(res, { ...d, ...b }, dupUserEdit.pesan, dupUserEdit.href));
  db.prepare('UPDATE users SET nama=?, username=?, role=?, email=?, telepon=?, jabatan=?, gaji_pokok=?, aktif=? WHERE id=?').run(
    b.nama || d.nama, b.username || d.username,
    auth.roleKeys().includes(b.role) ? b.role : d.role, b.email || '', b.telepon || '', b.jabatan || '',
    util.toInt(b.gaji_pokok), b.aktif ? 1 : 0, d.id);
  if (pass) db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(pass), d.id);
  auth.audit(req, 'ubah pengguna', 'users', d.id, b.nama || d.nama);
  auth.go(res, '/admin/pengguna', 'Pengguna diperbarui.');
});
r.post('/pengguna/:id/hapus', auth.guard('sdm'), (req, res) => {
  if (String(req.params.id) === String(req.user.id)) return auth.go(res, '/admin/pengguna', '', 'Tidak bisa menghapus akun sendiri.');
  const n = db.prepare('SELECT COUNT(*) AS c FROM absensi WHERE user_id=?').get(req.params.id).c;
  if (n) db.prepare('DELETE FROM absensi WHERE user_id=?').run(req.params.id);
  db.prepare('UPDATE dispatch SET teknisi_id=NULL WHERE teknisi_id=?').run(req.params.id);
  db.prepare('UPDATE tiket SET assigned_to=NULL WHERE assigned_to=?').run(req.params.id);
  db.prepare('DELETE FROM penggajian WHERE user_id=?').run(req.params.id);
  db.prepare('DELETE FROM users WHERE id=?').run(req.params.id);
  auth.audit(req, 'hapus pengguna', 'users', req.params.id, '');
  auth.go(res, '/admin/pengguna', 'Pengguna dihapus.');
});

/* ------------------------------------------------------------- karyawan */

const STATUS_KARYAWAN = {
  tetap: 'Karyawan Tetap',
  kontrak: 'Kontrak',
  harian: 'Harian / Lepas',
  magang: 'Magang',
  reseller: 'Reseller / Mitra'
};

const PENDIDIKAN = ['SD', 'SMP', 'SMA/SMK', 'D3', 'S1', 'S2', 'S3', 'Lainnya'];

/** Total gaji satu karyawan = gaji pokok + tunjangan − potongan. */
function totalGaji(u) {
  const pokok = Number(u.gaji_pokok || 0);
  const tunjangan = Number(u.tunjangan_jabatan || 0) + Number(u.tunjangan_transport || 0) + Number(u.tunjangan_lain || 0);
  const potongan = Number(u.potongan_bpjs || 0) + Number(u.potongan_lain || 0);
  return { pokok, tunjangan, potongan, total: pokok + tunjangan - potongan };
}

function formKaryawan(res, d = {}, error = '', dupHref = '') {
  const isEdit = !!d.id;
  const baseMaster = res.locals.base || '';
  const v = (k, x = '') => (d[k] == null ? x : d[k]);
  const t = totalGaji(d);
  const kartu = (judul, sub, isi) => `<section class="card"><header class="card-head"><div><h2>${judul}</h2>${sub ? `<p>${sub}</p>` : ''}</div></header>
    <div class="card-body">${isi}</div></section>`;
  const body = `${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${res.locals.base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <form method="post" action="${res.locals.base}/admin/karyawan${isEdit ? '/' + d.id : ''}">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    ${kartu('Data Pribadi', 'Identitas karyawan', `<div class="form-grid cols-3">
      ${ui.fldRaw('Nama lengkap <span class="req">*</span>', ui.input('nama', v('nama'), { required: true }))}
      ${ui.fld('NIK / No. KTP', ui.input('nik', v('nik'), { placeholder: '16 digit' }))}
      ${ui.fld('Jenis kelamin', ui.select('jenis_kelamin', [['', '—'], ['L', 'Laki-laki'], ['P', 'Perempuan']], v('jenis_kelamin')))}
      ${ui.fld('Tempat lahir', ui.input('tempat_lahir', v('tempat_lahir')))}
      ${ui.fld('Tanggal lahir', ui.input('tanggal_lahir', v('tanggal_lahir'), { type: 'date' }))}
      ${ui.fld('Pendidikan terakhir', ui.select('pendidikan', [['', '—']].concat(PENDIDIKAN.map(x => [x, x])), v('pendidikan')))}
      ${ui.fld('Telepon / WhatsApp', ui.input('telepon', v('telepon'), { placeholder: '08xx' }))}
      ${ui.fld('Email', ui.input('email', v('email'), { type: 'email' }))}
      ${ui.fld('NPWP', ui.input('npwp', v('npwp')))}
      ${ui.fld('Alamat', ui.textarea('alamat', v('alamat'), { rows: 2 }), '', 'full')}
    </div>`)}
    <div style="height:16px"></div>
    ${kartu('Kepegawaian', 'Jabatan, job description & status kerja', `<div class="form-grid cols-3">
      ${ui.fld('Jabatan', ui.input('jabatan', v('jabatan'), { placeholder: 'cth. Teknisi Lapangan' }))}
      ${ui.fldRaw('Jabatan',
    `<input class="input" name="jabatan" list="dl-jabatan" value="${ui.esc(v('jabatan'))}"
        placeholder="cth. Teknisi, Admin" autocomplete="off">
      <datalist id="dl-jabatan">${(() => {
    try {
      return db.prepare('SELECT nama FROM jabatan ORDER BY nama').all()
        .map(x => `<option value="${ui.esc(x.nama)}"></option>`).join('');
    } catch (e) { return ''; }
  })()}</datalist>`,
    `Pilihan berasal dari <a href="${baseMaster}/admin/master?tabel=jabatan">Master Data → Jabatan</a>; tetap boleh mengetik jabatan baru.`, 'full')}
      ${ui.fldRaw('Departemen / unit',
    `<input class="input" name="departemen" list="dl-departemen" value="${ui.esc(v('departemen'))}"
        placeholder="cth. Teknis, NOC, Keuangan" autocomplete="off">
      <datalist id="dl-departemen">${(() => {
    try {
      return db.prepare('SELECT nama FROM departemen ORDER BY nama').all()
        .map(x => `<option value="${ui.esc(x.nama)}"></option>`).join('');
    } catch (e) { return ''; }
  })()}</datalist>`,
    `Pilihan berasal dari <a href="${baseMaster}/admin/master?tabel=departemen">Master Data → Departemen</a>; tetap boleh mengetik unit baru.`, 'full')}
      ${ui.fld('Status karyawan', ui.select('status_karyawan', Object.entries(STATUS_KARYAWAN), v('status_karyawan', 'tetap')))}
      ${ui.fld('Tanggal masuk', ui.input('tanggal_masuk', v('tanggal_masuk', ui.today()), { type: 'date' }))}
      ${ui.fld('Tanggal keluar', ui.input('tanggal_keluar', v('tanggal_keluar'), { type: 'date' }), 'Kosongkan bila masih aktif.')}
      ${ui.fld('Atasan / penanggung jawab', ui.input('atasan', v('atasan'), { placeholder: 'opsional' }))}
      ${ui.fldRaw('Uraian pekerjaan (job description)',
      ui.textarea('deskripsi_kerja', v('deskripsi_kerja'), { rows: 3, placeholder: 'Tugas & tanggung jawab harian…' }),
      'Tampil di daftar karyawan dan dipakai sebagai acuan penilaian.', 'full')}
    </div>`)}
    <div style="height:16px"></div>
    ${kartu('Gaji & Tunjangan', 'Komponen yang dipakai generate slip gaji', `<div class="form-grid cols-3">
      ${ui.fld('Gaji pokok (Rp)', ui.input('gaji_pokok', v('gaji_pokok', 0), { type: 'number', min: 0 }))}
      ${ui.fld('Tunjangan jabatan', ui.input('tunjangan_jabatan', v('tunjangan_jabatan', 0), { type: 'number', min: 0 }))}
      ${ui.fld('Tunjangan transport', ui.input('tunjangan_transport', v('tunjangan_transport', 0), { type: 'number', min: 0 }))}
      ${ui.fld('Tunjangan lain', ui.input('tunjangan_lain', v('tunjangan_lain', 0), { type: 'number', min: 0 }))}
      ${ui.fld('Potongan BPJS', ui.input('potongan_bpjs', v('potongan_bpjs', 0), { type: 'number', min: 0 }))}
      ${ui.fld('Potongan lain', ui.input('potongan_lain', v('potongan_lain', 0), { type: 'number', min: 0 }))}
      ${ui.fld('Bank', ui.input('bank', v('bank'), { placeholder: 'cth. BCA' }))}
      ${ui.fld('No. rekening', ui.input('rekening', v('rekening')))}
      ${ui.fld('Catatan kepegawaian', ui.input('catatan_karyawan', v('catatan_karyawan')))}
    </div>
    <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
      <span>Total diterima sekarang: <strong>${ui.rp(t.total)}</strong>
      (pokok ${ui.rp(t.pokok)} + tunjangan ${ui.rp(t.tunjangan)} − potongan ${ui.rp(t.potongan)}).
      Nilai ini dipakai saat <a href="${res.locals.base}/admin/penggajian">Generate slip gaji</a>.</span></div>`)}
    <div style="height:16px"></div>
    ${kartu('Akun Aplikasi', 'Hanya bila karyawan perlu login ke aplikasi', `<div class="form-grid cols-3">
      ${ui.fld('Punya akses aplikasi', ui.select('punya_akun', [['0', 'Tidak (hanya data karyawan)'], ['1', 'Ya, buat akun login']], String(v('punya_akun', 1))))}
      ${ui.fld('Username', ui.input('username', v('username'), { autocomplete: 'off' }), 'Wajib bila punya akses aplikasi.')}
      ${ui.fld('Role / hak akses', ui.select('role', Object.keys(auth.ROLE_LABEL).map(k => [k, auth.ROLE_LABEL[k]]), v('role', 'teknisi')))}
      ${ui.fld('Password baru', ui.input('password', '', { type: 'password', autocomplete: 'new-password' }), isEdit ? 'Kosongkan bila tidak diganti.' : 'Minimal 6 karakter bila membuat akun.')}
      ${ui.fld('Status akun', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], String(v('aktif', 1))))}
    </div>`)}
    <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan data karyawan</button>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/karyawan">Batal</a></div>
  </form>`;
  return ui.layoutAdmin(res, { title: isEdit ? 'Edit Karyawan' : 'Karyawan Baru', subtitle: isEdit ? d.nama : 'Input data karyawan', body });
}

/** Ambil field karyawan dari body form. */
function dataKaryawan(b) {
  return {
    nama: String(b.nama || '').trim(),
    nik: String(b.nik || '').trim(),
    jenis_kelamin: ['L', 'P'].includes(b.jenis_kelamin) ? b.jenis_kelamin : '',
    tempat_lahir: String(b.tempat_lahir || '').trim(),
    tanggal_lahir: String(b.tanggal_lahir || '').trim(),
    alamat: String(b.alamat || '').trim(),
    pendidikan: String(b.pendidikan || '').trim(),
    departemen: String(b.departemen || '').trim(),
    status_karyawan: STATUS_KARYAWAN[b.status_karyawan] ? b.status_karyawan : 'tetap',
    tanggal_masuk: String(b.tanggal_masuk || '').trim(),
    tanggal_keluar: String(b.tanggal_keluar || '').trim(),
    jabatan: String(b.jabatan || '').trim(),
    deskripsi_kerja: String(b.deskripsi_kerja || '').trim(),
    catatan_karyawan: String(b.catatan_karyawan || '').trim(),
    gaji_pokok: util.toInt(b.gaji_pokok),
    tunjangan_jabatan: util.toInt(b.tunjangan_jabatan),
    tunjangan_transport: util.toInt(b.tunjangan_transport),
    tunjangan_lain: util.toInt(b.tunjangan_lain),
    potongan_bpjs: util.toInt(b.potongan_bpjs),
    potongan_lain: util.toInt(b.potongan_lain),
    bank: String(b.bank || '').trim(),
    rekening: String(b.rekening || '').trim(),
    npwp: String(b.npwp || '').trim(),
    punya_akun: String(b.punya_akun) === '1' ? 1 : 0,
    role: Object.keys(auth.ROLE_LABEL).includes(b.role) ? b.role : 'teknisi',
    aktif: String(b.aktif) === '0' ? 0 : 1,
    email: String(b.email || '').trim(),
    telepon: String(b.telepon || '').trim(),
    username: String(b.username || '').trim()
  };
}

r.get('/karyawan', auth.guard('sdm'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = req.query.status || '';
  let where = ' WHERE 1=1'; const params = [];
  if (q) {
    where += ' AND (u.nama LIKE ? OR u.nik LIKE ? OR u.jabatan LIKE ? OR u.departemen LIKE ?)';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (STATUS_KARYAWAN[status]) { where += ' AND u.status_karyawan = ?'; params.push(status); }
  where += " AND u.role <> 'pelanggan'";   // akun pelanggan bukan karyawan
  const rows = db.prepare(`SELECT u.*,
      (SELECT COUNT(*) FROM absensi a WHERE a.user_id=u.id AND substr(a.tanggal,1,7)=?) AS hadir
    FROM users u${where} ORDER BY u.nama`).all(ui.periodeSekarang(), ...params);
  const semua = db.prepare("SELECT * FROM users WHERE role <> 'pelanggan'").all();
  const rekap = semua.reduce((s, u) => {
    const t = totalGaji(u);
    s.gaji += t.total;
    if (u.status_karyawan === 'tetap') s.tetap += 1;
    else s.kontrak += 1;
    return s;
  }, { gaji: 0, tetap: 0, kontrak: 0 });

  if (req.query.export === '1') {
    return util.csv(res, 'data-karyawan.csv',
      ['Nama', 'NIK', 'Jabatan', 'Departemen', 'Status', 'Tanggal masuk', 'Gaji pokok', 'Tunjangan', 'Potongan', 'Total diterima', 'Telepon', 'Bank', 'Rekening'],
      rows.map(u => {
        const t = totalGaji(u);
        return [u.nama, u.nik || '', u.jabatan || '', u.departemen || '', STATUS_KARYAWAN[u.status_karyawan] || u.status_karyawan,
          u.tanggal_masuk || '', t.pokok, t.tunjangan, t.potongan, t.total, u.telepon || '', u.bank || '', u.rekening || ''];
      }));
  }

  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / NIK / jabatan / departemen…">
      <select class="input" name="status"><option value="">Semua status</option>${Object.entries(STATUS_KARYAWAN).map(([k, l]) => `<option value="${k}"${status === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="?export=1">${ui.icon('download', 15)} Export</a>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/penggajian">${ui.icon('briefcase', 15)} Penggajian</a>
      <a class="btn btn-primary" href="${res.locals.base}/admin/karyawan/baru">${ui.icon('plus', 16)} Karyawan</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Total karyawan', ui.num(semua.length), { icon: 'users', color: '#0ea5e9', foot: `${ui.num(rekap.tetap)} tetap · ${ui.num(rekap.kontrak)} lainnya` })}
    ${ui.statCard('Total gaji / bulan', ui.rp(rekap.gaji), { icon: 'wallet', color: '#8b5cf6', foot: 'pokok + tunjangan − potongan' })}
    ${ui.statCard('Karyawan hadir', ui.num(rows.reduce((s, u) => s + Number(u.hadir || 0), 0)), { icon: 'check', color: '#22c55e', foot: ui.periodeLabel(ui.periodeSekarang()) })}
    ${ui.statCard('Tanpa akun login', ui.num(semua.filter(u => Number(u.punya_akun) === 0).length), { icon: 'user', color: '#f59e0b', foot: 'data karyawan saja' })}
  </div>
  <section class="card"><header class="card-head"><div><h2>Data Karyawan</h2><p>Data lengkap karyawan: jabatan, job description, gaji &amp; tunjangan</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Nama / NIK' }, { label: 'Jabatan' }, { label: 'Departemen' }, { label: 'Status kerja' },
    { label: 'Masuk' }, { label: 'Gaji pokok', cls: 'num' }, { label: 'Tunjangan', cls: 'num' },
    { label: 'Potongan', cls: 'num' }, { label: 'Total diterima', cls: 'num' }, { label: 'Akun' }, { label: '', cls: 'act-cell' }],
    rows.map(u => {
      const t = totalGaji(u);
      return {
        cells: [
          { html: `<a href="${res.locals.base}/admin/karyawan/${u.id}"><strong>${ui.esc(u.nama)}</strong></a>
            <span class="sub mono">${ui.esc(u.nik || 'tanpa NIK')}</span>` },
          { html: `${ui.esc(u.jabatan || '-')}<span class="sub">${ui.esc(String(u.deskripsi_kerja || '').slice(0, 46))}</span>` },
          { html: ui.esc(u.departemen || '-') },
          { html: ui.badge(STATUS_KARYAWAN[u.status_karyawan] || u.status_karyawan, u.status_karyawan === 'tetap' ? 'green' : u.status_karyawan === 'magang' ? 'sky' : 'amber') },
          { html: u.tanggal_masuk ? ui.tgl(u.tanggal_masuk) : '-' },
          { html: ui.rp(t.pokok), cls: 'num' },
          { html: ui.rp(t.tunjangan), cls: 'num' },
          { html: ui.rp(t.potongan), cls: 'num' },
          { html: `<strong>${ui.rp(t.total)}</strong>`, cls: 'num' },
          { html: Number(u.punya_akun) ? ui.badge('punya akun', 'sky') : ui.badge('tanpa akun', 'slate') },
          {
            html: `<div class="acts">
              <a class="act" href="${res.locals.base}/admin/karyawan/${u.id}" title="Detail">${ui.icon('eye', 15)}</a>
              <a class="act" href="${res.locals.base}/admin/karyawan/${u.id}/edit" title="Edit">${ui.icon('edit', 15)}</a>
              <form method="post" action="${res.locals.base}/admin/karyawan/${u.id}/hapus" class="inline">
                <input type="hidden" name="_csrf" value="${res.locals.csrf}">
                <button class="act danger" data-confirm="Hapus karyawan ${ui.esc(u.nama)}?">${ui.icon('trash', 15)}</button></form></div>`, cls: 'act-cell'
          }
        ]
      };
    }), { empty: 'Belum ada data karyawan. Klik “Karyawan” untuk menambah.' })}
    </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Data Karyawan', subtitle: 'Kepegawaian, jabatan & gaji', body }));
});

r.get('/karyawan/baru', auth.guard('sdm'), (req, res) => res.send(formKaryawan(res, { tanggal_masuk: ui.today() })));

r.get('/karyawan/:id(\\d+)', auth.guard('sdm'), (req, res) => {
  /* Pemilik akun boleh membuka profilnya sendiri; data karyawan LAIN hanya
     untuk yang punya izin `sdm.karyawan` (mis. teknisi tidak bisa). */
  if (!auth.can(req.user, 'sdm.karyawan') && Number(req.params.id) !== Number(req.user.id)) {
    return auth.go(res, '/admin/absensi', '',
      'Data karyawan lain hanya bisa dibuka dengan izin “Data Karyawan”.');
  }
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return auth.go(res, '/admin/karyawan', '', 'Karyawan tidak ditemukan.');
  const t = totalGaji(u);
  const absen = db.prepare('SELECT * FROM absensi WHERE user_id=? ORDER BY tanggal DESC LIMIT 12').all(u.id);
  const slip = db.prepare('SELECT * FROM penggajian WHERE user_id=? ORDER BY periode DESC LIMIT 12').all(u.id);
  const body = `
  <div class="row between" style="margin-bottom:16px"><div><h2 style="font-size:19px">${ui.esc(u.nama)}</h2>
    <p class="muted small">${ui.esc(u.jabatan || 'tanpa jabatan')} · ${ui.esc(STATUS_KARYAWAN[u.status_karyawan] || u.status_karyawan)}${u.departemen ? ' · ' + ui.esc(u.departemen) : ''}</p></div>
    <div class="row">
      ${auth.can(req.user, 'sdm.karyawan') ? `<a class="btn btn-ghost" href="${res.locals.base}/admin/karyawan">← Daftar</a>` : ''}
      ${auth.can(req.user, 'sdm.karyawan') ? `<a class="btn btn-primary" href="${res.locals.base}/admin/karyawan/${u.id}/edit">${ui.icon('edit', 15)} Edit</a>`
    : `<a class="btn btn-ghost" href="${res.locals.base}/admin/absensi">${ui.icon('clock', 15)} Absensi saya</a>`}
    </div></div>
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Total diterima', ui.rp(t.total), { icon: 'wallet', color: '#8b5cf6', foot: 'per bulan' })}
    ${ui.statCard('Gaji pokok', ui.rp(t.pokok), { icon: 'briefcase', color: '#0ea5e9' })}
    ${ui.statCard('Tunjangan', ui.rp(t.tunjangan), { icon: 'plus', color: '#22c55e' })}
    ${ui.statCard('Potongan', ui.rp(t.potongan), { icon: 'minus', color: '#ef4444' })}
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Data Kepegawaian</h2></div></header><div class="card-body">
      <div class="kv"><span class="k">NIK / KTP</span><span class="v mono">${ui.esc(u.nik || '-')}</span></div>
      <div class="kv"><span class="k">Status kerja</span><span class="v">${ui.esc(STATUS_KARYAWAN[u.status_karyawan] || '-')}</span></div>
      <div class="kv"><span class="k">Departemen</span><span class="v">${ui.esc(u.departemen || '-')}</span></div>
      <div class="kv"><span class="k">Tanggal masuk</span><span class="v">${u.tanggal_masuk ? ui.tgl(u.tanggal_masuk) : '-'}</span></div>
      <div class="kv"><span class="k">Tanggal keluar</span><span class="v">${u.tanggal_keluar ? ui.tgl(u.tanggal_keluar) : '-'}</span></div>
      <div class="kv"><span class="k">Bank / rekening</span><span class="v">${ui.esc(u.bank || '-')} ${ui.esc(u.rekening || '')}</span></div>
      <div class="kv"><span class="k">NPWP</span><span class="v mono">${ui.esc(u.npwp || '-')}</span></div>
      <div class="kv"><span class="k">Kontak</span><span class="v">${ui.esc(u.telepon || '-')} · ${ui.esc(u.email || '-')}</span></div>
      <div class="kv"><span class="k">Alamat</span><span class="v">${ui.esc(u.alamat || '-')}</span></div>
      <div class="kv"><span class="k">Akun aplikasi</span><span class="v">${Number(u.punya_akun)
    ? `${ui.badge('punya akun', 'sky')} <span class="mono">${ui.esc(u.username)}</span> · ${ui.esc(auth.ROLE_LABEL[u.role] || u.role)}`
    : ui.badge('tanpa akun login', 'slate')}</span></div>
      <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">Uraian pekerjaan</h4>
      <p class="small">${ui.esc(u.deskripsi_kerja || 'Belum diisi.')}</p>
      ${u.catatan_karyawan ? `<p class="small muted">Catatan: ${ui.esc(u.catatan_karyawan)}</p>` : ''}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Absensi Terakhir</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Masuk' }, { label: 'Keluar' }, { label: 'Status' }],
    absen.map(a => ({ cells: [{ html: ui.tgl(a.tanggal) }, { html: a.masuk || '-' }, { html: a.keluar || '-' }, { html: ui.badge(a.status, a.status === 'hadir' ? 'green' : 'amber') }] })),
    { empty: 'Belum ada absensi.' })}
      <h4 class="small muted" style="text-transform:uppercase;margin:16px 12px 8px">Slip gaji</h4>
      ${ui.tabel([{ label: 'Periode' }, { label: 'Total', cls: 'num' }, { label: 'Status' }, { label: 'Dibayar' }],
    slip.map(p => ({
      cells: [{ html: ui.periodeLabel(p.periode) }, { html: ui.rp(p.total), cls: 'num' },
      { html: ui.badge(p.status, p.status === 'dibayar' ? 'green' : 'amber') }, { html: p.paid_at ? ui.tgl(p.paid_at) : '-' }]
    })), { empty: 'Belum ada slip gaji.' })}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Detail Karyawan', subtitle: u.nama, body }));
});

r.get('/karyawan/:id(\\d+)/edit', auth.guard('sdm'), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return auth.go(res, '/admin/karyawan', '', 'Karyawan tidak ditemukan.');
  res.send(formKaryawan(res, u));
});

r.post('/karyawan', auth.guard('sdm'), (req, res) => {
  const b = req.body;
  const d = dataKaryawan(b);
  if (!d.nama) return res.send(formKaryawan(res, b, 'Nama karyawan wajib diisi.'));
  // Karyawan tanpa akun login tetap mendapat username internal unik (tidak bisa dipakai login).
  const username = d.username || `karyawan${Date.now().toString().slice(-6)}`;
  if (d.punya_akun) {
    if (!d.username) return res.send(formKaryawan(res, b, 'Username wajib bila karyawan punya akses aplikasi.'));
    if (String(b.password || '').length < 6) return res.send(formKaryawan(res, b, 'Password minimal 6 karakter.'));
  }
  /* Tolak data ganda karyawan: username, email, No HP, NIK. */
  const dupKar = require('../lib/duplikat').periksa('users',
    { username: d.punya_akun ? d.username : '', email: d.email, telepon: d.telepon, nik: d.nik });
  if (dupKar) return res.send(formKaryawan(res, b, dupKar.pesan, dupKar.href));
  const info = db.prepare(`INSERT INTO users (nama, username, pass_hash, role, email, telepon, jabatan, gaji_pokok, aktif,
      punya_akun, nik, jenis_kelamin, tempat_lahir, tanggal_lahir, alamat, pendidikan, departemen, status_karyawan,
      tanggal_masuk, tanggal_keluar, tunjangan_jabatan, tunjangan_transport, tunjangan_lain, potongan_bpjs, potongan_lain,
      bank, rekening, npwp, deskripsi_kerja, catatan_karyawan, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    d.nama, username, hashPassword(d.punya_akun ? b.password : require('crypto').randomBytes(18).toString('hex')),
    d.role, d.email, d.telepon, d.jabatan, d.gaji_pokok, d.punya_akun ? d.aktif : 1,
    d.punya_akun, d.nik, d.jenis_kelamin, d.tempat_lahir, d.tanggal_lahir, d.alamat, d.pendidikan, d.departemen,
    d.status_karyawan, d.tanggal_masuk, d.tanggal_keluar, d.tunjangan_jabatan, d.tunjangan_transport, d.tunjangan_lain,
    d.potongan_bpjs, d.potongan_lain, d.bank, d.rekening, d.npwp, d.deskripsi_kerja, d.catatan_karyawan, nowISO());
  auth.audit(req, 'tambah karyawan', 'users', info.lastInsertRowid, `${d.nama} (${d.jabatan})`);
  auth.go(res, '/admin/karyawan', `Karyawan ${d.nama} ditambahkan.`);
});

r.post('/karyawan/:id(\\d+)', auth.guard('sdm'), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return auth.go(res, '/admin/karyawan', '', 'Karyawan tidak ditemukan.');
  const b = req.body;
  const d = dataKaryawan(b);
  if (!d.nama) return res.send(formKaryawan(res, { ...u, ...b, id: u.id }, 'Nama karyawan wajib diisi.'));
  const username = d.username || u.username;
  // Tolak data ganda: username, email, No HP, NIK milik karyawan/pengguna lain.
  const dupKarEdit = require('../lib/duplikat').periksa('users',
    { username: d.punya_akun ? username : '', email: d.email, telepon: d.telepon, nik: d.nik }, { id: u.id });
  if (dupKarEdit) return res.send(formKaryawan(res, { ...u, ...b, id: u.id }, dupKarEdit.pesan, dupKarEdit.href));
  const pass = String(b.password || '');
  if (pass && pass.length < 6) return res.send(formKaryawan(res, { ...u, ...b, id: u.id }, 'Password minimal 6 karakter.'));
  db.prepare(`UPDATE users SET nama=?, username=?, role=?, email=?, telepon=?, jabatan=?, gaji_pokok=?, aktif=?,
      punya_akun=?, nik=?, jenis_kelamin=?, tempat_lahir=?, tanggal_lahir=?, alamat=?, pendidikan=?, departemen=?,
      status_karyawan=?, tanggal_masuk=?, tanggal_keluar=?, tunjangan_jabatan=?, tunjangan_transport=?, tunjangan_lain=?,
      potongan_bpjs=?, potongan_lain=?, bank=?, rekening=?, npwp=?, deskripsi_kerja=?, catatan_karyawan=? WHERE id=?`).run(
    d.nama, username, d.role, d.email, d.telepon, d.jabatan, d.gaji_pokok, d.punya_akun ? d.aktif : 1,
    d.punya_akun, d.nik, d.jenis_kelamin, d.tempat_lahir, d.tanggal_lahir, d.alamat, d.pendidikan, d.departemen,
    d.status_karyawan, d.tanggal_masuk, d.tanggal_keluar, d.tunjangan_jabatan, d.tunjangan_transport, d.tunjangan_lain,
    d.potongan_bpjs, d.potongan_lain, d.bank, d.rekening, d.npwp, d.deskripsi_kerja, d.catatan_karyawan, u.id);
  if (pass) db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(pass), u.id);
  auth.audit(req, 'ubah karyawan', 'users', u.id, `${u.nama} → ${d.nama}`);
  auth.go(res, `/admin/karyawan/${u.id}`, 'Data karyawan diperbarui.');
});

r.post('/karyawan/:id(\\d+)/hapus', auth.guard('sdm'), (req, res) => {
  if (String(req.params.id) === String(req.user.id)) return auth.go(res, '/admin/karyawan', '', 'Tidak bisa menghapus akun sendiri.');
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return auth.go(res, '/admin/karyawan', '', 'Karyawan tidak ditemukan.');
  db.prepare('DELETE FROM absensi WHERE user_id=?').run(u.id);
  db.prepare('DELETE FROM penggajian WHERE user_id=?').run(u.id);
  db.prepare('UPDATE dispatch SET teknisi_id=NULL WHERE teknisi_id=?').run(u.id);
  db.prepare('UPDATE tiket SET assigned_to=NULL WHERE assigned_to=?').run(u.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  db.prepare('DELETE FROM users WHERE id=?').run(u.id);
  auth.audit(req, 'hapus karyawan', 'users', u.id, u.nama);
  auth.go(res, '/admin/karyawan', `Karyawan ${u.nama} dihapus.`);
});

/* --------------------------------------------------------------- absensi */

r.get('/absensi', auth.guard('sdm'), (req, res) => {
  const bulan = req.query.bulan || ui.periodeSekarang();
  const users = db.prepare("SELECT id, nama, jabatan FROM users WHERE aktif=1 AND role <> 'pelanggan' ORDER BY nama").all();
  const rows = db.prepare(`SELECT a.*, u.nama FROM absensi a JOIN users u ON u.id=a.user_id
    WHERE substr(a.tanggal,1,7)=? ORDER BY a.tanggal DESC, u.nama`).all(bulan);
  const rekap = users.map(u => {
    const list = rows.filter(x => x.user_id === u.id);
    return { ...u, hadir: list.filter(x => x.status === 'hadir').length, izin: list.filter(x => x.status === 'izin').length,
      sakit: list.filter(x => x.status === 'sakit').length, alpha: list.filter(x => x.status === 'alpha').length, total: list.length };
  });
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <input class="input" type="month" name="bulan" value="${ui.esc(bulan)}" data-autosubmit>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/penggajian?periode=${bulan}">${ui.icon('briefcase', 15)} Penggajian</a>
      <span class="spacer"></span><span class="small muted">${rows.length} catatan absensi</span>
    </form>`)}
  <div class="grid-3">
    <section class="card"><header class="card-head"><div><h2>Catat Absensi</h2></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/absensi">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Pengguna', ui.select('user_id', users.map(u => [u.id, u.nama]), '', { required: true, placeholder: 'Pilih pengguna' }))}
          ${ui.fld('Tanggal', ui.input('tanggal', ui.today(), { type: 'date', required: true }))}
          ${ui.fld('Status', ui.select('status', [['hadir', 'Hadir'], ['izin', 'Izin'], ['sakit', 'Sakit'], ['cuti', 'Cuti'], ['alpha', 'Alpha']], 'hadir'))}
          ${ui.fld('Jam masuk', ui.input('masuk', '08:00', { type: 'time' }))}
          ${ui.fld('Jam keluar', ui.input('keluar', '17:00', { type: 'time' }))}
          ${ui.fld('Catatan', ui.input('catatan', ''))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:14px">Simpan absensi</button>
      </form></div></section>
    <section class="card span-2"><header class="card-head"><div><h2>Rekap ${ui.periodeLabel(bulan)}</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Nama' }, { label: 'Hadir', cls: 'num' }, { label: 'Izin', cls: 'num' }, { label: 'Sakit', cls: 'num' }, { label: 'Alpha', cls: 'num' }, { label: 'Total', cls: 'num' }],
        rekap.map(u => ({ cells: [{ html: `${ui.esc(u.nama)}<span class="sub">${ui.esc(u.jabatan || '')}</span>` },
          { html: ui.num(u.hadir), cls: 'num' }, { html: ui.num(u.izin), cls: 'num' }, { html: ui.num(u.sakit), cls: 'num' },
          { html: ui.num(u.alpha), cls: 'num' }, { html: ui.num(u.total), cls: 'num' }] })), { empty: 'Belum ada pengguna.' })}
    </div></section>
  </div>
  <section class="card"><header class="card-head"><div><h2>Riwayat Absensi</h2></div></header><div class="card-body flush">
    ${ui.tabel([{ label: 'Tanggal' }, { label: 'Nama' }, { label: 'Masuk' }, { label: 'Keluar' }, { label: 'Status' }, { label: 'Catatan' }],
      rows.map(a => ({ cells: [{ html: ui.tgl(a.tanggal) }, { html: ui.esc(a.nama) }, { html: a.masuk || '-' }, { html: a.keluar || '-' },
        { html: ui.badge(a.status, a.status === 'hadir' ? 'green' : a.status === 'alpha' ? 'red' : 'amber') }, { html: ui.esc(a.catatan || '-') }] })), { empty: 'Belum ada absensi pada periode ini.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Absensi', subtitle: `Absensi ${ui.periodeLabel(bulan)}`, body }));
});

r.post('/absensi', auth.guard('sdm'), (req, res) => {
  const b = req.body;
  if (!b.user_id || !b.tanggal) return auth.go(res, '/admin/absensi', '', 'Pengguna dan tanggal wajib diisi.');
  db.prepare(`INSERT INTO absensi (user_id, tanggal, masuk, keluar, status, catatan) VALUES (?,?,?,?,?,?)
    ON CONFLICT(user_id, tanggal) DO UPDATE SET masuk=excluded.masuk, keluar=excluded.keluar, status=excluded.status, catatan=excluded.catatan`)
    .run(b.user_id, b.tanggal, b.masuk || '', b.keluar || '', b.status || 'hadir', b.catatan || '');
  auth.go(res, `/admin/absensi?bulan=${String(b.tanggal).slice(0, 7)}`, 'Absensi disimpan.');
});

/* ------------------------------------------------------------- penggajian */

r.get('/penggajian', auth.guard('sdm'), (req, res) => {
  const periode = req.query.periode || ui.periodeSekarang();
  const users = db.prepare("SELECT id, nama, jabatan, gaji_pokok, tunjangan_jabatan, tunjangan_transport, tunjangan_lain, potongan_bpjs, potongan_lain FROM users WHERE aktif=1 AND role <> 'pelanggan' ORDER BY nama").all();
  const rows = db.prepare(`SELECT p.*, u.nama, u.jabatan FROM penggajian p JOIN users u ON u.id=p.user_id WHERE p.periode=? ORDER BY u.nama`).all(periode);
  const hadir = (uid) => db.prepare("SELECT COUNT(*) AS c FROM absensi WHERE user_id=? AND substr(tanggal,1,7)=? AND status='hadir'").get(uid, periode).c;
  const total = rows.reduce((s, x) => s + x.total, 0);
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <input class="input" type="month" name="periode" value="${ui.esc(periode)}" data-autosubmit>
      <span class="spacer"></span>
      <button class="btn btn-primary" type="submit" form="form-generate-gaji" data-confirm="Generate slip gaji ${ui.periodeLabel(periode)} untuk semua pengguna aktif?">${ui.icon('flash', 15)} Generate slip ${ui.periodeLabel(periode)}</button>
    </form>`)}
  <form method="post" action="${res.locals.base}/admin/penggajian/generate" id="form-generate-gaji" class="hidden-form">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="periode" value="${ui.esc(periode)}">
  </form>
  <div class="grid-3" style="margin-bottom:20px">
    ${ui.statCard('Total gaji', ui.rp(total), { icon: 'briefcase', color: '#8b5cf6', foot: ui.periodeLabel(periode) })}
    ${ui.statCard('Sudah dibayar', ui.rp(rows.filter(x => x.status === 'dibayar').reduce((s, x) => s + x.total, 0)), { icon: 'check', color: '#22c55e' })}
    ${ui.statCard('Slip dibuat', ui.num(rows.length), { icon: 'file', color: '#0ea5e9', foot: `dari ${users.length} pengguna aktif` })}
  </div>
  <section class="card"><div class="card-body flush">
    ${ui.tabel([{ label: 'Nama' }, { label: 'Hadir', cls: 'num' }, { label: 'Gaji pokok', cls: 'num' }, { label: 'Tunjangan', cls: 'num' }, { label: 'Potongan', cls: 'num' }, { label: 'Total', cls: 'num' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
      rows.map(p => ({ cells: [
        { html: `${ui.esc(p.nama)}<span class="sub">${ui.esc(p.jabatan || '')}</span>` },
        { html: ui.num(hadir(p.user_id)) + ' hari', cls: 'num' },
        { html: ui.rp(p.gaji_pokok), cls: 'num' }, { html: ui.rp(p.tunjangan), cls: 'num' }, { html: ui.rp(p.potongan), cls: 'num' },
        { html: `<strong>${ui.rp(p.total)}</strong>`, cls: 'num' },
        { html: ui.badge(p.status, p.status === 'dibayar' ? 'green' : 'amber') },
        { html: p.status !== 'dibayar' ? `<form method="post" action="${res.locals.base}/admin/penggajian/${p.id}/bayar" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-xs btn-primary" data-confirm="Tandai gaji ${ui.esc(p.nama)} dibayar? Kas pengeluaran akan dicatat.">Bayar</button></form>`
          : `<span class="small muted">${p.paid_at ? ui.tgl(p.paid_at) : ''}</span>`, cls: 'act-cell' }
      ] })), { empty: 'Belum ada slip gaji. Klik Generate slip.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Penggajian', subtitle: `Slip gaji ${ui.periodeLabel(periode)}`, body }));
});

r.post('/penggajian/generate', auth.guard('sdm'), (req, res) => {
  const periode = /^\d{4}-\d{2}$/.test(String(req.body.periode || '')) ? req.body.periode : ui.periodeSekarang();
  const users = db.prepare("SELECT * FROM users WHERE aktif=1 AND role <> 'pelanggan'").all();
  let dibuat = 0;
  const tx = db.transaction(() => {
    for (const u of users) {
      if (db.prepare('SELECT id FROM penggajian WHERE user_id=? AND periode=?').get(u.id, periode)) continue;
      const t = totalGaji(u);
      const tunjangan = t.tunjangan, potongan = t.potongan;
      const total = t.total;
      db.prepare(`INSERT INTO penggajian (user_id, periode, gaji_pokok, tunjangan, potongan, total, status) VALUES (?,?,?,?,?,?, 'draft')`)
        .run(u.id, periode, u.gaji_pokok, tunjangan, potongan, total);
      dibuat++;
    }
  });
  tx();
  auth.audit(req, 'generate penggajian', 'penggajian', null, `${periode}: ${dibuat} slip`);
  auth.go(res, `/admin/penggajian?periode=${periode}`, `${dibuat} slip gaji dibuat.`);
});

r.post('/penggajian/:id/bayar', auth.guard('sdm'), (req, res) => {
  const p = db.prepare('SELECT p.*, u.nama FROM penggajian p JOIN users u ON u.id=p.user_id WHERE p.id=?').get(req.params.id);
  if (!p) return auth.go(res, '/admin/penggajian', '', 'Slip gaji tidak ditemukan.');
  if (p.status === 'dibayar') return auth.go(res, `/admin/penggajian?periode=${p.periode}`, '', 'Slip sudah dibayar.');
  db.prepare("UPDATE penggajian SET status='dibayar', paid_at=? WHERE id=?").run(nowISO(), p.id);
  db.prepare(`INSERT INTO keuangan (tanggal, jenis, kategori, sumber, keterangan, nominal, ref_tipe, ref_id, user_nama, created_at)
    VALUES (?, 'keluar', 'gaji', 'penggajian', ?, ?, 'penggajian', ?, ?, ?)`).run(ui.today(), `Gaji ${p.nama} ${ui.periodeLabel(p.periode)}`,
    p.total, p.id, req.user.nama, nowISO());
  auth.audit(req, 'bayar gaji', 'penggajian', p.id, `${p.nama} ${ui.rp(p.total)}`);
  auth.go(res, `/admin/penggajian?periode=${p.periode}`, `Gaji ${p.nama} ditandai dibayar.`);
});

/* ------------------------------------------------------- log & perubahan */

r.get('/log', auth.guard('sdm'), (req, res) => {
  const { page, size, offset } = util.pageInfo(req.query, 40);
  const q = String(req.query.q || '').trim();
  const dari = req.query.dari || '';
  const sampai = req.query.sampai || '';
  let where = ' WHERE 1=1'; const params = [];
  if (q) { where += ' AND (user_nama LIKE ? OR aksi LIKE ? OR entitas LIKE ? OR detail LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  if (dari) { where += ' AND created_at >= ?'; params.push(dari); }
  if (sampai) { where += ' AND created_at <= ?'; params.push(sampai + 'T23:59:59'); }
  const total = db.prepare(`SELECT COUNT(*) AS c FROM log_aktivitas${where}`).get(...params).c;
  const rows = db.prepare(`SELECT * FROM log_aktivitas${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, size, offset);
  if (req.query.export === '1') return util.csv(res, 'log-aktivitas.csv', ['Waktu', 'Pengguna', 'Aksi', 'Entitas', 'Detail', 'IP'],
    rows.map(l => [l.created_at, l.user_nama, l.aksi, l.entitas, l.detail, l.ip]));
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari aksi / pengguna…">
      <input class="input" type="date" name="dari" value="${ui.esc(dari)}"><input class="input" type="date" name="sampai" value="${ui.esc(sampai)}">
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span><a class="btn btn-ghost" href="?q=${encodeURIComponent(q)}&export=1">${ui.icon('download', 15)} Export</a>
    </form>`)}
  <section class="card"><header class="card-head"><div><h2>Log Aktivitas</h2><p>${ui.num(total)} catatan</p></div></header><div class="card-body flush">
    ${ui.tabel([{ label: 'Waktu' }, { label: 'Pengguna' }, { label: 'Aksi' }, { label: 'Entitas' }, { label: 'Detail' }, { label: 'IP' }],
      rows.map(l => ({ cells: [{ html: ui.waktu(l.created_at) }, { html: ui.esc(l.user_nama) }, { html: ui.badge(l.aksi, 'sky') },
        { html: ui.esc(l.entitas) }, { html: `<span class="small">${ui.esc(String(l.detail || '').slice(0, 120))}</span>` }, { html: `<span class="mono small">${ui.esc(l.ip || '')}</span>` }] })), { empty: 'Belum ada log.' })}
    ${ui.pager(res, '/admin/log', page, Math.ceil(total / size), { q, dari, sampai })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Log Aktivitas', subtitle: 'Jejak audit pengguna', body }));
});

r.get('/perubahan', auth.guard('sdm'), (req, res) => {
  const rows = db.prepare('SELECT * FROM catatan_perubahan ORDER BY id DESC LIMIT 200').all();
  const body = `
  <div class="alert info">${ui.icon('info', 17)} Catatan perubahan menyimpan nilai sebelum & sesudah untuk data penting (pelanggan, layanan, tagihan).</div>
  <section class="card"><div class="card-body flush">
    ${ui.tabel([{ label: 'Waktu' }, { label: 'Entitas' }, { label: 'ID' }, { label: 'Aksi' }, { label: 'Sebelum' }, { label: 'Sesudah' }, { label: 'Pengguna' }],
      rows.map(c => ({ cells: [{ html: ui.waktu(c.created_at) }, { html: ui.esc(c.entitas) }, { html: `<span class="mono">${ui.esc(c.entitas_id || '')}</span>` },
        { html: ui.badge(c.aksi, 'violet') }, { html: `<span class="mono small">${ui.esc(String(c.sebelum || '').slice(0, 90))}</span>` },
        { html: `<span class="mono small">${ui.esc(String(c.sesudah || '').slice(0, 90))}</span>` }, { html: ui.esc(c.user_nama) }] })), { empty: 'Belum ada catatan perubahan.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Catatan Perubahan', subtitle: 'Riwayat perubahan data', body }));
});

/* ------------------------------------------------------------ notifikasi */

r.get('/notifikasi', auth.guard('dashboard'), (req, res) => {
  const rows = db.prepare('SELECT * FROM notifikasi WHERE user_id IS NULL OR user_id=? ORDER BY id DESC LIMIT 100').all(req.user.id);
  const tokens = db.prepare('SELECT * FROM fcm_token ORDER BY id DESC').all();
  const fcm = require('../integrations/fcm');
  const body = `
  ${ui.toolbar(`<div class="row" style="gap:8px"><span class="small muted">${rows.filter(n => !n.dibaca).length} belum dibaca</span><span class="spacer"></span>
      <form method="post" action="${res.locals.base}/admin/notifikasi/baca" class="inline"><input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-ghost btn-sm">${ui.icon('check', 15)} Tandai semua dibaca</button></form></div>`)}
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Notifikasi Internal</h2></div></header><div class="card-body">
      <div class="list">${rows.length ? rows.map(n => `<div class="list-item">
        <span class="li-ico">${ui.icon(n.jenis === 'pembayaran' ? 'wallet' : n.jenis === 'gangguan' ? 'ticket' : n.jenis === 'tagihan' ? 'receipt' : 'bell', 15)}</span>
        <div class="li-body"><strong>${ui.esc(n.judul)}</strong><small>${ui.esc(n.isi)}</small></div>
        <div class="li-right">${ui.waktu(n.created_at)}${!n.dibaca ? '<br>' + ui.badge('baru', 'sky') : ''}</div>
      </div>`).join('') : ui.emptyState('Tidak ada notifikasi.')}</div>
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Push FCM</h2><p>${tokens.length} perangkat terdaftar</p></div></header><div class="card-body">
      <form method="post" action="${res.locals.base}/admin/notifikasi/push">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Judul', ui.input('judul', '', { required: true }))}
          ${ui.fld('Isi pesan', ui.textarea('isi', '', { rows: 3 }))}
          ${ui.fld('Token perangkat', ui.select('token', tokens.map(t => [t.token, t.token.slice(0, 24) + '…']), '', { placeholder: 'Semua perangkat' }))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:12px">${ui.icon('send', 15)} Kirim push</button>
      </form>
      <form method="post" action="${res.locals.base}/admin/notifikasi/token" style="margin-top:14px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        ${ui.fld('Daftarkan token FCM', ui.input('token_baru', '', { placeholder: 'token perangkat…' }))}
        <button class="btn btn-ghost btn-block btn-sm" style="margin-top:8px">Simpan token</button>
      </form>
      ${!fcm.serviceAccount() ? `<p class="small muted" style="margin-top:12px">Kredensial FCM belum diisi di <a href="${res.locals.base}/admin/integrasi/fcm">Integrasi → FCM</a>.</p>` : ''}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Notifikasi', subtitle: 'Notifikasi internal & push', body }));
});

r.post('/notifikasi/baca', auth.guard('dashboard'), (req, res) => {
  db.prepare('UPDATE notifikasi SET dibaca=1 WHERE user_id IS NULL OR user_id=?').run(req.user.id);
  auth.go(res, '/admin/notifikasi', 'Semua notifikasi ditandai dibaca.');
});

r.post('/notifikasi/push', auth.guard('sdm'), async (req, res) => {
  const fcm = require('../integrations/fcm');
  const token = req.body.token || (db.prepare('SELECT token FROM fcm_token ORDER BY id DESC LIMIT 1').get() || {}).token;
  if (!token) return auth.go(res, '/admin/notifikasi', '', 'Belum ada token perangkat terdaftar.');
  const out = await fcm.send(token, req.body.judul, req.body.isi || '');
  db.prepare('INSERT INTO notifikasi (user_id, judul, isi, jenis, created_at) VALUES (NULL,?,?,?,?)')
    .run(req.body.judul, req.body.isi || '', 'push', nowISO());
  auth.go(res, '/admin/notifikasi', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/notifikasi/token', auth.guard('dashboard'), (req, res) => {
  const token = String(req.body.token_baru || '').trim();
  if (!token) return auth.go(res, '/admin/notifikasi', '', 'Token tidak boleh kosong.');
  db.prepare('INSERT INTO fcm_token (user_id, token, platform, created_at) VALUES (?,?,?,?) ON CONFLICT(token) DO NOTHING')
    .run(req.user.id, token, 'web', nowISO());
  auth.go(res, '/admin/notifikasi', 'Token perangkat disimpan.');
});

module.exports = r;

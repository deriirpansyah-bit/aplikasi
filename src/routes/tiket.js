'use strict';

const express = require('express');
const { db, getSetting, nowISO, nextDoc } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const wa = require('../integrations/wa');
const telegram = require('../integrations/telegram');

const r = express.Router();

const KATEGORI = ['gangguan', 'putus', 'lambat', 'pemasangan', 'pemeliharaan', 'keluhan', 'lain-lain'];
/* Pilihan pada form tiket GANGGUAN: tanpa `pemasangan` (dibuat dari form Pelanggan Baru). */
const KATEGORI_FORM = KATEGORI.filter(k => k !== 'pemasangan');
// `kendala` = tidak bisa dipasang / tertunda; alasannya disimpan di tiket.kendala.
const STATUS = ['baru', 'ditugaskan', 'diproses', 'kendala', 'selesai', 'ditutup', 'batal'];
const SLA = { rendah: 72, normal: 24, tinggi: 8, kritis: 4 };

/**
 * **Penanganan tiket hanya untuk user KARYAWAN.**
 *
 * Akun dengan role `pelanggan` (dibuat otomatis saat menambah pelanggan baru,
 * lihat `lib/akun-portal.js`) adalah akun login pelanggan — bukan petugas.
 * Karena itu semua pemilih teknisi/penangan memakai daftar ini, bukan
 * `SELECT ... FROM users` apa adanya (dulu form Tiket Baru menampilkan
 * semua user termasuk akun pelanggan).
 */
function karyawanAktif() {
  return db.prepare(`SELECT id, nama, jabatan, role FROM users
    WHERE aktif = 1 AND role <> 'pelanggan' ORDER BY nama`).all();
}

/** Label satu karyawan: “Nama · Jabatan/Role” (jabatan diutamakan). */
function labelKaryawan(u) {
  const ket = String(u.jabatan || '').trim() || String(u.role || '').trim();
  return ket ? `${u.nama} · ${ket}` : u.nama;
}

function tiketDetail(id) {
  return db.prepare(`SELECT t.*, p.nama AS pelanggan, p.kode AS kode_pelanggan, p.telepon AS telepon_pelanggan, p.alamat,
      l.kode AS kode_layanan, u.nama AS teknisi
    FROM tiket t LEFT JOIN pelanggan p ON p.id=t.pelanggan_id LEFT JOIN layanan l ON l.id=t.layanan_id
    LEFT JOIN users u ON u.id=t.assigned_to WHERE t.id=?`).get(id);
}

/**
 * Dashboard **Tiket Gangguan** (menu Gangguan & Tiket).
 *
 * Sejak tiket pasang baru punya dashboard sendiri (Pelanggan → Tiket Pasang
 * Baru), daftar ini **tidak lagi menampilkan** tiket `kategori='pemasangan'`
 * supaya kedua dashboard benar-benar terpisah. Bila memang perlu, kategori
 * bisa diminta eksplisit lewat `?kategori=pemasangan`.
 */
r.get('/tiket', auth.guard('tiket'), (req, res) => {
  const { page, size, offset } = util.pageInfo(req.query, 25);
  const status = req.query.status || '';
  const prioritas = req.query.prioritas || '';
  const q = String(req.query.q || '').trim();
  const sumber = ['web', 'admin', 'otomatis'].includes(String(req.query.sumber || '')) ? String(req.query.sumber) : '';
  const kategori = String(req.query.kategori || '').trim();
  let where = ' WHERE 1=1'; const params = [];
  /* Pemisahan dashboard: default hanya gangguan. `kategori=semua` menampilkan
     keduanya, nilai lain (mis. `pemasangan`) memfilter kategori itu saja. */
  if (!kategori) where += " AND COALESCE(t.kategori,'gangguan') <> 'pemasangan'";
  else if (kategori !== 'semua') { where += ' AND t.kategori = ?'; params.push(kategori); }
  if (sumber) { where += ' AND COALESCE(t.sumber, \'admin\') = ?'; params.push(sumber); }
  if (status === 'open') where += " AND t.status IN ('baru','ditugaskan','diproses')";
  else if (status) { where += ' AND t.status=?'; params.push(status); }
  if (prioritas) { where += ' AND t.prioritas=?'; params.push(prioritas); }
  if (q) { where += ' AND (t.nomor LIKE ? OR t.judul LIKE ? OR p.nama LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const total = db.prepare(`SELECT COUNT(*) AS c FROM tiket t LEFT JOIN pelanggan p ON p.id=t.pelanggan_id${where}`).get(...params).c;
  const rows = db.prepare(`SELECT t.*, p.nama AS pelanggan, u.nama AS teknisi, l.kode AS kode_layanan
    FROM tiket t LEFT JOIN pelanggan p ON p.id=t.pelanggan_id LEFT JOIN users u ON u.id=t.assigned_to
    LEFT JOIN layanan l ON l.id=t.layanan_id ${where} ORDER BY CASE t.prioritas WHEN 'kritis' THEN 0 WHEN 'tinggi' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
    (t.status IN ('selesai','ditutup','batal')) ASC, t.id DESC LIMIT ? OFFSET ?`).all(...params, size, offset);
  if (req.query.export === '1') {
    return util.csv(res, 'tiket.csv', ['Nomor', 'Judul', 'Pelanggan', 'Kategori', 'Prioritas', 'Status', 'Teknisi', 'Dibuat', 'Selesai'],
      rows.map(t => [t.nomor, t.judul, t.pelanggan || '', t.kategori, t.prioritas, t.status, t.teknisi || '', t.created_at, t.resolved_at || '']));
  }
  /* Statistik kartu memakai cakupan yang SAMA dengan daftar (gangguan saja),
     supaya angka kartu = isi tabel di bawahnya. */
  const scopeKategori = !kategori
    ? " AND COALESCE(kategori,'gangguan') <> 'pemasangan'"
    : (kategori === 'semua' ? '' : ' AND kategori = ?');
  const scopeParams = (!kategori || kategori === 'semua') ? [] : [kategori];
  const counts = db.prepare(`SELECT status, COUNT(*) AS n FROM tiket WHERE 1=1${scopeKategori} GROUP BY status`).all(...scopeParams);
  const open = db.prepare(`SELECT COUNT(*) AS c FROM tiket WHERE status IN ('baru','ditugaskan','diproses')${scopeKategori}`).get(...scopeParams).c;
  const lewatSla = db.prepare(`SELECT COUNT(*) AS c FROM tiket WHERE status IN ('baru','ditugaskan','diproses')
    AND (julianday('now') - julianday(created_at)) * 24 > sla_jam${scopeKategori}`).get(...scopeParams).c;
  /* Tab pemisah dua dashboard tiket: Gangguan (halaman ini) & Pasang Baru. */
  const tabTiket = `<div class="tabs" id="tab-dashboard-tiket">
    <a class="tab active" href="${res.locals.base}/admin/tiket">Tiket Gangguan</a>
    <a class="tab" href="${res.locals.base}/admin/tiket/pasang-baru">Tiket Pasang Baru</a>
  </div>`;
  const body = `
  ${tabTiket}
  <div class="dash-bar" style="margin-bottom:12px">
    <span class="small muted">Dashboard gangguan — sinkronkan untuk melengkapi waktu penyelesaian tiket.</span>
    <div>${ui.tombolSinkron(res, 'tiket', { kembali: '/admin/tiket', kecil: true })}</div>
  </div>
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nomor tiket / pelanggan…">
      <select class="input" name="kategori"><option value="">Gangguan saja</option>
        <option value="semua"${kategori === 'semua' ? ' selected' : ''}>Semua kategori</option>
        ${KATEGORI.filter(k => k !== 'pemasangan').map(k => `<option value="${k}"${kategori === k ? ' selected' : ''}>${k}</option>`).join('')}
      </select>
      <select class="input" name="status"><option value="">Semua status</option><option value="open"${status === 'open' ? ' selected' : ''}>Terbuka</option>
        ${STATUS.map(s => `<option value="${s}"${status === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
      <select class="input" name="prioritas"><option value="">Semua prioritas</option>${Object.keys(SLA).map(p => `<option value="${p}"${prioritas === p ? ' selected' : ''}>${p}</option>`).join('')}</select>
      <select class="input" name="sumber"><option value="">Semua sumber</option>
        <option value="web"${sumber === 'web' ? ' selected' : ''}>Laporan pelanggan (web)</option>
        <option value="admin"${sumber === 'admin' ? ' selected' : ''}>Dibuat admin</option>
        <option value="otomatis"${sumber === 'otomatis' ? ' selected' : ''}>Otomatis (sistem)</option></select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/tiket/pasang-baru">${ui.icon('tools', 15)} Monitoring Pasang Baru</a>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/tiket/laporan">${ui.icon('chart', 15)} Laporan</a>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/dispatch">${ui.icon('tools', 15)} Dispatch</a>
      <a class="btn btn-primary" href="${res.locals.base}/admin/tiket/baru">${ui.icon('plus', 16)} Tiket</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Tiket gangguan terbuka', ui.num(open), { icon: 'ticket', color: '#ef4444' })}
    ${ui.statCard('Lewat SLA', ui.num(lewatSla), { icon: 'clock', color: '#f59e0b' })}
    ${ui.statCard('Selesai', ui.num((counts.find(c => c.status === 'selesai') || {}).n), { icon: 'check', color: '#22c55e' })}
    ${ui.statCard('Total tiket gangguan', ui.num(total), { icon: 'chart', color: '#0ea5e9' })}
  </div>
  <p class="small muted" style="margin:-8px 0 14px">Tiket <strong>pasang baru</strong> dipisah ke dashboard
    <a href="${res.locals.base}/admin/tiket/pasang-baru">Pelanggan → Tiket Pasang Baru</a>
    (teknisi, progress, kendala, dan penutupan tiket ada di sana).</p>
  <section class="card"><div class="card-body flush">
    ${ui.tabel([{ label: 'Nomor' }, { label: 'Gangguan' }, { label: 'Pelanggan' }, { label: 'Prioritas' }, { label: 'Teknisi' }, { label: 'Status' }, { label: 'Dibuat' }, { label: '', cls: 'act-cell' }],
      rows.map(t => {
        const jam = (Date.now() - new Date(t.created_at).getTime()) / 3600000;
        const lewat = !['selesai', 'ditutup', 'batal'].includes(t.status) && jam > t.sla_jam;
        return { cells: [
          { html: `<a class="mono" href="${res.locals.base}/admin/tiket/${t.id}">${ui.esc(t.nomor)}</a><span class="sub">${ui.esc(t.kategori)}${String(t.sumber) === 'web' ? ' · <span style="color:var(--accent)">web</span>' : ''}${String(t.sumber) === 'otomatis' ? ' · <span style="color:#f59e0b">otomatis</span>' : ''}</span>` },
          { html: `${ui.esc(t.judul)}<span class="sub">${ui.esc(t.kode_layanan || '')}</span>` },
          { html: ui.esc(t.pelanggan || 'Umum') },
          { html: ui.prioritasBadge(t.prioritas) },
          { html: t.teknisi ? ui.esc(t.teknisi) : '<span class="muted">belum</span>' },
          { html: `${ui.statusTiket(t.status)}${lewat ? ' <span class="badge" style="--b-bg:var(--danger-soft);--b-ink:var(--danger)">SLA</span>' : ''}` },
          { html: ui.waktu(t.created_at) },
          {
            html: `<div class="acts">
              <a class="btn btn-xs btn-ghost" href="${res.locals.base}/admin/tiket/${t.id}">Buka</a>
              <button class="btn btn-xs btn-ghost" type="button" data-koneksi-tiket="${t.id}"
                title="Cek koneksi & live traffic pelanggan yang melapor gangguan">${ui.icon('signal', 13)} Cek Koneksi</button>
            </div>`, cls: 'act-cell'
          }
        ] };
      }), { empty: 'Belum ada tiket gangguan.' })}
    ${ui.pager(res, '/admin/tiket', page, Math.ceil(total / size), { q, status, prioritas, sumber, kategori })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, {
    title: sumber === 'web' ? 'Laporan Pelanggan (Web)' : 'Dashboard Tiket Gangguan',
    subtitle: sumber === 'web'
      ? 'Gangguan yang dilaporkan pelanggan lewat halaman /lapor'
      : 'Gangguan & permintaan pelanggan — tiket pasang baru punya dashboard terpisah',
    body: body + modalKoneksiTiket(res),
    script: `<script src="${res.locals.base}/assets/js/sinkron.js?v=${res.locals.assetVersion}"></script>
      <script src="${res.locals.base}/assets/js/tiket-koneksi.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/**
 * “Tambah tiket pasang baru” **diarahkan ke form Pelanggan Baru**.
 *
 * Tiket pasang baru selalu lahir dari data pelanggan + layanan (paket, alamat,
 * ODP, router, biaya awal). Karena itu form tiket generik TIDAK dipakai untuk
 * kategori `pemasangan`: permintaan `/admin/tiket/baru?kategori=pemasangan`
 * dialihkan ke `/admin/pelanggan/baru?dari=pasang-baru`, dan penyimpanan form
 * pelanggan baru otomatis membuat tiket (`lib/tiket-pasang.buatOtomatis`).
 */
r.get('/tiket/baru', auth.guard('tiket'), (req, res) => {
  if (String(req.query.kategori || '') === 'pemasangan') {
    return res.redirect(302, `${res.locals.base}/admin/pelanggan/baru?dari=pasang-baru`);
  }
  const pel = db.prepare(`SELECT p.id, p.kode, p.nama, p.telepon, a.nama AS area_nama,
      (SELECT COUNT(*) FROM layanan l WHERE l.pelanggan_id = p.id) AS jumlah_layanan
    FROM pelanggan p LEFT JOIN area a ON a.id = p.area_id ORDER BY p.nama`).all();
  const lay = db.prepare(`SELECT l.id, l.kode, l.pelanggan_id, l.status, pk.nama AS paket_nama,
      p.nama AS pelanggan
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    LEFT JOIN paket pk ON pk.id = l.paket_id ORDER BY l.kode`).all();
  // Penanganan = user KARYAWAN saja (akun pelanggan tidak boleh muncul).
  const teknisi = karyawanAktif();
  const body = `<form method="post" action="${res.locals.base}/admin/tiket">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <div class="grid-3">
      <section class="card span-2"><header class="card-head"><div><h2>Tiket Baru</h2></div></header><div class="card-body">
        <div class="form-grid">
          ${ui.fld('Judul gangguan', ui.input('judul', req.query.judul, { required: true }), '', 'full')}
          <div class="full">${ui.fld('Pelanggan', ui.cariSelect({
    name: 'pelanggan_id', id: 'f-pelanggan_id', nilai: req.query.pelanggan, label: 'pelanggan',
    kosong: 'Umum / tanpa pelanggan', placeholder: 'Ketik nama / kode / no. HP pelanggan…',
    petunjuk: 'Belum ada data pelanggan.',
    opsi: pel.map(p => ({
      value: p.id,
      text: `${p.kode} — ${p.nama}`,
      nama: `${p.kode} — ${p.nama}`,
      ket: [p.telepon, p.area_nama, `${p.jumlah_layanan} layanan`].filter(Boolean).join(' · ')
    }))
  }), 'Ketik untuk mencari — hasil menyempit otomatis (nama, kode, atau no. HP).')}</div>
          <div class="full">${ui.fld('Layanan', ui.cariSelect({
    name: 'layanan_id', id: 'f-layanan_id', nilai: req.query.layanan, label: 'layanan',
    kosong: '—', placeholder: 'Ketik no. layanan / paket…',
    petunjuk: 'Belum ada data layanan.',
    opsi: lay.map(l => ({
      value: l.id,
      text: `${l.kode} — ${l.paket_nama || 'layanan'}${l.status && l.status !== 'aktif' ? ` (${l.status})` : ''}`,
      nama: `${l.kode} — ${l.paket_nama || 'layanan'}`,
      ket: l.pelanggan || '',
      attrs: `data-pelanggan="${l.pelanggan_id || ''}"`
    }))
  }), 'Ketik untuk mencari no. layanan. Daftar <strong>mengikuti pelanggan</strong> yang dipilih.')}
            <div class="cache-note" id="layanan-info" hidden></div>
          </div>
          ${ui.fld('Kategori', ui.select('kategori', KATEGORI_FORM.map(k => [k, k]),
    KATEGORI_FORM.includes(String(req.query.kategori)) ? String(req.query.kategori) : 'gangguan'),
    `Tiket <strong>pasang baru</strong> tidak dibuat di sini — buat lewat
     <a href="${res.locals.base}/admin/pelanggan/baru?dari=pasang-baru">form Pelanggan Baru</a> agar data pelanggan &amp; layanan ikut tersimpan.`)}
          ${ui.fld('Prioritas', ui.select('prioritas', Object.keys(SLA).map(p => [p, p]), 'normal'))}
          ${ui.fld('Deskripsi', ui.textarea('deskripsi', '', { rows: 4 }), '', 'full')}
        </div>
      </div></section>
      <section class="card"><header class="card-head"><div><h2>Penanganan</h2></div></header><div class="card-body">
        <div class="stack">
          ${ui.fld('Tugaskan ke teknisi', ui.cariSelect({
    name: 'assigned_to', id: 'f-assigned_to', nilai: '', label: 'teknisi',
    kosong: 'Belum ditugaskan', placeholder: 'Ketik nama teknisi / karyawan…',
    petunjuk: 'Belum ada user karyawan aktif — tambahkan di menu Data Karyawan.',
    opsi: teknisi.map(t => ({
      value: t.id, text: labelKaryawan(t), nama: t.nama,
      ket: String(t.jabatan || '').trim() || String(t.role || '').trim()
    }))
  }), 'Hanya <strong>user karyawan</strong> yang ditampilkan (akun pelanggan tidak termasuk).')}
          ${ui.fld('SLA (jam)', ui.input('sla_jam', '24', { type: 'number', min: 1 }))}
          <p class="small muted">SLA otomatis mengikuti prioritas bila dikosongkan.</p>
        </div>
      </div></section>
    </div>
    <div class="form-actions"><button class="btn btn-primary">${ui.icon('plus', 16)} Buat tiket</button>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/tiket">Batal</a></div>
  </form>`;
  res.send(ui.layoutAdmin(res, {
    title: 'Tiket Baru',
    body,
    script: `<script src="${res.locals.base}/assets/js/cari-user.js?v=${res.locals.assetVersion}"></script>
      <script src="${res.locals.base}/assets/js/tiket-baru.js?v=${res.locals.assetVersion}"></script>`
  }));
});

r.post('/tiket', auth.guard('tiket'), async (req, res) => {
  const b = req.body;
  if (!String(b.judul || '').trim()) return auth.go(res, '/admin/tiket/baru', '', 'Judul tiket wajib diisi.');
  /* Penanganan hanya boleh diisi user KARYAWAN. Id akun pelanggan (role
     `pelanggan`) diabaikan supaya tiket tidak tertugaskan ke akun pelanggan. */
  let penanganan = util.toInt(b.assigned_to) || null;
  let catatanPenanganan = '';
  if (penanganan) {
    const petugas = karyawanAktif().find(u => Number(u.id) === penanganan);
    if (!petugas) {
      penanganan = null;
      catatanPenanganan = ' Penanganan diabaikan: user yang dipilih bukan karyawan (akun pelanggan).';
    }
  }
  const nomor = nextDoc('TKT', 'tiket', 'nomor');
  const sla = util.toInt(b.sla_jam) || SLA[b.prioritas] || 24;
  const info = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi, prioritas, status,
    assigned_to, sla_jam, created_by, password, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    nomor, b.pelanggan_id || null, b.layanan_id || null, b.kategori || 'gangguan', 'admin', b.judul, b.deskripsi || '',
    b.prioritas || 'normal', penanganan ? 'ditugaskan' : 'baru', penanganan, sla,
    req.user ? req.user.nama : '', require('../lib/tiket-pasang').passwordTiket(), nowISO(), nowISO());
  auth.audit(req, 'buat tiket', 'tiket', info.lastInsertRowid, `${nomor} — ${b.judul}`);
  const notif = getSetting('notif.gangguan', '1') === '1';
  if (notif) {
    db.prepare(`INSERT INTO notifikasi (user_id, judul, isi, jenis, link, created_at) VALUES (NULL, ?, ?, 'gangguan', ?, ?)`)
      .run(`Tiket baru ${nomor}`, b.judul, `/admin/tiket/${info.lastInsertRowid}`, nowISO());
    if (getSetting('telegram.aktif') === '1') telegram.send(`<b>Tiket ${nomor}</b>\n${ui.esc(b.judul)}\nPrioritas ${b.prioritas || 'normal'} · SLA ${sla} jam`).catch(() => {});
  }

  /* Kirim pesan otomatis sesuai pengaturan WhatsApp Gateway:
     gangguan → teknisi + pelanggan + grup, pemasangan → teknisi + grup. */
  let pesanWa = '';
  try {
    const out = await require('../lib/notif').eventTiketBaru(info.lastInsertRowid);
    if (out && out.message) pesanWa = ' WA: ' + out.message;
  } catch (err) {
    pesanWa = ' WA gagal: ' + err.message;
  }
  auth.go(res, `/admin/tiket/${info.lastInsertRowid}`, `Tiket ${nomor} dibuat.${pesanWa}${catatanPenanganan}`);
});

r.get('/tiket/:id(\\d+)', auth.guard('tiket'), (req, res) => {
  const t = tiketDetail(req.params.id);
  if (!t) return auth.go(res, '/admin/tiket', '', 'Tiket tidak ditemukan.');
  const komentar = db.prepare('SELECT * FROM tiket_komentar WHERE tiket_id=? ORDER BY id').all(t.id);
  const dispatch = db.prepare(`SELECT d.*, u.nama AS teknisi FROM dispatch d LEFT JOIN users u ON u.id=d.teknisi_id WHERE d.tiket_id=? ORDER BY d.id DESC`).all(t.id);
  const teknisi = karyawanAktif();
  const jam = (Date.now() - new Date(t.created_at).getTime()) / 3600000;
  const body = `
  <div class="row between" style="margin-bottom:16px">
    <div><h2 style="font-size:19px">${ui.esc(t.nomor)} · ${ui.esc(t.judul)}</h2>
      <p class="muted small">${ui.esc(t.pelanggan || 'Umum')} · ${ui.esc(t.kategori)} · dibuat ${ui.waktu(t.created_at)}
        ${t.created_by ? ` · pembuat: <strong>${ui.esc(t.created_by)}</strong>` : ''}
        ${String(t.sumber) === 'otomatis' ? ' ' + ui.badge('Otomatis (sistem)', 'amber') : ''}</p></div>
    <div class="row">${ui.prioritasBadge(t.prioritas)}${ui.statusTiket(t.status)}
      <form method="post" action="${res.locals.base}/admin/tiket/${t.id}/hapus" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-sm btn-danger" data-confirm="Hapus tiket ini?">${ui.icon('trash', 14)} Hapus</button></form>
    </div>
  </div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Percakapan & Catatan</h2></div></header><div class="card-body">
      <div class="timeline">
        <div class="tl-item"><strong>${ui.esc(t.created_by || 'Sistem')}</strong> membuat tiket${String(t.sumber) === 'otomatis' ? ' <span class="badge" style="--b-bg:#fef3c7;--b-ink:#92400e">otomatis</span>' : ''}<small>${ui.waktu(t.created_at)}</small></div>
        ${komentar.map(k => `<div class="tl-item"><strong>${ui.esc(k.user_nama || '-')}</strong><div class="newline">${ui.esc(k.isi)}</div><small>${ui.waktu(k.created_at)}</small></div>`).join('')}
        ${t.resolved_at ? `<div class="tl-item"><strong>Selesai</strong><small>${ui.waktu(t.resolved_at)}</small></div>` : ''}
      </div>
      <form method="post" action="${res.locals.base}/admin/tiket/${t.id}/komentar" style="margin-top:14px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        ${ui.fld('Tambah catatan / update', ui.textarea('isi', '', { rows: 3, placeholder: 'Hasil pengecekan, koordinasi, dsb.' }))}
        <div class="form-actions" style="margin-top:10px"><button class="btn btn-primary btn-sm">${ui.icon('send', 15)} Kirim catatan</button></div>
      </form>
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Penanganan</h2></div></header><div class="card-body">
      <div class="kv"><span class="k">Pelanggan</span><span class="v">${t.pelanggan ? `<a href="${res.locals.base}/admin/pelanggan/${t.pelanggan_id}">${ui.esc(t.pelanggan)}</a>` : 'Umum'}</span></div>
      <div class="kv"><span class="k">Telepon</span><span class="v">${ui.esc(t.telepon_pelanggan || '-')}</span></div>
      <div class="kv"><span class="k">Layanan</span><span class="v mono">${ui.esc(t.kode_layanan || '-')}</span></div>
      <div class="kv"><span class="k">Alamat</span><span class="v">${ui.esc(t.alamat || '-')}</span></div>
      <div class="kv"><span class="k">SLA</span><span class="v">${t.sla_jam} jam · umur ${ui.num(jam, 1)} jam</span></div>
      <div class="kv"><span class="k">Teknisi</span><span class="v">${ui.esc(t.teknisi || '-')}</span></div>
      <div class="kv"><span class="k">Password tiket</span><span class="v mono">${ui.esc(t.password || '-')}</span></div>
      ${t.deskripsi ? `<p class="small" style="margin-top:10px">${ui.esc(t.deskripsi)}</p>` : ''}
      <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
      <form method="post" action="${res.locals.base}/admin/tiket/${t.id}/status">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="stack">
          ${ui.fld('Ubah status', ui.select('status', STATUS.map(s => [s, s]), t.status))}
          ${ui.fld('Teknisi', ui.select('assigned_to', teknisi.map(x => [x.id, x.nama]), t.assigned_to, { placeholder: 'Belum ditugaskan' }))}
        </div>
        <button class="btn btn-primary btn-block" style="margin-top:10px">${ui.icon('check', 15)} Simpan</button>
      </form>
      ${t.telepon_pelanggan ? `<form method="post" action="${res.locals.base}/admin/tiket/${t.id}/wa" style="margin-top:8px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-teal btn-block btn-sm">${ui.icon('chat', 15)} Kirim update via WhatsApp</button></form>` : ''}
    </div></section>
  </div>
  <section class="card"><header class="card-head"><div><h2>Dispatch Teknisi</h2></div>
    <form method="post" action="${res.locals.base}/admin/dispatch" class="row" style="gap:6px">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="tiket_id" value="${t.id}">
      <select class="input" name="teknisi_id" required>${teknisi.map(x => `<option value="${x.id}">${ui.esc(x.nama)}</option>`).join('')}</select>
      <input class="input" type="datetime-local" name="jadwal" required value="${ui.today()}T09:00">
      <button class="btn btn-primary btn-sm">${ui.icon('send', 15)} Jadwalkan</button>
    </form></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Jadwal' }, { label: 'Teknisi' }, { label: 'Status' }, { label: 'Catatan' }, { label: '', cls: 'act-cell' }],
        dispatch.map(d => ({ cells: [
          { html: ui.waktu(d.jadwal) }, { html: ui.esc(d.teknisi || '-') },
          { html: ui.badge(d.status, d.status === 'selesai' ? 'green' : d.status === 'jalan' ? 'sky' : 'slate') },
          { html: ui.esc(d.catatan || '-') },
          { html: d.status !== 'selesai' ? `<form method="post" action="${res.locals.base}/admin/dispatch/${d.id}/status" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><input type="hidden" name="status" value="selesai">
            <button class="btn btn-xs btn-ghost">Tandai selesai</button></form>` : '<span class="small muted">selesai</span>', cls: 'act-cell' }
        ] })), { empty: 'Belum ada dispatch.' })}
    </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Detail Tiket', subtitle: t.nomor, body }));
});

r.post('/tiket/:id(\\d+)/komentar', auth.guard('tiket'), (req, res) => {
  if (!String(req.body.isi || '').trim()) return auth.go(res, `/admin/tiket/${req.params.id}`, '', 'Catatan tidak boleh kosong.');
  db.prepare('INSERT INTO tiket_komentar (tiket_id, user_nama, isi, created_at) VALUES (?,?,?,?)')
    .run(req.params.id, req.user.nama, req.body.isi, nowISO());
  db.prepare('UPDATE tiket SET updated_at=? WHERE id=?').run(nowISO(), req.params.id);
  auth.go(res, `/admin/tiket/${req.params.id}`, 'Catatan ditambahkan.');
});

r.post('/tiket/:id(\\d+)/status', auth.guard('tiket'), async (req, res) => {
  const status = STATUS.includes(req.body.status) ? req.body.status : 'baru';
  const t = db.prepare('SELECT * FROM tiket WHERE id=?').get(req.params.id);
  if (!t) return auth.go(res, '/admin/tiket', '', 'Tiket tidak ditemukan.');
  db.prepare('UPDATE tiket SET status=?, assigned_to=?, updated_at=?, resolved_at=? WHERE id=?').run(
    status, req.body.assigned_to || null, nowISO(), ['selesai', 'ditutup'].includes(status) ? nowISO() : t.resolved_at, t.id);
  auth.audit(req, 'ubah status tiket', 'tiket', t.id, `${t.status} → ${status}`);
  let pesanWa = '';
  try {
    const out = await require('../lib/notif').eventTiketStatus(t.id, status, { oleh: req.user.nama });
    if (out && out.message && !out.dilewati) pesanWa = ' WA: ' + out.message;
  } catch (err) { pesanWa = ' WA gagal: ' + err.message; }
  auth.go(res, `/admin/tiket/${t.id}`, `Status tiket menjadi ${status}.${pesanWa}`);
});

r.post('/tiket/:id(\\d+)/wa', auth.guard('tiket'), async (req, res) => {
  const t = tiketDetail(req.params.id);
  if (!t) return auth.go(res, '/admin/tiket', '', 'Tiket tidak ditemukan.');
  if (!wa.isConfigured()) return auth.go(res, `/admin/tiket/${t.id}`, '', 'Gateway WhatsApp belum dikonfigurasi.');
  /* Template mengikuti pengaturan “Update Pengerjaan Gangguan (Pelanggan)”
     (#11) — bukan lagi kode lama `gangguan` yang sudah tidak ada. */
  const notifLib = require('../lib/notif');
  const kodeTpl = notifLib.tplUntuk('tiket_update_pelanggan', 'tiket_update_pelanggan');
  const tpl = db.prepare('SELECT isi FROM wa_template WHERE kode = ?').get(kodeTpl)
    || db.prepare("SELECT isi FROM wa_template WHERE kode='gangguan'").get();
  const pesan = tpl && tpl.isi
    ? notifLib.render(tpl.isi, notifLib.variabel({
      ...notifLib.konteksPelanggan(t.pelanggan_id, t.layanan_id), tiket: t,
      extra: { action: `Kirim ulang info tiket oleh ${req.user.nama}`, status: t.status, updatedby: req.user.nama }
    }))
    : `Halo ${t.pelanggan || 'Pelanggan'}, tiket ${t.nomor} sedang ditangani (SLA ${t.sla_jam} jam).`;
  const out = await wa.send(t.telepon_pelanggan, pesan, {
    tujuan: 'gangguan', kejadian: 'tiket_update_pelanggan', areaId: wa.areaPelanggan(t.pelanggan_id, t.layanan_id)
  });
  auth.audit(req, 'kirim WA tiket', 'tiket', t.id, out.message);
  auth.go(res, `/admin/tiket/${t.id}`, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/tiket/:id(\\d+)/hapus', auth.guard('tiket'), (req, res) => {
  db.prepare('DELETE FROM tiket_komentar WHERE tiket_id=?').run(req.params.id);
  db.prepare('DELETE FROM dispatch WHERE tiket_id=?').run(req.params.id);
  db.prepare('DELETE FROM tiket WHERE id=?').run(req.params.id);
  auth.audit(req, 'hapus tiket', 'tiket', req.params.id, '');
  auth.go(res, '/admin/tiket', 'Tiket dihapus.');
});

/* ------------------------------------------------------------- dispatch */

r.get('/dispatch', auth.guard('tiket'), (req, res) => {
  const status = req.query.status || '';
  const rows = db.prepare(`SELECT d.*, t.nomor AS nomor_tiket, t.judul, t.prioritas, t.status AS status_tiket,
      p.nama AS pelanggan, p.alamat, u.nama AS teknisi
    FROM dispatch d JOIN tiket t ON t.id=d.tiket_id LEFT JOIN pelanggan p ON p.id=t.pelanggan_id
    LEFT JOIN users u ON u.id=d.teknisi_id ${status ? 'WHERE d.status=?' : ''} ORDER BY d.jadwal DESC LIMIT 200`).all(...(status ? [status] : []));
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <select class="input" name="status"><option value="">Semua status</option>
        ${['dijadwalkan', 'jalan', 'selesai', 'batal'].map(s => `<option value="${s}"${status === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button><span class="spacer"></span>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/tiket?status=open">Tiket terbuka</a>
    </form>`)}
  <div class="grid-3" style="margin-bottom:20px">
    ${ui.statCard('Dijadwalkan', ui.num(db.prepare("SELECT COUNT(*) AS c FROM dispatch WHERE status='dijadwalkan'").get().c), { icon: 'calendar', color: '#0ea5e9' })}
    ${ui.statCard('Sedang jalan', ui.num(db.prepare("SELECT COUNT(*) AS c FROM dispatch WHERE status='jalan'").get().c), { icon: 'tools', color: '#f59e0b' })}
    ${ui.statCard('Selesai', ui.num(db.prepare("SELECT COUNT(*) AS c FROM dispatch WHERE status='selesai'").get().c), { icon: 'check', color: '#22c55e' })}
  </div>
  <section class="card"><div class="card-body flush">
    ${ui.tabel([{ label: 'Jadwal' }, { label: 'Tiket' }, { label: 'Pelanggan' }, { label: 'Teknisi' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
      rows.map(d => ({ cells: [
        { html: ui.waktu(d.jadwal) },
        { html: `<a href="${res.locals.base}/admin/tiket/${d.tiket_id}">${ui.esc(d.nomor_tiket)}</a><span class="sub">${ui.esc(d.judul)}</span>` },
        { html: `${ui.esc(d.pelanggan || 'Umum')}<span class="sub">${ui.esc(d.alamat || '')}</span>` },
        { html: ui.esc(d.teknisi || '-') },
        { html: ui.badge(d.status, d.status === 'selesai' ? 'green' : d.status === 'jalan' ? 'sky' : 'slate') },
        { html: `<form method="post" action="${res.locals.base}/admin/dispatch/${d.id}/status" class="row" style="gap:4px;justify-content:flex-end">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <select class="input" name="status" style="min-height:28px;padding:2px 6px;width:auto">
            ${['dijadwalkan', 'jalan', 'selesai', 'batal'].map(s => `<option value="${s}"${d.status === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
          <button class="act">${ui.icon('check', 15)}</button></form>`, cls: 'act-cell' }
      ] })), { empty: 'Belum ada penugasan teknisi.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Dispatch Teknisi', subtitle: 'Penugasan & jadwal kunjungan', body }));
});

r.post('/dispatch', auth.guard('tiket'), (req, res) => {
  const { tiket_id, teknisi_id, jadwal, catatan } = req.body;
  const t = db.prepare('SELECT * FROM tiket WHERE id=?').get(tiket_id);
  if (!t) return auth.go(res, '/admin/dispatch', '', 'Tiket tidak ditemukan.');
  db.prepare('INSERT INTO dispatch (tiket_id, teknisi_id, jadwal, status, catatan, created_at) VALUES (?,?,?,?,?,?)')
    .run(t.id, teknisi_id || null, String(jadwal || '').replace('T', ' '), 'dijadwalkan', catatan || '', nowISO());
  db.prepare("UPDATE tiket SET status='ditugaskan', assigned_to=COALESCE(?, assigned_to), updated_at=? WHERE id=?").run(teknisi_id || null, nowISO(), t.id);
  auth.audit(req, 'dispatch tiket', 'tiket', t.id, `Teknisi ${teknisi_id}`);
  auth.go(res, `/admin/tiket/${t.id}`, 'Teknisi dijadwalkan.');
});

r.post('/dispatch/:id/status', auth.guard('tiket'), (req, res) => {
  const d = db.prepare('SELECT * FROM dispatch WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/dispatch', '', 'Dispatch tidak ditemukan.');
  const status = ['dijadwalkan', 'jalan', 'selesai', 'batal'].includes(req.body.status) ? req.body.status : d.status;
  db.prepare('UPDATE dispatch SET status=?, selesai_at=? WHERE id=?').run(status, status === 'selesai' ? nowISO() : d.selesai_at, d.id);
  if (status === 'selesai') {
    db.prepare("UPDATE tiket SET status='selesai', resolved_at=?, updated_at=? WHERE id=?").run(nowISO(), nowISO(), d.tiket_id);
  } else if (status === 'jalan') {
    db.prepare("UPDATE tiket SET status='diproses', updated_at=? WHERE id=?").run(nowISO(), d.tiket_id);
  }
  auth.go(res, '/admin/dispatch', `Dispatch ditandai ${status}.`);
});

/* -------------------------------------------------------------- laporan */

r.get('/tiket/laporan', auth.guard('tiket'), (req, res) => {
  const dari = req.query.dari || '';
  const sampai = req.query.sampai || '';
  const filter = util.between({ dari, sampai }, 'created_at');
  const total = db.prepare(`SELECT COUNT(*) AS c FROM tiket WHERE 1=1${filter.sql}`).get(...filter.params).c;
  const perStatus = db.prepare(`SELECT status, COUNT(*) AS n FROM tiket WHERE 1=1${filter.sql} GROUP BY status`).all(...filter.params);
  const perKategori = db.prepare(`SELECT kategori, COUNT(*) AS n FROM tiket WHERE 1=1${filter.sql} GROUP BY kategori ORDER BY n DESC`).all(...filter.params);
  const perTeknisi = db.prepare(`SELECT COALESCE(u.nama,'Belum ditugaskan') AS teknisi, COUNT(t.id) AS n,
      SUM(CASE WHEN t.status IN ('selesai','ditutup') THEN 1 ELSE 0 END) AS selesai
    FROM tiket t LEFT JOIN users u ON u.id=t.assigned_to WHERE 1=1${filter.sql.replace(/created_at/g, 't.created_at')}
    GROUP BY t.assigned_to ORDER BY n DESC`).all(...filter.params);
  const selesai = db.prepare(`SELECT created_at, resolved_at FROM tiket WHERE resolved_at IS NOT NULL${filter.sql}`).all(...filter.params);
  const avgJam = selesai.length ? selesai.reduce((s, t) => s + (new Date(t.resolved_at) - new Date(t.created_at)) / 3600000, 0) / selesai.length : 0;
  const tren = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(); d.setMonth(d.getMonth() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    tren.push({ label: ui.BULAN_SINGKAT[d.getMonth()], n: db.prepare('SELECT COUNT(*) AS c FROM tiket WHERE substr(created_at,1,7)=?').get(key).c });
  }
  const maxT = Math.max(1, ...tren.map(t => t.n));
  if (req.query.export === '1') {
    return util.csv(res, 'laporan-gangguan.csv', ['Kategori', 'Jumlah'], perKategori.map(k => [k.kategori, k.n]));
  }
  const body = `
  ${ui.toolbar(`<form method="get" class="row" style="gap:8px">
      <input class="input" type="date" name="dari" value="${ui.esc(dari)}">
      <input class="input" type="date" name="sampai" value="${ui.esc(sampai)}">
      <button class="btn btn-ghost">${ui.icon('filter', 15)} Filter</button>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="?dari=${dari}&sampai=${sampai}&export=1">${ui.icon('download', 15)} Export</a>
      <button class="btn btn-primary" type="button" data-print>${ui.icon('printer', 15)} Cetak</button>
    </form>`)}
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Total tiket', ui.num(total), { icon: 'ticket', color: '#0ea5e9' })}
    ${ui.statCard('Selesai', ui.num((perStatus.find(s => s.status === 'selesai') || {}).n), { icon: 'check', color: '#22c55e' })}
    ${ui.statCard('Rata-rata penyelesaian', ui.num(avgJam, 1) + ' jam', { icon: 'clock', color: '#8b5cf6' })}
    ${ui.statCard('Belum selesai', ui.num(total - (perStatus.find(s => ['selesai', 'ditutup'].includes(s.status)) || {}).n || 0), { icon: 'warning', color: '#f59e0b' })}
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Tren 6 Bulan</h2></div></header><div class="card-body">
      <div class="bars">${tren.map(t => `<div class="bar"><b>${t.n}</b><i style="height:${Math.max(2, Math.round(t.n / maxT * 100))}%"></i><span>${t.label}</span></div>`).join('')}</div>
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Per Status</h2></div></header><div class="card-body">
      ${perStatus.map(s => `<div class="kv"><span class="k">${ui.statusTiket(s.status)}</span><span class="v">${ui.num(s.n)}</span></div>`).join('') || ui.emptyState('Belum ada data.')}
    </div></section>
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Per Kategori</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Kategori' }, { label: 'Jumlah', cls: 'num' }], perKategori.map(k => ({ cells: [ui.esc(k.kategori), { html: ui.num(k.n), cls: 'num' }] })), { empty: 'Belum ada data.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Per Teknisi</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Teknisi' }, { label: 'Ditangani', cls: 'num' }, { label: 'Selesai', cls: 'num' }],
        perTeknisi.map(t => ({ cells: [ui.esc(t.teknisi), { html: ui.num(t.n), cls: 'num' }, { html: ui.num(t.selesai), cls: 'num' }] })), { empty: 'Belum ada data.' })}
    </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Laporan Gangguan', subtitle: 'Statistik tiket & SLA', body }));
});

/* ------------------------------------------------ tiket gangguan otomatis */

/**
 * Pengaturan & pemantauan **tiket gangguan otomatis**.
 *
 * Sistem memeriksa sesi PPPoE/hotspot setiap `interval_menit`; layanan
 * berstatus **aktif** yang tidak terhubung melewati `ambang_menit` dibuatkan
 * tiket gangguan (pembuat: “Otomatis (sistem)”) lalu dikirim ke Grup Gangguan
 * memakai template “Tiket Gangguan Baru (Grup)”. Layanan **isolir tidak**
 * dibuatkan tiket.
 */
r.get('/tiket/otomatis', auth.guard('tiket'), (req, res) => {
  const base = res.locals.base;
  const to = require('../lib/tiket-otomatis');
  const s = to.ringkas();
  /* Teknisi penerima notifikasi otomatis (users role teknisi/noc yang punya nomor). */
  const teknisiOpsi = db.prepare(`SELECT id, nama, telepon FROM users
    WHERE aktif = 1 AND TRIM(COALESCE(telepon,'')) <> ''
      AND role IN ('teknisi','noc','manajer','admin') ORDER BY nama`)
    .all().map(u => [String(u.id), `${u.nama} · ${u.telepon}`]);
  const statusBadge = (st) => {
    const peta = {
      offline: ['Offline', 'amber'], 'tanpa-user': ['Tanpa user', 'slate'],
      'tanpa-router': ['Tanpa router', 'slate'], gagal: ['Router gagal', 'red'], online: ['Online', 'green']
    };
    const [label, warna] = peta[st] || [st || '-', 'slate'];
    return ui.badge(label, warna);
  };
  const tabelOffline = ui.tabel([
    { label: 'Pelanggan' }, { label: 'No. layanan' }, { label: 'Status koneksi' },
    { label: 'Keterangan' }, { label: 'Offline sejak' }, { label: '', cls: 'act-cell' }
  ], s.offline.map(x => ({
    cells: [
      { html: ui.esc(x.pelanggan) },
      { html: `<span class="mono">${ui.esc(x.kode)}</span><span class="sub">${ui.esc(x.pppoe_user || '')}</span>` },
      { html: statusBadge(x.koneksi_status) },
      { html: `<span class="small">${ui.esc(x.koneksi_pesan || '-')}</span>` },
      { html: x.offline_sejak ? ui.waktu(x.offline_sejak) : '<span class="muted small">belum dicatat</span>' },
      {
        html: `<a class="act" title="Detail layanan" href="${base}/admin/layanan/${x.id}">${ui.icon('eye', 15)}</a>`,
        cls: 'act-cell'
      }
    ]
  })), { empty: 'Tidak ada layanan aktif yang sedang offline. 🎉' });

  const body = `
  <div class="row between" style="margin-bottom:14px;flex-wrap:wrap;gap:8px">
    <div>
      <h2 style="font-size:19px;margin:0">Tiket Gangguan Otomatis</h2>
      <p class="muted small" style="margin:4px 0 0">Dibuat sistem saat layanan <strong>aktif</strong> tidak terhubung ke router
        (isolir/nonaktif tidak dibuatkan tiket). Pembuat tiket: <strong>Otomatis (sistem)</strong>.</p>
    </div>
    <div class="row" style="gap:6px">
      <a class="btn btn-sm btn-ghost" href="${base}/admin/tiket">${ui.icon('ticket', 14)} Daftar Tiket Gangguan</a>
      <form method="post" action="${base}/admin/tiket/otomatis/periksa" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-sm btn-teal">${ui.icon('refresh', 14)} Periksa sekarang</button>
      </form>
    </div>
  </div>

  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Tiket otomatis terbuka', ui.num(s.tiketAutoTerbuka), { icon: 'ticket', color: '#f59e0b' })}
    ${ui.statCard('Layanan offline', ui.num(s.offline.length), { icon: 'wifi', color: '#ef4444' })}
    ${ui.statCard('Interval periksa', `${ui.num(s.intervalMenit)} mnt`, { icon: 'clock', color: '#0ea5e9' })}
    ${ui.statCard('Ambang offline', `${ui.num(s.ambangMenit)} mnt`, { icon: 'filter', color: '#8b5cf6' })}
  </div>

  <section class="card"><header class="card-head"><div><h2>${ui.icon('settings', 16)} Pengaturan</h2>
    <p>Kapan tiket dibuat & ke grup mana pesan WhatsApp dikirim</p></div></header>
    <div class="card-body"><form method="post" action="${base}/admin/tiket/otomatis/simpan">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}">
      <div class="form-grid cols-3">
        ${ui.fld('Tiket otomatis', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], s.aktif ? '1' : '0'),
    'Aktif = sistem memeriksa koneksi &amp; membuat tiket sendiri (juga berjalan di penjadwal).')}
        ${ui.fld('Interval periksa (menit)', ui.input('interval_menit', String(s.intervalMenit), { type: 'number', min: 1, max: 720 }),
    'Jarak antar pemeriksaan koneksi ke router.')}
        ${ui.fld('Ambang offline (menit)', ui.input('ambang_menit', String(s.ambangMenit), { type: 'number', min: 0, max: 720 }),
    'Layanan harus offline minimal selama ini sebelum tiket dibuat (0 = langsung).')}
        ${ui.fld('Maks. layanan per periksa', ui.input('batas', String(s.batas), { type: 'number', min: 1, max: 200 }),
    'Membatasi jumlah cek router per putaran agar tidak membebani perangkat.')}
        ${ui.fld('Prioritas tiket', ui.select('prioritas', Object.keys(SLA).map(p => [p, p]), s.prioritas))}
        ${ui.fld('SLA (jam)', ui.input('sla_jam', String(s.slaJam), { type: 'number', min: 1, max: 720 }))}
        ${ui.fld('Kirim WhatsApp grup', ui.select('wa_grup', [['1', 'Ya'], ['0', 'Tidak']], s.waGrup ? '1' : '0'),
    'Memakai template <strong>Gangguan Baru Otomatis (Grup)</strong> pada halaman Template Pesan.')}
        ${ui.fld('Grup tujuan', ui.select('grup', [['gangguan', 'Gangguan (default)'], ['semua', 'Semua grup'], ['pasang-baru', 'Pasang Baru']], s.grupTujuan))}
        ${ui.fld('Kirim WhatsApp ke teknisi', ui.select('wa_teknisi', [['1', 'Ya'], ['0', 'Tidak']], s.waTeknisi ? '1' : '0'),
    'Memakai template <strong>Gangguan Baru Otomatis (Teknisi)</strong>.')}
        ${ui.fld('Teknisi penerima', ui.select('teknisi', teknisiOpsi, String(s.teknisiId || ''),
      { placeholder: '— pilih teknisi —' }), 'Wajib dipilih bila “Kirim WhatsApp ke teknisi” = Ya.')}
        ${ui.fldRaw('Termasuk layanan belum ditautkan router',
    ui.select('tanpa_router', [['0', 'Tidak (disarankan)'], ['1', 'Ya']], s.tanpaRouter ? '1' : '0'),
    'Bila “Ya”, layanan yang belum punya router juga dibuatkan tiket — bisa membanjiri daftar tiket.')}
        ${ui.fldRaw('Termasuk saat router tidak terjangkau',
    ui.select('router_gagal', [['0', 'Tidak (disarankan)'], ['1', 'Ya']], s.routerGagal ? '1' : '0'),
    'Bila router mati, semua layanan di router itu akan terbaca offline — default dilewati agar tiket tidak salah buat.')}
      </div>
      <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan pengaturan</button></div>
    </form>
    <div class="kv" style="margin-top:14px"><span class="k">Pemeriksaan terakhir</span>
      <span class="v">${ui.esc(s.terakhir ? ui.waktu(s.terakhir) : 'belum pernah')}</span></div>
    ${s.pesan ? `<p class="small muted">${ui.esc(s.pesan)}</p>` : ''}
    </div>
  </section>

  <section class="card"><header class="card-head"><div><h2>${ui.icon('wifi', 16)} Layanan aktif yang terdeteksi offline</h2>
    <p>Dari hasil cek koneksi terakhir (tanpa memanggil router saat halaman dibuka)</p></div></header>
    <div class="card-body flush">${tabelOffline}</div>
  </section>`;
  res.send(ui.layoutAdmin(res, { title: 'Tiket Otomatis', subtitle: 'Gangguan dibuat sistem saat layanan offline', body }));
});

r.post('/tiket/otomatis/simpan', auth.guard('tiket'), (req, res) => {
  const b = req.body;
  const { setSetting } = require('../db');
  const angka = (v, min, max, cadangan) => String(Math.min(max, Math.max(min, parseInt(v, 10) || cadangan)));
  setSetting('tiket_otomatis.aktif', b.aktif === '1' ? '1' : '0');
  setSetting('tiket_otomatis.interval_menit', angka(b.interval_menit, 1, 720, 15));
  setSetting('tiket_otomatis.ambang_menit', angka(b.ambang_menit, 0, 720, 10));
  setSetting('tiket_otomatis.batas', angka(b.batas, 1, 200, 25));
  setSetting('tiket_otomatis.sla_jam', angka(b.sla_jam, 1, 720, 24));
  if (['rendah', 'normal', 'tinggi', 'darurat'].includes(b.prioritas)) setSetting('tiket_otomatis.prioritas', b.prioritas);
  setSetting('tiket_otomatis.wa_grup', b.wa_grup === '1' ? '1' : '0');
  setSetting('tiket_otomatis.wa_teknisi', b.wa_teknisi === '1' ? '1' : '0');
  setSetting('tiket_otomatis.teknisi', String(Math.max(0, parseInt(b.teknisi, 10) || 0)));
  if (['gangguan', 'semua', 'pasang-baru'].includes(b.grup)) setSetting('tiket_otomatis.grup', b.grup);
  setSetting('tiket_otomatis.tanpa_router', b.tanpa_router === '1' ? '1' : '0');
  setSetting('tiket_otomatis.router_gagal', b.router_gagal === '1' ? '1' : '0');
  auth.audit(req, 'ubah pengaturan tiket otomatis', 'settings', null, 'tiket_otomatis');
  auth.go(res, '/admin/tiket/otomatis', 'Pengaturan tiket otomatis disimpan.');
});

r.post('/tiket/otomatis/periksa', auth.guard('tiket'), async (req, res) => {
  const { setSetting } = require('../db');
  const to = require('../lib/tiket-otomatis');
  try {
    /* Tombol manual: periksa & buat tiket tanpa menunggu ambang waktu. */
    const out = await to.periksa({ aktor: req.user ? req.user.nama : 'admin', abaikanAmbang: true });
    setSetting('tiket_otomatis.terakhir', nowISO());
    setSetting('tiket_otomatis.pesan', out.pesan);
    auth.audit(req, 'periksa tiket otomatis', 'tiket', null, out.pesan);
    auth.go(res, '/admin/tiket/otomatis', out.pesan);
  } catch (err) {
    auth.go(res, '/admin/tiket/otomatis', '', 'Pemeriksaan gagal: ' + err.message);
  }
});

/**
 * **Modal “Cek Koneksi & Live Traffic”** untuk dashboard tiket gangguan.
 *
 * Satu modal dipakai semua baris (`data-koneksi-tiket="<id>"` pada tombol);
 * isinya diisi `public/js/tiket-koneksi.js` lewat
 * `GET /admin/api/tiket/:id/koneksi` (status + sampel pertama) lalu
 * `…/traffic` untuk grafik berjalan. Tanpa JavaScript, tombol tetap membuka
 * halaman detail tiket (atribut `data-href`).
 */
function modalKoneksiTiket(res) {
  const base = res.locals.base;
  return `<dialog class="modal modal-koneksi" id="modal-koneksi-tiket" aria-labelledby="judul-koneksi-tiket">
    <div class="modal-shell">
      <header class="modal-head">
        <h2 id="judul-koneksi-tiket">${ui.icon('signal', 16)} Cek Koneksi &amp; Live Traffic</h2>
        <button class="icon-btn" type="button" data-koneksi-tutup aria-label="Tutup">${ui.icon('x', 16)}</button>
      </header>
      <div class="modal-body">
        <div class="koneksi-meta" data-koneksi-meta>
          <div class="kv"><span class="k">Tiket</span><span class="v mono" data-koneksi="nomor">—</span></div>
          <div class="kv"><span class="k">Pelanggan</span><span class="v" data-koneksi="pelanggan">—</span></div>
          <div class="kv"><span class="k">No. layanan</span><span class="v mono" data-koneksi="layanan">—</span></div>
          <div class="kv"><span class="k">User PPPoE</span><span class="v mono" data-koneksi="pppoe">—</span></div>
        </div>

        <div class="koneksi-status" data-koneksi-status data-state="idle">
          <span class="ks-badge" data-koneksi-badge>Belum dicek</span>
          <span class="ks-teks" data-koneksi-teks>Tekan “Periksa sekarang” untuk membaca status dari router.</span>
        </div>

        <div class="traffic-stats">
          <div class="ts-box"><span class="ts-label">RX</span><strong class="ts-val" data-tk="rx">-</strong></div>
          <div class="ts-box"><span class="ts-label">TX</span><strong class="ts-val" data-tk="tx">-</strong></div>
          <div class="ts-box"><span class="ts-label">Total</span><strong class="ts-val" data-tk="total">-</strong></div>
          <div class="ts-box"><span class="ts-label">Alamat</span><strong class="ts-val" data-tk="alamat">-</strong></div>
        </div>

        <div class="traffic-chart">
          <svg viewBox="0 0 720 220" preserveAspectRatio="none" role="img" aria-label="Grafik traffic pelanggan">
            <g data-tk-grid></g>
            <polyline class="tc-line rx" data-tk-line="rx" points=""></polyline>
            <polyline class="tc-line tx" data-tk-line="tx" points=""></polyline>
          </svg>
          <div class="tc-legend"><span><i class="rx"></i> RX</span><span><i class="tx"></i> TX</span></div>
          <div class="tc-status small muted" data-tk-catatan>Menunggu data…</div>
        </div>
      </div>
      <footer class="modal-foot">
        <label class="small muted" for="tk-interval">Interval</label>
        <select class="input input-sm" id="tk-interval" data-tk-interval style="width:auto">
          <option value="2000">2 detik</option>
          <option value="5000" selected>5 detik</option>
          <option value="10000">10 detik</option>
          <option value="30000">30 detik</option>
        </select>
        <button class="btn btn-ghost btn-sm" type="button" data-tk-refresh>${ui.icon('refresh', 14)} Periksa sekarang</button>
        <a class="btn btn-ghost btn-sm" data-tk-detail href="${base}/admin/tiket">Detail tiket</a>
        <span class="spacer"></span>
        <button class="btn btn-ghost btn-sm" type="button" data-koneksi-tutup>Batal</button>
      </footer>
    </div>
  </dialog>`;
}

/* ====================================== Cek koneksi & live traffic per tiket */

/**
 * Tiket + layanan + pelanggan untuk endpoint cek koneksi.
 * Tiket yang belum punya layanan (mis. laporan “Umum”) tidak bisa dicek.
 */
function konteksTiket(id) {
  const t = db.prepare(`SELECT t.*, p.nama AS pelanggan, p.telepon, p.alamat
    FROM tiket t LEFT JOIN pelanggan p ON p.id = t.pelanggan_id WHERE t.id = ?`).get(Number(id) || 0);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.' };
  const l = t.layanan_id
    ? db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id WHERE l.id = ?`).get(t.layanan_id)
    : (t.pelanggan_id
      ? db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id
          WHERE l.pelanggan_id = ? ORDER BY l.id DESC LIMIT 1`).get(t.pelanggan_id)
      : null);
  if (!l) {
    return {
      ok: false, tiket: t, layanan: null,
      message: 'Tiket ini tidak tertaut layanan (pelanggan “Umum”/belum punya layanan) — '
        + 'cek koneksi hanya untuk pelanggan yang punya layanan.'
    };
  }
  return { ok: true, tiket: t, layanan: l };
}

/**
 * **Cek koneksi + live traffic pelanggan yang melapor gangguan** dari dashboard
 * tiket (tombol “Cek Koneksi” pada kolom Aksi setiap baris).
 *
 * GET /admin/api/tiket/:id/koneksi
 *   → status sambungan nyata (`koneksi.cek` dengan `force:true`) + satu sampel
 *     traffic. Dipakai saat modal pertama dibuka.
 * GET /admin/api/tiket/:id/traffic
 *   → hanya traffic (dipanggil berulang oleh modal untuk grafik live).
 *
 * Keduanya `auth.guard('tiket')` supaya petugas yang hanya punya izin tiket
 * tetap bisa memeriksa koneksi pelanggan tanpa perlu izin modul layanan.
 */
r.get('/api/tiket/:id(\\d+)/koneksi', auth.guard('tiket'), async (req, res) => {
  const ctx = konteksTiket(req.params.id);
  res.setHeader('Cache-Control', 'no-store');
  if (!ctx.ok) {
    return res.status(ctx.layanan === null && ctx.tiket ? 200 : 404).json({
      ok: false, message: ctx.message,
      tiket: ctx.tiket ? { id: ctx.tiket.id, nomor: ctx.tiket.nomor, pelanggan: ctx.tiket.pelanggan || 'Umum' } : null
    });
  }
  const koneksi = require('../lib/koneksi');
  let cek;
  try {
    cek = await koneksi.cek(ctx.layanan, { force: true });
  } catch (err) {
    cek = { status: 'gagal', online: false, keterangan: err.message };
  }
  koneksi.simpanStatus(ctx.layanan.id, cek);
  let data;
  try {
    data = await koneksi.traffic(ctx.layanan, { force: true });
  } catch (err) {
    data = { ok: false, message: err.message, rxBps: 0, txBps: 0, totalBps: 0 };
  }
  res.json({
    ...data,
    ok: true,
    online: !!cek.online,
    status: cek.status || 'belum',
    keterangan: cek.keterangan || '',
    mode: cek.mode || '',
    address: cek.address || '',
    checkedAt: cek.checkedAt || nowISO(),
    tiket: {
      id: ctx.tiket.id, nomor: ctx.tiket.nomor, judul: ctx.tiket.judul,
      pelanggan: ctx.tiket.pelanggan || 'Umum', telepon: ctx.tiket.telepon || '',
      status: ctx.tiket.status, prioritas: ctx.tiket.prioritas
    },
    layanan: {
      id: ctx.layanan.id, kode: ctx.layanan.kode, paket: ctx.layanan.paket_nama || '',
      status: ctx.layanan.status, pppoe_user: ctx.layanan.pppoe_user || ''
    }
  });
});

/** Polling grafik: hanya traffic (status koneksi diambil ulang juga, murah dari cache). */
r.get('/api/tiket/:id(\\d+)/traffic', auth.guard('tiket'), async (req, res) => {
  const ctx = konteksTiket(req.params.id);
  res.setHeader('Cache-Control', 'no-store');
  if (!ctx.ok) {
    return res.status(ctx.layanan === null && ctx.tiket ? 200 : 404).json({ ok: false, message: ctx.message });
  }
  const koneksi = require('../lib/koneksi');
  let data;
  try {
    data = await koneksi.traffic(ctx.layanan, { force: req.query.fresh === '1' });
  } catch (err) {
    return res.json({ ok: false, message: err.message, rxBps: 0, txBps: 0, totalBps: 0 });
  }
  if (req.query.fresh === '1') koneksi.simpanStatus(ctx.layanan.id, data);
  res.json({ ...data, ok: true, online: !!data.online, layanan: { id: ctx.layanan.id, kode: ctx.layanan.kode } });
});

module.exports = r;

'use strict';

/**
 * **Menu Absensi & Jadwal Kerja Karyawan**.
 *
 * Permintaan pemilik aplikasi:
 *   1. Jadwal kerja per tanggal dengan shift (pagi/middle/siang/malam), nama karyawan
 *      diisi manual, shift sebagai **master data** (tambah/edit/hapus).
 *   2. Kirim jadwal **H-1** ke grup WhatsApp absensi; jam kirim bisa diatur.
 *   3. Tombol **Masuk** & **Pulang** oleh karyawan: wajib lokasi (GPS) + foto di tempat,
 *      lalu pesan otomatis ke grup absensi.
 *   4. Absen **pulang ditolak** bila belum waktunya (mis. shift 08:00–18:00 pulang 17:00).
 *   5. Keterangan **telat** dihitung dari jam shift.
 *   6. Hari libur, cuti/izin/sakit, lembur.
 *   7. Laporan + performa karyawan, dan dashboard (hadir/telat/pulang cepat/alpha/izin/sakit).
 *
 * Router ini didaftarkan **sebelum** `routes.sdm` di `server.js` agar path statis
 * (`/absensi/jadwal`, `/absensi/laporan`, …) tidak tertangkap pola lain.
 */

const express = require('express');
const { db, getSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const waktu = require('../lib/waktu');
const media = require('../lib/media');
const absensi = require('../lib/absensi');

const r = express.Router();

const BADGE_STATUS = {
  hadir: 'green', telat: 'amber', 'pulang-cepat': 'violet', izin: 'sky',
  sakit: 'violet', cuti: 'sky', libur: 'slate', alpha: 'red', belum: 'slate'
};

function badge(status) {
  const s = String(status || 'belum');
  return ui.badge(s.replace(/-/g, ' '), BADGE_STATUS[s] || 'slate');
}

/* ------------------------------------------------ batas data per akun login */

/**
 * Boleh melihat & mencatat data **seluruh karyawan**?
 *
 * `sdm.absensi-semua` = admin/HR (semua karyawan). Tanpa izin itu pengguna hanya
 * boleh melihat **akunnya sendiri** — inilah yang membuat role seperti teknisi
 * tidak bisa melihat data kehadiran/jadwal/izin karyawan lain, sesuai setelan
 * Role & Hak Akses (`sdm.absensi` saja).
 */
function bolehSemua(req) {
  return auth.can(req.user, 'sdm.absensi-semua');
}

/** Id akun yang sedang login (0 bila entah bagaimana tidak ada). */
function idSaya(req) {
  return Number(req.user && req.user.id) || 0;
}

/** Daftar karyawan yang boleh ditampilkan untuk pengguna ini. */
function karyawanTerlihat(req) {
  const semua = absensi.karyawanAktif();
  if (bolehSemua(req)) return semua;
  const id = idSaya(req);
  return semua.filter(u => Number(u.id) === id);
}

/** Apakah id karyawan ini boleh dilihat pengguna (diri sendiri atau semua). */
function bolehLihatUser(req, userId) {
  return bolehSemua(req) || Number(userId) === idSaya(req);
}

/** Sisipkan catatan “hanya data saya” di halaman absensi. */
function catatanPribadi(req) {
  if (bolehSemua(req)) return '';
  const nama = (req.user && req.user.nama) || 'akun ini';
  return ui.alertInfo(`Halaman ini menampilkan <strong>absensi akun Anda sendiri</strong> `
    + `(<strong>${ui.esc(nama)}</strong>). Data kehadiran, jadwal, dan cuti karyawan lain `
    + `hanya dapat dilihat oleh pengguna dengan izin <strong>Absensi Semua Karyawan</strong> `
    + `(Pengguna → Role &amp; Hak Akses).`);
}

/* ------------------------------------------------------------------ tab */

const TAB = [
  { key: 'dashboard', label: 'Dashboard Kehadiran', href: '/admin/absensi/dashboard' },
  { key: 'jadwal', label: 'Jadwal Kerja', href: '/admin/absensi/jadwal' },
  { key: 'absen', label: 'Absensi', href: '/admin/absensi' },
  { key: 'izin', label: 'Cuti / Izin / Lembur', href: '/admin/absensi/izin' },
  { key: 'libur', label: 'Hari Libur', href: '/admin/absensi/libur' },
  { key: 'laporan', label: 'Laporan & Performa', href: '/admin/absensi/laporan' },
  { key: 'pengaturan', label: 'Pengaturan', href: '/admin/absensi/pengaturan' }
];

function tabs(active, req) {
  /* Tab “Pengaturan” hanya untuk yang boleh mengelola absensi seluruh karyawan. */
  const daftar = TAB.filter(t => (t.key === 'pengaturan' ? bolehSemua(req) : true));
  return `<div class="page-tabs">${daftar.map(t => `<a class="page-tab${t.key === active ? ' active' : ''}" href="${t.href}">${ui.esc(t.label)}</a>`).join('')}</div>`;
}

/* ------------------------------------------------------- jadwal kerja */

r.get('/absensi/jadwal', auth.guard('sdm'), (req, res) => {
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.tanggal || '')) ? String(req.query.tanggal) : waktu.hariIni();
  const shift = absensi.shiftList();
  /* Tanpa izin “Absensi Semua Karyawan”: hanya baris jadwal AKUN SENDIRI. */
  const semua = bolehSemua(req);
  const karyawan = karyawanTerlihat(req);
  const jadwal = absensi.jadwalTanggal(tanggal).filter(j => bolehLihatUser(req, j.user_id));
  const peta = new Map(jadwal.map(j => [String(j.user_id), j]));
  const libur = absensi.hariLibur(tanggal);
  const besok = waktu.tambahHari(tanggal, 1);
  const infoKirim = absensi.infoKirimJadwal(besok);
  const setelan = absensi.setelan();

  /* Kelompokkan per shift untuk ringkasan atas. */
  const perShift = shift.map(s => ({
    ...s,
    orang: jadwal.filter(j => Number(j.shift_id) === Number(s.id))
  }));

  const body = `${tabs('jadwal', req)}
  ${ui.flashHtml(res.locals.flash)}
  ${ui.toolbar(`<form method="get" action="/admin/absensi/jadwal" class="row" style="gap:8px;flex-wrap:wrap">
      <label class="fb"><span>Tanggal</span>
        <input class="input" type="date" name="tanggal" value="${ui.esc(tanggal)}" data-autosubmit></label>
      <a class="btn btn-ghost btn-sm" href="/admin/absensi/jadwal?tanggal=${waktu.hariIni()}">Hari ini</a>
      <a class="btn btn-ghost btn-sm" href="/admin/absensi/jadwal?tanggal=${waktu.tambahHari(tanggal, -1)}">← Sehari</a>
      <a class="btn btn-ghost btn-sm" href="/admin/absensi/jadwal?tanggal=${waktu.tambahHari(tanggal, 1)}">Sehari →</a>
      <span class="spacer"></span>
      ${semua ? `<a class="btn btn-ghost btn-sm" href="/admin/master?tabel=shift">${ui.icon('clock', 15)} Master Shift</a>
      <form method="post" action="/admin/absensi/jadwal/kirim" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input type="hidden" name="tanggal" value="${besok}">
        <button class="btn btn-teal btn-sm" data-confirm="Kirim jadwal ${besok} ke grup WhatsApp absensi sekarang?">
          ${ui.icon('send', 15)} Kirim jadwal ${ui.tgl(besok)}</button>
      </form>` : ''}
    </form>`)}

  ${libur ? `<div class="alert warn" style="margin-bottom:14px">${ui.icon('warning', 17)}
    <span><strong>${ui.esc(libur.nama)}</strong> — tanggal ini ditandai hari libur (${ui.esc(libur.jenis)}).
    Absensi tidak diwajibkan.</span></div>` : ''}

  ${semua ? '' : catatanPribadi(req)}
  <div class="alert info" style="margin-bottom:14px">${ui.icon('info', 17)}
    <span>Jadwal kerja <strong>hari berikutnya</strong> dikirim otomatis ke grup WhatsApp
    <strong>${ui.esc(setelan.tujuan_grup)}</strong> setiap hari pukul <strong>${ui.esc(setelan.jam_kirim)}</strong>
    (${ui.esc(waktu.labelZona())}) — jadwal tanggal <strong>5</strong> dikirim tanggal <strong>4</strong>.
    ${setelan.auto_kirim ? '' : '<strong style="color:var(--danger)">Pengiriman otomatis sedang NONAKTIF.</strong> '}
    ${infoKirim ? `Jadwal ${ui.tgl(besok)} terakhir dikirim ${ui.waktu(infoKirim.at)}${infoKirim.ok ? '' : ` — ${ui.esc(infoKirim.pesan || 'gagal')}`}${infoKirim.jam_kirim ? ` pukul ${ui.esc(infoKirim.jam_kirim)} ${ui.esc(infoKirim.zona || '')}` : ''}.` : `Jadwal ${ui.tgl(besok)} belum dikirim.`}
    <a href="/admin/absensi/pengaturan">Ubah jam kirim →</a></span></div>

  <div class="grid-4" style="margin-bottom:18px">
    ${perShift.slice(0, 4).map(s => ui.statCard(s.nama, ui.num(s.orang.length), {
      icon: 'clock', color: '#0ea5e9',
      foot: `${ui.esc(s.jam_masuk)}–${ui.esc(s.jam_pulang)}${Number(s.lintas_hari) ? ' (besok)' : ''}`
    })).join('')}
  </div>

  <section class="card"><header class="card-head"><div><h2>${ui.icon('calendar', 16)} Jadwal Kerja ${ui.tgl(tanggal)}</h2>
      <p>${semua ? 'Isi shift tiap karyawan — pilih shift pada kolom kanan. Kosongkan untuk menghapus jadwal.'
    : 'Ini jadwal shift Anda pada tanggal tersebut.'}</p></div>
      <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${jadwal.length} karyawan dijadwalkan</span></header>
    <div class="card-body">
      <form method="post" action="/admin/absensi/jadwal">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input type="hidden" name="tanggal" value="${ui.esc(tanggal)}">
        <div class="table-wrap"><table class="table" id="tabel-jadwal">
          <thead><tr><th>Karyawan</th><th>Jabatan</th><th>Shift</th><th>Jam kerja</th></tr></thead>
          <tbody>
          ${karyawan.length ? karyawan.map(u => {
    const j = peta.get(String(u.id));
    const s = j ? shift.find(x => Number(x.id) === Number(j.shift_id)) : null;
    const selShift = semua
      ? `<select class="input" name="shift_${u.id}" data-autosubmit-off>
                  <option value="">— tidak dijadwalkan —</option>
                  ${shift.map(x => `<option value="${x.id}"${j && Number(j.shift_id) === Number(x.id) ? ' selected' : ''}>${ui.esc(x.nama)} (${ui.esc(x.jam_masuk)}–${ui.esc(x.jam_pulang)}${Number(x.lintas_hari) ? ', besok' : ''})</option>`).join('')}
                </select>`
      : (s ? `<strong>${ui.esc(s.nama)}</strong>` : '<span class="muted small">Tidak dijadwalkan</span>');
    return `<tr>
              <td><strong>${ui.esc(u.nama)}</strong><span class="sub mono">#${u.id}</span></td>
              <td>${ui.esc(u.jabatan || u.role || '-')}</td>
              <td>${selShift}</td>
              <td>${s ? `${ui.esc(s.jam_masuk)} – ${ui.esc(s.jam_pulang)}${Number(s.lintas_hari) ? ' <span class="badge" style="--b-bg:var(--surface-3);--b-ink:var(--ink-2)">besok</span>' : ''}` : '<span class="muted small">—</span>'}</td>
            </tr>`;
  }).join('') : `<tr><td colspan="4">${ui.emptyState(semua ? 'Belum ada karyawan aktif. Tambahkan di menu Data Karyawan.' : 'Akun Anda tidak terdaftar sebagai karyawan aktif.')}</td></tr>`}
          </tbody>
        </table></div>
        ${semua ? `<div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan jadwal ${ui.tgl(tanggal)}</button>
          <a class="btn btn-ghost" href="/admin/absensi">Lihat absensi</a></div>` : ''}
      </form>
    </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Jadwal Kerja', subtitle: `${ui.tgl(tanggal)} · ${jadwal.length} karyawan`, body }));
});

r.post('/absensi/jadwal', auth.guard('sdm'), (req, res) => {
  const tanggal = String(req.body.tanggal || '').slice(0, 10);
  const peta = {};
  for (const [k, v] of Object.entries(req.body || {})) {
    if (!k.startsWith('shift_')) continue;
    peta[k.slice(6)] = v;
  }
  const out = absensi.simpanJadwal(tanggal, peta, req.user.nama);
  auth.audit(req, 'simpan jadwal kerja', 'jadwal_kerja', null, `${tanggal}: ${out.message}`);
  auth.go(res, `/admin/absensi/jadwal?tanggal=${tanggal}`, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/absensi/jadwal/kirim', auth.guard('sdm'), async (req, res) => {
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.tanggal || '')) ? String(req.body.tanggal) : waktu.tambahHari(waktu.hariIni(), 1);
  const out = await absensi.kirimJadwalWA(tanggal, { paksa: true });
  auth.audit(req, 'kirim jadwal kerja WA', 'jadwal_kerja', null, `${tanggal}: ${out.message}`);
  auth.go(res, `/admin/absensi/jadwal?tanggal=${waktu.hariIni()}`,
    out.ok ? `Jadwal ${ui.tgl(tanggal)} dikirim ke grup absensi (${out.terkirim} grup).` : '',
    out.ok ? '' : `Gagal mengirim: ${out.message}`);
});

/* ------------------------------------------------------------ absensi hari ini */

/**
 * Halaman **Absensi** — berisi kartu karyawan dengan tombol **Masuk / Pulang**
 * (memakai GPS + kamera), daftar absensi hari itu, serta input manual admin.
 */
r.get('/absensi', auth.guard('sdm'), (req, res) => {
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.tanggal || '')) ? String(req.query.tanggal) : waktu.hariIni();
  const libur = absensi.hariLibur(tanggal);
  const setelan = absensi.setelan();
  /* Batas data: `sdm.absensi-semua` → seluruh karyawan; selain itu hanya akun
     yang sedang login (role teknisi/noc dsb. tidak melihat data karyawan lain). */
  const semua = bolehSemua(req);
  const idDiri = idSaya(req);
  const karyawan = karyawanTerlihat(req);
  const jadwal = absensi.jadwalTanggal(tanggal).filter(j => bolehLihatUser(req, j.user_id));
  const absenHari = db.prepare(`SELECT a.*, u.nama FROM absensi a JOIN users u ON u.id = a.user_id
    WHERE a.tanggal = ? ORDER BY u.nama`).all(tanggal).filter(a => bolehLihatUser(req, a.user_id));
  const izinHari = db.prepare(`SELECT i.*, u.nama FROM absensi_izin i JOIN users u ON u.id = i.user_id
    WHERE i.status = 'disetujui' AND i.tanggal_mulai <= ? AND i.tanggal_selesai >= ? ORDER BY u.nama`)
    .all(tanggal, tanggal).filter(i => bolehLihatUser(req, i.user_id));

  /* Kartu per karyawan: shift + status absen hari ini (untuk tombol Masuk/Pulang). */
  const kartu = karyawan.map((u) => {
    const j = jadwal.find(x => Number(x.user_id) === Number(u.id)) || null;
    const a = absenHari.find(x => Number(x.user_id) === Number(u.id)) || null;
    const iz = izinHari.find(x => Number(x.user_id) === Number(u.id)) || null;
    const hitung = j ? absensi.hitungShift(j, tanggal) : null;
    return { user: u, jadwal: j, absen: a, izin: iz, hitung };
  });

  const rekapHari = {
    dijadwalkan: kartu.filter(k => k.jadwal).length,
    masuk: kartu.filter(k => k.absen && k.absen.masuk).length,
    pulang: kartu.filter(k => k.absen && k.absen.keluar).length,
    telat: kartu.filter(k => k.absen && Number(k.absen.telat_menit) > 0).length
  };

  const body = `${tabs('absen', req)}
  ${ui.flashHtml(res.locals.flash)}
  ${ui.toolbar(`<form method="get" action="/admin/absensi" class="row" style="gap:8px;flex-wrap:wrap">
      <label class="fb"><span>Tanggal</span>
        <input class="input" type="date" name="tanggal" value="${ui.esc(tanggal)}" data-autosubmit></label>
      <span class="small muted">Sekarang ${ui.esc(waktu.bagian().jamTeks)} ${ui.esc(waktu.labelZona())}</span>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="/admin/absensi/izin">${ui.icon('file', 15)} Cuti / Izin / Lembur</a>
      <a class="btn btn-ghost btn-sm" href="/admin/absensi/laporan">${ui.icon('chart', 15)} ${semua ? 'Laporan' : 'Laporan saya'}</a>
      ${semua ? '' : `<a class="btn btn-ghost btn-sm" href="/admin/karyawan/${idDiri}">${ui.icon('user', 15)} Profil saya</a>`}
    </form>`)}

  ${semua ? '' : catatanPribadi(req)}
  ${libur ? `<div class="alert warn" style="margin-bottom:14px">${ui.icon('warning', 17)}
    <span><strong>${ui.esc(libur.nama)}</strong> — hari libur (${ui.esc(libur.jenis)}). Absensi tidak diwajibkan.</span></div>` : ''}
  ${setelan.wajib_foto ? '' : `<div class="alert info" style="margin-bottom:14px">${ui.icon('info', 17)}
    <span>Foto absensi sedang <strong>tidak diwajibkan</strong> (Pengaturan → Absensi). Lokasi (GPS) tetap wajib.</span></div>`}

  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Dijadwalkan', ui.num(rekapHari.dijadwalkan), { icon: 'calendar', color: '#0ea5e9', foot: `dari ${karyawan.length} karyawan aktif` })}
    ${ui.statCard('Sudah masuk', ui.num(rekapHari.masuk), { icon: 'check', color: '#22c55e', foot: 'absen MASUK tercatat' })}
    ${ui.statCard('Sudah pulang', ui.num(rekapHari.pulang), { icon: 'logout', color: '#14b8a6', foot: 'absen PULANG tercatat' })}
    ${ui.statCard('Telat', ui.num(rekapHari.telat), { icon: 'clock', color: '#f59e0b', foot: 'melewati jam shift' })}
  </div>

  ${ui.alertInfo('Tombol <strong>Masuk</strong> / <strong>Pulang</strong> meminta <strong>lokasi (GPS)</strong> dan '
    + '<strong>foto di tempat</strong>. Absen pulang <strong>ditolak</strong> bila jam kerja shift belum selesai, '
    + 'dan hasilnya dikirim otomatis ke grup WhatsApp absensi.')}

  <section class="card" style="margin-bottom:18px"><header class="card-head"><div><h2>${ui.icon('clock', 16)} ${semua ? 'Absensi Karyawan' : 'Absensi Saya'}</h2>
      <p>Tekan tombol sesuai kehadiran — berlaku untuk hari ini</p></div></header>
    <div class="card-body">
      <div class="absen-grid" data-absen-tanggal="${ui.esc(tanggal)}" data-absen-csrf="${ui.esc(res.locals.csrf)}"
        data-absen-pribadi="${semua ? '0' : '1'}" data-absen-user="${idDiri}">
        ${kartu.length ? kartu.map(k => kartuAbsen(k, tanggal, setelan)).join('')
    : `<p class="muted small">${ui.esc(semua ? 'Belum ada karyawan aktif.' : 'Akun Anda belum terdaftar sebagai karyawan aktif — hubungi admin SDM.')}</p>`}
      </div>
    </div></section>

  <div class="grid-2">
    ${semua ? `<section class="card"><header class="card-head"><div><h2>${ui.icon('edit', 16)} Catat Absensi Manual</h2>
        <p>Untuk koreksi / karyawan tanpa ponsel</p></div></header>
      <div class="card-body">
        <form method="post" action="/admin/absensi" id="form-absensi-manual">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="stack">
            ${ui.fld('Karyawan', ui.select('user_id', karyawan.map(u => [u.id, `${u.nama}${u.jabatan ? ' — ' + u.jabatan : ''}`]), '', { required: true, placeholder: 'Pilih karyawan' }))}
            ${ui.fld('Tanggal', ui.input('tanggal', tanggal, { type: 'date', required: true }))}
            ${ui.fld('Status', ui.select('status', [['hadir', 'Hadir'], ['telat', 'Telat'], ['izin', 'Izin'], ['sakit', 'Sakit'], ['cuti', 'Cuti'], ['alpha', 'Alpha']], 'hadir'))}
            ${ui.fld('Jam masuk', ui.input('masuk', '08:00', { type: 'time' }))}
            ${ui.fld('Jam keluar', ui.input('keluar', '17:00', { type: 'time' }))}
            ${ui.fld('Catatan', ui.input('catatan', ''))}
          </div>
          <button class="btn btn-primary" style="margin-top:14px">${ui.icon('check', 16)} Simpan absensi</button>
        </form>
      </div></section>`
    : `<section class="card"><header class="card-head"><div><h2>${ui.icon('info', 16)} Presensi Akun Sendiri</h2>
        <p>Pencatatan manual hanya untuk pengelola absensi</p></div></header>
      <div class="card-body">
        <p class="small muted" style="margin-top:0">Gunakan tombol <strong>Masuk</strong> / <strong>Pulang</strong> di atas untuk mencatat
          kehadiran Anda hari ini (wajib lokasi GPS &amp; foto). Bila perlu koreksi (mis. lupa absen), ajukan lewat
          <a href="/admin/absensi/izin">Cuti / Izin / Lembur</a> atau minta admin SDM mencatatkannya.</p>
        <div class="kv"><span class="k">Akun login</span><span class="v">${ui.esc(req.user.nama)} <span class="mono small">(${ui.esc(req.user.username)})</span></span></div>
        <div class="kv"><span class="k">Role</span><span class="v">${ui.esc(auth.roleLabel(req.user.role))}</span></div>
        <div class="kv"><span class="k">Jabatan</span><span class="v">${ui.esc(req.user.jabatan || '-')}</span></div>
      </div></section>`}
    <section class="card"><header class="card-head"><div><h2>${ui.icon('list', 16)} ${semua ? 'Absensi' : 'Absensi saya'} ${ui.tgl(tanggal)}</h2>
        <p>${absenHari.length} catatan</p></div>
        <a class="btn btn-xs btn-ghost" href="/admin/absensi/laporan?bulan=${ui.esc(tanggal.slice(0, 7))}">Laporan bulan</a></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Karyawan' }, { label: 'Masuk' }, { label: 'Pulang' }, { label: 'Status' }, { label: 'Keterangan' }],
    absenHari.map(a => ({
      cells: [
        { html: `${ui.esc(a.nama)}${a.lokasi_masuk ? ` <a class="small" href="https://www.google.com/maps?q=${encodeURIComponent(a.lokasi_masuk)}" target="_blank" rel="noopener">${ui.icon('map', 12)} lokasi</a>` : ''}` },
        { html: `${a.masuk || '-'}${Number(a.telat_menit) ? `<span class="sub" style="color:var(--warn)">telat ${ui.esc(absensi.teksDurasi(a.telat_menit))}</span>` : ''}` },
        { html: `${a.keluar || '-'}${Number(a.pulang_cepat_menit) ? `<span class="sub" style="color:var(--violet, #7c3aed)">pulang cepat</span>` : ''}${Number(a.lembur_menit) ? `<span class="sub">lembur ${ui.esc(absensi.teksDurasi(a.lembur_menit))}</span>` : ''}` },
        { html: badge(a.status) },
        { html: `<span class="small">${ui.esc(a.keterangan || a.catatan || '-')}</span>` }
      ]
    })), { empty: 'Belum ada absensi pada tanggal ini.' })}
      </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, {
    title: semua ? 'Absensi' : 'Absensi Saya',
    subtitle: `${ui.tgl(tanggal)} · ${rekapHari.masuk} masuk · ${rekapHari.telat} telat`,
    body,
    script: `<script src="/assets/js/absensi.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/** Satu kartu karyawan dengan tombol Masuk / Pulang. */
function kartuAbsen(k, tanggal, setelan) {
  const { user, jadwal, absen: a, izin: iz, hitung } = k;
  const sudahMasuk = !!(a && a.masuk);
  const sudahPulang = !!(a && a.keluar);
  const status = a ? a.status : (iz ? iz.jenis : (jadwal ? 'belum' : 'libur'));
  const jamKerja = jadwal ? `${jadwal.jam_masuk}–${jadwal.jam_pulang}` : '';
  /* `hitung` bisa null bila shift ada tetapi jam masuk/pulangnya tidak sah
     (mis. tersimpan “09.00” dari input lama). JANGAN akses propertinya tanpa
     guard — dulu halaman Absensi error 500 “Cannot read properties of null”. */
  const shiftValid = !!hitung;
  let ket = '';
  if (iz) ket = `${iz.jenis.toUpperCase()} disetujui`;
  else if (!jadwal) ket = 'Belum dijadwalkan';
  else if (!shiftValid) ket = `Jam shift “${jadwal.shift_nama || '-'}” belum valid (${jamKerja || 'kosong'}) — perbaiki di Master Data → Shift Kerja`;
  else if (sudahPulang) ket = `${a.keterangan || 'Absensi lengkap'}`;
  else if (sudahMasuk) ket = `${a.keterangan || 'Sudah absen masuk'}`;
  else ket = `Shift ${jadwal.shift_nama} (${jamKerja})`;

  return `<div class="absen-kartu" data-user="${user.id}" data-nama="${ui.esc(user.nama)}"
      data-shift="${ui.esc(jadwal ? jadwal.shift_nama : '')}" data-jam="${ui.esc(jamKerja)}"
      data-shift-valid="${shiftValid ? '1' : '0'}"
      data-batas-pulang="${ui.esc(hitung ? hitung.jamPulang : '')}">
    <div class="absen-head">
      <div><strong>${ui.esc(user.nama)}</strong><span class="sub">${ui.esc(user.jabatan || user.role || '')}</span></div>
      ${badge(status)}
    </div>
    <p class="absen-ket">${ui.esc(ket)}</p>
    <div class="absen-waktu">
      <span>Masuk: <strong>${a && a.masuk ? ui.esc(a.masuk) : '—'}</strong></span>
      <span>Pulang: <strong>${a && a.keluar ? ui.esc(a.keluar) : '—'}</strong></span>
    </div>
    <div class="absen-aksi">
      <button class="btn btn-primary btn-sm" type="button" data-absen-masuk="${user.id}"
        ${sudahMasuk || !jadwal || iz || !shiftValid ? 'disabled' : ''}>${ui.icon('check', 15)} Masuk</button>
      <button class="btn btn-teal btn-sm" type="button" data-absen-pulang="${user.id}"
        ${!sudahMasuk || sudahPulang || !shiftValid ? 'disabled' : ''}>${ui.icon('logout', 15)} Pulang</button>
    </div>
    <div class="absen-status small" data-absen-status="${user.id}"></div>
  </div>`;
}

/* --------------------------------------------- absen masuk/pulang (JSON/API) */

/**
 * Absen masuk / pulang dari tombol di halaman.
 * Body JSON: `{userId, tanggal, lokasi, foto, catatan}` — foto berupa data URL
 * hasil kamera (diperkecil di browser) atau URL hasil unggahan.
 */
r.post('/absensi/api/absen', auth.guard('sdm'), async (req, res) => {
  const b = req.body || {};
  const jenis = String(b.jenis || '').toLowerCase() === 'pulang' ? 'pulang' : 'masuk';
  /* Tanpa izin “Absensi Semua Karyawan”, presensi HANYA untuk akun sendiri —
     mencegah karyawan lain “dabsen”-kan lewat permintaan buatan. */
  const semua = bolehSemua(req);
  const userId = semua ? util.toInt(b.userId) : idSaya(req);
  if (!semua && util.toInt(b.userId) && util.toInt(b.userId) !== idSaya(req)) {
    return res.status(403).json({
      ok: false, kode: 'bukan-akun-sendiri',
      message: 'Anda hanya dapat mencatat absensi untuk akun Anda sendiri.'
    });
  }
  if (!userId) return res.status(400).json({ ok: false, message: 'Akun karyawan tidak dikenali.' });
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(b.tanggal || '')) ? String(b.tanggal) : waktu.hariIni();
  /* Foto: simpan ke media proxy platform; bila tidak tersedia simpan data URL kecil. */
  let foto = String(b.foto || '').trim();
  if (foto.startsWith('data:')) {
    const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(foto);
    if (!m) return res.status(400).json({ ok: false, message: 'Format foto tidak didukung (gunakan JPG/PNG).' });
    const buffer = Buffer.from(m[2], 'base64');
    if (buffer.length > 3 * 1024 * 1024) {
      return res.status(400).json({ ok: false, message: 'Foto terlalu besar (maks 3 MB). Coba ambil ulang.' });
    }
    const out = await media.unggahGambar(buffer, `absensi-${jenis}-${userId}-${tanggal}.${m[1] === 'jpg' ? 'jpeg' : m[1]}`);
    foto = out.ok ? out.url : foto; // fallback: simpan data URL (sudah diperkecil di browser)
    if (!out.ok) util.logIntegrasi('absensi', `unggah foto ${jenis}`, 'gagal', out.message, '', 0);
  }

  const data = {
    userId, tanggal,
    lokasi: String(b.lokasi || '').slice(0, 200),
    foto,
    catatan: String(b.catatan || '').slice(0, 300),
    sumber: 'karyawan'
  };
  const out = jenis === 'masuk' ? absensi.absenMasuk(data) : absensi.absenPulang(data);
  if (!out.ok) {
    return res.status(400).json({ ok: false, kode: out.kode || '', message: out.message, sisa: out.sisa_teks || '' });
  }

  /* Kirim ke grup WhatsApp absensi (boleh dimatikan di Pengaturan). */
  const setelan = absensi.setelan();
  const bolehKirim = jenis === 'masuk' ? setelan.kirim_masuk : setelan.kirim_pulang;
  let wa = null;
  if (bolehKirim && setelan.aktif) {
    const maps = data.lokasi ? `https://www.google.com/maps?q=${encodeURIComponent(data.lokasi)}` : '';
    wa = await absensi.kirimAbsenWA(out.row, jenis, { maps });
  }

  auth.audit(req, `absen ${jenis}`, 'absensi', out.row ? out.row.id : null,
    `user ${userId} · ${tanggal} · ${out.message}`);
  return res.json({
    ok: true, jenis, message: out.message,
    wa: wa ? { ok: !!wa.ok, message: wa.message } : { ok: false, message: 'Pengiriman WA dimatikan di pengaturan.' },
    data: out.row
  });
});

/** Simpan absensi manual oleh admin (pengelola absensi). */
r.post('/absensi', auth.guard('sdm'), (req, res) => {
  const b = req.body;
  if (!bolehSemua(req)) {
    return auth.go(res, '/admin/absensi', '', 'Mencatat absensi karyawan lain memerlukan izin “Absensi Semua Karyawan”.');
  }
  if (!b.user_id || !b.tanggal) return auth.go(res, '/admin/absensi', '', 'Karyawan dan tanggal wajib diisi.');
  const masuk = String(b.masuk || '').slice(0, 5);
  const keluar = String(b.keluar || '').slice(0, 5);
  const shift = absensi.jadwalKaryawan(b.user_id, b.tanggal);
  const hitung = shift ? absensi.hitungShift(shift, b.tanggal) : null;
  /* Status manual dihormati; bila `hadir`/`telat` dan jam masuk diisi, telat dihitung ulang. */
  let status = ['hadir', 'telat', 'izin', 'sakit', 'cuti', 'alpha'].includes(b.status) ? b.status : 'hadir';
  let telat = 0;
  if (hitung && masuk && ['hadir', 'telat'].includes(status)) {
    const menitMasuk = absensi.menitDariJam(masuk);
    telat = Math.max(0, (menitMasuk - hitung.masukMenit) - hitung.toleransiMenit);
    status = telat > 0 ? 'telat' : 'hadir';
  }
  db.prepare(`INSERT INTO absensi (user_id, tanggal, masuk, keluar, status, catatan, shift_id, telat_menit, keterangan, sumber)
    VALUES (?,?,?,?,?,?,?,?,?, 'manual')
    ON CONFLICT(user_id, tanggal) DO UPDATE SET masuk=excluded.masuk, keluar=excluded.keluar, status=excluded.status,
      catatan=excluded.catatan, shift_id=excluded.shift_id, telat_menit=excluded.telat_menit,
      keterangan=excluded.keterangan, sumber='manual'`)
    .run(b.user_id, b.tanggal, masuk, keluar, status, b.catatan || '',
      shift ? shift.shift_id : null, telat, telat ? `TELAT ${absensi.teksDurasi(telat)} (dicatat manual)` : '');
  auth.audit(req, 'catat absensi', 'absensi', b.user_id, `${b.tanggal} ${masuk}-${keluar} ${status}`);
  auth.go(res, `/admin/absensi?tanggal=${String(b.tanggal).slice(0, 10)}`, 'Absensi disimpan.');
});

/* ------------------------------------------------------ cuti / izin / lembur */

r.get('/absensi/izin', auth.guard('sdm'), (req, res) => {
  const filter = ['menunggu', 'disetujui', 'ditolak'].includes(String(req.query.status || '')) ? String(req.query.status) : '';
  const jenis = absensi.JENIS_IZIN.includes(String(req.query.jenis || '')) ? String(req.query.jenis) : '';
  const semua = bolehSemua(req);
  const idDiri = idSaya(req);
  let sql = `SELECT i.*, u.nama FROM absensi_izin i JOIN users u ON u.id = i.user_id WHERE 1=1`;
  const params = [];
  /* Tanpa izin “Absensi Semua Karyawan” → hanya pengajuan MILIK SENDIRI. */
  if (!semua) { sql += ' AND i.user_id = ?'; params.push(idDiri); }
  if (filter) { sql += ' AND i.status = ?'; params.push(filter); }
  if (jenis) { sql += ' AND i.jenis = ?'; params.push(jenis); }
  sql += ' ORDER BY (i.status = \'menunggu\') DESC, i.tanggal_mulai DESC LIMIT 300';
  const rows = db.prepare(sql).all(...params);
  const karyawan = karyawanTerlihat(req);
  const hitungStatus = (status) => (semua
    ? db.prepare("SELECT COUNT(*) AS c FROM absensi_izin WHERE status = ?").get(status).c
    : db.prepare("SELECT COUNT(*) AS c FROM absensi_izin WHERE status = ? AND user_id = ?").get(status, idDiri).c);
  const ringkas = {
    menunggu: hitungStatus('menunggu'),
    disetujui: hitungStatus('disetujui'),
    ditolak: hitungStatus('ditolak')
  };

  const body = `${tabs('izin', req)}
  ${ui.flashHtml(res.locals.flash)}
  ${semua ? '' : catatanPribadi(req)}
  ${ui.toolbar(`<form method="get" action="/admin/absensi/izin" class="row" style="gap:8px;flex-wrap:wrap">
      <select class="input" name="status" data-autosubmit>
        <option value="">Semua status</option>
        ${absensi.STATUS_IZIN.map(s => `<option value="${s}"${filter === s ? ' selected' : ''}>${s}</option>`).join('')}
      </select>
      <select class="input" name="jenis" data-autosubmit>
        <option value="">Semua jenis</option>
        ${absensi.JENIS_IZIN.map(j => `<option value="${j}"${jenis === j ? ' selected' : ''}>${j}</option>`).join('')}
      </select>
      <span class="spacer"></span>
      <span class="small muted">${rows.length} pengajuan</span>
    </form>`)}
  <div class="grid-3" style="margin-bottom:18px">
    ${ui.statCard('Menunggu persetujuan', ui.num(ringkas.menunggu), { icon: 'clock', color: '#f59e0b' })}
    ${ui.statCard('Disetujui', ui.num(ringkas.disetujui), { icon: 'check', color: '#22c55e' })}
    ${ui.statCard('Ditolak', ui.num(ringkas.ditolak), { icon: 'x', color: '#ef4444' })}
  </div>
  <div class="grid-3">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('plus', 16)} Ajukan Cuti / Izin / Lembur</h2>
        <p>Pengajuan yang disetujui otomatis dipakai saat menghitung kehadiran</p></div></header>
      <div class="card-body">
        <form method="post" action="/admin/absensi/izin">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="stack">
            ${ui.fld('Karyawan', ui.select('user_id', karyawan.map(u => [u.id, `${u.nama}${u.jabatan ? ' — ' + u.jabatan : ''}`]), '', { required: true, placeholder: 'Pilih karyawan' }))}
            ${ui.fld('Jenis', ui.select('jenis', [['izin', 'Izin'], ['sakit', 'Sakit'], ['cuti', 'Cuti'], ['lembur', 'Lembur']], 'izin'))}
            ${ui.fld('Tanggal mulai', ui.input('tanggal_mulai', waktu.hariIni(), { type: 'date', required: true }))}
            ${ui.fld('Tanggal selesai', ui.input('tanggal_selesai', waktu.hariIni(), { type: 'date', required: true }))}
            ${ui.fld('Jam mulai (lembur)', ui.input('jam_mulai', '', { type: 'time' }), 'Hanya untuk lembur.')}
            ${ui.fld('Jam selesai (lembur)', ui.input('jam_selesai', '', { type: 'time' }), 'Hanya untuk lembur.')}
            ${ui.fld('Alasan / keterangan', ui.textarea('alasan', '', { rows: 2 }))}
            ${semua
    ? ui.fld('Status', ui.select('status', [['menunggu', 'Menunggu'], ['disetujui', 'Disetujui'], ['ditolak', 'Ditolak']], 'disetujui'))
    : ui.fldRaw('Status', `<input class="input" value="Menunggu persetujuan admin" readonly>` , 'Pengajuan dari akun sendiri masuk sebagai “menunggu” dan disetujui oleh pengelola absensi.')}
          </div>
          <button class="btn btn-primary" style="margin-top:14px">${ui.icon('check', 16)} Simpan pengajuan</button>
        </form>
      </div></section>
    <section class="card span-2"><header class="card-head"><div><h2>${ui.icon('list', 16)} Daftar Pengajuan</h2></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Karyawan' }, { label: 'Jenis' }, { label: 'Tanggal' }, { label: 'Alasan' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
    rows.map(x => ({
      cells: [
        { html: `<strong>${ui.esc(x.nama)}</strong>` },
        { html: ui.badge(x.jenis, x.jenis === 'lembur' ? 'violet' : x.jenis === 'sakit' ? 'red' : 'sky') },
        { html: `${ui.tgl(x.tanggal_mulai)}${x.tanggal_selesai !== x.tanggal_mulai ? ` – ${ui.tgl(x.tanggal_selesai)}` : ''}${x.jam_mulai ? `<span class="sub">${ui.esc(x.jam_mulai)}–${ui.esc(x.jam_selesai || '')}</span>` : ''}` },
        { html: `<span class="small">${ui.esc(x.alasan || '-')}</span>` },
        { html: ui.badge(x.status, x.status === 'disetujui' ? 'green' : x.status === 'ditolak' ? 'red' : 'amber') },
        {
          html: `<div class="acts">
            ${semua && x.status === 'menunggu' ? `<form method="post" action="/admin/absensi/izin/${x.id}/status" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act" name="status" value="disetujui" title="Setujui">${ui.icon('check', 15)}</button>
              <button class="act danger" name="status" value="ditolak" title="Tolak">${ui.icon('x', 15)}</button></form>` : ''}
            ${semua ? `<form method="post" action="/admin/absensi/izin/${x.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" data-confirm="Hapus pengajuan ini?" title="Hapus">${ui.icon('trash', 15)}</button></form>` : ''}
          </div>`, cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada pengajuan cuti/izin/lembur.' })}
      </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, {
    title: semua ? 'Cuti / Izin / Lembur' : 'Cuti / Izin / Lembur Saya',
    subtitle: `${rows.length} pengajuan`, body
  }));
});

r.post('/absensi/izin', auth.guard('sdm'), (req, res) => {
  const b = req.body || {};
  /* Tanpa izin “Absensi Semua Karyawan”: pengajuan hanya untuk akun sendiri dan
     statusnya SELALU “menunggu” (tidak bisa menyetujui sendiri). */
  const semua = bolehSemua(req);
  const userId = semua ? util.toInt(b.user_id) : idSaya(req);
  if (!userId) return auth.go(res, '/admin/absensi/izin', '', 'Karyawan wajib dipilih.');
  if (!semua && util.toInt(b.user_id) && util.toInt(b.user_id) !== idSaya(req)) {
    return auth.go(res, '/admin/absensi/izin', '', 'Anda hanya dapat mengajukan cuti/izin untuk akun Anda sendiri.');
  }
  if (!absensi.karyawanAktif().some(u => Number(u.id) === userId)) {
    return auth.go(res, '/admin/absensi/izin', '', 'Karyawan tidak ditemukan / tidak aktif.');
  }
  const jenis = absensi.JENIS_IZIN.includes(String(b.jenis)) ? String(b.jenis) : 'izin';
  const mulai = /^\d{4}-\d{2}-\d{2}$/.test(String(b.tanggal_mulai || '')) ? String(b.tanggal_mulai) : waktu.hariIni();
  const selesai = /^\d{4}-\d{2}-\d{2}$/.test(String(b.tanggal_selesai || '')) ? String(b.tanggal_selesai) : mulai;
  if (selesai < mulai) return auth.go(res, '/admin/absensi/izin', '', 'Tanggal selesai tidak boleh sebelum tanggal mulai.');
  const status = semua && absensi.STATUS_IZIN.includes(String(b.status)) ? String(b.status) : 'menunggu';
  db.prepare(`INSERT INTO absensi_izin (user_id, jenis, tanggal_mulai, tanggal_selesai, jam_mulai, jam_selesai,
      alasan, status, oleh, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(userId, jenis, mulai, selesai, String(b.jam_mulai || '').slice(0, 5), String(b.jam_selesai || '').slice(0, 5),
      String(b.alasan || '').slice(0, 400), status, req.user.nama, new Date().toISOString());
  auth.audit(req, `ajukan ${jenis}`, 'absensi_izin', userId, `${mulai}–${selesai} · ${status}`);
  auth.go(res, '/admin/absensi/izin', `Pengajuan ${jenis} disimpan (${status}).`);
});

r.post('/absensi/izin/:id(\\d+)/status', auth.guard('sdm'), (req, res) => {
  if (!bolehSemua(req)) return auth.go(res, '/admin/absensi/izin', '', 'Menyetujui/menolak pengajuan memerlukan izin “Absensi Semua Karyawan”.');
  const row = db.prepare('SELECT * FROM absensi_izin WHERE id = ?').get(req.params.id);
  if (!row) return auth.go(res, '/admin/absensi/izin', '', 'Pengajuan tidak ditemukan.');
  const status = absensi.STATUS_IZIN.includes(String(req.body.status)) ? String(req.body.status) : 'menunggu';
  db.prepare('UPDATE absensi_izin SET status = ?, oleh = ?, catatan_admin = ? WHERE id = ?')
    .run(status, req.user.nama, String(req.body.catatan_admin || '').slice(0, 300), row.id);
  auth.audit(req, `ubah status ${row.jenis}`, 'absensi_izin', row.id, status);
  auth.go(res, '/admin/absensi/izin', `Pengajuan ${row.jenis} → ${status}.`);
});

r.post('/absensi/izin/:id(\\d+)/hapus', auth.guard('sdm'), (req, res) => {
  if (!bolehSemua(req)) return auth.go(res, '/admin/absensi/izin', '', 'Menghapus pengajuan memerlukan izin “Absensi Semua Karyawan”.');
  const row = db.prepare('SELECT * FROM absensi_izin WHERE id = ?').get(req.params.id);
  if (!row) return auth.go(res, '/admin/absensi/izin', '', 'Pengajuan tidak ditemukan.');
  db.prepare('DELETE FROM absensi_izin WHERE id = ?').run(row.id);
  auth.audit(req, 'hapus pengajuan absensi', 'absensi_izin', row.id, row.jenis);
  auth.go(res, '/admin/absensi/izin', 'Pengajuan dihapus.');
});

/* -------------------------------------------------------------- hari libur */

r.get('/absensi/libur', auth.guard('sdm'), (req, res) => {
  const tahun = /^\d{4}$/.test(String(req.query.tahun || '')) ? String(req.query.tahun) : String(waktu.bagian().tahun);
  const rows = db.prepare(`SELECT * FROM hari_libur WHERE substr(tanggal, 1, 4) = ? OR berulang = 1
    ORDER BY substr(tanggal, 6, 5)`).all(tahun);
  const semua = bolehSemua(req);
  const body = `${tabs('libur', req)}
  ${ui.flashHtml(res.locals.flash)}
  ${semua ? '' : catatanPribadi(req)}
  ${ui.toolbar(`<form method="get" action="/admin/absensi/libur" class="row" style="gap:8px">
      <label class="fb"><span>Tahun</span><input class="input" type="number" name="tahun" value="${ui.esc(tahun)}" style="width:110px" data-autosubmit></label>
      <span class="spacer"></span><span class="small muted">${rows.length} hari libur</span>
    </form>`)}
  <div class="grid-3">
    ${semua ? `<section class="card"><header class="card-head"><div><h2>${ui.icon('calendar', 16)} Tambah Hari Libur</h2></div></header>
      <div class="card-body">
        <form method="post" action="/admin/absensi/libur">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="stack">
            ${ui.fld('Tanggal', ui.input('tanggal', waktu.hariIni(), { type: 'date', required: true }))}
            ${ui.fld('Nama hari libur', ui.input('nama', '', { required: true, placeholder: 'cth. Hari Raya Idul Fitri' }))}
            ${ui.fld('Jenis', ui.select('jenis', [['nasional', 'Libur Nasional'], ['cuti_bersama', 'Cuti Bersama'], ['perusahaan', 'Libur Perusahaan']], 'nasional'))}
            ${ui.fldRaw('Ulang setiap tahun', `<label class="chk"><input type="checkbox" name="berulang" value="1"><span>Ya (mis. 17 Agustus, 25 Desember)</span></label>`)}
            ${ui.fld('Keterangan', ui.input('keterangan', ''))}
          </div>
          <button class="btn btn-primary" style="margin-top:14px">${ui.icon('plus', 16)} Tambah</button>
        </form>
      </div></section>` : ''}
    <section class="card${semua ? ' span-2' : ''}"><header class="card-head"><div><h2>${ui.icon('list', 16)} Hari Libur</h2>
        <p>Tanggal ini dilewati saat menghitung alpha</p></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Tanggal' }, { label: 'Nama' }, { label: 'Jenis' }, { label: 'Berulang' }, { label: 'Keterangan' }, { label: '', cls: 'act-cell' }],
    rows.map(x => ({
      cells: [
        { html: ui.tgl(x.tanggal) },
        { html: `<strong>${ui.esc(x.nama)}</strong>` },
        { html: ui.badge(x.jenis.replace('_', ' '), x.jenis === 'nasional' ? 'red' : x.jenis === 'cuti_bersama' ? 'amber' : 'sky') },
        { html: Number(x.berulang) ? ui.badge('tiap tahun', 'violet') : '<span class="muted small">sekali</span>' },
        { html: `<span class="small">${ui.esc(x.keterangan || '-')}</span>` },
        {
          html: semua ? `<form method="post" action="/admin/absensi/libur/${x.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" data-confirm="Hapus hari libur ${ui.esc(x.nama)}?" title="Hapus">${ui.icon('trash', 15)}</button></form>`
            : '<span class="muted small">—</span>', cls: 'act-cell'
        }
      ]
    })), { empty: 'Belum ada hari libur.' })}
      </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Hari Libur', subtitle: `Tahun ${tahun}`, body }));
});

r.post('/absensi/libur', auth.guard('sdm'), (req, res) => {
  if (!bolehSemua(req)) return auth.go(res, '/admin/absensi/libur', '', 'Menambah hari libur memerlukan izin “Absensi Semua Karyawan”.');
  const b = req.body || {};
  if (!b.nama || !/^\d{4}-\d{2}-\d{2}$/.test(String(b.tanggal || ''))) {
    return auth.go(res, '/admin/absensi/libur', '', 'Tanggal & nama hari libur wajib diisi.');
  }
  const jenis = ['nasional', 'cuti_bersama', 'perusahaan'].includes(String(b.jenis)) ? String(b.jenis) : 'nasional';
  db.prepare('INSERT INTO hari_libur (tanggal, nama, jenis, berulang, keterangan, created_at) VALUES (?,?,?,?,?,?)')
    .run(String(b.tanggal).slice(0, 10), String(b.nama).slice(0, 120), jenis,
      String(b.berulang) === '1' ? 1 : 0, String(b.keterangan || '').slice(0, 200), new Date().toISOString());
  auth.audit(req, 'tambah hari libur', 'hari_libur', null, `${b.tanggal} ${b.nama}`);
  auth.go(res, '/admin/absensi/libur?tahun=' + String(b.tanggal).slice(0, 4), 'Hari libur ditambahkan.');
});

r.post('/absensi/libur/:id(\\d+)/hapus', auth.guard('sdm'), (req, res) => {
  if (!bolehSemua(req)) return auth.go(res, '/admin/absensi/libur', '', 'Menghapus hari libur memerlukan izin “Absensi Semua Karyawan”.');
  const row = db.prepare('SELECT * FROM hari_libur WHERE id = ?').get(req.params.id);
  if (!row) return auth.go(res, '/admin/absensi/libur', '', 'Hari libur tidak ditemukan.');
  db.prepare('DELETE FROM hari_libur WHERE id = ?').run(row.id);
  auth.audit(req, 'hapus hari libur', 'hari_libur', row.id, row.nama);
  auth.go(res, '/admin/absensi/libur?tahun=' + String(row.tanggal).slice(0, 4), 'Hari libur dihapus.');
});

/* ------------------------------------------------------- laporan & performa */

/**
 * Absensi satu bulan yang punya **foto** (masuk/pulang) — dipakai laporan &
 * performa supaya foto yang diunggah karyawan saat absen benar-benar tampil
 * (permintaan #27 & #28), bukan hanya tersimpan di database.
 */
function fotoBulan(bulan, opts = {}) {
  const periode = /^\d{4}-\d{2}$/.test(String(bulan)) ? String(bulan) : waktu.periodeSekarang();
  const params = [periode];
  let sql = `SELECT a.*, u.nama, u.jabatan FROM absensi a JOIN users u ON u.id = a.user_id
    WHERE substr(a.tanggal, 1, 7) = ?
      AND (TRIM(COALESCE(a.foto_masuk,'')) <> '' OR TRIM(COALESCE(a.foto_pulang,'')) <> '')`;
  /* Foto karyawan lain tidak boleh ikut tampil untuk akun yang hanya punya
     izin “Absensi Saya”. */
  if (opts.userId) { sql += ' AND a.user_id = ?'; params.push(Number(opts.userId)); }
  sql += ' ORDER BY a.tanggal DESC, a.id DESC LIMIT 60';
  return db.prepare(sql).all(...params);
}

r.get('/absensi/laporan', auth.guard('sdm'), (req, res) => {
  const bulan = /^\d{4}-\d{2}$/.test(String(req.query.bulan || '')) ? String(req.query.bulan) : waktu.periodeSekarang();
  /* Tanpa “Absensi Semua Karyawan” → laporan hanya memuat baris akun sendiri. */
  const semua = bolehSemua(req);
  const idDiri = idSaya(req);
  const data = absensi.rekapBulan(bulan, semua ? {} : { userId: idDiri });
  if (req.query.export === '1') {
    const foto = fotoBulan(bulan, semua ? {} : { userId: idDiri });
    const petaFoto = new Map();
    for (const f of foto) {
      const k = Number(f.user_id);
      if (!petaFoto.has(k)) petaFoto.set(k, { masuk: '', pulang: '' });
      const isi = petaFoto.get(k);
      if (f.foto_masuk && !isi.masuk) isi.masuk = f.foto_masuk;
      if (f.foto_pulang && !isi.pulang) isi.pulang = f.foto_pulang;
    }
    const header = ['Karyawan', 'Jabatan', 'Hari kerja', 'Hadir', 'Telat', 'Pulang cepat', 'Alpha', 'Izin', 'Sakit', 'Cuti', 'Libur',
      'Total telat (menit)', 'Total lembur (menit)', 'Skor performa', 'Foto absen masuk', 'Foto absen pulang'];
    return util.csv(res, `laporan-absensi-${bulan}.csv`, header,
      [...data.baris.map(b => {
        const f = petaFoto.get(Number(b.id)) || {};
        return [b.nama, b.jabatan, b.hari_kerja, b.hadir, b.telat, b.pulang_cepat, b.alpha,
          b.izin, b.sakit, b.cuti, b.libur, b.telat_menit, b.lembur_menit, b.skor, f.masuk || '', f.pulang || ''];
      }),
      ['TOTAL', '', data.ringkas.hari_kerja, data.ringkas.hadir, data.ringkas.telat, data.ringkas.pulang_cepat,
        data.ringkas.alpha, data.ringkas.izin, data.ringkas.sakit, data.ringkas.cuti, data.ringkas.libur,
        data.ringkas.total_telat_menit, data.ringkas.total_lembur_menit, '', '', '']]);
  }
  const urut = [...data.baris].sort((a, b) => b.skor - a.skor);
  /* Foto absensi (masuk & pulang) — ditampilkan di laporan & performa (#27/#28). */
  const fotoAbsen = fotoBulan(bulan, semua ? {} : { userId: idDiri });
  const fotoTerakhir = new Map();
  for (const f of fotoAbsen) {
    const k = Number(f.user_id);
    if (fotoTerakhir.has(k)) continue;
    fotoTerakhir.set(k, f.foto_pulang || f.foto_masuk || '');
  }
  const kartuFoto = fotoAbsen.length
    ? `<section class="card" style="margin-top:18px" id="foto-absensi">
        <header class="card-head"><div><h2>${ui.icon('eye', 16)} Foto Absensi ${ui.periodeLabel(bulan)}</h2>
          <p>Foto yang diunggah karyawan saat absen masuk/pulang (${fotoAbsen.length} baris terakhir)</p></div>
          <a class="btn btn-ghost btn-sm" href="/admin/absensi?bulan=${ui.esc(bulan)}">${ui.icon('clock', 15)} Halaman absensi</a></header>
        <div class="card-body flush"><div class="foto-grid">${fotoAbsen.map(f => `<figure class="foto-item">
          <div class="foto-pair">
            ${f.foto_masuk ? `<a href="${ui.esc(f.foto_masuk)}" target="_blank" rel="noopener" class="foto-mini">
              <img src="${ui.esc(f.foto_masuk)}" alt="Foto absen masuk ${ui.esc(f.nama)}" loading="lazy"><span>Masuk ${ui.esc(f.masuk || '-')}</span></a>`
    : '<span class="foto-mini kosong"><span>Masuk —</span></span>'}
            ${f.foto_pulang ? `<a href="${ui.esc(f.foto_pulang)}" target="_blank" rel="noopener" class="foto-mini">
              <img src="${ui.esc(f.foto_pulang)}" alt="Foto absen pulang ${ui.esc(f.nama)}" loading="lazy"><span>Pulang ${ui.esc(f.keluar || '-')}</span></a>`
    : '<span class="foto-mini kosong"><span>Pulang —</span></span>'}
          </div>
          <figcaption><strong>${ui.esc(f.nama)}</strong><span class="sub">${ui.esc(ui.tgl(f.tanggal))} · ${ui.esc(f.status || '-')}</span>
            ${f.lokasi_masuk || f.lokasi_pulang ? `<a class="sub" href="https://www.google.com/maps?q=${encodeURIComponent(f.lokasi_pulang || f.lokasi_masuk)}"
              target="_blank" rel="noopener">${ui.icon('map', 12)} Lokasi</a>` : ''}</figcaption>
        </figure>`).join('')}</div></div>
      </section>`
    : `<section class="card" style="margin-top:18px"><header class="card-head"><div><h2>${ui.icon('eye', 16)} Foto Absensi</h2>
        <p>Belum ada foto absensi pada bulan ini</p></div></header>
        <div class="card-body"><p class="small muted" style="margin:0">Foto muncul otomatis setelah karyawan menekan tombol
          <strong>Masuk</strong>/<strong>Pulang</strong> dengan kamera (fitur wajib foto bisa diatur di
          <a href="/admin/absensi/pengaturan">Pengaturan Absensi</a>).</p></div></section>`;
  const body = `${tabs('laporan', req)}
  ${semua ? '' : catatanPribadi(req)}
  ${ui.toolbar(`<form method="get" action="/admin/absensi/laporan" class="row" style="gap:8px;flex-wrap:wrap">
      <label class="fb"><span>Bulan</span><input class="input" type="month" name="bulan" value="${ui.esc(bulan)}" data-autosubmit></label>
      <a class="btn btn-ghost btn-sm" href="/admin/absensi/laporan?bulan=${ui.esc(bulan)}&export=1">${ui.icon('download', 15)} Export CSV</a>
      ${semua ? `<a class="btn btn-ghost btn-sm" href="/admin/absensi/dashboard?bulan=${ui.esc(bulan)}">${ui.icon('chart', 15)} Dashboard</a>` : ''}
      <span class="spacer"></span><span class="small muted">${data.ringkas.karyawan} karyawan · ${data.hari} hari</span>
    </form>`)}
  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Total hadir', ui.num(data.ringkas.hadir), { icon: 'check', color: '#22c55e', foot: `${ui.num(data.ringkas.telat)} telat` })}
    ${ui.statCard('Alpha', ui.num(data.ringkas.alpha), { icon: 'x', color: '#ef4444', foot: 'tanpa absen & tanpa izin' })}
    ${ui.statCard('Izin / Sakit / Cuti', ui.num(data.ringkas.izin + data.ringkas.sakit + data.ringkas.cuti), { icon: 'file', color: '#0ea5e9',
    foot: `${ui.num(data.ringkas.izin)} izin · ${ui.num(data.ringkas.sakit)} sakit · ${ui.num(data.ringkas.cuti)} cuti` })}
    ${ui.statCard('Total lembur', absensi.teksDurasi(data.ringkas.total_lembur_menit), { icon: 'clock', color: '#8b5cf6',
    foot: `telat ${absensi.teksDurasi(data.ringkas.total_telat_menit)}` })}
  </div>
  <section class="card" style="margin-bottom:18px"><header class="card-head"><div><h2>${ui.icon('chart', 16)} Laporan Kehadiran ${ui.periodeLabel(bulan)}</h2>
      <p>Rekap per karyawan — dasar penilaian performa</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Karyawan' }, { label: 'Hari kerja', cls: 'num' }, { label: 'Hadir', cls: 'num' }, { label: 'Telat', cls: 'num' },
    { label: 'Pulang cepat', cls: 'num' }, { label: 'Alpha', cls: 'num' }, { label: 'Izin', cls: 'num' }, { label: 'Sakit', cls: 'num' },
    { label: 'Cuti', cls: 'num' }, { label: 'Lembur', cls: 'num' }, { label: 'Skor', cls: 'num' }],
    urut.map(b => ({
      cells: [
        { html: `<strong>${ui.esc(b.nama)}</strong><span class="sub">${ui.esc(b.jabatan || '-')}</span>` },
        { html: ui.num(b.hari_kerja), cls: 'num' },
        { html: ui.num(b.hadir), cls: 'num' },
        { html: `${ui.num(b.telat)}${b.telat_menit ? `<span class="sub">${absensi.teksDurasi(b.telat_menit)}</span>` : ''}`, cls: 'num' },
        { html: `${ui.num(b.pulang_cepat)}${b.pulang_cepat_menit ? `<span class="sub">${absensi.teksDurasi(b.pulang_cepat_menit)}</span>` : ''}`, cls: 'num' },
        { html: ui.num(b.alpha), cls: 'num' },
        { html: ui.num(b.izin), cls: 'num' },
        { html: ui.num(b.sakit), cls: 'num' },
        { html: ui.num(b.cuti), cls: 'num' },
        { html: b.lembur_menit ? absensi.teksDurasi(b.lembur_menit) : '-', cls: 'num' },
        { html: `<strong style="color:${b.skor >= 90 ? 'var(--ok)' : b.skor >= 75 ? 'var(--warn)' : 'var(--danger)'}">${ui.num(b.skor)}</strong>`, cls: 'num' }
      ]
    })), { empty: 'Belum ada data absensi pada bulan ini.' })}
    </div></section>
  ${kartuFoto}
  <section class="card" style="margin-top:18px"><header class="card-head"><div><h2>${ui.icon('briefcase', 16)} Performa Karyawan</h2>
      <p>Peringkat berdasarkan skor kehadiran (0–100)</p></div></header>
    <div class="card-body">
      ${urut.filter(b => b.total_hari).slice(0, 10).map((b, i) => `<div class="perf-row">
        <span class="perf-rank">${i + 1}</span>
        ${fotoTerakhir.get(Number(b.id)) ? `<a class="perf-foto" href="${ui.esc(fotoTerakhir.get(Number(b.id)))}" target="_blank" rel="noopener"
          title="Foto absensi terakhir ${ui.esc(b.nama)}"><img src="${ui.esc(fotoTerakhir.get(Number(b.id)))}" alt="Foto ${ui.esc(b.nama)}" loading="lazy"></a>`
    : '<span class="perf-foto kosong" title="Belum ada foto absensi">—</span>'}
        <span class="perf-nama"><strong>${ui.esc(b.nama)}</strong><span class="sub">${ui.esc(b.jabatan || '-')}</span></span>
        <span class="perf-bar"><i style="width:${Math.max(2, b.skor)}%;background:${b.skor >= 90 ? 'var(--ok)' : b.skor >= 75 ? 'var(--warn)' : 'var(--danger)'}"></i></span>
        <span class="perf-skor">${ui.num(b.skor)}</span>
      </div>`).join('') || '<p class="muted small">Belum ada data.</p>'}
      <p class="small muted" style="margin:12px 0 0">Skor = persentase kehadiran − penalti telat/pulang cepat + bonus lembur (maks 10).
        Rincian: ${data.baris.length} karyawan, total telat ${absensi.teksDurasi(data.ringkas.total_telat_menit)},
        pulang cepat ${absensi.teksDurasi(data.ringkas.total_pulang_cepat_menit)}.</p>
    </div></section>`;
  res.send(ui.layoutAdmin(res, {
    title: semua ? 'Laporan Absensi' : 'Laporan Kehadiran Saya',
    subtitle: ui.periodeLabel(bulan), body
  }));
});

/* --------------------------------------------------------------- dashboard */

r.get('/absensi/dashboard', auth.guard('sdm'), (req, res) => {
  const bulan = /^\d{4}-\d{2}$/.test(String(req.query.bulan || '')) ? String(req.query.bulan) : waktu.periodeSekarang();
  const semua = bolehSemua(req);
  /* Angka dashboard dihitung dari karyawan yang boleh dilihat (akun sendiri
     bila hanya punya izin “Absensi Saya”). */
  const d = absensi.dashboard(bulan, semua ? {} : { userId: idSaya(req) });
  const maks = Math.max(1, ...d.harian.map(h => h.hadir));
  const body = `${tabs('dashboard', req)}
  ${semua ? '' : catatanPribadi(req)}
  ${ui.toolbar(`<form method="get" action="/admin/absensi/dashboard" class="row" style="gap:8px;flex-wrap:wrap">
      <label class="fb"><span>Bulan</span><input class="input" type="month" name="bulan" value="${ui.esc(bulan)}" data-autosubmit></label>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="/admin/absensi/laporan?bulan=${ui.esc(bulan)}">${ui.icon('file', 15)} Laporan lengkap</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Hadir', ui.num(d.ringkas.hadir + d.ringkas.telat), { icon: 'check', color: '#22c55e', foot: `dari ${ui.num(d.ringkas.karyawan)} karyawan` })}
    ${ui.statCard('Telat', ui.num(d.ringkas.telat), { icon: 'clock', color: '#f59e0b', foot: absensi.teksDurasi(d.ringkas.total_telat_menit) })}
    ${ui.statCard('Pulang cepat', ui.num(d.ringkas.pulang_cepat), { icon: 'logout', color: '#8b5cf6', foot: absensi.teksDurasi(d.ringkas.total_pulang_cepat_menit) })}
    ${ui.statCard('Alpha', ui.num(d.ringkas.alpha), { icon: 'x', color: '#ef4444', foot: 'tanpa absen & tanpa izin' })}
  </div>
  <div class="grid-4" style="margin-bottom:18px">
    ${ui.statCard('Izin', ui.num(d.ringkas.izin), { icon: 'file', color: '#0ea5e9' })}
    ${ui.statCard('Sakit', ui.num(d.ringkas.sakit), { icon: 'warning', color: '#ef4444' })}
    ${ui.statCard('Cuti', ui.num(d.ringkas.cuti), { icon: 'calendar', color: '#14b8a6' })}
    ${ui.statCard('Izin menunggu', ui.num(d.izin_menunggu), { icon: 'bell', color: '#f59e0b', foot: `<a href="/admin/absensi/izin?status=menunggu">tinjau →</a>` })}
  </div>

  <section class="card" style="margin-bottom:18px"><header class="card-head"><div><h2>${ui.icon('chart', 16)} Kehadiran Harian ${ui.periodeLabel(bulan)}</h2>
      <p>Tinggi batang = jumlah karyawan hadir (telat ditandai)</p></div></header>
    <div class="card-body">
      <div class="absen-chart">
        ${d.harian.map(h => `<div class="absen-col" title="${ui.esc(h.tanggal)} · hadir ${h.hadir} · telat ${h.telat} · alpha ${h.alpha}${h.libur ? ' · libur ' + ui.esc(h.nama_libur) : ''}">
          <div class="absen-bar${h.libur ? ' libur' : ''}">
            <i style="height:${Math.round((h.hadir / maks) * 100)}%" class="${h.telat ? 'ada-telat' : ''}"></i>
          </div>
          <span class="absen-tgl">${Number(h.tanggal.slice(8, 10))}</span>
        </div>`).join('')}
      </div>
      <div class="absen-legend small">
        <span><i class="dot" style="background:var(--ok)"></i> Hadir</span>
        <span><i class="dot" style="background:var(--warn)"></i> Ada yang telat</span>
        <span><i class="dot" style="background:var(--line-strong)"></i> Hari libur</span>
      </div>
    </div></section>

  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('list', 16)} Rincian Per Hari</h2></div></header>
      <div class="card-body flush" style="max-height:420px;overflow:auto">
        ${ui.tabel([{ label: 'Tanggal' }, { label: 'Hadir', cls: 'num' }, { label: 'Telat', cls: 'num' }, { label: 'Alpha', cls: 'num' },
    { label: 'Izin', cls: 'num' }, { label: 'Sakit', cls: 'num' }],
    d.harian.filter(h => h.hadir || h.alpha || h.izin || h.sakit || h.libur).map(h => ({
      cells: [
        { html: `${ui.tgl(h.tanggal)}${h.libur ? ` <span class="sub">${ui.esc(h.nama_libur)}</span>` : ''}` },
        { html: ui.num(h.hadir), cls: 'num' }, { html: ui.num(h.telat), cls: 'num' },
        { html: ui.num(h.alpha), cls: 'num' }, { html: ui.num(h.izin), cls: 'num' }, { html: ui.num(h.sakit), cls: 'num' }
      ]
    })), { empty: 'Belum ada data pada bulan ini.' })}
      </div></section>
    <section class="card"><header class="card-head"><div><h2>${ui.icon('briefcase', 16)} Skor Performa</h2></div></header>
      <div class="card-body">
        ${[...d.baris].sort((a, b) => b.skor - a.skor).slice(0, 8).map((b, i) => `<div class="perf-row">
          <span class="perf-rank">${i + 1}</span>
          <span class="perf-nama"><strong>${ui.esc(b.nama)}</strong><span class="sub">hadir ${ui.num(b.hadir)} · telat ${ui.num(b.telat)} · alpha ${ui.num(b.alpha)}</span></span>
          <span class="perf-bar"><i style="width:${Math.max(2, b.skor)}%;background:${b.skor >= 90 ? 'var(--ok)' : b.skor >= 75 ? 'var(--warn)' : 'var(--danger)'}"></i></span>
          <span class="perf-skor">${ui.num(b.skor)}</span>
        </div>`).join('') || '<p class="muted small">Belum ada data.</p>'}
      </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, {
    title: semua ? 'Dashboard Kehadiran' : 'Dashboard Kehadiran Saya',
    subtitle: ui.periodeLabel(bulan), body, wide: true
  }));
});

/* -------------------------------------------------------------- pengaturan */

r.get('/absensi/pengaturan', auth.guard('sdm'), (req, res) => {
  const s = absensi.setelan();
  const tujuan = db.prepare('SELECT kode, nama FROM wa_tujuan WHERE aktif = 1 ORDER BY urutan').all();
  const grup = db.prepare(`SELECT * FROM wa_grup WHERE status = 1 AND TRIM(id_grup) <> '' ORDER BY id`).all();
  const shift = absensi.shiftList({ hanyaAktif: false });
  const body = `${tabs('pengaturan', req)}
  ${ui.flashHtml(res.locals.flash)}
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('send', 16)} WhatsApp Absensi</h2>
        <p>Pengiriman jadwal H-1 &amp; notifikasi absen</p></div></header>
      <div class="card-body">
        <form method="post" action="/admin/absensi/pengaturan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid cols-2">
            ${ui.fld('Modul absensi', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], s.aktif ? '1' : '0'))}
            ${ui.fldRaw('Kirim jadwal otomatis (H-1)', ui.select('auto_kirim', [['1', 'Ya'], ['0', 'Tidak']], s.auto_kirim ? '1' : '0'),
    'Jadwal <strong>hari berikutnya</strong> dikirim otomatis pada jam di samping.')}
            ${ui.fldRaw('Jam kirim jadwal', ui.input('jam_kirim', s.jam_kirim, { type: 'time' }),
    `Zona <strong>${ui.esc(waktu.labelZona())}</strong> — sekarang ${ui.esc(waktu.bagian().jamTeks)}. `
    + 'Jadwal tanggal <strong>5</strong> dikirim pada tanggal <strong>4</strong> pukul jam ini.')}
            ${ui.fld('Grup tujuan', ui.select('tujuan_grup', (tujuan.length ? tujuan : [{ kode: 'absensi', nama: 'Absensi' }]).map(t => [t.kode, `${t.nama} (${t.kode})`]), s.tujuan_grup),
    'Grup WhatsApp yang menerima jadwal & absensi (tujuan pada pengaturan grup).')}
            ${ui.fld('Kirim saat absen MASUK', ui.select('kirim_masuk', [['1', 'Ya'], ['0', 'Tidak']], s.kirim_masuk ? '1' : '0'))}
            ${ui.fld('Kirim saat absen PULANG', ui.select('kirim_pulang', [['1', 'Ya'], ['0', 'Tidak']], s.kirim_pulang ? '1' : '0'))}
            ${ui.fld('Wajib foto saat absen', ui.select('wajib_foto', [['1', 'Ya'], ['0', 'Tidak']], s.wajib_foto ? '1' : '0'),
    'Lokasi (GPS) selalu wajib.')}
            ${ui.fld('Toleransi telat bawaan (menit)', ui.input('toleransi_default', String(s.toleransi_default), { type: 'number', min: 0 }),
    'Dipakai saat shift belum punya toleransi sendiri.')}
          </div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan pengaturan</button></div>
        </form>
        ${grup.length ? '' : `<div class="alert warn" style="margin-top:12px">${ui.icon('warning', 17)}
          <span><strong>Belum ada grup WhatsApp aktif</strong> untuk tujuan <span class="mono">${ui.esc(s.tujuan_grup)}</span> —
            pesan jadwal akan <strong>gagal terkirim</strong> sampai ID grup diisi. Buka
            <a href="/admin/integrasi/whatsapp/template#grup">WhatsApp → Template Pesan → ID Grup WhatsApp</a>,
            isi ID grup (…@g.us) dan setel <strong>Tujuan = ${ui.esc(s.tujuan_grup)}</strong>.</span></div>`}
        <div class="cache-note" style="margin-top:12px">${ui.icon('info', 15)}
          <span>Grup penerima: <strong>${ui.esc(s.tujuan_grup)}</strong> ·
          ${grup.length ? `${grup.length} grup aktif terdaftar` : '<strong>belum ada grup WhatsApp terdaftar</strong>'}.
          Atur ID grup di <a href="/admin/integrasi/whatsapp/template#grup">WhatsApp → Template Pesan → ID Grup</a>,
          lalu setel <strong>Tujuan</strong> grup itu ke <span class="mono">${ui.esc(s.tujuan_grup)}</span>.</span></div>
        <p class="small muted" style="margin:10px 0 0">Terakhir kirim jadwal: ${s.terakhir_jadwal ? ui.waktu(s.terakhir_jadwal) : 'belum pernah'} ·
          Terakhir notifikasi absen: ${s.terakhir_absen ? ui.waktu(s.terakhir_absen) : 'belum pernah'}</p>
      </div></section>
    <section class="card"><header class="card-head"><div><h2>${ui.icon('clock', 16)} Master Shift</h2>
        <p>Tambah/edit/hapus shift di Master Data</p></div>
        <a class="btn btn-sm btn-ghost" href="/admin/master?tabel=shift">${ui.icon('edit', 14)} Kelola</a></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Shift' }, { label: 'Jam masuk' }, { label: 'Jam pulang' }, { label: 'Lintas hari' }, { label: 'Status' }],
    shift.map(s2 => ({
      cells: [
        { html: `<strong>${ui.esc(s2.nama)}</strong><span class="sub mono">${ui.esc(s2.kode)}</span>` },
        { html: ui.esc(s2.jam_masuk) }, { html: ui.esc(s2.jam_pulang) },
        { html: Number(s2.lintas_hari) ? ui.badge('besok', 'violet') : '<span class="muted small">—</span>' },
        { html: Number(s2.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') }
      ]
    })), { empty: 'Belum ada shift.' })}
        <p class="small muted" style="padding:12px 14px 0">Shift dipakai untuk menghitung keterlambatan &amp; batas pulang.
          Absen pulang ditolak sampai jam pulang shift tercapai.</p>
      </div></section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Pengaturan Absensi', subtitle: 'WhatsApp & shift', body }));
});

r.post('/absensi/pengaturan', auth.guard('sdm'), (req, res) => {
  const s = absensi.simpanSetelan(req.body || {});
  auth.audit(req, 'ubah pengaturan absensi', 'settings', null, JSON.stringify(s));
  auth.go(res, '/admin/absensi/pengaturan',
    `Pengaturan absensi disimpan: jadwal otomatis ${s.auto_kirim ? 'aktif' : 'nonaktif'} pukul ${s.jam_kirim}, grup ${s.tujuan_grup}.`);
});

/* ------------------------------------------------------- sinkron alpha manual */

r.post('/absensi/tandai-alpha', auth.guard('sdm'), (req, res) => {
  const out = absensi.tandaiAlpha({ batasHari: util.toInt(req.body.batas_hari, 7) });
  auth.audit(req, 'tandai alpha', 'absensi', null, `${out.jumlah} baris (${out.batas} hari terakhir)`);
  auth.go(res, '/admin/absensi/dashboard',
    out.jumlah ? `${out.jumlah} absensi ALPHA ditandai untuk ${out.batas} hari terakhir.` : 'Tidak ada karyawan yang perlu ditandai alpha.');
});

module.exports = r;

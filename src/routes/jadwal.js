'use strict';

/**
 * Halaman Jadwal Billing: satu tempat untuk semua penjadwal yang dieksekusi
 * aplikasi.
 *
 *   • Schedule generate tagihan  → status, periode prabayar/pascabayar,
 *     metode generate, generate pada tanggal, last generate
 *   • Schedule auto isolir       → status, interval hitung, last usage,
 *     last backup
 *   • Schedule kirim pesan       → per kanal: interval, limit, jam mulai/selesai,
 *     last execute (WhatsApp/Email/SMS/Telecore)
 *
 * Semua nilai "last …" berasal dari eksekusi nyata yang disimpan di tabel
 * `settings` oleh penjadwal (server.js) — tidak ada yang dikarang.
 */

const express = require('express');
const { db, getSetting, setSetting, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const jadwal = require('../lib/jadwal');
const pesanJadwal = require('../lib/pesan-jadwal');
const isolir = require('../lib/isolir');
const backup = require('../lib/backup');
const waktu = require('../lib/waktu');

const r = express.Router();

function kartuGenerate(res, info) {
  const g = info.generate;
  const base = res.locals.base;
  return `<section class="card"><header class="card-head"><div><h2>${ui.icon('flash', 16)} Schedule Generate Tagihan</h2>
    <p>Tagihan dibuat otomatis sesuai periode prabayar &amp; pascabayar</p></div>
    ${g.aktif ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')}</header>
    <div class="card-body">
      <form method="post" action="${base}/admin/billing/jadwal/generate">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid cols-3">
          ${ui.fld('Status', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], g.aktif ? '1' : '0'))}
          ${ui.fld('Periode tagihan prabayar', ui.select('periode_prabayar', Object.entries(jadwal.PERIODE), g.periodePrabayar),
    `Periode yang dipakai layanan prabayar (sekarang: ${g.periodeSekarang.prabayar}).`)}
          ${ui.fld('Periode tagihan pascabayar', ui.select('periode_pascabayar', Object.entries(jadwal.PERIODE), g.periodePascabayar),
      `Periode yang dipakai layanan pascabayar (sekarang: ${g.periodeSekarang.pascabayar}).`)}
          ${ui.fld('Metode generate', ui.select('metode', Object.entries(jadwal.METODE), g.metode),
        'Tanggal: sekali sebulan untuk semua layanan. Jatuh tempo: mengikuti tanggal jatuh tempo tiap layanan.')}
          ${ui.fld('Generate pada tanggal', ui.input('tanggal', g.tanggal, { type: 'number', min: 1, max: 28 }), 'Dipakai metode “Satu tanggal” (1–28).')}
          ${ui.fld('Lead hari (metode jatuh tempo)', ui.input('lead_hari', g.leadHari, { type: 'number', min: 0, max: 30 }),
          '0 = dibuat tepat pada tanggal jatuh tempo; 2 = dua hari lebih awal.')}
          ${ui.fldRaw('Pengingat jatuh tempo', `<div class="mini-box" style="margin:0">
            <strong>${ui.esc(info.pengingat.hari)} hari sebelum jatuh tempo</strong>
            <span class="sub">Terakhir: ${info.pengingat.terakhir ? ui.waktu(info.pengingat.terakhir) : 'belum pernah'}</span>
            <button class="btn btn-ghost btn-sm" style="margin-top:6px" type="submit"
              formaction="${base}/admin/billing/jadwal/pengingat" formnovalidate>
              ${ui.icon('send', 13)} Kirim pengingat sekarang</button>
            </div>`, 'Dikirim ke pelanggan bila kejadian “Pengingat”/“Jatuh Tempo” dicentang di Template Pesan WhatsApp.')}
        </div>
        <div class="form-actions">
          <button class="btn btn-primary btn-sm">${ui.icon('check', 15)} Simpan jadwal generate</button>
          <button class="btn btn-teal btn-sm" type="submit" formaction="${base}/admin/billing/jadwal/generate-jalankan"
            formnovalidate data-confirm="Jalankan generate tagihan sekarang? Tagihan yang sudah ada dilewati (tidak dobel).">
            ${ui.icon('flash', 15)} Generate sekarang</button>
        </div>
      </form>

      <div class="grid-2" style="margin-top:14px">
        <div class="mini-box"><span class="small muted">Last generate</span>
          <strong>${g.terakhir ? ui.waktu(g.terakhir) : 'belum pernah'}</strong>
          <span class="sub">${ui.esc(g.terakhirHasil || '-')}</span></div>
        <div class="mini-box"><span class="small muted">Pratinjau hari ini (${ui.tgl(g.hariIni)})</span>
          ${g.rencana.map(b => `<div class="kv" style="margin:0">
            <span class="k">${b.tipe === 'prabayar' ? 'Prabayar' : 'Pascabayar'} · ${b.periode}</span>
            <span class="v">${ui.num(b.akan_dibuat)} tagihan baru<span class="sub">${ui.num(b.layanan)} layanan · ${ui.num(b.tagihan_periode)} sudah ada</span></span></div>`).join('')}
          <span class="sub">${g.metode === 'jatuh-tempo'
    ? `Hanya layanan dengan jatuh tempo ≤ tanggal ${g.hariTarget}.`
    : (g.bolehJalanOtomatis ? `Otomatis berjalan setelah tanggal ${g.tanggal}.` : `Otomatis baru berjalan pada tanggal ${g.tanggal} (hari ini ${waktu.bagian().tanggal}) — tombol Generate sekarang tetap bisa dipakai.`)}</span></div>
      </div>
      <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
        <span>Layanan berstatus <strong>isolir tetap ditagih</strong> supaya pelanggan bisa membayar dan isolirnya dibuka otomatis.
        Tagihan yang sudah ada pada periode yang sama selalu dilewati (tidak dobel). Setelan ini sama dengan kartu Penjadwalan di halaman
        <a href="${base}/admin/billing/generate">Generate Billing</a>.</span></div>
    </div></section>`;
}

function kartuIsolir(res, info) {
  const i = isolir.ringkas();
  const aktif = getSetting('isolir.jadwal_aktif', '1') === '1';
  return `<section class="card"><header class="card-head"><div><h2>${ui.icon('power', 16)} Schedule Auto Isolir</h2>
    <p>Eksekusi setelah tanggal isolir terlewati</p></div>
    ${aktif ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')}</header>
    <div class="card-body">
      <form method="post" action="${res.locals.base}/admin/billing/jadwal/isolir">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <div class="form-grid cols-3">
          ${ui.fld('Status', ui.select('jadwal_aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], aktif ? '1' : '0'))}
          ${ui.fld('Interval hitung (menit)', ui.input('interval_menit', i.intervalMenit, { type: 'number', min: 1, max: 1440 }),
    'Seberapa sering penjadwal memeriksa tagihan telat.')}
          ${ui.fld('PPP profile isolir', ui.input('profile', i.profil), 'Profil di router saat isolir (contoh: EXPIRED).')}
          ${ui.fld('Buka isolir otomatis saat lunas', ui.select('buka_otomatis', [['1', 'Ya'], ['0', 'Tidak']], i.bukaOtomatis ? '1' : '0'),
      'Profil router dikembalikan ke profil langganan (paket).')}
          ${ui.fld('Backup setelah eksekusi', ui.select('backup', [['1', 'Ya'], ['0', 'Tidak']], i.backupAktif ? '1' : '0'),
        'Snapshot database disimpan ke folder data/backups.')}
        </div>
        <div class="form-actions"><button class="btn btn-primary btn-sm">${ui.icon('check', 15)} Simpan jadwal isolir</button></div>
      </form>
      <div class="grid-2" style="margin-top:14px">
        <div class="mini-box"><span class="small muted">Last usage (terakhir dijalankan)</span>
          <strong>${i.terakhir ? ui.waktu(i.terakhir) : 'belum pernah'}</strong>
          <span class="sub">${ui.esc(i.terakhirHasil || '-')}</span></div>
        <div class="mini-box"><span class="small muted">Last backup</span>
          <strong>${i.lastBackup ? ui.waktu(i.lastBackup) : 'belum ada'}</strong>
          <span class="sub">${ui.esc(i.lastBackupPesan || 'Belum pernah membuat snapshot database.')}</span>
          <form method="post" action="${res.locals.base}/admin/billing/jadwal/backup" style="margin-top:6px">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="btn btn-ghost btn-sm">${ui.icon('download', 14)} Backup sekarang</button>
          </form></div>
      </div>
      <div class="alert info" style="margin-top:12px">${ui.icon('info', 17)}
        <span>Tanggal isolir = jatuh tempo + maks hari isolir pada layanan. Contoh: jatuh tempo 01 November 2026 dengan 0 hari tenggang →
        tanggal isolir 01 November 2026, penjadwal mengeksekusi mulai 02 November 2026.</span></div>
    </div></section>`;
}

function kartuPesan(res, info) {
  const p = info.pesan;
  const kanalLabel = { whatsapp: 'WhatsApp', email: 'Email', sms: 'SMS', telecore: 'Telecore' };
  return `<section class="card" id="pesan"><header class="card-head"><div><h2>${ui.icon('send', 16)} Schedule Kirim Pesan</h2>
    <p>Batas interval, kuota, dan jam kirim per kanal</p></div></header>
    <div class="card-body">
      ${Object.keys(p).map(k => {
    const c = p[k];
    return `<form method="post" action="${res.locals.base}/admin/billing/jadwal/pesan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <input type="hidden" name="kanal" value="${k}">
          <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">${kanalLabel[k]}
            ${c.adaProvider ? '' : '<span class="badge" style="--b-bg:var(--warn-soft);--b-ink:#92400e">provider belum terhubung</span>'}
            ${c.menunggu ? `<span class="badge" style="--b-bg:var(--accent-soft);--b-ink:var(--accent)">${c.menunggu} menunggu</span>` : ''}</h4>
          <div class="form-grid cols-3">
            ${ui.fld('Status', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], c.aktif ? '1' : '0'))}
            ${ui.fld(`${kanalLabel[k]} Interval (menit)`, ui.input('interval_menit', c.intervalMenit, { type: 'number', min: 0, max: 1440 }))}
            ${ui.fld(`${kanalLabel[k]} Limit (pesan)`, ui.input('limit', c.limit, { type: 'number', min: 1 }), 'Maksimal pesan per putaran.')}
            ${ui.fldRaw('Jam mulai', ui.input('jam_mulai', c.jamMulai, { type: 'time' }),
    `Zona <strong>${ui.esc((info.jam || waktu.infoJadwal()).label)}</strong> — sekarang ${ui.esc((info.jam || waktu.infoJadwal()).jam)}.`) }
            ${ui.fldRaw('Jam selesai', ui.input('jam_selesai', c.jamSelesai, { type: 'time' }),
    `Zona <strong>${ui.esc((info.jam || waktu.infoJadwal()).label)}</strong>.`) }
            ${ui.fldRaw('Last execute', `<div class="mini-box" style="margin:0"><strong>${c.terakhir ? ui.waktu(c.terakhir) : 'belum pernah'}</strong>
              <span class="sub">${ui.num(c.terkirim)} terkirim · ${ui.num(c.gagal)} gagal · ${ui.num(c.hariIni)} hari ini</span></div>`)}
          </div>
          <div class="form-actions"><button class="btn btn-ghost btn-sm">${ui.icon('check', 14)} Simpan jadwal ${kanalLabel[k]}</button>
            ${c.adaProvider ? '' : `<span class="small muted">Tanpa provider, pesan kanal ini akan ditandai gagal dengan alasan yang jelas.</span>`}</div>
        </form>`;
  }).join('')}
      <form method="post" action="${res.locals.base}/admin/billing/jadwal/pesan-proses" class="row" style="gap:8px;margin-top:8px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-teal btn-sm">${ui.icon('send', 14)} Proses antrian sekarang</button>
        <span class="small muted">Menghormati jam kirim, interval, dan limit di atas.</span>
      </form>
    </div></section>`;
}

r.get('/billing/jadwal', auth.guard('billing'), (req, res) => {
  const info = jadwal.ringkas();
  const antrian = db.prepare('SELECT * FROM pesan_antrian ORDER BY id DESC LIMIT 15').all();
  const jam = info.jam || waktu.infoJadwal();
  const body = `
  <section class="card" id="jam-aplikasi" style="margin-bottom:16px">
    <header class="card-head"><div><h2>${ui.icon('clock', 16)} Jam Aplikasi</h2>
      <p>Semua penjadwalan memakai jam ini — bukan jam server (UTC)</p></div>
      <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1" data-jam-zona="${ui.esc(jam.zona)}">${ui.esc(jam.zona)}</span></header>
    <div class="card-body">
      <div class="grid-3">
        <div class="mini-box"><strong data-jam-app="${ui.esc(jam.zona)}">${ui.esc(jam.waktu)}</strong>
          <span class="sub">waktu berjalan pada zona aplikasi (${ui.esc(jam.label)})</span></div>
        <div class="mini-box"><strong>${ui.esc(jam.hariIni)}</strong>
          <span class="sub">tanggal “hari ini” yang dipakai jadwal (${ui.esc(jam.jam)} ${ui.esc(jam.label)})</span></div>
        <div class="mini-box"><strong>${ui.esc(jam.serverUtc)}</strong>
          <span class="sub">jam server · selisih ${ui.esc(jam.offsetTeks)} terhadap UTC</span></div>
      </div>
      <div class="alert info" style="margin:12px 0 0">${ui.icon('info', 17)}
        <span>Jam kirim di bawah dibaca pada <strong>zona aplikasi</strong> (${ui.esc(jam.zona)}).
        Ubah zonanya di <a href="${res.locals.base}/admin/layanan?sub=pengaturan">Pengaturan → Zona waktu tampilan</a>
        bila bukan ${ui.esc(jam.label)}. Isi jadwal dengan jam setempat, mis. <span class="mono">08:00–21:00</span> ${ui.esc(jam.label)}.</span></div>
    </div>
  </section>
  <div class="alert info">${ui.icon('info', 17)} Penjadwal berjalan di proses server: generate tagihan &amp; isolir setiap 10 menit,
    pengingat jatuh tempo setiap 10 menit, dan antrian pesan setiap 1 menit. Semua waktu “last …” di bawah adalah eksekusi nyata
    (ditampilkan pada zona ${ui.esc(jam.zona)}).</div>
  <div class="grid-3" style="margin-bottom:20px">
    ${ui.statCard('Generate tagihan', info.generate.aktif ? 'Aktif' : 'Nonaktif', { icon: 'flash', color: '#0ea5e9',
    foot: info.generate.terakhir ? 'terakhir ' + ui.waktu(info.generate.terakhir) : 'belum pernah jalan' })}
    ${ui.statCard('Auto isolir', isolir.ringkas().jadwalAktif ? 'Aktif' : 'Nonaktif', { icon: 'power', color: '#ef4444',
      foot: `${ui.num(isolir.ringkas().siap)} layanan siap diisolir` })}
    ${ui.statCard('Antrian pesan', ui.num(Object.values(info.pesan).reduce((s, c) => s + c.menunggu, 0)), { icon: 'send', color: '#8b5cf6',
        foot: 'menunggu dikirim' })}
  </div>
  ${kartuGenerate(res, info)}
  <div style="height:16px"></div>
  ${kartuIsolir(res, info)}
  <div style="height:16px"></div>
  ${kartuPesan(res, info)}
  <section class="card" style="margin-top:16px"><header class="card-head"><div><h2>Antrian Pesan Terakhir</h2>
    <p>15 baris terakhir — status asli hasil pengiriman</p></div></header><div class="card-body flush">
    ${ui.tabel([{ label: 'Waktu' }, { label: 'Kanal' }, { label: 'Tujuan' }, { label: 'Template' }, { label: 'Status' }, { label: 'Keterangan' }],
    antrian.map(a => ({
      cells: [{ html: ui.waktu(a.dibuat_at) }, { html: ui.badge(a.kanal, 'sky') },
      { html: `<span class="mono small">${ui.esc(a.tujuan)}</span>` },
      { html: `<span class="mono small">${ui.esc(a.kode || '-')}</span>` },
      { html: a.status === 'terkirim' ? ui.badge('terkirim', 'green') : a.status === 'gagal' ? ui.badge('gagal', 'red') : ui.badge('menunggu', 'amber') },
      { html: `<span class="small">${ui.esc(String(a.pesan_error || '').slice(0, 110))}</span>` }]
    })), { empty: 'Belum ada pesan di antrian.' })}
  </div></section>`;
  res.send(ui.layoutAdmin(res, {
    title: 'Jadwal Billing',
    subtitle: 'Generate, isolir & kirim pesan otomatis',
    body,
    script: `<script src="${res.locals.base}/assets/js/jam-aplikasi.js?v=${res.locals.assetVersion}"></script>`
  }));
});

r.post('/billing/jadwal/generate', auth.guard('billing'), (req, res) => {
  const s = jadwal.simpanSetelanGenerate(req.body);
  auth.audit(req, 'ubah jadwal generate', 'settings', null, JSON.stringify(s));
  auth.go(res, '/admin/billing/jadwal',
    `Jadwal generate tagihan disimpan: ${s.aktif ? 'aktif' : 'nonaktif'} · metode ${jadwal.METODE[s.metode]}`
    + ` · tanggal ${s.tanggal} · periode prabayar ${jadwal.PERIODE[s.periodePrabayar].toLowerCase()}`
    + `, pascabayar ${jadwal.PERIODE[s.periodePascabayar].toLowerCase()}.`);
});

r.post('/billing/jadwal/generate-jalankan', auth.guard('billing'), async (req, res) => {
  // Tombol ini berada di form yang sama dengan setelan, jadi setelan yang tampil
  // ikut disimpan lebih dulu — lalu generate dijalankan tanpa menunggu tanggal.
  if (req.body.metode || req.body.aktif != null) jadwal.simpanSetelanGenerate(req.body);
  const out = await jadwal.jalankanGenerate({ actor: req.user.nama, paksa: true });
  auth.audit(req, 'generate tagihan terjadwal', 'tagihan', null, out.pesan);
  const wa = out.wa_terkirim ? ` Notifikasi WhatsApp: ${out.wa_terkirim} terkirim.` : '';
  auth.go(res, '/admin/billing/jadwal', out.pesan + wa);
});

r.post('/billing/jadwal/isolir', auth.guard('billing'), (req, res) => {
  const b = req.body;
  setSetting('isolir.jadwal_aktif', b.jadwal_aktif === '1' ? '1' : '0');
  setSetting('isolir.interval_menit', String(Math.min(1440, Math.max(1, util.toInt(b.interval_menit, 10)))));
  setSetting('isolir.profile', String(b.profile || 'EXPIRED').trim() || 'EXPIRED');
  setSetting('isolir.buka_otomatis', b.buka_otomatis === '0' ? '0' : '1');
  setSetting('isolir.backup', b.backup === '1' ? '1' : '0');
  auth.audit(req, 'ubah jadwal isolir', 'settings', null, 'isolir');
  auth.go(res, '/admin/billing/jadwal', 'Jadwal auto isolir disimpan.');
});

r.post('/billing/jadwal/pesan', auth.guard('billing'), (req, res) => {
  const kanal = String(req.body.kanal || '');
  if (!pesanJadwal.KANAL_NAMA.includes(kanal)) return auth.go(res, '/admin/billing/jadwal', '', 'Kanal tidak dikenal.');
  pesanJadwal.simpanCfg(kanal, req.body);
  auth.audit(req, 'ubah jadwal pesan', 'settings', null, kanal);
  auth.go(res, '/admin/billing/jadwal', `Jadwal kirim ${pesanJadwal.KANAL[kanal].label} disimpan.`);
});

r.post('/billing/jadwal/pesan-proses', auth.guard('billing'), async (req, res) => {
  const hasil = [];
  for (const kanal of pesanJadwal.KANAL_NAMA) {
    const out = await pesanJadwal.proses(kanal);
    if (out.terkirim || out.gagal || out.sisa) hasil.push(`${pesanJadwal.KANAL[kanal].label}: ${out.terkirim} terkirim, ${out.gagal} gagal, ${out.sisa} sisa${out.alasan ? ` (${out.alasan})` : ''}`);
  }
  auth.audit(req, 'proses antrian pesan', 'settings', null, hasil.join(' | ').slice(0, 400));
  auth.go(res, '/admin/billing/jadwal', hasil.length ? 'Antrian diproses — ' + hasil.join(' · ') : 'Antrian kosong / di luar jadwal.');
});

r.post('/billing/jadwal/pengingat', auth.guard('billing'), async (req, res) => {
  const out = await jadwal.kirimPengingat();
  auth.audit(req, 'kirim pengingat jatuh tempo', 'tagihan', null, out.pesan.join(' ') || 'tidak ada tagihan');
  const pesan = out.pesan.length
    ? out.pesan.join(' ')
    : 'Tidak ada tagihan yang perlu diingatkan (tidak ada tagihan pada tanggal pengingat, atau kedua kejadian masih nonaktif).';
  auth.go(res, '/admin/billing/jadwal', pesan);
});

r.post('/billing/jadwal/backup', auth.guard('billing'), async (req, res) => {
  const out = await backup.snapshot('manual', req.user.nama);
  auth.audit(req, 'backup database', 'settings', null, out.message);
  auth.go(res, '/admin/billing/jadwal', out.ok ? out.message : '', out.ok ? '' : out.message);
});

module.exports = r;

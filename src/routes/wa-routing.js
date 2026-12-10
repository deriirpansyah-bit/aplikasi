'use strict';

/**
 * Routing WhatsApp — mengikuti tata letak aplikasi billing referensi:
 *   • kolom kiri  : Jenis Notifikasi  → Akun Whatsapp (per kejadian)
 *   • kolom kanan : Area              → Akun Whatsapp (coverage)
 *   • baris bawah : urutan prioritas pengiriman
 *       1) Akun area (coverage) → 2) Akun per jenis notifikasi → 3) Akun pertama yang aktif
 *
 * Semua pilihan di halaman ini benar-benar dipakai `src/integrations/wa.js`
 * (`routingUntuk()`) saat pesan dikirim: bukan sekadar tampilan.
 * Pilihan "Otomatis / akun aktif pertama" = kosong → routing memakai tujuan akun
 * (Tagihan/Pembayaran/Gangguan/…) lalu akun aktif pertama, seperti sebelumnya.
 */

const express = require('express');
const { db, getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const wa = require('../integrations/wa');

const r = express.Router();

/** Tujuan akun bawaan untuk tiap jenis notifikasi (label "Dipakai" bila Otomatis). */
function tujuanKejadian(key) {
  const row = wa.ROUTING_NOTIF.find(x => x.key === key);
  return row ? row.tujuan : 'pengumuman';
}

function opsiAkun(daftar) {
  return daftar.map(a => [String(a.id), `${a.nama} (${a.nomor || '-'})${Number(a.status) ? '' : ' — nonaktif'}`]);
}

/** Nama sumber routing untuk keterangan kecil di tabel. */
function uis(v) {
  const map = {
    area: 'akun area', notif: 'jenis notifikasi', tujuan: 'tujuan akun',
    semua: 'tujuan semua', pertama: 'akun pertama', paksa: 'mode paksa'
  };
  return map[v] || v;
}

function ringkasRouting() {
  let notif = 0; let area = 0;
  for (const n of wa.ROUTING_NOTIF) if (getSetting(`wa.routing.notif.${n.key}`, '')) notif++;
  for (const a of db.prepare('SELECT id FROM area').all()) if (getSetting(`wa.routing.area.${a.id}`, '')) area++;
  return { notif, area };
}

function halamanRouting(res, opts = {}) {
  const base = res.locals.base;
  const daftar = wa.akunSemua();
  const areas = db.prepare('SELECT * FROM area ORDER BY nama').all();
  const paksa = String(getSetting('wa.routing_mode', 'tujuan')) === 'pertama';
  const ringkas = ringkasRouting();

  const tabs = `<div class="chips" style="margin-bottom:14px">
    <a class="chip" href="${base}/admin/integrasi/whatsapp">${ui.icon('settings', 13)} Pengaturan</a>
    <a class="chip active" href="${base}/admin/integrasi/whatsapp/routing">${ui.icon('plug', 13)} Routing</a>
    <a class="chip" href="${base}/admin/integrasi/log?layanan=whatsapp">${ui.icon('chart', 13)} Health Integrasi</a>
    <a class="chip" href="${base}/admin/integrasi/whatsapp/template">${ui.icon('chat', 13)} Template Pesan</a>
    <a class="chip" href="${base}/admin/integrasi">${ui.icon('arrowRight', 13)} Integrasi lain</a>
  </div>`;

  const barisNotif = wa.ROUTING_NOTIF.map(n => {
    const nilai = String(getSetting(`wa.routing.notif.${n.key}`, '') || '');
    const dipilih = daftar.find(a => String(a.id) === nilai);
    const pakai = wa.routingUntuk(tujuanKejadian(n.key), { kejadian: n.key });
    const catatan = !nilai
      ? `Otomatis → ${pakai.akun ? `${ui.esc(pakai.akun.nama)} (${uis(pakai.sumber)})` : 'belum ada akun aktif'}`
      : (dipilih && !Number(dipilih.status)
        ? 'Akun nonaktif — dilewati, pesan memakai prioritas berikutnya'
        : (pakai.akun ? `→ ${ui.esc(pakai.akun.nama)}` : ''));
    return {
      cells: [
        { html: `<strong>${ui.esc(n.label)}</strong><span class="sub mono">${ui.esc(n.key)}</span>`, cls: 'rt-name' },
        {
          html: `<select class="input" name="notif_${ui.esc(n.key)}" aria-label="Akun untuk ${ui.esc(n.label)}">
            <option value=""${nilai ? '' : ' selected'}>Otomatis / akun aktif pertama</option>
            ${daftar.map(a => `<option value="${a.id}"${String(a.id) === nilai ? ' selected' : ''}>${ui.esc(a.nama)} (${ui.esc(a.nomor || '-')})${Number(a.status) ? '' : ' — nonaktif'}</option>`).join('')}
          </select>${catatan ? `<span class="sub">${catatan}</span>` : ''}`
        }
      ]
    };
  });

  const barisArea = areas.map(a => {
    const nilai = String(getSetting(`wa.routing.area.${a.id}`, '') || '');
    const dipilih = daftar.find(x => String(x.id) === nilai);
    const pakai = wa.routingUntuk(null, { areaId: a.id });
    const catatan = !nilai
      ? (pakai.akun ? `Ikut routing template → ${ui.esc(pakai.akun.nama)}` : 'Ikut routing template')
      : (dipilih && !Number(dipilih.status)
        ? 'Akun nonaktif — dilewati, pesan memakai prioritas berikutnya'
        : (pakai.akun ? `→ ${ui.esc(pakai.akun.nama)}` : ''));
    return {
      cells: [
        { html: `<strong>${ui.esc(a.nama)}</strong><span class="sub mono">${ui.esc(a.kode_area)}</span>`, cls: 'rt-name' },
        {
          html: `<select class="input" name="area_${a.id}" aria-label="Akun untuk area ${ui.esc(a.nama)}">
            <option value=""${nilai ? '' : ' selected'}>Ikuti routing template</option>
            ${daftar.map(x => `<option value="${x.id}"${String(x.id) === nilai ? ' selected' : ''}>${ui.esc(x.nama)} (${ui.esc(x.nomor || '-')})${Number(x.status) ? '' : ' — nonaktif'}</option>`).join('')}
          </select>${catatan ? `<span class="sub">${catatan}</span>` : ''}`
        }
      ]
    };
  });

  const body = `
  ${opts.error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.error)}</span></div>` : ''}
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp">← Kembali ke WhatsApp Gateway</a>
    <span class="small muted">${ui.num(ringkas.notif)} aturan jenis notifikasi · ${ui.num(ringkas.area)} aturan area · ${ui.num(daftar.filter(a => Number(a.status)).length)} akun aktif</span>
  </div>
  ${tabs}

  ${paksa ? `<div class="flash err" style="margin-bottom:14px">${ui.icon('warning', 17)}
    <span><strong>Mode paksa aktif.</strong> Semua pesan memakai akun aktif pertama, sehingga routing di halaman ini diabaikan.
    <form method="post" action="${base}/admin/integrasi/whatsapp/routing/mode" class="inline" style="margin-left:6px">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}">
      <input type="hidden" name="mode" value="tujuan">
      <button class="btn btn-xs btn-primary">Pakai routing halaman ini</button>
    </form></span></div>` : ''}

  ${!daftar.length ? `<div class="flash err" style="margin-bottom:14px">${ui.icon('warning', 17)}
    <span>Belum ada akun WhatsApp. <a href="${base}/admin/integrasi/whatsapp">Tambahkan akun</a> lebih dulu agar routing bisa dipilih.</span></div>` : ''}

  <form method="post" action="${base}/admin/integrasi/whatsapp/routing" id="form-routing">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <div class="grid-2">
      <section class="card routing-card">
        <header class="card-head"><div><h2>${ui.icon('chat', 16)} Jenis Notifikasi</h2>
          <p>Akun pengirim untuk tiap jenis notifikasi.</p></div>
          <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${wa.ROUTING_NOTIF.length} jenis</span></header>
        <div class="card-body" style="padding:0">
          ${ui.tabel([{ label: 'Jenis Notifikasi' }, { label: 'Akun Whatsapp' }], barisNotif,
    { cls: 'compact', empty: 'Belum ada jenis notifikasi.' })}
        </div>
      </section>

      <section class="card routing-card">
        <header class="card-head"><div><h2>${ui.icon('layers', 16)} Area</h2>
          <p>Akun pengirim untuk pelanggan di area (coverage) tertentu.</p></div>
          <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${areas.length} area</span></header>
        <div class="card-body" style="padding:0">
          ${ui.tabel([{ label: 'Area' }, { label: 'Akun Whatsapp' }], barisArea,
      { cls: 'compact', empty: 'Belum ada area. Tambahkan di menu Jaringan → Cakupan Area.' })}
          <div class="routing-note">${ui.icon('info', 14)}
            <span>Area tanpa akun khusus mengikuti routing template (jenis notifikasi → tujuan akun → akun aktif pertama).</span></div>
        </div>
      </section>
    </div>

    <div class="routing-legend">
      <span class="rl-label">${ui.icon('info', 14)} Urutan prioritas pengiriman:</span>
      <span class="rl-step"><span class="rl-num one">1</span> Akun area (coverage)</span>
      <span class="rl-arrow">→</span>
      <span class="rl-step"><span class="rl-num two">2</span> Akun per jenis notifikasi</span>
      <span class="rl-arrow">→</span>
      <span class="rl-step"><span class="rl-num two">3</span> Akun pertama yang aktif</span>
    </div>

    <div class="form-actions" style="margin-top:16px">
      <button class="btn btn-primary">${ui.icon('check', 15)} Simpan routing</button>
      <a class="btn btn-ghost" href="${base}/admin/integrasi/whatsapp">Batal</a>
      <a class="btn btn-ghost" href="${base}/admin/integrasi/whatsapp/template#otomatis">Atur kejadian otomatis</a>
    </div>
  </form>

  <section class="card" style="margin-top:16px">
    <header class="card-head"><div><h2>${ui.icon('refresh', 16)} Kembalikan ke Otomatis</h2>
      <p>Menghapus semua aturan jenis notifikasi & area sekaligus.</p></div></header>
    <div class="card-body">
      <form method="post" action="${base}/admin/integrasi/whatsapp/routing/reset"
        data-confirm="Hapus semua aturan routing WhatsApp dan kembalikan ke otomatis?">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <p class="small muted" style="margin:0 0 10px">Setelah direset, pengiriman kembali memakai routing per <strong>Tujuan</strong> akun
          (Tagihan/Pembayaran/Gangguan/Pasang Baru/Pengumuman) lalu akun aktif pertama.</p>
        <button class="btn btn-danger btn-sm">${ui.icon('trash', 14)} Reset semua aturan routing</button>
      </form>
    </div>
  </section>`;

  return ui.layoutAdmin(res, {
    title: 'Routing WhatsApp',
    subtitle: 'Akun pengirim per jenis notifikasi & per area',
    body
  });
}

/* --------------------------------------------------------------- routes */

r.get('/integrasi/whatsapp/routing', auth.guard('pengaturan'), (req, res) => {
  res.send(halamanRouting(res, { error: req.query.err || '' }));
});

r.post('/integrasi/whatsapp/routing', auth.guard('pengaturan'), (req, res) => {
  const b = req.body;
  const akunAda = new Set(wa.akunSemua().map(a => String(a.id)));
  let ubah = 0;
  let sama = 0;
  for (const n of wa.ROUTING_NOTIF) {
    const kunci = `wa.routing.notif.${n.key}`;
    const v = String(b[`notif_${n.key}`] || '').trim();
    if (v && !akunAda.has(v)) continue; // akun tidak dikenal → jangan disimpan
    if (String(getSetting(kunci, '') || '') === v) sama++; else ubah++;
    setSetting(kunci, v);
  }
  for (const a of db.prepare('SELECT id FROM area').all()) {
    const kunci = `wa.routing.area.${a.id}`;
    const v = String(b[`area_${a.id}`] || '').trim();
    if (v && !akunAda.has(v)) continue;
    if (String(getSetting(kunci, '') || '') === v) sama++; else ubah++;
    setSetting(kunci, v);
  }
  auth.audit(req, 'ubah routing WA', 'settings', null, `${ubah} aturan diubah`);
  auth.go(res, '/admin/integrasi/whatsapp/routing',
    ubah ? `${ubah} aturan routing disimpan${sama ? `, ${sama} tidak berubah` : ''}.`
      : 'Tidak ada perubahan routing (semua pilihan sama dengan tersimpan).');
});

/** Sakelar paksa: semua pesan memakai akun aktif pertama. */
r.post('/integrasi/whatsapp/routing/mode', auth.guard('pengaturan'), (req, res) => {
  const mode = String(req.body.mode) === 'pertama' ? 'pertama' : 'tujuan';
  setSetting('wa.routing_mode', mode);
  auth.audit(req, 'ubah mode routing WA', 'settings', null, mode);
  auth.go(res, '/admin/integrasi/whatsapp/routing',
    mode === 'pertama' ? 'Mode paksa aktif: semua pesan memakai akun aktif pertama.' : 'Routing memakai aturan area & jenis notifikasi.');
});

/** Hapus semua aturan routing (kembali ke otomatis). */
r.post('/integrasi/whatsapp/routing/reset', auth.guard('pengaturan'), (req, res) => {
  for (const n of wa.ROUTING_NOTIF) setSetting(`wa.routing.notif.${n.key}`, '');
  for (const a of db.prepare('SELECT id FROM area').all()) setSetting(`wa.routing.area.${a.id}`, '');
  auth.audit(req, 'reset routing WA', 'settings', null, 'semua aturan routing dihapus');
  auth.go(res, '/admin/integrasi/whatsapp/routing', 'Semua aturan routing dihapus — pengiriman kembali otomatis.');
});

module.exports = { r, halamanRouting, tujuanKejadian };

'use strict';

const express = require('express');
const { db, getSetting, nowISO, nextDoc } = require('../db');
const ui = require('../ui');
const util = require('../lib/util');
const qris = require('../lib/qris');
const pg = require('../integrations/payments');
const winpay = require('../integrations/winpay');
const cms = require('../lib/cms');

const r = express.Router();

/**
 * Gambar header sebuah halaman publik yang diatur di **Setting Website → CMS**
 * (`/admin/situs/cms`). Kosong = tidak dirender (tidak ada kotak kosong).
 */
function gambarCms(res, kode, alt) {
  const url = cms.gambar(kode, 'gambar', res.locals.base);
  if (!url) return '';
  return `<div class="cms-hero"><img src="${ui.esc(url)}" alt="${ui.esc(alt || '')}" loading="lazy"></div>`;
}

/** Opsi layout publik + widget live chat WeaGate (bila aktif). */
function publik(res, title, body, extra = {}) {
  const wa = require('../integrations/wa');
  let widget = null;
  try { widget = wa.widgetAktif(); } catch (e) { widget = null; }
  return ui.layoutPublic(res, {
    title, body, widget, page: extra.page || '', script: extra.script || '',
    css: extra.css || '',
    hero: extra.hero === true
  });
}

/** Master jenis identitas (KTP/SIM/Paspor/…) untuk form pendaftaran publik. */
function jenisIdentitas() {
  return db.prepare('SELECT id, nama FROM jenis_identitas ORDER BY id').all();
}

function paketAktif() {
  return db.prepare('SELECT * FROM paket WHERE aktif = 1 ORDER BY urutan, harga').all();
}

function invoiceData(nomor) {
  const t = db.prepare(`SELECT t.*, p.nama AS pelanggan, p.telepon, p.email, p.alamat, p.kode AS kode_pelanggan,
      l.kode AS kode_layanan, l.auto_isolir, l.maks_hari_isolir, l.isolir_tanggal, l.isolir_mulai, pk.nama AS paket_nama
    FROM tagihan t JOIN pelanggan p ON p.id = t.pelanggan_id
    LEFT JOIN layanan l ON l.id = t.layanan_id LEFT JOIN paket pk ON pk.id = l.paket_id
    WHERE t.nomor = ?`).get(nomor);
  if (!t) return t;
  /* Tanggal isolir mengikuti jadwal layanan (tanggal isolir tetap setiap bulan
     bila diisi admin, atau jatuh tempo + maks hari) — angka yang dipakai
     penjadwal isolir, bukan hitungan terpisah di halaman ini. */
  const isolirLib = require('../lib/isolir');
  t.dasar_isolir = isolirLib.dasarIsolir(t);
  t.tanggal_isolir = Number(t.auto_isolir) === 1 && t.jatuh_tempo
    ? isolirLib.tanggalIsolirLayanan(t, t.jatuh_tempo)
    : '';
  return t;
}

/** Tautan internal aman: path relatif diberi base, URL absolut dibiarkan. */
function tautan(res, link, cadangan = '/') {
  const v = String(link || '').trim() || cadangan;
  if (/^https?:\/\//i.test(v) || v.startsWith('mailto:') || v.startsWith('tel:')) return v;
  const base = res.locals.base || '';
  return `${base}${v.startsWith('/') ? v : `/${v}`}`;
}

/** Empat slot kartu sorotan pada hero (judul, sub, gambar, link). */
function kartuHero() {
  const out = [];
  for (let i = 1; i <= 4; i++) {
    const judul = String(getSetting(`situs.kartu_${i}_judul`, '')).trim();
    const gambar = String(getSetting(`situs.kartu_${i}_gambar`, '')).trim();
    if (!judul && !gambar) continue;
    out.push({
      no: i,
      judul,
      sub: String(getSetting(`situs.kartu_${i}_sub`, '')).trim(),
      gambar,
      link: String(getSetting(`situs.kartu_${i}_link`, '')).trim()
    });
  }
  return out;
}

/**
 * Halaman depan **tampilan marketplace** (mengikuti contoh referensi).
 * Aktif secara bawaan (`situs.market_aktif = 1`); pengaturan teks/banner di
 * Setting Website → Tampilan Website, daftar menu/channel/kota/tab/footer di
 * Setting Website → Konten Website.
 * Bila admin mematikannya, halaman lama (hero) tetap tersedia sebagai cadangan.
 */
function halamanMarket(res) {
  const market = require('../lib/situs-market');
  return market.halaman(res);
}

/** Halaman statis yang dibuat admin (`situs_konten` jenis `halaman`). */
r.get('/halaman/:slug', (req, res) => {
  /* Halaman buatan admin lewat **Halaman Website** (page builder: Ritel,
     Bisnis, Corporate, Paket, Promo, halaman bebas) didahulukan. */
  const halamanLib = require('../lib/situs-halaman');
  const builder = halamanLib.olehSlug(req.params.slug, { aktifSaja: true });
  if (builder) {
    const render = require('../lib/situs-halaman-render');
    const market = require('../lib/situs-market');
    return res.send(market.halaman(res, {
      judul: builder.judul,
      meta: builder.meta || builder.ringkasan || '',
      raw: true,
      body: render.halamanHtml(res, builder, {
        form: { nama: req.query.nama || '', telepon: req.query.telepon || '' }
      })
    }));
  }
  const konten = require('../lib/situs-konten');
  const h = konten.halamanSlug(req.params.slug);
  if (!h || String(h.aktif) !== '1') {
    return res.status(404).send(publik(res, 'Halaman tidak ditemukan',
      `<section class="card"><h3>Halaman tidak ditemukan</h3>
        <p>Alamat <span class="mono">/halaman/${ui.esc(String(req.params.slug || ''))}</span> tidak tersedia.</p>
        <a class="btn btn-primary" href="${res.locals.base}/">Kembali ke beranda</a></section>`));
  }
  const market = require('../lib/situs-market');
  return res.send(market.halaman(res, { judul: h.judul, body: h.isi || '<p>Halaman ini belum diisi.</p>' }));
});

/**
 * Form pesan/minat di halaman buatan admin (`situs_halaman`).
 * Pesan dicatat di `situs_pesan` lalu ditampilkan di
 * Setting Website → Halaman Website → Pesan Masuk.
 */
r.post('/halaman/:slug/pesan', (req, res) => {
  const halamanLib = require('../lib/situs-halaman');
  const render = require('../lib/situs-halaman-render');
  const market = require('../lib/situs-market');
  const h = halamanLib.olehSlug(req.params.slug, { aktifSaja: true });
  if (!h) {
    return res.status(404).send(publik(res, 'Halaman tidak ditemukan',
      '<section class="card"><h3>Halaman tidak ditemukan</h3>'
      + `<a class="btn btn-primary" href="${res.locals.base}/">Kembali ke beranda</a></section>`));
  }
  const out = halamanLib.simpanPesan({ ...req.body, halaman_id: h.id, slug: h.slug }, req.ip);
  if (!out.ok) {
    /* Tampilkan ulang halaman + pesan kesalahan, isian tetap terisi. */
    return res.status(400).send(market.halaman(res, {
      judul: h.judul,
      meta: h.meta || h.ringkasan || '',
      raw: true,
      flash: { ok: '', err: out.message, dup: '' },
      body: render.halamanHtml(res, h, {
        form: { nama: req.body.nama || '', telepon: req.body.telepon || '', email: req.body.email || '', pesan: req.body.pesan || '' }
      })
    }));
  }
  util.logIntegrasi('situs', `pesan halaman ${h.slug}`, 'ok', `${req.body.nama || ''} · ${req.body.telepon || req.body.email || ''}`, '', 0);
  return res.redirect(`${res.locals.base}/halaman/${encodeURIComponent(h.slug)}?ok=${encodeURIComponent(out.message)}#form-pesan`);
});

r.get('/', (req, res) => {
  if (String(getSetting('situs.market_aktif', '1')) === '1') {
    return res.send(halamanMarket(res));
  }
  const paket = paketAktif();
  const area = db.prepare('SELECT * FROM area WHERE publik = 1 AND aktif = 1 ORDER BY nama LIMIT 12').all();
  const jumlahLayanan = db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE status = 'aktif'").get().c;
  const gangguanAktif = db.prepare("SELECT COUNT(*) AS c FROM tiket WHERE kategori <> 'pemasangan' AND status IN ('baru','ditugaskan','diproses')").get().c;
  const kartu = kartuHero();
  const heroAktif = String(getSetting('situs.hero_aktif', '1')) === '1';
  const latar = String(getSetting('situs.hero_latar', '')).trim() || `${res.locals.base}/assets/hero-default.svg`;
  const warna = String(getSetting('situs.hero_warna', '#0f766e'));
  const judul = String(getSetting('situs.hero_judul', 'INTERNET TANPA BATAS'));
  const sub = String(getSetting('situs.hero_sub', ''));
  const ctaTeks = String(getSetting('situs.hero_cta_teks', ''));
  const ctaLink = String(getSetting('situs.hero_cta_link', '/daftar'));
  const cta2Teks = String(getSetting('situs.hero_cta2_teks', ''));
  const cta2Link = String(getSetting('situs.hero_cta2_link', '/cek'));

  // --- slide show gambar (Setting → Desain Website → Slide Show) ---
  const slideAktif = String(getSetting('situs.slide_aktif', '1')) === '1';
  const slideJeda = Math.min(30, Math.max(2, parseInt(getSetting('situs.slide_interval', '5'), 10) || 5));
  const slides = [];
  for (let i = 1; i <= 6; i++) {
    const gambar = String(getSetting(`situs.slide_${i}_gambar`, '') || '').trim();
    const judul = String(getSetting(`situs.slide_${i}_judul`, '') || '').trim();
    const teksSlide = String(getSetting(`situs.slide_${i}_teks`, '') || '').trim();
    const link = String(getSetting(`situs.slide_${i}_link`, '') || '').trim();
    if (!gambar && !judul) continue;
    slides.push({ gambar, judul, teks: teksSlide, link, no: i });
  }
  const slideHtml = (!slideAktif || !slides.length) ? '' : `
    <section class="site-slides" data-slide-interval="${slideJeda * 1000}" aria-roledescription="carousel" aria-label="Galeri gambar">
      <header class="site-section-head site-slides-head">
        <h2>${ui.esc(getSetting('situs.slide_judul', 'Galeri'))}</h2>
        <p>${ui.esc(getSetting('situs.slide_sub', ''))}</p>
      </header>
      <div class="site-slides-view" data-slide-view>
        ${slides.map((sl, idx) => `<article class="site-slide${idx === 0 ? ' is-active' : ''}" data-slide="${idx}" aria-hidden="${idx === 0 ? 'false' : 'true'}">
          ${sl.gambar ? `<img src="${ui.esc(sl.gambar)}" alt="${ui.esc(sl.judul || 'Galeri')}" loading="${idx === 0 ? 'eager' : 'lazy'}">` : '<span class="site-slide-fallback"></span>'}
          <div class="site-slide-shade"></div>
          ${(sl.judul || sl.teks) ? `<div class="site-slide-copy">
            ${sl.judul ? `<h3>${ui.esc(sl.judul)}</h3>` : ''}
            ${sl.teks ? `<p>${ui.esc(sl.teks)}</p>` : ''}
            ${sl.link ? `<a class="site-btn site-btn-sm" href="${ui.esc(tautan(res, sl.link, '/'))}">Selengkapnya</a>` : ''}
          </div>` : ''}
        </article>`).join('')}
        ${slides.length > 1 ? `<button type="button" class="site-round site-slide-nav prev" data-slide-nav="-1" aria-label="Slide sebelumnya">${ui.icon('arrowRight', 16)}</button>
        <button type="button" class="site-round site-slide-nav next" data-slide-nav="1" aria-label="Slide berikutnya">${ui.icon('arrowRight', 16)}</button>
        <div class="site-slide-dots" data-slide-dots>
          ${slides.map((sl, idx) => `<button type="button" class="site-slide-dot${idx === 0 ? ' active' : ''}" data-slide-to="${idx}" aria-label="Slide ${idx + 1}"></button>`).join('')}
        </div>` : ''}
      </div>
    </section>`;

  const hero = !heroAktif ? '' : `
  <section class="site-hero" style="--hero-img:url('${ui.esc(latar)}');--hero-tint:${ui.esc(warna)}">
    <div class="site-hero-shade"></div>
    <div class="site-hero-inner">
      <aside class="site-rail" aria-hidden="true">
        <span class="site-rail-num">${ui.esc(getSetting('situs.hero_nomor', '01'))}</span>
        <span class="site-rail-line"><i class="on"></i></span>
        <span class="site-rail-num dim">0${kartu.length || 1}</span>
      </aside>

      <div class="site-hero-copy">
        <span class="site-kicker">${ui.esc(getSetting('situs.hero_kicker', ''))}</span>
        <h1>${ui.esc(judul)}</h1>
        <p>${ui.esc(sub)}</p>
        <div class="site-hero-cta">
          ${ctaTeks ? `<a class="site-btn" href="${ui.esc(tautan(res, ctaLink))}">${ui.esc(ctaTeks)}
            <span class="site-btn-arrow">${ui.icon('arrowRight', 16)}</span></a>` : ''}
          ${cta2Teks ? `<a class="site-btn-ghost" href="${ui.esc(tautan(res, cta2Link))}">${ui.esc(cta2Teks)}</a>` : ''}
        </div>
        <div class="site-hero-stats">
          <span><strong>${ui.num(jumlahLayanan)}</strong> layanan aktif</span>
          <span><strong>${ui.num(area.length)}</strong> area terlayani</span>
          <span><strong>${ui.num(gangguanAktif)}</strong> gangguan ditangani</span>
        </div>
      </div>

      ${kartu.length ? `<div class="site-cards" id="site-cards">
        ${kartu.map((k, i) => `<a class="site-card" href="${ui.esc(tautan(res, k.link, '/'))}" data-kartu="${i}">
          <div class="site-card-head">
            <div><strong>${ui.esc(k.judul)}</strong>${k.sub ? `<span>${ui.esc(k.sub)}</span>` : ''}</div>
            <span class="site-card-dots" aria-hidden="true">${'<i></i>'.repeat(kartu.length)}</span>
          </div>
          <div class="site-card-media">
            ${k.gambar ? `<img src="${ui.esc(k.gambar)}" alt="${ui.esc(k.judul)}" loading="lazy">`
              : `<span class="site-card-fallback">${ui.icon('wifi', 30)}</span>`}
            <span class="site-card-mark">${ui.icon('bookmark', 15)}</span>
          </div>
        </a>`).join('')}
      </div>` : ''}
    </div>

    <div class="site-hero-foot">
      <div class="site-hero-arrows">
        <button type="button" class="site-round" data-kartu-nav="-1" aria-label="Sebelumnya">${ui.icon('arrowRight', 16)}</button>
        <button type="button" class="site-round flip" data-kartu-nav="1" aria-label="Berikutnya">${ui.icon('arrowRight', 16)}</button>
      </div>
      <div class="site-hero-index">
        <span>${ui.esc(getSetting('situs.hero_nomor', '01'))}</span><i></i><span>0${kartu.length || 1}</span>
      </div>
      <div class="site-hero-greet">${ui.esc(getSetting('situs.hero_sapaan', ''))}</div>
    </div>
  </section>`;

  const body = `
  ${hero}
  ${slideHtml}
  <div class="site-body">
    <section class="site-section">
      <header class="site-section-head">
        <h2>${ui.esc(getSetting('situs.seksi_paket_judul', 'Pilih Paket'))}</h2>
        <p>${ui.esc(getSetting('situs.seksi_paket_sub', ''))}</p>
      </header>
      <div class="site-paket">
        ${paket.length ? paket.map((p, i) => `<article class="site-plan${i === 1 ? ' is-populer' : ''}">
          <div class="site-plan-top">
            <h3>${ui.esc(p.nama)}</h3>
            ${i === 1 ? '<span class="site-tag">Populer</span>' : ''}
          </div>
          <div class="site-plan-price">${ui.rp(p.harga)}<span>/ bulan</span></div>
          <ul>
            <li>${ui.icon('download2', 14)} Download ${ui.num(p.kecepatan_down)} Mbps</li>
            <li>${ui.icon('upload', 14)} Upload ${ui.num(p.kecepatan_up)} Mbps</li>
            <li>${ui.icon('check', 14)} ${ui.esc(p.keterangan || 'Tanpa kuota (unlimited)')}</li>
          </ul>
          <a class="site-btn site-btn-sm" href="${res.locals.base}/daftar?paket=${p.id}">Pilih paket</a>
        </article>`).join('') : ui.emptyState('Paket belum tersedia.')}
      </div>
    </section>

    <section class="site-duo">
      <article class="site-panel">
        <header><h2>${ui.esc(getSetting('situs.seksi_area_judul', 'Cakupan Area'))}</h2>
          <span class="site-chip">${ui.num(area.length)} area</span></header>
        ${String(getSetting('situs.cakupan_aktif', '1')) === '1'
          ? `<a class="site-btn-ghost site-btn-sm" href="${res.locals.base}/cakupan" style="margin-bottom:10px">${ui.icon('map', 14)} Lihat peta cakupan & jaringan terdekat</a>` : ''}
        <div class="site-area-list">
          ${area.length ? area.map(a => `<a class="site-area" href="${res.locals.base}/daftar?area=${a.id}">
            <span class="mono">${ui.esc(a.kode_area)}</span><strong>${ui.esc(a.nama)}</strong>
            <small>${ui.esc(a.alamat || a.keterangan || 'Siap dipasang')}</small></a>`).join('')
      : '<p class="muted small">Cakupan area belum dipublikasikan.</p>'}
        </div>
      </article>
      <article class="site-panel site-panel-help">
        <header><h2>${ui.esc(getSetting('situs.seksi_bantuan_judul', 'Butuh Bantuan?'))}</h2></header>
        <p class="site-help-teks">${ui.esc(getSetting('situs.seksi_bantuan_teks', ''))}</p>
        <div class="site-help-rows">
          <div><span>Telepon</span><strong>${ui.esc(res.locals.situsTelepon || '-')}</strong></div>
          <div><span>Email</span><strong>${ui.esc(getSetting('situs.email') || '-')}</strong></div>
          <div><span>Alamat</span><strong>${ui.esc(res.locals.situsAlamat || '-')}</strong></div>
        </div>
        <div class="site-help-cta">
          <a class="site-btn site-btn-sm" href="${res.locals.base}/status">Status gangguan</a>
          <a class="site-btn-ghost site-btn-sm" href="${res.locals.base}/login">Login admin</a>
        </div>
        <span class="site-help-glow" aria-hidden="true"></span>
      </article>
    </section>
  </div>`;

  const scriptSlideKartu = `
  (function () {
    var wrap = document.getElementById('site-cards');
    if (!wrap) return;
    var cards = Array.prototype.slice.call(wrap.querySelectorAll('.site-card'));
    function langkah() {
      if (!cards.length) return 320;
      var a = cards[0].getBoundingClientRect(), b = cards[1] && cards[1].getBoundingClientRect();
      return b ? Math.max(200, b.left - a.left) : cards[0].offsetWidth + 16;
    }
    wrap.querySelectorAll('[data-kartu]').forEach(function (el, i) {
      el.addEventListener('pointerenter', function () {
        cards.forEach(function (c) { c.classList.remove('is-active'); });
        el.classList.add('is-active');
      });
    });
    Array.prototype.slice.call(document.querySelectorAll('[data-kartu-nav]')).forEach(function (btn) {
      btn.addEventListener('click', function () {
        wrap.scrollBy({ left: langkah() * Number(btn.getAttribute('data-kartu-nav')), behavior: 'smooth' });
      });
    });
    if (cards[0]) cards[0].classList.add('is-active');
  })();
  `;

  const script = `<script src="${res.locals.base}/assets/js/slideshow.js?v=${res.locals.assetVersion}"></script>
  <script>${scriptSlideKartu}</script>`;
  res.send(publik(res, 'Beranda', body, { page: 'beranda', hero: true, script }));
});

/* ---------------------------------------------------------- cek tagihan */

r.get('/cek', (req, res) => {
  const kode = String(req.query.kode || '').trim();
  let hasil = null;
  let tagihan = [];
  // `layanan` harus dideklarasikan di luar blok agar bisa dipakai saat render.
  let layanan = [];
  if (kode) {
    const pel = db.prepare(`SELECT p.*, s.nama AS status_nama FROM pelanggan p LEFT JOIN status_pelanggan s ON s.id = p.status_id
      WHERE p.kode = ? OR p.telepon = ? LIMIT 1`).get(kode, kode);
    if (pel) {
      layanan = db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id WHERE l.pelanggan_id = ?`).all(pel.id);
      tagihan = db.prepare(`SELECT t.*, l.kode AS kode_layanan FROM tagihan t LEFT JOIN layanan l ON l.id = t.layanan_id
        WHERE t.pelanggan_id = ? ORDER BY t.periode DESC LIMIT 24`).all(pel.id);
    } else {
      const lay = db.prepare(`SELECT l.*, p.nama AS pelanggan, p.kode AS kode_pelanggan FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
        WHERE l.kode = ? OR l.pppoe_user = ? LIMIT 1`).get(kode, kode);
      if (lay) {
        pel = { kode: lay.kode_pelanggan, nama: lay.pelanggan };
        layanan = [lay];
        tagihan = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? ORDER BY periode DESC LIMIT 24').all(lay.id);
      }
    }
    hasil = pel || null;
  }
  const body = `
  <div class="card" style="max-width:720px;margin:0 auto 22px">
    <div class="card-body">
      ${gambarCms(res, 'cek', 'Cek tagihan')}
      <h2 style="font-size:18px;margin-bottom:4px">${ui.esc(cms.teks('cek', 'judul'))}</h2>
      <p class="muted small" style="margin-bottom:16px">${ui.esc(cms.teks('cek', 'deskripsi'))}</p>
      <form method="get" class="row" style="gap:8px">
        <input class="input" name="kode" value="${ui.esc(kode)}" placeholder="${ui.esc(cms.teks('cek', 'placeholder'))}" style="flex:1" required>
        <button class="btn btn-primary" type="submit">${ui.icon('search', 16)} ${ui.esc(cms.teks('cek', 'tombol'))}</button>
      </form>
    </div>
  </div>
  ${kode && !hasil ? `<div class="card empty-card"><div class="empty-ico">${ui.icon('search', 28)}</div><h3>${ui.esc(cms.teks('cek', 'kosong_judul'))}</h3>
    <p>Kode <span class="mono">${ui.esc(kode)}</span> tidak terdaftar. ${ui.esc(cms.teks('cek', 'kosong_pesan'))}</p></div>` : ''}
  ${hasil ? `
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>${ui.esc(hasil.nama)}</h2><p class="mono">${ui.esc(hasil.kode)}</p></div>${hasil.status_nama ? ui.badge(hasil.status_nama, 'green') : ''}</header>
      <div class="card-body">
        <div class="kv"><span class="k">Alamat</span><span class="v">${ui.esc(hasil.alamat || '-')}</span></div>
        ${(layanan || []).map(l => `<div class="kv"><span class="k">${ui.esc(l.kode)}</span><span class="v">${ui.esc(l.paket_nama || 'Layanan')} · ${ui.rp(l.tarif)}</span></div>`).join('')}
        <div class="kv"><span class="k">Total tunggakan</span><span class="v">${ui.rp(tagihan.filter(t => t.status !== 'lunas' && t.status !== 'batal').reduce((s, t) => s + (t.total - t.dibayar), 0))}</span></div>
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Riwayat Tagihan</h2></div></header>
      <div class="card-body flush">${ui.tabel([{ label: 'Invoice' }, { label: 'Periode' }, { label: 'Total', cls: 'num' }, { label: 'Status' }, { label: '', cls: 'act-cell' }],
        tagihan.map(t => {
          const sisa = Number(t.total) - Number(t.dibayar || 0);
          return { cells: [
            { html: `<a class="mono" href="${res.locals.base}/invoice/${encodeURIComponent(t.nomor)}">${ui.esc(t.nomor)}</a>` },
            { html: ui.periodeLabel(t.periode) },
            { html: `${ui.rp(t.total)}${Number(t.kode_unik) ? `<span class="sub">termasuk kode unik ${ui.rp(t.kode_unik)}</span>` : ''}`, cls: 'num' },
            { html: ui.statusTagihan(t.status) },
            { html: sisa > 0
              ? `<a class="btn btn-xs btn-primary" href="${res.locals.base}/invoice/${encodeURIComponent(t.nomor)}">${ui.icon('wallet', 13)} Bayar</a>`
              : `<a class="btn btn-xs btn-ghost" href="${res.locals.base}/invoice/${encodeURIComponent(t.nomor)}">${ui.icon('eye', 13)} Lihat</a>`, cls: 'act-cell' }
          ] };
        }), { empty: 'Belum ada tagihan.' })}</div></section>
  </div>` : ''}`;
  res.send(publik(res, 'Cek Tagihan', body, { page: 'cek' }));
});

/* ------------------------------------------------------------- daftar */

/** Ambil koordinat "lat,lng" dari isian form atau tautan Google Maps apa pun. */
function koordinatDari(nilai) {
  const teks = String(nilai || '').trim();
  if (!teks) return '';
  // Normalisasi angka: "-6.917500,107.619100" → "-6.9175,107.6191".
  const rapi = (a, b) => `${Number(a)},${Number(b)}`;
  // 1) sudah berupa "lat,lng"
  let m = /^(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(teks);
  if (m) return rapi(m[1], m[2]);
  // 2) tautan Google Maps: @lat,lng · ?q=lat,lng · !3dLAT!4dLNG · ll=lat,lng · /place/lat,lng
  m = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(teks)
    || /[?&](?:q|ll|daddr)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(teks)
    || /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(teks)
    || /\/place\/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(teks);
  if (m) return rapi(m[1], m[2]);
  return '';
}

/* Blok peta/lokasi yang dipakai form pendaftaran & laporan gangguan.
   Tombol “Bagikan lokasi” memakai GPS perangkat (navigator.geolocation) dan
   mengisi koordinat; pengguna juga boleh menempel tautan Google Maps. */
function blokLokasi(opts = {}) {
  const id = opts.id || 'peta';
  const nilai = String(opts.nilai || '');
  return `<div class="lapor-lokasi" data-lokasi="${ui.esc(id)}">
    <span class="fld-label">${opts.label || 'Lokasi di peta (share lokasi)'}</span>
    <p class="small muted" style="margin:0 0 8px">${opts.hint || 'Klik “Bagikan lokasi saya” agar calon pelanggan mengirim titik peta lokasi pemasangan, atau tempel tautan Google Maps.'}</p>
    <div class="lapor-lokasi-row">
      <button class="btn btn-teal btn-sm" type="button" data-lokasi-ambil>${ui.icon('map', 15)} Bagikan lokasi saya</button>
      <input class="input" name="link_peta" id="f-link_peta_${ui.esc(id)}" placeholder="Tempel tautan Google Maps (opsional)" autocomplete="off">
      <input type="hidden" name="koordinat" id="f-koordinat_${ui.esc(id)}" value="${ui.esc(nilai)}">
      <input type="hidden" name="latitude" id="f-latitude_${ui.esc(id)}">
      <input type="hidden" name="longitude" id="f-longitude_${ui.esc(id)}">
    </div>
    <div class="lapor-lokasi-status small muted" data-lokasi-status>${nilai
      ? `Koordinat terpilih: <a class="mono" href="https://www.google.com/maps?q=${encodeURIComponent(nilai)}" target="_blank" rel="noopener">${ui.esc(nilai)}</a>`
      : 'Lokasi belum dibagikan.'}</div>
    <a class="lapor-lokasi-peta" data-lokasi-link href="${nilai ? `https://www.google.com/maps?q=${encodeURIComponent(nilai)}` : '#'}" target="_blank" rel="noopener"${nilai ? '' : ' hidden'}>${ui.icon('map', 13)} Buka di Google Maps</a>
  </div>`;
}

r.get('/daftar', (req, res) => {
  const body = `<div class="card" style="max-width:820px;margin:0 auto">
    <div class="card-body">
      ${gambarCms(res, 'daftar', 'Daftar pasang baru')}
      <h2 style="font-size:19px;margin-bottom:4px">${ui.esc(cms.teks('daftar', 'judul'))}</h2>
      <p class="muted small" style="margin-bottom:18px">${ui.esc(cms.teks('daftar', 'deskripsi'))}</p>
      <form method="post" action="${res.locals.base}/daftar" id="form-daftar">
        <div class="form-grid">
          ${ui.fld('Nama lengkap', ui.input('nama', req.query.nama || '', { required: true }))}
          ${ui.fld('Jenis identitas', ui.select('jenis_identitas_id', jenisIdentitas()
    .map(j => [j.id, j.nama]), '', { placeholder: 'Pilih jenis identitas' }))}
          ${ui.fld('No. identitas', ui.input('nomor_identitas', '', { placeholder: 'cth. 3204xxxxxxxxxxxx' }), 'Nomor KTP / SIM / paspor sesuai jenis identitas.')}
          ${ui.fld('Nomor WhatsApp', ui.input('telepon', req.query.telepon || '', { required: true, placeholder: '08xx' }))}
          ${ui.fld('Email', ui.input('email', '', { type: 'email' }))}
          ${ui.fld('Paket', ui.select('paket_id', paketAktif().map(p => [p.id, `${p.nama} — ${ui.rp(p.harga)}`]), req.query.paket, { placeholder: 'Pilih paket' }))}
          ${ui.fld('Area', ui.select('area_id', db.prepare('SELECT id, nama FROM area WHERE aktif = 1 ORDER BY nama').all().map(a => [a.id, a.nama]), '', { placeholder: 'Pilih area' }))}
          ${ui.fld('Alamat pemasangan', ui.input('alamat', '', { required: true }), '', 'full')}
          <div class="full">${blokLokasi({ id: 'daftar', label: 'Lokasi pemasangan di peta', nilai: '' })}</div>
          ${ui.fld('Catatan', ui.textarea('catatan', '', { rows: 3, placeholder: 'Patokan lokasi, jam pemasangan, dsb.' }), '', 'full')}
        </div>
        <div class="form-actions"><button class="btn btn-primary" type="submit">${ui.icon('send', 15)} ${ui.esc(cms.teks('daftar', 'tombol'))}</button></div>
      </form>
    </div></div>`;
  res.send(publik(res, 'Pendaftaran', body, { page: 'daftar', script: `<script src="${res.locals.base}/assets/js/lokasi.js?v=${res.locals.assetVersion}"></script>` }));
});

r.post('/daftar', async (req, res) => {
  const { nama, telepon, email, alamat, paket_id, area_id, catatan, koordinat, link_peta,
    nomor_identitas, jenis_identitas_id } = req.body;
  if (!String(nama || '').trim() || !String(telepon || '').trim() || !String(alamat || '').trim()) {
    return authGo(res, '/daftar', '', 'Nama, nomor WhatsApp, dan alamat wajib diisi.');
  }
  const titik = koordinatDari(koordinat) || koordinatDari(link_peta);
  const jenisId = jenis_identitas_id && db.prepare('SELECT id FROM jenis_identitas WHERE id = ?').get(jenis_identitas_id)
    ? Number(jenis_identitas_id) : null;
  const info = db.prepare(`INSERT INTO pendaftar (nama, nomor_identitas, jenis_identitas_id, telepon, email, alamat,
      paket_id, area_id, koordinat, catatan, sumber, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'web', ?)`).run(nama, String(nomor_identitas || '').trim(), jenisId,
    telepon, email || '', alamat, paket_id || null, area_id || null, titik, catatan || '', nowISO());
  db.prepare(`INSERT INTO notifikasi (user_id, judul, isi, jenis, link, created_at) VALUES (NULL, ?, ?, 'info', '/admin/pendaftar', ?)`)
    .run('Pendaftar baru', `${nama} (${telepon}) mendaftar melalui portal publik.${titik ? ` Lokasi: ${titik}` : ''}`, nowISO());

  /* Kirim ke grup WhatsApp tujuan “Pasang Baru” — dipicu oleh tombol
     “Kirim pendaftaran”. Kegagalan kirim TIDAK membatalkan pendaftaran. */
  let pesanGrup = '';
  try {
    const out = await require('../lib/notif').eventPendaftarBaru(info.lastInsertRowid);
    if (out && out.pesan) pesanGrup = out.terkirim ? ' Pendaftaran sudah diteruskan ke grup Pasang Baru.' : '';
    if (out && !out.terkirim && out.message) require('../lib/util').logIntegrasi('notifikasi', 'pendaftar baru (grup)', 'gagal', out.message, '', 0);
  } catch (err) {
    require('../lib/util').logIntegrasi('notifikasi', 'pendaftar baru (grup)', 'gagal', err.message, '', 0);
  }

  const telegram = require('../integrations/telegram');
  if (getSetting('telegram.aktif') === '1' && getSetting('telegram.bot_token')) {
    telegram.send(`<b>Pendaftar baru</b>\n${ui.esc(nama)} · ${ui.esc(telepon)}\n${ui.esc(alamat)}${titik ? `\n${titik}` : ''}`).catch(() => {});
  }
  authGo(res, '/cek', `Terima kasih ${nama}, pendaftaran diterima. Tim kami akan menghubungi ${telepon}.${pesanGrup}`);
});

/* ------------------------------------------------------- lapor gangguan */

/**
 * Pelanggan melaporkan gangguan lewat tautan web (`/lapor`).
 * Laporan langsung menjadi TIKET (kategori gangguan, sumber 'web') dan dikirim
 * ke grup WhatsApp tujuan “Gangguan” (template `lapor_gangguan_grup`).
 */
/**
 * Topik laporan gangguan aktif dari master (`topik_lapor`) dalam bentuk
 * `[[kode, nama], …]` untuk `ui.select`. Bila master kosong, dipakai cadangan
 * agar form publik tetap berfungsi.
 */
const TOPIK_CADANGAN = [
  ['internet-mati', 'Internet mati / tidak bisa konek'], ['lambat', 'Koneksi lambat'],
  ['putus-nyambung', 'Sering putus / tidak stabil'], ['kabel', 'Kabel / perangkat rusak'],
  ['wifi', 'WiFi lemah / tidak terdeteksi'], ['lainnya', 'Lainnya']
];
function topikLaporAktif() {
  try {
    const rows = db.prepare('SELECT kode, nama FROM topik_lapor WHERE aktif = 1 ORDER BY urutan, nama').all();
    if (rows.length) return rows.map(r => [r.kode, r.nama]);
  } catch (e) { /* tabel belum ada */ }
  return TOPIK_CADANGAN;
}

r.get('/lapor', (req, res) => {
  const aktif = String(getSetting('lapor.aktif', '1')) === '1';
  const kode = String(req.query.kode || '').trim();
  const pel = kode
    ? db.prepare(`SELECT p.* FROM pelanggan p WHERE p.kode = ? OR p.telepon = ?
        UNION SELECT p.* FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
        WHERE l.kode = ? OR l.pppoe_user = ? LIMIT 1`).get(kode, kode, kode, kode)
    : null;
  /* Topik laporan bersumber dari Master Data → Topik Lapor Gangguan
     (`topik_lapor`), supaya admin bisa menambah/mengubah/menghapus topik. */
  const KATEGORI_LAPOR = topikLaporAktif();
  const body = `<div class="card" style="max-width:760px;margin:0 auto">
    <div class="card-body">
      ${gambarCms(res, 'lapor', 'Lapor gangguan')}
      <h2 style="font-size:19px;margin-bottom:4px">${ui.esc(cms.teks('lapor', 'judul'))}</h2>
      <p class="muted small" style="margin-bottom:18px">${ui.esc(cms.teks('lapor', 'pesan'))}</p>
      ${!aktif ? `<div class="alert info">${ui.icon('info', 17)}<span>Formulir laporan gangguan sedang dinonaktifkan. Hubungi ${ui.esc(res.locals.situsTelepon || 'layanan pelanggan')}.</span></div>` : `
      <form method="post" action="${res.locals.base}/lapor">
        <div class="form-grid">
          ${ui.fld('Kode layanan / nomor pelanggan / nomor HP', ui.input('kode', kode, { required: true, placeholder: 'cth. ckn00001 atau 08xx' }))}
          ${ui.fld('Nama pelapor', ui.input('nama', pel ? pel.nama : '', { placeholder: 'Nama Anda' }))}
          ${ui.fld('Kategori gangguan', ui.select('kategori_lapor', KATEGORI_LAPOR, 'internet-mati', { required: true }))}
          ${ui.fld('Nomor WhatsApp (opsional)', ui.input('telepon', pel ? pel.telepon : '', { placeholder: '08xx' }))}
          ${ui.fld('Ceritakan gangguan Anda', ui.textarea('deskripsi', '', { rows: 4, placeholder: 'Sejak kapan, gejala yang muncul, lampu indikator perangkat, dsb.' }), '', 'full')}
          <div class="full">${blokLokasi({ id: 'lapor', label: 'Lokasi perangkat (share lokasi, opsional)', nilai: pel ? (pel.koordinat || '') : '',
    hint: 'Bagikan titik lokasi perangkat agar teknisi lebih cepat menemukan lokasi.' })}</div>
        </div>
        <div class="form-actions"><button class="btn btn-primary" type="submit">${ui.icon('send', 15)} ${ui.esc(cms.teks('lapor', 'tombol'))}</button>
          <a class="btn btn-ghost" href="${res.locals.base}/status">Lihat status gangguan</a></div>
      </form>`}
    </div></div>`;
  res.send(publik(res, 'Lapor Gangguan', body, { page: 'lapor', script: `<script src="${res.locals.base}/assets/js/lokasi.js?v=${res.locals.assetVersion}"></script>` }));
});

r.post('/lapor', async (req, res) => {
  if (String(getSetting('lapor.aktif', '1')) !== '1') return authGo(res, '/lapor', '', 'Formulir laporan sedang dinonaktifkan.');
  const kode = String(req.body.kode || '').trim();
  const kategoriLapor = String(req.body.kategori_lapor || 'lainnya');
  const deskripsi = String(req.body.deskripsi || '').trim();
  if (!kode) return authGo(res, '/lapor', '', 'Kode layanan / nomor pelanggan wajib diisi.');
  if (!deskripsi) return authGo(res, '/lapor?kode=' + encodeURIComponent(kode), '', 'Ceritakan gangguan Anda terlebih dahulu.');

  const pel = db.prepare(`SELECT * FROM pelanggan WHERE kode = ? OR telepon = ? LIMIT 1`).get(kode, kode);
  const layanan = pel
    ? db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id LIMIT 1').get(pel.id)
    : db.prepare(`SELECT l.*, p.id AS pid FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
        WHERE l.kode = ? OR l.pppoe_user = ? LIMIT 1`).get(kode, kode);
  const pelangganId = pel ? pel.id : (layanan ? layanan.pelanggan_id || layanan.pid : null);
  if (!pelangganId) return authGo(res, '/lapor', '', `Kode “${kode}” tidak terdaftar. Periksa kembali kode layanan Anda.`);

  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId);
  const topik = db.prepare('SELECT nama FROM topik_lapor WHERE kode = ?').get(kategoriLapor);
  const judul = `${topik ? topik.nama : 'Laporan gangguan'} — ${p.nama}`;
  const titik = koordinatDari(req.body.koordinat) || koordinatDari(req.body.link_peta) || (p.koordinat || '');
  const nomor = nextDoc('TKT', 'tiket', 'nomor');
  const info = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi, prioritas, status,
    sla_jam, created_by, password, created_at, updated_at) VALUES (?,?,?,?, 'web', ?,?,?, 'baru', 24, ?, ?, ?, ?)`).run(
    nomor, pelangganId, layanan ? layanan.id : null, 'gangguan', judul,
    `${deskripsi}${titik ? `\n\nLokasi: ${titik}` : ''}${req.body.telepon ? `\nKontak: ${req.body.telepon}` : ''}`,
    'tinggi', 'Pelanggan (web)', require('../lib/tiket-pasang').passwordTiket(), nowISO(), nowISO());

  db.prepare(`INSERT INTO notifikasi (user_id, judul, isi, jenis, link, created_at) VALUES (NULL, ?, ?, 'gangguan', ?, ?)`)
    .run(`Laporan gangguan ${nomor}`, `${p.nama} melaporkan: ${judul}`, `/admin/tiket/${info.lastInsertRowid}`, nowISO());

  /* Kirim ke grup WhatsApp tujuan “Gangguan” (wajib untuk laporan pelanggan). */
  let pesan = '';
  try {
    const out = await require('../lib/notif').eventLaporGangguan(info.lastInsertRowid);
    if (out && out.terkirim) pesan = ' Laporan sudah diteruskan ke grup teknisi.';
    if (out && !out.terkirim && out.message) require('../lib/util').logIntegrasi('notifikasi', 'lapor gangguan (grup)', 'gagal', out.message, '', 0);
  } catch (err) {
    require('../lib/util').logIntegrasi('notifikasi', 'lapor gangguan (grup)', 'gagal', err.message, '', 0);
  }
  authGo(res, '/status', `Laporan gangguan diterima (no. tiket ${nomor}).${pesan} Teknisi kami akan menghubungi Anda.`);
});

function authGo(res, path, ok, err) {
  const base = res.locals.base || '';
  let url = base + path;
  if (ok) url += (url.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent(ok);
  if (err) url += (url.includes('?') ? '&' : '?') + 'err=' + encodeURIComponent(err);
  return res.redirect(url);
}

/* ------------------------------------------------------------- status */

r.get('/status', (req, res) => {
  const kode = String(req.query.kode || req.query.layanan || '').trim();
  const tiket = db.prepare(`SELECT t.*, a.nama AS area, p.nama AS pelanggan, p.kode AS kode_pelanggan,
      l.kode AS kode_layanan
    FROM tiket t
    LEFT JOIN pelanggan p ON p.id = t.pelanggan_id LEFT JOIN area a ON a.id = p.area_id
    LEFT JOIN layanan l ON l.id = t.layanan_id
    WHERE t.status IN ('baru','ditugaskan','diproses') ORDER BY t.created_at DESC LIMIT 30`).all();

  // Detail tiket per no. layanan / kode pelanggan / no. HP (permintaan #10).
  let milik = [];
  let tidakDitemukan = false;
  if (kode) {
    const pel = db.prepare('SELECT * FROM pelanggan WHERE kode = ? OR telepon = ? LIMIT 1').get(kode, kode);
    const lay = db.prepare('SELECT * FROM layanan WHERE kode = ? OR pppoe_user = ? LIMIT 1').get(kode, kode);
    const pelangganId = pel ? pel.id : (lay ? lay.pelanggan_id : 0);
    if (pelangganId) {
      milik = db.prepare(`SELECT t.*, l.kode AS kode_layanan,
          (SELECT nama FROM users WHERE id = t.assigned_to) AS teknisi
        FROM tiket t LEFT JOIN layanan l ON l.id = t.layanan_id
        WHERE t.pelanggan_id = ? ORDER BY t.created_at DESC LIMIT 20`).all(pelangganId);
    } else {
      tidakDitemukan = true;
    }
  }

  const detailTiket = milik.map(t => `<details class="card tkt-detail" ${milik.length === 1 ? 'open' : ''}>
    <summary class="card-head" style="cursor:pointer">
      <div><h2 style="font-size:14px">${ui.esc(t.nomor)} · ${ui.esc(t.judul)}</h2>
        <p class="small muted">${ui.esc(t.kategori || 'gangguan')} · ${ui.waktu(t.created_at)}</p></div>
      ${ui.statusTiket(t.status)}
    </summary>
    <div class="card-body">
      <div class="kv"><span class="k">No. Layanan</span><span class="v mono">${ui.esc(t.kode_layanan || '-')}</span></div>
      <div class="kv"><span class="k">Keluhan</span><span class="v">${ui.esc(t.deskripsi || '-')}</span></div>
      <div class="kv"><span class="k">Teknisi</span><span class="v">${ui.esc(t.teknisi || 'belum ditugaskan')}</span></div>
      <div class="kv"><span class="k">Status</span><span class="v">${ui.esc(t.status)}</span></div>
      ${t.sla_jam ? `<div class="kv"><span class="k">SLA</span><span class="v">${ui.num(t.sla_jam)} jam</span></div>` : ''}
      ${t.resolved_at ? `<div class="kv"><span class="k">Selesai</span><span class="v">${ui.waktu(t.resolved_at)}</span></div>` : ''}
    </div>
  </details>`).join('');

  const body = `<div class="card"><div class="card-head"><div><h2>${ui.esc(cms.teks('status', 'judul'))}</h2><p>${ui.esc(cms.teks('status', 'sub'))}</p></div>
    ${ui.badge(tiket.length + ' aktif', tiket.length ? 'amber' : 'green')}</div>
    ${gambarCms(res, 'status', 'Status gangguan') ? `<div class="card-body" style="padding-bottom:0">${gambarCms(res, 'status', 'Status gangguan')}</div>` : ''}
    <div class="card-body">
      <form method="get" action="${res.locals.base}/status" class="row" style="gap:8px;margin-bottom:12px">
        <input class="input" name="kode" value="${ui.esc(kode)}" placeholder="${ui.esc(cms.teks('status', 'placeholder'))}" style="flex:1">
        <button class="btn btn-primary" type="submit">${ui.icon('search', 15)} ${ui.esc(cms.teks('status', 'tombol'))}</button>
      </form>
      ${tidakDitemukan ? `<div class="flash err">${ui.icon('warning', 17)}<span>No. layanan <span class="mono">${ui.esc(kode)}</span> tidak ditemukan.</span></div>` : ''}
      ${kode && milik.length ? `<h4 class="small muted" style="text-transform:uppercase;margin-bottom:8px">Detail tiket untuk ${ui.esc(kode)}</h4>${detailTiket}` : ''}
      ${kode && !tidakDitemukan && !milik.length ? `<div class="alert info">${ui.icon('check', 17)}<span>Tidak ada tiket untuk <span class="mono">${ui.esc(kode)}</span>. 🎉</span></div>` : ''}
    </div>
    <div class="card-body flush">${ui.tabel([{ label: 'Tiket' }, { label: 'Gangguan' }, { label: 'Layanan' }, { label: 'Area' }, { label: 'Status' }, { label: 'Dilaporkan' }],
      tiket.map(t => ({ cells: [
        { html: `<span class="mono">${ui.esc(t.nomor)}</span>` }, { html: ui.esc(t.judul) },
        { html: `<a class="mono small" href="${res.locals.base}/status?kode=${encodeURIComponent(t.kode_layanan || t.kode_pelanggan || '')}">${ui.esc(t.kode_layanan || '-')}</a>` },
        { html: ui.esc(t.area || '-') },
        { html: ui.statusTiket(t.status) }, { html: ui.waktu(t.created_at) }
      ] })), { empty: 'Tidak ada gangguan aktif saat ini. 🎉' })}</div></div>
    <p class="small muted" style="text-align:center">Laporkan gangguan melalui nomor ${ui.esc(res.locals.situsTelepon || 'layanan pelanggan')}.</p>`;
  res.send(publik(res, 'Status Gangguan', body, { page: 'status' }));
});

/* ------------------------------------------------------------ invoice */

/**
 * Format tanggal-waktu pada zona waktu yang dipakai aplikasi (`situs.timezone`,
 * default Asia/Jakarta). Dipakai untuk masa berlaku Virtual Account: server
 * berjalan pada UTC, jadi `ui.waktu()` akan menampilkan jam UTC (selisih 7 jam
 * dari WIB) dan pelanggan bisa salah membaca batas akhir pembayaran.
 */
function waktuZona(value) {
  const d = new Date(value);
  if (isNaN(d.getTime())) return String(value || '');
  const tz = String(getSetting('situs.timezone', 'Asia/Jakarta') || 'Asia/Jakarta');
  const label = tz === 'Asia/Jakarta' ? ' WIB' : tz === 'Asia/Makassar' ? ' WITA' : tz === 'Asia/Jayapura' ? ' WIT' : ` ${tz}`;
  try {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: tz, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    }).format(d) + label;
  } catch (e) { return ui.waktu(value); }
}

function renderInvoice(res, trx, extra = '') {
  const qrisAktif = getSetting('qris.aktif') === '1' && qris.looksValid(getSetting('qris.payload'));
  const sisa = trx.total - (trx.dibayar || 0);
  /* Transaksi online yang sudah dibuat (Winpay SNAP: QRIS / Virtual Account). */
  const meta = pg.parseMeta(trx.pg_meta);
  const vaAktif = sisa > 0 && meta.jenis === 'va' && meta.va;
  /* Modern Retail (Indomaret/Alfamart/Fastpay): hasilnya **kode bayar** tunai
     di gerai, bukan nomor rekening — teks & tombolnya dibedakan. */
  const retailAktif = sisa > 0 && meta.jenis === 'retail' && meta.va;
  const kodeAktif = vaAktif || retailAktif;
  const vaKedaluwarsa = kodeAktif && meta.expiredAt ? (Date.parse(meta.expiredAt) || 0) < Date.now() : false;
  const labelChannel = winpay.vaChannelLabel(meta.channel);
  /* QRIS dinamis dari Winpay: TAMPILKAN di invoice (gambar QR + masa berlaku),
     jangan melempar pelanggan ke halaman gambar milik Winpay — dulu tombol bayar
     redirect ke `qrUrl` sehingga pelanggan keluar dari invoice (dan bisa gagal
     bila halaman vendor lambat/blokir). */
  const qrisTrxAktif = sisa > 0 && meta.jenis === 'qris' && (meta.qrUrl || meta.qrContent);
  const qrisKedaluwarsa = qrisTrxAktif && meta.expiredAt ? (Date.parse(meta.expiredAt) || 0) < Date.now() : false;
  const blokQrisTrx = !qrisTrxAktif ? '' : `<div class="va-box" style="margin-top:18px;padding:16px;border:1px solid #c7d2fe;border-radius:12px;background:#eef2ff;text-align:center">
      <h5 style="font-size:11px;letter-spacing:.06em;color:#4338ca;text-transform:uppercase;margin:0 0 6px">QRIS — scan untuk membayar</h5>
      ${meta.qrUrl
    ? `<img src="${ui.esc(meta.qrUrl)}" alt="QRIS ${ui.esc(trx.nomor)}" style="width:220px;height:220px;background:#fff;border-radius:10px;padding:6px">`
    : `<div style="background:#fff;border-radius:10px;padding:10px;display:inline-block">
        <img src="${res.locals.base}/invoice/${encodeURIComponent(trx.nomor)}/pg-qris.png" alt="QRIS ${ui.esc(trx.nomor)}" style="width:220px;height:220px">
      </div>`}
      <p style="font-size:12px;color:#4338ca;margin:8px 0 0">
        Nominal <strong>${ui.rp(sisa)}</strong>${meta.expiredAt ? ` · berlaku sampai ${waktuZona(meta.expiredAt)}` : ''}
        ${qrisKedaluwarsa ? ' · <strong>sudah kedaluwarsa, buat ulang</strong>' : ''}</p>
      <p style="font-size:11px;color:#4b5563;margin:6px 0 0">Scan dengan aplikasi bank / e-wallet apa pun yang mendukung QRIS.
        Status otomatis diperbarui setelah pembayaran diteruskan ke Winpay.</p>
      <form method="post" action="${res.locals.base}/invoice/${encodeURIComponent(trx.nomor)}/cek-status" style="margin-top:10px">
        <button class="btn btn-primary btn-sm" type="submit">Cek status pembayaran</button>
      </form>
    </div>`;
  const blokVa = !kodeAktif ? '' : `<div class="va-box" style="margin-top:18px;padding:16px;border:1px solid #c7d2fe;border-radius:12px;background:#eef2ff;text-align:center">
      <h5 style="font-size:11px;letter-spacing:.06em;color:#4338ca;text-transform:uppercase;margin:0 0 6px">${retailAktif ? `Kode Bayar ${ui.esc(labelChannel)}` : `Virtual Account ${ui.esc(labelChannel)}`}</h5>
      <div class="mono" style="font-size:22px;font-weight:800;letter-spacing:.04em;color:#1e1b4b">${ui.esc(meta.va)}</div>
      <p style="font-size:12px;color:#4338ca;margin:6px 0 0">
        a/n ${ui.esc(meta.nama || trx.pelanggan)} · ${retailAktif
    ? `bayar <strong>TUNAI tepat ${ui.rp(sisa)}</strong> di kasir ${ui.esc(labelChannel)}`
    : `transfer <strong>tepat ${ui.rp(sisa)}</strong>`}
        ${meta.expiredAt ? ` sebelum ${waktuZona(meta.expiredAt)}` : ''}
        ${vaKedaluwarsa ? ' · <strong>sudah kedaluwarsa, buat ulang</strong>' : ''}</p>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:10px">
        <button type="button" class="btn btn-ghost btn-sm" data-copy="${ui.esc(meta.va)}">Salin ${retailAktif ? 'kode bayar' : 'nomor VA'}</button>
        <form method="post" action="${res.locals.base}/invoice/${encodeURIComponent(trx.nomor)}/cek-status">
          <button class="btn btn-primary btn-sm" type="submit">Cek status pembayaran</button>
        </form>
      </div>
      <p style="font-size:11px;color:#4b5563;margin:8px 0 0">
        ${retailAktif
    ? 'Tunjukkan kode bayar di kasir gerai. Status otomatis diperbarui setelah gerai meneruskan pembayaran ke Winpay.'
    : 'Sudah transfer? Status otomatis diperbarui setelah bank meneruskan pembayaran ke Winpay'} (biasanya &lt; 1 menit).
        Tombol di atas menanyakan status langsung ke Winpay.</p>
    </div>`;
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Invoice ${ui.esc(trx.nomor)}</title>${ui.themeInit()}
  <link rel="stylesheet" href="${res.locals.base}/assets/css/app.css?v=${res.locals.assetVersion}"></head>
  <body style="padding:24px;background:var(--bg)">
  <div class="no-print" style="max-width:820px;margin:0 auto 14px;display:flex;gap:8px;align-items:center">
    <a class="btn btn-ghost btn-sm" href="${res.locals.base}/cek">← Cek tagihan lain</a>
    <span class="spacer"></span>
    <button class="btn btn-primary btn-sm" data-print>${ui.icon('printer', 15)} Cetak</button>
  </div>
  <div class="invoice-sheet" style="background:#fff;color:#0f172a">
    <div class="inv-head">
      ${ui.kopInvoice()}
      <div class="inv-title"><div class="big">${ui.esc(cms.teks('invoice', 'judul'))}</div>
        <div class="mono" style="font-size:13px">${ui.esc(trx.nomor)}</div>
        <div style="font-size:12px;margin-top:4px">${ui.statusTagihan(trx.status)}</div></div>
    </div>
    <div class="inv-meta">
      <div><h5>Ditagihkan kepada</h5><strong>${ui.esc(trx.pelanggan)}</strong><br>
        <span class="mono">${ui.esc(trx.kode_pelanggan || '')}</span><br>${ui.esc(trx.alamat || '')}<br>${ui.esc(trx.telepon || '')}</div>
      <div><h5>Detail</h5>
        <div class="ic-row"><span>Layanan</span><span class="mono">${ui.esc(trx.kode_layanan || '-')}</span></div>
        <div class="ic-row"><span>Paket</span><span>${ui.esc(trx.paket_nama || '-')}</span></div>
        <div class="ic-row"><span>Periode</span><span>${ui.periodeLabel(trx.periode)}</span></div>
        <div class="ic-row"><span>Jatuh tempo</span><span>${ui.tgl(trx.jatuh_tempo)}</span></div>
        <div class="ic-row"><span>Tanggal isolir</span><span>${trx.tanggal_isolir ? ui.tgl(trx.tanggal_isolir) : '-'}</span></div></div>
    </div>
    <table><thead><tr><th>Deskripsi</th><th style="text-align:right">Jumlah</th></tr></thead><tbody>
      <tr><td>Langganan internet periode ${ui.periodeLabel(trx.periode)}</td><td style="text-align:right">${ui.rp(trx.jumlah)}</td></tr>
      <tr><td>PPN</td><td style="text-align:right">${ui.rp(trx.pajak || 0)}</td></tr>
      ${trx.biaya_admin ? `<tr><td>Biaya admin</td><td style="text-align:right">${ui.rp(trx.biaya_admin)}</td></tr>` : ''}
      ${trx.diskon ? `<tr><td>Diskon</td><td style="text-align:right">-${ui.rp(trx.diskon)}</td></tr>` : ''}
      ${trx.denda ? `<tr><td>Denda keterlambatan</td><td style="text-align:right">${ui.rp(trx.denda)}</td></tr>` : ''}
      ${Number(trx.kode_unik) ? `<tr><td>Kode unik</td><td style="text-align:right">${ui.rp(trx.kode_unik)}</td></tr>` : ''}
    </tbody></table>
    <div class="totals">
      <div><span>Total</span><strong>${ui.rp(trx.total)}</strong></div>
      <div><span>Dibayar</span><span>${ui.rp(trx.dibayar || 0)}</span></div>
      <div class="grand"><span>Sisa tagihan</span><span>${ui.rp(sisa)}</span></div>
    </div>
    ${cms.teks('invoice', 'catatan') ? `<p style="font-size:11.5px;color:#64748b;margin:10px 0 0;border-top:1px dashed #e2e8f0;padding-top:8px">
      ${ui.esc(cms.teks('invoice', 'catatan'))}</p>` : ''}
    ${Number(trx.kode_unik) && sisa > 0 ? `<p style="font-size:11.5px;color:#64748b;margin:8px 0 0">
      Total sudah termasuk <strong>kode unik ${ui.rp(trx.kode_unik)}</strong> — transfer <strong>tepat</strong>
      sampai 3 digit terakhir agar pembayaran otomatis tercatat.</p>` : ''}
    ${sisa > 0 && qrisAktif ? `<div style="text-align:center;margin-top:18px"><h5 style="font-size:11px;letter-spacing:.06em;color:#64748b;text-transform:uppercase">Bayar dengan QRIS</h5>
      <img src="${res.locals.base}/invoice/${encodeURIComponent(trx.nomor)}/qris.png" alt="QRIS ${ui.esc(trx.nomor)}" style="width:200px;height:200px">
      <p style="font-size:11px;color:#64748b">Scan dengan aplikasi bank / e-wallet apa pun yang mendukung QRIS.</p></div>` : ''}
    ${sisa > 0 && pg.isConfigured() && getSetting('pg.aktif') === '1' ? (() => {
      const k = pg.konfig();
      const win = k && k.vendor === 'winpay';
      /* Pilihan pertama QRIS dinamis (kalau akun Winpay belum mendukung QRIS,
         checkout otomatis jatuh ke Virtual Account — jadi pelanggan tidak
         pernah mentok hanya karena produk QRIS belum aktif). */
      /* Dikelompokkan: QRIS · Transfer bank (Virtual Account) · Bayar tunai di
         gerai (Indomaret/Alfamart/Fastpay). Semua channel didukung endpoint yang
         sama, jadi pelanggan bisa memilih bank mana pun. */
      const bankOpts = winpay.VA_CHANNEL.filter(c => (c.jenis || 'bank') === 'bank');
      const retailOpts = winpay.VA_CHANNEL.filter(c => c.jenis === 'retail');
      /* eWallet & Kartu Kredit (endpoint debit/payment-host-to-host): pelanggan
         diarahkan ke halaman pembayaran Winpay/e-wallet. */
      const kartuOpts = winpay.DEBIT_CHANNEL.filter(c => c.jenis === 'kartu');
      const ewalletOpts = winpay.DEBIT_CHANNEL.filter(c => c.jenis === 'ewallet');
      const channelDefault = win ? (winpay.debitChannel(k.bank) || winpay.vaChannel(k.bank) || 'QRIS') : '';
      return `<div style="text-align:center;margin-top:16px" class="no-print">
      <form method="post" action="${res.locals.base}/invoice/${encodeURIComponent(trx.nomor)}/bayar">
        ${win ? `<div class="fld" style="max-width:240px;margin:0 auto 10px;text-align:left">
          <label for="f-channel">Metode / bank pembayaran</label>
          <select name="channel" id="f-channel">
            <option value="QRIS"${channelDefault === 'QRIS' ? ' selected' : ''}>QRIS (QR dinamis — scan bank/e-wallet)</option>
            <optgroup label="Kartu Kredit / Debit">
              ${kartuOpts.map(c => `<option value="${c.kode}"${c.kode === channelDefault ? ' selected' : ''}>${ui.esc(c.nama)}</option>`).join('')}
            </optgroup>
            <optgroup label="eWallet (dompet digital)">
              ${ewalletOpts.map(c => `<option value="${c.kode}"${c.kode === channelDefault ? ' selected' : ''}>${ui.esc(c.nama)}</option>`).join('')}
            </optgroup>
            <optgroup label="Transfer Bank (Virtual Account)">
              ${bankOpts.map(c => `<option value="${c.kode}"${c.kode === channelDefault ? ' selected' : ''}>${ui.esc(c.nama)}</option>`).join('')}
            </optgroup>
            <optgroup label="Bayar Tunai di Gerai">
              ${retailOpts.map(c => `<option value="${c.kode}"${c.kode === channelDefault ? ' selected' : ''}>${ui.esc(c.nama)}</option>`).join('')}
            </optgroup>
          </select></div>` : ''}
        <button class="btn btn-primary" type="submit">${win ? 'Bayar sekarang (Winpay)' : `Bayar online (${ui.esc(pg.PROVIDERS[k ? k.vendor : ''] || 'Payment Gateway')})`}</button>
      </form>
      <p style="font-size:11px;color:#64748b;margin:6px 0 0">
        ${win ? 'QR / nomor Virtual Account / kode bayar gerai muncul di halaman ini setelah tombol ditekan. '
        + 'Bila metode yang Anda pilih belum aktif di akun merchant, sistem otomatis memakai metode lain yang aktif.'
        : 'Anda akan diarahkan ke halaman pembayaran gateway.'}</p>
    </div>`;
    })() : ''}
    ${blokQrisTrx}
    ${blokVa}
    <div class="inv-sign"><div><div class="line">Pelanggan</div></div><div><div class="line">Admin</div></div></div>
    ${extra}
  </div>
  <script src="${res.locals.base}/assets/js/app.js?v=${res.locals.assetVersion}"></script>
  </body></html>`;
}

r.get('/invoice/:nomor', (req, res) => {
  const trx = invoiceData(req.params.nomor);
  if (!trx) return res.status(404).send(publik(res, 'Invoice', `<div class="card empty-card"><h3>Invoice tidak ditemukan</h3><p>Periksa kembali nomor invoice Anda.</p></div>`, { page: 'invoice' }));
  let extra = '';
  if (req.query.ok) extra = `<p style="color:#0d9488;font-weight:700;text-align:center;margin-top:14px">${ui.esc(req.query.ok)}</p>`;
  if (req.query.err) extra = `<p style="color:#e11d48;font-weight:700;text-align:center;margin-top:14px">${ui.esc(req.query.err)}</p>`;
  res.send(renderInvoice(res, trx, extra));
});

/**
 * Gambar QRIS dinamis dari **Winpay** (dibuat dari `qrContent` transaksi) bila
 * `qrUrl` vendor tidak dipakai. Dipakai blok QRIS pada invoice.
 */
r.get('/invoice/:nomor/pg-qris.png', async (req, res) => {
  const trx = invoiceData(req.params.nomor);
  if (!trx) return res.status(404).end();
  const meta = pg.parseMeta(trx.pg_meta);
  if (!meta.qrContent) return res.status(404).send('Transaksi ini tidak punya qrContent.');
  try {
    const buf = await require('qrcode').toBuffer(String(meta.qrContent), {
      type: 'png', width: 480, margin: 2, errorCorrectionLevel: 'M'
    });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  } catch (err) {
    res.status(400).send('QR tidak valid: ' + err.message);
  }
});

r.get('/invoice/:nomor/qris.png', async (req, res) => {
  const trx = invoiceData(req.params.nomor);
  if (!trx) return res.status(404).end();
  const payload = getSetting('qris.payload');
  try {
    const dyn = qris.dynamic(payload, Math.max(0, trx.total - (trx.dibayar || 0)));
    const buf = await require('qrcode').toBuffer(dyn, { type: 'png', width: 480, margin: 2, errorCorrectionLevel: 'M' });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  } catch (err) {
    res.status(400).send('QRIS tidak valid: ' + err.message);
  }
});

r.post('/invoice/:nomor/bayar', async (req, res) => {
  const trx = invoiceData(req.params.nomor);
  if (!trx) return res.redirect(res.locals.base + '/cek?err=' + encodeURIComponent('Invoice tidak ditemukan.'));
  const sisa = trx.total - (trx.dibayar || 0);
  if (sisa <= 0) return res.redirect(`${res.locals.base}/invoice/${encodeURIComponent(trx.nomor)}?ok=` + encodeURIComponent('Tagihan sudah lunas.'));
  const kembali = `${res.locals.base}/invoice/${encodeURIComponent(trx.nomor)}`;
  try {
    // Origin publik request ini dipakai untuk callback/success URL gateway supaya
    // tidak bergantung pada `situs.website` yang bisa berisi domain lain.
    const origin = `${String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim()}://${req.get('host')}${res.locals.base || ''}`;
    const channel = String((req.body && req.body.channel) || '').trim();
    const charge = await pg.createCharge({
      nomor: trx.nomor, total: sisa, origin, channel,
      pelanggan: { nama: trx.pelanggan, email: trx.email, telepon: trx.telepon },
      deskripsi: `Internet ${trx.paket_nama || ''} periode ${ui.periodeLabel(trx.periode)}`
    });
    if (!charge.ok) return res.redirect(`${kembali}?err=` + encodeURIComponent(charge.message));
    db.prepare('UPDATE tagihan SET pg_provider = ?, pg_ref = ?, pg_meta = ? WHERE id = ?')
      .run(charge.provider, String(charge.contractId || charge.ref || ''), pg.metaJson(charge.meta || {}), trx.id);
    /* QRIS Winpay: QR ditampilkan langsung di invoice (blok QRIS), jadi JANGAN
       melempar pelanggan ke halaman gambar vendor. Gateway lain (Xendit/Midtrans/
       Tripay) tetap diarahkan ke halaman pembayaran mereka. */
    if (charge.jenis !== 'qris' && charge.url) return res.redirect(charge.url);
    /* Virtual Account: nomornya ditampilkan pada halaman invoice (dari pg_meta),
       jadi pelanggan tidak perlu diarahkan ke halaman lain. */
    const extra = charge.jenis === 'debit'
      ? `${charge.message || 'Pembayaran dibuat.'} Anda akan diarahkan ke halaman pembayaran Winpay.`
      : (charge.jenis === 'va' || charge.jenis === 'retail')
      ? `${charge.message || `${charge.jenis === 'retail' ? 'Kode bayar' : 'Virtual Account'} ${charge.va_label || charge.va_channel} dibuat.`} `
        + `${charge.jenis === 'retail' ? 'Kode bayar' : 'Nomor VA'}: ${charge.va} — ${charge.jenis === 'retail'
          ? `bayar TUNAI tepat ${ui.rp(sisa)} di kasir.` : `transfer tepat ${ui.rp(sisa)}.`}`
      : (charge.jenis === 'qris'
        ? `QRIS dibuat — scan QR di bawah untuk membayar ${ui.rp(sisa)}.`
        : (charge.qr ? 'QR pembayaran dibuat.' : 'Transaksi dibuat.'));
    res.redirect(`${kembali}?ok=` + encodeURIComponent(extra));
  } catch (err) {
    res.redirect(`${kembali}?err=` + encodeURIComponent(err.message));
  }
});

/**
 * “Cek status pembayaran” pada invoice publik: tanyakan langsung ke Winpay
 * (VA `transfer-va/status` / QRIS `qr-mpm-query`). Bila vendor menyatakan
 * lunas, pembayaran dicatat lewat jalur yang sama dengan webhook
 * (`pg.lunasiTagihan`) sehingga kas, isolir, dan notifikasi tetap konsisten.
 */
r.post('/invoice/:nomor/cek-status', async (req, res) => {
  const trx = invoiceData(req.params.nomor);
  const kembali = trx ? `${res.locals.base}/invoice/${encodeURIComponent(trx.nomor)}` : `${res.locals.base}/cek`;
  if (!trx) return res.redirect(kembali + '?err=' + encodeURIComponent('Invoice tidak ditemukan.'));
  if (trx.total - (trx.dibayar || 0) <= 0) {
    return res.redirect(kembali + '?ok=' + encodeURIComponent('Tagihan sudah lunas.'));
  }
  try {
    const cek = await pg.cekPembayaran(trx);
    if (!cek.ok && !cek.paid) {
      return res.redirect(kembali + '?err=' + encodeURIComponent(cek.message || 'Status pembayaran belum bisa dibaca.'));
    }
    if (!cek.paid) {
      return res.redirect(kembali + '?err=' + encodeURIComponent(cek.message || 'Pembayaran belum diterima.'));
    }
    const out = await pg.lunasiTagihan(trx, {
      provider: trx.pg_provider, orderId: String(pg.parseMeta(trx.pg_meta).trxId || trx.nomor),
      amount: cek.amount || (trx.total - trx.dibayar), cara: cek.jenis || 'api', label: `cek status ${trx.pg_provider}`
    });
    if (!out.ok) return res.redirect(kembali + '?err=' + encodeURIComponent(out.message || 'Pembayaran diterima tetapi gagal dicatat.'));
    res.redirect(kembali + '?ok=' + encodeURIComponent('Pembayaran diterima — tagihan sudah lunas. Terima kasih!'));
  } catch (err) {
    res.redirect(kembali + '?err=' + encodeURIComponent(err.message));
  }
});

/* ------------------------------------------------- peta cakupan area */

/**
 * Halaman publik **Peta Cakupan Area**.
 *
 * Menampilkan lokasi area (dengan radius cakupan), fider, ODC, dan ODP di
 * peta Leaflet. Pengunjung bisa menekan “Deteksi lokasi saya” — titik GPS
 * dikirim ke `GET /cakupan/cari` yang menghitung **jaringan terdekat**
 * (jarak garis lurus) memakai `lib/cakupan` + `lib/jarak`.
 */
function halamanCakupan(req, res) {
  const cakupan = require('../lib/cakupan');
  const s = cakupan.setelan();
  if (!s.aktif) {
    return res.status(404).send(publik(res, 'Cakupan Area', `<div class="card empty-card"><div class="empty-ico">${ui.icon('map', 28)}</div>
      <h3>Peta cakupan belum dipublikasikan</h3><p>Halaman ini belum diaktifkan oleh admin. Silakan hubungi layanan pelanggan.</p>
      <a class="btn btn-primary" href="${res.locals.base}/daftar">Daftar layanan</a></div>`, { page: 'cakupan' }));
  }
  const d = cakupan.data();
  const semuaArea = db.prepare('SELECT id, nama, kode_area FROM area WHERE aktif = 1 ORDER BY nama').all();
  const jumlahTitik = d.area.length + d.fider.length + d.odc.length + d.odp.length;
  const qArea = String(req.query.area || '');
  const dataJs = {
    base: res.locals.base,
    setelan: s,
    area: d.area, fider: d.fider, odc: d.odc, odp: d.odp,
    areaDipilih: qArea
  };

  const body = `
  ${gambarCms(res, 'cakupan', 'Cakupan area')}
  <div class="cov-head">
    <div class="cov-head-copy">
      <span class="cov-kicker">${ui.icon('map', 14)} Jaringan &amp; cakupan layanan</span>
      <h2>${ui.esc(cms.teks('cakupan', 'judul', s.judul))}</h2>
      <p>${ui.esc(cms.teks('cakupan', 'sub', s.sub))}</p>
    </div>
    <div class="cov-head-aksi">
      <label class="cov-area">
        <span>Area</span>
        <select class="input" id="cov-area">
          <option value="">Semua area</option>
          ${semuaArea.map(a => `<option value="${a.id}"${String(qArea) === String(a.id) ? ' selected' : ''}>${ui.esc(a.nama)}${a.kode_area ? ` (${ui.esc(a.kode_area)})` : ''}</option>`).join('')}
        </select>
      </label>
      <button class="btn btn-primary" type="button" id="cov-lokasi"${s.deteksi ? '' : ' hidden'}>${ui.icon('map', 16)} Deteksi lokasi saya</button>
      <button class="btn btn-ghost" type="button" id="cov-ulang">${ui.icon('refresh', 16)} Pusatkan peta</button>
    </div>
  </div>

  <div class="cov-grid">
    <section class="card cov-map-card">
      <div id="cakupan-map" class="cov-map" role="application" aria-label="Peta cakupan area"></div>
      <div class="cov-map-info">
        <span class="cov-chip">${ui.num(d.area.length)} area</span>
        <span class="cov-chip">${ui.num(d.fider.length)} fider</span>
        <span class="cov-chip">${ui.num(d.odc.length)} ODC</span>
        <span class="cov-chip">${ui.num(d.odp.length)} ODP</span>
        <span class="spacer"></span>
        <span class="small muted">Klik peta untuk memeriksa lokasi itu</span>
      </div>
      ${jumlahTitik ? '' : `<div class="alert warn" style="margin:0">${ui.icon('warning', 17)}
        <span>Belum ada titik jaringan yang berkoordinat. Admin dapat mengisi koordinat di menu Area / Fider / ODC &amp; ODP.</span></div>`}
    </section>

    <aside class="cov-side">
      <section class="card">
        <header class="card-head"><div><h2>${ui.icon('signal', 16)} ${ui.esc(cms.teks('cakupan', 'judul_terdekat'))}</h2>
          <p>Hasil deteksi lokasi Anda</p></div></header>
        <div class="card-body">
          <div id="cov-hasil" class="cov-hasil" data-kosong="1">
            <p class="small muted" style="margin:0">Tekan <strong>Deteksi lokasi saya</strong> (atau klik peta) untuk melihat ODP/ODC/fider terdekat beserta jaraknya.</p>
          </div>
          <form method="get" class="cov-manual" id="cov-form-manual">
            <label class="fld"><span class="fld-label">Atau masukkan koordinat</span>
              <input class="input" name="titik" id="cov-titik" placeholder="cth. -7.2175,107.9023" autocomplete="off"></label>
            <button class="btn btn-ghost btn-sm" type="submit">${ui.icon('search', 15)} Cari</button>
          </form>
          <p class="small muted" id="cov-status" aria-live="polite"></p>
        </div>
      </section>
      <section class="card">
        <header class="card-head"><div><h2>${ui.icon('layers', 16)} ${ui.esc(cms.teks('cakupan', 'judul_layer'))}</h2></div></header>
        <div class="card-body cov-layer">
          <label class="chk"><input type="checkbox" data-cov-layer="area"${s.layer.area ? ' checked' : ''}><span>Area &amp; radius cakupan</span></label>
          <label class="chk"><input type="checkbox" data-cov-layer="fider"${s.layer.fider ? ' checked' : ''}><span>Fider</span></label>
          <label class="chk"><input type="checkbox" data-cov-layer="odc"${s.layer.odc ? ' checked' : ''}><span>ODC</span></label>
          <label class="chk"><input type="checkbox" data-cov-layer="odp"${s.layer.odp ? ' checked' : ''}><span>ODP</span></label>
          <label class="chk"><input type="checkbox" data-cov-layer="label"${s.label ? ' checked' : ''}><span>Label kode</span></label>
          <div class="cov-legend small">
            <span><i class="dot" style="background:#0ea5e9"></i> Area</span>
            <span><i class="dot" style="background:#8b5cf6"></i> Fider</span>
            <span><i class="dot" style="background:#f59e0b"></i> ODC</span>
            <span><i class="dot" style="background:#14b8a6"></i> ODP</span>
            <span><i class="dot" style="background:#ef4444"></i> Lokasi Anda</span>
          </div>
        </div>
      </section>
      <section class="card cov-cta">
        <div class="card-body">
          <h3>Siap pasang internet?</h3>
          <p class="small muted">Area Anda sudah terjangkau jaringan kami? Daftar sekarang dan tim kami akan memeriksa ketersediaan ODP terdekat.</p>
          <a class="btn btn-primary btn-block" href="${res.locals.base}/daftar${qArea ? `?area=${encodeURIComponent(qArea)}` : ''}">${ui.icon('wifi', 16)} Daftar layanan</a>
        </div>
      </section>
    </aside>
  </div>`;

  const script = `<script>window.CAKUPAN = ${JSON.stringify(dataJs).replace(/<\//g, '<\\/')};</script>
  <script src="${res.locals.base}/assets/vendor/leaflet.js?v=1.9.4"></script>
  <script src="${res.locals.base}/assets/js/cakupan.js?v=${res.locals.assetVersion}"></script>`;
  res.send(publik(res, 'Cakupan Area', body, {
    page: 'cakupan',
    css: `<link rel="stylesheet" href="${res.locals.base}/assets/vendor/leaflet.css?v=1.9.4">`,
    script
  }));
}

r.get(['/cakupan', '/peta-cakupan'], halamanCakupan);

/** Deteksi lokasi → jaringan terdekat (JSON). */
r.get('/cakupan/cari', (req, res) => {
  const cakupan = require('../lib/cakupan');
  const s = cakupan.setelan();
  if (!s.aktif) return res.status(404).json({ ok: false, message: 'Peta cakupan belum diaktifkan.' });
  const titik = req.query.lat != null && req.query.lng != null
    ? `${req.query.lat},${req.query.lng}`
    : String(req.query.titik || '');
  const out = cakupan.terdekat(titik, {
    area_id: req.query.area || '',
    limit: req.query.limit || 5
  });
  return res.status(out.ok ? 200 : 400).json(out);
});

module.exports = r;

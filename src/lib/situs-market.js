'use strict';

/**
 * **Website publik** (halaman depan) — mengikuti contoh tampilan penyedia
 * internet grand retail:
 *
 *   1. bar atas (tab Residensial/Apartemen/Bisnis + tautan cepat + pil “ID”)
 *   2. header (logo · menu · kotak “Cek Lokasi” · tombol langganan) + garis emas
 *   3. **banner besar** (slide show gambar, tombol ← →, titik navigasi)
 *   4. baris **ikon layanan cepat** (Internet, Streaming, TV, Gamer, Promo, …)
 *   5. seksi paket (tab kategori, sub-tab filter, kartu paket, geser →)
 *   5b. seksi **Promo** (kartu promo dari Halaman Website jenis `promo`)
 *   6. seksi **Cara Berlangganan** (3 langkah, latar kuning)
 *   7. pita channel TV & pita kota, syarat & ketentuan, seksi hiburan
 *   8. footer 4 kolom + tombol WhatsApp mengambang
 *
 * SEMUA isinya diambil dari database & pengaturan — tidak ada teks yang
 * di-hardcode di sini kecuali sebagai nilai cadangan:
 *   • banner / ikon cepat / langkah / menu / channel / kota / tab / footer /
 *     legal / halaman → tabel `situs_konten` (lib/situs-konten.js), dikelola di
 *     Setting Website → Konten Website
 *   • judul, banner, tombol, nomor WhatsApp → settings `situs.market_*`
 *     (Setting Website → Tampilan Website)
 *   • kartu paket → tabel `paket` (data nyata: harga & kecepatan aktif)
 */

const { db, getSetting } = require('../db');
const ui = require('../ui');
const konten = require('./situs-konten');

const esc = ui.esc;

function set(kunci, cadangan) {
  const v = getSetting(kunci, cadangan);
  return v == null || v === '' ? cadangan : v;
}

function angka(kunci, cadangan, min, max) {
  const n = parseInt(set(kunci, String(cadangan)), 10);
  const v = Number.isFinite(n) ? n : cadangan;
  return Math.min(max, Math.max(min, v));
}

/** Tautan aman + base path publik. */
function tautan(res, link, cadangan = '/') {
  const v = String(link || '').trim() || cadangan;
  if (/^https?:\/\//i.test(v) || v.startsWith('mailto:') || v.startsWith('tel:')) return v;
  const base = res.locals.base || '';
  return `${base}${v.startsWith('/') ? v : `/${v}`}`;
}

/** Gambar: URL absolut dibiarkan, path internal diberi base. */
function gambar(res, src) {
  const v = String(src || '').trim();
  if (!v) return '';
  if (/^(https?:)?\/\//i.test(v) || v.startsWith('data:')) return v;
  const base = res.locals.base || '';
  return `${base}${v.startsWith('/') ? v : `/${v}`}`;
}

function paketAktif() {
  try {
    return db.prepare('SELECT * FROM paket WHERE aktif = 1 ORDER BY urutan, harga').all();
  } catch (e) { return []; }
}

function mbps(n) { return `${Number(n) || 0}`; }

function rupiah(n) { return `Rp ${Number(n || 0).toLocaleString('id-ID')}`; }

/* ----------------------------------------------------- model navigasi ------ */

/** Normalisasi label menu: huruf kecil, tanpa tanda baca, spasi rapi. */
function normLabel(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
/** Normalisasi tautan: buang query/hash + garis miring akhir (agar `/daftar/` = `/daftar`). */
function normLink(s) {
  const v = String(s || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  return v || '/';
}

/**
 * **Satu model navigasi** untuk bar kategori (`topbar`), menu utama (`header`),
 * dan menu mobile.
 *
 * Sumbernya tiga: tab kategori (`situs_konten` jenis `topbar`), menu
 * (`situs_konten` jenis `menu`), dan halaman buatan admin (`situs_halaman`
 * dengan `di_menu = 1`).
 *
 * **Anti-duplikat** — satu label/tautan hanya muncul SEKALI di seluruh situs.
 * Sebelumnya BISNIS & CORPORATE muncul dua kali (tab bar atas + menu utama),
 * RITEL (tab) sama dengan INTERNET RUMAH (menu), dan “Paket” (→ `/daftar`)
 * berdampingan dengan halaman “PAKET” (→ `/halaman/paket`). Aturan sekarang:
 *
 * 1. **Tab kategori dihubungkan ke halaman admin yang cocok** (berdasarkan
 *    label menu, judul, atau slug halaman). Jadi tombol RITEL/BISNIS/CORPORATE
 *    benar-benar membuka halaman kategori itu, bukan selalu `/daftar`.
 *    Halaman yang sudah tampil sebagai tab **tidak diulang** di menu utama.
 * 2. **Menu dengan konsep yang sama dengan halaman admin** (mis. “Paket”) diarahkan
 *    ke halaman buatan admin tersebut, sehingga satu konsep = satu tautan.
 * 3. Tautan yang sudah ada di menu tidak diduplikasi oleh halaman.
 */
function navigasi(res) {
  const halamanLib = (() => { try { return require('./situs-halaman'); } catch (e) { return null; } })();
  const halaman = halamanLib ? halamanLib.menuPublik() : [];
  const labelHalaman = (h) => (halamanLib ? halamanLib.labelMenu(h) : (h.menu_label || h.judul || ''));
  const linkHalaman = (h) => `/halaman/${h.slug}`;

  /* Index halaman per label menu / judul / slug: dipakai untuk mencocokkan tab
     kategori & menu dengan halaman buatan admin. */
  const perLabel = new Map();
  const daftar = (k, h) => {
    const key = normLabel(k);
    if (key && !perLabel.has(key)) perLabel.set(key, h);
  };
  for (const h of halaman) {
    daftar(labelHalaman(h), h);
    daftar(h.judul, h);
    daftar(h.slug, h);
  }

  const dipakaiLabel = new Set();
  const dipakaiLink = new Set();
  const tandai = (label, link) => {
    const l = normLabel(label);
    if (l) dipakaiLabel.add(l);
    if (link) dipakaiLink.add(normLink(link));
  };
  const sudah = (label, link) => {
    const l = normLabel(label);
    return (!!l && dipakaiLabel.has(l)) || (!!link && dipakaiLink.has(normLink(link)));
  };
  const tandaiHalaman = (h) => {
    if (!h) return;
    tandai(labelHalaman(h), linkHalaman(h));
    tandai(h.judul, linkHalaman(h));
    dipakaiLink.add(normLink(linkHalaman(h)));
  };

  /* 1) Tab kategori (bar atas). Dua tab boleh menunjuk tautan generik yang sama
     (mis. Residensial & Apartemen → `/daftar`); yang tidak boleh dobel adalah
     LABEL-nya dan HALAMAN tujuan yang sama. */
  const tab = [];
  for (const t of konten.ambil('topbar', { aktifSaja: true })) {
    const label = String(t.judul || '').trim();
    if (!label) continue;
    let link = String(t.link || '').trim();
    const cocok = perLabel.get(normLabel(label));
    /* Tautan generik (`/daftar`) atau kosong → arahkan ke halaman kategorinya. */
    if (cocok && (!link || normLink(link) === '/daftar')) link = linkHalaman(cocok);
    if (dipakaiLabel.has(normLabel(label))) continue;                    // label dobel
    if (cocok && dipakaiLink.has(normLink(linkHalaman(cocok)))) continue; // halaman dobel
    tandai(label, null);
    if (cocok) tandaiHalaman(cocok);
    tab.push({ label, link });
  }

  /* 2) Menu utama. */
  const menu = [];
  for (const m of konten.ambil('menu', { aktifSaja: true })) {
    const label = String(m.judul || '').trim();
    if (!label) continue;
    let link = String(m.link || '').trim();
    /* Sudah terwakili (mis. labelnya sudah dipakai tab kategori) → jangan diulang. */
    if (sudah(label, link)) continue;
    const cocok = perLabel.get(normLabel(label));
    /* Konsep sama, tautan beda (mis. “Paket” → `/daftar`) → pakai halaman admin. */
    if (cocok && normLink(link) !== normLink(linkHalaman(cocok))) {
      link = linkHalaman(cocok);
      tandaiHalaman(cocok);
    }
    tandai(label, link);
    menu.push({ label, link, id: m.id });
  }

  /* 3) Halaman buatan admin yang belum terwakili. */
  for (const h of halaman) {
    const label = labelHalaman(h);
    const link = linkHalaman(h);
    if (sudah(label, link)) continue;
    tandai(label, link);
    menu.push({ label, link });
  }

  return { tab, menu };
}

/* --------------------------------------------------------------- komponen */

function logo(res, kelas = '') {
  const nama = set('situs.nama', 'BillingNet');
  const tagline = set('situs.tagline', '');
  return `<a class="mk-brand ${kelas}" href="${res.locals.base}/">
    ${ui.logoMerek(res)}
    <span class="mk-brand-teks"><strong>${esc(nama)}</strong>
      ${tagline ? `<small>${esc(tagline)}</small>` : ''}</span>
  </a>`;
}

function topbar(res) {
  const nav = navigasi(res);
  const aktif = normLink(res.locals.currentPath || '/');
  const appTeks = set('situs.market_app_teks', 'Download Aplikasi');
  const appLink = set('situs.market_app_link', '/portal/app');
  const bantuan = set('situs.market_bantuan_teks', 'Bantuan');
  const bantuanLink = set('situs.market_bantuan_link', '/lapor');
  const teman = set('situs.market_teman_teks', 'Roketin Teman');
  const temanLink = set('situs.market_teman_link', '/daftar');
  const pesanan = set('situs.market_pesanan_teks', 'Cek Pesanan');
  const pesananLink = set('situs.market_pesanan_link', '/status');
  const idTeks = set('situs.market_id_teks', 'ID');
  return `<div class="mk-topbar"><div class="mk-wrap mk-topbar-in">
    <nav class="mk-tabs" aria-label="Kategori layanan">
      ${(() => {
    /* Sorot tab yang alamatnya sedang dibuka. Tab pertama hanya disorot di
       beranda — di halaman lain sorotan palsu justru menyesatkan. */
    const adaAktif = nav.tab.some(t => normLink(t.link) === aktif);
    const sorotPertama = !adaAktif && aktif === '/';
    return nav.tab.map((t, i) => {
      const ini = normLink(t.link) === aktif || (sorotPertama && i === 0);
      return `<a class="mk-tab${ini ? ' active' : ''}" href="${tautan(res, t.link, '/daftar')}">${esc(t.label)}</a>`;
    }).join('');
  })()}
    </nav>
    <nav class="mk-toplink" aria-label="Tautan cepat">
      <a href="${tautan(res, appLink)}">${ui.icon('download', 14)} ${esc(appTeks)}</a>
      <a href="${tautan(res, bantuanLink)}">${ui.icon('chat', 14)} ${esc(bantuan)}</a>
      <a class="mk-amber" href="${tautan(res, temanLink)}">${esc(teman)}<sup>•</sup></a>
      <a href="${tautan(res, pesananLink)}">${esc(pesanan)}</a>
      <a href="${tautan(res, '/login')}">Login</a>
      <div class="mk-navdrop mk-id">
        <button type="button" class="mk-id-btn" data-mk-drop aria-expanded="false">
          <span class="mk-id-pin" aria-hidden="true">${ui.icon('globe', 12)}</span>${esc(idTeks)} ${ui.icon('arrowDown', 12)}
        </button>
        <div class="mk-drop mk-drop-right">
          <a href="${tautan(res, '/portal')}">Portal Pelanggan</a>
          <a href="${tautan(res, '/cek')}">Cek Tagihan</a>
          <a href="${tautan(res, '/cakupan')}">Cakupan Area</a>
          <a href="${tautan(res, '/login')}">Login Admin</a>
        </div>
      </div>
      ${ui.themeToggle('sm')}
    </nav>
  </div></div>`;
}

function header(res) {
  /* Satu model navigasi (lihat `navigasi()`): tab kategori + menu + halaman
     admin, sudah bebas duplikat. Menu utama & menu mobile memakai daftar yang
     SAMA supaya isinya tidak pernah berbeda. */
  const nav = navigasi(res);
  const aktif = normLink(res.locals.currentPath || '/');
  const ctaTeks = set('situs.market_cta_teks', 'Langganan Sekarang');
  const ctaLink = set('situs.market_cta_link', '/daftar');
  const lokasiTeks = set('situs.market_lokasi_teks', 'Cek Lokasi Kamu di sini');
  const lokasiLink = set('situs.market_lokasi_link', '/cakupan');

  const itemMenu = (m, kelas) => {
    const anak = m.id ? konten.ambil('submenu', { aktifSaja: true, induk: m.id }) : [];
    const ini = normLink(m.link) === aktif || (anak.length && anak.some(a => normLink(a.link) === aktif));
    const cls = `${kelas}${ini ? ' active' : ''}`;
    if (!anak.length) return `<a class="${cls}" href="${tautan(res, m.link, '/')}">${esc(m.label)}</a>`;
    return `<div class="mk-navdrop">
      <button type="button" class="${cls}" data-mk-drop aria-expanded="false">${esc(m.label)} ${ui.icon('arrowDown', 14)}</button>
      <div class="mk-drop">
        ${anak.map(a => `<a href="${tautan(res, a.link, '/')}">${esc(a.judul)}</a>`).join('')}
      </div>
    </div>`;
  };

  const items = nav.menu.map(m => itemMenu(m, 'mk-navlink')).join('');
  return `<div class="mk-header"><div class="mk-wrap mk-header-in">
    ${logo(res)}
    <nav class="mk-nav" aria-label="Menu utama">${items}</nav>
    <div class="mk-header-aksi">
      <a class="mk-lokasi" href="${tautan(res, lokasiLink)}">${ui.icon('target', 16)} <span>${esc(lokasiTeks)}</span></a>
      <a class="mk-cta" href="${tautan(res, ctaLink)}">${esc(ctaTeks)}</a>
    </div>
    <button type="button" class="mk-burger" data-mk-burger aria-label="Menu">${ui.icon('menu', 20)}</button>
  </div>
  <div class="mk-mobile" data-mk-mobile hidden>
    ${nav.menu.map(m => `<a href="${tautan(res, m.link, '/')}">${esc(m.label)}</a>`).join('')}
    <a href="${tautan(res, lokasiLink)}">${esc(lokasiTeks)}</a>
    <a class="mk-cta" href="${tautan(res, ctaLink)}">${esc(ctaTeks)}</a>
  </div>
  <div class="mk-gold" aria-hidden="true"></div></div>`;
}

/** Banner besar (slide show). Bila tidak ada isi, memakai teks hero lama. */
function banner(res) {
  if (String(set('situs.market_banner_aktif', '1')) !== '1') return '';
  const daftar = konten.ambil('banner', { aktifSaja: true });
  const jeda = angka('situs.market_banner_interval', 6, 2, 30);
  const tinggi = angka('situs.market_banner_tinggi', 420, 220, 720);

  if (!daftar.length) {
    /* Cadangan: judul teks besar (bila admin belum mengisi banner). */
    const judul = set('situs.market_hero_judul', '');
    const sub = set('situs.market_hero_sub', '');
    const ctaTeks = set('situs.market_hero_cta_teks', '');
    const ctaLink = set('situs.market_hero_cta_link', '/daftar');
    if (!judul && !sub) return '';
    return `<section class="mk-banner"><div class="mk-wrap mk-banner-wrap">
      <div class="mk-banner-plain" style="min-height:${tinggi}px">
        <h1>${esc(judul)}</h1><p>${esc(sub)}</p>
        ${ctaTeks ? `<a class="mk-cta" href="${tautan(res, ctaLink)}">${esc(ctaTeks)}</a>` : ''}
      </div></div></section>`;
  }

  const slides = daftar.map((b, i) => {
    const img = gambar(res, b.gambar);
    const judul = String(b.judul || '').trim();
    const sub = String(b.sub || '').trim();
    const cta = String(b.cta || '').trim() || 'Selengkapnya';
    const isi = `
      ${img ? `<img src="${esc(img)}" alt="${esc(judul || 'Banner')}" loading="${i === 0 ? 'eager' : 'lazy'}">` : '<span class="mk-slide-fallback" aria-hidden="true"></span>'}
      ${(judul || sub) ? `<div class="mk-slide-copy">
        ${judul ? `<h2>${esc(judul)}</h2>` : ''}
        ${sub ? `<p>${esc(sub)}</p>` : ''}
        ${b.link ? `<a class="mk-cta mk-cta-sm" href="${tautan(res, b.link)}">${esc(cta)} ${ui.icon('arrowRight', 15)}</a>` : ''}
      </div>` : ''}`;
    return `<article class="mk-slide${i === 0 ? ' is-active' : ''}" data-mk-slide="${i}" aria-hidden="${i === 0 ? 'false' : 'true'}">
      ${b.link ? `<a class="mk-slide-link" href="${tautan(res, b.link)}" tabindex="-1" aria-hidden="true">${isi}</a>` : isi}
    </article>`;
  }).join('');

  return `<section class="mk-banner" data-mk-slider data-interval="${jeda * 1000}" aria-roledescription="carousel" style="--slide-h:${tinggi}px">
    <div class="mk-wrap mk-banner-wrap">
      <div class="mk-banner-view">
        <div class="mk-banner-track" data-mk-track>${slides}</div>
        ${daftar.length > 1 ? `
        <button type="button" class="mk-banner-nav prev" data-mk-slide-nav="-1" aria-label="Banner sebelumnya">${ui.icon('chevron-left', 22)}</button>
        <button type="button" class="mk-banner-nav next" data-mk-slide-nav="1" aria-label="Banner berikutnya">${ui.icon('arrowRight', 22)}</button>` : ''}
      </div>
      ${daftar.length > 1 ? `<div class="mk-dots" data-mk-slide-dots>
        ${daftar.map((b, i) => `<button type="button" class="mk-dot${i === 0 ? ' active' : ''}" data-mk-slide-to="${i}" aria-label="Banner ${i + 1}"></button>`).join('')}
      </div>` : ''}
    </div>
  </section>`;
}

/** Baris ikon layanan cepat. */
function ikonCepat(res) {
  if (String(set('situs.market_ikon_aktif', '1')) !== '1') return '';
  const daftar = konten.ambil('ikon', { aktifSaja: true });
  if (!daftar.length) return '';
  return `<section class="mk-wrap mk-quick" aria-label="Layanan cepat">
    ${daftar.map((it) => {
    const g = gambar(res, it.gambar);
    const ik = konten.KUNCI_IKON.includes(String(it.ikon || '')) ? it.ikon : 'wifi';
    return `<a class="mk-quick-item" href="${tautan(res, it.link, '/daftar')}">
      <span class="mk-quick-ico">${g ? `<img src="${esc(g)}" alt="${esc(it.judul)}" loading="lazy">` : ui.icon(ik, 26)}</span>
      <span class="mk-quick-teks">${esc(it.judul)}</span>
    </a>`;
  }).join('')}
  </section>`;
}

function kartuPaket(res, p, ppnCatatan) {
  const speed = Number(p.kecepatan_down) || 0;
  const nama = p.nama || `Paket ${mbps(speed)} Mbps`;
  const ket = String(p.keterangan || '').trim();
  const g = gambar(res, p.gambar);
  const up = Number(p.kecepatan_up) || 0;
  return `<article class="mk-paket" data-mk-speed="${speed}" data-mk-teks="${esc(`${nama} ${ket}`)}">
    <div class="mk-paket-media"${g ? ` style="background-image:url('${esc(g)}')"` : ''}>
      <span class="mk-paket-ribbon"><small>kecepatan sampai dengan</small><strong>${mbps(speed)}</strong><em>Mbps</em></span>
      ${!g ? '<span class="mk-paket-ornamen" aria-hidden="true"></span>' : ''}
    </div>
    <div class="mk-paket-body">
      <h3>${esc(nama)}</h3>
      <div class="mk-paket-speed">${mbps(speed)} Mbps${up && up !== speed ? ` <span>/ ${mbps(up)} Mbps up</span>` : ''}</div>
      <div class="mk-paket-harga">${rupiah(p.harga)} <small>/ Bulan</small></div>
      <div class="mk-paket-ppn">${esc(ppnCatatan)}</div>
      ${ket ? `<p class="mk-paket-ket">${esc(ket)}</p>` : ''}
      <a class="mk-paket-cta" href="${tautan(res, `/daftar?paket=${encodeURIComponent(p.id)}`)}">Pilih Paket ${ui.icon('arrowRight', 14)}</a>
    </div>
  </article>`;
}

function gridPaket(res, paket, ppnCatatan) {
  if (!paket.length) return '<p class="mk-kosong">Belum ada paket aktif. Tambahkan di Master Data → Paket.</p>';
  return paket.map(p => kartuPaket(res, p, ppnCatatan)).join('');
}

function seksiPaket(res) {
  const paket = paketAktif();
  const tabs = konten.ambil('tab', { aktifSaja: true });
  const judul = set('situs.market_paket_judul', 'Nikmati Wifi Internet Rumah #WifiTerbaik Fiber');
  const sub = set('situs.market_paket_sub', 'Hemat besar mulai dari paket hemat kami — streaming lancar, gaming tanpa lag, dan keluarga online sepuasnya.');
  const ppnCatatan = set('situs.market_ppn_catatan', 'Harga belum termasuk PPN');
  const aktif0 = tabs[0] ? tabs[0].id : 0;

  if (!tabs.length) {
    return `<section class="mk-wrap mk-paket-seksi" id="paket">
      <h2>${esc(judul)}</h2><p class="mk-seksi-sub">${esc(sub)}</p>
      <div class="mk-grid-wrap">
        <div class="mk-paket-grid">${gridPaket(res, paket, ppnCatatan)}</div>
      </div>
    </section>`;
  }

  const panel = tabs.map((t) => {
    const subs = konten.ambil('subtab', { aktifSaja: true, induk: t.id });
    return `<div class="mk-panel${t.id === aktif0 ? ' active' : ''}" data-mk-panel="${t.id}">
      ${subs.length ? `<div class="mk-subtabs" role="tablist">
        ${subs.map((s, i) => `<button type="button" class="mk-subtab${i === 0 ? ' active' : ''}"
          data-mk-subtab="${s.id}" data-mk-filter="${esc(s.nilai || '')}" role="tab">${esc(s.judul)}</button>`).join('')}
      </div>` : ''}
      <div class="mk-grid-wrap">
        <div class="mk-paket-grid" data-mk-grid="${t.id}"${subs.length ? ` data-mk-filter-awal="${esc(subs[0].nilai || '')}"` : ''}>${gridPaket(res, paket, ppnCatatan)}</div>
        <button type="button" class="mk-grid-nav" data-mk-grid-nav="1" aria-label="Paket berikutnya">${ui.icon('arrowRight', 20)}</button>
      </div>
    </div>`;
  }).join('');

  return `<section class="mk-wrap mk-paket-seksi" id="paket">
    <h2>${esc(judul)}</h2>
    <p class="mk-seksi-sub">${esc(sub)}</p>
    <div class="mk-tabbar">
      <div class="mk-tabbar-list" role="tablist">
        ${tabs.map((t, i) => `<button type="button" class="mk-tabpaket${i === 0 ? ' active' : ''}"
          data-mk-tab="${t.id}" role="tab">${esc(t.judul)}</button>`).join('')}
      </div>
      <a class="mk-urut" href="${tautan(res, '/daftar')}">${ui.icon('filter', 15)} Urutkan</a>
    </div>
    ${panel}
  </section>`;
}

/** Seksi “Cara Berlangganan” (latar kuning, 3 langkah). */
function seksiLangkah(res) {
  if (String(set('situs.market_langkah_aktif', '1')) !== '1') return '';
  const daftar = konten.ambil('langkah', { aktifSaja: true });
  if (!daftar.length) return '';
  const judul = set('situs.market_langkah_judul', 'Cara Berlangganan Nikmati Wifi Internet Rumah');
  const sub = set('situs.market_langkah_sub', 'Tiga langkah mudah untuk menggunakan layanan dari kami');
  return `<section class="mk-wrap mk-langkah-seksi">
    <div class="mk-langkah">
      <h2>${esc(judul)}</h2>
      <p class="mk-langkah-sub">${esc(sub)}</p>
      <div class="mk-langkah-grid">
        ${daftar.map((l, i) => {
    const ik = konten.KUNCI_IKON.includes(String(l.ikon || '')) ? l.ikon : 'login';
    return `<div class="mk-langkah-item">
      <span class="mk-langkah-ico">${ui.icon(ik, 24)}</span>
      <h3>${i + 1}. ${esc(l.judul)}</h3>
      ${l.sub ? `<p>${esc(l.sub)}</p>` : ''}
      ${l.link ? `<a class="mk-langkah-cta" href="${tautan(res, l.link)}">${esc(l.cta || 'Selengkapnya')} ${ui.icon('arrowRight', 14)}</a>` : ''}
    </div>`;
  }).join('')}
      </div>
    </div>
  </section>`;
}

/**
 * Seksi **Promo** di beranda — kartu promo dari Halaman Website (jenis `promo`).
 * Foto, judul, dan keterangan diisi admin; klik kartu menuju halaman promonya.
 */
function seksiPromo(res) {
  let daftar = [];
  try { daftar = require('./situs-halaman').promoAktif(); } catch (e) { daftar = []; }
  if (!daftar.length) return '';
  const render = require('./situs-halaman-render');
  const judul = set('situs.market_promo_judul', 'Promo & Penawaran');
  const sub = set('situs.market_promo_sub', 'Penawaran terbaru untuk pelanggan baru maupun yang sudah berlangganan.');
  return `<section class="mk-wrap mk-promo-seksi" id="promo">
    <h2>${esc(judul)}</h2>
    <p class="mk-seksi-sub">${esc(sub)}</p>
    ${render.kartuPromo(res, daftar)}
  </section>`;
}

/**
 * Apakah sebuah tautan menunjuk halaman publik yang **benar-benar ada**.
 *
 * Dipakai supaya tombol tidak pernah menjadi tombol mati: dulu tombol
 * “Lihat Selengkapnya Channel TV” menuju `/halaman/channel-tv` yang tidak ada
 * sehingga pengunjung mendapat 404. Sekarang tombol/tautan seperti itu tidak
 * dirender sampai halamannya dibuat admin.
 */
function tautanAda(link) {
  const l = normLink(link);
  if (l === '/') return true;
  const statis = ['/cek', '/daftar', '/lapor', '/status', '/cakupan', '/peta-cakupan',
    '/portal', '/portal/app', '/portal/lupa', '/portal/reset', '/login'];
  if (statis.includes(l)) return true;
  if (l.startsWith('/halaman/')) {
    let slug = '';
    try { slug = decodeURIComponent(l.slice('/halaman/'.length)); } catch (e) { slug = l.slice('/halaman/'.length); }
    if (!slug || slug.includes('/')) return false;
    const halamanLib = (() => { try { return require('./situs-halaman'); } catch (e) { return null; } })();
    if (halamanLib) {
      try { if (halamanLib.olehSlug(slug, { aktifSaja: true })) return true; } catch (e) { /* lanjut */ }
    }
    try {
      const kontenLib = require('./situs-konten');
      if (kontenLib.halamanSlug(slug)) return true;
    } catch (e) { /* lanjut */ }
    return false;
  }
  return false;
}

function pitaChannel(res) {
  const ch = konten.ambil('channel', { aktifSaja: true });
  if (!ch.length) return '';
  const judul = set('situs.market_channel_judul', 'Channel TV & Hiburan');
  const linkTeks = set('situs.market_channel_link_teks', 'Lihat Selengkapnya Channel TV');
  const link = set('situs.market_channel_link', '');
  const lebih = link && tautanAda(link);
  return `<section class="mk-wrap"><div class="mk-channel">
    <div class="mk-channel-title">${esc(judul)}</div>
    <div class="mk-channel-list">
      ${ch.map(c => {
    const isi = c.gambar
      ? `<img src="${esc(gambar(res, c.gambar))}" alt="${esc(c.judul)}" loading="lazy">`
      : esc(c.judul);
    const kelas = `mk-channel-item${c.gambar ? '' : ' mk-channel-teks'}`;
    const bisa = c.link && tautanAda(c.link) ? tautan(res, c.link) : '';
    return bisa
      ? `<a class="${kelas}" href="${bisa}" title="${esc(c.judul)}">${isi}</a>`
      : `<span class="${kelas}" title="${esc(c.judul)}">${isi}</span>`;
  }).join('')}
    </div>
    ${lebih ? `<a class="mk-channel-more" href="${tautan(res, link)}">${esc(linkTeks)} ${ui.icon('arrowRight', 15)}</a>` : ''}
  </div></section>`;
}

function pitaKota(res) {
  const kota = konten.ambil('kota', { aktifSaja: true });
  const judul = set('situs.market_kota_judul', `Temukan ${set('situs.nama', 'BillingNet')} di Kota Kamu`);
  const sub = set('situs.market_kota_sub', 'Nikmati internet terbaik dengan layanan kami di kota Anda. Cek sekarang apakah kotamu sudah tercover oleh jaringan kami.');
  const label = set('situs.market_kota_label', 'Cek kota mu di sini');
  return `<section class="mk-kota"><div class="mk-wrap mk-kota-in">
    <div class="mk-kota-teks"><h2>${esc(judul)}</h2><p>${esc(sub)}</p></div>
    <div class="mk-kota-pilih">
      <span class="mk-kota-ico">${ui.icon('map', 18)}</span>
      <div>
        <label for="mk-kota">${esc(label)}</label>
        <select id="mk-kota" data-mk-kota>
          <option value="">${kota.length ? `${kota.length} kota / kabupaten tercover` : 'Belum ada data kota'}</option>
          ${kota.map(k => `<option value="${esc(k.judul)}">${esc(k.judul)}${k.sub ? ` — ${esc(k.sub)}` : ''}</option>`).join('')}
        </select>
      </div>
    </div>
  </div></section>`;
}

function seksiLegal(res) {
  const butir = konten.ambil('legal', { aktifSaja: true });
  if (!butir.length) return '';
  const judul = set('situs.market_legal_judul', 'Syarat dan Ketentuan');
  return `<section class="mk-wrap mk-legal">
    <details>
      <summary>${esc(judul)} ${ui.icon('arrowUp', 18)}</summary>
      <ol>${butir.map(b => `<li>${esc(b.judul)}</li>`).join('')}</ol>
    </details>
  </section>`;
}

function seksiHiburan(res) {
  if (String(set('situs.market_hiburan_aktif', '1')) !== '1') return '';
  const kicker = set('situs.market_hiburan_kicker', 'Akses Hiburan Terlengkap');
  const judul = set('situs.market_hiburan_judul', 'Hiburan Terlengkap Untuk Keluarga');
  const sub = set('situs.market_hiburan_sub', 'Nikmati channel dan platform video streaming terlengkap');
  const labelHarga = set('situs.market_hiburan_harga_label', 'Mulai dari');
  const harga = set('situs.market_hiburan_harga', 'Rp 99.000');
  const ctaTeks = set('situs.market_hiburan_cta_teks', 'Lihat Paket Hiburan');
  const ctaLink = set('situs.market_hiburan_cta_link', '/daftar');
  const g = gambar(res, set('situs.market_hiburan_gambar', ''));
  const unggulan = konten.ambil('unggulan', { aktifSaja: true });
  return `<section class="mk-wrap mk-hiburan">
    <div class="mk-hiburan-teks">
      <span class="mk-kicker">${esc(kicker)}</span>
      <h2>${esc(judul)}</h2>
      <p>${esc(sub)}</p>
      ${unggulan.length ? `<ul class="mk-hiburan-list">${unggulan.map(u => `<li>
        <strong>${esc(u.judul)}</strong>${u.sub ? `<span>${esc(u.sub)}</span>` : ''}</li>`).join('')}</ul>` : ''}
      <div class="mk-hiburan-harga"><small>${esc(labelHarga)}</small><strong>${esc(harga)}</strong></div>
      <a class="mk-cta" href="${tautan(res, ctaLink)}">${esc(ctaTeks)}</a>
    </div>
    ${g ? `<div class="mk-hiburan-gambar"><img src="${esc(g)}" alt="${esc(judul)}" loading="lazy"></div>` : ''}
  </section>`;
}

function footer(res) {
  const kolom = konten.ambil('footer_kolom', { aktifSaja: true });
  const deskripsi = set('situs.market_footer_deskripsi', 'Sebagai penyedia internet terbaik dengan koneksi ultra cepat, kami hadir dengan berbagai paket internet yang sesuai dengan kebutuhan kamu.');
  const appLabel = set('situs.market_app_label', 'DOWNLOAD APLIKASI');
  const appStore = set('situs.market_appstore', '');
  const playStore = set('situs.market_playstore', '');
  const footerTeks = set('situs.footer_teks', '');
  const tahun = new Date().getFullYear();
  return `<footer class="mk-footer"><div class="mk-wrap mk-footer-in">
    <div class="mk-footer-brand">
      ${logo(res)}
      <p>${esc(deskripsi)}</p>
      ${appLabel ? `<h4>${esc(appLabel)}</h4>` : ''}
      <div class="mk-badges">
        <a class="mk-badge" href="${tautan(res, appStore || '/portal/app')}">${ui.icon('download', 16)}
          <span><small>Download on the</small><strong>App Store</strong></span></a>
        <a class="mk-badge" href="${tautan(res, playStore || '/portal/app')}">${ui.icon('download', 16)}
          <span><small>GET IT ON</small><strong>Google Play</strong></span></a>
      </div>
      ${footerTeks ? `<p class="mk-footer-note">${esc(footerTeks)}</p>` : ''}
    </div>
    ${kolom.map(k => {
    const link = konten.ambil('footer_link', { aktifSaja: true, induk: k.id });
    return `<div class="mk-footer-kolom"><h4>${esc(k.judul)}</h4>
        <ul>${link.map(l => `<li><a href="${tautan(res, l.link, '/')}">${esc(l.judul)}</a></li>`).join('') || '<li class="mk-muted">—</li>'}</ul>
      </div>`;
  }).join('')}
  </div>
  <div class="mk-wrap mk-footer-bawah">
    <span>© ${tahun} ${esc(set('situs.nama', 'BillingNet'))}</span>
    <span class="mk-footer-links">
      <a href="${tautan(res, '/halaman/syarat-ketentuan')}">Syarat</a>
      <a href="${tautan(res, '/halaman/kebijakan-privasi')}">Privasi</a>
      <a href="${tautan(res, '/lapor')}">Bantuan</a>
    </span>
  </div></footer>`;
}

function tombolWa(res) {
  if (String(set('situs.market_wa_aktif', '1')) !== '1') return '';
  const nomor = String(set('situs.market_wa_nomor', set('situs.telepon', ''))).replace(/[^\d]/g, '');
  if (!nomor) return '';
  const teks = set('situs.market_wa_teks', 'Yuk, Langganan Sekarang!');
  const label = set('situs.market_wa_label', 'Klik di Sini');
  const pesan = encodeURIComponent(set('situs.market_wa_pesan', `Halo ${set('situs.nama', 'BillingNet')}, saya ingin berlangganan internet.`));
  const n = nomor.startsWith('0') ? `62${nomor.slice(1)}` : nomor;
  return `<a class="mk-wa" href="https://wa.me/${esc(n)}?text=${pesan}" target="_blank" rel="noopener">
    <span class="mk-wa-lencana">
      <strong>${esc(teks)}</strong>
      <small>Melalui</small>
      <span class="mk-wa-label">${ui.icon('chat', 13)} ${esc(label)}</span>
    </span>
    <span class="mk-wa-ico">${ui.icon('chat', 26)}</span>
  </a>`;
}

/* ---------------------------------------------------------------- halaman */

/**
 * Render halaman publik lengkap.
 * @param {object} res
 * @param {{body?:string, judul?:string}} opsi
 *   `body` = isi tambahan (dipakai halaman statis `/halaman/:slug`).
 */
function halaman(res, opsi = {}) {
  const base = res.locals.base || '';
  const nama = set('situs.nama', 'BillingNet');
  const judul = opsi.judul || `${nama} — Internet Fiber Rumah & Usaha`;
  const wa = (() => { try { return require('../integrations/wa').widgetAktif(); } catch (e) { return null; } })();
  /* `opsi.body` dengan `opsi.raw = true` = HTML halaman siap pakai (page builder:
     hero + blok). Tanpa `raw`, isi dibungkus kartu halaman sederhana seperti
     halaman statis lama. */
  const isi = opsi.body != null
    ? (opsi.raw ? opsi.body
      : `<section class="mk-wrap mk-halaman"><h1>${esc(opsi.judul || '')}</h1><div class="mk-halaman-isi">${opsi.body}</div></section>`)
    : `${banner(res)}${ikonCepat(res)}${seksiPaket(res)}${seksiPromo(res)}${seksiLangkah(res)}${pitaChannel(res)}${pitaKota(res)}${seksiLegal(res)}${seksiHiburan(res)}`;

  const v = res.locals.assetVersion || '1';
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(judul)}</title>
${ui.themeInit()}
<meta name="description" content="${esc(opsi.meta || set('situs.market_deskripsi', 'Internet fiber cepat, stabil, dan hemat untuk rumah & usaha.'))}">
<link rel="icon" href="${base}/assets/favicon.svg" type="image/svg+xml">
<link rel="manifest" href="${base}/manifest.webmanifest">
<meta name="theme-color" content="#5b1a6e">
<link rel="apple-touch-icon" href="${base}/icons/apple-touch-icon.png">
<link rel="stylesheet" href="${base}/assets/css/app.css?v=${v}">
<link rel="stylesheet" href="${base}/assets/css/market.css?v=${v}">
</head>
<body class="mk-body">
${topbar(res)}
${header(res)}
${ui.flashHtml(opsi.flash || res.locals.flash)}
<main class="mk-main">
  ${isi}
</main>
${footer(res)}
${tombolWa(res)}
${ui.widgetLiveChat({ widget: wa, page: 'beranda' })}
<script src="${base}/assets/js/market.js?v=${v}"></script>
<script src="${base}/assets/js/app.js?v=${v}"></script>
${String(set('situs.market_pwa', '1')) === '1' ? `<script src="${base}/assets/js/pwa.js?v=${v}"></script>` : ''}
</body>
</html>`;
}

module.exports = { halaman, paketAktif, set };

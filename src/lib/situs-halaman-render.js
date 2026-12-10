'use strict';

/**
 * **Renderer halaman website buatan admin** (`situs_halaman` + `situs_blok`).
 *
 * Semua HTML halaman RITEL · BISNIS · CORPORATE · PAKET · PROMO dan halaman
 * bebas disusun di sini supaya tampilannya konsisten dengan beranda bermerek
 * baru (`.mk-*` + kelas `.hp-*`). Halaman berjenis `paket` otomatis memuat
 * kartu paket nyata, dan berjenis `promo` memuat kartu promo lain.
 */

const { db } = require('../db');
const ui = require('../ui');
const halamanLib = require('./situs-halaman');

const esc = ui.esc;

function gambar(res, src) {
  const v = String(src || '').trim();
  if (!v) return '';
  if (/^(https?:)?\/\//i.test(v) || v.startsWith('data:')) return v;
  const base = res.locals.base || '';
  return `${base}${v.startsWith('/') ? v : `/${v}`}`;
}

function tautan(res, link, cadangan = '/') {
  const v = String(link || '').trim() || cadangan;
  if (/^https?:\/\//i.test(v) || v.startsWith('mailto:') || v.startsWith('tel:')) return v;
  const base = res.locals.base || '';
  return `${base}${v.startsWith('/') ? v : `/${v}`}`;
}

function rupiah(n) { return `Rp ${Number(n || 0).toLocaleString('id-ID')}`; }

/** Kartu paket nyata (tabel `paket`) — dipakai halaman berjenis `paket`. */
function gridPaket(res, catatanPpn) {
  let paket = [];
  try { paket = db.prepare('SELECT * FROM paket WHERE aktif = 1 ORDER BY urutan, harga').all(); } catch (e) { paket = []; }
  if (!paket.length) return '<p class="mk-kosong">Belum ada paket aktif. Tambahkan di Master Data → Paket.</p>';
  return `<div class="mk-paket-grid">${paket.map(p => `<article class="mk-paket">
      <div class="mk-paket-media"${p.gambar ? ` style="background-image:url('${esc(gambar(res, p.gambar))}')"` : ''}>
        <span class="mk-paket-ribbon"><small>kecepatan sampai dengan</small><strong>${Number(p.kecepatan_down) || 0}</strong><em>Mbps</em></span>
      </div>
      <div class="mk-paket-body">
        <h3>${esc(p.nama || `Paket ${Number(p.kecepatan_down) || 0} Mbps`)}</h3>
        <div class="mk-paket-speed">${Number(p.kecepatan_down) || 0} Mbps${Number(p.kecepatan_up) && Number(p.kecepatan_up) !== Number(p.kecepatan_down) ? ` / ${Number(p.kecepatan_up)} Mbps up` : ''}</div>
        <div class="mk-paket-harga">${rupiah(p.harga)} <small>/ Bulan</small></div>
        ${catatanPpn ? `<div class="mk-paket-ppn">${esc(catatanPpn)}</div>` : ''}
        ${p.keterangan ? `<p class="mk-paket-ket">${esc(p.keterangan)}</p>` : ''}
        <a class="mk-paket-cta" href="${tautan(res, `/daftar?paket=${encodeURIComponent(p.id)}`)}">Pilih Paket ${ui.icon('arrowRight', 14)}</a>
      </div>
    </article>`).join('')}</div>`;
}

/** Kartu promo (halaman berjenis `promo`) — foto, judul, keterangan, tombol. */
function kartuPromo(res, daftar, { kecuali = 0 } = {}) {
  const isi = (daftar || []).filter(p => Number(p.id) !== Number(kecuali));
  if (!isi.length) return '';
  return `<div class="hp-promo-grid">${isi.map(p => {
    const img = gambar(res, p.gambar);
    return `<a class="hp-promo" href="${tautan(res, halamanLib.urlHalaman(p.slug))}">
      <span class="hp-promo-media"${img ? ` style="background-image:url('${esc(img)}');background-size:cover;background-position:center"` : ''}>
        ${img ? '' : `<span class="hp-promo-ornamen">${ui.icon('tag', 34)}</span>`}
        ${p.kicker ? `<span class="hp-promo-kicker">${esc(p.kicker)}</span>` : ''}
      </span>
      <span class="hp-promo-body">
        <strong>${esc(p.judul)}</strong>
        ${p.ringkasan ? `<span class="hp-promo-ket">${esc(p.ringkasan)}</span>` : ''}
        <span class="hp-promo-cta">${esc(p.cta_teks || 'Lihat promo')} ${ui.icon('arrowRight', 14)}</span>
      </span>
    </a>`;
  }).join('')}</div>`;
}

/** Blok satu per satu; blok `kartu` berurutan digabung menjadi satu grid. */
function renderBlok(res, daftar) {
  const out = [];
  let kartu = [];
  const flushKartu = () => {
    if (!kartu.length) return;
    out.push(`<div class="hp-kartu-grid">${kartu.map((b) => {
      const img = gambar(res, b.gambar);
      return `<article class="hp-kartu">
        ${img ? `<span class="hp-kartu-ico"><img src="${esc(img)}" alt="${esc(b.judul)}" loading="lazy"></span>`
    : `<span class="hp-kartu-ico">${ui.icon('check', 22)}</span>`}
        <h3>${esc(b.judul)}</h3>
        ${b.isi ? `<p>${esc(b.isi)}</p>` : ''}
        ${b.link ? `<a class="hp-kartu-link" href="${tautan(res, b.link)}">${esc(b.cta || 'Selengkapnya')} ${ui.icon('arrowRight', 13)}</a>` : ''}
      </article>`;
    }).join('')}</div>`);
    kartu = [];
  };

  for (const b of daftar) {
    if (b.tipe === 'kartu') { kartu.push(b); continue; }
    flushKartu();
    if (b.tipe === 'teks') {
      out.push(`<section class="hp-blok hp-teks">
        ${b.judul ? `<h3>${esc(b.judul)}</h3>` : ''}
        ${b.isi ? `<div class="hp-isi">${b.isi}</div>` : ''}
      </section>`);
    } else if (b.tipe === 'gambar') {
      const img = gambar(res, b.gambar);
      out.push(`<section class="hp-blok hp-gambar">
        ${b.judul ? `<h3>${esc(b.judul)}</h3>` : ''}
        ${img ? `<img src="${esc(img)}" alt="${esc(b.judul || 'Gambar halaman')}" loading="lazy">` : ''}
        ${b.isi ? `<p class="hp-ket">${esc(b.isi)}</p>` : ''}
        ${b.link ? `<a class="mk-cta mk-cta-sm" href="${tautan(res, b.link)}">${esc(b.cta || 'Selengkapnya')}</a>` : ''}
      </section>`);
    } else if (b.tipe === 'gambar-teks') {
      const img = gambar(res, b.gambar);
      out.push(`<section class="hp-blok hp-gambar-teks">
        ${img ? `<div class="hp-gt-media"><img src="${esc(img)}" alt="${esc(b.judul || '')}" loading="lazy"></div>` : ''}
        <div class="hp-gt-teks">
          ${b.judul ? `<h3>${esc(b.judul)}</h3>` : ''}
          ${b.isi ? `<p>${esc(b.isi)}</p>` : ''}
          ${b.link ? `<a class="mk-cta mk-cta-sm" href="${tautan(res, b.link)}">${esc(b.cta || 'Selengkapnya')}</a>` : ''}
        </div>
      </section>`);
    } else if (b.tipe === 'daftar') {
      const butir = String(b.isi || '').split('\n').map(x => x.trim()).filter(Boolean);
      out.push(`<section class="hp-blok hp-daftar">
        ${b.judul ? `<h3>${esc(b.judul)}</h3>` : ''}
        <ul>${butir.map(x => `<li>${ui.icon('check', 14)} <span>${esc(x)}</span></li>`).join('')}</ul>
        ${b.link ? `<a class="hp-kartu-link" href="${tautan(res, b.link)}">${esc(b.cta || 'Selengkapnya')} ${ui.icon('arrowRight', 13)}</a>` : ''}
      </section>`);
    } else if (b.tipe === 'form') {
      /* Form blok dirender di dalam satu form halaman (lihat formPesan). */
      out.push(`<div class="hp-blok hp-form-catatan" data-form-penanda="1">
        ${b.judul ? `<h3>${esc(b.judul)}</h3>` : ''}
        ${b.isi ? `<p>${esc(b.isi)}</p>` : ''}
      </div>`);
    }
  }
  flushKartu();
  return out.join('');
}

/** Form pesan/minat di halaman (aktif bila halaman atau blok memintanya). */
function formPesan(res, halaman, opts = {}) {
  const slug = halaman.slug;
  const base = res.locals.base || '';
  const judul = halaman.form_judul || 'Ada yang bisa kami bantu?';
  const teks = halaman.form_teks || 'Tinggalkan kontak Anda, tim kami akan menghubungi.';
  return `<section class="hp-form" id="form-pesan">
    <div class="hp-form-info">
      <h3>${esc(judul)}</h3>
      <p>${esc(teks)}</p>
      <ul class="hp-form-kontak">
        ${res.locals.situsTelepon ? `<li>${ui.icon('chat', 15)} <span>${esc(res.locals.situsTelepon)}</span></li>` : ''}
        ${res.locals.situsAlamat ? `<li>${ui.icon('map', 15)} <span>${esc(res.locals.situsAlamat)}</span></li>` : ''}
        <li>${ui.icon('clock', 15)} <span>Senin–Sabtu, 08.00–20.00</span></li>
      </ul>
    </div>
    <form method="post" action="${base}/halaman/${encodeURIComponent(slug)}/pesan" class="hp-form-form">
      <input type="hidden" name="halaman_id" value="${Number(halaman.id) || 0}">
      <input type="hidden" name="slug" value="${esc(slug)}">
      ${ui.fld('Nama lengkap', ui.input('nama', opts.nama || '', { required: true, placeholder: 'Nama Anda' }))}
      ${ui.fld('No. WhatsApp / telepon', ui.input('telepon', opts.telepon || '', { placeholder: 'cth. 0812…' }))}
      ${ui.fld('Email (opsional)', ui.input('email', opts.email || '', { type: 'email', placeholder: 'nama@email.com' }))}
      ${ui.fldRaw('Pertanyaan / kebutuhan', ui.textarea('pesan', opts.pesan || '', { rows: 3, required: true, placeholder: 'Tulis kebutuhan Anda…' }))}
      <button class="btn btn-primary btn-block">${ui.icon('send', 16)} Kirim pesan</button>
      <p class="small muted" style="margin:8px 0 0">Pesan masuk ke panel admin (Setting Website → Halaman Website → Pesan Masuk).</p>
    </form>
  </section>`;
}

/**
 * HTML lengkap satu halaman (hero + kartu promo/paket + blok + form).
 * @param {object} res
 * @param {object} halaman baris `situs_halaman`
 * @param {{formTampil?:boolean}} [opts]
 */
function halamanHtml(res, halaman, opts = {}) {
  const blok = halamanLib.blok(halaman.id, { aktifSaja: true });
  const hero = gambar(res, halaman.gambar);
  const adaBlokForm = blok.some(b => b.tipe === 'form');
  const tampilForm = opts.formTampil != null ? opts.formTampil : (Number(halaman.form_aktif) === 1 || adaBlokForm);
  const ppnCatatan = (() => { try { return require('../db').getSetting('situs.market_ppn_catatan', 'Harga belum termasuk PPN'); } catch (e) { return ''; } })();

  return `<section class="hp-hero"${hero ? ` style="--hp-img:url('${esc(hero)}')"` : ''}>
    <div class="hp-hero-shade"></div>
    <div class="mk-wrap hp-hero-in">
      ${halaman.kicker ? `<span class="hp-kicker">${esc(halaman.kicker)}</span>` : ''}
      <h1>${esc(halaman.judul)}</h1>
      ${halaman.ringkasan ? `<p>${esc(halaman.ringkasan)}</p>` : ''}
      <div class="hp-hero-cta">
        ${halaman.cta_teks ? `<a class="mk-cta" href="${tautan(res, halaman.cta_link || '/daftar')}">${esc(halaman.cta_teks)} ${ui.icon('arrowRight', 15)}</a>` : ''}
        ${tampilForm ? `<a class="mk-cta-ghost" href="#form-pesan">${ui.icon('send', 15)} Hubungi kami</a>` : ''}
      </div>
    </div>
  </section>
  <div class="mk-wrap hp-body">
    ${halaman.jenis === 'paket' ? `<section class="hp-blok hp-paket"><h3>Paket yang tersedia</h3>${gridPaket(res, ppnCatatan)}</section>` : ''}
    ${halaman.jenis === 'promo' ? `<section class="hp-blok hp-promo-lain"><h3>Promo lainnya</h3>${kartuPromo(res, halamanLib.promoAktif(), { kecuali: halaman.id })}</section>` : ''}
    ${halaman.isi ? `<section class="hp-blok hp-teks"><div class="hp-isi">${halaman.isi}</div></section>` : ''}
    ${renderBlok(res, blok)}
    ${tampilForm ? formPesan(res, halaman, opts.form || {}) : ''}
  </div>`;
}

module.exports = { halamanHtml, kartuPromo, gridPaket, renderBlok, formPesan, gambar, tautan };

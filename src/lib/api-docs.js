'use strict';

/**
 * **Definisi & render dokumentasi API** — satu sumber untuk halaman admin
 * (`/admin/integrasi/api`) dan halaman publik (`/api/docs`).
 *
 * Base URL default: **https://internet.cisfo.co.id** (setting `api.base_url`).
 * Contoh permintaan di halaman ini dihasilkan dari daftar endpoint di bawah,
 * jadi dokumentasi tidak pernah berbeda dari implementasi: menambah endpoint =
 * menambah satu entri di `DAFTAR`, dan halaman langsung ikut.
 */

const api = require('./api');
const ui = require('../ui');

/** Versi API yang berlaku. */
const VERSI = 'v1';

/**
 * Daftar endpoint. `izin`: '-' (tanpa kunci, hanya docs) | 'baca' | 'tulis'.
 * `contoh` = contoh respons ringkas (bukan data pelanggan nyata).
 */
const DAFTAR = [
  {
    grup: 'Umum',
    metode: 'GET', path: '/api/v1/ping', izin: 'baca',
    judul: 'Cek koneksi & identitas klien',
    ket: 'Dipakai untuk memastikan base URL dan kunci API benar. Respons memuat nama klien & izinnya.',
    query: [],
    contoh: {
      ok: true,
      data: {
        aplikasi: 'BillingNet', versi_api: 'v1', waktu_server: '2026-03-15T04:00:00.000Z',
        klien: { nama: 'Vendor Contoh', izin: 'baca' }, perusahaan: 'PT Contoh Net'
      }
    }
  },
  {
    grup: 'Pelanggan',
    metode: 'GET', path: '/api/v1/pelanggan', izin: 'baca',
    judul: 'Daftar pelanggan',
    ket: 'Pencarian sederhana pada nama/kode/telepon. Maksimal 200 baris per permintaan.',
    query: [
      ['q', 'Kata kunci nama / kode pelanggan / telepon', 'budi'],
      ['aktif', '1 = hanya aktif, 0 = hanya nonaktif', '1'],
      ['limit', 'Jumlah baris (1–200, bawaan 50)', '50'],
      ['offset', 'Lewati N baris (untuk halaman berikutnya)', '0']
    ],
    contoh: {
      ok: true,
      data: [{
        kode: 'ckn00004', nama: 'Budi Santoso', telepon: '081234567890', email: 'budi@contoh.id',
        alamat: 'Jl. Raya Cikoneng No. 1', area: 'Cikoneng', status: 'Aktif', aktif: true,
        tanggal_daftar: '2026-01-05', jumlah_layanan: 1
      }],
      meta: { total: 1, limit: 50, offset: 0 }
    }
  },
  {
    grup: 'Pelanggan',
    metode: 'GET', path: '/api/v1/pelanggan/:kode', izin: 'baca',
    judul: 'Detail pelanggan',
    ket: 'Memuat profil, seluruh layanan, 12 tagihan terakhir, dan total tunggakan. '
      + ':kode menerima kode pelanggan atau id angka.',
    query: [],
    contoh: {
      ok: true,
      data: {
        kode: 'ckn00004', nama: 'Budi Santoso', alamat: 'Jl. Raya Cikoneng No. 1',
        layanan: [{ no_layanan: 'ckn00004', paket: 'Home 10 Mbps', status: 'aktif', tarif: 154000 }],
        tagihan: [{ nomor: 'INV/2026/000031', periode: '2026-03', total: 154512, status: 'belum' }],
        tunggakan: 154512
      }
    }
  },
  {
    grup: 'Layanan',
    metode: 'GET', path: '/api/v1/layanan', izin: 'baca',
    judul: 'Daftar layanan',
    ket: 'Daftar layanan aktif/isolir beserta paket, tarif, dan status koneksi terakhir.',
    query: [
      ['status', 'aktif | isolir | pending | nonaktif | berhenti', 'aktif'],
      ['q', 'Kata kunci no. layanan / nama pelanggan / user PPPoE', 'ckn00004'],
      ['limit', 'Jumlah baris (1–200, bawaan 50)', '50'],
      ['offset', 'Lewati N baris', '0']
    ],
    contoh: {
      ok: true,
      data: [{
        no_layanan: 'ckn00004', pelanggan: 'Budi Santoso', paket: 'Home 10 Mbps', tarif: 154000,
        status: 'aktif', koneksi_status: 'online', tanggal_isolir_berikutnya: '2026-03-21'
      }],
      meta: { total: 1, limit: 50, offset: 0 }
    }
  },
  {
    grup: 'Layanan',
    metode: 'GET', path: '/api/v1/layanan/:kode', izin: 'baca',
    judul: 'Detail layanan',
    ket: 'Detail satu layanan + tagihan terakhir + tunggakan. Tambahkan ?cek_koneksi=1 untuk '
      + 'menanyakan status PPPoE ke router saat itu juga (lebih lambat).',
    query: [['cek_koneksi', '1 = periksa sesi ke router (default 0)', '1']],
    contoh: {
      ok: true,
      data: {
        no_layanan: 'ckn00004', status: 'aktif', paket: 'Home 10 Mbps',
        tunggakan: 154512,
        koneksi: { online: true, status: 'online', address: '10.20.30.4', keterangan: 'Sesi PPPoE aktif' }
      }
    }
  },
  {
    grup: 'Tagihan',
    metode: 'GET', path: '/api/v1/tagihan', izin: 'baca',
    judul: 'Daftar tagihan',
    ket: 'Filter berdasarkan status, periode (YYYY-MM), atau nomor layanan.',
    query: [
      ['status', 'lunas | belum | sebagian | batal', 'belum'],
      ['periode', 'Periode tagihan YYYY-MM', '2026-03'],
      ['no_layanan', 'Nomor layanan', 'ckn00004'],
      ['limit', 'Jumlah baris (1–200, bawaan 50)', '50'],
      ['offset', 'Lewati N baris', '0']
    ],
    contoh: {
      ok: true,
      data: [{
        nomor: 'INV/2026/000031', no_layanan: 'ckn00004', periode: '2026-03', total: 154512,
        dibayar: 0, sisa: 154512, status: 'belum', jatuh_tempo: '2026-03-10',
        url_invoice: '/invoice/INV%2F2026%2F000031'
      }],
      meta: { total: 1, limit: 50, offset: 0 }
    }
  },
  {
    grup: 'Tagihan',
    metode: 'GET', path: '/api/v1/tagihan/:nomor', izin: 'baca',
    judul: 'Detail tagihan & riwayat pembayaran',
    ket: 'Nomor invoice memuat garis miring → **wajib** URL-encode (contoh di bawah). '
      + 'Respons memuat rincian pajak, kode unik, dan riwayat pembayaran.',
    query: [],
    contoh: {
      ok: true,
      data: {
        nomor: 'INV/2026/000031', total: 154512, sisa: 154512, status: 'belum',
        kode_unik: 512, pajak: 0, pembayaran: [{ jumlah: 154512, metode: 'transfer', tanggal: '2026-03-09' }]
      }
    }
  },
  {
    grup: 'Tiket',
    metode: 'POST', path: '/api/v1/tiket', izin: 'tulis',
    judul: 'Buat tiket gangguan (dari vendor)',
    ket: 'Membuat tiket gangguan untuk pelanggan dan menjalankan notifikasi sesuai setelan '
      + 'Otomatis Kirim. Membutuhkan kunci berizin **tulis**.',
    body: [
      ['no_layanan', 'wajib*', 'Nomor layanan pelanggan (boleh diganti kode pelanggan / no. HP lewat field pelanggan)'],
      ['judul', 'wajib', 'Ringkasan gangguan, mis. “Internet mati sejak pagi”'],
      ['keluhan', 'opsional', 'Uraian lengkap keluhan pelanggan'],
      ['kategori', 'opsional', 'gangguan (bawaan) | pemasangan'],
      ['prioritas', 'opsional', 'rendah | normal | tinggi (bawaan tinggi)'],
      ['sla_jam', 'opsional', 'Target penyelesaian dalam jam (bawaan 24)']
    ],
    contoh: {
      ok: true,
      data: {
        nomor: 'TKT/2026/000117', judul: 'Internet mati sejak pagi', kategori: 'gangguan',
        prioritas: 'tinggi', status: 'baru', no_layanan: 'ckn00004',
        pelanggan: 'Budi Santoso', notifikasi: '1/1 grup terkirim.'
      }
    }
  },
  {
    grup: 'Dokumentasi',
    metode: 'GET', path: '/api/v1/endpoints', izin: 'baca',
    judul: 'Daftar endpoint (JSON)',
    ket: 'Berguna untuk membuat klien otomatis / Postman collection.',
    query: [],
    contoh: { ok: true, data: [{ metode: 'GET', path: '/api/v1/ping', judul: 'Cek koneksi' }], meta: { base_url: 'https://internet.cisfo.co.id', versi: 'v1' } }
  },
  {
    grup: 'Dokumentasi',
    metode: 'GET', path: '/api/docs', izin: '-',
    judul: 'Halaman dokumentasi publik (HTML)',
    ket: 'Halaman ini sendiri — bisa dibuka vendor tanpa kunci API untuk membaca kontrak.',
    query: [],
    contoh: { 'content-type': 'text/html' }
  }
];

/** Kode galat yang mungkin diterima vendor. */
const GALAT = [
  [401, 'unauthorized', 'Kunci API belum dikirim (header X-API-Key / Authorization: Bearer).'],
  [401, 'invalid_key', 'Kunci API tidak dikenal (salah ketik / sudah diganti).'],
  [403, 'inactive', 'Kunci API dinonaktifkan admin.'],
  [403, 'forbidden', 'Kunci berizin baca mencoba endpoint tulis.'],
  [404, 'not_found', 'Data yang diminta tidak ada.'],
  [429, 'rate_limited', 'Melebihi batas permintaan per menit (header Retry-After).'],
  [500, 'server_error', 'Galat tak terduga di server — hubungi admin dengan waktu kejadian.']
];

/** Base URL + contoh header. */
function contohCurl(base, e, kunci) {
  const contohKunci = kunci || 'bn_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const url = base + e.path.replace(':kode', 'ckn00004').replace(':nomor', 'INV%2F2026%2F000031');
  if (e.metode === 'GET') {
    return `curl -s "${url}" \\\n  -H "X-API-Key: ${contohKunci}"`;
  }
  const body = {
    no_layanan: 'ckn00004', judul: 'Internet mati sejak pagi',
    keluhan: 'Lampu LOS merah sejak 06:00', prioritas: 'tinggi'
  };
  return `curl -s -X POST "${url}" \\\n  -H "X-API-Key: ${contohKunci}" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(body)}'`;
}

/* ------------------------------------------------------- render admin */

function kartuEndpoint(base, e, kunci) {
  const badge = e.izin === 'tulis' ? ui.badge('butuh izin tulis', 'amber')
    : (e.izin === '-' ? ui.badge('tanpa kunci', 'slate') : ui.badge('izin baca', 'sky'));
  const barisQuery = (e.query || []).map(([k, ket, contoh]) => `<tr>
      <td class="mono">${ui.esc(k)}</td><td>${ket}</td><td class="mono small">${ui.esc(contoh || '')}</td></tr>`).join('');
  const barisBody = (e.body || []).map(([k, wajib, ket]) => `<tr>
      <td class="mono">${ui.esc(k)}</td><td>${ui.esc(wajib)}</td><td>${ket}</td></tr>`).join('');
  return `<details class="api-ep" ${e.grup === 'Umum' ? 'open' : ''}>
    <summary>
      <span class="api-metode ${e.metode.toLowerCase()}">${e.metode}</span>
      <span class="mono api-path">${ui.esc(e.path)}</span>
      <span class="api-judul">${ui.esc(e.judul)}</span>
      ${badge}
    </summary>
    <div class="api-detail">
      <p class="small" style="margin:0 0 10px">${e.ket}</p>
      ${barisQuery ? `<div class="api-tabel"><div class="small muted">Parameter query</div>
        <table class="tbl-sm"><thead><tr><th>Nama</th><th>Keterangan</th><th>Contoh</th></tr></thead>
        <tbody>${barisQuery}</tbody></table></div>` : ''}
      ${barisBody ? `<div class="api-tabel"><div class="small muted">Body (JSON)</div>
        <table class="tbl-sm"><thead><tr><th>Field</th><th>Wajib</th><th>Keterangan</th></tr></thead>
        <tbody>${barisBody}</tbody></table></div>` : ''}
      <div class="api-kode"><div class="small muted">Contoh permintaan</div>
        <pre class="api-pre">${ui.esc(contohCurl(base, e, kunci))}</pre></div>
      <div class="api-kode"><div class="small muted">Contoh respons</div>
        <pre class="api-pre">${ui.esc(JSON.stringify(e.contoh, null, 2))}</pre></div>
    </div>
  </details>`;
}

/** Badan dokumentasi (dipakai admin & publik). */
function badanDokumentasi(base, opsi = {}) {
  const grup = [];
  for (const e of DAFTAR) {
    let g = grup.find(x => x.nama === e.grup);
    if (!g) { g = { nama: e.grup, item: [] }; grup.push(g); }
    g.item.push(e);
  }
  const isiGrup = grup.map(g => `<section class="card" style="margin-bottom:16px">
      <header class="card-head"><div><h2>${ui.esc(g.nama)}</h2>
        <p>${g.item.length} endpoint</p></div></header>
      <div class="card-body">${g.item.map(e => kartuEndpoint(base, e, opsi.kunci)).join('')}</div>
    </section>`).join('');

  const barisGalat = GALAT.map(([kode, err, ket]) => `<tr>
      <td class="mono">${kode}</td><td class="mono">${ui.esc(err)}</td><td>${ui.esc(ket)}</td></tr>`).join('');

  const authBlok = `<section class="card" style="margin-bottom:16px">
    <header class="card-head"><div><h2>${ui.icon('shield', 16)} Autentikasi</h2>
      <p>Satu kunci per vendor, bisa dicabut kapan saja</p></div></header>
    <div class="card-body">
      <p class="small" style="margin:0 0 10px">Kirim kunci pada salah satu header berikut:</p>
      <pre class="api-pre">X-API-Key: bn_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
Authorization: Bearer bn_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx</pre>
      <p class="small muted" style="margin:10px 0 0">Kunci dibuat di halaman ini (admin) dan <strong>hanya ditampilkan satu kali</strong>.
        Kunci disimpan sebagai hash SHA-256, jadi tidak bisa dibaca ulang — gunakan tombol <strong>Ganti kunci</strong> bila lupa.
        Setiap permintaan dicatat (waktu, endpoint, status, IP) untuk audit.</p>
      <div class="api-base">
        <div><span class="small muted">Base URL</span><div class="mono api-base-url">${ui.esc(base)}</div></div>
        <div><span class="small muted">Versi</span><div class="mono">${VERSI}</div></div>
        <div><span class="small muted">Format</span><div class="mono">JSON (UTF-8)</div></div>
      </div>
    </div>
  </section>`;

  const formatBlok = `<section class="card" style="margin-bottom:16px">
    <header class="card-head"><div><h2>${ui.icon('file', 16)} Format Respons & Kode Galat</h2>
      <p>Semua endpoint memakai bentuk yang sama</p></div></header>
    <div class="card-body">
      <div class="grid-2">
        <div><div class="small muted">Berhasil</div>
          <pre class="api-pre">${ui.esc('{\n  "ok": true,\n  "data": { … },\n  "meta": { "total": 1, "limit": 50, "offset": 0 }\n}')}</pre></div>
        <div><div class="small muted">Gagal</div>
          <pre class="api-pre">${ui.esc('{\n  "ok": false,\n  "error": "invalid_key",\n  "message": "Kunci API tidak dikenal."\n}')}</pre></div>
      </div>
      <div class="api-tabel" style="margin-top:12px"><div class="small muted">Kode galat</div>
        <table class="tbl-sm"><thead><tr><th>HTTP</th><th>error</th><th>Artinya</th></tr></thead>
        <tbody>${barisGalat}</tbody></table></div>
      <p class="small muted" style="margin:12px 0 0">Batas laju bawaan <strong>120 permintaan/menit</strong> per kunci;
        bila terlampaui dibalas <span class="mono">429</span> dengan header <span class="mono">Retry-After</span>.</p>
    </div>
  </section>`;

  return authBlok + isiGrup + formatBlok;
}

/** Halaman publik /api/docs (tanpa login). */
function halamanPublik(req) {
  const base = api.baseUrl(req);
  const css = `${base}/assets/css/app.css`;
  const body = badanDokumentasi(base, {});
  return `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dokumentasi API — ${ui.esc(require('../db').getSetting('situs.nama', 'BillingNet'))}</title>
<link rel="stylesheet" href="${ui.esc(css)}">
<style>
  .api-doc-wrap { max-width: 1080px; margin: 0 auto; padding: 24px 18px 60px; }
  .api-doc-head { margin-bottom: 20px; }
  .api-doc-head h1 { font-size: 24px; margin: 0 0 6px; }
</style></head>
<body class="public-body"><div class="api-doc-wrap">
  <div class="api-doc-head">
    <h1>Dokumentasi API</h1>
    <p class="muted small">Integrasi vendor dengan <strong>${ui.esc(require('../db').getSetting('situs.nama', 'BillingNet'))}</strong>.
      Base URL: <span class="mono">${ui.esc(base)}</span></p>
  </div>
  ${body}
  <p class="small muted">Butuh kunci API? Hubungi admin layanan.</p>
</div></body></html>`;
}

module.exports = { VERSI, DAFTAR, GALAT, badanDokumentasi, halamanPublik, contohCurl, endpoint: () => DAFTAR };

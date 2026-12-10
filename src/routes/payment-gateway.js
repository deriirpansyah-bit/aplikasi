'use strict';

/**
 * Integrasi → Payment Gateway.
 *
 * Halaman ini berbentuk **daftar gateway** (mengikuti formulir “Edit Payment
 * Gateway” di aplikasi referensi): satu baris tabel `payment_gateway` = satu
 * konfigurasi (vendor, bank, merchant code, mode, API key, biaya admin, expired,
 * status, callback URL, keterangan, tipe penggunaan).
 *
 * Semua kolom punya efek nyata (lihat `integrations/payments.js`):
 *  - API Key / Private Key / Merchant Code → dipakai memanggil API vendor
 *  - Mode → memilih host API Midtrans/Tripay/Duitku (production vs sandbox)
 *  - Expired (jam) → masa berlaku invoice yang dibuat (`invoice_duration`)
 *  - Callback URL → dikirim ke Tripay/Duitku; kosong = URL default sistem
 *  - Status → gateway nonaktif tidak dipakai untuk transaksi baru
 *  - Tipe penggunaan → gateway tanpa “Bayar Tagihan / Invoice” tidak dipakai
 *    pada pembayaran tagihan (Topup Wallet & Voucher Hotspot belum ada modulnya
 *    di aplikasi ini, jadi ditampilkan sebagai pilihan yang belum tersedia)
 *  - Callback Token → verifikasi webhook Xendit; bila kosong, status invoice
 *    diverifikasi ulang ke API Xendit
 */

const express = require('express');
const { db, getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const { request, errorMessage } = require('../lib/http');
const pg = require('../integrations/payments');

const r = express.Router();

const VENDOR = {
  midtrans: {
    nama: 'Midtrans', ico: 'wallet',
    catatan: 'Midtrans memakai Server Key untuk request API Snap. Client Key hanya diperlukan bila memakai Snap di sisi klien.',
    kredensial: 'isi Server Key dari dashboard Midtrans (Settings → Access Keys). Mode sandbox memakai api.sandbox.midtrans.com.'
  },
  xendit: {
    nama: 'Xendit', ico: 'wallet',
    catatan: 'Xendit hanya memerlukan API Key. Callback Token hanya diperlukan bila Anda mengisi field token khusus di backend.',
    kredensial: 'Diperlukan untuk request API Xendit (Invoices). Bila Callback Token dikosongkan, status invoice diverifikasi ulang ke API Xendit saat webhook masuk.'
  },
  tripay: {
    nama: 'Tripay', ico: 'wallet',
    catatan: 'Tripay memerlukan Merchant Code, API Key, dan Private Key (signature HMAC SHA256).',
    kredensial: 'Salin dari dashboard Tripay. Callback URL dikirim pada setiap transaksi yang dibuat.'
  },
  duitku: {
    nama: 'Duitku', ico: 'wallet',
    catatan: 'Duitku memakai Merchant Code & API Key dengan signature MD5.',
    kredensial: 'Salin dari dashboard Duitku. Callback URL dikirim pada setiap transaksi.'
  },
  bniva: {
    nama: 'BNI Virtual Account', ico: 'wallet',
    catatan: 'Virtual Account BNI (host-to-host) memakai Client ID & Secret dari bank.',
    kredensial: 'Validasi penuh dilakukan BNI memakai private key RSA yang diterbitkan bank saat transaksi pertama.'
  },
  winpay: {
    nama: 'Winpay (SNAP)', ico: 'qr',
    catatan: 'Winpay API SNAP (standar Bank Indonesia) memakai signature RSA-SHA256 per request. '
      + 'Transaksi dibuat sebagai QRIS dinamis sehingga bisa dibayar dari bank/e-wallet apa pun.',
    kredensial: 'Isi Client ID (X-PARTNER-ID) dari dashboard Winpay → Setting → API SNAP (BI), '
      + 'lalu tempel RSA Private Key merchant Anda. Salin “RSA Public Key merchant” yang muncul di bawah '
      + 'ke kolom “RSA Public Key” pada Setting API SNAP di dashboard Winpay, dan tempel Public Key Winpay '
      + 'ke field bawahnya agar callback bisa diverifikasi.'
  }
};
const VENDOR_NAMA = Object.keys(VENDOR);

function webhookDefault(res, vendor, req) {
  const base = String(res.locals.base || '');
  const r2 = req || (res && res.req);
  let host = '';
  if (r2 && r2.get) {
    const proto = String(r2.headers['x-forwarded-proto'] || r2.protocol || 'https').split(',')[0].trim();
    host = r2.get('host') ? `${proto}://${r2.get('host')}${base}` : '';
  }
  const situs = String(getSetting('situs.website', '') || '').replace(/\/+$/, '') + base;
  return { host: `${host}/webhook/payment/${vendor}`, situs: situs ? `${situs}/webhook/payment/${vendor}` : '' };
}

/**
 * URL callback **Winpay SNAP** untuk ketiga produk.
 *
 * Dashboard Winpay meminta URL notifikasi; bila yang diisi adalah URL dasar,
 * Winpay menambahkan path SNAP-nya sendiri:
 *   VA      → `/v1.0/transfer-va/payment`
 *   eWallet → `/v1.0/debit/notify`
 *   QRIS    → `/v1.0/qr/qr-mpm-notify`
 * Ketiga bentuk (URL dasar dan URL dengan akhiran path SNAP) sudah dilayani
 * aplikasi ini, jadi keduanya sah dipakai.
 */
function urlCallbackSnap(res, req, g) {
  const dasar = String((g && g.callback_url) || webhookDefault(res, 'winpay', req).host || '').replace(/\/+$/, '');
  const item = (label, path) => ({ label, dasar, lengkap: `${dasar}${path}`, path });
  return [
    item('Virtual Account', pg.winpay.NOTIFY_PATH.va),
    item('eWallet', pg.winpay.NOTIFY_PATH.ewallet),
    item('QRIS', pg.winpay.NOTIFY_PATH.qris)
  ];
}

function statusBadge(row) {
  return Number(row.status) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate');
}

function tipeLabel(row) {
  const t = pg.tipeDari(row);
  return (t.length ? t : ['tagihan']).map(k => (pg.TIPE[k] ? pg.TIPE[k].label : k))
    .map(s => ui.esc(s)).join(' · ');
}

/* ------------------------------------------------------------------- modal */

function modalGateway(res, req) {
  const base = res.locals.base;
  const urlXendit = webhookDefault(res, 'xendit', req).host;
  return `<dialog class="modal modal-wide" id="modal-gateway" aria-labelledby="judul-modal-gateway">
  <form method="post" action="${base}/admin/integrasi/payment/simpan" data-gateway-form>
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <input type="hidden" name="id" value="">
    <header class="modal-head">
      <h2 id="judul-modal-gateway">Tambah Payment Gateway</h2>
      <button class="icon-btn" type="button" data-close-modal aria-label="Tutup">${ui.icon('x', 16)}</button>
    </header>
    <div class="modal-body">
      <div class="pg-info" data-pg-info>
        <strong data-pg-info-judul>Catatan</strong>
        <span data-pg-info-isi></span>
      </div>
      <div class="pg-form">
        ${ui.fldRaw('Vendor', `<select class="input" name="vendor" id="f-vendor" data-pg-vendor>
            ${VENDOR_NAMA.map(k => `<option value="${k}">${ui.esc(VENDOR[k].nama)}</option>`).join('')}
          </select>`, 'Vendor tidak bisa diubah setelah gateway dibuat.')}
        ${ui.fldRaw('Mode <span class="req">*</span>', `<select class="input" name="mode" id="f-mode">
            <option value="production">Production</option>
            <option value="sandbox">Sandbox</option>
          </select>`, 'Mode menentukan host API yang dipanggil (Midtrans/Tripay/Duitku).')}
        <div class="pg-field" data-untuk="tripay duitku bniva winpay">
          ${ui.fldRaw('Bank / channel default', `<select class="input" name="bank" id="f-bank_winpay">
              <option value="">— QRIS lebih dulu, lalu otomatis —</option>
              <optgroup label="QRIS">
                <option value="QRIS">QRIS (QR dinamis)</option>
              </optgroup>
              <optgroup label="Kartu Kredit / Debit">
                ${pg.winpay.DEBIT_CHANNEL.filter(c => c.jenis === 'kartu')
    .map(c => `<option value="${c.kode}">${ui.esc(c.nama)} (${c.kode})</option>`).join('')}
              </optgroup>
              <optgroup label="eWallet (dompet digital)">
                ${pg.winpay.DEBIT_CHANNEL.filter(c => c.jenis === 'ewallet')
    .map(c => `<option value="${c.kode}">${ui.esc(c.nama)} (${c.kode})</option>`).join('')}
              </optgroup>
              <optgroup label="Transfer Bank (Virtual Account)">
                ${pg.winpay.VA_CHANNEL.filter(c => (c.jenis || 'bank') === 'bank')
    .map(c => `<option value="${c.kode}">${ui.esc(c.nama)} (${c.kode})</option>`).join('')}
              </optgroup>
              <optgroup label="Bayar Tunai di Gerai">
                ${pg.winpay.VA_CHANNEL.filter(c => c.jenis === 'retail')
    .map(c => `<option value="${c.kode}">${ui.esc(c.nama)} (${c.kode})</option>`).join('')}
              </optgroup>
            </select>`,
    'Untuk <strong>Winpay SNAP</strong>: pilih channel default yang dicoba lebih dulu. Bila channel itu belum '
    + 'diaktifkan di akun merchant, aplikasi otomatis mencoba channel lain (semua bank + Indomaret/Alfamart/Fastpay) '
    + 'sampai berhasil, dan mengingat channel yang berhasil. Kosongkan = QRIS lebih dulu.')}
        </div>
        <div class="pg-field" data-untuk="tripay duitku">
          ${ui.fld('Merchant Code', ui.input('merchant_code', '', { placeholder: 'T0000 / D0000' }), 'Dari dashboard vendor. Dipakai menghitung signature.')}
        </div>
        ${ui.fldRaw('API Key <span class="req">*</span> <span data-pg-api-label class="muted small"></span>',
    `<div class="pg-secret">
      <input class="input" type="password" name="api_key" id="f-api_key" value="" autocomplete="new-password" placeholder="API key / secret key">
      <button class="icon-btn" type="button" data-toggle-secret="f-api_key" title="Tampilkan / sembunyikan">${ui.icon('eye', 16)}</button>
    </div>
    <span class="fld-hint" data-pg-kredensial-hint></span>`,
    'Kosongkan saat mengedit bila tidak ingin mengubah API key yang tersimpan.', 'full')}
        <div class="pg-field" data-untuk="tripay bniva winpay">
          ${ui.fldRaw('Private Key / Client Secret <span data-pg-priv-label class="muted small"></span>',
    `<div class="pg-secret">
      <textarea class="input mono" name="private_key" id="f-private_key" rows="4" autocomplete="off"
        placeholder="-----BEGIN RSA PRIVATE KEY-----"></textarea>
      <button class="icon-btn" type="button" data-toggle-secret="f-private_key" title="Tampilkan / sembunyikan">${ui.icon('eye', 16)}</button>
    </div>`, 'Tripay: private key untuk signature. BNI: client secret. '
      + '<strong>Winpay:</strong> RSA Private Key merchant (PEM atau base64 saja) — dipakai menandatangani setiap request.', 'full')}
        </div>
        <div class="pg-field" data-untuk="winpay">
          ${ui.fldRaw('Public Key Winpay (verifikasi callback)',
    `<textarea class="input mono" name="public_key" id="f-public_key" rows="4" autocomplete="off"
        placeholder="-----BEGIN PUBLIC KEY-----"></textarea>`,
    'Tempel Public Key milik Winpay (dashboard Winpay → Setting → API SNAP (BI) → “Public Key” → Selengkapnya). '
      + 'Dipakai memverifikasi header <span class="mono">X-SIGNATURE</span> pada callback. '
      + 'Bila dikosongkan, status pembayaran tetap dicek langsung ke API Winpay saat callback masuk.', 'full')}
        </div>
        <div class="pg-field" data-untuk="winpay">
          <div class="sub-box" style="margin-top:0">
            <h4>${ui.icon('key', 14)} RSA Public Key merchant — tempel ke dashboard Winpay</h4>
            <p class="small muted" style="margin:2px 0 8px">Public key ini diturunkan otomatis dari RSA Private Key yang Anda isi.
              Salin ke <strong>dashboard Winpay → Setting → API SNAP (BI) → “RSA Public Key”</strong> supaya Winpay
              menerima <span class="mono">X-SIGNATURE</span> request kita. Setelah gateway disimpan, nilainya juga
              tampil di kartu <strong>“Kredensial Winpay SNAP”</strong> pada halaman ini (dengan tombol Salin).</p>
            <textarea class="input mono" id="f-public_merchant" rows="4" readonly placeholder="(private key belum diisi — public key muncul setelah private key disimpan)"></textarea>
            <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap">
              <button class="btn btn-ghost btn-sm" type="button" data-salin-pubmerchant>${ui.icon('copy', 14)} Salin public key</button>
              <span class="small muted"><span class="mono">CHANNEL-ID</span> dipakai: <strong>WEB</strong>
                (bisa diubah lewat env <span class="mono">WINPAY_CHANNEL_ID</span>)</span>
            </div>
          </div>
        </div>
        <div class="pg-field" data-untuk="xendit">
          ${ui.fld('Callback Token', ui.input('callback_token', '', { type: 'password', placeholder: 'kosongkan bila tidak dipakai' }),
    'Bila diisi, header <span class="mono">x-callback-token</span> wajib sama. Bila kosong, status invoice diverifikasi ke API Xendit.', 'full')}
        </div>
        ${ui.fld('Biaya Admin (Rp)', ui.input('biaya_admin', '0', { type: 'number', min: 0, step: 100 }),
    'Biaya admin gateway. Tagihan pelanggan memakai Biaya Admin pada Pengaturan → Billing agar tidak menagih dua kali.')}
        ${ui.fld('Expired (hari)', ui.input('expired_hari', '1', { type: 'number', min: 1, max: 365 }),
    'Masa berlaku invoice <strong>dalam hari</strong> (dikirim ke vendor sebagai invoice_duration/expired_time/expiryPeriod).')}
        ${ui.fld('Status', ui.select('status', [['1', 'Aktif'], ['0', 'Nonaktif']], '1'),
    'Gateway nonaktif tidak dipakai untuk transaksi baru.')}
        ${ui.fldRaw('Callback URL',
    ui.input('callback_url', '', { placeholder: 'https://domain.com/callback' }),
    `Jika dikosongkan, tetap gunakan URL callback default sistem: <span class="mono">${ui.esc(urlXendit)}</span> (menyesuaikan vendor).`, 'full')}
        ${ui.fld('Keterangan', ui.textarea('keterangan', '', { rows: 3, placeholder: 'Catatan internal gateway' }), 'Tampil di daftar & log. Tidak dipakai untuk transaksi.', 'full')}
        ${ui.fldRaw('Tipe Penggunaan',
    `<div class="pg-tipe">
      ${Object.entries(pg.TIPE).map(([k, v]) => `<label class="chk${v.aktif ? '' : ' chk-off'}">
          <input type="checkbox" name="tipe" value="${k}"${k === 'tagihan' ? ' checked' : ''}${v.aktif ? '' : ' disabled'}>
          <span>${ui.esc(v.label)}${v.aktif ? '' : ' <em>(belum tersedia)</em>'}</span>
        </label>`).join('')}
    </div>
    <span class="fld-hint">Setiap gateway bisa dipakai untuk satu atau beberapa tipe transaksi sesuai kebutuhan.
      Topup Wallet &amp; Voucher Hotspot belum memiliki modul di aplikasi ini, jadi belum bisa dipilih.</span>`, '', 'full')}
      </div>
    </div>
    <footer class="modal-foot">
      <button class="btn btn-ghost" type="button" data-close-modal>Batal</button>
      <button class="btn btn-primary">${ui.icon('check', 16)} Simpan</button>
    </footer>
  </form>
</dialog>`;
}

function modalCallback(res, req) {
  const baris = VENDOR_NAMA.map(v => {
    const u = webhookDefault(res, v, req);
    return {
      cells: [
        { html: `<strong>${ui.esc(VENDOR[v].nama)}</strong>` },
        {
          html: `<span class="mono small" style="word-break:break-all">${ui.esc(u.host)}</span>`
            + (u.situs && u.situs !== u.host ? `<span class="sub mono">alternatif: ${ui.esc(u.situs)}</span>` : '')
        }
      ]
    };
  });

  return `<dialog class="modal modal-wide" id="modal-callback" aria-labelledby="judul-modal-callback">
  <div class="modal-shell">
    <header class="modal-head">
      <h2 id="judul-modal-callback">Info Callback &amp; IP Server</h2>
      <button class="icon-btn" type="button" data-close-modal aria-label="Tutup">${ui.icon('x', 16)}</button>
    </header>
    <div class="modal-body">
      <div class="alert info">${ui.icon('info', 17)}
        <span>URL di bawah adalah endpoint nyata aplikasi ini. Bila kolom <strong>Callback URL</strong> pada gateway
          dikosongkan, sistem memakai URL default ini. Isi Callback URL hanya bila Anda memakai domain/endpoint lain.</span></div>
      ${ui.tabel([{ label: 'Vendor' }, { label: 'URL Callback' }], baris, { empty: 'Tidak ada vendor.' })}
      <h4 class="small muted" style="text-transform:uppercase;margin:18px 0 8px">Winpay SNAP — URL callback per produk</h4>
      <p class="small muted" style="margin:0 0 8px">Winpay menambahkan akhiran path SNAP sendiri. Semua bentuk di bawah
        dilayani aplikasi ini, jadi tidak ada lagi jawaban <strong>404</strong> saat callback masuk.</p>
      ${ui.tabel([{ label: 'Produk' }, { label: 'URL lengkap' }],
    urlCallbackSnap(res, req, null).map(u => ({
      cells: [
        { html: `<strong>${ui.esc(u.label)}</strong><span class="sub mono">${ui.esc(u.path)}</span>` },
        {
          html: `<div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
            <span class="mono small" style="word-break:break-all">${ui.esc(u.lengkap)}</span>
            <button class="btn btn-ghost btn-xs" type="button" data-salin-value="${ui.esc(u.lengkap)}">${ui.icon('copy', 13)} Salin</button>
          </div>`
        }
      ]
    })), { empty: '' })}
      <h4 class="small muted" style="text-transform:uppercase;margin:18px 0 8px">Cara verifikasi callback</h4>
      <div class="kv"><span class="k">Midtrans</span><span class="v small">signature_key SHA-512 (order_id + status_code + gross_amount + Server Key)</span></div>
      <div class="kv"><span class="k">Xendit</span><span class="v small">header <span class="mono">x-callback-token</span> bila token diisi; bila kosong, status invoice diverifikasi ulang ke API Xendit</span></div>
      <div class="kv"><span class="k">Tripay</span><span class="v small">HMAC SHA-256 body mentah dengan Private Key (header <span class="mono">x-callback-signature</span>)</span></div>
      <div class="kv"><span class="k">Duitku</span><span class="v small">MD5 (merchantCode + amount + merchantOrderId + API Key)</span></div>
      <div class="kv"><span class="k">BNI VA</span><span class="v small">HMAC SHA-256 (trx_id + amount) dengan Client Secret</span></div>
      <div class="kv"><span class="k">Winpay (SNAP)</span><span class="v small">header <span class="mono">X-SIGNATURE</span> +
        <span class="mono">X-TIMESTAMP</span> diverifikasi dengan <strong>Public Key Winpay</strong>
        (RSA-SHA256 atas <span class="mono">method:path:sha256(body):timestamp</span>).
        Tanpa public key, status pembayaran dicek langsung ke API Winpay (<span class="mono">qr-mpm-query</span>).</span></div>
      <h4 class="small muted" style="text-transform:uppercase;margin:18px 0 8px">IP server</h4>
      <p class="small muted">Aplikasi berjalan di host ini. IP keluar (egress) milik server/hosting tidak dapat dibaca
        dari dalam aplikasi, jadi kami tidak menampilkan angka yang tidak bisa diverifikasi. Bila vendor meminta
        whitelist IP, mintakan IP publik server Anda ke penyedia hosting — atau andalkan verifikasi
        signature/token di atas yang tidak memerlukan whitelist IP.</p>
    </div>
    <footer class="modal-foot">
      <button class="btn btn-ghost" type="button" data-close-modal>Tutup</button>
    </footer>
  </div>
</dialog>`;
}

/**
 * Kartu **Kredensial Winpay SNAP** — menampilkan semua nilai yang diminta
 * dashboard Winpay (`Setting → API SNAP (BI)`), siap disalin:
 *
 *   • Client ID (X-PARTNER-ID)  → field “Client ID (X-PARTNER-ID)” di Winpay
 *   • URL Callback              → field “URL Callback” di modal Setting Winpay
 *   • RSA Public Key merchant   → field “RSA Public Key” di modal Setting Winpay
 *     (diturunkan otomatis dari RSA Private Key yang disimpan)
 *   • Public Key Winpay         → status apakah sudah diisi untuk verifikasi callback
 *
 * Tidak ada kredensial rahasia yang ditampilkan: private key tidak pernah
 * dikirim ke browser, hanya public key turunannya.
 */
function kartuWinpay(res, req) {
  const base = res.locals.base;
  const rows = db.prepare("SELECT * FROM payment_gateway WHERE vendor = 'winpay' ORDER BY id").all();
  const url = webhookDefault(res, 'winpay', req);
  const w = pg.winpay;
  const petunjuk = `<div class="alert info" style="margin-bottom:12px">${ui.icon('info', 17)}
    <span>Winpay <strong>API SNAP</strong> (standar Bank Indonesia) memakai signature <span class="mono">RSA-SHA256</span>
      tiap request dan <strong>QRIS dinamis</strong> untuk pembayaran. Dokumentasi:
      <a href="https://docs.winpay.id/category/snap-api" target="_blank" rel="noopener">docs.winpay.id → SNAP API</a>.</span></div>`;

  if (!rows.length) {
    return `<section class="card" id="kartu-winpay" style="margin-bottom:16px">
      <header class="card-head"><div><h2>${ui.icon('qr', 16)} Kredensial Winpay SNAP</h2>
        <p>Panduan nilai yang harus diisi di dashboard Winpay</p></div></header>
      <div class="card-body">${petunjuk}
        <div class="alert">${ui.icon('warning', 17)}<span>Belum ada gateway Winpay. Klik
          <strong>Tambah Gateway</strong> → pilih vendor <strong>Winpay (SNAP)</strong> untuk memulainya.</span></div>
        <div class="kv"><span class="k">URL Callback (untuk dashboard Winpay)</span>
          <span class="v"><span class="mono small" style="word-break:break-all">${ui.esc(url.host)}</span></span></div>
      </div></section>`;
  }

  const isi = rows.map(g => {
    const pubMerchant = w.publicDariPrivate(g.private_key || '');
    const pubWinpay = String(g.public_key || '').trim();
    const id = `winpay-${g.id}`;
    return `<div class="sub-box" style="margin-top:0">
      <h4>${ui.icon('qr', 14)} Gateway #${g.id} · ${ui.esc(g.mode === 'production' ? 'Production' : 'Sandbox')}
        ${Number(g.status) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')}</h4>
      <div class="form-grid cols-2">
        ${ui.fldRaw('Client ID (X-PARTNER-ID)',
    `<div class="row" style="gap:6px">
        <input class="input mono" readonly value="${ui.esc(g.api_key || '')}" id="${id}-cid">
        <button class="btn btn-ghost btn-sm" type="button" data-salin-target="${id}-cid" ${g.api_key ? '' : 'disabled'}>${ui.icon('copy', 14)} Salin</button>
      </div>`, 'Isi ke kolom “Client ID (X-PARTNER-ID)” di dashboard Winpay (otomatis dibuat sistem Winpay).')}
        ${ui.fldRaw('URL Callback (Notification)',
    `<div class="row" style="gap:6px">
        <input class="input mono" readonly value="${ui.esc(g.callback_url || url.host)}" style="word-break:break-all">
        <button class="btn btn-ghost btn-sm" type="button" data-salin-value="${ui.esc(g.callback_url || url.host)}">${ui.icon('copy', 14)} Salin</button>
      </div>`, g.callback_url
      ? 'Memakai Callback URL khusus dari gateway ini. Kosongkan field Callback URL pada Edit agar memakai URL default sistem.'
      : `URL default sistem: <span class="mono">${ui.esc(url.host)}</span>`
        + (url.situs && url.situs !== url.host ? ` · alternatif domain website: <span class="mono">${ui.esc(url.situs)}</span>` : ''),
    'full')}
        ${ui.fldRaw('RSA Public Key merchant (salin ke dashboard Winpay)',
    `<div class="row" style="gap:6px;align-items:flex-start">
          <textarea class="input mono" rows="4" readonly id="${id}-pub">${ui.esc(pubMerchant || '')}</textarea>
          <button class="btn btn-ghost btn-sm" type="button" data-salin-target="${id}-pub" ${pubMerchant ? '' : 'disabled'}>${ui.icon('copy', 14)} Salin</button>
        </div>`, pubMerchant
      ? 'Tempel ke <strong>Setting → API SNAP (BI) → “RSA Public Key”</strong> di dashboard Winpay.'
      : 'Belum bisa ditampilkan — RSA Private Key gateway ini belum diisi/valid. Isi lewat tombol Edit.', 'full')}
        ${ui.fldRaw('Public Key Winpay (verifikasi callback)',
    `<div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
          ${pubWinpay ? ui.badge('terisi', 'green') : ui.badge('belum diisi', 'amber')}
          <span class="small muted">${pubWinpay
      ? 'Signature callback (X-SIGNATURE) diverifikasi memakai kunci ini, lalu status tetap dicek ke API Winpay.'
      : 'Tanpa kunci ini, status pembayaran diverifikasi langsung ke API Winpay saat callback masuk.'}</span>
        </div>`, 'Salin dari dashboard Winpay → Setting → API SNAP (BI) → “Public Key” → Selengkapnya.', 'full')}
      </div>
      <div class="sub-box" style="margin-top:12px">
        <h4>${ui.icon('link', 14)} URL Callback per produk (Winpay SNAP)</h4>
        <p class="small muted" style="margin:-4px 0 10px">Tempel salah satu bentuk di bawah ke dashboard Winpay
          (<strong>Setting → API SNAP (BI) → URL Callback</strong>). Keduanya diterima aplikasi ini — URL dasar
          maupun URL yang sudah berisi akhiran path SNAP.</p>
        ${ui.tabel([{ label: 'Produk' }, { label: 'Path SNAP' }, { label: 'URL lengkap (salin)' }],
    urlCallbackSnap(res, req, g).map(u => ({
      cells: [
        { html: `<strong>${ui.esc(u.label)}</strong>` },
        { html: `<span class="mono small">${ui.esc(u.path)}</span>` },
        {
          html: `<div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
            <span class="mono small" style="word-break:break-all">${ui.esc(u.lengkap)}</span>
            <button class="btn btn-ghost btn-xs" type="button" data-salin-value="${ui.esc(u.lengkap)}">${ui.icon('copy', 13)} Salin</button>
          </div>`
        }
      ]
    })), { empty: '' })}
      </div>
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:10px">
        <form method="post" action="${base}/admin/integrasi/payment/${g.id}/tes" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <button class="btn btn-teal btn-sm">${ui.icon('plug', 14)} Tes koneksi ke Winpay</button>
        </form>
        <form method="post" action="${base}/admin/integrasi/payment/${g.id}/uji-qris" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <button class="btn btn-ghost btn-sm">${ui.icon('qr', 14)} Uji produk QRIS</button>
        </form>
        <form method="post" action="${base}/admin/integrasi/payment/${g.id}/uji-channel" class="inline">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <button class="btn btn-ghost btn-sm" data-confirm="Uji SEMUA channel (bank + Indomaret/Alfamart/Fastpay)? Setiap channel dibuat kode bayar Rp 1.000 lalu langsung dibatalkan.">
            ${ui.icon('layers', 14)} Uji semua channel (bank &amp; gerai)</button>
        </form>
        <button class="btn btn-ghost btn-sm" type="button" data-edit-gateway="${g.id}">${ui.icon('edit', 14)} Edit kredensial</button>
      </div>
      <p class="small muted" style="margin:8px 0 0">Channel Virtual Account yang dipakai: <strong>${ui.esc(w.vaChannel(g.bank) || 'BRI')}</strong>
        ${w.vaChannel(g.bank) ? '(dari kolom Bank gateway ini)' : '(default BRI — isi kolom Bank untuk memilih bank lain)'} ·
        metode: <strong>${g.bank && !w.vaChannel(g.bank) ? 'QRIS dulu, lalu VA BRI' : (w.vaChannel(g.bank) ? 'Virtual Account' : 'QRIS dulu, lalu VA BRI')}</strong>.</p>
    </div>`;
  }).join('');

  return `<section class="card" id="kartu-winpay" style="margin-bottom:16px">
    <header class="card-head"><div><h2>${ui.icon('qr', 16)} Kredensial Winpay SNAP</h2>
      <p>Nilai yang diminta dashboard Winpay → Setting → API SNAP (BI)</p></div>
      <a class="btn btn-xs btn-ghost" href="https://docs.winpay.id/category/snap-api" target="_blank" rel="noopener">
        ${ui.icon('book', 13)} Dokumentasi SNAP</a></header>
    <div class="card-body">${petunjuk}${isi}</div>
  </section>`;
}

/* ---------------------------------------------------------------- halaman */

function halamanPg(res, req) {
  const base = res.locals.base;
  const daftar = pg.daftar();
  const info = pg.ringkas();
  const aktifGlobal = String(getSetting('pg.aktif', '0')) === '1';
  const referralXendit = String(getSetting('pg.referral_xendit', '') || '');
  const referralTripay = String(getSetting('pg.referral_tripay', '') || '');

  const chips = `<div class="chips" style="margin-bottom:14px">
    <a class="chip" href="${base}/admin/integrasi">${ui.icon('settings', 13)} Pengaturan</a>
    <a class="chip" href="${base}/admin/integrasi/log?layanan=payment">${ui.icon('chart', 13)} Health Integrasi</a>
    <a class="chip" href="${base}/admin/mikrotik">${ui.icon('router', 13)} Router</a>
    <a class="chip" href="${base}/admin/integrasi/whatsapp">${ui.icon('chat', 13)} WhatsApp</a>
    <a class="chip" href="${base}/admin/integrasi/telegram">${ui.icon('send', 13)} Telegram</a>
    <a class="chip" href="${base}/admin/integrasi/email">${ui.icon('mail', 13)} Email</a>
    <a class="chip" href="${base}/admin/billing/jadwal">${ui.icon('bell', 13)} SMS</a>
    <a class="chip active" href="${base}/admin/integrasi/payment">${ui.icon('wallet', 13)} Payment Gateway</a>
    <a class="chip" href="${base}/admin/integrasi/mutasi">${ui.icon('database', 13)} Mutasi</a>
    <a class="chip" href="${base}/admin/integrasi/qris">${ui.icon('qr', 13)} QRIS</a>
  </div>`;

  const baris = daftar.map((g, i) => {
    const v = VENDOR[g.vendor] || { nama: g.vendor };
    const url = g.callback_url || webhookDefault(res, g.vendor, req).host;
    return {
      cells: [
        { html: String(i + 1), cls: 'num' },
        { html: `${ui.badge(v.nama, g.vendor === 'xendit' ? 'teal' : 'sky')}
          <span class="sub">${g.api_key ? 'API key terisi' : ui.badge('API key kosong', 'amber')}
          · ${g.mode === 'production' ? 'Production' : 'Sandbox'}</span>` },
        { html: g.bank ? ui.esc(g.bank) : '<span class="muted">-</span>' },
        {
          html: g.vendor === 'winpay'
            ? `<span class="mono small">${ui.esc(String(g.api_key || '').slice(0, 8))}${g.api_key ? '…' : ''}</span>
               <span class="sub">Client ID (X-PARTNER-ID)</span>`
            : (g.merchant_code ? `<span class="mono">${ui.esc(g.merchant_code)}</span>` : '<span class="muted">-</span>')
        },
        { html: `<span class="small" style="word-break:break-all">${ui.esc(url)}</span>` },
        { html: ui.rp(g.biaya_admin), cls: 'num' },
        { html: `${ui.num(g.expired_hari || Math.ceil((g.expired_jam || 24) / 24))} hari` },
        { html: statusBadge(g) + (String(getSetting('pg.provider', '') || '').toLowerCase() === g.vendor
          ? ' ' + ui.badge('Utama', 'green')
          : '') },
        {
          html: `<div class="acts">
            <form method="post" action="${base}/admin/integrasi/payment/${g.id}/utama" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act" type="submit" title="Jadikan gateway utama (dipakai saat bayar online)"
                data-confirm="Jadikan ${ui.esc(v.nama)} gateway utama untuk pembayaran online?">${ui.icon('check', 15)}</button></form>
            <button class="act" type="button" title="Edit" data-edit-gateway="${g.id}">${ui.icon('edit', 15)}</button>
            <form method="post" action="${base}/admin/integrasi/payment/${g.id}/tes" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act" type="submit" title="Tes integrasi">${ui.icon('plug', 15)}</button></form>
            <button class="act" type="button" title="Info callback" data-callback-gateway="${g.id}">${ui.icon('copy', 15)}</button>
            <form method="post" action="${base}/admin/integrasi/payment/${g.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" type="submit" title="Hapus" data-confirm="Hapus gateway ${ui.esc(v.nama)}${g.merchant_code ? ' (' + ui.esc(g.merchant_code) + ')' : ''}?">${ui.icon('trash', 15)}</button></form>
          </div>`, cls: 'act-cell'
        }
      ]
    };
  });

  const body = `
  <div class="row between" style="margin-bottom:12px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi">← Kembali ke Integrasi</a>
    <span class="small muted">${ui.num(info.aktif)} aktif · ${ui.num(info.total)} gateway ·
      vendor dipakai: <strong>${ui.esc(VENDOR[info.vendorAktif] ? VENDOR[info.vendorAktif].nama : '-')}</strong></span>
  </div>
  ${chips}

  <div class="pg-status ${aktifGlobal ? 'on' : 'off'}">
    <span class="pg-status-label">${aktifGlobal ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate')} Payment Gateway</span>
    <span class="small muted">${aktifGlobal
    ? 'Pembayaran online dipakai pada halaman invoice pelanggan.'
    : 'Pembayaran online dimatikan — pelanggan membayar manual (kas/transfer).'}</span>
    <form method="post" action="${base}/admin/integrasi/payment/aktif" class="inline">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}">
      <input type="hidden" name="aktif" value="${aktifGlobal ? '0' : '1'}">
      <button class="btn btn-sm ${aktifGlobal ? 'btn-ghost' : 'btn-primary'}">
        ${aktifGlobal ? ui.icon('power', 14) + ' Nonaktifkan' : ui.icon('check', 14) + ' Aktifkan'}</button>
    </form>
  </div>

  <section class="card" style="margin-bottom:16px">
    <header class="card-head"><div><h2>${ui.icon('users', 16)} Daftar Payment Gateway</h2>
      <p>Gunakan tombol berikut jika ingin membuat akun vendor payment gateway baru dengan referral yang sudah Anda dapatkan.</p></div></header>
    <div class="card-body">
      <div class="pg-referral">
        <div class="pg-referral-kode">
          <span class="small muted">Kode referral Xendit</span>
          <strong class="mono" data-referral-xendit>${referralXendit ? ui.esc(referralXendit) : '(belum diisi)'}</strong>
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <a class="btn btn-ghost btn-sm" href="https://tripay.co.id" target="_blank" rel="noopener">${ui.icon('globe', 14)} Daftar Tripay</a>
          <a class="btn btn-ghost btn-sm" href="https://dashboard.xendit.co/register" target="_blank" rel="noopener">${ui.icon('globe', 14)} Daftar Xendit</a>
          <button class="btn btn-ghost btn-sm" type="button" data-salin-referral ${referralXendit ? '' : 'disabled'}>
            ${ui.icon('copy', 14)} Salin Referral Xendit</button>
        </div>
      </div>
      <form method="post" action="${base}/admin/integrasi/payment/referral" class="pg-referral-form">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        ${ui.fld('Kode referral Xendit', ui.input('referral_xendit', referralXendit, { placeholder: 'mis. 47278567' }), 'Dipakai tombol Daftar/Salin referral di atas.')}
        ${ui.fld('Kode referral Tripay', ui.input('referral_tripay', referralTripay, { placeholder: 'opsional' }))}
        <div class="pg-referral-aksi"><button class="btn btn-ghost btn-sm">${ui.icon('check', 14)} Simpan referral</button></div>
      </form>
    </div>
  </section>

  ${kartuWinpay(res, req)}

  <section class="card">
    <header class="card-head">
      <div><h2>${ui.icon('wallet', 16)} Payment Gateway</h2>
        <p>Kelola vendor pembayaran online dan Virtual Account. Satu baris = satu konfigurasi gateway.
          Gunakan callback default sistem untuk pengaturan vendor payment gateway dan Virtual Account.</p></div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary btn-sm" type="button" id="btn-gateway-baru">${ui.icon('plus', 15)} Tambah Gateway</button>
        <button class="btn btn-ghost btn-sm" type="button" id="btn-info-callback">${ui.icon('info', 15)} Info Callback &amp; IP Server</button>
      </div>
    </header>
    <div class="card-body">
      ${ui.tabel([
      { label: 'No', cls: 'num' }, { label: 'Vendor' }, { label: 'Bank' }, { label: 'Merchant Code' },
      { label: 'Callback URL' }, { label: 'Biaya Admin', cls: 'num' }, { label: 'Expired' },
      { label: 'Status' }, { label: 'Aksi', cls: 'act-cell' }
    ], baris, { cls: 'pg-table', empty: 'Belum ada payment gateway. Klik “Tambah Gateway” untuk menambahkan Xendit/Midtrans/Tripay/Duitku/BNI VA/Winpay SNAP.' })}

      <div class="wa-legend">
        <h4>Keterangan Tombol Aksi</h4>
        <div class="wa-legend-row">${ui.icon('edit', 14)} <span><strong>Edit</strong> — ubah mode, API key, biaya admin, expired, status, callback URL, keterangan, dan tipe penggunaan.</span></div>
        <div class="wa-legend-row">${ui.icon('plug', 14)} <span><strong>Tes integrasi</strong> — memanggil API vendor nyata memakai kredensial tersimpan (tidak membuat transaksi).</span></div>
        <div class="wa-legend-row">${ui.icon('copy', 14)} <span><strong>Info callback</strong> — tampilkan URL callback default &amp; cara verifikasi signature.</span></div>
        <div class="wa-legend-row">${ui.icon('trash', 14)} <span><strong>Hapus</strong> — hapus konfigurasi gateway (transaksi lama tidak diubah).</span></div>
      </div>
    </div>
  </section>

  <section class="card" style="margin-top:16px"><header class="card-head"><div><h2>Log Integrasi Payment</h2><p>20 aktivitas terakhir</p></div>
    <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/log?layanan=payment">Semua log</a></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Waktu' }, { label: 'Aksi' }, { label: 'Status' }, { label: 'Pesan' }],
    db.prepare("SELECT * FROM log_integrasi WHERE layanan = 'payment' ORDER BY id DESC LIMIT 20").all().map(l => ({
      cells: [{ html: ui.waktu(l.created_at) }, { html: ui.esc(l.aksi) },
      { html: l.status === 'ok' ? ui.badge('ok', 'green') : ui.badge('gagal', 'red') },
      { html: `<span class="small">${ui.esc(String(l.pesan || '').slice(0, 140))}</span>` }]
    })), { empty: 'Belum ada aktivitas payment gateway.' })}
    </div></section>

  ${modalGateway(res, req)}
  ${modalCallback(res, req)}
  <script>
  window.PG_DAFTAR = ${JSON.stringify(daftar.map(g => ({
    id: g.id, vendor: g.vendor, bank: g.bank || '', merchant_code: g.merchant_code || '',
    mode: g.mode, status: Number(g.status), biaya_admin: Number(g.biaya_admin || 0),
    expired_hari: Number(g.expired_hari || Math.ceil((g.expired_jam || 24) / 24)), callback_url: g.callback_url || '',
    keterangan: g.keterangan || '', tipe: pg.tipeDari(g),
    api_key_ada: !!g.api_key, private_key_ada: !!g.private_key, callback_token_ada: !!g.callback_token,
    public_key_ada: !!g.public_key, public_key_merchant: g.vendor === 'winpay' ? pg.winpay.publicDariPrivate(g.private_key || '') : '',
    callback_default: webhookDefault(res, g.vendor, req).host
  })))};
  window.PG_VENDOR = ${JSON.stringify(Object.fromEntries(Object.entries(VENDOR).map(([k, v]) => [k, {
    nama: v.nama, catatan: v.catatan, kredensial: v.kredensial
  }])))};
  window.PG_TIPE = ${JSON.stringify(pg.TIPE)};
  </script>`;
  return ui.layoutAdmin(res, {
    title: 'Payment Gateway',
    subtitle: 'Kelola vendor pembayaran online & Virtual Account',
    body,
    script: `<script src="${base}/assets/js/payment-gateway.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* --------------------------------------------------------- tes integrasi */

/**
 * Tes koneksi nyata per gateway (memakai kredensial tersimpan).
 * Tidak membuat transaksi yang menagih siapa pun.
 */
async function tesGateway(gatewayId) {
  const row = pg.ambil(gatewayId);
  if (!row) return { ok: false, message: 'Gateway tidak ditemukan.' };
  const k = pg.konfig(row.vendor);
  const nama = (VENDOR[row.vendor] || {}).nama || row.vendor;
  const mulai = Date.now();
  const catat = (hasil) => {
    util.logIntegrasi('payment', `tes integrasi ${nama}`, hasil.ok ? 'ok' : 'gagal',
      String(hasil.message).slice(0, 400), row.merchant_code || row.vendor, Date.now() - mulai);
    return hasil;
  };
  if (!row.api_key) return catat({ ok: false, message: `API Key ${nama} belum diisi.` });

  if (row.vendor === 'xendit') {
    const modeCatatan = String(row.api_key).startsWith('xnd_development_')
      ? 'API key ini bertanda development (sandbox)'
      : (/^xnd_production_/.test(row.api_key) ? 'API key production' : 'format API key tidak dikenali');
    const out = await request(`${pg.baseVendor('xendit', row.mode)}/v2/invoices?limit=1`, {
      method: 'GET', headers: { Accept: 'application/json', Authorization: 'Basic ' + Buffer.from(row.api_key + ':').toString('base64') }, timeout: 12000
    });
    if (out.status === 0) return catat({ ok: false, message: `Tidak bisa menghubungi api.xendit.co: ${out.error}` });
    if (out.status === 401 || out.status === 403) {
      return catat({ ok: false, message: `API Key ditolak Xendit (${out.status}): ${errorMessage(out)}` });
    }
    if (!out.ok) return catat({ ok: false, message: `Xendit membalas ${out.status}: ${errorMessage(out)}` });
    const jumlah = Array.isArray(out.data) ? out.data.length : 0;
    const cocokMode = (row.mode === 'production' && /^xnd_production_/.test(row.api_key))
      || (row.mode === 'sandbox' && String(row.api_key).startsWith('xnd_development_'));
    return catat({
      ok: true,
      message: `Terhubung ke Xendit dalam ${out.ms} ms · API Key diterima (${jumlah} invoice terbaca) · ${modeCatatan}`
        + (cocokMode ? '' : ` — perhatian: mode gateway disetel ${row.mode}, sesuaikan bila perlu.`)
        + (k.callbackToken ? ' · verifikasi webhook memakai Callback Token.'
          : ' · Callback Token kosong: status invoice diverifikasi ke API Xendit saat webhook masuk.')
    });
  }

  if (row.vendor === 'winpay') {
    const out = await pg.winpay.tes({
      apiKey: row.api_key, privateKey: row.private_key, publicKey: row.public_key, mode: row.mode
    });
    return catat({
      ok: out.ok,
      message: out.message,
      publicKey: out.publicKey || ''
    });
  }

  if (row.vendor === 'midtrans') {
    const host = pg.baseVendor('midtrans', row.mode);
    const out = await request(`${host}/v2/${'TES-' + Date.now()}/status`, {
      method: 'GET', headers: { Accept: 'application/json', Authorization: 'Basic ' + Buffer.from(row.api_key + ':').toString('base64') }, timeout: 12000
    });
    if (out.status === 0) return catat({ ok: false, message: `Tidak bisa menghubungi ${host}: ${out.error}` });
    if (out.status === 401 || out.status === 403) {
      return catat({ ok: false, message: `Server Key ditolak Midtrans (${out.status}): ${errorMessage(out)}` });
    }
    return catat({
      ok: true,
      message: `Terhubung ke Midtrans ${row.mode} dalam ${out.ms} ms · Server Key diterima (respons ${out.status}: ${errorMessage(out, 'order uji tidak ada')}).`
    });
  }

  if (row.vendor === 'tripay') {
    const host = pg.baseVendor('tripay', row.mode);
    const out = await request(`${host}/merchant/payment-channel`, {
      method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${row.api_key}` }, timeout: 12000
    });
    if (out.status === 0) return catat({ ok: false, message: `Tidak bisa menghubungi ${host}: ${out.error}` });
    const sukses = out.ok && (!out.data || out.data.success !== false);
    return catat({
      ok: sukses,
      message: sukses
        ? `Terhubung ke Tripay ${row.mode} dalam ${out.ms} ms · API Key diterima (${(out.data && out.data.data ? out.data.data.length : 0)} channel pembayaran).`
        : `Tripay menolak kredensial (${out.status}): ${errorMessage(out)}`
    });
  }

  if (row.vendor === 'duitku') {
    const host = pg.baseVendor('duitku', row.mode);
    const merchant = String(row.merchant_code || '');
    const amount = '10000';
    const datetime = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const signature = require('crypto').createHash('md5').update(merchant + amount + datetime + row.api_key).digest('hex');
    const out = await request(`${host}/api/merchant/paymentmethod/getpaymentmethod`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ merchantcode: merchant, amount: Number(amount), datetime, signature }), timeout: 12000
    });
    if (out.status === 0) return catat({ ok: false, message: `Tidak bisa menghubungi ${host}: ${out.error}` });
    const kode = out.data && out.data.statusCode ? String(out.data.statusCode) : '';
    const sukses = out.ok && (kode === '00' || kode === '');
    return catat({
      ok: sukses,
      message: sukses ? `Terhubung ke Duitku ${row.mode} dalam ${out.ms} ms · Merchant & API Key diterima.`
        : `Duitku menolak konfigurasi (${kode || out.status}): ${errorMessage(out)}`
    });
  }

  // BNI VA
  const bniBase = (getSetting('pg.bni_base', 'https://apibni.co.id') || '').replace(/\/$/, '');
  const out = await request(`${bniBase}/api/v1/access-token/b2b`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CLIENT-KEY': row.api_key },
    body: JSON.stringify({ grantType: 'client_credentials' }), timeout: 12000
  });
  if (out.status === 0) return catat({ ok: false, message: `Tidak bisa menghubungi ${bniBase}: ${out.error}` });
  return catat({
    ok: out.status !== 401,
    message: `Host BNI ${bniBase} terjangkau dalam ${out.ms} ms (respons ${out.status}). `
      + 'Validasi kredensial penuh dilakukan BNI memakai private key RSA saat transaksi pertama.'
  });
}

/* --------------------------------------------------------------- routes */

r.get('/integrasi/payment', auth.guard('pengaturan'), (req, res) => {
  res.send(halamanPg(res, req));
});

r.post('/integrasi/payment/simpan', auth.guard('pengaturan'), (req, res) => {
  const b = req.body || {};
  const id = util.toInt(b.id, 0);
  const lama = id ? pg.ambil(id) : null;
  if (id && !lama) return auth.go(res, '/admin/integrasi/payment', '', 'Gateway tidak ditemukan.');
  const vendor = lama ? lama.vendor : String(b.vendor || '').toLowerCase();
  if (!VENDOR[vendor]) return auth.go(res, '/admin/integrasi/payment', '', 'Vendor payment gateway tidak dikenal.');

  // Vendor tidak boleh diubah setelah dibuat (kredensial vendor lain akan kacau).
  const row = pg.simpan({ ...b, vendor }, lama ? lama.id : 0);
  auth.audit(req, lama ? 'ubah payment gateway' : 'tambah payment gateway', 'payment_gateway', row.id,
    `${VENDOR[row.vendor].nama} · ${row.mode} · ${row.status ? 'aktif' : 'nonaktif'}`);
  const catatan = row.api_key ? '' : ' Isi API Key agar gateway bisa dipakai.';
  auth.go(res, '/admin/integrasi/payment', `Gateway ${VENDOR[row.vendor].nama} disimpan.${catatan}`);
});

r.post('/integrasi/payment/:id(\\d+)/hapus', auth.guard('pengaturan'), (req, res) => {
  const row = pg.ambil(req.params.id);
  if (!row) return auth.go(res, '/admin/integrasi/payment', '', 'Gateway tidak ditemukan.');
  db.prepare('DELETE FROM payment_gateway WHERE id = ?').run(row.id);
  pg.sinkronSetting();
  auth.audit(req, 'hapus payment gateway', 'payment_gateway', row.id,
    `${(VENDOR[row.vendor] || {}).nama || row.vendor} ${row.merchant_code || ''}`.trim());
  auth.go(res, '/admin/integrasi/payment', `Gateway ${(VENDOR[row.vendor] || {}).nama || row.vendor} dihapus.`);
});

r.post('/integrasi/payment/:id(\\d+)/tes', auth.guard('pengaturan'), async (req, res) => {
  const row = pg.ambil(req.params.id);
  if (!row) return auth.go(res, '/admin/integrasi/payment', '', 'Gateway tidak ditemukan.');
  let hasil;
  try {
    hasil = await tesGateway(row.id);
  } catch (err) {
    hasil = { ok: false, message: 'Tes gagal: ' + err.message };
  }
  auth.audit(req, 'tes payment gateway', 'payment_gateway', row.id,
    `${(VENDOR[row.vendor] || {}).nama || row.vendor}: ${hasil.ok ? 'ok' : 'gagal'}`);
  auth.go(res, '/admin/integrasi/payment', hasil.ok ? hasil.message : '', hasil.ok ? '' : hasil.message);
});

r.post('/integrasi/payment/:id(\\d+)/uji-qris', auth.guard('pengaturan'), async (req, res) => {
  const row = pg.ambil(req.params.id);
  if (!row) return auth.go(res, '/admin/integrasi/payment', '', 'Gateway tidak ditemukan.');
  if (row.vendor !== 'winpay') {
    return auth.go(res, '/admin/integrasi/payment', '', 'Uji produk QRIS hanya berlaku untuk gateway Winpay (SNAP).');
  }
  let hasil;
  try {
    hasil = await pg.winpay.ujiQris({ apiKey: row.api_key, privateKey: row.private_key, mode: row.mode });
  } catch (err) {
    hasil = { ok: false, message: 'Uji QRIS gagal: ' + err.message };
  }
  util.logIntegrasi('payment', `uji produk qris winpay #${row.id}`, hasil.ok ? 'ok' : 'gagal', hasil.message, String(row.id), 0);
  auth.audit(req, 'uji produk QRIS winpay', 'payment_gateway', row.id, hasil.ok ? 'QRIS aktif' : 'QRIS ditolak');
  auth.go(res, '/admin/integrasi/payment', hasil.ok ? hasil.message : '', hasil.ok ? '' : hasil.message);
});

/** Uji SEMUA channel (bank + gerai) — buat & batalkan kode bayar Rp 1.000 per channel. */
r.post('/integrasi/payment/:id(\\d+)/uji-channel', auth.guard('pengaturan'), async (req, res) => {
  const row = pg.ambil(req.params.id);
  if (!row) return auth.go(res, '/admin/integrasi/payment', '', 'Gateway tidak ditemukan.');
  if (row.vendor !== 'winpay') {
    return auth.go(res, '/admin/integrasi/payment', '', 'Uji channel hanya berlaku untuk gateway Winpay (SNAP).');
  }
  let hasil;
  try {
    hasil = await pg.winpay.ujiChannel({ apiKey: row.api_key, privateKey: row.private_key, mode: row.mode });
  } catch (err) {
    hasil = { ok: false, message: 'Uji channel gagal: ' + err.message, hasil: [] };
  }
  /* Simpan channel default terbaik = channel pertama yang aktif (bank dulu). */
  if (hasil.ok) {
    const utama = (hasil.bank && hasil.bank[0]) || (hasil.retail && hasil.retail[0]) || '';
    if (utama) setSetting('winpay.channel_terakhir', utama);
  }
  const rincian = (hasil.hasil || []).map(h => `${h.label}: ${h.aktif ? 'AKTIF' : 'TIDAK AKTIF — ' + h.message}`).join(' · ');
  util.logIntegrasi('payment', `uji semua channel winpay #${row.id}`, hasil.ok ? 'ok' : 'gagal',
    `${hasil.message} ${rincian}`.slice(0, 900), String(row.id), 0);
  auth.audit(req, 'uji channel winpay', 'payment_gateway', row.id,
    `aktif: ${(hasil.aktif || []).join(', ') || '-'}`);
  auth.go(res, '/admin/integrasi/payment',
    hasil.ok ? `${hasil.message} ${rincian}` : '',
    hasil.ok ? '' : `${hasil.message} ${rincian}`.trim());
});

r.post('/integrasi/payment/:id(\\d+)/utama', auth.guard('pengaturan'), (req, res) => {
  const row = pg.ambil(req.params.id);
  if (!row) return auth.go(res, '/admin/integrasi/payment', '', 'Gateway tidak ditemukan.');
  setSetting('pg.provider', row.vendor);
  db.prepare('UPDATE payment_gateway SET status = 1 WHERE id = ?').run(row.id);
  auth.audit(req, 'jadikan gateway utama', 'payment_gateway', row.id, row.vendor);
  auth.go(res, '/admin/integrasi/payment',
    `Gateway ${(VENDOR[row.vendor] || {}).nama || row.vendor} dijadikan gateway UTAMA untuk pembayaran online dan diaktifkan.`);
});

r.post('/integrasi/payment/aktif', auth.guard('pengaturan'), (req, res) => {
  const jadi = String(req.body.aktif) === '1';
  setSetting('pg.aktif', jadi ? '1' : '0');
  auth.audit(req, jadi ? 'aktifkan payment gateway' : 'nonaktifkan payment gateway', 'settings', null, '');
  auth.go(res, '/admin/integrasi/payment', `Payment gateway ${jadi ? 'diaktifkan' : 'dinonaktifkan'}.`);
});

r.post('/integrasi/payment/referral', auth.guard('pengaturan'), (req, res) => {
  setSetting('pg.referral_xendit', String(req.body.referral_xendit || '').trim().slice(0, 40));
  setSetting('pg.referral_tripay', String(req.body.referral_tripay || '').trim().slice(0, 40));
  auth.audit(req, 'ubah kode referral payment', 'settings', null,
    `xendit=${req.body.referral_xendit || ''} tripay=${req.body.referral_tripay || ''}`);
  auth.go(res, '/admin/integrasi/payment', 'Kode referral disimpan.');
});

module.exports = { r, halamanPg, tesGateway, VENDOR: VENDOR_NAMA };

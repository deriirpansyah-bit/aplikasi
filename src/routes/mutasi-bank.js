'use strict';

/**
 * Integrasi → Mutasi Bank.
 *
 * Pengaturan vendor mutasi rekening (Moota / webhook bank generik) mengikuti
 * aplikasi billing referensi: daftar integrasi + modal “Pengaturan Integrasi”
 * dengan Token/API Key, Token Secret Webhook, Kirim Webhook ke WhatsApp,
 * No WhatsApp, Ubah Status Tagihan Otomatis, Pembatasan IP Webhook + whitelist,
 * serta Text Pemasukan / Text Pengeluaran (template pesan WhatsApp).
 *
 * Semua sakelar di halaman ini benar-benar dipakai oleh
 * `src/lib/mutasi.js` saat webhook mutasi diterima (lihat routes/webhook.js):
 * pencocokan nominal → status tagihan, pengiriman WhatsApp, dan pembatasan IP.
 */

const express = require('express');
const { db, getSetting, setSetting, MUTASI_TEXT_DEFAULT } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const mutasi = require('../lib/mutasi');
const moota = require('../integrations/moota');

const r = express.Router();

const VENDOR = mutasi.VENDOR;

/**
 * URL webhook publik untuk satu integrasi.
 *
 * Dipakai HOST yang sedang diakses (bukan hanya `situs.website`): aplikasi ini
 * hidup di subdomain platform, sedangkan `situs.website` bisa berisi domain lain
 * yang belum tentu menunjuk ke sini — URL yang salah membuat webhook Moota tidak
 * pernah sampai. `situs.website` tetap dipakai sebagai alternatif yang ditampilkan.
 */
function webhookUrl(res, akun, req) {
  const base = res && res.locals ? String(res.locals.base || '') : '';
  const situs = String(getSetting('situs.website', '') || '').replace(/\/+$/, '');
  const pathUrl = `/webhook/mutasi/${akun && akun.webhook_key ? akun.webhook_key : '<kode-webhook>'}`;
  const r = req || (res && res.req);
  if (r && r.get) {
    const host = r.get('host') || '';
    if (host) {
      const proto = String(r.headers['x-forwarded-proto'] || r.protocol || 'https').split(',')[0].trim();
      return `${proto}://${host}${base}${pathUrl}`;
    }
  }
  return `${situs}${base}${pathUrl}`;
}

/**
 * URL yang BENAR-BENAR dikenali aplikasi. Dipakai untuk menampilkan pilihan:
 *  - `utama`    : /webhook/mutasi/<key> pada host yang diakses (disarankan)
 *  - `singkat`  : /webhook pada host yang diakses (diterima juga, untuk Moota yang
 *                 sudah terlanjur memakai https://domain/webhook)
 *  - `lengkap`  : URL + ?token=SECRET supaya bisa langsung ditempel di Moota
 */
function urlWebhook(res, akun, req) {
  const base = String(res.locals.base || '');
  const r = req || (res && res.req);
  let origin = '';
  if (r && r.get) {
    const proto = String(r.headers['x-forwarded-proto'] || r.protocol || 'https').split(',')[0].trim();
    const host = r.get('host');
    if (host) origin = `${proto}://${host}${base}`;
  }
  if (!origin) {
    const situs = String(getSetting('situs.website', '') || '').replace(/\/+$/, '');
    origin = `${situs}${base}`;
  }
  const secret = akun ? mutasi.secretAkun(akun) : '';
  const kunci = akun && akun.webhook_key ? akun.webhook_key : '<kode-webhook>';
  // URL yang dipakai di dashboard vendor: /mutation/webhook (permintaan pemilik aplikasi).
  const utama = `${origin}/mutation/webhook`;
  const perKunci = `${origin}/mutation/webhook/${kunci}`;
  const tokenAkhir = (u) => (secret ? `${u}?token=${encodeURIComponent(secret)}` : u);
  return {
    origin,
    utama,
    utamaToken: tokenAkhir(utama),
    perKunci,
    perKunciToken: tokenAkhir(perKunci),
    kompatibel: perKunci,
    kompatibelToken: tokenAkhir(perKunci),
    lama: `${origin}/webhook`,
    lamaToken: tokenAkhir(`${origin}/webhook`),
    key: kunci,
    adaSecret: !!secret
  };
}

/** URL alternatif bila pemilik memakai domain sendiri (situs.website). */
function webhookUrlSitus(res, akun) {
  const situs = String(getSetting('situs.website', '') || '').replace(/\/+$/, '');
  const base = res && res.locals ? String(res.locals.base || '') : '';
  return situs ? `${situs}${base}/webhook/mutasi/${akun.webhook_key}` : '';
}

function badgeStatus(aktif) {
  return Number(aktif) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate');
}

/** Ringkasan bentuk token (panjang & JWT utuh) — supaya paste terpotong langsung terlihat. */
function badgeToken(akun) {
  if (!akun.token) return '';
  const cek = moota.validasiToken(akun.token);
  const panjang = `${ui.num(cek.panjang)} karakter`;
  if (!cek.ok) return `${ui.badge('token bermasalah', 'red')} <span class="sub">${panjang}</span>`;
  if (!cek.jwt) return `${ui.badge('non-JWT', 'slate')} <span class="sub">${panjang}</span>`;
  const hari = cek.info && cek.info.kedaluwarsaDetik != null ? Math.round(cek.info.kedaluwarsaDetik / 86400) : null;
  return `${ui.badge('JWT utuh', 'green')} <span class="sub">${panjang}${hari == null ? '' : ` · berlaku ${ui.num(hari)} hari lagi`}</span>`;
}

/** Sampling nilai contoh untuk pratinjau Text Pemasukan / Pengeluaran. */
function contoh() {
  return {
    norek: '1234567890', nominal: 150000, remark: 'TRANSFER BCA 150000',
    saldo: 1250000, date: ui.today(), mutasi_id: 'Mt-0001'
  };
}

function contohMasuk(akun) { return mutasi.render(mutasi.teksMasuk(akun), contoh()); }
function contohKeluar(akun) { return mutasi.render(mutasi.teksKeluar(akun), contoh()); }

/* ------------------------------------------------------------------- modal */

function modalIntegrasi(res, urlWebhookUtama) {
  const base = res.locals.base;
  const a = { vendor: 'moota', status: 1, kirim_wa: 0, auto_status: 1, batasi_ip: 0, text_masuk: '', text_keluar: '' };
  // URL yang dipakai di dashboard vendor (permintaan #2).
  const urlWebhook = urlWebhookUtama || `${String(getSetting('situs.website', '') || '').replace(/\/+$/, '')}${base}/mutation/webhook`;
  const c = contoh();

  return `<dialog class="modal modal-wide" id="modal-mutasi" aria-labelledby="judul-modal-mutasi">
  <form method="post" action="${base}/admin/integrasi/mutasi/simpan" data-modal-form>
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <input type="hidden" name="id" value="">
    <header class="modal-head">
      <h2 id="judul-modal-mutasi">Pengaturan Integrasi - Moota</h2>
      <button class="icon-btn" type="button" data-close-modal aria-label="Tutup">${ui.icon('x', 16)}</button>
    </header>
    <div class="modal-body">
      <div class="mutasi-grid">
        <div class="mutasi-form">
          ${ui.fldRaw('Vendor',
            `<div class="vendor-chip-row">
               <select class="input" name="vendor" id="f-vendor" data-vendor-select>
                 ${mutasi.VENDOR_KEYS.map(k => {
    const v = mutasi.VENDOR[k];
    return `<option value="${k}" data-api="${ui.esc(v.api || '')}" data-nama="${ui.esc(v.nama)}">`
      + `${ui.esc(v.nama)}${v.host ? ` — ${ui.esc(v.host)}` : ''}</option>`;
  }).join('')}
               </select>
               <span class="badge" data-vendor-chip>Moota — app.moota.co</span>
             </div>`, 'Pilih penyedia mutasi: <strong>app.moota.co</strong> (Moota), '
    + '<strong>app.mutasibank.co.id</strong> (MutasiBank), <strong>mesinotomatis.com</strong> (Mesin Otomatis), '
    + 'atau Webhook Bank generik. Vendor tidak bisa diubah setelah integrasi dibuat.')}
          ${ui.fld('Nama Integrasi', ui.input('nama', 'Moota', { required: true }), 'Nama tampil di daftar integrasi.')}
          ${ui.fld('Status', ui.select('status', [['1', 'Aktif'], ['0', 'Nonaktif']], '1'),
            'Integrasi nonaktif tidak diproses saat webhook/penarikan mutasi.')}
          ${ui.fld('Token / API Key', ui.textarea('token', '', { rows: 4, placeholder: 'Tempel token API dari dashboard vendor' }),
            'Dibuat di dashboard vendor (Moota: menu Integrasi → Token). Kosongkan saat edit bila tidak ingin mengubah token tersimpan.', 'full')}
          ${ui.fldRaw('Base URL API', `<input class="input" name="base_url" id="f-base_url" value="${ui.esc(mutasi.VENDOR.moota.api)}">
            <span class="fld-hint" id="hint-base">Otomatis mengikuti vendor yang dipilih. Ubah hanya bila memakai endpoint sandbox/proxy.</span>`,
    '', 'full')}
          ${ui.fld('Token Secret Webhook', ui.input('webhook_secret', '', { placeholder: 'Secret token dari menu Webhook Moota' }),
            'Diverifikasi saat webhook masuk (query <span class="mono">?token=</span> atau header <span class="mono">X-Moota-Token</span>).', 'full')}
          ${ui.fld('Kirim Webhook Ke Whatsapp', ui.select('kirim_wa', [['1', 'Aktif'], ['0', 'Nonaktif']], '0'),
            'Kirim notifikasi tiap mutasi ke nomor WhatsApp di bawah.')}
          ${ui.fld('No Whatsapp', ui.input('no_wa', '', { placeholder: '0812xxxxxxx, 0813xxxxxxx' }),
            'Batasi dengan koma (,) jika mau kirim ke beberapa nomor.')}
          ${ui.fld('Ubah Status Tagihan Otomatis', ui.select('auto_status', [['1', 'Aktif'], ['0', 'Nonaktif']], '1'),
            'Mutasi masuk yang nominalnya sama dengan sisa tagihan langsung melunasi tagihan itu.')}
          ${ui.fld('Pembatasan IP Webhook', ui.select('batasi_ip', [['0', 'Tanpa whitelist IP'], ['1', 'Wajib whitelist IP']], '0'),
            'Bila “Wajib”, hanya IP di whitelist yang boleh memanggil webhook.')}
          ${ui.fld('Whitelist IP Webhook', ui.input('whitelist_ip', '', { placeholder: '103.236.201.178, 202.10.0.0/24' }),
            'Pisahkan beberapa IP dengan koma. Mendukung notasi CIDR.', 'full')}
          ${ui.fldRaw('Text Pemasukan',
            `<textarea class="input mono" name="text_masuk" id="f-text_masuk" rows="5" data-preview="masuk">${ui.esc(mutasi.teksMasuk(a))}</textarea>`,
            `Placeholder: ${mutasi.PLACEHOLDER.map(p => `<span class="mono">${ui.esc(p)}</span>`).join(' ')}`, 'full')}
          ${ui.fldRaw('Text Pengeluaran',
            `<textarea class="input mono" name="text_keluar" id="f-text_keluar" rows="5" data-preview="keluar">${ui.esc(mutasi.teksKeluar(a))}</textarea>`,
            'Pesan ini dikirim untuk mutasi keluar (debit) bila Kirim Webhook ke WhatsApp aktif.', 'full')}
        </div>
        <aside class="mutasi-help">
          <h4 data-help-judul>Cara Integrasi Moota</h4>
          ${mutasi.VENDOR_KEYS.map(k => {
    const v = mutasi.VENDOR[k];
    return `<ol class="mutasi-steps" data-help="${k}"${k === 'moota' ? '' : ' hidden'}>
            <li>Silahkan daftar atau login ke ${ui.esc(v.nama)}${v.daftar
      ? ` — <a href="${ui.esc(v.daftar)}" target="_blank" rel="noopener">Klik Disini</a>` : ''}.</li>
            <li><strong>Tambah Bank</strong>${v.host ? ` (dashboard <span class="mono">${ui.esc(v.host)}</span>)` : ''}.</li>
            <li>Ke menu integrasi buat token, token nya masukkan ke kolom <strong>Token / API Key</strong> di billing.</li>
            <li>Ke menu <strong>Webhook</strong>, tambah webhook, isi URL dengan
              <span class="mono mutasi-url">${ui.esc(urlWebhook)}</span>, dan Secret Token nya masukkan ke
              <strong>Token Secret Webhook</strong> di billing.</li>
            <li>Untuk testing silahkan ke menu sandbox.</li>
          </ol>`;
  }).join('')}
          <div class="alert info" style="margin:6px 0" data-help-catatan>${ui.icon('info', 15)}
            <span>${ui.esc(mutasi.VENDOR.moota.catatan)}</span></div>
          <h4>Cara Kerja Ubah Status Tagihan Otomatis</h4>
          <ul class="mutasi-steps">
            <li>Vendor mutasi akan mengirimkan data mutasi ke billing.</li>
            <li>Billing akan menerima data mutasi masuk dan mengecek nominal yang sama dengan total tagihan
              (dengan kode unik yang telah di request oleh pelanggan / admin / operator / system).</li>
            <li>Jika ada data nominal yang sesuai maka billing akan otomatis mengubah status tagihan menjadi
              <strong>LUNAS</strong> dan open isolir beserta kirim info ke Whatsapp Admin (bukan ke pelanggan)
              untuk pengecekan ulang.</li>
            <li>Jika terdapat double nominal yang sama di billing, maka akan ada notif ke Whatsapp yang ada di webhook
              untuk segera mencek dan tentukan data pelanggan mana yang cocok agar segera update status tagihan.</li>
          </ul>
          <h4>Sample Text</h4>
          <p class="fld-hint">Placeholder: ${mutasi.PLACEHOLDER.map(p => `<span class="mono">${ui.esc(p)}</span>`).join(', ')}</p>
          <div class="mutasi-sample">
            <div class="mutasi-sample-head">Data Mutasi Masuk</div>
            <pre class="mono" id="sample-masuk">${ui.esc(contohMasuk(a))}</pre>
          </div>
          <div class="mutasi-sample">
            <div class="mutasi-sample-head">Data Mutasi Keluar</div>
            <pre class="mono" id="sample-keluar">${ui.esc(contohKeluar(a))}</pre>
          </div>
          <p class="fld-hint">Contoh nilai: No Rekening ${ui.esc(c.norek)} · Nominal ${ui.esc(String(c.nominal))} ·
            Tanggal ${ui.esc(c.date)} · Saldo ${ui.esc(String(c.saldo))}.</p>
        </aside>
      </div>
    </div>
    <footer class="modal-foot">
      <button class="btn btn-ghost" type="button" data-reset-modal>Reset</button>
      <button class="btn btn-ghost" type="button" data-close-modal>Batal</button>
      <button class="btn btn-primary" type="submit">${ui.icon('check', 16)} Simpan</button>
    </footer>
  </form>
</dialog>`;
}

/* ------------------------------------------------------------------ halaman */

function halamanMutasi(res, req) {
  const base = res.locals.base;
  const daftar = mutasi.daftar();
  const totalMutasi = db.prepare('SELECT COUNT(*) AS c FROM mutasi_bank').get().c;
  const mutasiMoota = db.prepare("SELECT COUNT(*) AS c FROM mutasi_bank WHERE sumber <> 'manual'").get().c;
  const lunasOtomatis = db.prepare("SELECT COUNT(*) AS c FROM mutasi_bank WHERE terrekonsiliasi = 1").get().c;

  const tabs = `<div class="chips" style="margin-bottom:14px">
    <a class="chip active" href="${base}/admin/integrasi/mutasi">${ui.icon('settings', 13)} Pengaturan</a>
    <a class="chip" href="${base}/admin/integrasi/log?layanan=moota">${ui.icon('chart', 13)} Health Integrasi</a>
    <a class="chip" href="${base}/admin/mikrotik">${ui.icon('router', 13)} Router</a>
    <a class="chip" href="${base}/admin/integrasi/whatsapp">${ui.icon('chat', 13)} WhatsApp</a>
    <a class="chip" href="${base}/admin/integrasi/telegram">${ui.icon('send', 13)} Telegram</a>
    <a class="chip" href="${base}/admin/integrasi/email">${ui.icon('mail', 13)} Email</a>
    <a class="chip" href="${base}/admin/billing/jadwal">${ui.icon('bell', 13)} SMS</a>
    <a class="chip" href="${base}/admin/integrasi/payment">${ui.icon('wallet', 13)} Payment Gateway</a>
  </div>`;

  const baris = daftar.map((a, i) => ({
    cells: [
      { html: String(i + 1) },
      { html: `<strong>${ui.esc(mutasi.infoVendor(a.vendor).nama)}</strong>
        ${mutasi.infoVendor(a.vendor).host ? `<span class="sub mono">${ui.esc(mutasi.infoVendor(a.vendor).host)}</span>` : ''}
        <span class="sub">${ui.esc(a.nama)}</span>
        <span class="sub mono">${ui.esc(webhookUrl(res, a, req))}</span>` },
      { html: `<span class="small">Token: ${a.token ? `<span class="mono">${ui.esc(String(a.token).slice(0, 8))}…</span> ${badgeToken(a)}` : ui.badge('belum diisi', 'amber')}</span>
        <span class="sub">WA mutasi: ${Number(a.kirim_wa) ? (a.no_wa ? ui.badge('aktif', 'green') : ui.badge('nomor kosong', 'amber')) : ui.badge('nonaktif', 'slate')}
        · Auto status tagihan: ${Number(a.auto_status) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate')}</span>
        <span class="sub">IP webhook: ${Number(a.batasi_ip) ? ui.esc(a.whitelist_ip || 'whitelist kosong') : 'tanpa whitelist'}</span>` },
      { html: badgeStatus(a.status) + (a.terakhir_at ? `<span class="sub">${ui.waktu(a.terakhir_at)}</span>` : '<span class="sub">belum ada mutasi</span>') },
      { html: `<div class="acts">
          <button class="act" type="button" title="Edit" data-edit-mutasi="${a.id}">${ui.icon('edit', 15)}</button>
          <a class="act" title="Profil" href="${base}/admin/integrasi/mutasi/${a.id}/profil">${ui.icon('eye', 15)}</a>
          <form method="post" action="${base}/admin/integrasi/mutasi/${a.id}/blank" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act" type="submit" title="Blank — kembalikan Text Pemasukan/Pengeluaran ke template bawaan">${ui.icon('file', 15)}</button></form>
          <a class="act" title="Mutasi" href="${base}/admin/keuangan/mutasi?sumber=${encodeURIComponent(a.vendor)}">${ui.icon('database', 15)}</a>
          <form method="post" action="${base}/admin/integrasi/mutasi/${a.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" type="submit" title="Hapus" data-confirm="Hapus integrasi ${ui.esc(a.nama)}? Mutasi yang sudah tercatat tidak dihapus.">${ui.icon('trash', 15)}</button></form>
        </div>`, cls: 'act-cell' }
    ]
  }));

  const body = `
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi">← Kembali ke Integrasi</a>
    <span class="small muted">${ui.num(daftar.length)} integrasi · ${ui.num(totalMutasi)} mutasi tercatat ·
      ${ui.num(lunasOtomatis)} tagihan lunas otomatis</span>
  </div>
  ${tabs}
  <div class="alert info">${ui.icon('info', 17)}
    <span>Pengaturan vendor mutasi: <strong>Moota</strong> (app.moota.co), <strong>MutasiBank</strong>
    (app.mutasibank.co.id), <strong>Mesin Otomatis</strong> (mesinotomatis.com), dan Webhook Bank generik.
    URL webhook aplikasi: <span class="mono">${ui.esc(urlWebhook(res, null, req).utama)}</span>.
    Webhook diverifikasi dengan Token Secret; bila pembatasan IP diaktifkan, hanya IP di whitelist yang dilayani
    (permintaan lain dijawab 403). Mutasi masuk yang nominalnya sama dengan sisa tagihan otomatis melunasi tagihan
    (termasuk nominal + kode unik) dan mengirim WhatsApp sesuai Text Pemasukan. Mutasi yang sudah tercatat:
    <strong>${ui.num(mutasiMoota)}</strong> dari vendor.</span></div>

  ${(() => {
    // Peringatan konfigurasi belum lengkap — penyebab paling sering “tidak terkoneksi”.
    const kurang = daftar.filter(a => !String(a.token || '').trim() || !String(a.webhook_secret || '').trim());
    if (!kurang.length) return '';
    return `<div class="alert info" style="margin-bottom:14px">${ui.icon('warning', 17)}
      <span>${kurang.map(a => `<strong>${ui.esc(a.nama)}</strong>: `
        + [
          String(a.token || '').trim() ? '' : 'Token / API Key belum diisi (tes koneksi & tarik mutasi tidak jalan)',
          String(a.webhook_secret || '').trim() ? '' : 'Token Secret Webhook belum diisi (mutasi dari vendor ditolak)'
        ].filter(Boolean).join(' · ')).join('<br>')}
        <br>Klik <strong>Edit</strong> pada integrasi tersebut lalu <strong>Simpan</strong> — Token Secret akan
        dibuatkan otomatis bila dikosongkan. Setelah itu tempel URL
        <span class="mono">${ui.esc(urlWebhook(res, null, req).utama)}</span> + Secret Token di dashboard vendor,
        lalu tekan <strong>Check URL</strong>.</span></div>`;
  })()}

  <section class="card">
    <header class="card-head">
      <div><h2>${ui.icon('database', 16)} Mutasi Bank</h2>
        <p>Kelola integrasi vendor mutasi rekening dan notifikasi otomatisnya.</p></div>
      <button class="btn btn-primary btn-sm" type="button" id="btn-mutasi-baru">${ui.icon('plus', 15)} Tambah</button>
    </header>
    <div class="card-body">
      ${ui.tabel([{ label: 'No', cls: 'num' }, { label: 'Vendor' }, { label: 'Konfigurasi' }, { label: 'Status' }, { label: 'Aksi', cls: 'act-cell' }],
        baris, { cls: 'mutasi-table', empty: 'Belum ada integrasi mutasi. Klik “Tambah” untuk menghubungkan Moota atau webhook bank.' })}

      <div class="wa-legend">
        <h4>Keterangan Tombol Aksi</h4>
        <div class="wa-legend-row">${ui.icon('edit', 14)} <span><strong>Edit</strong> — ubah token, secret webhook, nomor WhatsApp, whitelist IP, dan template pesan.</span></div>
        <div class="wa-legend-row">${ui.icon('eye', 14)} <span><strong>Profil</strong> — detail integrasi: URL webhook, contoh payload uji, dan statistik mutasi.</span></div>
        <div class="wa-legend-row">${ui.icon('file', 14)} <span><strong>Blank</strong> — kembalikan Text Pemasukan &amp; Text Pengeluaran ke template bawaan.</span></div>
        <div class="wa-legend-row">${ui.icon('database', 14)} <span><strong>Mutasi</strong> — buka daftar mutasi rekening dari vendor ini.</span></div>
        <div class="wa-legend-row">${ui.icon('trash', 14)} <span><strong>Hapus</strong> — hapus konfigurasi integrasi (mutasi yang sudah tercatat tetap disimpan).</span></div>
      </div>
    </div>
  </section>

  ${modalIntegrasi(res, urlWebhook(res, null, req).utama)}
  <script>
  window.MUTASI_TEXT_DEFAULT = ${JSON.stringify(mutasi.TEXT_DEFAULT)};
  window.MUTASI_VENDOR = ${JSON.stringify(Object.fromEntries(mutasi.VENDOR_KEYS.map(k => [k, {
    nama: mutasi.VENDOR[k].nama, host: mutasi.VENDOR[k].host, api: mutasi.VENDOR[k].api,
    catatan: mutasi.VENDOR[k].catatan, tarik: !!mutasi.VENDOR[k].tarik
  }])))};
  window.MUTASI_DAFTAR = ${JSON.stringify(daftar.map(a => ({
    id: a.id, vendor: a.vendor, nama: a.nama, token: '', base_url: a.base_url || '', status: Number(a.status),
    kirim_wa: Number(a.kirim_wa), no_wa: a.no_wa || '', auto_status: Number(a.auto_status),
    batasi_ip: Number(a.batasi_ip), whitelist_ip: a.whitelist_ip || '',
    text_masuk: mutasi.teksMasuk(a), text_keluar: mutasi.teksKeluar(a),
    webhook_secret_ada: !!a.webhook_secret,
    webhook_url: webhookUrl(res, a, req)
  })))};
  </script>`;
  return ui.layoutAdmin(res, {
    title: 'Mutasi Bank',
    subtitle: 'Pengaturan vendor mutasi: Moota, Mutasi Bank, Mesin Otomatis, dan Notward.',
    body,
    script: `<script src="${base}/assets/js/mutasi-bank.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* --------------------------------------------------------------- profil */

function halamanProfil(res, akun, req, optsUji) {
  const base = res.locals.base;
  const stat = db.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN terrekonsiliasi = 1 THEN 1 ELSE 0 END) AS cocok,
      SUM(CASE WHEN tipe = 'masuk' THEN 1 ELSE 0 END) AS masuk,
      SUM(CASE WHEN tipe = 'keluar' THEN 1 ELSE 0 END) AS keluar
    FROM mutasi_bank WHERE sumber = ?`).get(akun.vendor) || {};
  const terakhir = db.prepare('SELECT * FROM mutasi_bank WHERE sumber = ? ORDER BY id DESC LIMIT 8').all(akun.vendor);
  const url = webhookUrl(res, akun, req);
  const urlSitus = webhookUrlSitus(res, akun);
  const wu = urlWebhook(res, akun, req);
  const uji = optsUji || null;
  const vendorInfo = mutasi.infoVendor(akun.vendor);
  const bisaTarik = mutasi.dukungTarik(akun);
  const infoToken = bisaTarik ? moota.infoToken(akun.token) : { scope: [], kedaluwarsa: null, kedaluwarsaDetik: null };
  const contohPayload = JSON.stringify({
    mutasi_id: 'Mt-0001', norek: '1234567890', nominal: 150000,
    tanggal: ui.today(), keterangan: 'TRANSFER BCA 150000', saldo: 1250000, tipe: 'masuk'
  }, null, 2);

  const body = `
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/mutasi">← Daftar integrasi mutasi</a>
    <span class="small muted">Terakhir dipakai: ${akun.terakhir_at ? ui.waktu(akun.terakhir_at) : 'belum pernah'}</span>
  </div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>${ui.icon('database', 16)} Profil Integrasi — ${ui.esc(akun.nama)}</h2>
      <p>${ui.esc(vendorInfo.nama)}${vendorInfo.host ? ` · <span class="mono">${ui.esc(vendorInfo.host)}</span>` : ''}</p></div>${badgeStatus(akun.status)}</header>
      <div class="card-body">
        <h4 class="small muted" style="text-transform:uppercase;margin:18px 0 8px">URL Webhook Aplikasi</h4>
        <p class="small muted" style="margin:0 0 8px">Tempel URL pertama di kolom <strong>URL</strong> pada menu
          <strong>Webhook</strong> di dashboard vendor, lalu isi kolom <strong>Secret Token</strong> dengan
          Token Secret Webhook di bawah. Jangan memakai domain tanpa
          <span class="mono">/mutation/webhook</span> — halaman lain akan menjawab 404.</p>
        ${wu.adaSecret ? '' : `<div class="alert info" style="margin:8px 0">${ui.icon('warning', 17)}
          <span>Token Secret Webhook <strong>belum diisi</strong>. Isi dulu di tombol Edit agar URL dengan
            <span class="mono">?token=</span> bisa dipakai — tanpa token, Moota akan menerima balasan 401.</span></div>`}
        <div class="wh-url">
          <div class="wh-url-baris">
            <span class="wh-url-label">${ui.badge(wu.adaSecret ? 'Disarankan' : 'Isi token dulu', wu.adaSecret ? 'green' : 'amber')} /mutation/webhook + Secret Token</span>
            <div class="wh-url-isi">
              <code class="mono">${ui.esc(wu.utamaToken)}</code>
              <button class="btn btn-ghost btn-xs" type="button" data-salin-wh="${ui.esc(wu.utamaToken)}">${ui.icon('copy', 13)} Salin</button>
            </div>
          </div>
          <div class="wh-url-baris">
            <span class="wh-url-label">${ui.badge('Tanpa token', 'slate')} /mutation/webhook (Secret Token diisi di vendor)</span>
            <div class="wh-url-isi">
              <code class="mono">${ui.esc(wu.utama)}</code>
              <button class="btn btn-ghost btn-xs" type="button" data-salin-wh="${ui.esc(wu.utama)}">${ui.icon('copy', 13)} Salin</button>
            </div>
          </div>
          <div class="wh-url-baris">
            <span class="wh-url-label">${ui.badge('Banyak integrasi', 'sky')} /mutation/webhook/&lt;kode&gt; (pilih integrasi dari URL)</span>
            <div class="wh-url-isi">
              <code class="mono">${ui.esc(wu.perKunciToken)}</code>
              <button class="btn btn-ghost btn-xs" type="button" data-salin-wh="${ui.esc(wu.perKunciToken)}">${ui.icon('copy', 13)} Salin</button>
            </div>
          </div>
          <div class="wh-url-baris">
            <span class="wh-url-label">${ui.badge('Lama', 'slate')} /webhook (tetap dilayani)</span>
            <div class="wh-url-isi">
              <code class="mono">${ui.esc(wu.lamaToken)}</code>
              <button class="btn btn-ghost btn-xs" type="button" data-salin-wh="${ui.esc(wu.lamaToken)}">${ui.icon('copy', 13)} Salin</button>
            </div>
          </div>
          ${urlSitus && urlSitus !== url ? `<div class="wh-url-baris">
            <span class="wh-url-label">${ui.badge('Domain website', 'violet')} ${ui.esc(String(urlSitus).replace(/\/webhook.*/, ''))}</span>
            <div class="wh-url-isi"><code class="mono">${ui.esc(urlSitus)}</code></div>
          </div>` : ''}
        </div>
        <form method="post" action="${base}/admin/integrasi/mutasi/${akun.id}/uji-webhook" class="inline" style="margin:10px 0 4px">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <button class="btn btn-teal btn-sm">${ui.icon('plug', 15)} Uji URL webhook (seperti “Check URL” Moota)</button>
        </form>
        ${uji ? `<div class="wh-uji ${uji.ok ? 'ok' : 'err'}">
          <strong>${uji.ok ? 'URL webhook merespons' : 'URL webhook gagal'} — HTTP ${ui.num(uji.status)}</strong>
          <div class="small">${ui.esc(uji.pesan || '')}</div>
          ${uji.balasan ? `<pre class="mono mutasi-pre">${ui.esc(uji.balasan)}</pre>` : ''}
        </div>` : ''}
        <div class="kv"><span class="k">Token API</span><span class="v mono">${akun.token ? ui.esc(String(akun.token).slice(0, 10)) + '…' : 'belum diisi'}</span></div>
        <div class="kv"><span class="k">Token Secret Webhook</span><span class="v">${akun.webhook_secret ? 'terisi' : 'kosong'}</span></div>
        <div class="kv"><span class="k">Kirim webhook ke WhatsApp</span><span class="v">${Number(akun.kirim_wa) ? 'Aktif — ' + ui.esc(akun.no_wa || 'nomor belum diisi') : 'Nonaktif'}</span></div>
        <div class="kv"><span class="k">Ubah status tagihan otomatis</span><span class="v">${Number(akun.auto_status) ? 'Aktif' : 'Nonaktif'}</span></div>
        <div class="kv"><span class="k">Pembatasan IP webhook</span><span class="v">${Number(akun.batasi_ip) ? 'Wajib whitelist — ' + ui.esc(akun.whitelist_ip || 'kosong') : 'Tanpa whitelist'}</span></div>
        <div class="kv"><span class="k">Mutasi tercatat</span><span class="v">${ui.num(stat.total || 0)} (${ui.num(stat.masuk || 0)} masuk · ${ui.num(stat.keluar || 0)} keluar)</span></div>
        <div class="kv"><span class="k">Tagihan lunas otomatis</span><span class="v">${ui.num(stat.cocok || 0)}</span></div>
        <div class="kv"><span class="k">Base URL API</span><span class="v mono">${ui.esc(mutasi.baseAkun(akun) || '-')}</span></div>
        <div class="kv"><span class="k">API tarik mutasi</span><span class="v">${bisaTarik
          ? ui.badge('tersedia', 'green') + ' <span class="small muted">(API v2: bank &amp; mutation)</span>'
          : ui.badge('tidak tersedia', 'amber') + ' <span class="small muted">— data masuk lewat webhook</span>'}</span></div>
        ${bisaTarik ? `
        <div class="kv"><span class="k">Izin token (JWT)</span><span class="v">${infoToken.scope.length ? ui.esc(infoToken.scope.join(', ')) : '-'}</span></div>
        <div class="kv"><span class="k">Token berlaku sampai</span><span class="v">${infoToken.kedaluwarsa
          ? `${ui.tgl(infoToken.kedaluwarsa.toISOString().slice(0, 10))}${infoToken.kedaluwarsaDetik > 0
            ? ` <span class="small muted">(${ui.num(Math.round(infoToken.kedaluwarsaDetik / 86400))} hari lagi)</span>`
            : ' ' + ui.badge('kedaluwarsa', 'red')}`
          : '-'}</span></div>` : ''}
        <form method="post" action="${base}/admin/integrasi/mutasi/${akun.id}/tes" style="margin-top:14px">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <button class="btn btn-teal" ${bisaTarik && !akun.token ? 'disabled title="Isi token API dulu"' : ''}>
            ${ui.icon('plug', 15)} ${bisaTarik ? 'Tes koneksi & token' : 'Tes keterjangkauan host vendor'}</button>
          <span class="small muted" style="margin-left:8px">${bisaTarik
            ? `Memanggil ${ui.esc(mutasi.baseAkun(akun))} dengan token tersimpan (tidak mengubah data).`
            : `Vendor ${ui.esc(vendorInfo.nama)} memakai webhook; tes hanya memeriksa host dashboard-nya.`}</span>
        </form>
        <h4 class="small muted" style="text-transform:uppercase;margin:18px 0 8px">Contoh Payload Uji (Webhook Bank)</h4>
        <p class="small muted">Kirim JSON berikut ke URL webhook di atas. Untuk Moota, secret dikirim sebagai
          <span class="mono">?token=SECRET</span>; untuk webhook bank generik, gunakan kode webhook pada URL.</p>
        <pre class="mono mutasi-pre">${ui.esc(contohPayload)}</pre>
        <pre class="mono mutasi-pre">curl -X POST '${ui.esc(url)}' -H 'Content-Type: application/json' -d '${ui.esc(contohPayload.replace(/\n\s*/g, ''))}'</pre>
      </div></section>
    <section class="card"><header class="card-head"><div><h2>Mutasi Terakhir</h2></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Tanggal' }, { label: 'Jumlah', cls: 'num' }, { label: 'Status' }],
        terakhir.map(m => ({ cells: [
          { html: ui.tgl(m.tanggal) + `<span class="sub">${ui.esc(String(m.keterangan || '').slice(0, 40))}</span>` },
          { html: `<span style="color:${m.tipe === 'masuk' ? 'var(--ok)' : 'var(--danger)'}">${m.tipe === 'masuk' ? '+' : '−'} ${ui.rp(m.jumlah)}</span>`, cls: 'num' },
          { html: m.terrekonsiliasi ? ui.badge('lunas', 'green') : ui.badge('belum', 'amber') }
        ] })), { empty: 'Belum ada mutasi dari integrasi ini.' })}
    </div></section>
  </div>`;
  return ui.layoutAdmin(res, {
    title: 'Profil Integrasi Mutasi', subtitle: akun.nama, body,
    // Halaman Profil butuh mutasi-bank.js untuk tombol “Salin” URL webhook.
    script: `<script src="${base}/assets/js/mutasi-bank.js?v=${res.locals.assetVersion}"></script>`
  });
}

/* ------------------------------------------------------------------ routes */

r.get('/integrasi/mutasi', auth.guard('pengaturan'), (req, res) => {
  res.send(halamanMutasi(res, req));
});

r.post('/integrasi/mutasi/simpan', auth.guard('pengaturan'), (req, res) => {
  const b = req.body || {};
  const lama = b.id ? mutasi.ambil(b.id) : null;
  // Vendor dipilih dari katalog (Moota / MutasiBank / Mesin Otomatis / Webhook Bank).
  // Boleh diubah saat edit: kredensial & Base URL memang milik vendor masing-masing.
  const vendor = mutasi.kunciVendor(b.vendor || (lama ? lama.vendor : 'moota'));
  const info = mutasi.infoVendor(vendor);
  const nama = String(b.nama || '').trim() || info.nama;
  const baseUrl = String(b.base_url || '').trim().replace(/\/+$/, '') || info.api || '';
  // Spasi/baris baru hasil copy-paste dibuang; token terpotong DITOLAK di sini
  // supaya tidak tersimpan lalu gagal dengan "401 Unauthenticated" tanpa penjelasan.
  const tokenBaru = String(b.token || '').replace(/\s+/g, '').trim();
  const token = tokenBaru || (lama ? lama.token : '');
  // Token Secret tidak boleh kosong: tanpa secret, webhook menolak mutasi.
  // Bila admin mengosongkan field, dibuatkan secret acak baru (ditampilkan di pesan).
  let secret = String(b.webhook_secret || '').trim() || (lama ? String(lama.webhook_secret || '').trim() : '');
  let secretDibuat = '';
  if (!secret) {
    secret = require('crypto').randomBytes(4).toString('hex').toUpperCase();
    secretDibuat = secret;
  }

  if (vendor === 'moota' && tokenBaru) {
    const cek = moota.validasiToken(tokenBaru);
    if (!cek.ok) {
      const tujuan = `/admin/integrasi/mutasi${lama ? `?edit=${lama.id}` : ''}`;
      return auth.go(res, tujuan, '', cek.pesan);
    }
  }
  const nilai = [
    nama, token, baseUrl,
    secret || (lama ? lama.webhook_secret : ''),
    b.status === '0' ? 0 : 1,
    b.kirim_wa === '1' ? 1 : 0,
    String(b.no_wa || '').trim(),
    b.auto_status === '0' ? 0 : 1,
    b.batasi_ip === '1' ? 1 : 0,
    String(b.whitelist_ip || '').trim(),
    String(b.text_masuk == null ? '' : b.text_masuk),
    String(b.text_keluar == null ? '' : b.text_keluar)
  ];

  let id;
  if (lama) {
    db.prepare(`UPDATE integrasi_mutasi SET nama=?, token=?, base_url=?, webhook_secret=?, status=?, kirim_wa=?, no_wa=?,
        auto_status=?, batasi_ip=?, whitelist_ip=?, text_masuk=?, text_keluar=?, vendor=? WHERE id=?`)
      .run(...nilai, vendor, lama.id);
    id = lama.id;
  } else {
    id = Number(db.prepare(`INSERT INTO integrasi_mutasi
        (nama, token, base_url, webhook_secret, status, kirim_wa, no_wa, auto_status, batasi_ip, whitelist_ip,
         text_masuk, text_keluar, vendor, webhook_key, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(...nilai, vendor, mutasi.keyBaru(), new Date().toISOString()).lastInsertRowid);
  }

  // Jaga setting lama `moota.*` tetap sama supaya jalur lama (fallback) konsisten.
  const akun = mutasi.ambil(id);
  if (akun && akun.vendor === 'moota') {
    setSetting('moota.token', akun.token || '');
    setSetting('moota.webhook_secret', akun.webhook_secret || '');
    setSetting('moota.aktif', Number(akun.status) ? '1' : '0');
    setSetting('moota.base_url', mutasi.baseAkun(akun));
  }
  auth.audit(req, lama ? 'ubah integrasi mutasi' : 'tambah integrasi mutasi', 'integrasi_mutasi', id,
    `${akun.nama} · ${akun.vendor} · ${Number(akun.status) ? 'aktif' : 'nonaktif'}`);
  auth.go(res, '/admin/integrasi/mutasi', `Pengaturan integrasi ${akun.nama} disimpan.`
    + (secretDibuat ? ` Token Secret Webhook dibuat otomatis: ${secretDibuat} — salin ke kolom “Secret Token” di dashboard vendor.` : '')
    + (akun.token ? '' : ' Isi Token / API Key agar tes koneksi & penarikan mutasi bisa berjalan.'));
});

r.post('/integrasi/mutasi/:id(\\d+)/hapus', auth.guard('pengaturan'), (req, res) => {
  const akun = mutasi.ambil(req.params.id);
  if (!akun) return auth.go(res, '/admin/integrasi/mutasi', '', 'Integrasi tidak ditemukan.');
  db.prepare('DELETE FROM integrasi_mutasi WHERE id = ?').run(akun.id);
  auth.audit(req, 'hapus integrasi mutasi', 'integrasi_mutasi', akun.id, akun.nama);
  auth.go(res, '/admin/integrasi/mutasi', `Integrasi ${akun.nama} dihapus. Mutasi yang sudah tercatat tetap disimpan.`);
});

r.post('/integrasi/mutasi/:id(\\d+)/blank', auth.guard('pengaturan'), (req, res) => {
  const akun = mutasi.ambil(req.params.id);
  if (!akun) return auth.go(res, '/admin/integrasi/mutasi', '', 'Integrasi tidak ditemukan.');
  db.prepare('UPDATE integrasi_mutasi SET text_masuk = ?, text_keluar = ? WHERE id = ?')
    .run(MUTASI_TEXT_DEFAULT.masuk, MUTASI_TEXT_DEFAULT.keluar, akun.id);
  auth.audit(req, 'reset text mutasi', 'integrasi_mutasi', akun.id, akun.nama);
  auth.go(res, '/admin/integrasi/mutasi', `Text Pemasukan & Pengeluaran ${akun.nama} dikembalikan ke template bawaan.`);
});

/**
 * Uji URL webhook dari sisi server — meniru tombol “Check URL” di dashboard Moota:
 * POST ke URL publik (persis yang ditempel di Moota) lalu laporkan status & balasan.
 * Tidak menulis data (payload ping), jadi aman diklik berkali-kali.
 */
r.post('/integrasi/mutasi/:id(\\d+)/uji-webhook', auth.guard('pengaturan'), async (req, res) => {
  const akun = mutasi.ambil(req.params.id);
  if (!akun) return auth.go(res, '/admin/integrasi/mutasi', '', 'Integrasi tidak ditemukan.');
  const wu = urlWebhook(res, akun, req);
  const { request } = require('../lib/http');
  const mulai = Date.now();
  const out = await request(wu.utamaToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ ping: true }),
    timeout: 15000
  });
  let balasan = out.text || '';
  try { balasan = JSON.stringify(out.data, null, 2); } catch (e) { /* teks apa adanya */ }
  const ok = out.ok;
  const pesan = ok
    ? `URL ${wu.utama} menjawab dalam ${out.ms} ms dengan HTTP ${out.status}. Moota akan menerima balasan yang sama saat “Check URL”.`
    : `URL ${wu.utama} menjawab HTTP ${out.status || 0} dalam ${Date.now() - mulai} ms`
      + (out.error ? ` (${out.error})` : '')
      + '. Periksa kembali URL yang ditempel di dashboard Moota (harus memuat /webhook/mutasi/<kode> atau /webhook beserta ?token=).';
  util.logIntegrasi(akun.vendor, 'uji URL webhook', ok ? 'ok' : 'gagal',
    `${wu.utama} · HTTP ${out.status || 0}`, akun.webhook_key, Date.now() - mulai);

  // Tampilkan lagi halaman Profil beserta hasil uji (tanpa mengalihkan ke flash global).
  res.send(halamanProfil(res, akun, req, {
    ok, status: out.status || 0, pesan, balasan: balasan.slice(0, 900)
  }));
});

r.post('/integrasi/mutasi/:id(\\d+)/tes', auth.guard('pengaturan'), async (req, res) => {
  const akun = mutasi.ambil(req.params.id);
  if (!akun) return auth.go(res, '/admin/integrasi/mutasi', '', 'Integrasi tidak ditemukan.');
  let hasil;
  try {
    // Semua vendor melewati tes nyata: Moota memanggil API v2, vendor lain memeriksa
    // keterjangkauan host dashboard-nya (dan menjelaskan jalur webhook).
    hasil = await moota.test(akun);
    if (!hasil.ok && !mutasi.dukungTarik(akun)) {
      hasil.message = `${hasil.message} URL webhook aplikasi: ${urlWebhook(res, akun, req).utamaToken}`;
    }
  } catch (err) {
    hasil = { ok: false, message: 'Tes gagal: ' + err.message };
  }
  auth.audit(req, 'tes integrasi mutasi', 'integrasi_mutasi', akun.id, hasil.message);
  auth.go(res, `/admin/integrasi/mutasi/${akun.id}/profil`, hasil.ok ? hasil.message : '', hasil.ok ? '' : hasil.message);
});

r.get('/integrasi/mutasi/:id(\\d+)/profil', auth.guard('pengaturan'), (req, res) => {
  const akun = mutasi.ambil(req.params.id);
  if (!akun) return auth.go(res, '/admin/integrasi/mutasi', '', 'Integrasi tidak ditemukan.');
  res.send(halamanProfil(res, akun, req));
});

module.exports = { r, halamanMutasi, webhookUrl, webhookUrlSitus, urlWebhook, VENDOR };

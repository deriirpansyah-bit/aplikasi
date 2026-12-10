'use strict';

/**
 * Halaman WhatsApp Gateway: multi akun (nama, nomor, vendor, tujuan, status,
 * token, domain API) dengan aksi Template Pesan / Test Pesan / Test Koneksi /
 * Edit / Hapus — sama seperti aplikasi billing referensi.
 *
 * Routing memakai field `tujuan` per akun: saat aplikasi mengirim pesan untuk
 * tagihan/pembayaran/gangguan, akun yang tujuannya cocok dipakai lebih dulu,
 * lalu akun "Semua", lalu akun aktif pertama.
 */

const express = require('express');
const { db, getSetting, setSetting, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const wa = require('../integrations/wa');

const r = express.Router();

const VENDOR = wa.VENDOR;
const TUJUAN = wa.TUJUAN;

const HINT_TOKEN = {
  wagateway: 'Token device dari panel WaGateway (menu Devices → ikon Salin).',
  starsender: 'Device API key / Account API key dari dashboard StarSender (menu Device atau Profile).',
  weagate: 'Token dari dashboard WeaGate (menu Device → Token).',
  generik: 'Token / API key dari penyedia gateway Anda.'
};

const HINT_DOMAIN = {
  wagateway: 'Contoh: https://deri1611.vibecoder.co.id/wagateway (tanpa garis miring di akhir).',
  starsender: 'Default StarSender V3: https://api.starsender.online',
  weagate: 'Default WeaGate: https://mywifi.weagate.com',
  generik: 'Domain API penyedia gateway Anda.'
};

function webhookUrl(res, akun) {
  const baseWeb = (getSetting('situs.website') || '').replace(/\/$/, '');
  const prefix = baseWeb || `${res.locals.base || ''}`;
  return `${prefix}/webhook/wa/${akun.webhook_key || akun.id}`;
}

function badgeKoneksi(status) {
  const map = { online: ['Reachable', 'green'], offline: ['Unreachable', 'red'], belum: ['Belum dicek', 'amber'] };
  const [label, warna] = map[status] || ['Belum dicek', 'amber'];
  return ui.badge(label, warna, true);
}

function badgeStatus(aktif) {
  return Number(aktif) === 1 ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate');
}

function templatePesan(res, akunId) {
  const rows = db.prepare('SELECT * FROM wa_template ORDER BY kode').all();
  return `<section class="card" id="template">
    <header class="card-head"><div><h2>${ui.icon('chat', 16)} Template Pesan</h2>
      <p>Template notifikasi dengan variabel <span class="mono">{{nama}}</span>, <span class="mono">{{total}}</span>,
      <span class="mono">{{periode}}</span>, <span class="mono">{{nomor}}</span>, <span class="mono">{{jatuh_tempo}}</span>.</p></div>
      <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:#0369a1">${rows.length} template</span></header>
    <div class="card-body">
      ${ui.tabel([{ label: 'Kode' }, { label: 'Nama' }, { label: 'Isi pesan' }, { label: 'Aktif' }, { label: '', cls: 'act-cell' }],
        rows.map(t => ({ cells: [
          { html: `<span class="mono">${ui.esc(t.kode)}</span>` },
          { html: ui.esc(t.nama) },
          { html: `<span class="small muted">${ui.esc(String(t.isi).slice(0, 110))}${String(t.isi).length > 110 ? '…' : ''}</span>` },
          { html: Number(t.aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate') },
          { html: `<button class="btn btn-xs btn-ghost" type="button" data-edit-template="${t.id}">${ui.icon('edit', 13)} Edit</button>`, cls: 'act-cell' }
        ] })), { empty: 'Belum ada template.' })}

      <form method="post" action="${res.locals.base}/admin/integrasi/whatsapp/template" class="mt-3">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <input type="hidden" name="id" id="tpl-id" value="">
        <div class="form-grid cols-2">
          ${ui.fld('Kode template', ui.input('kode', '', { placeholder: 'tagihan_baru', required: true }))}
          ${ui.fld('Nama', ui.input('nama', '', { placeholder: 'Tagihan Baru', required: true }))}
          ${ui.fld('Isi pesan', ui.textarea('isi', '', { rows: 3, placeholder: 'Halo {{nama}}, tagihan {{periode}} sebesar {{total}}…' }), '', 'full')}
          <div class="fld">${ui.checkbox('aktif', true, 'Template aktif')}</div>
        </div>
        <div class="form-actions"><button class="btn btn-primary btn-sm">${ui.icon('check', 15)} Simpan template</button>
          <button class="btn btn-ghost btn-sm" type="reset">Reset</button></div>
      </form>
    </div>
  </section>`;
}

function modalAkun(res, akun) {
  const isEdit = !!akun;
  const a = akun || {
    nama: '', nomor: '', vendor: 'starsender', tujuan: 'semua', status: 1, token: '',
    domain_api: 'https://api.starsender.online', sender: '', keterangan: '',
    device_token: '', widget_status: 0, widget_script_url: '', widget_kanal: 'web-app', widget_lokasi: 'depan-log'
  };
  return `<dialog class="modal" id="modal-akun" aria-labelledby="modal-title">
    <form method="post" action="${res.locals.base}/admin/integrasi/whatsapp/akun" id="form-akun">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}">
      <input type="hidden" name="id" value="${isEdit ? a.id : ''}">
      <header class="modal-head">
        <h2 id="modal-title">${isEdit ? 'Edit Akun Whatsapp' : 'Tambah Akun Whatsapp'}</h2>
        <button class="icon-btn" type="button" data-close-modal aria-label="Tutup">${ui.icon('x', 16)}</button>
      </header>
      <div class="modal-body">
        <div class="form-grid cols-2">
          ${ui.fldRaw('Nama <span class="req">*</span>', ui.input('nama', a.nama, { required: true, placeholder: 'cth. cs' }))}
          ${ui.fldRaw('No. HP <span class="req">*</span>', ui.input('nomor', a.nomor, { required: true, placeholder: '628100443066' }))}
          ${ui.fld('Vendor', ui.select('vendor', Object.entries(VENDOR), a.vendor))}
          ${ui.fld('Tujuan', ui.select('tujuan', Object.entries(TUJUAN), a.tujuan), 'Akun dipakai untuk pesan dengan tujuan ini.')}
          ${ui.fld('Status', ui.select('status', [['1', 'Aktif'], ['0', 'Nonaktif']], String(a.status)))}
        </div>
        <div class="sub-box" style="margin-top:14px">
          <h4>${ui.icon('key', 14)} Konfigurasi Vendor</h4>
          <div class="form-grid cols-2">
            ${ui.fldRaw('Token',
              `<input class="input" type="password" name="token" id="f-token" autocomplete="new-password"
                placeholder="${isEdit ? 'Kosongkan bila tidak diubah' : 'Tempel API key vendor'}">
               <div class="row" style="gap:6px;margin-top:6px">
                 <button class="btn btn-sync btn-sm" type="button" id="btn-tes-key">${ui.icon('plug', 14)} Tes API Key</button>
                 <span class="small" id="key-status"></span>
               </div>`,
              `<span id="hint-token">${ui.esc(HINT_TOKEN[a.vendor] || HINT_TOKEN.starsender)}</span>${isEdit ? ' Kosongkan bila tidak diubah.' : ''}`, 'full')}
            ${ui.fldRaw('Domain API',
              `<input class="input" name="domain_api" id="f-domain" list="list-domain" value="${ui.esc(a.domain_api || '')}"
                placeholder="https://api.starsender.online">
               <datalist id="list-domain">
                 <option value="https://api.starsender.online">StarSender V3</option>
                 <option value="https://mywifi.weagate.com">WeaGate</option>
                 <option value="https://deri1611.vibecoder.co.id/wagateway">WaGateway (self-hosted)</option>
               </datalist>`,
              `<span id="hint-domain">${ui.esc(HINT_DOMAIN[a.vendor] || HINT_DOMAIN.starsender)}</span>`, 'full')}
            ${ui.fld('Sender (Nomor Pengirim)', ui.input('sender', a.sender, { placeholder: '6281xxxxxxxxx' }), 'Nomor pengirim yang terdaftar di perangkat vendor.', 'full')}
          </div>
          <p class="small muted" style="margin-top:8px" id="hint-api">
            ${a.vendor === 'wagateway'
              ? 'WaGateway: token diambil dari panel WaGateway → Devices (tombol Salin). Pengiriman memakai <span class="mono">POST /api/send-message</span> (header <span class="mono">X-Device-Token</span>); tes koneksi memakai <span class="mono">POST /api/device-status</span>.'
              : a.vendor === 'weagate'
                ? 'WeaGate: token diambil dari dashboard → Device → Token; pengiriman memakai <span class="mono">POST /api/send-message</span>.'
                : 'StarSender V3: kirim pesan <span class="mono">POST /api/send</span> (header Authorization = Device API key); tes koneksi memakai <span class="mono">GET /api/devices</span> (Account API key) atau <span class="mono">POST /api/status</span> (Device API key).'}
          </p>
        </div>

        <div class="sub-box" id="box-widget-weagate" style="margin-top:12px"${a.vendor === 'weagate' ? '' : ' hidden'}>
          <h4>${ui.icon('globe', 14)} Widget Live Chat WeaGate</h4>
          <div class="form-grid cols-2">
            ${ui.fld('Status widget', ui.select('widget_status', [['0', 'Nonaktif'], ['1', 'Aktif']], String(a.widget_status == null ? 0 : a.widget_status)))}
            ${ui.fld('Script URL', ui.input('widget_script_url', a.widget_script_url, { placeholder: 'https://mywifi.weagate.com/js/livechat.js' }), 'Kosongkan untuk memakai <span class="mono">{domain}/js/livechat.js</span>.')}
            ${ui.fld('Device Token', ui.input('device_token', a.device_token, { placeholder: 'device token widget live chat' }), 'Dipakai sebagai <span class="mono">data-device-token</span> pada script.')}
            ${ui.fld('Kanal', ui.select('widget_kanal', [['web-app', 'Web & Aplikasi'], ['web', 'Web saja'], ['app', 'Aplikasi saja']], a.widget_kanal || 'web-app'))}
            ${ui.fld('Lokasi Web', ui.select('widget_lokasi', [['depan-log', 'Depan & log'], ['semua', 'Semua halaman'], ['portal', 'Portal pelanggan saja']], a.widget_lokasi || 'depan-log'))}
          </div>
          <p class="small muted" style="margin-top:8px">Bila Status widget = Aktif dan Device Token diisi, portal publik otomatis memuat
            <span class="mono">&lt;script src="{Script URL}" data-device-token="{Device Token}"&gt;</span>.</p>
        </div>

        <div class="sub-box" style="margin-top:12px">
          ${ui.fld('Keterangan', ui.textarea('keterangan', a.keterangan, { rows: 2, placeholder: 'Catatan internal akun ini' }), '', 'full')}
        </div>
        <p class="small muted" style="margin-top:10px">Token hanya disimpan di server dan tidak pernah dikirim ke browser pengunjung.</p>
      </div>
      <footer class="modal-foot">
        <button class="btn btn-ghost" type="button" data-close-modal>Batal</button>
        <button class="btn btn-primary" type="submit">${ui.icon('check', 15)} Simpan</button>
      </footer>
    </form>
  </dialog>`;
}

function modalTestPesan(res, akun) {
  return `<dialog class="modal" id="modal-test" aria-labelledby="test-title">
    <form method="post" action="${res.locals.base}/admin/integrasi/whatsapp/${akun.id}/test-pesan" id="form-test">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}">
      <header class="modal-head">
        <h2 id="test-title">Test Pesan — ${ui.esc(akun.nama)}</h2>
        <button class="icon-btn" type="button" data-close-modal aria-label="Tutup">${ui.icon('x', 16)}</button>
      </header>
      <div class="modal-body">
        <div class="form-grid">
          ${ui.fld('Nomor tujuan', ui.input('nomor', akun.nomor || '', { required: true, placeholder: '08xxxxxxxxxx' }), '', 'full')}
          ${ui.fld('Pesan', ui.textarea('pesan', `Tes koneksi BillingNet — pesan dikirim melalui akun ${akun.nama}.`, { rows: 3 }), '', 'full')}
        </div>
        <p class="small muted" style="margin-top:8px">Pesan benar-benar dikirim ke nomor di atas melalui ${ui.esc(VENDOR[akun.vendor] || akun.vendor)} di ${ui.esc(wa.rapikanDomain(akun.domain_api))}.</p>
      </div>
      <footer class="modal-foot">
        <button class="btn btn-ghost" type="button" data-close-modal>Batal</button>
        <button class="btn btn-teal" type="submit">${ui.icon('send', 15)} Kirim pesan tes</button>
      </footer>
    </form>
  </dialog>`;
}

/** Halaman utama WhatsApp Gateway. */
function halamanWhatsapp(res, { error = '', akunEdit = null, akunTest = null } = {}) {
  const base = res.locals.base;
  const daftar = wa.akunSemua();
  const ringkas = wa.ringkas();
  const routingMode = getSetting('wa.routing_mode', 'tujuan');
  const tutorialUrl = getSetting('wa.tutorial_url', 'https://doc.starsender.online');
  const logWa = db.prepare("SELECT * FROM log_integrasi WHERE layanan = 'whatsapp' ORDER BY id DESC LIMIT 12").all();

  const tabs = `<div class="chips" style="margin-bottom:14px">
    <a class="chip active" href="${base}/admin/integrasi/whatsapp">${ui.icon('settings', 13)} Pengaturan</a>
    <a class="chip" href="${base}/admin/integrasi/whatsapp/routing">${ui.icon('plug', 13)} Routing</a>
    <a class="chip" href="${base}/admin/integrasi/log?layanan=whatsapp">${ui.icon('chart', 13)} Health Integrasi</a>
    <a class="chip" href="${base}/admin/integrasi/whatsapp/template">${ui.icon('chat', 13)} Template Pesan</a>
    <a class="chip" href="${base}/admin/integrasi">${ui.icon('arrowRight', 13)} Integrasi lain</a>
  </div>`;

  const body = `
  ${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span></div>` : ''}
  <div class="row between" style="margin-bottom:14px">
    <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi">← Kembali ke Integrasi</a>
    <span class="small muted">Akun WhatsApp ${ui.num(ringkas.aktif)} / ${ui.num(ringkas.total)} · ${ui.num(ringkas.kuota)} pesan terkirim</span>
  </div>
  ${tabs}

  <div class="alert info">${ui.icon('info', 17)}
    <span>Akun WhatsApp <strong>${ui.num(ringkas.aktif)} / ${ui.num(ringkas.total)}</strong>. Kuota terkirim ${ui.num(ringkas.kuota)} pesan.
    ${routingMode === 'tujuan'
      ? `Pengiriman memakai prioritas <strong>akun area</strong> → <strong>akun per jenis notifikasi</strong> → akun tujuan → akun aktif pertama.
         Atur di <a href="${base}/admin/integrasi/whatsapp/routing">Routing WhatsApp</a>.`
      : 'Semua pesan memakai akun aktif pertama (mode paksa).'}</span>
  </div>

  <div class="row between" style="margin-bottom:10px">
    <div class="small muted">Integrasi WhatsApp memakai API vendor (StarSender/WeaGate) lewat domain API tiap akun.</div>
    <a class="btn btn-sync btn-sm" href="${ui.esc(tutorialUrl)}" target="_blank" rel="noopener">${ui.icon('book', 14)} Tutorial Konfigurasi Vendor WhatsApp</a>
  </div>

  <section class="card">
    <header class="card-head"><div><h2>${ui.icon('chat', 16)} WhatsApp Gateway</h2><p>Kelola akun WhatsApp untuk notifikasi tagihan, maintenance, dan lainnya.</p></div></header>
    <div class="card-body">
      <div class="toolbar" style="margin-bottom:12px">
        <button class="btn btn-primary btn-sm" type="button" id="btn-akun-baru">${ui.icon('plus', 15)} Tambah Akun</button>
        <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp/template">${ui.icon('chat', 15)} Template Pesan &amp; Grup</a>
        <a class="btn btn-sync btn-sm" href="${base}/admin/integrasi/whatsapp/routing">${ui.icon('plug', 15)} Routing per Notifikasi &amp; Area</a>
        <span class="spacer"></span>
        <form method="post" action="${base}/admin/integrasi/whatsapp/pengaturan" class="row" style="gap:6px">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <select class="input" name="routing_mode" style="min-height:32px">
            <option value="tujuan"${routingMode === 'tujuan' ? ' selected' : ''}>Routing per Tujuan akun</option>
            <option value="pertama"${routingMode === 'pertama' ? ' selected' : ''}>Selalu akun aktif pertama</option>
          </select>
          <button class="btn btn-ghost btn-sm">Simpan routing</button>
        </form>
      </div>

      <div class="table-wrap"><table class="table wa-table">
        <thead><tr><th style="width:36px">No</th><th>Nama</th><th>No. HP</th><th>Vendor</th><th>Tujuan</th><th>Status</th><th>Koneksi</th><th class="act-cell">Aksi</th></tr></thead>
        <tbody>
        ${daftar.length ? daftar.map((a, i) => `<tr>
          <td>${i + 1}</td>
          <td><strong>${ui.esc(a.nama)}</strong>${a.keterangan ? `<span class="sub">${ui.esc(String(a.keterangan).slice(0, 60))}</span>` : ''}</td>
          <td><span class="mono">${ui.esc(a.nomor || '-')}</span></td>
          <td>${ui.badge(VENDOR[a.vendor] || a.vendor, 'teal')}
            <span class="sub mono">${ui.esc(wa.rapikanDomain(a.domain_api))}</span>
            <span class="sub">Webhook: <span class="mono">${ui.esc(webhookUrl(res, a))}</span></span>
            <span class="sub">Pakai URL ini di dashboard vendor agar status pengiriman masuk ke sistem.</span>
            ${a.vendor === 'weagate' ? `<span class="sub">${Number(a.widget_status) && a.device_token
              ? ui.badge('Live chat aktif', 'green')
              : ui.badge('Live chat nonaktif', 'slate')} ${Number(a.widget_status) && a.device_token
              ? `<span class="mono">${ui.esc(String(a.widget_script_url || (wa.rapikanDomain(a.domain_api) + '/js/livechat.js')).slice(0, 46))}</span>` : ''}</span>` : ''}</td>
          <td>${ui.badge(TUJUAN[a.tujuan] || a.tujuan, a.tujuan === 'semua' ? 'sky' : 'violet')}</td>
          <td>${badgeStatus(a.status)}</td>
          <td>${badgeKoneksi(a.koneksi_status)}${a.koneksi_at ? `<span class="sub">${ui.waktu(a.koneksi_at)}</span>` : ''}</td>
          <td class="act-cell"><div class="acts">
            <a class="act" href="#template" title="Template Pesan">${ui.icon('chat', 15)}</a>
            <button class="act" type="button" title="Test Pesan" data-test-akun="${a.id}">${ui.icon('send', 15)}</button>
            <form method="post" action="${base}/admin/integrasi/whatsapp/${a.id}/test" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act" type="submit" title="Test Koneksi">${ui.icon('refresh', 15)}</button></form>
            <button class="act" type="button" title="Edit" data-edit-akun="${a.id}">${ui.icon('edit', 15)}</button>
            <form method="post" action="${base}/admin/integrasi/whatsapp/${a.id}/hapus" class="inline">
              <input type="hidden" name="_csrf" value="${res.locals.csrf}">
              <button class="act danger" type="submit" title="Hapus" data-confirm="Hapus akun WhatsApp ${ui.esc(a.nama)}?">${ui.icon('trash', 15)}</button></form>
          </div></td>
        </tr>`).join('') : `<tr><td colspan="8">${ui.emptyState('Belum ada akun WhatsApp. Klik “Tambah Akun” untuk menghubungkan StarSender/WeaGate.')}</td></tr>`}
        </tbody>
      </table></div>

      <div class="wa-legend">
        <h4>Keterangan Status Koneksi</h4>
        <div class="wa-legend-row"><span class="dot green"></span><span><strong>Reachable</strong> — domain/API vendor bisa diakses dari server ini dan token diterima.</span></div>
        <div class="wa-legend-row"><span class="dot red"></span><span><strong>Unreachable</strong> — domain tidak bisa diakses atau token ditolak vendor (lihat pesan di kolom koneksi setelah Tes Koneksi).</span></div>
        <div class="wa-legend-row"><span class="dot amber"></span><span><strong>Belum dicek</strong> — status baru terisi setelah tombol Tes Koneksi dijalankan. Status tidak pernah dikarang.</span></div>
      </div>

      <div class="wa-legend">
        <h4>Widget Live Chat WeaGate</h4>
        <div class="wa-legend-row">${ui.icon('globe', 14)} <span>Widget hanya tersedia untuk vendor <strong>WeaGate</strong>. Isi Device Token (dari dashboard WeaGate) lalu set Status widget = Aktif.</span></div>
        <div class="wa-legend-row">${ui.icon('check', 14)} <span>Script dimuat di portal publik pelanggan: <span class="mono">&lt;script src="{Script URL}" data-device-token="{Device Token}"&gt;</span>.</span></div>
        <div class="wa-legend-row">${ui.icon('info', 14)} <span>Kanal &amp; Lokasi Web disimpan sebagai preferensi tampilan widget pada akun ini.</span></div>
      </div>

      <div class="wa-legend">
        <h4>Keterangan Tombol Aksi</h4>
        <div class="wa-legend-row">${ui.icon('chat', 14)} <span><strong>Template Pesan</strong> — kelola isi pesan otomatis (tagihan, pembayaran, gangguan).</span></div>
        <div class="wa-legend-row">${ui.icon('send', 14)} <span><strong>Test Pesan</strong> — kirim pesan uji nyata ke nomor tertentu melalui akun ini.</span></div>
        <div class="wa-legend-row">${ui.icon('refresh', 14)} <span><strong>Test Koneksi</strong> — menguji domain API + token langsung ke vendor.</span></div>
        <div class="wa-legend-row">${ui.icon('edit', 14)} <span><strong>Edit</strong> — ubah nama, nomor, vendor, tujuan, status, token, dan domain.</span></div>
        <div class="wa-legend-row">${ui.icon('trash', 14)} <span><strong>Hapus</strong> — menghapus akun dari daftar.</span></div>
      </div>
    </div>
  </section>

  ${templatePesan(res)}
  ${modalAkun(res, akunEdit)}
  ${(akunTest || daftar[0]) ? modalTestPesan(res, akunTest || daftar[0]) : ''}
  <script>
  window.WA_AKUN = ${JSON.stringify(daftar.map(a => ({ id: a.id, nama: a.nama, nomor: a.nomor, vendor: a.vendor,
    tujuan: a.tujuan, status: Number(a.status), token: '', domain_api: a.domain_api, sender: a.sender, keterangan: a.keterangan,
    device_token: a.device_token || '', widget_status: Number(a.widget_status || 0),
    widget_script_url: a.widget_script_url || '', widget_kanal: a.widget_kanal || 'web-app',
    widget_lokasi: a.widget_lokasi || 'depan-log' })))};
  window.WA_TEMPLATE = ${JSON.stringify(Object.fromEntries(
    db.prepare('SELECT id, isi FROM wa_template').all().map(t => [t.id, t.isi])))};
  </script>`;

  return ui.layoutAdmin(res, {
    title: 'WhatsApp Gateway',
    subtitle: `${ringkas.aktif} akun aktif dari ${ringkas.total}`,
    body,
    script: `<script src="${base}/assets/js/whatsapp.js?v=${res.locals.assetVersion}"></script>`
  });
}

module.exports = { r, halamanWhatsapp, webhookUrl, badgeKoneksi, badgeStatus, VENDOR, TUJUAN };

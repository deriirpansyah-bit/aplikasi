'use strict';

const express = require('express');
const { db, nowISO } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const util = require('../lib/util');
const mikrotik = require('../integrations/mikrotik');
const olt = require('../integrations/olt');

const r = express.Router();

/* ============================================================= MIKROTIK */

r.get('/mikrotik', auth.guard('jaringan'), (req, res) => {
  /* Pencarian & filter daftar router (nama, host, lokasi, area) + status nyata. */
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const semua = db.prepare(`SELECT m.*, a.nama AS area_nama,
      (SELECT COUNT(*) FROM layanan l WHERE l.mikrotik_id=m.id AND l.status='aktif') AS layanan
    FROM mikrotik m LEFT JOIN area a ON a.id=m.area_id ORDER BY m.nama`).all()
    .map(m => ({ ...m, conn: mikrotik.describe(m) }));
  const rows = semua.filter(m => {
    if (status && String(m.status || '') !== status) return false;
    if (!q) return true;
    const cari = [m.nama, m.host, m.lokasi, m.area_nama, m.conn && m.conn.label, m.conn && m.conn.target]
      .join(' ').toLowerCase();
    return cari.indexOf(q.toLowerCase()) >= 0;
  });
  const body = `
  ${ui.toolbar(`<form method="get" action="${res.locals.base}/admin/mikrotik" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / host / lokasi router" style="min-width:230px" autocomplete="off">
      <select class="input" name="status" data-autosubmit>
        <option value="">Semua status</option>
        ${[['online', 'Online'], ['offline', 'Offline'], ['belum', 'Belum dicek']].map(([v, l]) => `<option value="${v}"${status === v ? ' selected' : ''}>${l}</option>`).join('')}
      </select>
      <button class="btn btn-primary btn-sm" type="submit">${ui.icon('search', 15)} Cari</button>
      <span class="small muted">${rows.length} dari ${semua.length} perangkat</span>
      <span class="spacer"></span>
      <a class="btn btn-ghost" href="${res.locals.base}/admin/pemakaian">${ui.icon('signal', 15)} Cek pemakaian</a>
      <a class="btn btn-primary" href="${res.locals.base}/admin/mikrotik/baru">${ui.icon('plus', 16)} Mikrotik</a>
    </form>`)}
  <div class="alert info">${ui.icon('info', 17)} Koneksi memakai <strong>IP + port API router</strong>: protokol RouterOS API di <span class="mono">8728</span> (atau <span class="mono">8729</span> untuk api-ssl), atau REST API RouterOS v7 di <span class="mono">443</span>. Tidak ada data simulasi — status hanya berubah bila perangkat benar-benar merespons.</div>
  <div class="grid-2">
    ${rows.map(m => `<section class="card" style="margin-bottom:0">
      <header class="card-head"><div><h2>${ui.esc(m.nama)}</h2><p class="mono">${ui.esc(m.conn.label)} · ${ui.esc(m.conn.target)}</p></div>
        ${ui.badge(m.status, m.status === 'online' ? 'green' : m.status === 'offline' ? 'red' : 'slate', true)}</header>
      <div class="card-body">
        <div class="kv"><span class="k">Integrasi</span><span class="v">${m.integrasi === 'hotspot' ? 'Router/Mikrotik (Hotspot)' : 'Router/Mikrotik'}${Number(m.hotspot) ? ' · ' + ui.badge('hotspot', 'sky') : ''}</span></div>
        <div class="kv"><span class="k">Protokol</span><span class="v">${ui.esc(m.conn.label)}</span></div>
        <div class="kv"><span class="k">Akses</span><span class="v">${m.conn.tunnel && m.conn.tunnel !== 'none'
    ? ui.badge(mikrotik.TUNNEL_LABEL[m.conn.tunnel] || m.conn.tunnel, 'violet')
    : ui.badge('langsung', 'slate')}${m.conn.fromHostPort ? ` <span class="small muted mono">port dari alamat</span>` : ''}</span></div>
        <div class="kv"><span class="k">Lokasi</span><span class="v">${ui.esc(m.lokasi || '-')} ${m.area_nama ? '· ' + ui.esc(m.area_nama) : ''}</span></div>
        <div class="kv"><span class="k">RouterOS</span><span class="v">${ui.esc(m.versi || '-')}</span></div>
        <div class="kv"><span class="k">Uptime</span><span class="v">${ui.esc(m.uptime || '-')}</span></div>
        <div class="kv"><span class="k">Latensi</span><span class="v">${m.latency_ms != null ? m.latency_ms + ' ms' : '-'}</span></div>
        <div class="kv"><span class="k">Layanan aktif</span><span class="v">${ui.num(m.layanan)}</span></div>
        <div class="kv"><span class="k">Cache</span><span class="v">${Number(m.cache_aktif) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate')} <span class="small muted">TTL ${ui.num(m.ttl_secret || 0)}/${ui.num(m.ttl_profile || 0)}/${ui.num(m.ttl_active || 0)}s</span></span></div>
        <div class="kv"><span class="k">Terakhir dicek</span><span class="v">${m.checked_at ? ui.waktu(m.checked_at) : 'belum pernah'}</span></div>
        <div class="row" style="margin-top:14px">
          <form method="post" action="${res.locals.base}/admin/mikrotik/${m.id}/tes" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-sm btn-teal">${ui.icon('refresh', 14)} Tes koneksi</button></form>
          <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/mikrotik/${m.id}">Detail</a>
          <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/mikrotik/${m.id}/diagnosa" title="Coba semua port">${ui.icon('signal', 14)} Diagnosa</a>
          <span class="spacer"></span>
          <form method="post" action="${res.locals.base}/admin/mikrotik/${m.id}/reboot" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="act danger" title="Reboot" data-confirm="Reboot perangkat ${ui.esc(m.nama)} sekarang?">${ui.icon('power', 15)}</button></form>
          <a class="act" href="${res.locals.base}/admin/mikrotik/${m.id}/edit" title="Edit">${ui.icon('edit', 15)}</a>
          <form method="post" action="${res.locals.base}/admin/mikrotik/${m.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="act danger" title="Hapus" data-confirm="Hapus perangkat ${ui.esc(m.nama)}?">${ui.icon('trash', 15)}</button></form>
        </div>
      </div></section>`).join('') || `<div class="card empty-card"><div class="empty-ico">${ui.icon('router', 30)}</div>
        <h3>Belum ada perangkat Mikrotik</h3><p>Tambahkan router dengan IP address, port API (default 8728), dan kredensial untuk memantau koneksi & sesi PPPoE.</p>
        <a class="btn btn-primary" href="${res.locals.base}/admin/mikrotik/baru">Tambah perangkat</a></div>`}
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Mikrotik', subtitle: 'Perangkat & koneksi RouterOS', body }));
});

function toggleSwitch(name, checked, label, hint = '') {
  return `<label class="toggle-row">
    <span class="toggle">
      <input type="checkbox" name="${escAttr(name)}" value="1"${checked ? ' checked' : ''}>
      <span class="toggle-track"><span class="toggle-knob"></span></span>
    </span>
    <span class="toggle-text">${ui.esc(label)}${hint ? `<small>${ui.esc(hint)}</small>` : ''}</span>
  </label>`;
}

function escAttr(v) { return ui.esc(v); }

function formMikrotik(res, d = {}, error = '', dupHref = '') {
  const isEdit = !!d.id;
  const area = db.prepare('SELECT id, nama FROM area ORDER BY nama').all();
  const v = (k, x = '') => (d[k] == null ? x : d[k]);
  const num = (k, x) => (d[k] == null ? x : Number(d[k]));
  const base = res.locals.base;
  const body = `${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <form method="post" action="${base}/admin/mikrotik${isEdit ? '/' + d.id : ''}" id="form-router">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card" style="max-width:900px">
      <header class="card-head">
        <div><h2>${isEdit ? 'Edit Router' : 'Tambah Router'}</h2><p>Integrasi router Mikrotik lewat IP address &amp; port API</p></div>
        <a class="icon-btn" href="${base}/admin/mikrotik" title="Tutup" aria-label="Tutup">${ui.icon('x', 18)}</a>
      </header>
      <div class="card-body">
        <div class="form-grid">
          ${ui.fldRaw('Integrasi <span class="req">*</span>', ui.select('integrasi', [
            ['router', 'Router / Mikrotik'],
            ['hotspot', 'Router / Mikrotik (Hotspot)']
          ], v('integrasi', 'router'), { required: true }), '', 'fld-plain')}
          ${ui.fldRaw('Alias <span class="req">*</span>', ui.input('nama', v('nama'), { required: true, placeholder: 'cth. CIKONENG' }), '', 'fld-plain')}

          ${ui.fldRaw('IP Address <span class="req">*</span>', ui.input('host', v('host'), { required: true, placeholder: '160.236.34.138 atau sg02.konekterus.com:14552' }),
    'IP publik, IP lokal, IP VPN, atau <strong>hostname tunnel dengan port</strong> — cth. <span class="mono">sg02.konekterus.com:14552</span> (port pada alamat dipakai sebagai port koneksi).')}
          ${ui.fldRaw('Username <span class="req">*</span>', ui.input('username', v('username', ''), { required: true, placeholder: 'wifi', autocomplete: 'off' }))}
          ${ui.fld('Kata Sandi', ui.input('password', '', { type: 'password', autocomplete: 'new-password', placeholder: 'Kosongkan jika tidak diubah' }))}

          ${ui.fldRaw('Port <span class="req">*</span>', ui.input('port', v('port', 8728), { type: 'number', min: 1, max: 65535, required: true }),
    'Port service API di router (default 8728). Bila IP Address memuat <span class="mono">:port</span>, nilai itu yang dipakai untuk koneksi.')}
          ${ui.fld('Status', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], String(num('aktif', 1))))}
        </div>

        <div class="sub-box">
          <h4>${ui.icon('globe', 14)} Tunnel / VPN</h4>
          <p class="small muted" style="margin:-4px 0 10px">Untuk router yang tidak punya IP publik: hubungkan lewat VPN atau tunnel,
            lalu isi alamat endpoint-nya di kolom IP Address (host atau host:port). Semua fitur (tes koneksi, secret PPPoE,
            sesi aktif, interface, isolir, reboot) memakai alamat ini.</p>
          <div class="form-grid cols-2">
            ${ui.fld('Jenis akses', ui.select('tunnel_tipe', [
    ['none', 'Langsung (IP publik / IP lokal)'],
    ['vpn', 'VPN (site-to-site / L2TP / PPTP / WireGuard / OpenVPN)'],
    ['tunnel', 'Tunnel (cloud tunnel / stunnel / sslh)'],
    ['port-forward', 'Port forward / NAT']
  ], v('tunnel_tipe', 'none')), 'Hanya penanda &amp; panduan — tidak mengubah cara koneksi.')}
            ${ui.fld('SNI / Hostname TLS', ui.input('sni_host', v('sni_host'), { placeholder: 'cth. router.contoh.id' }),
    'Opsional. Diisi bila endpoint berupa IP tetapi sertifikat TLS router memakai hostname.')}
          </div>
          <div class="form-grid cols-2" style="margin-top:10px">
            ${ui.fld('Timeout koneksi (ms)', ui.input('timeout_ms', v('timeout_ms', 9000), { type: 'number', min: 2000, max: 60000 }),
    'Tunnel/VPN biasanya lebih lambat — naikkan bila sering timeout (default 9000).')}
            ${ui.fld('Catatan tunnel', ui.input('tunnel_catatan', v('tunnel_catatan'), { placeholder: 'cth. VPN L2TP ke kantor pusat' }))}
          </div>
        </div>

        <div class="sub-box">
          <h4>Fitur Router</h4>
          <div class="toggle-grid">
            ${toggleSwitch('hotspot', num('hotspot', 0) === 1, 'Hotspot', 'Ambil data user hotspot aktif dari router')}
          </div>
        </div>

        <div class="cache-panel">
          <div class="cache-head">
            <div><h4>Cache Data Mikrotik</h4>
              <p class="small muted">Aktifkan untuk mempercepat halaman monitor, create customer, dan create services saat sinkronisasi user PPPoE.</p></div>
          </div>
          <div class="cache-tabs"><span class="cache-tab active">Per Router</span></div>
          <div class="cache-note">${ui.icon('info', 15)} Cache aktif membuat aplikasi membaca data lokal lebih dulu. Anda tetap bisa mengambil data realtime dari router lewat tombol “Ambil data terbaru”.</div>

          <div class="form-grid cols-3" style="gap:14px 18px">
            ${toggleSwitch('cache_aktif', num('cache_aktif', 1) === 1, 'Aktifkan Cache Mikrotik')}
            ${toggleSwitch('cache_sync_user', num('cache_sync_user', 1) === 1, 'Gunakan di Form Sync User')}
            ${toggleSwitch('cache_monitor', num('cache_monitor', 1) === 1, 'Gunakan di Halaman Monitor')}
            ${toggleSwitch('cache_secret', num('cache_secret', 1) === 1, 'Cache PPPoE Secret')}
            ${toggleSwitch('cache_profile', num('cache_profile', 1) === 1, 'Cache PPPoE Profile')}
            ${toggleSwitch('cache_active', num('cache_active', 1) === 1, 'Cache PPPoE Active')}
          </div>

          <div class="form-grid cols-3" style="margin-top:16px">
            ${ui.fld('TTL Secret (detik)', ui.input('ttl_secret', v('ttl_secret', 300), { type: 'number', min: 0 }))}
            ${ui.fld('TTL Profile (detik)', ui.input('ttl_profile', v('ttl_profile', 1800), { type: 'number', min: 0 }))}
            ${ui.fld('TTL Active (detik)', ui.input('ttl_active', v('ttl_active', 60), { type: 'number', min: 0 }))}
          </div>
        </div>

        <details class="adv"${isEdit ? '' : ' open'}>
          <summary>${ui.icon('cog', 15)} Koneksi &amp; penempatan (lanjutan)</summary>
          <div class="form-grid cols-3" style="margin-top:14px">
            ${ui.fld('Metode koneksi', ui.select('mode', [
              ['api', 'RouterOS API (TCP) — default'],
              ['api-ssl', 'RouterOS API-SSL (TLS)'],
              ['rest', 'REST API HTTPS — RouterOS v7'],
              ['rest-http', 'REST API HTTP']
            ], v('mode', 'api')), 'Port di atas dipakai untuk API; REST memakai port REST di samping.')}
            ${ui.fld('Port REST', ui.input('api_port', v('api_port', 443), { type: 'number', min: 1, max: 65535 }), 'Dipakai hanya pada metode REST.')}
            ${ui.fld('Lokasi', ui.input('lokasi', v('lokasi'), { placeholder: 'cth. Cikoneng' }))}
            ${ui.fld('Area layanan', ui.select('area_id', area.map(a => [a.id, a.nama]), v('area_id'), { placeholder: '—' }))}
            ${ui.fld('Catatan', ui.input('catatan', v('catatan')), '', 'full')}
          </div>
        </details>
      </div>
      <footer class="card-foot">
        <a class="btn btn-ghost" href="${base}/admin/mikrotik">Batal</a>
        ${isEdit ? `<button class="btn btn-ghost" type="submit" formaction="${base}/admin/mikrotik/${d.id}/tes">${ui.icon('refresh', 15)} Tes koneksi</button>` : ''}
        <span class="spacer"></span>
        <button class="btn btn-primary" type="submit" name="simpan" value="1">${ui.icon('check', 16)} Simpan</button>
      </footer>
    </section>
  </form>`;
  return ui.layoutAdmin(res, { title: isEdit ? 'Edit Router' : 'Tambah Router', subtitle: isEdit ? v('nama') : 'Integrasi router Mikrotik', body });
}

r.get('/mikrotik/baru', auth.guard('jaringan'), (req, res) => res.send(formMikrotik(res, {})));
r.get('/mikrotik/:id/edit', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/mikrotik', '', 'Perangkat tidak ditemukan.');
  d.password = '';
  res.send(formMikrotik(res, d));
});

r.post('/mikrotik', auth.guard('jaringan'), (req, res) => {
  const b = req.body;
  if (!b.nama || !b.host) return res.send(formMikrotik(res, b, 'Alias dan IP address wajib diisi.'));
  // Nama & host router tidak boleh sama dengan perangkat lain.
  const dupMt = require('../lib/duplikat').periksa('mikrotik', { nama: b.nama, host: b.host });
  if (dupMt) return res.send(formMikrotik(res, b, dupMt.pesan, dupMt.href));
  const mode = ['api', 'api-ssl', 'rest', 'rest-http'].includes(b.mode) ? b.mode : 'api';
  const integrasi = ['router', 'hotspot'].includes(b.integrasi) ? b.integrasi : 'router';
  const apiPort = util.toInt(b.port) || (mode === 'api-ssl' ? 8729 : 8728);
  const restPort = util.toInt(b.api_port) || 443;
  const tunnel = ['none', 'vpn', 'tunnel', 'port-forward'].includes(b.tunnel_tipe) ? b.tunnel_tipe : 'none';
  const info = db.prepare(`INSERT INTO mikrotik (nama, host, api_port, port, username, password, mode, lokasi, area_id, catatan,
      integrasi, hotspot, aktif, cache_aktif, cache_sync_user, cache_monitor, cache_secret, cache_profile, cache_active,
      ttl_secret, ttl_profile, ttl_active, tunnel_tipe, tunnel_catatan, sni_host, timeout_ms)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    b.nama, b.host, restPort, apiPort, b.username || 'admin', b.password || '', mode, b.lokasi || '', b.area_id || null, b.catatan || '',
    integrasi, b.hotspot ? 1 : 0, b.aktif ? 1 : 0,
    b.cache_aktif ? 1 : 0, b.cache_sync_user ? 1 : 0, b.cache_monitor ? 1 : 0,
    b.cache_secret ? 1 : 0, b.cache_profile ? 1 : 0, b.cache_active ? 1 : 0,
    util.toInt(b.ttl_secret, 300), util.toInt(b.ttl_profile, 1800), util.toInt(b.ttl_active, 60),
    tunnel, String(b.tunnel_catatan || '').slice(0, 200), String(b.sni_host || '').trim().slice(0, 120),
    Math.min(60000, Math.max(2000, util.toInt(b.timeout_ms, 9000))));
  auth.audit(req, 'tambah router', 'mikrotik', info.lastInsertRowid, `${b.nama} (${b.host}:${apiPort})`);
  auth.go(res, `/admin/mikrotik/${info.lastInsertRowid}`, `Router ${b.nama} ditambahkan. Tekan Tes koneksi untuk memverifikasi.`);
});

r.post('/mikrotik/:id', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/mikrotik', '', 'Perangkat tidak ditemukan.');
  const b = req.body;
  // Nama & host tidak boleh sama dengan router lain (kecuali dirinya sendiri).
  const dupMtEdit = require('../lib/duplikat').periksa('mikrotik',
    { nama: b.nama || d.nama, host: b.host || d.host }, { id: d.id });
  if (dupMtEdit) {
    return res.send(formMikrotik(res, { ...d, ...b, id: d.id }, dupMtEdit.pesan, dupMtEdit.href));
  }
  const mode = ['api', 'api-ssl', 'rest', 'rest-http'].includes(b.mode) ? b.mode : d.mode;
  const integrasi = ['router', 'hotspot'].includes(b.integrasi) ? b.integrasi : d.integrasi || 'router';
  const tunnel = ['none', 'vpn', 'tunnel', 'port-forward'].includes(b.tunnel_tipe) ? b.tunnel_tipe : (d.tunnel_tipe || 'none');
  db.prepare(`UPDATE mikrotik SET nama=?, host=?, api_port=?, port=?, username=?, password=?, mode=?, lokasi=?, area_id=?,
      catatan=?, aktif=?, integrasi=?, hotspot=?, cache_aktif=?, cache_sync_user=?, cache_monitor=?,
      cache_secret=?, cache_profile=?, cache_active=?, ttl_secret=?, ttl_profile=?, ttl_active=?,
      tunnel_tipe=?, tunnel_catatan=?, sni_host=?, timeout_ms=? WHERE id=?`).run(
    b.nama || d.nama, b.host || d.host, util.toInt(b.api_port) || d.api_port || 443,
    util.toInt(b.port) || d.port || (mode === 'api-ssl' ? 8729 : 8728),
    b.username || d.username, b.password ? b.password : d.password, mode, b.lokasi || '', b.area_id || null,
    b.catatan || '', b.aktif ? 1 : 0, integrasi, b.hotspot ? 1 : 0,
    b.cache_aktif ? 1 : 0, b.cache_sync_user ? 1 : 0, b.cache_monitor ? 1 : 0,
    b.cache_secret ? 1 : 0, b.cache_profile ? 1 : 0, b.cache_active ? 1 : 0,
    util.toInt(b.ttl_secret, d.ttl_secret || 300), util.toInt(b.ttl_profile, d.ttl_profile || 1800), util.toInt(b.ttl_active, d.ttl_active || 60),
    tunnel, String(b.tunnel_catatan == null ? (d.tunnel_catatan || '') : b.tunnel_catatan).slice(0, 200),
    String(b.sni_host == null ? (d.sni_host || '') : b.sni_host).trim().slice(0, 120),
    Math.min(60000, Math.max(2000, util.toInt(b.timeout_ms, d.timeout_ms || 9000))),
    d.id);
  const cache = require('../integrations/cache');
  if (!b.cache_aktif || !b.cache_secret || !b.cache_profile || !b.cache_active) cache.clear(d.id);
  auth.audit(req, 'ubah router', 'mikrotik', d.id, b.nama || d.nama);
  auth.go(res, `/admin/mikrotik/${d.id}`, 'Pengaturan router diperbarui.');
});

r.post('/mikrotik/:id/tes', auth.guard('jaringan'), async (req, res) => {
  let d = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(req.params.id);
  if (d && req.body.host) {
    // Uji memakai isian form terkini (mis. setelah mengganti port), password kosong = pakai tersimpan.
    d = {
      ...d,
      host: String(req.body.host).trim() || d.host,
      mode: ['api', 'api-ssl', 'rest', 'rest-http'].includes(req.body.mode) ? req.body.mode : d.mode,
      port: util.toInt(req.body.port) || d.port,
      api_port: util.toInt(req.body.api_port) || d.api_port,
      username: req.body.username || d.username,
      password: req.body.password ? req.body.password : d.password,
      sni_host: req.body.sni_host != null ? req.body.sni_host : d.sni_host,
      timeout_ms: util.toInt(req.body.timeout_ms, d.timeout_ms || 9000),
      tunnel_tipe: req.body.tunnel_tipe || d.tunnel_tipe
    };
  }
  if (!d && req.body.host) {
    d = { nama: req.body.nama || req.body.host, host: req.body.host,
      api_port: util.toInt(req.body.api_port) || 443,
      port: util.toInt(req.body.port) || (req.body.mode === 'api-ssl' ? 8729 : 8728),
      username: req.body.username, password: req.body.password, mode: req.body.mode || 'api' };
  }
  if (!d) return auth.go(res, '/admin/mikrotik', '', 'Perangkat tidak ditemukan.');
  const out = await mikrotik.test(d);
  if (d.id) {
    db.prepare('UPDATE mikrotik SET status=?, latency_ms=?, versi=?, uptime=?, checked_at=? WHERE id=?')
      .run(out.ok ? 'online' : 'offline', out.latency || null, out.version || '', out.uptime || '', nowISO(), d.id);
    auth.audit(req, 'tes mikrotik', 'mikrotik', d.id, `${mikrotik.describe(d).target} — ${out.message}`);
    return auth.go(res, `/admin/mikrotik/${d.id}`, out.ok ? out.message : '', out.ok ? '' : out.message);
  }
  auth.go(res, `/admin/mikrotik/${req.params.id}`, out.message);
});

r.post('/mikrotik-egress', auth.guard('jaringan'), (req, res) => {
  const ip = String(req.body.ip || '').trim().slice(0, 60);
  require('../db').setSetting('mikrotik.egress_ip', ip);
  auth.audit(req, 'simpan IP keluar', 'settings', null, ip || '(kosong)');
  auth.go(res, '/admin/mikrotik', 'IP publik server disimpan.');
});

r.get('/mikrotik/:id/diagnosa', auth.guard('jaringan'), async (req, res) => {
  const d = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/mikrotik', '', 'Perangkat tidak ditemukan.');
  const netinfo = require('../lib/netinfo');
  const manualIp = String(require('../db').getSetting('mikrotik.egress_ip', '') || '').trim();
  const ipKeluar = manualIp || await netinfo.publicIp(req.query.deteksi === '1').catch(() => '');
  const results = await mikrotik.diagnose(d);
  const berhasil = results.filter(r => r.ok);
  const conn = mikrotik.describe(d);
  if (berhasil.length) {
    db.prepare('UPDATE mikrotik SET status=?, latency_ms=?, versi=?, checked_at=? WHERE id=?')
      .run('online', berhasil[0].ms, berhasil[0].version || '', nowISO(), d.id);
  } else {
    db.prepare('UPDATE mikrotik SET status=?, checked_at=? WHERE id=?').run('offline', nowISO(), d.id);
  }
  auth.audit(req, 'diagnosa mikrotik', 'mikrotik', d.id, results.map(r => `${r.label}:${r.ok ? 'ok' : 'gagal'}`).join(', '));
  const body = `
  <div class="row between" style="margin-bottom:16px">
    <div><h2 style="font-size:19px">Diagnosa Koneksi — ${ui.esc(d.nama)}</h2>
      <p class="muted small mono">${ui.esc(d.host)} · metode tersimpan ${ui.esc(conn.label)} (${ui.esc(conn.target)})</p></div>
    <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/mikrotik/${d.id}">← Kembali</a>
  </div>
  ${conn.fromHostPort ? `<div class="alert info">${ui.icon('globe', 17)} Alamat memuat port endpoint tunnel (<span class="mono">${ui.esc(conn.target)}</span>).
    Port itu dipakai untuk koneksi; kolom Port pada form hanya dipakai bila alamat tanpa <span class="mono">:port</span>.
    ${d.tunnel_tipe && d.tunnel_tipe !== 'none' ? `Jenis akses: <strong>${ui.esc(mikrotik.TUNNEL_LABEL[d.tunnel_tipe] || d.tunnel_tipe)}</strong>.` : ''}</div>` : ''}
  ${berhasil.length
    ? `<div class="alert info">${ui.icon('check', 17)} Router menjawab di <strong>${ui.esc(berhasil[0].protocol)} ${ui.esc(berhasil[0].target)}</strong>. Pilih metode itu pada form edit agar semua fitur (sesi PPPoE, secret, reboot) berjalan.</div>`
    : `<div class="alert">${ui.icon('warning', 17)} Tidak ada port yang membalas protokol. Lihat kolom <strong>TCP</strong>: bila "terbuka" tetapi hasil gagal/timeout, service-nya membatasi alamat sumber (allowed address) — bukan aplikasi yang salah.</div>`}
  <section class="card"><header class="card-head"><div><h2>Hasil Uji Port</h2><p>Port tersimpan, API 8728, API-SSL 8729, REST 443/port tersimpan</p></div></header><div class="card-body flush">
    ${ui.tabel([{ label: 'Metode' }, { label: 'Protokol' }, { label: 'Target' }, { label: 'TCP' }, { label: 'Hasil' }, { label: 'RouterOS' }, { label: 'Latensi', cls: 'num' }],
      results.map(r => ({ cells: [
        { html: `<strong>${ui.esc(r.label)}</strong>` },
        { html: ui.esc(r.protocol) },
        { html: `<span class="mono">${ui.esc(r.target)}</span><span class="sub">${ui.esc(String(r.message || '').slice(0, 150))}</span>` },
        { html: r.tcp ? ui.badge('terbuka', 'green') : ui.badge(ui.esc(r.tcpNote || 'tertutup'), 'slate') },
        { html: r.ok ? ui.badge('login ok', 'green', true) : ui.badge('gagal', 'red', true) },
        { html: ui.esc(r.version || '-') },
        { html: r.ms ? r.ms + ' ms' : '-', cls: 'num' }
      ] })), { empty: 'Tidak ada hasil.' })}
  </div></section>
  <section class="card"><header class="card-head"><div><h2>Yang perlu dicek di router</h2><p>${ipKeluar ? `IP publik server aplikasi: ${ui.esc(ipKeluar)}${manualIp ? ' (diisi manual)' : ''}` : 'IP publik server belum diketahui'}</p></div></header><div class="card-body">
    ${ipKeluar ? `<div class="alert info">${ui.icon('info', 17)} Izinkan IP <strong class="mono">${ui.esc(ipKeluar)}</strong> pada service yang dipakai. Bila router menerima TCP tetapi tidak membalas apa pun (kolom TCP "terbuka", hasil "gagal"), hampir selalu ini penyebabnya.</div>` : ''}
    <form method="post" action="${res.locals.base}/admin/mikrotik-egress" class="row" style="gap:6px;margin-bottom:12px">
      <input type="hidden" name="_csrf" value="${res.locals.csrf}">
      <input class="input" name="ip" value="${ui.esc(manualIp)}" placeholder="Isi IP publik server bila tidak terdeteksi, cth. 103.55.37.42" style="max-width:340px">
      <button class="btn btn-ghost btn-sm">Simpan IP</button>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/mikrotik/${d.id}/diagnosa?deteksi=1">Deteksi ulang</a>
    </form>
    <div class="kv"><span class="k">Aktifkan API</span><span class="v mono">/ip service set api disabled=no</span></div>
    <div class="kv"><span class="k">Izinkan IP server</span><span class="v mono">/ip service set api address=${ui.esc(ipKeluar || '<ip-server>')}/32</span></div>
    <div class="kv"><span class="k">Untuk REST</span><span class="v mono">/ip service set www-ssl address=${ui.esc(ipKeluar || '<ip-server>')}/32</span></div>
    <div class="kv"><span class="k">Aktifkan REST (v7)</span><span class="v mono">/ip service set www-ssl disabled=no</span></div>
    <div class="kv"><span class="k">User & group</span><span class="v">user harus punya policy <span class="mono">api, read, write, reboot</span></span></div>
    <div class="kv"><span class="k">Izinkan IP server</span><span class="v mono">/ip service set api address=${ui.esc(ipKeluar || '<ip-server>')}/32</span></div>
    <div class="kv"><span class="k">Untuk REST</span><span class="v mono">/ip service set www-ssl address=${ui.esc(ipKeluar || '<ip-server>')}/32</span></div>
    <div class="kv"><span class="k">Lihat port service</span><span class="v mono">/ip service print</span></div>
    <div class="kv"><span class="k">Uji dari server</span><span class="v mono">nc -vz ${ui.esc(d.host)} ${d.port || 8728}</span></div>
  </div></section>`;
  res.send(ui.layoutAdmin(res, { title: 'Diagnosa Mikrotik', subtitle: conn.target, body }));
});

r.post('/mikrotik/:id/reboot', auth.guard('jaringan'), async (req, res) => {
  const d = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/mikrotik', '', 'Perangkat tidak ditemukan.');
  const out = await mikrotik.reboot(d);
  auth.audit(req, 'reboot mikrotik', 'mikrotik', d.id, out.message);
  auth.go(res, `/admin/mikrotik/${d.id}`, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/mikrotik/:id/hapus', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/mikrotik', '', 'Perangkat tidak ditemukan.');
  db.prepare('UPDATE layanan SET mikrotik_id=NULL WHERE mikrotik_id=?').run(d.id);
  db.prepare('DELETE FROM mikrotik WHERE id=?').run(d.id);
  auth.audit(req, 'hapus mikrotik', 'mikrotik', d.id, d.nama);
  auth.go(res, '/admin/mikrotik', `Perangkat ${d.nama} dihapus.`);
});

r.get('/mikrotik/:id', auth.guard('jaringan'), async (req, res) => {
  const d = db.prepare('SELECT * FROM mikrotik WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/mikrotik', '', 'Perangkat tidak ditemukan.');
  const cache = require('../integrations/cache');
  const inginLive = req.query.live === '1';
  const paksa = req.query.fresh === '1';
  const live = { aktif: false, error: '', fromCache: false, umur: 0, interfaces: [], active: [], secrets: [], profiles: [], hotspot: [] };
  if (inginLive) {
    live.aktif = true;
    try {
      const getActive = await cache.fetchCached(d, 'active', () => mikrotik.pppActive(d), { force: paksa });
      live.active = getActive.data;
      live.fromCache = getActive.fromCache;
      live.umur = getActive.age;
      live.activeTtl = getActive.ttl;
      const getSecret = await cache.fetchCached(d, 'secret', () => mikrotik.pppSecrets(d), { force: paksa });
      live.secrets = getSecret.data;
      if (!getSecret.fromCache && !getActive.fromCache) live.freshMs = getActive.ms;
      try {
        const getProfile = await cache.fetchCached(d, 'profile', () => mikrotik.pppProfiles(d), { force: paksa });
        live.profiles = getProfile.data;
      } catch (e) { live.profiles = []; }
      try { live.interfaces = await mikrotik.interfaces(d); } catch (e) { live.interfaces = []; live.warnInterface = e.message; }
      if (Number(d.hotspot) === 1) {
        try { live.hotspot = await mikrotik.hotspotActive(d); } catch (e) { live.hotspot = []; live.warnHotspot = e.message; }
      }
    } catch (err) {
      live.error = err.message;
    }
  }
  const cacheStat = cache.status(d);
  const layanan = db.prepare(`SELECT l.*, p.nama AS pelanggan FROM layanan l JOIN pelanggan p ON p.id=l.pelanggan_id WHERE l.mikrotik_id=? ORDER BY p.nama`).all(d.id);
  const conn = mikrotik.describe(d);
  const base = res.locals.base;
  const cacheChip = (kind, label) => {
    const st = cacheStat[kind];
    const color = !st.enabled ? 'slate' : st.expired ? 'amber' : 'green';
    const note = !st.enabled ? 'nonaktif' : !st.filled ? 'kosong' : `${st.count} data · ${st.age}s / TTL ${st.ttl}s`;
    return `<div class="kv"><span class="k">${ui.esc(label)}</span><span class="v">${ui.badge(note, color)}</span></div>`;
  };
  const body = `
  <div class="row between" style="margin-bottom:16px">
    <div><h2 style="font-size:19px">${ui.esc(d.nama)}</h2>
      <p class="muted small mono">${ui.esc(conn.label)} · ${ui.esc(conn.target)} · ${d.integrasi === 'hotspot' ? 'Hotspot' : 'Router'}</p></div>
    <div class="row">${ui.badge(d.status, d.status === 'online' ? 'green' : d.status === 'offline' ? 'red' : 'slate', true)}
      <form method="post" action="${base}/admin/mikrotik/${d.id}/tes" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-teal btn-sm">${ui.icon('refresh', 15)} Tes koneksi</button></form>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/mikrotik/${d.id}/diagnosa">${ui.icon('signal', 15)} Diagnosa</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/mikrotik/${d.id}/edit">${ui.icon('edit', 15)} Edit</a>
      <form method="post" action="${base}/admin/mikrotik/${d.id}/reboot" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-danger btn-sm" data-confirm="Reboot perangkat ini?">${ui.icon('power', 15)} Reboot</button></form>
    </div>
  </div>
  <div class="grid-4" style="margin-bottom:20px">
    ${ui.statCard('Status', d.status, { icon: 'router', color: d.status === 'online' ? '#22c55e' : '#ef4444' })}
    ${ui.statCard('RouterOS', d.versi || '—', { icon: 'database', color: '#0ea5e9' })}
    ${ui.statCard('Uptime', d.uptime || '—', { icon: 'clock', color: '#8b5cf6' })}
    ${ui.statCard('Layanan terhubung', ui.num(layanan.length), { icon: 'wifi', color: '#14b8a6' })}
  </div>
  <div class="grid-3">
    <section class="card span-2"><header class="card-head"><div><h2>Data Perangkat</h2></div>
      <div class="row">
        <a class="btn btn-sm btn-primary" href="?live=1">${ui.icon('signal', 15)} Muat data</a>
        <a class="btn btn-sm btn-ghost" href="?live=1&fresh=1">${ui.icon('refresh', 15)} Ambil data terbaru</a>
      </div></header><div class="card-body">
      <div class="grid-2">
        <div>
          <div class="kv"><span class="k">IP address</span><span class="v mono">${ui.esc(d.host)}</span></div>
          <div class="kv"><span class="k">Port</span><span class="v mono">${conn.port}${conn.fromHostPort ? ' <span class="small muted">(dari alamat)</span>' : ''}</span></div>
          <div class="kv"><span class="k">Metode</span><span class="v">${ui.esc(conn.label)}</span></div>
          <div class="kv"><span class="k">Username</span><span class="v mono">${ui.esc(d.username)}</span></div>
          <div class="kv"><span class="k">Akses</span><span class="v">${d.tunnel_tipe && d.tunnel_tipe !== 'none'
    ? ui.badge(mikrotik.TUNNEL_LABEL[d.tunnel_tipe] || d.tunnel_tipe, 'violet')
    : ui.badge('langsung', 'slate')}${conn.fromHostPort ? ` <span class="small mono muted">port dari alamat</span>` : ''}</span></div>
        </div>
        <div>
          <div class="kv"><span class="k">Integrasi</span><span class="v">${d.integrasi === 'hotspot' ? 'Router / Mikrotik (Hotspot)' : 'Router / Mikrotik'}</span></div>
          <div class="kv"><span class="k">Fitur hotspot</span><span class="v">${Number(d.hotspot) ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate')}</span></div>
          <div class="kv"><span class="k">Lokasi</span><span class="v">${ui.esc(d.lokasi || '-')}</span></div>
          <div class="kv"><span class="k">Terakhir dicek</span><span class="v">${d.checked_at ? ui.waktu(d.checked_at) : '-'}</span></div>
          ${d.sni_host ? `<div class="kv"><span class="k">SNI / hostname TLS</span><span class="v mono">${ui.esc(d.sni_host)}</span></div>` : ''}
          <div class="kv"><span class="k">Timeout</span><span class="v">${ui.num(d.timeout_ms || 9000)} ms</span></div>
          ${d.tunnel_catatan ? `<div class="kv"><span class="k">Catatan tunnel</span><span class="v">${ui.esc(d.tunnel_catatan)}</span></div>` : ''}
        </div>
      </div>
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Cache Data Mikrotik</h2><p>${Number(d.cache_aktif) ? 'aktif' : 'nonaktif'}</p></div></header><div class="card-body">
      ${cacheChip('secret', 'PPPoE Secret')}
      ${cacheChip('profile', 'PPPoE Profile')}
      ${cacheChip('active', 'PPPoE Active')}
      <div class="kv"><span class="k">Sync user</span><span class="v">${Number(d.cache_sync_user) ? 'pakai cache' : 'langsung router'}</span></div>
      <div class="kv"><span class="k">Halaman monitor</span><span class="v">${Number(d.cache_monitor) ? 'pakai cache' : 'langsung router'}</span></div>
      <form method="post" action="${base}/admin/mikrotik/${d.id}/cache-kosong" style="margin-top:12px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-sm btn-ghost btn-block">${ui.icon('trash', 14)} Kosongkan cache</button>
      </form>
    </div></section>
  </div>
  <section class="card"><header class="card-head"><div><h2>Layanan di Perangkat Ini</h2><p>${layanan.length} layanan</p></div></header><div class="card-body flush">
    ${ui.tabel([{ label: 'Layanan' }, { label: 'Pelanggan' }, { label: 'PPPoE' }, { label: 'Status' }],
      layanan.map(l => ({ cells: [{ html: `<a class="mono" href="${base}/admin/layanan/${l.id}">${ui.esc(l.kode)}</a>` },
        { html: ui.esc(l.pelanggan) }, { html: `<span class="mono">${ui.esc(l.pppoe_user || '-')}</span>` }, { html: ui.statusLayanan(l.status) }] })),
      { empty: 'Belum ada layanan terhubung.' })}
  </div></section>
  ${live.aktif ? `<div class="alert ${live.error ? '' : 'info'}">${ui.icon(live.error ? 'warning' : 'info', 17)}
    ${live.error ? `Gagal membaca router: ${ui.esc(live.error)}`
      : (live.fromCache
        ? `Data dari <strong>cache lokal</strong> (umur ${live.umur} detik, TTL ${live.activeTtl || 0} detik). Tekan “Ambil data terbaru” untuk membaca langsung dari router.`
        : 'Data diambil langsung dari router.')}
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Sesi PPPoE Aktif</h2><p>${live.active.length} sesi</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'User' }, { label: 'IP' }, { label: 'Uptime' }, { label: 'Traffic', cls: 'num' }],
        live.active.map(a => ({ cells: [{ html: `<span class="mono">${ui.esc(a.name)}</span>` }, { html: ui.esc(a.address || '-') },
          { html: ui.esc(a.uptime || '-') }, { html: ui.num((a.bytesIn + a.bytesOut) / (1024 ** 3), 2) + ' GB', cls: 'num' }] })),
        { empty: live.error ? `Gagal: ${ui.esc(live.error)}` : 'Tidak ada sesi aktif.' })}
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Interface</h2><p>${live.interfaces.length} interface</p></div></header><div class="card-body flush">
      ${ui.tabel([{ label: 'Nama' }, { label: 'Tipe' }, { label: 'Status' }, { label: 'Traffic', cls: 'num' }],
        live.interfaces.map(i => ({ cells: [{ html: `<span class="mono">${ui.esc(i.name)}</span>` }, { html: ui.esc(i.type) },
          { html: i.disabled ? ui.badge('disabled', 'slate') : (i.running ? ui.badge('running', 'green') : ui.badge('down', 'red')) },
          { html: ui.num((i.rx + i.tx) / (1024 ** 2), 1) + ' MB', cls: 'num' }] })),
        { empty: live.error ? `Gagal: ${ui.esc(live.error)}` : 'Tidak ada data.' })}
    </div></section>
  </div>
  ${Number(d.hotspot) === 1 ? `<section class="card"><header class="card-head"><div><h2>User Hotspot Aktif</h2><p>${live.hotspot.length} user</p></div></header><div class="card-body flush">
    ${ui.tabel([{ label: 'User' }, { label: 'Address' }, { label: 'Uptime' }, { label: 'MAC' }],
      live.hotspot.map(h => ({ cells: [{ html: `<span class="mono">${ui.esc(h.user || '-')}</span>` }, { html: ui.esc(h.address || '-') },
        { html: ui.esc(h.uptime || '-') }, { html: `<span class="mono">${ui.esc(h['mac-address'] || '-')}</span>` }] })),
      { empty: live.warnHotspot ? `Gagal: ${ui.esc(live.warnHotspot)}` : 'Tidak ada user hotspot aktif.' })}
  </div></section>` : ''}
  <section class="card"><header class="card-head"><div><h2>Secret PPPoE</h2><p>${live.secrets.length} secret · ${live.profiles.length} profile</p></div></header><div class="card-body flush">
    ${ui.tabel([{ label: 'Nama' }, { label: 'Profile' }, { label: 'Service' }, { label: 'Status' }],
      live.secrets.map(s => ({ cells: [{ html: `<span class="mono">${ui.esc(s.name)}</span>` }, { html: ui.esc(s.profile || '-') },
        { html: ui.esc(s.service || '-') }, { html: s.disabled ? ui.badge('nonaktif', 'slate') : ui.badge('aktif', 'green') }] })),
      { empty: live.error ? `Gagal: ${ui.esc(live.error)}` : 'Belum ada secret.' })}
  </div></section>` : ''}`;
  res.send(ui.layoutAdmin(res, { title: 'Detail Router', subtitle: d.host, body }));
});

r.post('/mikrotik/:id/cache-kosong', auth.guard('jaringan'), (req, res) => {
  const cache = require('../integrations/cache');
  const n = cache.clear(req.params.id);
  auth.audit(req, 'kosongkan cache router', 'mikrotik', req.params.id, `${n} entri`);
  auth.go(res, `/admin/mikrotik/${req.params.id}`, `Cache dibersihkan (${n} entri).`);
});


async function microsafeSecrets(dev) {
  try { return await mikrotik.pppSecrets(dev); } catch (e) { return []; }
}

/* ================================================================== OLT */

function formOlt(res, d = {}, error = '', dupHref = '') {
  const isEdit = !!d.id;
  const v = (k, x = '') => (d[k] == null ? x : d[k]);
  const vendorSekarang = String(v('vendor', 'zte'));
  const vendorLain = String(v('vendor_lain', ''));
  /* “Lainnya (isi manual)”: bila vendor tersimpan bukan salah satu kunci di daftar,
     pilihan otomatis “lainnya” dan nama vendor diisi dari vendor_lain. */
  const kunciVendor = olt.daftarVendor().map(x => x[0]);
  const vendorDipilih = kunciVendor.includes(vendorSekarang) ? vendorSekarang : 'lainnya';
  const fiderList = db.prepare('SELECT id, nama, jumlah_port FROM fider ORDER BY nama').all();
  const body = `${error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(error)}</span>
    ${dupHref ? `<a class="btn btn-xs btn-ghost" href="${res.locals.base}${dupHref}">${ui.icon('eye', 13)} Buka data yang sudah ada</a>` : ''}</div>` : ''}
  <form method="post" action="${res.locals.base}/admin/olt${isEdit ? '/' + d.id : ''}">
    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
    <section class="card"><header class="card-head"><div><h2>${isEdit ? 'Edit OLT' : 'OLT Baru'}</h2>
      <p>Integrasi lewat Telnet (TCP) · kapasitas PON &amp; arah jalur fider</p></div></header>
      <div class="card-body"><div class="form-grid cols-3">
        ${ui.fld('Nama OLT', ui.input('nama', v('nama'), { required: true }))}
        ${ui.fld('Host / IP', ui.input('host', v('host'), { required: true }))}
        ${ui.fld('Port', ui.input('port', v('port', 23), { type: 'number', min: 1, max: 65535 }))}
        ${ui.fld('Username', ui.input('username', v('username')))} 
        ${ui.fld('Password', ui.input('password', v('password'), { type: 'password', autocomplete: 'new-password' }))}
        ${ui.fld('Lokasi', ui.input('lokasi', v('lokasi')))} 
      </div>
      <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">Kapasitas &amp; Vendor OLT</h4>
      <div class="form-grid cols-3">
        ${ui.fld('Tipe OLT', ui.select('tipe_olt', [['gpon', 'GPON'], ['epon', 'EPON']], String(v('tipe_olt', 'gpon'))),
    'Teknologi PON yang dipakai perangkat ini.')}
        ${ui.fld('Jumlah PON', ui.input('jumlah_pon', v('jumlah_pon', 0), { type: 'number', min: 0 }),
    'Banyak port PON pada OLT (mis. 8). Dipakai sebagai acuan pemetaan fider.')}
        ${ui.fld('Vendor OLT', `<select class="input" name="vendor" id="f-vendor">
            ${olt.daftarVendor().map(([k, l]) => `<option value="${k}"${vendorDipilih === k ? ' selected' : ''}>${ui.esc(l)}</option>`).join('')}
          </select>`, 'Pilih <strong>Lainnya</strong> untuk mengisi nama vendor sendiri.')}
        ${ui.fld('Nama vendor (bila Lainnya)', ui.input('vendor_lain', vendorLain, { placeholder: 'cth. Raisecom / ZTE C320' }),
    'Hanya dipakai bila Vendor OLT = <strong>Lainnya (isi manual)</strong>.', 'full')}
        ${ui.fld('Arah jalur fider', ui.input('arah_jalur_fider', v('arah_jalur_fider'), { placeholder: 'cth. OLT → FIDER 1 → ODC Cikoneng' }),
    'Arah jalur kabel feeder dari OLT ke fider/ODC. Fider sendiri dikelola di menu <strong>Jaringan → Fider</strong>.', 'full')}
      </div>
      <h4 class="small muted" style="text-transform:uppercase;margin:16px 0 8px">Lain-lain</h4>
      <div class="form-grid cols-2">
        ${ui.fld('Catatan', ui.input('catatan', v('catatan')))} 
        ${ui.fld('Fider terhubung', `<div class="small muted">${fiderList.length
    ? fiderList.map(f => `<span class="badge" style="--b-bg:var(--surface-3);--b-ink:var(--ink-2)">${ui.esc(f.nama)} · ${ui.num(f.jumlah_port)} port</span>`).join(' ')
    : 'Belum ada fider — tambahkan di Jaringan → Fider.'}</div>`, 'Fider yang tersedia untuk dihubungkan ke ODC.')}
      </div>
      <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan</button>
        <a class="btn btn-ghost" href="${res.locals.base}/admin/olt">Batal</a></div></div></section>
  </form>`;
  return ui.layoutAdmin(res, { title: isEdit ? 'Edit OLT' : 'OLT Baru', subtitle: 'Kapasitas PON, tipe & vendor', body });
}

r.get('/olt', auth.guard('jaringan'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const semuaOlt = db.prepare('SELECT * FROM olt ORDER BY nama').all();
  const rows = semuaOlt.filter(o => {
    if (!q) return true;
    const cari = [o.nama, o.host, o.lokasi, o.arah_jalur_fider, olt.namaVendor(o), o.vendor_lain]
      .join(' ').toLowerCase();
    return cari.indexOf(q.toLowerCase()) >= 0;
  });
  const body = `
  ${ui.toolbar(`<form method="get" action="${res.locals.base}/admin/olt" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / host / vendor OLT" style="min-width:230px" autocomplete="off">
      <button class="btn btn-primary btn-sm" type="submit">${ui.icon('search', 15)} Cari</button>
      <span class="small muted">${rows.length} dari ${semuaOlt.length} OLT</span>
      <span class="spacer"></span>
      <a class="btn btn-primary" href="${res.locals.base}/admin/olt/baru">${ui.icon('plus', 16)} OLT</a>
    </form>`)}
  <div class="alert info">${ui.icon('info', 17)} Koneksi OLT memakai Telnet sesuai vendor. Perintah yang dijalankan nyata ke perangkat; bila perangkat tidak dapat dijangkau, error asli ditampilkan.</div>
  <div class="grid-3">
    ${rows.map(o => `<section class="card" style="margin-bottom:0"><header class="card-head"><div><h2>${ui.esc(o.nama)}</h2><p class="mono">${ui.esc(o.host)}:${o.port}</p></div>
      ${ui.badge(o.status, o.status === 'online' ? 'green' : o.status === 'offline' ? 'red' : 'slate', true)}</header>
      <div class="card-body"><div class="kv"><span class="k">Vendor</span><span class="v">${ui.esc(olt.namaVendor(o))}</span></div>
        <div class="kv"><span class="k">Tipe OLT</span><span class="v">${ui.badge(String(o.tipe_olt || 'gpon').toUpperCase(), o.tipe_olt === 'epon' ? 'violet' : 'sky', true)}</span></div>
        <div class="kv"><span class="k">Jumlah PON</span><span class="v">${ui.num(o.jumlah_pon || 0)} port</span></div>
        <div class="kv"><span class="k">Arah jalur fider</span><span class="v">${ui.esc(o.arah_jalur_fider || '-')}</span></div>
        <div class="kv"><span class="k">Lokasi</span><span class="v">${ui.esc(o.lokasi || '-')}</span></div>
        <div class="kv"><span class="k">Terakhir dicek</span><span class="v">${o.checked_at ? ui.waktu(o.checked_at) : '-'}</span></div>
        <div class="row" style="margin-top:12px">
          <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/olt/${o.id}">Detail</a>
          <a class="btn btn-sm btn-ghost" href="${res.locals.base}/admin/olt/${o.id}/edit">${ui.icon('edit', 14)}</a>
          <form method="post" action="${res.locals.base}/admin/olt/${o.id}/tes" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="btn btn-sm btn-teal">${ui.icon('refresh', 14)} Tes</button></form>
          <form method="post" action="${res.locals.base}/admin/olt/${o.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}"><button class="act danger" data-confirm="Hapus OLT ini?">${ui.icon('trash', 15)}</button></form>
        </div></div></section>`).join('') || `<div class="card empty-card"><div class="empty-ico">${ui.icon('signal', 30)}</div><h3>Belum ada OLT</h3>
          <p>Tambahkan OLT untuk membaca status ONU langsung dari perangkat.</p><a class="btn btn-primary" href="${res.locals.base}/admin/olt/baru">Tambah OLT</a></div>`}
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'OLT', subtitle: 'Perangkat optik & ONU', body }));
});

r.get('/olt/baru', auth.guard('jaringan'), (req, res) => res.send(formOlt(res, {})));
r.get('/olt/:id/edit', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM olt WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/olt', '', 'OLT tidak ditemukan.');
  d.password = '';
  res.send(formOlt(res, d));
});
/**
 * Normalisasi isian OLT dari form: vendor (termasuk “Lainnya” → nama manual),
 * tipe OLT (GPON/EPON), jumlah PON, arah jalur fider.
 */
function kolomOlt(b, lama = {}) {
  const kunci = olt.daftarVendor().map(x => x[0]);
  const vendorMentah = String(b.vendor || lama.vendor || 'zte');
  const vendorLain = String(b.vendor_lain == null ? (lama.vendor_lain || '') : b.vendor_lain).trim();
  // Vendor “lainnya” disimpan sebagai `lainnya` + nama di `vendor_lain`;
  // bila admin memilih vendor dikenal, nama manual dibiarkan (bisa jadi catatan merek).
  const vendor = kunci.includes(vendorMentah) ? vendorMentah : 'lainnya';
  const tipe = String(b.tipe_olt || lama.tipe_olt || 'gpon').toLowerCase() === 'epon' ? 'epon' : 'gpon';
  return {
    vendor,
    vendor_lain: vendor === 'lainnya' ? (vendorLain || 'Lainnya') : vendorLain,
    tipe_olt: tipe,
    jumlah_pon: Math.max(0, util.toInt(b.jumlah_pon == null ? (lama.jumlah_pon || 0) : b.jumlah_pon)),
    arah_jalur_fider: String(b.arah_jalur_fider == null ? (lama.arah_jalur_fider || '') : b.arah_jalur_fider).slice(0, 300)
  };
}

r.post('/olt', auth.guard('jaringan'), (req, res) => {
  const b = req.body;
  if (!b.nama || !b.host) return res.send(formOlt(res, b, 'Nama dan host wajib diisi.'));
  const k = kolomOlt(b);
  if (k.vendor === 'lainnya' && !String(b.vendor_lain || '').trim()) {
    return res.send(formOlt(res, b, 'Vendor “Lainnya” dipilih — isi nama vendor OLT terlebih dahulu.'));
  }
  // Nama & host OLT tidak boleh sama dengan perangkat lain.
  const dupOlt = require('../lib/duplikat').periksa('olt', { nama: b.nama, host: b.host });
  if (dupOlt) {
    return res.send(formOlt(res, b, dupOlt.pesan, dupOlt.href));
  }
  const info = db.prepare(`INSERT INTO olt (nama, host, port, username, password, vendor, vendor_lain, tipe_olt,
      jumlah_pon, arah_jalur_fider, lokasi, catatan) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(b.nama, b.host, util.toInt(b.port) || 23, b.username || '', b.password || '', k.vendor, k.vendor_lain,
      k.tipe_olt, k.jumlah_pon, k.arah_jalur_fider, b.lokasi || '', b.catatan || '');
  auth.audit(req, 'tambah OLT', 'olt', info.lastInsertRowid,
    `${b.nama} · ${k.tipe_olt.toUpperCase()} · ${k.jumlah_pon} PON · vendor ${olt.namaVendor(k)}`);
  auth.go(res, `/admin/olt/${info.lastInsertRowid}`, 'OLT ditambahkan.');
});
r.post('/olt/:id', auth.guard('jaringan'), (req, res) => {
  const d = db.prepare('SELECT * FROM olt WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/olt', '', 'OLT tidak ditemukan.');
  const b = req.body;
  const k = kolomOlt(b, d);
  if (k.vendor === 'lainnya' && !String(k.vendor_lain || '').trim()) {
    return res.send(formOlt(res, { ...d, ...b, id: d.id }, 'Vendor “Lainnya” dipilih — isi nama vendor OLT terlebih dahulu.'));
  }
  const dupOltEdit = require('../lib/duplikat').periksa('olt', { nama: b.nama || d.nama, host: b.host || d.host }, { id: d.id });
  if (dupOltEdit) {
    return res.send(formOlt(res, { ...d, ...b, id: d.id }, dupOltEdit.pesan, dupOltEdit.href));
  }
  db.prepare(`UPDATE olt SET nama=?, host=?, port=?, username=?, password=?, vendor=?, vendor_lain=?, tipe_olt=?,
      jumlah_pon=?, arah_jalur_fider=?, lokasi=?, catatan=? WHERE id=?`).run(
    b.nama || d.nama, b.host || d.host, util.toInt(b.port) || 23, b.username || d.username,
    b.password ? b.password : d.password, k.vendor, k.vendor_lain, k.tipe_olt, k.jumlah_pon, k.arah_jalur_fider,
    b.lokasi || '', b.catatan || '', d.id);
  auth.audit(req, 'ubah OLT', 'olt', d.id, `${b.nama || d.nama} · ${k.tipe_olt.toUpperCase()} · ${k.jumlah_pon} PON`);
  auth.go(res, `/admin/olt/${d.id}`, 'OLT diperbarui.');
});
r.post('/olt/:id/tes', auth.guard('jaringan'), async (req, res) => {
  const d = db.prepare('SELECT * FROM olt WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/olt', '', 'OLT tidak ditemukan.');
  const out = await olt.test(d);
  db.prepare('UPDATE olt SET status=?, checked_at=? WHERE id=?').run(out.ok ? 'online' : 'offline', nowISO(), d.id);
  auth.audit(req, 'tes OLT', 'olt', d.id, out.message);
  auth.go(res, `/admin/olt/${d.id}`, out.ok ? out.message : '', out.ok ? '' : out.message);
});
r.post('/olt/:id/hapus', auth.guard('jaringan'), (req, res) => {
  db.prepare('UPDATE layanan SET olt_id=NULL WHERE olt_id=?').run(req.params.id);
  db.prepare('DELETE FROM olt WHERE id=?').run(req.params.id);
  auth.go(res, '/admin/olt', 'OLT dihapus.');
});
r.get('/olt/:id', auth.guard('jaringan'), async (req, res) => {
  const d = db.prepare('SELECT * FROM olt WHERE id=?').get(req.params.id);
  if (!d) return auth.go(res, '/admin/olt', '', 'OLT tidak ditemukan.');
  let onu = null;
  if (req.query.live === '1') onu = await olt.onuList(d);
  const layanan = db.prepare('SELECT COUNT(*) AS c FROM layanan WHERE olt_id=?').get(d.id).c;
  const tertaut = db.prepare(`SELECT l.id, l.kode, l.olt_port, l.serial_number, l.mac_address, l.status, p.nama AS pelanggan
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.olt_id = ? ORDER BY l.olt_port`).all(d.id);
  const onuPort = new Map(((onu && onu.rows) || []).map(r => [r.label, r]));
  /* Kandidat pencocokan ONU: layanan yang SUDAH tertaut ke OLT ini **atau belum
     tertaut ke OLT mana pun** (olt_id kosong). Tanpa yang terakhir, ONU baru
     tidak akan pernah bisa dihubungkan dari halaman ini. */
  const kandidat = db.prepare(`SELECT l.id, l.kode, l.olt_id, l.olt_port, l.serial_number, l.mac_address,
      l.status, p.nama AS pelanggan
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id
    WHERE l.olt_id = ? OR l.olt_id IS NULL ORDER BY l.kode`).all(d.id);
  /* Cocokkan ONU → layanan memakai SN ONU atau MAC pelanggan (kolom
     `layanan.serial_number` / `layanan.mac_address`). Serial ONT dari stok aset
     juga dipertimbangkan lewat `layanan.serial_number`. */
  const normalMac = (v) => String(v == null ? '' : v).toUpperCase().replace(/[^0-9A-F]/g, '');
  const cocokOleh = (r) => {
    const sn = String((r && r.serial) || '').toUpperCase().trim();
    const mac = normalMac(r && r.mac);
    for (const t of kandidat) {
      if (sn && t.serial_number && String(t.serial_number).toUpperCase() === sn) return { ...t, sumber: 'serial' };
      if (mac && t.mac_address && normalMac(t.mac_address) === mac) return { ...t, sumber: 'mac' };
    }
    return null;
  };
  const cocokList = ((onu && onu.rows) || []).map(r => cocokOleh(r)).filter(Boolean);
  const portKosong = ((onu && onu.ports) || []).filter(p => !tertaut.some(t => String(t.olt_port).startsWith(p)));
  const body = `
  <div class="row between" style="margin-bottom:16px">
    <div><h2 style="font-size:19px">${ui.esc(d.nama)}</h2>
      <p class="muted small mono">${ui.esc(d.host)}:${d.port} · ${ui.esc(olt.namaVendor(d))} ·
        ${ui.esc(String(d.tipe_olt || 'gpon').toUpperCase())} · ${ui.num(d.jumlah_pon || 0)} PON
        ${d.arah_jalur_fider ? ` · ${ui.esc(d.arah_jalur_fider)}` : ''}</p></div>
    <div class="row">${ui.badge(d.status, d.status === 'online' ? 'green' : d.status === 'offline' ? 'red' : 'slate', true)}
      <form method="post" action="${res.locals.base}/admin/olt/${d.id}/tes" class="inline"><input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-teal btn-sm">${ui.icon('refresh', 15)} Tes koneksi</button></form>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/olt/${d.id}/edit">${ui.icon('edit', 15)} Edit</a></div>
  </div>
  <div class="grid-2">
    <section class="card"><header class="card-head"><div><h2>Informasi</h2></div></header><div class="card-body">
      <div class="kv"><span class="k">Username</span><span class="v mono">${ui.esc(d.username || '-')}</span></div>
      <div class="kv"><span class="k">Lokasi</span><span class="v">${ui.esc(d.lokasi || '-')}</span></div>
      <div class="kv"><span class="k">Layanan tertaut</span><span class="v">${ui.num(layanan)}</span></div>
      <div class="kv"><span class="k">Terakhir dicek</span><span class="v">${d.checked_at ? ui.waktu(d.checked_at) : '-'}</span></div>
      <div class="row" style="margin-top:12px"><a class="btn btn-sm btn-primary" href="?live=1">${ui.icon('signal', 15)} Baca daftar ONU</a></div>
    </div></section>
    <section class="card"><header class="card-head"><div><h2>Layanan pada OLT ini</h2><p>${tertaut.length} layanan · ${portKosong.length} port belum tertaut</p></div></header>
      <div class="card-body flush">
      ${ui.tabel([{ label: 'Port' }, { label: 'Layanan' }, { label: 'Pelanggan' }, { label: 'Serial' }, { label: 'Status ONU' }],
        tertaut.map(t => {
          const onuRow = onuPort.get(String(t.olt_port));
          const cocok = onuRow && onuRow.serial && t.serial_number && onuRow.serial.toUpperCase() === String(t.serial_number).toUpperCase();
          return { cells: [
            { html: `<span class="mono">${ui.esc(t.olt_port || '-')}</span>` },
            { html: `<a class="mono" href="${res.locals.base}/admin/layanan/${t.id}">${ui.esc(t.kode)}</a>` },
            { html: ui.esc(t.pelanggan) },
            { html: `<span class="mono small">${ui.esc(t.serial_number || '-')}</span>` },
            { html: !onuRow ? '<span class="muted small">belum dibaca</span>'
              : (t.serial_number ? (cocok ? ui.badge('cocok', 'green') : ui.badge('beda serial', 'amber')) : ui.badge('tanpa serial', 'slate')) }
          ] };
        }), { empty: 'Belum ada layanan bertaut ke OLT ini.' })}
      </div></section>
    <div style="grid-column:1/-1">${require('../lib/port').kartuPort(res, 'olt', d.id)}</div>
    <section class="card" style="grid-column:1/-1"><header class="card-head">
      <div><h2>${ui.icon('signal', 16)} Output ONU</h2>
        <p>${onu ? (onu.ok ? onu.rows.length + ' ONU · ' + onu.ports.length + ' port' : onu.message) : 'klik “Baca daftar ONU”'}
        ${onu && onu.ok ? ' · tombol <strong>Hubungkan &amp; ganti nama</strong> menamai ONU dengan No. layanan pelanggan yang cocok (SN/MAC).' : ''}</p></div>
      ${onu && onu.ok && cocokList.length ? `<form method="post" action="${res.locals.base}/admin/olt/${d.id}/onu-nama-semua" class="inline">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-teal btn-sm" data-confirm="Ganti nama ${cocokList.length} ONU menjadi No. layanan pelanggan masing-masing?">
          ${ui.icon('refresh', 15)} Ganti nama ${cocokList.length} ONU tertaut</button></form>` : ''}</header>
      <div class="card-body flush">${onu && onu.ok
        ? ui.tabel([{ label: 'Port' }, { label: 'Serial / MAC' }, { label: 'Nama di OLT' }, { label: 'Pelanggan cocok' }, { label: 'State' }, { label: '', cls: 'act-cell' }],
            (onu.rows || []).map(r => {
              /* Cocokkan ONU → layanan lewat SN (utama) atau MAC pelanggan. */
              const c = cocokOleh(r);
              return { cells: [
                { html: `<span class="mono">${ui.esc(r.label)}</span>${c && String(c.olt_port) === r.label ? '' : ''}` },
                { html: `<span class="mono small">${ui.esc(r.serial || '-')}</span>${r.mac ? `<span class="sub mono">${ui.esc(r.mac)}</span>` : ''}` },
                { html: r.nama ? `<span class="mono small">${ui.esc(r.nama)}</span>` : '<span class="muted small">—</span>' },
                { html: c
                  ? `<a class="mono" href="${res.locals.base}/admin/layanan/${c.id}">${ui.esc(c.kode)}</a><span class="sub">${ui.esc(c.pelanggan)}${c.sumber === 'mac' ? ' · cocok MAC' : ' · cocok serial'}</span>`
                  : '<span class="muted small">tidak ada layanan cocok</span>' },
                { html: r.state ? ui.badge(r.state, r.online ? 'green' : 'slate') : '-' },
                { html: c ? `<form method="post" action="${res.locals.base}/admin/olt/${d.id}/onu-nama" class="inline">
                    <input type="hidden" name="_csrf" value="${res.locals.csrf}">
                    <input type="hidden" name="label" value="${ui.esc(r.label)}">
                    <input type="hidden" name="serial" value="${ui.esc(r.serial || '')}">
                    <input type="hidden" name="mac" value="${ui.esc(r.mac || '')}">
                    <input type="hidden" name="layanan_id" value="${c.id}">
                    <button class="btn btn-xs btn-teal" data-confirm="Hubungkan ONU ${ui.esc(r.label)} ke ${ui.esc(c.kode)} lalu ganti namanya menjadi ${ui.esc(c.kode)}?">
                      ${ui.icon('link', 13)} Hubungkan &amp; ganti nama</button>
                  </form>` : '<span class="muted small">—</span>', cls: 'act-cell' }
              ] };
            }), { empty: 'Tidak ada ONU terdeteksi.' })
        : `<p class="muted small" style="padding:14px">${onu ? ui.esc(onu.message) : 'Data dibaca langsung dari perangkat melalui perintah vendor.'}</p>`}
      </div>
    </section>
  </div>`;
  res.send(ui.layoutAdmin(res, { title: 'Detail OLT', subtitle: d.host, body }));
});

/* ------------------------------------------ Output ONU: hubungkan & nama */

/**
 * **Hubungkan ONU → layanan lalu ganti nama ONU menjadi No. layanan.**
 *
 * Permintaan pemilik aplikasi: nama ONU di OLT diubah menjadi nomor layanan
 * (mis. `ckn00001`) sesuai ONU/MAC pelanggan yang terhubung.
 *
 * Langkah:
 *   1. validasi layanan milik OLT ini (atau tanpa OLT → ditautkan);
 *   2. tulis `layanan.olt_id` + `layanan.olt_port` (label ONU) dan isi
 *      `serial_number` bila masih kosong → “hubungkan”;
 *   3. kirim perintah ganti nama ke OLT (`olt.onuSetName`) dan laporkan hasil
 *      nyatanya (gagal perangkat = pesan asli, bukan “berhasil” palsu).
 */
r.post('/olt/:id(\\d+)/onu-nama', auth.guard('jaringan'), async (req, res) => {
  const d = db.prepare('SELECT * FROM olt WHERE id = ?').get(Number(req.params.id) || 0);
  if (!d) return auth.go(res, '/admin/olt', '', 'OLT tidak ditemukan.');
  const b = req.body || {};
  const label = String(b.label || '').trim();
  const layananId = util.toInt(b.layanan_id);
  const l = layananId ? db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId) : null;
  if (!l) return auth.go(res, `/admin/olt/${d.id}?live=1`, '', 'Layanan tidak ditemukan.');
  if (!label) return auth.go(res, `/admin/olt/${d.id}?live=1`, '', 'Port/label ONU tidak dikirim oleh perangkat.');
  if (l.olt_id && Number(l.olt_id) !== Number(d.id)) {
    return auth.go(res, `/admin/olt/${d.id}?live=1`, '',
      `Layanan ${l.kode} sudah tertaut ke OLT lain. Lepas dulu dari OLT tersebut.`);
  }

  /* 1) Hubungkan: tulis OLT + port ONU (+ serial bila masih kosong). */
  const serial = String(b.serial || '').trim();
  db.prepare('UPDATE layanan SET olt_id = ?, olt_port = ?, serial_number = CASE WHEN TRIM(COALESCE(serial_number,\'\')) = \'\' THEN ? ELSE serial_number END WHERE id = ?')
    .run(d.id, label, serial, l.id);
  /* Ikut catat serial ke stok aset bila belum terpasang (best-effort). */
  if (serial) {
    try {
      const row = db.prepare('SELECT * FROM layanan WHERE id = ?').get(l.id);
      const out = require('../lib/ont-stok').pasangSerial(row, serial, req.user ? req.user.nama : 'admin');
      if (out.ok) {
        if (out.item) db.prepare('UPDATE layanan SET item_ont_id = ? WHERE id = ?').run(out.item.id, l.id);
      }
    } catch (e) { /* stok opsional */ }
  }

  /* 2) Ganti nama ONU menjadi No. layanan. */
  let hasil;
  try {
    hasil = await olt.onuSetName(d, { label, name: l.kode });
  } catch (err) {
    hasil = { ok: false, message: 'Gagal menghubungi OLT: ' + err.message };
  }
  auth.audit(req, 'hubungkan ONU & ganti nama', 'olt', d.id,
    `${label} → ${l.kode} (${hasil.ok ? 'berhasil' : 'gagal: ' + String(hasil.message).slice(0, 120)})`);
  util.logIntegrasi('olt', `ONU ${label} → ${l.kode}`, hasil.ok ? 'ok' : 'gagal',
    String(hasil.message || '').slice(0, 200), d.host, 0);
  const pesanOk = `ONU ${label} dihubungkan ke layanan ${l.kode}. ${hasil.message}`;
  if (hasil.ok) return auth.go(res, `/admin/olt/${d.id}?live=1`, pesanOk);
  return auth.go(res, `/admin/olt/${d.id}?live=1`,
    `ONU ${label} sudah dihubungkan ke layanan ${l.kode}, tetapi ganti nama gagal: ${hasil.message}`);
});

/**
 * **Ganti nama semua ONU yang sudah tertaut** pada OLT ini (batch).
 * Hanya menyentuh ONU yang punya layanan (cocok serial/MAC) — tidak menebak.
 */
r.post('/olt/:id(\\d+)/onu-nama-semua', auth.guard('jaringan'), async (req, res) => {
  const d = db.prepare('SELECT * FROM olt WHERE id = ?').get(Number(req.params.id) || 0);
  if (!d) return auth.go(res, '/admin/olt', '', 'OLT tidak ditemukan.');
  const onu = await olt.onuList(d);
  if (!onu || !onu.ok) {
    return auth.go(res, `/admin/olt/${d.id}?live=1`, '', 'Gagal membaca daftar ONU: ' + ((onu && onu.message) || 'tidak diketahui'));
  }
  const tertaut = db.prepare(`SELECT l.id, l.kode, l.olt_port, l.serial_number, l.mac_address
    FROM layanan l WHERE l.olt_id = ?`).all(d.id);
  const normalMac = (v) => String(v == null ? '' : v).toUpperCase().replace(/[^0-9A-F]/g, '');
  let ok = 0; const gagal = [];
  for (const r of (onu.rows || [])) {
    const sn = String(r.serial || '').toUpperCase().trim();
    const mac = normalMac(r.mac);
    const l = tertaut.find(t => (sn && t.serial_number && String(t.serial_number).toUpperCase() === sn)
      || (mac && t.mac_address && normalMac(t.mac_address) === mac));
    if (!l) continue;
    if (String(l.olt_port || '') !== String(r.label)) {
      db.prepare('UPDATE layanan SET olt_port = ? WHERE id = ?').run(r.label, l.id);
    }
    const hasil = await olt.onuSetName(d, { label: r.label, name: l.kode });
    if (hasil.ok) ok++; else gagal.push(`${r.label} (${l.kode}): ${hasil.message}`);
  }
  auth.audit(req, 'ganti nama ONU massal', 'olt', d.id, `${ok} berhasil, ${gagal.length} gagal`);
  const pesan = `${ok} ONU diganti namanya menjadi No. layanan.`
    + (gagal.length ? ` ${gagal.length} gagal — ${gagal.slice(0, 3).join('; ')}` : '');
  return auth.go(res, `/admin/olt/${d.id}?live=1`, gagal.length ? '' : pesan, gagal.length ? pesan : '');
});

module.exports = r;

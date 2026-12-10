'use strict';

/**
 * Gateway WhatsApp multi-akun (StarSender / WeaGate / generik).
 *
 * Setiap akun punya: nama, nomor, vendor, tujuan (routing), status, token,
 * dan Domain API sendiri. Semua panggilan HTTP nyata — tidak ada status
 * "terkirim" palsu.
 *
 * Kontrak WeaGate yang dipakai (diuji langsung ke mywifi.weagate.com):
 *   POST {domain}/api/send-message  body {token, to, type:'text', message, device_uid?, instan:1}
 *        422 "The <field> field is required." · 403 {"status":"error","message":"Invalid device token"}
 *   POST {domain}/api/device-status body {token} → 403 "Invalid device token" bila token salah
 *   Widget live chat: <script src="{domain}/js/livechat.js" data-device-token="…"></script>
 *
 * Kontrak WaGateway (gateway WhatsApp milik sendiri, lihat folder wagateway/):
 *   POST {domain}/api/send-message  header X-Device-Token: <token>  body {token, to, type:'text', message}
 *        401 token salah/kosong · 409 device belum terhubung · 200 {ok:true, success:true, data:{wa_id}}
 *   POST {domain}/api/device-status body {token} → tes koneksi (status perangkat)
 *   Endpoint kompatibel lain yang juga dilayani WaGateway: /api/send (StarSender),
 *   /api/status, /api/devices, /send (generik).
 *
 * Kontrak StarSender yang dipakai (diuji ke api.starsender.online):
 *   POST {domain}/api/send    header Authorization: <token>
 *        body {messageType:'text', to:'628…', body:'…'}
 *        401 "Invalid API Key" bila token salah, 406 bila field kurang
 *   POST {domain}/api/status  header Authorization: <token>
 *        401 "Invalid token" bila token salah → dipakai untuk Test Koneksi
 */

const { tracked, errorMessage, request } = require('../lib/http');
const { db, getSetting, nowISO } = require('../db');

const VENDOR = {
  wagateway: 'WaGateway (self-hosted)',
  starsender: 'StarSender (Unofficial / T)',
  weagate: 'WeaGate',
  generik: 'Generik / custom'
};

const TUJUAN = {
  semua: 'Semua (default)',
  tagihan: 'Tagihan',
  pembayaran: 'Pembayaran',
  gangguan: 'Gangguan',
  'pasang-baru': 'Pasang Baru',
  pengumuman: 'Pengumuman / broadcast',
  routing: 'Routing manual'
};

/**
 * Jenis notifikasi yang bisa diarahkan ke akun WhatsApp tertentu
 * (halaman Integrasi → WhatsApp → Routing). `key` = kunci kejadian yang
 * dikirim `src/lib/notif.js`; `tujuan` = tujuan akun yang dipakai bila
 * baris ini dibiarkan "Otomatis" (perilaku routing lama).
 */
const ROUTING_NOTIF = [
  { key: 'tagihan_baru', label: 'Notifikasi Tagihan', tujuan: 'tagihan' },
  { key: 'pembayaran_gateway', label: 'Konfirmasi Pembayaran Gateway', tujuan: 'pembayaran' },
  { key: 'pembayaran_diterima', label: 'Konfirmasi Pembayaran', tujuan: 'pembayaran' },
  { key: 'pembayaran_sebagian', label: 'Konfirmasi Pembayaran Sebagian', tujuan: 'pembayaran' },
  { key: 'pengingat', label: 'Pengingat Jatuh Tempo (H-n)', tujuan: 'tagihan' },
  { key: 'jatuh_tempo', label: 'Info Jatuh Tempo', tujuan: 'tagihan' },
  { key: 'pelanggan_baru', label: 'Pelanggan Baru', tujuan: 'pengumuman' },
  { key: 'layanan_baru', label: 'Layanan Baru Aktif', tujuan: 'pengumuman' },
  { key: 'pelanggan_baru_grup', label: 'Pelanggan Baru (Grup Pasang Baru)', tujuan: 'pasang-baru' },
  { key: 'isolir', label: 'Notif Isolir', tujuan: 'tagihan' },
  { key: 'tiket_teknisi', label: 'Tiket Baru (Admin)', tujuan: 'gangguan' },
  { key: 'tiket_pelanggan', label: 'Tiket Baru (Pelanggan)', tujuan: 'gangguan' },
  { key: 'tiket_pemasangan', label: 'Tiket Pasang Baru', tujuan: 'pasang-baru' },
  { key: 'tiket_gangguan_grup', label: 'Tiket Gangguan Baru (Grup)', tujuan: 'gangguan' },
  { key: 'tiket_pasang_grup', label: 'Tiket Pasang Baru (Grup)', tujuan: 'pasang-baru' },
  { key: 'tiket_update', label: 'Update Tiket', tujuan: 'gangguan' },
  { key: 'tiket_update_pelanggan', label: 'Update Tiket (Pelanggan)', tujuan: 'gangguan' },
  { key: 'tiket_grup', label: 'Update Tiket (Grup Teknisi)', tujuan: 'gangguan' },
  { key: 'tiket_selesai', label: 'Tiket Selesai', tujuan: 'gangguan' },
  { key: 'tiket_selesai_grup', label: 'Tiket Selesai (Grup Gangguan)', tujuan: 'gangguan' },
  { key: 'tiket_pemasangan_selesai', label: 'Tiket Pasang Selesai (Grup)', tujuan: 'pasang-baru' },
  { key: 'ulang_tahun', label: 'Selamat Ulang Tahun', tujuan: 'pengumuman' }
];

function normalizePhone(phone) {
  let p = String(phone || '').replace(/[^\d+]/g, '');
  const cc = getSetting('wa.negara', '62') || '62';
  if (p.startsWith('+')) p = p.slice(1);
  if (p.startsWith('0')) p = cc + p.slice(1);
  else if (p && !p.startsWith(cc)) p = cc + p;
  return p;
}

/**
 * Kenali tujuan khusus WhatsApp: ID grup (`...@g.us`), broadcast, atau channel.
 * Untuk ID seperti ini nomor TIDAK boleh dinormalisasi (prefix 62 akan merusaknya).
 */
function isIdGrup(target) {
  return /@(g\.us|broadcast|newsletter)$/i.test(String(target || '').trim());
}

function normalizeTarget(target) {
  const t = String(target || '').trim();
  if (!t) return '';
  if (isIdGrup(t)) return t;
  return normalizePhone(t);
}

function rapikanDomain(domain) {
  const d = String(domain || '').trim().replace(/\/+$/, '');
  if (!d) return 'https://api.starsender.online';
  if (!/^https?:\/\//i.test(d)) return 'https://' + d;
  return d;
}

function akunSemua() {
  return db.prepare('SELECT * FROM wa_akun ORDER BY status DESC, id').all();
}

function akunAktif() {
  return db.prepare('SELECT * FROM wa_akun WHERE status = 1 ORDER BY id').all();
}

function getAkun(id) {
  return db.prepare('SELECT * FROM wa_akun WHERE id = ?').get(Number(id) || 0);
}

/**
 * Pilih akun untuk sebuah pesan (routing).
 *
 * Urutan prioritas — sama seperti halaman Integrasi → WhatsApp → Routing:
 *   1. Akun area/coverage   (`wa.routing.area.<area_id>`)  bila pesan terkait pelanggan di area itu
 *   2. Akun jenis notifikasi (`wa.routing.notif.<kejadian>`)
 *   3. Akun dengan tujuan yang sama → akun tujuan "Semua" → akun aktif pertama
 *
 * Mode `wa.routing_mode = 'pertama'` adalah sakelar paksa: semua pesan memakai
 * akun aktif pertama (dipakai saat admin ingin satu akun saja).
 *
 * @returns {{akun:object|null, sumber:string, keterangan:string}}
 */
function routingUntuk(tujuan, opts = {}) {
  const aktif = akunAktif();
  if (!aktif.length) return { akun: null, sumber: 'tidak-ada', keterangan: 'Belum ada akun WhatsApp aktif.' };
  if (String(getSetting('wa.routing_mode', 'tujuan')) === 'pertama') {
    return { akun: aktif[0], sumber: 'paksa', keterangan: 'Mode paksa: selalu akun aktif pertama.' };
  }
  const akunId = (key) => parseInt(getSetting(key, ''), 10) || 0;
  const cari = (id) => (id ? aktif.find(a => Number(a.id) === Number(id)) : null);

  // 1. Akun area (coverage)
  const areaId = Number(opts.areaId) || 0;
  if (areaId) {
    const a = cari(akunId(`wa.routing.area.${areaId}`));
    if (a) return { akun: a, sumber: 'area', keterangan: `Akun area (coverage) → ${a.nama}.` };
  }
  // 2. Akun per jenis notifikasi
  const kejadian = String(opts.kejadian || '').trim();
  if (kejadian) {
    const a = cari(akunId(`wa.routing.notif.${kejadian}`));
    if (a) return { akun: a, sumber: 'notif', keterangan: `Akun jenis notifikasi ${kejadian} → ${a.nama}.` };
  }
  // 3. Routing tujuan akun (perilaku lama)
  const t = String(tujuan || '').toLowerCase();
  if (t) {
    const cocok = aktif.find(a => String(a.tujuan).toLowerCase() === t);
    if (cocok) return { akun: cocok, sumber: 'tujuan', keterangan: `Akun dengan tujuan ${t} → ${cocok.nama}.` };
  }
  const semuaTujuan = aktif.find(a => a.tujuan === 'semua');
  if (semuaTujuan) return { akun: semuaTujuan, sumber: 'semua', keterangan: `Akun tujuan “Semua” → ${semuaTujuan.nama}.` };
  return { akun: aktif[0], sumber: 'pertama', keterangan: `Akun aktif pertama → ${aktif[0].nama}.` };
}

/** Akun terpilih untuk sebuah tujuan/kejadian/area (null bila tidak ada akun aktif). */
function pilihAkun(tujuan, opts = {}) {
  return routingUntuk(tujuan, opts).akun;
}

/** Area pelanggan (dipakai routing akun area); null bila tidak ada area. */
function areaPelanggan(pelangganId, layananId) {
  if (layananId) {
    const l = db.prepare('SELECT area_id FROM layanan WHERE id = ?').get(Number(layananId) || 0);
    if (l && l.area_id != null) return Number(l.area_id);
  }
  if (pelangganId) {
    const p = db.prepare('SELECT area_id FROM pelanggan WHERE id = ?').get(Number(pelangganId) || 0);
    if (p && p.area_id != null) return Number(p.area_id);
  }
  return null;
}

/** Konfigurasi legacy (settings) — dipakai bila tabel akun masih kosong. */
function configLegacy() {
  return {
    provider: (getSetting('wa.provider', 'starsender') || 'starsender').toLowerCase(),
    apiKey: getSetting('wa.api_key'),
    baseUrl: rapikanDomain(getSetting('wa.base_url', 'https://api.starsender.online')),
    sender: getSetting('wa.sender'),
    weagateUrl: (getSetting('wa.weagate_url') || '').replace(/\/$/, ''),
    weagateToken: getSetting('wa.weagate_token')
  };
}

function isConfigured() {
  const aktif = akunAktif().filter(a => String(a.token || '').trim());
  if (aktif.length) return true;
  const c = configLegacy();
  if (c.provider === 'wagateway' || c.provider === 'starsender' || c.provider === 'generik') return !!(c.apiKey && c.baseUrl);
  if (c.provider === 'weagate') return !!(c.weagateUrl && c.weagateToken);
  return false;
}

function ringkas() {
  const semua = akunSemua();
  const aktif = semua.filter(a => Number(a.status) === 1);
  const online = semua.filter(a => a.koneksi_status === 'online').length;
  return {
    total: semua.length, aktif: aktif.length, online,
    belum: semua.filter(a => a.koneksi_status === 'belum').length,
    offline: semua.filter(a => a.koneksi_status === 'offline').length,
    kuota: semua.reduce((s, a) => s + Number(a.kuota_terkirim || 0), 0)
  };
}

/* --------------------------------------------------------------- kirim */

function payloadVendor(akun, target, pesan) {
  if (akun.vendor === 'wagateway') {
    // Kontrak native WaGateway: token di body DAN header X-Device-Token.
    return {
      url: `${rapikanDomain(akun.domain_api)}/api/send-message`,
      headers: { 'Content-Type': 'application/json', 'X-Device-Token': akun.token },
      body: { token: akun.token, to: target, type: 'text', message: pesan }
    };
  }
  if (akun.vendor === 'weagate') {
    // Kontrak WeaGate: token WAJIB di body (bearer saja ditolak 422 "The token field is required"),
    // field tujuan bernama `to` (bukan phone), `type` wajib diisi.
    return {
      url: `${rapikanDomain(akun.domain_api)}/api/send-message`,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${akun.token}` },
      body: {
        token: akun.token,
        to: target,
        type: 'text',
        message: pesan,
        ...(akun.device_token ? { device_uid: akun.device_token } : {}),
        instan: 1
      }
    };
  }
  if (akun.vendor === 'generik') {
    return {
      url: `${rapikanDomain(akun.domain_api)}/send`,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${akun.token}`, 'X-Api-Key': akun.token },
      body: { sender: akun.sender || akun.nomor || '', phone: target, number: target, message: pesan, body: pesan }
    };
  }
  // StarSender V3 (resmi): POST /api/send, header Authorization berisi Device API key.
  // Body: messageType (text|media), to, body, serta file/delay/schedule bila media.
  return {
    url: `${rapikanDomain(akun.domain_api)}/api/send`,
    headers: { 'Content-Type': 'application/json', Authorization: akun.token },
    body: {
      messageType: 'text',
      to: target,
      body: pesan
    }
  };
}

/** Kirim pesan memakai satu akun tertentu. */
async function kirimViaAkun(akun, to, pesan) {
  const target = normalizeTarget(to);
  if (!akun) return { ok: false, message: 'Akun WhatsApp tidak ditemukan.' };
  if (!String(akun.token || '').trim()) return { ok: false, message: `Akun ${akun.nama} belum punya token API.` };
  if (!target) return { ok: false, message: 'Nomor tujuan kosong.' };

  const p = payloadVendor(akun, target, pesan);
  const res = await tracked('whatsapp', `kirim ${target} via ${akun.nama}`, p.url, {
    method: 'POST', headers: p.headers, body: JSON.stringify(p.body), ref: target
  });
  const data = res.data || {};
  const ditolak = data && (data.success === false || data.status === false);
  const ok = res.ok && !ditolak;
  if (ok) {
    db.prepare('UPDATE wa_akun SET kuota_terkirim = kuota_terkirim + 1, koneksi_status = ?, koneksi_at = ? WHERE id = ?')
      .run('online', nowISO(), akun.id);
  }
  return {
    ok,
    akun: { id: akun.id, nama: akun.nama, vendor: akun.vendor },
    message: ok
      ? `${data.message || 'Pesan terkirim.'} (via ${akun.nama})`
      : `${data.message || errorMessage(res, 'Gagal kirim WhatsApp')} (via ${akun.nama})`,
    raw: res.data
  };
}

/**
 * Kirim pesan dengan routing (area → jenis notifikasi → tujuan akun).
 * @param {string} to nomor tujuan
 * @param {string} pesan isi pesan
 * @param {{tujuan?:string, kejadian?:string, areaId?:number|null, akun_id?:number}} opts
 *        tujuan = tagihan|pembayaran|gangguan|pasang-baru|pengumuman
 *        kejadian = kunci notifikasi (mis. tagihan_baru) untuk routing per jenis
 *        areaId = area pelanggan untuk routing akun area (coverage)
 */
async function send(to, pesan, opts = {}) {
  let akun = opts.akun_id
    ? getAkun(opts.akun_id)
    : pilihAkun(opts.tujuan, { kejadian: opts.kejadian, areaId: opts.areaId });
  if (akun) return kirimViaAkun(akun, to, pesan);

  // Fallback konfigurasi lama (settings) supaya instalasi lama tetap jalan.
  const c = configLegacy();
  const target = normalizeTarget(to);
  if (!target) return { ok: false, message: 'Nomor tujuan kosong.' };
  if (!isConfigured()) {
    return { ok: false, message: 'Belum ada akun WhatsApp aktif. Tambahkan akun (nama, nomor, token) di Integrasi → WhatsApp.' };
  }
  if (c.provider === 'weagate') {
    const res = await tracked('whatsapp', `kirim ${target}`, `${c.weagateUrl}/api/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.weagateToken}` },
      body: JSON.stringify({ sender: c.sender, number: target, phone: target, message: pesan, text: pesan }),
      ref: target
    });
    return { ok: res.ok, message: res.ok ? 'Pesan dikirim ke WeaGate.' : errorMessage(res), raw: res.data };
  }
  const res = await tracked('whatsapp', `kirim ${target}`, `${c.baseUrl}/api/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: c.apiKey },
    body: JSON.stringify({ messageType: 'text', to: target, body: pesan }),
    ref: target
  });
  const data = res.data || {};
  const ok = res.ok && !(data.status === false || data.success === false);
  return { ok, message: ok ? (data.message || 'Pesan terkirim.') : errorMessage(res, 'Gagal kirim WhatsApp'), raw: res.data };
}

/* --------------------------------------------------------- test akun */

/**
 * Test Koneksi StarSender V3 memakai API key akun/device.
 * Urutan resmi: Account API key diuji lewat GET /api/devices (dokumentasi
 * "Device API → List Device"), lalu Device API key diuji lewat POST /api/status.
 */
async function testStarSender(akun, domain, mulai) {
  const devices = await request(`${domain}/api/devices`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: akun.token },
    timeout: 12000
  });
  const dData = devices.data || {};
  if (devices.ok) {
    const list = Array.isArray(dData.data) ? dData.data : (Array.isArray(dData.devices) ? dData.devices : []);
    const aktif = list.filter(d => /connect|aktif|active/i.test(String(d.status || d.state || ''))).length;
    const nama = list.slice(0, 3).map(d => d.name || d.device || d.phone || d.id).filter(Boolean).join(', ');
    return {
      ok: true, status: 'online', jenisKey: 'account',
      message: `Terhubung ke StarSender ${domain} dalam ${Date.now() - mulai} ms · API key akun valid`
        + ` · ${list.length} device${nama ? ` (${nama})` : ''}${aktif ? `, ${aktif} terhubung` : ''}.`,
      raw: dData
    };
  }
  const pesanDevices = String(dData.message || devices.error || '');

  // Uji Device API key tanpa mengirim pesan: POST /api/check-number (dokumentasi Message API).
  const nomor = normalizePhone(akun.nomor || '08123456789');
  const cek = await request(`${domain}/api/check-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: akun.token },
    body: JSON.stringify({ number: nomor }),
    timeout: 12000
  });
  const cekData = cek.data || {};
  if (cek.ok) {
    const info = cekData.data;
    const nilai = info && typeof info === 'object'
      ? (info.exists ?? info.registered ?? info.is_registered ?? info.on_whatsapp ?? info.status)
      : info;
    let hasilNomor = 'API key diterima vendor';
    if (nilai === true) hasilNomor = 'nomor terdaftar di WhatsApp';
    else if (nilai === false) hasilNomor = 'nomor belum terdaftar di WhatsApp';
    else if (typeof nilai === 'string' && nilai.trim()) hasilNomor = nilai.trim().slice(0, 60);
    return {
      ok: true, status: 'online', jenisKey: 'device',
      message: `Terhubung ke StarSender ${domain} dalam ${Date.now() - mulai} ms · Device API key valid`
        + ` · cek nomor ${nomor}: ${hasilNomor}.`,
      raw: cekData
    };
  }
  const pesanCek = String(cekData.message || '');

  // Fallback lama: POST /api/status (beberapa akun masih mendukungnya)
  const status = await request(`${domain}/api/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: akun.token },
    body: JSON.stringify({}),
    timeout: 12000
  });
  const sData = status.data || {};
  const pesanStatus = String(sData.message || '');

  if (status.ok) {
    const d = sData.data || {};
    const namaDevice = d.name || d.device || d.status || '';
    return {
      ok: true, status: 'online', jenisKey: 'device',
      message: `Terhubung ke StarSender ${domain} dalam ${Date.now() - mulai} ms · Device API key valid`
        + (namaDevice ? ` · device ${String(namaDevice).slice(0, 40)}` : '') + '.',
      raw: sData
    };
  }

  const ditolak = /invalid (api key|token)/i.test(`${pesanDevices} ${pesanCek} ${pesanStatus}`)
    || [status.status, devices.status, cek.status].includes(401);
  const pesanUtama = pesanDevices || pesanCek || pesanStatus || 'Invalid API Key';
  return {
    ok: false,
    status: 'offline',
    message: ditolak
      ? `API key ditolak StarSender (“${pesanUtama}”). Ambil API key di dashboard StarSender`
        + ' (menu Profile untuk Account API key, atau menu Device untuk Device API key).'
      : `Gagal menghubungi ${domain}: ${pesanDevices || pesanStatus || 'tidak ada respons'}`
  };
}

/**
 * Test Koneksi: cek domain bisa diakses dari server + token valid.
 * StarSender: POST /api/status dengan header Authorization.
 * WeaGate   : GET domain (cek reachability) lalu laporan jujur bila endpoint status tidak tersedia.
 */
async function testAkun(akun) {
  if (!akun) return { ok: false, message: 'Akun tidak ditemukan.', status: 'offline' };
  if (!String(akun.token || '').trim()) {
    return { ok: false, message: `Akun ${akun.nama} belum punya token API.`, status: 'offline' };
  }
  const domain = rapikanDomain(akun.domain_api);
  const mulai = Date.now();
  let hasil;

  if (akun.vendor === 'wagateway') {
    // WaGateway: POST /api/device-status (token di body + header X-Device-Token).
    const res = await tracked('whatsapp', `test koneksi ${akun.nama}`, `${domain}/api/device-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Token': akun.token },
      body: JSON.stringify({ token: akun.token }),
      ref: akun.nama
    });
    const data = res.data || {};
    const d = (data && data.data) || {};
    const statusDevice = d.status || '';
    if (res.status === 0) {
      hasil = { ok: false, status: 'offline', message: `Domain ${domain} tidak dapat diakses: ${res.error || 'tidak ada respons'}` };
    } else if (res.status === 401) {
      hasil = { ok: false, status: 'offline', message: `Token ditolak WaGateway (“${data.message || 'invalid_token'}”). Salin ulang token device di panel WaGateway → Devices.` };
    } else if (!res.ok) {
      hasil = { ok: false, status: 'offline', message: `Gagal menghubungi ${domain}: ${errorMessage(res, 'kesalahan tidak diketahui')}` };
    } else {
      const nama = (d.device && d.device.nama) || '';
      hasil = {
        ok: true, status: 'online',
        message: `Terhubung ke WaGateway ${domain} dalam ${res.ms} ms`
          + (nama ? ` · device ${nama}` : '')
          + ` · status ${statusDevice || 'tidak diketahui'}`
          + (d.connected ? ' (siap mengirim)' : ' — pindai QR di panel WaGateway agar Connected.'),
        raw: data
      };
    }
  } else if (akun.vendor === 'weagate') {
    // /api/device-status adalah endpoint resmi WeaGate untuk memeriksa token perangkat.
    const res = await tracked('whatsapp', `test koneksi ${akun.nama}`, `${domain}/api/device-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${akun.token}` },
      body: JSON.stringify({ token: akun.token }),
      ref: akun.nama
    });
    const data = res.data || {};
    const pesanServer = String(data.message || '');
    if (res.status === 0) {
      hasil = { ok: false, status: 'offline', message: `Domain ${domain} tidak dapat diakses: ${res.error || 'tidak ada respons'}` };
    } else if (res.status === 403 || /invalid device token/i.test(pesanServer)) {
      hasil = {
        ok: false, status: 'offline',
        message: `Token ditolak WeaGate (“${pesanServer || 'Invalid device token'}”). `
          + (akun.id ? `Periksa Token akun ${akun.nama}.` : 'Periksa token yang Anda masukkan.')
      };
    } else if (!res.ok) {
      hasil = { ok: false, status: 'offline', message: `Gagal menghubungi ${domain}: ${errorMessage(res, 'kesalahan tidak diketahui')}` };
    } else {
      const d = data.data || data.device || {};
      const namaDevice = d.name || d.device_name || d.status || '';
      hasil = {
        ok: true, status: 'online',
        message: `Terhubung ke WeaGate ${domain} dalam ${res.ms} ms${namaDevice ? ` · device ${String(namaDevice).slice(0, 40)}` : ''}.`,
        raw: data
      };
    }
  } else if (akun.vendor === 'generik') {
    const res = await tracked('whatsapp', `test koneksi ${akun.nama}`, `${domain}/api/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: akun.token },
      body: JSON.stringify({}),
      ref: akun.nama
    });
    const data = res.data || {};
    hasil = res.ok
      ? { ok: true, status: 'online', message: `Terhubung ke ${domain} dalam ${res.ms} ms.`, raw: data }
      : { ok: false, status: 'offline', message: `Gagal menghubungi ${domain}: ${data.message || errorMessage(res)}` };
  } else {
    // StarSender V3 — dua tipe API key yang sah:
    //   1) Account API key → GET /api/devices (daftar device)
    //   2) Device API key  → POST /api/status
    hasil = await testStarSender(akun, domain, mulai);
  }

  if (akun.id) {
    db.prepare('UPDATE wa_akun SET koneksi_status = ?, koneksi_at = ?, koneksi_pesan = ? WHERE id = ?')
      .run(hasil.status, nowISO(), String(hasil.message).slice(0, 300), akun.id);
  }
  if (hasil.status === 'online') {
    db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run('wa.routing_terakhir', `${akun.nama || 'tes'}|${nowISO()}`);
  }
  return hasil;
}

/** Akun WeaGate dengan widget live chat aktif (untuk disisipkan di portal publik). */
function widgetAktif() {
  const akun = db.prepare(`SELECT * FROM wa_akun
    WHERE vendor = 'weagate' AND status = 1 AND widget_status = 1 AND device_token <> ''
    ORDER BY id LIMIT 1`).get();
  if (!akun) return null;
  const domain = rapikanDomain(akun.domain_api || 'https://mywifi.weagate.com');
  const script = String(akun.widget_script_url || '').trim() || `${domain}/js/livechat.js`;
  return {
    akun: akun.nama,
    script: /^https?:\/\//i.test(script) ? script : `${domain}/${script.replace(/^\/+/, '')}`,
    deviceToken: akun.device_token,
    kanal: akun.widget_kanal || 'web-app',
    lokasi: akun.widget_lokasi || 'depan-log'
  };
}

module.exports = {
  VENDOR, TUJUAN, ROUTING_NOTIF,
  normalizePhone, normalizeTarget, isIdGrup, rapikanDomain,
  akunSemua, akunAktif, getAkun, pilihAkun, routingUntuk, areaPelanggan,
  config: configLegacy, isConfigured, ringkas,
  send, kirimViaAkun, testAkun, testStarSender, widgetAktif
};

'use strict';

/**
 * Helper tampilan BillingNet: format angka/tanggal, badge, ikon,
 * kerangka layout admin + portal publik.
 */

const BULAN_SINGKAT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

/** Jam aplikasi (zona `situs.timezone`) — lihat src/lib/waktu.js. */
function waktuLib() {
  try { return require('./lib/waktu'); } catch (e) { return null; }
}

/** Baca setting dengan aman (dipakai layout publik untuk label & desain). */
function setting(key, fallback) {
  try { return require('./db').getSetting(key, fallback); } catch (e) { return fallback; }
}

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function rp(n) {
  const v = Math.round(Number(n) || 0);
  return 'Rp ' + v.toLocaleString('id-ID');
}

function num(n, dec = 0) {
  return (Number(n) || 0).toLocaleString('id-ID', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function parseDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const s = String(value);
  const d = new Date(s.length === 10 ? s + 'T00:00:00' : s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function tgl(value) {
  const d = parseDate(value);
  if (!d) return '-';
  return `${d.getDate()} ${BULAN_SINGKAT[d.getMonth()]} ${d.getFullYear()}`;
}

function tglPanjang(value) {
  const d = parseDate(value);
  if (!d) return '-';
  return `${d.getDate()} ${BULAN[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * Tanggal + jam pada **zona aplikasi** (`situs.timezone`, default Asia/Jakarta).
 *
 * Nilai waktu disimpan UTC; menampilkannya dengan getter lokal server (UTC)
 * membuat jam “terakhir dieksekusi” pada halaman jadwal meleset 7 jam sehingga
 * jadwal terlihat tidak akurat. Nilai tanggal-only ('YYYY-MM-DD') tetap
 * ditampilkan apa adanya (tanpa konversi).
 */
function waktu(value) {
  const mentah = String(value == null ? '' : value);
  const w = waktuLib();
  if (w && mentah.length > 10) {
    const b = w.bagian(value);
    if (b && b.ymd) return `${tgl(b.ymd)} ${b.jamTeks}`;
  }
  const d = parseDate(value);
  if (!d) return '-';
  return `${tgl(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function jam(value) {
  const mentah = String(value == null ? '' : value);
  const w = waktuLib();
  if (w && mentah.length > 10) {
    const b = w.bagian(value);
    if (b && b.jamTeks) return b.jamTeks;
  }
  const d = parseDate(value);
  if (!d) return '-';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function periodeLabel(periode) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  if (!m) return periode || '-';
  return `${BULAN[parseInt(m[2], 10) - 1]} ${m[1]}`;
}

function periodeSekarang() {
  const w = waktuLib();
  if (w) return w.periodeSekarang();
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function tanggalISO(d = new Date()) {
  const x = typeof d === 'string' ? parseDate(d) : d;
  if (!x) return '';
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

function selisihHari(a, b) {
  const d1 = parseDate(a), d2 = parseDate(b);
  if (!d1 || !d2) return 0;
  return Math.round((d2 - d1) / 86400000);
}

function today() {
  const w = waktuLib();
  if (w) return w.hariIni();
  return tanggalISO(new Date());
}

/**
 * Tanggal jatuh tempo default untuk layanan/pelanggan BARU.
 * Mengikuti tanggal hari ini secara real time (mis. hari ini 18 → jatuh tempo 18),
 * sehingga pelanggan baru otomatis jatuh tempo pada tanggal pendaftarannya.
 * Bisa diubah admin pada field Jatuh Tempo di form.
 */
function jatuhTempoDefault() {
  const w = waktuLib();
  const tgl = w ? w.bagian().tanggal : new Date().getDate();
  return tgl >= 1 && tgl <= 31 ? tgl : 1;
}

function angkaRomawiBulan() { return String(new Date().getMonth() + 1).padStart(2, '0'); }

/* ------------------------------------------------------------------- ikon */

const ICONS = {
  dashboard: '<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-5H3zM13 8h8V3h-8z"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  router: '<rect x="2" y="14" width="20" height="7" rx="2"/><path d="M6.5 17.5h.01M10 17.5h.01M2 14l4-8h12l4 8"/>',
  signal: '<path d="M2 20h.01M7 20v-4M12 20v-8M17 20V8M22 20V4"/>',
  wifi: '<path d="M5 12.55a11 11 0 0 1 14 0M8.5 16.43a6 6 0 0 1 7 0M2 8.82a15 15 0 0 1 20 0"/><circle cx="12" cy="20" r="1"/>',
  receipt: '<path d="M4 2h16v20l-4-2-4 2-4-2-4 2z"/><path d="M8 7h8M8 11h8M8 15h5"/>',
  wallet: '<path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-9"/><circle cx="17" cy="14" r="1.5"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/>',
  map: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
  tools: '<path d="M14.7 6.3a4 4 0 0 0 5 5l-9.4 9.4a2.1 2.1 0 0 1-3-3z"/><path d="M6 3l3 3-2 2-3-3z"/>',
  ticket: '<path d="M2 9a3 3 0 0 1 0 6v3a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3a3 3 0 0 1 0-6V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z"/><path d="M13 5v2M13 11v2M13 17v2"/>',
  box: '<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3.3 8L12 13l8.7-5M12 13v8"/>',
  cart: '<circle cx="9" cy="20" r="1"/><circle cx="19" cy="20" r="1"/><path d="M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h8.6a2 2 0 0 0 2-1.6L23 7H6"/>',
  briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3 15H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 8.4l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 10 4.6V4a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.3-4.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  refresh: '<path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.5 9a9 9 0 0 1 14.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0 0 20.5 15"/>',
  power: '<path d="M18.4 6.6a9 9 0 1 1-12.8 0"/><path d="M12 2v10"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5M12 15V3"/>',
  printer: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5M12 3v12"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 7l10 6 10-6"/>',
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.5 8.5 0 0 1-3.9-.9L3 21l1.9-5A8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z"/>',
  send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.5 12.5L21 2M17 6l3 3M14 9l3 3"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  code: '<path d="M16 18l6-6-6-6M8 6l-6 6 6 6"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
  arrowRight: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  arrowDown: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  filter: '<path d="M22 3H2l8 9.5V19l4 2v-8.5z"/>',
  layers: '<path d="M12 2L2 7l10 5 10-5z"/><path d="M2 12l10 5 10-5M2 17l10 5 10-5"/>',
  menu: '<path d="M3 12h18M3 6h18M3 18h18"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  zap: '<path d="M13 2L3 14h8l-1 8 10-12h-8z"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.7-4 3-9 3s-9-1.3-9-3M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20z"/>',
  flash: '<path d="M13 2L3 14h8l-1 8 10-12h-8z"/>',
  tag: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0l-7-7A2 2 0 013 12.2V4a1 1 0 011-1h8.2a2 2 0 011.4.6l7 7a2 2 0 010 2.8z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
  download2: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  warning: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  blocks: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  traffic: '<path d="M3 17l5-6 4 3 5-7 4 4"/><path d="M3 21h18"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  plug: '<path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0z"/><path d="M12 17v5"/>',
  tv: '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M8 2l4 4 4-4"/><path d="M8 22h8"/>',
  gamepad: '<path d="M6 11h4M8 9v4"/><path d="M15.5 11h.01M18 13h.01"/><path d="M7 7h10a5 5 0 0 1 5 5v1a4 4 0 0 1-7.3 2.2L13.5 14h-3l-1.2 1.2A4 4 0 0 1 2 13v-1a5 5 0 0 1 5-5z"/>',
  gauge: '<path d="M12 14l4-4"/><path d="M3.5 17a9 9 0 1 1 17 0"/><circle cx="12" cy="14" r="1.6"/>',
  headset: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="2" y="14" width="4" height="6" rx="1.5"/><rect x="18" y="14" width="4" height="6" rx="1.5"/><path d="M20 20v1a2 2 0 0 1-2 2h-4"/>',
  login: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="M10 17l5-5-5-5M15 12H3"/>',
  creditCard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/><path d="M6 15h4"/>',
  star: '<path d="M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5L2.6 9.8l6.5-.9z"/>',
  sync: '<path d="M21 12a9 9 0 0 1-15.3 6.4L3 16"/><path d="M3 12a9 9 0 0 1 15.3-6.4L21 8"/><path d="M3 21v-5h5M21 3v5h-5"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>',
  'chevron-left': '<path d="M15 18l-6-6 6-6"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1L11 4.9"/><path d="M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1L13 19.1"/>',
  qr: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM21 14v7h-7"/>',
  bookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>'
};

function icon(name, size = 18, cls = '') {
  const body = ICONS[name] || ICONS.info;
  return `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/* ------------------------------------------------------------------ badge */

const BADGE_COLORS = {
  green: ['#dcfce7', '#15803d'], amber: ['#fef3c7', '#b45309'], red: ['#fee2e2', '#b91c1c'],
  sky: ['#e0f2fe', '#0369a1'], violet: ['#ede9fe', '#6d28d9'], slate: ['#f1f5f9', '#475569'],
  teal: ['#ccfbf1', '#0f766e'], pink: ['#fce7f3', '#be185d'], indigo: ['#e0e7ff', '#4338ca'],
  lime: ['#ecfccb', '#4d7c0f']
};

function badge(text, color = 'slate', dot = false) {
  const [bg, ink] = BADGE_COLORS[color] || BADGE_COLORS.slate;
  return `<span class="badge" style="--b-bg:${bg};--b-ink:${ink}">${dot ? '<i class="dot"></i>' : ''}${esc(text)}</span>`;
}

function statusTagihan(s) {
  const map = { lunas: ['Lunas', 'green'], belum: ['Belum Bayar', 'amber'], sebagian: ['Sebagian', 'sky'], batal: ['Batal', 'slate'], telat: ['Terlambat', 'red'] };
  const [label, color] = map[s] || [s || '-', 'slate'];
  return badge(label, color, true);
}

function statusTiket(s) {
  // `kendala` = pemasangan gagal / tertunda (alasan dicatat di tiket.kendala).
  const map = {
    baru: ['Baru', 'sky'], diproses: ['Diproses', 'violet'], ditugaskan: ['Ditugaskan', 'indigo'],
    kendala: ['Kendala', 'red'], selesai: ['Selesai', 'green'], ditutup: ['Ditutup', 'slate'], batal: ['Batal', 'red']
  };
  const [label, color] = map[s] || [s || '-', 'slate'];
  return badge(label, color, true);
}

function prioritasBadge(p) {
  const map = { rendah: 'slate', normal: 'sky', tinggi: 'amber', kritis: 'red' };
  return badge(p || 'normal', map[p] || 'slate');
}

function statusLayanan(s) {
  const map = { aktif: ['Aktif', 'green'], isolir: ['Isolir', 'amber'], nonaktif: ['Nonaktif', 'slate'], pending: ['Pending', 'sky'], berhenti: ['Berhenti', 'red'] };
  const [label, color] = map[s] || [s || '-', 'slate'];
  return badge(label, color, true);
}

/* ------------------------------------------------------------------- nav */

const NAV = [
  { group: 'Ringkasan', items: [
    { href: '/admin', label: 'Dashboard', icon: 'dashboard', perm: 'dashboard', exact: true },
    { href: '/admin/cepat', label: 'Langkah Cepat', icon: 'zap', perm: 'dashboard' }
  ] },
  { group: 'Pelanggan', items: [
    { href: '/admin/pelanggan', label: 'Data Pelanggan', icon: 'users', perm: 'pelanggan' },
    // Monitoring tiket pasang baru = pekerjaan pelanggan baru → di grup Pelanggan
    // (dulu di “Gangguan & Tiket”).
    { href: '/admin/tiket/pasang-baru', label: 'Tiket Pasang Baru', icon: 'tools', perm: 'tiket' },
    { href: '/admin/berhenti-langganan', label: 'Berhenti Langganan', icon: 'logout', perm: 'pelanggan' },
    { href: '/admin/layanan', label: 'Daftar Layanan', icon: 'wifi', perm: 'layanan' },
    { href: '/admin/koneksi', label: 'Cek Koneksi', icon: 'plug', perm: 'layanan' },
    { href: '/admin/pemakaian', label: 'Cek Pemakaian', icon: 'signal', perm: 'layanan' },
    { href: '/admin/analytics', label: 'Analytics', icon: 'chart', perm: 'analytics' },
    { href: '/admin/peta', label: 'Peta Pelanggan', icon: 'map', perm: 'map' }
  ] },
  { group: 'Billing & Tagihan', items: [
    { href: '/admin/tagihan', label: 'Tagihan / Invoice', icon: 'receipt', perm: 'billing' },
    { href: '/admin/tagihan?tab=sinkronisasi', label: 'Sinkronisasi Isolir', icon: 'refresh', perm: 'billing' },
    { href: '/admin/billing/generate', label: 'Generate Billing', icon: 'flash', perm: 'billing' },
    { href: '/admin/promo', label: 'Promo', icon: 'tag', perm: 'billing' },
    { href: '/admin/billing/kalender', label: 'Kalender Jatuh Tempo', icon: 'calendar', perm: 'billing' },
    { href: '/admin/billing/rekonsiliasi', label: 'Rekonsiliasi', icon: 'refresh', perm: 'billing' },
    { href: '/admin/billing/kartu', label: 'Kartu & Scan', icon: 'qr', perm: 'billing' },
    { href: '/admin/billing/jadwal', label: 'Jadwal Billing', icon: 'calendar', perm: 'billing' },
    { href: '/admin/isolir-pelanggan', label: 'Isolir Pelanggan', icon: 'power', perm: 'billing' },
    { href: '/admin/billing/isolir', label: 'Isolir Otomatis', icon: 'power', perm: 'billing' }
  ] },
  { group: 'Keuangan', items: [
    { href: '/admin/keuangan', label: 'Kas & Transaksi', icon: 'wallet', perm: 'keuangan' },
    { href: '/admin/keuangan/mutasi', label: 'Mutasi Bank', icon: 'database', perm: 'keuangan' },
    { href: '/admin/topup', label: 'Topup Wallet', icon: 'wallet', perm: 'keuangan' },
    { href: '/admin/keuangan/laporan', label: 'Laporan Keuangan', icon: 'file', perm: 'laporan' }
  ] },
  { group: 'Gangguan & Tiket', items: [
    // Dashboard GANGGUAN saja — tiket pasang baru punya dashboard sendiri di grup Pelanggan.
    { href: '/admin/tiket', label: 'Daftar Tiket Gangguan', icon: 'ticket', perm: 'tiket' },
    { href: '/admin/dispatch', label: 'Dispatch Teknisi', icon: 'tools', perm: 'tiket' },
    { href: '/admin/tiket?sumber=web', label: 'Laporan Pelanggan (Web)', icon: 'globe', perm: 'tiket' },
    { href: '/admin/tiket/otomatis', label: 'Tiket Otomatis', icon: 'wifi', perm: 'tiket' },
    { href: '/admin/tiket/laporan', label: 'Laporan Gangguan', icon: 'chart', perm: 'tiket' }
  ] },
  { group: 'Jaringan', items: [
    { href: '/admin/mikrotik', label: 'Mikrotik', icon: 'router', perm: 'jaringan' },
    { href: '/admin/olt', label: 'OLT', icon: 'signal', perm: 'jaringan' },
    { href: '/admin/area', label: 'Cakupan Area', icon: 'layers', perm: 'jaringan' },
    { href: '/admin/fider', label: 'Fider', icon: 'signal', perm: 'jaringan' },
    { href: '/admin/odp', label: 'ODC & ODP', icon: 'box', perm: 'jaringan' },
    // Menu tersendiri untuk merapikan data ODC/ODP/port (permintaan pemilik aplikasi).
    { href: '/admin/odp/sinkron', label: 'Sinkronisasi ODC & ODP', icon: 'refresh', perm: 'jaringan' },
    { href: '/admin/monitoring-server', label: 'Monitoring Server', icon: 'traffic', perm: 'jaringan' },
    { href: '/admin/monitoring-pelanggan', label: 'Monitoring Pelanggan', icon: 'users', perm: 'jaringan' },
    { href: '/admin/monitoring-topologi', label: 'Monitoring Topologi', icon: 'layers', perm: 'jaringan' }
  ] },
  { group: 'Penjualan & Fee', items: [
    { href: '/admin/penjualan', label: 'Penjualan', icon: 'cart', perm: 'penjualan' },
    { href: '/admin/penjualan/fee', label: 'Laporan Fee', icon: 'wallet', perm: 'penjualan' },
    { href: '/admin/penjualan/sales', label: 'Data Sales & Fee', icon: 'users', perm: 'penjualan' },
    { href: '/admin/penjualan/mitra', label: 'Mitra & Setting Fee', icon: 'users', perm: 'penjualan' }
  ] },
  { group: 'Inventaris', items: [
    { href: '/admin/inventaris', label: 'Item Barang', icon: 'box', perm: 'inventaris' },
    { href: '/admin/inventaris/serial', label: 'Aset Serial Number', icon: 'router', perm: 'inventaris' },
    { href: '/admin/inventaris/stok-awal', label: 'Stok Awal', icon: 'wallet', perm: 'inventaris' },
    { href: '/admin/inventaris/mutasi', label: 'Mutasi Stok', icon: 'refresh', perm: 'inventaris' },
    { href: '/admin/inventaris/kartu', label: 'Kartu Stok', icon: 'file', perm: 'inventaris' },
    { href: '/admin/inventaris/pickup', label: 'Follow-up Pickup', icon: 'cart', perm: 'inventaris' },
    { href: '/admin/inventaris/laporan', label: 'Laporan Stok', icon: 'chart', perm: 'inventaris' }
  ] },
  { group: 'SDM & Sistem', items: [
    /* Setiap menu memakai IZIN GRANULAR (bukan modul `sdm`) supaya role yang
       hanya diberi “Absensi Saya” (mis. teknisi) tidak melihat menu Data
       Karyawan / Pengguna / Role / Penggajian — sesuai setelan Role. */
    { href: '/admin/karyawan', label: 'Data Karyawan', icon: 'briefcase', perm: 'sdm.karyawan' },
    { href: '/admin/pengguna', label: 'Pengguna', icon: 'user', perm: 'sdm.pengguna', exact: true },
    { href: '/admin/pengguna/role', label: 'Role & Hak Akses', icon: 'shield', perm: 'sdm.role' },
    { href: '/admin/absensi/dashboard', label: 'Dashboard Kehadiran', icon: 'dashboard', perm: 'sdm.absensi-semua' },
    { href: '/admin/absensi/jadwal', label: 'Jadwal Kerja', icon: 'calendar', perm: 'sdm.absensi' },
    { href: '/admin/absensi', label: 'Absensi', icon: 'clock', perm: 'sdm.absensi', exact: true },
    { href: '/admin/absensi/izin', label: 'Cuti / Izin / Lembur', icon: 'file', perm: 'sdm.absensi' },
    { href: '/admin/absensi/libur', label: 'Hari Libur', icon: 'sun', perm: 'sdm.absensi' },
    { href: '/admin/absensi/laporan', label: 'Laporan Absensi', icon: 'chart', perm: 'sdm.absensi' },
    { href: '/admin/absensi/pengaturan', label: 'Pengaturan Absensi', icon: 'cog', perm: 'sdm.absensi-semua' },
    { href: '/admin/penggajian', label: 'Penggajian', icon: 'briefcase', perm: 'sdm.penggajian' },
    { href: '/admin/log', label: 'Log Aktivitas', icon: 'file', perm: 'sdm.log' },
    { href: '/admin/perubahan', label: 'Catatan Perubahan', icon: 'refresh', perm: 'sdm.log' }
  ] },
  { group: 'Pengaturan', items: [
    { href: '/admin/chat', label: 'Chat AI WhatsApp', icon: 'chat', perm: 'pengaturan' },
    { href: '/admin/integrasi', label: 'Integrasi', icon: 'globe', perm: 'pengaturan' },
    { href: '/admin/integrasi/api', label: 'API & Dokumentasi', icon: 'code', perm: 'pengaturan' },
    { href: '/admin/master', label: 'Master Data', icon: 'database', perm: 'master' },
    { href: '/admin/situs', label: 'Setting Website', icon: 'globe', perm: 'pengaturan' },
    { href: '/admin/notifikasi', label: 'Notifikasi & FCM', icon: 'bell', perm: 'pengaturan' },
    { href: '/admin/pengaturan', label: 'Pengaturan', icon: 'cog', perm: 'pengaturan' }
  ] }
];

function navHtml(res, current) {
  const can = res.locals.can || (() => false);
  let html = '';
  for (const group of NAV) {
    const items = group.items.filter(it => can(it.perm));
    if (!items.length) continue;
    /* Satu menu saja yang ditandai aktif: yang path-nya PALING SPESIFIK.
       Contoh: di /admin/odp/sinkron hanya “Sinkronisasi ODC & ODP” aktif,
       bukan juga “ODC & ODP” (karena path-nya berawalan sama). */
    let aktif = null;
    for (const it of items) {
      const cocok = it.exact ? current === it.href : (current === it.href || current.startsWith(it.href + '/'));
      if (cocok && (!aktif || it.href.length > aktif.href.length)) aktif = it;
    }
    html += `<div class="nav-group${aktif ? ' open' : ''}">
      <button class="nav-head" type="button" aria-expanded="${aktif ? 'true' : 'false'}"><span>${esc(group.group)}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>
      </button><div class="nav-items">`;
    for (const it of items) {
      html += `<a class="nav-link${it === aktif ? ' active' : ''}" href="${esc(res.locals.base + it.href)}">${icon(it.icon, 17)}<span>${esc(it.label)}</span></a>`;
    }
    html += '</div></div>';
  }
  return html;
}

/* ---------------------------------------------------------------- layout */

function themeInit() {
  return `<script>(function(){try{var t=localStorage.getItem('billingnet-theme');if(!t){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}if(t==='dark'){document.documentElement.setAttribute('data-theme','dark');}}catch(e){}})();</script>`;
}

function themeToggle(cls = '') {
  return `<button type="button" class="theme-toggle ${cls}" data-theme-toggle title="Ganti tema" aria-label="Ganti tema terang/gelap">
    <span class="tt-sun">${icon('sun', 15)}</span><span class="tt-moon">${icon('moon', 15)}</span>
  </button>`;
}

function layoutAdmin(res, opts) {
  const base = res.locals.base || '';
  const u = res.locals.user || {};
  const current = res.locals.currentPath || '';
  const title = opts.title || 'Dashboard';
  const notifCount = res.locals.notifCount || 0;
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(res.locals.situsNama || 'BillingNet')}</title>
${themeInit()}
<link rel="icon" href="${base}/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${base}/assets/css/app.css?v=${res.locals.assetVersion || '1'}">
<link rel="stylesheet" href="${base}/assets/vendor/leaflet.css?v=1.9.4">
</head>
<body>
<div class="shell">
  <div class="scrim" data-sidebar-close></div>
  <aside class="sidebar" id="sidebar">
    <div class="brand">
      ${logoMerek(res)}
      <div class="brand-text"><strong>${esc(res.locals.situsNama || 'BillingNet')}</strong><small>${esc(res.locals.tagline || 'Billing & Operasional ISP')}</small></div>
      <button class="side-close" type="button" data-sidebar-close aria-label="Tutup menu">${icon('x', 18)}</button>
    </div>
    <nav class="nav">${navHtml(res, current)}</nav>
    <div class="sidebar-foot">
      <a class="side-user" href="${base}/admin/profil">
        <span class="avatar">${esc((u.nama || '?').slice(0, 1).toUpperCase())}</span>
        <span class="su-text"><strong>${esc(u.nama || '')}</strong><small>${esc(res.locals.roleLabel || '')}</small></span>
      </a>
      <form method="post" action="${base}/logout">${res.locals.csrf ? `<input type="hidden" name="_csrf" value="${esc(res.locals.csrf)}">` : ''}
        <button class="side-logout" type="submit">${icon('logout', 16)} Keluar</button>
      </form>
    </div>
  </aside>
  <div class="main">
    <header class="topbar">
      <button class="hamburger" type="button" data-sidebar-open aria-label="Menu">${icon('menu', 20)}</button>
      <div class="tb-title">
        <h1>${esc(title)}</h1>
        ${opts.subtitle ? `<p>${esc(opts.subtitle)}</p>` : ''}
      </div>
      <div class="tb-right">
        <div class="tb-clock" title="Zona waktu ${esc(res.locals.timezone || 'Asia/Jakarta')}">
          <small>Timezone: ${esc(res.locals.timezone || 'Asia/Jakarta')}</small>
          <strong data-clock data-tz="${esc(res.locals.timezone || 'Asia/Jakarta')}">—</strong>
        </div>
        <form class="global-search" method="get" action="${base}/admin/cari" role="search" data-autofilter-off>
          <span class="gs-ico">${icon('search', 16)}</span>
          <input type="search" name="q" placeholder="Cari pelanggan, invoice, tiket…" value="${esc(res.locals.query.q || '')}" aria-label="Pencarian global">
        </form>
        <a class="icon-btn" href="${base}/admin/notifikasi" title="Notifikasi" aria-label="Notifikasi">${icon('bell', 18)}${notifCount ? `<span class="dot-badge">${notifCount > 9 ? '9+' : notifCount}</span>` : ''}</a>
        ${themeToggle()}
        ${opts.actions || ''}
      </div>
    </header>
    <main class="content ${opts.wide ? 'wide' : ''}">
      ${flashHtml(res.locals.flash)}
      ${opts.body || ''}
    </main>
    <footer class="footer">
      <span>${esc(res.locals.situsNama || 'BillingNet')} · ${new Date().getFullYear()}</span>
      <span>v${esc(res.locals.appVersi || '1.0.0')}</span>
    </footer>
  </div>
</div>
${modalPortHtml(res)}
<script src="${base}/assets/vendor/leaflet.js?v=1.9.4"></script>
<script src="${base}/assets/js/app.js?v=${res.locals.assetVersion || '1'}"></script>
<script src="${base}/assets/js/port-map.js?v=${res.locals.assetVersion || '1'}"></script>
${opts.script || ''}
</body>
</html>`;
}

/**
 * Dialog **Port** (dipakai semua menu port: ODP / ODC / Fider / OLT).
 *
 * Isinya dimuat oleh `public/js/port-map.js` dari
 * `GET /admin/port/<tipe>/<id>?frag=1`, jadi tabel & tombol Pindah Port di
 * dalam dialog selalu identik dengan yang dirender server (satu renderer).
 * Tombol pemicu: `[data-port-map="odp:12"]`.
 */
function modalPortHtml(res) {
  const base = res.locals.base || '';
  return `<dialog class="modal modal-wide" id="modal-port" aria-labelledby="judul-port">
  <div class="modal-shell">
    <header class="modal-head">
      <div><h2 id="judul-port">Port</h2><p class="small muted" id="sub-port">Memuat data port…</p></div>
      <button class="icon-btn" type="button" data-close-modal aria-label="Tutup">${icon('x', 16)}</button>
    </header>
    <div class="modal-body" id="port-body">
      <p class="muted small">Memuat data port…</p>
    </div>
    <footer class="modal-foot">
      <a class="btn btn-ghost" id="port-detail-link" href="${base}/admin/odp">Buka halaman perangkat</a>
      <button class="btn btn-primary" type="button" data-close-modal>Tutup</button>
    </footer>
  </div>
</dialog>`;
}

function layoutPublic(res, opts) {
  const base = res.locals.base || '';
  // Label navigasi & footer bisa diubah di Setting → Desain Website.
  const nav = (key, fallback) => esc(setting(`situs.nav_${key}`, fallback));
  const hero = String(setting('situs.hero_aktif', '1')) === '1' && opts.hero === true;
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title || 'Portal Pelanggan')} · ${esc(res.locals.situsNama || 'BillingNet')}</title>
${themeInit()}
<link rel="icon" href="${base}/assets/favicon.svg" type="image/svg+xml">
<link rel="manifest" href="${base}/manifest.webmanifest">
<meta name="theme-color" content="#4f46e5">
<meta name="application-name" content="${esc(res.locals.situsNama || 'BillingNet')}">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${esc(res.locals.situsNama || 'BillingNet')}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="apple-touch-icon" href="${base}/icons/apple-touch-icon.png">
<link rel="stylesheet" href="${base}/assets/css/app.css?v=${res.locals.assetVersion || '1'}">
${opts.css || ''}
</head>
<body class="public-body${hero ? ' public-body--hero' : ''}">
<header class="pub-header${hero ? ' pub-header--over' : ''}">
  <div class="pub-inner">
    <a class="pub-brand" href="${base}/">
      ${logoMerek(res)}
      <span><strong>${esc(res.locals.situsNama || 'BillingNet')}</strong><small>${esc(res.locals.tagline || '')}</small></span>
    </a>
    <nav class="pub-nav">
      <a href="${base}/">${nav('beranda', 'Beranda')}</a>
      <a href="${base}/cek">${nav('cek', 'Cek Tagihan')}</a>
      <a href="${base}/daftar">${nav('daftar', 'Daftar Layanan')}</a>
      ${String(setting('situs.cakupan_aktif', '1')) === '1'
        ? `<a href="${base}/cakupan">${nav('cakupan', 'Cakupan Area')}</a>` : ''}
      <a href="${base}/status">${nav('status', 'Status Gangguan')}</a>
      <a href="${base}/lapor">${nav('lapor', 'Lapor Gangguan')}</a>
      ${String(setting('portal.aktif', '1')) === '1' ? `<a href="${base}/portal">${nav('portal', 'Portal Pelanggan')}</a>` : ''}
      ${themeToggle('sm')}
      <a class="btn btn-sm btn-primary" href="${base}/login">${nav('login', 'Login Admin')}</a>
    </nav>
  </div>
</header>
<main class="${hero ? 'pub-hero-wrap' : 'pub-main'}">
  ${flashHtml(res.locals.flash)}
  ${opts.body || ''}
</main>
<footer class="pub-footer">
  <div class="pub-inner">
    <div><strong>${esc(res.locals.situsNama || 'BillingNet')}</strong>
      <p>${esc(res.locals.situsAlamat || '')}</p>
      <p class="pub-foot-note">${esc(setting('situs.footer_teks', ''))}</p></div>
    <div class="pub-foot-links"><a href="${base}/cek">${nav('cek', 'Cek Tagihan')}</a>
      <a href="${base}/daftar">${nav('daftar', 'Pendaftaran')}</a>
      ${String(setting('situs.cakupan_aktif', '1')) === '1' ? `<a href="${base}/cakupan">${nav('cakupan', 'Cakupan Area')}</a>` : ''}
      <a href="${base}/status">${nav('status', 'Gangguan')}</a>
      <a href="${base}/lapor">${nav('lapor', 'Lapor Gangguan')}</a></div>
  </div>
</footer>
<script src="${base}/assets/js/app.js?v=${res.locals.assetVersion || '1'}"></script>
<script src="${base}/assets/js/pwa.js?v=${res.locals.assetVersion || '1'}"></script>
${opts.script || ''}
${widgetLiveChat(opts)}
</body>
</html>`;
}

/**
 * Sisipkan widget live chat WeaGate bila ada akun aktif dengan widget menyala.
 * Script memakai atribut data-device-token sesuai kontrak /js/livechat.js.
 * Lokasi "portal" = hanya di halaman portal, "semua" = semua halaman publik.
 */
function widgetLiveChat(opts) {
  const w = opts && opts.widget;
  if (!w || !w.script || !w.deviceToken) return '';
  const halaman = String(opts.page || '');
  if (w.lokasi === 'portal' && !['beranda', 'cek', 'daftar', 'status', 'invoice'].includes(halaman)) return '';
  return `<script src="${esc(w.script)}" data-device-token="${esc(w.deviceToken)}" data-kanal="${esc(w.kanal || 'web-app')}" async></script>`;
}

function flashHtml(flash) {
  let html = '';
  // `dup` = path data yang sudah ada → tombol agar admin langsung diarahkan ke datanya.
  const btnDup = (flash && flash.dup)
    ? `<a class="btn btn-xs btn-ghost" style="margin-left:8px;white-space:nowrap" href="${esc(flash.dup)}">${icon('eye', 13)} Buka data yang sudah ada</a>`
    : '';
  if (flash && flash.ok) html += `<div class="flash ok" role="status">${icon('check', 17)}<span>${esc(flash.ok)}</span>${btnDup}<button type="button" class="flash-x" data-dismiss>&times;</button></div>`;
  if (flash && flash.err) html += `<div class="flash err" role="alert">${icon('warning', 17)}<span>${esc(flash.err)}</span>${btnDup}<button type="button" class="flash-x" data-dismiss>&times;</button></div>`;
  return html;
}

function page403(res, message) {
  return layoutAdmin(res, {
    title: 'Akses ditolak',
    subtitle: 'Anda tidak memiliki izin untuk halaman ini',
    body: `<div class="card empty-card"><div class="empty-ico">${icon('shield', 34)}</div>
      <h3>Akses terbatas</h3><p>${esc(message || 'Izin tidak mencukupi.')}</p>
      <a class="btn btn-primary" href="${res.locals.base}/admin">Kembali ke dashboard</a></div>`
  });
}

/* --------------------------------------------------------- UI komponen */

function card(title, body, opts = {}) {
  return `<section class="card ${opts.cls || ''}">
    ${title ? `<header class="card-head"><div><h2>${title}</h2>${opts.sub ? `<p>${opts.sub}</p>` : ''}</div>${opts.extra || ''}</header>` : ''}
    <div class="card-body ${opts.bodyCls || ''}">${body}</div>
  </section>`;
}

function statCard(label, value, opts = {}) {
  return `<div class="stat-card ${opts.cls || ''}">
    <div class="sc-top"><span class="sc-ico" style="--c:${opts.color || '#0ea5e9'}">${icon(opts.icon || 'chart', 18)}</span>
      ${opts.trend ? `<span class="sc-trend ${opts.trendUp ? 'up' : 'down'}">${opts.trend}</span>` : ''}</div>
    <span class="sc-label">${esc(label)}</span>
    <strong class="sc-value">${value}</strong>
    ${opts.foot ? `<span class="sc-foot">${opts.foot}</span>` : ''}
  </div>`;
}

/** Logo pada dokumen billing (invoice cetak & invoice publik). */
function logoBilling(opts = {}) {
  const aktif = String(setting('billing.logo_aktif', '1')) === '1';
  const logo = String(setting('billing.logo', '') || '').trim();
  const tinggi = Math.min(120, Math.max(20, parseInt(setting('billing.logo_tinggi', '46'), 10) || 46));
  const nama = esc(setting('situs.nama', 'BillingNet'));
  if (aktif && logo) {
    return `<img class="inv-logo" src="${esc(logo)}" alt="${nama}" style="height:${tinggi}px">`;
  }
  const teks = esc(setting('situs.logo_teks', 'BN'));
  const cls = opts.cls ? ` ${esc(opts.cls)}` : '';
  return `<span class="inv-logo-teks${cls}">${teks}</span>`;
}

/**
 * Logo merek untuk panel admin, halaman login, dan portal publik.
 * Memakai gambar dari Setting → Logo Billing bila diisi & diaktifkan,
 * sehingga mengganti logo cukup di satu tempat (dashboard + invoice sama).
 */
function logoMerek(res, opts = {}) {
  const aktif = String(setting('billing.logo_aktif', '1')) === '1';
  const src = String(setting('billing.logo', '') || '').trim();
  const nama = esc(setting('situs.nama', 'BillingNet'));
  const cls = opts.cls ? ` ${esc(opts.cls)}` : '';
  if (aktif && src) {
    return `<img class="brand-img${cls}" src="${esc(src)}" alt="${nama}" title="${nama}">`;
  }
  return `<span class="brand-logo${cls}">${esc(setting('situs.logo_teks', 'BN'))}</span>`;
}

/** Kepala dokumen invoice: logo + identitas perusahaan. */
function kopInvoice() {
  return `<div class="inv-brand">
    ${logoBilling()}
    <div><h2>${esc(setting('situs.nama', 'BillingNet'))}</h2>
      <div style="font-size:12px;color:#475569">${esc(setting('situs.alamat', ''))}<br>
        ${esc(setting('situs.telepon', ''))}${setting('situs.email', '') ? ` · ${esc(setting('situs.email', ''))}` : ''}</div></div>
  </div>`;
}

function alertInfo(html) {
  return `<div class="alert info">${icon('info', 17)}<span>${html}</span></div>`;
}

function emptyState(message, action) {
  return `<div class="empty"><div class="empty-ico">${icon('file', 26)}</div><p>${esc(message)}</p>${action || ''}</div>`;
}

function fld(label, inputHtml, hint, cls = '') {
  return `<label class="fld ${cls}"><span class="fld-label">${esc(label)}</span>${inputHtml}${hint ? `<span class="fld-hint">${hint}</span>` : ''}</label>`;
}

/** Sama seperti fld(), tetapi label boleh berisi HTML (mis. penanda wajib bintang). */
function fldRaw(labelHtml, inputHtml, hint, cls = '') {
  return `<label class="fld ${cls}"><span class="fld-label">${labelHtml}</span>${inputHtml}${hint ? `<span class="fld-hint">${hint}</span>` : ''}</label>`;
}

function input(name, value, opts = {}) {
  const attrs = [
    `name="${esc(name)}"`, `id="f-${esc(name)}"`,
    `type="${opts.type || 'text'}"`,
    opts.required ? 'required' : '',
    opts.placeholder ? `placeholder="${esc(opts.placeholder)}"` : '',
    opts.min != null ? `min="${esc(opts.min)}"` : '',
    opts.max != null ? `max="${esc(opts.max)}"` : '',
    opts.step != null ? `step="${esc(opts.step)}"` : '',
    opts.pattern ? `pattern="${esc(opts.pattern)}"` : '',
    opts.readonly ? 'readonly' : '',
    opts.autocomplete ? `autocomplete="${esc(opts.autocomplete)}"` : ''
  ].filter(Boolean).join(' ');
  return `<input class="input" ${attrs} value="${esc(value == null ? '' : value)}">`;
}

function select(name, options, value, opts = {}) {
  const rows = (options || []).map(o => {
    const val = Array.isArray(o) ? o[0] : o.value;
    const label = Array.isArray(o) ? o[1] : o.label;
    const sel = String(val) === String(value == null ? '' : value) ? ' selected' : '';
    return `<option value="${esc(val)}"${sel}>${esc(label)}</option>`;
  }).join('');
  return `<select class="input" name="${esc(name)}" id="f-${esc(name)}"${opts.required ? ' required' : ''}${opts.multiple ? ' multiple' : ''}>
    ${opts.placeholder ? `<option value="">${esc(opts.placeholder)}</option>` : ''}${rows}</select>`;
}

/**
 * **Select dengan pencarian otomatis** (komponen yang sama dengan
 * “User Mikrotik yang disinkronkan” di form Pelanggan Baru).
 *
 * `<select>` aslinya tetap ada dan tetap yang dikirim ke server; komponen
 * `public/js/cari-user.js` hanya menambahkan kotak pencarian di atasnya dan
 * menyembunyikan select setelah aktif (jadi form tetap berfungsi tanpa JS).
 *
 * @param {object} o
 *   name, id, nilai, label (kata yang dipakai di keterangan, mis. "ODC"),
 *   kosong (label opsi kosong), placeholder (placeholder kotak cari),
 *   petunjuk (keterangan saat daftar kosong),
 *   opsi: [{ value, text, nama?, ket?, attrs? }]
 */
function cariSelect(o = {}) {
  const name = o.name || 'pilihan';
  const id = o.id || `f-${name}`;
  const nilai = o.nilai == null ? '' : String(o.nilai);
  const label = o.label || 'pilihan';
  const idHasil = `cari-hasil-${id}`;
  const idInput = `f-cari-${name}`;
  const opsi = (o.opsi || []).map((it) => {
    const sel = String(it.value) === nilai ? ' selected' : '';
    const extra = [
      it.attrs || '',
      it.nama ? `data-nama="${esc(it.nama)}"` : '',
      it.ket ? `data-ket="${esc(it.ket)}"` : ''
    ].filter(Boolean).join(' ');
    return `<option value="${esc(it.value)}"${sel}${extra ? ' ' + extra : ''}>${esc(it.text)}</option>`;
  }).join('');
  return `<div class="cari-user" data-cari-user data-cari-label="${esc(label)}"
      data-cari-petunjuk="${esc(o.petunjuk || '')}">
    <select class="input" name="${esc(name)}" id="${esc(id)}" data-current="${esc(nilai)}"${o.required ? ' required' : ''}>${o.kosong ? `<option value="">${esc(o.kosong)}</option>` : ''}${opsi}</select>
    <div class="cari-user-kotak">
      <span class="cari-user-ikon">${icon('search', 15)}</span>
      <input class="input cari-user-input" type="search" id="${esc(idInput)}"
        placeholder="${esc(o.placeholder || `Ketik untuk mencari ${label.toLowerCase()}…`)}" autocomplete="off"
        data-cari-input aria-label="Cari ${esc(label)}" aria-controls="${esc(idHasil)}" aria-expanded="false">
      <button class="btn btn-ghost btn-xs cari-user-bersih" type="button" data-cari-bersih hidden title="Bersihkan pencarian">×</button>
    </div>
    <div class="cari-user-info small muted" data-cari-info></div>
    <div class="cari-user-hasil" id="${esc(idHasil)}" data-cari-hasil role="listbox" hidden></div>
  </div>`;
}

function textarea(name, value, opts = {}) {
  return `<textarea class="input" name="${esc(name)}" id="f-${esc(name)}" rows="${opts.rows || 3}" placeholder="${esc(opts.placeholder || '')}">${esc(value || '')}</textarea>`;
}

function checkbox(name, checked, label) {
  return `<label class="chk"><input type="checkbox" name="${esc(name)}" value="1"${checked ? ' checked' : ''}><span>${esc(label)}</span></label>`;
}

/**
 * Field **“Titik koordinat”** lengkap dengan tombol **Bagikan lokasi** (GPS perangkat).
 *
 * Dipakai SEMUA form yang punya titik koordinat (pelanggan, layanan, area, ODC, ODP,
 * fider, perangkat peta) supaya admin/petugas bisa mengambil lokasi langsung dari
 * HP tanpa mengetik lat,lng. Penanganannya ada di `public/js/app.js`
 * (`[data-geo-ambil]`) — juga menerima tempelan tautan Google Maps.
 *
 * @param {{name?:string, id?:string, value?:any, label?:string, hint?:string,
 *          placeholder?:string, cls?:string, small?:boolean}} [o]
 */
function lokasi(o = {}) {
  const name = o.name || 'koordinat';
  const id = o.id || `f-${name}`;
  const nilai = o.value == null ? '' : String(o.value);
  const nilaiEsc = esc(nilai);
  const label = o.label || 'Titik koordinat (lat,lng)';
  const hint = o.hint
    || 'Klik <strong>Lokasi saya</strong> untuk mengisi dari GPS perangkat (HP/laptop), atau tempel tautan Google Maps.';
  const placeholder = o.placeholder || '-6.9175,107.6191';
  const terisi = nilai.trim() !== '';
  return `<label class="fld ${o.cls || ''}">
    <span class="fld-label">${label}</span>
    <div class="geo-row">
      <input class="input mono" name="${esc(name)}" id="${esc(id)}" value="${nilaiEsc}"
        placeholder="${esc(placeholder)}" autocomplete="off" inputmode="text">
      <button class="btn btn-teal btn-sm" type="button" data-geo-ambil="${esc(id)}"
        title="Ambil titik lokasi saat ini dari perangkat">${icon('map', 15)} Lokasi saya</button>
      ${o.small ? '' : `<a class="btn btn-ghost btn-sm" data-geo-peta href="${terisi ? `https://www.google.com/maps?q=${encodeURIComponent(nilai)}` : '#'}" target="_blank" rel="noopener"${terisi ? '' : ' hidden'} title="Buka di Google Maps">${icon('eye', 15)}</a>`}
    </div>
    <span class="fld-hint">${hint}</span>
    <span class="geo-status small muted" data-geo-status>${terisi
    ? `Titik tersimpan: <span class="mono">${nilaiEsc}</span>`
    : 'Lokasi belum diambil.'}</span>
  </label>`;
}

function pager(res, path, page, pages, query = {}) {
  if (pages <= 1) return '';
  const base = res.locals.base;
  const qs = (p) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') params.set(k, v);
    params.set('page', p);
    return `${base}${path}?${params.toString()}`;
  };
  let items = '';
  const from = Math.max(1, page - 2), to = Math.min(pages, page + 2);
  if (page > 1) items += `<a class="pg" href="${esc(qs(page - 1))}" aria-label="Sebelumnya">‹</a>`;
  if (from > 1) items += `<a class="pg" href="${esc(qs(1))}">1</a>${from > 2 ? '<span class="pg-gap">…</span>' : ''}`;
  for (let p = from; p <= to; p++) items += `<a class="pg${p === page ? ' active' : ''}" href="${esc(qs(p))}">${p}</a>`;
  if (to < pages) items += `${to < pages - 1 ? '<span class="pg-gap">…</span>' : ''}<a class="pg" href="${esc(qs(pages))}">${pages}</a>`;
  if (page < pages) items += `<a class="pg" href="${esc(qs(page + 1))}" aria-label="Berikutnya">›</a>`;
  return `<div class="pager">${items}</div>`;
}

function tabel(headers, rows, opts = {}) {
  const head = headers.map(h => `<th${h.cls ? ` class="${h.cls}"` : ''}>${h.label == null ? '' : h.label}</th>`).join('');
  const body = rows.length ? rows.map(r => `<tr${r.cls ? ` class="${r.cls}"` : ''}>${r.cells.map(c => `<td${c.cls ? ` class="${c.cls}"` : ''}>${c.html != null ? c.html : c}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${headers.length}">${emptyState(opts.empty || 'Belum ada data.')}</td></tr>`;
  return `<div class="table-wrap"><table class="table ${opts.cls || ''}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function toolbar(html) { return `<div class="toolbar">${html}</div>`; }

/**
 * Tombol **Sinkronkan** untuk dashboard — menarik data terbaru dari sumbernya
 * (router, tagihan, promo, mutasi bank) lalu melaporkan hasil nyata per langkah.
 *
 * Dipakai semua dashboard: `<scope>` = kunci lingkup di `src/lib/sinkron.js`
 * (`dashboard`, `operasional`, `tiket`, `pasang-baru`, `keuangan`, `jaringan`).
 * Tombol adalah form POST biasa (bekerja tanpa JavaScript); `public/js/sinkron.js`
 * menambahkan mode AJAX supaya hasil muncul tanpa memuat ulang halaman.
 *
 * @param {object} res express response (butuh base, csrf, can)
 * @param {string} scope
 * @param {{kembali?:string, cls?:string, label?:string, kecil?:boolean}} [opts]
 */
function tombolSinkron(res, scope, opts = {}) {
  const base = res.locals.base || '';
  const csrf = res.locals.csrf || '';
  const izin = (require('./lib/sinkron').LINGKUP[scope] || {}).izin || 'dashboard';
  const boleh = typeof res.locals.can === 'function' ? res.locals.can(izin) : true;
  if (!boleh) return '';
  const kembali = opts.kembali || (res.locals.currentPath || '/admin');
  const terakhir = (() => {
    try {
      const t = require('./lib/sinkron').terakhir(scope);
      return t.at ? waktu(t.at) : '';
    } catch (e) { return ''; }
  })();
  const cls = opts.cls || 'btn btn-teal btn-sm';
  return `<form method="post" action="${base}/admin/sinkronkan" class="sinkron-form" data-sinkron
      style="display:inline-flex;align-items:center;gap:6px;margin:0">
    <input type="hidden" name="_csrf" value="${esc(csrf)}">
    <input type="hidden" name="lingkup" value="${esc(scope)}">
    <input type="hidden" name="kembali" value="${esc(kembali)}">
    <button class="${esc(cls)}" type="submit" data-sinkron-tombol
      title="Ambil data terbaru dari router/tagihan/mutasi lalu perbarui angka dashboard${terakhir ? ` · terakhir ${esc(terakhir)}` : ''}">
      ${icon('refresh', 15)} <span data-sinkron-label>${esc(opts.label || (opts.kecil ? 'Sinkronkan' : 'Sinkronkan Data'))}</span>
    </button>
    ${terakhir ? `<span class="small muted" data-sinkron-terakhir>terakhir ${esc(terakhir)}</span>` : '<span class="small muted" data-sinkron-terakhir></span>'}
  </form>`;
}

function tabs(items, current) {
  return `<div class="tabs">${items.map(it => `<a class="tab${it.key === current ? ' active' : ''}" href="${esc(it.href)}">${esc(it.label)}${it.count != null ? `<span class="tab-count">${it.count}</span>` : ''}</a>`).join('')}</div>`;
}

/** Sel tabel aksi standar: detail / edit / hapus */
/**
 * Modal **“Pembayaran Cepat / Tandai Lunas”** — dipakai semua menu yang punya aksi
 * melunasi tagihan (Daftar Invoice, detail tagihan, Langkah Cepat, dst).
 *
 * Isi form: nominal (default sisa), **metode pembayaran** (Cash / Transfer /
 * Payment Gateway / Virtual Account), tanggal, no. referensi, **bukti pembayaran**
 * (unggah gambar), dan catatan/keterangan.
 *
 * Tombol pemicu: `[data-lunas="<invoice id>"]` dengan data-atribut `data-nomor`,
 * `data-sisa`, `data-pelanggan`, dan `data-action` (URL POST). Penanganan ada di
 * `public/js/lunas.js`.
 */
function modalLunas(res, o = {}) {
  const base = res.locals.base;
  const csrf = res.locals.csrf;
  const action = o.action || `${base}/admin/tagihan/:id/lunas`;
  const judul = o.judul || 'Pembayaran Cepat Invoice';
  const metode = o.metode || [
    ['cash', 'Cash / Tunai'],
    ['transfer', 'Transfer Bank'],
    ['pg', 'Payment Gateway'],
    ['va', 'Virtual Account']
  ];
  const idForm = o.idForm || 'form-lunas';
  return `<dialog class="modal modal-lunas" id="modal-lunas" data-base="${esc(base)}"
    data-unggah="${esc(o.unggah || `${base}/admin/tagihan/unggah-bukti`)}">
    <form method="post" action="${esc(action)}" id="${esc(idForm)}" data-base="${esc(base)}">
      <input type="hidden" name="_csrf" value="${esc(csrf)}">
      <input type="hidden" name="bukti" id="f-lunas-bukti" value="">
      <div class="card-head"><div><h2>${esc(judul)}</h2>
        <p data-lunas-pelanggan>Isi data pembayaran tagihan</p></div>
        <button class="act" type="button" data-lunas-tutup title="Tutup" aria-label="Tutup">${icon('x', 16)}</button></div>
      <div class="modal-body">
        <div class="lunas-invoice">
          <div><span class="k">Invoice</span><strong data-lunas-nomor class="mono">—</strong></div>
          <div><span class="k">Sisa Tagihan</span><strong data-lunas-sisa class="lunas-sisa">—</strong></div>
        </div>
        <div class="form-grid">
          ${fld('Nominal Bayar', `<input class="input" type="number" min="1" name="jumlah" id="f-lunas-jumlah" required>`)}
          ${fld('Metode Pembayaran', `<select class="input" name="metode_kode" id="f-lunas-metode" required>
            ${metode.map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join('')}
          </select>`)}
          ${fld('Tanggal Bayar', `<input class="input" type="date" name="tanggal" id="f-lunas-tanggal" value="${esc(o.tanggal || today())}">`)}
          ${fld('No. Referensi', `<input class="input" name="referensi" id="f-lunas-referensi" placeholder="No. transfer / kode unik (opsional)" autocomplete="off">`)}
        </div>
        <div class="fld full">
          <span class="fld-label">Bukti Pembayaran</span>
          <div class="lunas-bukti">
            <label class="btn btn-ghost btn-sm" data-unggah-bukti>
              ${icon('upload', 15)} Pilih File
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden id="f-lunas-file">
            </label>
            <span class="small muted" data-bukti-nama>Tidak ada file yang dipilih</span>
          </div>
          <span class="fld-hint">Foto kwitansi / screenshot transfer (jpg, png, webp — maks 15 MB). Opsional.</span>
          <div data-bukti-pratinjau class="lunas-pratinjau"></div>
        </div>
        ${fld('Catatan / Keterangan', `<textarea class="input" name="catatan" id="f-lunas-catatan" rows="3" placeholder="cth. transfer BCA a/n pelanggan, selisih kode unik"></textarea>`, '', 'full')}
      </div>
      <div class="modal-foot">
        <button class="btn btn-ghost" type="button" data-lunas-tutup>Tutup</button>
        <button class="btn btn-primary" type="submit">${icon('check', 16)} Simpan Pembayaran</button>
      </div>
    </form>
  </dialog>`;
}

/**
 * Tombol pembuka modal lunas untuk satu tagihan.
 * @param {{id:number, nomor:string, sisa:number, pelanggan?:string,
 *          action?:string, label?:string, cls?:string, ico?:boolean, title?:string}} o
 */
function tombolLunas(o = {}) {
  const action = o.action || '/admin/tagihan/:id/lunas';
  return `<button class="act lunas-btn ${o.cls || ''}" type="button"
    data-lunas="${esc(o.id)}"
    data-nomor="${esc(o.nomor || '')}"
    data-sisa="${Number(o.sisa) || 0}"
    data-pelanggan="${esc(o.pelanggan || '')}"
    data-action="${esc(String(action).replace(':id', o.id))}"
    title="${esc(o.title || 'Tandai lunas / catat pembayaran')}"
    aria-label="${esc(o.title || 'Tandai lunas')}">${o.ico === false ? esc(o.label || 'Tandai Lunas') : icon('check', 15)}</button>`;
}

function actions(res, detailHref, editHref, delAction, delId, csrf, extra = '') {
  const base = res.locals.base;
  const btn = (href, ico, title) => `<a class="act" href="${esc(base + href)}" title="${title}" aria-label="${title}">${icon(ico, 15)}</a>`;
  const del = delAction ? `<form method="post" action="${esc(base + delAction)}" class="inline" data-confirm="Yakin hapus data ini? Tindakan tidak bisa dibatalkan.">
    <input type="hidden" name="_csrf" value="${esc(csrf || '')}"><input type="hidden" name="id" value="${esc(delId)}">
    <button class="act danger" type="submit" title="Hapus" aria-label="Hapus">${icon('trash', 15)}</button></form>` : '';
  return `<div class="acts">${detailHref ? btn(detailHref, 'eye', 'Detail') : ''}${editHref ? btn(editHref, 'edit', 'Edit') : ''}${extra}${del}</div>`;
}

/**
 * **Modal “Kirim WhatsApp” generik** — dipakai di Data Pelanggan, Daftar
 * Layanan, Berhenti Langganan, Isolir, dan Monitoring Pelanggan.
 *
 * Tombol pemicunya cukup membawa atribut:
 *   data-wa-kirim  data-entitas="pelanggan|layanan|berhenti|isolir"
 *   data-id="<id>" data-nama="…" data-nomor="…" data-kembali="/admin/…"
 *
 * Isi pesan dipratinjau lewat `GET /admin/api/kirim-wa/preview` sehingga yang
 * dilihat admin = persis pesan yang akan dikirim (variabel sudah diganti).
 * Template & tujuan diambil dari pengaturan Template Pesan (bukan hardcode).
 *
 * @param {object} res response Express (untuk csrf & base)
 * @param {{templates?:Array, tujuan?:Array, entitas?:string}} [opsi]
 */
function modalKirimWa(res, opsi = {}) {
  const base = (res && res.locals && res.locals.base) || '';
  const csrf = (res && res.locals && res.locals.csrf) || '';
  let templates = opsi.templates;
  let tujuan = opsi.tujuan;
  if (!Array.isArray(templates)) {
    try { templates = require('./db').db.prepare('SELECT kode, nama FROM wa_template WHERE aktif = 1 ORDER BY id').all(); }
    catch (e) { templates = []; }
  }
  if (!Array.isArray(tujuan)) {
    try { tujuan = require('./db').db.prepare('SELECT kode, nama FROM wa_tujuan WHERE aktif = 1 ORDER BY urutan, kode').all(); }
    catch (e) { tujuan = []; }
  }
  return `<dialog class="modal" id="modal-kirim-wa" aria-labelledby="judul-kirim-wa">
    <form method="post" action="${esc(base)}/admin/kirim-wa" id="form-kirim-wa">
      <input type="hidden" name="_csrf" value="${esc(csrf)}">
      <input type="hidden" name="entitas" id="f-wa-entitas" value="">
      <input type="hidden" name="id" id="f-wa-id" value="">
      <input type="hidden" name="kembali" id="f-wa-kembali" value="">
      <header class="modal-head">
        <h2 id="judul-kirim-wa">${icon('send', 16)} Kirim Pesan WhatsApp</h2>
        <button class="icon-btn" type="button" data-close-modal aria-label="Tutup">${icon('x', 16)}</button>
      </header>
      <div class="modal-body">
        <p class="small muted" id="wa-kirim-info">—</p>
        <div class="stack">
          ${fld('Template pesan', `<select class="input" name="template" id="f-wa-tpl" required>
            ${templates.length
    ? templates.map(t => `<option value="${esc(t.kode)}">${esc(t.nama)} (${esc(t.kode)})</option>`).join('')
    : '<option value="">— belum ada template aktif —</option>'}
          </select>`, 'Isi pesan mengikuti template ini — <a href="' + esc(base) + '/admin/integrasi/whatsapp/template">edit template</a>.')}
          ${fld('Tujuan grup', `<select class="input" name="tujuan" id="f-wa-tujuan">
            ${tujuan.length
    ? tujuan.map(t => `<option value="${esc(t.kode)}"${t.kode === 'gangguan' ? ' selected' : ''}>${esc(t.nama)}</option>`).join('')
    : ''}
            <option value="tidak">— tidak kirim ke grup —</option>
          </select>`, 'Grup mengikuti <strong>Tujuan</strong> yang disetel di Template Pesan.')}
          ${fldRaw('Kirim juga ke nomor', `<div class="stack" style="gap:6px">
            <label class="chk"><input type="checkbox" name="ke_pelanggan" value="1" id="f-wa-ke-pelanggan"><span id="wa-kirim-nomor">Nomor pelanggan</span></label>
            <input class="input" name="nomor" id="f-wa-nomor" placeholder="Nomor tambahan (opsional)" autocomplete="off" inputmode="tel">
          </div>`, '')}
          <div class="fld full">
            <span class="fld-label">Pratinjau pesan (persis yang akan dikirim)</span>
            <div class="sub-box" id="wa-kirim-preview" style="white-space:pre-wrap;font-size:12.5px;line-height:1.55;min-height:70px">—</div>
          </div>
        </div>
      </div>
      <footer class="modal-foot">
        <button class="btn btn-ghost" type="button" data-close-modal>Batal</button>
        <button class="btn btn-primary" type="submit">${icon('send', 16)} Kirim pesan</button>
      </footer>
    </form>
  </dialog>`;
}

module.exports = {
  esc, rp, num, tgl, tglPanjang, waktu, jam, periodeLabel, periodeSekarang, tanggalISO, today, jatuhTempoDefault,
  selisihHari, angkaRomawiBulan, icon, badge, statusTagihan, statusTiket, prioritasBadge, statusLayanan,
  layoutAdmin, layoutPublic, themeInit, themeToggle, flashHtml, page403, card, statCard, emptyState, alertInfo, widgetLiveChat, setting, logoBilling, logoMerek, kopInvoice,
  fld, fldRaw, input, select, cariSelect, textarea, checkbox, lokasi, modalLunas, tombolLunas, modalKirimWa, pager, tabel, toolbar, tabs, actions, tombolSinkron, NAV, BULAN, BULAN_SINGKAT
};

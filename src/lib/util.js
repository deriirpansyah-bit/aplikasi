'use strict';

const { db } = require('../db');

/** Paginasi dari query string. */
function pageInfo(query, per = 20) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const size = Math.min(200, Math.max(5, parseInt(query.per, 10) || per));
  return { page, size, offset: (page - 1) * size };
}

function between(query, field = 'tanggal') {
  const where = [];
  const params = [];
  if (query.dari) { where.push(`${field} >= ?`); params.push(query.dari); }
  if (query.sampai) { where.push(`${field} <= ?`); params.push(query.sampai); }
  return { sql: where.length ? ' AND ' + where.join(' AND ') : '', params };
}

/** Escape CSV + kirim sebagai unduhan. */
function csv(res, filename, headers, rows) {
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    return /[",;\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [headers.map(cell).join(';')];
  for (const row of rows) lines.push(row.map(cell).join(';'));
  const body = '\uFEFF' + lines.join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/[^\w.\-]/g, '_')}"`);
  res.send(body);
}

function template(str, vars) {
  return String(str || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key) => {
    const val = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), vars);
    return val == null ? m : String(val);
  });
}

function toInt(v, fallback = 0) {
  const n = parseInt(String(v == null ? '' : v).replace(/[^\d-]/g, ''), 10);
  return Number.isNaN(n) ? fallback : n;
}

function toNum(v, fallback = 0) {
  const n = parseFloat(String(v == null ? '' : v).replace(',', '.').replace(/[^\d.-]/g, ''));
  return Number.isNaN(n) ? fallback : n;
}

/** Uang desimal dari vendor (mis. "210038.00", "1.234.567,89") → angka. */
function uang(v) {
  let s = String(v == null ? '' : v).replace(/[^\d.,-]/g, '').trim();
  if (!s || !/\d/.test(s)) return 0;
  const koma = s.lastIndexOf(',');
  const titik = s.lastIndexOf('.');
  if (koma > -1 && titik > -1) {
    s = koma > titik ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (koma > -1) {
    const bag = s.split(',');
    s = bag.length === 2 && bag[1].length !== 3 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if (titik > -1) {
    const bag = s.split('.');
    if (bag.length > 2) s = s.replace(/\./g, '');
    else if (bag[1].length === 3 && bag[0].replace('-', '').length <= 3) s = s.replace('.', '');
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

/** Uang dibulatkan ke rupiah bulat (nominal disimpan sebagai INTEGER). */
function toRupiah(v) { return Math.round(uang(v)); }

function slugify(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}

function logIntegrasi(layanan, aksi, status, pesan, ref, durasi) {
  try {
    db.prepare(`INSERT INTO log_integrasi (layanan, aksi, status, pesan, ref, durasi_ms, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(layanan, aksi, status, String(pesan || '').slice(0, 900), ref || '', durasi || 0, new Date().toISOString());
  } catch (e) { /* diabaikan */ }
}

function money(n) { return Math.round(Number(n) || 0); }

function isoNow() { return new Date().toISOString(); }

function periodAdd(periode, months = 1) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  if (!m) return periode;
  let y = parseInt(m[1], 10);
  let mo = parseInt(m[2], 10) + months;
  while (mo > 12) { mo -= 12; y += 1; }
  while (mo < 1) { mo += 12; y -= 1; }
  return `${y}-${String(mo).padStart(2, '0')}`;
}

function dueDate(periode, day) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  if (!m) return new Date().toISOString().slice(0, 10);
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const last = new Date(y, mo, 0).getDate();
  const d = Math.min(Math.max(1, parseInt(day, 10) || 10), last);
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

module.exports = { pageInfo, between, csv, template, toInt, toNum, uang, toRupiah, slugify, logIntegrasi, money, isoNow, periodAdd, dueDate };

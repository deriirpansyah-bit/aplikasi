'use strict';

/**
 * QRIS dinamis dari payload QRIS statis milik merchant.
 * Payload statis disalin dari aplikasi bank / e-wallet, lalu nominal
 * disisipkan pada tag 54 dan checksum CRC16 dihitung ulang.
 * Gambar QR dibuat lokal memakai pustaka `qrcode` (tanpa layanan luar).
 */

const QRCode = require('qrcode');

function parseTLV(payload) {
  const out = [];
  let i = 0;
  while (i + 4 <= payload.length) {
    const tag = payload.slice(i, i + 2);
    const len = parseInt(payload.slice(i + 2, i + 4), 10);
    if (Number.isNaN(len) || i + 4 + len > payload.length) break;
    out.push({ tag, len, value: payload.slice(i + 4, i + 4 + len) });
    i += 4 + len;
  }
  return out;
}

function buildTLV(items) {
  return items.map(it => {
    const val = String(it.value);
    return `${it.tag}${String(val.length).padStart(2, '0')}${val}`;
  }).join('');
}

function crc16(str) {
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Apakah string terlihat seperti payload QRIS EMVCo. */
function looksValid(payload) {
  const p = String(payload || '').trim();
  return p.length > 40 && p.startsWith('000201') && p.includes('5802ID') && /6304[0-9A-F]{4}$/i.test(p);
}

/**
 * Sisipkan nominal ke payload QRIS statis.
 * @param {string} staticPayload payload dari bank
 * @param {number} amount nominal rupiah (integer)
 */
function dynamic(staticPayload, amount) {
  const raw = String(staticPayload || '').replace(/\s+/g, '');
  if (!looksValid(raw)) throw new Error('Payload QRIS tidak valid. Tempel ulang string QRIS statis dari bank (harus diawali 000201 dan diakhiri 6304…).');
  const items = parseTLV(raw).filter(it => it.tag !== '54' && it.tag !== '63');
  // tag 01: 11 = statis, 12 = dinamis
  const idx = items.findIndex(it => it.tag === '01');
  if (idx >= 0) items[idx].value = '12'; else items.unshift({ tag: '01', value: '12' });
  if (amount && Number(amount) > 0) {
    items.push({ tag: '54', value: String(Math.round(Number(amount))) });
  }
  const body = buildTLV(items) + '6304';
  return body + crc16(body);
}

async function dataUrl(payload, size = 320) {
  return QRCode.toDataURL(payload, { errorCorrectionLevel: 'M', margin: 2, width: size });
}

module.exports = { dynamic, dataUrl, crc16, parseTLV, buildTLV, looksValid };

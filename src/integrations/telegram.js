'use strict';

const { tracked, errorMessage } = require('../lib/http');
const { getSetting } = require('../db');

/* Base API bisa dialihkan HANYA lewat env `TELEGRAM_API_BASE` (dipakai
   pengujian otomatis) — tidak pernah diisi dari input pengguna. */
const API = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');

function cfg() {
  return { token: getSetting('telegram.bot_token'), chatId: getSetting('telegram.chat_id') };
}

async function test() {
  const c = cfg();
  if (!c.token) return { ok: false, message: 'Bot token Telegram belum diisi.' };
  const res = await tracked('telegram', 'getMe', `${API}/bot${c.token}/getMe`, {});
  if (!res.ok) return { ok: false, message: errorMessage(res, 'Token Telegram tidak valid') };
  const bot = (res.data && res.data.result) || {};
  return { ok: true, message: `Terhubung ke bot @${bot.username || '-'} (${bot.first_name || ''})`, bot };
}

async function send(message, chatId) {
  const c = cfg();
  const target = chatId || c.chatId;
  if (!c.token) return { ok: false, message: 'Bot token Telegram belum diisi.' };
  if (!target) return { ok: false, message: 'Chat ID Telegram belum diisi.' };
  const res = await tracked('telegram', `sendMessage ${target}`, `${API}/bot${c.token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: target, text: message, parse_mode: 'HTML', disable_web_page_preview: true }),
    ref: target
  });
  if (!res.ok || (res.data && res.data.ok === false)) return { ok: false, message: errorMessage(res, 'Gagal kirim Telegram'), raw: res.data };
  return { ok: true, message: 'Pesan Telegram terkirim.', raw: res.data };
}

/**
 * Kirim **dokumen** (mis. hasil export konfigurasi router `.rsc`) ke chat
 * Telegram. Memakai multipart/form-data (Node 18+ punya FormData & Blob), jadi
 * file benar-benar sampai ke chat pemilik bot — bukan hanya teks ringkasan.
 *
 * @param {{nama:string, isi:string|Buffer, caption?:string, chatId?:string}} data
 */
async function sendDocument(data = {}) {
  const c = cfg();
  const target = data.chatId || c.chatId;
  if (!c.token) return { ok: false, message: 'Bot token Telegram belum diisi.' };
  if (!target) return { ok: false, message: 'Chat ID Telegram belum diisi.' };
  const isi = data.isi;
  if (isi == null) return { ok: false, message: 'Isi dokumen kosong.' };
  try {
    const form = new FormData();
    form.append('chat_id', String(target));
    if (data.caption) form.append('caption', String(data.caption).slice(0, 900));
    const buf = Buffer.isBuffer(isi) ? isi : Buffer.from(String(isi), 'utf8');
    form.append('document', new Blob([buf]), String(data.nama || 'dokumen.txt'));
    const res = await fetch(`${API}/bot${c.token}/sendDocument`, {
      method: 'POST', body: form, signal: AbortSignal.timeout(20000)
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) {
      require('../lib/util').logIntegrasi('telegram', 'sendDocument', 'gagal',
        String((json && json.description) || `HTTP ${res.status}`), String(data.nama || ''), 0);
      return { ok: false, message: (json && json.description) || `Telegram menolak dokumen (HTTP ${res.status})` };
    }
    require('../lib/util').logIntegrasi('telegram', 'sendDocument', 'ok',
      `${data.nama || 'dokumen'} terkirim ke ${target}`, String(data.nama || ''), 0);
    return { ok: true, message: 'Dokumen terkirim ke Telegram.', hasil: json.result };
  } catch (err) {
    require('../lib/util').logIntegrasi('telegram', 'sendDocument', 'gagal', err.message, String(data.nama || ''), 0);
    return { ok: false, message: 'Gagal kirim dokumen Telegram: ' + err.message };
  }
}

module.exports = { test, send, sendDocument };

'use strict';

const nodemailer = require('nodemailer');
const { getSetting } = require('../db');
const { logIntegrasi } = require('../lib/util');

function cfg() {
  return {
    host: getSetting('email.host'),
    port: Number(getSetting('email.port', '587')) || 587,
    secure: getSetting('email.secure') === '1',
    user: getSetting('email.user'),
    pass: getSetting('email.pass'),
    from: getSetting('email.from') || getSetting('email.user')
  };
}

function transport() {
  const c = cfg();
  if (!c.host) return null;
  return nodemailer.createTransport({
    host: c.host, port: c.port, secure: c.secure,
    auth: c.user ? { user: c.user, pass: c.pass } : undefined,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    tls: { rejectUnauthorized: false }
  });
}

async function test() {
  const t = transport();
  if (!t) return { ok: false, message: 'Host SMTP belum diisi.' };
  const started = Date.now();
  try {
    await t.verify();
    logIntegrasi('email', 'verify SMTP', 'ok', cfg().host, '', Date.now() - started);
    return { ok: true, message: `Koneksi SMTP ${cfg().host}:${cfg().port} berhasil.` };
  } catch (err) {
    logIntegrasi('email', 'verify SMTP', 'gagal', err.message, cfg().host, Date.now() - started);
    return { ok: false, message: 'SMTP gagal: ' + err.message };
  }
}

async function send(to, subject, html) {
  const t = transport();
  if (!t) return { ok: false, message: 'SMTP belum dikonfigurasi.' };
  const started = Date.now();
  try {
    const info = await t.sendMail({ from: cfg().from, to, subject, html });
    logIntegrasi('email', `kirim ${to}`, 'ok', info.messageId || '', to, Date.now() - started);
    return { ok: true, message: 'Email terkirim.', id: info.messageId };
  } catch (err) {
    logIntegrasi('email', `kirim ${to}`, 'gagal', err.message, to, Date.now() - started);
    return { ok: false, message: 'Gagal kirim email: ' + err.message };
  }
}

module.exports = { test, send, cfg };

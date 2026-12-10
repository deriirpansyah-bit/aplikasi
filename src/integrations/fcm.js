'use strict';

/**
 * Firebase Cloud Messaging (HTTP v1) dengan service account JSON nyata.
 * Token OAuth2 diambil dari google oauth2 endpoint memakai JWT RS256.
 */

const crypto = require('crypto');
const { getSetting } = require('../db');
const { tracked, errorMessage } = require('../lib/http');
const { logIntegrasi } = require('../lib/util');

function serviceAccount() {
  const raw = getSetting('fcm.service_account');
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj.client_email || !obj.private_key) return null;
    return obj;
  } catch (err) {
    return null;
  }
}

function base64url(input) {
  return Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = signer.sign(sa.private_key.replace(/\\n/g, '\n'));
  const assertion = `${header}.${claim}.${base64url(signature)}`;
  const res = await tracked('fcm', 'oauth2 token', 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${encodeURIComponent(assertion)}`
  });
  if (!res.ok || !res.data || !res.data.access_token) {
    throw new Error(errorMessage(res, 'Gagal memperoleh access token FCM'));
  }
  return res.data.access_token;
}

async function send(token, title, body, data = {}) {
  const sa = serviceAccount();
  const projectId = getSetting('fcm.project_id') || (sa && sa.project_id);
  if (!sa || !projectId) return { ok: false, message: 'FCM belum dikonfigurasi (service account + project ID).' };
  try {
    const access = await accessToken(sa);
    const res = await tracked('fcm', `kirim ${token.slice(0, 12)}…`, `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token, notification: { title, body }, data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])) } })
    });
    if (!res.ok) return { ok: false, message: errorMessage(res, 'Gagal kirim FCM') };
    return { ok: true, message: 'Notifikasi push terkirim.', id: res.data && res.data.name };
  } catch (err) {
    logIntegrasi('fcm', 'kirim', 'gagal', err.message, '', 0);
    return { ok: false, message: err.message };
  }
}

async function test() {
  const sa = serviceAccount();
  if (!sa) return { ok: false, message: 'Service account JSON belum diisi atau tidak valid.' };
  try {
    await accessToken(sa);
    return { ok: true, message: `Kredensial FCM valid untuk project ${getSetting('fcm.project_id') || sa.project_id}.` };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

module.exports = { send, test, serviceAccount };

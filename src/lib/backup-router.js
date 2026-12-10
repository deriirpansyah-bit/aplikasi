'use strict';

/**
 * **Backup konfigurasi router (Mikrotik)** — otomatis & manual.
 *
 * Konfigurasi dibaca dari perangkat lewat `mikrotik.exportConfig()`:
 *   • mode REST  → `/rest/export` → disimpan sebagai `.rsc` di server,
 *   • mode API   → perintah `/export`; bila router tidak mengembalikan isi,
 *     dibuat backup biner DI ROUTER dan aplikasi melaporkannya apa adanya.
 *
 * File `.rsc` juga bisa dikirim ke chat Telegram pemilik aplikasi
 * (`backup.router_telegram`) agar ada salinan di luar server.
 *
 * Tidak ada klaim palsu: setiap router dicatat per-status (ok/gagal) dengan
 * pesan asli dari perangkat.
 */

const fs = require('fs');
const path = require('path');
const { db, DATA_DIR, getSetting, setSetting, nowISO } = require('../db');
const mikrotik = require('../integrations/mikrotik');
const util = require('./util');

function folder() {
  const dir = path.join(DATA_DIR, 'backups', 'router');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function setelan() {
  return {
    aktif: String(getSetting('backup.router_aktif', '0')) === '1',
    intervalJam: Math.min(720, Math.max(1, Number(getSetting('backup.router_interval_jam', '24')) || 24)),
    maks: Math.min(60, Math.max(1, Number(getSetting('backup.router_maks', '7')) || 7)),
    telegram: String(getSetting('backup.router_telegram', '1')) === '1',
    router: String(getSetting('backup.router_id', '') || ''),
    terakhir: getSetting('backup.router_terakhir', ''),
    pesan: getSetting('backup.router_pesan', '')
  };
}

function jatuhTempo(s = setelan()) {
  if (!s.terakhir) return true;
  const lewat = (Date.now() - new Date(s.terakhir).getTime()) / 3600000;
  return !Number.isFinite(lewat) || lewat >= s.intervalJam;
}

function daftar() {
  try {
    const dir = folder();
    return fs.readdirSync(dir)
      .filter(f => /^router-.*\.(rsc|json|txt)$/.test(f))
      .map(f => {
        const st = fs.statSync(path.join(dir, f));
        return { nama: f, ukuran: st.size, waktu: st.mtime.toISOString() };
      })
      .sort((a, b) => (a.waktu < b.waktu ? 1 : -1));
  } catch (err) {
    return [];
  }
}

function bersihkan(maksimal) {
  for (const f of daftar().slice(maksimal)) {
    try { fs.unlinkSync(path.join(folder(), f.nama)); } catch (e) { /* diabaikan */ }
  }
}

/** Router yang ikut dibackup (semua aktif, atau satu id bila dipilih admin). */
function daftarRouter(s = setelan()) {
  if (s.router) {
    const satu = db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(Number(s.router) || 0);
    if (satu) return [satu];
  }
  return db.prepare('SELECT * FROM mikrotik WHERE aktif = 1 ORDER BY id').all();
}

/**
 * Jalankan backup untuk satu/semua router.
 * @param {{aktor?:string, id?:number, paksa?:boolean}} opsi
 */
async function jalankan(opsi = {}) {
  const s = setelan();
  const daftarDev = opsi.id
    ? [db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(Number(opsi.id) || 0)].filter(Boolean)
    : daftarRouter(s);
  if (!daftarDev.length) {
    return { ok: false, message: 'Belum ada router aktif yang bisa dibackup.', hasil: [] };
  }
  const aktor = String(opsi.aktor || 'sistem');
  const hasil = [];
  let berkas = 0;
  for (const dev of daftarDev) {
    const label = String(dev.nama || dev.host || `router-${dev.id}`).replace(/[^\w.-]/g, '_');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    try {
      const out = await mikrotik.exportConfig(dev, { nama: `router-${label}-${stamp}` });
      const catat = {
        router_id: dev.id, nama: dev.nama || '', host: dev.host || '',
        ok: !!out.ok, metode: out.metode || '', namaFile: out.namaFile || '',
        byte: Number(out.byte) || 0, message: out.message || ''
      };
      if (out.ok && out.teks) {
        const nama = `router-${label}-${stamp}.rsc`;
        fs.writeFileSync(path.join(folder(), nama), out.teks, 'utf8');
        catat.namaFile = nama;
        catat.byte = Buffer.byteLength(out.teks);
        berkas++;
        if (s.telegram) {
          try {
            const tg = require('../integrations/telegram');
            const namaApp = getSetting('situs.nama', 'BillingNet');
            catat.telegram = await tg.sendDocument({
              nama,
              isi: out.teks,
              caption: `Backup konfigurasi router ${dev.nama || dev.host} (${namaApp}) · ${new Date().toLocaleString('id-ID')}`
            });
          } catch (err) { catat.telegram = { ok: false, message: err.message }; }
        }
      } else if (s.telegram && out.ok === false) {
        try {
          const tg = require('../integrations/telegram');
          catat.telegram = await tg.send(
            `<b>Backup router GAGAL</b>\nRouter: ${dev.nama || dev.host}\nAlasan: ${out.message || 'tanpa alasan'}`
          );
        } catch (err) { catat.telegram = { ok: false, message: err.message }; }
      }
      hasil.push(catat);
      util.logIntegrasi('backup', `router ${dev.nama || dev.host}`, out.ok ? 'ok' : 'gagal', out.message, catat.namaFile, 0);
    } catch (err) {
      hasil.push({ router_id: dev.id, nama: dev.nama || '', host: dev.host || '', ok: false, message: err.message });
      util.logIntegrasi('backup', `router ${dev.nama || dev.host}`, 'gagal', err.message, '', 0);
    }
  }
  bersihkan(s.maks);
  const berhasil = hasil.filter(h => h.ok).length;
  const pesan = `Backup router: ${berhasil}/${hasil.length} berhasil`
    + (berkas ? ` · ${berkas} file .rsc disimpan` : '')
    + ` · oleh ${aktor}.`;
  setSetting('backup.router_terakhir', nowISO());
  setSetting('backup.router_pesan', pesan);
  return { ok: berhasil > 0, berhasil, total: hasil.length, hasil, message: pesan };
}

/** Dipanggil penjadwal: hanya jalan bila aktif & interval terlewati. */
async function autoJalan() {
  const s = setelan();
  if (!s.aktif) return { ok: true, dilewati: true, message: 'Backup router otomatis nonaktif.' };
  if (!jatuhTempo(s)) return { ok: true, dilewati: true, message: `Belum waktunya (interval ${s.intervalJam} jam).` };
  return jalankan({ aktor: 'penjadwal' });
}

function ringkas() {
  const s = setelan();
  const semua = daftar();
  return {
    ...s,
    dipilih: s.router,
    jumlah: semua.length,
    totalByte: semua.reduce((n, f) => n + (Number(f.ukuran) || 0), 0),
    terbaru: semua[0] || null,
    daftar: semua,
    router: daftarRouter(s).map(r => ({ id: r.id, nama: r.nama, host: r.host, mode: r.mode }))
  };
}

module.exports = { folder, setelan, jatuhTempo, daftar, daftarRouter, jalankan, autoJalan, ringkas };

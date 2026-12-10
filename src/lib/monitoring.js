'use strict';

/**
 * Monitoring server / router Mikrotik.
 *
 * Tugasnya: memeriksa setiap router (`mikrotik`) yang aktif apakah benar-benar bisa
 * dihubungi. Bila **tidak terhubung**, kirim WhatsApp ke grup tujuan
 * `monitoring-server` memakai template `grup_monitoring_server`.
 *
 * Aturan penting (supaya tidak spam & tidak berbohong):
 *  - status hanya berubah dari hasil panggilan nyata (`mikrotik.test()`);
 *  - satu router hanya dikirimi peringatan bila statusnya **berubah** dari online
 *    ke offline, atau bila peringatan terakhir lebih dari `status_ulang_menit`;
 *  - saat router kembali online, dikirim pesan pemulihan (bila diaktifkan);
 *  - tanpa akun/grup WhatsApp, hasilnya jujur "gagal" dengan alasan.
 */

const { db, getSetting, setSetting, nowISO } = require('../db');
const notif = require('./notif');

const ULANG_MENIT_DEFAULT = 60;

function setelan() {
  return {
    aktif: String(getSetting('monitoring.aktif', '1')) === '1',
    intervalMenit: Math.max(1, parseInt(getSetting('monitoring.interval_menit', '10'), 10) || 10),
    ulangMenit: Math.max(5, parseInt(getSetting('monitoring.status_ulang_menit', String(ULANG_MENIT_DEFAULT)), 10) || ULANG_MENIT_DEFAULT)
  };
}

/** Daftar router yang dipantau (semua router aktif). */
function routerDipantau() {
  return db.prepare('SELECT * FROM mikrotik ORDER BY aktif DESC, nama').all();
}

/** Status terakhir yang kita ketahui (dari DB), tanpa memanggil router. */
function statusTerakhir() {
  return db.prepare(`SELECT id, nama, host, port, mode, aktif, status, checked_at, latency_ms,
      versi, uptime, terakhir_pesan, terakhir_wa_at
    FROM mikrotik ORDER BY aktif DESC, nama`).all();
}

/** Catat hasil pemeriksaan ke baris router (status nyata dari perangkat). */
function simpanStatus(routerId, ok, pesan) {
  db.prepare('UPDATE mikrotik SET status = ?, checked_at = ?, terakhir_pesan = ? WHERE id = ?')
    .run(ok ? 'online' : 'offline', nowISO(), String(pesan || '').slice(0, 300), routerId);
}

/**
 * Periksa semua router & kirim notifikasi bila perlu.
 * @param {{paksa?:boolean, oleh?:string}} [opsi]
 */
async function periksa(opsi = {}) {
  const s = setelan();
  if (!s.aktif && !opsi.paksa) {
    return { ok: false, dilewati: true, message: 'Monitoring server nonaktif (Pengaturan → Monitoring Server).', hasil: [] };
  }
  const mikrotik = require('../integrations/mikrotik');
  const hasil = [];
  let wa = 0;
  let gagalWa = 0;

  for (const r of routerDipantau()) {
    const statusLama = String(r.status || '');
    let out;
    try {
      out = await mikrotik.test(r);
    } catch (err) {
      out = { ok: false, message: 'Pemeriksaan gagal: ' + err.message };
    }
    const ok = !!(out && out.ok);
    simpanStatus(r.id, ok, out && out.message);

    const catatan = { id: r.id, nama: r.nama, host: r.host, port: r.port, sebelumnya: statusLama, sekarang: ok ? 'online' : 'offline', wa: '' };

    if (!ok) {
      const berubah = statusLama !== 'offline';
      const terakhir = r.terakhir_wa_at ? new Date(r.terakhir_wa_at).getTime() : 0;
      const lewat = Date.now() - terakhir > s.ulangMenit * 60 * 1000;
      if (getSetting('monitoring.wa_offline', '1') !== '1') {
        /* Peringatan offline dimatikan admin — status tetap diperbarui. */
      } else if (berubah || lewat || opsi.paksa) {
        let kirim;
        try {
          kirim = await notif.eventMonitoringServer({
            router: r, keadaan: 'offline', status: 'Router TIDAK TERHUBUNG',
            pesan: String((out && out.message) || 'Tidak bisa dihubungi.').slice(0, 200),
            offline_sejak: r.status === 'offline' ? String(r.terakhir_wa_at || '') : '',
            paksa: opsi.paksa
          });
        } catch (err) {
          kirim = { ok: false, message: err.message, terkirim: 0 };
        }
        catatan.wa = kirim.message || '';
        if (kirim.terkirim) wa += kirim.terkirim; else if (!kirim.dilewati) gagalWa++;
        db.prepare('UPDATE mikrotik SET terakhir_wa_at = ? WHERE id = ?').run(nowISO(), r.id);
      }
    } else if (statusLama === 'offline') {
      // Pulih: kirim kabar baik (bila template aktif).
      let kirim;
      try {
        /* Router KEMBALI terhubung → template terpisah (`router_online_grup`)
           yang bisa diedit admin. */
        kirim = await notif.eventMonitoringServer({
          router: r, keadaan: 'online', status: 'Router kembali TERHUBUNG',
          pesan: 'Koneksi router pulih.', paksa: false
        });
      } catch (err) {
        kirim = { ok: false, message: err.message, terkirim: 0 };
      }
      catatan.wa = kirim.message || '';
      if (kirim.terkirim) wa += kirim.terkirim;
    }
    hasil.push(catatan);
  }

  const offline = hasil.filter(h => h.sekarang === 'offline');
  const pesan = `${hasil.length} router diperiksa · ${offline.length} tidak terhubung`
    + (wa ? ` · WA ${wa} grup terkirim` : '')
    + (gagalWa ? ` · ${gagalWa} WA gagal` : '');
  setSetting('monitoring.terakhir_at', nowISO());
  setSetting('monitoring.terakhir_pesan', pesan);
  return { ok: true, message: pesan, hasil, offline: offline.map(h => h.nama), wa };
}

/** Ringkasan untuk halaman pengaturan. */
function ringkas() {
  const rows = statusTerakhir();
  const s = setelan();
  return {
    setelan: s,
    total: rows.length,
    online: rows.filter(r => r.status === 'online').length,
    offline: rows.filter(r => r.status === 'offline').length,
    belum: rows.filter(r => !r.status || r.status === 'belum').length,
    router: rows,
    terakhir_at: getSetting('monitoring.terakhir_at', ''),
    terakhir_pesan: getSetting('monitoring.terakhir_pesan', '')
  };
}

module.exports = { setelan, routerDipantau, statusTerakhir, simpanStatus, periksa, ringkas };

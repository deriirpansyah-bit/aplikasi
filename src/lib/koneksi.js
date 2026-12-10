'use strict';

/**
 * Cek koneksi pelanggan ke router + sampling traffic.
 *
 * Sumber data nyata:
 *  - `/ppp/active` (RouterOS API / REST) untuk sesi PPPoE: uptime, IP, caller-id (MAC),
 *    bytes-in / bytes-out.
 *  - `/ip/hotspot/active` untuk pelanggan mode hotspot.
 *
 * Laju (bps) dihitung dari selisih counter bytes antar sampel, bukan angka karangan.
 * Riwayat sampel disimpan di memori proses (ring buffer per layanan) supaya grafik
 * Live Traffic langsung punya data saat halaman dibuka.
 */

const { db, nowISO } = require('../db');
const mikrotik = require('../integrations/mikrotik');
const cache = require('../integrations/cache');

const MAKS_SAMPEL = 120;
const riwayat = new Map(); // layananId -> [{ t, rx, tx, rxBps, txBps }]

function ambilRiwayat(layananId) {
  return riwayat.get(String(layananId)) || [];
}

function simpanSampel(layananId, sampel) {
  const key = String(layananId);
  const list = riwayat.get(key) || [];
  list.push(sampel);
  while (list.length > MAKS_SAMPEL) list.shift();
  riwayat.set(key, list);
  return list;
}

function resetRiwayat(layananId) {
  if (layananId) riwayat.delete(String(layananId));
  else riwayat.clear();
}

/** Format uptime RouterOS ("1w2d3h4m5s") jadi teks Indonesia. */
function uptimeManusia(str) {
  const s = String(str || '');
  if (!s) return '';
  const pola = /(\d+)(w|d|h|m|s)/g;
  const nama = { w: 'mgg', d: 'hr', h: 'jm', m: 'mnt', s: 'dtk' };
  const bagian = [];
  let m;
  while ((m = pola.exec(s))) bagian.push(`${m[1]}${nama[m[2]] || m[2]}`);
  return bagian.length ? bagian.join(' ') : s;
}

/**
 * Cek koneksi satu layanan.
 * @param {object} layanan baris tabel layanan
 * @param {{force?:boolean}} opts force=true → abaikan cache router
 * @returns {Promise<object>}
 */
async function cek(layanan, opts = {}) {
  const hasil = {
    ok: false, online: false, status: 'unknown', keterangan: '',
    router: '', target: '', transport: '', mode: (layanan.mode_user || 'pppoe').toUpperCase(),
    user: layanan.pppoe_user || '', profile: layanan.profile_router || 'default',
    address: '', caller: '', uptime: '', uptimeTeks: '', bytesIn: 0, bytesOut: 0,
    rxBps: 0, txBps: 0, checkedAt: nowISO(), sumber: ''
  };

  if (!layanan.mikrotik_id) {
    hasil.status = 'tanpa-router';
    hasil.keterangan = 'Layanan ini belum dihubungkan ke router Mikrotik. Pilih router pada edit layanan.';
    return hasil;
  }
  const dev = db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(layanan.mikrotik_id);
  if (!dev) {
    hasil.status = 'tanpa-router';
    hasil.keterangan = 'Router yang tertaut sudah tidak ada di daftar perangkat.';
    return hasil;
  }
  const conn = mikrotik.describe(dev);
  hasil.router = dev.nama;
  hasil.target = conn.target;
  hasil.transport = conn.label;
  hasil.sumber = `Mikrotik ${dev.nama} (${conn.target})`;

  if (!layanan.pppoe_user) {
    hasil.status = 'tanpa-user';
    hasil.keterangan = `Layanan belum punya user ${hasil.mode === 'HOTSPOT' ? 'hotspot' : 'PPPoE'}, jadi tidak ada sesi yang bisa dicek.`;
    return hasil;
  }

  try {
    if (hasil.mode === 'HOTSPOT') {
      const aktif = await mikrotik.hotspotActive(dev);
      const sesi = aktif.find(h => String(h.user || h.name || '').toLowerCase() === String(layanan.pppoe_user).toLowerCase());
      if (sesi) {
        hasil.ok = true; hasil.online = true; hasil.status = 'online';
        hasil.address = sesi.address || '';
        hasil.caller = sesi['mac-address'] || '';
        hasil.uptime = sesi.uptime || '';
        hasil.uptimeTeks = uptimeManusia(sesi.uptime);
        hasil.bytesIn = Number(sesi['bytes-in'] || 0);
        hasil.bytesOut = Number(sesi['bytes-out'] || 0);
        hasil.keterangan = `Sesi hotspot aktif di ${dev.nama} · IP ${hasil.address || '-'} · uptime ${hasil.uptimeTeks || '-'}.`;
      } else {
        hasil.status = 'offline';
        hasil.keterangan = `User hotspot ${layanan.pppoe_user} tidak sedang aktif di ${dev.nama}. Periksa perangkat pelanggan atau status layanan.`;
      }
      return hasil;
    }

    const getActive = await cache.fetchCached(dev, 'active', () => mikrotik.pppActive(dev), { force: opts.force });
    const sesi = (getActive.data || []).find(s => String(s.name).toLowerCase() === String(layanan.pppoe_user).toLowerCase());
    hasil.dariCache = getActive.fromCache;
    hasil.cacheUmur = getActive.age;
    if (sesi) {
      hasil.ok = true; hasil.online = true; hasil.status = 'online';
      hasil.address = sesi.address || '';
      hasil.caller = sesi.caller || '';
      hasil.uptime = sesi.uptime || '';
      hasil.uptimeTeks = uptimeManusia(sesi.uptime);
      hasil.bytesIn = Number(sesi.bytesIn || 0);
      hasil.bytesOut = Number(sesi.bytesOut || 0);
      // RouterOS 7: /ppp/active tidak membawa byte counter → baca dari interface dinamis.
      if (!hasil.bytesIn && !hasil.bytesOut) {
        try {
          const itf = await mikrotik.interfaceTraffic(dev, layanan.pppoe_user);
          if (itf) {
            hasil.bytesIn = itf.rx;
            hasil.bytesOut = itf.tx;
            hasil.sumberCounter = `interface ${itf.name}`;
          }
        } catch (err) { hasil.sumberCounter = ''; }
      } else {
        hasil.sumberCounter = 'ppp/active';
      }
      hasil.keterangan = `Terhubung — sesi PPPoE ${sesi.name} aktif di ${dev.nama}`
        + (hasil.address ? ` · IP ${hasil.address}` : '')
        + (hasil.uptimeTeks ? ` · uptime ${hasil.uptimeTeks}` : '')
        + (hasil.sumberCounter ? ` · counter ${hasil.sumberCounter}` : '')
        + (getActive.fromCache ? ` (data cache ${Math.round(getActive.age)} detik)` : ' (dibaca langsung dari router)');
    } else {
      // Sesi tidak aktif: cek apakah secret-nya ada & dinonaktifkan (indikasi isolir/manual).
      let secret = null;
      try {
        const getSecret = await cache.fetchCached(dev, 'secret', () => mikrotik.pppSecrets(dev), { force: opts.force });
        secret = (getSecret.data || []).find(s => String(s.name).toLowerCase() === String(layanan.pppoe_user).toLowerCase());
      } catch (err) { secret = null; }
      hasil.status = 'offline';
      if (!secret) {
        hasil.keterangan = `User ${layanan.pppoe_user} tidak ada di router ${dev.nama}. Sinkronkan user dari halaman layanan.`;
      } else if (secret.disabled) {
        hasil.keterangan = `User ${layanan.pppoe_user} ada di router tetapi dinonaktifkan (disabled) — biasanya karena isolir atau dinonaktifkan manual.`;
      } else {
        hasil.keterangan = `User ${layanan.pppoe_user} aktif di router tetapi tidak ada sesi berjalan — perangkat pelanggan kemungkinan mati/terputus.`;
      }
    }
  } catch (err) {
    hasil.status = 'gagal';
    hasil.keterangan = `Gagal menghubungi ${dev.nama} (${conn.target}): ${err.message}`;
  }
  return hasil;
}

/**
 * Sampel traffic: kembalikan counter bytes + laju (bps) hasil selisih sampel sebelumnya.
 * @param {object} layanan
 * @param {{force?:boolean}} opts
 */
async function traffic(layanan, opts = {}) {
  // Counter bytes wajib dibaca langsung dari router (bukan cache) agar laju akurat.
  const cekHasil = await cek(layanan, { force: true });
  const sekarang = Date.now();
  const list = ambilRiwayat(layanan.id);
  const lalu = list.length ? list[list.length - 1] : null;
  let rxBps = 0;
  let txBps = 0;
  let jedaDetik = 0;
  if (lalu && cekHasil.online) {
    jedaDetik = (sekarang - lalu.t) / 1000;
    // Selisih hanya bermakna bila jeda wajar (< 5 menit) dan counter tidak mundur (router reboot/sesi baru).
    if (jedaDetik >= 1 && jedaDetik < 300) {
      const dRx = Math.max(0, cekHasil.bytesIn - lalu.rawRx);
      const dTx = Math.max(0, cekHasil.bytesOut - lalu.rawTx);
      if (dRx > 0) rxBps = Math.round((dRx * 8) / jedaDetik);
      if (dTx > 0) txBps = Math.round((dTx * 8) / jedaDetik);
    }
  }
  const sampel = {
    t: sekarang,
    label: new Date(sekarang).toISOString(),
    rxBps: rxBps, txBps: txBps,
    rawRx: cekHasil.bytesIn, rawTx: cekHasil.bytesOut
  };
  if (cekHasil.online) simpanSampel(layanan.id, sampel);
  const buffer = riwayat.get(String(layanan.id)) || [];
  return {
    ...cekHasil,
    rxBps, txBps,
    totalBps: rxBps + txBps,
    totalBytes: {
      rx: cekHasil.bytesIn, tx: cekHasil.bytesOut
    },
    update: new Date(sekarang).toISOString(),
    jedaDetik: Math.round(jedaDetik * 10) / 10,
    sampel: buffer.slice(-60).map(x => ({ t: x.t, rxBps: x.rxBps, txBps: x.txBps })),
    keterangan: cekHasil.online
      ? `${cekHasil.keterangan} · laju dihitung dari selisih counter jaringan (RX ${formatBytes(cekHasil.bytesIn)} / TX ${formatBytes(cekHasil.bytesOut)}).`
      : cekHasil.keterangan
  };
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 ** 3) return (v / 1024 ** 3).toFixed(2) + ' GB';
  if (v >= 1024 ** 2) return (v / 1024 ** 2).toFixed(1) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(1) + ' KB';
  return v + ' B';
}

/** Simpan hasil cek ke kolom layanan agar bisa ditampilkan tanpa memanggil router. */
function simpanStatus(layananId, hasil) {
  db.prepare('UPDATE layanan SET koneksi_status = ?, koneksi_at = ?, koneksi_pesan = ? WHERE id = ?')
    .run(hasil.status, nowISO(), String(hasil.keterangan || '').slice(0, 400), layananId);
}

/**
 * Alasan isolir untuk satu layanan — dihitung dari tagihan & pengaturan, bukan teks statis.
 */
function alasanIsolir(layanan) {
  const alasan = [];
  const tagihan = db.prepare(`SELECT * FROM tagihan WHERE layanan_id = ?
    ORDER BY jatuh_tempo`).all(layanan.id);
  const belum = tagihan.filter(t => ['belum', 'sebagian'].includes(t.status));
  const hariIni = new Date().toISOString().slice(0, 10);

  if (layanan.status === 'isolir') {
    alasan.push({ jenis: 'sudah', teks: 'Status layanan saat ini ISOLIR. Buka isolir setelah tagihan lunas.' });
  }
  /* Tanggal isolir memakai jadwal layanan (tanggal isolir tetap setiap bulan bila
     diisi, atau jatuh tempo + maks hari) — sama dengan penjadwal isolir. */
  const isolirLib = require('./isolir');
  for (const t of belum) {
    const telat = Math.floor((new Date(hariIni) - new Date(String(t.jatuh_tempo) + 'T00:00:00')) / 86400000);
    if (telat > 0) {
      const jadwal = isolirLib.tanggalIsolirLayanan(layanan, t.jatuh_tempo);
      const lewatIsolir = jadwal ? (isolirLib.selisihHari(jadwal) || 0) : 0;
      const statusJadwal = lewatIsolir > 0
        ? `sudah lewat ${lewatIsolir} hari`
        : (lewatIsolir === 0 ? 'jatuh HARI INI' : `${-lewatIsolir} hari lagi`);
      alasan.push({
        jenis: 'telat',
        teks: `Tagihan ${t.nomor} (${t.periode}) melewati jatuh tempo ${telat} hari — sisa ${require('../ui').rp(t.total - t.dibayar)}.`
          + (jadwal ? ` Tanggal isolir ${jadwal} (${statusJadwal}).` : '')
      });
    }
  }
  const siapIsolir = alasan.some(a => a.jenis === 'telat');
  if (!Number(layanan.auto_isolir)) {
    alasan.push({ jenis: 'info', teks: 'Auto isolir untuk layanan ini NONAKTIF — status tidak akan berubah otomatis.' });
  }
  if (layanan.status === 'nonaktif' || layanan.status === 'berhenti') {
    alasan.push({ jenis: 'info', teks: `Status layanan ${layanan.status} — tidak termasuk kandidat isolir otomatis.` });
  }
  if (layanan.koneksi_status && layanan.koneksi_status !== 'online') {
    alasan.push({ jenis: 'info', teks: `Cek koneksi terakhir: ${layanan.koneksi_pesan || layanan.koneksi_status}.` });
  }
  return {
    alasan,
    jumlahTelat: alasan.filter(a => a.jenis === 'telat').length,
    siapIsolir,
    belumLunas: belum.length,
    totalTunggakan: belum.reduce((s, t) => s + (t.total - t.dibayar), 0)
  };
}

module.exports = { cek, traffic, simpanStatus, alasanIsolir, ambilRiwayat, resetRiwayat, uptimeManusia };

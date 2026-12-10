'use strict';

/**
 * Sinkronisasi profil PPPoE setelah tagihan **LUNAS**.
 *
 * Kasus nyata yang diminta pemilik aplikasi:
 *   No. layanan `ckn00003`, paket “tes 10 Mbps”, router masih memakai profil
 *   `EXPIRED` (sisa isolir). Setelah invoice-nya **lunas**, secret di router harus
 *   otomatis kembali ke profil paket layanan (mis. `10 M`).
 *
 * Fungsi di sini:
 *   1. memastikan semua tagihan layanan benar-benar lunas (tanpa ini tidak menyentuh router);
 *   2. menentukan profil tujuan: `paket.profil_router` → `layanan.profile_router` →
 *      `layanan.profile_default` → `default` (tidak pernah memakai profil isolir);
 *   3. bila profil saat ini di router **sudah sama** → tidak melakukan apa pun
 *      (pesan jujur “sudah sesuai”);
 *   4. bila profil tujuan tidak ada di router → secret **tidak** dinonaktifkan dan
 *      pesan menyebut daftar profil yang tersedia (jangan diam-diam memutus layanan).
 *
 * Selalu idempoten & aman dipanggil berkali-kali.
 */

const { db, nowISO } = require('../db');
const isolir = require('./isolir');
const { putusSesiAman } = isolir;

/**
 * @param {number} layananId
 * @param {{actor?:string, paksa?:boolean}} [opsi]
 * @returns {Promise<{ok:boolean, dilewati?:boolean, message:string, profil?:string, dari?:string}>}
 */
async function sinkronProfilLunas(layananId, opsi = {}) {
  const id = Number(layananId) || 0;
  if (!id) return { ok: false, dilewati: true, message: 'Layanan tidak dikenal.' };
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(id);
  if (!l) return { ok: false, dilewati: true, message: 'Layanan tidak ditemukan.' };
  if (!l.mikrotik_id || !l.pppoe_user) {
    return { ok: false, dilewati: true, message: 'Layanan tanpa router / user PPPoE — profil tidak diubah.' };
  }

  // 1) Semua tagihan layanan harus lunas (kecuali dibatalkan).
  const belum = db.prepare(`SELECT COUNT(*) AS c FROM tagihan
    WHERE layanan_id = ? AND status IN ('belum','sebagian')`).get(l.id).c;
  if (belum) {
    return { ok: false, dilewati: true, message: `Masih ada ${belum} tagihan belum lunas — profil router tidak diubah.` };
  }

  const dev = db.prepare('SELECT * FROM mikrotik WHERE id = ?').get(l.mikrotik_id);
  if (!dev) return { ok: false, dilewati: true, message: 'Data router layanan tidak ditemukan.' };

  // 2) Profil tujuan = profil paket layanan (bukan profil isolir).
  const profil = isolir.profilLangganan(l);
  const profilIsolir = String(isolir.profilIsolir() || '').trim().toLowerCase();
  if (profilIsolir && String(profil).trim().toLowerCase() === profilIsolir) {
    return {
      ok: false, dilewati: true, profil,
      message: `Paket layanan belum punya profil router (masih “${profil}”). Isi Profil Mikrotik pada data paket agar bisa disinkronkan.`
    };
  }

  const mikrotik = require('../integrations/mikrotik');
  try {
    // 3) Baca secret saat ini; berhenti bila sudah sesuai.
    const secrets = await mikrotik.pppSecrets(dev).catch((err) => {
      throw new Error('tidak bisa membaca secret: ' + err.message);
    });
    const secret = (secrets || []).find(s => String(s.name || '').toLowerCase() === String(l.pppoe_user).toLowerCase());
    if (!secret) {
      const pesan = `User PPPoE ${l.pppoe_user} tidak ada di router ${dev.nama}.`;
      db.prepare('UPDATE layanan SET sinkron_at = ?, sinkron_pesan = ? WHERE id = ?').run(nowISO(), pesan, l.id);
      return { ok: false, message: pesan, profil };
    }
    const profilSekarang = String(secret.profile || '');
    const disabled = String(secret.disabled) === 'true' || secret.disabled === true;
    if (profilSekarang.toLowerCase() === String(profil).toLowerCase() && !disabled) {
      const pesan = `Profil router ${l.pppoe_user} sudah “${profilSekarang}” — tidak ada perubahan.`;
      db.prepare('UPDATE layanan SET sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?')
        .run('ok', nowISO(), pesan, l.id);
      return { ok: true, dilewati: true, profil, dari: profilSekarang, message: pesan };
    }

    // 4) Terapkan profil paket (aktifkan kembali user bila sempat dinonaktifkan).
    const profiles = await mikrotik.pppProfiles(dev).catch(() => []);
    if (Array.isArray(profiles) && profiles.length && !profiles.includes(profil)) {
      const pesan = `Profil “${profil}” tidak ada di router ${dev.nama}. Profil tersedia: `
        + `${profiles.slice(0, 8).join(', ')}${profiles.length > 8 ? '…' : ''}. Secret TIDAK diubah.`;
      db.prepare('UPDATE layanan SET sinkron_at = ?, sinkron_pesan = ? WHERE id = ?').run(nowISO(), pesan.slice(0, 300), l.id);
      return { ok: false, message: pesan, profil, dari: profilSekarang };
    }

    const out = await mikrotik.setProfileSecret(dev, { name: l.pppoe_user, profile: profil, disabled: false });
    // Sesi PPPoE yang sedang berjalan tetap memakai profil lama sampai reconnect,
    // jadi sesi diputus agar profil paket benar-benar dipakai kembali.
    const kick = out.ok ? await putusSesiAman(dev, l.pppoe_user) : '';
    const pesan = `Tagihan lunas → profil ${l.pppoe_user} diubah dari “${profilSekarang || '-'}” ke “${profil}”. ${out.message || ''}${kick}`.trim();
    db.prepare(`UPDATE layanan SET status = CASE WHEN status = 'isolir' THEN 'aktif' ELSE status END,
        profile_router = ?, sinkron_status = ?, sinkron_at = ?, sinkron_pesan = ? WHERE id = ?`)
      .run(profil, out.ok === false ? 'gagal' : 'ok', nowISO(), pesan.slice(0, 300), l.id);
    try {
      db.prepare(`INSERT INTO log_aktivitas (user_id, user_nama, aksi, entitas, entitas_id, detail, ip, created_at)
        VALUES (NULL, ?, 'sinkron profil lunas', 'layanan', ?, ?, '', ?)`)
        .run(opsi.actor || 'sistem', String(l.id), pesan, nowISO());
    } catch (e) { /* opsional */ }
    return { ok: out.ok !== false, profil, dari: profilSekarang, message: pesan };
  } catch (err) {
    const pesan = `Sinkron profil gagal: ${err.message}`;
    db.prepare('UPDATE layanan SET sinkron_at = ?, sinkron_pesan = ? WHERE id = ?').run(nowISO(), pesan.slice(0, 300), l.id);
    return { ok: false, message: pesan, profil };
  }
}

/**
 * Dipanggil dari semua jalur pembayaran (admin, webhook gateway, mutasi bank).
 * Hanya berjalan bila tagihan itu benar-benar lunas.
 */
async function setelahLunas(tagihanId, opsi = {}) {
  const t = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(Number(tagihanId) || 0);
  if (!t) return { ok: false, dilewati: true, message: 'Tagihan tidak ditemukan.' };
  if (t.status !== 'lunas') return { ok: false, dilewati: true, message: 'Tagihan belum lunas.' };
  return sinkronProfilLunas(t.layanan_id, opsi);
}

module.exports = { sinkronProfilLunas, setelahLunas };

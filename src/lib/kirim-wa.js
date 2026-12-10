'use strict';

/**
 * **Kirim WhatsApp dari dashboard mana pun** (Data Pelanggan, Daftar Layanan,
 * Berhenti Langganan, Isolir, Monitoring Pelanggan).
 *
 * Satu jalur untuk semua: admin memilih **template yang mau dikirim** (isi
 * template ditampilkan sebagai pratinjau yang dirender dengan data nyata) lalu
 * menentukan tujuan (grup dan/atau nomor pelanggan / nomor tambahan).
 *
 * Entitas yang didukung (`entitas`):
 *   • `pelanggan` → data pelanggan + layanan terakhir
 *   • `layanan`   → layanan + pelanggan
 *   • `berhenti`  → baris `berhenti_langganan`
 *   • `isolir`    → layanan yang berstatus isolir (data isolir)
 *
 * Semua konteks memakai `notif.konteksPelanggan()` sehingga variabel template
 * ({nama}, {id}, {paket}, {odp}, {olt}, {tunggakan}, …) terisi data nyata.
 */

const { db, getSetting } = require('../db');
const notif = require('./notif');

const ENTITAS = ['pelanggan', 'layanan', 'berhenti', 'isolir'];

function sah(entitas) {
  return ENTITAS.includes(String(entitas || ''));
}

/**
 * Ambil data satu entitas + konteks template.
 * @returns {{ok:boolean, message?:string, konteks?:object, label?:string,
 *            nomor?:string, kembali?:string, id?:number}}
 */
function ambil(entitas, id) {
  const e = String(entitas || '');
  const n = Number(id) || 0;
  if (!sah(e)) return { ok: false, message: 'Jenis data tidak dikenal.' };
  if (!n) return { ok: false, message: 'Data yang dipilih tidak valid.' };

  if (e === 'pelanggan') {
    const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(n);
    if (!p) return { ok: false, message: 'Pelanggan tidak ditemukan.' };
    const lay = db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l
      LEFT JOIN paket pk ON pk.id = l.paket_id WHERE l.pelanggan_id = ?
      ORDER BY CASE l.status WHEN 'aktif' THEN 0 WHEN 'isolir' THEN 1 ELSE 2 END, l.id LIMIT 1`).get(p.id);
    const ctx = notif.konteksPelanggan(p.id, lay ? lay.id : null);
    return {
      ok: true, id: p.id, konteks: ctx, nomor: p.telepon || '',
      label: `${p.kode} — ${p.nama}`, kembali: '/admin/pelanggan'
    };
  }

  if (e === 'layanan' || e === 'isolir') {
    const lay = db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l
      LEFT JOIN paket pk ON pk.id = l.paket_id WHERE l.id = ?`).get(n);
    if (!lay) return { ok: false, message: 'Layanan tidak ditemukan.' };
    if (e === 'isolir' && String(lay.status) !== 'isolir') {
      return { ok: false, message: `Layanan ${lay.kode} tidak berstatus isolir.` };
    }
    const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(lay.pelanggan_id) || {};
    const ctx = notif.konteksPelanggan(p.id || 0, lay.id);
    const tagihan = db.prepare(`SELECT * FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')
      ORDER BY jatuh_tempo`).all(lay.id);
    const tunggakan = tagihan.reduce((s, t) => s + Math.max(0, (Number(t.total) || 0) - (Number(t.dibayar) || 0)), 0);
    if (ctx.extra) {
      ctx.extra.tunggakan = tunggakan;
      ctx.extra.jumlahbulan = tagihan.length;
      ctx.extra.periode_tertunggak = tagihan.map(t => notif.labelPeriode(t.periode)).join(', ');
    }
    return {
      ok: true, id: lay.id, konteks: ctx, nomor: p.telepon || '',
      label: `${lay.kode} — ${p.nama || '-'}`,
      kembali: e === 'isolir' ? '/admin/isolir-pelanggan' : '/admin/layanan'
    };
  }

  /* berhenti langganan */
  const b = db.prepare('SELECT * FROM berhenti_langganan WHERE id = ?').get(n);
  if (!b) return { ok: false, message: 'Data berhenti langganan tidak ditemukan.' };
  const lay = b.layanan_id
    ? db.prepare('SELECT * FROM layanan WHERE id = ?').get(b.layanan_id)
    : db.prepare('SELECT * FROM layanan WHERE kode = ?').get(String(b.no_layanan || ''));
  const p = b.pelanggan_id
    ? db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(b.pelanggan_id)
    : db.prepare('SELECT * FROM pelanggan WHERE kode = ?').get(String(b.no_layanan || ''));
  const ctx = notif.konteksPelanggan(p ? p.id : 0, lay ? lay.id : null);
  ctx.pelanggan = { ...(ctx.pelanggan || {}), ...(p || {}), nama: b.nama || (p && p.nama) || '', telepon: b.no_wa || (p && p.telepon) || '' };
  ctx.extra = {
    ...(ctx.extra || {}),
    alasan: b.alasan || '', modem: b.modem_diambil || '', serial: b.serial_number || '',
    tanggal: b.tanggal || '', alamat: b.alamat || (p && p.alamat) || '',
    nowoc: b.no_layanan || (lay && lay.kode) || ''
  };
  return {
    ok: true, id: b.id, konteks: ctx, nomor: b.no_wa || '',
    label: `${b.no_layanan || '-'} — ${b.nama || '-'}`, kembali: '/admin/berhenti-langganan'
  };
}

/** Template aktif (untuk pilihan di modal). */
function templateAktif() {
  try {
    return db.prepare('SELECT kode, nama FROM wa_template WHERE aktif = 1 ORDER BY id').all();
  } catch (e) { return []; }
}

/** Tujuan grup aktif (untuk pilihan di modal). */
function tujuanAktif() {
  try {
    return db.prepare('SELECT kode, nama FROM wa_tujuan WHERE aktif = 1 ORDER BY urutan, kode').all();
  } catch (e) { return []; }
}

/** Render satu template dengan data entitas — untuk pratinjau. */
function pratinjau(entitas, id, kodeTpl) {
  const data = ambil(entitas, id);
  if (!data.ok) return data;
  const kode = String(kodeTpl || '').trim();
  if (!kode) return { ok: false, message: 'Template belum dipilih.' };
  const t = db.prepare('SELECT * FROM wa_template WHERE kode = ?').get(kode);
  if (!t) return { ok: false, message: `Template "${kode}" tidak ditemukan.` };
  if (!Number(t.aktif)) return { ok: false, message: `Template "${t.nama}" berstatus nonaktif.` };
  const isi = notif.bersihkanBarisKosong(notif.render(t.isi, notif.variabel(data.konteks)));
  return { ok: true, isi, nama: t.nama, kode: t.kode, label: data.label };
}

/**
 * Kirim pesan memakai template terpilih.
 * @param {{entitas:string, id:number, template:string, tujuan?:string,
 *          ke_pelanggan?:boolean|string, nomor?:string, ref?:string}} opsi
 */
async function kirim(opsi = {}) {
  const data = ambil(opsi.entitas, opsi.id);
  if (!data.ok) return data;
  const kode = String(opsi.template || '').trim();
  const t = kode ? db.prepare('SELECT * FROM wa_template WHERE kode = ?').get(kode) : null;
  if (!kode || !t) return { ok: false, message: 'Template pesan WhatsApp wajib dipilih.' };
  if (!Number(t.aktif)) return { ok: false, message: `Template "${t.nama}" berstatus nonaktif.` };

  const tujuan = String(opsi.tujuan || '').trim();
  const kePelanggan = opsi.ke_pelanggan === true || String(opsi.ke_pelanggan) === '1';
  const nomorTambahan = String(opsi.nomor || '').trim();
  const ref = String(opsi.ref || `wa-${opsi.entitas}-${data.id}-${Date.now()}`);
  const hasil = [];
  let terkirim = 0;

  if (tujuan && tujuan !== 'tidak') {
    const out = await notif.keGrup(kode, data.konteks, { ref: `${ref}-g`, tujuan, kejadian: `manual_${tujuan}`, paksa: true });
    hasil.push({ ke: `grup ${tujuan}`, ok: !!out.terkirim, message: out.message });
    terkirim += out.terkirim || 0;
  }
  const nomor = [
    kePelanggan ? String(data.nomor || '').trim() : '',
    nomorTambahan
  ].filter(Boolean);
  for (const n of nomor) {
    const out = await notif.keNomor(n, kode, data.konteks, {
      ref: `${ref}-${n}`, tujuanAkun: 'pengumuman', kejadian: 'manual_dashboard', paksa: true
    });
    hasil.push({ ke: n, ok: !!out.ok, message: out.message });
    if (out.ok) terkirim++;
  }
  if (!hasil.length) {
    return { ok: false, message: 'Pilih tujuan grup atau centang “kirim ke nomor pelanggan”.' };
  }
  const ringkas = hasil.map(h => `${h.ke}: ${h.ok ? 'terkirim' : 'gagal — ' + (h.message || '')}`).join(' · ');
  return {
    ok: terkirim > 0, terkirim, hasil, ringkas, label: data.label,
    kembali: data.kembali,
    message: terkirim ? `${data.label}: ${terkirim} pesan terkirim. ${ringkas}` : `Gagal mengirim. ${ringkas}`
  };
}

module.exports = { ENTITAS, sah, ambil, templateAktif, tujuanAktif, pratinjau, kirim };

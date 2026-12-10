// Uji permintaan pemilik aplikasi pada **Template Pesan WhatsApp**:
//
//  1. HAPUS 2 template: “Update Tiket Internal / Group Teknisi” (`tiket_grup`)
//     dan “Tiket Pasang Baru ke Grup” (`tiket_pasang_grup`), dan pesan grup
//     dialihkan ke template grup yang tersisa:
//       • grup gangguan   → “Laporan Gangguan dari Web” (`lapor_gangguan_grup`)
//       • grup pasang baru → “Pendaftaran Pasang Baru” (`pendaftar_baru_grup`)
//  2. HAPUS 8 variabel dari daftar: {package} {nopelanggan} {isolirdate} {phone}
//     {topic} {report} {ticketid} {createby}
//  3. GANTI NAMA 11 variabel: receiver→penerima, nowoc→id, remaining→sisa,
//     payment_url→pembayaran_url, payment_method→metode_pembayaran,
//     duedate→jatuh_tempo, isoldate→isolir, remark→keterangan,
//     dateestimation→estimasi, createdby→dibuat, eol→e.
//     NAMA LAMA TETAP DITERIMA saat render (tidak muncul di daftar) supaya
//     template & integrasi lama tidak rusak.
//
//   BC_DATA_DIR=…/.twb TEST_BASE=http://127.0.0.1:9040 node tests/wa-template-bersih.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:9040';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) { console.error('BC_DATA_DIR wajib diisi.'); process.exit(1); }

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

function client() {
  const jar = new Map();
  const ck = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(p, opts = {}) {
    const res = await fetch(BASE + p, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(ck() ? { Cookie: ck() } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
    return { status: res.status, text: await res.text(), loc: res.headers.get('location') || '' };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}

const DUA_TEMPLATE_HAPUS = ['tiket_grup', 'tiket_pasang_grup'];
const VARIABEL_HAPUS = ['package', 'nopelanggan', 'isolirdate', 'phone', 'topic', 'report', 'ticketid', 'createby'];
const GANTI_NAMA = {
  receiver: 'penerima',
  nowoc: 'id',
  remaining: 'sisa',
  payment_url: 'pembayaran_url',
  payment_method: 'metode_pembayaran',
  duedate: 'jatuh_tempo',
  isoldate: 'isolir',
  remark: 'keterangan',
  dateestimation: 'estimasi',
  createdby: 'dibuat',
  eol: 'e'
};

(async () => {
  const db = new Database(`${DATA_DIR}/billingnet.sqlite`);
  const notif = require('../src/lib/notif');
  const dbMod = require('../src/db');

  console.log('\n== 1) Dua template benar-benar dihapus ==');
  for (const kode of DUA_TEMPLATE_HAPUS) {
    ok(!db.prepare('SELECT kode FROM wa_template WHERE kode = ?').get(kode),
      `template ${kode} tidak ada lagi di database`);
  }
  ok(!dbMod.TEMPLATE_DEFAULT.some(t => t[0] === 'tiket_grup'),
    'template tiket_grup tidak ada di daftar bawaan (tidak muncul lagi saat reset)');
  ok(!dbMod.TEMPLATE_DEFAULT.some(t => t[0] === 'tiket_pasang_grup'),
    'template tiket_pasang_grup tidak ada di daftar bawaan');

  const c = client();
  let r = await c.req('/login');
  let tok = c.csrf(r.text);
  r = await c.post('/login', { _csrf: tok, username: 'admin', password: 'admin123' });
  ok(r.status === 302, 'login admin berhasil');
  r = await c.req('/admin/integrasi/whatsapp/template');
  const halaman = r.text;
  ok(r.status === 200, 'halaman Template Pesan terbuka', String(r.status));
  ok(!/Update Tiket Internal \/ Group Teknisi/.test(teks(halaman)), 'nama template “Update Tiket Internal / Group Teknisi” hilang dari halaman');
  ok(!/Tiket Pasang Baru ke Grup/.test(teks(halaman)), 'nama template “Tiket Pasang Baru ke Grup” hilang dari halaman');
  ok(/Laporan Gangguan dari Web/.test(teks(halaman)), 'template “Laporan Gangguan dari Web” tetap ada');
  ok(/Pendaftaran Pasang Baru/.test(teks(halaman)), 'template “Pendaftaran Pasang Baru” tetap ada');

  console.log('\n== 2) Pesan grup dialihkan ke template yang tersisa ==');
  const setelan = (k) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
    return row ? row.value : '';
  };
  const semuaAda = (kode) => !!db.prepare('SELECT kode FROM wa_template WHERE kode = ?').get(kode);
  /* Pemetaan tujuan FINAL setelah template per-tujuan (psb_* / gangguan_*):
     pesan grup gangguan → gangguan_grup, grup pasang baru → psb_grup. */
  const tujuan = {
    'wa.tpl.tiket_gangguan_grup': 'gangguan_grup',
    'wa.tpl.tiket_pasang_grup': 'psb_grup',
    'wa.tpl.pelanggan_baru_grup': 'psb_grup',
    'wa.tpl.tiket_pemasangan_grup': 'psb_grup',
    'wa.tpl.tiket_update': 'tiket_update'
  };
  for (const [kunci, harus] of Object.entries(tujuan)) {
    ok(setelan(kunci) === harus, `${kunci} → ${harus}`, setelan(kunci));
    ok(semuaAda(setelan(kunci)), `template tujuan ${setelan(kunci)} memang ada (pengiriman tidak berhenti)`);
  }
  /* Kejadian grup yang dulu memakai tiket_grup kini memakai template gangguan. */
  ok(notif.tplUntuk('tiket_gangguan_grup', 'gangguan_grup') === 'gangguan_grup',
    'kejadian Tiket Gangguan Baru (Grup) memakai template gangguan');
  ok(notif.tplUntuk('tiket_pasang_grup', 'psb_grup') === 'psb_grup',
    'kejadian Tiket Pasang Baru (Grup) memakai template pasang baru (grup)');
  /* Template yang tersisa tetap membawa informasi penting untuk grup pasang baru. */
  const isiPendaftar = db.prepare("SELECT isi FROM wa_template WHERE kode='pendaftar_baru_grup'").get().isi;
  ok(/\{odpterdekat\}/.test(isiPendaftar), 'template pendaftaran memuat ODP terdekat');
  ok(/\{biayaawal\}/.test(isiPendaftar), 'template pendaftaran memuat biaya awal');
  ok(/\{nama\}/.test(isiPendaftar) && /\{alamat\}/.test(isiPendaftar) && /\{nohp\}/.test(isiPendaftar),
    'template pendaftaran tetap memuat data pelanggan (nama/alamat/HP)');

  console.log('\n== 3) Variabel yang dihapus hilang dari daftar halaman ==');
  const daftarVar = [...halaman.matchAll(/data-var="\{([^}]+)\}"/g)].map(m => m[1]);
  ok(daftarVar.length > 40, 'daftar variabel dirender', String(daftarVar.length));
  for (const v of VARIABEL_HAPUS) {
    ok(!daftarVar.includes(v), `variabel {${v}} tidak lagi tampil di daftar`);
  }

  console.log('\n== 4) Variabel yang diganti nama tampil dengan nama baru ==');
  for (const [lama, baru] of Object.entries(GANTI_NAMA)) {
    ok(daftarVar.includes(baru), `variabel {${baru}} tampil di daftar (pengganti {${lama}})`);
    ok(!daftarVar.includes(lama), `variabel {${lama}} tidak lagi tampil di daftar`);
  }
  /* Label yang membingungkan sudah tidak ada lagi. */
  ok(!/sama dengan \{/.test(teks(halaman)), 'label “(sama dengan {…})” tidak ada lagi di daftar variabel');

  console.log('\n== 5) Nama baru terisi nilai nyata & nama lama tetap diterima ==');
  const v = notif.variabel({
    pelanggan: { nama: 'Rayyad', kode: '760002', telepon: '081200000000', alamat: 'Jl. Contoh 1' },
    layanan: { kode: 'lyn00001', alamat: 'Jl. Contoh 1' },
    tagihan: { nomor: 'INV/2026/0124', total: 165000, dibayar: 65000, jatuh_tempo: '2026-11-10', created_at: '2026-10-25T00:00:00.000Z' },
    tiket: {
      nomor: 'TKT/2026/0012', judul: 'Internet lambat', deskripsi: 'Lambat', status: 'ditugaskan',
      created_by: 'admin', sla_jam: 24, kendala: 'Butuh kabel', created_at: '2026-11-01T02:00:00.000Z'
    },
    extra: { payment_method: 'Transfer Bank', payment_url: 'https://contoh.id/invoice/x' }
  });
  ok(v.penerima === 'Rayyad', 'variabel {penerima} = nama penerima tagihan', v.penerima);
  ok(v.id === 'lyn00001', 'variabel {id} = no. layanan', v.id);
  ok(v.sisa === '100.000', 'variabel {sisa} = sisa tagihan', v.sisa);
  ok(/^https:\/\//.test(v.pembayaran_url), 'variabel {pembayaran_url} berisi URL pembayaran', String(v.pembayaran_url).slice(0, 40));
  ok(v.metode_pembayaran === 'Transfer Bank', 'variabel {metode_pembayaran} terisi', v.metode_pembayaran);
  ok(/10 November 2026/.test(v.jatuh_tempo), 'variabel {jatuh_tempo} = tanggal jatuh tempo', v.jatuh_tempo);
  ok(/2026/.test(v.isolir) && v.isolir.length > 6, 'variabel {isolir} = tanggal isolir', v.isolir);
  ok(v.keterangan === 'Butuh kabel', 'variabel {keterangan} = keterangan tiket', v.keterangan);
  ok(/2026/.test(v.estimasi), 'variabel {estimasi} = estimasi perbaikan', v.estimasi);
  ok(v.dibuat === 'admin', 'variabel {dibuat} = dibuat oleh', v.dibuat);
  ok(v.e === '\n', 'variabel {e} = baris baru');

  /* Kompatibilitas: nama lama tetap menghasilkan nilai yang sama. */
  const pasangan = Object.entries(GANTI_NAMA);
  for (const [lama, baru] of pasangan) {
    ok(v[lama] === v[baru], `nama lama {${lama}} tetap diterima & bernilai sama dengan {${baru}}`,
      `${JSON.stringify(v[lama])} vs ${JSON.stringify(v[baru])}`);
  }
  ok(notif.render('{nowoc}/{id}', v) === 'lyn00001/lyn00001', 'template lama ({nowoc}) & baru ({id}) sama-sama terisi');
  ok(notif.render('Halo {receiver}, sisa {remaining}', v) === 'Halo Rayyad, sisa 100.000',
    'template lama dengan {receiver} & {remaining} tetap terkirim benar');
  ok(notif.render('Isolir {isoldate} / {isolir}', v) === `Isolir ${v.isoldate} / ${v.isolir}`,
    'template lama {isoldate} tetap bekerja');
  ok(notif.render('A{e}B', v) === 'A\nB', 'nama baru {e} menghasilkan baris baru');

  console.log('\n== 6) Variabel yang dihapus dari daftar tetap diterima (template lama aman) ==');
  ok(v.package === v.paket, '{package} masih sama dengan {paket}', String(v.package));
  ok(v.nopelanggan === '760002', '{nopelanggan} masih terisi kode pelanggan', v.nopelanggan);
  ok(v.phone === v.nohp, '{phone} masih sama dengan {nohp}');
  ok(v.topic === v.topik, '{topic} masih sama dengan {topik}');
  ok(v.report === v.laporan, '{report} masih sama dengan {laporan}');
  ok(v.ticketid === 'TKT/2026/0012', '{ticketid} masih terisi nomor tiket', v.ticketid);
  ok(v.createby === v.createdby, '{createby} masih sama dengan {createdby}');
  ok(v.isolirdate === v.isoldate, '{isolirdate} masih sama dengan {isoldate}');

  console.log('\n== 7) Migrasi instalasi lama: pemetaan diperbaiki, template dihapus ==');
  /* Kembalikan keadaan seperti instalasi lama, lalu jalankan migrasi lagi. */
  db.prepare("INSERT OR REPLACE INTO wa_template (kode, nama, isi) VALUES ('tiket_grup','Update Tiket Internal / Group Teknisi','[TIKET {ticketid}] {topik}')").run();
  db.prepare("INSERT OR REPLACE INTO wa_template (kode, nama, isi) VALUES ('tiket_pasang_grup','Tiket Pasang Baru ke Grup','[PASANG BARU {ticketid}] {nama}')").run();
  db.prepare("UPDATE settings SET value='tiket_grup' WHERE key='wa.tpl.tiket_gangguan_grup'").run();
  db.prepare("UPDATE settings SET value='tiket_pasang_grup' WHERE key='wa.tpl.tiket_pasang_grup'").run();
  db.prepare("UPDATE settings SET value='tiket_pasang_grup' WHERE key='wa.tpl.pelanggan_baru_grup'").run();
  db.prepare("UPDATE settings SET value='tiket_grup' WHERE key='wa.tpl.tiket_update'").run();
  db.prepare("DELETE FROM settings WHERE key='migrasi.hapus_template_lama'").run();

  const hasil = dbMod.migrasiHapusTemplateLama();
  ok(hasil.dihapus === 2, 'migrasi menghapus 2 template lama', JSON.stringify(hasil));
  ok(hasil.dipetakan >= 4, 'migrasi memperbaiki pemetaan template kejadian', JSON.stringify(hasil));
  ok(!db.prepare("SELECT kode FROM wa_template WHERE kode='tiket_grup'").get(), 'tiket_grup terhapus oleh migrasi');
  ok(!db.prepare("SELECT kode FROM wa_template WHERE kode='tiket_pasang_grup'").get(), 'tiket_pasang_grup terhapus oleh migrasi');
  /* `migrasiHapusTemplateLama()` mengalihkan ke template grup yang tersisa.
     Setelah templat per-tujuan (psb_ dan gangguan_) ada, nilai finalnya bisa
     berupa gangguan_grup atau psb_grup — keduanya template grup yang benar. */
  const grupGangguan = ['lapor_gangguan_grup', 'gangguan_grup', 'gangguan_web'];
  const grupPasang = ['pendaftar_baru_grup', 'psb_grup', 'psb_web'];
  ok(grupGangguan.includes(setelan('wa.tpl.tiket_gangguan_grup')),
    'pemetaan grup gangguan diperbaiki ke template grup gangguan',
    setelan('wa.tpl.tiket_gangguan_grup'));
  ok(grupPasang.includes(setelan('wa.tpl.tiket_pasang_grup')),
    'pemetaan grup pasang baru diperbaiki ke template grup pasang baru',
    setelan('wa.tpl.tiket_pasang_grup'));
  ok(grupPasang.includes(setelan('wa.tpl.pelanggan_baru_grup')),
    'pemetaan pelanggan baru (grup) diperbaiki', setelan('wa.tpl.pelanggan_baru_grup'));
  ok(setelan('wa.tpl.tiket_update') === 'tiket_update',
    'pesan internal teknisi dialihkan ke template “Update / Proses Tiket”', setelan('wa.tpl.tiket_update'));
  const ulang = dbMod.migrasiHapusTemplateLama();
  ok(ulang.dihapus === 0 && ulang.dipetakan === 0, 'migrasi idempoten saat dijalankan lagi', JSON.stringify(ulang));

  console.log('\n== 8) Halaman Template Pesan tetap sehat setelah migrasi ==');
  r = await c.req('/admin/integrasi/whatsapp/template');
  ok(r.status === 200, 'halaman Template Pesan tetap terbuka', String(r.status));
  ok(!/Update Tiket Internal/.test(teks(r.text)), 'template lama tidak muncul lagi setelah migrasi');
  r = await c.req('/admin/integrasi/whatsapp/template?tpl=pendaftar_baru_grup');
  ok(/data-var="\{biayaawal\}"/.test(r.text), 'variabel {biayaawal} tetap ada di template pasang baru');

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });

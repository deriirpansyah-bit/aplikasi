// Uji menu **Promo** (diskon berjangka per paket layanan):
//   • program promo: nama, paket (dari Paket Layanan), durasi bulan, harga promo;
//   • penerapan: form Pelanggan Baru, form Edit Layanan, dan tombol “Terapkan” di
//     halaman Promo — semua memakai **tanggal mulai manual**;
//   • tagihan di dalam masa promo memakai HARGA PROMO, lalu **otomatis** kembali
//     ke harga normal paket setelah masa promo habis;
//   • promo_id tercatat di invoice + catatan “Harga promo …”;
//   • hentikan promo → tagihan berikutnya harga normal;
//   • validasi: harga promo harus < harga paket, nama promo unik, promo khusus paket.
//
//   BC_DATA_DIR=…/.tpromo TEST_BASE=http://127.0.0.1:7250 node tests/promo.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:7250';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;
const promoLib = require('../src/lib/promo.js');
const billing = require('../src/lib/billing.js');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

function client() {
  let cookie = '';
  async function req(path, opts = {}) {
    const res = await fetch(BASE + path, { ...opts, redirect: 'manual', headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      if (pair.startsWith('bc_sid=')) cookie = pair;
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const csrf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h) || [])[1] || '';
  const post = (p, d) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const rupiah = (n) => 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const bulanLalu = (n) => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const run = async () => {
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);

  /* ------------------------- siapkan paket Rp 154.000 + layanan normal */
  const paket = db.prepare('SELECT * FROM paket ORDER BY id LIMIT 1').get();
  db.prepare('UPDATE paket SET harga = 154000, nama = ? WHERE id = ?').run('Home 10 Mbps', paket.id);
  const paket2 = db.prepare('SELECT * FROM paket WHERE id <> ? ORDER BY id LIMIT 1').get(paket.id);

  /* ============================ 1) menu & halaman Promo ============================ */
  console.log('\n== 1) Menu Promo & halaman program promo ==');
  r = await c.req('/admin');
  ok(/href="\/admin\/promo"/.test(r.text), 'menu Promo ada di sidebar (Billing & Tagihan)');

  r = await c.req('/admin/promo');
  ok(r.status === 200, 'halaman Promo 200', String(r.status));
  ok(/Daftar Promo/.test(teks(r.text)), 'kartu “Daftar Promo” tampil');
  ok(/Tambah Promo/.test(teks(r.text)), 'form Tambah Promo tampil');
  ok(/name="nama"/.test(r.text), 'field Nama promo ada');
  ok(/name="paket_id"/.test(r.text), 'field Paket layanan ada');
  ok(/name="durasi_bulan"/.test(r.text), 'field Durasi promo (bulan) ada');
  ok(/name="harga_promo"/.test(r.text), 'field Harga promo per bulan ada');
  ok(new RegExp(`Home 10 Mbps — ${rupiah(154000)}/bulan`).test(teks(r.text)) || /Home 10 Mbps/.test(r.text),
    'pilihan paket menampilkan Paket Layanan + harga normalnya');
  ok(/Pratinjau harga/.test(teks(r.text)), 'pratinjau harga normal → promo → kembali normal');
  ok(/Terapkan Promo ke Layanan/.test(teks(r.text)), 'form “Terapkan Promo ke Layanan” ada');
  ok(/name="mulai"/.test(r.text), 'form penerapan punya Tanggal mulai promo (manual)');
  ok(/Promo/.test(teks(r.text)) && /promo\.js/.test(r.text), 'script promo.js dimuat');

  /* ============================ 2) tambah program promo ============================ */
  console.log('\n== 2) Tambah program “Promo 3 Bulan” ==');
  tok = c.csrf(r.text);
  r = await c.post('/admin/promo', {
    _csrf: tok, nama: 'Promo 3 Bulan', paket_id: String(paket.id),
    durasi_bulan: '3', harga_promo: '104000', aktif: '1', keterangan: 'promo pasang baru'
  });
  ok(r.status === 302 && /ditambahkan/.test(loc(r)), 'promo tersimpan', loc(r).slice(0, 120));
  const promo = db.prepare("SELECT * FROM promo WHERE nama = 'Promo 3 Bulan'").get();
  ok(!!promo, 'baris promo tersimpan');
  ok(promo && Number(promo.paket_id) === Number(paket.id), 'promo terhubung ke paket layanan');
  ok(promo && Number(promo.durasi_bulan) === 3, 'durasi 3 bulan tersimpan', promo && String(promo.durasi_bulan));
  ok(promo && Number(promo.harga_promo) === 104000, 'harga promo Rp 104.000 tersimpan', promo && String(promo.harga_promo));

  r = await c.req('/admin/promo');
  ok(/Promo 3 Bulan/.test(r.text), 'promo tampil di daftar');
  ok(new RegExp(rupiah(154000)).test(teks(r.text)) && new RegExp(rupiah(104000)).test(teks(r.text)),
    'daftar menampilkan harga normal & harga promo');
  ok(new RegExp(rupiah(50000)).test(teks(r.text)), 'menampilkan hemat per bulan (Rp 50.000)');

  // Validasi: harga promo >= harga paket ditolak
  tok = c.csrf(r.text);
  r = await c.post('/admin/promo', { _csrf: tok, nama: 'Promo Salah', paket_id: String(paket.id), durasi_bulan: '3', harga_promo: '200000' });
  ok(/harus lebih kecil dari harga normal paket/.test(loc(r)), 'harga promo ≥ harga paket ditolak', loc(r).slice(0, 140));
  // Validasi: nama promo unik
  r = await c.req('/admin/promo');
  tok = c.csrf(r.text);
  r = await c.post('/admin/promo', { _csrf: tok, nama: 'promo 3 bulan', paket_id: String(paket.id), durasi_bulan: '2', harga_promo: '100000' });
  ok(/sudah digunakan/.test(loc(r)), 'nama promo duplikat ditolak', loc(r).slice(0, 130));

  /* ================= 3) terapkan lewat tombol di halaman Promo ================= */
  console.log('\n== 3) Terapkan promo dari halaman Promo (tanggal mulai manual) ==');
  // pelanggan dengan layanan (tarif normal 154.000)
  const buatPelanggan = async (nama, telepon) => {
    const hal = await c.req('/admin/pelanggan/baru');
    const t = c.csrf(hal.text);
    const res = await c.post('/admin/pelanggan', {
      _csrf: t, nama, telepon, alamat: 'Jl. Promo', paket_id: String(paket.id), tarif: '154000',
      jatuh_tempo: '10', aktif: '1', tanggal_daftar: ymd(new Date()),
      auto_isolir: '1', maks_hari_isolir: '0', kode_unik_aktif: '0', kirim_tagihan: '0'
    });
    const pid = Number((/\/pelanggan\/(\d+)/.exec(loc(res)) || [])[1]);
    return { pid, layanan: db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pid) };
  };
  const A = await buatPelanggan('Pelanggan Promo A', '081200009001');
  ok(!!A.layanan, 'pelanggan A + layanan dibuat (tarif 154.000)', String(A.layanan && A.layanan.tarif));

  const mulaiA = `${bulanLalu(0)}-05`;                 // bulan ini
  r = await c.req('/admin/promo');
  tok = c.csrf(r.text);
  r = await c.post('/admin/promo/terapkan', {
    _csrf: tok, promo_id: String(promo.id), layanan_id: String(A.layanan.id), mulai: mulaiA
  });
  ok(r.status === 302 && /diterapkan/.test(loc(r)), 'promo diterapkan ke layanan', loc(r).slice(0, 180));
  ok(new RegExp(rupiah(104000)).test(loc(r)) && /3 bulan/.test(loc(r)), 'pesan menyebut harga promo & durasi',
    loc(r).slice(0, 200));
  const plA = db.prepare('SELECT * FROM promo_langganan WHERE layanan_id = ? ORDER BY id DESC LIMIT 1').get(A.layanan.id);
  ok(plA && plA.status === 'aktif', 'penerapan promo aktif', plA && plA.status);
  ok(plA && plA.mulai === mulaiA, 'tanggal mulai manual tersimpan', plA && plA.mulai);
  ok(plA && plA.periode_mulai === bulanLalu(0), 'periode mulai = bulan tanggal mulai', plA && plA.periode_mulai);
  ok(plA && plA.periode_selesai === bulanLalu(2), 'periode selesai = mulai + 2 bulan (3 bulan promo)',
    plA && plA.periode_selesai);
  ok(plA && Number(plA.harga_promo) === 104000 && Number(plA.harga_normal) === 154000,
    'harga promo & harga normal tersimpan', `${plA && plA.harga_promo}/${plA && plA.harga_normal}`);

  /* ================== 4) tagihan dalam masa promo & sesudahnya ================== */
  console.log('\n== 4) Tagihan memakai harga promo lalu kembali normal ==');
  const baris = () => db.prepare('SELECT * FROM layanan WHERE id = ?').get(A.layanan.id);

  // Bulan 1..3 (dalam masa promo)
  for (let i = 0; i < 3; i++) {
    const periode = bulanLalu(i);
    const hasil = billing.buatTagihan(baris(), periode, {});
    ok(hasil.ok, `invoice periode ${periode} dibuat`, JSON.stringify(hasil).slice(0, 120));
    const tag = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? AND periode = ?').get(A.layanan.id, periode);
    ok(tag && Number(tag.jumlah) === 104000, `periode ${periode} memakai harga promo 104.000`, tag && String(tag.jumlah));
    ok(tag && Number(tag.promo_id) === Number(promo.id), `invoice ${periode} mencatat promo_id`, tag && String(tag.promo_id));
    ok(tag && /Harga promo/.test(String(tag.catatan)), `catatan invoice ${periode} menyebut harga promo`, tag && tag.catatan);
  }
  // Bulan ke-4 (setelah promo) → kembali ke harga normal
  const periodeSetelah = bulanLalu(3);
  const hasil4 = billing.buatTagihan(baris(), periodeSetelah, {});
  const tag4 = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? AND periode = ?').get(A.layanan.id, periodeSetelah);
  ok(hasil4.ok && tag4 && Number(tag4.jumlah) === 154000,
    `periode ${periodeSetelah} kembali ke harga normal 154.000`, tag4 && String(tag4.jumlah));
  ok(tag4 && tag4.promo_id == null, 'invoice setelah promo tidak menandai promo', String(tag4 && tag4.promo_id));

  // Sebelum masa promo (bulan lalu) juga harga normal
  const periodeSebelum = bulanLalu(-1);
  billing.buatTagihan(baris(), periodeSebelum, {});
  const tagSebelum = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? AND periode = ?').get(A.layanan.id, periodeSebelum);
  ok(tagSebelum && Number(tagSebelum.jumlah) === 154000, 'periode sebelum promo = harga normal',
    tagSebelum && String(tagSebelum.jumlah));

  console.log('\n== 5) Tampilan promo di aplikasi ==');
  r = await c.req(`/admin/tagihan/${tag4 ? '' : ''}`.replace(/\/$/, ''));
  const tagPromo = db.prepare('SELECT * FROM tagihan WHERE layanan_id = ? AND periode = ?').get(A.layanan.id, bulanLalu(0));
  r = await c.req(`/admin/tagihan/${tagPromo.id}`);
  ok(new RegExp(rupiah(104000)).test(teks(r.text)), 'detail invoice menampilkan harga promo');
  ok(/Harga promo|Promo 3 Bulan/.test(teks(r.text)), 'detail invoice menyebut promo', teks(r.text).slice(0, 0));
  r = await c.req(`/admin/pelanggan/${A.pid}`);
  ok(/Promo 3 Bulan/.test(teks(r.text)), 'detail pelanggan menampilkan promo aktif');
  r = await c.req(`/admin/layanan/${A.layanan.id}`);
  ok(/Promo 3 Bulan/.test(teks(r.text)) || /Harga promo/.test(teks(r.text)), 'detail layanan menampilkan promo');
  r = await c.req('/admin/promo');
  ok(/Penerapan Promo/.test(teks(r.text)) && /Pelanggan Promo A/.test(teks(r.text)),
    'daftar penerapan promo menampilkan pelanggan');

  /* ================= 6) form Pelanggan Baru memilih promo ================= */
  console.log('\n== 6) Form Pelanggan Baru bisa memilih promo ==');
  r = await c.req('/admin/pelanggan/baru');
  ok(/name="promo_id"/.test(r.text), 'form pelanggan baru punya pilihan Promo');
  ok(/name="promo_mulai"/.test(r.text), 'form pelanggan baru punya Mulai promo (manual)');
  ok(/Promo 3 Bulan/.test(r.text), 'promo aktif muncul di pilihan form');
  tok = c.csrf(r.text);
  const mulaiB = `${bulanLalu(0)}-10`;
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Promo B', telepon: '081200009002', alamat: 'Jl. Promo B',
    paket_id: String(paket.id), tarif: '154000', jatuh_tempo: '10', aktif: '1',
    tanggal_daftar: ymd(new Date()), auto_isolir: '1', maks_hari_isolir: '0',
    kode_unik_aktif: '0', kirim_tagihan: '0',
    promo_id: String(promo.id), promo_mulai: mulaiB
  });
  ok(r.status === 302 && /Promo “Promo 3 Bulan” diterapkan/.test(loc(r)), 'promo diterapkan saat simpan pelanggan',
    loc(r).slice(0, 200));
  const pidB = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  const layB = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pidB);
  const plB = db.prepare('SELECT * FROM promo_langganan WHERE layanan_id = ? AND status = ?').get(layB.id, 'aktif');
  ok(!!plB, 'penerapan promo B tersimpan');
  ok(plB && plB.mulai === mulaiB, 'tanggal mulai promo B sesuai isian manual', plB && plB.mulai);
  const tagB = billing.buatTagihan(db.prepare('SELECT * FROM layanan WHERE id = ?').get(layB.id), bulanLalu(0), {});
  const tB = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tagB.id);
  ok(tB && Number(tB.jumlah) === 104000, 'invoice pelanggan B bulan ini memakai harga promo', tB && String(tB.jumlah));

  /* ================= 7) form Edit Layanan memilih promo ================= */
  console.log('\n== 7) Form Edit Layanan bisa memilih promo ==');
  const C = await buatPelanggan('Pelanggan Promo C', '081200009003');
  r = await c.req(`/admin/layanan/${C.layanan.id}/edit`);
  ok(/name="promo_id"/.test(r.text), 'form edit layanan punya pilihan Promo');
  ok(/name="promo_mulai"/.test(r.text), 'form edit layanan punya Mulai promo');
  tok = c.csrf(r.text);
  const mulaiC = `${bulanLalu(0)}-15`;
  r = await c.post(`/admin/layanan/${C.layanan.id}`, {
    _csrf: tok, pelanggan_id: String(C.pid), kode: C.layanan.kode, paket_id: String(paket.id),
    status: 'aktif', tanggal_aktif: ymd(new Date()), jatuh_tempo: '10', tarif: '154000',
    promo_id: String(promo.id), promo_mulai: mulaiC, mt_action: ''
  });
  ok(r.status === 302, 'edit layanan tersimpan', loc(r).slice(0, 120));
  const plC = db.prepare('SELECT * FROM promo_langganan WHERE layanan_id = ? AND status = ?').get(C.layanan.id, 'aktif');
  ok(!!plC && plC.mulai === mulaiC, 'promo dari form edit layanan tersimpan', plC && plC.mulai);

  // Form ringkas (tanpa promo_id) tidak menghapus promo yang sudah ada
  r = await c.req('/admin/layanan');
  tok = c.csrf(r.text);
  await c.post(`/admin/layanan/${C.layanan.id}`, {
    _csrf: tok, pelanggan_id: String(C.pid), kode: C.layanan.kode, paket_id: String(paket.id),
    status: 'aktif', tanggal_aktif: ymd(new Date()), jatuh_tempo: '10', tarif: '154000', mt_action: ''
  });
  const plC2 = db.prepare('SELECT * FROM promo_langganan WHERE layanan_id = ? AND status = ?').get(C.layanan.id, 'aktif');
  ok(!!plC2, 'simpan tanpa field promo TIDAK menghapus promo aktif', String(!!plC2));

  /* ======================= 8) hentikan promo ======================= */
  console.log('\n== 8) Hentikan promo → kembali harga normal ==');
  r = await c.req('/admin/promo');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/promo/penerapan/${plC2.id}/hentikan`, { _csrf: tok });
  ok(/dihentikan/i.test(loc(r)), 'promo dihentikan', loc(r).slice(0, 140));
  const plC3 = db.prepare('SELECT * FROM promo_langganan WHERE id = ?').get(plC2.id);
  ok(plC3.status === 'batal', 'penerapan menjadi batal', plC3.status);
  const periodeC = bulanLalu(0);
  const tagC = billing.buatTagihan(db.prepare('SELECT * FROM layanan WHERE id = ?').get(C.layanan.id), periodeC, {});
  const tC = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tagC.id);
  ok(tC && Number(tC.jumlah) === 154000, 'setelah dihentikan, invoice memakai harga normal', tC && String(tC.jumlah));

  /* ================= 9) promo khusus paket lain ditolak ================= */
  console.log('\n== 9) Promo khusus paket tidak bisa dipakai paket lain ==');
  const D = await buatPelanggan('Pelanggan Paket Lain', '081200009004');
  db.prepare('UPDATE layanan SET paket_id = ?, tarif = ? WHERE id = ?').run(paket2.id, paket2.harga, D.layanan.id);
  r = await c.req('/admin/promo');
  tok = c.csrf(r.text);
  r = await c.post('/admin/promo/terapkan', {
    _csrf: tok, promo_id: String(promo.id), layanan_id: String(D.layanan.id), mulai: `${bulanLalu(0)}-01`
  });
  ok(/hanya untuk paket/.test(loc(r)), 'promo paket lain ditolak dengan alasan jelas', loc(r).slice(0, 180));
  ok(!db.prepare("SELECT id FROM promo_langganan WHERE layanan_id = ? AND status='aktif'").get(D.layanan.id),
    'tidak ada penerapan promo yang dibuat');

  /* ======================= 10) helper & ringkasan ======================= */
  console.log('\n== 10) Helper promo ==');
  ok(promoLib.periodeDari('2026-11-22') === '2026-11', 'periodeDari(“2026-11-22”) = 2026-11');
  ok(promoLib.labelPeriode('2026-11') === 'November 2026', 'labelPeriode(“2026-11”) = November 2026');
  const harga = promoLib.hargaUntuk(db.prepare('SELECT * FROM layanan WHERE id = ?').get(A.layanan.id), bulanLalu(0));
  ok(harga.harga === 104000 && !!harga.promo, 'hargaUntuk() mengembalikan harga promo', JSON.stringify(harga.harga));
  const hargaSetelah = promoLib.hargaUntuk(db.prepare('SELECT * FROM layanan WHERE id = ?').get(A.layanan.id), bulanLalu(5));
  ok(hargaSetelah.harga === 154000 && !hargaSetelah.promo, 'hargaUntuk() setelah promo = normal', String(hargaSetelah.harga));
  const info = promoLib.ringkas();
  ok(info.total >= 1 && info.terpasang >= 1, 'ringkasan menghitung promo & penerapan', JSON.stringify(info));

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach((e) => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

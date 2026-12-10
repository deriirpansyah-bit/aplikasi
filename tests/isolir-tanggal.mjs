// Uji field **“Tanggal Isolir”** pada form Pelanggan Baru, Edit Pelanggan, dan
// Edit Layanan: menentukan jadwal isolir layanan saat tagihan belum lunas
// melewati tanggal isolir yang ditentukan.
//
// Aturan yang diuji (sama di server & di simulasi form):
//   • Tanggal Isolir 1–31 → hari isolir TETAP setiap bulan: tanggal itu pada bulan
//     jatuh tempo; bila lebih awal dari tanggal jatuh tempo → bulan berikutnya;
//     tanggal 31 di bulan pendek memakai hari terakhir.
//   • Tanggal Isolir 0/kosong → jatuh tempo + Maks. Hari Isolir (perilaku lama).
//   • Isolir dieksekusi SETELAH tanggal isolir terlewati & hanya bila ada tunggakan
//     serta Auto Isolir = Ya.
//
//   BC_DATA_DIR=…/.tit TEST_BASE=http://127.0.0.1:6860 node tests/isolir-tanggal.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6860';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;
const isolir = require('../src/lib/isolir.js');
const notif = require('../src/lib/notif.js');

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

/* ---------------------------------------------------------------- client */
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
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hariIni = new Date(); hariIni.setHours(0, 0, 0, 0);
const geser = (hari) => { const d = new Date(hariIni); d.setDate(d.getDate() + hari); return d; };

const run = async () => {
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);
  const paketId = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get().id;

  /* ================================================= 1) aturan tanggal */
  console.log('\n== 1) Aturan tanggal isolir (server) ==');
  const T = (l, due) => isolir.tanggalIsolirLayanan(l, due);
  ok(T({ isolir_tanggal: 20, maks_hari_isolir: 0 }, '2026-11-10') === '2026-11-20',
    'tanggal isolir 20 & jatuh tempo 10 Nov → 20 Nov (bulan yang sama)', T({ isolir_tanggal: 20 }, '2026-11-10'));
  ok(T({ isolir_tanggal: 25, maks_hari_isolir: 0 }, '2026-11-10') === '2026-11-25',
    'tanggal isolir 25 & jatuh tempo 10 Nov → 25 Nov', T({ isolir_tanggal: 25 }, '2026-11-10'));
  ok(T({ isolir_tanggal: 5, maks_hari_isolir: 0 }, '2026-11-10') === '2026-12-05',
    'tanggal isolir 5 lebih awal dari jatuh tempo 10 Nov → 5 Des (bulan berikutnya)',
    T({ isolir_tanggal: 5 }, '2026-11-10'));
  ok(T({ isolir_tanggal: 10, maks_hari_isolir: 0 }, '2026-11-10') === '2026-11-10',
    'tanggal isolir = tanggal jatuh tempo → tanggal itu juga', T({ isolir_tanggal: 10 }, '2026-11-10'));
  ok(T({ isolir_tanggal: 31, maks_hari_isolir: 0 }, '2026-02-10') === '2026-02-28',
    'tanggal isolir 31 di Februari → hari terakhir bulan (28)', T({ isolir_tanggal: 31 }, '2026-02-10'));
  ok(T({ isolir_tanggal: 0, maks_hari_isolir: 3 }, '2026-11-10') === '2026-11-13',
    'tanggal isolir 0 → jatuh tempo + maks 3 hari (perilaku lama)', T({ isolir_tanggal: 0, maks_hari_isolir: 3 }, '2026-11-10'));
  ok(T({ isolir_tanggal: 0, maks_hari_isolir: 0 }, '2026-11-10') === '2026-11-10',
    'tanggal isolir 0 & maks 0 → tepat di jatuh tempo', T({ isolir_tanggal: 0, maks_hari_isolir: 0 }, '2026-11-10'));
  ok(T({ isolir_tanggal: 20, maks_hari_isolir: 30 }, '2026-11-10') === '2026-11-20',
    'tanggal isolir MENANG atas maks hari (20 Nov, bukan 10 Des)', T({ isolir_tanggal: 20, maks_hari_isolir: 30 }, '2026-11-10'));
  ok(T({ isolir_tanggal: 20 }, '') === '', 'tanggal jatuh tempo kosong → tidak ada tanggal isolir');
  ok(isolir.dasarIsolir({ isolir_tanggal: 20 }) === 'tanggal 20 setiap bulan', 'keterangan dasar = “tanggal 20 setiap bulan”',
    isolir.dasarIsolir({ isolir_tanggal: 20 }));
  ok(isolir.dasarIsolir({ isolir_tanggal: 0, maks_hari_isolir: 3 }) === 'jatuh tempo + 3 hari',
    'keterangan dasar = “jatuh tempo + 3 hari”', isolir.dasarIsolir({ isolir_tanggal: 0, maks_hari_isolir: 3 }));
  ok(isolir.dasarIsolir({ isolir_tanggal: 0, maks_hari_isolir: 0 }) === 'jatuh tempo + 0 hari',
    'keterangan dasar = “jatuh tempo + 0 hari” saat maks 0');

  /* ============================== 2) form pelanggan baru ============================== */
  console.log('\n== 2) Form Pelanggan Baru & Edit Pelanggan punya field Tanggal Isolir ==');
  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  ok(r.status === 200, 'form pelanggan baru 200', String(r.status));
  ok(/name="isolir_tanggal"/.test(r.text) && /id="f-isolir_tanggal"/.test(r.text),
    'form pelanggan baru punya input Tanggal Isolir');
  ok(/Tanggal Isolir/.test(teks(r.text)), 'label “Tanggal Isolir” tampil');
  ok(/Hari isolir tetap setiap bulan/.test(teks(r.text)) || /tanggal setiap bulan/.test(teks(r.text)),
    'petunjuk menjelaskan arti tanggal isolir');
  ok(/name="maks_hari_isolir"/.test(r.text) && /Dipakai hanya bila/.test(teks(r.text)),
    'Maks. Hari Isolir tetap ada dan dijelaskan sebagai cadangan');
  ok(/sim-isolir/.test(r.text) && /sim-dasar/.test(r.text), 'panel simulasi tanggal isolir tersedia');
  ok(/data-isolir-tanggal=/.test(r.text), 'simulasi membawa nilai tanggal isolir saat ini');

  console.log('\n== 3) Simpan pelanggan baru dengan Tanggal Isolir 20 ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Tanggal 20', telepon: '081200000701', alamat: 'Jl. Tanggal 20',
    paket_id: String(paketId), tarif: '200000', jatuh_tempo: '10', aktif: '1', tanggal_daftar: ymd(geser(-30)),
    auto_isolir: '1', maks_hari_isolir: '0', isolir_tanggal: '20', aksi_isolir: 'change-profile',
    kode_unik_aktif: '0', kirim_tagihan: '0'
  });
  const pid20 = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(r.status === 302 && !!pid20, 'pelanggan dengan tanggal isolir 20 tersimpan', loc(r).slice(0, 120));
  let lay20 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pid20);
  ok(Number(lay20.isolir_tanggal) === 20, 'layanan.isolir_tanggal = 20', String(lay20.isolir_tanggal));
  ok(Number(lay20.auto_isolir) === 1, 'auto isolir tersimpan Ya', String(lay20.auto_isolir));

  console.log('\n== 4) Edit Pelanggan menampilkan & menyimpan Tanggal Isolir ==');
  r = await c.req(`/admin/pelanggan/${pid20}/edit`);
  let tokEdit = c.csrf(r.text);
  ok(r.status === 200, 'form edit pelanggan 200', String(r.status));
  ok(new RegExp(`name="isolir_${lay20.id}_tanggal"`).test(r.text),
    'form edit punya input Tanggal Isolir per layanan', `isolir_${lay20.id}_tanggal`);
  ok(new RegExp(`name="isolir_${lay20.id}_tanggal"[^>]*value="20"`).test(r.text.replace(/\n\s*/g, ' ')),
    'nilai 20 terisi pada form edit');
  ok(new RegExp(`name="isolir_${lay20.id}_aksi"`).test(r.text), 'aksi isolir per layanan bisa diubah dari form edit');
  ok(/tanggal 20 setiap bulan/.test(teks(r.text)), 'jadwal isolir dijelaskan di form edit');

  r = await c.post(`/admin/pelanggan/${pid20}`, {
    _csrf: tokEdit, nama: 'Pelanggan Tanggal 20', telepon: '0812000007012', alamat: 'Jl. Tanggal 20',
    area_id: '', tanggal_daftar: ymd(geser(-30)), aktif: '1',
    [`isolir_${lay20.id}_tanggal`]: '15',
    [`isolir_${lay20.id}_maks`]: '4',
    [`isolir_${lay20.id}_auto`]: '1',
    [`isolir_${lay20.id}_aksi`]: 'disable-pppoe'
  });
  ok(r.status === 302 && /Setelan isolir disimpan/.test(loc(r)), 'simpan edit pelanggan melaporkan setelan isolir',
    loc(r).slice(0, 160));
  lay20 = db.prepare('SELECT * FROM layanan WHERE id = ?').get(lay20.id);
  ok(Number(lay20.isolir_tanggal) === 15, 'tanggal isolir berubah menjadi 15', String(lay20.isolir_tanggal));
  ok(Number(lay20.maks_hari_isolir) === 4, 'maks hari isolir tersimpan (4)', String(lay20.maks_hari_isolir));
  ok(lay20.aksi_isolir === 'disable-pppoe', 'aksi isolir tersimpan (disable-pppoe)', lay20.aksi_isolir);
  ok(db.prepare('SELECT nama FROM pelanggan WHERE id = ?').get(pid20).nama === 'Pelanggan Tanggal 20',
    'data pelanggan lain tidak rusak');

  console.log('\n== 5) Ubah status ke Nonaktif dari form edit (validasi input) ==');
  r = await c.req(`/admin/pelanggan/${pid20}/edit`);
  tokEdit = c.csrf(r.text);
  await c.post(`/admin/pelanggan/${pid20}`, {
    _csrf: tokEdit, nama: 'Pelanggan Tanggal 20', tanggal_daftar: ymd(geser(-30)), aktif: '1',
    [`isolir_${lay20.id}_tanggal`]: '40', [`isolir_${lay20.id}_maks`]: '-5', [`isolir_${lay20.id}_auto`]: '0',
    [`isolir_${lay20.id}_aksi`]: 'aksi-ngawur'
  });
  lay20 = db.prepare('SELECT * FROM layanan WHERE id = ?').get(lay20.id);
  ok(Number(lay20.isolir_tanggal) === 31, 'tanggal isolir > 31 dibatasi menjadi 31', String(lay20.isolir_tanggal));
  ok(Number(lay20.maks_hari_isolir) === 0, 'maks hari negatif dibatasi menjadi 0', String(lay20.maks_hari_isolir));
  ok(Number(lay20.auto_isolir) === 0, 'Auto Isolir = Tidak tersimpan', String(lay20.auto_isolir));
  ok(lay20.aksi_isolir === 'change-profile', 'aksi tidak dikenal dikembalikan ke change-profile', lay20.aksi_isolir);
  db.prepare('UPDATE layanan SET auto_isolir = 1 WHERE id = ?').run(lay20.id);

  /* ============================== 6) kandidat isolir ============================== */
  console.log('\n== 6) Penjadwal memakai tanggal isolir yang ditentukan ==');
  const buatLayanan = (nama, opsi) => {
    const info = db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, alamat, tarif, tanggal_aktif, jatuh_tempo,
        status, auto_isolir, maks_hari_isolir, isolir_tanggal, aksi_isolir, pppoe_user)
      VALUES (?,?,?,?,?,?,?, 'aktif', ?,?,?,?,?)`).run(
      opsi.kode, opsi.pelangganId, paketId, 'Jl. Uji', 200000, ymd(geser(-60)), 10,
      opsi.auto == null ? 1 : opsi.auto, opsi.maks || 0, opsi.hari || 0, 'change-profile', opsi.kode);
    return info.lastInsertRowid;
  };
  const buatTagihan = (layananId, pelangganId, jatuhTempo, periode) => db.prepare(`INSERT INTO tagihan
    (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon, denda, total, dibayar,
     jatuh_tempo, status, created_at, catatan)
    VALUES (?,?,?,?,?,0,0,0,0,?,0,?, 'belum', ?, 'uji tanggal isolir')`).run(
    'INV/TI/' + Math.random().toString(36).slice(2), pelangganId, layananId, periode, 200000, 200000,
    jatuhTempo, new Date().toISOString()).lastInsertRowid;

  // Pelanggan & layanan untuk kasus-kasus berikut.
  const buatPelanggan = (nama, telepon) => db.prepare(`INSERT INTO pelanggan (kode, nama, telepon, alamat, tanggal_daftar, aktif, created_at)
    VALUES (?,?,?,?,?,1,?)`).run('uji-' + Math.random().toString(36).slice(2, 7), nama, telepon, 'Jl. Uji',
    ymd(geser(-60)), new Date().toISOString()).lastInsertRowid;
  const pA = buatPelanggan('Kasus Lewat', '081200000801');
  const pB = buatPelanggan('Kasus Belum', '081200000802');
  const pC = buatPelanggan('Kasus Auto Off', '081200000803');
  const pD = buatPelanggan('Kasus Maks Hari', '081200000804');
  const pE = buatPelanggan('Kasus Lunas', '081200000805');

  // A: tanggal isolir = 20, jatuh tempo awal bulan LALU → tanggal isolir (20 bln lalu) sudah lewat.
  const tgl20Lalu = (() => {
    const d = new Date(hariIni.getFullYear(), hariIni.getMonth() - 1, 1);
    return ymd(d);
  })();
  const layA = buatLayanan('tiA', { kode: 'ti-A', pelangganId: pA, hari: 20 });
  buatTagihan(layA, pA, tgl20Lalu, '2020-01');
  // B: tanggal isolir 20, jatuh tempo HARI INI → isolir 20 bln ini masih di depan (bila hari ini <= 20) atau
  //    tanggal 20 sudah lewat → perhitungan diuji lewat helper, bukan asumsi.
  const layB = buatLayanan('tiB', { kode: 'ti-B', pelangganId: pB, hari: 20 });
  buatTagihan(layB, pB, ymd(hariIni), '2020-02');
  const jadwalB = isolir.tanggalIsolirLayanan({ isolir_tanggal: 20, maks_hari_isolir: 0 }, ymd(hariIni));
  // C: auto isolir mati, jatuh tempo lama → tidak pernah jadi kandidat.
  const layC = buatLayanan('tiC', { kode: 'ti-C', pelangganId: pC, hari: 20, auto: 0 });
  buatTagihan(layC, pC, tgl20Lalu, '2020-03');
  // D: tanggal isolir 0 + maks 3, jatuh tempo 10 hari lalu → sudah siap (maks mode tetap jalan).
  const layD = buatLayanan('tiD', { kode: 'ti-D', pelangganId: pD, hari: 0, maks: 3 });
  buatTagihan(layD, pD, ymd(geser(-10)), '2020-04');
  // E: tanggal isolir lewat tapi tagihan LUNAS → tidak diisolir.
  const layE = buatLayanan('tiE', { kode: 'ti-E', pelangganId: pE, hari: 20 });
  const tE = buatTagihan(layE, pE, tgl20Lalu, '2020-05');
  db.prepare("UPDATE tagihan SET status='lunas', dibayar=total WHERE id = ?").run(tE);

  const kand = isolir.kandidat();
  const siapKode = kand.filter(x => x.siap).map(x => x.kode);
  ok(siapKode.includes('ti-A'), 'tanggal isolir 20 (bulan lalu) sudah lewat → layanan siap diisolir', JSON.stringify(siapKode));
  const rowA = kand.find(x => x.kode === 'ti-A');
  ok(rowA && rowA.dasar_isolir === 'tanggal 20 setiap bulan', 'kandidat menampilkan dasar “tanggal 20 setiap bulan”',
    rowA && rowA.dasar_isolir);
  ok(rowA && rowA.tanggal_isolir === isolir.tanggalIsolirLayanan({ isolir_tanggal: 20 }, tgl20Lalu),
    'tanggal_isolir kandidat = hasil aturan tanggal tetap', rowA && rowA.tanggal_isolir);
  ok(!siapKode.includes('ti-C'), 'Auto Isolir = Tidak tidak pernah masuk kandidat');
  ok(siapKode.includes('ti-D'), 'mode Maks. Hari Isolir tetap berjalan (ti-D siap)');
  ok(!siapKode.includes('ti-E'), 'tagihan lunas tidak diisolir walau tanggal isolir lewat');
  /* B bergantung tanggal hari ini relatif tanggal 20 → periksa sesuai aturan, bukan asumsi.
     Aturan: isolir dieksekusi TEPAT pada tanggal isolir (lewat >= 0). */
  const lewatB = isolir.selisihHari(jadwalB) || 0;
  ok(siapKode.includes('ti-B') === (lewatB >= 0), `layanan ti-B ${lewatB >= 0 ? 'siap (tanggal isolir tiba)' : 'belum siap'} sesuai tanggal isolir ${jadwalB}`,
    JSON.stringify({ jadwal: jadwalB, lewat: lewatB, siap: siapKode.includes('ti-B') }));

  ok(isolir.kandidat().every(x => !x.siap || (isolir.selisihHari(x.tanggal_isolir) || 0) >= 0),
    'semua kandidat “siap” memiliki tanggal isolir yang sudah TIBA (bukan H+1)');

  console.log('\n== 7) Eksekusi isolir memakai tanggal yang sama ==');
  r = await c.req('/admin/billing/isolir');
  ok(new RegExp(ui_tgl(ymd(hariIni))).test(teks(r.text)) || /Tanggal isolir/.test(r.text),
    'halaman isolir menampilkan kolom Tanggal isolir');
  ok(/tanggal 20 setiap bulan/.test(teks(r.text)), 'halaman isolir menampilkan dasar “tanggal 20 setiap bulan”');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/isolir/jalankan', { _csrf: tok });
  ok(/layanan diisolir/.test(loc(r)), 'isolir dijalankan', loc(r).slice(0, 120));
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(layA).status === 'isolir',
    'layanan ti-A (tanggal isolir lewat) menjadi isolir');
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(layC).status === 'aktif',
    'layanan auto isolir mati tetap aktif');
  ok(db.prepare('SELECT status FROM layanan WHERE id = ?').get(layE).status === 'aktif',
    'layanan yang sudah lunas tetap aktif');
  const riw = db.prepare("SELECT * FROM isolir_riwayat WHERE layanan_id = ? AND jenis='isolir' ORDER BY id DESC").get(layA);
  ok(riw && /tanggal 20 setiap bulan/.test(String(riw.alasan)), 'riwayat isolir menyebut dasar tanggal 20',
    riw && riw.alasan);

  /* ============================== 8) edit layanan ============================== */
  console.log('\n== 8) Edit Layanan menyimpan Tanggal Isolir & tidak menghapusnya ==');
  r = await c.req(`/admin/layanan/${layD}/edit`);
  tok = c.csrf(r.text);
  ok(r.status === 200, 'form edit layanan 200', String(r.status));
  ok(/name="isolir_tanggal"/.test(r.text), 'form edit layanan punya input Tanggal Isolir');
  ok(/name="maks_hari_isolir"/.test(r.text), 'form edit layanan tetap punya Maks. Hari Isolir');
  ok(/Jadwal isolir/.test(teks(r.text)), 'kartu isolir menjelaskan jadwal yang berlaku');
  r = await c.post(`/admin/layanan/${layD}`, {
    _csrf: tok, pelanggan_id: String(pD), kode: 'ti-D', paket_id: String(paketId), status: 'aktif',
    tanggal_aktif: ymd(geser(-60)), jatuh_tempo: '10', tarif: '200000', auto_isolir: '1',
    maks_hari_isolir: '3', isolir_tanggal: '22', aksi_isolir: 'change-profile', mt_action: ''
  });
  ok(r.status === 302, 'edit layanan tersimpan', String(r.status));
  let rowD = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layD);
  ok(Number(rowD.isolir_tanggal) === 22, 'tanggal isolir tersimpan dari form Edit Layanan', String(rowD.isolir_tanggal));

  // Form ringkas (tanpa field isolir) TIDAK boleh menghapus nilai tersimpan.
  r = await c.req('/admin/layanan');
  tok = c.csrf(r.text);
  await c.post(`/admin/layanan/${layD}`, {
    _csrf: tok, pelanggan_id: String(pD), kode: 'ti-D', paket_id: String(paketId), status: 'aktif',
    tanggal_aktif: ymd(geser(-60)), jatuh_tempo: '10', tarif: '200000', mt_action: ''
  });
  rowD = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layD);
  ok(Number(rowD.isolir_tanggal) === 22, 'simpan tanpa field isolir mempertahankan tanggal isolir 22',
    String(rowD.isolir_tanggal));
  ok(Number(rowD.auto_isolir) === 1 && Number(rowD.maks_hari_isolir) === 3,
    'auto isolir & maks hari juga dipertahankan', `${rowD.auto_isolir}/${rowD.maks_hari_isolir}`);

  /* ============================== 9) invoice & variabel ============================== */
  console.log('\n== 9) Tanggal isolir tampil di invoice & variabel template ==');
  const pF = buatPelanggan('Kasus Invoice', '081200000806');
  const layF = buatLayanan('tiF', { kode: 'ti-F', pelangganId: pF, hari: 25, maks: 0 });
  const dueF = '2026-11-10';
  const tagF = buatTagihan(layF, pF, dueF, '2026-11');
  db.prepare('UPDATE tagihan SET nomor = ? WHERE id = ?').run('INV-2026-TI001', tagF);
  r = await c.req(`/admin/tagihan/${tagF}`);
  ok(/25 Nov 2026/.test(teks(r.text)), 'detail invoice menampilkan tanggal isolir 25 Nov 2026 (dari tanggal 25)',
    (teks(r.text).match(/Tanggal isolir.*/) || [''])[0].slice(0, 120));
  ok(/tanggal 25 setiap bulan/.test(teks(r.text)), 'detail invoice menyebut dasar perhitungannya');
  r = await c.req('/admin/tagihan?periode=2026-11');
  ok(/25 Nov 2026/.test(teks(r.text)), 'daftar invoice menampilkan tanggal isolir hasil aturan tanggal');
  r = await c.req('/invoice/INV-2026-TI001');
  ok(r.status === 200 && /25 Nov 2026/.test(teks(r.text)), 'invoice publik memakai tanggal isolir yang sama',
    String(r.status));
  const v = notif.variabel({ layanan: { kode: 'ti-F', isolir_tanggal: 25, maks_hari_isolir: 0 }, tagihan: { jatuh_tempo: dueF } });
  ok(v.isoldate === '25 November 2026', 'variabel {isoldate} template memakai tanggal isolir 25', String(v.isoldate));
  const v2 = notif.variabel({ layanan: { kode: 'ti-F', isolir_tanggal: 0, maks_hari_isolir: 4 }, tagihan: { jatuh_tempo: dueF } });
  ok(v2.isoldate === '14 November 2026', 'variabel {isoldate} mode maks hari tetap bekerja (10+4)', String(v2.isoldate));

  /* ============================== 10) halaman isolir ============================== */
  console.log('\n== 10) Halaman Billing → Isolir menampilkan dasar & tanggal ==');
  r = await c.req('/admin/billing/isolir');
  ok(r.status === 200, 'halaman isolir 200', String(r.status));
  ok(/Tanggal isolir/.test(r.text), 'kolom Tanggal isolir ada');
  const t = teks(r.text);
  ok(/Pengaturan Isolir/.test(t) && /PPP profile isolir/.test(t), 'pengaturan isolir tetap utuh');

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

/** Format tanggal gaya tabel aplikasi (dipakai hanya untuk pencocokan longgar). */
function ui_tgl() { return '\\d{2} \\w+ \\d{4}'; }

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

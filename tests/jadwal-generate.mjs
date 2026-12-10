// Uji menyeluruh "Schedule Generate Tagihan" + fungsi simpan jadwal generate.
//  • simpan jadwal dari halaman Jadwal Billing DAN halaman Generate Billing
//    harus menulis setelan yang benar-benar dibaca penjadwal (satu sumber)
//  • nilai tidak valid ditolak/dinormalkan (tanggal 1–28, lead 0–30)
//  • metode "satu tanggal": otomatis berjalan setelah tanggal, tidak sebelum
//  • tombol "Generate sekarang" tetap berjalan walau sebelum tanggal
//  • metode "jatuh tempo": hanya layanan dengan jatuh tempo ≤ tanggal target,
//    plus catch-up (tanggal terlewat) dan idempoten
//  • periode prabayar & pascabayar (bulan berjalan / bulan berikutnya)
//  • layanan isolir tetap ditagih
//  • pratinjau (rencana) cocok dengan hasil generate sebenarnya
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5971';
const DATA_DIR = process.env.BC_DATA_DIR;
const Database = require('better-sqlite3');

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
  const csrf = (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
  const post = (path, data) => req(path, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString()
  });
  return { req, post, csrf };
}
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const angka = (s) => Number(String(s).replace(/[^\d-]/g, '')) || 0;

const run = async () => {
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const db = new Database(DATA_DIR + '/billingnet.sqlite');
  const setelan = () => Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key LIKE 'jadwal.generate.%'").all().map(r => [r.key, r.value]));
  const set = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);

  /* Tanggal dihitung pada ZONA APLIKASI (situs.timezone) karena penjadwal
     memakai jam dinding aplikasi (src/lib/waktu.js), bukan jam UTC server.
     Sebelumnya test memakai tanggal server sehingga gagal saat WIB sudah
     melewati tengah malam. */
  const waktuLib = require('../src/lib/waktu');
  const bagKini = waktuLib.bagian();
  const sekarang = new Date(bagKini.tahun, bagKini.bulan - 1, bagKini.tanggal);
  const bulan = bagKini.bulan;
  const tahun = bagKini.tahun;
  const hariIni = bagKini.tanggal;
  const periodeBulanIni = `${tahun}-${String(bulan).padStart(2, '0')}`;
  const bulanDepan = new Date(tahun, bulan, 1);
  const periodeBulanDepan = `${bulanDepan.getFullYear()}-${String(bulanDepan.getMonth() + 1).padStart(2, '0')}`;

  console.log('\n== Halaman Jadwal Billing: kartu Schedule Generate Tagihan ==');
  let r = await c.req('/admin/billing/jadwal');
  ok(r.status === 200, 'halaman Jadwal Billing terbuka');
  for (const label of ['Schedule Generate Tagihan', 'Periode tagihan prabayar', 'Periode tagihan pascabayar',
    'Metode generate', 'Generate pada tanggal', 'Lead hari (metode jatuh tempo)', 'Last generate',
    'Simpan jadwal generate', 'Generate sekarang', 'Pratinjau hari ini']) {
    ok(r.text.includes(label), `bagian "${label}" ada`);
  }
  ok(/isolir tetap ditagih/i.test(r.text), 'catatan layanan isolir tetap ditagih tampil');

  console.log('\n== 1) Simpan jadwal dari halaman Jadwal Billing ==');
  let tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/generate', {
    _csrf: tok, aktif: '1', periode_prabayar: 'bulan-berikutnya', periode_pascabayar: 'bulan-berjalan',
    metode: 'tanggal', tanggal: '15', lead_hari: '2'
  });
  ok(r.status === 302 && /disimpan/.test(loc(r)), 'simpan mengembalikan pesan sukses', loc(r).slice(0, 160));
  ok(/metode satu tanggal tiap bulan/i.test(teks(loc(r))), 'pesan menyebut metode yang dipilih', teks(loc(r)).slice(0, 160));
  let s = setelan();
  ok(s['jadwal.generate.aktif'] === '1', 'status aktif tersimpan');
  ok(s['jadwal.generate.periode_prabayar'] === 'bulan-berikutnya', 'periode prabayar tersimpan');
  ok(s['jadwal.generate.periode_pascabayar'] === 'bulan-berjalan', 'periode pascabayar tersimpan');
  ok(s['jadwal.generate.metode'] === 'tanggal', 'metode tersimpan');
  ok(s['jadwal.generate.tanggal'] === '15' && s['jadwal.generate.lead_hari'] === '2', 'tanggal & lead tersimpan',
    JSON.stringify({ t: s['jadwal.generate.tanggal'], l: s['jadwal.generate.lead_hari'] }));
  const lama = Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key LIKE 'billing.auto_generate%'").all().map(r => [r.key, r.value]));
  ok(lama['billing.auto_generate'] === '1' && lama['billing.auto_generate_day'] === '15',
    'setelan lama billing.auto_generate ikut disamakan (tidak ada dua sumber)', JSON.stringify(lama));

  r = await c.req('/admin/billing/jadwal');
  ok(/name="tanggal"[^>]*value="15"|value="15"[^>]*name="tanggal"/.test(r.text), 'form menampilkan tanggal tersimpan');
  ok(/name="tahun"/.test(r.text) || /Periode tagihan prabayar/.test(r.text), 'form tetap lengkap setelah simpan');

  console.log('\n== Nilai janggal dinormalkan ==');
  tok = c.csrf((await c.req('/admin/billing/jadwal')).text);
  await c.post('/admin/billing/jadwal/generate', {
    _csrf: tok, aktif: '0', periode_prabayar: 'ngawur', periode_pascabayar: 'bulan-berikutnya',
    metode: 'ngawur', tanggal: '99', lead_hari: '99'
  });
  s = setelan();
  ok(s['jadwal.generate.aktif'] === '0', 'status nonaktif tersimpan');
  ok(s['jadwal.generate.periode_prabayar'] === 'bulan-berjalan', 'periode prabayar ngawur → bulan berjalan');
  ok(s['jadwal.generate.metode'] === 'tanggal', 'metode ngawur → tanggal');
  ok(s['jadwal.generate.tanggal'] === '28', 'tanggal 99 → 28', s['jadwal.generate.tanggal']);
  ok(s['jadwal.generate.lead_hari'] === '30', 'lead 99 → 30', s['jadwal.generate.lead_hari']);

  console.log('\n== 2) Simpan jadwal dari halaman Generate Billing (dulu tidak berefek) ==');
  r = await c.req('/admin/billing/generate');
  ok(/Penjadwalan Otomatis/.test(r.text), 'kartu Penjadwalan Otomatis ada');
  ok(/name="jadwal_aktif"/.test(r.text) && /name="jadwal_tanggal"/.test(r.text), 'form memakai field jadwal_* (bukan field lama)');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal', { _csrf: tok, jadwal_aktif: '1', jadwal_tanggal: '9' });
  ok(r.status === 302 && /Jadwal generate disimpan/.test(loc(r)), 'simpan dari halaman Generate Billing memberi pesan', loc(r).slice(0, 160));
  s = setelan();
  ok(s['jadwal.generate.aktif'] === '1' && s['jadwal.generate.tanggal'] === '9',
    'setelan yang dibaca penjadwal benar-benar berubah', JSON.stringify({ a: s['jadwal.generate.aktif'], t: s['jadwal.generate.tanggal'] }));
  ok(s['jadwal.generate.metode'] === 'tanggal' && s['jadwal.generate.periode_pascabayar'] === 'bulan-berikutnya',
    'metode & periode tidak ter-reset oleh form kedua', JSON.stringify(s));
  r = await c.req('/admin/billing/generate');
  ok(/name="jadwal_tanggal"[^>]*value="9"|value="9"[^>]*name="jadwal_tanggal"/.test(r.text), 'nilai tersimpan tampil di form Generate Billing');

  console.log('\n== Prasyarat data: layanan prabayar/pascabayar, isolir, jatuh tempo berbeda ==');
  db.prepare("DELETE FROM tagihan").run();
  db.prepare("DELETE FROM layanan").run();
  db.prepare("DELETE FROM pelanggan").run();
  const pel = (nama) => db.prepare(`INSERT INTO pelanggan (kode, nama, tanggal_daftar, aktif) VALUES (?,?,?,1)`)
    .run(`lyn${String(Math.random()).slice(2, 7)}${nama.length}`, nama, periodeBulanIni + '-01').lastInsertRowid;
  const buat = (nama, kode, opts = {}) => {
    const pid = pel(nama);
    db.prepare(`INSERT INTO layanan (kode, pelanggan_id, paket_id, tarif, tanggal_aktif, jatuh_tempo, status, billing_tipe)
      VALUES (?,?,1,?,?,?,?,?)`).run(kode, pid, opts.tarif || 200000, periodeBulanIni + '-01',
      opts.jatuh_tempo || 10, opts.status || 'aktif', opts.billing_tipe || 'pascabayar');
    return db.prepare('SELECT id FROM layanan WHERE kode=?').get(kode).id;
  };
  buat('Pascabayar A', 'ckn10001', { jatuh_tempo: 5 });
  /* Jatuh tempo “belum tiba” harus relatif terhadap tanggal hari ini — kalau
     di-hardcode 25, uji ini gagal palsu pada tanggal 26–31. */
  const calon = new Date(sekarang.getFullYear(), sekarang.getMonth(), hariIni + 1);
  /* Tanggal di DEPAN pada bulan ini? Pada hari terakhir bulan, tanggal+1 bergulir
     ke bulan berikutnya (mis. 30 Nov → 1 Des), jadi tidak ada tanggal di depan. */
  const tglNanti = (calon.getMonth() === sekarang.getMonth() && calon.getDate() === hariIni + 1)
    ? hariIni + 1 : 0;
  buat('Pascabayar B', 'ckn10002', { jatuh_tempo: tglNanti || hariIni });
  buat('Prabayar C', 'ckn10003', { billing_tipe: 'prabayar', jatuh_tempo: 10 });
  buat('Isolir D', 'ckn10004', { status: 'isolir', jatuh_tempo: 1 });
  ok(db.prepare('SELECT COUNT(*) AS c FROM layanan').get().c === 4, '4 layanan uji disiapkan');

  console.log('\n== 3) Metode "satu tanggal": tidak otomatis sebelum tanggal ==');
  // tanggal 28 → kalau hari ini < 28, tickGenerate tidak boleh jalan
  set('jadwal.generate.aktif', '1');
  set('jadwal.generate.metode', 'tanggal');
  set('jadwal.generate.tanggal', '28');
  set('jadwal.generate.terakhir', '');
  const jadwal = require('../src/lib/jadwal');
  const tick1 = await jadwal.tickGenerate();
  if (hariIni < 28) {
    ok(tick1 === null, 'penjadwal tidak menjalankan generate sebelum tanggal 28', JSON.stringify(tick1));
    ok(db.prepare('SELECT COUNT(*) AS c FROM tagihan').get().c === 0, 'tidak ada tagihan terbuat');
  } else {
    ok(tick1 !== null, 'hari ini ≥ 28 sehingga penjadwal menjalankan generate', JSON.stringify(tick1 && tick1.pesan));
    db.prepare('DELETE FROM tagihan').run();
    set('jadwal.generate.terakhir', '');
  }

  console.log('\n== Tombol "Generate sekarang" tetap jalan walau sebelum tanggal ==');
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/generate-jalankan', { _csrf: tok });
  const pesanManual = loc(r);
  ok(r.status === 302 && /tagihan dibuat/.test(pesanManual), 'generate manual berjalan', pesanManual.slice(0, 180));
  ok(/dijalankan manual/.test(pesanManual), 'pesan menandai dijalankan manual');
  const totalLayanan = db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE status IN ('aktif','isolir')").get().c;
  let dibuatBulanIni = db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE periode=?').get(periodeBulanIni).c;
  let dibuatBulanDepan = db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE periode=?').get(periodeBulanDepan).c;
  ok(dibuatBulanIni + dibuatBulanDepan === totalLayanan, 'semua layanan (termasuk isolir) tertagih', `${dibuatBulanIni}+${dibuatBulanDepan} vs ${totalLayanan}`);
  ok(db.prepare("SELECT COUNT(*) AS c FROM tagihan t JOIN layanan l ON l.id=t.layanan_id WHERE l.status='isolir'").get().c > 0,
    'layanan isolir tetap dibuatkan tagihan');
  ok(dibuatBulanDepan > 0, 'periode prabayar memakai bulan berikutnya (sesuai setelan)', `${dibuatBulanDepan}`);
  ok(dibuatBulanIni > 0, 'periode pascabayar memakai bulan berjalan', `${dibuatBulanIni}`);

  console.log('\n== Generate ulang tidak menggandakan ==');
  r = await c.req('/admin/billing/jadwal');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/jadwal/generate-jalankan', { _csrf: tok });
  ok(/0 tagihan dibuat/.test(loc(r)), 'generate ulang: 0 tagihan baru', loc(r).slice(0, 140));
  ok(/dilewati/.test(loc(r)), 'pesan menyebut jumlah dilewati');
  ok(db.prepare('SELECT COUNT(*) AS c FROM tagihan').get().c === totalLayanan, 'jumlah tagihan tidak bertambah');

  console.log('\n== 4) Last generate & hasil tercatat setelah eksekusi ==');
  s = setelan();
  ok(!!s['jadwal.generate.terakhir'], 'last generate terisi');
  ok(/tagihan dibuat/.test(s['jadwal.generate.terakhir_hasil'] || ''), 'hasil terakhir tersimpan', s['jadwal.generate.terakhir_hasil']);
  r = await c.req('/admin/billing/jadwal');
  ok(!/belum pernah/.test((/Last generate[\s\S]{0,160}/.exec(r.text) || [''])[0]), 'halaman menampilkan waktu last generate');

  console.log('\n== 5) Penjadwal otomatis: sekali per bulan (metode satu tanggal) ==');
  set('jadwal.generate.aktif', '1');
  set('jadwal.generate.tanggal', '1');
  set('jadwal.generate.terakhir', '');
  db.prepare('DELETE FROM tagihan').run();
  const tick2 = await jadwal.tickGenerate();
  ok(tick2 && /tagihan dibuat/.test(tick2.pesan), 'penjadwal menjalankan generate (tanggal 1 ≤ hari ini)', JSON.stringify(tick2 && tick2.pesan));
  const jumlah1 = db.prepare('SELECT COUNT(*) AS c FROM tagihan').get().c;
  const tick3 = await jadwal.tickGenerate();
  ok(tick3 === null, 'putaran berikutnya di bulan yang sama tidak mengulang', JSON.stringify(tick3));
  ok(db.prepare('SELECT COUNT(*) AS c FROM tagihan').get().c === jumlah1, 'tidak ada tagihan tambahan pada putaran kedua');

  console.log('\n== 6) Metode "jatuh tempo": hanya layanan yang jatuh temponya tiba ==');
  db.prepare('DELETE FROM tagihan').run();
  set('jadwal.generate.metode', 'jatuh-tempo');
  set('jadwal.generate.lead_hari', '0');
  set('jadwal.generate.periode_pascabayar', 'bulan-berjalan');
  set('jadwal.generate.periode_prabayar', 'bulan-berjalan');
  set('jadwal.generate.terakhir', '');
  set('jadwal.generate.terakhir_hari', '');
  const tickJt = await jadwal.tickGenerate();
  ok(tickJt && /jatuh tempo ≤ tanggal/.test(tickJt.pesan), 'pesan menyebut batas tanggal jatuh tempo', JSON.stringify(tickJt && tickJt.pesan));
  const tbgJt = db.prepare('SELECT t.periode, l.kode, l.jatuh_tempo FROM tagihan t JOIN layanan l ON l.id=t.layanan_id ORDER BY l.kode').all();
  ok(tbgJt.length > 0, 'ada tagihan yang dibuat pada metode jatuh tempo', JSON.stringify(tbgJt));
  ok(tbgJt.every(x => Number(x.jatuh_tempo) <= hariIni), 'hanya layanan dengan jatuh tempo ≤ hari ini', JSON.stringify(tbgJt.map(x => `${x.kode}:${x.jatuh_tempo}`)));
  if (tglNanti) {
    ok(!tbgJt.some(x => x.kode === 'ckn10002'),
      `layanan jatuh tempo ${tglNanti} tidak tertagih bila hari ini ${hariIni}`, `hari ini ${hariIni}`);
  } else {
    /* Hari terakhir bulan: tidak ada tanggal di depan untuk diuji; yang penting
       aturan “jatuh tempo ≤ hari ini” — layanan jatuh tempo HARI INI ikut tertagih. */
    ok(tbgJt.some(x => x.kode === 'ckn10002'),
      `jatuh tempo = hari ini (${hariIni}) → ikut tertagih`, `hari ini ${hariIni}`);
  }
  const jumlahJt = db.prepare('SELECT COUNT(*) AS c FROM tagihan').get().c;
  const tickJt2 = await jadwal.tickGenerate();
  ok(tickJt2 === null, 'metode jatuh tempo hanya sekali per hari', JSON.stringify(tickJt2));
  ok(db.prepare('SELECT COUNT(*) AS c FROM tagihan').get().c === jumlahJt, 'tidak ada duplikasi');

  console.log('\n== Catch-up: tanggal terlewat tetap dikejar saat penjadwal jalan ==');
  set('jadwal.generate.terakhir_hari', 'kemarin-lalu'); // bukan hari ini → penjadwal jalan lagi
  const tickCatch = await jadwal.tickGenerate();
  ok(tickCatch !== null, 'penjadwal jalan lagi setelah penanda hari berbeda');
  ok(/0 tagihan dibuat/.test(tickCatch.pesan), 'tagihan yang sudah ada dilewati (idempoten)', tickCatch.pesan);
  // layanan baru dengan jatuh tempo lampau harus ikut tertagih pada putaran catch-up
  buat('Telat E', 'ckn10005', { jatuh_tempo: 1 });
  set('jadwal.generate.terakhir_hari', 'kemarin-lalu');
  const tickCatch2 = await jadwal.tickGenerate();
  ok(tickCatch2.dibuat >= 1, 'layanan baru dengan jatuh tempo lampau ikut tertagih', JSON.stringify({ d: tickCatch2.dibuat }));
  ok(db.prepare("SELECT COUNT(*) AS c FROM tagihan t JOIN layanan l ON l.id=t.layanan_id WHERE l.kode='ckn10005'").get().c === 1,
    'tagihan untuk layanan tertinggal dibuat');

  console.log('\n== 7) Pratinjau (rencana) cocok dengan hasil generate ==');
  db.prepare('DELETE FROM tagihan').run();
  set('jadwal.generate.metode', 'tanggal');
  set('jadwal.generate.tanggal', '1');
  set('jadwal.generate.periode_pascabayar', 'bulan-berjalan');
  set('jadwal.generate.periode_prabayar', 'bulan-berikutnya');
  const pratinjau = jadwal.rencana(new Date());
  const akanDibuat = pratinjau.baris.reduce((n, b) => n + b.akan_dibuat, 0);
  ok(akanDibuat === db.prepare("SELECT COUNT(*) AS c FROM layanan WHERE status IN ('aktif','isolir')").get().c,
    'pratinjau menghitung semua layanan aktif + isolir', String(akanDibuat));
  const jalankan = await jadwal.jalankanGenerate({ actor: 'uji', paksa: true });
  ok(jalankan.dibuat === akanDibuat, 'hasil generate = angka pratinjau', `${jalankan.dibuat} vs ${akanDibuat}`);
  const perPeriode = db.prepare('SELECT periode, COUNT(*) AS c FROM tagihan GROUP BY periode ORDER BY periode').all();
  ok(perPeriode.length === 2, 'dua periode terbentuk (prabayar bulan depan, pascabayar bulan ini)', JSON.stringify(perPeriode));
  ok(perPeriode.some(x => x.periode === periodeBulanDepan), 'periode bulan depan dipakai untuk prabayar');
  ok(perPeriode.some(x => x.periode === periodeBulanIni), 'periode bulan ini dipakai untuk pascabayar');

  console.log('\n== 8) Generate massal manual di halaman Generate Billing ==');
  db.prepare('DELETE FROM tagihan').run();
  r = await c.req('/admin/billing/generate');
  tok = c.csrf(r.text);
  r = await c.post('/admin/billing/generate', { _csrf: tok, periode: periodeBulanIni, jatuh_tempo: '10' });
  ok(r.status === 302 && /tagihan dibuat/.test(loc(r)), 'generate massal manual berjalan', loc(r).slice(0, 160));
  ok(db.prepare('SELECT COUNT(*) AS c FROM tagihan WHERE periode=?').get(periodeBulanIni).c > 0, 'tagihan periode terpilih dibuat');
  const isolirTagih = db.prepare("SELECT COUNT(*) AS c FROM tagihan t JOIN layanan l ON l.id=t.layanan_id WHERE l.status='isolir'").get().c;
  ok(isolirTagih > 0, 'generate massal manual juga menagih layanan isolir', String(isolirTagih));

  console.log('\n== 9) Status nonaktif → penjadwal tidak jalan ==');
  set('jadwal.generate.aktif', '0');
  set('jadwal.generate.terakhir', '');
  set('jadwal.generate.terakhir_hari', '');
  const tickOff = await jadwal.tickGenerate();
  ok(tickOff === null, 'penjadwal berhenti saat jadwal nonaktif', JSON.stringify(tickOff));

  db.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error(e); process.exit(1); });

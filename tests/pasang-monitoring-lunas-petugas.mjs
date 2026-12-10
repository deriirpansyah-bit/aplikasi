// Uji 3 permintaan:
//  1) Tiket pasang baru tersambung ke data pelanggan baru + monitoring:
//     pelanggan baru (form / tambah layanan / setujui pendaftar) → tiket kategori
//     `pemasangan` otomatis muncul di dashboard Monitoring Tiket Pasang Baru;
//     teknisi bisa ditetapkan, progress di-update, kendala dicatat saat tidak bisa
//     dipasang, dan tiket ditutup saat sudah terpasang.
//  2) Dashboard pelanggan: kartu **Total Layanan Lunas** (bulan ini) yang bisa diklik
//     ke daftar layanan lunas, plus status pembayaran di komposisi status layanan.
//  3) Inventaris: nama **petugas pengambil barang** tercatat di mutasi stok.
//
//   BC_DATA_DIR=…/.tpl2 TEST_BASE=http://127.0.0.1:6910 node tests/pasang-monitoring-lunas-petugas.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:6910';
const DATA_DIR = process.env.BC_DATA_DIR;
if (!DATA_DIR) {
  console.error('BC_DATA_DIR wajib di-set (jangan memakai DB aplikasi live).');
  process.exit(1);
}
const db = require('../src/db.js').db;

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
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const bulanIni = ymd(new Date()).slice(0, 7);

const run = async () => {
  const c = client();
  ok((await c.post('/login', { username: 'admin', password: 'admin123' })).status === 302, 'login admin');
  let r = await c.req('/admin');
  let tok = c.csrf(r.text);
  const paketId = db.prepare('SELECT id FROM paket ORDER BY id LIMIT 1').get().id;

  /* ============================ 1) tiket pasang baru otomatis ==================== */
  console.log('\n== 1) Pelanggan baru → tiket pasang baru otomatis ==');
  ok(db.prepare("SELECT value FROM settings WHERE key='pasang.auto_tiket'").get().value === '1',
    'setelan pasang.auto_tiket default aktif');

  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasien Baru Satu', telepon: '081200001001', alamat: 'Jl. Pasang No. 1',
    paket_id: String(paketId), tarif: '200000', jatuh_tempo: '10', aktif: '1',
    tanggal_daftar: ymd(new Date()), auto_isolir: '1', maks_hari_isolir: '0', kode_unik_aktif: '0',
    kirim_tagihan: '0', biaya_awal: '350000', biaya_awal_ket: 'biaya pasang'
  });
  const pid = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(r.status === 302 && !!pid, 'pelanggan baru tersimpan', loc(r).slice(0, 120));
  ok(/Tiket pasang baru TKT\/\d+\/\d+ dibuat/.test(loc(r)), 'flash menyebut tiket pasang baru dibuat', loc(r).slice(0, 200));

  const layanan = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pid);
  const tiket = db.prepare("SELECT * FROM tiket WHERE kategori='pemasangan' AND layanan_id = ?").get(layanan.id);
  ok(!!tiket, 'tiket kategori pemasangan dibuat & tertaut ke layanan');
  ok(tiket && Number(tiket.pelanggan_id) === pid, 'tiket tertaut ke pelanggan baru', tiket && String(tiket.pelanggan_id));
  ok(tiket && /Pasien Baru Satu/.test(tiket.judul) && new RegExp(layanan.kode).test(tiket.judul),
    'judul tiket memuat nama pelanggan + no. layanan', tiket && tiket.judul);
  ok(tiket && /Biaya awal: Rp 350\.000/.test(String(tiket.deskripsi)),
    'deskripsi tiket memuat biaya awal pelanggan', tiket && String(tiket.deskripsi).slice(0, 160));
  ok(tiket && /Alamat: Jl\. Pasang No\. 1/.test(String(tiket.deskripsi)), 'deskripsi memuat alamat pemasangan');
  ok(tiket && tiket.status === 'baru', 'status awal tiket = baru', tiket && tiket.status);

  r = await c.req('/admin/tiket/pasang-baru');
  const hal = r.text;
  ok(r.status === 200, 'dashboard monitoring tiket pasang baru 200', String(r.status));
  ok(/Pasien Baru Satu/.test(teks(hal)), 'tiket pelanggan baru TAMPIL di dashboard monitoring');
  ok(new RegExp(layanan.kode).test(teks(hal)), 'no. layanan tampil di monitoring', layanan.kode);
  ok(/name="assigned_to"/.test(hal), 'pemilih teknisi tersedia pada baris tiket');
  ok(/pb-form/.test(hal) && /name="aksi"/.test(hal), 'form update (progress/kendala/tutup) tersedia');
  ok(/Sudah terpasang → tutup tiket/.test(teks(hal)), 'opsi “sudah terpasang → tutup tiket” ada');
  ok(/Tidak bisa dipasang → catat kendala/.test(teks(hal)), 'opsi “tidak bisa dipasang → kendala” ada');
  ok(/Sinkron Pelanggan/.test(hal), 'tombol Sinkron Pelanggan tersedia untuk data lama');
  // Form update per baris TIDAK boleh bersarang di form kirim WA (HTML invalid →
  // browser membuang form dalam, tombol simpan tidak berfungsi).
  // Tidak ada <form> yang membungkus <form> (nested form dibuang browser → tombol mati).
  const dalamBadan = hal.slice(hal.indexOf('Monitoring Tiket Pasang Baru'), hal.indexOf('</section>', hal.indexOf('Monitoring Tiket Pasang Baru')));
  const formDibuka = (dalamBadan.match(/<form\b/g) || []).length;
  const formDitutup = (dalamBadan.match(/<\/form>/g) || []).length;
  ok(formDibuka === formDitutup, 'jumlah <form> seimbang di blok monitoring (tidak bersarang)',
    JSON.stringify({ formDibuka, formDitutup }));
  ok(/form="form-pasang-baru" name="pilih"/.test(hal) || /form="form-pasang-baru"[^>]*name="pilih"/.test(hal),
    'checkbox pilih terhubung ke form kirim WA lewat atribut form');
  ok(/type="submit" form="form-pasang-baru"/.test(hal), 'tombol kirim WA terhubung ke form kirim');
  ok(/Kendala/.test(teks(hal)), 'kartu statistik Kendala tampil');

  // Tidak menggandakan tiket bila pelanggan disimpan ulang / sinkron dijalankan
  tok = c.csrf(hal);
  await c.post('/admin/tiket/pasang-baru/sinkron', { _csrf: tok });
  ok(db.prepare("SELECT COUNT(*) c FROM tiket WHERE kategori='pemasangan' AND layanan_id=?").get(layanan.id).c === 1,
    'tiket tidak digandakan saat Sinkron Pelanggan dijalankan');

  console.log('\n== 2) Teknisi, progress, kendala, tutup tiket ==');
  const teknisi = db.prepare('SELECT id, nama FROM users WHERE aktif = 1 ORDER BY id LIMIT 1').get();
  tok = c.csrf((await c.req('/admin/tiket/pasang-baru')).text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiket.id}/update`, {
    _csrf: tok, aksi: 'progress', assigned_to: String(teknisi.id), catatan: 'kabel sudah ditarik ke rumah'
  });
  ok(r.status === 302 && /Progress tiket/.test(loc(r)), 'progress diperbarui', loc(r).slice(0, 160));
  let t2 = db.prepare('SELECT * FROM tiket WHERE id = ?').get(tiket.id);
  ok(t2.status === 'diproses', 'status menjadi diproses', t2.status);
  ok(Number(t2.assigned_to) === Number(teknisi.id), 'teknisi yang mengerjakan tersimpan', String(t2.assigned_to));
  const komentar1 = db.prepare('SELECT * FROM tiket_komentar WHERE tiket_id = ? ORDER BY id DESC LIMIT 1').get(tiket.id);
  ok(/kabel sudah ditarik/.test(String(komentar1.isi)) && new RegExp(teknisi.nama).test(String(komentar1.isi)),
    'riwayat mencatat progress + nama teknisi', komentar1.isi);

  tok = c.csrf((await c.req('/admin/tiket/pasang-baru')).text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiket.id}/update`, { _csrf: tok, aksi: 'kendala', catatan: '' });
  ok(/Isi catatan kendala/.test(loc(r)), 'kendala tanpa teks ditolak dengan pesan jelas', loc(r).slice(0, 140));

  tok = c.csrf((await c.req('/admin/tiket/pasang-baru')).text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiket.id}/update`, {
    _csrf: tok, aksi: 'kendala', assigned_to: String(teknisi.id), catatan: 'tiang listrik belum ada di lokasi'
  });
  ok(/Kendala tiket/.test(loc(r)), 'kendala dicatat', loc(r).slice(0, 160));
  t2 = db.prepare('SELECT * FROM tiket WHERE id = ?').get(tiket.id);
  ok(t2.status === 'kendala', 'status menjadi kendala', t2.status);
  ok(/tiang listrik belum ada/.test(String(t2.kendala)), 'teks kendala tersimpan di tiket', String(t2.kendala));
  r = await c.req('/admin/tiket/pasang-baru');
  ok(/tiang listrik belum ada/.test(teks(r.text)), 'kendala tampil di dashboard monitoring');
  /* Form update per baris (tiket masih terbuka) menyediakan pilihan pembayaran
     Cash/Transfer yang wajib saat aksi “sudah terpasang”. */
  ok(/name="metode_bayar"/.test(r.text), 'form update punya pilihan metode pembayaran');
  ok(/<option value="cash"/.test(r.text) && /<option value="transfer"/.test(r.text),
    'pilihan pembayaran: cash & transfer');
  ok(/Metode pembayaran/.test(teks(r.text)) && /wajib saat sudah terpasang/.test(teks(r.text)),
    'label menjelaskan pembayaran wajib saat sudah terpasang');
  ok(/data-aksi-pasang/.test(r.text), 'pilihan tindakan ditandai untuk validasi klien');

  // Menutup tiket WAJIB memilih metode pembayaran (Cash/Transfer).
  tok = c.csrf(r.text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiket.id}/update`, {
    _csrf: tok, aksi: 'tutup', assigned_to: String(teknisi.id), catatan: 'terpasang, internet normal'
  });
  ok(/Pilih metode pembayaran/.test(loc(r)), 'tutup tiket tanpa metode pembayaran ditolak', loc(r).slice(0, 160));
  ok(db.prepare('SELECT status FROM tiket WHERE id = ?').get(tiket.id).status !== 'selesai',
    'tiket tetap terbuka saat pembayaran belum dipilih');

  tok = c.csrf((await c.req('/admin/tiket/pasang-baru')).text);
  r = await c.post(`/admin/tiket/pasang-baru/${tiket.id}/update`, {
    _csrf: tok, aksi: 'tutup', assigned_to: String(teknisi.id),
    metode_bayar: 'transfer', catatan: 'terpasang, internet normal'
  });
  ok(/ditutup/.test(loc(r)), 'tiket ditutup saat sudah terpasang', loc(r).slice(0, 160));
  ok(/pembayaran Transfer/i.test(loc(r)), 'flash menyebut metode pembayaran', loc(r).slice(0, 200));
  t2 = db.prepare('SELECT * FROM tiket WHERE id = ?').get(tiket.id);
  ok(t2.status === 'selesai', 'status tiket menjadi selesai', t2.status);
  ok(!!t2.resolved_at, 'waktu selesai (resolved_at) terisi', String(t2.resolved_at));
  r = await c.req('/admin/tiket/pasang-baru');
  ok(!new RegExp(`/tiket/pasang-baru/${tiket.id}/update`).test(r.text),
    'tiket selesai tidak lagi menampilkan form update');
  ok(/Selesai terpasang/.test(teks(r.text)), 'kartu statistik “Selesai terpasang” tampil');

  console.log('\n== 2b) Metode pembayaran saat “sudah terpasang” (Cash/Transfer) ==');
  ok(String(t2.metode_bayar) === 'transfer', 'metode pembayaran tersimpan di tiket (transfer)', String(t2.metode_bayar));
  ok(/pembayaran Transfer/i.test(String(db.prepare('SELECT isi FROM tiket_komentar WHERE tiket_id=? ORDER BY id DESC LIMIT 1').get(tiket.id).isi)),
    'riwayat tiket mencatat pembayaran Transfer');
  // Tabel monitoring menampilkan kolom & nilai pembayaran.
  ok(/Pembayaran/.test(teks(r.text)), 'kolom “Pembayaran” tampil di Monitoring Tiket Pasang Baru');
  ok(/badge[^>]*>Transfer Bank<|>Transfer</.test(r.text) || /Transfer/.test(teks(r.text)),
    'nilai pembayaran Transfer tampil di tabel monitoring');
  ok(/Pembayaran (Tunai|Cash)|Pembayaran Transfer/i.test(teks(r.text)), 'ringkasan kartu pembayaran tampil');
  // Filter pembayaran
  r = await c.req('/admin/tiket/pasang-baru?bayar=transfer');
  ok(new RegExp(tiket.nomor.replace(/\//g, '\\/')).test(teks(r.text)), 'filter ?bayar=transfer menampilkan tiketnya');
  r = await c.req('/admin/tiket/pasang-baru?bayar=cash');
  ok(!new RegExp(tiket.nomor.replace(/\//g, '\\/')).test(teks(r.text)), 'filter ?bayar=cash tidak memuat tiket transfer');
  // Export memuat kolom pembayaran
  r = await c.req('/admin/tiket/pasang-baru?export=1');
  ok(/Pembayaran/.test(r.text), 'export CSV memuat kolom Pembayaran');
  // Variabel WA + template memuat metode pembayaran
  const notifLib = require('../src/lib/notif.js');
  const vBayar = notifLib.variabel({ tiket: { metode_bayar: 'cash' } });
  ok(/Tunai|Cash/i.test(String(vBayar.metodebayar)), 'variabel {metodebayar} terisi dari tiket', String(vBayar.metodebayar));
  ok(String(notifLib.variabel({}).metodebayar) === '', 'variabel {metodebayar} kosong bila belum dipilih');
  const tplGrup = db.prepare("SELECT isi FROM wa_template WHERE kode='tiket_pasang_selesai_grup'").get().isi;
  const tplPel = db.prepare("SELECT isi FROM wa_template WHERE kode='tiket_pasang_selesai_pelanggan'").get().isi;
  ok(/\{metodebayar\}/.test(tplGrup), 'template grup “pasang selesai” memuat {metodebayar}');
  ok(/\{metodebayar\}/.test(tplPel), 'template pelanggan “pasang selesai” memuat {metodebayar}');
  ok(/Pembayaran: \{metodebayar\}/.test(tplGrup) && /Pembayaran: \{metodebayar\}/.test(tplPel),
    'kedua template menampilkan baris “Pembayaran: …”');
  // Template pesan: variabel terdaftar di halaman Template Pesan
  r = await c.req('/admin/integrasi/whatsapp/template?tpl=tiket_pasang_selesai_grup');
  ok(/data-var="\{metodebayar\}"/.test(r.text), 'daftar variabel Template Pesan memuat {metodebayar}');
  ok(/Metode Pembayaran Pemasangan/.test(teks(r.text)), 'label variabel metode pembayaran dijelaskan');

  // Setelah tiket ditutup, pelanggan lain+tiket baru tetap bisa dibuat (tidak idempoten silang)
  tok = c.csrf((await c.req('/admin/pelanggan/baru')).text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pasien Baru Dua', telepon: '081200001002', alamat: 'Jl. Pasang No. 2',
    paket_id: String(paketId), tarif: '150000', jatuh_tempo: '10', aktif: '1',
    tanggal_daftar: ymd(new Date()), auto_isolir: '1', maks_hari_isolir: '0', kode_unik_aktif: '0', kirim_tagihan: '0'
  });
  const pid2 = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(db.prepare("SELECT COUNT(*) c FROM tiket WHERE kategori='pemasangan' AND pelanggan_id=?").get(pid2).c === 1,
    'pelanggan berikutnya juga mendapat tiket pasang baru');

  console.log('\n== 3) Tiket dari pendaftar yang disetujui & layanan tambahan ==');
  const infoP = db.prepare(`INSERT INTO pendaftar (nama, telepon, alamat, paket_id, area_id, koordinat, sumber, status, created_at)
    VALUES ('Pendaftar Uji', '081200001003', 'Jl. Daftar No. 3', ?, NULL, '', 'web', 'baru', ?)`)
    .run(paketId, new Date().toISOString());
  r = await c.req('/admin/pendaftar');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pendaftar/${infoP.lastInsertRowid}/setujui`, { _csrf: tok });
  const pidDaftar = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(!!pidDaftar, 'pendaftar disetujui menjadi pelanggan', loc(r).slice(0, 120));
  ok(/Tiket pasang baru/.test(loc(r)), 'setujui pendaftar juga membuat tiket pasang baru', loc(r).slice(0, 200));
  ok(db.prepare("SELECT COUNT(*) c FROM tiket WHERE kategori='pemasangan' AND pelanggan_id=?").get(pidDaftar).c === 1,
    'tiket pemasangan dibuat untuk pendaftar yang disetujui');

  r = await c.req(`/admin/pelanggan/${pid2}`);
  tok = c.csrf(r.text);
  r = await c.post(`/admin/pelanggan/${pid2}/layanan`, { _csrf: tok, paket_id: String(paketId), tarif: '175000', jatuh_tempo: '10' });
  const layanan2 = db.prepare('SELECT * FROM layanan WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 1').get(pid2);
  ok(/Tiket pasang baru/.test(loc(r)), 'menambah layanan juga membuat tiket pasang baru', loc(r).slice(0, 200));
  ok(db.prepare("SELECT COUNT(*) c FROM tiket WHERE kategori='pemasangan' AND layanan_id=?").get(layanan2.id).c === 1,
    'tiket untuk layanan tambahan tertaut ke layanan yang benar');

  /* ========== 3a) tombol “tambah tiket pasang baru” → form Pelanggan Baru ====== */
  console.log('\n== 3a) Tambah tiket pasang baru diarahkan ke form Pelanggan Baru ==');
  r = await c.req('/admin/tiket/pasang-baru');
  ok(new RegExp(`href="/admin/pelanggan/baru\\?dari=pasang-baru"`).test(r.text),
    'tombol “Tiket Pasang Baru” menuju form Pelanggan Baru', 'pelanggan/baru?dari=pasang-baru');
  ok(!/\/admin\/tiket\/baru\?kategori=pemasangan/.test(r.text),
    'dashboard monitoring tidak lagi menaut ke form tiket generik');
  ok(/Tambah Pelanggan Baru/.test(r.text), 'tombol “Tambah Pelanggan Baru” tersedia');

  r = await c.req('/admin/tiket/baru?kategori=pemasangan');
  const keForm = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /\/admin\/pelanggan\/baru\?dari=pasang-baru/.test(keForm),
    'GET form tiket kategori pemasangan dialihkan ke form Pelanggan Baru', `${r.status} ${keForm}`);

  r = await c.req('/admin/pelanggan/baru?dari=pasang-baru');
  ok(r.status === 200, 'form Pelanggan Baru terbuka', String(r.status));
  const formPasang = r.text;
  ok(/id="form-pelanggan"/.test(formPasang), 'memakai form Pelanggan Baru (id form-pelanggan)');
  // Isian & fungsi sama dengan form tambah pelanggan baru:
  ['nama', 'telepon', 'alamat', 'paket_id', 'tarif', 'jatuh_tempo', 'biaya_awal', 'isolir_tanggal',
    'mikrotik_id', 'pppoe_user', 'serial_number', 'odp_id', 'kode_unik_manual'].forEach((f) => {
    ok(new RegExp(`name="${f}"`).test(formPasang), `isian form Pelanggan Baru tersedia: ${f}`);
  });
  ok(/Tiket Pasang Baru\./.test(formPasang) && /Monitoring Tiket Pasang Baru/.test(formPasang),
    'form menjelaskan bahwa simpan membuat tiket pasang baru otomatis');
  ok(/Data Pelanggan/.test(formPasang) && /Konfigurasi Mikrotik/.test(formPasang) && /Billing/.test(formPasang)
    && /Isolir/.test(formPasang), 'kartu form sama dengan tambah pelanggan baru');
  // Form “biasa” (tanpa ?dari=) tidak menampilkan banner tiket pasang baru.
  r = await c.req('/admin/pelanggan/baru');
  ok(!/Form ini adalah <strong>form Pelanggan Baru<\/strong>/.test(r.text),
    'form pelanggan baru biasa tanpa banner tiket pasang baru');

  // Menyimpan dari form ini benar-benar membuat pelanggan + tiket pasang baru.
  const jumlahTiketSebelum = db.prepare("SELECT COUNT(*) AS c FROM tiket WHERE kategori='pemasangan'").get().c;
  tok = c.csrf(formPasang);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, dari: 'pasang-baru', nama: 'Pasang Dari Form', telepon: '081200001100',
    alamat: 'Jl. Dari Form No. 9', paket_id: String(paketId), tarif: '210000', jatuh_tempo: '10', aktif: '1',
    tanggal_daftar: ymd(new Date()), auto_isolir: '1', maks_hari_isolir: '0', isolir_tanggal: '15',
    biaya_awal: '275000', kode_unik_aktif: '0', kirim_tagihan: '0'
  });
  const pidForm = Number((/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1]);
  ok(!!pidForm && /Tiket pasang baru TKT\//.test(loc(r)),
    'menyimpan form Pelanggan Baru membuat tiket pasang baru', loc(r).slice(0, 180));
  ok(db.prepare("SELECT COUNT(*) AS c FROM tiket WHERE kategori='pemasangan'").get().c === jumlahTiketSebelum + 1,
    'jumlah tiket pasang baru bertambah tepat satu');
  const tiketForm = db.prepare("SELECT * FROM tiket WHERE kategori='pemasangan' AND pelanggan_id=?").get(pidForm);
  ok(!!tiketForm && /Pasang Dari Form/.test(tiketForm.judul), 'tiket tertaut ke pelanggan dari form');
  ok(tiketForm && /Biaya awal: Rp 275\.000/.test(String(tiketForm.deskripsi)), 'deskripsi tiket memuat biaya awal');
  r = await c.req('/admin/tiket/pasang-baru');
  ok(new RegExp(tiketForm.nomor.replace(/\//g, '\\/')).test(teks(r.text)),
    'tiket hasil form langsung tampil di dashboard monitoring', tiketForm.nomor);

  /* ===================== 3b) dua dashboard tiket DIPISAH ======================= */
  console.log('\n== 3b) Dashboard Tiket Pasang Baru & Tiket Gangguan dipisah ==');

  // Menu: Tiket Pasang Baru pindah dari grup “Gangguan & Tiket” ke grup “Pelanggan”.
  const ui = require('../src/ui.js');
  const NAV = ui.NAV || [];
  const grupPasang = NAV.find(gr => gr.items.some(it => it.href === '/admin/tiket/pasang-baru'));
  ok(!!grupPasang && grupPasang.group === 'Pelanggan',
    'menu “Tiket Pasang Baru” ada di grup Pelanggan', grupPasang && grupPasang.group);
  const grupGangguan = NAV.find(gr => gr.group === 'Gangguan & Tiket');
  ok(grupGangguan && !grupGangguan.items.some(it => it.href === '/admin/tiket/pasang-baru'),
    'menu “Tiket Pasang Baru” TIDAK lagi di grup Gangguan & Tiket');
  ok(grupGangguan && grupGangguan.items.some(it => it.href === '/admin/tiket'),
    'grup Gangguan & Tiket tetap punya daftar tiket gangguan');

  r = await c.req('/admin');
  const dash2 = r.text;
  ok(/class="tiket-panel"[^>]*data-panel="pasang-baru"|data-panel="pasang-baru"/.test(dash2),
    'dashboard pelanggan punya panel Tiket Pasang Baru');
  ok(/data-panel="gangguan"/.test(dash2), 'dashboard pelanggan punya panel Tiket Gangguan');
  ok(/Dashboard Tiket Pasang Baru/.test(dash2) && /Dashboard Tiket Gangguan/.test(dash2),
    'judul kedua panel tiket berbeda & jelas');
  ok(/Monitoring Pasang Baru/.test(dash2), 'panel pasang baru menaut ke monitoring');
  ok(/Daftar Tiket Gangguan/.test(dash2), 'panel gangguan menaut ke daftar tiket gangguan');
  ok(/class="dash-tiket"/.test(dash2), 'kedua panel berada di grid terpisah (.dash-tiket)');

  // Halaman Tiket Gangguan tidak lagi menampilkan tiket pasang baru.
  r = await c.req('/admin/tiket');
  const halGangguan = r.text;
  ok(r.status === 200 && /Dashboard Tiket Gangguan/.test(halGangguan), 'halaman daftar tiket = Dashboard Tiket Gangguan',
    String(r.status));
  ok(/id="tab-dashboard-tiket"/.test(halGangguan), 'tab pemisah dua dashboard tiket ada');
  ok(/href="\/admin\/tiket\/pasang-baru"[^>]*>Tiket Pasang Baru</.test(halGangguan), 'tab menuju dashboard pasang baru');
  const judulPasang = /Pemasangan baru Pasien Baru Satu/;
  ok(!judulPasang.test(teks(halGangguan)) && !new RegExp(tiket.nomor.replace(/\//g, '\\/')).test(teks(halGangguan)),
    'tiket pasang baru TIDAK muncul di dashboard gangguan', tiket.nomor);
  const tiketGangguan = db.prepare(`INSERT INTO tiket (nomor, pelanggan_id, layanan_id, kategori, sumber, judul, deskripsi,
      prioritas, status, sla_jam, created_at, updated_at)
    VALUES ('TKT-GG-SEP', ?, ?, 'putus', 'admin', 'Gangguan pisah dashboard', 'LOS merah', 'tinggi', 'baru', 8, ?, ?)`)
    .run(pid, layanan.id, new Date().toISOString(), new Date().toISOString());
  r = await c.req('/admin/tiket');
  ok(/Gangguan pisah dashboard/.test(teks(r.text)), 'tiket gangguan tampil di dashboard gangguan');
  ok(!judulPasang.test(teks(r.text)), 'tiket pasang baru tetap tidak ikut di dashboard gangguan');
  r = await c.req('/admin/tiket?kategori=semua');
  ok(judulPasang.test(teks(r.text)) && /Gangguan pisah dashboard/.test(teks(r.text)),
    '?kategori=semua menampilkan kedua jenis tiket');

  // Dashboard pasang baru hanya berisi tiket pemasangan.
  r = await c.req('/admin/tiket/pasang-baru');
  // Tabel monitoring menampilkan NO. TIKET + pelanggan (bukan judul tiket).
  ok(new RegExp(tiket.nomor.replace(/\//g, '\\/')).test(teks(r.text))
    || /Pasien Baru Satu/.test(teks(r.text)), 'dashboard pasang baru menampilkan tiketnya', tiket.nomor);
  ok(!/Gangguan pisah dashboard/.test(teks(r.text)), 'tiket gangguan tidak ikut di dashboard pasang baru');
  ok(/Pelanggan/.test(teks(r.text).slice(0, 400)) && /Tiket Gangguan/.test(r.text),
    'dashboard pasang baru menjelaskan posisinya (menu Pelanggan) & tautan ke dashboard gangguan');

  /* ============================ 2) dashboard layanan lunas ====================== */
  console.log('\n== 4) Dashboard: Total Layanan Lunas bulan ini ==');
  // Buat 2 invoice lunas + 1 belum lunas pada periode berjalan.
  const buatTagihan = (layananId, pelId, nomor, status) => db.prepare(`INSERT INTO tagihan
    (nomor, pelanggan_id, layanan_id, periode, jumlah, pajak, biaya_admin, diskon, denda, total, dibayar,
     jatuh_tempo, status, created_at, catatan)
    VALUES (?,?,?,?,150000,0,0,0,0,150000,?,?,'belum',?,'uji lunas')`).run(
    nomor, pelId, layananId, bulanIni, status === 'lunas' ? 150000 : 0,
    `${bulanIni}-10`, new Date().toISOString()).lastInsertRowid;
  const tagLunas1 = buatTagihan(layanan.id, pid, 'INV-LUNAS-1', 'lunas');
  db.prepare("UPDATE tagihan SET status='lunas' WHERE id=?").run(tagLunas1);
  const tagLunas2 = buatTagihan(layanan2.id, pid2, 'INV-LUNAS-2', 'lunas');
  db.prepare("UPDATE tagihan SET status='lunas' WHERE id=?").run(tagLunas2);

  const lunasDb = db.prepare(`SELECT COUNT(DISTINCT layanan_id) AS c FROM tagihan WHERE periode=? AND status='lunas'`).get(bulanIni).c;
  const belumDb = db.prepare(`SELECT COUNT(DISTINCT layanan_id) AS c FROM tagihan WHERE periode=? AND status IN ('belum','sebagian')`).get(bulanIni).c;
  ok(lunasDb >= 2, 'data uji: minimal 2 layanan lunas bulan ini', String(lunasDb));

  r = await c.req('/admin');
  const dash = r.text;
  const kartu = [...dash.matchAll(/<a class="stat-card kpi-card kpi-link" href="([^"]+)"[^>]*>\s*<span class="kpi-label">([^<]+)<\/span>\s*<strong class="kpi-value"[^>]*>([^<]+)<\/strong>/g)]
    .map(m => ({ href: m[1], label: m[2].trim(), nilai: m[3].trim() }));
  const kLunas = kartu.find(x => x.label === 'Total Layanan Lunas');
  ok(kartu.length === 5, 'dashboard punya 5 kartu KPI', JSON.stringify(kartu.map(k => k.label)));
  ok(!!kLunas, 'kartu “Total Layanan Lunas” ada');
  ok(kLunas && kLunas.nilai === String(lunasDb), 'angka kartu = jumlah layanan lunas bulan ini',
    `${kLunas && kLunas.nilai} vs ${lunasDb}`);
  ok(kLunas && kLunas.href === `/admin/layanan?lunas=${bulanIni}`, 'kartu menaut ke daftar layanan lunas bulan ini',
    kLunas && kLunas.href);
  ok(/class="pay-row"/.test(dash) && (/Lunas/.test(teks(dash)) && /Belum lunas/.test(teks(dash))),
    'status pembayaran periode berjalan tampil di komposisi status layanan');
  ok((dash.match(/class="pay-row"/g) || []).length === 2, 'dua baris status pembayaran (lunas & belum lunas)');
  ok(/Lunas Bulan Ini/.test(teks(dash)) && /Belum Lunas Bulan Ini/.test(teks(dash)),
    'panel kesehatan layanan menampilkan lunas & belum lunas bulan ini');

  console.log('\n== 5) Klik kartu → daftar layanan lunas ==');
  r = await c.req(`/admin/layanan?lunas=${bulanIni}`);
  ok(r.status === 200, 'halaman daftar layanan (lunas) 200', String(r.status));
  const teksLunas = teks(r.text);
  ok(new RegExp(`${lunasDb} layanan`).test(teksLunas), 'banner menyebut jumlah layanan lunas', String(lunasDb));
  ok(/layanan lunas/.test(teksLunas) && /Tampilkan semua layanan/.test(teksLunas), 'banner menjelaskan filter aktif');
  ok(new RegExp(layanan.kode).test(teksLunas) && new RegExp(layanan2.kode).test(teksLunas),
    'kedua layanan lunas tampil di daftar', `${layanan.kode} / ${layanan2.kode}`);

  // Layanan yang belum lunas tidak ikut tampil
  const layananBelum = db.prepare('SELECT * FROM layanan WHERE id NOT IN (?,?) ORDER BY id DESC LIMIT 1')
    .get(layanan.id, layanan2.id);
  if (layananBelum) {
    buatTagihan(layananBelum.id, layananBelum.pelanggan_id, 'INV-BELUM-1', 'belum');
    r = await c.req(`/admin/layanan?lunas=${bulanIni}`);
    ok(!new RegExp(layananBelum.kode).test(teks(r.text)), 'layanan belum lunas tidak masuk daftar lunas', layananBelum.kode);
    r = await c.req(`/admin/layanan?lunas=${bulanIni}&tagihan=belum`);
    ok(new RegExp(layananBelum.kode).test(teks(r.text)), 'filter kebalikan (&tagihan=belum) menampilkan yang belum lunas', layananBelum.kode);
  }

  /* ============================ 3) petugas mutasi stok ========================== */
  console.log('\n== 6) Inventaris: nama petugas pengambil barang di mutasi ==');
  const infoItem = db.prepare(`INSERT INTO inventaris_item (kode, nama, stok, stok_awal, harga_jual, tracking, created_at)
    VALUES ('UJI-PETUGAS', 'Kabel Drop 100m', 10, 10, 250000, 'quantity', ?)`).run(new Date().toISOString());
  const itemId = infoItem.lastInsertRowid;

  r = await c.req('/admin/inventaris/mutasi');
  ok(r.status === 200, 'halaman mutasi stok 200', String(r.status));
  ok(/name="petugas"/.test(r.text), 'form catat mutasi punya field “Nama petugas pengambil”');
  ok(/Petugas pengambil/.test(teks(r.text)), 'tabel mutasi punya kolom petugas pengambil');

  tok = c.csrf(r.text);
  r = await c.post('/admin/inventaris/mutasi', {
    _csrf: tok, item_id: String(itemId), tanggal: ymd(new Date()), tipe: 'keluar', jumlah: '3',
    ref: 'SJ-001', keterangan: 'untuk pemasangan', petugas: 'Teja Pratama'
  });
  ok(r.status === 302, 'mutasi keluar tersimpan', String(r.status));
  ok(/Petugas pengambil: Teja Pratama/.test(loc(r)), 'flash menyebut petugas pengambil', loc(r).slice(0, 180));
  const mut = db.prepare('SELECT * FROM stok_mutasi WHERE item_id = ? ORDER BY id DESC LIMIT 1').get(itemId);
  ok(mut && mut.petugas === 'Teja Pratama', 'nama petugas tersimpan di baris mutasi', mut && mut.petugas);
  ok(mut && /admin/i.test(String(mut.user_nama)), 'akun yang mencatat tetap tersimpan terpisah', mut && mut.user_nama);
  ok(Number(db.prepare('SELECT stok FROM inventaris_item WHERE id=?').get(itemId).stok) === 7, 'stok berkurang menjadi 7');

  r = await c.req('/admin/inventaris/mutasi');
  ok(/Teja Pratama/.test(teks(r.text)), 'nama petugas tampil di tabel mutasi');
  r = await c.req(`/admin/inventaris/${itemId}`);
  ok(/Teja Pratama/.test(teks(r.text)), 'nama petugas tampil di kartu stok barang', itemId);
  r = await c.req(`/admin/inventaris/kartu?item=${itemId}`);
  ok(/Teja Pratama/.test(teks(r.text)), 'nama petugas tampil di halaman Kartu Stok');

  // Mutasi keluar tanpa petugas → memakai nama pengguna yang mencatat (tidak kosong).
  tok = c.csrf((await c.req('/admin/inventaris/mutasi')).text);
  await c.post('/admin/inventaris/mutasi', {
    _csrf: tok, item_id: String(itemId), tanggal: ymd(new Date()), tipe: 'keluar', jumlah: '1', keterangan: 'tanpa nama'
  });
  const mut2 = db.prepare('SELECT * FROM stok_mutasi WHERE item_id = ? ORDER BY id DESC LIMIT 1').get(itemId);
  ok(mut2 && /admin/i.test(String(mut2.petugas)), 'mutasi keluar tanpa nama petugas memakai akun pencatat', mut2 && mut2.petugas);

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} cek lulus, ${fail} gagal`);
  if (fail) { console.log('Gagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch((e) => { console.error('FATAL', e); process.exit(1); });

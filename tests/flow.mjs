// Uji alur HTTP BillingNet (tanpa browser). Jalankan bersama server di satu perintah Bash.
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5091';
let cookie = '';
let pass = 0, fail = 0;
const errors = [];

function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}

async function req(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    redirect: 'manual',
    headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) }
  });
  const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of set) {
    const [pair] = c.split(';');
    if (pair.startsWith('bc_sid=')) cookie = pair;
  }
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}

function csrf(html) {
  const m = /name="_csrf" value="([^"]+)"/.exec(html);
  return m ? m[1] : '';
}

function form(obj) {
  return new URLSearchParams(Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null))).toString();
}

async function post(path, data, opts = {}) {
  return req(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(data), ...opts });
}

const run = async () => {
  console.log('\n== Publik ==');
  let r = await req('/');
  ok(r.status === 200 && r.text.includes('mk-topbar') && r.text.includes('class="mk-paket'),
    'beranda publik tampil (tampilan website baru)', String(r.status));
  r = await post('/daftar', { nama: 'Budi Santoso', telepon: '081234567890', email: 'budi@example.com', alamat: 'Jl. Merdeka 10', paket_id: '1' });
  ok(r.status === 302, 'pendaftaran publik tersimpan', r.status + ' ' + r.text.slice(0, 80));

  console.log('\n== Login ==');
  r = await post('/login', { username: 'admin', password: 'salah' });
  ok(r.status === 302 && /err=/.test(r.headers.get('location') || ''), 'login salah ditolak');
  r = await post('/login', { username: 'admin', password: 'admin123' });
  ok(r.status === 302 && (r.headers.get('location') || '').endsWith('/admin'), 'login admin berhasil');
  r = await req('/admin');
  ok(r.status === 200 && r.text.includes('Dashboard'), 'dashboard tampil');
  const token = csrf(r.text);
  ok(!!token, 'CSRF token terbaca');

  console.log('\n== Master & area ==');
  r = await post('/admin/master/paket', { _csrf: token, nama: 'Paket Uji 15 Mbps', kode: 'U15', kecepatan_down: '15', kecepatan_up: '15', harga: '175000', pajak_persen: '0', urutan: '9', aktif: '1', keterangan: 'paket uji' });
  ok(r.status === 302, 'tambah paket via master');
  r = await post('/admin/area', { _csrf: token, kode_area: 'UJI-01', nama: 'Area Uji', alamat: 'Jl. Uji', koordinat: '-6.9,107.6', operator: 'Tim Uji', publik: '1', aktif: '1' });
  ok(r.status === 302, 'tambah area');
  r = await req('/admin/area');
  ok(r.text.includes('UJI-01'), 'area tampil di daftar');
  const areaId = (/\/admin\/area\/(\d+)/.exec(r.text) || [])[1];
  ok(!!areaId, 'id area terbaca');

  r = await post('/admin/odc', { _csrf: token, kode: 'ODC-UJI', nama: 'ODC Uji', area_id: areaId, port_total: '48', koordinat: '-6.901,107.601' });
  ok(r.status === 302, 'tambah ODC');
  r = await post('/admin/odp', { _csrf: token, kode: 'ODP-UJI', nama: 'ODP Uji', area_id: areaId, kapasitas: '8', koordinat: '-6.902,107.602' });
  ok(r.status === 302, 'tambah ODP');
  r = await req('/admin/odp');
  ok(r.text.includes('ODP-UJI') && r.text.includes('ODC-UJI'), 'ODC & ODP tampil');

  console.log('\n== Pendaftar & pelanggan ==');
  r = await req('/admin/pendaftar');
  ok(r.text.includes('Budi Santoso'), 'pendaftar masuk daftar admin');
  const pendaftarId = (/\/admin\/pendaftar\/(\d+)\/setujui/.exec(r.text) || [])[1];
  r = await post(`/admin/pendaftar/${pendaftarId}/setujui`, { _csrf: token });
  ok(r.status === 302 && /\/admin\/pelanggan\/\d+/.test(r.headers.get('location') || ''), 'pendaftar disetujui jadi pelanggan', r.headers.get('location'));
  r = await req('/admin/pelanggan');
  ok(r.text.includes('Budi Santoso'), 'pelanggan tampil');

  r = await post('/admin/pelanggan', { _csrf: token, nama: 'Siti Aminah', telepon: '082233445566', email: 'siti@example.com',
    alamat: 'Jl. Sudirman 2', area_id: areaId, tanggal_daftar: new Date().toISOString().slice(0, 10), aktif: '1',
    paket_id: '1', tarif: '200000', jatuh_tempo: '10', pppoe_user: 'siti01', pppoe_pass: 'rahasia' });
  ok(r.status === 302 && /\/admin\/pelanggan\/\d+/.test(r.headers.get('location') || ''), 'pelanggan + layanan dibuat');
  const pelanggan2 = (/\/admin\/pelanggan\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];

  r = await req('/admin/layanan');
  const layananId = (/\/admin\/layanan\/(\d+)/.exec(r.text) || [])[1];
  ok(!!layananId, 'layanan terbentuk');

  console.log('\n== Billing ==');
  const periode = new Date().toISOString().slice(0, 7);
  r = await post('/admin/billing/generate', { _csrf: token, periode, jatuh_tempo: '10' });
  ok(r.status === 302, 'generate billing');
  r = await req(`/admin/tagihan?periode=${periode}`);
  const jumlahTagihan = (r.text.match(/\/admin\/tagihan\/\d+/g) || []).length;
  ok(jumlahTagihan >= 2, 'tagihan massal terbuat (' + jumlahTagihan + ')', String(jumlahTagihan));
  const tagihanId = (/\/admin\/tagihan\/(\d+)/.exec(r.text) || [])[1];
  r = await post('/admin/billing/generate', { _csrf: token, periode, jatuh_tempo: '10' });
  r = await req(`/admin/tagihan?periode=${periode}`);
  ok((r.text.match(/\/admin\/tagihan\/\d+/g) || []).length === jumlahTagihan, 'generate ulang tidak menduplikasi tagihan');

  r = await req(`/admin/tagihan/${tagihanId}`);
  ok(r.status === 200 && /Catat Pembayaran/.test(r.text), 'detail tagihan tampil');
  const totalTagihan = Number((/name="jumlah"[^>]*value="(\d+)"/.exec(r.text) || [])[1] || 0);
  ok(totalTagihan > 0, 'sisa tagihan terbaca ' + totalTagihan);
  r = await post(`/admin/tagihan/${tagihanId}/bayar`, { _csrf: token, jumlah: String(totalTagihan), tanggal: new Date().toISOString().slice(0, 10), referensi: 'UJI-001' });
  ok(r.status === 302, 'pembayaran dicatat');
  r = await req(`/admin/tagihan/${tagihanId}`);
  ok(/Lunas/.test(r.text), 'status tagihan lunas');
  r = await req('/admin/keuangan');
  ok(r.text.includes('UJI-001') || /Pembayaran INV/.test(r.text), 'pembayaran masuk buku kas');

  r = await req(`/admin/tagihan/${tagihanId}/cetak`);
  ok(r.status === 200 && /INVOICE/.test(r.text), 'invoice cetak tersedia');
  r = await req('/invoice/' + encodeURIComponent((/INV\/\d{4}\/\d+/.exec(r.text) || [])[0] || ''));
  ok(r.status === 200, 'invoice publik bisa dibuka');

  console.log('\n== Tiket & dispatch ==');
  r = await post('/admin/tiket', { _csrf: token, judul: 'Internet mati total', kategori: 'putus', prioritas: 'tinggi', deskripsi: 'Lampu LOS merah', sla_jam: '8' });
  ok(r.status === 302 && /\/admin\/tiket\/\d+/.test(r.headers.get('location') || ''), 'tiket dibuat');
  const tiketId = (/\/admin\/tiket\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  r = await post(`/admin/tiket/${tiketId}/komentar`, { _csrf: token, isi: 'Sudah dicek, perlu ganti patchcord.' });
  ok(r.status === 302, 'komentar tiket');
  r = await post(`/admin/tiket/${tiketId}/status`, { _csrf: token, status: 'diproses' });
  ok(r.status === 302, 'ubah status tiket');
  r = await req('/admin/tiket');
  ok(r.text.includes('Internet mati total'), 'tiket tampil di daftar');
  const userId = (() => { const m = /name="teknisi_id"[\s\S]*?value="(\d+)"/.exec(r.text); return m ? m[1] : '1'; })();

  console.log('\n== Jaringan ==');
  r = await post('/admin/mikrotik', { _csrf: token, nama: 'RB Uji', host: '127.0.0.1', api_port: '9', username: 'admin', password: 'x', mode: 'rest' });
  ok(r.status === 302, 'tambah perangkat mikrotik');
  const mtId = (/\/admin\/mikrotik\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  r = await post(`/admin/mikrotik/${mtId}/tes`, { _csrf: token });
  ok(r.status === 302 && /err=/.test(r.headers.get('location') || ''), 'tes koneksi gagal dengan pesan nyata (tanpa simulasi)');
  r = await req(`/admin/mikrotik/${mtId}`);
  ok(r.status === 200 && /RB Uji/.test(r.text), 'detail mikrotik tampil');
  r = await post('/admin/olt', { _csrf: token, nama: 'OLT Uji', host: '127.0.0.1', port: '9', username: 'admin', password: 'x', vendor: 'zte' });
  ok(r.status === 302, 'tambah OLT');
  const oltId = (/\/admin\/olt\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  r = await post(`/admin/olt/${oltId}/tes`, { _csrf: token });
  ok(r.status === 302, 'tes OLT mengembalikan hasil nyata');

  console.log('\n== Keuangan & penjualan ==');
  r = await post('/admin/keuangan', { _csrf: token, jenis: 'keluar', tanggal: new Date().toISOString().slice(0, 10), kategori: 'operasional', keterangan: 'Beli bensin', nominal: '75000' });
  ok(r.status === 302, 'pengeluaran kas dicatat');
  r = await post('/admin/keuangan/mutasi', { _csrf: token, tanggal: new Date().toISOString().slice(0, 10), tipe: 'masuk', jumlah: '200000', keterangan: 'Transfer masuk' });
  ok(r.status === 302, 'mutasi bank manual');
  r = await post('/admin/billing/rekonsiliasi/auto', { _csrf: token });
  ok(r.status === 302, 'rekonsiliasi otomatis berjalan');

  r = await post('/admin/penjualan/mitra', { _csrf: token, nama: 'Mitra Uji', telepon: '0812', fee_tipe: 'persen', fee_nilai: '10', aktif: '1' });
  ok(r.status === 302, 'mitra dibuat');
  r = await req('/admin/penjualan/mitra');
  const mitraId = (/name="id" value="(\d+)"/.exec(r.text) || [])[1] || '';
  r = await req('/admin/penjualan');
  const mitraOpt = (/name="mitra_id"[\s\S]*?<option value="(\d+)"/.exec(r.text) || [])[1];
  r = await post('/admin/penjualan', { _csrf: token, tanggal: new Date().toISOString().slice(0, 10), jenis: 'pemasangan', mitra_id: mitraOpt, pelanggan_id: pelanggan2, nilai: '500000', fee_tipe: 'persen', fee_nilai: '10', catatan: '' });
  ok(r.status === 302, 'penjualan dicatat');
  r = await req('/admin/penjualan/fee');
  ok(r.text.includes('Mitra Uji') && r.text.includes('50.000'), 'fee otomatis 10% = Rp 50.000');

  console.log('\n== Inventaris ==');
  r = await post('/admin/inventaris', { _csrf: token, kode: 'BRG-UJI', nama: 'Patchcord SC', kategori_id: '1', satuan_id: '1', gudang_id: '1', stok_awal: '20', stok_min: '5', hpp: '15000', harga_jual: '25000' });
  ok(r.status === 302, 'barang inventaris dibuat');
  const itemId = (/\/admin\/inventaris\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  r = await post('/admin/inventaris/mutasi', { _csrf: token, item_id: itemId, tanggal: new Date().toISOString().slice(0, 10), tipe: 'keluar', jumlah: '3', keterangan: 'Pemasangan' });
  ok(r.status === 302, 'mutasi keluar stok');
  r = await req(`/admin/inventaris/${itemId}`);
  ok(/\b17\b/.test(r.text) && /Kartu Stok/.test(r.text), 'stok berkurang menjadi 17');
  r = await post('/admin/inventaris/pickup', { _csrf: token, pelanggan_id: pelanggan2, item_id: itemId, jumlah: '2', tanggal: new Date().toISOString().slice(0, 10) });
  ok(r.status === 302, 'permintaan pickup');
  r = await req('/admin/inventaris/laporan');
  ok(r.status === 200 && /Laporan Stok|Nilai Stok/i.test(r.text), 'laporan stok tampil');

  console.log('\n== SDM ==');
  r = await post('/admin/pengguna', { _csrf: token, nama: 'Teknisi Uji', username: 'teknisi1', password: 'teknisi123', role: 'teknisi', aktif: '1', gaji_pokok: '4000000' });
  ok(r.status === 302, 'pengguna baru dibuat');
  r = await req('/admin/pengguna');
  const teknisiId = (/\/admin\/pengguna\/(\d+)\/edit/.exec(r.text) || [])[1];
  r = await post('/admin/absensi', { _csrf: token, user_id: teknisiId, tanggal: new Date().toISOString().slice(0, 10), status: 'hadir', masuk: '08:00', keluar: '17:00' });
  ok(r.status === 302, 'absensi dicatat');
  r = await post('/admin/penggajian/generate', { _csrf: token, periode });
  ok(r.status === 302, 'slip gaji digenerate');
  r = await req(`/admin/penggajian?periode=${periode}`);
  ok(r.text.includes('Teknisi Uji'), 'slip gaji teknisi tampil');

  console.log('\n== Integrasi & webhook ==');
  r = await req('/admin/integrasi');
  ok(r.status === 200 && /WhatsApp Gateway/.test(r.text), 'halaman integrasi tampil');
  r = await post('/admin/integrasi/whatsapp', { _csrf: token, provider: 'starsender', api_key: '', base_url: 'https://api.starsender.online', negara: '62' });
  ok(r.status === 302, 'simpan konfigurasi WA');
  r = await post('/admin/integrasi/tes/whatsapp', { _csrf: token, nomor: '08123456789' });
  ok(/err=/.test(r.headers.get('location') || ''), 'kirim WA tanpa API key ditolak (bukan sukses palsu)');
  r = await req('/admin/integrasi/qris');
  ok(/Payload QRIS/.test(r.text), 'form QRIS tampil');
  const badWebhook = await fetch(BASE + '/webhook/payment/midtrans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order_id: 'X', transaction_status: 'settlement' }) });
  ok(badWebhook.status === 401, 'webhook dengan signature salah ditolak');
  // Ping pemeriksaan URL (tombol Check URL vendor) selalu dijawab 200 — tidak menulis data.
  const mootaPing = await fetch(BASE + '/webhook/moota', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' });
  const pingJson = await mootaPing.json().catch(() => ({}));
  ok(mootaPing.status === 200 && pingJson.ping === true, 'ping webhook Moota (Check URL) dijawab 200');
  // Mutasi sungguhan tanpa token tetap ditolak (mutasi bisa melunasi tagihan).
  const mootaBad = await fetch(BASE + '/webhook/moota', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ mutation_id: 'x-tanpa-token', amount: '10000.00', type: 'CR' }])
  });
  ok(mootaBad.status === 401, 'mutasi Moota tanpa token ditolak');

  console.log('\n== API & hak akses ==');
  r = await req('/admin/api/statistik');
  const stat = JSON.parse(r.text);
  ok(stat.ok && stat.data.pelanggan >= 2, 'API statistik live');
  r = await req('/admin/master?tabel=paket');
  ok(r.text.includes('Paket Uji 15 Mbps'), 'master paket tersimpan');
  const before = cookie;
  cookie = '';
  r = await req('/admin');
  ok(r.status === 302 && /login/.test(r.headers.get('location') || ''), 'tanpa sesi dialihkan ke login');
  cookie = before;

  console.log('\n== Hak akses per role ==');
  await post('/logout', {});
  r = await post('/login', { username: 'teknisi1', password: 'teknisi123' });
  ok(r.status === 302, 'login teknisi berhasil');
  r = await req('/admin/tiket');
  ok(r.status === 200, 'teknisi boleh membuka tiket');
  r = await req('/admin/keuangan');
  ok(r.status === 403, 'teknisi ditolak membuka keuangan');
  r = await req('/admin/pengguna');
  ok(r.status === 403, 'teknisi ditolak membuka manajemen pengguna');
  r = await req('/admin');
  ok(r.status === 200 && !r.text.includes('Keuangan</span>'), 'menu keuangan tidak muncul untuk teknisi');

  console.log('\n== Ringkasan ==');
  console.log(`${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch(err => { console.error(err); process.exit(1); });

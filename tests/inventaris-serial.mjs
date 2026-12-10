// Uji stok berbasis serial (Aset Serial Number) & integrasinya ke data pelanggan baru:
//  - tab modul inventaris + kolom tabel (No/Kode/Nama/Kategori/Brand-Model/Tipe/Tracking/Stok/Status/Aksi)
//  - barang aset dengan daftar serial (xs001…xs010) → stok 10
//  - pelanggan baru memakai serial xs001 → stok 9 & xs001 hilang dari daftar tersedia
//  - lepas / hapus serial, stok awal, export, penolakan serial ganda
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5401';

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
const serialIds = (html, status) => {
  // semua id serial dari form aksi halaman Aset Serial Number
  return [...html.matchAll(/\/admin\/inventaris\/serial\/(\d+)\/(lepas|hapus)/g)].map(m => ({ id: m[1], aksi: m[2] }));
};
const barisSerial = (html, serial) => html.split('<tr').find(b => b.includes(`>${serial}<`) ) || '';

const run = async () => {
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });

  console.log('\n== Tab & kolom halaman inventaris ==');
  let r = await c.req('/admin/inventaris');
  for (const tab of ['Item Barang', 'Kategori', 'Brand', 'Model', 'Satuan', 'Aset Serial Number',
    'Lokasi/Gudang', 'Stok Awal', 'Mutasi Stok', 'Kartu Stok', 'Follow-up Pickup', 'Laporan']) {
    ok(r.text.includes(`>${tab}<`), `tab "${tab}" tersedia`);
  }
  for (const kol of ['>No<', '>Kode<', '>Nama<', '>Kategori<', '>Brand/Model<', '>Tipe<', '>Tracking<', '>Stok<', '>Status<', '>Aksi<']) {
    ok(r.text.includes(kol), `kolom ${kol.replace(/[<>]/g, '')} ada`);
  }
  ok(/class="tab active"[^>]*href="[^"]*\/admin\/inventaris"/.test(r.text), 'tab Item Barang berstatus aktif');

  console.log('\n== Barang aset dengan 10 serial (xs001…xs010) ==');
  r = await c.req('/admin/inventaris/baru');
  let tok = c.csrf(r.text);
  ok(/name="tracking"/.test(r.text) && /name="serials"/.test(r.text), 'form barang punya pilihan tracking & daftar serial');
  ok(/Serial Number \(aset per unit\)/.test(r.text), 'opsi tracking Serial Number tersedia');

  const sepuluh = Array.from({ length: 10 }, (_, i) => 'xs' + String(i + 1).padStart(3, '0'));
  r = await c.post('/admin/inventaris', {
    _csrf: tok, kode: 'ONT-XS-01', nama: 'ONT XS Tech', kategori_id: '2', satuan_id: '1', gudang_id: '1',
    tracking: 'serial', serial: '', serials: sepuluh.join('\n'), stok_awal: '0', stok_min: '2', hpp: '250000'
  });
  ok(r.status === 302 && /10 serial number/.test(loc(r)), 'barang + 10 serial tersimpan', loc(r).slice(0, 160));
  const itemId = (/\/admin\/inventaris\/(\d+)/.exec(loc(r)) || [])[1];

  r = await c.req('/admin/inventaris');
  let blok = r.text.split('<tr').find(b => b.includes('ONT XS Tech')) || '';
  ok(/ONT XS Tech/.test(r.text), 'barang tampil di daftar inventaris');
  ok(/10,00/.test(blok) && /serial: 10 tersedia/.test(blok), 'stok awal 10 unit tersedia', blok.replace(/<[^>]+>/g, ' ').slice(0, 160));
  ok(/Aset/.test(blok) && /Serial Number/.test(blok), 'kolom Tipe=Aset & Tracking=Serial Number');

  r = await c.req('/admin/inventaris/serial');
  ok(r.status === 200, 'halaman Aset Serial Number terbuka');
  ok(sepuluh.every(sn => r.text.includes(sn)), '10 serial terdaftar (xs001…xs010)');
  ok((r.text.match(/terpasang/g) || []).length >= 0 && /Tersedia/.test(r.text), 'kartu ringkasan Tersedia tampil');

  r = await c.req('/admin/api/ont?serial=xs001');
  let js = JSON.parse(r.text);
  ok(js.ok && js.ditemukan && js.item.status_pakai === 'tersedia' && js.item.stok === 10, 'API: xs001 tersedia, stok barang 10', JSON.stringify(js.item || {}));

  console.log('\n== Pelanggan baru memakai serial xs001 ==');
  r = await c.req('/admin/pelanggan/baru');
  ok(/xs001/.test(r.text), 'datalist form pelanggan baru memuat serial stok (xs001)');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Budi Serial', telepon: '081200000001', alamat: 'Jl Uji Serial 1',
    tanggal_daftar: '2026-11-12', aktif: '1', paket_id: '1', tarif: '150000', jatuh_tempo: '10',
    kode_unik_aktif: '0', serial_number: 'xs001'
  });
  ok(r.status === 302 && /xs001 diambil dari stok/.test(loc(r)), 'serial xs001 diambil dari stok saat simpan pelanggan', loc(r).slice(0, 200));
  const pelId = (/\/pelanggan\/(\d+)/.exec(loc(r)) || [])[1];

  r = await c.req('/admin/api/ont?serial=xs001');
  js = JSON.parse(r.text);
  ok(js.item.status_pakai === 'terpasang', 'xs001 menjadi terpasang');
  ok(js.item.stok === 9, 'stok barang turun menjadi 9', String(js.item.stok));
  ok(js.layanan && /Budi Serial/.test(js.layanan.nama), 'API menyebut pelanggan pemakai serial');

  r = await c.req('/admin/inventaris/serial?status=tersedia');
  ok(!/\/admin\/inventaris\/serial\/\d+\/hapus/.test(barisSerial(r.text, 'xs001')), 'xs001 hilang dari daftar stok tersedia');
  ok(r.text.includes('xs002') && r.text.includes('xs010'), 'serial lain masih tersedia (xs002…xs010)');
  r = await c.req('/admin/inventaris/serial?status=terpasang');
  blok = barisSerial(r.text, 'xs001');
  ok(/Budi Serial/.test(blok), 'daftar terpasang menampilkan pelanggan pemakai xs001');

  r = await c.req(`/admin/inventaris/${itemId}`);
  ok(/1 terpasang/.test(r.text), 'detail barang: 1 serial terpasang');
  ok(/9/.test(r.text) && /xs002/.test(r.text), 'detail barang menampilkan sisa stok & serial tersedia');

  r = await c.req(`/admin/layanan?q=Budi`);
  const layId = (/\/admin\/layanan\/(\d+)/.exec(r.text) || [])[1];
  r = await c.req(`/admin/layanan/${layId}`);
  ok(/xs001/.test(r.text) && /dari stok/.test(r.text), 'detail layanan menandai serial berasal dari stok');

  console.log('\n== Serial ganda & duplikat ==');
  r = await c.req('/admin/inventaris/serial');
  tok = c.csrf(r.text);
  r = await c.post('/admin/inventaris/serial', { _csrf: tok, item_id: String(itemId), serials: 'xs001\nxs011' });
  ok(r.status === 302 && /1 serial ditambahkan/.test(loc(r)), 'serial duplikat dilewati, serial baru tetap masuk', loc(r).slice(0, 200));
  ok(/duplikat/.test(loc(r)), 'pesan menyebut serial duplikat');

  r = await c.req('/admin/inventaris/serial?status=tersedia');
  tok = c.csrf(r.text);
  r = await c.post('/admin/inventaris/serial', { _csrf: tok, item_id: String(itemId), serials: 'xs002' });
  ok(/Tidak ada serial baru/.test(loc(r)), 'tambah serial yang seluruhnya duplikat ditolak', loc(r).slice(0, 160));

  r = await c.req('/admin/api/ont?serial=xs001');
  ok(JSON.parse(r.text).item.stok === 10, 'stok menjadi 10 setelah tambah xs011', String(JSON.parse(r.text).item.stok));

  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  const sebelum = (await c.req('/admin/pelanggan')).text.match(/\/admin\/pelanggan\/\d+/g) || [];
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Pelanggan Tolak', telepon: '0812', alamat: 'Jl', tanggal_daftar: '2026-11-12',
    aktif: '1', paket_id: '1', tarif: '150000', jatuh_tempo: '10', kode_unik_aktif: '0', serial_number: 'xs001'
  });
  ok(/masih terpasang/.test(r.text) && !/\/admin\/pelanggan\/\d+/.test(loc(r)), 'serial yang sudah dipakai ditolak');
  const sesudah = (await c.req('/admin/pelanggan')).text.match(/\/admin\/pelanggan\/\d+/g) || [];
  ok(sesudah.length === sebelum.length, 'tidak ada pelanggan setengah jadi saat serial ditolak');

  console.log('\n== Lepas & hapus serial ==');
  r = await c.req('/admin/inventaris/serial?status=terpasang');
  tok = c.csrf(r.text);
  const idTerpasang = (/\/admin\/inventaris\/serial\/(\d+)\/lepas/.exec(r.text) || [])[1];
  r = await c.post(`/admin/inventaris/serial/${idTerpasang}/lepas`, { _csrf: tok });
  ok(r.status === 302 && /dikembalikan ke stok/.test(loc(r)), 'serial dilepas dari halaman Aset Serial', loc(r).slice(0, 160));
  r = await c.req('/admin/api/ont?serial=xs001');
  ok(JSON.parse(r.text).item.status_pakai === 'tersedia' && JSON.parse(r.text).item.stok === 11, 'xs001 kembali tersedia, stok 11');

  r = await c.req(`/admin/layanan/${layId}`);
  ok(!/xs001/.test((/Serial ONT<\/span><span class="v mono">([^<]*)/.exec(r.text) || [])[1] || ''), 'layanan tidak lagi menyimpan serial setelah dilepas');

  r = await c.req('/admin/inventaris/serial');
  tok = c.csrf(r.text);
  const idHapus = (/\/admin\/inventaris\/serial\/(\d+)\/hapus/.exec(barisSerial(r.text, 'xs011')) || [])[1];
  ok(!!idHapus, 'serial xs011 ditemukan pada daftar tersedia');
  r = await c.post(`/admin/inventaris/serial/${idHapus}/hapus`, { _csrf: tok });
  ok(r.status === 302 && /dihapus dari stok/.test(loc(r)), 'serial tersedia bisa dihapus dari stok');
  r = await c.req('/admin/api/ont?serial=xs001');
  ok(JSON.parse(r.text).item.stok === 10, 'stok turun 1 setelah serial dihapus', String(JSON.parse(r.text).item.stok));
  r = await c.req('/admin/inventaris/serial');
  ok(!r.text.includes('xs011'), 'xs011 tidak lagi terdaftar di stok');

  console.log('\n== Barang quantity (non-serial) & stok awal ==');
  r = await c.req('/admin/inventaris/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/inventaris', {
    _csrf: tok, kode: 'KBL-01', nama: 'Kabel Drop 100m', kategori_id: '1', satuan_id: '2', gudang_id: '1',
    tracking: 'quantity', stok_awal: '50', stok_min: '5', hpp: '3000'
  });
  ok(r.status === 302, 'barang quantity tersimpan');
  const kabelId = (/\/admin\/inventaris\/(\d+)/.exec(loc(r)) || [])[1];
  r = await c.req('/admin/inventaris');
  blok = r.text.split('<tr').find(b => b.includes('Kabel Drop')) || '';
  ok(/Consumable/.test(blok) && /Quantity/.test(blok), 'barang quantity ditandai Consumable / Quantity');

  r = await c.req('/admin/inventaris/serial');
  const opsiBarang = (/<select class="input" name="item_id"[\s\S]*?<\/select>/.exec(r.text) || [''])[0];
  ok(!/Kabel Drop/.test(opsiBarang), 'barang quantity tidak muncul di pilihan tambah serial');
  ok(/ONT XS Tech/.test(opsiBarang), 'barang aset muncul di pilihan tambah serial');

  r = await c.req('/admin/inventaris/stok-awal');
  ok(r.status === 200 && /Kabel Drop/.test(r.text), 'halaman Stok Awal menampilkan barang');
  tok = c.csrf(r.text);
  r = await c.post('/admin/inventaris/stok-awal', { _csrf: tok, item_id: String(kabelId), jumlah: '25', tanggal: '2026-11-12' });
  ok(r.status === 302 && /Stok awal/.test(loc(r)), 'catat stok awal menambah stok');
  r = await c.req(`/admin/inventaris/${kabelId}`);
  ok(/75/.test(r.text), 'stok Kabel Drop menjadi 75 (50 + 25)');

  console.log('\n== Export & pengamanan hapus ==');
  r = await c.req('/admin/inventaris/serial?export=1');
  ok(r.status === 200 && /Serial/.test(r.text.split('\n')[0]) && /ONT XS Tech/.test(r.text), 'export CSV aset serial');
  r = await c.req('/admin/inventaris?export=1');
  ok(/Aset/.test(r.text) && /Serial Number/.test(r.text), 'export CSV item barang memuat tipe & tracking');

  r = await c.req('/admin/pelanggan/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/pelanggan', {
    _csrf: tok, nama: 'Sari Serial', telepon: '08122', alamat: 'Jl', tanggal_daftar: '2026-11-12',
    aktif: '1', paket_id: '1', tarif: '150000', jatuh_tempo: '10', kode_unik_aktif: '0', serial_number: 'xs002'
  });
  ok(r.status === 302 && /xs002 diambil dari stok/.test(loc(r)), 'serial kedua dipakai pelanggan baru');
  r = await c.req('/admin/inventaris');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/inventaris/${itemId}/hapus`, { _csrf: tok });
  ok(/err=/.test(loc(r)) && /masih terpasang/.test(loc(r)), 'barang dengan serial terpasang tidak bisa dihapus', loc(r).slice(0, 160));

  r = await c.req(`/admin/inventaris/kartu?item=${itemId}`);
  ok(/Pemasangan/.test(r.text) && /dilepas|dihapus/.test(r.text), 'kartu stok mencatat pemasangan & pengembalian serial');
  r = await c.req(`/admin/pelanggan/${pelId}`);
  ok(r.status === 200, 'detail pelanggan pemakai serial tetap terbuka');

  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch(e => { console.error(e); process.exit(1); });

// Uji integrasi data jaringan pada form pelanggan:
//  - No. Layanan berawalan kode area (otomatis & unik)
//  - Data ODC + filter ODP per ODC
//  - Serial Number ONT ↔ stok inventaris (kurangi / kembalikan / ganti)
//  - OLT Port ↔ data ONU nyata dari OLT (telnet tiruan)
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5201';
const OLT_PORT = Number(process.env.FAKE_OLT_PORT || 22023);

let pass = 0; let fail = 0; const errors = [];
function ok(cond, label, extra = '') {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; errors.push(label + (extra ? ' — ' + extra : '')); console.log('  ✗', label, extra); }
}
const teks = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

/* --------------------------------------------- OLT telnet tiruan (ZTE) */
function startFakeOlt(port) {
  const perintah = [];
  const server = net.createServer((sock) => {
    let buffer = '';
    let login = 0;
    sock.write('Username: ');
    sock.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const baris = buffer.split(/\r?\n/).map(s => s.trim());
      for (const cmd of baris) {
        if (!cmd) continue;
        perintah.push(cmd);
        if (login === 0) { login = 1; sock.write('\r\nPassword: '); }
        else if (login === 1) { login = 2; sock.write('\r\nBANJARAN#\r\n'); }
        else if (cmd === 'show gpon onu state') {
          sock.write(
            'OnuIndex                 Admin State  OMCC State  Phase State  Channel\r\n' +
            '--------------------------------------------------------------------\r\n' +
            'gpon-onu_1/1/1:1         enable       enable      working      1\r\n' +
            'gpon-onu_1/1/1:2         enable       enable      working      1\r\n' +
            'gpon-onu_1/1/1:3         enable       disable     LOS          1\r\n' +
            'BANJARAN#\r\n');
        } else if (cmd === 'show gpon onu base-info') {
          sock.write(
            'OnuIndex            SN                  State\r\n' +
            'gpon-onu_1/1/1:1    ZTEGC1234567         working\r\n' +
            'gpon-onu_1/1/1:2    ZTEGC7654321         working\r\n' +
            'BANJARAN#\r\n');
        } else if (cmd === 'exit') {
          sock.end('\r\n');
        } else {
          sock.write('BANJARAN#');
        }
      }
      buffer = '';
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    perintah, close: () => new Promise(r => server.close(r))
  })));
}

/* --------------------------------------------------------------- client */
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

const run = async () => {
  const olt = await startFakeOlt(OLT_PORT);
  const c = client();
  await c.post('/login', { username: 'admin', password: 'admin123' });
  const tokForm = async () => c.csrf((await c.req('/admin/pelanggan/baru')).text);

  console.log('\n== Prasyarat: area, ODC, ODP, stok ONT, OLT ==');
  let r = await c.req('/admin/area');
  let tok = c.csrf(r.text);
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIKONENG', nama: 'CIKONENG', publik: '1', aktif: '1' });
  await c.post('/admin/area', { _csrf: tok, kode_area: 'CIGADUNG', nama: 'Cigadung', publik: '1', aktif: '1' });
  r = await c.req('/admin/area');
  const potongArea = (kode) => {
    const blok = r.text.split('<tr').find(b => b.includes(kode));
    return blok ? (/\/admin\/area\/(\d+)/.exec(blok) || [])[1] : null;
  };
  const areaCkn = potongArea('CIKONENG');
  const areaCgd = potongArea('CIGADUNG');
  ok(!!areaCkn && !!areaCgd && areaCkn !== areaCgd, `dua area disiapkan (ckn=${areaCkn}, cgd=${areaCgd})`);

  r = await c.req('/admin/odp');
  tok = c.csrf(r.text);
  await c.post('/admin/odc', { _csrf: tok, kode: 'ODC-CKN', nama: 'ODC Cikoneng', area_id: areaCkn, port_total: '48' });
  await c.post('/admin/odc', { _csrf: tok, kode: 'ODC-CGD', nama: 'ODC Cigadung', area_id: areaCgd, port_total: '24' });
  r = await c.req('/admin/odp');
  const odcRows = await c.req('/admin/api/odc');
  const odcCkn = JSON.parse(odcRows.text).rows.find(o => o.kode === 'ODC-CKN').id;
  const odcCgd = JSON.parse(odcRows.text).rows.find(o => o.kode === 'ODC-CGD').id;
  tok = c.csrf(r.text);
  await c.post('/admin/odp', { _csrf: tok, kode: 'ODP-CKN-1', nama: 'ODP Cikoneng 1', area_id: areaCkn, odc_id: odcCkn, kapasitas: '4' });
  await c.post('/admin/odp', { _csrf: tok, kode: 'ODP-CGD-1', nama: 'ODP Cigadung 1', area_id: areaCgd, odc_id: odcCgd, kapasitas: '4' });
  const odpCkn = JSON.parse((await c.req(`/admin/api/odc/${odcCkn}/odp`)).text).rows[0];
  const odpCgd = JSON.parse((await c.req(`/admin/api/odc/${odcCgd}/odp`)).text).rows[0];
  const odpAll = [odpCkn.id, odpCgd.id];
  ok(odcCkn && odcCgd && odpCkn && odpCgd, 'ODC & ODP tersimpan');

  // stok ONT: 3 unit dengan serial unik (1 cadangan untuk uji ganti serial)
  for (const [sn, harga] of [['ZTEGC1234567', 350000], ['ZTEGC7654321', 350000], ['ZTEGC0000003', 350000]]) {
    r = await c.req('/admin/inventaris/baru');
    tok = c.csrf(r.text);
    r = await c.post('/admin/inventaris', {
      _csrf: tok, kode: 'ONT-' + sn.slice(-4), nama: 'ONT ZTE F609 ' + sn.slice(-4), serial: sn,
      kategori_id: '1', satuan_id: '1', gudang_id: '1', stok_awal: '1', stok_min: '0', hpp: String(harga), is_ont: '1'
    });
    ok(r.status === 302, `stok ONT ${sn} dibuat`);
  }
  r = await c.req('/admin/inventaris?ont=1');
  ok(/ONT ZTE F609/.test(r.text) && (r.text.match(/ONT<\/span>|>ONT</g) || []).length >= 2, 'daftar inventaris menandai barang ONT');

  // OLT device → fake telnet
  r = await c.req('/admin/olt/baru');
  tok = c.csrf(r.text);
  r = await c.post('/admin/olt', { _csrf: tok, nama: 'OLT BANJARAN', host: '127.0.0.1', port: String(OLT_PORT), username: 'admin', password: 'x', vendor: 'zte' });
  const oltId = (/\/admin\/olt\/(\d+)/.exec(r.headers.get('location') || '') || [])[1];
  ok(!!oltId, 'OLT terdaftar (telnet tiruan)');

  console.log('\n== API data form ==');
  r = await c.req(`/admin/api/area/${areaCkn}/kode-layanan`);
  let js = JSON.parse(r.text);
  ok(js.ok && js.kode === 'ckn00001', 'no. layanan otomatis dari kode area (ckn00001)', js.kode);
  ok(js.prefix === 'ckn', 'prefix area 3 huruf: ' + js.prefix);

  r = await c.req(`/admin/api/odc?area=${areaCkn}`);
  js = JSON.parse(r.text);
  ok(js.ok && js.rows.length === 1 && js.rows[0].kode === 'ODC-CKN', 'ODC terfilter per area');
  r = await c.req(`/admin/api/odc/${odcCkn}/odp`);
  js = JSON.parse(r.text);
  ok(js.ok && js.rows.length === 1 && js.rows[0].kode === 'ODP-CKN-1', 'ODP terfilter per ODC');

  r = await c.req('/admin/api/ont');
  js = JSON.parse(r.text);
  ok(js.ok && js.items.length === 3 && js.ringkas.tersedia === 3, 'API stok ONT: 3 tersedia', JSON.stringify(js.ringkas));
  r = await c.req('/admin/api/ont?serial=ZTEGC1234567');
  js = JSON.parse(r.text);
  ok(js.ok && js.ditemukan && js.item.status_pakai === 'tersedia', 'cek serial ONT tersedia');

  r = await c.req(`/admin/api/olt/${oltId}/onus`);
  js = JSON.parse(r.text);
  ok(js.ok, 'OLT membaca daftar ONU (telnet nyata)', js.message);
  ok(js.rows.length === 3, 'tiga ONU terurai (' + js.rows.length + ')');
  ok(js.rows[0].label === 'gpon' || js.rows[0].label.includes('1/1/1'), 'label port ONU: ' + js.rows[0].label);
  ok(js.rows.some(x => x.serial === 'ZTEGC1234567'), 'serial ONU terbaca dari base-info');
  ok(js.ports.length >= 1, 'daftar port OLT terbaca');
  ok(olt.perintah.includes('show gpon onu state'), 'perintah vendor benar-benar dikirim ke OLT');

  console.log('\n== Simpan pelanggan: no. layanan + ODC + ODP + ONT + OLT ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Refalina', telepon: '081200000010', alamat: 'Jl Cikoneng 1', area_id: areaCkn,
    tanggal_daftar: '2026-11-11', aktif: '1', paket_id: '1', tarif: '154000', jatuh_tempo: '10', kode_unik_aktif: '1',
    mt_action: 'baru', pppoe_user: 'ckn16000545', pppoe_pass: 'x',
    odc_id: String(odcCkn), odp_id: String(odpAll[0]), port_odp: '1',
    serial_number: 'ZTEGC1234567', olt_id: String(oltId), olt_port: '1/1/1:1'
  });
  let loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /ok=/.test(loc), 'pelanggan tersimpan', loc.slice(0, 170));
  const kodePertama = (/Layanan (ckn\d{5})/.exec(loc) || [])[1] || '';
  ok(/^ckn\d{5}$/.test(kodePertama), 'no. layanan otomatis berawalan ckn dipakai (' + kodePertama + ')', loc.slice(0, 120));
  ok(/ONT ZTEGC1234567 diambil dari stok/.test(loc), 'stok ONT berkurang saat simpan', loc.slice(0, 220));
  const pel1 = (/\/pelanggan\/(\d+)/.exec(loc) || [])[1];

  r = await c.req(`/admin/api/ont?serial=ZTEGC1234567`);
  js = JSON.parse(r.text);
  ok(js.item.status_pakai === 'terpasang' && js.item.stok === 0, 'ONT menjadi terpasang & stok 0', JSON.stringify(js.item));
  ok(js.layanan && /Refalina/.test(js.layanan.nama), 'API menyebut pelanggan pemakai serial');
  r = await c.req('/admin/inventaris?ont=1');
  ok(/terpasang/.test(r.text), 'inventaris menampilkan status terpasang');
  r = await c.req(`/admin/api/area/${areaCkn}/kode-layanan`);
  const nomorBerikut = JSON.parse(r.text).kode;
  const angkaPertama = parseInt(kodePertama.slice(3), 10);
  ok(nomorBerikut === 'ckn' + String(angkaPertama + 1).padStart(5, '0'),
    `nomor berikutnya naik (${kodePertama} → ${nomorBerikut})`);

  console.log('\n== No. layanan duplikat & area lain ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Duplikat', telepon: '0812', alamat: 'Jl', area_id: areaCkn, tanggal_daftar: '2026-11-11',
    aktif: '1', paket_id: '1', jatuh_tempo: '10', kode: kodePertama, mt_action: 'baru'
  });
  // Pesan duplikat kini seragam dari lib/duplikat (… sudah digunakan …).
  ok(r.status === 200 && /sudah digunakan/i.test(r.text), 'no. layanan duplikat ditolak',
    (r.text.match(/class="flash err"[\s\S]{0,400}/) || [''])[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 170));

  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Repy', telepon: '081200000011', alamat: 'Jl Cigadung 1', area_id: areaCgd,
    tanggal_daftar: '2026-11-11', aktif: '1', paket_id: '1', tarif: '185000', jatuh_tempo: '10', kode_unik_aktif: '1',
    mt_action: 'baru', odc_id: String(odcCgd), odp_id: String(odpAll[1]), port_odp: '1', serial_number: 'ZTEGC7654321',
    olt_id: String(oltId), olt_port: '1/1/1:2'
  });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(/Layanan cgd\d{5}/.test(loc), 'area lain memakai prefix berbeda (cgd…)', loc.slice(0, 120));

  console.log('\n== ODC tidak cocok dengan ODP ==');
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Salah ODC', telepon: '08122', alamat: 'Jl', area_id: areaCkn, tanggal_daftar: '2026-11-11',
    aktif: '1', paket_id: '1', jatuh_tempo: '10', kode_unik_aktif: '0', mt_action: 'baru',
    odc_id: String(odcCgd), odp_id: String(odpAll[0])
  });
  ok(/bukan bagian dari ODC/.test(r.text), 'ODC yang tidak memiliki ODP tersebut ditolak');

  console.log('\n== Serial ONT dipakai dua pelanggan ==');
  const sebelum = await c.req('/admin/pelanggan');
  const jumlahSebelum = (sebelum.text.match(/\/admin\/pelanggan\/\d+/g) || []).length;
  r = await c.post('/admin/pelanggan', {
    _csrf: await tokForm(), nama: 'Serial Bentrok', telepon: '08123', alamat: 'Jl', area_id: areaCkn, tanggal_daftar: '2026-11-11',
    aktif: '1', paket_id: '1', jatuh_tempo: '10', kode_unik_aktif: '0', mt_action: 'baru', serial_number: 'ZTEGC1234567'
  });
  ok(/masih terpasang/.test(r.text), 'serial yang sudah terpasang ditolak');
  const sesudah = await c.req('/admin/pelanggan');
  ok((sesudah.text.match(/\/admin\/pelanggan\/\d+/g) || []).length === jumlahSebelum, 'tidak ada pelanggan setengah jadi saat serial ditolak');

  console.log('\n== Detail layanan & OLT ==');
  r = await c.req('/admin/layanan');
  const csv = (await c.req('/admin/layanan?export=1&kolom=semua')).text.split('\r\n');
  const barisCsv = csv.find(x => x.includes('Refalina')) || '';
  const kodeCkn = barisCsv.split(';')[1] || '';
  const cariLayanan = await c.req(`/admin/layanan?berdasarkan=kode&kata=${encodeURIComponent(kodeCkn)}`);
  const lay1 = (/\/admin\/layanan\/(\d+)/.exec(cariLayanan.text) || [])[1];
  ok(kodeCkn.startsWith('ckn'), 'no. layanan tersimpan berawalan area (' + kodeCkn + ')');
  ok(!!lay1, 'layanan Refalina ditemukan untuk diuji');
  r = await c.req('/admin/layanan/' + lay1);
  const det = teks(r.text);
  ok(/ODC-CKN/.test(det) && /ODP-CKN-1/.test(det), 'detail layanan menampilkan ODC & ODP');
  ok(/ZTEGC1234567/.test(det) && /dari stok/.test(det), 'detail menampilkan serial ONT dari stok');
  ok(/OLT BANJARAN/.test(det) && /1\/1\/1:1/.test(det), 'detail menampilkan OLT & port');

  r = await c.req(`/admin/olt/${oltId}?live=1`);
  ok(/Layanan pada OLT ini/.test(r.text), 'halaman OLT menampilkan layanan tertaut');
  ok(/cocok/.test(r.text), 'serial layanan dicocokkan dengan ONU di OLT');
  /* Judul kolom tabel Output ONU saat ini: “Serial / MAC” + “Pelanggan cocok”
     (label lama “Tertaut” sudah diganti saat fitur hubungkan-ONU ditambahkan). */
  ok(/Serial \/ MAC/.test(r.text) && /Pelanggan cocok/.test(r.text), 'tabel ONU dari OLT tampil');

  console.log('\n== Ganti serial di edit layanan ==');
  r = await c.req(`/admin/layanan/${lay1}/edit`);
  tok = c.csrf(r.text);
  ok(/Serial Number \(ONT\)/.test(r.text) && /No\. layanan/.test(r.text), 'form edit punya No. layanan & Serial ONT');
  r = await c.post(`/admin/layanan/${lay1}`, {
    _csrf: tok, kode: kodeCkn, pelanggan_id: pel1, paket_id: '1', area_id: areaCkn, odc_id: String(odcCkn),
    odp_id: String(odpAll[0]), port_odp: '1', status: 'aktif', tarif: '154000', jatuh_tempo: '10',
    serial_number: 'ZTEGC0000003', olt_id: String(oltId), olt_port: '1/1/1:3'
  });
  loc = decodeURIComponent(r.headers.get('location') || '');
  ok(r.status === 302 && /dikembalikan ke stok/.test(loc), 'serial lama dikembalikan ke stok', loc.slice(0, 200));
  r = await c.req('/admin/api/ont?serial=ZTEGC1234567');
  ok(JSON.parse(r.text).item.status_pakai === 'tersedia', 'ONT lama kembali tersedia');
  r = await c.req('/admin/api/ont?serial=ZTEGC0000003');
  ok(JSON.parse(r.text).item.status_pakai === 'terpasang', 'ONT baru menjadi terpasang');

  console.log('\n== Hapus layanan → stok kembali ==');
  r = await c.req('/admin/layanan');
  tok = c.csrf(r.text);
  r = await c.post(`/admin/layanan/${lay1}/hapus`, { _csrf: tok });
  ok(r.status === 302, 'layanan dihapus');
  r = await c.req('/admin/api/ont?serial=ZTEGC0000003');
  ok(JSON.parse(r.text).item.status_pakai === 'tersedia', 'ONT dikembalikan ke stok saat layanan dihapus');
  r = await c.req('/admin/api/ont');
  ok(JSON.parse(r.text).ringkas.tersedia === 2, 'ringkasan stok ONT: 2 tersedia (1 dipakai pelanggan lain)', JSON.stringify(JSON.parse(r.text).ringkas));

  await olt.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  if (fail) { console.log('\nGagal:'); errors.forEach(e => console.log(' -', e)); process.exit(1); }
};

run().catch(e => { console.error(e); process.exit(1); });

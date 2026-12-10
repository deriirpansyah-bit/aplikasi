'use strict';

/**
 * Notifikasi otomatis berbasis template.
 *
 * Satu tempat untuk:
 *   • menyusun nilai variabel template ({nama}, {paket}, {nominal}, …),
 *   • merender template yang tersimpan di `wa_template`,
 *   • mengirim ke pelanggan, ke teknisi, dan ke grup WhatsApp sesuai
 *     pengaturan `wa.otomatis.<kejadian>`.
 *
 * Pengiriman memakai `pesan-jadwal.kirim()` sehingga tetap menghormati
 * jadwal kirim (jam mulai/selesai, interval, limit). Tidak ada status
 * "terkirim" palsu: bila gateway belum dikonfigurasi atau vendor menolak,
 * hasilnya gagal dan alasannya dicatat.
 */

const { db, getSetting, nowISO } = require('../db');
const pesanJadwal = require('./pesan-jadwal');
const waktu = require('./waktu');
const jarak = require('./jarak');
const rute = require('./rute');
const wa = require('../integrations/wa');

/* --------------------------------------------------------------- variabel */

function angka(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('id-ID', { maximumFractionDigits: 0 });
}

/**
 * Origin publik yang terakhir dipakai pengunjung (proto + host + base path).
 * Diisi middleware `server.js` pada setiap request. Dipakai sebagai CADANGAN
 * ketika setting `situs.website` belum diisi, supaya variabel link pada pesan
 * WhatsApp tidak kosong.
 */
let originTerakhir = '';
function setOrigin(v) {
  const s = String(v || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(s)) originTerakhir = s;
}

/** Basis URL aplikasi: setting `situs.website`, cadangan origin request terakhir. */
function webBase() {
  const setelan = String(getSetting('situs.website', '') || '').replace(/\/+$/, '');
  return setelan || originTerakhir;
}

function linkPelanggan(kode) {
  const base = webBase();
  if (!base) return '';
  return kode ? `${base}/invoice/${encodeURIComponent(kode)}` : base;
}

/**
 * Estimasi perbaikan sebuah tiket = waktu dibuat + SLA jam.
 * Dipakai variabel template `{dateestimation}` (kosong bila SLA/waktu tak ada).
 */
function estimasiPerbaikan(tk) {
  const jam = Number((tk && tk.sla_jam) || 0);
  if (!jam || !tk || !tk.created_at) return '';
  const d = new Date(tk.created_at);
  if (Number.isNaN(d.getTime())) return '';
  d.setHours(d.getHours() + jam);
  return d.toLocaleString('id-ID', {
    day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

/**
 * Selisih hari antara `tanggal` dan HARI INI pada zona aplikasi
 * (`situs.timezone`). Dipakai `{date_reminder}` pada template pengingat — dulu
 * memakai jam server (UTC) sehingga “jatuh tempo dalam 3 hari” bisa tertulis
 * 2 atau 4 hari saat WIB sudah melewati tengah malam.
 */
function selisihHari(tanggal) {
  if (!tanggal) return '';
  const hasil = waktu.selisihHari(String(tanggal).slice(0, 10), waktu.hariIni());
  return hasil == null ? '' : hasil;
}

/* ---------------------------- ODP terdekat (jarak jalan) untuk pesan Pasang */

/**
 * Batas waktu pengukuran rute jalan (OSRM) saat menyusun pesan. Pendaftaran
 * pasang baru tidak boleh tertahan lama hanya karena layanan routing lambat;
 * lewat batas ini pesan memakai jarak garis lurus dan menyebutkannya terus terang.
 */
const ODP_TIMEOUT_MS = Math.max(500, Number(process.env.WA_ODP_TIMEOUT_MS || 5000));

/** Nilai variabel ODP saat belum bisa diukur (lokasi/ODP belum ada). */
function odpKosong(alasan) {
  const sebab = String(alasan || 'lokasi calon pelanggan belum diisi');
  return {
    odp: '', odpnama: '', odpjarak: '', odpjaraklurus: '', odpdurasi: '', odpport: '',
    odpkapasitas: '', odpkoordinat: '', odpmaps: '', odpalasan: `Belum bisa diukur — ${sebab}.`,
    odpsumber: '', odpterdekat: `belum bisa diukur (${sebab})`
  };
}

/** Balapan promise dengan batas waktu → `{timeout:true}` bila lewat. */
function batasWaktu(promise, ms) {
  let timer = null;
  const batal = new Promise((resolve) => { timer = setTimeout(() => resolve({ timeout: true }), ms); });
  return Promise.race([promise, batal]).finally(() => clearTimeout(timer));
}

/**
 * Susun variabel template dari hasil rekomendasi ODP.
 * @param {object} out hasil `rute.rekomendasiJalan()` atau bentuk ringkasnya
 * @param {string|number[]} asal koordinat calon pelanggan
 * @param {string} [catatan] alasan tambahan (mis. routing melebihi batas waktu)
 */
function bentukOdp(out, asal, catatan) {
  const p = (out && out.pilihan) || null;
  if (!p) return odpKosong((out && out.alasan) || 'ODP berkoordinat belum ada');
  const o = p.odp || {};
  const meter = p.jarak != null && Number.isFinite(Number(p.jarak)) ? Number(p.jarak) : null;
  const lurus = p.jarak_lurus != null && Number.isFinite(Number(p.jarak_lurus)) ? Number(p.jarak_lurus) : meter;
  const lewatJalan = String(p.sumber || '') === 'osrm';
  const jarakTeks = p.jarak_teks || jarak.formatJarak(meter);
  const lurusTeks = p.jarak_lurus_teks || jarak.formatJarak(lurus);
  const durasi = String(p.durasi_teks || '');
  const port = p.port_teks || (p.sisa != null ? (Number(p.sisa) > 0 ? `${p.sisa} port tersedia` : 'port penuh') : '');
  const maps = rute.urlMapsRute(asal, o.koordinat);

  let sumber = lewatJalan ? 'jarak jalur jalan (OSRM)' : 'garis lurus — rute jalan tidak tersedia';
  if (catatan) sumber += ` (${catatan})`;

  const ringkas = [
    `ODP ${o.kode || '-'}${o.nama && o.nama !== o.kode ? ` (${o.nama})` : ''}`,
    `${jarakTeks} ${lewatJalan ? 'jalur jalan' : 'garis lurus'}`,
    durasi ? `±${durasi}` : '',
    port,
    maps ? `rute: ${maps}` : ''
  ].filter(Boolean);

  return {
    odp: o.kode || '',
    odpnama: o.nama || '',
    odpjarak: jarakTeks,
    odpjaraklurus: lurusTeks,
    odpdurasi: durasi,
    odpport: port,
    odpkapasitas: p.kapasitas != null ? String(p.kapasitas) : '',
    odpkoordinat: o.koordinat || '',
    odpmaps: maps,
    odpalasan: String((out && out.alasan) || ''),
    odpsumber: sumber,
    odpterdekat: ringkas.join(' · ')
  };
}

/**
 * ODP terdekat menurut **jalur jalan** dari lokasi calon/pelanggan baru,
 * dipakai variabel template `{odp}`, `{odpjarak}`, `{odpdurasi}`, … pada pesan
 * ke **grup Pasang Baru**.
 *
 * Angka nyata: `rute.rekomendasiJalan()` (OSRM). Bila routing tidak tersedia
 * atau melebihi `ODP_TIMEOUT_MS`, dipakai jarak garis lurus dan variabel
 * `{odpsumber}` menyebutkannya — tidak pernah mengaku sebagai jarak jalan.
 *
 * @param {string|number[]} koordinat lokasi calon pelanggan ("lat,lng")
 * @param {{area_id?:any}} [opsi]
 * @returns {Promise<object>} peta variabel ODP (selalu terisi, tidak melempar)
 */
async function infoOdpTerdekat(koordinat, opsi = {}) {
  const titik = jarak.titik(koordinat);
  if (!titik) return odpKosong('lokasi calon pelanggan belum diisi');

  let hasil = null;
  let catatan = '';
  try {
    hasil = await batasWaktu(rute.rekomendasiJalan(titik, {
      area_id: opsi.area_id, limit: 5, geometri: false   // pesan teks tidak butuh gambar jalur
    }), ODP_TIMEOUT_MS);
  } catch (err) {
    hasil = null;
    catatan = `pengukuran gagal: ${err.message}`;
  }
  if (hasil && hasil.timeout) catatan = `rute jalan melebihi ${Math.round(ODP_TIMEOUT_MS / 100) / 10} detik`;

  if (hasil && !hasil.timeout && hasil.ok !== false && hasil.pilihan) {
    return bentukOdp(hasil, titik, catatan);
  }
  // Cadangan: garis lurus (perhitungan lokal, selalu tersedia) — tetap jujur.
  const lurus = jarak.rekomendasi(titik, { area_id: opsi.area_id });
  if (!lurus.ok || !lurus.pilihan) return odpKosong(lurus.message || 'ODP berkoordinat belum ada');
  return bentukOdp({
    pilihan: {
      odp: lurus.pilihan.odp, jarak: lurus.pilihan.jarak, sisa: lurus.pilihan.sisa,
      kapasitas: lurus.pilihan.kapasitas, port_teks: lurus.pilihan.keterangan, sumber: 'garis-lurus'
    },
    alasan: lurus.alasan
  }, titik, catatan);
}

/**
 * Variabel ODP terdekat **khusus pesan ke grup**. Dilewati sama sekali (tanpa
 * panggilan routing) bila belum ada grup aktif untuk tujuan itu, supaya
 * menyimpan pelanggan/pendaftaran tidak pernah tertahan hanya karena grup
 * WhatsApp belum diisi.
 *
 * @param {string} tujuan kode tujuan grup (mis. 'pasang-baru')
 * @param {string|number[]} koordinat lokasi calon pelanggan
 * @param {{area_id?:any}} [opsi]
 */
async function odpUntukGrup(tujuan, koordinat, opsi = {}) {
  if (!grupAktif(tujuan).length) return {};
  return infoOdpTerdekat(koordinat, opsi);
}

/**
 * Bangun peta variabel template.
 * @param {{pelanggan?:object, layanan?:object, tagihan?:object, tiket?:object,
 *          teknisi?:object, lampiran?:object, extra?:object}} ctx
 */
function variabel(ctx = {}) {
  const p = ctx.pelanggan || {};
  const l = ctx.layanan || {};
  const t = ctx.tagihan || {};
  const tk = ctx.tiket || {};
  const extra = ctx.extra || {};
  const now = new Date();
  const paketNama = l.paket_nama || extra.paket || '';
  const sisa = t.total != null ? Math.max(0, (Number(t.total) || 0) - (Number(t.dibayar) || 0)) : (extra.remaining || 0);
  const duedate = t.jatuh_tempo || extra.duedate || '';
  /* {isoldate} memakai jadwal isolir layanan yang sama dengan penjadwal:
     tanggal isolir tetap setiap bulan bila diisi, atau jatuh tempo + maks hari. */
  const isoldate = duedate ? require('./isolir').tanggalIsolirLayanan(l, duedate) : '';
  const kodeLayanan = l.kode || extra.nowoc || '';
  const website = webBase();
  /* Alamat Google Maps pelanggan: dari pemanggil bila ada, kalau tidak dibuat
     dari koordinat layanan/pelanggan (kosong bila koordinat belum diisi). */
  const mapsPelanggan = extra.maps || petaUrl(l.koordinat || p.koordinat);
  /* URL pembayaran: halaman invoice publik invoice terkait. */
  const paymentUrl = extra.payment_url || (t.nomor ? linkPelanggan(t.nomor) : '');
  /* Nomor tiket + URL halaman status tiket untuk pelanggan. */
  const nomorTiket = tk.nomor || extra.noticket || '';
  const kodeCekTiket = kodeLayanan || p.kode || '';
  /* Jalur jaringan layanan (OLT → Fider → ODC → ODP) beserta PORT yang dipakai.
     Sumbernya `lib/port.jalurLayanan()` — fungsi yang sama dengan halaman “Jalur
     Jaringan”, jadi angka port di pesan tidak pernah berbeda dari tampilan.
     `lazy require` supaya tidak ada circular saat modul pertama dimuat. */
  const jalur = (() => {
    if (!l.id) return {};
    try { return require('./port').jalurLayanan(l.id) || {}; } catch (e) { return {}; }
  })();
  /* Format “nama (port …)” — port kosong tidak dikarang. */
  const denganPort = (nama, port, labelPort) => {
    const n = String(nama || '').trim();
    if (!n) return '';
    const p2 = String(port == null ? '' : port).trim();
    return p2 ? `${n} (${labelPort} ${p2})` : n;
  };
  const urlTiket = website && kodeCekTiket
    ? `${website}/status?kode=${encodeURIComponent(kodeCekTiket)}`
    : (extra.urlticket || '');
  const out = {
    nama: p.nama || extra.nama || 'Pelanggan',
    paket: paketNama,
    nowoc: kodeLayanan || p.kode || '',
    nolayanan: kodeLayanan,
    nopelanggan: p.kode || '',
    email: p.email || '',
    /* {password} = password akun aplikasi pelanggan bila pemanggil mengirimkannya
       (form Pelanggan Baru), kalau tidak jatuh ke password PPPoE. */
    password: extra.password || l.pppoe_pass || '',
    username: extra.username || '',
    passwordapp: extra.password || '',
    passwordpppoe: l.pppoe_pass || '',
    passwordticket: tk.password || extra.passwordticket || '',
    nominal: angka(extra.nominal != null ? extra.nominal : (t.total != null ? (Number(t.dibayar) > 0 ? Number(t.dibayar) : Number(t.total)) : 0)),
    total: angka(t.total || 0),
    remaining: angka(sisa),
    invoice: t.nomor || extra.invoice || '',
    periode: ctx.periodeLabel || extra.periode || t.periode || '',
    periode_kode: t.periode || '',
    tgl: now.toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }),
    thn: String(now.getFullYear()),
    date_reminder: selisihHari(duedate) === '' ? '' : Math.max(0, Number(selisihHari(duedate))),
    duedate: duedate ? new Date(String(duedate) + 'T00:00:00').toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }) : '',
    isoldate: isoldate ? new Date(isoldate + 'T00:00:00').toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }) : '',
    invdate: t.created_at ? new Date(t.created_at).toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }) : '',
    payment_method: extra.payment_method || '',
    companyname: getSetting('situs.nama', 'BillingNet'),
    slogan: getSetting('situs.tagline', ''),
    receiver: p.nama || extra.nama || '',
    alamat: p.alamat || '',
    address: l.alamat || p.alamat || '',
    nohp: p.telepon || '',
    phone: p.telepon || extra.telepon || '',
    topik: tk.judul || extra.topik || '',
    topic: tk.judul || extra.topik || '',
    laporan: tk.deskripsi || extra.laporan || '',
    report: tk.deskripsi || extra.laporan || '',
    remark: extra.remark || tk.kendala || '',
    idgrup: extra.idgrup || getSetting('wa.grup_default', ''),
    dateticket: tk.created_at ? new Date(tk.created_at).toLocaleString('id-ID') : now.toLocaleString('id-ID'),
    ticketid: tk.nomor || '',
    noticket: nomorTiket,
    urlticket: urlTiket,
    dateestimation: estimasiPerbaikan(tk),
    teknisi: (ctx.teknisi && ctx.teknisi.nama) || extra.teknisi || '',
    teknisi_hp: (ctx.teknisi && ctx.teknisi.telepon) || '',
    status: tk.status || extra.status || extra.status_server || '',
    hargatiket: angka(extra.hargatiket || 0),
    createdby: tk.created_by || extra.createdby || '',
    createby: tk.created_by || extra.createdby || '',
    updatedby: extra.updatedby || '',
    action: extra.action || '',
    link: linkPelanggan(''),
    linktagihan: linkPelanggan(t.nomor || ''),
    linkinvoice: linkPelanggan(t.nomor || ''),
    eol: '\n',
    /* --- alias gaya lama ({{nomor}}, {{total}}, {{jatuh_tempo}}, {{sla}}) --- */
    nomor: t.nomor || tk.nomor || extra.nomor || '',
    kode_layanan: kodeLayanan,
    jatuh_tempo: duedate ? new Date(String(duedate) + 'T00:00:00').toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }) : '',
    sla: tk.sla_jam ? `${tk.sla_jam} jam` : (extra.sla || ''),
    nama_pelanggan: p.nama || extra.nama || '',
    /* --- alias gaya aplikasi referensi (paket/isolir/otp/pembayaran) --- */
    package: paketNama,
    isolirdate: isoldate ? new Date(isoldate + 'T00:00:00').toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }) : '',
    otp: extra.otp || '',
    payment_url: paymentUrl,
    /* --- metode pembayaran pemasangan (dipilih saat tiket pasang baru ditutup) --- */
    metodebayar: extra.metodebayar != null ? extra.metodebayar
      : (tk.metode_bayar ? require('./tiket-pasang').labelMetode(tk.metode_bayar) : ''),
    metode_bayar: extra.metodebayar != null ? extra.metodebayar
      : (tk.metode_bayar ? require('./tiket-pasang').labelMetode(tk.metode_bayar) : ''),
    pembayaran: extra.metodebayar != null ? extra.metodebayar
      : (tk.metode_bayar ? require('./tiket-pasang').labelMetode(tk.metode_bayar) : ''),
    /* --- biaya awal / biaya pasang baru pelanggan (form pelanggan baru) --- */
    biayaawal: angka(extra.biaya_awal != null ? extra.biaya_awal : (p.biaya_awal || 0)),
    biaya_awal: angka(extra.biaya_awal != null ? extra.biaya_awal : (p.biaya_awal || 0)),
    biayaawalket: String(extra.biaya_awal_ket != null ? extra.biaya_awal_ket : (p.biaya_awal_ket || '')),
    biaya_awal_ket: String(extra.biaya_awal_ket != null ? extra.biaya_awal_ket : (p.biaya_awal_ket || '')),
    /* --- dipakai template pendaftaran pasang baru & laporan gangguan web --- */
    noidentitas: extra.noidentitas || '',
    jenisidentitas: extra.jenisidentitas || '',
    maps: mapsPelanggan,
    area: extra.area || '',
    catatan: extra.catatan || '',
    /* Tanggal & jam DINDING zona aplikasi (situs.timezone), bukan jam UTC server. */
    tanggal: extra.tanggal || waktu.tanggalPanjang(),
    sumber: tk.sumber || extra.sumber || '',
    /* --- dipakai template pengumuman & monitoring server --- */
    pesan: extra.pesan || '',
    jam: extra.jam || waktu.bagian().jamTeks,
    router: extra.router || '',
    host: extra.host || '',
    status_server: extra.status || '',
    /* --- dipakai template koneksi LAYANAN & ROUTER (monitoring) -----------
       {offline_sejak}  kapan layanan mulai terputus (tanggal + jam lokal)
       {durasi_offline} lama terputus, mis. “2 jam 15 menit”
       {koneksi}        status koneksi dari router (offline/gagal/…)
       {jam_server}     jam pemeriksaan pada zona aplikasi */
    offline_sejak: extra.offline_sejak || '',
    offline_mulai: extra.offline_sejak || '',
    durasi_offline: extra.durasi_offline || '',
    koneksi: extra.koneksi || '',
    keterangan_koneksi: extra.keterangan_koneksi || extra.remark || '',
    jam_server: extra.jam_server || waktu.bagian().jamTeks,
    /* --- dipakai template ABSENSI & JADWAL KERJA (grup absensi) --- */
    jadwal: extra.jadwal || '',
    karyawan: extra.karyawan || '',
    jabatan: extra.jabatan ? ` (${extra.jabatan})` : '',
    shift: extra.shift || '',
    jam_shift: extra.jam_shift || '',
    jam_absen: extra.jam || '',
    telat: extra.telat || '',
    lembur: extra.lembur || '',
    lokasi: extra.lokasi || '',
    foto: extra.foto || '',
    /* --- dipakai template berhenti langganan (grup & pelanggan) --- */
    alasan: extra.alasan || '',
    modem: extra.modem || '',
    serial: extra.serial || '',
    status_modem: extra.modem || '',
    alamat_berhenti: extra.alamat || p.alamat || '',
    tanggal_berhenti: extra.tanggal || now.toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }),
    /* --- ODP terdekat menurut jalur jalan (pesan grup Pasang Baru) ---
       Diisi `infoOdpTerdekat()` pada kejadian pasang baru; alasan & sumber
       disertakan supaya pesan tidak pernah mengaku jarak jalan bila routing mati. */
    /* ODP milik layanan (dengan port). Bila layanan belum punya ODP, jatuh ke
       kode ODP terdekat yang dikirim pemanggil (pesan grup pasang baru). */
    odp: jalur.odp ? denganPort(jalur.odp.kode, jalur.odp.port, 'port') : (extra.odp || ''),
    odpnama: extra.odpnama || '',
    odpjarak: extra.odpjarak || '',
    odpjarakjalan: extra.odpjarak || '',
    jarakodp: extra.odpjarak || '',
    odpjaraklurus: extra.odpjaraklurus || '',
    odpdurasi: extra.odpdurasi || '',
    odpport: extra.odpport || '',
    odpkapasitas: extra.odpkapasitas || '',
    odpkoordinat: extra.odpkoordinat || '',
    odpmaps: extra.odpmaps || '',
    odpalasan: extra.odpalasan || '',
    odpsumber: extra.odpsumber || '',
    odpterdekat: extra.odpterdekat || '',
    /* --- dipakai template “Tanya Isolir 2 Bulan” (tagihan menunggak > 2 bulan) --- */
    tunggakan: angka(extra.tunggakan != null ? extra.tunggakan : sisa),
    jumlahbulan: String(extra.jumlahbulan != null ? extra.jumlahbulan : ''),
    jumlah_tagihan: String(extra.jumlahbulan != null ? extra.jumlahbulan : ''),
    periode_tertunggak: extra.periode_tertunggak || '',
    periodetertunggak: extra.periode_tertunggak || '',
    status_layanan: l.status || extra.status || '',
    /* --- Jalur jaringan + PORT yang dipakai (permintaan pemilik aplikasi) -----
       `{olt}`  → nama OLT + port ONU   (mis. “OLT-CKN (port ONU 1/1/1:5)”)
       `{fider}`→ nama fider + port fider
       `{odc}`  → kode ODC + port ODC
       `{odp}`  → kode ODP + port ODP
       Nama perangkat saja tetap tersedia lewat {oltnama} {fidernama} {odcnama}
       {odpnama} untuk template yang tidak ingin menampilkan port.
       CATATAN: `{odp}` kini = ODP **milik layanan**; ODP terdekat (rekomendasi
       pasang baru) tetap di `{odpterdekat}` / `{odpjarak}` / `{odpmaps}`. --- */
    olt: jalur.olt ? denganPort(jalur.olt.nama, jalur.olt.port_onu, 'port ONU') : '',
    oltnama: jalur.olt ? String(jalur.olt.nama || '') : '',
    oltport: jalur.olt ? String(jalur.olt.port_onu || '') : '',
    fider: jalur.fider ? denganPort(jalur.fider.nama, jalur.fider.port, 'port') : '',
    fidernama: jalur.fider ? String(jalur.fider.nama || '') : '',
    fiderport: jalur.fider ? String(jalur.fider.port == null ? '' : jalur.fider.port) : '',
    odc: jalur.odc ? denganPort(jalur.odc.kode, jalur.odc.port, 'port') : '',
    odcnama: jalur.odc ? String(jalur.odc.kode || '') : '',
    odcport: jalur.odc ? String(jalur.odc.port == null ? '' : jalur.odc.port) : '',
    odpportpakai: jalur.odp ? String(jalur.odp.port == null ? '' : jalur.odp.port) : '',
    /* --- NAMA VARIABEL GAYA BARU (permintaan pemilik aplikasi) ---------------
       `{penerima} {id} {sisa} {pembayaran_url} {metode_pembayaran} {jatuh_tempo}
        {isolir} {keterangan} {estimasi} {dibuat} {e}`.
       Nama lama (`receiver`, `nowoc`, `remaining`, `payment_url`, `payment_method`,
       `duedate`, `isoldate`, `remark`, `dateestimation`, `createdby`, `eol`) TETAP
       diterima di sini — hanya tidak lagi ditampilkan di daftar Variabel halaman
       Template Pesan — supaya template & integrasi lama tidak rusak. */
    penerima: p.nama || extra.nama || '',
    id: kodeLayanan || p.kode || '',
    sisa: angka(sisa),
    pembayaran_url: paymentUrl,
    metode_pembayaran: extra.payment_method || '',
    isolir: isoldate ? new Date(isoldate + 'T00:00:00').toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }) : '',
    keterangan: extra.remark || tk.kendala || '',
    estimasi: estimasiPerbaikan(tk),
    dibuat: tk.created_by || extra.createdby || '',
    /* Dipakai template OTP & CORPORATE (permintaan 30 fitur WhatsApp). */
    otpmenit: String(extra.otpmenit != null ? extra.otpmenit : 10),
    jenispelanggan: String(extra.jenispelanggan || jenisPelangganNama(p)),
    e: '\n'
  };

  /* **Variabel TAMBAHAN** yang dibuat admin di Master Data → Variabel Pesan
     WhatsApp. `nilai`-nya boleh memuat variabel lain (mis. `{nama} · {paket}`)
     dan diganti memakai nilai di atas. Bila tabelnya belum ada / kosong, hasilnya
     tidak berubah sama sekali. */
  try {
    Object.assign(out, require('./wa-variabel').nilaiTambahan(out));
  } catch (err) { /* variabel tambahan opsional — jangan gagalkan notifikasi */ }
  return out;
}

/**
 * Render template dengan dua gaya penulisan sekaligus: `{nama}` (gaya baru,
 * seperti gambar referensi) dan `{{nama}}` (gaya lama yang sudah dipakai).
 * Variabel yang tidak dikenal dibiarkan kosong agar pesan tidak berisi teks aneh.
 */
function render(isi, vars) {
  let out = String(isi || '');
  out = out.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key) => (vars[key] == null ? '' : String(vars[key])));
  out = out.replace(/\{([\w.]+)\}/g, (m, key) => (vars[key] == null ? m : String(vars[key])));
  return out;
}

function template(kode) {
  return db.prepare('SELECT * FROM wa_template WHERE kode = ?').get(String(kode || ''));
}

/**
 * Template yang dipakai untuk sebuah kejadian.
 * Pemetaan disimpan di settings `wa.tpl.<kejadian>` dan bisa diubah admin di
 * halaman Template Pesan (kolom “Template” di blok Otomatis Kirim), sehingga
 * mengubah/mengganti nama template tidak memutus pengiriman otomatis.
 */
/**
 * Tujuan grup untuk satu kejadian.
 *
 * Nilai tersimpan di `settings wa.tujuan.<kejadian>` (kode `wa_tujuan`), diatur
 * dari halaman Template Pesan (kolom “Tujuan”). Bila kosong/tidak dikenal,
 * dipakai `bawaan` sehingga perilaku lama tidak berubah.
 */
function tujuanUntuk(kejadian, bawaan) {
  const cadangan = String(bawaan || '').trim();
  try {
    const wo = require('./wa-otomatis');
    const dariTabel = String(wo.tujuan(kejadian, '') || '').trim();
    if (dariTabel) return dariTabel;
  } catch (e) { /* pakai setting */ }
  /* Data WA dikosongkan → jangan pakai setelan lama yang menunjuk tujuan hilang. */
  try {
    if (require('./wa-data').dikosongkan()) return cadangan;
  } catch (e) { /* pakai perilaku lama */ }
  const nilai = String(getSetting(`wa.tujuan.${kejadian}`, '') || '').trim();
  return nilai || cadangan;
}

function tplUntuk(kejadian, bawaan) {
  const fallback = String(bawaan || kejadian || '').trim();
  /* Tabel wa_otomatis → setting lama → template bawaan pemanggil. */
  try {
    const wo = require('./wa-otomatis');
    const dariTabel = wo.template(kejadian, '');
    if (dariTabel && dariTabel !== kejadian) return dariTabel;
  } catch (e) { /* pakai setting */ }
  try {
    if (require('./wa-data').dikosongkan()) return fallback;
  } catch (e) { /* pakai perilaku lama */ }
  const nilai = String(getSetting(`wa.tpl.${kejadian}`, fallback) || '').trim();
  return nilai || fallback;
}

/**
 * Buang baris yang **labelnya tidak punya nilai** setelah render, mis.
 * `No. Tiket: ` atau `Laporan: ` ketika variabelnya memang kosong.
 *
 * Dipakai saat template yang sama melayani dua kejadian berbeda — contoh nyata:
 * `pendaftar_baru_grup` dipakai untuk pendaftaran web (belum ada no. tiket /
 * laporan) sekaligus untuk tiket pasang baru (keduanya ada). Tanpa ini pesan
 * grup berisi baris kosong yang terlihat seperti data hilang.
 *
 * Hanya membuang baris berbentuk `Label: ` tanpa isi setelah titik dua; baris
 * yang berisi teks lain, baris kosong, dan baris tanpa titik dua tidak diubah.
 */
function bersihkanBarisKosong(teks) {
  return String(teks == null ? '' : teks)
    .split('\n')
    .filter(baris => !/^[^:\n]{1,40}:\s*$/.test(baris))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\s+$/, '');
}

/**
 * Render isi template tersimpan.
 * @param {string} kode kode template
 * @param {object} ctx konteks variabel
 * @param {string} cadangan kode template cadangan bila yang dipilih kosong/tidak ada
 */
function isiPesan(kode, ctx, cadangan = '') {
  let t = template(kode);
  if (t && !Number(t.aktif)) {
    return { ok: false, message: `Template "${kode}" berstatus nonaktif.`, isi: '' };
  }
  if ((!t || !String(t.isi || '').trim()) && cadangan && String(cadangan) !== String(kode)) {
    t = template(cadangan);
  }
  if (!t) return { ok: false, message: `Template "${kode}" belum ada.`, isi: '' };
  const isi = bersihkanBarisKosong(render(t.isi, variabel(ctx)));
  if (!String(isi).trim()) return { ok: false, message: `Isi template "${t.kode}" kosong.`, isi: '' };
  return { ok: true, isi, nama: t.nama, kode: t.kode };
}

/* ---------------------------------------------------------------- kirim */

/**
 * Apakah kejadian ini disetel untuk kirim otomatis?
 *
 * Sumber kebenaran: tabel **`wa_otomatis`** (Master Data → Otomatis Kirim).
 * Bila barisnya belum ada (kejadian yang tidak terdaftar), jatuh ke setting
 * lama `wa.otomatis.<kejadian>` supaya integrasi lama tetap berjalan.
 */
function aktif(kejadian) {
  try {
    const wo = require('./wa-otomatis');
    if (wo.perKode(kejadian)) return wo.aktif(kejadian);
  } catch (e) { /* lib belum siap → pakai setting */ }
  /* Setelah admin MENGOSONGKAN data WhatsApp (lihat lib/wa-data.js), hanya
     aturan yang benar-benar ada di tabel yang boleh mengirim — setting lama
     tidak dipakai lagi supaya tidak ada pesan otomatis yang “hidup kembali”
     tanpa template & tujuan. */
  try {
    if (require('./wa-data').dikosongkan()) return false;
  } catch (e) { /* pakai perilaku lama */ }
  return getSetting(`wa.otomatis.${kejadian}`, '0') === '1';
}

/* Kata kunci nama grup per tujuan, dipakai sebagai CADANGAN ketika tidak ada
   grup yang tujuan kolomnya cocok. Contoh nyata: grup sudah dinamai
   “Grup Gangguan” tetapi kolom tujuannya belum diubah dari default, sehingga
   pesan gangguan tidak pernah terkirim. Nama grup yang mengandung kata kunci
   tetap dipakai — tidak ada pesan yang hilang karena salah setel tujuan. */
const KUNCI_NAMA_GRUP = {
  gangguan: ['gangguan', 'tiket', 'lapor'],
  'pasang-baru': ['pasang baru', 'pasang-baru', 'pemasangan', 'pendaftaran'],
  tagihan: ['tagihan', 'billing', 'invoice'],
  pembayaran: ['pembayaran', 'payment'],
  berhenti: ['berhenti', 'berhenti langganan', 'penarikan', 'churn', 'berhenti-langganan'],
  'monitoring-server': ['monitoring', 'server', 'router', 'noc'],
  absensi: ['absensi', 'jadwal kerja', 'jadwal', 'kehadiran', 'shift', 'presensi'],
  pengumuman: ['pengumuman', 'info']
};

function cocokNama(g, tujuan) {
  const kunci = KUNCI_NAMA_GRUP[tujuan] || [String(tujuan).replace(/-/g, ' ')];
  const nama = String(g.nama || '').toLowerCase();
  return kunci.some(k => nama.includes(k));
}

function grupAktif(tujuan) {
  if (getSetting('wa.grup_aktif', '1') !== '1') return [];
  const rows = db.prepare("SELECT * FROM wa_grup WHERE status = 1 AND TRIM(id_grup) <> '' ORDER BY id").all();
  if (!tujuan) return rows;
  /* Gabungan: grup yang kolom tujuannya cocok ATAU yang NAMANYA menyebut tujuan.
     Contoh nyata: “Grup Gangguan” dengan kolom tujuan masih default harus tetap
     menerima laporan gangguan, dan sebaliknya grup bertujuan `gangguan` selalu
     ikut walau namanya lain. Urutan: nama cocok lebih dulu. */
  return rows
    .filter(g => g.tujuan === 'semua' || String(g.tujuan) === String(tujuan) || cocokNama(g, tujuan))
    .sort((a, b) => Number(cocokNama(b, tujuan)) - Number(cocokNama(a, tujuan)));
}

/** Area pelanggan/layanan untuk routing akun area (coverage). */
function areaDari(ctx = {}) {
  const l = ctx.layanan || {};
  const p = ctx.pelanggan || {};
  const v = l.area_id != null ? l.area_id : p.area_id;
  return v == null ? null : Number(v);
}

async function keNomor(nomor, kodeTpl, ctx, opts = {}) {
  const target = String(nomor || '').trim();
  if (!target) return { ok: false, message: 'Nomor tujuan kosong.' };
  const pesan = isiPesan(kodeTpl, ctx, opts.cadangan);
  if (!pesan.ok) {
    log(kodeTpl, pesan, target);
    return pesan;
  }
  return pesanJadwal.kirim({
    kanal: 'whatsapp', tujuan: target, isi: pesan.isi,
    kode: `${kodeTpl}`, ref: opts.ref || '',
    tujuanAkun: opts.tujuanAkun || 'pengumuman',
    kejadian: opts.kejadian || kodeTpl,
    areaId: opts.areaId !== undefined ? opts.areaId : areaDari(ctx),
    paksa: opts.paksa === true
  });
}

/**
 * Kirim satu template ke semua grup WhatsApp aktif yang cocok tujuannya.
 *
 * `opts.paksa = true` mengirim **segera** tanpa menunggu jendela jam kirim atau
 * antrian. Dipakai pesan yang memang terjadwal pada jam tertentu — mis. **jadwal
 * kerja H-1 pukul 21:00**: bila dikirim pukul 21:01 setelah jendela kirim
 * (08:00–21:00) ditutup, tanpa `paksa` pesan akan masuk antrian dan baru terkirim
 * keesokan pagi (bug nyata yang diperbaiki).
 */
async function keGrup(kodeTpl, ctx, opts = {}) {
  const grup = grupAktif(opts.tujuan);
  if (!grup.length) return { ok: false, message: 'Belum ada ID grup WhatsApp aktif.', terkirim: 0 };
  const hasil = [];
  for (const g of grup) {
    const ctxGrup = { ...ctx, extra: { ...(ctx.extra || {}), idgrup: g.id_grup } };
    const pesan = isiPesan(kodeTpl, ctxGrup);
    if (!pesan.ok) { hasil.push({ ok: false, message: pesan.message, grup: g.nama }); continue; }
    const out = await pesanJadwal.kirim({
      kanal: 'whatsapp', tujuan: g.id_grup, isi: pesan.isi,
      kode: `${kodeTpl}:${g.id}`, ref: opts.ref || '', tujuanAkun: 'pengumuman',
      kejadian: opts.kejadian || kodeTpl,
      paksa: opts.paksa === true
    });
    hasil.push({ ok: out.ok, grup: g.nama, message: out.message });
  }
  return {
    ok: hasil.some(h => h.ok), terkirim: hasil.filter(h => h.ok).length,
    message: `${hasil.filter(h => h.ok).length}/${grup.length} grup terkirim.`, hasil
  };
}

/**
 * Kirim ke grup yang ditandai **default pengingat** (wa_grup.default_pengingat = 1).
 * Dipakai pengingat & info jatuh tempo supaya 5 ID grup default akun pada blok
 * “Pengingat Sebelum Jatuh Tempo” benar-benar menerima pesan.
 */
async function keGrupPengingat(kodeTpl, ctx, opts = {}) {
  if (getSetting('wa.grup_aktif', '1') !== '1') {
    return { ok: false, message: 'Jadwal kirim WhatsApp nonaktif.', terkirim: 0 };
  }
  const grup = db.prepare(`SELECT * FROM wa_grup
    WHERE status = 1 AND default_pengingat = 1 AND TRIM(id_grup) <> '' ORDER BY id`).all();
  if (!grup.length) return { ok: false, message: 'Belum ada ID grup default pengingat.', terkirim: 0 };
  const hasil = [];
  for (const g of grup) {
    const pesan = isiPesan(kodeTpl, { ...ctx, extra: { ...(ctx.extra || {}), idgrup: g.id_grup } }, opts.cadangan);
    if (!pesan.ok) { hasil.push({ ok: false, grup: g.nama, message: pesan.message }); continue; }
    const out = await pesanJadwal.kirim({
      kanal: 'whatsapp', tujuan: g.id_grup, isi: pesan.isi,
      kode: `${kodeTpl}:${g.id}`, ref: `${opts.ref || kodeTpl}:${g.id}`, tujuanAkun: 'tagihan',
      kejadian: opts.kejadian || kodeTpl
    });
    hasil.push({ ok: out.ok, grup: g.nama, message: out.message });
  }
  const sukses = hasil.filter(h => h.ok).length;
  return { ok: sukses > 0, terkirim: sukses, message: `Pengingat ke ${sukses}/${grup.length} grup default.`, hasil };
}

/** Kirim ke teknisi (nomor diambil dari tabel users). */
async function keTeknisi(userId, kodeTpl, ctx, opts = {}) {
  const user = userId ? db.prepare('SELECT id, nama, telepon FROM users WHERE id = ?').get(userId) : null;
  // `ctx.teknisi` boleh sudah diisi pemanggil; user di sini yang menimpa (lebih akurat).
  if (!user) return { ok: false, message: 'Teknisi belum dipilih / tidak ditemukan.' };
  if (!String(user.telepon || '').trim()) {
    return { ok: false, message: `Teknisi ${user.nama} belum punya nomor telepon di data pengguna.` };
  }
  return keNomor(user.telepon, kodeTpl, { ...ctx, teknisi: user }, { ...opts, tujuanAkun: 'gangguan' });
}

/* -------------------------------------------------- kejadian siap pakai */

/**
 * Nama jenis pelanggan (master `jenis_pelanggan`) — dipakai variabel
 * `{jenispelanggan}` dan deteksi CORPORATE.
 */
function jenisPelangganNama(pelanggan) {
  try {
    const id = Number(pelanggan && pelanggan.jenis_pelanggan_id) || 0;
    if (!id) return '';
    const row = db.prepare('SELECT nama FROM jenis_pelanggan WHERE id = ?').get(id);
    return row ? String(row.nama || '') : '';
  } catch (e) { return ''; }
}

/**
 * Apakah pelanggan berjenis **CORPORATE**?
 *
 * Dipakai permintaan #29: gangguan pelanggan corporate wajib dikirim ke grup
 * dan ditangani dengan SLA maksimal 2 jam. Jenis diambil dari master
 * `jenis_pelanggan` (mis. “CORPORATE”, “Korporat”, “Corporate/Bisnis”) —
 * pencocokan tidak peka huruf besar/kecil.
 */
function isCorporate(pelanggan) {
  const nama = jenisPelangganNama(pelanggan);
  return /corporate|korporat/i.test(nama);
}

/** Data pelanggan + layanan + tagihan untuk variabel template. */
function konteksPelanggan(pelangganId, layananId) {
  const p = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId) || {};
  const l = layananId
    ? db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id WHERE l.id = ?`).get(layananId)
    : db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id
        WHERE l.pelanggan_id = ? ORDER BY l.id DESC LIMIT 1`).get(pelangganId);
  return { pelanggan: p, layanan: l || {} };
}

function labelPeriode(periode) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periode || ''));
  if (!m) return periode || '';
  const bulan = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  return `${bulan[Number(m[2]) - 1]} ${m[1]}`;
}

function log(kode, hasil, ref) {
  try {
    require('./util').logIntegrasi('notifikasi', `auto ${kode}`, hasil.ok ? 'ok' : 'gagal',
      String(hasil.message || '').slice(0, 400), String(ref || ''), 0);
  } catch (err) { /* log opsional */ }
}

/**
 * Kirim satu tiket ke ID grup WhatsApp (bawaan: grup tujuan `pasang-baru`).
 *
 * Dipakai dua jalur:
 *   • otomatis saat tiket pasang baru dibuat (`eventTiketBaru`) bila kejadian
 *     `tiket_pasang_grup` dicentang, dan
 *   • manual dari dashboard Monitoring Tiket Pasang Baru (tombol “Kirim WA Grup”),
 *     yang tetap boleh dikirim ulang walau otomatis mati.
 *
 * Hasil nyata disimpan di `tiket.wa_grup_at/status/pesan` supaya dashboard bisa
 * menampilkan status terakhir tanpa mengarang.
 */
async function eventTiketGrup(tiketId, opts = {}) {
  const t = db.prepare('SELECT * FROM tiket WHERE id = ?').get(Number(tiketId) || 0);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.', terkirim: 0 };
  const tujuan = opts.tujuan || 'pasang-baru';
  const kejadian = opts.kejadian || 'tiket_pasang_grup';
  /* Template grup pasang baru = `pendaftar_baru_grup` (template lama
     `tiket_pasang_grup` sudah dihapus sesuai permintaan pemilik aplikasi). */
  const kodeTpl = opts.kodeTpl || tplUntuk(kejadian, 'psb_grup');
  const dataPelanggan = konteksPelanggan(t.pelanggan_id, t.layanan_id);
  const tujuanGrup = tujuanUntuk(kejadian, tujuan);
  const ctx = {
    ...dataPelanggan, tiket: t,
    teknisi: t.assigned_to ? db.prepare('SELECT id, nama, telepon FROM users WHERE id = ?').get(t.assigned_to) : null,
    extra: {
      createdby: t.created_by || '', updatedby: opts.oleh || '', topik: t.judul, laporan: t.deskripsi,
      status: t.status, action: opts.action || '',
      /* Tiket pasang baru juga dikirim ke grup Pasang Baru → sertakan ODP
         terdekat menurut jalur jalan dari lokasi pelanggan. */
      ...(await odpUntukGrup(tujuanGrup,
        (dataPelanggan.layanan || {}).koordinat || (dataPelanggan.pelanggan || {}).koordinat,
        { area_id: (dataPelanggan.layanan || {}).area_id || (dataPelanggan.pelanggan || {}).area_id }
      ))
    }
  };
  // Ref unik per pengiriman agar tombol “kirim ulang” benar-benar mengirim lagi
  // (unique index pesan_antrian mencegah duplikat untuk ref yang sama).
  const ref = opts.ref || `tiket-grup-${t.id}-${Date.now()}`;
  const out = await keGrup(kodeTpl, ctx, { ref, tujuan: tujuanGrup, kejadian });
  const pesan = String(
    out.terkirim
      ? `${out.message} Template: ${kodeTpl}.`
      : (out.message || 'Gagal mengirim ke grup WhatsApp.')
  ).slice(0, 400);
  db.prepare('UPDATE tiket SET wa_grup_at = ?, wa_grup_status = ?, wa_grup_pesan = ? WHERE id = ?')
    .run(nowISO(), out.terkirim ? 'terkirim' : 'gagal', pesan, t.id);
  log(kejadian, { ok: out.terkirim > 0, message: pesan }, t.nomor);
  return { ...out, pesan, template: kodeTpl };
}

/** Akun/grup tujuan pasang baru + setelan terkait (untuk dashboard monitoring). */
function infoGrupPasang() {
  const grup = db.prepare(`SELECT * FROM wa_grup WHERE TRIM(id_grup) <> ''
    AND tujuan IN ('pasang-baru','semua') ORDER BY (tujuan = 'pasang-baru') DESC, id`).all();
  const kodeTpl = tplUntuk('tiket_pasang_grup', 'psb_grup');
  const tpl = template(kodeTpl);
  let akun = null;
  try { akun = require('../integrations/wa').routingUntuk('pasang-baru', { kejadian: 'tiket_pasang_grup' }); } catch (e) { akun = null; }
  return {
    grup,
    grupAktif: grup.filter(g => Number(g.status) === 1),
    template: kodeTpl,
    templateNama: tpl ? tpl.nama : '',
    templateAda: !!tpl,
    templateAktif: tpl ? Number(tpl.aktif) === 1 : false,
    otomatis: aktif('tiket_pasang_grup'),
    waAktif: getSetting('wa.grup_aktif', '1') === '1',
    akun: akun && akun.akun ? akun.akun.nama : '',
    sumber: akun ? akun.sumber : ''
  };
}

/**
 * Pelanggan baru / layanan baru aktif.
 *
 * Mengirim DUA tujuan sesuai perannya:
 *   • pelanggan → template `pelanggan_baru` (user & password) atau `layanan_baru`
 *   • grup PASANG BARU (tujuan grup `pasang-baru`) → template `pelanggan_baru_grup`
 *     (template `pendaftar_baru_grup` — dulu “Tiket Pasang Baru ke Grup”)
 */
async function eventLayananBaru(pelangganId, layananId, opts = {}) {
  // Flag eksplisit dari form (centang "Kirim WhatsApp data pelanggan" / "ke Grup")
  // menang atas setelan global; bila tidak dikirim, dipakai setelan Otomatis Kirim.
  const flagPelanggan = opts.pelanggan;
  const flagGrup = opts.grup;
  const kePelanggan = flagPelanggan != null
    ? (String(flagPelanggan) === '1' || flagPelanggan === true)
    : (aktif('pelanggan_baru') || aktif('layanan_baru'));
  const keGrupPasang = flagGrup != null
    ? (String(flagGrup) === '1' || flagGrup === true)
    : aktif('pelanggan_baru_grup');
  if (!kePelanggan && !keGrupPasang) return { ok: false, dilewati: true };

  const ctx = konteksPelanggan(pelangganId, layananId);
  const nomor = ctx.pelanggan.telepon;
  const hasil = [];
  /* Kredensial akun pelanggan (dari form Pelanggan Baru) hanya dipakai pada
     pesan ke PELANGGAN — jangan pernah sampai ke pesan grup WhatsApp. */
  const ctxPelanggan = (opts.password || opts.username)
    ? { ...ctx, extra: { ...(ctx.extra || {}), password: opts.password || '', username: opts.username || '' } }
    : ctx;

  if (kePelanggan && nomor) {
    /* Permintaan #2 vs #3: pelanggan BARU memakai template “Pelanggan Baru —
       data layanan”, sedangkan layanan TAMBAHAN memakai “Layanan Baru Aktif”.
       Pembedanya = jumlah layanan pelanggan ini (1 = pelanggan baru). Pemanggil
       boleh menimpanya lewat `opts.jenis`. */
    const jumlahLayanan = Number(db.prepare('SELECT COUNT(*) AS c FROM layanan WHERE pelanggan_id = ?')
      .get(pelangganId).c) || 0;
    const jenis = String(opts.jenis || (jumlahLayanan <= 1 ? 'pelanggan' : 'layanan'));
    const kejadianPel = jenis === 'layanan' ? 'layanan_baru' : 'pelanggan_baru';
    const kode = kejadianPel === 'layanan_baru'
      ? tplUntuk('layanan_baru', 'layanan_baru_pelanggan')
      : tplUntuk('pelanggan_baru', 'psb_pelanggan');
    hasil.push(await keNomor(nomor, kode, ctxPelanggan, {
      ref: `layanan-${layananId || pelangganId}`,
      kejadian: kejadianPel
    }));
  } else if (kePelanggan && !nomor) {
    hasil.push({ ok: false, message: 'Pelanggan belum punya nomor telepon.' });
  }
  if (keGrupPasang) {
    /* Pesan ke grup Pasang Baru dilengkapi ODP terdekat menurut **jalur jalan**
       dari lokasi pelanggan baru ({odp}, {odpjarak}, {odpdurasi}, {odpterdekat}, …). */
    const tujuanGrup = tujuanUntuk('pelanggan_baru_grup', 'pasang-baru');
    const ctxGrup = {
      ...ctx,
      extra: {
        ...(ctx.extra || {}),
        ...(await odpUntukGrup(tujuanGrup,
          ctx.layanan.koordinat || ctx.pelanggan.koordinat,
          { area_id: ctx.layanan.area_id || ctx.pelanggan.area_id }))
      }
    };
    const gabung = await keGrup(tplUntuk('pelanggan_baru_grup', 'psb_grup'), ctxGrup,
      { ref: `layanan-grup-${layananId || pelangganId}`, tujuan: tujuanGrup, kejadian: 'pelanggan_baru_grup' });
    hasil.push(gabung);
  }

  /* Aturan TAMBAHAN untuk pelanggan/layanan baru (Master Data → Otomatis Kirim).
     Dijalankan tanpa bergantung status aturan bawaan. */
  const tambahanPel = await jalankanTambahan('pelanggan_baru', ctxPelanggan, { ref: `tambahan-pelanggan-${pelangganId}` });
  const tambahanLay = await jalankanTambahan('layanan_baru', ctx, { ref: `tambahan-layanan-${layananId || pelangganId}` });

  const ringkas = hasil.map(h => `${h.ok ? '✓' : '✕'} ${h.message || ''}`).filter(Boolean).join(' · ');
  log('layanan_baru', { ok: hasil.some(h => h.ok), message: ringkas }, ctx.layanan.kode || pelangganId);
  return {
    ok: hasil.some(h => h.ok) || tambahanPel.dikirim > 0 || tambahanLay.dikirim > 0,
    message: ringkas, hasil, tambahan: { pelanggan: tambahanPel, layanan: tambahanLay }
  };
}

/** Tagihan dibuat (generate / manual). */
async function eventTagihanBaru(tagihanId, opts = {}) {
  const t = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tagihanId);
  if (!t) return { ok: false, message: 'Tagihan tidak ditemukan.' };
  const ctx = { ...konteksPelanggan(t.pelanggan_id, t.layanan_id), tagihan: t, periodeLabel: labelPeriode(t.periode) };

  /* Aturan TAMBAHAN (Master Data → Otomatis Kirim) dijalankan LEBIH DULU dan
     TIDAK bergantung pada status aturan bawaan. Jadi admin bisa mematikan pesan
     bawaan “Buat Tagihan” tetapi tetap memakai aturannya sendiri. */
  const tambahan = await jalankanTambahan('tagihan_baru', ctx, { ref: `tambahan-tagihan-${t.id}` });

  // `paksa: true` dipakai saat admin mencentang "Kirim Tagihan = Ya" pada form
  // pelanggan baru — pesan tetap dikirim walau Otomatis Kirim global mati.
  if (!aktif('tagihan_baru') && !opts.paksa) {
    return { ok: tambahan.dikirim > 0, dilewati: true, tambahan, message: tambahan.dikirim ? 'Aturan tambahan terkirim.' : 'Otomatis kirim “Buat Tagihan” nonaktif.' };
  }
  if (!ctx.pelanggan.telepon) {
    return { ok: tambahan.dikirim > 0, message: 'Pelanggan belum punya nomor telepon.', tambahan };
  }
  const kode = tplUntuk('tagihan_baru', 'tagihan_baru');
  /* ANTI-DUPLIKAT: satu invoice hanya dinotifikasikan SEKALI.
     Kunci dedupe = kode template + ref `tagihan-<id>` (tanpa akhiran apa pun),
     jadi jalur mana pun — form pelanggan baru, generate massal, penjadwal, atau
     pemicu ulang — tidak pernah mengirim pesan kedua untuk invoice yang sama.
     Pengiriman ulang yang memang disengaja memakai `opts.paksa` + ref unik
     dari tombol "Kirim WA" di detail tagihan. */
  const ref = opts.paksa && opts.ref ? `tagihan-${t.id}-${opts.ref}` : `tagihan-${t.id}`;
  const sudah = pesanJadwal.sudahAda({ kanal: 'whatsapp', kode, ref });
  if (sudah && !(opts.paksa && opts.ulang)) {
    return {
      ok: false, dilewati: true, dobel: true,
      message: `Pesan tagihan ${t.nomor} sudah pernah dikirim (status: ${sudah.status}) — tidak dikirim ulang.`
    };
  }
  const out = await keNomor(ctx.pelanggan.telepon, kode, ctx, { ref, tujuanAkun: 'tagihan', kejadian: 'tagihan_baru' });
  log('tagihan_baru', out, t.nomor);
  if (tambahan.dikirim > 0) out.tambahan = tambahan;
  return out;
}

/** Pembayaran diterima (manual / gateway). */
async function eventPembayaran(tagihanId, opts = {}) {
  const kej = opts.provider ? 'pembayaran_gateway' : 'pembayaran_diterima';
  if (!aktif(kej) && !aktif('pembayaran_diterima')) return { ok: false, dilewati: true };
  const t = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tagihanId);
  if (!t) return { ok: false, message: 'Tagihan tidak ditemukan.' };
  const ctx = {
    ...konteksPelanggan(t.pelanggan_id, t.layanan_id), tagihan: t, periodeLabel: labelPeriode(t.periode),
    extra: { payment_method: opts.provider || opts.metode || 'transfer', nominal: opts.jumlah }
  };
  if (!ctx.pelanggan.telepon) return { ok: false, message: 'Pelanggan belum punya nomor telepon.' };
  const kejadian = t.status === 'lunas'
    ? (opts.provider ? 'pembayaran_gateway' : 'pembayaran_diterima')
    : 'pembayaran_sebagian';
  const kode = kejadian === 'pembayaran_gateway'
    ? tplUntuk('pembayaran_gateway', 'pembayaran_diterima')
    : tplUntuk(kejadian, kejadian);
  const ref = `bayar-${t.id}-${opts.ref || Date.now()}`;
  const out = await keNomor(ctx.pelanggan.telepon, kode, ctx, { ref, tujuanAkun: 'pembayaran', kejadian });
  log(kode, out, t.nomor);
  await jalankanTambahan(opts.provider ? 'pembayaran_gateway' : 'pembayaran_diterima', ctx, { ref: `tambahan-${ref}` });
  return out;
}

/** Info isolir ke pelanggan + ke grup (opsional). */
/**
 * **Tanya Isolir 2 Bulan** — pengingat bulanan untuk layanan yang sudah diisolir
 * (menunggak lebih dari 2 bulan tanpa pembayaran).
 *
 * Dikirim ke **nomor pelanggan saja** (permintaan pemilik aplikasi), memakai
 * template `tanya_isolir_2bulan`. `ref` memuat periode berjalan sehingga hanya
 * terkirim SEKALI per bulan per layanan (unique index `pesan_antrian`).
 */
async function eventTanyaIsolir(layananId, opsi = {}) {
  if (!aktif('tanya_isolir_2bulan') && !opsi.paksa) return { ok: false, dilewati: true };
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
  if (!l) return { ok: false, message: 'Layanan tidak ditemukan.' };
  const tunggakan = db.prepare(`SELECT * FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')
    ORDER BY jatuh_tempo`).all(layananId);
  const total = tunggakan.reduce((s, t) => s + Math.max(0, (Number(t.total) || 0) - (Number(t.dibayar) || 0)), 0);
  const periodeList = tunggakan.map(t => labelPeriode(t.periode)).filter(Boolean);
  const pertama = tunggakan[0] || {};
  const ctx = {
    ...konteksPelanggan(l.pelanggan_id, l.id),
    tagihan: { ...pertama, total, dibayar: 0 },
    periodeLabel: periodeList.join(', '),
    extra: {
      tunggakan: total,
      jumlahbulan: tunggakan.length,
      periode_tertunggak: periodeList.join(', '),
      status: l.status,
      remaining: total
    }
  };
  if (!ctx.pelanggan.telepon) return { ok: false, message: 'Pelanggan belum punya nomor WhatsApp.' };
  const periodeRef = new Date().toISOString().slice(0, 7);
  const hasil = await keNomor(ctx.pelanggan.telepon, tplUntuk('tanya_isolir_2bulan', 'tanya_isolir_2bulan'), ctx, {
    ref: opsi.ref || `tanya-isolir-${l.id}-${periodeRef}`,
    tujuanAkun: 'tagihan', kejadian: 'tanya_isolir_2bulan', areaId: l.area_id
  });
  await jalankanTambahan('tanya_isolir_2bulan', ctx, { ref: `tambahan-tanya-isolir-${l.id}-${periodeRef}` });
  return { ok: hasil.ok, message: hasil.message, hasil, jumlahbulan: tunggakan.length, total };
}

async function eventIsolir(layananId) {
  if (!aktif('isolir')) return { ok: false, dilewati: true };
  const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(layananId);
  if (!l) return { ok: false, message: 'Layanan tidak ditemukan.' };
  const t = db.prepare("SELECT * FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian') ORDER BY jatuh_tempo LIMIT 1").get(layananId) || {};
  const ctx = { ...konteksPelanggan(l.pelanggan_id, l.id), tagihan: t, periodeLabel: labelPeriode(t.periode) };
  const hasil = [];
  if (ctx.pelanggan.telepon) {
    hasil.push(await keNomor(ctx.pelanggan.telepon, tplUntuk('isolir', 'isolir'), ctx, {
      ref: `isolir-${l.id}-${t.id || ''}`, tujuanAkun: 'tagihan', kejadian: 'isolir'
    }));
  }
  await jalankanTambahan('isolir', ctx, { ref: `tambahan-isolir-${l.id}-${t.id || ''}` });
  return { ok: hasil.some(h => h.ok), message: hasil.map(h => h.message).join(' '), hasil };
}

/** Tiket baru / pemasangan baru → teknisi, pelanggan, grup. */
async function eventTiketBaru(tiketId) {
  const t = db.prepare('SELECT * FROM tiket WHERE id = ?').get(tiketId);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.' };
  const pemasangan = String(t.kategori) === 'pemasangan';
  const ctx = {
    ...konteksPelanggan(t.pelanggan_id, t.layanan_id), tiket: t,
    extra: { createdby: t.created_by || '', topik: t.judul, laporan: t.deskripsi }
  };
  const hasil = [];
  if (pemasangan) {
    // Teknisi & pelanggan pada kejadian "Tiket Pasang Baru"; grup pada kejadian
    // "Tiket Pasang Baru (Grup)" yang diarahkan ke grup bertujuan `pasang-baru`.
    if (aktif('tiket_pemasangan')) {
      if (t.assigned_to) hasil.push(await keTeknisi(t.assigned_to, tplUntuk('tiket_pemasangan', 'tiket_pasang'), ctx, { ref: `tiket-pasang-teknisi-${t.id}`, kejadian: 'tiket_pemasangan' }));
      if (ctx.pelanggan.telepon) {
        hasil.push(await keNomor(ctx.pelanggan.telepon, tplUntuk('tiket_pemasangan_pelanggan', 'tiket_pasang_pelanggan'), ctx,
          { ref: `tiket-pasang-pelanggan-${t.id}`, tujuanAkun: 'gangguan', kejadian: 'tiket_pemasangan' }));
      }
    }
    if (aktif('tiket_pasang_grup')) {
      // Lewat eventTiketGrup agar status WA grup tersimpan di tiket (dipantau
      // di dashboard Monitoring Tiket Pasang Baru).
      hasil.push(await eventTiketGrup(t.id, {
        ref: `tiket-pasang-grup-${t.id}`, tujuan: 'pasang-baru', kejadian: 'tiket_pasang_grup'
      }));
    }
  } else {
    /* #9: pesan ke TEKNISI juga untuk tiket dari WEB/tanpa penanganan. Urutan
       penerima: petugas yang dipilih → setelan `tiket_otomatis.teknisi` →
       user aktif ber-role teknisi pertama. Tidak ada nomor karangan: bila
       semuanya kosong, hasilnya gagal dengan alasan yang jelas. */
    let teknisiId = Number(t.assigned_to) || Number(getSetting('tiket_otomatis.teknisi', '0')) || 0;
    if (!teknisiId) {
      const calon = db.prepare("SELECT id FROM users WHERE aktif = 1 AND role IN ('teknisi','noc') ORDER BY id LIMIT 1").get();
      teknisiId = calon ? Number(calon.id) : 0;
    }
    if (aktif('tiket_teknisi') && teknisiId) {
      hasil.push(await keTeknisi(teknisiId, tplUntuk('tiket_teknisi', 'gangguan_teknisi'), ctx,
        { ref: `tiket-teknisi-${t.id}`, kejadian: 'tiket_teknisi' }));
    }
    if (aktif('tiket_pelanggan') && ctx.pelanggan.telepon) {
      hasil.push(await keNomor(ctx.pelanggan.telepon, tplUntuk('tiket_pelanggan', 'gangguan_pelanggan'), ctx,
        { ref: `tiket-pelanggan-${t.id}`, tujuanAkun: 'gangguan', kejadian: 'tiket_pelanggan' }));
    }
    if (aktif('tiket_gangguan_grup')) {
      hasil.push(await keGrup(tplUntuk('tiket_gangguan_grup', 'gangguan_grup'), ctx,
        { ref: `tiket-gangguan-grup-${t.id}`, tujuan: tujuanUntuk('tiket_gangguan_grup', 'gangguan'), kejadian: 'tiket_gangguan_grup' }));
    }
  }
  await jalankanTambahan('tiket_baru', ctx, { ref: `tambahan-tiket-${t.id}`, teknisiId: t.assigned_to || 0 });
  const ringkas = hasil.map(h => `${h.ok ? '✓' : '✕'} ${h.message || ''}`).join(' · ');
  log('tiket_baru', { ok: hasil.some(h => h.ok), message: ringkas }, t.nomor);
  return { ok: hasil.some(h => h.ok), message: ringkas, hasil };
}

/**
 * Update / selesai tiket.
 *
 * Saat tiket SELESAI/ditutup, pesan juga dikirim ke **ID grup WhatsApp**:
 *   • tiket gangguan   → kejadian `tiket_selesai_grup`, template `tiket_selesai_grup`
 *   • tiket pemasangan → kejadian `tiket_pemasangan_selesai`, template `tiket_pasang_selesai_grup`
 * Grup yang dipakai adalah baris aktif pada tabel `wa_grup` dengan tujuan
 * `gangguan` atau `semua`.
 */
async function eventTiketStatus(tiketId, statusBaru, opts = {}) {
  const t = db.prepare('SELECT * FROM tiket WHERE id = ?').get(tiketId);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.' };
  const selesai = ['selesai', 'ditutup'].includes(statusBaru);
  const pemasangan = String(t.kategori) === 'pemasangan';
  const kejadianPelanggan = selesai ? 'tiket_selesai' : 'tiket_update_pelanggan';
  const kejadianInternal = selesai ? 'tiket_selesai' : 'tiket_update';
  const kejadianGrup = selesai
    ? (pemasangan ? 'tiket_pemasangan_selesai' : 'tiket_selesai_grup')
    : 'tiket_grup';
  /* `opts.kePelanggan`: penentu MANUAL dari dashboard Monitoring Tiket Pasang Baru.
     '1' = paksa kirim ke pelanggan (walau Otomatis Kirim mati),
     '0' = jangan kirim ke pelanggan sama sekali (hanya grup/teknisi). */
  const manualPelanggan = opts.kePelanggan == null ? null
    : (String(opts.kePelanggan) === '1' ? true : (String(opts.kePelanggan) === '0' ? false : null));
  const kirimPelanggan = manualPelanggan === null ? aktif(kejadianPelanggan) : manualPelanggan;
  if (!kirimPelanggan && !aktif(kejadianInternal) && !aktif(kejadianGrup)) {
    return { ok: false, dilewati: true };
  }
  // Nama teknisi dipakai variabel {teknisi} pada SEMUA tujuan (pelanggan, teknisi, grup).
  const teknisi = t.assigned_to ? db.prepare('SELECT id, nama, telepon FROM users WHERE id = ?').get(t.assigned_to) : null;
  const ctx = {
    ...konteksPelanggan(t.pelanggan_id, t.layanan_id), tiket: t, teknisi,
    extra: {
      action: opts.action || (selesai ? `Tiket selesai (${statusBaru})` : `Status menjadi ${statusBaru}`),
      updatedby: opts.oleh || '', status: statusBaru, laporan: t.deskripsi || ''
    }
  };
  const hasil = [];
  if (ctx.pelanggan.telepon && kirimPelanggan) {
    /* Pemasangan selesai memakai template khusus yang memuat METODE PEMBAYARAN
       ({metodebayar}) — pemetaannya bisa diubah di WhatsApp → Template Pesan. */
    const kodePelanggan = selesai && pemasangan
      ? tplUntuk('tiket_pemasangan_selesai_pelanggan', 'psb_selesai_pelanggan')
      : (selesai ? tplUntuk('tiket_selesai', 'gangguan_selesai_pelanggan') : tplUntuk('tiket_update_pelanggan', 'tiket_update'));
    const outPel = await keNomor(ctx.pelanggan.telepon, kodePelanggan, ctx, {
      ref: `tiket-status-${t.id}-${statusBaru}${manualPelanggan === true ? '-manual' : ''}`,
      tujuanAkun: 'gangguan', kejadian: kejadianPelanggan, paksa: manualPelanggan === true
    });
    /* `saluran` dipakai pemanggil (dashboard) untuk mencatat status kiriman
       ke PELANGGAN secara terpisah dari grup/teknisi. */
    hasil.push({ ...outPel, saluran: 'pelanggan', kejadian: kejadianPelanggan, nomor: ctx.pelanggan.telepon, template: kodePelanggan });
  } else if (manualPelanggan === true && !ctx.pelanggan.telepon) {
    hasil.push({ ok: false, saluran: 'pelanggan', message: 'Pelanggan belum punya nomor telepon — pesan tidak bisa dikirim.' });
  } else if (manualPelanggan === false) {
    hasil.push({ ok: false, dilewati: true, saluran: 'pelanggan', message: 'Dilewati atas pilihan admin (tidak kirim ke pelanggan).' });
  }
  if (t.assigned_to && aktif(kejadianInternal)) {
    const outTek = await keTeknisi(t.assigned_to,
      selesai ? tplUntuk('tiket_selesai', 'gangguan_selesai_pelanggan') : tplUntuk('tiket_update', 'tiket_update'), ctx,
      { ref: `tiket-status-teknisi-${t.id}-${statusBaru}`, kejadian: kejadianInternal });
    hasil.push({ ...outTek, saluran: 'teknisi', kejadian: kejadianInternal });
  }
  // Grup WhatsApp: tiket selesai (gangguan / pasang baru) + update tiket.
  if (aktif(kejadianGrup)) {
    const kodeTpl = selesai
      ? (pemasangan ? tplUntuk('tiket_pemasangan_selesai', 'psb_selesai_grup')
        : tplUntuk('tiket_selesai_grup', 'gangguan_selesai_grup'))
      : tplUntuk('tiket_grup', 'gangguan_grup');
    // Tiket pasang baru memakai grup tujuan "Pasang Baru"; tiket gangguan "Gangguan".
    const outGrup = await keGrup(kodeTpl, ctx, {
      ref: `${selesai ? 'tiket-selesai' : 'tiket-update'}-grup-${t.id}-${statusBaru}`,
      tujuan: pemasangan ? 'pasang-baru' : 'gangguan',
      kejadian: kejadianGrup
    });
    hasil.push({ ...outGrup, saluran: 'grup', kejadian: kejadianGrup, template: kodeTpl });
  }
  const ringkas = hasil.map(h => `${h.ok ? '✓' : '✕'} ${h.message || ''}`).join(' · ');
  log(`tiket_${statusBaru}`, { ok: hasil.some(h => h.ok), message: ringkas }, t.nomor);
  return { ok: hasil.some(h => h.ok), message: ringkas, hasil };
}

/**
 * Pengingat / info jatuh tempo untuk satu tagihan (dipakai penjadwal).
 * @param {object|number} tagihan
 * @param {string} kodeTpl kode template ('pengingat' | 'jatuh_tempo')
 * @param {{keGrup?:boolean}} opts keGrup = kirim juga ke grup default pengingat
 */
async function eventTagihanPengingat(tagihan, kodeTpl, opts = {}) {
  const t = tagihan && tagihan.id ? tagihan : db.prepare('SELECT * FROM tagihan WHERE id = ?').get(Number(tagihan) || 0);
  if (!t) return { ok: false, message: 'Tagihan tidak ditemukan.' };
  const ctx = { ...konteksPelanggan(t.pelanggan_id, t.layanan_id), tagihan: t, periodeLabel: labelPeriode(t.periode) };
  const kode = tplUntuk(kodeTpl, kodeTpl);
  const hasil = [];
  if (ctx.pelanggan.telepon) {
    hasil.push(await keNomor(ctx.pelanggan.telepon, kode, ctx, { ref: `${kodeTpl}-${t.id}`, tujuanAkun: 'tagihan', kejadian: kodeTpl }));
  }
  if (opts.keGrup) {
    hasil.push(await keGrupPengingat(kode, ctx, { ref: `${kodeTpl}-grup-${t.id}`, kejadian: kodeTpl }));
  }
  if (!hasil.length) hasil.push({ ok: false, message: 'Pelanggan belum punya nomor telepon.' });
  const out = { ok: hasil.some(h => h.ok), message: hasil.map(h => h.message || '').filter(Boolean).join(' · '), hasil };
  log(kodeTpl, out, t.nomor);
  await jalankanTambahan(kodeTpl, ctx, { ref: `tambahan-${kodeTpl}-${t.id}` });
  return out;
}

/** Ucapan ulang tahun (butuh kolom pelanggan.tanggal_lahir). */
async function eventUlangTahun(pelanggan) {
  const p = pelanggan && pelanggan.id ? pelanggan : db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(Number(pelanggan) || 0);
  if (!p || !p.telepon) return { ok: false, message: 'Pelanggan tanpa nomor telepon.' };
  const ctx = { ...konteksPelanggan(p.id, null) };
  const tahun = new Date().getFullYear();
  const out = await keNomor(p.telepon, tplUntuk('ulang_tahun', 'ulang_tahun'), ctx, { ref: `ultah-${p.id}-${tahun}`, kejadian: 'ulang_tahun' });
  log('ulang_tahun', out, p.kode);
  await jalankanTambahan('ulang_tahun', ctx, { ref: `tambahan-ultah-${p.id}-${tahun}` });
  return out;
}

/**
 * Pendaftaran pasang baru dari portal publik (tombol “Kirim pendaftaran”).
 *
 * Mengirim satu pesan ke **grup tujuan Pasang Baru** memakai template
 * `pendaftar_baru_grup` (bisa diganti di WhatsApp → Template Pesan).
 * Kejadian `pendaftar_baru_grup` aktif secara default karena permintaan pemilik
 * aplikasi: setiap pendaftaran langsung masuk grup. Bisa dimatikan di halaman
 * Template Pesan → blok Otomatis Kirim.
 *
 * @param {number} pendaftarId id baris tabel `pendaftar`
 */
async function eventPendaftarBaru(pendaftarId) {
  if (!aktif('pendaftar_baru_grup')) return { ok: false, dilewati: true, alasan: 'Kejadian pendaftar_baru_grup dimatikan.' };
  const d = db.prepare('SELECT * FROM pendaftar WHERE id = ?').get(Number(pendaftarId) || 0);
  if (!d) return { ok: false, message: 'Pendaftar tidak ditemukan.' };
  if (getSetting('wa.grup_aktif', '1') !== '1') return { ok: false, message: 'Jadwal kirim WhatsApp (grup) nonaktif.' };
  const paket = d.paket_id ? db.prepare('SELECT * FROM paket WHERE id = ?').get(d.paket_id) : null;
  const area = d.area_id ? db.prepare('SELECT * FROM area WHERE id = ?').get(d.area_id) : null;
  const jenis = d.jenis_identitas_id ? db.prepare('SELECT nama FROM jenis_identitas WHERE id = ?').get(d.jenis_identitas_id) : null;
  const maps = petaUrl(d.koordinat);
  const ctx = {
    pelanggan: {
      nama: d.nama, telepon: d.telepon, email: d.email || '', alamat: d.alamat || '',
      kode: '', area_id: d.area_id || null
    },
    layanan: { paket_nama: paket ? paket.nama : '', area_id: d.area_id || null, alamat: d.alamat || '' },
    extra: {
      nama: d.nama, topik: 'Pendaftaran pasang baru', laporan: d.catatan || '',
      paket: paket ? paket.nama : '', area: area ? area.nama : '',
      catatan: d.catatan || '', maps, tanggal: String(d.created_at || '').slice(0, 10),
      sumber: d.sumber || 'web',
      noidentitas: d.nomor_identitas || '', jenisidentitas: jenis ? jenis.nama : ''
    }
  };
  const grup = grupAktif('pasang-baru');
  if (!grup.length) return { ok: false, message: 'Belum ada ID grup WhatsApp aktif bertujuan Pasang Baru.', terkirim: 0 };
  /* ODP terdekat menurut jalur jalan dari lokasi calon pelanggan → variabel
     {odp}, {odpjarak}, {odpterdekat}, … (dipakai template grup Pasang Baru). */
  Object.assign(ctx.extra, await infoOdpTerdekat(d.koordinat, { area_id: d.area_id }));
  const kode = tplUntuk('pendaftar_baru_grup', 'psb_web');
  const out = await keGrup(kode, ctx, { ref: `pendaftar-${d.id}`, tujuan: tujuanUntuk('pendaftar_baru_grup', 'pasang-baru'), kejadian: 'pendaftar_baru_grup' });
  const pesan = `${out.terkirim ? out.message : (out.message || 'Gagal kirim ke grup.')} Template: ${kode}.`;
  log('pendaftar_baru_grup', { ok: out.terkirim > 0, message: pesan }, d.nama);
  await jalankanTambahan('pendaftar_baru', ctx, { ref: `tambahan-pendaftar-${d.id}` });
  return { ...out, pesan, template: kode };
}

/** URL peta dari koordinat "lat,lng" (kosong bila tidak ada). */
function petaUrl(koordinat) {
  const v = String(koordinat || '').trim();
  if (!/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(v)) return '';
  return `https://www.google.com/maps?q=${encodeURIComponent(v.replace(/\s+/g, ''))}`;
}

/**
 * Laporan gangguan dari pelanggan lewat halaman web (`/lapor`).
 *
 * Tiket sudah dibuat pemanggil (kategori gangguan, sumber 'web'); fungsi ini
 * mengirim pesannya ke **grup tujuan Gangguan** memakai template
 * `lapor_gangguan_grup` (fallback `tiket_gangguan_grup` → `lapor_gangguan_grup`).
 * Status kiriman disimpan di kolom `tiket.wa_grup_*` supaya terlihat di daftar tiket.
 */
async function eventLaporGangguan(tiketId) {
  const t = db.prepare('SELECT * FROM tiket WHERE id = ?').get(Number(tiketId) || 0);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.' };
  if (!aktif('lapor_gangguan_grup')) return { ok: false, dilewati: true, alasan: 'Kejadian lapor_gangguan_grup dimatikan.' };
  if (getSetting('wa.grup_aktif', '1') !== '1') return { ok: false, message: 'Jadwal kirim WhatsApp (grup) nonaktif.' };
  const ctx = {
    ...konteksPelanggan(t.pelanggan_id, t.layanan_id), tiket: t,
    extra: { createdby: t.created_by || 'web', topik: t.judul, laporan: t.deskripsi, status: t.status, sumber: t.sumber }
  };
  const grup = grupAktif('gangguan');
  if (!grup.length) {
    const pesan = 'Belum ada ID grup WhatsApp aktif untuk gangguan — isi ID grup bernama “Grup Gangguan” di WhatsApp → Template Pesan.';
    db.prepare('UPDATE tiket SET wa_grup_at = ?, wa_grup_status = ?, wa_grup_pesan = ? WHERE id = ?')
      .run(nowISO(), 'gagal', pesan, t.id);
    return { ok: false, message: pesan, terkirim: 0 };
  }
  /* Template bawaan = “Laporan Gangguan dari Web (Grup Gangguan)”. Bila admin
     memetakan template lain di halaman Template Pesan, pemetaan itu yang dipakai;
     bila template hasil pemetaan tidak ada, jatuh ke template bawaan ini. */
  let kode = tplUntuk('lapor_gangguan_grup', 'gangguan_web');
  if (!template(kode)) kode = 'lapor_gangguan_grup';
  const out = await keGrup(kode, ctx, { ref: `lapor-gangguan-${t.id}`, tujuan: tujuanUntuk('lapor_gangguan_grup', 'gangguan'), kejadian: 'lapor_gangguan_grup' });
  const namaGrup = (out.hasil || []).map(h => h.grup).filter(Boolean).join(', ');
  const pesan = String(out.terkirim
    ? `${out.message}${namaGrup ? ` Grup: ${namaGrup}.` : ''} Template: ${kode}.`
    : (out.message || 'Gagal kirim ke grup.')).slice(0, 400);
  db.prepare('UPDATE tiket SET wa_grup_at = ?, wa_grup_status = ?, wa_grup_pesan = ? WHERE id = ?')
    .run(nowISO(), out.terkirim ? 'terkirim' : 'gagal', pesan, t.id);
  log('lapor_gangguan_grup', { ok: out.terkirim > 0, message: pesan }, t.nomor);
  /* #10: pelanggan juga menerima info gangguan & penanganan (bukan hanya grup).
     Status kirim disimpan terpisah supaya dashboard jujur soal hasilnya. */
  let kePelanggan = null;
  if (aktif('tiket_pelanggan') && ctx.pelanggan.telepon) {
    try {
      kePelanggan = await keNomor(ctx.pelanggan.telepon, tplUntuk('tiket_pelanggan', 'gangguan_pelanggan'), ctx, {
        ref: `lapor-gangguan-pelanggan-${t.id}`, tujuanAkun: 'gangguan', kejadian: 'tiket_pelanggan'
      });
    } catch (err) { kePelanggan = { ok: false, message: err.message }; }
  }
  await jalankanTambahan('lapor_gangguan', ctx, { ref: `tambahan-lapor-${t.id}`, teknisiId: t.assigned_to || 0 });
  return { ...out, pesan, template: kode, kePelanggan };
}

/**
 * **Gangguan baru terdeteksi OTOMATIS → teknisi.**
 *
 * Dipakai `lib/tiket-otomatis.js` ketika setelan `tiket_otomatis.wa_teknisi = 1`.
 * Template `gangguan_otomatis_teknisi` (“Gangguan Baru Otomatis (Teknisi)”)
 * berisi deteksi sistem (status koneksi nyata dari router) sehingga teknisi tahu
 * ini bukan laporan pelanggan.
 *
 * @param {number} tiketId
 * @param {{teknisiId?:number, ref?:string, oleh?:string}} opsi
 */
async function eventGangguanOtomatisTeknisi(tiketId, opts = {}) {
  const t = db.prepare('SELECT * FROM tiket WHERE id = ?').get(Number(tiketId) || 0);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.', terkirim: 0 };
  const teknisiId = Number(opts.teknisiId) || Number(t.assigned_to) || 0;
  if (!teknisiId) return { ok: false, message: 'Teknisi belum dipilih untuk tiket otomatis.', terkirim: 0 };
  const kejadian = 'gangguan_otomatis_teknisi';
  const kodeTpl = tplUntuk(kejadian, 'gangguan_otomatis_teknisi');
  const teknisi = db.prepare('SELECT id, nama, telepon FROM users WHERE id = ?').get(teknisiId) || null;
  const ctx = {
    ...konteksPelanggan(t.pelanggan_id, t.layanan_id), tiket: t, teknisi,
    extra: {
      createdby: 'Otomatis (sistem)', topik: t.judul, laporan: t.deskripsi,
      status: t.status, sumber: 'otomatis', action: opts.oleh || ''
    }
  };
  const ref = opts.ref || `tiket-otomatis-teknisi-${t.id}`;
  const out = await keTeknisi(teknisiId, kodeTpl, ctx, { ref, kejadian });
  log(kejadian, { ok: out.terkirim > 0, message: out.message || '' }, t.nomor);
  await jalankanTambahan('gangguan_otomatis', ctx, { ref: `tambahan-gangguan-otomatis-${t.id}`, teknisiId });
  return { ...out, template: kodeTpl };
}

/**
 * Berhenti langganan → kirim ke **grup tujuan `berhenti`** memakai template
 * `berhenti_langganan_grup` (kejadian `berhenti_langganan_grup`).
 *
 * Hasil nyata vendor disimpan di `berhenti_langganan.wa_grup_at/status/pesan`.
 * Bila `opsi.keNomor` true, pesan yang sama juga dikirim ke nomor pelanggan.
 *
 * @param {number} berhentiId id baris `berhenti_langganan`
 * @param {{ref?:string, keNomor?:boolean}} [opts]
 */
async function eventBerhentiLangganan(berhentiId, opts = {}) {
  const b = db.prepare('SELECT * FROM berhenti_langganan WHERE id = ?').get(Number(berhentiId) || 0);
  if (!b) return { ok: false, message: 'Data berhenti langganan tidak ditemukan.', terkirim: 0 };

  const layanan = b.layanan_id ? db.prepare('SELECT * FROM layanan WHERE id = ?').get(b.layanan_id) : null;
  const pelanggan = b.pelanggan_id ? db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(b.pelanggan_id) : null;
  const ctx = {
    ...konteksPelanggan(b.pelanggan_id, b.layanan_id),
    // Data dari formulir menang atas data master (admin boleh mengubah alamat/nama).
    pelanggan: { ...(pelanggan || {}), nama: b.nama || (pelanggan && pelanggan.nama), telepon: b.no_wa || (pelanggan && pelanggan.telepon), alamat: b.alamat || (pelanggan && pelanggan.alamat) },
    layanan: { ...(layanan || {}), kode: b.no_layanan || (layanan && layanan.kode), alamat: b.alamat || (layanan && layanan.alamat) },
    extra: {
      alasan: b.alasan || '',
      modem: (require('./berhenti-langganan').MODEM[b.modem_diambil] || b.modem_diambil || ''),
      serial: b.serial_number || '',
      alamat: b.alamat || '',
      tanggal: b.tanggal || '',
      nowoc: b.no_layanan || ''
    }
  };

  const kejadian = 'berhenti_langganan_grup';
  if (!aktif(kejadian) && !opts.paksa) {
    return { ok: false, dilewati: true, message: 'Otomatis kirim “Berhenti Langganan (Grup)” nonaktif.', terkirim: 0 };
  }
  const kodeTpl = tplUntuk(kejadian, 'berhenti_langganan_grup');
  const ref = opts.ref || `berhenti-${b.id}`;

  const out = await keGrup(kodeTpl, ctx, { ref, tujuan: tujuanUntuk(kejadian, 'berhenti'), kejadian });
  let nomor = null;
  if (opts.keNomor && b.no_wa) {
    nomor = await keNomor(b.no_wa, kodeTpl, ctx, { ref: `${ref}-pelanggan`, tujuan: 'pengumuman', kejadian });
  }

  const pesan = String(
    out.terkirim
      ? `${out.message} Template: ${kodeTpl}.${nomor ? ` Pelanggan: ${nomor.message}` : ''}`
      : (out.message || 'Gagal mengirim ke grup WhatsApp.')
  ).slice(0, 400);
  db.prepare('UPDATE berhenti_langganan SET wa_grup_at = ?, wa_grup_status = ?, wa_grup_pesan = ? WHERE id = ?')
    .run(nowISO(), out.terkirim ? 'terkirim' : 'gagal', pesan, b.id);
  log(kejadian, { ok: out.terkirim > 0, message: pesan }, b.no_layanan || String(b.id));
  await jalankanTambahan('berhenti_langganan', ctx, { ref: `tambahan-berhenti-${b.id}` });
  return { ...out, pesan, template: kodeTpl, nomor, ok: out.terkirim > 0 || !!(nomor && nomor.ok) };
}

/** Info grup & template berhenti langganan (untuk halaman). */
function infoGrupBerhenti() {
  const grup = db.prepare(`SELECT * FROM wa_grup WHERE TRIM(id_grup) <> ''
    AND (tujuan IN ('berhenti','semua') OR LOWER(nama) LIKE '%berhenti%')
    ORDER BY (tujuan = 'berhenti') DESC, id`).all();
  const kodeTpl = tplUntuk('berhenti_langganan_grup', 'berhenti_langganan_grup');
  const tpl = template(kodeTpl);
  let akun = null;
  try { akun = require('../integrations/wa').routingUntuk('pengumuman', { kejadian: 'berhenti_langganan_grup' }); } catch (e) { akun = null; }
  return {
    grup,
    grupAktif: grup.filter(g => Number(g.status) === 1),
    template: kodeTpl,
    templateAktif: !!(tpl && Number(tpl.aktif)),
    otomatis: getSetting('wa.otomatis.berhenti_langganan_grup', '1') === '1',
    akun: akun && akun.akun ? akun.akun : null,
    sumberAkun: akun ? akun.sumber : ''
  };
}

/**
 * Kirim pengumuman (broadcast) memakai template `pengumuman`.
 *
 * @param {{pesan:string, keNomor?:string|string[], keGrup?:boolean, tujuan?:string}} data
 * @returns {Promise<{ok:boolean, message:string, terkirim:number, hasil?:Array}>}
 */
async function eventPengumuman(data = {}) {
  const teks = String(data.pesan || '').trim();
  if (!teks) return { ok: false, message: 'Isi pengumuman kosong.', terkirim: 0 };
  if (!aktif('pengumuman') && !data.paksa) {
    return { ok: false, dilewati: true, message: 'Otomatis kirim “Pengumuman” nonaktif.', terkirim: 0 };
  }
  const kodeTpl = tplUntuk('pengumuman', 'pengumuman');
  const tujuan = tujuanUntuk('pengumuman', data.tujuan || 'pengumuman');
  const hasil = [];
  let terkirim = 0;

  const nomor = Array.isArray(data.keNomor) ? data.keNomor : (data.keNomor ? [data.keNomor] : []);
  for (const n of nomor) {
    // Kirim konteks MENTAH: isiPesan() memanggil variabel() sendiri.
    const ctx = { extra: { pesan: teks } };
    const out = await keNomor(n, kodeTpl, ctx, { ref: `pengumuman-${Date.now()}-${n}`, tujuanAkun: 'pengumuman', kejadian: 'pengumuman' });
    hasil.push({ ke: n, ...out });
    if (out.ok) terkirim++;
  }
  if (data.keGrup !== false) {
    const out = await keGrup(kodeTpl, { extra: { pesan: teks } }, { ref: `pengumuman-grup-${Date.now()}`, tujuan, kejadian: 'pengumuman' });
    await jalankanTambahan('pengumuman', { extra: { pesan: teks } }, { ref: `tambahan-pengumuman-${Date.now()}` });
    hasil.push({ grup: true, ...out });
    terkirim += out.terkirim || 0;
  }
  const pesan = `Pengumuman: ${terkirim} penerima terkirim. Template ${kodeTpl}.`;
  log('pengumuman', { ok: terkirim > 0, message: pesan }, '');
  return { ok: terkirim > 0, message: pesan, terkirim, hasil, template: kodeTpl, tujuan };
}

/**
 * Peringatan router/perangkat tidak terhubung → grup tujuan `monitoring-server`.
 * @param {{router:object, status?:string, pesan:string}} data
 */
async function eventMonitoringServer(data = {}) {
  const r = data.router || {};
  /* `keadaan` menentukan template: 'offline' (router tidak terhubung) atau
     'online' (router KEMBALI terhubung). Keduanya bisa diedit admin di
     WhatsApp → Template Pesan. Bawaan lama = offline. */
  const keadaan = String(data.keadaan || 'offline') === 'online' ? 'online' : 'offline';
  const kejadian = keadaan === 'online' ? 'monitoring_server_online' : 'monitoring_server_grup';
  /* Sakelar per-kejadian: `monitoring.wa_online` untuk pesan pemulihan
     (bawaan aktif), pesan offline memakai aturan Otomatis Kirim yang sudah ada. */
  if (keadaan === 'online') {
    if (getSetting('monitoring.wa_online', '1') !== '1' && !data.paksa) {
      return { ok: false, dilewati: true, message: 'Pesan “Router kembali terhubung” dimatikan di Pengaturan Monitoring Server.', terkirim: 0 };
    }
  } else if (!aktif('monitoring_server_grup') && !data.paksa) {
    return { ok: false, dilewati: true, message: 'Otomatis kirim “Monitoring Server” nonaktif.', terkirim: 0 };
  }
  const kodeTpl = keadaan === 'online'
    ? tplUntuk('monitoring_server_online', 'router_online_grup')
    : tplUntuk('monitoring_server_grup', 'router_offline_grup');
  const tujuan = tujuanUntuk('monitoring_server_grup', 'monitoring-server');
  // Konteks MENTAH: isiPesan() memanggil variabel() sendiri, jadi `extra` harus utuh.
  const ctx = {
    extra: {
      router: r.nama || '', host: `${r.host || ''}${r.port ? ':' + r.port : ''}`,
      status: data.status || (keadaan === 'online' ? 'Router kembali TERHUBUNG' : 'Router TIDAK TERHUBUNG'),
      pesan: data.pesan || '',
      offline_sejak: data.offline_sejak || '',
      durasi_offline: data.durasi_offline || '',
      jam_server: data.jam_server || waktu.bagian().jamTeks
    }
  };
  const out = await keGrup(kodeTpl, ctx, { ref: `monitor-${keadaan}-${r.id || 'x'}-${Date.now()}`, tujuan, kejadian, paksa: true });
  log(kejadian, { ok: out.terkirim > 0, message: out.message }, r.nama || '');
  await jalankanTambahan('monitoring_server', ctx, { ref: `tambahan-monitor-${r.id || 'x'}-${Date.now()}` });
  return { ...out, template: kodeTpl, keadaan, ok: out.terkirim > 0 };
}

/**
 * **Koneksi satu layanan berubah** (monitoring pelanggan):
 *   • `keadaan = 'offline'` → layanan TIDAK terhubung ke router
 *   • `keadaan = 'online'`  → layanan KEMBALI terhubung
 *
 * Dikirim ke **pelanggan** (opsional, `opts.kePelanggan !== false`) dan ke
 * **grup tujuan gangguan**. Template bisa diedit admin:
 *   offline → `layanan_offline_pelanggan` & `layanan_offline_grup`
 *   online  → `layanan_online_pelanggan`  & `layanan_online_grup`
 *
 * @param {number} layananId
 * @param {'offline'|'online'} keadaan
 * @param {{keterangan?:string, offlineSejak?:string, paksa?:boolean, ref?:string,
 *          kePelanggan?:boolean, keGrup?:boolean}} [opts]
 */
async function eventLayananKoneksi(layananId, keadaan, opts = {}) {
  const status = String(keadaan) === 'online' ? 'online' : 'offline';
  const l = db.prepare(`SELECT l.*, pk.nama AS paket_nama FROM layanan l
    LEFT JOIN paket pk ON pk.id = l.paket_id WHERE l.id = ?`).get(Number(layananId) || 0);
  if (!l) return { ok: false, message: 'Layanan tidak ditemukan.', terkirim: 0 };
  const ctx0 = konteksPelanggan(l.pelanggan_id, l.id);
  const sejak = String(opts.offlineSejak || '').trim();
  const durasi = sejak ? durasiSejak(sejak) : '';
  const extra = {
    koneksi: status,
    keterangan_koneksi: String(opts.keterangan || (status === 'offline'
      ? 'Layanan tidak terhubung ke router'
      : 'Layanan kembali terhubung ke router')).slice(0, 300),
    remark: String(opts.keterangan || '').slice(0, 300),
    offline_sejak: sejak ? `${waktu.bagian(sejak).ymd} ${waktu.bagian(sejak).jamTeks}` : '',
    durasi_offline: durasi,
    jam_server: waktu.bagian().jamTeks
  };
  const ctx = { ...ctx0, extra: { ...(ctx0.extra || {}), ...extra } };
  const ref = String(opts.ref || `layanan-${status}-${l.id}-${Date.now()}`);
  const hasil = [];
  let terkirim = 0;

  if (opts.keGrup !== false) {
    const kej = status === 'offline' ? 'layanan_offline_grup' : 'layanan_online_grup';
    const kodeGrup = status === 'offline'
      ? tplUntuk('layanan_offline_grup', 'layanan_offline_grup')
      : tplUntuk('layanan_online_grup', 'layanan_online_grup');
    const tujuan = String(getSetting('mon_topo.grup_pelanggan', 'gangguan') || 'gangguan');
    const out = await keGrup(kodeGrup, ctx, { ref: `${ref}-grup`, tujuan, kejadian: kej, paksa: true });
    hasil.push({ saluran: 'grup', tujuan, ok: out.terkirim > 0, message: out.message, template: kodeGrup });
    if (out.terkirim) terkirim += out.terkirim;
  }
  if (opts.kePelanggan !== false) {
    const nomor = String((ctx.pelanggan && ctx.pelanggan.telepon) || '').trim();
    if (!nomor) {
      hasil.push({ saluran: 'pelanggan', ok: false, message: 'Pelanggan belum punya nomor telepon.' });
    } else {
      const kej = status === 'offline' ? 'layanan_offline_pelanggan' : 'layanan_online_pelanggan';
      const kodePel = status === 'offline'
        ? tplUntuk('layanan_offline_pelanggan', 'layanan_offline_pelanggan')
        : tplUntuk('layanan_online_pelanggan', 'layanan_online_pelanggan');
      const out = await keNomor(nomor, kodePel, ctx, {
        ref: `${ref}-pelanggan`, tujuanAkun: 'gangguan', kejadian: kej, paksa: true
      });
      hasil.push({ saluran: 'pelanggan', nomor, ok: !!out.ok, message: out.message, template: kodePel });
      if (out.ok) terkirim++;
    }
  }
  const ringkas = hasil.map(h => `${h.saluran}: ${h.ok ? 'terkirim' : 'gagal — ' + (h.message || '')}`).join(' · ');
  log(`layanan ${status}`, { ok: terkirim > 0, message: ringkas }, l.kode);
  return { ok: terkirim > 0, terkirim, hasil, keadaan: status, ringkas, template: hasil.map(h => h.template).filter(Boolean) };
}

/** “2 jam 15 menit” dari sebuah timestamp ISO — untuk variabel {durasi_offline}. */
function durasiSejak(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const menit = Math.floor(ms / 60000);
  if (menit < 1) return 'kurang dari 1 menit';
  const hari = Math.floor(menit / 1440);
  const jam = Math.floor((menit % 1440) / 60);
  const sisa = menit % 60;
  const bagian = [];
  if (hari) bagian.push(`${hari} hari`);
  if (jam) bagian.push(`${jam} jam`);
  if (sisa && !hari) bagian.push(`${sisa} menit`);
  return bagian.join(' ') || `${menit} menit`;
}

/**
 * Kirim aturan **tambahan** (dibuat admin di Master Data → Otomatis Kirim) yang
 * pemicunya sama dengan kejadian ini. Aman dipanggil kapan pun: bila tidak ada
 * aturan tambahan yang aktif, fungsi langsung selesai tanpa efek.
 */
async function jalankanTambahan(pemicu, ctx, opsi = {}) {
  try {
    const wo = require('./wa-otomatis');
    return await wo.jalankanTambahan(pemicu, ctx, opsi);
  } catch (err) {
    log(`otomatis tambahan ${pemicu}`, { ok: false, message: err.message }, '');
    return { dikirim: 0, dilewati: 0, hasil: [] };
  }
}

/* ---------------------------------------- OTP, reset password, corporate */

/**
 * Kirim **kode OTP** ke pelanggan memakai template `otp_pelanggan`.
 *
 * OTP adalah pesan **transaksional yang diminta pelanggan sendiri**, jadi
 * pengirimannya TIDAK bergantung pada centang Otomatis Kirim dan memakai
 * `paksa: true` (langsung dikirim, tidak menunggu jendela jam kirim/antrian).
 * Template boleh diubah admin (isi, nama) dan pratinjaunya ada di halaman
 * Template Pesan. Bila template belum dibuat, fungsi mengembalikan `ok:false`
 * supaya pemanggil memakai teks OTP bawaan (jangan sampai OTP tidak terkirim).
 *
 * @param {string} nomor nomor WhatsApp tujuan
 * @param {{kode:string, menit?:number, pelangganId?:number, akun?:object, ref?:string}} opsi
 */
async function kirimOtpPelanggan(nomor, opsi = {}) {
  const target = String(nomor || '').trim();
  if (!target) return { ok: false, message: 'Nomor WhatsApp tujuan OTP kosong.' };
  const kodeTpl = tplUntuk('otp_pelanggan', 'otp_pelanggan');
  if (!template(kodeTpl)) {
    return { ok: false, message: 'Template OTP belum dibuat — memakai teks bawaan.', template: kodeTpl };
  }
  const ctx = konteksPelanggan(opsi.pelangganId || 0, null);
  if (opsi.akun && opsi.akun.username) ctx.extra = { username: opsi.akun.username };
  const out = await keNomor(target, kodeTpl, {
    ...ctx,
    extra: {
      ...(ctx.extra || {}),
      otp: String(opsi.kode || ''),
      otpmenit: String(opsi.menit == null ? 10 : opsi.menit),
      username: (opsi.akun && opsi.akun.username) || (ctx.extra && ctx.extra.username) || ''
    }
  }, {
    ref: opsi.ref || `otp-${target}-${Date.now()}`,
    tujuanAkun: 'pengumuman', kejadian: 'otp_pelanggan', paksa: true
  });
  log('otp_pelanggan', out, target);
  return { ...out, template: kodeTpl };
}

/**
 * **Reset password berhasil** → kabari pelanggan lewat WhatsApp.
 *
 * Dipanggil portal (reset via OTP) maupun saat admin mereset kata sandi akun
 * pelanggan. Bila aturan `reset_password` dinonaktifkan admin, pesan tidak
 * dikirim (dilaporkan jujur di hasil).
 */
async function eventResetPassword(data = {}) {
  if (!aktif('reset_password')) {
    return { ok: false, dilewati: true, message: 'Otomatis kirim “Reset Password” nonaktif.' };
  }
  const pelanggan = data.pelanggan || (data.pelangganId
    ? db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(data.pelangganId) : null) || {};
  const nomor = String(data.nomor || pelanggan.telepon || '').trim();
  if (!nomor) return { ok: false, message: 'Pelanggan belum punya nomor WhatsApp.' };
  const kodeTpl = tplUntuk('reset_password', 'reset_password_pelanggan');
  const out = await keNomor(nomor, kodeTpl, {
    ...konteksPelanggan(pelanggan.id || 0, null),
    pelanggan,
    extra: { username: data.username || (data.akun && data.akun.username) || '' }
  }, {
    ref: data.ref || `reset-password-${pelanggan.id || 0}-${Date.now()}`,
    tujuanAkun: 'pengumuman', kejadian: 'reset_password'
  });
  log('reset_password', out, nomor);
  return { ...out, template: kodeTpl };
}

/**
 * **Gangguan CORPORATE** → grup tujuan `corporate`.
 *
 * Pelanggan berjenis CORPORATE yang layanannya tidak terhubung ke router
 * dikirim ke grup khusus dengan SLA maksimal 2 jam (prioritas darurat).
 * Dipanggil `lib/tiket-otomatis.js` setelah tiket otomatis dibuat.
 */
async function eventGangguanCorporate(tiketId, opts = {}) {
  if (!aktif('gangguan_corporate_grup') && !opts.paksa) {
    return { ok: false, dilewati: true, message: 'Otomatis kirim “Gangguan Corporate” nonaktif.', terkirim: 0 };
  }
  const t = db.prepare('SELECT * FROM tiket WHERE id = ?').get(Number(tiketId) || 0);
  if (!t) return { ok: false, message: 'Tiket tidak ditemukan.', terkirim: 0 };
  const ctx = {
    ...konteksPelanggan(t.pelanggan_id, t.layanan_id), tiket: t,
    extra: {
      createdby: t.created_by || 'Otomatis (sistem)', topik: t.judul, laporan: t.deskripsi,
      status: t.prioritas || 'darurat', sumber: t.sumber || 'otomatis',
      jenispelanggan: jenisPelangganNama(db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(t.pelanggan_id))
    }
  };
  const kodeTpl = tplUntuk('gangguan_corporate_grup', 'gangguan_corporate_grup');
  const out = await keGrup(kodeTpl, ctx, {
    ref: opts.ref || `corporate-grup-${t.id}`,
    tujuan: tujuanUntuk('gangguan_corporate_grup', 'corporate'),
    kejadian: 'gangguan_corporate_grup'
  });
  log('gangguan_corporate_grup', { ok: out.terkirim > 0, message: out.message }, t.nomor);
  await jalankanTambahan('gangguan_corporate', ctx, { ref: `tambahan-corporate-${t.id}` });
  return { ...out, template: kodeTpl, ok: out.terkirim > 0 };
}

module.exports = {
  setOrigin, webBase,
  variabel, render, bersihkanBarisKosong, template, tplUntuk, tujuanUntuk, isiPesan, aktif, grupAktif, infoGrupPasang,
  jalankanTambahan,
  infoOdpTerdekat, bentukOdp,
  keNomor, keGrup, keGrupPengingat, keTeknisi, eventTiketGrup, konteksPelanggan, labelPeriode, linkPelanggan,
  eventLayananBaru, eventTagihanBaru, eventPembayaran, eventIsolir, eventTiketBaru, eventTiketStatus,
  eventPendaftarBaru, eventLaporGangguan, eventGangguanOtomatisTeknisi, petaUrl,
  eventTagihanPengingat, eventUlangTahun, eventBerhentiLangganan, infoGrupBerhenti,
  eventPengumuman, eventMonitoringServer, eventTanyaIsolir,
  eventLayananKoneksi, durasiSejak,
  jenisPelangganNama, isCorporate, kirimOtpPelanggan, eventResetPassword, eventGangguanCorporate
};

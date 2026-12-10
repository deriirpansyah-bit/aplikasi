'use strict';

/**
 * **Paket kirim pesan WhatsApp otomatis — 30 fitur.**
 *
 * Permintaan pemilik aplikasi: 30 kejadian harus benar-benar mengirim WhatsApp
 * otomatis (ke pelanggan / teknisi / grup) lengkap dengan pengaturan &
 * pratinjau template.
 *
 * Modul ini adalah **satu sumber data** untuk tiga hal yang dulu tersebar:
 *   • `TUJUAN`   → baris `wa_tujuan` (tujuan grup: tagihan, gangguan, corporate, …)
 *   • `TEMPLATE` → baris `wa_template` (isi pesan + nama yang mudah dikenali)
 *   • `OTOMATIS` → baris `wa_otomatis` (kejadian → sasaran → template → tujuan)
 *   • `FITUR`    → daftar 30 permintaan + aturan mana yang melayaninya, dipakai
 *                  halaman Template Pesan untuk menampilkan status & pratinjau.
 *
 * `pasang()` idempoten: `INSERT OR IGNORE` + hanya mengisi pemetaan
 * `wa.tpl.* / wa.tujuan.* / wa.otomatis.*` yang **belum pernah diisi**, sehingga
 * perubahan yang sudah dibuat admin tidak ditimpa saat paket dipasang ulang.
 *
 * Catatan penting: data WhatsApp bisa dikosongkan admin (`lib/wa-data.js`,
 * penanda `wa.data_kosong`). Paket ini TIDAK dipasang otomatis pada instalasi
 * yang sengaja dikosongkan — instalasi baru mendapatkannya otomatis, instalasi
 * lama memakai tombol **“Pasang paket 30 fitur”** di halaman Template Pesan
 * (atau berkas `pasang-wa-paket.sekali`, lihat `terapkanPenandaSekali()`).
 */

const { db, getSetting, setSetting, nowISO } = require('../db');

/** Versi paket — naikkan bila isi bawaan berubah dan ingin dipasang ulang. */
const VERSI = 'wa30-1';

/* --------------------------------------------------------------- tujuan */

const TUJUAN = [
  ['semua', 'Semua', 'Grup menerima semua pesan grup (cadangan setiap grup).'],
  ['tagihan', 'Tagihan', 'Tagihan baru, pengingat & info jatuh tempo, isolir.'],
  ['pembayaran', 'Pembayaran', 'Konfirmasi pembayaran diterima/lunas.'],
  ['gangguan', 'Gangguan', 'Tiket gangguan: baru, update, selesai, laporan web.'],
  ['corporate', 'Corporate (SLA ≤ 2 jam)', 'Gangguan pelanggan jenis CORPORATE — penanganan prioritas maksimal 2 jam.'],
  ['pasang-baru', 'Pasang Baru', 'Pendaftaran, data calon pelanggan & pasang selesai.'],
  ['berhenti', 'Berhenti Langganan', 'Pelanggan berhenti langganan / penarikan perangkat.'],
  ['monitoring-server', 'Monitoring Server', 'Router/perangkat tidak terhubung.'],
  ['absensi', 'Absensi & Jadwal Kerja', 'Jadwal shift karyawan serta absen masuk/pulang.'],
  ['pengumuman', 'Pengumuman', 'Broadcast / informasi umum.']
];

/* ------------------------------------------------------------ template */

/**
 * Isi template bawaan. Variabel memakai nama resmi yang tersedia di
 * `notif.variabel()`; bila suatu variabel kosong, `notif.bersihkanBarisKosong()`
 * membuang baris “Label: ” yang tidak ada isinya sehingga pesan tetap rapi.
 */
const TEMPLATE = [
  /* 1 & 22 — tagihan baru (tambah manual maupun generate) */
  ['tagihan_baru', '1. Tagihan Baru (Pelanggan)',
    '*TAGIHAN INTERNET*\n'
    + 'Halo {nama}, tagihan layanan {paket} periode {periode} telah terbit.\n\n'
    + 'No. Invoice  : {invoice}\n'
    + 'No. Layanan  : {id}\n'
    + 'Jumlah       : Rp {total}\n'
    + 'Jatuh tempo  : {jatuh_tempo}\n'
    + 'Tanggal isolir: {isolir}\n\n'
    + 'Pembayaran: {pembayaran_url}\n'
    + 'Mohon bayar tepat waktu agar layanan tidak diisolir.\n'
    + 'Terima kasih — {companyname}'],

  /* 2 — pelanggan baru: info data layanan */
  ['psb_pelanggan', '2. Pelanggan Baru — Data Layanan (Pelanggan)',
    '*SELAMAT DATANG*\n'
    + 'Halo {nama}, data layanan Anda sudah tersimpan.\n\n'
    + 'No. Layanan : {id}\n'
    + 'Paket       : {paket}\n'
    + 'Username    : {username}\n'
    + 'Password    : {password}\n'
    + 'Alamat      : {address}\n'
    + 'User PPPoE  : {nowoc}\n'
    + 'Password PPPoE: {passwordpppoe}\n'
    + 'Biaya awal  : Rp {biayaawal}\n'
    + 'Tanggal     : {tanggal}\n\n'
    + 'Simpan data ini untuk login portal: {link}\n'
    + 'Terima kasih — {companyname}'],

  /* 3 — layanan baru aktif */
  ['layanan_baru_pelanggan', '3. Layanan Baru Aktif (Pelanggan)',
    '*LAYANAN BARU AKTIF*\n'
    + 'Halo {nama}, layanan baru Anda sudah aktif dan siap dipakai.\n\n'
    + 'No. Layanan : {id}\n'
    + 'Paket       : {paket}\n'
    + 'User PPPoE  : {nowoc}\n'
    + 'Password    : {passwordpppoe}\n'
    + 'Alamat      : {address}\n'
    + 'Jalur       : {olt} {fider} {odc} {odp}\n'
    + 'Tagihan/bulan: Rp {total}\n\n'
    + 'Cek tagihan: {linktagihan}\n'
    + 'Terima kasih — {companyname}'],

  /* 4 — pembayaran diterima / lunas */
  ['pembayaran_diterima', '4. Pembayaran Diterima / Lunas (Pelanggan)',
    '*PEMBAYARAN DITERIMA*\n'
    + 'Halo {nama}, pembayaran Anda sudah kami terima. Terima kasih.\n\n'
    + 'Invoice   : {invoice}\n'
    + 'Periode   : {periode}\n'
    + 'Dibayar   : Rp {nominal}\n'
    + 'Total     : Rp {total}\n'
    + 'Sisa      : Rp {sisa}\n'
    + 'Metode    : {metode_pembayaran}\n'
    + 'Tanggal   : {tanggal}\n'
    + 'Status    : LUNAS\n\n'
    + 'Status tagihan bisa dicek di: {linktagihan}\n'
    + '— {companyname}'],
  ['pembayaran_sebagian', '4b. Pembayaran Sebagian (Pelanggan)',
    '*PEMBAYARAN SEBAGIAN DITERIMA*\n'
    + 'Halo {nama}, pembayaran sebagian sudah kami terima.\n\n'
    + 'Invoice   : {invoice}\n'
    + 'Dibayar   : Rp {nominal}\n'
    + 'Sisa      : Rp {sisa}\n'
    + 'Jatuh tempo: {jatuh_tempo}\n\n'
    + 'Lunasi sebelum {isolir} agar layanan tidak diisolir.\n'
    + '— {companyname}'],

  /* 5 — jatuh tempo hari ini */
  ['jatuh_tempo', '5. Jatuh Tempo (Pelanggan)',
    '*JATUH TEMPO HARI INI*\n'
    + 'Halo {nama}, tagihan layanan {paket} jatuh tempo *hari ini* ({jatuh_tempo}).\n\n'
    + 'Invoice : {invoice}\n'
    + 'Jumlah  : Rp {total}\n'
    + 'Sisa    : Rp {sisa}\n'
    + 'Isolir  : {isolir}\n\n'
    + 'Bayar sekarang: {pembayaran_url}\n'
    + '— {companyname}'],

  /* 6 — pengingat sebelum jatuh tempo */
  ['pengingat', '6. Pengingat Sebelum Jatuh Tempo (Pelanggan)',
    '*PENGINGAT TAGIHAN*\n'
    + 'Halo {nama}, tagihan layanan {paket} akan jatuh tempo dalam {date_reminder} hari '
    + '(tanggal {jatuh_tempo}).\n\n'
    + 'Invoice : {invoice}\n'
    + 'Jumlah  : Rp {total}\n'
    + 'Sisa    : Rp {sisa}\n\n'
    + 'Bayar sekarang: {pembayaran_url}\n'
    + 'Abaikan pesan ini bila sudah membayar.\n'
    + '— {companyname}'],

  /* 7 — isolir */
  ['isolir', '7. Layanan Diisolir (Pelanggan)',
    '*LAYANAN DIISOLIR SEMENTARA*\n'
    + 'Halo {nama}, layanan {id} diisolir sementara karena tagihan belum dibayar.\n\n'
    + 'Invoice       : {invoice}\n'
    + 'Periode       : {periode}\n'
    + 'Tunggakan     : Rp {tunggakan}\n'
    + 'Jumlah bulan  : {jumlahbulan}\n'
    + 'Jatuh tempo   : {jatuh_tempo}\n\n'
    + 'Layanan aktif otomatis setelah pembayaran diterima.\n'
    + 'Bayar: {pembayaran_url}\n'
    + '— {companyname}'],

  /* 8 — tanya isolir 2 bulan */
  ['tanya_isolir_2bulan', '8. Tanya Isolir 2 Bulan (Pelanggan)',
    '*KONFIRMASI TUNGGAKAN*\n'
    + 'Halo {nama}, layanan {id} sudah diisolir karena tagihan menunggak lebih dari 2 bulan.\n\n'
    + 'Jumlah bulan tertunggak: {jumlahbulan}\n'
    + 'Periode: {periode_tertunggak}\n'
    + 'Total tunggakan: Rp {tunggakan}\n\n'
    + 'Apakah Anda masih ingin melanjutkan langganan? Balas pesan ini atau hubungi kami.\n'
    + 'Bayar: {pembayaran_url}\n'
    + '— {companyname}'],

  /* 9 — tiket gangguan baru → teknisi */
  ['gangguan_teknisi', '9. Tiket Gangguan Baru (Teknisi)',
    '*TIKET GANGGUAN BARU — TEKNISI*\n'
    + 'No. Tiket : {noticket}\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Paket     : {paket}\n'
    + 'Alamat    : {address}\n'
    + 'No. HP    : {nohp}\n'
    + 'Topik     : {topik}\n'
    + 'Keluhan   : {laporan}\n'
    + 'Prioritas : {status}\n'
    + 'SLA       : {sla}\n'
    + 'Estimasi  : {estimasi}\n'
    + 'Lokasi    : {maps}\n\n'
    + 'Buka tiket: {urlticket}\n'
    + '— {companyname}'],

  /* 10 — tiket gangguan baru → pelanggan */
  ['gangguan_pelanggan', '10. Tiket Gangguan Baru (Pelanggan)',
    '*LAPORAN GANGGUAN DITERIMA*\n'
    + 'Halo {nama}, laporan gangguan Anda sudah kami terima dan sedang ditangani.\n\n'
    + 'No. Tiket : {noticket}\n'
    + 'Topik     : {topik}\n'
    + 'Keluhan   : {laporan}\n'
    + 'Teknisi   : {teknisi}\n'
    + 'Estimasi  : {estimasi}\n'
    + 'Status    : {status}\n\n'
    + 'Pantau status: {urlticket}\n'
    + '— {companyname}'],

  /* 11 — update pengerjaan gangguan → pelanggan */
  ['tiket_update_pelanggan', '11. Update Pengerjaan Gangguan (Pelanggan)',
    '*UPDATE PENANGANAN GANGGUAN*\n'
    + 'Halo {nama}, ada perkembangan pada tiket {noticket}.\n\n'
    + 'Status    : {status}\n'
    + 'Keterangan: {action}\n'
    + 'Kendala   : {keterangan}\n'
    + 'Teknisi   : {teknisi}\n'
    + 'Estimasi  : {estimasi}\n\n'
    + 'Pantau status: {urlticket}\n'
    + '— {companyname}'],

  /* 12 — gangguan selesai → pelanggan */
  ['gangguan_selesai_pelanggan', '12. Gangguan Selesai (Pelanggan)',
    '*GANGGUAN SELESAI*\n'
    + 'Halo {nama}, tiket {noticket} sudah selesai ditangani.\n\n'
    + 'Topik     : {topik}\n'
    + 'Keterangan: {action}\n'
    + 'Teknisi   : {teknisi}\n'
    + 'Selesai   : {tanggal} {jam}\n\n'
    + 'Silakan periksa koneksi Anda. Bila masih bermasalah, balas pesan ini.\n'
    + 'Terima kasih — {companyname}'],

  /* 13 — kode OTP */
  ['otp_pelanggan', '13. Kode OTP (Pelanggan)',
    '*KODE OTP*\n'
    + 'Halo {nama}, kode verifikasi Anda:\n\n'
    + '*{otp}*\n\n'
    + 'Berlaku {otpmenit} menit dan hanya bisa dipakai sekali.\n'
    + 'Jangan berikan kode ini kepada siapa pun.\n'
    + '— {companyname}'],

  /* 14 — reset password */
  ['reset_password_pelanggan', '14. Reset Password (Pelanggan)',
    '*KATA SANDI DIPERBARUI*\n'
    + 'Halo {nama}, kata sandi akun portal Anda baru saja direset pada {tanggal} pukul {jam}.\n\n'
    + 'Username: {username}\n\n'
    + 'Bila Anda tidak meminta reset, segera hubungi layanan pelanggan.\n'
    + '— {companyname}'],

  /* 15 — berhenti langganan → grup */
  ['berhenti_langganan_grup', '15. Berhenti Langganan (Grup)',
    '*BERHENTI LANGGANAN*\n'
    + 'No. Layanan : {id}\n'
    + 'Nama        : {nama}\n'
    + 'Alamat      : {alamat_berhenti}\n'
    + 'No. WhatsApp: {nohp}\n'
    + 'Alasan      : {alasan}\n'
    + 'Modem       : {modem}\n'
    + 'Serial      : {serial}\n'
    + 'Tanggal     : {tanggal_berhenti}\n\n'
    + 'Petugas: {updatedby}'],

  /* 16 — pasang baru (calon pelanggan) → grup pasang baru */
  ['psb_grup', '16. Pasang Baru — Calon Pelanggan (Grup Pasang Baru)',
    '*PENDAFTARAN PASANG BARU*\n'
    + 'No. Layanan: {id}\n'
    + 'Nama       : {nama}\n'
    + 'No. HP     : {nohp}\n'
    + 'No. Identitas: {noidentitas} ({jenisidentitas})\n'
    + 'Alamat     : {address}\n'
    + 'Paket      : {paket}\n'
    + 'Area       : {area}\n'
    + 'Biaya awal : Rp {biayaawal}\n'
    + 'ODP terdekat: {odpterdekat}\n'
    + 'Lokasi     : {maps}\n'
    + 'Catatan    : {catatan}\n'
    + 'Tanggal    : {tanggal}\n'
    + 'No. Tiket  : {noticket}\n\n'
    + 'Sumber: {sumber}'],
  ['psb_web', '16b. Pendaftaran dari Website (Grup Pasang Baru)',
    '*PENDAFTARAN BARU DARI WEBSITE*\n'
    + 'Nama       : {nama}\n'
    + 'No. HP     : {nohp}\n'
    + 'No. Identitas: {noidentitas} ({jenisidentitas})\n'
    + 'Alamat     : {address}\n'
    + 'Paket      : {paket}\n'
    + 'Area       : {area}\n'
    + 'ODP terdekat: {odpterdekat}\n'
    + 'Lokasi     : {maps}\n'
    + 'Catatan    : {catatan}\n'
    + 'Tanggal    : {tanggal}\n\n'
    + 'Tindak lanjuti pendaftaran ini di menu Pendaftaran Pasang Baru.'],

  /* 17 — pasang selesai → grup */
  ['psb_selesai_grup', '17. Pasang Baru Selesai (Grup Pasang Baru)',
    '*PASANG BARU SELESAI*\n'
    + 'No. Tiket  : {noticket}\n'
    + 'Pelanggan  : {nama} ({id})\n'
    + 'Paket      : {paket}\n'
    + 'Alamat     : {address}\n'
    + 'Teknisi    : {teknisi}\n'
    + 'Pembayaran : {metodebayar}\n'
    + 'Biaya awal : Rp {biayaawal}\n'
    + 'Selesai    : {tanggal} {jam}\n\n'
    + 'Tiket ditutup. Terima kasih.'],

  /* 17b — pasang baru selesai → pelanggan */
  ['tiket_pasang_selesai_pelanggan', '17b. Pasang Baru Selesai (Pelanggan)',
    '*PASANG BARU SELESAI*\n'
    + 'Halo {nama}, pemasangan layanan Anda sudah selesai.\n\n'
    + 'No. Tiket : {noticket}\n'
    + 'Paket     : {paket}\n'
    + 'No. Layanan: {id}\n'
    + 'Teknisi   : {teknisi}\n'
    + 'Pembayaran: {metodebayar}\n'
    + 'Selesai   : {tanggal} {jam}\n\n'
    + 'Silakan coba koneksi internet Anda. Bila masih ada kendala, balas pesan ini.\n'
    + 'Terima kasih — {companyname}'],

  /* 18 — gangguan baru → grup */
  ['gangguan_grup', '18. Gangguan Baru — Info & Penanganan (Grup Gangguan)',
    '*GANGGUAN BARU*\n'
    + 'No. Tiket : {noticket}\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Paket     : {paket}\n'
    + 'Alamat    : {address}\n'
    + 'No. HP    : {nohp}\n'
    + 'Topik     : {topik}\n'
    + 'Keluhan   : {laporan}\n'
    + 'Teknisi   : {teknisi}\n'
    + 'SLA       : {sla}\n'
    + 'Lokasi    : {maps}\n'
    + 'Sumber    : {sumber}\n'
    + 'Waktu     : {tanggal} {jam}'],
  ['gangguan_web', '18b. Laporan Gangguan dari Web (Grup Gangguan)',
    '*LAPORAN GANGGUAN DARI WEB*\n'
    + 'No. Tiket : {noticket}\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'No. HP    : {nohp}\n'
    + 'Alamat    : {address}\n'
    + 'Topik     : {topik}\n'
    + 'Keluhan   : {laporan}\n'
    + 'Lokasi    : {maps}\n'
    + 'Waktu     : {tanggal} {jam}\n\n'
    + 'Tindak lanjuti di menu Daftar Tiket Gangguan.'],

  /* 19 — gangguan selesai → grup */
  ['gangguan_selesai_grup', '19. Gangguan Selesai (Grup Gangguan)',
    '*GANGGUAN SELESAI*\n'
    + 'No. Tiket : {noticket}\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Topik     : {topik}\n'
    + 'Keterangan: {action}\n'
    + 'Teknisi   : {teknisi}\n'
    + 'Selesai   : {tanggal} {jam}\n\n'
    + 'Tiket ditutup.'],

  /* 20 — update / proses gangguan → grup */
  ['tiket_update_grup', '20. Update / Proses Gangguan (Grup Gangguan)',
    '*UPDATE PROSES GANGGUAN*\n'
    + 'No. Tiket : {noticket}\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Status    : {status}\n'
    + 'Keterangan: {action}\n'
    + 'Kendala   : {keterangan}\n'
    + 'Teknisi   : {teknisi}\n'
    + 'Diperbarui: {updatedby} · {tanggal} {jam}'],

  /* 21 — monitoring server */
  ['grup_monitoring_server', '21. Monitoring Server (Grup)',
    '*MONITORING SERVER*\n'
    + 'Router    : {router}\n'
    + 'Host      : {host}\n'
    + 'Status    : {status_server}\n'
    + 'Keterangan: {pesan}\n'
    + 'Waktu     : {tanggal} {jam}\n\n'
    + 'Periksa perangkat & koneksi segera.'],

  /* 23 — gangguan otomatis → grup */
  ['gangguan_otomatis_grup', '23. Gangguan Otomatis Terdeteksi (Grup Gangguan)',
    '*GANGGUAN OTOMATIS TERDETEKSI*\n'
    + 'Sistem tidak menemukan koneksi untuk layanan berikut.\n\n'
    + 'No. Tiket : {noticket}\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Paket     : {paket}\n'
    + 'Alamat    : {address}\n'
    + 'No. HP    : {nohp}\n'
    + 'Status    : {status}\n'
    + 'SLA       : {sla}\n'
    + 'Lokasi    : {maps}\n'
    + 'Waktu     : {tanggal} {jam}\n\n'
    + 'Tiket dibuat otomatis oleh sistem.'],

  /* 24 — gangguan otomatis → teknisi */
  ['gangguan_otomatis_teknisi', '24. Gangguan Otomatis Terdeteksi (Teknisi)',
    '*TIKET OTOMATIS — TEKNISI*\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Paket     : {paket}\n'
    + 'Alamat    : {address}\n'
    + 'No. HP    : {nohp}\n'
    + 'No. Tiket : {noticket}\n'
    + 'Status    : {status}\n'
    + 'SLA       : {sla}\n'
    + 'Lokasi    : {maps}\n\n'
    + 'Tiket dibuat sistem karena layanan tidak terhubung ke router.'],

  /* 25 — pengumuman / broadcast */
  ['pengumuman', '25. Pengumuman / Broadcast',
    '*PENGUMUMAN*\n'
    + '{pesan}\n\n'
    + '{companyname}\n'
    + 'Tanggal: {tanggal}'],

  /* 26 — jadwal kerja karyawan */
  /* Pesan jadwal sudah lengkap dari `absensi.teksJadwal()` (judul “JADWAL KERJA
     BESOK”, tanggal, shift, footer H-1). Template sengaja HANYA `{jadwal}` agar
     tidak ada baris “dikirim otomatis” yang dobel di grup. */
  ['jadwal_kerja_grup', '26. Jadwal Kerja Karyawan (Grup Absensi)', '{jadwal}'],

  /* 27 — absensi masuk */
  ['absensi_masuk_grup', '27. Absensi Masuk (Grup Absensi)',
    '*ABSEN MASUK*\n'
    + 'Karyawan : {karyawan}{jabatan}\n'
    + 'Shift    : {shift} ({jam_shift})\n'
    + 'Tanggal  : {tanggal}\n'
    + 'Jam absen: {jam_absen}\n'
    + 'Status   : {status}\n'
    + 'Keterangan: {keterangan}\n'
    + 'Lokasi   : {maps}\n'
    + 'Foto     : {foto}'],

  /* 28 — absensi pulang */
  ['absensi_pulang_grup', '28. Absensi Pulang (Grup Absensi)',
    '*ABSEN PULANG*\n'
    + 'Karyawan : {karyawan}{jabatan}\n'
    + 'Shift    : {shift} ({jam_shift})\n'
    + 'Tanggal  : {tanggal}\n'
    + 'Jam absen: {jam_absen}\n'
    + 'Status   : {status}\n'
    + 'Keterangan: {keterangan}\n'
    + 'Lembur   : {lembur}\n'
    + 'Lokasi   : {maps}\n'
    + 'Foto     : {foto}'],

  /* 29 — gangguan corporate (SLA ≤ 2 jam) */
  ['gangguan_corporate_grup', '29. Gangguan Baru Corporate — SLA ≤ 2 Jam (Grup)',
    '*GANGGUAN CORPORATE — PRIORITAS*\n'
    + 'Jenis pelanggan : {jenispelanggan}\n'
    + 'No. Tiket : {noticket}\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Paket     : {paket}\n'
    + 'Alamat    : {address}\n'
    + 'No. HP    : {nohp}\n'
    + 'Status    : {status}\n'
    + 'SLA       : {sla} (MAKSIMAL 2 JAM)\n'
    + 'Lokasi    : {maps}\n'
    + 'Waktu     : {tanggal} {jam}\n\n'
    + 'Tangani segera — pelanggan corporate tidak boleh offline lebih dari 2 jam.'],

  /* Pendukung tiket pemasangan & update internal (dipakai kode yang sudah ada) */
  ['tiket_pasang', '16c. Tiket Pasang Baru (Teknisi)',
    '*TIKET PASANG BARU — TEKNISI*\n'
    + 'No. Tiket : {noticket}\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Paket     : {paket}\n'
    + 'Alamat    : {address}\n'
    + 'No. HP    : {nohp}\n'
    + 'Biaya awal: Rp {biayaawal}\n'
    + 'Lokasi    : {maps}\n'
    + 'Catatan   : {laporan}\n\n'
    + 'Pasang & tutup tiket setelah selesai.'],
  ['tiket_pasang_pelanggan', '16d. Jadwal Pemasangan (Pelanggan)',
    '*JADWAL PEMASANGAN*\n'
    + 'Halo {nama}, permintaan pasang baru Anda sudah dijadwalkan.\n\n'
    + 'No. Tiket : {noticket}\n'
    + 'Paket     : {paket}\n'
    + 'Teknisi   : {teknisi}\n'
    + 'Estimasi  : {estimasi}\n'
    + 'Alamat    : {address}\n\n'
    + 'Mohon siapkan lokasi & akses. — {companyname}'],
  ['tiket_update', '11b. Update / Proses Tiket (Teknisi)',
    '*UPDATE TIKET — TEKNISI*\n'
    + 'No. Tiket : {noticket}\n'
    + 'Pelanggan : {nama} ({id})\n'
    + 'Topik     : {topik}\n'
    + 'Status    : {status}\n'
    + 'Keterangan: {action}\n'
    + 'Kendala   : {keterangan}\n'
    + 'Diperbarui: {updatedby}']
];

/* ------------------------------------------------ aturan Otomatis Kirim */

/**
 * Satu baris = satu aturan `wa_otomatis`.
 * `[kode, nama, pemicu, sasaran, tujuan, template]`
 */
const OTOMATIS = [
  ['tagihan_baru', '1 & 22. Buat / Generate Tagihan → Pelanggan', 'tagihan_baru', 'pelanggan', 'tagihan', 'tagihan_baru'],
  ['pelanggan_baru', '2. Pelanggan Baru → Pelanggan (data layanan)', 'pelanggan_baru', 'pelanggan', '', 'psb_pelanggan'],
  ['layanan_baru', '3. Layanan Baru Aktif → Pelanggan', 'layanan_baru', 'pelanggan', '', 'layanan_baru_pelanggan'],
  ['pembayaran_diterima', '4. Pembayaran Diterima / Lunas → Pelanggan', 'pembayaran_diterima', 'pelanggan', 'pembayaran', 'pembayaran_diterima'],
  ['pembayaran_gateway', '4b. Pembayaran Gateway / Lunas → Pelanggan', 'pembayaran_gateway', 'pelanggan', 'pembayaran', 'pembayaran_diterima'],
  ['jatuh_tempo', '5. Jatuh Tempo → Pelanggan', 'jatuh_tempo', 'pelanggan', 'tagihan', 'jatuh_tempo'],
  ['pengingat', '6. Pengingat Sebelum Jatuh Tempo → Pelanggan', 'pengingat', 'pelanggan', 'tagihan', 'pengingat'],
  ['isolir', '7. Isolir → Pelanggan', 'isolir', 'pelanggan', 'tagihan', 'isolir'],
  ['tanya_isolir_2bulan', '8. Tanya Isolir 2 Bulan → Pelanggan', 'tanya_isolir_2bulan', 'pelanggan', 'tagihan', 'tanya_isolir_2bulan'],
  ['tiket_teknisi', '9. Tiket Gangguan Baru → Teknisi', 'tiket_baru', 'teknisi', 'gangguan', 'gangguan_teknisi'],
  ['tiket_pelanggan', '10. Tiket Gangguan Baru → Pelanggan', 'tiket_baru', 'pelanggan', 'gangguan', 'gangguan_pelanggan'],
  ['tiket_update_pelanggan', '11. Update Pengerjaan / Kendala → Pelanggan', 'tiket_update', 'pelanggan', 'gangguan', 'tiket_update_pelanggan'],
  ['tiket_selesai', '12. Gangguan Selesai → Pelanggan', 'tiket_selesai', 'pelanggan', 'gangguan', 'gangguan_selesai_pelanggan'],
  ['tiket_update', '11b. Update Tiket → Teknisi', 'tiket_update', 'teknisi', 'gangguan', 'tiket_update'],
  ['otp_pelanggan', '13. Kode OTP → Pelanggan (selalu dikirim saat diminta)', 'manual', 'pelanggan', 'pengumuman', 'otp_pelanggan'],
  ['reset_password', '14. Reset Password → Pelanggan', 'reset_password', 'pelanggan', 'pengumuman', 'reset_password_pelanggan'],
  ['berhenti_langganan_grup', '15. Berhenti Langganan → Grup', 'berhenti_langganan', 'grup', 'berhenti', 'berhenti_langganan_grup'],
  ['pelanggan_baru_grup', '16. Pasang Baru (data calon pelanggan) → Grup Pasang Baru', 'pelanggan_baru', 'grup', 'pasang-baru', 'psb_grup'],
  ['pendaftar_baru_grup', '16b. Pendaftaran Website → Grup Pasang Baru', 'pendaftar_baru', 'grup', 'pasang-baru', 'psb_web'],
  ['tiket_pemasangan_selesai', '17. Pasang Baru Selesai → Grup Pasang Baru', 'tiket_selesai', 'grup', 'pasang-baru', 'psb_selesai_grup'],
  ['tiket_pemasangan_selesai_pelanggan', '17b. Pasang Baru Selesai → Pelanggan', 'tiket_selesai', 'pelanggan', 'pasang-baru', 'tiket_pasang_selesai_pelanggan'],
  ['tiket_gangguan_grup', '18. Gangguan Baru → Grup Gangguan', 'tiket_baru', 'grup', 'gangguan', 'gangguan_grup'],
  ['lapor_gangguan_grup', '18b. Laporan Gangguan dari Web → Grup Gangguan', 'lapor_gangguan', 'grup', 'gangguan', 'gangguan_web'],
  ['tiket_selesai_grup', '19. Gangguan Selesai → Grup Gangguan', 'tiket_selesai', 'grup', 'gangguan', 'gangguan_selesai_grup'],
  ['tiket_grup', '20. Update / Proses Gangguan → Grup Gangguan', 'tiket_update', 'grup', 'gangguan', 'tiket_update_grup'],
  ['monitoring_server_grup', '21. Monitoring Server (router offline) → Grup', 'monitoring_server', 'grup', 'monitoring-server', 'grup_monitoring_server'],
  ['gangguan_otomatis_grup', '23. Gangguan Otomatis (layanan tidak terkoneksi) → Grup', 'gangguan_otomatis', 'grup', 'gangguan', 'gangguan_otomatis_grup'],
  ['gangguan_otomatis_teknisi', '24. Gangguan Otomatis (layanan tidak terkoneksi) → Teknisi', 'gangguan_otomatis', 'teknisi', 'gangguan', 'gangguan_otomatis_teknisi'],
  ['pengumuman', '25. Pengumuman / Broadcast → Pelanggan & Grup', 'pengumuman', 'keduanya', 'pengumuman', 'pengumuman'],
  ['jadwal_kerja_grup', '26. Jadwal Kerja Karyawan → Grup Absensi', 'absensi', 'grup', 'absensi', 'jadwal_kerja_grup'],
  ['absensi_masuk_grup', '27. Absensi Masuk (lokasi + foto) → Grup Absensi', 'absensi', 'grup', 'absensi', 'absensi_masuk_grup'],
  ['absensi_pulang_grup', '28. Absensi Pulang (lokasi + foto) → Grup Absensi', 'absensi', 'grup', 'absensi', 'absensi_pulang_grup'],
  ['gangguan_corporate_grup', '29. Gangguan Corporate (SLA ≤ 2 jam) → Grup', 'gangguan_corporate', 'grup', 'corporate', 'gangguan_corporate_grup']
];

/**
 * Daftar **30 permintaan** pemilik aplikasi → aturan yang melayaninya.
 * Dipakai halaman Template Pesan untuk menampilkan status tiap fitur + pratinjau.
 */
const FITUR = [
  [1, 'Buat tagihan baru', 'Pelanggan', 'tagihan_baru', 'tagihan_baru'],
  [2, 'Pelanggan baru — info data layanan', 'Pelanggan', 'pelanggan_baru', 'psb_pelanggan'],
  [3, 'Layanan baru aktif — info layanan', 'Pelanggan', 'layanan_baru', 'layanan_baru_pelanggan'],
  [4, 'Pembayaran diterima (lunas)', 'Pelanggan', 'pembayaran_diterima', 'pembayaran_diterima'],
  [5, 'Jatuh tempo', 'Pelanggan', 'jatuh_tempo', 'jatuh_tempo'],
  [6, 'Pengingat sebelum jatuh tempo (H-N bisa diatur)', 'Pelanggan', 'pengingat', 'pengingat'],
  [7, 'Isolir', 'Pelanggan', 'isolir', 'isolir'],
  [8, 'Tanya isolir 2 bulan', 'Pelanggan', 'tanya_isolir_2bulan', 'tanya_isolir_2bulan'],
  [9, 'Tiket gangguan baru (input admin/web/otomatis)', 'Teknisi', 'tiket_teknisi', 'gangguan_teknisi'],
  [10, 'Tiket gangguan baru — info & penanganan', 'Pelanggan', 'tiket_pelanggan', 'gangguan_pelanggan'],
  [11, 'Update pengerjaan gangguan / kendala', 'Pelanggan', 'tiket_update_pelanggan', 'tiket_update_pelanggan'],
  [12, 'Gangguan selesai / ditutup', 'Pelanggan', 'tiket_selesai', 'gangguan_selesai_pelanggan'],
  [13, 'Kirim kode OTP', 'Pelanggan', 'otp_pelanggan', 'otp_pelanggan'],
  [14, 'Reset password', 'Pelanggan', 'reset_password', 'reset_password_pelanggan'],
  [15, 'Berhenti langganan', 'Grup', 'berhenti_langganan_grup', 'berhenti_langganan_grup'],
  [16, 'Pasang baru — data calon pelanggan', 'Grup Pasang Baru', 'pelanggan_baru_grup', 'psb_grup'],
  [17, 'Pasang baru selesai', 'Grup Pasang Baru', 'tiket_pemasangan_selesai', 'psb_selesai_grup'],
  [18, 'Gangguan baru — info & penanganan', 'Grup Gangguan', 'tiket_gangguan_grup', 'gangguan_grup'],
  [19, 'Gangguan selesai', 'Grup Gangguan', 'tiket_selesai_grup', 'gangguan_selesai_grup'],
  [20, 'Update / proses gangguan', 'Grup Gangguan', 'tiket_grup', 'tiket_update_grup'],
  [21, 'Monitoring server (router offline)', 'Grup', 'monitoring_server_grup', 'grup_monitoring_server'],
  [22, 'Notifikasi tagihan hasil generate', 'Pelanggan', 'tagihan_baru', 'tagihan_baru'],
  [23, 'Gangguan otomatis (layanan tidak terkoneksi)', 'Grup', 'gangguan_otomatis_grup', 'gangguan_otomatis_grup'],
  [24, 'Gangguan otomatis (layanan tidak terkoneksi)', 'Teknisi', 'gangguan_otomatis_teknisi', 'gangguan_otomatis_teknisi'],
  [25, 'Pengumuman / broadcast (semua tombol Kirim WA)', 'Pelanggan & Grup', 'pengumuman', 'pengumuman'],
  [26, 'Jadwal kerja karyawan', 'Grup Absensi', 'jadwal_kerja_grup', 'jadwal_kerja_grup'],
  [27, 'Absensi masuk (lokasi + foto)', 'Grup Absensi', 'absensi_masuk_grup', 'absensi_masuk_grup'],
  [28, 'Absensi pulang (lokasi + foto)', 'Grup Absensi', 'absensi_pulang_grup', 'absensi_pulang_grup'],
  [29, 'Gangguan corporate (SLA ≤ 2 jam)', 'Grup', 'gangguan_corporate_grup', 'gangguan_corporate_grup'],
  [30, 'Pengaturan & pratinjau template tiap fitur', '—', '', '']
];

/* --------------------------------------------------------------- pasang */

/** Baris pembantu pemasangan pertama (template & tujuan yang sudah ada). */
function adaTemplate(kode) {
  try { return !!db.prepare('SELECT id FROM wa_template WHERE kode = ?').get(String(kode)); } catch (e) { return false; }
}

function adaTujuan(kode) {
  try { return !!db.prepare('SELECT kode FROM wa_tujuan WHERE kode = ?').get(String(kode)); } catch (e) { return false; }
}

/** Apakah baris aturan dengan kode ini sudah ada (dipakai pemasangan pertama)? */
function perKodeSeperti(kode) {
  try { return !!db.prepare('SELECT id FROM wa_otomatis WHERE kode = ?').get(String(kode)); } catch (e) { return false; }
}

function cariSetting(kunci) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(kunci);
  return row ? String(row.value || '') : null;
}

/**
 * Pasang paket 30 fitur. Idempoten.
 * @param {{paksa?:boolean}} opsi `paksa` = pasang walau versi sama (tombol UI).
 */
function pasang(opsi = {}) {
  if (!opsi.paksa && cariSetting('wa.paket_versi') === VERSI) {
    return { ok: true, dilewati: true, message: `Paket ${VERSI} sudah terpasang.` };
  }
  /* Pemasangan PERTAMA (belum ada `wa.paket_versi`): baris `wa_otomatis` hasil
     seed lama (semua `aktif = 0`) DIPERBARUI ke nilai paket — kalau tidak,
     semua aturan bernama sama tetap nonaktif dan fitur tidak pernah mengirim.
     Pemasangan ulang hanya `INSERT OR IGNORE` supaya perubahan admin aman. */
  const pertama = !cariSetting('wa.paket_versi');
  let tujuanBaru = 0;
  let templateBaru = 0;
  let aturanBaru = 0;
  let pemetaan = 0;
  db.transaction(() => {
    /* Tujuan grup */
    const insT = db.prepare(`INSERT OR IGNORE INTO wa_tujuan (kode, nama, keterangan, urutan, aktif, bawaan, created_at)
      VALUES (?,?,?,?,1,1,?)`);
    const updT = db.prepare('UPDATE wa_tujuan SET nama = ?, keterangan = ? WHERE kode = ?');
    TUJUAN.forEach(([kode, nama, ket], i) => {
      if (pertama && adaTujuan(kode)) { updT.run(nama, ket, kode); tujuanBaru++; return; }
      tujuanBaru += insT.run(kode, nama, ket, i + 1, nowISO()).changes;
    });

    /* Template pesan */
    const insD = db.prepare('INSERT OR IGNORE INTO wa_template (kode, nama, isi, aktif) VALUES (?,?,?,1)');
    const updD = db.prepare('UPDATE wa_template SET nama = ?, isi = ? WHERE kode = ?');
    TEMPLATE.forEach(([kode, nama, isi]) => {
      /* Pemasangan PERTAMA: template legacy bernama sama (mis. `tagihan_baru`
         dari seed lama) isinya sudah using `{{nama}}`/bahasa lain — diganti isi
         paket supaya 30 fitur benar-benar memakai template barunya. */
      if (pertama && adaTemplate(kode)) { updD.run(nama, isi, kode); templateBaru++; return; }
      templateBaru += insD.run(kode, nama, isi).changes;
    });

    /* Aturan Otomatis Kirim */
    const insO = db.prepare(`INSERT OR IGNORE INTO wa_otomatis
      (kode, nama, pemicu, sasaran, tujuan, template, aktif, keterangan, urutan, bawaan, created_at)
      VALUES (?,?,?,?,?,?,1,?,?,1,?)`);
    const updO = db.prepare(`UPDATE wa_otomatis SET nama = ?, pemicu = ?, sasaran = ?, tujuan = ?, template = ?, aktif = 1
      WHERE kode = ?`);
    OTOMATIS.forEach(([kode, nama, pemicu, sasaran, tujuan, tpl], i) => {
      if (pertama && perKodeSeperti(kode)) {
        updO.run(nama, pemicu, sasaran, tujuan, tpl, kode);
        aturanBaru++;
        return;
      }
      aturanBaru += insO.run(kode, nama, pemicu, sasaran, tujuan, tpl,
        'Paket 30 fitur WhatsApp otomatis — bisa diubah/dinonaktifkan di halaman ini.', (i + 1) * 10, nowISO()).changes;
    });

    /* Pemetaan lama (wa.tpl / wa.tujuan / wa.otomatis) — hanya bila belum ada,
       supaya perubahan admin tidak ditimpa dan `notif.tplUntuk()` konsisten
       walaupun baris tabel sudah ada. */
    const isi = db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING`);
    for (const [kode, , , , tujuan, tpl] of OTOMATIS) {
      if (pertama) {
        /* Pemasangan pertama = paket yang menentukan pemetaan & status aktif. */
        setSetting(`wa.tpl.${kode}`, tpl);
        if (tujuan) setSetting(`wa.tujuan.${kode}`, tujuan);
        setSetting(`wa.otomatis.${kode}`, '1');
        pemetaan += 3;
        continue;
      }
      pemetaan += isi.run(`wa.tpl.${kode}`, tpl).changes;
      if (tujuan) pemetaan += isi.run(`wa.tujuan.${kode}`, tujuan).changes;
      pemetaan += isi.run(`wa.otomatis.${kode}`, '1').changes;
    }
  })();
  setSetting('wa.paket_versi', VERSI);
  /* Paket dipasang atas permintaan admin → penanda “dikosongkan” dilepas agar
     halaman menampilkan keadaan aktif (data lain tidak dihidupkan kembali,
     karena seed bawaan hanya mengisi yang belum ada). */
  db.prepare("DELETE FROM settings WHERE key = 'wa.data_kosong'").run();
  try {
    require('../db').logAktivitas(null, 'pasang paket WhatsApp 30 fitur', 'wa_otomatis', null,
      `versi ${VERSI}: ${tujuanBaru} tujuan, ${templateBaru} template, ${aturanBaru} aturan, ${pemetaan} pemetaan`);
  } catch (e) { /* log opsional */ }
  return {
    ok: true, versi: VERSI, tujuanBaru, templateBaru, aturanBaru, pemetaan,
    message: `Paket ${VERSI} terpasang: ${aturanBaru} aturan Otomatis Kirim, ${templateBaru} template, ${tujuanBaru} tujuan.`
  };
}

/**
 * Pasang paket otomatis pada instalasi BARU (belum ada penanda kosong dan paket
 * belum pernah dipasang). Instalasi yang sengaja dikosongkan admin tidak
 * dipaksa diisi — admin memakai tombol “Pasang paket 30 fitur”.
 */
function pasangBilaBaru() {
  try {
    if (cariSetting('wa.paket_versi') === VERSI) return { dilewati: true };
    const dikosongkan = cariSetting('wa.data_kosong') === '1';
    if (dikosongkan) return { dilewati: true, alasan: 'Data WhatsApp dikosongkan admin.' };
    return pasang();
  } catch (e) {
    console.error('[wa-paket] gagal memasang paket:', e.message);
    return { ok: false, message: e.message };
  }
}

/**
 * Perintah sekali jalan dari berkas `pasang-wa-paket.sekali` (untuk instalasi
 * yang datanya sudah dikosongkan / DB live yang tidak bisa diubah dari luar).
 * Tokennya disimpan di setting `wa.paket_token` supaya start berikutnya tidak
 * memasang ulang.
 */
const BERKAS_SEKALI = 'pasang-wa-paket.sekali';

function terapkanPenandaSekali() {
  const fs = require('fs');
  const path = require('path');
  const berkas = path.join(__dirname, '..', '..', BERKAS_SEKALI);
  let ada = false;
  try { ada = fs.existsSync(berkas); } catch (e) { ada = false; }
  if (!ada) return { dilewati: true };
  let token = 'v1';
  try { token = String(fs.readFileSync(berkas, 'utf8') || '').trim().slice(0, 200) || 'v1'; } catch (e) { /* pakai v1 */ }
  if (cariSetting('wa.paket_token') === token) return { dilewati: true };
  const hasil = pasang({ paksa: true });
  setSetting('wa.paket_token', token);
  console.log(`[wa-paket] perintah sekali jalan (${token}): ${hasil.message}`);
  return hasil;
}

/** Ringkasan status paket untuk halaman pengaturan. */
function ringkas() {
  const hitung = (sql) => { try { return Number(db.prepare(sql).get().c) || 0; } catch (e) { return 0; } };
  return {
    versi: cariSetting('wa.paket_versi') || '',
    terpasang: cariSetting('wa.paket_versi') === VERSI,
    template: hitung('SELECT COUNT(*) AS c FROM wa_template'),
    aturan: hitung('SELECT COUNT(*) AS c FROM wa_otomatis'),
    aturan_aktif: hitung('SELECT COUNT(*) AS c FROM wa_otomatis WHERE aktif = 1'),
    tujuan: hitung('SELECT COUNT(*) AS c FROM wa_tujuan')
  };
}

module.exports = {
  VERSI, TUJUAN, TEMPLATE, OTOMATIS, FITUR, BERKAS_SEKALI,
  pasang, pasangBilaBaru, terapkanPenandaSekali, ringkas
};

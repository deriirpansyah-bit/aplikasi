/* BillingNet — Absensi: tombol **Masuk** / **Pulang** dengan GPS + foto di tempat.
 *
 * Permintaan pemilik aplikasi: saat menekan tombol Masuk/Pulang, karyawan
 * **membagikan lokasi otomatis** dan **mengambil foto langsung di tempat**,
 * lalu pesan dikirim ke grup WhatsApp absensi. Absen pulang ditolak bila jam
 * kerja shift belum selesai.
 *
 * Alur satu tombol:
 *   1. minta izin GPS (navigator.geolocation) → koordinat "lat,lng";
 *   2. buka kamera (input capture=environment) → foto diperkecil di browser
 *      (maks 1024 px, JPEG kualitas 0.72) supaya unggahan ringan;
 *   3. kirim ke `POST /admin/absensi/api/absen` (JSON, header X-CSRF-Token);
 *   4. tampilkan hasil apa adanya (berhasil / ditolak beserta alasannya).
 */
(function () {
  'use strict';

  var grid = document.querySelector('[data-absen-tanggal]');
  if (!grid) return;
  var TANGGAL = grid.getAttribute('data-absen-tanggal') || '';
  var CSRF = grid.getAttribute('data-absen-csrf') || '';

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function status(userId, html, jenis) {
    var el = document.querySelector('[data-absen-status="' + userId + '"]');
    if (!el) return;
    el.innerHTML = html;
    el.setAttribute('data-jenis', jenis || '');
  }

  /* ---------------------------------------------------------- lokasi GPS */
  function ambilLokasi() {
    return new Promise(function (resolve) {
      if (!navigator.geolocation) {
        return resolve({ ok: false, message: 'Browser ini tidak mendukung GPS. Gunakan Chrome/Safari terbaru.' });
      }
      statusTunggu('Meminta izin lokasi…');
      navigator.geolocation.getCurrentPosition(function (pos) {
        var lat = Number(pos.coords.latitude).toFixed(7);
        var lng = Number(pos.coords.longitude).toFixed(7);
        resolve({ ok: true, lokasi: lat + ',' + lng, akurasi: Math.round(pos.coords.accuracy || 0) });
      }, function (err) {
        var pesan = err && err.code === 1
          ? 'Izin lokasi ditolak. Aktifkan akses lokasi pada browser lalu coba lagi.'
          : 'Lokasi tidak bisa dibaca (' + ((err && err.message) || 'tidak diketahui') + '). Coba di area terbuka.';
        resolve({ ok: false, message: pesan });
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
    });
  }

  function statusTunggu(teks) { aktifStatus = teks; renderStatusAktif(); }
  var aktifStatus = '';
  var aktifUserId = null;
  function renderStatusAktif() {
    if (aktifUserId != null && aktifStatus) status(aktifUserId, '<span class="muted">' + esc(aktifStatus) + '</span>');
  }

  /* -------------------------------------------------- foto (kamera langsung) */
  function ambilFoto(namaKaryawan) {
    return new Promise(function (resolve) {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.setAttribute('capture', 'environment'); // kamera belakang langsung
      input.style.display = 'none';
      document.body.appendChild(input);

      var selesai = false;
      function beres(hasil) {
        if (selesai) return;
        selesai = true;
        input.remove();
        resolve(hasil);
      }
      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        if (!file) return beres({ ok: false, message: 'Tidak ada foto yang diambil.' });
        var reader = new FileReader();
        reader.onload = function () {
          perkecil(String(reader.result || ''), namaKaryawan).then(beres);
        };
        reader.onerror = function () { beres({ ok: false, message: 'Foto gagal dibaca. Coba ambil ulang.' }); };
        reader.readAsDataURL(file);
      });
      /* Bila pengguna menutup kamera tanpa memilih, jangan menggantung. */
      window.addEventListener('focus', function () {
        setTimeout(function () { if (!selesai && (!input.files || !input.files.length)) beres({ ok: false, message: 'Pengambilan foto dibatalkan.' }); }, 800);
      }, { once: true });
      input.click();
    });
  }

  /** Perkecil foto ke maks 1024 px & JPEG ~0.72 supaya ringan diunggah. */
  function perkecil(dataUrl, namaKaryawan) {
    return new Promise(function (resolve) {
      if (!dataUrl.startsWith('data:image/')) return resolve({ ok: false, message: 'Berkas bukan gambar.' });
      var img = new Image();
      img.onload = function () {
        var maks = 1024;
        var w = img.width;
        var h = img.height;
        var skala = Math.min(1, maks / Math.max(w, h));
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(w * skala);
        canvas.height = Math.round(h * skala);
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        /* Cap waktu + nama di bawah foto sebagai bukti (tidak bisa dipalsukan mudah). */
        var cap = new Date().toLocaleString('id-ID') + (namaKaryawan ? ' · ' + namaKaryawan : '');
        var ukuran = Math.max(11, Math.round(canvas.width / 46));
        ctx.font = 'bold ' + ukuran + 'px sans-serif';
        var lebarTeks = ctx.measureText(cap).width;
        ctx.fillStyle = 'rgba(0,0,0,.55)';
        ctx.fillRect(0, canvas.height - ukuran * 1.9, Math.min(canvas.width, lebarTeks + ukuran * 1.6), ukuran * 1.9);
        ctx.fillStyle = '#fff';
        ctx.fillText(cap, ukuran * 0.8, canvas.height - ukuran * 0.6);
        var hasil = canvas.toDataURL('image/jpeg', 0.72);
        resolve({ ok: true, foto: hasil });
      };
      img.onerror = function () { resolve({ ok: false, message: 'Foto tidak bisa diproses.' }); };
      img.src = dataUrl;
    });
  }

  /* --------------------------------------------------------------- kirim */
  async function kirim(userId, jenis, nama) {
    var kartu = document.querySelector('.absen-kartu[data-user="' + userId + '"]');
    var tombol = kartu ? Array.prototype.slice.call(kartu.querySelectorAll('button')) : [];
    tombol.forEach(function (b) { b.disabled = true; });
    aktifUserId = userId;

    try {
      var lok = await ambilLokasi();
      if (!lok.ok) { status(userId, '<span style="color:var(--danger)">' + esc(lok.message) + '</span>', 'err'); return; }

      statusTunggu('Membuka kamera untuk foto ' + jenis + '…');
      var foto = await ambilFoto(nama);
      if (!foto.ok) { status(userId, '<span style="color:var(--danger)">' + esc(foto.message) + '</span>', 'err'); return; }

      statusTunggu('Mengirim absen ' + jenis + '…');
      var res = await fetch('/admin/absensi/api/absen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF, Accept: 'application/json' },
        body: JSON.stringify({ userId: Number(userId), tanggal: TANGGAL, jenis: jenis, lokasi: lok.lokasi, foto: foto.foto })
      });
      var data = {};
      try { data = await res.json(); } catch (e) { data = {}; }

      if (!res.ok || !data.ok) {
        var sebab = data.message || 'Absen gagal diproses. Coba lagi.';
        status(userId, '<span style="color:var(--danger)"><strong>Ditolak:</strong> ' + esc(sebab) + '</span>', 'err');
        if (window.toast) window.toast('Absen ' + jenis + ' ditolak: ' + sebab);
        return;
      }

      var waTeks = data.wa && data.wa.ok
        ? 'Pesan WhatsApp terkirim ke grup absensi.'
        : (data.wa ? 'WhatsApp: ' + data.wa.message : '');
      status(userId,
        '<span style="color:var(--ok)"><strong>Berhasil:</strong> ' + esc(data.message) + '</span>'
        + (waTeks ? '<br><span class="muted">' + esc(waTeks) + '</span>' : ''), 'ok');
      if (window.toast) window.toast('Absen ' + jenis + ' tercatat.');
      /* Muat ulang sebentar agar status & jam terbaru tampil (data dari server). */
      setTimeout(function () { window.location.reload(); }, 1400);
    } catch (err) {
      status(userId, '<span style="color:var(--danger)">Gagal mengirim: ' + esc(err.message) + '</span>', 'err');
    } finally {
      tombol.forEach(function (b) {
        /* Biarkan server-render berikutnya yang menentukan status tombol. */
        b.disabled = false;
      });
      aktifUserId = null;
      aktifStatus = '';
    }
  }

  document.addEventListener('click', function (e) {
    var masuk = e.target.closest ? e.target.closest('[data-absen-masuk]') : null;
    var pulang = e.target.closest ? e.target.closest('[data-absen-pulang]') : null;
    if (masuk) {
      var u1 = masuk.getAttribute('data-absen-masuk');
      var k1 = document.querySelector('.absen-kartu[data-user="' + u1 + '"]');
      kirim(u1, 'masuk', k1 ? k1.getAttribute('data-nama') : '');
      return;
    }
    if (pulang) {
      var u2 = pulang.getAttribute('data-absen-pulang');
      var k2 = document.querySelector('.absen-kartu[data-user="' + u2 + '"]');
      /* Shift tanpa jam valid → jangan kirim (server pasti menolak); jelaskan. */
      if (k2 && k2.getAttribute('data-shift-valid') === '0') {
        if (window.toast) window.toast('Jam shift belum valid — perbaiki di Master Data → Shift Kerja.');
        return;
      }
      var batas = k2 ? k2.getAttribute('data-batas-pulang') : '';
      if (batas && !window.confirm('Absen PULANG sekarang? Jam kerja shift berakhir pukul ' + batas
        + ' — absen sebelum jam itu akan ditolak sistem.')) return;
      kirim(u2, 'pulang', k2 ? k2.getAttribute('data-nama') : '');
    }
  });
})();

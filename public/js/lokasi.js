/* BillingNet — bagikan lokasi (share lokasi) pada form publik.
   Tombol [data-lokasi-ambil] memakai GPS perangkat (navigator.geolocation) dan
   mengisi input hidden `koordinat` (format "lat,lng") + `latitude`/`longitude`.
   Pengguna juga boleh menempel tautan Google Maps di `link_peta`; tautan diurai
   di sisi klien untuk pratinjau, dan server mengurainya sekali lagi saat simpan.

   Blok penanda: <div class="lapor-lokasi" data-lokasi="daftar"> … </div> */
(function () {
  'use strict';

  function uraiKoordinat(teks) {
    var v = String(teks || '').trim();
    if (!v) return '';
    var m = /^(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(v);
    if (m) return m[1] + ',' + m[2];
    m = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(v)
      || /[?&](?:q|ll|daddr)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(v)
      || /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(v)
      || /\/place\/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(v);
    return m ? m[1] + ',' + m[2] : '';
  }

  function petaUrl(koor) {
    return 'https://www.google.com/maps?q=' + encodeURIComponent(String(koor || '').replace(/\s+/g, ''));
  }

  function isiBlok(blok, koor, pesan, salah) {
    var hidden = blok.querySelector('input[name="koordinat"]');
    var lat = blok.querySelector('input[name="latitude"]');
    var lng = blok.querySelector('input[name="longitude"]');
    var status = blok.querySelector('[data-lokasi-status]');
    var link = blok.querySelector('[data-lokasi-link]');
    if (hidden) hidden.value = koor || '';
    if (lat && koor) lat.value = koor.split(',')[0];
    if (lng && koor) lng.value = koor.split(',')[1];
    if (status) {
      if (salah) {
        status.style.color = 'var(--danger)';
        status.textContent = pesan || 'Gagal mengambil lokasi.';
      } else if (koor) {
        status.style.color = '';
        status.innerHTML = 'Lokasi terpilih: <a class="mono" href="' + petaUrl(koor) +
          '" target="_blank" rel="noopener">' + koor + '</a>' + (pesan ? ' — ' + pesan : '');
      } else {
        status.style.color = '';
        status.textContent = pesan || 'Lokasi belum dibagikan.';
      }
    }
    if (link) {
      if (koor) { link.href = petaUrl(koor); link.hidden = false; }
      else { link.href = '#'; link.hidden = true; }
    }
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-lokasi]'), function (blok) {
    var tombol = blok.querySelector('[data-lokasi-ambil]');
    var inputLink = blok.querySelector('input[name="link_peta"]');
    var hidden = blok.querySelector('input[name="koordinat"]');

    if (tombol) {
      tombol.addEventListener('click', function () {
        if (!navigator.geolocation) {
          isiBlok(blok, '', 'Perangkat/browser ini tidak mendukung pembagian lokasi. Tempel tautan Google Maps secara manual.', true);
          return;
        }
        var teksAwal = tombol.textContent;
        tombol.disabled = true;
        tombol.textContent = 'Mengambil lokasi…';
        isiBlok(blok, hidden ? hidden.value : '', 'Menunggu izin lokasi dari perangkat…');
        navigator.geolocation.getCurrentPosition(function (pos) {
          var koor = pos.coords.latitude.toFixed(6) + ',' + pos.coords.longitude.toFixed(6);
          isiBlok(blok, koor, 'akurasi ±' + Math.round(pos.coords.accuracy || 0) + ' m');
          tombol.disabled = false;
          tombol.textContent = teksAwal;
        }, function (err) {
          var alasan = err && err.code === 1
            ? 'Izin lokasi ditolak. Aktifkan izin lokasi pada browser lalu coba lagi, atau tempel tautan Google Maps.'
            : 'Lokasi tidak dapat diambil (' + ((err && err.message) || 'tidak diketahui') + '). Tempel tautan Google Maps.';
          isiBlok(blok, '', alasan, true);
          tombol.disabled = false;
          tombol.textContent = teksAwal;
        }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
      });
    }

    if (inputLink) {
      inputLink.addEventListener('change', function () {
        var koor = uraiKoordinat(inputLink.value);
        if (koor) isiBlok(blok, koor, 'dari tautan Google Maps');
      });
      inputLink.addEventListener('paste', function () {
        setTimeout(function () {
          var koor = uraiKoordinat(inputLink.value);
          if (koor) isiBlok(blok, koor, 'dari tautan Google Maps');
        }, 30);
      });
    }
  });
})();

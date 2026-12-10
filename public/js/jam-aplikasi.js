/* BillingNet — jam aplikasi berjalan (halaman Jadwal Billing).
 *
 * Menampilkan waktu SEKARANG pada zona aplikasi (`situs.timezone`) dan terus
 * diperbarui tiap detik, supaya admin bisa membandingkannya langsung dengan jam
 * dinding — inilah jam yang dipakai semua penjadwal (jam kirim, tanggal
 * generate, pengingat). Elemen: `[data-jam-app="<zona>"]`.
 */
(function () {
  'use strict';

  var BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  var HARI = { Sun: 'Min', Mon: 'Sen', Tue: 'Sel', Wed: 'Rab', Thu: 'Kam', Fri: 'Jum', Sat: 'Sab' };

  function mulai() {
    var els = Array.prototype.slice.call(document.querySelectorAll('[data-jam-app]'));
    if (!els.length) return;

    function labelZona(tz) {
      if (tz === 'Asia/Jakarta') return 'WIB';
      if (tz === 'Asia/Makassar') return 'WITA';
      if (tz === 'Asia/Jayapura') return 'WIT';
      return tz;
    }

    function teks(tz) {
      var sekarang = new Date();
      var tzAman = tz || 'Asia/Jakarta';
      var fmt;
      try {
        fmt = new Intl.DateTimeFormat('en-CA', {
          timeZone: tzAman, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        });
      } catch (e) {
        return sekarang.toLocaleString('id-ID');
      }
      var o = {};
      fmt.formatToParts(sekarang).forEach(function (p) { o[p.type] = p.value; });
      var hari = HARI[o.weekday] || o.weekday || '';
      var jam = String(Number(o.hour) % 24).padStart(2, '0');
      return hari + ', ' + o.day + ' ' + (BULAN[Number(o.month) - 1] || '') + ' ' + o.year
        + ' ' + jam + ':' + o.minute + ':' + o.second + ' ' + labelZona(tzAman);
    }

    function perbarui() {
      els.forEach(function (el) {
        el.textContent = teks(el.getAttribute('data-jam-app'));
      });
    }
    perbarui();
    setInterval(perbarui, 1000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mulai);
  else mulai();
})();

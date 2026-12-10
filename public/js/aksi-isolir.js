/* BillingNet — kunci "Aksi" isolir = Change Profile (EXPIRED) saat layanan isolir
 *
 * Permintaan pemilik aplikasi: **bila layanan berstatus `isolir`, aksi yang
 * dijalankan ke router MikroTik adalah `Change Profile` (ganti PPP profile
 * `EXPIRED`)** — bukan aksi lain.
 *
 * Skrip menyambungkan select pemicu status dengan select `aksi_isolir`
 * (`[data-aksi-isolir="<selector pemicu>"]`):
 *   - Form Pelanggan Baru → pemicu `#f-status_id` (Status pelanggan);
 *     opsi status yang namanya mengandung “Isolir” dianggap status isolir.
 *   - Form Layanan (baru/edit) → pemicu `#f-status` (status layanan).
 *
 * Saat status = isolir: nilai select aksi dipaksa `change-profile`, opsi aksi
 * lain **dinonaktifkan** (bukan <select>-nya, supaya nilainya tetap terkirim),
 * dan muncul catatan penjelas. Server memaksa aturan yang sama
 * (`lib/isolir.aksiUntuk`), jadi tidak bisa dilanggar dari browser.
 */
(function () {
  'use strict';

  function mulai() {
    var semua = document.querySelectorAll('[data-aksi-isolir]');
    if (!semua.length) return;
    var profil = 'EXPIRED';
    var sumberProfil = document.querySelector('[data-aksi-isolir-profil]');
    if (sumberProfil) {
      var p = String(sumberProfil.getAttribute('data-aksi-isolir-profil') || '').trim();
      if (p) profil = p;
    }
    var labelUtama = 'Change Profile (ganti ppp profile "' + profil + '")';

    function catatan(wrap, tampil) {
      var el = wrap.querySelector('[data-aksi-isolir-note]');
      if (!el) return;
      el.hidden = !tampil;
      if (tampil) {
        el.innerHTML = '<strong>Status layanan Isolir</strong> — aksi ke router otomatis '
          + '<strong>' + labelUtama.replace(/</g, '&lt;') + '</strong>. '
          + 'Pilihan aksi lain tidak dipakai selama status masih isolir.';
      }
    }

    function terapkan(aksi, isolir) {
      Array.prototype.forEach.call(aksi.options, function (op) {
        if (!op.value) return;
        if (op.value === 'change-profile') {
          op.disabled = false;
          op.textContent = labelUtama;
        } else {
          op.disabled = isolir;
        }
      });
      if (isolir) aksi.value = 'change-profile';
      catatan(aksi.closest('[data-aksi-isolir-wrap]') || aksi.parentNode, isolir);
    }

    Array.prototype.forEach.call(semua, function (aksi) {
      var pemicu = document.querySelector(aksi.getAttribute('data-aksi-isolir'));
      if (!pemicu) return;
      var kata = String(aksi.getAttribute('data-aksi-isolir-teks') || 'isolir').toLowerCase();

      function statusIsolir() {
        if (pemicu.tagName === 'SELECT') {
          var op = pemicu.options[pemicu.selectedIndex];
          var teks = op ? String(op.textContent || '').toLowerCase() : '';
          var nilai = String(pemicu.value || '').toLowerCase();
          return nilai === kata || teks.indexOf(kata) >= 0;
        }
        return String(pemicu.value || '').toLowerCase() === kata;
      }

      function perbarui() { terapkan(aksi, statusIsolir()); }
      pemicu.addEventListener('change', perbarui);
      if (window.MutationObserver && pemicu.tagName === 'SELECT') {
        new MutationObserver(perbarui).observe(pemicu, { childList: true, subtree: true, attributes: true });
      }
      perbarui();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mulai);
  else mulai();
})();

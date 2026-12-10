/* BillingNet — Edit Pelanggan: pratinjau “Kode pelanggan (ID)” mengikuti No. Layanan.
 *
 * Permintaan pemilik aplikasi: No. Layanan pada Data Pelanggan harus bisa
 * diubah dan **kode pelanggan ikut tersinkron**. Field `no_layanan_<id>` diisi
 * admin, sedangkan kode pelanggan baru benar-benar disimpan oleh server
 * (`lib/kode-pelanggan.ubahNoLayanan`). Skrip ini hanya:
 *   1. memperbarui pratinjau kotak “Kode pelanggan (ID)” saat nomor layanan
 *      pertama (layanan utama) diketik, dan
 *   2. memberi catatan bila nomor yang diketik sama dengan layanan/pelanggan lain
 *      di daftar yang sama (perkiraan cepat di browser; server tetap memeriksa).
 */
(function () {
  'use strict';

  function mulai() {
    var kotak = document.querySelector('[data-kode-pelanggan]');
    var hint = document.querySelector('[data-kode-pelanggan-hint]');
    if (!kotak) return;

    var utama = document.querySelector('[data-no-layanan="utama"]');
    var semua = Array.prototype.slice.call(document.querySelectorAll('[data-no-layanan]'));
    var asli = String(kotak.value || '');
    var hintAsli = hint ? hint.innerHTML : '';

    function esc(v) {
      return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }

    function perbarui() {
      var baru = utama ? String(utama.value || '').trim() : '';
      kotak.value = baru || asli;

      /* Nomor ganda di dalam form yang sama → beri peringatan. */
      var nilai = semua.map(function (el) { return String(el.value || '').trim().toLowerCase(); })
        .filter(Boolean);
      var ganda = nilai.filter(function (v, i) { return nilai.indexOf(v) !== i; });

      if (hint) {
        if (!baru) {
          hint.innerHTML = '<span style="color:var(--danger)">No. layanan tidak boleh dikosongkan.</span>';
        } else if (ganda.length) {
          hint.innerHTML = '<span style="color:var(--danger)">No. layanan <span class="mono">'
            + esc(ganda[0]) + '</span> dipakai lebih dari satu layanan — gunakan nomor berbeda.</span>';
        } else if (baru !== asli) {
          hint.innerHTML = 'Kode pelanggan akan disimpan sebagai <strong class="mono">' + esc(baru)
            + '</strong> (sebelumnya <span class="mono">' + esc(asli) + '</span>).';
        } else {
          hint.innerHTML = hintAsli;
        }
      }
    }

    semua.forEach(function (el) {
      el.addEventListener('input', perbarui);
      el.addEventListener('change', perbarui);
    });
    perbarui();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mulai);
  else mulai();
})();

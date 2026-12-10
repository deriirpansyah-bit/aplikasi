/* BillingNet — Edit Layanan: “Nama lengkap / usaha” & ID pelanggan tetap sinkron.
 *
 * Permintaan pemilik aplikasi:
 *   • mengubah **No. layanan** di Edit Layanan ikut mengganti **ID pelanggan**
 *     (kode pelanggan = no. layanan) — diproses server (`lib/simpan-layanan.js`);
 *   • isian **“Nama lengkap / usaha”** di Edit Layanan disinkronkan ke Data Pelanggan.
 *
 * Skrip ini menjaga isian nama tetap benar di sisi tampilan:
 *   1. mengganti **Pelanggan** pada form → isian “Nama lengkap / usaha” langsung
 *      memakai nama pelanggan yang baru dipilih (bukan nama pelanggan lama yang
 *      bisa tanpa sengaja menimpa nama pelanggan baru);
 *   2. mengubah **No. layanan** → keterangan di bawah isian menjelaskan bahwa ID
 *      pelanggan akan ikut berganti (tanpa menyembunyikan nilai apa pun).
 */
(function () {
  'use strict';

  function mulai() {
    var pel = document.getElementById('f-pelanggan_id');
    var nama = document.getElementById('f-pelanggan_nama');
    var kode = document.getElementById('f-kode');

    /* ---- 1) nama pelanggan mengikuti pelanggan yang dipilih ---- */
    if (pel && nama) {
      var terakhir = String(pel.value || '');
      function namaDariSelect() {
        var op = pel.options[pel.selectedIndex];
        return op ? String(op.getAttribute('data-pelanggan-nama') || '') : '';
      }
      /* Nilai awal: pastikan sama dengan pelanggan terpilih (bukan sisa render). */
      var awal = namaDariSelect();
      if (awal) nama.value = awal;

      pel.addEventListener('change', function () {
        var id = String(pel.value || '');
        if (id === terakhir) return;
        terakhir = id;
        var baru = namaDariSelect();
        if (baru) nama.value = baru;
        nama.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }

    /* ---- 2) penjelasan saat No. layanan diubah (ID pelanggan ikut berganti) ---- */
    if (kode) {
      var asli = String(kode.value || '').trim();
      var hint = kode.closest('.fld') ? kode.closest('.fld').querySelector('.fld-hint') : null;
      var teksAsli = hint ? hint.innerHTML : '';
      function perbarui() {
        if (!hint) return;
        var kini = String(kode.value || '').trim();
        if (kini && asli && kini.toLowerCase() !== asli.toLowerCase()) {
          hint.innerHTML = teksAsli + '<br><strong>ID pelanggan akan diubah ' +
            '<span class="mono">' + asli.replace(/[<>&]/g, '') + '</span> → ' +
            '<span class="mono">' + kini.replace(/[<>&]/g, '') + '</span></strong> saat disimpan.';
        } else {
          hint.innerHTML = teksAsli;
        }
      }
      kode.addEventListener('input', perbarui);
      kode.addEventListener('change', perbarui);
      perbarui();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mulai);
  else mulai();
})();

/* BillingNet — pencarian otomatis pada field <select> (komponen `ui.cariSelect`).
 *
 * Dipakai antara lain:
 *  - “User Mikrotik yang disinkronkan” (form Pelanggan Baru → Konfigurasi Mikrotik),
 *  - **ODC** dan **ODP** pada form Pelanggan Baru & form Layanan,
 *  - “Daftar User” pada Edit Layanan.
 *
 * Teks keterangan memakai `data-cari-label` (mis. “ODC”); label default “user”
 * sehingga perilaku lama tidak berubah.
 *
 * Dipakai field “User Mikrotik yang disinkronkan” (form Pelanggan Baru →
 * Konfigurasi Mikrotik → Sinkronisasi User). Router bisa punya ratusan PPPoE
 * secret, jadi <select> biasa tidak praktis: di sini admin cukup MENGETIK dan
 * daftar hasilnya langsung menyempit tanpa menekan tombol apa pun.
 *
 * Prinsip:
 *  - <select> aslinya tetap ada (name="sinkron_user") → nilai form & validasi
 *    server tidak berubah, dan form tetap berfungsi kalau JS mati.
 *  - Daftar user diisi `pelanggan-form.js` lewat API router; komponen ini
 *    memantau perubahan <option> dengan MutationObserver, jadi tidak perlu
 *    mengubah pemuat data.
 *  - Semua pencocokan dilakukan di browser (tanpa permintaan tambahan).
 */
(function () {
  'use strict';

  var MAX_TAMPIL = 60; // baris maksimum yang dirender sekaligus

  function normal(s) { return String(s == null ? '' : s).toLowerCase().trim(); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** Pecah label opsi jadi nama & keterangan (profil / nonaktif / sudah dipakai). */
  function urai(label) {
    var teks = String(label == null ? '' : label).trim();
    var bagian = teks.split('·');
    var nama = (bagian.shift() || '').trim();
    var ket = bagian.join('·').trim();
    var tag = [];
    var sisa = ket;
    ['(nonaktif)', '· sudah dipakai', 'sudah dipakai'].forEach(function (t) {
      if (sisa.toLowerCase().indexOf(t.replace('· ', '')) !== -1) tag.push(t.replace('· ', '').trim());
    });
    sisa = sisa.replace(/\(nonaktif\)/gi, '').replace(/sudah dipakai/gi, '').replace(/·/g, '').trim();
    return { nama: nama || teks, ket: sisa, tag: tag };
  }

  function buatCari(wrap) {
    var select = wrap.querySelector('select');
    var input = wrap.querySelector('[data-cari-input]');
    var hasil = wrap.querySelector('[data-cari-hasil]');
    var info = wrap.querySelector('[data-cari-info]');
    var bersih = wrap.querySelector('[data-cari-bersih]');
    if (!select || !input || !hasil) return null;

    /* Kata yang dipakai di semua keterangan (mis. “ODC”, “ODP”, “user”). */
    var label = String(wrap.getAttribute('data-cari-label') || 'user').trim() || 'user';
    var petunjukKosong = String(wrap.getAttribute('data-cari-petunjuk') || '').trim();

    var items = [];        // {value,label,nama,ket,tag,disabled}
    var saring = [];       // hasil filter terakhir
    var sorot = -1;        // indeks baris yang disorot keyboard
    var terbuka = false;

    function bacaOpsi() {
      items = [];
      for (var i = 0; i < select.options.length; i++) {
        var o = select.options[i];
        if (!o.value) continue;
        /* Opsi yang disembunyikan logika lain (mis. ODP di luar area/ODC yang
           dipilih) tidak ikut ditampilkan maupun dicari. */
        if (o.hidden) continue;
        var u = urai(o.textContent);
        var namaAttr = o.getAttribute('data-nama');
        var ketAttr = o.getAttribute('data-ket');
        items.push({
          value: o.value,
          label: o.textContent,
          nama: namaAttr != null ? namaAttr : u.nama,
          ket: ketAttr != null ? ketAttr : u.ket,
          tag: u.tag.concat(o.getAttribute('data-terpakai') ? ['sudah dipakai'] : []),
          disabled: !!o.disabled
        });
      }
    }

    function terpilih() {
      for (var i = 0; i < items.length; i++) if (items[i].value === select.value) return items[i];
      return null;
    }

    function ketInfo(teks, jenis) {
      if (!info) return;
      info.textContent = teks || '';
      info.setAttribute('data-jenis', jenis || '');
    }

    function ringkasPilihan() {
      var p = terpilih();
      var ketik = String(input.value || '').trim();
      if (p) {
        ketInfo('Dipilih: ' + p.nama + (p.ket ? ' · ' + p.ket : '') +
          (p.tag.length ? ' · ' + p.tag.join(', ') : ''), 'ok');
        return;
      }
      if (!items.length) {
        ketInfo(petunjukKosong || ('Belum ada ' + label + ' yang bisa dipilih.'), 'warn');
        return;
      }
      ketInfo(ketik
        ? 'Belum ada ' + label + ' yang dipilih — klik salah satu hasil di atas.'
        : items.length + ' ' + label + ' tersedia' + (petunjukKosong ? '.' : ' — ketik untuk mencari.'),
      ketik ? 'warn' : '');
    }

    function cocok(it, kata) {
      if (!kata.length) return true;
      var teks = normal(it.nama + ' ' + it.ket + ' ' + it.label);
      return kata.every(function (k) { return teks.indexOf(k) !== -1; });
    }

    /**
     * Kata kunci efektif. Bila isi kotak PERSIS nama yang sedang dipilih, itu
     * bukan pencarian — admin baru membuka daftar — jadi daftar ditampilkan utuh
     * (penting untuk field yang sudah terisi, mis. Pelanggan/ODC/ODP pada form
     * edit; dulu daftar langsung tersaring 1 baris sehingga terlihat “kosong”).
     */
    function kataKunci() {
      var teks = String(input.value || '').trim();
      var p = terpilih();
      if (teks && p && normal(teks) === normal(p.nama)) return [];
      return normal(teks).split(/\s+/).filter(Boolean);
    }

    function gambar() {
      var kata = kataKunci();
      saring = items.filter(function (it) { return cocok(it, kata); });
      if (!saring.length) {
        hasil.innerHTML = '<div class="cari-user-kosong">' +
          (items.length ? 'Tidak ada ' + esc(label) + ' yang cocok dengan “' + esc(input.value.trim()) + '”.'
            : esc(petunjukKosong || ('Belum ada ' + label + ' yang bisa dipilih.'))) + '</div>';
      } else {
        var tampil = saring.slice(0, MAX_TAMPIL);
        hasil.innerHTML = tampil.map(function (it, i) {
          var aktif = it.value === select.value;
          return '<button type="button" class="cari-user-baris' + (aktif ? ' aktif' : '') + (it.disabled ? ' terpakai' : '') + '"' +
            ' role="option" aria-selected="' + (aktif ? 'true' : 'false') + '" data-i="' + i + '" data-nilai="' + esc(it.value) + '">' +
            '<span class="cari-user-nama">' + esc(it.nama) + '</span>' +
            '<span class="cari-user-ket">' + esc(it.ket) +
            (it.tag.length ? ' · ' + esc(it.tag.join(' · ')) : '') + '</span>' +
            '<span class="cari-user-pilih">' + (aktif ? 'dipilih' : 'pilih') + '</span>' +
            '</button>';
        }).join('') +
          (saring.length > MAX_TAMPIL
            ? '<div class="cari-user-kosong">+ ' + (saring.length - MAX_TAMPIL) + ' ' + esc(label) + ' lain — lanjutkan mengetik untuk menyempitkan.</div>'
            : '');
      }
      hasil.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      wrap.classList.add('terbuka');
      terbuka = true;
      sorot = saring.length ? 0 : -1;
      tandaiSorot();
      if (bersih) bersih.hidden = !kataAda();
      perbaruiInfo();
    }

    function kataAda() { return !!String(input.value || '').trim(); }

    /**
     * Satu tempat untuk baris keterangan di bawah kolom:
     *  - sedang mencari  → “N dari M user cocok …”
     *  - tidak ada hasil → pesan jelas
     *  - selain itu      → ringkasan user terpilih
     */
    function perbaruiInfo() {
      var kata = String(input.value || '').trim();
      if (terbuka && kata) {
        if (saring.length) {
          ketInfo(saring.length + ' dari ' + items.length + ' ' + label + ' cocok — klik atau tekan Enter untuk memilih.', '');
        } else {
          ketInfo('Tidak ada ' + label + ' yang cocok dengan “' + kata + '”.', 'warn');
        }
        return;
      }
      ringkasPilihan();
    }

    function tandaiSorot() {
      var rows = hasil.querySelectorAll('.cari-user-baris');
      for (var i = 0; i < rows.length; i++) {
        var on = Number(rows[i].getAttribute('data-i')) === sorot;
        rows[i].classList.toggle('sorot', on);
        if (on && rows[i].scrollIntoView) rows[i].scrollIntoView({ block: 'nearest' });
      }
    }

    function tutup() {
      hasil.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      wrap.classList.remove('terbuka');
      terbuka = false;
      sorot = -1;
      if (bersih) bersih.hidden = !kataAda();
      perbaruiInfo();
    }

    /** Pilih satu user: isi <select> (nilai form) lalu beri tahu handler lain. */
    function pilih(it, tutupPanel) {
      if (!it) return;
      select.value = it.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      input.value = it.nama;
      namaTerakhir = it.nama;
      if (tutupPanel !== false) {
        hasil.hidden = true;
        input.setAttribute('aria-expanded', 'false');
        wrap.classList.remove('terbuka');
        terbuka = false;
      }
      if (bersih) bersih.hidden = !kataAda();
      perbaruiInfo();
    }

    /* ------------------------------------------------------------- event */
    input.addEventListener('input', function () {
      gambar();
      /* Nilai persis sama dengan satu user → pilih otomatis. */
      var teks = normal(input.value);
      if (teks) {
        var pas = items.filter(function (it) { return normal(it.nama) === teks; });
        if (pas.length === 1) pilih(pas[0], false);
        else if (!pas.length && select.value && normal(terpilih() && terpilih().nama) !== teks) {
          /* Admin mengetik nama lain → lepaskan pilihan lama agar tidak salah kirim. */
          select.value = '';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (select.value) {
        select.value = '';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        perbaruiInfo();
      }
    });

    input.addEventListener('focus', function () {
      gambar();
      /* Field yang sudah terisi: sorot seluruh teks agar ketikan berikutnya
         menggantikan nama lama, bukan menyambungnya (“…JayaDua”). */
      var p = terpilih();
      if (p && normal(input.value) === normal(p.nama)) {
        try { input.select(); } catch (err) { /* bukan input teks */ }
      }
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { tutup(); input.blur(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!terbuka) { gambar(); return; }
        e.preventDefault();
        var n = Math.min(saring.length, MAX_TAMPIL);
        if (!n) return;
        sorot = e.key === 'ArrowDown' ? (sorot + 1) % n : (sorot - 1 + n) % n;
        tandaiSorot();
        return;
      }
      if (e.key === 'Enter') {
        var ada = saring[sorot] || (saring.length === 1 ? saring[0] : null);
        if (ada) { e.preventDefault(); pilih(ada); }
      }
    });

    hasil.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.cari-user-baris') : null;
      if (!b) return;
      var i = Number(b.getAttribute('data-i'));
      pilih(saring[i], true);
      input.focus();
    });
    hasil.addEventListener('mousemove', function (e) {
      var b = e.target.closest ? e.target.closest('.cari-user-baris') : null;
      if (!b) return;
      sorot = Number(b.getAttribute('data-i'));
      tandaiSorot();
    });

    if (bersih) {
      bersih.addEventListener('click', function () {
        input.value = '';
        select.value = '';
        /* Beri tahu handler lain (mis. isi otomatis Profil tujuan/Sandi) bahwa
           pilihan user sudah dilepas. */
        select.dispatchEvent(new Event('change', { bubbles: true }));
        gambar();
        input.focus();
      });
    }

    document.addEventListener('click', function (e) {
      if (!terbuka) return;
      if (!wrap.contains(e.target)) tutup();
    });

    /* <select> diubah pihak lain (mis. nilai awal/data-current, atau filter
       ODP per ODC/area) → ikuti, termasuk saat pilihan dilepas. */
    var namaTerakhir = input.value ? String(input.value) : '';
    select.addEventListener('change', function () {
      var p = terpilih();
      if (p) {
        if (normal(input.value) !== normal(p.nama)) input.value = p.nama;
        namaTerakhir = p.nama;
      } else if (!select.value && namaTerakhir && normal(input.value) === normal(namaTerakhir)) {
        /* Pilihan dilepas oleh kode lain → kosongkan juga kotak pencarian. */
        input.value = '';
        namaTerakhir = '';
      }
      perbaruiInfo();
    });

    /* Daftar opsi berubah (dimuat ulang / difilter area & ODC) → bangun ulang
       item tanpa menutup panel. */
    function pantauOpsi(mo) {
      for (var i = 0; i < select.options.length; i++) {
        mo.observe(select.options[i], { attributes: true, attributeFilter: ['hidden', 'disabled'] });
      }
    }

    if (window.MutationObserver) {
      var mo = new MutationObserver(function () {
        /* Opsi bisa berubah karena dimuat ulang (router/daftar ODP) atau
           disembunyikan filter area/ODC — keduanya harus terbaca di sini. */
        pantauOpsi(mo);
        bacaOpsi();
        if (terbuka || String(input.value || '').trim()) gambar();
        else perbaruiInfo();
      });
      mo.observe(select, { childList: true, attributes: true, attributeFilter: ['hidden', 'disabled'] });
      pantauOpsi(mo);
    }

    /* Cegah simpan “mode Sinkronisasi User” tanpa memilih user (khusus field
       sinkron_user — komponen ini juga dipakai ODC/ODP yang tidak punya mode). */
    var form = wrap.closest ? wrap.closest('form') : null;
    if (form && select.name === 'sinkron_user') {
      form.addEventListener('submit', function (e) {
        var aksi = form.querySelector('input[name="mt_action"]:checked, input[name="mt_action"]');
        var modeSinkron = aksi && String(aksi.value) === 'sinkron';
        if (!modeSinkron) return;
        if (select.value) return;
        if (!kataAda()) return; // biarkan validasi server memberi pesan aslinya
        e.preventDefault();
        ketInfo('Pilih salah satu user dari hasil pencarian “' + input.value.trim() + '” sebelum menyimpan.', 'err');
        gambar();
        input.focus();
      });
    }

    bacaOpsi();
    if (select.value) {
      var p = terpilih();
      if (p) { input.value = p.nama; namaTerakhir = p.nama; }
    }
    perbaruiInfo();
    return { muatUlang: function () { bacaOpsi(); perbaruiInfo(); }, pilih: pilih, items: function () { return items.slice(); } };
  }

  function mulai() {
    var semua = document.querySelectorAll('[data-cari-user]');
    for (var i = 0; i < semua.length; i++) {
      if (semua[i].getAttribute('data-cari-siap') === '1') continue;
      var c = buatCari(semua[i]);
      if (c) semua[i].setAttribute('data-cari-siap', '1');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mulai);
  else mulai();

  window.CariUser = { muatUlang: function () { mulai(); }, };
})();

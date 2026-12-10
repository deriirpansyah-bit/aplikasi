/* BillingNet — modal “Kirim WhatsApp” generik untuk semua dashboard.
 *
 * Pemicu: tombol dengan atribut
 *   data-wa-kirim data-entitas="pelanggan|layanan|berhenti|isolir"
 *   data-id="<id>" data-nama="…" data-nomor="…" data-kembali="/admin/…"
 *
 * Pratinjau diambil dari server (`/admin/api/kirim-wa/preview`) sehingga isi
 * yang terlihat persis pesan yang akan dikirim (variabel sudah diganti data
 * nyata). Bila server menolak, alasannya ditampilkan apa adanya.
 */
(function () {
  'use strict';

  var modal = document.getElementById('modal-kirim-wa');
  if (!modal) return;
  var form = document.getElementById('form-kirim-wa');
  var pilihTpl = document.getElementById('f-wa-tpl');
  var pilihTujuan = document.getElementById('f-wa-tujuan');
  var cbPelanggan = document.getElementById('f-wa-ke-pelanggan');
  var labelNomor = document.getElementById('wa-kirim-nomor');
  var inputNomor = document.getElementById('f-wa-nomor');
  var preview = document.getElementById('wa-kirim-preview');
  var info = document.getElementById('wa-kirim-info');
  var entitas = document.getElementById('f-wa-entitas');
  var idEl = document.getElementById('f-wa-id');
  var kembali = document.getElementById('f-wa-kembali');

  var base = (function () {
    var l = document.querySelector('link[rel="stylesheet"][href*="/assets/css/"]');
    return l ? l.getAttribute('href').replace(/\/assets\/css\/.*$/, '') : '';
  })();
  var permintaan = 0;

  function buka(d) {
    if (!d) return;
    if (d.showModal) { try { d.showModal(); return; } catch (e) { /* fallback */ } }
    d.setAttribute('open', '');
  }
  function tutup(d) {
    if (!d) return;
    if (d.close) { try { d.close(); return; } catch (e) { /* fallback */ } }
    d.removeAttribute('open');
  }

  /** Ambil pratinjau dari server; abaikan respons yang datang terlambat. */
  function muatPratinjau() {
    if (!preview) return;
    var ke = ++permintaan;
    var tpl = pilihTpl ? pilihTpl.value : '';
    if (!tpl) { preview.textContent = 'Belum ada template aktif.'; return; }
    preview.textContent = 'Memuat pratinjau…';
    var url = base + '/admin/api/kirim-wa/preview?entitas=' + encodeURIComponent(entitas.value)
      + '&id=' + encodeURIComponent(idEl.value) + '&template=' + encodeURIComponent(tpl);
    fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (hasil) {
        if (ke !== permintaan) return;            // sudah ada permintaan lebih baru
        var j = hasil.j || {};
        if (hasil.ok && j.ok) {
          preview.textContent = j.isi;
        } else {
          preview.textContent = (j && j.message) || 'Gagal memuat pratinjau.';
        }
      })
      .catch(function () {
        if (ke !== permintaan) return;
        preview.textContent = 'Gagal memuat pratinjau (periksa koneksi).';
      });
  }

  function isi(btn) {
    var nomor = btn.getAttribute('data-nomor') || '';
    var nama = btn.getAttribute('data-nama') || '';
    entitas.value = btn.getAttribute('data-entitas') || '';
    idEl.value = btn.getAttribute('data-id') || '';
    kembali.value = btn.getAttribute('data-kembali') || (window.location.pathname + window.location.search);
    if (info) {
      info.textContent = (btn.getAttribute('data-label') || nama || '-') + (nomor ? ' · ' + nomor : '') +
        ' — pilih template lalu kirim.';
    }
    if (cbPelanggan) {
      cbPelanggan.checked = !!nomor;
      cbPelanggan.disabled = !nomor;
    }
    if (labelNomor) {
      labelNomor.textContent = nomor ? 'Kirim ke nomor pelanggan (' + nomor + ')' : 'Nomor pelanggan belum diisi';
    }
    if (inputNomor) inputNomor.value = '';
    buka(modal);
    muatPratinjau();
  }

  document.addEventListener('click', function (e) {
    var tombol = e.target.closest ? e.target.closest('[data-wa-kirim]') : null;
    if (tombol) {
      e.preventDefault();
      isi(tombol);
      return;
    }
    if (e.target.closest && e.target.closest('[data-close-modal]')) {
      var d = e.target.closest('dialog');
      if (d) tutup(d);
    }
  });

  if (pilihTpl) pilihTpl.addEventListener('change', muatPratinjau);

  /* Template & tujuan bisa berubah (mis. setelah edit template di tab lain) —
     muat ulang daftar setiap modal dibuka agar pilihan selalu terbaru. */
  document.addEventListener('click', function (e) {
    var tombol = e.target.closest ? e.target.closest('[data-wa-kirim]') : null;
    if (!tombol) return;
    fetch(base + '/admin/api/kirim-wa/opsi?entitas=' + encodeURIComponent(tombol.getAttribute('data-entitas'))
      + '&id=' + encodeURIComponent(tombol.getAttribute('data-id')),
    { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) return;
        if (pilihTpl && Array.isArray(j.templates) && j.templates.length) {
          var terpilih = pilihTpl.value;
          pilihTpl.innerHTML = j.templates.map(function (t) {
            return '<option value="' + t.kode + '">' + t.nama + ' (' + t.kode + ')</option>';
          }).join('');
          if (j.templates.some(function (t) { return t.kode === terpilih; })) pilihTpl.value = terpilih;
        }
        if (pilihTujuan && Array.isArray(j.tujuan) && j.tujuan.length) {
          var tujuanTerpilih = pilihTujuan.value;
          pilihTujuan.innerHTML = j.tujuan.map(function (t) {
            return '<option value="' + t.kode + '"' + (t.kode === 'gangguan' ? ' selected' : '') + '>' + t.nama + '</option>';
          }).join('') + '<option value="tidak">— tidak kirim ke grup —</option>';
          if (j.tujuan.some(function (t) { return t.kode === tujuanTerpilih; })) pilihTujuan.value = tujuanTerpilih;
        }
        muatPratinjau();
      })
      .catch(function () { /* pakai daftar yang sudah dirender server */ });
  });
})();

/* BillingNet — ODC & ODP: pilihan "Port ODC induk" disinkronkan dengan data ODC.
 *
 * Memilih ODC induk → memuat port ODC (dari /admin/api/odc-ports) dan hanya
 * menampilkan port yang BELUM dipakai ODP lain. Port yang sudah terpakai muncul
 * sebagai opsi nonaktif dengan keterangan ODP pemakainya, sehingga tidak bisa
 * dipilih ulang (permintaan #7).
 */
(function () {
  'use strict';

  var selPort = document.getElementById('f-odc_port');
  if (!selPort) return;
  /* Halaman daftar memakai form `#form-odp`; halaman **Detail ODP** memakai form
     tanpa id, jadi ODC induk dicari di form yang sama dengan select port. */
  var selOdc = document.querySelector('#form-odp [name="odc_id"]')
    || (selPort.closest('form') ? selPort.closest('form').querySelector('[name="odc_id"]') : null);
  if (!selOdc) return;
  var hint = document.getElementById('hint-odc-port');
  var url = selPort.getAttribute('data-port-odc') || '';

  function pesan(teks, jenis) {
    if (!hint) return;
    hint.textContent = teks || '';
    hint.style.color = jenis === 'err' ? 'var(--danger)' : '';
  }

  function isi(portSekarang) {
    var odcId = selOdc.value;
    if (!odcId) {
      selPort.innerHTML = '<option value="">— belum ditentukan —</option>';
      pesan('Pilih ODC induk dulu untuk melihat semua port ODC induk.');
      return;
    }
    selPort.innerHTML = '<option value="">memuat…</option>';
    /* `odp_id` penting saat mengedit ODP: port milik ODP itu sendiri harus tetap
       bisa dipilih (tidak berstatus “dipakai ODP lain”), kalau tidak portnya
       hilang saat form disimpan. */
    var odpId = selPort.getAttribute('data-odp-id') || '';
    var q = '?odc_id=' + encodeURIComponent(odcId) + (odpId ? '&odp_id=' + encodeURIComponent(odpId) : '');
    fetch(url + q, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) {
          selPort.innerHTML = '<option value="">— belum ditentukan —</option>';
          pesan((j && j.message) || 'Gagal memuat port ODC.', 'err');
          return;
        }
        var html = '<option value="">— belum ditentukan —</option>';
        (j.ports || []).forEach(function (p) {
          var label = 'Port ' + p.port + (p.terpakai ? ' · dipakai ' + p.kode : ' · kosong') + (p.di_luar_kapasitas ? ' (di luar kapasitas)' : '');
          var pilih = portSekarang && String(portSekarang) === String(p.port);
          html += '<option value="' + p.port + '"' + (pilih ? ' selected' : '')
            + (p.terpakai && !p.milik_sendiri ? ' disabled' : '') + '>' + label + '</option>';
        });
        selPort.innerHTML = html;
        pesan(j.odc.kode + ': ' + j.terpakai + ' dari ' + j.odc.port_total + ' port terpakai · '
          + j.tersedia + ' port masih kosong. Semua port ditampilkan; port milik ODP lain tidak bisa dipilih.');
      })
      .catch(function (e) {
        selPort.innerHTML = '<option value="">— belum ditentukan —</option>';
        pesan('Gagal memuat port ODC: ' + e.message, 'err');
      });
  }

  selOdc.addEventListener('change', function () { isi(''); });
  isi(selPort.getAttribute('data-current') || '');
})();

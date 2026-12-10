/* BillingNet — form ODC: pilihan Port Fider mengikuti fider & jumlah port-nya.
 *
 * Elemen yang dipakai (form Tambah/Ubah ODC di /admin/odp dan halaman edit ODC):
 *   select#f-odc-fider  → data-fider-ports (URL API) & data-odc-id
 *   select#f-odc-port   → daftar port 1..jumlah_port (+ port terpakai disabled)
 *   #hint-odc-port-fider → keterangan jumlah port fider
 */
(function () {
  'use strict';
  var fider = document.getElementById('f-odc-fider');
  var port = document.getElementById('f-odc-port');
  if (!fider || !port) return;

  var hint = document.getElementById('hint-odc-port-fider');
  var url = fider.getAttribute('data-fider-ports');
  var odcId = fider.getAttribute('data-odc-id') || '';
  var terpilih = port.getAttribute('data-current') || port.value || '';

  function setHint(teks) { if (hint) hint.textContent = teks; }

  function muatPort() {
    var id = fider.value;
    if (!id) {
      port.innerHTML = '<option value="">— belum ditentukan —</option>';
      setHint('Pilih fider dulu untuk melihat port yang tersedia.');
      return;
    }
    port.innerHTML = '<option value="">Memuat port…</option>';
    fetch(url + '?fider_id=' + encodeURIComponent(id) + '&odc_id=' + encodeURIComponent(odcId), {
      headers: { Accept: 'application/json' }, credentials: 'same-origin'
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res || !res.ok) {
          port.innerHTML = '<option value="">' + ((res && res.message) || 'Gagal memuat port') + '</option>';
          setHint((res && res.message) || 'Gagal memuat port fider.');
          return;
        }
        var opsi = ['<option value="">— belum ditentukan —</option>'];
        (res.ports || []).forEach(function (p) {
          var pilih = String(terpilih) === String(p.port) ? ' selected' : '';
          var mati = p.terpakai && String(terpilih) !== String(p.port) ? ' disabled' : '';
          opsi.push('<option value="' + p.port + '"' + pilih + mati + '>Port ' + p.port
            + (p.terpakai ? ' (dipakai ' + p.odc + ')' : '') + '</option>');
        });
        port.innerHTML = opsi.join('');
        setHint('Fider ' + res.fider.nama + ' punya ' + res.fider.jumlah_port + ' port.');
      })
      .catch(function (err) {
        port.innerHTML = '<option value="">Gagal memuat port</option>';
        setHint('Gagal memuat port fider: ' + err.message);
      });
  }

  fider.addEventListener('change', function () { terpilih = ''; muatPort(); });
  // Muat saat halaman dibuka bila fider sudah terpilih (halaman edit).
  if (fider.value) muatPort();

  /* Cakupan area → fider: sembunyikan fider yang areanya berbeda (kalau elemen area ada). */
  var area = document.getElementById('f-odc-area');
  if (area) {
    var saring = function () {
      var a = String(area.value || '');
      Array.prototype.slice.call(fider.options).forEach(function (opt) {
        if (!opt.value) return;
        var oa = opt.getAttribute('data-area') || '';
        var cocok = !a || !oa || oa === a;
        opt.hidden = !cocok;
        opt.disabled = !cocok;
      });
    };
    area.addEventListener('change', saring);
    saring();
  }
})();

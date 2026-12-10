/* Halaman Chat AI WhatsApp: Enter untuk kirim balasan + gulir ke pesan terakhir. */
(function () {
  'use strict';

  var body = document.getElementById('chat-body');
  if (body) body.scrollTop = body.scrollHeight;

  document.querySelectorAll('.chat-form textarea').forEach(function (ta) {
    ta.addEventListener('keydown', function (e) {
      /* Enter = kirim, Shift+Enter = baris baru (kebiasaan aplikasi chat). */
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (ta.form) ta.form.submit();
      }
    });
    ta.focus();
  });
})();

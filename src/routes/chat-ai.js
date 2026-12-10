'use strict';

/**
 * **Chat AI WhatsApp** — halaman admin.
 *
 *   • `/admin/chat`            → Inbox percakapan (balas manual, ambil alih AI)
 *   • `/admin/chat/faq`        → Basis pengetahuan FAQ (tambah/edit/hapus)
 *   • `/admin/chat/analitik`   → Analisis & optimalisasi percakapan
 *   • `/admin/chat/pengaturan` → Pengaturan mesin + simulator uji balasan
 *
 * Mesinnya ada di `lib/chat-ai.js` (otak lokal, tanpa API key). Halaman ini
 * hanya menampilkan data nyata — tidak ada angka contoh.
 */

const express = require('express');
const { db, nowISO, getSetting, setSetting } = require('../db');
const auth = require('../auth');
const ui = require('../ui');
const chatAi = require('../lib/chat-ai');
const waktu = require('../lib/waktu');

const r = express.Router();

/* --------------------------------------------------------------- komponen */

function inisial(nama, nomor) {
  const n = String(nama || '').trim();
  if (n) return n.split(/\s+/).slice(0, 2).map(x => x[0]).join('').toUpperCase();
  return String(nomor || '?').slice(-2);
}

function potong(teks, n = 60) {
  const s = String(teks || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function badgeStatus(status) {
  const map = { ai: ['AI aktif', 'green'], manusia: ['Petugas', 'amber'], selesai: ['Selesai', 'slate'] };
  const [label, warna] = map[String(status || 'ai')] || ['AI', 'slate'];
  return ui.badge(label, warna, true);
}

function jamPesan(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: waktu.zona() });
  } catch (e) { return ''; }
}

function tanggalPesan(iso) {
  return ui.tgl(iso);
}

/* ------------------------------------------------------------------ inbox */

r.get('/chat', auth.guard('pengaturan'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = ['ai', 'manusia', 'selesai'].includes(String(req.query.status)) ? String(req.query.status) : '';
  const daftar = chatAi.daftarChat({ q, status, limit: 80 });
  const aktifId = Number(req.query.c) || (daftar[0] ? daftar[0].id : 0);
  const aktif = aktifId ? chatAi.ambilChat(aktifId) : null;
  const pesan = aktif ? chatAi.pesanChat(aktif.id) : [];
  const ringkas = chatAi.ringkas();
  if (aktif) {
    db.prepare('UPDATE wa_chat SET belum_dibaca = 0 WHERE id = ?').run(aktif.id);
  }
  const pelanggan = aktif && aktif.pelanggan_id
    ? db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(aktif.pelanggan_id) : null;
  const layanan = aktif && aktif.layanan_id
    ? db.prepare('SELECT l.*, pk.nama AS paket_nama FROM layanan l LEFT JOIN paket pk ON pk.id = l.paket_id WHERE l.id = ?').get(aktif.layanan_id)
    : (pelanggan ? chatAi.layananSemua(pelanggan.id)[0] : null);
  const tagihan = layanan ? chatAi.tagihanTerbuka(layanan.id) : [];
  const totalTunggakan = tagihan.reduce((s, t) => s + chatAi.sisaTagihan(t), 0);

  const daftarHtml = daftar.length ? daftar.map(c => `<a class="chat-item${c.id === aktifId ? ' aktif' : ''}"
      href="${res.locals.base}/admin/chat?c=${c.id}${q ? `&q=${encodeURIComponent(q)}` : ''}${status ? `&status=${status}` : ''}">
      <span class="chat-ava">${ui.esc(inisial(c.pelanggan_nama || c.nama, c.nomor))}</span>
      <span class="chat-meta">
        <strong>${ui.esc(c.pelanggan_nama || c.nama || c.nomor)}</strong>
        <span class="sub mono">${ui.esc(c.nomor)}</span>
        <span class="chat-cuplik">${ui.esc(potong(c.pesan_terakhir, 46))}</span>
      </span>
      <span class="chat-kanan">
        <span class="sub">${ui.esc(jamPesan(c.terakhir_at || c.created_at))}</span>
        ${Number(c.belum_dibaca) ? `<span class="chat-unread">${Number(c.belum_dibaca) > 99 ? '99+' : Number(c.belum_dibaca)}</span>` : ''}
        ${c.status === 'manusia' ? '<span class="chat-tag">petugas</span>' : ''}
      </span>
    </a>`).join('') : `<p class="muted small" style="padding:16px">Belum ada percakapan.</p>`;

  const pesanHtml = !aktif
    ? `<div class="chat-kosong">${ui.icon('chat', 26)}<p>Pilih percakapan di kiri untuk melihat isi chat.</p>
        <p class="small muted">Chat masuk otomatis muncul di sini bila webhook akun WhatsApp sudah diarahkan ke aplikasi.</p></div>`
    : (pesan.length ? pesan.map(p => {
      const keluar = p.arah === 'keluar';
      const oleh = p.oleh === 'admin' ? 'Petugas' : (p.oleh === 'ai' ? 'AI' : '');
      const label = keluar
        ? `<span class="bubble-meta">${oleh ? `${ui.esc(oleh)} · ` : ''}${ui.esc(jamPesan(p.created_at))}${p.status === 'gagal' ? ' · <span style="color:#dc2626">gagal</span>' : ''}${p.intent && p.intent !== 'admin' ? ` · ${ui.esc(p.intent)}` : ''}</span>`
        : `<span class="bubble-meta">${ui.esc(jamPesan(p.created_at))}${p.intent ? ` · ${ui.esc(chatAi.labelNiat(p.intent))}` : ''}${Number(p.terjawab) ? '' : ' · <span style="color:#b45309">belum terjawab</span>'}</span>`;
      return `<div class="bubble-row ${keluar ? 'keluar' : 'masuk'}">
        <div class="bubble ${keluar ? 'b-keluar' : 'b-masuk'}">${ui.esc(p.isi).replace(/\n/g, '<br>')}
          ${p.status === 'gagal' && p.pesan_error ? `<span class="bubble-err">${ui.esc(p.pesan_error)}</span>` : ''}
          ${label}
        </div></div>`;
    }).join('') : '<p class="muted small" style="padding:16px">Belum ada pesan.</p>');

  const infoPelanggan = aktif ? `<div class="chat-info">
      <h3>${ui.esc(pelanggan ? pelanggan.nama : (aktif.nama || 'Nomor belum terdaftar'))}</h3>
      <p class="sub mono">${ui.esc(aktif.nomor)}</p>
      ${pelanggan ? `<p class="sub">Kode: <span class="mono">${ui.esc(pelanggan.kode)}</span>${
  layanan ? ` · ${ui.esc(layanan.kode)}` : ''}</p>` : '<p class="sub">Nomor ini belum cocok dengan data pelanggan.</p>'}
      ${layanan ? `<p class="sub">Paket: ${ui.esc(layanan.paket_nama || '-')}</p>
        <p class="sub">Status: ${ui.esc(layanan.status || '-')}</p>` : ''}
      ${tagihan.length ? `<p class="sub" style="color:#b45309">Tunggakan: ${ui.esc(chatAi.rupiah(totalTunggakan))} (${tagihan.length} tagihan)</p>` : ''}
      ${pelanggan ? `<a class="btn btn-ghost btn-xs" href="${res.locals.base}/admin/pelanggan/${pelanggan.id}">${ui.icon('users', 13)} Data pelanggan</a>` : ''}
      ${layanan ? `<a class="btn btn-ghost btn-xs" href="${res.locals.base}/admin/tagihan?layanan=${layanan.id}">${ui.icon('receipt', 13)} Tagihan</a>` : ''}
    </div>` : '';

  const body = `
  ${ui.toolbar(`<form method="get" action="${res.locals.base}/admin/chat" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari nama / nomor / isi pesan…">
      <select class="input" name="status" data-autosubmit>
        <option value="">Semua status</option>
        <option value="ai"${status === 'ai' ? ' selected' : ''}>AI aktif</option>
        <option value="manusia"${status === 'manusia' ? ' selected' : ''}>Ditangani petugas</option>
        <option value="selesai"${status === 'selesai' ? ' selected' : ''}>Selesai</option>
      </select>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/integrasi/whatsapp">${ui.icon('settings', 14)} Akun WhatsApp</a>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/chat/pengaturan">${ui.icon('cog', 14)} Pengaturan &amp; Uji</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:16px">
    ${ui.statCard('Percakapan', ui.num(ringkas.chat), { icon: 'chat', color: '#6366f1', foot: `${ringkas.belumDibaca} belum dibaca` })}
    ${ui.statCard('Pesan masuk hari ini', ui.num(ringkas.hariIni), { icon: 'download', color: '#0ea5e9', foot: `zona ${waktu.labelZona()}` })}
    ${ui.statCard('Menunggu petugas', ui.num(ringkas.menungguPetugas), { icon: 'user', color: '#f59e0b', foot: 'AI nonaktif di chat itu' })}
    ${ui.statCard('Status mesin', ringkas.aktif ? 'AKTIF' : 'NONAKTIF', { icon: 'zap', color: ringkas.aktif ? '#22c55e' : '#ef4444', foot: `${ringkas.faq} FAQ aktif` })}
  </div>

  <div class="chat-wrap">
    <section class="card chat-list"><header class="card-head"><div><h2>${ui.icon('chat', 16)} Percakapan</h2>
      <p>${daftar.length} percakapan</p></div></header>
      <div class="chat-list-body">${daftarHtml}</div></section>

    <section class="card chat-main"><header class="card-head">
      <div><h2>${aktif ? ui.esc(pelanggan ? pelanggan.nama : (aktif.nama || aktif.nomor)) : 'Chat'}</h2>
        <p>${aktif ? `${ui.esc(aktif.nomor)} · ${badgeStatus(aktif.status)}` : 'Belum ada percakapan dipilih'}</p></div>
      ${aktif ? `<form method="post" action="${res.locals.base}/admin/chat/${aktif.id}/status" class="row" style="gap:6px">
        <input type="hidden" name="_csrf" value="${res.locals.csrf}">
        <button class="btn btn-ghost btn-xs" name="aksi" value="${aktif.status === 'manusia' ? 'ai' : 'manusia'}">
          ${ui.icon(aktif.status === 'manusia' ? 'zap' : 'user', 13)} ${aktif.status === 'manusia' ? 'Aktifkan AI' : 'Ambil alih'}
        </button>
        <button class="btn btn-ghost btn-xs" name="aksi" value="selesai">${ui.icon('check', 13)} Selesai</button>
      </form>` : ''}</header>
      <div class="chat-body" id="chat-body">${pesanHtml}</div>
      ${aktif ? `<div class="chat-foot">
        ${infoPelanggan}
        <form method="post" action="${res.locals.base}/admin/chat/${aktif.id}/kirim" class="chat-form">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <textarea class="input" name="teks" rows="2" placeholder="Tulis balasan… (Enter untuk kirim)" required></textarea>
          <button class="btn btn-primary" type="submit">${ui.icon('send', 15)} Kirim</button>
        </form>
        <p class="small muted" style="margin:6px 0 0">Mengirim balasan manual otomatis mengalihkan percakapan ke <strong>Petugas</strong>
          (AI berhenti membalas) sampai Anda klik <em>Aktifkan AI</em>.</p>
      </div>` : ''}
    </section>
  </div>`;

  res.send(ui.layoutAdmin(res, {
    title: 'Chat AI WhatsApp',
    subtitle: 'Balasan otomatis dari data billing — inbox percakapan',
    body,
    script: `<script src="${res.locals.base}/assets/js/chat-ai.js?v=${res.locals.assetVersion}"></script>`
  }));
});

/* ------------------------------------------------------- aksi percakapan */

r.post('/chat/:id(\\d+)/kirim', auth.guard('pengaturan'), async (req, res) => {
  const chat = chatAi.ambilChat(req.params.id);
  if (!chat) return auth.go(res, '/admin/chat', '', 'Percakapan tidak ditemukan.');
  const out = await chatAi.kirimAdmin(chat.id, req.body.teks, { oleh: req.user.nama });
  auth.audit(req, 'kirim chat WA', 'wa_chat', chat.id, `${chat.nomor}: ${String(req.body.teks || '').slice(0, 120)}`);
  auth.go(res, `/admin/chat?c=${chat.id}`, out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/chat/:id(\\d+)/status', auth.guard('pengaturan'), (req, res) => {
  const chat = chatAi.ambilChat(req.params.id);
  if (!chat) return auth.go(res, '/admin/chat', '', 'Percakapan tidak ditemukan.');
  const aksi = String(req.body.aksi || '');
  if (aksi === 'manusia') {
    db.prepare("UPDATE wa_chat SET status = 'manusia', diambil_oleh = ?, diambil_at = ? WHERE id = ?")
      .run(req.user.nama, nowISO(), chat.id);
    auth.audit(req, 'ambil alih chat WA', 'wa_chat', chat.id, chat.nomor);
    return auth.go(res, `/admin/chat?c=${chat.id}`, 'Percakapan diambil alih petugas — AI berhenti membalas.');
  }
  if (aksi === 'ai') {
    db.prepare("UPDATE wa_chat SET status = 'ai', ai_aktif = 1, diambil_oleh = '' WHERE id = ?").run(chat.id);
    auth.audit(req, 'aktifkan AI chat WA', 'wa_chat', chat.id, chat.nomor);
    return auth.go(res, `/admin/chat?c=${chat.id}`, 'AI diaktifkan kembali untuk percakapan ini.');
  }
  if (aksi === 'selesai') {
    db.prepare("UPDATE wa_chat SET status = 'selesai', menunggu = '' WHERE id = ?").run(chat.id);
    auth.audit(req, 'selesai chat WA', 'wa_chat', chat.id, chat.nomor);
    return auth.go(res, `/admin/chat?c=${chat.id}`, 'Percakapan ditandai selesai.');
  }
  auth.go(res, `/admin/chat?c=${chat.id}`, '', 'Aksi tidak dikenal.');
});

/* ------------------------------------------------------------------- FAQ */

r.get('/chat/faq', auth.guard('pengaturan'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const daftar = chatAi.daftarFaq({ q });
  const edit = req.query.edit ? daftar.find(f => String(f.id) === String(req.query.edit)) : null;
  /* “Jadikan FAQ” dari halaman analitik: prefill pertanyaan dari pesan pelanggan. */
  const dariPesan = Number(req.query.dari) ? db.prepare('SELECT * FROM wa_chat_pesan WHERE id = ?').get(Number(req.query.dari)) : null;

  const body = `
  ${ui.toolbar(`<form method="get" action="${res.locals.base}/admin/chat/faq" class="row" style="gap:8px;flex-wrap:wrap">
      <input class="input search-inp" name="q" value="${ui.esc(q)}" placeholder="Cari pertanyaan / jawaban…">
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/chat">${ui.icon('chat', 14)} Inbox</a>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/chat/analitik">${ui.icon('chart', 14)} Analitik</a>
    </form>`)}
  <div class="grid-2" style="align-items:start">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('book', 16)} Basis Pengetahuan FAQ</h2>
      <p>${daftar.length} FAQ · dipakai mesin saat tagihan/intent tidak cocok</p></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Pertanyaan' }, { label: 'Kata kunci' }, { label: 'Dipakai', cls: 'num' },
    { label: 'Status' }, { label: '', cls: 'act-cell' }], daftar.map(f => ({
    cells: [
      { html: `<strong>${ui.esc(f.pertanyaan)}</strong><span class="sub">${ui.esc(potong(f.jawaban, 90))}</span>` },
      { html: `<span class="small muted">${ui.esc(f.kata_kunci || '-')}</span>` },
      { html: ui.num(f.dipakai), cls: 'num' },
      { html: Number(f.aktif) ? ui.badge('Aktif', 'green') : ui.badge('Nonaktif', 'slate') },
      { html: `<div class="acts">
          <a class="act" href="${res.locals.base}/admin/chat/faq?edit=${f.id}" title="Edit">${ui.icon('edit', 15)}</a>
          <form method="post" action="${res.locals.base}/admin/chat/faq/${f.id}/hapus" class="inline">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <button class="act danger" data-confirm="Hapus FAQ ini?">${ui.icon('trash', 15)}</button>
          </form></div>` }
    ]
  })), { empty: 'Belum ada FAQ. Tambahkan pertanyaan yang sering ditanyakan pelanggan.' })}
      </div></section>

    <section class="card"><header class="card-head"><div><h2>${edit ? 'Edit FAQ' : 'Tambah FAQ'}</h2>
      <p>${edit ? ui.esc(edit.pertanyaan) : (dariPesan ? 'Dari pertanyaan pelanggan' : 'Pengetahuan baru untuk mesin')}</p></div>
      ${edit ? `<a class="btn btn-xs btn-ghost" href="${res.locals.base}/admin/chat/faq">Batal</a>` : ''}</header>
      <div class="card-body">
        <form method="post" action="${res.locals.base}/admin/chat/faq">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          ${edit ? `<input type="hidden" name="id" value="${edit.id}">` : ''}
          <div class="stack">
            ${ui.fld('Pertanyaan pelanggan', ui.input('pertanyaan', edit ? edit.pertanyaan : (dariPesan ? dariPesan.isi : ''),
    { required: true, placeholder: 'cth. Bagaimana cara bayar tagihan?' }),
    'Tulis seperti pelanggan bertanya — mesin mencocokkan kata kuncinya.')}
            ${ui.fld('Kata kunci tambahan', ui.input('kata_kunci', edit ? edit.kata_kunci : '', { placeholder: 'bayar, transfer, qris' }),
    'Pisahkan dengan koma. Membantu mencocokkan variasi pertanyaan.')}
            ${ui.fldRaw('Jawaban', `<textarea class="input" name="jawaban" rows="7" required
              placeholder="Jawaban yang dikirim ke pelanggan…">${ui.esc(edit ? edit.jawaban : '')}</textarea>`,
    'Boleh memakai <span class="mono">{nama}</span>, <span class="mono">{perusahaan}</span>, <span class="mono">{jam}</span>.')}
            <div class="grid-2" style="gap:10px">
              ${ui.fld('Kategori', ui.input('kategori', edit ? edit.kategori : 'umum', { maxlength: 40 }))}
              ${ui.fld('Urutan', ui.input('urutan', edit ? edit.urutan : 900, { type: 'number', min: 0, max: 9999 }))}
            </div>
            <label class="chk"><input type="checkbox" name="aktif" value="1"${!edit || Number(edit.aktif) ? ' checked' : ''}><span>Aktif</span></label>
          </div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} ${edit ? 'Simpan perubahan' : 'Tambah FAQ'}</button></div>
        </form>
        <p class="small muted" style="margin:10px 0 0">FAQ berstatus <strong>nonaktif</strong> tidak dipakai mesin.
          FAQ <em>bawaan</em> boleh diubah/dihapus — semuanya milik Anda.</p>
      </div></section>
  </div>`;

  res.send(ui.layoutAdmin(res, { title: 'FAQ Chat AI', subtitle: 'Pengelolaan FAQ otomatis', body }));
});

r.post('/chat/faq', auth.guard('pengaturan'), (req, res) => {
  const out = chatAi.simpanFaq(req.body);
  auth.audit(req, out.ok ? 'simpan FAQ chat' : 'gagal simpan FAQ chat', 'wa_faq', out.id || null,
    String(req.body.pertanyaan || '').slice(0, 120));
  auth.go(res, '/admin/chat/faq', out.ok ? out.message : '', out.ok ? '' : out.message);
});

r.post('/chat/faq/:id(\\d+)/hapus', auth.guard('pengaturan'), (req, res) => {
  const out = chatAi.hapusFaq(req.params.id);
  auth.audit(req, 'hapus FAQ chat', 'wa_faq', Number(req.params.id), out.message);
  auth.go(res, '/admin/chat/faq', out.ok ? out.message : '', out.ok ? '' : out.message);
});

/* -------------------------------------------------------------- analitik */

r.get('/chat/analitik', auth.guard('pengaturan'), (req, res) => {
  const hari = [7, 30, 90].includes(Number(req.query.hari)) ? Number(req.query.hari) : 30;
  const a = chatAi.analitik(hari);
  const maks = Math.max(1, ...a.niat.map(n => Number(n.jumlah) || 0));
  const maksJam = Math.max(1, ...a.jam.map(j => Number(j.jumlah) || 0));
  const pesanBelum = a.belum;

  const body = `
  ${ui.toolbar(`<form method="get" action="${res.locals.base}/admin/chat/analitik" class="row" style="gap:8px;flex-wrap:wrap">
      <label class="fb"><span>Periode</span>
        <select class="input" name="hari" data-autosubmit>
          <option value="7"${hari === 7 ? ' selected' : ''}>7 hari</option>
          <option value="30"${hari === 30 ? ' selected' : ''}>30 hari</option>
          <option value="90"${hari === 90 ? ' selected' : ''}>90 hari</option>
        </select></label>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/chat">${ui.icon('chat', 14)} Inbox</a>
      <a class="btn btn-ghost btn-sm" href="${res.locals.base}/admin/chat/faq">${ui.icon('book', 14)} FAQ</a>
    </form>`)}
  <div class="grid-4" style="margin-bottom:16px">
    ${ui.statCard('Pesan masuk', ui.num(a.masuk), { icon: 'download', color: '#0ea5e9', foot: `${hari} hari terakhir` })}
    ${ui.statCard('Dibalas AI', ui.num(a.keluarAi), { icon: 'zap', color: '#22c55e', foot: `${a.rasioAi}% dari pesan masuk` })}
    ${ui.statCard('Dibalas petugas', ui.num(a.keluarAdmin), { icon: 'user', color: '#f59e0b', foot: `${a.ditanganiManusia} chat dialihkan` })}
    ${ui.statCard('Pesan gagal kirim', ui.num(a.gagalKirim), { icon: 'warning', color: '#ef4444', foot: 'cek akun WhatsApp & log' })}
  </div>

  <div class="grid-2" style="align-items:start">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('chart', 16)} Niat (Intent) Teratas</h2>
      <p>Pertanyaan pelanggan yang dikenali mesin</p></div></header>
      <div class="card-body">
        ${a.niat.length ? a.niat.map(n => `<div class="bar-row">
          <span class="bar-label">${ui.esc(n.label)}<span class="sub mono">${ui.esc(n.intent)}</span></span>
          <span class="bar-track"><i style="width:${Math.max(3, Math.round(Number(n.jumlah) / maks * 100))}%"></i></span>
          <span class="bar-val">${ui.num(n.jumlah)}<span class="sub">${n.persen_terjawab}% terjawab</span></span>
        </div>`).join('') : '<p class="muted small">Belum ada pesan pada periode ini.</p>'}
      </div></section>

    <section class="card"><header class="card-head"><div><h2>${ui.icon('clock', 16)} Jam Sibuk</h2>
      <p>Sebaran pesan masuk per jam (zona ${waktu.labelZona()})</p></div></header>
      <div class="card-body">
        <div class="jam-grid">${Array.from({ length: 24 }, (_, h) => {
    const d = a.jam.find(x => Number(x.jam) === h);
    const n = d ? Number(d.jumlah) : 0;
    return `<div class="jam-col" title="${h}:00 — ${n} pesan">
            <span class="jam-bar" style="height:${Math.max(2, Math.round(n / maksJam * 100))}%"></span>
            <span class="jam-lbl">${h}</span></div>`;
  }).join('')}</div>
        <p class="small muted" style="margin:10px 0 0">Gunakan untuk menentukan jam layanan petugas pada
          <a href="${res.locals.base}/admin/chat/pengaturan">Pengaturan Chat AI</a>.</p>
      </div></section>
  </div>

  <section class="card" style="margin-top:16px"><header class="card-head">
    <div><h2>${ui.icon('warning', 16)} Belum Terjawab — Calon FAQ</h2>
      <p>Pertanyaan yang tidak dikenali mesin (${pesanBelum.length} kelompok)</p></div></header>
    <div class="card-body flush">
      ${ui.tabel([{ label: 'Pertanyaan pelanggan' }, { label: 'Jumlah', cls: 'num' },
    { label: 'Terakhir' }, { label: '', cls: 'act-cell' }], pesanBelum.map((b, i) => ({
    cells: [
      { html: `<strong>${ui.esc(b.isi)}</strong>` },
      { html: ui.num(b.jumlah), cls: 'num' },
      { html: `<span class="small">${ui.esc(tanggalPesan(b.terakhir))}</span>` },
      { html: `<a class="btn btn-xs btn-ghost" href="${res.locals.base}/admin/chat/faq?dari=${encodeURIComponent(
        (db.prepare("SELECT id FROM wa_chat_pesan WHERE isi = ? AND arah = 'masuk' ORDER BY id DESC LIMIT 1").get(b.isi) || {}).id || '')}">
        ${ui.icon('plus', 13)} Jadikan FAQ</a>` }
    ]
  })), { empty: 'Tidak ada pertanyaan yang belum terjawab pada periode ini. 🎉' })}
    </div></section>

  <div class="grid-2" style="margin-top:16px;align-items:start">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('flash', 16)} Saran Optimalisasi</h2>
      <p>Berdasarkan data percakapan nyata</p></div></header>
      <div class="card-body"><div class="stack">
        ${a.saran.map(s => `<div class="alert info" style="margin:0">${ui.icon('info', 16)}<span>${ui.esc(s)}</span></div>`).join('')}
      </div></div></section>

    <section class="card"><header class="card-head"><div><h2>${ui.icon('book', 16)} FAQ Paling Terpakai</h2>
      <p>${a.faqAktif} FAQ aktif</p></div></header>
      <div class="card-body flush">
        ${ui.tabel([{ label: 'Pertanyaan' }, { label: 'Dipakai', cls: 'num' }],
    a.faqTerpakai.map(f => ({ cells: [{ html: ui.esc(f.pertanyaan) }, { html: ui.num(f.dipakai), cls: 'num' }] })),
    { empty: 'Belum ada FAQ yang terpakai.' })}
      </div></section>
  </div>`;

  res.send(ui.layoutAdmin(res, { title: 'Analitik Chat AI', subtitle: `Analisis & optimalisasi percakapan ${hari} hari`, body }));
});

/* ------------------------------------------------------------- pengaturan */

function halamanPengaturan(res, opts = {}) {
  const base = res.locals.base;
  const s = {
    aktif: getSetting('chat_ai.aktif', '1'),
    nama_asisten: getSetting('chat_ai.nama_asisten', 'CS'),
    salam: getSetting('chat_ai.salam', ''),
    tanda_tangan: getSetting('chat_ai.tanda_tangan', ''),
    keyakinan_min: getSetting('chat_ai.keyakinan_min', '55'),
    hanya_pelanggan: getSetting('chat_ai.hanya_pelanggan', '1'),
    jam_aktif: getSetting('chat_ai.jam_aktif', '1'),
    jam_mulai: getSetting('chat_ai.jam_mulai', '07:00'),
    jam_selesai: getSetting('chat_ai.jam_selesai', '22:00'),
    pesan_luar_jam: getSetting('chat_ai.pesan_luar_jam', ''),
    pesan_tidak_dikenal: getSetting('chat_ai.pesan_tidak_dikenal', ''),
    eskalasi_otomatis: getSetting('chat_ai.eskalasi_otomatis', '1'),
    eskalasi_setelah: getSetting('chat_ai.eskalasi_setelah', '2'),
    eskalasi_grup: getSetting('chat_ai.eskalasi_grup', 'gangguan'),
    eskalasi_wa: getSetting('chat_ai.eskalasi_wa', '1'),
    tiket_otomatis: getSetting('chat_ai.tiket_otomatis', '1'),
    maks_balasan_jam: getSetting('chat_ai.maks_balasan_jam', '12')
  };
  const tujuan = (() => {
    try { return db.prepare('SELECT kode, nama FROM wa_tujuan WHERE aktif = 1 ORDER BY urutan, kode').all(); } catch (e) { return []; }
  })();
  const akun = db.prepare("SELECT nama, nomor, webhook_key, status, vendor FROM wa_akun ORDER BY id").all();
  const uji = opts.uji || null;

  const body = `
  ${opts.error ? `<div class="flash err">${ui.icon('warning', 17)}<span>${ui.esc(opts.error)}</span></div>` : ''}
  ${opts.ok ? `<div class="flash ok">${ui.icon('check', 17)}<span>${ui.esc(opts.ok)}</span></div>` : ''}
  ${ui.toolbar(`<div class="row" style="gap:8px;flex-wrap:wrap">
      <a class="btn btn-ghost btn-sm" href="${base}/admin/chat">${ui.icon('chat', 14)} Inbox</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/chat/faq">${ui.icon('book', 14)} FAQ</a>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/chat/analitik">${ui.icon('chart', 14)} Analitik</a>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="${base}/admin/integrasi/whatsapp">${ui.icon('settings', 14)} Akun WhatsApp</a>
    </div>`)}

  <div class="grid-2" style="align-items:start">
    <section class="card"><header class="card-head"><div><h2>${ui.icon('cog', 16)} Pengaturan Mesin Chat AI</h2>
      <p>Otak lokal — tidak mengirim data pelanggan ke pihak ketiga</p></div></header>
      <div class="card-body">
        <form method="post" action="${base}/admin/chat/pengaturan">
          <input type="hidden" name="_csrf" value="${res.locals.csrf}">
          <div class="form-grid cols-2">
            ${ui.fld('Status balasan otomatis', ui.select('aktif', [['1', 'Aktif'], ['0', 'Nonaktif']], s.aktif),
    'Nonaktif = pesan tetap masuk ke inbox, tetapi AI tidak membalas.')}
            ${ui.fld('Nama asisten', ui.input('nama_asisten', s.nama_asisten, { maxlength: 40 }), 'Dipakai variabel {asisten}.')}
            ${ui.fld('Keyakinan minimum (%)', ui.input('keyakinan_min', s.keyakinan_min, { type: 'number', min: 0, max: 100 }),
    'Di bawah nilai ini mesin mencoba FAQ; bila tetap tidak cocok, pesan dicatat “belum terjawab”.')}
            ${ui.fld('Hanya balas nomor terdaftar', ui.select('hanya_pelanggan', [['1', 'Ya (aman)'], ['0', 'Tidak — balas semua']], s.hanya_pelanggan),
    '“Ya” = pesan tak dikenal dari nomor asing tidak dibalas (hanya pertanyaan yang dikenali).')}
          </div>
          ${ui.fldRaw('Salam pembuka', `<textarea class="input" name="salam" rows="2">${ui.esc(s.salam)}</textarea>`,
    'Variabel: <span class="mono">{nama}</span>, <span class="mono">{asisten}</span>, <span class="mono">{perusahaan}</span>.')}
          <div class="grid-3" style="gap:10px;margin-top:8px">
            ${ui.fld('Jam layanan aktif', ui.select('jam_aktif', [['1', 'Ya'], ['0', '24 jam']], s.jam_aktif))}
            ${ui.fld('Jam mulai', ui.input('jam_mulai', s.jam_mulai, { type: 'time' }))}
            ${ui.fld('Jam selesai', ui.input('jam_selesai', s.jam_selesai, { type: 'time' }))}
          </div>
          ${ui.fldRaw('Pesan di luar jam layanan', `<textarea class="input" name="pesan_luar_jam" rows="2">${ui.esc(s.pesan_luar_jam)}</textarea>`)}
          ${ui.fldRaw('Pesan bila tidak dipahami', `<textarea class="input" name="pesan_tidak_dikenal" rows="2">${ui.esc(s.pesan_tidak_dikenal)}</textarea>`)}
          <div class="grid-2" style="gap:10px;margin-top:8px">
            ${ui.fld('Alihkan ke petugas otomatis', ui.select('eskalasi_otomatis', [['1', 'Ya'], ['0', 'Tidak']], s.eskalasi_otomatis))}
            ${ui.fld('Setelah N pertanyaan tak dikenali', ui.input('eskalasi_setelah', s.eskalasi_setelah, { type: 'number', min: 1, max: 20 }))}
            ${ui.fldRaw('Grup tujuan pemberitahuan', `<select class="input" name="eskalasi_grup">
              ${tujuan.map(t => `<option value="${ui.esc(t.kode)}"${s.eskalasi_grup === t.kode ? ' selected' : ''}>${ui.esc(t.nama)} (${ui.esc(t.kode)})</option>`).join('') || '<option value="gangguan">Gangguan</option>'}
            </select>`, 'Pesan “CHAT PERLU PETUGAS” dikirim ke grup ini.')}
            ${ui.fld('Kirim pemberitahuan ke grup', ui.select('eskalasi_wa', [['1', 'Ya'], ['0', 'Tidak']], s.eskalasi_wa))}
            ${ui.fld('Buat tiket otomatis saat lapor gangguan', ui.select('tiket_otomatis', [['1', 'Ya'], ['0', 'Tidak']], s.tiket_otomatis),
    'Tiket gangguan dibuat dari chat (idempoten — tidak dobel bila sudah ada tiket terbuka).')}
            ${ui.fld('Maks. balasan AI per jam per chat', ui.input('maks_balasan_jam', s.maks_balasan_jam, { type: 'number', min: 1, max: 100 }),
    'Anti-spam untuk nomor yang mengirim pesan berulang.')}
          </div>
          <div class="form-actions"><button class="btn btn-primary">${ui.icon('check', 16)} Simpan pengaturan</button></div>
        </form>
      </div></section>

    <div class="stack">
      <section class="card"><header class="card-head"><div><h2>${ui.icon('zap', 16)} Uji Balasan (Simulator)</h2>
        <p>Ketik pertanyaan seperti pelanggan — tidak mengirim WhatsApp</p></div></header>
        <div class="card-body">
          <form method="post" action="${base}/admin/chat/uji">
            <input type="hidden" name="_csrf" value="${res.locals.csrf}">
            <div class="stack">
              ${ui.fld('Teks pertanyaan', ui.input('teks', opts.teks || '', { required: true, placeholder: 'cth. berapa tagihan saya?' }))}
              ${ui.fld('Nomor (opsional)', ui.input('nomor', opts.nomor || '', { placeholder: 'cth. 0812xxxx — untuk mencocokkan pelanggan' }))}
            </div>
            <div class="form-actions"><button class="btn btn-teal">${ui.icon('send', 15)} Uji balasan</button></div>
          </form>
          ${uji ? `<div class="uji-hasil">
            <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px">
              ${ui.badge(`Niat: ${chatAi.labelNiat(uji.intent)}`, 'sky')}
              ${ui.badge(`Keyakinan ${uji.keyakinan}%`, uji.keyakinan >= 60 ? 'green' : 'amber')}
              ${uji.pelanggan ? ui.badge(`Cocok: ${uji.pelanggan}`, 'green') : ui.badge('Pelanggan tidak cocok', 'slate')}
              ${uji.faq ? ui.badge(`FAQ #${uji.faq}`, 'sky') : ''}
            </div>
            <div class="sub-box" style="white-space:pre-wrap;font-size:12.5px;line-height:1.6">${ui.esc(uji.balasan)}</div>
            ${uji.entitas && Object.values(uji.entitas).some(Boolean)
    ? `<p class="small muted" style="margin:8px 0 0">Entitas: <span class="mono">${ui.esc(JSON.stringify(uji.entitas))}</span></p>` : ''}
          </div>` : `<p class="small muted" style="margin:10px 0 0">Contoh yang bisa dicoba:
            <em>“berapa tagihan saya?”</em>, <em>“ckn00002”</em>, <em>“internet mati”</em>, <em>“cara bayar”</em>.</p>`}
        </div></section>

      <section class="card"><header class="card-head"><div><h2>${ui.icon('plug', 16)} Webhook Pesan Masuk</h2>
        <p>Tempel URL ini di pengaturan webhook akun WhatsApp Anda</p></div></header>
        <div class="card-body">
          ${akun.length ? akun.map(a => `<div class="sub-box" style="margin-bottom:8px">
            <strong>${ui.esc(a.nama)}</strong> ${a.status ? ui.badge('aktif', 'green') : ui.badge('nonaktif', 'slate')}
            <div class="mono small" style="word-break:break-all;margin-top:4px">${ui.esc(`${base}/webhook/wa/${a.webhook_key || ''}`)}</div>
            <div class="small muted">Nomor: ${ui.esc(a.nomor || '-')} · ${ui.esc(a.vendor || '-')}</div>
          </div>`).join('') : '<p class="small muted">Belum ada akun WhatsApp. Tambahkan di Integrasi → WhatsApp.</p>'}
          <div class="alert info" style="margin-top:8px">${ui.icon('info', 16)}
            <span>URL penuh memakai domain publik aplikasi Anda (bukan <span class="mono">127.0.0.1</span>).
              Pesan <strong>masuk</strong> dari pelanggan diproses di sini: disimpan ke inbox, dianalisis, lalu dibalas otomatis.</span></div>
        </div></section>
    </div>
  </div>`;

  return ui.layoutAdmin(res, {
    title: 'Pengaturan Chat AI', subtitle: 'Balasan otomatis & integrasi WhatsApp', body
  });
}

r.get('/chat/pengaturan', auth.guard('pengaturan'), (req, res) => {
  res.send(halamanPengaturan(res));
});

r.post('/chat/pengaturan', auth.guard('pengaturan'), (req, res) => {
  const b = req.body || {};
  const angka = (v, min, max, cadangan) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : cadangan;
  };
  const jam = (v, cadangan) => (/^\d{2}:\d{2}$/.test(String(v || '')) ? String(v) : cadangan);
  const map = {
    'chat_ai.aktif': b.aktif === '0' ? '0' : '1',
    'chat_ai.nama_asisten': String(b.nama_asisten || 'CS').slice(0, 40),
    'chat_ai.salam': String(b.salam || '').slice(0, 600),
    'chat_ai.tanda_tangan': String(b.tanda_tangan || '').slice(0, 300),
    'chat_ai.keyakinan_min': String(angka(b.keyakinan_min, 0, 100, 55)),
    'chat_ai.hanya_pelanggan': b.hanya_pelanggan === '0' ? '0' : '1',
    'chat_ai.jam_aktif': b.jam_aktif === '0' ? '0' : '1',
    'chat_ai.jam_mulai': jam(b.jam_mulai, '07:00'),
    'chat_ai.jam_selesai': jam(b.jam_selesai, '22:00'),
    'chat_ai.pesan_luar_jam': String(b.pesan_luar_jam || '').slice(0, 600),
    'chat_ai.pesan_tidak_dikenal': String(b.pesan_tidak_dikenal || '').slice(0, 600),
    'chat_ai.eskalasi_otomatis': b.eskalasi_otomatis === '0' ? '0' : '1',
    'chat_ai.eskalasi_setelah': String(angka(b.eskalasi_setelah, 1, 20, 2)),
    'chat_ai.eskalasi_grup': String(b.eskalasi_grup || 'gangguan').slice(0, 40),
    'chat_ai.eskalasi_wa': b.eskalasi_wa === '0' ? '0' : '1',
    'chat_ai.tiket_otomatis': b.tiket_otomatis === '0' ? '0' : '1',
    'chat_ai.maks_balasan_jam': String(angka(b.maks_balasan_jam, 1, 100, 12))
  };
  for (const [k, v] of Object.entries(map)) setSetting(k, v);
  auth.audit(req, 'ubah pengaturan chat AI', 'settings', null, `aktif=${map['chat_ai.aktif']}`);
  auth.go(res, '/admin/chat/pengaturan', 'Pengaturan Chat AI disimpan.');
});

/** Simulator: hitung balasan TANPA mengirim WhatsApp (dan tanpa mencatat chat). */
r.post('/chat/uji', auth.guard('pengaturan'), (req, res) => {
  const teks = String(req.body.teks || '').trim();
  if (!teks) return auth.go(res, '/admin/chat/pengaturan', '', 'Teks pertanyaan wajib diisi.');
  const hasil = chatAi.analisa(teks);
  const cocok = chatAi.cariPelanggan(hasil.entitas, req.body.nomor || '');
  const jawaban = chatAi.jawab(hasil.intent, { cocok, teks, nama: cocok ? cocok.pelanggan.nama : '' });
  let balasan = jawaban.teks;
  let faq = '';
  if (jawaban.tidakDikenal || !balasan) {
    const f = chatAi.cocokFaq(teks, Number(getSetting('chat_ai.keyakinan_min', '55')) || 55);
    if (f) { balasan = f.faq.jawaban.replace(/\{perusahaan\}/g, getSetting('situs.nama', 'BillingNet'))
      .replace(/\{jam\}/g, `${getSetting('chat_ai.jam_mulai', '07:00')}–${getSetting('chat_ai.jam_selesai', '22:00')}`)
      .replace(/\{nama\}/g, cocok ? cocok.pelanggan.nama : 'Kak'); faq = String(f.faq.id); }
    else balasan = getSetting('chat_ai.pesan_tidak_dikenal', 'Pertanyaan belum dikenali.');
  }
  const uji = {
    teks, intent: hasil.intent, keyakinan: hasil.keyakinan,
    entitas: hasil.entitas,
    pelanggan: cocok ? `${cocok.pelanggan.nama || '-'} (${cocok.layanan ? cocok.layanan.kode : cocok.pelanggan.kode}) — ${cocok.sumber}` : '',
    balasan, faq
  };
  const halaman = halamanPengaturan(res, { uji, teks, nomor: req.body.nomor || '' });
  res.send(halaman);
});

/** Endpoint JSON untuk integrasi/uji otomatis. */
r.post('/chat/api/uji', auth.guard('pengaturan'), (req, res) => {
  const teks = String((req.body && req.body.teks) || '');
  const hasil = chatAi.analisa(teks);
  const cocok = chatAi.cariPelanggan(hasil.entitas, (req.body && req.body.nomor) || '');
  res.json({
    ok: true, analisa: hasil, cocok: cocok ? {
      sumber: cocok.sumber,
      pelanggan: cocok.pelanggan ? { id: cocok.pelanggan.id, nama: cocok.pelanggan.nama, kode: cocok.pelanggan.kode } : null,
      layanan: cocok.layanan ? { id: cocok.layanan.id, kode: cocok.layanan.kode, status: cocok.layanan.status } : null
    } : null
  });
});

module.exports = { r };

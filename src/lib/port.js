'use strict';

/**
 * Peta PORT jaringan optik + fungsi **PINDAH PORT**.
 *
 * Satu sumber data & satu renderer untuk SEMUA menu port di aplikasi:
 *
 *   | Tipe    | Port diisi oleh | Kolom DB                        |
 *   |---------|-----------------|---------------------------------|
 *   | `odp`   | LAYANAN         | `layanan.odp_id` + `port_odp`   |
 *   | `odc`   | ODP             | `odp.odc_id` + `odc_port`       |
 *   | `fider` | ODC             | `odc.fider_id` + `port_fider`   |
 *   | `olt`   | LAYANAN (ONU)   | `layanan.olt_id` + `olt_port`   |
 *
 * Setiap baris port menampilkan data yang benar-benar terhubung (nomor
 * layanan, pelanggan, status layanan, tunggakan) dan tombol **Pindah** untuk
 * memindahkan isi port ke port lain yang masih kosong. Tidak ada angka yang
 * dikarang: kapasitas diambil dari kolom kapasitas perangkat, dan tunggakan
 * dihitung dari tagihan yang sudah lewat jatuh tempo & belum lunas.
 *
 * Renderer `tabel()` dipakai tiga tempat sekaligus (detail ODP/ODC/Fider,
 * modal port di halaman daftar, dan respons JSON setelah pindah port) supaya
 * tampilannya tidak pernah berbeda antar halaman.
 */

const { db } = require('../db');

const TIPE = ['odp', 'odc', 'fider', 'olt'];
const LABEL = { odp: 'Port ODP', odc: 'Port ODC', fider: 'Port Fider', olt: 'Port ONU (OLT)' };

function angka(n) { return Number(n) || 0; }

function hariIni() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Tunggakan satu layanan: jumlah **periode** tagihan yang sudah melewati
 * tanggal jatuh tempo dan belum lunas (termasuk pembayaran sebagian).
 * @returns {{bulan:number, nilai:number, daftar:Array}}
 */
function tunggakan(layananId) {
  const rows = db.prepare(`SELECT id, nomor, periode, total, dibayar, jatuh_tempo, status
    FROM tagihan WHERE layanan_id = ? AND status IN ('belum','sebagian')
      AND jatuh_tempo IS NOT NULL AND jatuh_tempo <> '' AND jatuh_tempo < ?
    ORDER BY periode`).all(layananId, hariIni());
  const nilai = rows.reduce((s, t) => s + Math.max(0, angka(t.total) - angka(t.dibayar)), 0);
  return { bulan: rows.length, nilai, daftar: rows };
}

/* --------------------------------------------------------------- peta data */

function petaOdp(id) {
  const d = db.prepare(`SELECT o.*, c.kode AS odc_kode, f.nama AS fider_nama, a.nama AS area_nama
    FROM odp o LEFT JOIN odc c ON c.id = o.odc_id LEFT JOIN fider f ON f.id = c.fider_id
    LEFT JOIN area a ON a.id = o.area_id WHERE o.id = ?`).get(id);
  if (!d) return { ok: false, tipe: 'odp', message: 'ODP tidak ditemukan.' };
  const kapasitas = angka(d.kapasitas || d.port_total);
  const isi = db.prepare(`SELECT l.*, p.nama AS pelanggan FROM layanan l
    JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.odp_id = ? ORDER BY l.port_odp`).all(d.id);
  const perPort = new Map();
  const tanpaPort = [];
  for (const l of isi) {
    const port = angka(l.port_odp);
    if (!port) { tanpaPort.push(l); continue; }
    if (!perPort.has(port)) perPort.set(port, l);
  }
  const rows = [];
  for (let i = 1; i <= kapasitas; i++) {
    const l = perPort.get(i);
    rows.push(l ? {
      port: i, terisi: true, pemilikId: l.id, kode: l.kode, nama: l.pelanggan,
      status: l.status, tautan: `/admin/layanan/${l.id}`, tunggakan: tunggakan(l.id)
    } : { port: i, terisi: false });
  }
  return {
    ok: true, tipe: 'odp', id: d.id, kode: d.kode, nama: d.nama, kapasitas,
    terpakai: rows.filter(r => r.terisi).length, rows, tanpaPort,
    sub: [d.area_nama || '', d.odc_kode ? `ODC ${d.odc_kode}` : '', d.fider_nama ? `Fider ${d.fider_nama}` : '']
      .filter(Boolean).join(' · ') || 'Belum terhubung ke ODC/Fider'
  };
}

function petaOdc(id) {
  const d = db.prepare(`SELECT c.*, f.nama AS fider_nama, a.nama AS area_nama
    FROM odc c LEFT JOIN fider f ON f.id = c.fider_id LEFT JOIN area a ON a.id = c.area_id
    WHERE c.id = ?`).get(id);
  if (!d) return { ok: false, tipe: 'odc', message: 'ODC tidak ditemukan.' };
  const kapasitas = angka(d.port_total);
  const isi = db.prepare(`SELECT o.*, (SELECT COUNT(*) FROM layanan l WHERE l.odp_id = o.id) AS pelanggan
    FROM odp o WHERE o.odc_id = ? ORDER BY o.odc_port`).all(d.id);
  const perPort = new Map();
  const tanpaPort = [];
  for (const o of isi) {
    const port = angka(o.odc_port);
    if (!port) { tanpaPort.push(o); continue; }
    if (!perPort.has(port)) perPort.set(port, o);
  }
  const rows = [];
  for (let i = 1; i <= kapasitas; i++) {
    const o = perPort.get(i);
    rows.push(o ? {
      port: i, terisi: true, pemilikId: o.id, kode: o.kode, nama: o.nama,
      info: `${angka(o.pelanggan)} pelanggan`, tautan: `/admin/odp/${o.id}`
    } : { port: i, terisi: false });
  }
  return {
    ok: true, tipe: 'odc', id: d.id, kode: d.kode, nama: d.nama, kapasitas,
    terpakai: rows.filter(r => r.terisi).length, rows, tanpaPort,
    sub: [d.area_nama || '', d.fider_nama ? `Fider ${d.fider_nama}` : '',
      d.port_fider ? `port fider ${d.port_fider}` : ''].filter(Boolean).join(' · ') || 'Belum terhubung ke fider'
  };
}

function petaFider(id) {
  const d = db.prepare(`SELECT f.*, a.nama AS area_nama, o.nama AS olt_nama
    FROM fider f LEFT JOIN area a ON a.id = f.area_id LEFT JOIN olt o ON o.id = f.olt_id
    WHERE f.id = ?`).get(id);
  if (!d) return { ok: false, tipe: 'fider', message: 'Fider tidak ditemukan.' };
  const kapasitas = angka(d.jumlah_port);
  const isi = db.prepare(`SELECT c.*,
      (SELECT COUNT(*) FROM odp p WHERE p.odc_id = c.id) AS jumlah_odp,
      (SELECT COUNT(*) FROM layanan l JOIN odp p ON p.id = l.odp_id WHERE p.odc_id = c.id) AS jumlah_layanan
    FROM odc c WHERE c.fider_id = ? ORDER BY c.port_fider`).all(d.id);
  const perPort = new Map();
  const tanpaPort = [];
  for (const c of isi) {
    const port = angka(c.port_fider);
    if (!port) { tanpaPort.push(c); continue; }
    if (!perPort.has(port)) perPort.set(port, c);
  }
  const rows = [];
  for (let i = 1; i <= kapasitas; i++) {
    const c = perPort.get(i);
    rows.push(c ? {
      port: i, terisi: true, pemilikId: c.id, kode: c.kode, nama: c.nama,
      info: `${angka(c.jumlah_odp)} ODP · ${angka(c.jumlah_layanan)} layanan`, tautan: `/admin/odc/${c.id}`
    } : { port: i, terisi: false });
  }
  return {
    ok: true, tipe: 'fider', id: d.id, kode: d.kode || '', nama: d.nama, kapasitas,
    terpakai: rows.filter(r => r.terisi).length, rows, tanpaPort,
    sub: [d.area_nama || 'semua area', d.olt_nama ? `OLT ${d.olt_nama}` : '',
      d.arah ? d.arah : ''].filter(Boolean).join(' · ')
  };
}

/**
 * OLT: yang menempati "port" adalah layanan dengan label ONU (`layanan.olt_port`,
 * mis. `1/1/1:5`). Kapasitas PON (`olt.jumlah_pon`) ditampilkan sebagai
 * keterangan, tetapi label ONU tidak bisa ditebak dari kapasitas PON — jadi
 * daftar port berasal dari label yang benar-benar dipakai.
 */
function petaOlt(id) {
  const d = db.prepare('SELECT * FROM olt WHERE id = ?').get(id);
  if (!d) return { ok: false, tipe: 'olt', message: 'OLT tidak ditemukan.' };
  const isi = db.prepare(`SELECT l.*, p.nama AS pelanggan FROM layanan l
    JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.olt_id = ? ORDER BY l.olt_port`).all(d.id);
  const rows = isi.map(l => ({
    port: String(l.olt_port || '(tanpa port)'), terisi: true, pemilikId: l.id, kode: l.kode,
    nama: l.pelanggan, status: l.status, tautan: `/admin/layanan/${l.id}`, tunggakan: tunggakan(l.id),
    labelBebas: true
  }));
  return {
    ok: true, tipe: 'olt', id: d.id, kode: '', nama: d.nama, kapasitas: 0,
    terpakai: rows.length, rows, tanpaPort: [],
    sub: `${d.host}:${d.port} · ${angka(d.jumlah_pon)} PON · ${rows.length} layanan tertaut`,
    labelKolom: 'Port ONU'
  };
}

/** Peta port untuk satu perangkat. @returns {{ok:boolean, ...}} */
function peta(tipe, id) {
  const t = String(tipe || '').toLowerCase();
  const n = angka(id);
  if (!TIPE.includes(t)) return { ok: false, message: `Jenis port "${tipe}" tidak dikenal (pilih: ${TIPE.join(', ')}).` };
  if (!n) return { ok: false, message: 'Perangkat tidak dipilih.' };
  if (t === 'odp') return petaOdp(n);
  if (t === 'odc') return petaOdc(n);
  if (t === 'fider') return petaFider(n);
  return petaOlt(n);
}

/* ----------------------------------------------------------- pindah port */

/**
 * Pindahkan isi satu port ke port lain yang masih kosong.
 * @param {'odp'|'odc'|'fider'|'olt'} tipe
 * @param {number} perangkatId id ODP / ODC / Fider / OLT
 * @param {number} pemilikId   id layanan (odp & olt) atau ODP (odc) atau ODC (fider)
 * @param {number|string} ke   nomor port tujuan (olt: label ONU)
 */
function pindah(tipe, perangkatId, pemilikId, ke) {
  const p = peta(tipe, perangkatId);
  if (!p.ok) return p;
  const baris = p.rows.find(r => r.terisi && String(r.pemilikId) === String(pemilikId));
  if (!baris) return { ok: false, message: 'Data yang akan dipindah tidak ditemukan pada perangkat ini.' };
  const dari = baris.port;

  /* --- OLT: label ONU berupa teks, bukan nomor port berurutan --- */
  if (p.tipe === 'olt') {
    const label = String(ke == null ? '' : ke).trim();
    if (!label) return { ok: false, message: 'Isi port/label ONU tujuan.' };
    if (!/^[A-Za-z0-9/_.:-]{1,40}$/.test(label)) {
      return { ok: false, message: 'Label port ONU hanya boleh berisi huruf, angka, dan karakter / _ . : -' };
    }
    if (label === String(dari)) return { ok: true, tetap: true, message: 'Port tidak berubah.', dari, ke: label };
    const bentrok = db.prepare('SELECT kode FROM layanan WHERE olt_id = ? AND olt_port = ? AND id <> ?')
      .get(perangkatId, label, pemilikId);
    if (bentrok) return { ok: false, message: `Port ONU ${label} sudah dipakai layanan ${bentrok.kode}.` };
    db.prepare('UPDATE layanan SET olt_port = ? WHERE id = ?').run(label, pemilikId);
    return {
      ok: true, tipe: 'olt', dari, ke: label,
      message: `Port ONU ${baris.kode} (${baris.nama}) dipindah dari ${dari} ke ${label}.`
    };
  }

  const tujuan = Number(ke);
  if (!Number.isInteger(tujuan) || tujuan < 1) return { ok: false, message: 'Nomor port tujuan tidak valid.' };
  if (!p.kapasitas) return { ok: false, message: 'Kapasitas port perangkat ini belum diisi, jadi port tujuan belum bisa ditentukan.' };
  if (tujuan > p.kapasitas) return { ok: false, message: `Port ${tujuan} melebihi kapasitas ${p.kapasitas} port.` };
  if (tujuan === angka(dari)) return { ok: true, tetap: true, message: 'Port tidak berubah.', dari, ke: tujuan };
  const penghuni = p.rows.find(r => r.terisi && angka(r.port) === tujuan);
  if (penghuni) {
    return {
      ok: false,
      message: `Port ${tujuan} sudah dipakai ${penghuni.kode}${penghuni.nama ? ` (${penghuni.nama})` : ''}. Pilih port kosong.`
    };
  }

  if (p.tipe === 'odp') {
    const l = db.prepare('SELECT * FROM layanan WHERE id = ?').get(Number(pemilikId) || 0);
    if (!l || Number(l.odp_id) !== Number(perangkatId)) {
      return { ok: false, message: 'Layanan itu tidak terhubung ke ODP ini.' };
    }
    db.prepare('UPDATE layanan SET port_odp = ? WHERE id = ?').run(tujuan, l.id);
    return {
      ok: true, tipe: 'odp', dari, ke: tujuan,
      message: `Port ODP ${baris.kode} (${baris.nama}) dipindah dari port ${dari} ke port ${tujuan} pada ODP ${p.kode}.`
    };
  }
  if (p.tipe === 'odc') {
    const o = db.prepare('SELECT * FROM odp WHERE id = ?').get(Number(pemilikId) || 0);
    if (!o || Number(o.odc_id) !== Number(perangkatId)) {
      return { ok: false, message: 'ODP itu tidak terhubung ke ODC ini.' };
    }
    db.prepare('UPDATE odp SET odc_port = ? WHERE id = ?').run(tujuan, o.id);
    return {
      ok: true, tipe: 'odc', dari, ke: tujuan,
      message: `Port ODC ${baris.kode} dipindah dari port ${dari} ke port ${tujuan} pada ODC ${p.kode}.`
    };
  }
  const c = db.prepare('SELECT * FROM odc WHERE id = ?').get(Number(pemilikId) || 0);
  if (!c || Number(c.fider_id) !== Number(perangkatId)) {
    return { ok: false, message: 'ODC itu tidak terhubung ke fider ini.' };
  }
  db.prepare('UPDATE odc SET port_fider = ? WHERE id = ?').run(tujuan, c.id);
  return {
    ok: true, tipe: 'fider', dari, ke: tujuan,
    message: `Port fider ${baris.kode} dipindah dari port ${dari} ke port ${tujuan} pada fider ${p.nama}.`
  };
}

/* ----------------------------------------------- jalur jaringan per layanan */

/**
 * Jalur jaringan satu layanan: **Area → OLT → Fider → ODC → ODP (+port)**.
 *
 * Sumber tiap simpul:
 *   • OLT   : `layanan.olt_id` (port ONU = `layanan.olt_port`), cadangan `fider.olt_id`
 *   • Fider : `odc.fider_id` (port = `odc.port_fider`)
 *   • ODC   : `odp.odc_id` (port = `odp.odc_port`), cadangan `layanan.odc_id`
 *   • ODP   : `layanan.odp_id` (port = `layanan.port_odp`)
 */
function jalurLayanan(layananId) {
  const l = db.prepare(`SELECT l.*, p.nama AS pelanggan, p.kode AS pelanggan_kode,
      p.koordinat AS koordinat_pelanggan, p.area_id AS area_pelanggan
    FROM layanan l JOIN pelanggan p ON p.id = l.pelanggan_id WHERE l.id = ?`).get(Number(layananId) || 0);
  if (!l) return { ok: false, message: 'Layanan tidak ditemukan.' };

  const odp = l.odp_id ? db.prepare('SELECT * FROM odp WHERE id = ?').get(l.odp_id) : null;
  const odcId = (odp && odp.odc_id) || l.odc_id || null;
  const odc = odcId ? db.prepare('SELECT * FROM odc WHERE id = ?').get(odcId) : null;
  const fider = odc && odc.fider_id ? db.prepare('SELECT * FROM fider WHERE id = ?').get(odc.fider_id) : null;
  const oltId = l.olt_id || (fider && fider.olt_id) || null;
  const olt = oltId ? db.prepare('SELECT * FROM olt WHERE id = ?').get(oltId) : null;
  const areaId = l.area_id || l.area_pelanggan || (odp && odp.area_id) || (odc && odc.area_id) || (fider && fider.area_id) || null;
  const area = areaId ? db.prepare('SELECT * FROM area WHERE id = ?').get(areaId) : null;

  return {
    ok: true,
    layanan: l,
    area: area ? { id: area.id, kode: area.kode_area, nama: area.nama } : null,
    olt: olt ? {
      id: olt.id, nama: olt.nama, host: olt.host, port: olt.port,
      vendor: (() => { try { return require('../integrations/olt').namaVendor(olt); } catch (e) { return olt.vendor || ''; } })(),
      pon: angka(olt.jumlah_pon), port_onu: l.olt_port || ''
    } : null,
    fider: fider ? { id: fider.id, kode: fider.kode || '', nama: fider.nama, port: odc.port_fider || null } : null,
    odc: odc ? { id: odc.id, kode: odc.kode, nama: odc.nama, port: (odp && odp.odc_port) || null } : null,
    odp: odp ? { id: odp.id, kode: odp.kode, nama: odp.nama, port: l.port_odp || null, kapasitas: angka(odp.kapasitas || odp.port_total) } : null
  };
}

/* ------------------------------------------------------------- render HTML */

function rupiah(n) {
  try { return require('../ui').rp(n); } catch (e) { return String(n); }
}

/** Sel "Keterangan Tunggakan": badge + daftar invoice (klik untuk buka). */
function selTunggakan(ui, t, base) {
  if (!t || !t.bulan) {
    return `<span class="badge" style="--b-bg:#dcfce7;--b-ink:#15803d">${ui.icon('check', 11)} Tidak Ada Tunggakan</span>`;
  }
  const rinci = t.daftar.map(x => `<a class="tgk-row" href="${base}/admin/tagihan/${x.id}">
      <span class="mono">${ui.esc(x.nomor)}</span>
      <span>${ui.periodeLabel(x.periode)}</span>
      <span class="num">${rupiah(Math.max(0, angka(x.total) - angka(x.dibayar)))}</span>
      <span class="small muted">jt ${ui.tgl(x.jatuh_tempo)}</span>
    </a>`).join('');
  return `<details class="tgk">
    <summary><span class="badge" style="--b-bg:#fef3c7;--b-ink:#b45309">${ui.icon('clock', 11)} Tunggakan ${ui.num(t.bulan)} Bulan</span></summary>
    <div class="tgk-list">${rinci}
      <div class="tgk-foot">Total tunggakan ${rupiah(t.nilai)} · klik invoice untuk membuka</div></div>
  </details>`;
}

/**
 * Tabel peta port (server-rendered).
 *
 * @param {object} res express response (untuk base & csrf)
 * @param {'odp'|'odc'|'fider'|'olt'} tipe
 * @param {number} id id perangkat
 * @param {{tanpaKartu?:boolean}} [opts]
 */
function tabel(res, tipe, id, opts = {}) {
  const ui = require('../ui');
  const base = (res && res.locals && res.locals.base) || '';
  const csrf = (res && res.locals && res.locals.csrf) || '';
  const p = peta(tipe, id);
  if (!p.ok) {
    return `<div class="alert err">${ui.icon('warning', 17)}<span>${ui.esc(p.message)}</span></div>`;
  }
  if (p.tipe === 'olt' && !p.rows.length) {
    return `<div class="alert info">${ui.icon('info', 17)}<span>Belum ada layanan yang tertaut ke OLT ini,
      jadi belum ada port ONU yang bisa ditampilkan.</span></div>`;
  }
  if (!p.kapasitas && p.tipe !== 'olt') {
    return `<div class="alert info">${ui.icon('info', 17)}<span>Kapasitas ${LABEL[p.tipe].toLowerCase()} pada
      <strong>${ui.esc(p.kode || p.nama)}</strong> belum diisi. Isi kapasitas/port total terlebih dahulu
      agar daftar port bisa ditampilkan dan port bisa dipindah.</span></div>`;
  }

  const bebas = p.rows.filter(r => !r.terisi).map(r => r.port);
  const kepala = p.tipe === 'odp'
    ? ['Port', 'Status', 'No. Layanan', 'Pelanggan', 'Status Layanan', 'Keterangan Tunggakan', 'Pindah Port']
    : (p.tipe === 'odc'
      ? ['Port', 'Status', 'Kode ODP', 'Nama ODP', 'Pelanggan', 'Keterangan Tunggakan', 'Pindah Port']
      : (p.tipe === 'fider'
        ? ['Port', 'Status', 'Kode ODC', 'Nama ODC', 'Isi ODC', 'Keterangan Tunggakan', 'Pindah Port']
        : ['Port ONU', 'Status', 'No. Layanan', 'Pelanggan', 'Status Layanan', 'Keterangan Tunggakan', 'Pindah Port']));

  const isi = p.rows.map(r => {
    const kolom = [{ html: `<span class="port-num">${ui.esc(r.port)}</span>`, cls: 'num' }];
    if (!r.terisi) {
      kolom.push({ html: `<span class="badge" style="--b-bg:#dcfce7;--b-ink:#15803d"><i class="dot"></i>Kosong</span>` });
      kolom.push({ html: '<span class="muted">-</span>' }, { html: '<span class="muted">-</span>' },
        { html: '<span class="muted">-</span>' }, { html: '<span class="muted">-</span>' },
        { html: '<span class="muted">-</span>' });
      return { cells: kolom, cls: '' };
    }
    kolom.push({
      html: `<span class="badge" style="--b-bg:#fee2e2;--b-ink:#b91c1c"><i class="dot"></i>Terpakai</span>`
    });
    kolom.push({ html: r.tautan ? `<a class="mono" href="${base}${ui.esc(r.tautan)}">${ui.esc(r.kode)}</a>` : `<span class="mono">${ui.esc(r.kode)}</span>` });
    kolom.push({ html: `${ui.esc(r.nama || '-')}${r.info ? `<span class="sub">${ui.esc(r.info)}</span>` : ''}` });
    kolom.push(p.tipe === 'odp' || p.tipe === 'olt'
      ? { html: ui.statusLayanan(r.status) }
      : { html: r.info ? `<span class="small muted">${ui.esc(r.info)}</span>` : '<span class="muted">-</span>' });
    kolom.push({ html: (p.tipe === 'odp' || p.tipe === 'olt') ? selTunggakan(ui, r.tunggakan, base) : '<span class="muted">-</span>' });
    /* --- kolom Pindah Port --- */
    const opsi = p.rows.filter(x => !x.terisi || x.port === r.port)
      .map(x => `<option value="${ui.esc(x.port)}"${x.port === r.port ? ' selected' : ''}>${ui.esc(x.port)}${x.port === r.port ? ' (sekarang)' : ''}</option>`)
      .join('');
    const kendali = r.labelBebas
      ? `<input class="input input-sm" name="ke" list="port-bebas-${p.tipe}-${p.id}" value="${ui.esc(r.port)}"
          placeholder="label ONU" autocomplete="off" style="width:110px">
        <datalist id="port-bebas-${p.tipe}-${p.id}">${p.rows.map(x => `<option value="${ui.esc(x.port)}"></option>`).join('')}${bebas.map(x => `<option value="${ui.esc(x)}"></option>`).join('')}</datalist>`
      : `<select class="input input-sm" name="ke" style="width:84px">${opsi}</select>`;
    kolom.push({
      html: `<form method="post" action="${base}/admin/port/pindah" class="port-pindah" data-pindah-port>
        <input type="hidden" name="_csrf" value="${ui.esc(csrf)}">
        <input type="hidden" name="tipe" value="${ui.esc(p.tipe)}">
        <input type="hidden" name="perangkat_id" value="${ui.esc(p.id)}">
        <input type="hidden" name="pemilik_id" value="${ui.esc(r.pemilikId)}">
        ${kendali}
        <button class="btn btn-xs btn-ghost" type="submit" title="Pindahkan ke port tujuan">Pindah</button>
      </form>`
    });
    return { cells: kolom };
  });

  const catatan = p.tipe === 'odp' || p.tipe === 'olt'
    ? 'Tunggakan dihitung dari jumlah periode tagihan bulanan layanan yang sudah lewat jatuh tempo dan belum lunas, '
      + 'termasuk pembayaran sebagian. Klik indikator tunggakan untuk melihat daftar invoice dan periodenya.'
    : (p.tipe === 'odc'
      ? 'Satu port ODC dipakai satu ODP. Port yang sudah terpakai tidak bisa dipilih sebagai tujuan — pindahkan ODP lain lebih dulu.'
      : 'Satu port fider dipakai satu ODC. Port yang sudah terpakai tidak bisa dipilih sebagai tujuan — pindahkan ODC lain lebih dulu.');

  const tanpaPort = (p.tanpaPort || []).length
    ? `<p class="small muted" style="margin:10px 0 0">${ui.num(p.tanpaPort.length)} data belum diberi nomor port:
        ${p.tanpaPort.slice(0, 8).map(x => `${ui.esc(x.kode || '')}${x.nama ? ` (${ui.esc(x.nama)})` : ''}`).join(', ')}
        ${p.tanpaPort.length > 8 ? '…' : ''}</p>`
    : '';

  /* Judul memakai kode perangkat; nama hanya ditulis bila berbeda dari kode
     supaya tidak tampil dobel (“Port ODP — CAD-08 · ODP CAD-08”). */
  const judulKode = p.kode || p.nama;
  const subTeks = [p.nama && p.nama !== p.kode ? p.nama : '', p.sub || ''].filter(Boolean).join(' · ');
  return `<div class="port-map" data-tipe="${ui.esc(p.tipe)}" data-id="${ui.esc(p.id)}">
    <div class="port-map-head">
      <div>
        <strong>${ui.esc(LABEL[p.tipe])} — ${ui.esc(judulKode)}</strong>
        <span class="small muted">${ui.esc(subTeks)}</span>
      </div>
      <div class="port-map-stat">
        <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:var(--accent)">${ui.num(p.terpakai)}/${ui.num(p.kapasitas || p.terpakai)} port terpakai</span>
        <span class="badge" style="--b-bg:#dcfce7;--b-ink:#15803d">${ui.num(bebas.length)} kosong</span>
      </div>
    </div>
    ${ui.tabel(kepala.map(label => ({ label })), isi, { empty: 'Tidak ada port.' })}
    ${tanpaPort}
    <p class="port-note">${ui.icon('info', 13)} ${ui.esc(catatan)}</p>
  </div>`;
}

/** Kartu berisi tabel peta port (dipakai halaman detail ODP/ODC/Fider/OLT). */
function kartuPort(res, tipe, id, opts = {}) {
  const ui = require('../ui');
  const p = peta(tipe, id);
  const judul = opts.judul || LABEL[String(tipe).toLowerCase()] || 'Port';
  const sub = p.ok ? `${ui.num(p.terpakai)} dari ${ui.num(p.kapasitas || p.terpakai)} port terpakai` : '';
  return `<section class="card" id="kartu-port">
    <header class="card-head"><div><h2>${ui.icon('plug', 16)} ${ui.esc(judul)}</h2><p>${ui.esc(sub)}</p></div>
      <button class="btn btn-xs btn-ghost" type="button" data-port-map="${ui.esc(String(tipe).toLowerCase())}:${ui.esc(id)}">
        ${ui.icon('eye', 13)} Buka sebagai dialog</button></header>
    <div class="card-body">${tabel(res, tipe, id, opts)}</div>
  </section>`;
}

/** Tombol kecil pembuka dialog port (untuk kolom Aksi tabel daftar). */
function tombolPort(res, tipe, id, label) {
  const ui = require('../ui');
  return `<button class="act" type="button" data-port-map="${ui.esc(String(tipe).toLowerCase())}:${ui.esc(id)}"
    title="${ui.esc(label || 'Lihat port & pindah port')}" aria-label="Lihat port">${ui.icon('plug', 15)}</button>`;
}

/**
 * Kartu **Jalur Jaringan** (OLT → Fider → ODC → ODP) untuk satu atau beberapa
 * layanan. Dipakai di detail pelanggan & detail layanan supaya terlihat
 * perangkat mana yang melayani pelanggan tersebut beserta nomor portnya.
 *
 * @param {object} res
 * @param {Array<object>} daftar baris layanan (butuh `id`)
 */
function kartuJalur(res, daftar) {
  const ui = require('../ui');
  const base = (res && res.locals && res.locals.base) || '';
  const isi = (daftar || []).map(l => {
    const j = jalurLayanan(l.id);
    if (!j.ok) return '';
    const chip = (ico, judul, nilai, sub, href, tombol) => `<div class="jalur-chip">
        <span class="jalur-ico">${ui.icon(ico, 14)}</span>
        <div class="jalur-teks">
          <span class="jalur-judul">${ui.esc(judul)}</span>
          ${href ? `<a class="jalur-nilai" href="${base}${ui.esc(href)}">${ui.esc(nilai)}</a>`
            : `<strong class="jalur-nilai">${ui.esc(nilai)}</strong>`}
          ${sub ? `<span class="jalur-sub">${ui.esc(sub)}</span>` : ''}
        </div>
        ${tombol || ''}
      </div>`;
    const panah = '<span class="jalur-panah" aria-hidden="true">→</span>';
    const bagian = [];
    bagian.push(chip('map', 'Area', j.area ? `${j.area.kode} — ${j.area.nama}` : 'belum diisi', '', j.area ? `/admin/area/${j.area.id}` : ''));
    bagian.push(chip('signal', 'OLT', j.olt ? j.olt.nama : 'belum terhubung',
      j.olt ? [j.olt.host, j.olt.vendor, j.olt.port_onu ? `port ONU ${j.olt.port_onu}` : 'port ONU belum diisi'].filter(Boolean).join(' · ') : '',
      j.olt ? `/admin/olt/${j.olt.id}` : '',
      j.olt ? tombolPort(res, 'olt', j.olt.id, 'Port ONU pada OLT ini') : ''));
    bagian.push(chip('layers', 'Fider', j.fider ? j.fider.nama : 'belum terhubung',
      j.fider ? [j.fider.kode, j.fider.port ? `port ${j.fider.port}` : 'port belum diisi'].filter(Boolean).join(' · ') : '',
      j.fider ? `/admin/fider/${j.fider.id}` : '',
      j.fider ? tombolPort(res, 'fider', j.fider.id, 'Port fider') : ''));
    bagian.push(chip('box', 'ODC', j.odc ? j.odc.kode : 'belum terhubung',
      j.odc ? [j.odc.nama, j.odc.port ? `port ${j.odc.port}` : 'port belum diisi'].filter(Boolean).join(' · ') : '',
      j.odc ? `/admin/odc/${j.odc.id}` : '',
      j.odc ? tombolPort(res, 'odc', j.odc.id, 'Port ODC') : ''));
    bagian.push(chip('plug', 'ODP', j.odp ? j.odp.kode : 'belum terhubung',
      j.odp ? [j.odp.nama, j.odp.port ? `port ${j.odp.port}` : 'port belum diisi',
        j.odp.kapasitas ? `kapasitas ${j.odp.kapasitas}` : ''].filter(Boolean).join(' · ') : '',
      j.odp ? `/admin/odp/${j.odp.id}` : '',
      j.odp ? tombolPort(res, 'odp', j.odp.id, 'Port pelanggan pada ODP ini') : ''));

    const kurang = [];
    if (!j.olt) kurang.push('OLT');
    if (!j.fider) kurang.push('Fider');
    if (!j.odc) kurang.push('ODC');
    if (!j.odp) kurang.push('ODP');

    return `<div class="jalur" data-layanan="${ui.esc(j.layanan.id)}">
      <div class="jalur-head">
        <span class="mono strong">${ui.esc(j.layanan.kode)}</span>
        <span class="small muted">${ui.esc(j.layanan.pelanggan || '')}</span>
        ${kurang.length ? `<span class="badge" style="--b-bg:#fef3c7;--b-ink:#b45309">${ui.icon('warning', 11)} ${ui.esc(kurang.join(', '))} belum terhubung</span>`
          : `<span class="badge" style="--b-bg:#dcfce7;--b-ink:#15803d">${ui.icon('check', 11)} jalur lengkap</span>`}
      </div>
      <div class="jalur-alur">${bagian.join(panah)}</div>
    </div>`;
  }).filter(Boolean).join('');

  return `<section class="card" id="kartu-jalur">
    <header class="card-head"><div><h2>${ui.icon('layers', 16)} Jalur Jaringan (OLT → Fider → ODC → ODP)</h2>
      <p>Perangkat &amp; nomor port yang melayani pelanggan ini</p></div></header>
    <div class="card-body">
      ${isi || '<p class="muted small" style="margin:0">Belum ada layanan, jadi jalur jaringan belum bisa ditampilkan.</p>'}
    </div>
  </section>`;
}

/* ------------------------------------- kartu “Port ODC Induk” pada detail ODP */

/**
 * Kartu **Port ODC Induk** pada halaman Detail ODP.
 *
 * Menampilkan **SEMUA port** milik ODC induk (bukan hanya yang kosong), lengkap
 * dengan ODP yang menempati tiap port, lalu memberi form kecil untuk **mengubah
 * port ODC induk** ODP ini (`POST /admin/odp/<id>/port-odc`).
 *
 * Port yang sudah dipakai ODP lain tampil sebagai opsi nonaktif + nama pemakainya
 * sehingga tidak bisa dipilih ulang, sedangkan port milik ODP ini tetap bisa
 * dipilih (tidak hilang saat menyimpan). Port di luar `port_total` ODC ikut
 * ditampilkan (ditandai) supaya data lama yang janggal tetap terlihat.
 *
 * @param {object} res express response (butuh base & csrf)
 * @param {number} odpId
 */
function kartuPortOdcInduk(res, odpId) {
  const ui = require('../ui');
  const base = (res && res.locals && res.locals.base) || '';
  const csrf = (res && res.locals && res.locals.csrf) || '';
  const odp = db.prepare('SELECT * FROM odp WHERE id = ?').get(Number(odpId) || 0);
  if (!odp) return '';
  const odc = odp.odc_id ? db.prepare('SELECT * FROM odc WHERE id = ?').get(odp.odc_id) : null;
  if (!odc) {
    return `<section class="card" id="kartu-port-odc-induk">
      <header class="card-head"><div><h2>${ui.icon('box', 16)} Port ODC Induk</h2>
        <p>ODP ini belum terhubung ke ODC</p></div></header>
      <div class="card-body">
        <div class="alert info">${ui.icon('info', 17)}<span>Pilih <strong>ODC induk</strong> pada form Data ODP di samping,
          lalu simpan — setelah itu semua port ODC induk akan tampil di sini dan portnya bisa diubah.</span></div>
        <a class="btn btn-sm btn-ghost" href="${base}/admin/odp${odp.area_id ? `?area=${odp.area_id}&tab=odc` : ''}">
          ${ui.icon('box', 14)} Daftar ODC</a>
      </div></section>`;
  }

  const dipakai = db.prepare(`SELECT id, kode, nama, odc_port FROM odp
    WHERE odc_id = ? AND odc_port IS NOT NULL ORDER BY odc_port`).all(odc.id);
  const perPort = new Map();
  for (const o of dipakai) {
    const n = Number(o.odc_port);
    if (!perPort.has(n)) perPort.set(n, o);
  }
  const total = Number(odc.port_total || 0);
  const maks = Math.max(total, ...dipakai.map(o => Number(o.odc_port) || 0), 0);
  const portSendiri = Number(odp.odc_port) || 0;

  /* --- peta semua port ODC induk --- */
  const kotak = [];
  for (let i = 1; i <= maks; i++) {
    const isi = perPort.get(i);
    const punyaSendiri = i === portSendiri;
    const luar = total > 0 && i > total;
    kotak.push(`<div class="port-cell${isi ? ' isi' : ''}${punyaSendiri ? ' milik-sendiri' : ''}"
        title="Port ${i}${luar ? ' (di luar kapasitas ODC)' : ''}">
      <span class="port-no">${i}${punyaSendiri ? ' · ODP ini' : ''}</span>
      ${isi
      ? `<a href="${base}/admin/odp/${isi.id}" class="port-nama">${ui.esc(isi.kode)}</a>
         <span class="port-kode">${ui.esc(isi.nama || '')}</span>`
      : '<span class="port-kosong">kosong</span>'}
      ${luar ? '<span class="port-kode" style="color:var(--warn)">di luar kapasitas</span>' : ''}
    </div>`);
  }
  if (!maks) {
    kotak.push(`<p class="muted small" style="margin:0">ODC induk belum punya port
      (“Port total” = 0). Isi dulu di <a href="${base}/admin/odc/${odc.id}">detail ODC</a>.</p>`);
  }

  /* --- form ubah port ODC induk --- */
  const opsi = ['<option value="">— belum ditentukan —</option>'];
  for (let i = 1; i <= maks; i++) {
    const isi = perPort.get(i);
    const milikSendiri = Number(isi && isi.id) === Number(odp.id) || i === portSendiri;
    const dipakaiLain = isi && !milikSendiri;
    const label = `Port ${i}`
      + (milikSendiri ? ' · ODP ini' : (dipakaiLain ? ` · dipakai ${isi.kode}` : ' · kosong'))
      + (total > 0 && i > total ? ' (di luar kapasitas)' : '');
    opsi.push(`<option value="${i}"${i === portSendiri ? ' selected' : ''}${dipakaiLain ? ' disabled' : ''}>${ui.esc(label)}</option>`);
  }

  const terpakai = perPort.size;
  return `<section class="card" id="kartu-port-odc-induk">
    <header class="card-head"><div><h2>${ui.icon('box', 16)} Port ODC Induk</h2>
      <p>Semua port pada ODC <a href="${base}/admin/odc/${odc.id}">${ui.esc(odc.kode)}</a>
        ${odc.nama && odc.nama !== odc.kode ? `· ${ui.esc(odc.nama)}` : ''}</p></div>
      <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
        <span class="badge" style="--b-bg:var(--accent-soft);--b-ink:var(--accent)">${ui.num(terpakai)}/${ui.num(total)} port terpakai</span>
        <button class="btn btn-xs btn-ghost" type="button" data-port-map="odc:${odc.id}">
          ${ui.icon('plug', 13)} Kelola semua port</button>
      </div></header>
    <div class="card-body">
      <div class="port-grid">${kotak.join('')}</div>
      <form method="post" action="${base}/admin/odp/${odp.id}/port-odc" style="margin-top:14px"
        class="row" data-port-odc-form>
        <input type="hidden" name="_csrf" value="${ui.esc(csrf)}">
        <label class="fld" style="flex:1 1 240px;margin:0">
          <span class="fld-label">Port ODC induk untuk ODP ini</span>
          <select class="input" name="odc_port" id="f-port-odc-induk">${opsi.join('')}</select>
          <span class="fld-hint">Hanya port <strong>kosong</strong> (atau port ODP ini sendiri) yang bisa dipilih.
            Port yang dipakai ODP lain tampil nonaktif beserta kode ODP-nya.</span>
        </label>
        <button class="btn btn-primary btn-sm" type="submit" style="align-self:flex-end"
          data-confirm="Simpan perubahan port ODC induk ODP ${ui.esc(odp.kode)}?">${ui.icon('check', 15)} Simpan port</button>
        <a class="btn btn-ghost btn-sm" href="${base}/admin/odc/${odc.id}" style="align-self:flex-end">
          ${ui.icon('arrowRight', 14)} Buka ODC</a>
      </form>
      <p class="small muted" style="margin:10px 0 0">Port ODC induk saat ini:
        <strong>${portSendiri ? `Port ${ui.num(portSendiri)}` : 'belum ditentukan'}</strong>
        ${portSendiri && total > 0 && portSendiri > total
      ? '<span class="badge" style="--b-bg:#fef3c7;--b-ink:#b45309">melebihi port total ODC</span>' : ''}</p>
    </div>
  </section>`;
}

module.exports = {
  TIPE, LABEL, peta, tunggakan, pindah, jalurLayanan,
  tabel, kartuPort, kartuPortOdcInduk, tombolPort, kartuJalur, hariIni
};

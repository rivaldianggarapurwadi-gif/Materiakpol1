// Halaman sub-web Tugas (?page=tugas). Data & fungsi bantu datang dari index.html lewat `ctx`.
// Taruna: melihat tugas tiap mapel, tenggat, instruksi, dan menandai "sudah saya kerjakan" (per perangkat).
// Admin (Tim Akademik): mencatat / mengubah tugas, menyalin teks pengingat untuk grup WhatsApp, menutup tugas.
// Setiap tugas menampilkan riwayatnya (diumumkan, diingatkan, dibuka berapa perangkat) — bisa dilihat dosen.

let C = null, root = null;
const S = { mapel: '', hideDone: false, open: new Set(), bound: false, editing: null, remind: { ids: [], announce: false }, timer: null, flashed: false };

const fmtAt = iso => new Date(iso).toLocaleString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const todayWib = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const byDue = (a, b) => (a.due ? C.tugasDueAt(a).getTime() : Infinity) - (b.due ? C.tugasDueAt(b).getTime() : Infinity) || C.natCmp(a.title, b.title);
const inMapel = t => !S.mapel || C.sameMapel(t.mapel, S.mapel);
const dueLong = t => t.due
  ? C.tugasDate(t.due).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + (t.dueTime ? ` pukul ${t.dueTime.replace(':', '.')} WIB` : '')
  : 'menyusul (belum ditentukan)';
const LOG_LABEL = { dicatat: 'Dicatat (belum diumumkan)', diumumkan: 'Diumumkan ke taruna', diubah: 'Diubah', diingatkan: 'Diingatkan lagi', ditutup: 'Ditutup', dibuka: 'Dibuka lagi' };

export function renderTugasPage(el, ctx) {
  C = ctx; root = el;
  if (!S.bound) {
    S.bound = true;
    S.mapel = new URLSearchParams(location.search).get('mapel') || '';
    try { S.hideDone = localStorage.getItem('akpol_tugas_hide_done') === '1'; } catch (e) { /* tanpa penyimpanan */ }
    bind();
    // daftar ikut terbarui selama halaman dibuka (tugas baru, hitungan "dibuka" / "selesai")
    S.timer = setInterval(async () => {
      if (document.hidden || (typeof openModalEl === 'function' && openModalEl())) return; // eslint-disable-line no-undef
      try { await C.tugasLoad(); render(); } catch (e) { /* coba lagi nanti */ }
    }, 120000);
  }
  render();
  flashFromHash();
}

function card(t) {
  const { esc } = C, st = C.tugasState(t), done = C.TUGAS.done.has(t.id), admin = C.isAdmin();
  const d = t.due ? C.tugasDate(t.due) : null;
  const long = t.detail.length > 280 || t.detail.split('\n').length > 5;
  const open = S.open.has(t.id);
  const given = C.tugasDate(t.given).toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' });
  const proof = [t.announced ? `Diumumkan ${fmtAt(t.announced)} oleh Tim Akademik (${esc(t.by)})` : `Dicatat ${fmtAt(t.created)} oleh ${esc(t.by)} · belum diumumkan ke taruna`,
    t.reminders ? `diingatkan lagi ${t.reminders}× (terakhir ${fmtAt(t.lastReminder)})` : '',
    `dibuka ${t.seen} perangkat`, `${t.done} menandai selesai`].filter(Boolean).join(' · ');
  return `<article class="tg-card ${st.key}${done ? ' done' : ''}" id="t-${esc(t.id)}" data-id="${esc(t.id)}">
    <div class="tg-due" aria-hidden="true">${d ? `<b>${d.getDate()}</b><span>${d.toLocaleDateString('id-ID', { month: 'short' }).replace('.', '')}</span><i>${d.toLocaleDateString('id-ID', { weekday: 'short' })}</i>` : '<b>?</b><span>tenggat</span>'}</div>
    <div class="tg-main">
      <div class="tg-top">
        <span class="tg-mapel">${esc(t.mapel)}</span>
        ${t.session ? `<span class="tg-tag">${esc(t.session)}</span>` : ''}${t.kelas ? `<span class="tg-tag">${esc(t.kelas)}</span>` : ''}
        <span class="tg-state ${st.key}">${esc(st.label)}</span>
      </div>
      <h3>${esc(t.title)}</h3>
      <p class="tg-when">Tenggat: <b>${esc(dueLong(t))}</b> · diberikan ${esc(given)}</p>
      ${t.detail ? `<div class="tg-detail${long && !open ? ' clamp' : ''}">${esc(t.detail)}</div>${long ? `<button type="button" class="link-btn" data-act="more">${open ? 'Ringkas' : 'Baca instruksi lengkap'}</button>` : ''}` : ''}
      <dl class="tg-meta">
        ${t.submit ? `<div><dt>Dikumpulkan</dt><dd>${esc(t.submit)}</dd></div>` : ''}
        ${t.dosen ? `<div><dt>Dosen</dt><dd>${esc(t.dosen)}</dd></div>` : ''}
        ${/^https?:\/\//i.test(t.link) ? `<div><dt>Lampiran</dt><dd><a href="${esc(t.link)}" target="_blank" rel="noopener">Buka lampiran ↗</a></dd></div>` : ''}
      </dl>
      <div class="tg-actions">
        <button type="button" class="btn small tg-done${done ? ' on' : ''}" data-act="done" aria-pressed="${done}">${done ? '✔ Sudah saya kerjakan' : '☐ Tandai sudah saya kerjakan'}</button>
        ${admin ? `<span class="tg-admin">
          ${C.TUGAS.published ? '<button type="button" class="btn small" data-act="remind">🔔 Ingatkan</button>' : ''}
          <button type="button" class="btn small" data-act="edit">✏️ Ubah</button>
          <button type="button" class="btn small" data-act="close">${t.closed ? '↩ Buka lagi' : '✅ Tutup'}</button>
          <button type="button" class="btn small" data-act="delete">🗑 Hapus</button>
        </span>` : ''}
      </div>
      <details class="tg-proof"><summary>${proof}</summary>
        <ul>${t.log.map(l => `<li><b>${fmtAt(l.at)}</b> — ${LOG_LABEL[l.kind] || esc(l.kind)} oleh ${esc(l.admin)}${l.note ? ` <i>(${esc(l.note)})</i>` : ''}</li>`).join('')}</ul>
      </details>
    </div>
  </article>`;
}

function render() {
  const { esc, TUGAS } = C, admin = C.isAdmin();
  const all = TUGAS.list;
  const activeAll = all.filter(C.tugasIsActive);
  const act = activeAll.filter(inMapel).sort(byDue);
  const past = all.filter(t => !C.tugasIsActive(t) && inMapel(t)).sort((a, b) => (b.due || b.given).localeCompare(a.due || a.given));
  const shown = S.hideDone ? act.filter(t => !TUGAS.done.has(t.id)) : act;
  const mine = act.filter(t => !TUGAS.done.has(t.id)).length;
  const mapels = [...new Set(all.map(t => t.mapel))].sort(C.natCmp);
  const hashId = (location.hash.match(/^#t=(.+)$/) || [])[1];
  const pastOpen = !!hashId && past.some(t => t.id === decodeURIComponent(hashId));

  if (!all.length) {
    root.innerHTML = (admin ? adminBar(0) : '') + C.stateCard('relax', 'Belum ada tugas yang dicatat',
      admin ? 'Catat tugas pertama: mapel, instruksi, dan tenggatnya. Taruna langsung bisa melihatnya di sini dan di beranda.'
        : 'Tim Akademik belum mencatat tugas. Kalau ada tugas yang belum tercantum, kabari lewat tombol Bantuan.',
      admin ? '<button class="btn primary" type="button" data-act="new">＋ Catat tugas</button>' : '');
    return;
  }
  root.innerHTML = `
    ${admin ? adminBar(act.length) : ''}
    <div class="tg-filters" role="group" aria-label="Saring per mapel">
      <button type="button" class="tg-chip" data-act="mapel" data-mapel="" aria-pressed="${!S.mapel}">Semua <i>${activeAll.length}</i></button>
      ${mapels.map(m => `<button type="button" class="tg-chip" data-act="mapel" data-mapel="${esc(m)}" aria-pressed="${!!S.mapel && C.sameMapel(m, S.mapel)}">${esc(m)}${activeAll.some(t => C.sameMapel(t.mapel, m)) ? ` <i>${activeAll.filter(t => C.sameMapel(t.mapel, m)).length}</i>` : ''}</button>`).join('')}
    </div>
    <div class="tg-tools">
      <p class="tg-summary">${act.length ? `<b>${act.length} tugas aktif</b>${S.mapel ? ' di ' + esc(S.mapel) : ''} · ${mine ? `<b>${mine}</b> belum kamu tandai selesai` : 'semua sudah kamu tandai selesai 🎉'}` : `Tidak ada tugas aktif${S.mapel ? ' di ' + esc(S.mapel) : ''}.`}</p>
      <label class="tg-check"><input type="checkbox" data-act="hide"${S.hideDone ? ' checked' : ''}> Sembunyikan yang sudah saya kerjakan</label>
      <button type="button" class="btn small" data-act="print">🖨 Rekap</button>
    </div>
    <section class="tg-list" aria-label="Tugas yang belum lewat tenggat">
      ${shown.length ? shown.map(card).join('') : `<div class="tg-empty">${C.kentung('relax', 92)}<p>${act.length ? 'Semua tugas aktif sudah kamu tandai selesai. Mantap!' : 'Tidak ada tugas yang sedang berjalan.'}</p></div>`}
    </section>
    ${past.length ? `<details class="tg-past"${pastOpen ? ' open' : ''}><summary>Sudah lewat tenggat / ditutup (${past.length})</summary><section class="tg-list">${past.map(card).join('')}</section></details>` : ''}
    <p class="tg-foot">Ada tugas yang belum tercantum atau keterangannya salah? <button type="button" class="link-btn" data-help onclick="toggleHelp(true)">Kabari lewat tombol Bantuan</button>. Tanda “sudah saya kerjakan” disimpan per perangkat, tanpa nama.</p>`;
}
function adminBar(nActive) {
  const T = C.TUGAS;
  if (!T.published) { // sub-web masih tertutup untuk taruna
    return `<div class="tg-adminbar tg-unpub"><span>🔒 <b>Sub-web Tugas belum diterbitkan.</b> Taruna belum bisa membuka halaman ini, dan tugas belum tampil di portal maupun Bahan Pelajaran. Siapkan dulu tugasnya, lalu terbitkan.</span>
      <span class="tg-adminbtns"><button class="btn small" type="button" data-act="new">＋ Catat tugas</button>
      <button class="btn primary small" type="button" data-act="publish">Terbitkan untuk taruna</button></span></div>`;
  }
  return `<div class="tg-adminbar"><span>🗂 <b>Tim Akademik</b>: catat tugas begitu dosen memberikannya, lalu ingatkan lagi mendekati tenggat. Semua tercatat di riwayat tiap tugas.
      <button type="button" class="link-btn" data-act="unpublish">Tutup sub-web Tugas sementara</button></span>
    <span class="tg-adminbtns"><button class="btn primary small" type="button" data-act="new">＋ Catat tugas</button>
    ${nActive ? `<button class="btn small" type="button" data-act="remind-all">🔔 Ingatkan semua tugas aktif (${nActive})</button>` : ''}</span></div>`;
}

function flashFromHash() {
  if (S.flashed) return;
  const m = location.hash.match(/^#t=(.+)$/);
  const el = m && document.getElementById('t-' + decodeURIComponent(m[1]));
  if (!el) return;
  S.flashed = true;
  el.classList.add('flash');
  setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
}

// ——— Aksi ———
function bind() {
  root.addEventListener('click', async e => {
    const b = e.target.closest('[data-act]');
    if (!b || b.type === 'checkbox') return;
    const id = b.closest('[data-id]')?.dataset.id, t = id && C.TUGAS.list.find(x => x.id === id);
    const act = b.dataset.act;
    if (act === 'mapel') { S.mapel = b.dataset.mapel; render(); return; }
    if (act === 'more' && t) { S.open.has(id) ? S.open.delete(id) : S.open.add(id); render(); return; }
    if (act === 'print') return printRecap();
    if (act === 'publish' || act === 'unpublish') return setPublished(act === 'publish');
    if (act === 'done' && t) return toggleDone(t, b);
    if (act === 'new') return openForm(null);
    if (act === 'edit' && t) return openForm(t);
    if (act === 'remind' && t) return openRemind([t], false);
    if (act === 'remind-all') return openRemind(C.TUGAS.list.filter(x => C.tugasIsActive(x) && inMapel(x)).sort(byDue), false);
    if (act === 'close' && t) {
      try { await C.apiPost('tugasClose', { id, closed: !t.closed }); await C.tugasLoad(); render(); C.toast(t.closed ? 'Tugas dibuka lagi' : 'Tugas ditutup', 'success'); }
      catch (err) { C.toast('Gagal: ' + err.message, 'error'); }
      return;
    }
    if (act === 'delete' && t) {
      if (!await C.askConfirm({ title: 'Hapus tugas ini?', text: `“${t.title}” beserta riwayat pengingatnya akan dihapus. Kalau tugasnya hanya sudah selesai, pakai “Tutup” supaya riwayatnya tetap ada.`, ok: 'Hapus', danger: true })) return;
      try { await C.apiPost('tugasDelete', { id }); await C.tugasLoad(); render(); C.toast('Tugas dihapus', 'success'); }
      catch (err) { C.toast('Gagal: ' + err.message, 'error'); }
    }
  });
  root.addEventListener('change', e => {
    if (e.target.dataset.act !== 'hide') return;
    S.hideDone = e.target.checked;
    try { localStorage.setItem('akpol_tugas_hide_done', S.hideDone ? '1' : '0'); } catch (err) { /* tanpa penyimpanan */ }
    render();
  });
  document.getElementById('tgSaveBtn').addEventListener('click', saveForm);
  document.getElementById('tgMapel').addEventListener('change', autoDosen);
  document.getElementById('tgRemindCopy').addEventListener('click', () => sendRemind('copy'));
  document.getElementById('tgRemindWa').addEventListener('click', () => sendRemind('wa'));
}

// Terbitkan / tutup sub-web Tugas untuk taruna
async function setPublished(on) {
  const n = C.TUGAS.list.filter(C.tugasIsActive).length;
  const ok = await C.askConfirm(on
    ? { title: 'Terbitkan sub-web Tugas?', text: `Semua taruna akan bisa membuka halaman Tugas${n ? ` dan melihat ${n} tugas aktif yang sudah dicatat` : ''}. Tugas juga tampil di portal dan di Bahan Pelajaran.`, ok: 'Terbitkan', pose: 'salute' }
    : { title: 'Tutup sub-web Tugas?', text: 'Taruna tidak bisa lagi membuka halaman Tugas sampai diterbitkan lagi. Catatan tugas dan riwayatnya tidak dihapus.', ok: 'Tutup sementara' });
  if (!ok) return;
  try { await C.apiPost('tugasPublish', { on }); await C.tugasLoad(); render(); C.toast(on ? 'Sub-web Tugas sudah terbit untuk taruna' : 'Sub-web Tugas ditutup untuk taruna', 'success'); }
  catch (err) { C.toast('Gagal: ' + err.message, 'error'); }
}

async function toggleDone(t, btn) {
  const want = !C.TUGAS.done.has(t.id);
  btn.disabled = true;
  try {
    const r = await C.apiPost('tugasDone', { visitor: C.visitor, id: t.id, done: want });
    want ? C.TUGAS.done.add(t.id) : C.TUGAS.done.delete(t.id);
    t.done = r.count;
    render();
    // lencana jumlah tugas di bilah sub-web ikut berubah
    if (typeof tugasBadge === 'function') tugasBadge(); // eslint-disable-line no-undef
    if (want) C.toast('Sip, ditandai sudah dikerjakan 💪', 'success');
  } catch (err) { btn.disabled = false; C.toast('Gagal menyimpan: ' + err.message, 'error'); }
}

// ——— Form admin ———
const F = id => document.getElementById(id);
let autoDosenValue = '';
function autoDosen() {
  const el = F('tgDosen');
  if (el.value && el.value !== autoDosenValue) return; // sudah diisi sendiri
  autoDosenValue = C.dosenFor(F('tgMapel').value);
  el.value = autoDosenValue;
}
function openForm(t) {
  S.editing = t ? t.id : null;
  const names = C.mapelNames();
  if (t && !names.some(n => C.sameMapel(n, t.mapel))) names.push(t.mapel);
  F('tgMapel').innerHTML = names.map(n => `<option${t && C.sameMapel(n, t.mapel) || !t && S.mapel && C.sameMapel(n, S.mapel) ? ' selected' : ''}>${C.esc(n)}</option>`).join('');
  F('tugasModalTitle').textContent = t ? 'Ubah tugas' : 'Catat tugas baru';
  F('tgSaveBtn').textContent = t ? 'Simpan perubahan' : 'Simpan & umumkan';
  F('tgTitle').value = t?.title || ''; F('tgDetail').value = t?.detail || ''; F('tgSession').value = t?.session || '';
  F('tgKelas').value = t ? t.kelas : 'Semua kelas'; F('tgGiven').value = t?.given || todayWib();
  F('tgDue').value = t?.due || ''; F('tgDueTime').value = t?.dueTime || ''; F('tgSubmit').value = t?.submit || ''; F('tgLink').value = t?.link || '';
  F('tgDosen').value = t?.dosen || ''; autoDosenValue = '';
  if (!t) autoDosen();
  F('tgErr').textContent = '';
  C.openModal('tugasModal', F('tgTitle'));
}
async function saveForm() {
  const btn = F('tgSaveBtn');
  const body = { id: S.editing || undefined, mapel: F('tgMapel').value, title: F('tgTitle').value, detail: F('tgDetail').value, session: F('tgSession').value, kelas: F('tgKelas').value,
    given: F('tgGiven').value, due: F('tgDue').value, dueTime: F('tgDueTime').value, submit: F('tgSubmit').value, link: F('tgLink').value.trim(), dosen: F('tgDosen').value };
  if (body.title.trim().length < 3) { F('tgErr').textContent = 'Isi judul tugasnya dulu'; F('tgTitle').focus(); return; }
  btn.disabled = true;
  try {
    const { id } = await C.apiPost('tugasSave', body);
    await C.tugasLoad();
    C.hideModal('tugasModal');
    render();
    const t = C.TUGAS.list.find(x => x.id === id);
    if (!S.editing && t && C.TUGAS.published) { C.toast('Tugas dicatat dan langsung tampil untuk taruna', 'success'); openRemind([t], true); }
    else if (!S.editing) C.toast('Tugas disimpan. Belum terlihat taruna sampai sub-web Tugas diterbitkan.', 'success');
    else C.toast('Perubahan disimpan', 'success');
  } catch (err) { F('tgErr').textContent = err.message; }
  finally { btn.disabled = false; }
}

// ——— Pengingat untuk grup WhatsApp ———
function remindText(list, announce) {
  const url = C.siteUrl.replace(/\/?$/, '/') + '?page=tugas';
  const dueShort = t => t.due ? C.tugasDate(t.due).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' }) + (t.dueTime ? ` pukul ${t.dueTime.replace(':', '.')} WIB` : '') : 'menyusul';
  const left = t => { const st = C.tugasState(t); return t.due && st.key !== 'late' ? ` (${st.label.toLowerCase()})` : ''; };
  if (list.length === 1) {
    const t = list[0];
    const detail = t.detail.length > 500 ? t.detail.slice(0, 500).trimEnd() + '…' : t.detail;
    const lines = [`📝 *${announce ? 'TUGAS BARU' : 'PENGINGAT TUGAS'} — ${t.mapel}*`, '', `*${t.title}*`];
    const meta = [t.session, t.kelas].filter(Boolean).join(' · ');
    if (meta) lines.push(meta);
    lines.push(`🗓 Tenggat: ${dueShort(t)}${left(t)}`);
    if (t.submit) lines.push(`📌 Dikumpulkan: ${t.submit}`);
    if (t.dosen) lines.push(`👤 Dosen: ${t.dosen}`);
    if (detail) lines.push('', detail);
    lines.push('', 'Instruksi lengkap & tandai kalau sudah dikerjakan:', `${url}#t=${t.id}`, '', '_Tim Akademik MS 60_');
    return lines.join('\n');
  }
  const today = new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' });
  return [`📝 *DAFTAR TUGAS AKTIF* — ${today}`, '',
    ...list.map((t, i) => `${i + 1}. *${t.mapel}* — ${t.title}\n    🗓 ${dueShort(t)}${left(t)}`),
    '', 'Instruksi lengkap & tandai yang sudah dikerjakan:', url, '', '_Tim Akademik MS 60_'].join('\n');
}
function openRemind(list, announce) {
  if (!list.length) return C.toast('Tidak ada tugas aktif untuk diingatkan', 'error');
  S.remind = { ids: list.map(t => t.id), announce };
  F('tugasRemindTitle').textContent = announce ? 'Umumkan ke grup WhatsApp' : list.length > 1 ? `Ingatkan ${list.length} tugas aktif` : 'Ingatkan lewat WhatsApp';
  F('tgRemindCopy').textContent = announce ? 'Salin teks' : 'Salin & catat pengingat';
  F('tgRemindHint').textContent = announce
    ? 'Tugas sudah tercatat dan tampil di web. Teks ini siap ditempel di grup batalyon atau grup kelas supaya semua langsung tahu.'
    : 'Teks ini siap ditempel di grup batalyon atau grup kelas. Setelah disalin, pengingat dicatat di riwayat tugas (terlihat juga oleh dosen).';
  F('tgRemindText').value = remindText(list, announce);
  C.openModal('tugasRemindModal', F('tgRemindCopy'));
}
async function copyText(text) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch (e) { /* cara lama di bawah */ }
  const ta = F('tgRemindText');
  ta.focus(); ta.select();
  try { return document.execCommand('copy'); } catch (e) { return false; }
}
async function sendRemind(how) {
  const text = F('tgRemindText').value;
  if (how === 'wa') window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
  else if (!await copyText(text)) { C.toast('Tidak bisa menyalin otomatis — blok teksnya lalu salin sendiri', 'error'); return; }
  try {
    if (!S.remind.announce) { await C.apiPost('tugasRemind', { ids: S.remind.ids, note: how === 'wa' ? 'lewat WhatsApp' : 'teks disalin untuk grup' }); await C.tugasLoad(); render(); }
    C.toast(how === 'wa' ? 'WhatsApp dibuka' + (S.remind.announce ? '' : ' — pengingat dicatat') : S.remind.announce ? 'Teks disalin — tempel di grup WhatsApp' : 'Teks disalin dan pengingat dicatat', 'success');
    C.hideModal('tugasRemindModal');
  } catch (err) { C.toast('Teks tersalin, tapi pengingat gagal dicatat: ' + err.message, 'error'); }
}

// ——— Rekap untuk dosen (cetak / simpan PDF) ———
function printRecap() {
  const { esc } = C;
  let el = document.getElementById('tugasPrint');
  if (!el) { el = document.createElement('div'); el.id = 'tugasPrint'; document.body.appendChild(el); }
  const list = C.TUGAS.list.filter(inMapel).sort((a, b) => a.mapel.localeCompare(b.mapel, 'id') || a.given.localeCompare(b.given));
  const day = ymd => C.tugasDate(ymd).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  el.innerHTML = `<h1>Rekap Tugas dan Pengingat</h1>
    <p>Tim Akademik Manggala Satya 60${S.mapel ? ' · Mapel ' + esc(S.mapel) : ''} · dicetak ${new Date().toLocaleString('id-ID', { dateStyle: 'long', timeStyle: 'short' })}</p>
    <table><thead><tr><th>No</th><th>Mapel</th><th>Tugas</th><th>Diberikan</th><th>Tenggat</th><th>Diumumkan ke taruna</th><th>Diingatkan lagi</th><th>Dibuka</th><th>Selesai</th></tr></thead>
    <tbody>${list.map((t, i) => {
      const rem = t.log.filter(l => l.kind === 'diingatkan');
      return `<tr><td>${i + 1}</td><td>${esc(t.mapel)}</td><td><b>${esc(t.title)}</b>${t.session ? '<br>' + esc(t.session) : ''}${t.closed ? '<br><i>ditutup</i>' : ''}</td><td>${day(t.given)}</td>
        <td>${t.due ? day(t.due) + (t.dueTime ? '<br>' + esc(t.dueTime.replace(':', '.')) + ' WIB' : '') : 'menyusul'}</td>
        <td>${t.announced ? fmtAt(t.announced) + '<br>oleh ' + esc(t.by) : 'belum diumumkan'}</td><td>${rem.length ? rem.length + '×<br>' + rem.map(l => fmtAt(l.at)).join('<br>') : '–'}</td><td>${t.seen}</td><td>${t.done}</td></tr>`;
    }).join('')}</tbody></table>
    <p class="note">“Dibuka” = jumlah perangkat taruna yang membuka halaman Tugas sejak tugas diumumkan. “Selesai” = jumlah perangkat yang menandai sudah mengerjakan (tanpa nama). Sumber: ${esc(C.siteUrl)}?page=tugas</p>`;
  document.body.classList.add('print-tugas');
  const done = () => { document.body.classList.remove('print-tugas'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
}

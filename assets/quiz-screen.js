async function quizPages(it) {
  if (quizTextCache.has(it.id)) return quizTextCache.get(it.id);
  const url = quizFileUrl(it);
  let pages = [];
  if (/\.(txt|md)$/i.test(it.name)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Materi tidak bisa dimuat');
    const t = await response.text();
    pages = t.slice(0, 200000).split(/\f|\n{3,}/);
  } else {
    const lib = await loadPdfJs();
    const task = lib.getDocument({ url, isEvalSupported: false });
    const doc = await task.promise;
    try {
      for (let n = 1; n <= Math.min(doc.numPages, 80); n++) pages.push(await pdfPageText(await doc.getPage(n)));
    } finally { task.destroy(); }
  }
  quizTextCache.set(it.id, pages);
  return pages;
}
const quizQuoteCache = new Map();
async function quizQuotedPage(file, page) {
  const url = quizFileUrl(file);
  if (!url || !Number.isInteger(page) || page < 1) return '';
  const cached = quizTextCache.get(file.id)?.[page - 1];
  if (cached !== undefined) return cached;
  if (/\.(txt|md)$/i.test(file.name)) return (await quizPages(file))[page - 1];
  const key = JSON.stringify([file.id, url, page]);
  if (!quizQuoteCache.has(key)) {
    const pending = (async () => {
      const lib = await loadPdfJs();
      const task = lib.getDocument({ url, isEvalSupported: false });
      try {
        const doc = await task.promise;
        return page <= doc.numPages ? await pdfPageText(await doc.getPage(page)) : '';
      } finally {
        await task.destroy();
      }
    })();
    quizQuoteCache.set(key, pending);
    pending.catch(() => quizQuoteCache.delete(key));
  }
  return quizQuoteCache.get(key);
}
function quizShow(html) {
  const body = document.getElementById('quizBody');
  body.innerHTML = html;
  for (const quote of body.querySelectorAll('.quiz-quote')) {
    const file = allItems.find(item => item.id === quote.dataset.file);
    const block = quote.querySelector('blockquote');
    quizQuotedPage(file, Number(quote.dataset.page)).then(text => {
      block.textContent = text?.trim() || 'Teks di halaman sumber tidak dapat dibaca.';
    }).catch(() => {
      block.textContent = 'Kutipan tidak bisa dimuat. Gunakan tautan Buka materi untuk melihat sumber.';
    });
  }
}
async function quizAiFetch(folderId) {
  if (!SERVER) return { ai: false, files: [] };
  try { return await apiCall(fetch('api/quiz?folder=' + encodeURIComponent(folderId), { cache: 'no-store' })); }
  catch (e) { console.warn('Kuis: soal AI tidak bisa dimuat', e); return { ai: false, files: [] }; }
}
// Apakah item berada di dalam folder (di level mana pun)
function quizInside(itemId, folderId) {
  let it = allItems.find(i => i.id === itemId);
  for (let guard = 0; it && guard < 50; guard++) { if (it.folder_id === folderId) return true; it = allItems.find(i => i.id === it.folder_id); }
  return false;
}
// Soal AI yang boleh dipakai di folder ini: file memang di dalam folder, dan menurut AI isinya cocok dengan mapelnya
function quizSetAi(files) {
  if (QUIZ.tentir) {
    const ids = new Set(quizFiles().map(f => f.id));
    QUIZ.ai = (files || []).filter(f => ids.has(f.id));
    return;
  }
  QUIZ.ai = (files || []).filter(f => QUIZ.folder && quizInside(f.id, QUIZ.folder.id) && (!QUIZ.onlyFile || f.id === QUIZ.onlyFile));
}
const quizAiUsable = () => QUIZ.ai.filter(f => f.subjectOk !== false);
const quizAiCount = () => quizAiUsable().reduce((n, f) => n + f.questions.length, 0);
// file yang dipakai kuis: semua file di folder, atau satu file saja (latihan dari pembaca PDF)
const quizFiles = () => quizSources(QUIZ.folder.id, { tentir: QUIZ.tentir }).filter(f => !QUIZ.onlyFile || f.id === QUIZ.onlyFile);
const quizAiMissing = () => QUIZ.folder ? quizFiles().filter(f => !QUIZ.ai.some(a => a.id === f.id)) : [];
// opts.fileId: kuis hanya dari satu file (tombol "Latihan" di pembaca PDF)
async function runQuiz(opts = {}) {
  const cur = opts.folder || currentPath[opts.tentir ? 0 : currentPath.length - 1];
  if (!cur || QUIZ.busy) return;
  QUIZ.folder = cur; QUIZ.docs = null; QUIZ.busy = true;
  QUIZ.onlyFile = opts.fileId || null;
  QUIZ.tentir = !!opts.tentir;
  document.getElementById('quizTitle').textContent = opts.title || (QUIZ.tentir ? `Kuis Tentir · ${cur.name}` : cur.name);
  const ov = document.getElementById('quizOverlay');
  ov.hidden = false;
  document.body.style.overflow = 'hidden';
  try {
    quizShow(stateCard('study', 'Kentung sedang menyiapkan kuis…', 'Sebentar ya'));
    const token = ++QUIZ.token;
    const ai = await quizAiFetch(cur.id);
    if (token !== QUIZ.token || QUIZ.folder !== cur) return; // kuis folder lain sudah dibuka
    QUIZ.aiOn = !!ai.ai; QUIZ.essayOn = !!(ai.essayAi ?? ai.ai); QUIZ.aiName = ai.aiName || 'AI'; quizSetAi(ai.files);
    // Di server dengan AI aktif: kuis HANYA memakai soal AI (NotebookLM). Soal otomatis & bank soal lama tidak dipakai.
    QUIZ.aiOnly = SERVER && QUIZ.aiOn;
    QUIZ.bank = QUIZ.aiOnly || QUIZ.onlyFile || QUIZ.tentir ? null : await quizLoadBank(cur);
    // Soal AI sudah cukup → tidak perlu membaca semua PDF (jauh lebih cepat, terutama di HP)
    QUIZ.mode = quizModeSaved();
    quizModeTabs();
    if (!QUIZ.aiOnly && quizAiCount() + (QUIZ.bank?.mcq?.length || 0) < 10 && QUIZ.mode !== 'essay') await quizReadDocs(ov);
    if (ov.hidden) return;
    await quizStartMode();
  } catch (e) {
    quizShow(stateCard('cry', 'Kuis gagal disiapkan', esc(e.message), '<button class="btn" onclick="closeQuiz()">Tutup</button>'));
  } finally { QUIZ.busy = false; }
}
// Baca teks file yang belum punya soal AI (untuk soal otomatis tanpa AI)
async function quizReadDocs(ov) {
  const files = quizFiles().filter(f => !QUIZ.ai.some(a => a.id === f.id && (a.questions.length || a.subjectOk === false)));
  const docs = [];
  QUIZ.failed = [];
  for (let k = 0; k < files.length; k++) {
    if (ov.hidden) return;
    quizShow(stateCard('study', 'Kentung sedang membaca materi…', `Menyiapkan soal dari ${files.length} file (${k + 1}/${files.length})<br><small>${esc(files[k].name)}</small>`));
    try { docs.push({ id: files[k].id, name: files[k].name, pages: await quizPages(files[k]) }); }
    catch (e) { console.warn('Kuis: tidak bisa membaca', files[k].name, e); QUIZ.failed.push({ name: files[k].name, error: String(e && e.message || e).slice(0, 120) }); }
  }
  QUIZ.docs = docs;
}
// Baris khusus admin: aktifkan / buat soal AI untuk file yang belum punya
function quizAdminBar() {
  if (!SERVER || !isAdmin || !QUIZ.folder) return '';
  if (!QUIZ.aiOn) return `<div class="quiz-admin">✨ <span>Soal AI belum aktif. Isi <code>USEAPI_TOKEN</code> (NotebookLM) atau <code>ANTHROPIC_API_KEY</code> (Claude) di <code>server/.env</code>, lalu jalankan ulang server.</span></div>`;
  const wrong = QUIZ.ai.filter(f => f.subjectOk === false);
  const warn = wrong.length ? `<div class="quiz-admin quiz-warn">⚠️ <span>Menurut AI, isi file berikut <b>bukan materi ${esc(QUIZ.folder.name)}</b>, jadi soalnya tidak dipakai di kuis ini. Pindahkan file ke mapel yang benar, soalnya ikut pindah:<br>${wrong.map(f => `• ${esc(f.name)}${f.subject ? ` <small>(lebih cocok: ${esc(f.subject)})</small>` : ''}`).join('<br>')}</span></div>` : '';
  return warn + quizAdminBarMain();
}
function quizAdminBarMain() {
  const miss = quizAiMissing().length;
  const all = `<button class="btn small" type="button" onclick="quizRebuildAll()" title="Buat soal untuk semua file di semua mapel yang belum punya soal">🔄 Semua mapel</button>`;
  if (miss) return `<div class="quiz-admin">✨ <span><b>${miss}</b> file belum punya soal AI.</span><button class="btn small gold" type="button" onclick="quizMakeAi('missing')">Buat soal AI</button>${all}</div>`;
  return `<div class="quiz-admin">✨ <span>Bank soal AI folder ini: <b>${quizAiCount()}</b> soal${quizUnseenCount() ? ` · <b>${quizUnseenCount()}</b> belum pernah kamu kerjakan` : ''}.</span><button class="btn small gold" type="button" onclick="quizMakeAi('more')">Tambah soal AI baru</button>${all}</div>`;
}
// Soal yang sudah pernah dikerjakan (per browser) → kuis berikutnya mendahulukan soal yang belum
const quizSeenKey = () => 'akpol_quiz_seen_' + (QUIZ.folder && QUIZ.folder.id);
function quizHash(t) { let h = 5381; for (const c of String(t)) h = (h * 33 + c.codePointAt(0)) >>> 0; return h.toString(36); }
const quizSeen = () => new Set(store(quizSeenKey(), []));
const quizUnseenCount = () => { const seen = quizSeen(); return quizAiUsable().reduce((n, f) => n + f.questions.filter(q => !seen.has(quizHash(q.question))).length, 0); };
function quizMarkSeen(q) {
  if (!q || !q.key) return;
  const seen = store(quizSeenKey(), []);
  if (!seen.includes(q.key)) { seen.push(q.key); storeSet(quizSeenKey(), seen.slice(-3000)); }
}
// mode 'missing': file yang belum punya soal AI · 'more': tambah soal BARU untuk semua file (disimpan ke bank soal)
async function quizMakeAi(mode = 'missing', list = null) {
  if (QUIZ.busy || !QUIZ.folder) return;
  const ov = document.getElementById('quizOverlay');
  const more = mode === 'more';
  const files = list || (more ? quizFiles().filter(f => !QUIZ.ai.some(a => a.id === f.id && (!a.questions.length || a.subjectOk === false))) : quizAiMissing());
  const errors = [];
  let made = 0;
  QUIZ.busy = true;
  try {
    for (let k = 0; k < files.length && !ov.hidden; k++) {
      const f = files[k];
      quizShow(stateCard('study', more ? `${QUIZ.aiName} sedang menambah soal baru…` : `${QUIZ.aiName} sedang menyusun soal…`, `File ${k + 1} dari ${files.length}<br><small>${esc(f.name)}</small><br><small>${QUIZ.aiName === 'NotebookLM' ? '± 1–3' : '± 1'} menit per file. Jangan tutup halaman ini.</small>`));
      try {
        const pages = await quizPages(f);
        const r = await apiCall(fetch('api/quiz', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: f.id, pages, more }) }));
        made += r.added ?? r.count ?? 0;
        if (!QUIZ.ai.some(a => a.id === f.id)) QUIZ.ai.push({ id: f.id, name: f.name, questions: [] }); // tanda sudah diproses; isi lengkap dimuat ulang di bawah
        if (r.full) errors.push({ name: f.name, error: `Bank soal file ini sudah penuh (${r.count} soal)` });
        else if (!r.added && !r.count) errors.push({ name: f.name, error: r.reason || r.skipped || 'Tidak ada isi materi yang bisa dijadikan soal' });
        else if (more && !r.added) errors.push({ name: f.name, error: r.reason || 'Tidak ada soal baru yang berbeda dari soal lama' });
      } catch (e) {
        errors.push({ name: f.name, error: e.message });
        if (e.status === 400 && /USEAPI_TOKEN|ANTHROPIC_API_KEY/.test(e.message) || e.status === 401 || /Batas pemakaian|keluar \(signed out\)|ditolak useapi/.test(e.message)) break; // percuma lanjut
      }
    }
    const ai = await quizAiFetch(QUIZ.folder.id);
    QUIZ.aiOn = !!ai.ai; QUIZ.essayOn = !!(ai.essayAi ?? ai.ai); QUIZ.aiName = ai.aiName || 'AI'; quizSetAi(ai.files);
  } finally { QUIZ.busy = false; }
  if (ov.hidden) return;
  if (errors.length) {
    quizShow(stateCard(made ? 'thumbs' : 'think', made ? `${made} soal AI baru tersimpan` : 'Belum ada soal AI baru',
      `<ul class="quiz-diag">${errors.map(x => `<li>${esc(x.name)} — <b>${esc(x.error)}</b></li>`).join('')}</ul>`,
      '<button class="btn primary" type="button" onclick="newQuizRound()">Mulai kuis</button>'));
  } else {
    toast(`${made} soal AI baru tersimpan`, 'success');
    await newQuizRound();
  }
}
// Admin: buat soal untuk SEMUA mapel sekaligus (file yang belum punya soal). Bisa dihentikan & dilanjutkan kapan saja:
// file yang sudah punya soal dilewati.
async function quizRebuildAll() {
  if (QUIZ.busy || !QUIZ.folder) return;
  QUIZ.busy = true;
  let files = [];
  try {
    quizShow(stateCard('study', 'Mengumpulkan materi semua mapel…', 'Sebentar ya'));
    const seen = new Set();
    for (const top of allItems.filter(i => i.is_folder && !i.folder_id)) {
      const ai = await quizAiFetch(top.id);
      const have = new Set((ai.files || []).map(f => f.id));
      for (const f of quizSources(top.id)) if (!seen.has(f.id) && !have.has(f.id)) { seen.add(f.id); files.push(f); }
    }
  } finally { QUIZ.busy = false; }
  if (!files.length) { toast('Semua file sudah punya soal AI', 'success'); return newQuizRound(); }
  const mins = Math.round(files.length * 2);
  if (!confirm(`${files.length} file di semua mapel belum punya soal.\nPerkiraan waktu ± ${mins} menit (${QUIZ.aiName}). Halaman ini harus tetap terbuka.\nBisa dihentikan dengan menutup kuis, lalu dilanjutkan nanti.\n\nMulai sekarang?`)) return newQuizRound();
  await quizMakeAi('missing', files);
}
// Pembahasan singkat seperti NotebookLM: buang "Petunjuk: …", paling banyak 2 kalimat / ± 240 huruf
function quizShort(t, max = 240) {
  const s = String(t || '').replace(/\s*Petunjuk:.*$/s, '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  let out = '';
  for (const x of (s.match(/[^.!?]+[.!?]+(\s|$)/g) || []).slice(0, 2)) { if ((out + x).trim().length > max) break; out += x; }
  return out.trim() || s.slice(0, max).replace(/\s+\S*$/, '') + '…';
}
function quizShuffle(a) { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
// Soal pilihan ganda untuk satu putaran: soal AI dulu (yang belum pernah dikerjakan didahulukan), kekurangannya soal otomatis
async function quizMcqList(COUNT) {
  // 1) soal AI (diacak, pilihan juga diacak)
  // soal yang belum pernah dikerjakan didahulukan (termasuk soal baru yang baru ditambahkan admin)
  const seen = quizSeen();
  const pool = [
    ...quizAiUsable().flatMap(f => f.questions.map(q => ({ ...q, file: f, key: quizHash(q.question) }))),
    ...(QUIZ.bank?.mcq || []).map(q => ({ ...q, bank: true, key: quizHash(q.question) })),
  ];
  const ordered = [...quizShuffle(pool.filter(q => !seen.has(q.key))), ...quizShuffle(pool.filter(q => seen.has(q.key)))];
  const aiQs = ordered.slice(0, COUNT).map(q => {
    const order = quizShuffle(q.options.map((_, k) => k));
    return { type: q.bank ? 'bank' : 'ai', key: q.key, raw: q.question, prompt: esc(q.question), options: order.map(k => q.options[k]), answer: order.indexOf(q.answer),
      explain: quizShort(q.explanation), why: Array.isArray(q.why) && q.why.length === q.options.length ? order.map(k => quizShort(q.why[k])) : null, source: q.bank ? { bank: true, name: QUIZ.bank.source } : { id: q.file.id, name: q.file.name, page: q.page } };
  });
  // 2) kekurangannya diisi soal otomatis dari file yang belum punya soal AI
  if (QUIZ.aiOnly) return aiQs;
  if (aiQs.length < COUNT && !QUIZ.docs) await quizReadDocs(document.getElementById('quizOverlay'));
  let auto = [];
  if (aiQs.length < COUNT) {
    const { buildQuiz } = await import(new URL('assets/quiz.mjs?v=6', location.href).href);
    const withAi = new Set(QUIZ.ai.filter(f => f.questions.length || f.subjectOk === false).map(f => f.id));
    auto = buildQuiz((QUIZ.docs || []).filter(d => !withAi.has(d.id)), { count: COUNT - aiQs.length });
  }
  return [...aiQs, ...auto];
}
async function newQuizRound() {
  const COUNT = quizCount() === 'all' ? Infinity : quizCount();
  const list = await quizMcqList(COUNT);
  QUIZ.qs = quizShuffle(list);
  QUIZ.i = 0; QUIZ.picks = [];
  if (QUIZ.qs.length < 3 && QUIZ.aiOnly) {
    quizShow(quizAdminBar() + stateCard('study', `Soal ${esc(QUIZ.aiName)} belum ada`,
      isAdmin ? 'Tekan <b>Buat soal AI</b> (folder ini) atau <b>🔄 Semua mapel</b> di atas untuk membuat soal.'
        : 'Soal kuis untuk materi ini sedang disiapkan admin. Coba lagi nanti ya.',
      '<button class="btn" onclick="closeQuiz()">Tutup</button>'));
    return;
  }
  if (QUIZ.qs.length < 3) {
    // Jelaskan sebabnya: file mana yang terbaca dan berapa banyak teks di dalamnya (PDF hasil scan = hampir tanpa teks)
    const docs = QUIZ.docs || [];
    const per = docs.map(d => ({ name: d.name, pages: d.pages.length, chars: d.pages.join('').replace(/\s+/g, '').length }));
    const rows = per.map(d => `<li>${esc(d.name)} — ${d.pages} hal., ${d.chars < 40 * d.pages ? '<b>hampir tanpa teks (kemungkinan hasil scan)</b>' : d.chars.toLocaleString('id-ID') + ' huruf'}</li>`).join('')
      + (QUIZ.failed || []).map(f => `<li>${esc(f.name)} — <b>gagal dibaca</b>${f.error ? ` <small>(${esc(f.error)})</small>` : ''}</li>`).join('');
    quizShow(quizAdminBar() + stateCard('think', 'Materinya belum cukup untuk kuis',
      'Kuis dibuat dari teks file PDF, PowerPoint dan Word di folder ini. Video, gambar dan PDF hasil scan (tanpa teks) belum bisa dipakai.'
      + (rows ? `<ul class="quiz-diag">${rows}</ul>` : ''),
      '<button class="btn" onclick="closeQuiz()">Tutup</button>'));
    return;
  }
  renderQuizQuestion();
}
// Satu soal. Soal yang sudah dijawab ditampilkan lagi lengkap dengan pembahasannya (bisa mundur / maju).
function renderQuizQuestion() {
  const q = QUIZ.qs[QUIZ.i], n = QUIZ.qs.length, pick = QUIZ.picks[QUIZ.i], answered = pick !== undefined;
  const done = QUIZ.picks.filter(x => x !== undefined).length, last = QUIZ.i === n - 1;
  const optCls = k => !answered ? '' : k === q.answer ? ' right' : k === pick ? ' wrong' : '';
  let fb = '';
  if (answered) {
    const ok = pick === q.answer;
    fb = `<div class="quiz-feedback ${ok ? 'ok' : 'no'}" id="quizFb">
      <p class="quiz-verdict">${ok ? '✅ Benar!' : '❌ Kurang tepat.'}</p>
      ${!ok && q.why?.[pick] ? `<p class="quiz-explain">${esc(q.why[pick])}</p>` : ''}
      ${ok ? (q.explain ? `<p class="quiz-explain">💡 ${esc(q.explain)}</p>` : '')
        : `<p class="quiz-explain">Jawaban benar: <b>${esc(q.options[q.answer])}</b>${q.explain ? ` — ${esc(q.explain)}` : ''}</p>`}
      ${quizQuoteHtml(q.source)}
      <p class="quiz-source">${quizSrcHtml(q.source)}
        ${SERVER && isAdmin && q.type === 'ai' && !q.removed ? '<button class="link-btn" type="button" onclick="quizRemoveQuestion()">🗑 Hapus soal ini</button>' : ''}
        ${q.removed ? '<small>(soal sudah dihapus dari bank soal)</small>' : ''}</p>
    </div>`;
  }
  quizShow(`${QUIZ.i === 0 && !answered ? quizAdminBar() + quizToolbar() : ''}
    <div class="quiz-progress"><span>Soal ${QUIZ.i + 1} dari ${n}</span><div class="quiz-bar"><i style="width:${(done / n) * 100}%"></i></div></div>
    <div class="quiz-q">${q.prompt}</div>
    <div class="quiz-opts">${q.options.map((o, k) => `<button class="quiz-opt${optCls(k)}" type="button" data-k="${k}" onclick="quizPick(${k})"${answered ? ' disabled' : ''}><span class="quiz-key">${'ABCDE'[k]}</span><span class="quiz-text">${esc(o)}</span></button>`).join('')}</div>
    ${fb}
    <div class="quiz-nav">
      ${QUIZ.i > 0 ? '<button class="btn" type="button" onclick="quizPrev()">← Sebelumnya</button>' : '<span></span>'}
      ${answered ? `<button class="btn primary" type="button" id="quizNext" onclick="quizNext()">${last ? 'Lihat hasil' : 'Berikutnya →'}</button>` : ''}
    </div>`);
  (answered ? document.getElementById('quizNext') : document.querySelector('.quiz-opt'))?.focus({ preventScroll: true });
}
function quizPick(k) {
  const q = QUIZ.qs[QUIZ.i];
  if (QUIZ.picks[QUIZ.i] !== undefined || !q) return;
  QUIZ.picks[QUIZ.i] = k;
  quizMarkSeen(q);
  renderQuizQuestion();
}
// "Binmas › PPT › file.pptx": terlihat jelas bila sebuah file tersimpan di mapel yang salah
// Jumlah soal per kuis (disimpan per browser): 10, 20, 50 atau semua soal
const quizCount = () => { const v = store('akpol_quiz_count', 10); return v === 'all' ? 'all' : Number(v) || 10; };
function quizSetCount(v) { storeSet('akpol_quiz_count', v === 'all' ? 'all' : Number(v)); newQuizRound(); }
function quizToolbar() {
  const total = quizAiCount() + (QUIZ.bank?.mcq?.length || 0);
  if (!total) return '';
  const c = quizCount();
  const opt = (v, label) => `<option value="${v}"${String(c) === String(v) ? ' selected' : ''}>${label}</option>`;
  return `<div class="quiz-toolbar">
    <label>Jumlah soal <select onchange="quizSetCount(this.value)">${opt(10, '10')}${opt(20, '20')}${opt(50, '50')}${opt('all', `Semua (${total})`)}</select></label>
    <button class="btn small" type="button" onclick="quizBank()">📚 Lihat semua soal (${total})</button>
  </div>`;
}
// Bank soal: semua soal AI di folder ini, lengkap dengan kunci jawaban dan pembahasan
function quizBank(filter = '') {
  const files = quizAiUsable().filter(f => f.questions.length);
  if (QUIZ.bank?.mcq?.length) files.unshift({ bank: true, name: QUIZ.bank.source, questions: QUIZ.bank.mcq });
  const f = String(filter).toLowerCase();
  let n = 0;
  const body = files.map(file => {
    const qs = file.questions.filter(q => !f || (q.question + ' ' + q.options.join(' ') + ' ' + (q.explanation || '')).toLowerCase().includes(f));
    if (!qs.length) return '';
    return `<section class="bank-file"><h4>📄 ${esc(file.bank ? file.name : quizSourcePath({ id: file.id, name: file.name }))} <small>(${qs.length} soal)</small></h4><ol start="${n + 1}">${qs.map(q => {
      n++;
      return `<li class="bank-q"><div class="bank-question">${esc(q.question)}</div>
        <ul class="bank-opts">${q.options.map((o, k) => `<li class="${k === q.answer ? 'right' : ''}"><b>${'ABCDE'[k]}.</b> ${esc(o)}${k === q.answer ? ' ✅' : ''}</li>`).join('')}</ul>
        ${q.explanation ? `<div class="bank-explain">💡 ${esc(quizShort(q.explanation))}</div>` : ''}
        ${file.bank ? '' : `<small class="bank-src">hal. ${q.page} · <button class="link-btn" type="button" onclick="openViewer('${file.id}')">Buka materi</button>${SERVER && isAdmin ? ` · <button class="link-btn" type="button" onclick="quizBankRemove('${file.id}', '${quizHash(q.question)}')">🗑 Hapus</button>` : ''}</small>`}</li>`;
    }).join('')}</ol></section>`;
  }).join('');
  quizShow(`<div class="quiz-bank">
    <div class="bank-head"><button class="btn small" type="button" onclick="newQuizRound()">← Kembali ke kuis</button>
      <input type="search" class="bank-search" placeholder="Cari soal…" value="${esc(filter)}" oninput="quizBankSearch(this.value)"></div>
    <p class="bank-count">${n} soal${f ? ' cocok' : ''} di <b>${esc(QUIZ.folder.name)}</b></p>
    ${body || '<p>Tidak ada soal yang cocok.</p>'}
  </div>`);
}
let quizBankTimer = null;
function quizBankSearch(v) {
  clearTimeout(quizBankTimer);
  quizBankTimer = setTimeout(() => {
    quizBank(v);
    const el = document.querySelector('.bank-search');
    if (el) { el.focus(); el.setSelectionRange(v.length, v.length); }
  }, 250);
}
async function quizBankRemove(fileId, hash) {
  const file = QUIZ.ai.find(a => a.id === fileId);
  const q = file && file.questions.find(x => quizHash(x.question) === hash);
  if (!q || !confirm('Hapus soal ini dari bank soal?')) return;
  try {
    await apiCall(fetch('api/quiz/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: fileId, question: q.question }) }));
    file.questions = file.questions.filter(x => x !== q);
    toast('Soal dihapus dari bank soal', 'success');
    quizBank(document.querySelector('.bank-search')?.value || '');
  } catch (e) { toast(e.message, 'error'); }
}
function quizSourcePath(src) {
  const it = allItems.find(i => i.id === src.id);
  return it && it.folder_id ? folderPathName(it.folder_id) + ' › ' + src.name : src.name;
}
async function quizRemoveQuestion() {
  const q = QUIZ.qs[QUIZ.i];
  if (!q || q.type !== 'ai' || q.removed) return;
  if (!confirm('Hapus soal ini dari bank soal? Soal tidak akan muncul lagi di kuis.')) return;
  try {
    await apiCall(fetch('api/quiz/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: q.source.id, question: q.raw }) }));
    q.removed = true;
    const f = QUIZ.ai.find(a => a.id === q.source.id);
    if (f) f.questions = f.questions.filter(x => x.question !== q.raw);
    toast('Soal dihapus dari bank soal', 'success');
    renderQuizQuestion();
  } catch (e) { toast(e.message, 'error'); }
}
function quizPrev() {
  if (QUIZ.mode === 'essay') return essayGo(-1);
  if (QUIZ.mode === 'match') return;
  if (QUIZ.i > 0) { QUIZ.i--; renderQuizQuestion(); }
}
function quizNext() {
  if (QUIZ.mode === 'essay') return essayGo(1);
  if (QUIZ.mode === 'match') return;
  if (QUIZ.picks[QUIZ.i] === undefined) return;
  if (QUIZ.i < QUIZ.qs.length - 1) { QUIZ.i++; renderQuizQuestion(); return; }
  quizResult();
}
// Buka lagi soal pertama untuk membaca pembahasan semua soal (tombol ← / → untuk berpindah)
function quizReview(i = 0) { QUIZ.i = i; renderQuizQuestion(); }
function quizResult() {
  const n = QUIZ.qs.length, score = QUIZ.qs.filter((q, i) => QUIZ.picks[i] === q.answer).length, pct = Math.round(score / n * 100);
  const key = 'akpol_quiz_best_' + QUIZ.folder.id;
  const best = Math.max(pct, store(key, 0));
  storeSet(key, best);
  const [pose, title] = pct >= 80 ? ['laugh', 'Mantap, Sersan!'] : pct >= 60 ? ['thumbs', 'Bagus, tinggal sedikit lagi!'] : ['think', 'Ayo pelajari lagi materinya!'];
  quizShow(`<div class="quiz-result">
      ${kentung(pose, 130, 'k-pop')}
      <h3>${title}</h3>
      <p class="quiz-score"><b>${score}</b> dari ${n} benar · nilai <b>${pct}</b></p>
      <p class="quiz-best">Nilai terbaik di folder ini: <b>${best}</b></p>
      ${quizAdminBar()}${quizToolbar()}
      <div class="quiz-actions"><button class="btn primary" type="button" onclick="newQuizRound()">🔄 Kuis lagi</button><button class="btn" type="button" onclick="quizReview()">📖 Lihat pembahasan</button><button class="btn" type="button" onclick="quizBank()">📚 Semua soal</button><button class="btn" type="button" onclick="closeQuiz()">Selesai</button></div>
      <details class="quiz-review"><summary>Tinjau jawaban</summary><ol>${QUIZ.qs.map((q, i) => {
        const ok = QUIZ.picks[i] === q.answer;
        return `<li class="${ok ? 'ok' : 'no'}"><div>${q.prompt}</div><div>${ok ? '✅' : '❌'} Jawabanmu: ${esc(q.options[QUIZ.picks[i]] ?? '-')}${ok ? '' : ` · Benar: <b>${esc(q.options[q.answer])}</b>`}</div>${q.explain ? `<div class="quiz-review-explain">💡 ${esc(q.explain)}</div>` : ''}<small>${quizSrcHtml(q.source, false)} · <button class="link-btn" type="button" onclick="quizReview(${i})">Buka soal ini</button></small></li>`;
      }).join('')}</ol></details>
    </div>`);
}
// ——— Jenis soal: Pilihan ganda / Menjodohkan / Essay (pilihan terakhir diingat di perangkat ini) ———
const QUIZ_MODES = ['mcq', 'match', 'essay'];
function quizModeSaved() { const m = store('akpol_quiz_mode', 'mcq'); return QUIZ_MODES.includes(m) && (SERVER || m !== 'essay') ? m : 'mcq'; }
function quizModeTabs() {
  document.querySelectorAll('#quizModes [data-mode]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.mode === QUIZ.mode)));
}
async function quizSetMode(m) {
  if (QUIZ.busy || !QUIZ_MODES.includes(m) || !QUIZ.folder) return;
  QUIZ.mode = m; storeSet('akpol_quiz_mode', m); quizModeTabs();
  QUIZ.busy = true;
  try { await quizStartMode(); } catch (e) { quizShow(stateCard('cry', 'Kuis gagal disiapkan', esc(e.message), '<button class="btn" onclick="closeQuiz()">Tutup</button>')); }
  finally { QUIZ.busy = false; }
}
function quizStartMode() { return QUIZ.mode === 'match' ? newMatchRound() : QUIZ.mode === 'essay' ? newEssayRound() : newQuizRound(); }

// ——— Menjodohkan: pernyataan di kiri, jawaban (a, b, c, …) di kanan, seperti soal ujian ———
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
async function newMatchRound() {
  quizShow(stateCard('study', 'Menyiapkan soal menjodohkan…', 'Sebentar ya'));
  const n = quizCount() === 'all' ? 15 : Math.min(15, quizCount());
  const set = QUIZ.bank?.match?.length ? QUIZ.bank.match[Math.floor(Math.random() * QUIZ.bank.match.length)] : null;
  let m;
  if (set) { // soal menjodohkan dari tentir: pilihan jawaban tetap urut huruf seperti di kertas ujian, nomor soal diacak
    const src = { bank: true, name: QUIZ.bank.source };
    m = { right: set.options, pairs: quizShuffle(set.items).map(it => ({ q: { prompt: esc(it.statement), key: quizHash(it.statement), source: src }, answer: set.options[it.answer], right: it.answer })) };
  } else {
    const pool = await quizMcqList(60);
    const { buildMatching } = await import(new URL('assets/quiz.mjs?v=6', location.href).href);
    m = buildMatching(pool, { count: n });
  }
  if (m.pairs.length < 4) {
    quizShow(quizAdminBar() + stateCard('think', 'Soalnya belum cukup untuk menjodohkan',
      'Menjodohkan dibuat dari bank soal pilihan ganda mapel ini (minimal 4 soal dengan jawaban berbeda). Coba mode Pilihan ganda dulu, atau minta admin menambah soal.',
      '<button class="btn" onclick="quizSetMode(\'mcq\')">Pilihan ganda</button>'));
    return;
  }
  QUIZ.match = { ...m, picks: [], checked: false };
  renderMatch();
}
function renderMatch() {
  const M = QUIZ.match, n = M.pairs.length;
  const answered = M.picks.filter(x => x !== undefined && x !== '').length;
  const score = M.checked ? M.pairs.filter((p, i) => M.picks[i] === p.right).length : 0;
  const short = t => t.length > 46 ? t.slice(0, 44) + '…' : t;
  const left = M.pairs.map((p, i) => {
    const pick = M.picks[i], ok = pick === p.right;
    const fb = !M.checked ? '' : `<div class="match-fb ${ok ? 'ok' : 'no'}">${ok ? '✅ Benar' : `❌ Jawaban: <b>${LETTERS[p.right]}. ${esc(p.answer)}</b>`}
        ${p.q.explain ? `<div class="quiz-explain">💡 ${esc(p.q.explain)}</div>` : ''}
        ${quizQuoteHtml(p.q.source)}
        ${p.q.source ? `<small>${quizSrcHtml(p.q.source)}</small>` : ''}</div>`;
    return `<li class="match-item${M.checked ? (ok ? ' ok' : ' no') : ''}">
      <div class="match-row"><span class="match-n">${i + 1}.</span><div class="match-q">${p.q.prompt}</div>
        <select class="match-sel" aria-label="Jawaban nomor ${i + 1}" onchange="matchPick(${i}, this.value)"${M.checked ? ' disabled' : ''}>
          <option value="">–</option>${M.right.map((t, j) => `<option value="${j}"${pick === j ? ' selected' : ''}>${LETTERS[j]}. ${esc(short(t))}</option>`).join('')}
        </select></div>${fb}</li>`;
  }).join('');
  const right = M.right.map((t, j) => {
    const usedBy = M.picks.findIndex(x => x === j);
    return `<li${usedBy >= 0 ? ' class="used"' : ''}><b>${LETTERS[j]}.</b> <span>${esc(t)}</span>${usedBy >= 0 ? `<small>→ no. ${usedBy + 1}</small>` : ''}</li>`;
  }).join('');
  let result = '';
  if (M.checked) {
    const pct = Math.round(score / n * 100);
    const key = 'akpol_match_best_' + QUIZ.folder.id;
    const best = Math.max(pct, store(key, 0)); storeSet(key, best);
    result = `<div class="quiz-result match-result">${kentung(pct >= 80 ? 'laugh' : pct >= 60 ? 'thumbs' : 'think', 96, 'k-pop')}
      <p class="quiz-score"><b>${score}</b> dari ${n} benar · nilai <b>${pct}</b></p><p class="quiz-best">Nilai terbaik menjodohkan di folder ini: <b>${best}</b></p></div>`;
  }
  quizShow(`${result}
    <p class="match-help">Jodohkan pernyataan di kiri dengan jawaban yang benar di kanan: pilih hurufnya.</p>
    <div class="match">
      <ol class="match-left">${left}</ol>
      <aside class="match-right" aria-label="Pilihan jawaban"><h4>Pilihan jawaban</h4><ul>${right}</ul></aside>
    </div>
    <div class="quiz-nav">
      ${M.checked ? '<button class="btn" type="button" onclick="closeQuiz()">Selesai</button><button class="btn primary" type="button" onclick="newMatchRound()">🔄 Jodohkan lagi</button>'
        : `<span class="match-count">${answered} dari ${n} dijawab</span><button class="btn primary" type="button" onclick="matchCheck()">Periksa jawaban</button>`}
    </div>`);
}
function matchPick(i, v) {
  const M = QUIZ.match;
  if (!M || M.checked) return;
  M.picks[i] = v === '' ? undefined : Number(v);
  const y = document.getElementById('quizOverlay').scrollTop;
  renderMatch();
  document.getElementById('quizOverlay').scrollTop = y;
  document.querySelectorAll('.match-sel')[i]?.focus({ preventScroll: true });
}
function matchCheck() {
  const M = QUIZ.match;
  if (!M || M.checked) return;
  const empty = M.pairs.length - M.picks.filter(x => x !== undefined).length;
  if (empty && !confirm(`${empty} nomor belum dijawab. Tetap periksa?`)) return;
  M.checked = true;
  M.pairs.forEach(p => p.q.key && quizMarkSeen(p.q));
  renderMatch();
  document.getElementById('quizOverlay').scrollTo({ top: 0, behavior: 'smooth' });
}

// ——— Essay: tulis jawaban, lalu bandingkan dengan kunci jawaban dan poin penilaian ———
const essaySeenKey = () => 'akpol_essay_seen_' + (QUIZ.folder && QUIZ.folder.id);
const essayPool = () => [
  ...quizAiUsable().flatMap(f => (f.essays || []).map(e => ({ ...e, file: f, key: quizHash(e.question) }))),
  ...(QUIZ.bank?.essays || []).map(e => ({ ...e, bank: true, key: quizHash(e.question) })),
];
// Kunci jawaban: judul bagian ("1. Analisis masalah", "Kesimpulan") dan "Inti jawaban" ditebalkan
const essayAnswerHtml = t => String(t).split('\n').map(l => /^(\d\. [A-Z].*|Kesimpulan)$/.test(l) ? `<b class="essay-h">${esc(l)}</b>`
  : l.startsWith('Inti jawaban:') ? `<b>Inti jawaban:</b>${esc(l.slice(13))}` : esc(l)).join('\n');
function essayAdminBar() {
  if (!SERVER || !isAdmin || !QUIZ.folder) return '';
  if (!QUIZ.essayOn) return `<div class="quiz-admin">✨ <span>Soal essay AI butuh Claude. Isi <code>ANTHROPIC_API_KEY</code> di <code>server/.env</code>, lalu jalankan ulang server.</span></div>`;
  const n = essayPool().length;
  return `<div class="quiz-admin">✨ <span>${n ? `${n} soal essay tersimpan untuk folder ini.` : 'Belum ada soal essay untuk folder ini.'} Claude menyusun ± 8 soal essay per file materi (berbayar, sekali per tekan).</span>
    <button class="btn small gold" type="button" onclick="quizMakeEssays()">${n ? 'Tambah soal essay AI' : 'Buat soal essay AI'}</button></div>`;
}
async function newEssayRound() {
  const seen = new Set(store(essaySeenKey(), []));
  const pool = essayPool();
  if (!pool.length) {
    quizShow(essayAdminBar() + stateCard('think', 'Belum ada soal essay',
      isAdmin ? 'Soal essay untuk folder ini belum dibuat.' : 'Soal essay untuk mapel ini belum dibuat admin. Sementara, coba mode Pilihan ganda atau Menjodohkan.',
      '<button class="btn" onclick="quizSetMode(\'mcq\')">Pilihan ganda</button>'));
    return;
  }
  const ordered = [...quizShuffle(pool.filter(q => !seen.has(q.key))), ...quizShuffle(pool.filter(q => seen.has(q.key)))];
  const list = ordered.slice(0, 5);
  QUIZ.essay = { list, i: 0, texts: list.map(() => ''), shown: list.map(() => false), ticks: list.map(q => q.points.map(() => false)) };
  renderEssay();
}
function renderEssay() {
  const E = QUIZ.essay, q = E.list[E.i], n = E.list.length, shown = E.shown[E.i], last = E.i === n - 1;
  const ticks = E.ticks[E.i], got = ticks.filter(Boolean).length;
  const source = q.bank ? { bank: true, name: QUIZ.bank.source } : { id: q.file.id, name: q.file.name, page: q.page };
  const key = shown ? `<div class="essay-key">
      <h4>Kunci jawaban</h4><div class="essay-answer">${essayAnswerHtml(q.answer)}</div>
      <h4>Poin penilaian <small>(${got} dari ${q.points.length} ada di jawabanmu)</small></h4>
      <p class="essay-hint">Centang poin yang sudah kamu tulis. ✓ dicentang otomatis bila kata kuncinya ditemukan — periksa lagi sendiri.</p>
      <ul class="essay-points">${q.points.map((pt, k) => `<li><label><input type="checkbox" onchange="essayTick(${k}, this.checked)"${ticks[k] ? ' checked' : ''}> <span>${esc(pt)}</span></label></li>`).join('')}</ul>
      ${quizQuoteHtml(source)}
      <p class="quiz-source">${quizSrcHtml(source)}
        ${SERVER && isAdmin && !q.bank && !q.removed ? '<button class="link-btn" type="button" onclick="essayRemove()">🗑 Hapus soal ini</button>' : ''}${q.removed ? '<small>(soal sudah dihapus)</small>' : ''}</p>
    </div>` : '';
  quizShow(`${E.i === 0 && !shown ? essayAdminBar() : ''}
    <div class="quiz-progress"><span>Essay ${E.i + 1} dari ${n}</span><div class="quiz-bar"><i style="width:${(E.shown.filter(Boolean).length / n) * 100}%"></i></div></div>
    <div class="quiz-q">${esc(q.question)}</div>
    <textarea class="essay-text" id="essayText" rows="7" placeholder="Tulis jawabanmu di sini…" oninput="QUIZ.essay.texts[QUIZ.essay.i] = this.value"${shown ? ' readonly' : ''}>${esc(E.texts[E.i])}</textarea>
    ${shown ? '' : '<div class="essay-actions"><button class="btn primary" type="button" onclick="essayShow()">Lihat kunci jawaban</button></div>'}
    ${key}
    <div class="quiz-nav">
      ${E.i > 0 ? '<button class="btn" type="button" onclick="essayGo(-1)">← Sebelumnya</button>' : '<span></span>'}
      ${shown ? `<button class="btn primary" type="button" onclick="essayGo(1)">${last ? 'Lihat hasil' : 'Berikutnya →'}</button>` : ''}
    </div>`);
  if (!shown) document.getElementById('essayText')?.focus({ preventScroll: true });
}
async function essayShow() {
  const E = QUIZ.essay;
  if (!E || E.shown[E.i]) return;
  const { essayHits } = await import(new URL('assets/quiz.mjs?v=6', location.href).href);
  E.ticks[E.i] = essayHits(E.texts[E.i], E.list[E.i].points);
  E.shown[E.i] = true;
  const seen = new Set(store(essaySeenKey(), [])); seen.add(E.list[E.i].key); storeSet(essaySeenKey(), [...seen].slice(-2000));
  renderEssay();
}
function essayTick(k, on) { const E = QUIZ.essay; if (!E) return; E.ticks[E.i][k] = on; renderEssay(); }
function essayGo(d) {
  const E = QUIZ.essay;
  if (!E) return;
  if (d > 0 && !E.shown[E.i]) return;
  if (d > 0 && E.i === E.list.length - 1) return essayResult();
  E.i = Math.max(0, Math.min(E.list.length - 1, E.i + d));
  renderEssay();
}
function essayResult() {
  const E = QUIZ.essay;
  const per = E.list.map((q, i) => Math.round(E.ticks[i].filter(Boolean).length / Math.max(1, q.points.length) * 100));
  const pct = Math.round(per.reduce((a, b) => a + b, 0) / per.length);
  const key = 'akpol_essay_best_' + QUIZ.folder.id;
  const best = Math.max(pct, store(key, 0)); storeSet(key, best);
  quizShow(`<div class="quiz-result">${kentung(pct >= 80 ? 'laugh' : pct >= 60 ? 'thumbs' : 'think', 120, 'k-pop')}
      <h3>${pct >= 80 ? 'Jawabanmu lengkap!' : pct >= 60 ? 'Sudah bagus, lengkapi lagi poinnya' : 'Ayo pelajari lagi materinya!'}</h3>
      <p class="quiz-score">Kelengkapan jawaban rata-rata <b>${pct}%</b></p>
      <p class="quiz-best">Nilai terbaik essay di folder ini: <b>${best}</b></p>
      <div class="quiz-actions"><button class="btn primary" type="button" onclick="newEssayRound()">🔄 Essay lagi</button><button class="btn" type="button" onclick="QUIZ.essay.i = 0; renderEssay()">📖 Tinjau jawaban</button><button class="btn" type="button" onclick="closeQuiz()">Selesai</button></div>
      <ol class="essay-summary">${E.list.map((q, i) => `<li><span>${esc(q.question)}</span><b>${per[i]}%</b></li>`).join('')}</ol>
    </div>`);
}
async function essayRemove() {
  const E = QUIZ.essay, q = E && E.list[E.i];
  if (!q || !confirm('Hapus soal essay ini dari bank soal?')) return;
  try {
    await apiCall(fetch('api/quiz/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: q.file.id, question: q.question, kind: 'essay' }) }));
    q.removed = true;
    const f = QUIZ.ai.find(a => a.id === q.file.id);
    if (f && f.essays) f.essays = f.essays.filter(e => e.question !== q.question);
    toast('Soal essay dihapus', 'success'); renderEssay();
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
}
// Admin: Claude menyusun soal essay dari setiap file materi di folder ini (± 8 soal baru per file setiap kali ditekan)
async function quizMakeEssays() {
  if (QUIZ.busy || !QUIZ.folder) return;
  const ov = document.getElementById('quizOverlay');
  const files = quizFiles().filter(f => !QUIZ.ai.some(a => a.id === f.id && a.subjectOk === false));
  if (!files.length) return toast('Tidak ada file materi (PDF/PPT/Word) di folder ini', 'error');
  if (!confirm(`Claude akan menyusun soal essay dari ${files.length} file (berbayar, ± 1 menit per file). Lanjutkan?`)) return;
  const errors = [];
  let made = 0;
  QUIZ.busy = true;
  try {
    for (let k = 0; k < files.length && !ov.hidden; k++) {
      const f = files[k];
      quizShow(stateCard('study', 'Claude sedang menyusun soal essay…', `File ${k + 1} dari ${files.length}<br><small>${esc(f.name)}</small><br><small>Jangan tutup halaman ini.</small>`));
      try {
        const pages = await quizPages(f);
        const r = await apiCall(fetch('api/quiz', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: f.id, pages, kind: 'essay' }) }));
        made += r.added || 0;
        if (r.full) errors.push({ name: f.name, error: `Bank essay file ini sudah penuh (${r.count} soal)` });
        else if (!r.added) errors.push({ name: f.name, error: r.reason || 'Tidak ada soal essay baru' });
      } catch (e) {
        errors.push({ name: f.name, error: e.message });
        if (e.status === 400 && /ANTHROPIC_API_KEY/.test(e.message) || e.status === 401) break;
      }
    }
    const ai = await quizAiFetch(QUIZ.folder.id);
    QUIZ.aiOn = !!ai.ai; QUIZ.essayOn = !!(ai.essayAi ?? ai.ai); QUIZ.aiName = ai.aiName || 'AI'; quizSetAi(ai.files);
  } finally { QUIZ.busy = false; }
  if (ov.hidden) return;
  if (errors.length) {
    quizShow(stateCard(made ? 'thumbs' : 'think', made ? `${made} soal essay baru tersimpan` : 'Belum ada soal essay baru',
      `<ul class="quiz-diag">${errors.map(x => `<li>${esc(x.name)} — <b>${esc(x.error)}</b></li>`).join('')}</ul>`,
      '<button class="btn primary" type="button" onclick="newEssayRound()">Mulai essay</button>'));
  } else { toast(`${made} soal essay baru tersimpan`, 'success'); await newEssayRound(); }
}
function closeQuiz() {
  const ov = document.getElementById('quizOverlay');
  if (ov.hidden) return;
  ov.hidden = true;
  document.body.style.overflow = '';
  document.getElementById('quizBtn')?.focus({ preventScroll: true });
}
document.addEventListener('keydown', e => {
  const ov = document.getElementById('quizOverlay');
  if (!ov || ov.hidden || document.getElementById('viewerOverlay').classList.contains('open')) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeQuiz(); return; }
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && document.querySelector('.quiz-nav') && !e.target.closest('input, textarea')) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key === 'ArrowLeft') quizPrev(); else quizNext();
    return;
  }
  const k = { 1: 0, 2: 1, 3: 2, 4: 3, a: 0, b: 1, c: 2, d: 3 }[e.key.toLowerCase()];
  if (k !== undefined && document.querySelector('.quiz-opt:not(:disabled)') && !e.target.closest('input, textarea')) { e.preventDefault(); e.stopImmediatePropagation(); quizPick(k); }
}, true); // capture: kuis didahulukan (Escape tidak ikut menutup folder / pemutar)


// Kuis otomatis dari materi yang diupload (tanpa AI, tanpa internet).
// Masukan: teks per halaman dari tiap file di folder mapel. Keluaran: soal pilihan ganda.
//   - Soal definisi:  "X adalah/merupakan/ialah/yaitu …"  → "Apa yang dimaksud dengan X?" (atau kebalikannya)
//   - Soal isian:     kata penting / singkatan / angka (mis. nomor pasal, tahun) dihilangkan dari kalimat materi
// Pengecoh (jawaban salah) selalu diambil dari materi yang sama, supaya terasa masuk akal.

const STOP = new Set(`yang dan di ke dari dalam untuk dengan pada adalah ini itu atau juga tidak akan oleh sebagai karena dapat
telah sudah bahwa para setiap serta maupun agar sehingga tersebut antara terhadap secara harus bagi kepada merupakan ialah yaitu
yakni bila jika apabila namun tetapi saat hal lain lainnya ada adanya suatu sebuah seorang beberapa banyak lebih sangat masih
hanya dapatkan menjadi melalui tentang sesuai sendiri sama oleh nya mereka kita kami saya anda dia ia baik atas bawah hingga
sampai sejak selama setelah sebelum ketika maka pula dimana bagaimana mengapa apa siapa kapan berbagai lainnya terdapat
memiliki mempunyai melakukan dilakukan merupakan digunakan menggunakan the and of to in for is are on with by as`.split(/\s+/));

// ——— Potongan teks PDF (pdf.js textContent.items) → teks biasa ———
// PDF (terutama hasil konversi PowerPoint) sering menyimpan satu kata dalam beberapa potongan ("pe" "nyi" "di" "kan").
// Spasi hanya disisipkan bila memang ada jarak antar potongan; baris baru bila posisi vertikal berubah.
export function joinTextItems(items) {
  let out = '';
  let prev = null;                                  // { x: ujung kanan, y, size }
  for (const it of items || []) {
    if (typeof it?.str !== 'string') continue;
    const t = it.transform || [1, 0, 0, 1, 0, 0];
    const size = Math.hypot(t[2], t[3]) || it.height || 10;
    const x = t[4], y = t[5];
    if (!it.str.trim()) {                           // potongan spasi
      if (it.str && out && !/\s$/.test(out)) out += ' ';
      if (it.hasEOL && !/\n$/.test(out)) out = out.replace(/ $/, '') + '\n';
      if (prev && it.width) prev = { ...prev, x: x + it.width };
      continue;
    }
    if (prev && out && !/\s$/.test(out)) {
      const dy = Math.abs(y - prev.y);
      const gap = x - prev.x;
      if (dy > Math.max(size, prev.size) * 0.5) out += '\n';               // baris lain
      else if (gap > Math.max(size, prev.size) * 0.18 || gap < -size) out += ' ';   // jarak antar kata
    }
    out += it.str;
    prev = { x: x + (it.width || it.str.length * size * 0.5), y, size };
    if (it.hasEOL) { out += '\n'; }
  }
  return out;
}

// ——— Teks → kalimat / butir materi ———
// Baris PDF yang terpotong di tengah kalimat digabung lagi (bukan butir baru, kalimat sebelumnya belum selesai).
const BULLET = /^[\s•▪◦●○■□➢➤►▶✓✔\-–—*·>]|^(\(?\d{1,2}[.)]|[a-hA-H][.)])\s/;
function joinWrapped(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const raw of lines) {
    const line = raw.trim();
    const prev = out[out.length - 1];
    if (prev && line && !BULLET.test(line) && !/[.!?:;]$/.test(prev) && (/^[a-z0-9(“"]/.test(line) || prev.length >= 55)) out[out.length - 1] = prev + ' ' + line;
    else out.push(line);
  }
  return out.join('\n');
}

// Teks yang rusak saat dibaca dari PDF: kata terpecah jadi potongan 1–2 huruf ("pe nyi d i kan")
const SHORT_OK = new Set(['di', 'ke', 'ya', 'se', 'rp', 'no', 'uu', 'ri', 'tk', 'of', 'to', 'in', 'is', 'a', 'i', 'an', 'on', 'or', 'by', 'at', 'as']);
export function broken(s) {
  const toks = String(s).split(/\s+/).map(w => w.replace(/[^\p{L}]/gu, '')).filter(Boolean);
  if (!toks.length) return false;
  const bits = toks.filter(w => w.length <= 2 && !SHORT_OK.has(w.toLowerCase()) && !(w.length === 2 && w === w.toUpperCase()));
  return bits.length >= 3 && bits.length / toks.length > 0.2;
}

export function units(text) {
  return joinWrapped(text)
    .split(/\n+|(?<=[.!?;])\s+(?=[A-Z0-9"“(])/)
    .map(s => s.replace(/^[\s•▪◦●○■□➢➤►▶✓✔\-–—*·>]+/, '')          // butir slide
      .replace(/^(\(?\d{1,2}[.)]|[a-hA-H][.)])\s+/, '')                 // "1." "a)"
      .replace(/\s+/g, ' ').trim())
    .filter(s => {
      const words = s.split(' ').length;
      if (s.length < 25 || s.length > 260 || words < 4 || words > 45) return false;
      const letters = (s.match(/\p{L}/gu) || []).length;
      if (letters / s.length < 0.6) return false;
      if (broken(s)) return false;
      const upper = (s.match(/\p{Lu}/gu) || []).length;
      return !(upper / letters > 0.7 && words < 9);                     // judul slide huruf besar semua
    });
}

// ——— Daftar butir di slide: judul + ≥ 2 butir pendek ("TUGAS RESERSE • Menerima laporan • …") ———
const cleanItem = s => s.replace(/^[\s•▪◦●○■□➢➤►▶✓✔\-–—*·>]+/, '').replace(/^(\(?\d{1,2}[.)]|[a-hA-H][.)])\s+/, '').replace(/[\s.;,:]+$/, '').trim();
const wc = s => s.split(/\s+/).filter(Boolean).length;
export function groups(text) {
  const lines = joinWrapped(text).split('\n').map(l => l.trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i];
    if (BULLET.test(h) || wc(h) > 8 || h.length > 70 || /[.;,]$/.test(h) || /\s:\s/.test(h)) continue;
    const items = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const it = cleanItem(lines[j]);
      const n = wc(it);
      const looksHeading = !BULLET.test(lines[j]) && it === it.toUpperCase() && /\p{Lu}{3}/u.test(it) && n <= 8;
      if (looksHeading || n < 1 || n > 14 || it.length < 3 || /\s:\s/.test(lines[j])) break;
      items.push(it);
    }
    if (items.length >= 2) { out.push({ heading: h.replace(/[:\s]+$/, ''), items }); i = j - 1; }
  }
  return out;
}

// ——— Acak yang bisa diulang (seed) ———
export function rng(seed = Date.now()) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const shuffle = (arr, r) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const norm = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const trimEnd = s => s.replace(/[\s.;:,]+$/, '');

// ——— Kata kunci dalam satu kalimat ———
const RE_ACR = /\b[A-Z][A-Z0-9]{1,7}\b/g;          // KUHP, POLRI, UU, SPKT
const RE_NUM = /\b\d{1,4}\b/g;                     // pasal 184, tahun 2002
const RE_WORD = /\b\p{L}{6,}\b/gu;
function candidates(u) {
  const out = [];
  for (const m of u.matchAll(RE_ACR)) if (!/^\d+$/.test(m[0]) && m[0].length >= 2) out.push({ t: m[0], kind: 'acr' });
  for (const m of u.matchAll(RE_NUM)) out.push({ t: m[0], kind: 'num' });
  for (const m of u.matchAll(RE_WORD)) if (!STOP.has(m[0].toLowerCase()) && m[0] !== m[0].toUpperCase()) out.push({ t: m[0], kind: 'word' });
  return out;
}

// ——— Penyaring "sampah": formulir, titik-titik isian, potongan tanpa makna ———
const FORM_NAME = /\b(blangko|blanko|formulir|format|template|templat)\b/i;
const PLACEHOLDER = /\.{4,}|_{3,}|…{2,}|(?:\.\s){4,}/g;
// Halaman formulir (banyak titik-titik isian) dibuang; sisa titik-titik di halaman lain dihapus
export function cleanPage(text) {
  const t = String(text || '');
  if ((t.match(PLACEHOLDER) || []).length >= 4) return '';
  return t.replace(PLACEHOLDER, ' ');
}
// Teks yang layak jadi judul / pilihan: ada kata ≥ 4 huruf, tidak didominasi angka atau tanda baca
export function meaningful(s) {
  const t = String(s || '').trim();
  const letters = (t.match(/\p{L}/gu) || []).length;
  const digits = (t.match(/\d/g) || []).length;
  return letters >= 4 && /\p{L}{4,}/u.test(t) && digits <= letters / 2 && letters / Math.max(1, t.replace(/\s/g, '').length) >= 0.6;
}

// ——— Soal pilihan ganda yang SUDAH ADA di materi (tentir, latihan soal) ———
//   1. Pertanyaan …            Jawaban: B   /  Kunci: B  /  pilihan bertanda *  /  tabel "KUNCI JAWABAN 1. B 2. C …"
//   A. …  B. …  C. …  D. …
export function parseMCQ(doc) {
  const out = [];
  const lines = [];
  const KEY = /(?:^|\s)(?:jawaban|kunci(?:\s*jawaban)?|jwb|jawab)\s*[:=.]?\s*\(?([A-Ea-e])\)?(?=[\s.,)]|$)/i;
  doc.pages.forEach((p, i) => String(p || '').replace(/\r/g, '').split('\n').forEach(l => {
    // pilihan yang ditulis sebaris ("A. x  B. y  C. z") dan kunci di ujung baris dipecah jadi baris sendiri
    l.replace(/\s+(?=[B-E][.)]\s)/g, '\n').replace(/\s+(?=(?:jawaban|kunci)\s*[:=]\s*\(?[A-Ea-e]\b)/gi, '\n')
      .split('\n').forEach(x => lines.push({ t: x.trim(), page: i + 1 }));
  }));
  // Tabel kunci di akhir dokumen: "KUNCI JAWABAN  1. B  2. C  3. A …"
  const keyTable = new Map();
  let inKey = false;
  for (const { t } of lines) {
    if (/^kunci\s*(jawaban)?\s*:?\s*$/i.test(t)) { inKey = true; continue; }
    if (inKey) for (const m of t.matchAll(/(\d{1,3})\s*[.)\-:=]?\s*([A-Ea-e])\b/g)) keyTable.set(Number(m[1]), m[2].toUpperCase());
  }
  let q = null;
  const finish = () => {
    if (!q || q.options.length < 3 || q.options.length > 5 || !q.text) return;
    const ans = q.key ?? keyTable.get(q.no);
    if (ans === undefined || ans === null) return;
    const idx = typeof ans === 'number' ? ans : 'ABCDE'.indexOf(ans);
    if (idx < 0 || idx >= q.options.length) return;
    const text = q.text.replace(/\s+/g, ' ').trim();
    const options = q.options.map(o => o.replace(/\s+/g, ' ').trim());
    if (text.length < 10 || options.some(o => !o)) return;
    out.push({ no: q.no, text, options, answer: idx, page: q.page });
  };
  for (const { t, page } of lines) {
    let m;
    if (!t) continue;
    if ((m = t.match(KEY)) && q && t.replace(KEY, '').trim().length < 3) {
      q.key = m[1].toUpperCase();
    } else if ((m = t.match(/^(\d{1,3})[.)]\s+(.{8,})$/)) && !(q && q.options.length > 0 && q.options.length < 3 && q.key === null)) {
      finish();
      q = { no: Number(m[1]), text: m[2], options: [], key: null, page };
    } else if (q && (m = t.match(/^([A-Ea-e])[.)]\s+(.+)$/)) && 'abcde'.indexOf(m[1].toLowerCase()) === q.options.length) {
      let opt = m[2];
      const marked = /\s*(\*|\(benar\)|✓|✔)\s*$/i;
      if (marked.test(opt)) { opt = opt.replace(marked, ''); q.key = q.options.length; }
      q.options.push(opt);
    } else if (q && q.key === null && !/^kunci/i.test(t)) {
      if (!q.options.length) q.text += ' ' + t;                       // pertanyaan lebih dari satu baris
      else if (q.options.length < 5 && !/^\d{1,3}[.)]\s/.test(t)) q.options[q.options.length - 1] += ' ' + t;  // pilihan lebih dari satu baris
    }
  }
  finish();
  return out;
}

// ——— Bank soal dari semua dokumen ———
// docs: [{ id, name, pages: [teks halaman 1, teks halaman 2, …] }]
export function buildQuiz(docs, { count = 10, seed, maxPerDoc } = {}) {
  // Soal pilihan ganda yang sudah ditulis di materi (dari dokumen asli, sebelum dibersihkan)
  const written = docs.flatMap(d => parseMCQ(d).map(q => ({ ...q, doc: d })));
  // Formulir / blangko tidak dipakai; titik-titik isian dihapus
  docs = docs.filter(d => !FORM_NAME.test(d.name)).map(d => ({ ...d, pages: d.pages.map(cleanPage) }));
  // soal tersebar ke banyak file, tetapi folder dengan sedikit file tetap dapat kuis penuh
  maxPerDoc = maxPerDoc || Math.max(3, Math.ceil((count * 1.5) / Math.max(1, docs.length)));
  const r = rng(seed ?? Date.now());
  const all = [];                      // { u, doc, page }
  for (const d of docs) d.pages.forEach((p, i) => units(p).forEach(u => all.push({ u, doc: d, page: i + 1 })));
  const seen = new Set();
  const uniq = all.filter(x => { const k = norm(x.u); if (seen.has(k)) return false; seen.add(k); return true; });

  // Frekuensi kata di seluruh materi → kata "penting" muncul ≥ 2 kali
  const freq = new Map();
  for (const x of uniq) for (const c of candidates(x.u)) { const k = c.kind === 'word' ? c.t.toLowerCase() : c.t; freq.set(k, (freq.get(k) || 0) + 1); }
  const pool = { acr: new Set(), num: new Set(), word: new Set() };
  for (const x of uniq) for (const c of candidates(x.u)) pool[c.kind].add(c.kind === 'word' ? c.t.toLowerCase() : c.t);

  // Definisi: "X adalah Y"
  const defs = [];
  for (const x of uniq) {
    const m = x.u.match(/^(.{3,70}?)\s+(adalah|merupakan|ialah|yaitu|yakni|disebut)\s+(.{15,220})$/i)
      || x.u.match(/^(.{2,60}?)\s*:\s+(.{0})(.{15,220})$/);           // "TKP : tempat dimana …" (definisi di slide)
    if (!m) continue;
    const term = trimEnd(m[1].replace(/^(pengertian|definisi|arti)\s+/i, '').replace(/[:,]$/, ''));
    const def = trimEnd(m[3]);
    if (term.split(' ').length > 8 || norm(def).split(' ').length < 4 || !meaningful(term) || !meaningful(def)) continue;
    defs.push({ ...x, term, def });
  }

  const qs = [];
  const perDoc = new Map();
  const room = d => (perDoc.get(d.id) || 0) < maxPerDoc;
  const take = (q, x) => { qs.push({ ...q, source: { id: x.doc.id, name: x.doc.name, page: x.page } }); perDoc.set(x.doc.id, (perDoc.get(x.doc.id) || 0) + 1); };
  const options = (right, wrongs) => {
    if (!meaningful(right) && !/^\d{1,4}$/.test(right)) return null;
    const ws = shuffle(wrongs.filter(w => norm(w) !== norm(right) && (meaningful(w) || /^\d{1,4}$/.test(w))), r).filter((w, i, a) => a.findIndex(v => norm(v) === norm(w)) === i).slice(0, 3);
    if (ws.length < 3) return null;
    const opts = shuffle([right, ...ws], r);
    return { options: opts, answer: opts.indexOf(right) };
  };

  // 0) Soal yang ditulis pengajar / tentir: dipakai apa adanya (kualitas terbaik)
  for (const w of shuffle(written, r)) {
    if (qs.length >= count) break;
    let opts = w.options, ans = w.answer;
    if (opts.length > 4) {                       // soal A–E: satu pengecoh dibuang, urutan tetap
      const drop = shuffle(opts.map((_, i) => i).filter(i => i !== ans), r)[0];
      opts = opts.filter((_, i) => i !== drop); ans = opts.indexOf(w.options[ans]);
    }
    qs.push({ type: 'written', prompt: esc(w.text), options: opts, answer: ans,
      source: { id: w.doc.id, name: w.doc.name, page: w.page } });
  }

  // 1) Soal definisi (sekitar separuh kuis bila tersedia)
  for (const x of shuffle(defs, r)) {
    if (qs.length >= Math.ceil(count / 2) || !room(x.doc)) continue;
    const others = defs.filter(o => o !== x);
    if (r() < 0.6) {
      const o = options(cap(x.def), others.map(o => cap(o.def)));
      if (o) take({ type: 'def', prompt: `Apa yang dimaksud dengan <b>${esc(x.term)}</b>?`, ...o }, x);
    } else {
      const o = options(x.term, others.map(o => o.term));
      if (o) take({ type: 'term', prompt: `“${esc(cap(x.def))}” — istilah yang tepat adalah…`, ...o }, x);
    }
  }

  // 2) Soal daftar butir: "Yang termasuk X adalah…" / "Yang BUKAN termasuk X adalah…"
  const lists = [];
  for (const d of docs) d.pages.forEach((p, i) => groups(p).forEach(g => lists.push({ ...g, doc: d, page: i + 1 })));
  const listTarget = qs.length + Math.ceil(count * 0.4);
  const usedItems = new Set();
  const listQuestion = (g, allowNot) => {
    if (!room(g.doc) || !meaningful(g.heading)) return false;
    const items = g.items.filter(meaningful);
    if (items.length < 2) return false;
    const mine = new Set(items.map(norm));
    const others = lists.filter(o => o !== g && norm(o.heading) !== norm(g.heading)).flatMap(o => o.items).filter(it => !mine.has(norm(it)) && meaningful(it));
    const title = esc(g.heading);
    const key = norm(g.heading);
    if (allowNot && items.length >= 3 && !usedItems.has(key + '|not') && r() < 0.35) {
      const odd = others[Math.floor(r() * others.length)];
      if (!odd) return false;
      const opts = shuffle([odd, ...shuffle(items, r).slice(0, 3)], r);
      if (new Set(opts.map(norm)).size < 4) return false;
      take({ type: 'list-not', prompt: `Yang <b>BUKAN</b> termasuk <b>${title}</b> adalah…`, options: opts, answer: opts.indexOf(odd) }, g);
      usedItems.add(key + '|not');
      return true;
    }
    const right = shuffle(items, r).find(it => !usedItems.has(key + '|' + norm(it)));
    if (!right) return false;
    const o = options(right, others);
    if (!o) return false;
    take({ type: 'list', prompt: `Yang termasuk <b>${title}</b> adalah…`, ...o }, g);
    usedItems.add(key + '|' + norm(right));
    return true;
  };
  for (const g of shuffle(lists, r)) {
    if (qs.length >= Math.min(count, listTarget)) break;
    listQuestion(g, true);
  }

  // 3) Soal isian
  const usedAnswers = new Set();
  for (const pass of [2, 1]) for (const x of shuffle(uniq, r)) {   // kata penting dulu (muncul ≥ 2×), lalu kata lain bila soal belum cukup
    if (qs.length >= count) break;
    if (!room(x.doc) || defs.some(d => d.u === x.u)) continue;
    if (qs.some(q => q.unit === x.u)) continue;
    // Hanya kalimat utuh yang cukup panjang, supaya soal isian bisa dipahami tanpa membuka slide
    if (wc(x.u) < 8 || /^[a-z]/.test(x.u) || !meaningful(x.u)) continue;
    // kata biasa hanya dijadikan jawaban bila muncul ≥ 2× di materi (istilah penting), singkatan/angka boleh 1×
    const cands = candidates(x.u).filter(c => (freq.get(c.kind === 'word' ? c.t.toLowerCase() : c.t) || 0) >= (c.kind === 'word' ? 2 : pass));
    const rank = { acr: 3, num: 2, word: 1 };
    // jawaban yang muncul lebih dari sekali di kalimat yang sama membuat soal membingungkan
    const once = c => (x.u.match(new RegExp(`\\b${c.t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi')) || []).length === 1;
    const pick = cands.filter(c => !usedAnswers.has(c.t.toLowerCase()) && once(c))
      .sort((a, b) => rank[b.kind] - rank[a.kind] || b.t.length - a.t.length)[0];
    if (!pick) continue;
    let wrongs;
    if (pick.kind === 'num') {
      const n = Number(pick.t);
      wrongs = [...pool.num].filter(v => v.length === pick.t.length && v !== pick.t);
      for (const d of [1, 2, 3, 5, 10]) wrongs.push(String(n + d), String(Math.max(0, n - d)));
    } else if (pick.kind === 'acr') {
      wrongs = [...pool.acr].filter(v => v !== pick.t);
    } else {
      const lw = pick.t.toLowerCase();
      wrongs = [...pool.word].filter(v => v !== lw && Math.abs(v.length - lw.length) <= 3 && !norm(x.u).split(' ').includes(v));
      // Pengecoh dengan bentuk kata serupa (awalan/akhiran sama: pe-…-an, me-…, ke-…-an) agar tidak mudah ditebak
      const same = (k, f) => wrongs.filter(v => f(v) === f(lw));
      for (const f of [v => v.slice(0, 2) + v.slice(-2), v => v.slice(-2), v => v.slice(0, 2)]) {
        const near = same(0, f);
        if (near.length >= 3) { wrongs = near; break; }
      }
      const isCap = pick.t[0] === pick.t[0].toUpperCase();
      wrongs = wrongs.map(w => isCap ? cap(w) : w);
    }
    const o = options(pick.t, wrongs);
    if (!o) continue;
    const blanked = esc(x.u).replace(new RegExp(`\\b${pick.t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), '<span class="quiz-blank">_____</span>');
    take({ type: 'cloze', prompt: `Lengkapi kalimat berikut:<br>“${blanked}”`, unit: x.u, ...o }, x);
    usedAnswers.add(pick.t.toLowerCase());
  }
  // 4) Masih kurang (slide berisi butir pendek): soal daftar lagi dengan butir lain, maks. 2 per daftar
  for (let round = 0; round < 2 && qs.length < count; round++)
    for (const g of shuffle(lists, r)) { if (qs.length >= count) break; listQuestion(g, true); }
  return shuffle(qs, r).slice(0, count).map(({ unit, ...q }) => q);
}

// ——— Menjodohkan ———
// Dari soal pilihan ganda yang sudah ada: pertanyaan = kolom kiri, jawaban benarnya = kolom kanan,
// ditambah pengecoh (pilihan salah dari soal yang sama / jawaban soal lain) seperti soal ujian.
// qs: [{ prompt, options[], answer, ... }]. Hasil: { pairs: [{ q, answer, right }], right: [teks] } (right = indeks jawaban di kolom kanan)
const normA = t => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
function shuffled(a, rand) { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
export function buildMatching(qs, { count = 10, extra, rand = Math.random, maxLen = 120 } = {}) {
  const used = new Set(), pairs = [];
  for (const q of shuffled(qs || [], rand)) {
    if (pairs.length >= count) break;
    const ans = q?.options?.[q.answer];
    const k = normA(ans);
    if (!k || ans.length > maxLen || used.has(k)) continue; // jawaban kembar → tidak bisa dijodohkan dengan pasti
    used.add(k);
    pairs.push({ q, answer: String(ans).trim() });
  }
  const want = extra ?? Math.min(8, Math.ceil(pairs.length * 0.6));
  const pool = [];
  for (const p of pairs) (p.q.options || []).forEach((o, i) => { if (i !== p.q.answer) pool.push(o); });
  for (const q of qs || []) if (!pairs.some(p => p.q === q)) pool.push(q?.options?.[q.answer]);
  const distract = [];
  for (const o of shuffled(pool, rand)) {
    if (distract.length >= want) break;
    const k = normA(o);
    if (!k || o.length > maxLen || used.has(k)) continue;
    used.add(k);
    distract.push(String(o).trim());
  }
  const right = shuffled([...pairs.map((p, i) => ({ text: p.answer, pair: i })), ...distract.map(text => ({ text, pair: -1 }))], rand);
  pairs.forEach((p, i) => { p.right = right.findIndex(r => r.pair === i); });
  return { pairs, right: right.map(r => r.text) };
}

// ——— Essay ———
// Perkiraan kasar poin penilaian mana yang sudah disebut di jawaban taruna (kata penting dicocokkan, imbuhan diabaikan sebagian).
// Hanya bantuan: taruna tetap menilai sendiri dengan mencentang poinnya.
const essayWords = t => [...new Set((String(t || '').toLowerCase().match(/[\p{L}]{4,}|\d+/gu) || []).filter(w => !STOP.has(w)).map(w => w.slice(0, 5)))];
export function essayHits(text, points) {
  const have = new Set(essayWords(text));
  return (points || []).map(p => {
    const ws = essayWords(p);
    if (!ws.length || !have.size) return false;
    return ws.filter(w => have.has(w)).length / ws.length >= 0.6;
  });
}

function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

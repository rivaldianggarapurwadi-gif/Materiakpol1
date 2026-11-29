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

// ——— Bank soal dari semua dokumen ———
// docs: [{ id, name, pages: [teks halaman 1, teks halaman 2, …] }]
export function buildQuiz(docs, { count = 10, seed, maxPerDoc } = {}) {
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
    if (term.split(' ').length > 8 || norm(def).split(' ').length < 4) continue;
    defs.push({ ...x, term, def });
  }

  const qs = [];
  const perDoc = new Map();
  const room = d => (perDoc.get(d.id) || 0) < maxPerDoc;
  const take = (q, x) => { qs.push({ ...q, source: { id: x.doc.id, name: x.doc.name, page: x.page } }); perDoc.set(x.doc.id, (perDoc.get(x.doc.id) || 0) + 1); };
  const options = (right, wrongs) => {
    const ws = shuffle(wrongs.filter(w => norm(w) !== norm(right)), r).filter((w, i, a) => a.findIndex(v => norm(v) === norm(w)) === i).slice(0, 3);
    if (ws.length < 3) return null;
    const opts = shuffle([right, ...ws], r);
    return { options: opts, answer: opts.indexOf(right) };
  };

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
  for (const g of shuffle(lists, r)) {
    if (qs.length >= Math.min(count, listTarget) || !room(g.doc)) continue;
    const mine = new Set(g.items.map(norm));
    const others = lists.filter(o => o !== g && norm(o.heading) !== norm(g.heading)).flatMap(o => o.items).filter(it => !mine.has(norm(it)));
    const title = esc(g.heading);
    if (g.items.length >= 3 && r() < 0.35) {
      const odd = others[Math.floor(r() * others.length)];
      if (!odd) continue;
      const opts = shuffle([odd, ...shuffle(g.items, r).slice(0, 3)], r);
      take({ type: 'list-not', prompt: `Yang <b>BUKAN</b> termasuk <b>${title}</b> adalah…`, options: opts, answer: opts.indexOf(odd) }, g);
    } else {
      const right = g.items[Math.floor(r() * g.items.length)];
      const o = options(right, others);
      if (o) take({ type: 'list', prompt: `Yang termasuk <b>${title}</b> adalah…`, ...o }, g);
    }
  }

  // 3) Soal isian
  const usedAnswers = new Set();
  for (const pass of [2, 1]) for (const x of shuffle(uniq, r)) {   // kata penting dulu (muncul ≥ 2×), lalu kata lain bila soal belum cukup
    if (qs.length >= count) break;
    if (!room(x.doc) || defs.some(d => d.u === x.u)) continue;
    if (qs.some(q => q.unit === x.u)) continue;
    const cands = candidates(x.u).filter(c => (freq.get(c.kind === 'word' ? c.t.toLowerCase() : c.t) || 0) >= (c.kind === 'word' ? pass : 1));
    const rank = { acr: 3, num: 2, word: 1 };
    const pick = cands.filter(c => !usedAnswers.has(c.t.toLowerCase()))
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
  return shuffle(qs, r).slice(0, count).map(({ unit, ...q }) => q);
}

function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

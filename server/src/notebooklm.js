// Soal kuis dari NotebookLM (Gemini Notebook) lewat useapi.net — API pihak ketiga, bukan resmi Google.
// Butuh USEAPI_TOKEN di .env (langganan useapi.net $15/bulan) dan akun Google yang sudah dihubungkan di useapi.net.
// Server harus bisa menghubungi api.useapi.net.
export const NLM_URL = 'https://api.useapi.net/v1/gemini-notebook';
export const nlmEnabled = () => !!process.env.USEAPI_TOKEN;

export class NlmError extends Error {}

const POLL_MS = 5000;
const MAX_WAIT_MS = 8 * 60 * 1000;
const MAX_INSTRUCTIONS = 10_000; // batas useapi.net
const MAX_TEXT = 500_000;        // batas useapi.net untuk teks tempel

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Pesan galat yang bisa dipahami admin
function explain(status, body) {
  const msg = String(body?.error || body?.message || '').slice(0, 300);
  if (status === 401) return 'USEAPI_TOKEN ditolak useapi.net — periksa token di server/.env';
  if (status === 596) return 'Akun Google di useapi.net keluar (signed out). Hubungkan ulang di useapi.net (Setup Gemini Notebook), lalu coba lagi.';
  if (status === 429) {
    const at = body?.retryAt || body?.error?.retryAt;
    return 'Batas pemakaian NotebookLM tercapai' + (at ? ` — bisa dipakai lagi sekitar ${new Date(at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB` : ' — coba lagi nanti');
  }
  if (status === 503) return 'NotebookLM sedang sibuk, coba lagi beberapa menit lagi';
  return `NotebookLM error ${status}${msg ? ': ' + msg : ''}`;
}

function jobError(job) {
  const e = job?.error || {};
  if (e.code === 'quota') return explain(429, { retryAt: e.retryAt });
  if (e.code === 'account') return explain(596);
  if (e.code === 'sources') return 'NotebookLM tidak bisa membaca teks materi ini';
  if (e.code === 'generation_failed') return 'NotebookLM gagal membuat kuis untuk file ini — coba lagi nanti';
  if (e.code === 'timeout') return 'NotebookLM terlalu lama membuat kuis — coba lagi';
  return 'NotebookLM gagal: ' + String(e.message || e.code || 'tidak diketahui').slice(0, 300);
}

// Satu kuis NotebookLM dari teks materi. Mengembalikan daftar soal mentah Google:
// [{ question, answerOptions: [{ text, rationale, isCorrect }], hint }]
export async function nlmQuiz({ title, text, instructions = '', quantity = 'more', difficulty = 'medium' }, { fetchImpl = fetch, pollMs = POLL_MS, maxWaitMs = MAX_WAIT_MS } = {}) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.USEAPI_TOKEN}` };
  const call = async (url, init) => {
    let res;
    try { res = await fetchImpl(url, { ...init, headers }); }
    catch (e) { throw new NlmError('Server tidak bisa menghubungi api.useapi.net (internet / jaringan kampus memblokir?)'); }
    let body = null;
    try { body = await res.json(); } catch { /* bukan JSON */ }
    return { status: res.status, body };
  };

  const { status, body } = await call(`${NLM_URL}/artifacts`, {
    method: 'POST',
    body: JSON.stringify({
      type: 'quiz',
      text: String(text).slice(0, MAX_TEXT),
      title: String(title || 'Materi').slice(0, 200),
      quantity, difficulty,
      instructions: String(instructions).slice(0, MAX_INSTRUCTIONS),
      deleteNotebook: true, // notebook sementara dihapus setelah kuis jadi
      mode: 'async',
    }),
  });
  if (status !== 200 && status !== 201 && status !== 202) {
    if (body?.status === 'failed') throw new NlmError(jobError(body));
    throw new NlmError(explain(status, body));
  }

  let job = body;
  const started = Date.now();
  while (job?.status === 'pending' || job?.status === 'processing') {
    if (Date.now() - started > maxWaitMs) throw new NlmError('NotebookLM terlalu lama membuat kuis — coba lagi');
    await sleep(pollMs);
    const r = await call(`${NLM_URL}/jobs/${encodeURIComponent(job.jobid)}`, { method: 'GET' });
    if (r.status >= 500 && r.status !== 596) continue; // gangguan sesaat: tanya lagi
    if (r.status !== 200) throw new NlmError(explain(r.status, r.body));
    job = r.body;
  }
  if (job?.status !== 'completed') throw new NlmError(jobError(job));
  const quiz = job.result?.content?.quiz;
  if (!Array.isArray(quiz)) throw new NlmError('Jawaban NotebookLM tidak bisa dibaca');
  return quiz;
}

// Halaman tempat jawaban paling mungkin berada: halaman dengan kata-kata yang paling banyak sama
const words = t => new Set(String(t).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []);
export function guessPage(pages, ...texts) {
  const want = words(texts.join(' '));
  if (!want.size) return 1;
  let best = 1, bestScore = 0;
  pages.forEach((p, i) => {
    const have = words(p);
    let s = 0;
    for (const w of want) if (have.has(w)) s++;
    if (s > bestScore) { bestScore = s; best = i + 1; }
  });
  return best;
}

// Ubah soal NotebookLM ke bentuk bank soal kita: { question, options, answer, explanation, page }
// Penjelasan singkat: paling banyak 2 kalimat / ± 240 huruf
export function shortText(t, max = 240) {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const sent = s.match(/[^.!?]+[.!?]+(\s|$)/g) || [];
  let out = '';
  for (const x of sent.slice(0, 2)) { if ((out + x).trim().length > max) break; out += x; }
  out = out.trim();
  return out || s.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

export function fromNlm(quiz, pages) {
  const out = [];
  for (const q of Array.isArray(quiz) ? quiz : []) {
    let opts = (Array.isArray(q?.answerOptions) ? q.answerOptions : []).filter(o => String(o?.text || '').trim());
    if (opts.filter(o => o.isCorrect === true).length !== 1) continue;
    // Layar kuis menampung paling banyak 5 pilihan (A–E): sisakan jawaban benar + pengecoh pertama
    if (opts.length > 5) {
      const right = opts.find(o => o.isCorrect === true);
      opts = [right, ...opts.filter(o => o !== right).slice(0, 4)].sort((a, b) => q.answerOptions.indexOf(a) - q.answerOptions.indexOf(b));
    }
    const answer = opts.findIndex(o => o.isCorrect === true);
    const right = opts[answer];
    // Pembahasan singkat seperti di NotebookLM: alasan jawaban benar + alasan tiap pilihan (ditampilkan bila dipilih)
    out.push({
      question: String(q.question || ''),
      options: opts.map(o => String(o.text)),
      answer,
      explanation: shortText(right.rationale),
      why: opts.map(o => shortText(o.rationale)),
      page: guessPage(pages, q.question, right.text),
    });
  }
  return out;
}

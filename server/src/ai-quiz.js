// Soal kuis buatan AI. Admin meminta sekali per file; soal disimpan di database dan dipakai semua taruna.
// Pilihan ganda: NotebookLM (USEAPI_TOKEN, lewat useapi.net) atau Claude (ANTHROPIC_API_KEY).
// Soal essay dan penilaian "file salah mapel" hanya ada di Claude.
import { db, now } from './db.js';
import { nlmEnabled, nlmQuiz, fromNlm, NlmError } from './notebooklm.js';

db.exec(`
CREATE TABLE IF NOT EXISTS quiz_ai (
  item_id    TEXT PRIMARY KEY,
  model      TEXT NOT NULL,
  questions  TEXT NOT NULL,              -- JSON: [{ question, options[4], answer, explanation, page }]
  chars      INTEGER NOT NULL DEFAULT 0, -- panjang teks materi yang dibaca
  created_at TEXT NOT NULL
);
`);
// Penilaian AI: apakah isi file cocok dengan mapel foldernya (file yang salah folder tidak ikut kuis mapel itu)
// essays: soal essay (JSON: [{ question, answer, points[], page }]) — dibuat terpisah dari soal pilihan ganda
for (const col of ['subject TEXT', 'subject_ok INTEGER', 'essays TEXT']) {
  try { db.exec(`ALTER TABLE quiz_ai ADD COLUMN ${col}`); } catch { /* sudah ada */ }
}

// Haiku: model termurah (± 40× lebih murah dari Opus), cukup untuk menyusun soal dari materi
export const quizModel = () => process.env.QUIZ_MODEL || 'claude-haiku-5-5';
// Model yang mendukung model cadangan otomatis di server Anthropic bila permintaan ditolak (Haiku tidak)
const hasFallback = m => /^claude-(opus|sonnet|fable|mythos)-/.test(m);
export const claudeEnabled = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
// Penyusun soal pilihan ganda: QUIZ_PROVIDER=notebooklm|claude; bila kosong, NotebookLM dipakai saat USEAPI_TOKEN terisi
export function quizProvider() {
  const want = String(process.env.QUIZ_PROVIDER || '').toLowerCase();
  if (want === 'claude') return 'claude';
  if (want === 'notebooklm' || nlmEnabled()) return 'notebooklm';
  return 'claude';
}
export const providerName = () => quizProvider() === 'notebooklm' ? 'NotebookLM' : 'Claude';
export const aiEnabled = () => quizProvider() === 'notebooklm' ? nlmEnabled() : claudeEnabled();
export const essayEnabled = claudeEnabled;
// Disimpan di kolom "model" bank soal
export const questionSource = () => quizProvider() === 'notebooklm' ? 'notebooklm' : quizModel();
// ± 80 halaman padat (< 100 ribu token, tarif termurah Haiku); lebih dari ini ditolak, bukan dipotong diam-diam
export const MAX_CHARS = 300_000;

const normQ = q => String(q).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const quizStore = {
  get: id => {
    const r = db.prepare('SELECT * FROM quiz_ai WHERE item_id = ?').get(id);
    return r ? { ...r, questions: JSON.parse(r.questions) } : null;
  },
  many: ids => ids.length
    ? db.prepare(`SELECT item_id, questions, subject, subject_ok, essays FROM quiz_ai WHERE item_id IN (${ids.map(() => '?').join(',')})`).all(...ids)
      .map(r => ({ item_id: r.item_id, questions: JSON.parse(r.questions), essays: r.essays ? JSON.parse(r.essays) : [], subject: r.subject || null, subject_ok: r.subject_ok === null ? null : !!r.subject_ok }))
    : [],
  essays: id => { const r = db.prepare('SELECT essays FROM quiz_ai WHERE item_id = ?').get(id); return r && r.essays ? JSON.parse(r.essays) : []; },
  // simpan soal essay; baris baru dibuat bila file ini belum punya soal pilihan ganda
  putEssays: (id, model, essays, chars) => db.prepare(`INSERT INTO quiz_ai (item_id, model, questions, chars, created_at, essays) VALUES (?, ?, '[]', ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET essays = excluded.essays`).run(id, model, chars, now(), JSON.stringify(essays)),
  put: (id, model, questions, chars, subject = null, subjectOk = null) => db.prepare(`INSERT INTO quiz_ai (item_id, model, questions, chars, created_at, subject, subject_ok) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET model = excluded.model, questions = excluded.questions, chars = excluded.chars, created_at = excluded.created_at,
      subject = COALESCE(excluded.subject, quiz_ai.subject), subject_ok = COALESCE(excluded.subject_ok, quiz_ai.subject_ok)`)
    .run(id, model, JSON.stringify(questions), chars, now(), subject, subjectOk === null ? null : subjectOk ? 1 : 0),
  // file dipindah ke folder lain → penilaian "salah folder" tidak berlaku lagi
  resetSubject: ids => { for (const id of ids) db.prepare('UPDATE quiz_ai SET subject_ok = NULL WHERE item_id = ?').run(id); },
  removeEssay: (id, question) => {
    const list = quizStore.essays(id);
    const k = normQ(question);
    const left = list.filter(q => normQ(q.question) !== k);
    if (left.length === list.length) return false;
    db.prepare('UPDATE quiz_ai SET essays = ? WHERE item_id = ?').run(JSON.stringify(left), id);
    return true;
  },
  // hapus satu soal (admin menilai soalnya salah / tidak relevan)
  removeQuestion: (id, question) => {
    const r = quizStore.get(id);
    if (!r) return false;
    const k = normQ(question);
    const left = r.questions.filter(q => normQ(q.question) !== k);
    if (left.length === r.questions.length) return false;
    db.prepare('UPDATE quiz_ai SET questions = ? WHERE item_id = ?').run(JSON.stringify(left), id);
    return true;
  },
  delete: id => db.prepare('DELETE FROM quiz_ai WHERE item_id = ?').run(id),
};

const SYSTEM = `Kamu adalah dosen Akademi Kepolisian (AKPOL) yang menyusun soal latihan pilihan ganda untuk taruna.
Kamu menerima teks satu file materi kuliah (hasil ekstraksi PDF / PowerPoint / Word, ditandai per halaman).

Susun soal yang menguji pemahaman isi materi yang penting: pengertian, tugas dan wewenang, tahapan atau prosedur,
dasar hukum (pasal, undang-undang, peraturan), unsur, syarat, prinsip, dan perbedaan antar konsep.

Aturan:
- Semua soal dan pilihan dalam Bahasa Indonesia yang baku dan jelas. Pertanyaan harus bisa dipahami tanpa melihat slide.
- Jawaban benar harus tertulis atau tersimpul langsung dari materi ini. Jangan memakai pengetahuan dari luar materi.
- Tepat 4 pilihan. Hanya satu yang benar tanpa keraguan; tiga pengecoh masuk akal, sejenis, dan panjangnya mirip dengan jawaban benar.
- Jangan memakai pilihan "semua benar", "semua salah", "A dan B benar", atau sejenisnya.
- Jangan menanyakan hal remeh: nama penyusun, tanggal dokumen, nomor slide atau halaman, judul file, nama kampus, atau isi kolom formulir.
- Teks bisa berantakan (kata terpecah, urutan baris tertukar). Pahami maksudnya, tetapi tulis soal dengan ejaan yang benar.
- Bila file hanya berisi formulir/blangko kosong, daftar hadir, jadwal, atau teks yang tidak bermakna, kembalikan daftar soal kosong.
- "explanation": 1–2 kalimat yang menjelaskan mengapa jawaban itu benar menurut materi.
- "page": nomor halaman tempat jawaban ditemukan.
- "answer": indeks pilihan yang benar (0 = pilihan pertama). Sebar posisi jawaban benar secara acak.
- Setiap soal harus tentang isi file INI saja. Jangan menambahkan soal tentang mata kuliah lain walaupun masih bidang kepolisian.
- "mapel_menurut_isi": mata kuliah yang paling cocok dengan isi file, pilih dari daftar mapel yang diberikan (atau "Lainnya").
- "mapel_sesuai": true bila isi file memang materi mapel tempat file ini disimpan, false bila file ini salah tempat.`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['mapel_menurut_isi', 'mapel_sesuai', 'questions'],
  properties: {
    mapel_menurut_isi: { type: 'string' },
    mapel_sesuai: { type: 'boolean' },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['question', 'options', 'answer', 'explanation', 'page'],
        properties: {
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          answer: { type: 'integer' },
          explanation: { type: 'string' },
          page: { type: 'integer' },
        },
      },
    },
  },
};

// Jumlah soal per permintaan: ± 20 (materi yang pendek boleh menghasilkan lebih sedikit)
export const QUESTIONS_PER_REQUEST = 20;
export function questionTarget() {
  return QUESTIONS_PER_REQUEST;
}

// Buang soal yang tidak memenuhi syarat (jaga-jaga walaupun skema sudah dipaksa)
export function cleanQuestions(list, pageCount) {
  const out = [];
  const seen = new Set();
  for (const q of Array.isArray(list) ? list : []) {
    const question = String(q?.question || '').replace(/\s+/g, ' ').trim();
    const options = (Array.isArray(q?.options) ? q.options : []).map(o => String(o || '').replace(/\s+/g, ' ').trim());
    const answer = Number(q?.answer);
    if (question.length < 10 || options.length < 3 || options.length > 5 || options.some(o => !o)) continue;
    if (new Set(options.map(o => o.toLowerCase())).size !== options.length) continue;
    if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) continue;
    if (options.some(o => /^(semua|tidak ada)\b.*\b(benar|salah|jawaban)\b/i.test(o))) continue;
    const key = question.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const page = Number.isInteger(q.page) && q.page >= 1 && q.page <= Math.max(1, pageCount) ? q.page : 1;
    const item = { question, options, answer, explanation: String(q.explanation || '').replace(/\s+/g, ' ').trim().slice(0, 600), page };
    // NotebookLM: alasan singkat untuk tiap pilihan (urutan sama dengan options)
    if (Array.isArray(q.why) && q.why.length === options.length) item.why = q.why.map(w => String(w || '').replace(/\s+/g, ' ').trim().slice(0, 300));
    out.push(item);
  }
  return out;
}

export class QuizAiError extends Error {}

let clientPromise = null;
async function anthropic() {
  // Dimuat saat dibutuhkan saja: server tetap jalan walaupun paketnya belum terpasang (program lama di kontainer)
  clientPromise ||= import('@anthropic-ai/sdk')
    .then(({ default: Anthropic }) => ({ Anthropic, client: new Anthropic({ timeout: 5 * 60 * 1000, maxRetries: 2 }) }))
    .catch(e => { clientPromise = null; throw new QuizAiError('Paket Claude belum terpasang di server — bangun ulang server (docker compose build). ' + e.message); });
  return clientPromise;
}

// pages: teks per halaman (hasil baca browser admin). Mengembalikan soal yang sudah dibersihkan.
// Bank soal per file bertambah setiap admin menekan "Tambah soal AI"; batasnya agar daftar "jangan ulangi" tetap wajar
export const MAX_PER_FILE = 300;
// Gabungkan soal lama + baru; soal yang sama (beda tanda baca/huruf besar) tidak dobel
// Kalimat penjelasan bila tidak ada soal baru yang tersimpan
export function noNewReason(out, dup) {
  if (out.skipped) return out.skipped;
  const who = providerName();
  if (!out.returned) return `${who} tidak menemukan bahan soal baru di materi ini (${out.chars.toLocaleString('id-ID')} huruf teks terbaca`
    + (out.chars < 3000 ? ' — kemungkinan sebagian besar halaman berupa gambar/scan' : '') + ')';
  if (!out.questions.length) return `Soal dari ${who} tidak memenuhi syarat (pilihan kurang atau kembar)`;
  if (dup) return `${who} hanya mengulang soal yang sudah ada`;
  return 'Tidak ada soal baru';
}
export function mergeQuestions(old, fresh) {
  const seen = new Set(old.map(q => normQ(q.question)));
  const added = fresh.filter(q => { const k = normQ(q.question); if (seen.has(k)) return false; seen.add(k); return true; });
  return { all: [...old, ...added].slice(0, MAX_PER_FILE), added: added.length };
}

// Satu permintaan ke Claude (dipakai soal pilihan ganda dan essay). create: pengganti untuk tes.
async function callClaude(request, create) {
  let msg;
  if (create) msg = await create(request); // untuk tes
  else {
    const { Anthropic, client } = await anthropic();
    try {
      // Bila model menolak (pengaman keselamatan), server Anthropic otomatis mencoba model cadangan yang dianjurkan
      msg = hasFallback(request.model)
        ? await client.beta.messages.create({ ...request, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
        : await client.messages.create(request);
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new QuizAiError('ANTHROPIC_API_KEY ditolak — periksa kunci di server/.env');
      if (e instanceof Anthropic.PermissionDeniedError) throw new QuizAiError('Kunci API tidak punya izin untuk model ' + quizModel());
      if (e instanceof Anthropic.RateLimitError) throw new QuizAiError('Batas pemakaian Claude tercapai — coba lagi beberapa menit lagi');
      if (e instanceof Anthropic.BadRequestError) throw new QuizAiError('Permintaan ditolak Claude: ' + e.message);
      if (e instanceof Anthropic.APIConnectionError) throw new QuizAiError('Server tidak bisa menghubungi api.anthropic.com (internet / jaringan kampus memblokir?)');
      if (e instanceof Anthropic.APIError) throw new QuizAiError(`Claude error ${e.status ?? ''}: ${e.message}`);
      throw e;
    }
  }
  if (msg.stop_reason === 'refusal') throw new QuizAiError('Claude menolak membuat soal untuk file ini');
  if (msg.stop_reason === 'max_tokens') throw new QuizAiError('Jawaban Claude terpotong (materi terlalu panjang)');
  return msg;
}

// avoid: soal yang sudah ada di bank (Claude diminta membuat yang berbeda)
// mapel: mapel tempat file disimpan · mapels: semua mapel (untuk menilai apakah file salah folder)
export async function generateQuestions({ name, pages, avoid = [], retry = false, mapel = '', mapels = [], path = '' }, { create, fetchImpl, pollMs } = {}) {
  const text = pages.map((p, i) => `[Halaman ${i + 1}]\n${String(p || '').trim()}`).join('\n\n');
  const chars = pages.join('').replace(/\s+/g, '').length;
  if (chars < 200) return { questions: [], chars, skipped: 'Teks terlalu sedikit (kemungkinan hasil scan atau formulir)' };
  if (quizProvider() === 'notebooklm') return notebookQuestions({ name, pages, text, chars, avoid, retry, mapel }, { fetchImpl, pollMs });
  const target = questionTarget();
  const request = {
    model: quizModel(),
    max_tokens: 16000,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{
      role: 'user',
      content: `Nama file: ${name}\nDisimpan di: ${path || name}\nMapel tempat file ini disimpan: ${mapel || '(tidak diketahui)'}\n`
        + `Daftar mapel: ${mapels.join(', ') || '-'}\n\n<materi>\n${text}\n</materi>\n\n` + (avoid.length
        ? `Soal berikut SUDAH ADA di bank soal:\n${avoid.map(q => '- ' + q).join('\n')}\n\n`
          + `Buat sekitar ${target} soal BARU yang berbeda dari semua soal di atas: tanyakan bagian materi lain, `
          + `atau konsep yang sama dari sudut lain (penerapan dalam kasus, perbedaan, urutan langkah, dasar hukum, "manakah yang BUKAN"). `
          + `Jangan mengulang atau sekadar mengubah kata soal yang sudah ada. Selama materi masih punya detail yang belum ditanyakan, `
          + `buat minimal 3 soal baru; kembalikan daftar kosong hanya bila seluruh isi materi benar-benar sudah ditanyakan.`
          + (retry ? ` Percobaan sebelumnya hanya mengulang soal lama — kali ini pastikan setiap soal benar-benar baru.` : '')
        : `Buat sekitar ${target} soal pilihan ganda dari materi di atas, tersebar ke seluruh bagian materi. Bila materinya pendek, buat sebanyak yang bisa tanpa mengulang.`),
    }],
  };

  const msg = await callClaude(request, create);
  const textBlock = (msg.content || []).find(b => b.type === 'text');
  let parsed;
  try { parsed = JSON.parse(textBlock?.text || ''); } catch { throw new QuizAiError('Jawaban Claude tidak bisa dibaca'); }
  const returned = Array.isArray(parsed.questions) ? parsed.questions.length : 0;
  const subject = String(parsed.mapel_menurut_isi || '').trim().slice(0, 80) || null;
  const subjectOk = typeof parsed.mapel_sesuai === 'boolean' ? parsed.mapel_sesuai : null;
  return { questions: cleanQuestions(parsed.questions, pages.length), returned, chars, subject, subjectOk, usage: msg.usage };
}


// NotebookLM: kuis "lebih banyak soal" dari teks materi; perintah tambahan memaksa Bahasa Indonesia dan soal baru
export const NLM_SYSTEM = `Kamu menyusun soal latihan pilihan ganda untuk taruna Akademi Kepolisian (AKPOL).
Tulis SEMUA soal, pilihan jawaban, penjelasan (rationale), dan petunjuk (hint) dalam Bahasa Indonesia yang baku.
Uji pemahaman bagian materi yang penting: pengertian, tugas dan wewenang, tahapan/prosedur, dasar hukum (pasal, undang-undang), unsur, syarat, prinsip, perbandingan konsep, dan penerapan dalam kasus.
Setiap soal punya tepat satu jawaban benar dan 3 pengecoh yang masuk akal. Jangan memakai pilihan "semua benar" atau "tidak ada yang benar".
Jangan menanyakan hal remeh: nama penyusun, tanggal dokumen, nomor halaman/slide, judul file, isi kolom formulir.
Teks materi berasal dari ekstraksi PDF/PowerPoint dan bisa berantakan; pahami maksudnya dan tulis dengan ejaan yang benar.`;

async function notebookQuestions({ name, pages, text, chars, avoid, retry, mapel }, opts) {
  let instructions = NLM_SYSTEM + (mapel ? `\nMapel: ${mapel}.` : '');
  if (avoid.length) {
    instructions += `\nSoal berikut SUDAH ADA di bank soal. Buat soal BARU tentang bagian materi lain atau dari sudut lain; jangan mengulang atau sekadar mengubah kata soal ini`
      + (retry ? ' (percobaan sebelumnya hanya mengulang soal lama)' : '') + ':\n';
    // batas perintah useapi.net 10.000 huruf: soal terbaru didahulukan
    for (const q of [...avoid].reverse()) {
      const line = '- ' + q.slice(0, 200) + '\n';
      if (instructions.length + line.length > 9800) break;
      instructions += line;
    }
  }
  let quiz;
  try { quiz = await nlmQuiz({ title: name, text, instructions, quantity: 'more' }, opts); }
  catch (e) { if (e instanceof NlmError) throw new QuizAiError(e.message); throw e; }
  return { questions: cleanQuestions(fromNlm(quiz, pages), pages.length), returned: quiz.length, chars, subject: null, subjectOk: null };
}

// ——— Soal essay ———
const ESSAY_SYSTEM = `Kamu adalah dosen Akademi Kepolisian (AKPOL) yang menyusun soal latihan ESSAY (uraian) untuk taruna.
Kamu menerima teks satu file materi kuliah (hasil ekstraksi PDF / PowerPoint / Word, ditandai per halaman).

Susun soal uraian seperti soal ujian AKPOL: "Jelaskan …", "Sebutkan dan jelaskan …", "Uraikan tahapan …",
"Apa perbedaan … dan …?", "Bagaimana penerapan … dalam kasus berikut: …". Uji pemahaman bagian materi yang penting:
pengertian, tugas dan wewenang, tahapan/prosedur, dasar hukum (pasal, undang-undang), unsur, syarat, prinsip, perbandingan konsep.

Aturan:
- Bahasa Indonesia yang baku dan jelas. Soal harus bisa dipahami tanpa melihat slide.
- "answer": jawaban contoh yang lengkap dan benar menurut materi ini saja (3–8 kalimat atau daftar bernomor). Jangan memakai pengetahuan dari luar materi.
- "points": 2–6 poin penilaian singkat (masing-masing satu frasa/kalimat pendek) yang WAJIB ada di jawaban taruna agar dinilai lengkap.
- "page": nomor halaman tempat jawaban ditemukan.
- Jangan menanyakan hal remeh: nama penyusun, tanggal dokumen, nomor slide, judul file, isi kolom formulir.
- Teks bisa berantakan (kata terpecah, urutan baris tertukar). Pahami maksudnya, tetapi tulis dengan ejaan yang benar.
- Bila file hanya berisi formulir kosong, daftar hadir, jadwal, atau teks yang tidak bermakna, kembalikan daftar kosong.`;

const ESSAY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['essays'],
  properties: {
    essays: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['question', 'answer', 'points', 'page'],
        properties: {
          question: { type: 'string' },
          answer: { type: 'string' },
          points: { type: 'array', items: { type: 'string' } },
          page: { type: 'integer' },
        },
      },
    },
  },
};

export const ESSAYS_PER_REQUEST = 8;
export const MAX_ESSAYS_PER_FILE = 100;
const tidy = (t, max) => String(t || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

export function cleanEssays(list, pageCount) {
  const out = [];
  const seen = new Set();
  for (const q of Array.isArray(list) ? list : []) {
    const question = tidy(q?.question, 800).replace(/\s+/g, ' ');
    const answer = tidy(q?.answer, 3000);
    const points = (Array.isArray(q?.points) ? q.points : []).map(p => tidy(p, 300).replace(/\s+/g, ' ')).filter(p => p.length >= 3).slice(0, 8);
    if (question.length < 10 || answer.length < 20 || !points.length) continue;
    const key = normQ(question);
    if (seen.has(key)) continue;
    seen.add(key);
    const page = Number.isInteger(q.page) && q.page >= 1 && q.page <= Math.max(1, pageCount) ? q.page : 1;
    out.push({ question, answer, points, page });
  }
  return out;
}

export function mergeEssays(old, fresh) {
  const seen = new Set(old.map(q => normQ(q.question)));
  const added = fresh.filter(q => { const k = normQ(q.question); if (seen.has(k)) return false; seen.add(k); return true; });
  return { all: [...old, ...added].slice(0, MAX_ESSAYS_PER_FILE), added: added.length };
}

export async function generateEssays({ name, pages, avoid = [], mapel = '', path = '' }, { create } = {}) {
  const text = pages.map((p, i) => `[Halaman ${i + 1}]\n${String(p || '').trim()}`).join('\n\n');
  const chars = pages.join('').replace(/\s+/g, '').length;
  if (chars < 200) return { essays: [], chars, skipped: 'Teks terlalu sedikit (kemungkinan hasil scan atau formulir)' };
  const request = {
    model: quizModel(),
    max_tokens: 16000,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: ESSAY_SCHEMA } },
    system: ESSAY_SYSTEM,
    messages: [{
      role: 'user',
      content: `Nama file: ${name}\nDisimpan di: ${path || name}\nMapel: ${mapel || '(tidak diketahui)'}\n\n<materi>\n${text}\n</materi>\n\n` + (avoid.length
        ? `Soal essay berikut SUDAH ADA:\n${avoid.map(q => '- ' + q).join('\n')}\n\nBuat sekitar ${ESSAYS_PER_REQUEST} soal essay BARU tentang bagian materi lain atau dari sudut lain. Jangan mengulang soal di atas; kembalikan daftar kosong bila seluruh materi sudah ditanyakan.`
        : `Buat sekitar ${ESSAYS_PER_REQUEST} soal essay dari materi di atas, tersebar ke seluruh bagian materi. Bila materinya pendek, buat sebanyak yang bisa tanpa mengulang.`),
    }],
  };
  const msg = await callClaude(request, create);
  if (msg.stop_reason === 'refusal') throw new QuizAiError('Claude menolak membuat soal untuk file ini');
  if (msg.stop_reason === 'max_tokens') throw new QuizAiError('Jawaban Claude terpotong (materi terlalu panjang)');
  const textBlock = (msg.content || []).find(b => b.type === 'text');
  let parsed;
  try { parsed = JSON.parse(textBlock?.text || ''); } catch { throw new QuizAiError('Jawaban Claude tidak bisa dibaca'); }
  const returned = Array.isArray(parsed.essays) ? parsed.essays.length : 0;
  return { essays: cleanEssays(parsed.essays, pages.length), returned, chars, usage: msg.usage };
}

// Soal kuis dari NotebookLM (useapi.net tiruan, tanpa biaya dan tanpa internet)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-nlm-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.USEAPI_TOKEN = 'tok-test';
delete process.env.QUIZ_PROVIDER;

const opt = (text, isCorrect = false) => ({ text, rationale: isCorrect ? `Benar: ${text}.` : `Salah: ${text}.`, isCorrect });
const QUIZ = [
  { question: 'Apa langkah pertama petugas yang tiba di tempat kejadian perkara?', hint: 'Ingat urutan tindakan pertama.',
    answerOptions: [opt('Memeriksa saksi'), opt('Mengamankan dan menutup TKP', true), opt('Menyita barang bukti'), opt('Membuat laporan polisi')] },
  { question: 'Dasar hukum penyitaan barang bukti dalam KUHAP diatur pada pasal berapa?',
    answerOptions: [opt('Pasal 38 KUHAP', true), opt('Pasal 1 KUHAP'), opt('Pasal 184 KUHAP')] },
  { question: 'Soal rusak tanpa jawaban benar sama sekali?', answerOptions: [opt('A'), opt('B'), opt('C')] },
];

// useapi.net tiruan: POST /artifacts → job async; GET /jobs/{id} → processing lalu completed
const calls = [];
let mode = 'ok';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith('https://api.useapi.net/')) return realFetch(url, init);
  calls.push({ url: String(url), method: init.method, auth: init.headers?.Authorization, body: init.body ? JSON.parse(init.body) : null });
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (mode === 'quota') return json(429, { error: 'Google usage limit', code: 429, retryAt: '2026-12-08T10:00:00.000Z' });
  if (init.method === 'POST') return json(201, { jobid: 'job:1', type: 'quiz', status: 'pending' });
  const polls = calls.filter(c => c.method === 'GET').length;
  if (polls < 2) return json(200, { jobid: 'job:1', status: 'processing' });
  if (mode === 'failed') return json(200, { jobid: 'job:1', status: 'failed', error: { code: 'generation_failed', message: 'x' } });
  return json(200, { jobid: 'job:1', status: 'completed', result: { title: 'Kuis', content: { quiz: QUIZ } } });
};

const { createApp } = await import('../src/app.js');
const { admins } = await import('../src/auth.js');
const { items } = await import('../src/db.js');
const { quizProvider, aiEnabled, generateQuestions, quizStore } = await import('../src/ai-quiz.js');
const { fromNlm, guessPage } = await import('../src/notebooklm.js');

const PAGES = [
  'Pendahuluan mata kuliah reserse. '.repeat(10),
  'Tindakan pertama di tempat kejadian perkara: petugas mengamankan dan menutup TKP dengan garis polisi. '.repeat(4),
  'Penyitaan barang bukti diatur dalam Pasal 38 KUHAP dan harus dengan izin ketua pengadilan negeri. '.repeat(4),
];

let server, base, cookie = '';
before(async () => {
  admins.set('admin', 'rahasia123');
  server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  items.insert({ id: 'fRes', name: 'Reserse', is_folder: true, folder_id: null });
  items.insert({ id: 'pTkp', name: 'Penanganan TKP.pdf', folder_id: 'fRes', mime: 'application/pdf' });
  const r = await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ action: 'login', username: 'admin', password: 'rahasia123' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => { server.close(); globalThis.fetch = realFetch; });

test('USEAPI_TOKEN terisi → NotebookLM yang menyusun soal pilihan ganda', () => {
  assert.equal(quizProvider(), 'notebooklm');
  assert.equal(aiEnabled(), true);
  process.env.QUIZ_PROVIDER = 'claude';
  assert.equal(quizProvider(), 'claude');
  delete process.env.QUIZ_PROVIDER;
});

test('soal NotebookLM diubah ke bentuk bank soal, halaman ditebak dari isi', () => {
  const qs = fromNlm(QUIZ, PAGES);
  assert.equal(qs.length, 2, 'soal tanpa jawaban benar dibuang');
  assert.deepEqual(qs[0].options, ['Memeriksa saksi', 'Mengamankan dan menutup TKP', 'Menyita barang bukti', 'Membuat laporan polisi']);
  assert.equal(qs[0].answer, 1);
  assert.match(qs[0].explanation, /^Benar: Mengamankan/);
  assert.doesNotMatch(qs[0].explanation, /Petunjuk/);
  assert.equal(qs[0].why.length, qs[0].options.length);
  assert.equal(qs[0].page, 2);
  assert.equal(qs[1].options.length, 3);
  assert.equal(qs[1].page, 3);
  assert.equal(guessPage(PAGES, ''), 1);
});

test('generateQuestions: satu kuis one-shot async, ditunggu sampai selesai', async () => {
  calls.length = 0; mode = 'ok';
  const out = await generateQuestions({ name: 'Penanganan TKP.pdf', pages: PAGES, avoid: ['Soal lama tentang olah TKP?'], mapel: 'Reserse' }, { pollMs: 1 });
  assert.equal(out.questions.length, 2);
  assert.equal(out.returned, 3);
  const post = calls[0];
  assert.equal(post.url, 'https://api.useapi.net/v1/gemini-notebook/artifacts');
  assert.equal(post.auth, 'Bearer tok-test');
  assert.equal(post.body.type, 'quiz');
  assert.equal(post.body.deleteNotebook, true);
  assert.equal(post.body.quantity, 'more');
  assert.match(post.body.text, /\[Halaman 2\]/);
  assert.match(post.body.instructions, /Bahasa Indonesia/);
  assert.match(post.body.instructions, /Soal lama tentang olah TKP/);
  assert.ok(post.body.instructions.length <= 10000);
  assert.equal(calls.filter(c => c.method === 'GET').length, 2);
  assert.equal(calls[1].url, 'https://api.useapi.net/v1/gemini-notebook/jobs/job%3A1');
});

test('batas pemakaian dan kegagalan Google dijelaskan ke admin', async () => {
  mode = 'quota';
  await assert.rejects(generateQuestions({ name: 'x', pages: PAGES }, { pollMs: 1 }), /Batas pemakaian NotebookLM tercapai — bisa dipakai lagi sekitar/);
  calls.length = 0; mode = 'failed';
  await assert.rejects(generateQuestions({ name: 'x', pages: PAGES }, { pollMs: 1 }), /NotebookLM gagal membuat kuis/);
  mode = 'ok';
});

test('endpoint /api/quiz menyimpan soal NotebookLM; essay tetap butuh Claude', async () => {
  calls.length = 0; mode = 'ok';
  const post = body => fetch(base + '/api/quiz', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie }, body: JSON.stringify(body) });
  const r = await (await post({ id: 'pTkp', pages: PAGES })).json();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.added, 2);
  assert.equal(quizStore.get('pTkp').questions.length, 2);
  const list = await (await fetch(base + '/api/quiz?folder=fRes')).json();
  assert.equal(list.aiName, 'NotebookLM');
  assert.equal(list.essayAi, false);
  const e = await post({ id: 'pTkp', pages: PAGES, kind: 'essay' });
  assert.equal(e.status, 400);
  assert.match((await e.json()).error, /butuh Claude/);
});

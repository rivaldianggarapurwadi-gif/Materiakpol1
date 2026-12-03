// Soal kuis buatan AI: endpoint /api/quiz, penyimpanan, dan permintaan ke Claude (lewat server tiruan, tanpa biaya).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-aiquiz-'));
process.env.DATA_DIR = path.join(tmp, 'data');

// Server Claude tiruan: mencatat permintaan dan membalas soal
const seen = [];
let reply = null;
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    seen.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
});

const { createApp } = await import('../src/app.js');
const { admins } = await import('../src/auth.js');
const { items } = await import('../src/db.js');
const { cleanQuestions, questionTarget } = await import('../src/ai-quiz.js');

let server, base, cookie = '';
before(async () => {
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  admins.set('admin', 'rahasia123');
  server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  items.insert({ id: 'fRes', name: 'Reserse', is_folder: true, folder_id: null });
  items.insert({ id: 'pTkp', name: 'Penanganan TKP.pdf', folder_id: 'fRes', mime: 'application/pdf' });
  items.insert({ id: 'pForm', name: 'Blangko LP.pdf', folder_id: 'fRes', mime: 'application/pdf' });
});
after(() => { server.close(); fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const post = (body, headers = {}) => fetch(base + '/api/quiz', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: JSON.stringify(body),
}).then(async r => ({ status: r.status, data: await r.json() }));
const folder = () => fetch(base + '/api/quiz?folder=fRes').then(r => r.json());

const pages = [
  'Tempat Kejadian Perkara (TKP) adalah tempat dimana suatu tindak pidana dilakukan atau terjadi dan tempat lain dimana barang bukti ditemukan. '.repeat(3),
  'Tindakan pertama di TKP meliputi pertolongan korban, penangkapan pelaku, dan penutupan serta pengamanan TKP agar barang bukti tidak rusak. '.repeat(3),
];
const good = { question: 'Apa yang dimaksud dengan Tempat Kejadian Perkara (TKP)?', options: ['Tempat tindak pidana terjadi atau barang bukti ditemukan', 'Kantor tempat laporan polisi dibuat', 'Ruang pemeriksaan tersangka', 'Tempat penyimpanan barang sitaan'], answer: 0, explanation: 'Materi halaman 1 mendefinisikan TKP.', page: 1 };

test('only good questions are kept', () => {
  const out = cleanQuestions([
    good,
    { ...good },                                                          // duplikat
    { ...good, question: 'Pilihan kurang?', options: ['a', 'b', 'c'] },
    { ...good, question: 'Pilihan ganda ganda sama?', options: ['x', 'x', 'y', 'z'] },
    { ...good, question: 'Indeks jawaban salah ya?', answer: 4 },
    { ...good, question: 'Ada pilihan semua benar?', options: ['a', 'b', 'c', 'Semua jawaban benar'] },
    { ...good, question: 'Halaman di luar jangkauan?', page: 99 },
  ], 2);
  assert.equal(out.length, 2);
  assert.equal(out[1].page, 1);
  assert.equal(questionTarget(), 20);
});

test('students can read, only admins can generate', async () => {
  const r = await folder();
  assert.equal(r.ok, true);
  assert.equal(r.ai, false);            // belum ada kunci API
  assert.deepEqual(r.files, []);
  assert.equal((await post({ id: 'pTkp', pages })).status, 401);
  const login = await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', username: 'admin', password: 'rahasia123' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
  const noKey = await post({ id: 'pTkp', pages });
  assert.equal(noKey.status, 400);
  assert.match(noKey.data.error, /ANTHROPIC_API_KEY/);
  assert.equal((await post({ id: 'pTkp', pages }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
});

test('admin generates questions once per file; everyone gets them', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key';
  reply = {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
    content: [{ type: 'text', text: JSON.stringify({ questions: [good, { ...good, question: 'Rusak', options: ['a'] }] }) }],
    usage: { input_tokens: 900, output_tokens: 300 },
  };
  const r = await post({ id: 'pTkp', pages });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.count, 1);

  // what was sent to Claude
  assert.equal(seen.length, 1);
  const sent = seen[0];
  assert.ok(sent.headers['x-api-key'] === 'test-key' || sent.headers.authorization === 'Bearer test-key');
  assert.equal(sent.body.model, 'claude-haiku-5-5');       // default: the cheapest model
  assert.equal(sent.body.fallbacks, undefined);             // Haiku has no server-side fallback
  assert.equal(sent.headers['anthropic-beta'], undefined);
  assert.equal(sent.body.output_config.format.type, 'json_schema');
  assert.match(sent.body.messages[0].content, /\[Halaman 2\]\nTindakan pertama/);
  assert.match(sent.body.system, /AKPOL/);

  // stored and visible to everyone
  const saved = await fetch(base + '/api/quiz?folder=fRes').then(x => x.json());
  assert.equal(saved.ai, true);
  assert.equal(saved.files.length, 1);
  assert.equal(saved.files[0].name, 'Penanganan TKP.pdf');
  assert.equal(saved.files[0].questions[0].options[0], good.options[0]);

  // second request uses the stored questions (no new cost) unless forced
  assert.equal((await post({ id: 'pTkp', pages })).data.cached, true);
  assert.equal(seen.length, 1);
  // a bigger model can be chosen in .env; then refusals fall back automatically
  process.env.QUIZ_MODEL = 'claude-opus-5-5';
  await post({ id: 'pTkp', pages, force: true });
  assert.equal(seen.length, 2);
  assert.equal(seen[1].body.model, 'claude-opus-5-5');
  assert.equal(seen[1].body.fallbacks, 'default');
  assert.match(seen[1].headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  delete process.env.QUIZ_MODEL;
});

test('"Tambah soal AI" adds new questions to the bank and tells Claude what already exists', async () => {
  const before = (await folder()).files.find(f => f.id === 'pTkp').questions;
  const fresh = { ...good, question: 'Apa tindakan pertama petugas yang tiba di TKP?', options: ['Menolong korban dan mengamankan TKP', 'Membuat berita acara', 'Menghubungi media', 'Memanggil saksi ke kantor'] };
  reply = { ...reply, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ questions: [{ ...good, question: good.question.toUpperCase() }, fresh] }) }] };
  const r = await post({ id: 'pTkp', pages, more: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.added, 1);                                   // the repeated question is not stored twice
  assert.equal(r.data.count, before.length + 1);
  const sent = seen[seen.length - 1].body.messages[0].content;
  assert.match(sent, /SUDAH ADA/);
  assert.ok(sent.includes('- ' + good.question));
  const after = (await folder()).files.find(f => f.id === 'pTkp').questions;
  assert.deepEqual(after.map(q => q.question), [...before.map(q => q.question), fresh.question]);
});

test('when Claude only repeats old questions it is asked once more, and the reason is reported', async () => {
  const calls = seen.length;
  reply = { ...reply, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ questions: [good] }) }] };
  const r = await post({ id: 'pTkp', pages, more: true });
  assert.equal(r.data.added, 0);
  assert.equal(seen.length, calls + 2);
  assert.match(seen[seen.length - 1].body.messages[0].content, /hanya mengulang soal lama/);
  assert.match(r.data.reason, /mengulang soal yang sudah ada/);
  reply = { ...reply, content: [{ type: 'text', text: JSON.stringify({ questions: [] }) }] };
  const empty = await post({ id: 'pTkp', pages, more: true });
  assert.match(empty.data.reason, /tidak menemukan bahan soal baru .*huruf teks terbaca/);
});

test('blank forms are not sent to Claude; refusals are reported', async () => {
  const calls = seen.length;
  const blank = await post({ id: 'pForm', pages: ['Nama : ........', 'Alamat : ........'] });
  assert.equal(blank.status, 200);
  assert.equal(blank.data.count, 0);
  assert.match(blank.data.skipped, /Teks terlalu sedikit/);
  assert.equal(seen.length, calls);

  reply = { ...reply, stop_reason: 'refusal', content: [] };
  const refused = await post({ id: 'pTkp', pages, force: true });
  assert.equal(refused.status, 502);
  assert.match(refused.data.error, /menolak/);
});

test('Claude is told the subject; a misfiled file is flagged; admins can delete one question', async () => {
  items.insert({ id: 'fBin', name: 'Binmas', is_folder: true, folder_id: null });
  items.insert({ id: 'pSalah', name: 'Olah TKP.pdf', folder_id: 'fBin', mime: 'application/pdf' });
  reply = { ...reply, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ mapel_menurut_isi: 'Reserse', mapel_sesuai: false, questions: [good] }) }] };
  const r = await post({ id: 'pSalah', pages });
  assert.equal(r.data.subjectOk, false);
  const sent = seen[seen.length - 1].body;
  assert.match(sent.messages[0].content, /Mapel tempat file ini disimpan: Binmas/);
  assert.match(sent.messages[0].content, /Daftar mapel: .*Reserse.*Binmas|Daftar mapel: .*Binmas.*Reserse/);
  assert.ok(sent.output_config.format.schema.required.includes('mapel_sesuai'));
  const bin = await fetch(base + '/api/quiz?folder=fBin').then(x => x.json());
  assert.equal(bin.files[0].subjectOk, false);
  assert.equal(bin.files[0].subject, 'Reserse');

  // moving the file to the right subject clears the flag
  await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ action: 'move', id: 'pSalah', folder_id: 'fRes' }) });
  assert.equal((await folder()).files.find(f => f.id === 'pSalah').subjectOk, null);
  await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ action: 'move', id: 'pSalah', folder_id: 'fBin' }) });

  // remove one question (admin only)
  const rm = body => fetch(base + '/api/quiz/remove', { method: 'POST', headers: { 'Content-Type': 'application/json', ...body.headers }, body: JSON.stringify(body.data) }).then(x => x.status);
  assert.equal(await rm({ data: { id: 'pSalah', question: good.question } }), 401);
  assert.equal(await rm({ data: { id: 'pSalah', question: good.question }, headers: { Cookie: cookie } }), 200);
  assert.equal((await fetch(base + '/api/quiz?folder=fBin').then(x => x.json())).files[0].questions.length, 0);
  assert.equal(await rm({ data: { id: 'pSalah', question: good.question }, headers: { Cookie: cookie } }), 404);
});

test('essay questions: stored separately, merged without duplicates, removable by admins', async () => {
  const essay = { question: 'Jelaskan tindakan pertama di Tempat Kejadian Perkara (TKP)!', answer: 'Tindakan pertama di TKP meliputi pertolongan korban, penangkapan pelaku, serta penutupan dan pengamanan TKP.', points: ['Pertolongan korban', 'Penangkapan pelaku', 'Pengamanan TKP'], page: 2 };
  const essayReply = list => ({ id: 'msg_e', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_sequence: null,
    content: [{ type: 'text', text: JSON.stringify({ essays: list }) }], usage: { input_tokens: 900, output_tokens: 300 } });
  const before = (await folder()).files.find(f => f.id === 'pTkp');
  reply = essayReply([essay, { ...essay }, { question: 'Rusak', answer: '', points: [], page: 1 }]);
  const n = seen.length;
  const r = await post({ id: 'pTkp', pages, kind: 'essay' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.added, 1);
  assert.match(seen[n].body.system, /ESSAY/);
  const f = (await folder()).files.find(x => x.id === 'pTkp');
  assert.equal(f.essays.length, 1);
  assert.deepEqual(f.essays[0].points, essay.points);
  assert.equal(f.questions.length, before.questions.length);      // multiple-choice bank untouched
  // asking again: Claude is told what exists; a repeat is not stored twice
  reply = essayReply([essay]);
  const again = await post({ id: 'pTkp', pages, kind: 'essay' });
  assert.equal(again.data.added, 0);
  assert.match(again.data.reason, /mengulang/);
  assert.match(seen.at(-1).body.messages[0].content, /SUDAH ADA/);
  // a file without multiple-choice questions can still get essays
  reply = essayReply([{ ...essay, question: 'Uraikan isi blangko laporan polisi!' }]);
  items.insert({ id: 'pEss', name: 'Materi essay.pdf', folder_id: 'fRes', mime: 'application/pdf' });
  assert.equal((await post({ id: 'pEss', pages, kind: 'essay' })).data.added, 1);
  // remove one essay
  const rm = await fetch(base + '/api/quiz/remove', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ id: 'pTkp', question: essay.question, kind: 'essay' }) });
  assert.equal(rm.status, 200);
  assert.equal((await folder()).files.find(x => x.id === 'pTkp').essays.length, 0);
  await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ action: 'delete', id: 'pEss' }) });
});

test('deleting a file removes its questions', async () => {
  await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ action: 'delete', id: 'pTkp' }) });
  assert.deepEqual((await folder()).files.map(f => f.id), ['pForm']); // the blank form keeps its (empty) entry, so it isn't sent again
  const { quizStore } = await import('../src/ai-quiz.js');
  assert.equal(quizStore.get('pTkp'), null);
});

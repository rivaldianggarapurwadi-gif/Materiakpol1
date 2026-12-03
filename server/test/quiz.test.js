// Quiz generator (assets/quiz.mjs): questions come only from the uploaded material.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { buildQuiz, units } = await import('../../assets/quiz.mjs');

const docs = [
  { id: 'a', name: '1. Hakikat Reserse.pptx', pages: [
    'HAKIKAT RESERSE\n• Reserse adalah fungsi kepolisian yang bertugas melakukan penyelidikan dan penyidikan tindak pidana.\n• Penyelidikan adalah serangkaian tindakan penyelidik untuk mencari dan menemukan suatu peristiwa yang diduga sebagai tindak pidana.',
    '• Penyidikan merupakan serangkaian tindakan penyidik untuk mencari serta mengumpulkan bukti yang membuat terang tindak pidana.\n• Alat bukti yang sah diatur dalam Pasal 184 KUHAP terdiri dari keterangan saksi, keterangan ahli, surat, petunjuk dan keterangan terdakwa.',
    '• Tempat Kejadian Perkara (TKP) adalah tempat dimana suatu tindak pidana dilakukan atau terjadi dan tempat lain dimana barang bukti ditemukan.\n• Olah TKP dilakukan oleh penyidik untuk mencari barang bukti dan keterangan saksi di tempat kejadian.',
  ] },
  { id: 'b', name: 'Modul Polri.pdf', pages: [
    'Kepolisian Negara Republik Indonesia diatur dalam Undang-Undang Nomor 2 Tahun 2002 tentang Kepolisian Negara Republik Indonesia. Tugas pokok Polri adalah memelihara keamanan dan ketertiban masyarakat, menegakkan hukum, serta memberikan perlindungan kepada masyarakat.',
    'Laporan Polisi Model A adalah laporan yang dibuat oleh anggota Polri yang mengalami, mengetahui atau menemukan langsung peristiwa yang terjadi. Laporan Polisi Model B merupakan laporan yang dibuat oleh anggota Polri atas laporan yang diterima dari masyarakat.',
    'Penyidik Polri wajib membuat berita acara pemeriksaan saksi dan tersangka. Berita acara pemeriksaan ditandatangani oleh penyidik dan pihak yang diperiksa. Keterangan saksi yang diperiksa dicatat dalam berita acara pemeriksaan.',
  ] },
];

test('slides become clean sentences', () => {
  const u = units('JUDUL SLIDE\n• Reserse adalah fungsi kepolisian yang bertugas melakukan penyelidikan.\n12');
  assert.deepEqual(u, ['Reserse adalah fungsi kepolisian yang bertugas melakukan penyelidikan.']);
});

test('PDF lines cut mid-sentence are joined again', () => {
  const u = units('Kepolisian Negara Republik Indonesia diatur dalam Undang-Undang Nomor 2 Tahun\n2002 tentang Kepolisian Negara Republik Indonesia.\n• Butir baru di slide yang berikutnya cukup panjang.');
  assert.deepEqual(u, ['Kepolisian Negara Republik Indonesia diatur dalam Undang-Undang Nomor 2 Tahun 2002 tentang Kepolisian Negara Republik Indonesia.', 'Butir baru di slide yang berikutnya cukup panjang.']);
});

test('builds a varied quiz with 4 distinct options and a correct answer', () => {
  const qs = buildQuiz(docs, { count: 10, seed: 42 });
  assert.ok(qs.length >= 8, 'got ' + qs.length);
  const types = new Set(qs.map(q => q.type));
  assert.ok(types.has('cloze') && (types.has('def') || types.has('term')), [...types].join());
  for (const q of qs) {
    assert.equal(q.options.length, 4);
    assert.equal(new Set(q.options.map(o => o.toLowerCase())).size, 4, 'distinct options');
    assert.ok(q.answer >= 0 && q.answer < 4);
    assert.ok(['a', 'b'].includes(q.source.id) && q.source.page >= 1);
    if (q.type === 'cloze') assert.match(q.prompt, /quiz-blank/);
  }
  console.log(qs.map(q => `[${q.type}] ${q.prompt.replace(/<[^>]+>/g, '').slice(0, 110)}\n    ✓ ${q.options[q.answer]}  ✗ ${q.options.filter((_, i) => i !== q.answer).join(' | ')}`).join('\n'));
});

test('same seed → same quiz; too little material → few questions', () => {
  assert.deepEqual(buildQuiz(docs, { seed: 7 }), buildQuiz(docs, { seed: 7 }));
  assert.ok(buildQuiz([{ id: 'x', name: 'x', pages: ['Foto kegiatan'] }]).length === 0);
});

test('slide decks with short bullets still give a full quiz (list questions)', async () => {
  const deck = [
    'TUGAS RESERSE\n• Menerima laporan dan pengaduan\n• Melakukan penyelidikan\n• Melakukan penyidikan tindak pidana\n• Membina fungsi identifikasi',
    'PRINSIP PENYIDIKAN\n• Asas praduga tak bersalah\n• Persamaan di muka hukum\n• Hak mendapat bantuan hukum\n• Peradilan cepat, sederhana dan biaya ringan',
    'ALAT BUKTI SAH (PASAL 184 KUHAP)\n1. Keterangan saksi\n2. Keterangan ahli\n3. Surat\n4. Petunjuk\n5. Keterangan terdakwa',
    'TAHAP PENYIDIKAN\n• Penyelidikan\n• Penindakan\n• Pemeriksaan\n• Penyelesaian dan penyerahan berkas perkara',
  ];
  const qs = buildQuiz([{ id: 'p', name: 'deck.pptx', pages: deck }], { seed: 3 });
  assert.ok(qs.length >= 8, 'got ' + qs.length);
  assert.ok(qs.some(q => q.type === 'list' || q.type === 'list-not'));
  for (const q of qs) assert.equal(new Set(q.options.map(o => o.toLowerCase())).size, 4);
});

test('blank forms and dotted placeholders never become questions', async () => {
  const { meaningful, cleanPage } = await import('../../assets/quiz.mjs');
  // the owner's real case: a blank LP Model A form produced "Yang BUKAN termasuk R2 adalah… ……… / Kendaraan / R2 3 Unit"
  const form = 'LAPORAN POLISI MODEL A\nNomor : LP/A/........./......./2026\nR2\n………\nKendaraan\nR2 3 Unit\nPolisi\nNama pelapor : ..............................\nAlamat : ..............................\nUraian kejadian : ..............................';
  assert.equal(cleanPage(form), '');
  assert.equal(meaningful('R2'), false);
  assert.equal(meaningful('………'), false);
  assert.equal(meaningful('Keterangan saksi'), true);
  const qs = buildQuiz([
    { id: 'f1', name: '1.A. DESAIN SIMULASI PRAKTEK LP MODEL A.pdf', pages: [form, form] },
    { id: 'f2', name: '3. 24 OKTOBER 2026 TRI WIDADA FIX..... BLANGKO LP MODEL A.pdf', pages: ['TUGAS RESERSE\n• Menerima laporan dan pengaduan\n• Melakukan penyelidikan\n• Melakukan penyidikan tindak pidana'] },
  ], { seed: 1 });
  assert.deepEqual(qs, []);
});

test('multiple-choice questions written in the material are used as they are', async () => {
  const { parseMCQ } = await import('../../assets/quiz.mjs');
  const tentir = {
    id: 't', name: 'Tentir Reserse.pdf', pages: [
      'LATIHAN SOAL RESERSE\n1. Alat bukti yang sah menurut Pasal 184 KUHAP, kecuali…\nA. Keterangan saksi\nB. Keterangan ahli\nC. Pengakuan media massa\nD. Petunjuk\nJawaban: C\n' +
      '2. Laporan yang dibuat oleh anggota Polri yang mengalami atau mengetahui langsung peristiwa disebut\nlaporan polisi model…\nA. A    B. B    C. C    D. D\nKunci: A',
      '3. Tempat dimana suatu tindak pidana dilakukan disebut…\na. TKP\nb. SPKT\nc. Mapolres\nd. Lapas\ne. Rutan\n\nKUNCI JAWABAN\n3. A',
    ] };
  const found = parseMCQ(tentir);
  assert.equal(found.length, 3);
  assert.equal(found[0].options[found[0].answer], 'Pengakuan media massa');
  assert.match(found[1].text, /disebut laporan polisi model…$/);
  assert.equal(found[1].options[found[1].answer], 'A');
  assert.equal(found[2].options.length, 5);
  assert.equal(found[2].options[found[2].answer], 'TKP');

  const qs = buildQuiz([tentir, ...docs], { count: 10, seed: 5 });
  const written = qs.filter(q => q.type === 'written');
  assert.equal(written.length, 3);
  for (const q of written) assert.ok(q.options.length >= 3 && q.options.length <= 4);
  assert.equal(written.find(q => /Tempat dimana/.test(q.prompt)).options.includes('TKP'), true);
});

test('PDF text split into letter pieces is joined back into words', async () => {
  const { joinTextItems, broken } = await import('../../assets/quiz.mjs');
  // how PowerPoint→PDF stores "pelaksanaan dan pengembangan penyidikan": pieces placed right next to each other
  const size = 20, w = s => s.length * 10;
  const pieces = [['pelaksanaan', 0], ['d', 1], ['an', 0], ['pe', 1], ['nge', 0], ['mbangan', 0], ['pe', 1], ['nyi', 0], ['d', 0], ['i', 0], ['kan', 0]];
  let x = 0;
  const items = pieces.map(([str, space]) => { x += space ? 6 : 0; const it = { str, transform: [size, 0, 0, size, x, 500], width: w(str), hasEOL: false }; x += w(str); return it; });
  items.push({ str: 'selanjutnya.', transform: [size, 0, 0, size, 0, 470], width: 120, hasEOL: true });
  assert.equal(joinTextItems(items), 'pelaksanaan dan pengembangan penyidikan\nselanjutnya.\n');
  assert.equal(broken('Sebagai bahan untuk pelaksanaan d an pe nge mbangan pe nyi d i kan selanjutnya'), true);
  assert.equal(broken('Penyidik Polri wajib membuat berita acara pemeriksaan saksi dan tersangka di TKP'), false);
});

test('menjodohkan: one right answer per statement, distractors never duplicate an answer', async () => {
  const { buildMatching } = await import('../../assets/quiz.mjs');
  const mk = (q, a, wrong) => ({ prompt: q, options: [a, ...wrong], answer: 0 });
  const qs = [
    mk('Perpanjangan penahanan oleh penuntut umum', '40 hari', ['20 hari', '60 hari', '30 hari']),
    mk('Penghentian penyidikan diberitahukan kepada', 'Penuntut Umum', ['Hakim', 'Advokat', 'Korban']),
    mk('Tidak dapat dituntut dua kali atas perkara yang sama', 'Nebis in Idem', ['Fair Trial', 'Legalitas', 'Equality before the law']),
    mk('Peradilan yang adil dan tidak memihak', 'Fair Trial', ['Nebis in Idem', 'Legalitas', 'Penyidikan']),
    mk('Jawaban kembar', '40 hari', ['1', '2', '3']),                      // same answer as the first → skipped
    mk('Jawaban terlalu panjang', 'x'.repeat(200), ['a', 'b', 'c']),
  ];
  let seed = 1; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const m = buildMatching(qs, { count: 10, rand });
  assert.equal(m.pairs.length, 4);
  for (const p of m.pairs) assert.equal(m.right[p.right], p.answer);   // the letter points at the right answer
  assert.equal(new Set(m.right.map(t => t.toLowerCase())).size, m.right.length); // no duplicate in the right column
  assert.ok(m.right.length > m.pairs.length);                           // there are distractors
  assert.equal(buildMatching(qs, { count: 2, rand }).pairs.length, 2);
});

test('essay: key points already written in the answer are detected', async () => {
  const { essayHits } = await import('../../assets/quiz.mjs');
  const points = ['Pertolongan pertama kepada korban', 'Penangkapan pelaku', 'Pengamanan TKP dengan garis polisi'];
  assert.deepEqual(essayHits('Petugas memberi pertolongan kepada korban lalu melakukan penangkapan terhadap pelaku.', points), [true, true, false]);
  assert.deepEqual(essayHits('', points), [false, false, false]);
});

test('official question banks (assets/soal/*.json) are complete and consistent', async () => {
  const fs = await import('node:fs');
  const dir = new URL('../../assets/soal/', import.meta.url);
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const b = JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8'));
    assert.ok(b.mapel && b.source, f);
    for (const q of b.mcq || []) {
      assert.ok(q.question.length > 10 && q.options.length >= 4, f + ': ' + q.question);
      assert.ok(Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length, f + ': ' + q.question);
    }
    for (const set of b.match || []) for (const it of set.items) assert.ok(it.answer >= 0 && it.answer < set.options.length, f + ': ' + it.statement);
    for (const e of b.essays || []) assert.ok(e.question.length > 20 && e.answer.length > 100 && e.points.length >= 2, f + ': ' + e.question.slice(0, 40));
  }
  const kb = JSON.parse(fs.readFileSync(new URL('karakter-kebhayangkaraan.json', dir), 'utf8'));
  assert.equal(kb.mcq.length, 15);
  assert.equal(kb.mcq.map(q => 'ABCDE'[q.answer]).join(''), 'DABBCDABEBABDEC'); // highlighted answers in the tentir
  assert.equal(kb.match[0].items.length, 10);
  assert.equal(kb.match[0].options.length, 15);
  assert.equal(kb.match[0].items.map(i => 'ABCDEFGHIJKLMNO'[i.answer]).join(''), 'FMELHOIGDA');
  assert.equal(kb.essays.length, 5);
});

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

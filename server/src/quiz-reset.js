// Hapus SEMUA soal kuis AI (pilihan ganda + essay), supaya dibuat ulang dengan NotebookLM.
// Salinan disimpan dulu di data/backups/quiz-ai-<waktu>.json; kembalikan dengan:  node src/quiz-reset.js --restore <file>
// Jalankan di server:  docker compose exec app node src/quiz-reset.js
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db } from './db.js';
import './ai-quiz.js'; // memastikan tabel quiz_ai ada

const [, , flag, file] = process.argv;
const count = rows => rows.reduce((n, r) => n + JSON.parse(r.questions || '[]').length + JSON.parse(r.essays || '[]').length, 0);

if (flag === '--restore') {
  if (!file) { console.error('Pakai: node src/quiz-reset.js --restore <file cadangan>'); process.exit(1); }
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cols = ['item_id', 'model', 'questions', 'chars', 'created_at', 'subject', 'subject_ok', 'essays'];
  const ins = db.prepare(`INSERT OR REPLACE INTO quiz_ai (${cols}) VALUES (${cols.map(() => '?')})`);
  for (const r of rows) ins.run(...cols.map(c => r[c] ?? null));
  console.log(`Dikembalikan: ${rows.length} file, ${count(rows)} soal.`);
} else {
  const rows = db.prepare('SELECT * FROM quiz_ai').all();
  fs.mkdirSync(config.backupDir, { recursive: true });
  const out = path.join(config.backupDir, `quiz-ai-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(out, JSON.stringify(rows));
  db.prepare('DELETE FROM quiz_ai').run();
  console.log(`Dihapus: ${rows.length} file, ${count(rows)} soal.\nCadangan: ${out}`);
}

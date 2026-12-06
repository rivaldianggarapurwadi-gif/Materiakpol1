// File kembar: nama dan ukuran sama di folder yang sama (mis. terupload / terpindah dua kali).
// Satu disimpan (yang sudah siap diproses, punya soal kuis AI, lalu yang paling lama), sisanya masuk sampah.
import { items } from './db.js';
import { trashItem } from './storage.js';
import { quizStore } from './ai-quiz.js';

export function findDuplicates() {
  const groups = new Map();
  for (const it of items.all()) {
    if (it.is_folder || !it.file || !(it.size > 0)) continue;
    const key = `${it.folder_id || ''}\u0000${it.name.toLowerCase()}\u0000${it.size}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const rank = it => [it.status === 'ready' ? 0 : it.status === 'processing' ? 1 : 2, quizStore.get(it.id) ? 0 : 1, it.created_at];
  const cmp = (a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return 0; };
  return [...groups.values()].filter(g => g.length > 1).map(g => { const s = [...g].sort(cmp); return { keep: s[0], remove: s.slice(1) }; });
}

export async function dedupe({ apply = false, log = console.log } = {}) {
  const dups = findDuplicates();
  let removed = 0;
  for (const { keep, remove } of dups) {
    log(`${keep.name}: simpan 1, ${apply ? 'hapus' : 'akan dihapus'} ${remove.length}`);
    if (!apply) continue;
    for (const it of remove) {
      await trashItem(it.id, it.file);
      quizStore.delete(it.id);
      items.delete(it.id);
      removed++;
    }
  }
  if (!dups.length) log('Tidak ada file kembar.');
  else if (!apply) log(`\n${dups.length} file punya kembaran. Jalankan dengan --apply untuk membersihkan (yang dihapus masuk sampah dulu).`);
  return { groups: dups.length, removed };
}

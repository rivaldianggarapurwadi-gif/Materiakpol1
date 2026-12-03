// Sort the library into one top-level folder per subject (mapel), matching item names against keywords,
// then give every mapel exactly the subfolders MATERI DOSEN / TENTIR PDF / TENTIR PPT / VIDEO and move everything
// inside the mapel into them (old folders such as "PPT", "PPT Dosen", "Tentir", "Video" are merged and removed).
// Default is a dry run that only prints the plan; pass apply: true to move things.
//   node src/cli.js organize-mapel           (lihat rencana)
//   node src/cli.js organize-mapel --apply   (jalankan)
import { items, uid } from './db.js';

// Folder names, in display order, with the words that identify each subject.
// Add words here if files are left unsorted (lowercase; whole words only).
export const MAPEL = [
  { name: 'Binmas', words: ['binmas', 'bimbingan masyarakat', 'polmas', 'pemolisian masyarakat', 'perpolisian masyarakat', 'pokdar'] },
  { name: 'Manajemen Bin Polri', words: ['manajemen bin polri', 'manajemen bin', 'manajemen pembinaan', 'bin polri', 'mbp', 'manbin'] },
  { name: 'Reserse', words: ['reserse', 'reskrim', 'serse', 'penyidikan', 'penyelidikan', 'krimum', 'krimsus', 'narkoba', 'forensik', 'lp model', 'tkp'] },
  { name: 'Administrasi Kepolisian', words: ['administrasi kepolisian', 'adm kepolisian', 'adm pol', 'admpol', 'adminpol', 'administrasi polri', 'adm', 'administrasi'] },
  { name: 'IELTS', words: ['ielts', 'english', 'bahasa inggris', 'toefl', 'listening', 'speaking'] },
  { name: 'Lantas', words: ['lantas', 'lalu lintas', 'lalin', 'laka', 'kecelakaan lalu lintas', 'sim'] },
  { name: 'Karakter Kebhayangkaraan', words: ['kb', 'karakter kebhayangkaraan', 'kebhayangkaraan'] },
  { name: 'Sabhara', words: ['sabhara', 'samapta', 'dalmas', 'turjawali'] },
  { name: 'TIK', words: ['tik', 'teknologi informasi', 'komputer', 'informatika'] },
  { name: 'Polair', words: ['polair', 'polairud', 'polisi air', 'perairan', 'kepolisian perairan'] },
  { name: 'Intel', words: ['intel', 'intelijen', 'intelkam', 'baintelkam'] },
];

// Subfolders inside every mapel folder, in display order.
export const SUBFOLDERS = ['MATERI DOSEN', 'TENTIR PDF', 'TENTIR PPT', 'VIDEO'];
const [MATERI, TPDF, TPPT, VIDEO] = SUBFOLDERS;
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|3gp|ogv|wmv|flv|mpg|mpeg|ts|mts)$/i;
const SLIDE_EXT = /\.(ppt|pptx|pps|ppsx|pptm|odp|key)$/i;
const TENTIR_WORDS = ['tentir', 'rangkuman', 'ringkasan', 'resume', 'kisi kisi', 'soal', 'latihan soal', 'bank soal', 'catatan'];
const isVideo = it => String(it.mime).startsWith('video/') || VIDEO_EXT.test(it.name); // also YouTube links
const tentirFile = it => (SLIDE_EXT.test(it.name) ? TPPT : TPDF);

// Which subfolder a loose file in a mapel folder belongs in
export function subfolderFor(item) {
  if (item.is_folder) return null;
  if (isVideo(item)) return VIDEO;
  const n = norm(item.name);
  if (TENTIR_WORDS.some(w => n.includes(' ' + w + ' '))) return tentirFile(item);
  return MATERI;
}

// What an existing folder inside a mapel is: one of the four targets, an old folder whose contents are merged
// into a target ('materi' | 'tentir' | 'video'), or 'keep' (unknown name → moved whole into MATERI DOSEN).
const VIDEO_NAMES = ['video', 'videos', 'tentir video', 'video tentir', 'video pembelajaran', 'rekaman'];
const MATERI_NAMES = ['ppt', 'ppt dosen', 'materi', 'materi dosen', 'materi kuliah', 'bahan ajar', 'slide', 'slides', 'modul', 'pdf', 'dosen'];
export function folderKind(name, mapel) {
  const n = norm(name).trim();
  const target = SUBFOLDERS.find(t => norm(t).trim() === n);
  if (target) return { target };
  if (VIDEO_NAMES.includes(n)) return { merge: 'video' };
  if (n.startsWith('tentir') || n.startsWith('rangkuman') || TENTIR_WORDS.includes(n)) return { merge: 'tentir' };
  if (MATERI_NAMES.includes(n) || (mapel && (n === norm(mapel.name).trim() || mapel.words.includes(n)))) return { merge: 'materi' };
  return { keep: true };
}

// "Modul_Lalu-Lintas (2025).pdf" → " modul lalu lintas 2025 pdf "
const norm = s => ' ' + String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim() + ' ';

// The subject an item name belongs to, or null (no match) / 'ambiguous' (names more than one subject).
export function matchMapel(name) {
  const n = norm(name);
  const hits = MAPEL.filter(m => m.words.some(w => n.includes(' ' + w + ' ')));
  if (!hits.length) return null;
  return hits.length > 1 ? 'ambiguous' : hits[0].name;
}

export function organizeMapel({ apply = false, log = console.log } = {}) {
  const all = items.all();
  const byParent = new Map();
  for (const it of all) {
    const k = it.folder_id || null;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(it);
  }
  const children = id => byParent.get(id) || [];
  const byId = new Map(all.map(i => [i.id, i]));
  const pathOf = it => {
    const parts = [];
    for (let p = it.folder_id && byId.get(it.folder_id); p; p = p.folder_id && byId.get(p.folder_id)) parts.unshift(p.name);
    return parts.length ? parts.join(' › ') : 'Semua Materi';
  };

  // 1) One root folder per subject. Reuse a root folder with the same name, or one named with one of the
  //    subject's words (e.g. "ADM", "intel"), renamed to the subject name; otherwise create it.
  const target = {};
  const created = [];
  const renamed = [];
  const used = new Set();
  const isAlias = (name, m) => { const n = norm(name).trim(); return n === norm(m.name).trim() || m.words.includes(n); };
  for (const m of MAPEL) {
    const roots = children(null).filter(i => i.is_folder && !used.has(i.id));
    const existing = roots.find(i => norm(i.name) === norm(m.name)) || roots.find(i => isAlias(i.name, m));
    if (existing) {
      target[m.name] = existing.id;
      used.add(existing.id);
      if (existing.name !== m.name) {
        renamed.push({ from: existing.name, to: m.name });
        if (apply) items.update(existing.id, { name: m.name });
      }
    } else {
      created.push(m.name);
      target[m.name] = apply ? items.insert({ id: uid(), name: m.name, is_folder: true, folder_id: null }).id : `(baru) ${m.name}`;
    }
  }
  const mapelFolderIds = new Set(Object.values(target));

  // 2) Walk everything outside the subject folders. A matching folder moves as a whole (its structure is kept);
  //    a non-matching folder is searched inside for matching items.
  const moves = [], ambiguous = [], unmatched = [];
  const walk = parentId => {
    for (const it of children(parentId)) {
      if (mapelFolderIds.has(it.id)) continue;
      const m = matchMapel(it.name);
      if (m && m !== 'ambiguous') {
        if ((it.folder_id || null) !== target[m]) moves.push({ it, mapel: m, from: pathOf(it) });
        continue;
      }
      if (m === 'ambiguous') ambiguous.push(it);
      if (it.is_folder) walk(it.id);
      else if (m !== 'ambiguous') unmatched.push(it);
    }
  };
  walk(null);

  // 3) Inside every mapel: exactly the four subfolders. Old folders are merged into them, loose files sorted.
  //    (Folders moved in by step 2 are treated the same way.)
  const inMapel = new Map(MAPEL.map(m => [m.name, [...children(target[m.name])]]));
  for (const x of moves) inMapel.get(x.mapel).push(x.it);
  const subCreated = [], subRenamed = [], subMoves = [], merged = [], kept = [];
  const subTarget = {}; // `${mapel}/${sub}` → folder id
  for (const m of MAPEL) {
    const list = inMapel.get(m.name);
    for (const sub of SUBFOLDERS) {
      const existing = list.find(i => i.is_folder && folderKind(i.name, m).target === sub);
      if (existing) {
        subTarget[m.name + '/' + sub] = existing.id;
        if (existing.name !== sub) subRenamed.push({ it: existing, mapel: m.name, to: sub });
      } else {
        subCreated.push(`${m.name}/${sub}`);
        subTarget[m.name + '/' + sub] = apply ? items.insert({ id: uid(), name: sub, is_folder: true, folder_id: target[m.name] }).id : `(baru) ${m.name}/${sub}`;
      }
    }
    const to = sub => ({ mapel: m.name, sub });
    for (const it of list) {
      if (!it.is_folder) { subMoves.push({ it, ...to(subfolderFor(it)) }); continue; }
      const k = folderKind(it.name, m);
      if (k.target) continue;
      if (k.keep) { kept.push({ it, mapel: m.name }); subMoves.push({ it, ...to(MATERI) }); continue; }
      merged.push({ it, mapel: m.name, kind: k.merge });
      for (const c of children(it.id)) {
        const sub = c.is_folder ? (k.merge === 'video' ? VIDEO : k.merge === 'tentir' ? TPDF : MATERI)
          : isVideo(c) ? VIDEO : k.merge === 'tentir' ? tentirFile(c) : MATERI;
        subMoves.push({ it: c, ...to(sub), from: it.name });
      }
    }
  }

  // 4) Report (and apply)
  if (renamed.length) log(`Folder ${apply ? 'diganti nama' : 'akan diganti nama'}: ${renamed.map(x => `"${x.from}" → "${x.to}"`).join(', ')}`);
  if (created.length) log(`Folder mapel ${apply ? 'dibuat' : 'akan dibuat'}: ${created.join(', ')}`);
  if (subCreated.length) log(`Subfolder ${SUBFOLDERS.join(' / ')} ${apply ? 'dibuat' : 'akan dibuat'}: ${subCreated.length} folder di ${new Set(subCreated.map(x => x.split('/')[0])).size} mapel`);
  if (subRenamed.length) log(`Subfolder ${apply ? 'diganti nama' : 'akan diganti nama'}: ${subRenamed.map(x => `${x.mapel} › "${x.it.name}" → "${x.to}"`).join(', ')}`);
  if (apply) for (const x of subRenamed) items.update(x.it.id, { name: x.to });
  for (const m of MAPEL) {
    const mine = moves.filter(x => x.mapel === m.name);
    if (!mine.length) continue;
    log(`\n📁 ${m.name} ← ${mine.length} item`);
    for (const x of mine) log(`   ${x.it.is_folder ? '📁' : '•'} ${x.it.name}   (dari: ${x.from})`);
  }
  if (apply) for (const x of moves) items.move(x.it.id, target[x.mapel]);
  if (subMoves.length) {
    log(`\n🗂️  Ke subfolder (${subMoves.length}):`);
    for (const x of subMoves) log(`   ${x.it.is_folder ? '📁' : '•'} ${x.it.name}   → ${x.mapel} › ${x.sub}${x.from ? `   (dari folder "${x.from}")` : ''}`);
  }
  if (apply) for (const x of subMoves) items.move(x.it.id, subTarget[x.mapel + '/' + x.sub]);
  if (merged.length) {
    log(`\n🧹 Folder lama digabung lalu dihapus (${merged.length}): ${merged.map(x => `${x.mapel} › ${x.it.name}`).join(', ')}`);
    if (apply) for (const x of merged) if (!items.all().some(i => i.folder_id === x.it.id)) items.delete(x.it.id);
  }
  if (kept.length) log(`\n📦 Folder lain dipindah utuh ke ${MATERI}: ${kept.map(x => `${x.mapel} › ${x.it.name}`).join(', ')}`);
  if (ambiguous.length) {
    log(`\n❓ Cocok ke lebih dari satu mapel — tidak dipindah (${ambiguous.length}):`);
    for (const it of ambiguous) log(`   ${it.is_folder ? '📁' : '•'} ${it.name}   (di: ${pathOf(it)})`);
  }
  if (unmatched.length) {
    log(`\n⚪ Tidak dikenali — tetap di tempatnya (${unmatched.length}):`);
    for (const it of unmatched.slice(0, 200)) log(`   • ${it.name}   (di: ${pathOf(it)})`);
    if (unmatched.length > 200) log(`   … dan ${unmatched.length - 200} lainnya`);
  }
  const movedCount = new Set([...moves, ...subMoves].map(x => x.it.id)).size; // a file can move twice (into the mapel, then its subfolder)
  log(`\n${apply ? 'Selesai' : 'Rencana'}: ${movedCount} item ${apply ? 'dipindahkan' : 'akan dipindahkan'}, ${created.length} folder mapel dan ${subCreated.length} subfolder ${apply ? 'dibuat' : 'baru'}, ${merged.length} folder lama ${apply ? 'dihapus' : 'akan dihapus'}, ${ambiguous.length + unmatched.length} dibiarkan.`);
  if (!apply) log('Belum ada yang diubah. Jalankan dengan --apply untuk memindahkan.');
  return { moves: moves.length, subMoves: subMoves.length, created, renamed, subCreated, subRenamed: subRenamed.map(x => x.to), merged: merged.map(x => x.it.name), kept: kept.map(x => x.it.name), ambiguous: ambiguous.map(i => i.name), unmatched: unmatched.map(i => i.name) };
}

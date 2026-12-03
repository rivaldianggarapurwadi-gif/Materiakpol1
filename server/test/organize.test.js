// Sorting the library into one folder per subject (mapel).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-org-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const { items } = await import('../src/db.js');
const { organizeMapel, matchMapel, subfolderFor, folderKind } = await import('../src/organize.js');

test('name matching', () => {
  assert.equal(matchMapel('Modul_Lalu-Lintas (2025).pdf'), 'Lantas');
  assert.equal(matchMapel('Intelijen Dasar.mp4'), 'Intel');
  assert.equal(matchMapel('Materi Manajemen Bin Polri.pptx'), 'Manajemen Bin Polri');
  assert.equal(matchMapel('IELTS Listening Test 1.mp3'), 'IELTS');
  assert.equal(matchMapel('KB pertemuan 3.docx'), 'Karakter Kebhayangkaraan');
  assert.equal(matchMapel('Kebijakan umum.pdf'), null); // "kb" only as a whole word
  assert.equal(matchMapel('Dasar TIK.pdf'), 'TIK');
  assert.equal(matchMapel('Statistik.pdf'), null);      // "tik" only as a whole word
  assert.equal(matchMapel('Intelektual.pdf'), null);
  assert.equal(matchMapel('Sabhara dan Lantas.pdf'), 'ambiguous');
  assert.equal(matchMapel('Foto upacara.jpg'), null);
});

test('subfolder by file type', () => {
  assert.equal(subfolderFor({ name: 'Bab 1.mp4', mime: 'video/mp4' }), 'VIDEO');
  assert.equal(subfolderFor({ name: 'Etika', mime: 'video/youtube' }), 'VIDEO');
  assert.equal(subfolderFor({ name: 'Materi 2.pptx', mime: '' }), 'MATERI DOSEN');
  assert.equal(subfolderFor({ name: 'Modul.pdf', mime: 'application/pdf' }), 'MATERI DOSEN');
  assert.equal(subfolderFor({ name: 'Tentir UTS Lantas.pdf', mime: '' }), 'TENTIR PDF');
  assert.equal(subfolderFor({ name: 'Rangkuman Bab 3.pptx', mime: '' }), 'TENTIR PPT');
  assert.equal(subfolderFor({ name: 'Sub', is_folder: true }), null);
});

test('old folders inside a mapel', () => {
  const m = { name: 'Intel', words: ['intel'] };
  assert.deepEqual(folderKind('Video', m), { target: 'VIDEO' });
  assert.deepEqual(folderKind('materi dosen', m), { target: 'MATERI DOSEN' });
  assert.deepEqual(folderKind('TENTIR VIDEO', m), { merge: 'video' });
  assert.deepEqual(folderKind('PPT Dosen', m), { merge: 'materi' });
  assert.deepEqual(folderKind('intel', m), { merge: 'materi' });
  assert.deepEqual(folderKind('Rangkuman PPT', m), { merge: 'tentir' });
  assert.deepEqual(folderKind('TENTIR', m), { merge: 'tentir' });
  assert.deepEqual(folderKind('Penekanan', m), { keep: true });
});

// The structure on the server in December 2026 (names as the admins made them)
test('every mapel ends up with exactly MATERI DOSEN / TENTIR PDF / TENTIR PPT / VIDEO', () => {
  const add = (id, name, folder_id = null, is_folder = false, mime = '') => items.insert({ id, name, is_folder, folder_id, mime });
  add('adm', 'Administrasi Kepolisian', null, true);
  add('admPpt', 'PPT Dosen', 'adm', true); add('a1', 'PERTEMUAN 1.pptx', 'admPpt');
  add('admPen', 'Penekanan', 'adm', true); add('a2', 'Penekanan UTS.pdf', 'admPen');
  add('admRang', 'Rangkuman PPT', 'adm', true); add('a3', 'Rangkuman 1.pptx', 'admRang'); add('a4', 'Rangkuman 2.pdf', 'admRang');
  add('admVid', 'Video', 'adm', true); add('a5', 'Kuliah.mp4', 'admVid', false, 'video/mp4');
  add('bin', 'Binmas', null, true);
  add('binMat', 'MATERI', 'bin', true); add('b1', 'Polmas.pdf', 'binMat'); add('bSub', 'Pertemuan 1', 'binMat', true); add('b2', 'x.pdf', 'bSub');
  add('binPpt', 'PPT', 'bin', true);
  add('binTen', 'Tentir', 'bin', true); add('b3', 'Tentir Binmas.docx', 'binTen');
  add('int', 'Intel', null, true);
  add('intIn', 'intel', 'int', true); add('i1', 'TEORI DASAR INTEL.pptx', 'intIn');
  add('res', 'Reserse', null, true);
  add('resMat', 'MATERI DOSEN', 'res', true); add('r1', 'Hakikat.pptx', 'resMat');
  add('resTpdf', 'TENTIR PDF', 'res', true);
  add('resTppt', 'TENTIR PPT', 'res', true);
  add('resVid', 'TENTIR VIDEO', 'res', true); add('r2', 'Reskrim.mp4', 'resVid', false, 'video/mp4');
  add('r3', 'Lepas.pdf', 'res');                          // loose file in the mapel folder
  add('kb', 'Karakter Kebhayangkaraan', null, true); add('kbT', 'TENTIR', 'kb', true);

  const quiet = () => {};
  const plan = organizeMapel({ apply: false, log: quiet });
  assert.equal(items.get('a1').folder_id, 'admPpt');      // dry run changes nothing
  assert.ok(plan.merged.includes('PPT Dosen'));

  organizeMapel({ apply: true, log: quiet });
  const root = name => items.all().find(i => i.is_folder && !i.folder_id && i.name === name);
  const kids = name => items.all().filter(i => i.folder_id === root(name).id);
  const sub = (mapel, name) => kids(mapel).find(i => i.is_folder && i.name === name);
  for (const m of ['Administrasi Kepolisian', 'Binmas', 'Intel', 'Reserse', 'Karakter Kebhayangkaraan', 'Lantas', 'TIK']) {
    assert.deepEqual(kids(m).map(i => i.name).sort(), ['MATERI DOSEN', 'TENTIR PDF', 'TENTIR PPT', 'VIDEO'], m);
  }
  assert.equal(items.get('a1').folder_id, sub('Administrasi Kepolisian', 'MATERI DOSEN').id);
  assert.equal(items.get('admPen').folder_id, sub('Administrasi Kepolisian', 'MATERI DOSEN').id); // unknown folder kept whole
  assert.equal(items.get('a2').folder_id, 'admPen');
  assert.equal(items.get('a3').folder_id, sub('Administrasi Kepolisian', 'TENTIR PPT').id);
  assert.equal(items.get('a4').folder_id, sub('Administrasi Kepolisian', 'TENTIR PDF').id);
  assert.equal(sub('Administrasi Kepolisian', 'VIDEO').id, 'admVid');                         // "Video" renamed, not recreated
  assert.equal(items.get('b1').folder_id, sub('Binmas', 'MATERI DOSEN').id);
  assert.equal(items.get('bSub').folder_id, sub('Binmas', 'MATERI DOSEN').id);
  assert.equal(items.get('b2').folder_id, 'bSub');
  assert.equal(items.get('b3').folder_id, sub('Binmas', 'TENTIR PDF').id);
  assert.equal(items.get('i1').folder_id, sub('Intel', 'MATERI DOSEN').id);
  assert.equal(items.get('r1').folder_id, 'resMat');
  assert.equal(items.get('r2').folder_id, sub('Reserse', 'VIDEO').id);
  assert.equal(items.get('r3').folder_id, sub('Reserse', 'MATERI DOSEN').id);
  for (const gone of ['admPpt', 'admRang', 'binMat', 'binPpt', 'binTen', 'intIn', 'resVid', 'kbT']) assert.equal(items.get(gone), undefined, gone);

  // running again is a no-op
  const again = organizeMapel({ apply: true, log: quiet });
  assert.equal(again.moves + again.subMoves + again.subCreated.length + again.merged.length, 0);
  fs.rmSync(tmp, { recursive: true, force: true });
});

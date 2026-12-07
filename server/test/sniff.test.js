// Files without an extension (Google Drive, e.g. "TENTIR ESSAY SABHARA A1") are recognised by their content,
// get the right extension on disk and an Office/PDF preview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-sniff-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const { sniffMime, realMime, itemKind } = await import('../src/storage.js');
const { registerFile } = await import('../src/app.js');
const { items } = await import('../src/db.js');

const src = path.join(tmp, 'src');
fs.mkdirSync(src);
fs.writeFileSync(path.join(src, 'essay.txt'), 'Tentir essay Sabhara A1\nJawaban: patroli adalah ...\n');
for (const to of ['docx', 'doc', 'pdf']) {
  execFileSync('soffice', ['--headless', '--convert-to', to, '--outdir', src, path.join(src, 'essay.txt')], { stdio: 'ignore' });
}
// strip the extensions, like files from Google Drive
const noExt = ext => { const p = path.join(src, 'TENTIR ESSAY ' + ext); fs.copyFileSync(path.join(src, 'essay.' + ext), p); return p; };

test('content tells the type when name and mime say nothing', async () => {
  assert.equal(await sniffMime(noExt('pdf')), 'application/pdf');
  assert.equal(await sniffMime(noExt('docx')), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  // a PowerPoint file is a zip whose directory lists ppt/… entries
  const pptx = path.join(src, 'SLIDE TANPA EKSTENSI');
  fs.writeFileSync(pptx, Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(200), Buffer.from('[Content_Types].xml ppt/presentation.xml ppt/slides/slide1.xml')]));
  assert.equal(await sniffMime(pptx), 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  assert.equal(await sniffMime(noExt('doc')), 'application/msword');
  // a given specific type, or a name with an extension, is trusted as is
  assert.equal(await realMime(noExt('pdf'), 'x', 'video/mp4'), 'video/mp4');
  assert.equal(await realMime(noExt('pdf'), 'x.docx', ''), '');
  assert.equal(await realMime(noExt('pdf'), 'x', 'application/octet-stream'), 'application/pdf');
}, { timeout: 120000 });

test('an upload without extension is stored with one and queued for a preview', async () => {
  const p = noExt('docx');
  const copy = p + '.upload'; fs.copyFileSync(p, copy);
  const it = await registerFile({ srcPath: copy, name: 'TENTIR ESSAY SABHARA A1', mime: 'application/octet-stream', folderId: null, size: fs.statSync(p).size });
  assert.match(it.file, /TENTIR ESSAY SABHARA A1\.docx$/);
  assert.equal(itemKind(items.get(it.id)), 'office');
  assert.equal(items.get(it.id).status, 'processing');
  assert.equal(items.get(it.id).name, 'TENTIR ESSAY SABHARA A1');   // the name shown on the site is unchanged
});

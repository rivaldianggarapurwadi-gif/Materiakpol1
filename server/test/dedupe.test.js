// dedupe: the same file twice in one folder (e.g. "5. OBSERVASI & INTERVIEW.ppt" ×2) keeps one copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-dedupe-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const { items } = await import('../src/db.js');
const { quizStore } = await import('../src/ai-quiz.js');
const { dedupe } = await import('../src/dedupe.js');
const { officeTimeoutMs } = await import('../src/media.js');

test('keeps the processed copy (or the one with quiz questions), trashes the rest', async () => {
  const add = (id, o) => items.insert({ id, name: '5. OBSERVASI & INTERVIEW.ppt', folder_id: null, size: 58_000_000, file: `files/${id}/x.ppt`, ...o });
  add('a', { status: 'failed', created_at: '2026-12-01T00:00:00Z' });
  add('b', { status: 'failed', created_at: '2026-12-01T00:00:01Z' });
  add('c', { status: 'failed', created_at: '2026-12-01T00:00:02Z' });
  quizStore.put('b', 'm', [], 0);
  items.insert({ id: 'other', name: '5. OBSERVASI & INTERVIEW.ppt', folder_id: null, size: 1, file: 'files/other/x.ppt' }); // different size: not a twin
  const quiet = () => {};
  assert.deepEqual(await dedupe({ log: quiet }), { groups: 1, removed: 0 });
  assert.equal(items.all().length, 4);                       // dry run changes nothing
  assert.deepEqual(await dedupe({ apply: true, log: quiet }), { groups: 1, removed: 2 });
  assert.deepEqual(items.all().map(i => i.id).sort(), ['b', 'other']);
  assert.deepEqual(await dedupe({ apply: true, log: quiet }), { groups: 0, removed: 0 });
});

test('big office files get more time to convert', () => {
  assert.equal(officeTimeoutMs(1_000_000), 5 * 60000);
  assert.equal(Math.round(officeTimeoutMs(55 * 1048576) / 60000), 18);
  assert.equal(officeTimeoutMs(500 * 1048576), 30 * 60000);
});

test('password-protected Office files are recognised (LibreOffice silently makes no PDF for them)', async () => {
  const { sniffOffice, officeToPdf } = await import('../src/media.js');
  const dir = fs.mkdtempSync(path.join(tmp, 'sniff-'));
  const ole = Buffer.from('d0cf11e0a1b11ae1', 'hex');
  const write = (name, buf) => { fs.writeFileSync(path.join(dir, name), buf); return path.join(dir, name); };
  const locked = write('locked.ppt', Buffer.concat([ole, Buffer.alloc(500), Buffer.from('EncryptedPackage', 'utf16le'), Buffer.alloc(100)]));
  assert.equal(await sniffOffice(locked), 'encrypted');
  assert.equal(await sniffOffice(write('old.ppt', Buffer.concat([ole, Buffer.alloc(600)]))), 'ole');
  assert.equal(await sniffOffice(write('new.ppt', Buffer.from('PK\u0003\u0004rest'))), 'zip');
  await assert.rejects(officeToPdf(locked, path.join(dir, 'out.pdf')), /dilindungi kata sandi/);
});

// Files without an extension (allowed in Google Drive) get one from their type, so browsers (Safari) can play them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-fname-'));
const { fileNameFor, kindOf } = await import('../src/storage.js');

test('extension added from the mime type only when missing', () => {
  assert.equal(fileNameFor('BINMAS', 'video/mp4'), 'BINMAS.mp4');
  assert.equal(fileNameFor('Rekaman kelas', 'video/quicktime'), 'Rekaman kelas.mov');
  assert.equal(fileNameFor('Materi 3', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'), 'Materi 3.pptx');
  assert.equal(fileNameFor('BINMAS.mp4', 'video/mp4'), 'BINMAS.mp4');
  assert.equal(fileNameFor('catatan', ''), 'catatan');
  assert.equal(fileNameFor('arsip', 'application/x-unknown'), 'arsip');
  assert.equal(kindOf(fileNameFor('Materi 3', 'application/vnd.ms-powerpoint'), 'application/vnd.ms-powerpoint'), 'office');
});

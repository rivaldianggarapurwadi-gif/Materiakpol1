import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/recover-public-files.mjs', import.meta.url));

test('recovers original public media and resumes a partial file', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-recover-'));
  const dbPath = path.join(tmp, 'copy.sqlite');
  const dataDir = path.join(tmp, 'data');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE items (id TEXT, name TEXT, file TEXT, size INTEGER)');
  db.prepare('INSERT INTO items VALUES (?, ?, ?, ?)').run('abc', 'A B.pdf', 'files/abc/A B.pdf', 10);
  db.prepare('INSERT INTO items VALUES (?, ?, ?, ?)').run('p_secret', 'private.pdf', 'files/p_secret/private.pdf', 10);
  db.close();
  const part = path.join(dataDir, 'media', 'files', 'abc', 'A B.pdf.part');
  await fsp.mkdir(path.dirname(part), { recursive: true });
  await fsp.writeFile(part, '0123');
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push([req.url, req.headers.range]);
    res.writeHead(206, { 'Content-Range': 'bytes 4-9/10' });
    res.end('456789');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { stdout } = await exec(process.execPath, [script, dbPath, dataDir, `http://127.0.0.1:${server.address().port}/`]);
    assert.match(stdout, /Recovered or already present: 1; private files requiring campus access: 1; failed: 0/);
    assert.deepEqual(requests, [['/media/files/abc/A%20B.pdf', 'bytes=4-']]);
    assert.equal(await fsp.readFile(path.join(dataDir, 'media', 'files', 'abc', 'A B.pdf'), 'utf8'), '0123456789');
  } finally {
    server.close();
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

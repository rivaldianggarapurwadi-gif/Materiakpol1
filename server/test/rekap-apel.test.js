// Rekap Apel Taruna: halaman dan gambarnya hanya untuk admin yang sedang masuk
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-apel-')), 'data');
const { createApp } = await import('../src/app.js');
const { admins } = await import('../src/auth.js');

let server, base;
before(async () => {
  admins.set('admin', 'rahasia123');
  server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('pengunjung biasa diarahkan ke jendela masuk, gambarnya ditolak', async () => {
  for (const p of ['/rekap-apel', '/api/rekap-apel']) {
    const r = await fetch(base + p, { redirect: 'manual' });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/?masuk=rekap-apel');
    assert.match(r.headers.get('cache-control'), /no-store/);
  }
  assert.equal((await fetch(base + '/rekap-apel/bg.jpg')).status, 403);
});

test('admin melihat halaman dan gambarnya', async () => {
  const login = await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', username: 'admin', password: 'rahasia123' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const r = await fetch(base + '/rekap-apel', { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /<h1>Rekap Apel Taruna<\/h1>/);
  assert.match(r.headers.get('cache-control'), /private, no-store/);
  for (const f of ['bg.jpg', 'logo-ms.png', 'logo-akpol.png']) {
    const img = await fetch(base + '/rekap-apel/' + f, { headers: { Cookie: cookie } });
    assert.equal(img.status, 200, f);
    assert.match(img.headers.get('content-type'), /^image\//);
  }
  assert.equal((await fetch(base + '/rekap-apel/index.html', { headers: { Cookie: cookie } })).status, 404);
  assert.equal((await fetch(base + '/rekap-apel/..%2Fapp.js', { headers: { Cookie: cookie } })).status, 404);
});

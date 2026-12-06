// Materi Admin: files only admins can list and open; they never show up in the public list.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-private-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const { createApp } = await import('../src/app.js');
const { admins } = await import('../src/auth.js');

let server, base, cookie = '';
before(async () => {
  admins.set('admin', 'rahasia123');
  server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const api = (action, body = {}, c = cookie) => fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(c ? { Cookie: c } : {}) }, body: JSON.stringify({ action, ...body }) })
  .then(async r => ({ status: r.status, data: await r.json() }));
const list = (space, c = cookie) => fetch(base + '/api' + (space ? '?space=' + space : ''), { headers: c ? { Cookie: c } : {} }).then(async r => ({ status: r.status, data: await r.json() }));
async function upload(name, folderId, priv) {
  const buf = Buffer.from('%PDF-1.4 rahasia');
  const md = Object.entries({ filename: name, filetype: 'application/pdf', folder_id: folderId || '', ...(priv ? { private: '1' } : {}) })
    .map(([k, v]) => `${k} ${Buffer.from(v).toString('base64')}`).join(',');
  const c = await fetch(base + '/api/upload', { method: 'POST', headers: { 'Tus-Resumable': '1.0.0', 'Upload-Length': String(buf.length), 'Upload-Metadata': md, Cookie: cookie } });
  if (c.status !== 201) return { status: c.status };
  const p = await fetch(new URL(c.headers.get('location'), base), { method: 'PATCH', headers: { 'Tus-Resumable': '1.0.0', 'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream', Cookie: cookie }, body: buf });
  return { status: p.status, id: p.headers.get('x-item-id') };
}

test('admin area: separate list, folders, uploads; files open only for admins', async () => {
  assert.equal((await list('admin', '')).status, 401);              // not logged in
  const login = await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', username: 'admin', password: 'rahasia123' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];

  const pub = (await api('createFolder', { name: 'Reserse' })).data.item;
  const sec = (await api('createFolder', { name: 'Soal ujian', private: true })).data.item;
  assert.match(sec.id, /^p_/);
  assert.doesNotMatch(pub.id, /^p_/);
  // a private folder can't hold public items and vice versa
  assert.equal((await api('createFolder', { name: 'x', folder_id: sec.id })).status, 400);
  assert.equal((await api('createFolder', { name: 'x', folder_id: pub.id, private: true })).status, 400);

  const up = await upload('kunci jawaban.pdf', sec.id, true);
  assert.equal(up.status, 204);
  assert.match(up.id, /^p_/);
  assert.equal((await upload('salah tempat.pdf', sec.id, false)).status, 400);
  const pubFile = await upload('modul.pdf', pub.id, false);

  // lists never mix
  const names = r => r.data.items.map(i => i.name).sort();
  assert.deepEqual(names(await list('', '')), ['Reserse', 'modul.pdf']);
  assert.deepEqual(names(await list('', cookie)), ['Reserse', 'modul.pdf']);
  assert.deepEqual(names(await list('admin')), ['Soal ujian', 'kunci jawaban.pdf']);

  for (const headers of [{}, { Cookie: cookie }]) {
    const summary = await (await fetch(base + '/api?summary=portal', { headers })).json();
    assert.deepEqual(summary.items.map(folder => folder.id), [pub.id]);
    assert.equal(summary.fileCount, 1);
  }

  // the file itself: admins only, never cached by shared caches
  const item = (await list('admin')).data.items.find(i => i.id === up.id);
  const fileUrl = base + item.src;
  assert.equal((await fetch(fileUrl)).status, 403);
  const ok = await fetch(fileUrl, { headers: { Cookie: cookie } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'private, no-store');
  assert.equal(await ok.text(), '%PDF-1.4 rahasia');
  // public files stay public
  const pubItem = (await list('')).data.items.find(i => i.id === pubFile.id);
  assert.equal((await fetch(base + pubItem.src)).status, 200);
  // the check Caddy uses
  assert.equal((await fetch(base + '/api/private-check')).status, 403);
  assert.equal((await fetch(base + '/api/private-check', { headers: { Cookie: cookie } })).status, 204);

  // moving between the two areas is refused; within the admin area it works
  assert.equal((await api('move', { id: up.id, folder_id: pub.id })).status, 400);
  assert.equal((await api('move', { id: pubFile.id, folder_id: sec.id })).status, 400);
  assert.equal((await api('move', { id: up.id, folder_id: null })).status, 200);
  assert.deepEqual(names(await list('admin')), ['Soal ujian', 'kunci jawaban.pdf']);
  // quiz questions of admin folders are not public
  assert.equal((await fetch(base + '/api/quiz?folder=' + sec.id)).status, 401);
});

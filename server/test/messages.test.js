// Pesan bantuan di dalam web: taruna menulis, admin membalas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-help-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const { admins } = await import('../src/auth.js');
const { createApp } = await import('../src/app.js');

test('a cadet writes, an admin replies, only the right device sees the conversation', async () => {
  admins.set('rifaldi', 'rahasia123');
  const server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  const api = async body => { const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const A = 'deviceAAAA1234', B = 'deviceBBBB5678';

  assert.equal((await api({ action: 'helpSend', visitor: A, body: ' ' })).status, 400);              // empty
  const s1 = await api({ action: 'helpSend', visitor: A, name: 'Budi', body: 'Video TIK tidak bisa diputar', context: { page: 'Materi', folder: 'TIK › VIDEO', evil: 'x' } });
  assert.equal(s1.status, 200, JSON.stringify(s1));
  assert.equal(s1.thread.messages.length, 1);
  assert.deepEqual(s1.thread.messages[0].context, { page: 'Materi', folder: 'TIK › VIDEO' });
  assert.equal((await api({ action: 'helpThread', visitor: B })).thread.messages.length, 0);          // other device sees nothing

  // admin side requires login
  assert.equal((await api({ action: 'helpAdminInbox' })).status, 401);
  const login = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', username: 'rifaldi', password: 'rahasia123' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
  const box = await api({ action: 'helpAdminInbox' });
  assert.equal(box.unread, 1);
  assert.equal(box.threads[0].name, 'Budi');
  const id = box.threads[0].id;
  const th = await api({ action: 'helpAdminThread', id });
  assert.equal(th.thread.messages[0].body, 'Video TIK tidak bisa diputar');
  assert.equal((await api({ action: 'helpAdminInbox' })).unread, 0);                                   // opened → read
  const rep = await api({ action: 'helpAdminReply', id, body: 'Coba buka lewat WiFi kampus ya' });
  assert.equal(rep.thread.messages.at(-1).admin, 'rifaldi');
  cookie = '';

  // the cadet sees the reply and an unread badge until reading it
  const t1 = await api({ action: 'helpThread', visitor: A });
  assert.equal(t1.thread.unread, 1);
  assert.equal(t1.thread.messages.at(-1).from, 'admin');
  assert.equal((await api({ action: 'helpThread', visitor: A, read: true })).thread.unread, 0);
  assert.equal((await api({ action: 'helpThread', visitor: A })).thread.unread, 0);

  // flood protection
  let last;
  for (let i = 0; i < 9; i++) last = await api({ action: 'helpSend', visitor: B, body: 'pesan ' + i });
  assert.equal(last.status, 400);
  assert.match(last.error, /Terlalu banyak/);
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

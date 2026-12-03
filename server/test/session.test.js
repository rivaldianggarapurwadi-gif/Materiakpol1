// Admin login must not stay on a (shared) device: session cookie + short server-side lifetime.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-session-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const { db } = await import('../src/db.js');
const { admins, login, sessionUser } = await import('../src/auth.js');
const { createApp } = await import('../src/app.js');

test('login cookie disappears when the browser closes and expires on the server after 8 hours', async () => {
  admins.set('admin', 'rahasia123');
  const server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', username: 'admin', password: 'rahasia123' }) });
  server.close();
  const cookie = r.headers.get('set-cookie');
  assert.match(cookie, /akpol_session=/);
  assert.doesNotMatch(cookie, /Expires=|Max-Age=/i);               // session cookie
  const s = login('admin', 'rahasia123');
  assert.ok(s.expires - Date.now() <= 8 * 3600e3 + 1000);
  assert.equal(sessionUser('akpol_session=' + s.token), 'admin');
  db.prepare('UPDATE sessions SET expires_at = ?').run(Date.now() - 1);
  assert.equal(sessionUser('akpol_session=' + s.token), null);      // expired → no longer admin
  fs.rmSync(tmp, { recursive: true, force: true });
});

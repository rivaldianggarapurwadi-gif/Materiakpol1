// logout-all: every admin session ends at once (e.g. after a password leak).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-logoutall-')), 'data');
const { admins, login, sessionUser, logoutAll, COOKIE } = await import('../src/auth.js');

test('ends every admin session on every device', () => {
  admins.set('admin1', 'rahasia123'); admins.set('admin2', 'rahasia456');
  const s1 = login('admin1', 'rahasia123'), s2 = login('admin1', 'rahasia123'), s3 = login('admin2', 'rahasia456');
  const cookie = s => `${COOKIE}=${s.token}`;
  assert.equal(sessionUser(cookie(s1)), 'admin1');
  assert.equal(sessionUser(cookie(s3)), 'admin2');
  assert.equal(logoutAll(), 3);
  for (const s of [s1, s2, s3]) assert.equal(sessionUser(cookie(s)), null);
  assert.equal(admins.list().length, 2);            // accounts stay; they just log in again
  assert.ok(login('admin1', 'rahasia123'));
});

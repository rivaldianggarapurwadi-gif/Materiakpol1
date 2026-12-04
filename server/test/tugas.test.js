// Sub-web Tugas: admins record assignments, everyone reads them; seen / done counts are per device.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-tugas-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const { admins } = await import('../src/auth.js');
const { createApp } = await import('../src/app.js');

test('assignments: admin-only writing, public list, reminders logged, per-device seen and done', async () => {
  admins.set('akademik', 'rahasia123');
  const server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  const api = async body => { const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const A = 'deviceAAAA1234', B = 'deviceBBBB5678';
  const tugas = { mapel: 'Reserse', title: 'Resume penanganan TKP', detail: 'Tulis tangan, minimal 2 halaman.', kelas: 'Semua kelas', session: 'Pertemuan 5',
    given: '2026-12-07', due: '2026-12-09', dueTime: '23:59', submit: 'Dikumpulkan ke ketua kelas', dosen: 'KOMBES POL. Slamet' };

  // cadets cannot write
  assert.equal((await api({ action: 'tugasSave', ...tugas })).status, 401);
  assert.equal((await api({ action: 'tugasRemind', ids: ['x'] })).status, 401);
  assert.deepEqual((await api({ action: 'tugasList', visitor: A })).tugas, []);

  const login = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', username: 'akademik', password: 'rahasia123' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
  // validation
  assert.match((await api({ action: 'tugasSave', ...tugas, title: '' })).error, /Judul/);
  assert.match((await api({ action: 'tugasSave', ...tugas, due: '2026-12-01' })).error, /Tenggat/);
  assert.match((await api({ action: 'tugasSave', ...tugas, link: 'javascript:alert(1)' })).error, /Link/);
  const saved = await api({ action: 'tugasSave', ...tugas });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  const id = saved.id;
  // the sub-web starts closed: admins can prepare, cadets get nothing (not even through the API)
  let asAdmin = await api({ action: 'tugasList', visitor: 'adminDevice123', mark: true });
  assert.equal(asAdmin.published, false);
  assert.equal(asAdmin.tugas.length, 1);
  assert.equal(asAdmin.tugas[0].announced, null);
  assert.deepEqual(asAdmin.tugas[0].log.map(l => l.kind), ['dicatat']);
  assert.match((await api({ action: 'tugasRemind', ids: [id] })).error, /Terbitkan dulu/);
  cookie = '';
  const closed = await api({ action: 'tugasList', visitor: A, mark: true });
  assert.deepEqual([closed.published, closed.tugas.length], [false, 0]);
  assert.match((await api({ action: 'tugasDone', visitor: A, id, done: true })).error, /belum dibuka/);
  assert.equal((await api({ action: 'tugasPublish', on: true })).status, 401);
  cookie = login.headers.get('set-cookie').split(';')[0];
  // publishing announces what was prepared
  assert.equal((await api({ action: 'tugasPublish', on: true })).status, 200);
  // an admin opening the list is not counted as "seen"
  asAdmin = await api({ action: 'tugasList', visitor: 'adminDevice123', mark: true });
  assert.equal(asAdmin.published, true);
  assert.equal(asAdmin.tugas[0].seen, 0);
  assert.equal(asAdmin.tugas[0].by, 'akademik');
  assert.ok(asAdmin.tugas[0].announced);
  assert.deepEqual(asAdmin.tugas[0].log.map(l => l.kind), ['dicatat', 'diumumkan']);
  // reminder + edit of the deadline are logged
  assert.equal((await api({ action: 'tugasRemind', ids: [id], note: 'Grup batalyon' })).count, 1);
  await api({ action: 'tugasSave', id, ...tugas, due: '2026-12-10' });
  cookie = '';

  // cadets: opening the Tugas page counts once per device; the home strip (mark: false) does not count
  await api({ action: 'tugasList', visitor: A });
  let l = await api({ action: 'tugasList', visitor: A, mark: true });
  await api({ action: 'tugasList', visitor: A, mark: true });
  l = await api({ action: 'tugasList', visitor: B, mark: true });
  const t = l.tugas[0];
  assert.equal(t.seen, 2);
  assert.equal(t.due, '2026-12-10');
  assert.equal(t.reminders, 1);
  assert.deepEqual(t.log.map(x => x.kind), ['dicatat', 'diumumkan', 'diingatkan', 'diubah']);
  assert.equal(t.log[3].note, 'tenggat diubah');
  // done is per device
  assert.equal((await api({ action: 'tugasDone', visitor: A, id, done: true })).count, 1);
  assert.equal((await api({ action: 'tugasDone', visitor: A, id, done: true })).count, 1);
  assert.deepEqual((await api({ action: 'tugasList', visitor: A })).done, [id]);
  assert.deepEqual((await api({ action: 'tugasList', visitor: B })).done, []);
  assert.equal((await api({ action: 'tugasDone', visitor: A, id, done: false })).count, 0);
  assert.equal((await api({ action: 'tugasDone', visitor: A, id: 'nope', done: true })).status, 400);

  // close / delete need an admin
  assert.equal((await api({ action: 'tugasDelete', id })).status, 401);
  cookie = login.headers.get('set-cookie').split(';')[0];
  await api({ action: 'tugasClose', id, closed: true });
  assert.equal((await api({ action: 'tugasList' })).tugas[0].closed, true);
  // closing the sub-web again hides everything from cadets; a task recorded meanwhile is announced on re-publishing
  await api({ action: 'tugasPublish', on: false });
  const id2 = (await api({ action: 'tugasSave', ...tugas, title: 'Tugas kedua' })).id;
  cookie = '';
  assert.equal((await api({ action: 'tugasList', visitor: A })).tugas.length, 0);
  cookie = login.headers.get('set-cookie').split(';')[0];
  await api({ action: 'tugasPublish', on: true });
  assert.deepEqual((await api({ action: 'tugasList' })).tugas.find(x => x.id === id2).log.map(l => l.kind), ['dicatat', 'diumumkan']);
  await api({ action: 'tugasDelete', id: id2 });
  await api({ action: 'tugasDelete', id });
  assert.deepEqual((await api({ action: 'tugasList' })).tugas, []);
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

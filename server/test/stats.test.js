// stats: visitor tracking for the admin dashboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-stats-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const { items, db } = await import('../src/db.js');
const { track, stats, viaOf, dayOf } = await import('../src/stats.js');

test('campus vs internet comes from the address the page was opened on', () => {
  assert.equal(viaOf('10.4.128.65'), 'kampus');
  assert.equal(viaOf('kampus.manggalasatya60.com'), 'kampus');
  assert.equal(viaOf('localhost:3000'), 'kampus');
  assert.equal(viaOf('manggalasatya60.com'), 'internet');
  assert.equal(viaOf('www.manggalasatya60.com'), 'internet');
});

test('counts visitors, opens and plays; ignores repeats, bad input and unknown files', () => {
  const T = Date.parse('2026-12-02T03:00:00Z'); // 10.00 WIB
  items.insert({ id: 'tik', name: 'TIK', is_folder: true, folder_id: null });
  items.insert({ id: 'vid', name: 'Video', is_folder: true, folder_id: 'tik' });
  items.insert({ id: 'v1', name: 'Pert 1.mp4', folder_id: 'vid', mime: 'video/mp4', size: 10 });
  items.insert({ id: 'd1', name: 'Modul.pdf', folder_id: 'tik', mime: 'application/pdf', size: 5 });
  const A = 'aaaaaaaaaaaa', B = 'bbbbbbbbbbbb';
  const base = { host: 'manggalasatya60.com', device: 'hp' };

  assert.ok(track({ ...base, kind: 'page', visitor: A, ip: '1' }, T));
  track({ ...base, kind: 'page', visitor: A, ip: '1' }, T + 60e3);            // reload within 30 min: not counted again
  track({ ...base, kind: 'page', visitor: B, ip: '2', host: '10.4.128.65', device: 'tablet' }, T);
  track({ ...base, kind: 'play', item: 'v1', visitor: A, ip: '1' }, T);
  track({ ...base, kind: 'play', item: 'v1', visitor: B, ip: '2', host: '10.4.128.65', device: 'tablet' }, T);
  track({ ...base, kind: 'open', item: 'd1', visitor: A, ip: '1' }, T);
  assert.equal(track({ ...base, kind: 'open', item: 'nope', visitor: A, ip: '1' }, T), false);   // unknown file
  assert.equal(track({ ...base, kind: 'open', item: 'tik', visitor: A, ip: '1' }, T), false);    // folders are not "opened"
  assert.equal(track({ ...base, kind: 'page', visitor: 'x', ip: '1' }, T), false);              // bad visitor code
  assert.equal(track({ ...base, kind: 'hack', visitor: A, ip: '1' }, T), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 5);

  const s = stats(T + 60e3);
  assert.equal(s.visitors.today, 2);
  assert.deepEqual(s.totals30, { views: 2, opens: 1, plays: 2 });
  assert.equal(s.daily.length, 30);
  assert.equal(s.daily.at(-1).day, dayOf(T));
  assert.equal(s.daily.at(-1).visitors, 2);
  assert.equal(s.hours[10], 5);
  assert.deepEqual(s.topFiles.map(f => [f.id, f.n, f.video, f.mapel]), [['v1', 2, true, 'TIK'], ['d1', 1, false, 'TIK']]);
  assert.deepEqual(s.mapel, [{ name: 'TIK', n: 3 }]);
  assert.deepEqual(s.via, { internet: 1, kampus: 1 });
  assert.deepEqual(s.device, { hp: 1, tablet: 1 });
  assert.equal(s.online.total, 2);
  assert.equal(s.content.files, 2);
  assert.equal(s.content.videos, 1);
  assert.equal(stats(T + 10 * 60e3).online.total, 0);                         // nobody active for 10 min
});

test('one address cannot flood the table', () => {
  const T = Date.parse('2026-12-03T03:00:00Z');
  let ok = 0;
  for (let i = 0; i < 100; i++) if (track({ kind: 'page', visitor: 'flood' + String(i).padStart(6, '0'), ip: '9', host: 'x' }, T)) ok++;
  assert.equal(ok, 60);
});

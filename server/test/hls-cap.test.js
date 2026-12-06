// Off-campus viewers (via the front door) get video up to 480p so the server's Wi-Fi upload isn't flooded.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-hlscap-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const { capMaster } = await import('../src/hls-cap.js');
const { createApp } = await import('../src/app.js');

const MASTER = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
1080p/index.m3u8

#EXT-X-STREAM-INF:BANDWIDTH=3200000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"
720p/index.m3u8

#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=854x480,CODECS="avc1.64001e,mp4a.40.2"
480p/index.m3u8

#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"
360p/index.m3u8
`;

test('keeps only qualities up to 480p (portrait videos too), never none', () => {
  const out = capMaster(MASTER, 480);
  assert.match(out, /^#EXTM3U/);
  assert.match(out, /480p\/index\.m3u8/);
  assert.match(out, /360p\/index\.m3u8/);
  assert.doesNotMatch(out, /720p|1080p/);
  const portrait = MASTER.replace('1920x1080', '1080x1920').replace('854x480', '480x854');
  assert.doesNotMatch(capMaster(portrait, 480), /1080p\/index/);
  assert.match(capMaster(portrait, 480), /480p\/index/);
  // only a 720p version exists → still playable
  const only720 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3200000,RESOLUTION=1280x720\n720p/index.m3u8\n';
  assert.match(capMaster(only720, 480), /720p\/index\.m3u8/);
});

let server, base;
before(async () => {
  for (const id of ['vid1', 'p_secret']) {
    fs.mkdirSync(path.join(tmp, 'data', 'media', 'hls', id), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data', 'media', 'hls', id, 'master.m3u8'), MASTER);
  }
  server = createApp().listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('endpoint used by Caddy for front-door requests', async () => {
  const r = await fetch(base + '/api/hls-cap?p=/hls/vid1/master.m3u8');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /mpegurl/);
  const body = await r.text();
  assert.match(body, /720p\/index\.m3u8/);       // default cap: 720p
  assert.match(body, /480p\/index\.m3u8/);
  assert.doesNotMatch(body, /1080p/);
  assert.equal((await fetch(base + '/api/hls-cap?p=/hls/../../db/akpol.sqlite')).status, 404);
  assert.equal((await fetch(base + '/api/hls-cap?p=/hls/nope/master.m3u8')).status, 404);
  assert.equal((await fetch(base + '/api/hls-cap?p=/hls/p_secret/master.m3u8')).status, 403);   // Materi Admin
});

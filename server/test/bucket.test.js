import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('bucket verifies a complete restore and serves private media with ranged reads', async t => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'akpol-bucket-test-'));
  t.after(() => fsp.rm(temp, { recursive: true, force: true }));
  const objects = new Map();
  const s3 = createServer(async (req, res) => {
    const key = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice('/test/'.length);
    if (req.method === 'PUT') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      objects.set(key, Buffer.concat(chunks));
      res.setHeader('ETag', '"test"');
      return res.end();
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      return res.writeHead(204).end();
    }
    const body = objects.get(key);
    if (!body) return res.writeHead(404).end();
    if (req.headers.range === 'bytes=1-3') {
      return res.writeHead(206, { 'Content-Range': `bytes 1-3/${body.length}`, 'Content-Length': 3 })
        .end(body.subarray(1, 4));
    }
    res.setHeader('Content-Length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
  }).listen(0, '127.0.0.1');
  t.after(() => s3.close());
  await once(s3, 'listening');
  Object.assign(process.env, {
    DATA_DIR: path.join(temp, 'data'), MEDIA_S3_ENDPOINT: `http://127.0.0.1:${s3.address().port}`,
    MEDIA_S3_BUCKET: 'test', MEDIA_S3_REGION: 'auto', MEDIA_S3_ACCESS_KEY_ID: 'test',
    MEDIA_S3_SECRET_ACCESS_KEY: 'test', MEDIA_S3_PATH_STYLE: '1', SERVE_STATIC: '1', VIDEO_ENCODER: 'libx264',
  });
  const { db, items } = await import('../src/db.js');
  const { config } = await import('../src/config.js');
  const { createApp, registerFile } = await import('../src/app.js');
  const { admins } = await import('../src/auth.js');
  const { databaseObject } = await import('../src/bucket.js');
  const { restoreBucketDatabase, sha256 } = await import('../src/bucket-restore.js');
  const { drain } = await import('../src/worker.js');

  admins.set('admin', 'test-password');
  const source = path.join(temp, 'original.pdf');
  const original = Buffer.from('%PDF-1.4 test');
  await fsp.writeFile(source, original);
  const item = await registerFile({ id: 'p_pdf', srcPath: source, name: 'file name.pdf', mime: 'application/pdf', size: original.length });
  assert.equal(await fsp.stat(source).catch(() => null), null);
  assert.deepEqual(objects.get(item.file), original);

  const backup = path.join(temp, 'backup.sqlite');
  db.exec(`VACUUM INTO '${backup}'`);
  objects.set(databaseObject, await fsp.readFile(backup));
  process.env.RAILWAY_BUCKET_RESTORE_SHA256 = await sha256(backup);
  const restored = path.join(temp, 'restored', 'akpol.sqlite');
  objects.delete(item.file);
  await assert.rejects(restoreBucketDatabase(restored), /1\/1 original files are missing/);
  assert.equal(await fsp.stat(restored).catch(() => null), null);
  objects.set(item.file, original);
  await restoreBucketDatabase(restored);
  const copy = new DatabaseSync(restored, { readOnly: true });
  assert.equal(copy.prepare('SELECT name FROM items').get().name, 'file name.pdf');
  copy.close();

  const image = path.join(temp, 'poster.png');
  await fsp.copyFile(new URL('../../assets/favicon-64.png', import.meta.url), image);
  const picture = await registerFile({ id: 'image', srcPath: image, name: 'poster.png', mime: 'image/png', size: (await fsp.stat(image)).size });
  const clip = path.join(temp, 'clip.mp4');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=640x360:d=1', '-c:v', 'libx264', clip]);
  const video = await registerFile({ id: 'video', srcPath: clip, name: 'clip.mp4', mime: 'video/mp4', size: (await fsp.stat(clip)).size });
  await drain();
  assert.ok(objects.has(items.get(picture.id).thumb));
  const playlist = items.get(video.id).hls;
  assert.ok(objects.has(playlist));
  await assert.rejects(fsp.stat(path.join(config.mediaDir, picture.file)), { code: 'ENOENT' });

  const app = createApp().listen(0, '127.0.0.1');
  t.after(() => app.close());
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  const playback = await fetch(`${base}/media/${playlist}`);
  assert.equal(playback.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  const variant = (await playback.text()).split('\n').find(line => line.endsWith('.m3u8'));
  const stream = await fetch(new URL(variant, playback.url));
  const segment = (await stream.text()).split('\n').find(line => line.endsWith('.ts'));
  const frame = await fetch(new URL(segment, stream.url));
  assert.equal(frame.status, 200);
  assert.equal(frame.headers.get('content-type'), 'video/mp2t');
  await frame.arrayBuffer();
  const file = `${base}/media/files/p_pdf/file%20name.pdf`;
  assert.equal((await fetch(file)).status, 403);
  const auth = await fetch(`${base}/api`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'login', username: 'admin', password: 'test-password' }),
  });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const head = await fetch(file, { method: 'HEAD', headers: { Cookie: cookie } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(original.length));
  const ranged = await fetch(file, { headers: { Cookie: cookie, Range: 'bytes=1-3' } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('cache-control'), 'private, no-store');
  assert.equal(ranged.headers.get('content-range'), `bytes 1-3/${original.length}`);
  assert.equal(await ranged.text(), 'PDF');
});

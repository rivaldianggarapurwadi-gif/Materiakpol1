import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const exec = promisify(execFile);
const launcher = fileURLToPath(new URL('../src/railway-start.js', import.meta.url));
const siteDir = fileURLToPath(new URL('../../', import.meta.url));

test('restores a signed archive before starting the Railway app and worker', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akpol-railway-'));
  const source = path.join(tmp, 'source');
  const data = path.join(tmp, 'volume');
  const archive = path.join(tmp, 'backup.tar.gz');
  const key = path.join(tmp, 'key.pem');
  const cert = path.join(tmp, 'cert.pem');
  await fsp.mkdir(path.join(source, 'db'), { recursive: true });
  await fsp.writeFile(path.join(source, 'db', 'akpol.sqlite'), 'placeholder');
  await fsp.mkdir(path.join(source, 'media', 'files'), { recursive: true });
  await fsp.writeFile(path.join(source, 'media', 'files', 'sample.txt'), 'sample');
  // The app needs a valid SQLite file, even for an otherwise empty library.
  await fsp.rm(path.join(source, 'db', 'akpol.sqlite'));
  await exec(process.execPath, ['--disable-warning=ExperimentalWarning', '-e',
    "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(process.argv[1]).close()",
    path.join(source, 'db', 'akpol.sqlite')]);
  await exec('tar', ['-czf', archive, '-C', source, '.']);
  const digest = createHash('sha256').update(await fsp.readFile(archive)).digest('hex');
  await exec('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1']);
  const server = https.createServer({ key: await fsp.readFile(key), cert: await fsp.readFile(cert) }, (_req, res) => {
    res.end(fs.readFileSync(archive));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const portServer = net.createServer();
  await new Promise(resolve => portServer.listen(0, '127.0.0.1', resolve));
  const port = portServer.address().port;
  await new Promise(resolve => portServer.close(resolve));
  const child = spawn(process.execPath, [launcher], {
    env: { ...process.env, DATA_DIR: data, SITE_DIR: siteDir, SERVE_STATIC: '1', PORT: String(port),
      VIDEO_ENCODER: 'libx264', NODE_EXTRA_CA_CERTS: cert,
      RAILWAY_RESTORE_URL: `https://127.0.0.1:${server.address().port}/backup.tar.gz`,
      RAILWAY_RESTORE_SHA256: digest },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  try {
    let healthy = false;
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) break;
      healthy = await fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.ok).catch(() => false);
      if (healthy) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(healthy, true, output);
    assert.match(output, /Campus backup restored/);
    assert.equal(await fsp.readFile(path.join(data, 'media', 'files', 'sample.txt'), 'utf8'), 'sample');
    assert.equal(await fsp.readFile(path.join(data, '.railway-restored'), 'utf8'), digest + '\n');
  } finally {
    child.kill('SIGTERM');
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 3000))]);
    server.close();
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

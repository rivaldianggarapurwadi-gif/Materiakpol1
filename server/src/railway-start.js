// One Railway service owns the persistent volume, so run both processes here.
// A one-time backup can be restored before either process opens the database.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { bucketEnabled } from './bucket.js';

async function restore() {
  const url = process.env.RAILWAY_RESTORE_URL;
  if (!url) return;
  const digest = process.env.RAILWAY_RESTORE_SHA256?.toLowerCase();
  if (!/^https:\/\//.test(url) || !/^[0-9a-f]{64}$/.test(digest || '')) {
    throw new Error('RAILWAY_RESTORE_URL must be HTTPS and RAILWAY_RESTORE_SHA256 must be a SHA-256 digest');
  }
  const dataDir = process.env.DATA_DIR || '/data';
  const marker = path.join(dataDir, '.railway-restored');
  if (fs.existsSync(marker)) return;
  if (fs.existsSync(path.join(dataDir, 'db', 'akpol.sqlite'))) {
    throw new Error('Refusing restore: /data already contains a database. Use a fresh Railway volume.');
  }
  await fsp.mkdir(dataDir, { recursive: true });
  const archive = path.join(dataDir, '.railway-restore.tar.gz');
  console.log('Downloading campus backup before starting the service');
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Backup download failed: HTTP ${response.status}`);
  try {
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(archive));
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(archive)) hash.update(chunk);
    if (hash.digest('hex') !== digest) throw new Error('Backup SHA-256 mismatch');
    await new Promise((resolve, reject) => {
      const tar = spawn('tar', ['-xzf', archive, '-C', dataDir], { stdio: 'inherit' });
      tar.on('error', reject);
      tar.on('exit', code => code === 0 ? resolve() : reject(new Error(`tar failed: ${code}`)));
    });
    if (!fs.existsSync(path.join(dataDir, 'db', 'akpol.sqlite'))) throw new Error('Backup has no db/akpol.sqlite');
    await fsp.writeFile(marker, digest + '\n');
    console.log('Campus backup restored');
  } finally {
    await fsp.rm(archive, { force: true });
  }
}

if (bucketEnabled) {
  const dbFile = path.join(process.env.DATA_DIR || '/data', 'db', 'akpol.sqlite');
  if (!fs.existsSync(dbFile)) {
    const { restoreBucketDatabase } = await import('./bucket-restore.js');
    await restoreBucketDatabase(dbFile);
  }
} else {
  await restore();
}

const children = [];
let stopping = false;
function stop(signal = 'SIGTERM') {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill(signal);
}

for (const script of ['app.js', 'worker.js']) {
  const child = spawn(process.execPath, [new URL(script, import.meta.url).pathname], {
    stdio: 'inherit',
    env: process.env,
  });
  children.push(child);
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`${script} stopped (${signal || code}); stopping the service`);
    stop();
    process.exitCode = code || 1;
  });
  child.on('error', error => {
    console.error(`${script} failed to start: ${error.message}`);
    stop();
    process.exitCode = 1;
  });
}

process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));

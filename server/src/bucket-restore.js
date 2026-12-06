import { createReadStream } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { databaseObject, downloadObject, objectSize } from './bucket.js';

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function backupOriginals(db) {
  db.exec('PRAGMA trusted_schema = OFF');
  if (db.prepare('PRAGMA integrity_check').all().some(row => row.integrity_check !== 'ok')) {
    throw new Error('SQLite backup failed its integrity check');
  }
  const rows = db.prepare("SELECT id, file, size FROM items WHERE file IS NOT NULL AND file != '' ORDER BY id").all();
  for (const { id, file } of rows) {
    const parts = file.split('/');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || parts.length !== 3 || parts[0] !== 'files' || parts[1] !== id ||
        !parts[2] || parts[2].startsWith('.') || /[\x00-\x1f\x7f\\]/.test(parts[2])) {
      throw new Error('SQLite backup contains an invalid original file path');
    }
  }
  return rows;
}

export async function verifyBucketOriginals(rows) {
  const invalid = [];
  for (let i = 0; i < rows.length; i += 8) {
    await Promise.all(rows.slice(i, i + 8).map(async ({ file, size }) => {
      const length = await objectSize(file);
      if (length === null || (size > 0 && length !== size)) invalid.push(file);
    }));
  }
  if (invalid.length) throw new Error(`${invalid.length}/${rows.length} original files are missing or have a different size in the bucket`);
}

export async function restoreBucketDatabase(dbFile) {
  const digest = process.env.RAILWAY_BUCKET_RESTORE_SHA256?.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(digest || '')) {
    throw new Error('A fresh bucket deployment requires RAILWAY_BUCKET_RESTORE_SHA256');
  }
  const directory = path.dirname(dbFile);
  await fsp.mkdir(directory, { recursive: true });
  const workingDir = await fsp.mkdtemp(path.join(directory, '.bucket-restore-'));
  const staged = path.join(workingDir, 'akpol.sqlite');
  try {
    await downloadObject(databaseObject, staged);
    if (await sha256(staged) !== digest) throw new Error('Bucket SQLite backup SHA-256 mismatch');
    const db = new DatabaseSync(staged);
    try {
      const originals = backupOriginals(db);
      if (!originals.length) throw new Error('Bucket backup has no original-file records');
      await verifyBucketOriginals(originals);
      const { itemKind } = await import('./storage.js');
      db.exec('PRAGMA journal_mode = DELETE; BEGIN');
      const update = db.prepare(`UPDATE items SET status = 'processing', progress = 0,
        error = NULL, hls = NULL, thumb = NULL, preview = NULL WHERE id = ?`);
      const dropJobs = db.prepare("DELETE FROM jobs WHERE item_id = ? AND state IN ('queued', 'running')");
      const enqueue = db.prepare('INSERT INTO jobs (item_id, priority, created_at, updated_at) VALUES (?, ?, ?, ?)');
      const stamp = new Date().toISOString();
      for (const item of db.prepare('SELECT id, name, mime, file FROM items WHERE file IS NOT NULL').all()) {
        const kind = itemKind(item);
        if (!kind) continue;
        update.run(item.id);
        dropJobs.run(item.id);
        enqueue.run(item.id, kind === 'video' ? 10 : kind === 'office' ? 1 : 0, stamp, stamp);
      }
      db.exec('COMMIT');
      console.log(`Verified ${originals.length} campus originals in the private bucket`);
    } finally {
      db.close();
    }
    await fsp.link(staged, dbFile);
    console.log('Campus SQLite backup restored');
  } finally {
    await fsp.rm(workingDir, { recursive: true, force: true });
  }
}

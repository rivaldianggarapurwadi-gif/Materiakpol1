#!/usr/bin/env node
// Recover original public files using a copy of the campus SQLite database.
// Usage: node --disable-warning=ExperimentalWarning recover-public-files.mjs DB DATA_DIR [SITE_URL]
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';

const [dbFile, dataDir, base = 'https://manggalasatya60.com/'] = process.argv.slice(2);
if (!dbFile || !dataDir) {
  console.error('Usage: node recover-public-files.mjs DB DATA_DIR [SITE_URL]');
  process.exit(2);
}
const origin = new URL(base);
if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname))) {
  throw new Error('SITE_URL must use HTTPS');
}
const db = new DatabaseSync(dbFile, { readOnly: true });
const rows = db.prepare("SELECT id, name, file, size FROM items WHERE file IS NOT NULL AND file != '' ORDER BY id").all();
db.close();
let ok = 0;
let skippedPrivate = 0;
const failed = [];

async function recover(row) {
  if (row.id.startsWith('p_')) { skippedPrivate++; return; }
  const parts = row.file.split('/');
  if (parts.length !== 3 || parts[0] !== 'files' || parts[1] !== row.id || parts.some(p => !p || p === '.' || p === '..')) {
    throw new Error(`Invalid file path in database: ${row.file}`);
  }
  const dest = path.join(dataDir, 'media', ...parts);
  const expected = Number(row.size) || 0;
  const prior = await fsp.stat(dest).catch(() => null);
  if (prior && (!expected || prior.size === expected)) { ok++; return; }
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const partial = dest + '.part';
  const url = new URL('/media/' + parts.map(encodeURIComponent).join('/'), origin);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const offset = (await fsp.stat(partial).catch(() => null))?.size || 0;
      const response = await fetch(url, { headers: offset ? { Range: `bytes=${offset}-` } : {} });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const append = offset > 0 && response.status === 206;
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(partial, { flags: append ? 'a' : 'w' }));
      const downloaded = (await fsp.stat(partial)).size;
      if (expected && downloaded !== expected) throw new Error(`size ${downloaded}, expected ${expected}`);
      await fsp.rename(partial, dest);
      ok++;
      console.log(`OK ${ok}/${rows.length}: ${row.name}`);
      return;
    } catch (error) {
      console.error(`Retry ${attempt}/3 ${row.name}: ${error.message}`);
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
    }
  }
  failed.push(row.file);
}

for (const row of rows) await recover(row);
console.log(`Recovered or already present: ${ok}; private files requiring campus access: ${skippedPrivate}; failed: ${failed.length}`);
if (failed.length) {
  for (const file of failed) console.error(`MISSING ${file}`);
  process.exitCode = 1;
}

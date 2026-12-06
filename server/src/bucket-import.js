// Run on the machine that holds the campus backup and original files.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bucketEnabled, databaseObject, objectSize, uploadObject } from './bucket.js';
import { backupOriginals, sha256, verifyBucketOriginals } from './bucket-restore.js';

async function main([backup, directory]) {
  if (!bucketEnabled || !backup || !directory) {
    throw new Error('Set the MEDIA_S3 variables, then run: node src/bucket-import.js BACKUP.sqlite DATA_DIR');
  }
  const db = new DatabaseSync(backup, { readOnly: true });
  let originals;
  try { originals = backupOriginals(db); }
  finally { db.close(); }
  if (!originals.length) throw new Error('SQLite backup has no original-file records');
  const root = await fsp.realpath(path.join(directory, 'media', 'files'));
  let synced = 0;
  let missing = 0;
  for (const { file, size } of originals) {
    const length = await objectSize(file);
    if (length === null || (size > 0 && length !== size)) {
      const source = await fsp.realpath(path.join(directory, 'media', file)).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!source || !source.startsWith(root + path.sep)) {
        console.error(`Missing original: ${file}`);
        missing++;
        continue;
      }
      const stat = await fsp.stat(source);
      if (!stat.isFile() || (size > 0 && stat.size !== size)) {
        console.error(`Original has a different size or is not a file: ${file}`);
        missing++;
        continue;
      }
      await uploadObject(file, source);
    }
    synced++;
    if (synced % 10 === 0 || synced === originals.length) console.log(`${synced}/${originals.length} originals available`);
  }
  if (missing) throw new Error(`${missing} originals must be supplied before uploading the SQLite backup`);
  await verifyBucketOriginals(originals);
  const digest = await sha256(backup);
  await uploadObject(databaseObject, backup);
  console.log(`RAILWAY_BUCKET_RESTORE_SHA256=${digest}`);
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

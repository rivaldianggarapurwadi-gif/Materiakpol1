// Background worker: turns uploaded files into playable/previewable media, one job at a time.
//   video  → HLS ladder (1080/720/480/360 as the source allows) + poster frame + duration
//   image  → thumbnail
//   office → PDF preview
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { db, items, now } from './db.js';
import { itemKind, mediaPath, purgeTrash, purgeStaleUploads } from './storage.js';
import { bucketEnabled, deleteObject, deletePrefix, downloadObject, uploadDirectory, uploadObject } from './bucket.js';
import { probe, pickEncoder, transcodeHls, videoThumb, imageThumb, officeToPdf, killAll } from './media.js';

const MAX_ATTEMPTS = 2;

function claim() {
  return db.prepare(`UPDATE jobs SET state = 'running', attempts = attempts + 1, updated_at = ?
    WHERE id = (SELECT id FROM jobs WHERE state = 'queued' ORDER BY priority, id LIMIT 1)
    RETURNING *`).get(now());
}
const finish = (job, state, error = null) =>
  db.prepare('UPDATE jobs SET state = ?, error = ?, updated_at = ? WHERE id = ?').run(state, error, now(), job.id);

const exists = id => !!items.get(id);

async function storePreview(id, key, workingDir, generate) {
  const destination = workingDir ? path.join(workingDir, path.posix.basename(key)) : mediaPath(key);
  await generate(destination);
  if (!workingDir || !exists(id)) return exists(id);
  await uploadObject(key, destination);
  if (exists(id)) return true;
  await deleteObject(key);
  return false;
}

async function processVideo(item, src, workingDir) {
  const id = item.id;
  const info = await probe(src);
  if (!info.hasVideo) throw new Error('File tidak berisi video');
  items.update(id, { duration: info.duration || null, width: info.width, height: info.height });

  const thumb = path.posix.join('thumbs', id + '.jpg');
  try {
    if (await storePreview(id, thumb, workingDir, dest => videoThumb(src, dest, info))) items.update(id, { thumb });
  }
  catch (e) { console.warn(`[${id}] thumbnail gagal: ${e.message}`); }

  const tmpDir = workingDir ? path.join(workingDir, 'hls') : mediaPath(path.posix.join('hls', id + '.tmp'));
  const finalDir = mediaPath(path.posix.join('hls', id));
  let lastWrite = 0;
  const onProgress = pct => {
    if (Date.now() - lastWrite < 2000) return;
    lastWrite = Date.now();
    items.update(id, { progress: pct });
  };
  let result;
  try {
    result = await transcodeHls(src, tmpDir, info, { onProgress });
  } catch (e) {
    const enc = await pickEncoder();
    if (enc === 'libx264') throw e;
    console.warn(`[${id}] ${enc} gagal, mencoba ulang dengan libx264: ${e.message}`);
    result = await transcodeHls(src, tmpDir, info, { encoder: 'libx264', onProgress });
  }
  if (!exists(id)) { await fsp.rm(tmpDir, { recursive: true, force: true }); return; }
  if (workingDir) {
    const prefix = `hls/${id}/${randomUUID()}`;
    try {
      await uploadDirectory(tmpDir, prefix);
      if (exists(id)) items.update(id, { hls: `${prefix}/master.m3u8` });
      else await deletePrefix(`${prefix}/`);
    } catch (error) {
      await deletePrefix(`${prefix}/`).catch(() => {});
      throw error;
    }
    if (item.hls?.startsWith(`hls/${id}/`) && path.posix.dirname(item.hls) !== `hls/${id}`) {
      await deletePrefix(`${path.posix.dirname(item.hls)}/`).catch(e => console.warn(`[${id}] HLS lama: ${e.message}`));
    }
  } else {
    await fsp.rm(finalDir, { recursive: true, force: true });
    await fsp.rename(tmpDir, finalDir);
    items.update(id, { hls: path.posix.join('hls', id, 'master.m3u8') });
  }
  console.log(`[${id}] HLS siap (${result.rungs.join('/')}p, ${result.encoder})`);
}

async function processImage(item, src, workingDir) {
  const thumb = path.posix.join('thumbs', item.id + '.jpg');
  try {
    if (await storePreview(item.id, thumb, workingDir, dest => imageThumb(src, dest))) items.update(item.id, { thumb });
  }
  catch (e) { console.warn(`[${item.id}] thumbnail gambar gagal (gambar asli tetap dipakai): ${e.message}`); }
}

async function processOffice(item, src, workingDir) {
  const preview = path.posix.join('previews', item.id + '.pdf');
  if (await storePreview(item.id, preview, workingDir, dest => officeToPdf(src, dest))) items.update(item.id, { preview });
}

export async function runJob(job) {
  const item = items.get(job.item_id);
  if (!item || !item.file) { finish(job, 'done'); return; }
  let workingDir;
  const t0 = Date.now();
  try {
    let src = mediaPath(item.file);
    if (bucketEnabled) {
      workingDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'akpol-job-'));
      src = path.join(workingDir, 'input' + path.posix.extname(item.file));
      await downloadObject(item.file, src);
    } else if (!fs.existsSync(src)) throw new Error('File asli tidak ditemukan di disk');
    items.update(item.id, { status: 'processing', progress: 0, error: null });
    const kind = itemKind(item);
    if (kind === 'video') await processVideo(item, src, workingDir);
    else if (kind === 'image') await processImage(item, src, workingDir);
    else if (kind === 'office') await processOffice(item, src, workingDir);
    if (exists(item.id)) items.update(item.id, { status: 'ready', progress: 100, error: null });
    finish(job, 'done');
    console.log(`[${item.id}] selesai: ${item.name} (${((Date.now() - t0) / 1000).toFixed(1)} dtk)`);
  } catch (e) {
    console.error(`[${item.id}] gagal (percobaan ${job.attempts}): ${e.message}`);
    if (job.attempts < MAX_ATTEMPTS) {
      db.prepare("UPDATE jobs SET state = 'queued', error = ?, updated_at = ? WHERE id = ?").run(e.message, now(), job.id);
    } else {
      finish(job, 'failed', e.message);
      // A file that can't be processed stays downloadable; office/image previews just aren't available.
      if (exists(item.id)) items.update(item.id, { status: 'failed', error: e.message.slice(0, 500) });
    }
  } finally {
    if (workingDir) await fsp.rm(workingDir, { recursive: true, force: true }).catch(e => console.warn(`[${item.id}] ${e.message}`));
  }
}

// Process every queued job, then return (used by tests and the migration tool).
export async function drain() {
  let job;
  while ((job = claim())) await runJob(job);
}

async function maintenance() {
  try {
    const n = await purgeTrash();
    if (n) console.log(`Sampah: ${n} item lama dihapus permanen`);
    await purgeStaleUploads();
    db.prepare("DELETE FROM jobs WHERE state = 'done' AND updated_at < ?").run(new Date(Date.now() - 7 * 86400000).toISOString());
  } catch (e) { console.error('Pemeliharaan gagal:', e.message); }
}

async function main() {
  // Jobs that were running when the worker stopped (crash, reboot) start again.
  const reset = db.prepare("UPDATE jobs SET state = 'queued', attempts = MAX(0, attempts - 1) WHERE state = 'running'").run().changes;
  if (reset) console.log(`${reset} pekerjaan dilanjutkan setelah restart`);
  // Leftover partial HLS output from an interrupted run
  for (const d of await fsp.readdir(mediaPath('hls')).catch(() => [])) {
    if (d.endsWith('.tmp')) await fsp.rm(mediaPath(path.posix.join('hls', d)), { recursive: true, force: true });
  }
  console.log(`Worker siap. Encoder video: ${await pickEncoder()}`);
  await maintenance();
  setInterval(maintenance, 3600 * 1000);
  let stopping = false;
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stopping = true; killAll(); process.exit(0); });
  while (!stopping) {
    const job = claim();
    if (job) await runJob(job);
    else await new Promise(r => setTimeout(r, config.workerPollMs));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();

// Files on disk: where originals and generated media live, safe names, trash.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { bucketEnabled, deleteObject, deletePrefix, objectKeys, objectSize, trashOriginal, uploadObject } from './bucket.js';

for (const d of [config.mediaDir, config.uploadDir, config.trashDir, config.backupDir,
  ...['files', 'hls', 'thumbs', 'previews'].map(s => path.join(config.mediaDir, s))]) {
  fs.mkdirSync(d, { recursive: true });
}

// A filename that is safe on disk and in a URL path segment, keeping the original as far as possible.
export function safeName(name) {
  let n = String(name || '').normalize('NFC')
    .replace(/[\u0000-\u001f\u007f/\\]/g, '_')
    .replace(/^\.+/, '_')
    .trim();
  if (!n) n = 'file';
  // keep the extension when trimming long names (255-byte limit on most filesystems)
  while (Buffer.byteLength(n) > 200) {
    const ext = path.extname(n).slice(0, 16);
    n = n.slice(0, Math.max(1, n.length - ext.length - 8)) + ext;
  }
  return n;
}

export const mediaPath = rel => path.join(config.mediaDir, rel);

const EXT = {
  video: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'ogv', '3gp', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif', 'tif', 'tiff', 'avif'],
  office: ['doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'odt', 'odp', 'ods', 'rtf', 'pps', 'ppsx'],
};

// What the worker should do with a file: video | image | office | null (nothing to do)
export function kindOf(name, mime) {
  const ext = path.extname(String(name)).slice(1).toLowerCase();
  if (String(mime).startsWith('video/') || EXT.video.includes(ext)) return 'video';
  if (EXT.image.includes(ext) || (String(mime).startsWith('image/') && ext !== 'svg' && mime !== 'image/svg+xml')) return 'image';
  if (EXT.office.includes(ext)) return 'office';
  return null;
}

// Extension for files whose name has none (Google Drive allows that). Browsers, Safari above all,
// only play/show a file when the server sends the right type, and the server derives it from the extension.
const EXT_FOR_MIME = {
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/x-msvideo': 'avi',
  'video/3gpp': '3gp', 'video/mpeg': 'mpg', 'video/x-m4v': 'm4v', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf', 'text/plain': 'txt', 'application/zip': 'zip',
  'application/msword': 'doc', 'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};
export function fileNameFor(name, mime) {
  const n = safeName(name);
  const ext = EXT_FOR_MIME[String(mime || '').toLowerCase().split(';')[0].trim()];
  return ext && !path.extname(n) ? n + '.' + ext : n;
}

// Kind of a stored item: judged by the stored file name (which has an extension even when the original had none).
export const itemKind = it => kindOf(it.file ? path.posix.basename(it.file) : it.name, it.mime);

// Move a finished file into media/files/<id>/<name>; returns the path relative to media/.
export async function placeFile(srcPath, id, name, mime) {
  const rel = path.posix.join('files', id, fileNameFor(name, mime));
  if (bucketEnabled) {
    await uploadObject(rel, srcPath);
    return rel;
  }
  const dest = mediaPath(rel);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try { await fsp.rename(srcPath, dest); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await fsp.copyFile(srcPath, dest);
    await fsp.unlink(srcPath);
  }
  return rel;
}

// Everything that belongs to one item on disk.
export function itemPaths(id) {
  return [
    path.join(config.mediaDir, 'files', id),
    path.join(config.mediaDir, 'hls', id),
    path.join(config.mediaDir, 'hls', id + '.tmp'),
    path.join(config.mediaDir, 'thumbs', id + '.jpg'),
    path.join(config.mediaDir, 'previews', id + '.pdf'),
  ];
}

// Deleted items go to trash/<timestamp>-<id>/ and are purged after TRASH_DAYS (like Google Drive's trash).
// Only the original file is kept; generated media can be rebuilt.
export async function trashItem(id, file) {
  if (bucketEnabled) {
    await deletePrefix(`hls/${id}/`);
    await deleteObject(`thumbs/${id}.jpg`);
    await deleteObject(`previews/${id}.pdf`);
    if (file) await trashOriginal(file, id);
    return;
  }
  const orig = path.join(config.mediaDir, 'files', id);
  if (fs.existsSync(orig)) {
    const dest = path.join(config.trashDir, `${Date.now()}-${id}`);
    await fsp.rename(orig, dest).catch(async () => {
      await fsp.cp(orig, dest, { recursive: true });
      await fsp.rm(orig, { recursive: true, force: true });
    });
  }
  for (const p of itemPaths(id).slice(1)) await fsp.rm(p, { recursive: true, force: true });
}

export async function purgeTrash(days = config.trashDays) {
  const cutoff = Date.now() - days * 86400000;
  let removed = 0;
  if (bucketEnabled) {
    for await (const key of objectKeys('trash/')) {
      const timestamp = Number(key.split('/')[1]?.split('-')[0]);
      if (timestamp && timestamp < cutoff) { await deleteObject(key); removed++; }
    }
    return removed;
  }
  for (const d of await fsp.readdir(config.trashDir).catch(() => [])) {
    const ts = Number(d.split('-')[0]);
    if (ts && ts < cutoff) { await fsp.rm(path.join(config.trashDir, d), { recursive: true, force: true }); removed++; }
  }
  return removed;
}

export async function hasMedia(key) {
  if (!key) return false;
  return bucketEnabled ? await objectSize(key) !== null : fs.existsSync(mediaPath(key));
}

// Unfinished uploads older than a week are abandoned.
export async function purgeStaleUploads(days = 7) {
  const cutoff = Date.now() - days * 86400000;
  for (const f of await fsp.readdir(config.uploadDir).catch(() => [])) {
    const p = path.join(config.uploadDir, f);
    const st = await fsp.stat(p).catch(() => null);
    if (st && st.mtimeMs < cutoff) await fsp.rm(p, { recursive: true, force: true });
  }
}

export async function diskFree() {
  try {
    const s = await fsp.statfs(config.dataDir);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch { return null; }
}
